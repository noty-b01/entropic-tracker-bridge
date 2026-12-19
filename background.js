// Entropic Tracker Bridge v0.1.4 - Open Source Background Service Worker
//
// Architecture:
//   - Pure localhost I/O relay: connects strictly to ws://127.0.0.1:<port>/ws
//     using the user's local WebSocket token from Entropic Parser.
//   - Strict URL scope: only accesses tabs matching
//     https://account.entropiauniverse.com/account/inventory* (never login/account/deposit).
//   - Zero blind background polling: inventory refreshes are only triggered
//     on-demand by the Tracker during active hunts or via manual popup scan.
//   - Anti-throttle & auto-attach: keeps the My Items tab non-discardable and
//     auto-injects content.js on already-open tabs or SPA navigation.
//   - Privacy-first diff-only + minimal watchedCarried whitelist (ammo & declared gear only).
//   - In-memory audit log (chrome.storage.session): keeps the last 60 raw WS
//     frames strictly in RAM (never written to disk, cleared on browser exit).

const INVENTORY_URL_PATTERN = 'https://account.entropiauniverse.com/account/inventory*';
const INVENTORY_URL_REGEX = /^https:\/\/account\.entropiauniverse\.com\/account\/inventory(?:[/?#]|$)/i;

const DEFAULT_CFG = {
  port: 47391,
  token: ''
};

const DEFAULT_WATCH_ITEMS = [
  'Universal Ammo',
  'Weapon Cells',
  'BLP Pack',
  'Synthetic Mind Essence',
  'Mind Essence',
  'Light Mind Essence'
];

const AUDIT_STORAGE_KEY = 'wsAuditState';
const MAX_AUDIT_LOGS = 60;
const MAX_AUDIT_PAYLOAD_CHARS = 4096;
const MAX_WATCH_ITEMS = 64;
const textEncoder = new TextEncoder();

let cfg = { ...DEFAULT_CFG };
let watchItems = [...DEFAULT_WATCH_ITEMS];
let ws = null;
let wsConnected = false;
let reconnectTimer = null;
let heartbeatTimer = null;

const tabPorts = new Set();
const portWaiters = new Set();
let attachInFlight = null;
let lastSnapshotMeta = null;
let lastError = '';

let auditQueue = Promise.resolve();

function sanitizeWatchItems(rawList) {
  const out = [];
  const seen = new Set();
  const add = (val) => {
    const s = String(val || '').trim();
    if (!s) return;
    const low = s.toLowerCase();
    if (seen.has(low) || out.length >= MAX_WATCH_ITEMS) return;
    seen.add(low);
    out.push(s);
  };
  for (const d of DEFAULT_WATCH_ITEMS) add(d);
  if (Array.isArray(rawList)) {
    for (const it of rawList) add(it);
  }
  return out;
}

function emptyAuditState() {
  return {
    seq: 0,
    logs: [],
    stats: {
      totalTx: 0,
      totalRx: 0,
      bytesTx: 0,
      bytesRx: 0,
      lastExcludedRows: 0,
      canceledTransfers: 0
    }
  };
}

function getSessionStorage() {
  return chrome.storage && chrome.storage.session ? chrome.storage.session : null;
}

function updateAuditState(mutator) {
  const sessionStore = getSessionStorage();
  if (!sessionStore) return;

  auditQueue = auditQueue
    .then(async () => {
      const res = await sessionStore.get(AUDIT_STORAGE_KEY);
      const state = res && res[AUDIT_STORAGE_KEY] ? res[AUDIT_STORAGE_KEY] : emptyAuditState();
      if (!Array.isArray(state.logs)) state.logs = [];
      if (!state.stats) state.stats = emptyAuditState().stats;
      mutator(state);
      await sessionStore.set({ [AUDIT_STORAGE_KEY]: state });
    })
    .catch(() => { /* ignore session storage transient errors */ });
}

function recordWSLog(dir, msg, raw) {
  const rawStr = typeof raw === 'string' ? raw : '';
  const bytes = textEncoder.encode(rawStr).length;
  const truncated = rawStr.length > MAX_AUDIT_PAYLOAD_CHARS;
  const payload = truncated ? rawStr.slice(0, MAX_AUDIT_PAYLOAD_CHARS) : rawStr;

  updateAuditState((state) => {
    state.seq = (state.seq || 0) + 1;
    if (dir === 'TX') {
      state.stats.totalTx += 1;
      state.stats.bytesTx += bytes;
    } else {
      state.stats.totalRx += 1;
      state.stats.bytesRx += bytes;
    }
    state.logs.push({
      id: state.seq,
      ts: Date.now(),
      dir,
      type: String(msg?.type || 'unknown'),
      reqId: msg?.reqId ? String(msg.reqId) : '',
      bytes,
      payload,
      truncated
    });
    if (state.logs.length > MAX_AUDIT_LOGS) {
      state.logs.splice(0, state.logs.length - MAX_AUDIT_LOGS);
    }
  });
}

function recordFilterStats(auditMeta) {
  if (!auditMeta) return;
  const excluded = Number(auditMeta.excludedRowCount) || 0;
  const canceled = Number(auditMeta.canceledTransfers) || 0;

  updateAuditState((state) => {
    state.stats.lastExcludedRows = excluded;
    state.stats.canceledTransfers += canceled;
  });
}

function clearAuditLogs() {
  return new Promise((resolve) => {
    const sessionStore = getSessionStorage();
    if (!sessionStore) {
      resolve();
      return;
    }
    auditQueue = auditQueue
      .then(async () => {
        const res = await sessionStore.get(AUDIT_STORAGE_KEY);
        const state = res && res[AUDIT_STORAGE_KEY] ? res[AUDIT_STORAGE_KEY] : emptyAuditState();
        state.logs = [];
        await sessionStore.set({ [AUDIT_STORAGE_KEY]: state });
      })
      .catch(() => { /* ignore */ })
      .finally(() => resolve());
  });
}

function sanitizePort(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : DEFAULT_CFG.port;
}

async function loadConfig() {
  const stored = await chrome.storage.local.get(['port', 'token']);
  cfg = {
    port: sanitizePort(stored.port),
    token: String(stored.token || '').trim()
  };
  return cfg;
}

async function ensureAlarms(forceRecreate = false) {
  await chrome.alarms.clear('autopoll');
  const existingKeep = await chrome.alarms.get('keepalive');
  if (forceRecreate || !existingKeep || existingKeep.periodInMinutes !== 0.5) {
    await chrome.alarms.clear('keepalive');
    chrome.alarms.create('keepalive', { periodInMinutes: 0.5 });
  }
}

function notifyPortWaiters() {
  if (tabPorts.size === 0 || portWaiters.size === 0) return;
  for (const resolve of Array.from(portWaiters)) {
    portWaiters.delete(resolve);
    resolve(true);
  }
}

function waitForPort(timeoutMs = 1500) {
  if (tabPorts.size > 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onDone = (ok) => {
      clearTimeout(timer);
      portWaiters.delete(onDone);
      resolve(ok);
    };
    const timer = setTimeout(() => onDone(tabPorts.size > 0), timeoutMs);
    portWaiters.add(onDone);
  });
}

function hasPortForTab(tabId) {
  if (!tabId) return false;
  for (const port of tabPorts) {
    if (port.sender?.tab?.id === tabId) return true;
  }
  return false;
}

async function protectInventoryTab(tabId) {
  if (!tabId || !chrome.tabs || !chrome.tabs.update) return;
  try {
    // Prevents Chrome/Edge Memory Saver from discarding the My Items tab in background.
    // Ignored cleanly on Firefox where autoDiscardable is not supported.
    await chrome.tabs.update(tabId, { autoDiscardable: false });
  } catch { /* ignore unsupported property or transient tab errors */ }
}

async function findInventoryTabs() {
  if (!chrome.tabs || !chrome.tabs.query) return [];
  try {
    const tabs = await chrome.tabs.query({ url: INVENTORY_URL_PATTERN });
    return Array.isArray(tabs) ? tabs.filter((t) => Boolean(t && t.id)) : [];
  } catch {
    return [];
  }
}

async function injectContentScript(tabId) {
  if (!tabId || !chrome.scripting || !chrome.scripting.executeScript) return false;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
    return true;
  } catch {
    return false;
  }
}

