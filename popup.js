// Entropic Tracker Bridge v0.1.4 - Popup Controller (Status + RAM Live Feed)

const AUDIT_STORAGE_KEY = 'wsAuditState';

let activeTab = 'status';
let feedPaused = false;
let currentPort = 47391;
let auditState = {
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

const el = {
  tabStatus: document.getElementById('tabStatus'),
  tabFeed: document.getElementById('tabFeed'),
  paneStatus: document.getElementById('paneStatus'),
  paneFeed: document.getElementById('paneFeed'),
  dotWs: document.getElementById('dotWs'),
  lblWs: document.getElementById('lblWs'),
  dotTab: document.getElementById('dotTab'),
  lblTab: document.getElementById('lblTab'),
  lblSnap: document.getElementById('lblSnap'),
  inpToken: document.getElementById('inpToken'),
  inpPort: document.getElementById('inpPort'),
  btnSave: document.getElementById('btnSave'),
  btnScan: document.getElementById('btnScan'),
  msg: document.getElementById('msg'),
  feedEndpoint: document.getElementById('feedEndpoint'),
  statFrames: document.getElementById('statFrames'),
  statFilter: document.getElementById('statFilter'),
  chkHidePong: document.getElementById('chkHidePong'),
  chkTxOnly: document.getElementById('chkTxOnly'),
  btnPause: document.getElementById('btnPause'),
  btnClear: document.getElementById('btnClear'),
  feedList: document.getElementById('feedList')
};

function formatBytes(n) {
  if (!n || n < 1024) return `${n || 0} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(ms) {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms3 = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms3}`;
}

function updateEndpointLabel() {
  el.feedEndpoint.textContent = `ws://127.0.0.1:${currentPort}/ws?role=bridge&token=[REDACTED] · RAM only`;
}

function renderStatus(st) {
  if (!st) return;

  if (st.cfg && st.cfg.port) {
    currentPort = st.cfg.port;
    updateEndpointLabel();
  }

  el.dotWs.className = 'dot' + (st.wsConnected ? ' ok' : '');
  el.lblWs.textContent = st.wsConnected ? 'connected' : 'disconnected';
  el.dotTab.className = 'dot' + (st.tabConnected ? ' ok' : '');
  el.lblTab.textContent = st.tabConnected ? 'detected' : 'not detected';

  if (st.lastSnapshotMeta) {
    const t = new Date(st.lastSnapshotMeta.ts).toLocaleTimeString();
    const carried = st.lastSnapshotMeta.carriedCount ?? 0;
    const detail = st.lastSnapshotMeta.baseline
      ? 'baseline locked'
      : `${st.lastSnapshotMeta.deltaCount ?? 0} delta(s)`;
    el.lblSnap.textContent = `Last scan ${t} • ${carried} CARRIED • ${detail}`;
    el.lblSnap.style.color = '#38bdf8';
  }

  if (st.lastError) {
    el.msg.className = 'err';
    el.msg.textContent = st.lastError;
  } else if (st.wsConnected) {
    el.msg.className = 'okMsg';
    el.msg.textContent = 'Ready to relay CARRIED diffs to Entropic Parser.';
  } else {
    el.msg.className = '';
    el.msg.textContent = '';
  }
}

function matchesFilters(entry) {
  if (el.chkHidePong.checked && entry.type === 'bridge_pong') return false;
  if (el.chkTxOnly.checked && entry.dir !== 'TX') return false;
  return true;
}

function buildLogRow(entry) {
  const item = document.createElement('div');
  item.className = 'logItem';

  const head = document.createElement('div');
  head.className = 'logHead';

  const dir = document.createElement('span');
  dir.className = 'dirBadge ' + (entry.dir === 'TX' ? 'tx' : 'rx');
  dir.textContent = entry.dir;

  const type = document.createElement('span');
  type.className = 'logType';
  type.textContent = entry.type;

  const meta = document.createElement('span');
  meta.className = 'logMeta';
  meta.textContent = `${formatTime(entry.ts)} · ${formatBytes(entry.bytes)}${entry.truncated ? ' (trunc)' : ''}`;

  const copyBtn = document.createElement('button');
  copyBtn.className = 'copyBtn';
  copyBtn.textContent = 'Copy';
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(entry.payload || '');
      copyBtn.textContent = 'OK';
      setTimeout(() => { copyBtn.textContent = 'Copy'; }, 800);
    } catch { /* ignore */ }
  });

  head.append(dir, type, meta, copyBtn);

  const payload = document.createElement('div');
  payload.className = 'logPayload';
  payload.textContent = entry.payload || '';

  item.append(head, payload);
  return item;
}

