// Entropic Tracker Bridge v0.1.2 - Open Source Content Script
//
// Privacy & security design:
//   - Runs exclusively on https://account.entropiauniverse.com/account/inventory*.
//   - Reads ONLY the inventory table DOM to compute non-zero CARRIED TT deltas,
//     plus exact CARRIED rows strictly matching the user's autonomy watchlist
//     (ammo types + declared weapons/amps/extenders/implant).
//   - Never reads or transmits avatar names, account details, total account
//     value, or Storage/Auction/Estate/Shop-only movements.

(() => {
  const DEFAULT_WATCH_ITEMS = [
    'Universal Ammo',
    'Weapon Cells',
    'BLP Pack',
    'Synthetic Mind Essence',
    'Mind Essence',
    'Light Mind Essence'
  ];

  let port = null;
  let scraping = false;
  let prevState = null; // { total: Map<name, number>, carried: Map<name, number>, carriedCount: number, excludedRowCount: number }
  let watchSet = new Set(DEFAULT_WATCH_ITEMS.map((s) => s.toLowerCase()));

  function setWatchItems(list) {
    const next = new Set(DEFAULT_WATCH_ITEMS.map((s) => s.toLowerCase()));
    if (Array.isArray(list)) {
      for (const it of list) {
        const low = String(it || '').trim().toLowerCase();
        if (low) next.add(low);
      }
    }
    watchSet = next;
  }

  function isExtensionAlive() {
    return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Parses PED values and quantities across both US (1,234.56) and EU (1 234,56) formats.
  function parseNumber(text) {
    let clean = String(text || '')
      .replace(/PED/gi, '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, '');

    if (clean.includes(',') && clean.includes('.')) {
      clean = clean.replace(/,/g, '');
    } else if (/^\d{1,3}(,\d{3})+$/.test(clean)) {
      clean = clean.replace(/,/g, '');
    } else {
      clean = clean.replace(/,/g, '.');
    }

    const n = parseFloat(clean);
    return Number.isFinite(n) ? n : 0;
  }

  function isExcludedContainer(containerText) {
    const up = String(containerText || '').trim().toUpperCase();
    return (
      up.startsWith('STORAGE') ||
      up.startsWith('AUCTION') ||
      up.startsWith('ESTATE') ||
      up.startsWith('SHOP')
    );
  }

  function findItemsTable(doc) {
    const tables = Array.from(doc.querySelectorAll('table'));
    for (const t of tables) {
      const headerTxt = Array.from(t.querySelectorAll('thead th, tr:first-child th, tr:first-child td'))
        .map((c) => c.textContent.trim().toLowerCase())
        .join(' | ');
      if (headerTxt.includes('name') && (headerTxt.includes('value') || headerTxt.includes('container'))) {
        return t;
      }
    }

    let best = null;
    let bestRows = 0;
    for (const t of tables) {
      const rows = t.querySelectorAll('tbody tr, tr');
      if (rows.length > bestRows) {
        const lastCells = rows[rows.length - 1]?.querySelectorAll('td')?.length || 0;
        if (lastCells >= 4) {
          best = t;
          bestRows = rows.length;
        }
      }
    }
    return best;
  }

  function findNativeRefreshButton() {
    const candidates = Array.from(document.querySelectorAll('button, [role="button"], a'));
    return candidates.find((el) => {
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      return txt === 'refresh';
    }) || null;
  }

  function isButtonBusy(btn) {
    if (!btn) return false;
    return Boolean(
      btn.disabled ||
      btn.getAttribute('aria-disabled') === 'true' ||
      /loading|spin|disabled/i.test(btn.className || '')
    );
  }

  async function triggerNativeRefresh() {
    const btn = findNativeRefreshButton();
    if (!btn) return false;

    const table = findItemsTable(document);
    const observeTarget = table ? (table.parentElement || table) : null;
    let mutated = false;
    let lastMutationAt = 0;
    let observer = null;

    if (observeTarget) {
      observer = new MutationObserver(() => {
        mutated = true;
        lastMutationAt = Date.now();
      });
      observer.observe(observeTarget, { childList: true, subtree: true, characterData: true });
    }

    try {
      if (!isButtonBusy(btn)) {
        btn.click();
      }

      const start = Date.now();
      let sawBusy = isButtonBusy(btn);

      while (Date.now() - start < 6000) {
        await sleep(250);
        const busy = isButtonBusy(btn);
        if (busy) sawBusy = true;

        if (sawBusy && !busy && Date.now() - start >= 600) {
          await sleep(350);
          break;
        }
        if (mutated && Date.now() - lastMutationAt >= 400) {
          break;
        }
        if (!sawBusy && !mutated && Date.now() - start >= 2000) {
          break;
        }
      }
    } finally {
      if (observer) observer.disconnect();
    }
    return true;
  }

  async function waitForTableHydration(timeoutMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const table = findItemsTable(document);
      if (table && table.querySelectorAll('tbody tr td, tr td').length >= 4) {
        return true;
      }
      await sleep(300);
    }
    return false;
  }

  function readMapsFromDoc(doc) {
    const title = (doc.title || '').trim();

    if (
      /just a moment|attention required|cloudflare/i.test(title) ||
      doc.querySelector('#challenge-running, #cf-challenge-running')
    ) {
      return {
        error: {
          code: 'CLOUDFLARE',
          message: 'Cloudflare challenge detected. Please reload the My Items tab manually.'
        }
      };
    }

    if (doc.querySelector('input[type="password"]') || /\blog\s*in\b|\bsign\s*in\b/i.test(title)) {
      return {
        error: {
          code: 'NOT_LOGGED_IN',
          message: 'MindArk session expired. Please sign back in on account/inventory.'
        }
      };
    }

    const table = findItemsTable(doc);
    if (!table) {
      return {
        error: {
          code: 'TABLE_NOT_FOUND',
          message: `Inventory table not found (${window.location.pathname}${title ? ` | title="${title}"` : ''})`
        }
      };
    }

    const headerCells = Array.from(table.querySelectorAll('thead th, tr:first-child th'));
    let idxName = 0;
    let idxQty = 1;
    let idxVal = 2;
    let idxCont = 3;
    if (headerCells.length >= 4) {
      headerCells.forEach((th, i) => {
        const h = th.textContent.trim().toLowerCase();
        if (h.includes('name') || h.includes('item')) idxName = i;
        else if (h.includes('quant') || h.includes('qty') || h.includes('count')) idxQty = i;
        else if (h.includes('val') || h.includes('ped')) idxVal = i;
        else if (h.includes('cont') || h.includes('loc')) idxCont = i;
      });
    }

    const bodyRows = Array.from(table.querySelectorAll('tbody tr'));
    const rows = bodyRows.length > 0 ? bodyRows : Array.from(table.querySelectorAll('tr')).slice(1);

    const total = new Map();
    const carried = new Map();
    const watchedCarried = [];
    let carriedCount = 0;
    let excludedRowCount = 0;

    for (const tr of rows) {
      const cells = tr.querySelectorAll('td');
      if (cells.length < 4) continue;

      const name = (cells[idxName]?.textContent || '').trim();
      if (!name) continue;

      const value = parseNumber(cells[idxVal]?.textContent);
      const container = (cells[idxCont]?.textContent || '').trim();

      total.set(name, (total.get(name) || 0) + value);
      if (isExcludedContainer(container)) {
        excludedRowCount += 1;
      } else {
        carried.set(name, (carried.get(name) || 0) + value);
        carriedCount += 1;
        if (watchSet.has(name.toLowerCase())) {
          watchedCarried.push({
            name,
            qty: Math.max(0, Math.round(parseNumber(cells[idxQty]?.textContent))),
            ttValue: Number(value.toFixed(4))
          });
        }
      }
    }

    return {
      state: { total, carried, carriedCount, excludedRowCount },
      watchedCarried
    };
  }

  function computeCarriedDeltas(prev, next) {
    const names = new Set([...prev.carried.keys(), ...next.carried.keys()]);
    const deltas = [];
    let canceledTransfers = 0;

    for (const name of names) {
      const carriedDiff = Number(((next.carried.get(name) || 0) - (prev.carried.get(name) || 0)).toFixed(4));
      if (Math.abs(carriedDiff) < 0.0001) continue;

      const totalDiff = Number(((next.total.get(name) || 0) - (prev.total.get(name) || 0)).toFixed(4));
      if (Math.abs(totalDiff) < 0.0001) {
        canceledTransfers += 1;
        continue;
      }

      deltas.push({ n: name, d: totalDiff });
    }

    return { deltas, canceledTransfers };
  }

  // Lightweight local DOM read when watchlist updates (zero network request, never alters prevState).
  function sendWatchedOnly() {
    if (!port || scraping || !isExtensionAlive()) return;
    const res = readMapsFromDoc(document);
    if (res.error) return;
    port?.postMessage({
      type: 'INVENTORY_SNAPSHOT',
      reqId: '',
      payload: {
        ts: Date.now(),
        mode: 'delta',
        baseline: false,
        watchedOnly: true,
        carriedCount: res.state.carriedCount,
        deltas: [],
        watchedCarried: res.watchedCarried
      }
    });
  }

  async function scrapeAndSend(forceRefresh, baselineOnly, reqId, nextWatchItems) {
    if (!port || scraping || !isExtensionAlive()) return;
    scraping = true;
    try {
      if (Array.isArray(nextWatchItems)) {
        setWatchItems(nextWatchItems);
      }

      await waitForTableHydration(forceRefresh ? 3000 : 8000);

      if (forceRefresh) {
        await triggerNativeRefresh();
      }

      const res = readMapsFromDoc(document);
      if (res.error) {
        port?.postMessage({
          type: 'INVENTORY_ERROR',
          reqId,
          payload: { ...res.error, ts: Date.now() }
        });
        return;
      }

      const nextState = res.state;
      const isBaseline = Boolean(baselineOnly) || !prevState;
      const computed = isBaseline
        ? { deltas: [], canceledTransfers: 0 }
        : computeCarriedDeltas(prevState, nextState);
      prevState = nextState;

      port?.postMessage({
        type: 'INVENTORY_SNAPSHOT',
        reqId,
        auditMeta: {
          excludedRowCount: nextState.excludedRowCount,
          canceledTransfers: computed.canceledTransfers
        },
        payload: {
          ts: Date.now(),
          mode: 'delta',
          baseline: isBaseline,
          carriedCount: nextState.carriedCount,
          deltas: computed.deltas,
          watchedCarried: res.watchedCarried
        }
      });
    } catch {
      // Port disconnected mid-scrape; reconnect handler will recover cleanly.
    } finally {
      scraping = false;
    }
  }

  function connectPort() {
    if (!isExtensionAlive()) return;

    try {
      port = chrome.runtime.connect({ name: 'my-items-tab' });
    } catch {
      if (isExtensionAlive()) setTimeout(connectPort, 2000);
      return;
    }

    port.onMessage.addListener((msg) => {
      if (!msg) return;
      if (msg.type === 'SET_WATCH_ITEMS') {
        setWatchItems(msg.items);
        if (msg.resync && prevState) sendWatchedOnly();
      } else if (msg.type === 'SCRAPE_NOW') {
        void scrapeAndSend(
          Boolean(msg.forceFetch),
          Boolean(msg.baselineOnly),
          msg.reqId || '',
          msg.watchItems
        );
      }
    });

    port.onDisconnect.addListener(() => {
      port = null;
      if (isExtensionAlive()) setTimeout(connectPort, 1500);
    });

    void scrapeAndSend(false, true, '', null);
  }

  connectPort();
})();