async function ensureInventoryTabConnected(opts = {}) {
  const allowHardReload = Boolean(opts.allowHardReload);

  if (tabPorts.size > 0) {
    for (const port of tabPorts) {
      if (port.sender?.tab?.id) void protectInventoryTab(port.sender.tab.id);
    }
    return { connected: true, reloaded: false, noTab: false };
  }

  if (attachInFlight && !allowHardReload) {
    return attachInFlight;
  }

  const run = (async () => {
    const tabs = await findInventoryTabs();
    if (tabs.length === 0) {
      return { connected: false, reloaded: false, noTab: true };
    }

    for (const t of tabs) {
      void protectInventoryTab(t.id);
    }

    const target =
      tabs.find((t) => t.active && !t.discarded) ||
      tabs.find((t) => !t.discarded) ||
      tabs[0];

    // Step 1: Non-invasive injection (zero reload, safe even if tab was already open)
    if (!target.discarded) {
      await injectContentScript(target.id);
      if (await waitForPort(1500)) {
        lastError = '';
        return { connected: true, reloaded: false, noTab: false };
      }
    }

    // Step 2: Optional Ctrl+F5 fallback ONLY when explicitly requested (Scan Now on unattached tab)
    if (allowHardReload && tabPorts.size === 0 && chrome.tabs && chrome.tabs.reload) {
      try {
        await chrome.tabs.reload(target.id, { bypassCache: true });
        const connectedAfterReload = await waitForPort(7000);
        if (connectedAfterReload) {
          lastError = '';
          return { connected: true, reloaded: true, noTab: false };
        }
      } catch { /* ignore reload errors */ }
    }

    return { connected: tabPorts.size > 0, reloaded: false, noTab: false };
  })();

  if (!allowHardReload) {
    attachInFlight = run.finally(() => { attachInFlight = null; });
    return attachInFlight;
  }
  return run;
}