function renderAudit() {
  const s = auditState.stats || {};
  el.statFrames.textContent = `TX: ${s.totalTx || 0} (${formatBytes(s.bytesTx)}) · RX: ${s.totalRx || 0} (${formatBytes(s.bytesRx)})`;
  el.statFilter.textContent = `Filtered locally: ${s.lastExcludedRows || 0} non-CARRIED rows · ${s.canceledTransfers || 0} internal transfers`;

  const logs = Array.isArray(auditState.logs) ? auditState.logs : [];
  const filtered = logs.filter(matchesFilters);

  el.feedList.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'feedEmpty';
    empty.textContent = logs.length === 0
      ? 'No local WebSocket frames yet.'
      : 'All buffered frames are hidden by active filters.';
    el.feedList.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (let i = filtered.length - 1; i >= 0; i--) {
    frag.appendChild(buildLogRow(filtered[i]));
  }
  el.feedList.appendChild(frag);
}

async function loadAuditFromSession() {
  if (!chrome.storage || !chrome.storage.session) return;
  try {
    const res = await chrome.storage.session.get(AUDIT_STORAGE_KEY);
    if (res && res[AUDIT_STORAGE_KEY]) {
      auditState = res[AUDIT_STORAGE_KEY];
    }
    renderAudit();
  } catch { /* ignore */ }
}

function setTab(tab) {
  activeTab = tab;
  el.tabStatus.classList.toggle('active', tab === 'status');
  el.tabFeed.classList.toggle('active', tab === 'feed');
  el.paneStatus.classList.toggle('active', tab === 'status');
  el.paneFeed.classList.toggle('active', tab === 'feed');
  if (tab === 'feed') {
    void loadAuditFromSession();
  }
}

function refreshStatus(fillInputs = false) {
  chrome.runtime.sendMessage({ type: 'GET_STATUS' }, (st) => {
    if (chrome.runtime.lastError || !st) return;
    if (fillInputs && st.cfg) {
      el.inpToken.value = st.cfg.token || '';
      el.inpPort.value = st.cfg.port || 47391;
    }
    renderStatus(st);
  });
}

el.tabStatus.addEventListener('click', () => setTab('status'));
el.tabFeed.addEventListener('click', () => setTab('feed'));
el.chkHidePong.addEventListener('change', renderAudit);
el.chkTxOnly.addEventListener('change', renderAudit);

el.btnPause.addEventListener('click', () => {
  feedPaused = !feedPaused;
  el.btnPause.textContent = feedPaused ? 'Resume' : 'Pause';
  el.btnPause.classList.toggle('warn', feedPaused);
  if (!feedPaused) {
    void loadAuditFromSession();
  }
});

el.btnClear.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'CLEAR_AUDIT_LOGS' }, () => {
    if (chrome.runtime.lastError) return;
    auditState.logs = [];
    renderAudit();
  });
});

el.btnSave.addEventListener('click', () => {
  const payload = {
    token: el.inpToken.value.trim(),
    port: Number(el.inpPort.value) || 47391
  };
  chrome.runtime.sendMessage({ type: 'SAVE_CONFIG', payload }, () => {
    if (chrome.runtime.lastError) return;
    setTimeout(() => refreshStatus(false), 450);
  });
});

el.btnScan.addEventListener('click', () => {
  el.btnScan.disabled = true;
  el.btnScan.textContent = 'Scanning...';
  chrome.runtime.sendMessage({ type: 'FORCE_SCAN' }, (res) => {
    el.btnScan.disabled = false;
    el.btnScan.textContent = 'Scan Now';
    if (chrome.runtime.lastError) return;
    if (res && res.reloaded) {
      el.msg.className = 'okMsg';
      el.msg.textContent = 'Reloaded My Items tab and locking baseline...';
      setTimeout(() => refreshStatus(false), 1200);
      setTimeout(() => refreshStatus(false), 3000);
      return;
    }
    setTimeout(() => refreshStatus(false), 900);
    setTimeout(() => refreshStatus(false), 2200);
  });
});

if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'session' || !changes[AUDIT_STORAGE_KEY]) return;
    const next = changes[AUDIT_STORAGE_KEY].newValue;
    if (!next) return;
    if (feedPaused) {
      auditState.stats = next.stats || auditState.stats;
      el.statFrames.textContent = `TX: ${auditState.stats.totalTx || 0} (${formatBytes(auditState.stats.bytesTx)}) · RX: ${auditState.stats.totalRx || 0} (${formatBytes(auditState.stats.bytesRx)})`;
      return;
    }
    auditState = next;
    if (activeTab === 'feed') {
      renderAudit();
    }
  });
}

refreshStatus(true);
void loadAuditFromSession();