function sendWS(type, payload, reqId) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  const msg = { type, payload };
  if (reqId) msg.reqId = reqId;
  const raw = JSON.stringify(msg);
  try {
    ws.send(raw);
    recordWSLog('TX', msg, raw);
    return true;
  } catch {
    return false;
  }
}

function pushWatchItemsToTabs(resync = true) {
  for (const port of Array.from(tabPorts)) {
    try {
      port.postMessage({
        type: 'SET_WATCH_ITEMS',
        items: watchItems,
        resync: Boolean(resync)
      });
    } catch {
      tabPorts.delete(port);
    }
  }
}

function disconnectWS() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (ws) {
    const old = ws;
    ws = null;
    old.onopen = old.onmessage = old.onerror = old.onclose = null;
    try { old.close(); } catch { /* ignore */ }
  }
  wsConnected = false;
}

function scheduleReconnect() {
  if (reconnectTimer || !cfg.token) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWS();
  }, 3000);
}

function connectWS() {
  if (!cfg.token) {
    disconnectWS();
    return;
  }
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const url = `ws://127.0.0.1:${cfg.port}/ws?role=bridge&token=${encodeURIComponent(cfg.token)}`;
  let sock;
  try {
    sock = new WebSocket(url);
  } catch (err) {
    lastError = String(err?.message || err);
    scheduleReconnect();
    return;
  }
  ws = sock;

  sock.onopen = () => {
    if (sock !== ws) return;
    wsConnected = true;
    lastError = '';
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      sendWS('bridge_pong', { ts: Date.now(), tabOpen: tabPorts.size > 0 });
    }, 20000);
  };

  sock.onmessage = (ev) => {
    if (sock !== ws) return;
    const raw = typeof ev.data === 'string' ? ev.data : '';
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    recordWSLog('RX', msg, raw);

    if (msg.type === 'bridge_command') {
      const cmd = msg.payload?.cmd;
      if (Array.isArray(msg.payload?.watchItems)) {
        watchItems = sanitizeWatchItems(msg.payload.watchItems);
      }

      if (cmd === 'set_watch_items') {
        watchItems = sanitizeWatchItems(msg.payload?.items);
        pushWatchItemsToTabs(msg.payload?.resync !== false);
      } else if (cmd === 'refresh') {
        void requestScrape({ forceFetch: true, baselineOnly: Boolean(msg.payload?.baselineOnly) }, msg.reqId);
      } else if (cmd === 'sync_baseline') {
        void requestScrape({ forceFetch: Boolean(msg.payload?.forceFetch), baselineOnly: true }, msg.reqId);
      } else if (cmd === 'ping') {
        sendWS('bridge_pong', { ts: Date.now(), tabOpen: tabPorts.size > 0 }, msg.reqId);
      }
    }
  };

  sock.onerror = () => {
    if (sock !== ws) return;
    lastError = 'Unable to connect to local parser (check port and WS token).';
  };

  sock.onclose = () => {
    if (sock !== ws) return;
    wsConnected = false;
    ws = null;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    scheduleReconnect();
  };
}

async function requestScrape(opts, reqId) {
  if (tabPorts.size === 0) {
    await ensureInventoryTabConnected({ allowHardReload: false });
  }

  for (const port of Array.from(tabPorts)) {
    try {
      if (port.sender?.tab?.id) void protectInventoryTab(port.sender.tab.id);
      port.postMessage({
        type: 'SCRAPE_NOW',
        forceFetch: Boolean(opts?.forceFetch),
        baselineOnly: Boolean(opts?.baselineOnly),
        watchItems,
        reqId: reqId || ''
      });
      return true;
    } catch {
      tabPorts.delete(port);
    }
  }

  const err = {
    code: 'NO_TAB',
    message: 'Open https://account.entropiauniverse.com/account/inventory in a browser tab.',
    ts: Date.now()
  };
  lastError = err.message;
  sendWS('inventory_error', err, reqId);
  return false;
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'my-items-tab') return;
  tabPorts.add(port);
  lastError = '';
  if (port.sender?.tab?.id) {
    void protectInventoryTab(port.sender.tab.id);
  }
  notifyPortWaiters();

  try {
    port.postMessage({
      type: 'SET_WATCH_ITEMS',
      items: watchItems,
      resync: false
    });
  } catch { /* ignore */ }

  port.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === 'INVENTORY_SNAPSHOT') {
      lastError = '';
      if (!msg.payload?.watchedOnly) {
        lastSnapshotMeta = {
          ts: msg.payload.ts,
          carriedCount: msg.payload.carriedCount ?? 0,
          deltaCount: Array.isArray(msg.payload.deltas) ? msg.payload.deltas.length : 0,
          baseline: Boolean(msg.payload.baseline)
        };
        recordFilterStats(msg.auditMeta);
      }
      sendWS('inventory_snapshot', msg.payload, msg.reqId);
    } else if (msg.type === 'INVENTORY_ERROR') {
      lastError = msg.payload?.message || 'Inventory read error.';
      sendWS('inventory_error', msg.payload, msg.reqId);
    }
  });

  port.onDisconnect.addListener(() => {
    tabPorts.delete(port);
  });
});

// Auto-attach on SPA navigation to /account/inventory* (strictly scoped by host_permissions)
if (chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    const url = changeInfo.url || tab?.url || '';
    if (!INVENTORY_URL_REGEX.test(url)) return;
    void protectInventoryTab(tabId);
    if ((changeInfo.status === 'complete' || changeInfo.url) && !hasPortForTab(tabId)) {
      setTimeout(() => {
        if (!hasPortForTab(tabId)) {
          void injectContentScript(tabId);
        }
      }, 250);
    }
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return;

  if (msg.type === 'GET_STATUS') {
    loadConfig()
      .then(async () => {
        await ensureAlarms(false);
        if (!wsConnected && cfg.token) connectWS();
        if (tabPorts.size === 0) {
          await ensureInventoryTabConnected({ allowHardReload: false });
        }
        sendResponse({
          cfg,
          wsConnected,
          tabConnected: tabPorts.size > 0,
          lastSnapshotMeta,
          lastError
        });
      })
      .catch(() => {
        sendResponse({
          cfg,
          wsConnected,
          tabConnected: tabPorts.size > 0,
          lastSnapshotMeta,
          lastError: 'Failed to load bridge configuration.'
        });
      });
    return true;
  }

  if (msg.type === 'SAVE_CONFIG') {
    const next = {
      port: sanitizePort(msg.payload?.port),
      token: String(msg.payload?.token || '').trim()
    };
    chrome.storage.local
      .set(next)
      .then(async () => {
        cfg = next;
        await ensureAlarms(true);
        disconnectWS();
        connectWS();
        if (tabPorts.size === 0) {
          void ensureInventoryTabConnected({ allowHardReload: false });
        }
        sendResponse({ ok: true });
      })
      .catch(() => {
        sendResponse({ ok: false });
      });
    return true;
  }

  if (msg.type === 'FORCE_SCAN') {
    (async () => {
      // Safe mid-hunt path: tab already connected -> normal native refresh, NEVER hard-reload.
      if (tabPorts.size > 0) {
        const ok = await requestScrape({ forceFetch: true, baselineOnly: false });
        sendResponse({ ok, reloaded: false });
        return;
      }

      // Unattached tab (initial setup / SPA nav / frozen tab): try silent inject first,
      // then fall back to hard reload (Ctrl+F5 equivalent) if still not connected.
      const attach = await ensureInventoryTabConnected({ allowHardReload: true });
      if (!attach.connected) {
        const errMsg = 'Open https://account.entropiauniverse.com/account/inventory in a browser tab.';
        lastError = errMsg;
        sendWS('inventory_error', { code: 'NO_TAB', message: errMsg, ts: Date.now() });
        sendResponse({ ok: false, reloaded: false });
        return;
      }

      if (attach.reloaded) {
        // Fresh hard reload triggers initial baseline lock in content.js automatically.
        sendResponse({ ok: true, reloaded: true });
        return;
      }

      const ok = await requestScrape({ forceFetch: true, baselineOnly: false });
      sendResponse({ ok, reloaded: false });
    })().catch(() => {
      sendResponse({ ok: false, reloaded: false });
    });
    return true;
  }

  if (msg.type === 'CLEAR_AUDIT_LOGS') {
    clearAuditLogs().then(() => sendResponse({ ok: true }));
    return true;
  }
});

chrome.alarms.onAlarm.addListener(async () => {
  await loadConfig();
  if (!wsConnected && cfg.token) connectWS();
  const tabs = await findInventoryTabs();
  for (const t of tabs) {
    void protectInventoryTab(t.id);
  }
  if (tabPorts.size === 0 && tabs.length > 0) {
    await ensureInventoryTabConnected({ allowHardReload: false });
  }
});

async function initBridge(forceAlarms = false) {
  await loadConfig();
  await ensureAlarms(forceAlarms);
  connectWS();
  await ensureInventoryTabConnected({ allowHardReload: false });
}

chrome.runtime.onInstalled.addListener(() => { void initBridge(true); });
chrome.runtime.onStartup.addListener(() => { void initBridge(true); });
void initBridge(false);