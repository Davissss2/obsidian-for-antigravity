const fs = require('fs');
const { PLUGIN_VERSION } = require('./version');

const APP_RESOURCE_URI = 'ui://obsidian/hub.html';
const APP_MIME_TYPE = 'text/html;profile=mcp-app';

/**
 * Self-contained single-document MCP App (SEP-1865 + com.google.antigravity/ui)
 * Renders natively in Antigravity App (2.0) side pane (aux_pane), left sidebar (global),
 * and inline conversation cards. Zero external scripts/styles (strict default-src 'none' CSP).
 */
function getMcpAppHtml() {
  const overridePath = process.env.OBSIDIAN_MCP_APP_HTML;
  if (overridePath && fs.existsSync(overridePath)) {
    try {
      return fs.readFileSync(overridePath, 'utf8');
    } catch (e) {}
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Obsidian Brain</title>
<style>
  :root {
    --bg: var(--color-background-primary, #0f1117);
    --bg2: var(--color-background-secondary, #171a23);
    --bg3: var(--color-background-tertiary, #1f2430);
    --fg: var(--color-text-primary, #e6e8ef);
    --fg2: var(--color-text-secondary, #9aa3b2);
    --fg3: var(--color-text-tertiary, #6d7687);
    --border: var(--color-border-primary, #2a3040);
    --accent: var(--color-ring-primary, #8b5cf6);
    --ok: var(--color-text-success, #34d399);
    --warn: var(--color-text-warning, #fbbf24);
    --danger: var(--color-text-danger, #f87171);
    --font: var(--font-sans, system-ui, -apple-system, Segoe UI, sans-serif);
  }
  [data-theme="light"] {
    --bg: var(--color-background-primary, #ffffff);
    --bg2: var(--color-background-secondary, #f5f6fa);
    --bg3: var(--color-background-tertiary, #eceef5);
    --fg: var(--color-text-primary, #171923);
    --fg2: var(--color-text-secondary, #4a5568);
    --fg3: var(--color-text-tertiary, #718096);
    --border: var(--color-border-primary, #d8dde8);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    background: var(--bg); color: var(--fg);
    font-family: var(--font); font-size: 13px; line-height: 1.45;
    min-height: 100%;
  }
  .shell { display: flex; flex-direction: column; min-height: 100vh; }
  header {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 14px; border-bottom: 1px solid var(--border); background: var(--bg2);
    position: sticky; top: 0; z-index: 10;
  }
  .brand { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); }
  .vault-tag { font-size: 11px; color: var(--fg2); background: var(--bg3); padding: 2px 7px; border-radius: 999px; border: 1px solid var(--border); }
  .hdr-actions { display: flex; gap: 6px; flex-wrap: wrap; }
  button {
    appearance: none; border: 1px solid var(--border); background: var(--bg3); color: var(--fg);
    padding: 5px 10px; border-radius: 6px; font-size: 12px; cursor: pointer; font-family: inherit;
    transition: border-color .15s, opacity .15s;
  }
  button:hover { border-color: var(--accent); }
  button.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
  button.danger { border-color: var(--danger); color: var(--danger); }
  button:disabled { opacity: .5; cursor: default; }
  nav.tabs {
    display: flex; gap: 4px; padding: 8px 14px 0; border-bottom: 1px solid var(--border);
    background: var(--bg2); overflow-x: auto;
  }
  nav.tabs button {
    border: none; border-bottom: 2px solid transparent; border-radius: 0;
    background: transparent; color: var(--fg2); padding: 7px 10px; font-weight: 500;
  }
  nav.tabs button.active { color: var(--fg); border-bottom-color: var(--accent); }
  main { padding: 14px; flex: 1; display: flex; flex-direction: column; gap: 12px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 8px; }
  .kpi {
    background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px;
  }
  .kpi .val { font-size: 20px; font-weight: 700; }
  .kpi .lbl { font-size: 11px; color: var(--fg2); text-transform: uppercase; letter-spacing: .04em; }
  .card {
    background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; padding: 12px;
  }
  .card h3 { margin: 0 0 8px; font-size: 13px; display: flex; justify-content: space-between; align-items: center; }
  .list { display: flex; flex-direction: column; gap: 6px; }
  .row {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 8px 10px; border-radius: 6px; background: var(--bg); border: 1px solid var(--border);
  }
  .row:hover { border-color: var(--accent); }
  .row-main { min-width: 0; flex: 1; cursor: pointer; }
  .row-title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row-sub { font-size: 11px; color: var(--fg2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pill {
    font-size: 10px; padding: 2px 6px; border-radius: 999px; background: var(--bg3);
    color: var(--fg2); border: 1px solid var(--border); white-space: nowrap;
  }
  .pill.warn { color: var(--warn); border-color: var(--warn); }
  .pill.ok { color: var(--ok); border-color: var(--ok); }
  input, textarea, select {
    width: 100%; background: var(--bg); color: var(--fg); border: 1px solid var(--border);
    border-radius: 6px; padding: 7px 9px; font-family: inherit; font-size: 12px;
  }
  textarea { min-height: 74px; resize: vertical; }
  .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px; }
  .toolbar { display: flex; gap: 8px; align-items: center; }
  .preview {
    white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px; max-height: 300px; overflow: auto; background: var(--bg);
    border: 1px solid var(--border); border-radius: 6px; padding: 10px;
  }
  canvas#graph {
    width: 100%; height: 360px; display: block; border-radius: 6px;
    background: var(--bg); border: 1px solid var(--border); cursor: pointer;
  }
  .legend { display: flex; gap: 10px; flex-wrap: wrap; font-size: 11px; color: var(--fg2); margin-top: 6px; }
  .legend span::before { content: ""; display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; vertical-align: middle; background: var(--c); }
  .toast {
    position: fixed; bottom: 12px; right: 12px; background: var(--bg3); color: var(--fg);
    border: 1px solid var(--accent); padding: 7px 12px; border-radius: 6px; font-size: 12px;
    display: none; z-index: 50;
  }
  .muted { color: var(--fg2); font-size: 12px; }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="shell">
  <header>
    <div class="brand">
      <span class="dot"></span>
      <span>Obsidian Brain</span>
      <span id="vaultBadge" class="vault-tag">v${PLUGIN_VERSION}</span>
    </div>
    <div class="hdr-actions">
      <button id="btnSync">Sync</button>
      <button id="btnRefresh">Refresh</button>
    </div>
  </header>

  <nav class="tabs" id="tabBar">
    <button data-tab="overview" class="active">Overview</button>
    <button data-tab="graph">Graph</button>
    <button data-tab="memories">Memories</button>
    <button data-tab="projects">Projects</button>
    <button data-tab="hygiene">Hygiene</button>
    <button data-tab="scope">Scope Pool</button>
  </nav>

  <main id="content">
    <div class="muted">Connecting to Antigravity host...</div>
  </main>
</div>
<div id="toast" class="toast"></div>

<script>
(function () {
  const APP_VERSION = ${JSON.stringify(PLUGIN_VERSION)};
  let nextRpcId = 1;
  const pending = new Map();
  let hostCapabilities = {};
  let activeTab = 'overview';
  let state = null;
  let searchQuery = '';
  let selectedNote = null;
  let graphNodes = [];
  let graphEdges = [];

  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.style.display = 'none'; }, 2600);
  }

  function applyHostContext(ctx) {
    if (!ctx) return;
    if (ctx.theme) {
      document.documentElement.setAttribute('data-theme', ctx.theme);
    }
    const vars = ctx.styles && ctx.styles.variables;
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        if (typeof v === 'string') document.documentElement.style.setProperty(k, v);
      }
    }
  }

  function postRpc(payload) {
    window.parent.postMessage(payload, '*');
  }

  function sendRequest(method, params) {
    const id = nextRpcId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      postRpc({ jsonrpc: '2.0', id, method, params: params || {} });
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error('RPC timeout: ' + method));
        }
      }, 15000);
    });
  }

  function sendNotification(method, params) {
    postRpc({ jsonrpc: '2.0', method, params: params || {} });
  }

  async function callUiAction(action, extra) {
    const res = await sendRequest('tools/call', {
      name: 'obsidian_ui_action',
      arguments: Object.assign({ action }, extra || {}),
    });
    if (res && res.isError) {
      const msg = res.content && res.content[0] ? res.content[0].text : 'Action failed';
      throw new Error(msg);
    }
    if (res && res.structuredContent) return res.structuredContent;
    const txt = res && res.content && res.content[0] ? res.content[0].text : '{}';
    try { return JSON.parse(txt); } catch (e) { return { text: txt }; }
  }

  async function attachNoteToPrompt(title, content) {
    if (!hostCapabilities.updateModelContext) return;
    await sendRequest('ui/update-model-context', {
      content: [{
        type: 'text',
        text: '[Obsidian Note: ' + title + ']\\n' + String(content || '').slice(0, 3500),
        _meta: { 'com.google.antigravity/ui': { label: title } },
      }],
    });
    toast('Attached "' + title + '" to next prompt');
  }

  function notifySize() {
    try {
      const h = Math.min(Math.max(document.body.scrollHeight, 320), 780);
      sendNotification('ui/notifications/size-changed', { height: h });
    } catch (e) {}
  }

  function ingestToolResult(result) {
    if (!result) return;
    if (result.structuredContent) {
      state = result.structuredContent;
    } else if (result.content && result.content[0] && result.content[0].text) {
      try { state = JSON.parse(result.content[0].text); } catch (e) {}
    }
    if (state && state.vaultName) {
      document.getElementById('vaultBadge').textContent = state.vaultName + ' · v' + (state.version || APP_VERSION);
    }
    render();
  }

  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;

    if (msg.id !== undefined && !msg.method) {
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message || 'RPC error'));
        else entry.resolve(msg.result);
      }
      return;
    }

    if (msg.method === 'ping' && msg.id !== undefined) {
      postRpc({ jsonrpc: '2.0', id: msg.id, result: {} });
      return;
    }

    if (msg.method === 'ui/notifications/host-context-changed') {
      applyHostContext(msg.params);
      if (activeTab === 'graph') drawGraph();
      return;
    }

    if (msg.method === 'ui/notifications/tool-result') {
      ingestToolResult(msg.params);
      return;
    }
  });

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  async function openNotePreview(notePath, title) {
    try {
      const data = await callUiAction('read_note', { notePath });
      selectedNote = { title: title || data.title || notePath, relPath: data.relPath || notePath, content: data.content || '' };
      render();
    } catch (e) {
      toast(e.message);
    }
  }

  function renderOverview(root) {
    const s = state.stats || {};
    const kiCount = (state.nativeKnowledgeItems || []).length;
    const hygiene = state.hygiene || {};
    root.innerHTML =
      '<div class="kpis">' +
        '<div class="kpi"><div class="val">' + (s.memories || 0) + '</div><div class="lbl">Memories</div></div>' +
        '<div class="kpi"><div class="val">' + (s.skills || 0) + '</div><div class="lbl">Skills</div></div>' +
        '<div class="kpi"><div class="val">' + (s.projects || 0) + '</div><div class="lbl">Projects</div></div>' +
        '<div class="kpi"><div class="val">' + (s.sessions || 0) + '</div><div class="lbl">Sessions</div></div>' +
        '<div class="kpi"><div class="val">' + kiCount + '</div><div class="lbl">Native KIs</div></div>' +
      '</div>' +
      '<div class="grid-2">' +
        '<div class="card"><h3>Recent Memories <span class="pill">' + (state.memories || []).length + '</span></h3><div class="list" id="ovMems"></div></div>' +
        '<div class="card"><h3>Vault Hygiene & KI Bridge</h3>' +
          '<div class="list">' +
            '<div class="row"><div class="row-main"><div class="row-title">Near-duplicates</div><div class="row-sub">Jaccard >= 72% across 00_Agente/Memorias</div></div><span class="pill ' + ((hygiene.duplicates || []).length ? 'warn' : 'ok') + '">' + (hygiene.duplicates || []).length + '</span></div>' +
            '<div class="row"><div class="row-main"><div class="row-title">Stale orphans</div><div class="row-sub">Unlinked notes older than 120d</div></div><span class="pill">' + (hygiene.staleOrphans || []).length + '</span></div>' +
            '<div class="row"><div class="row-main"><div class="row-title">Native KI overlaps</div><div class="row-sub">Across App / IDE / CLI knowledge dirs</div></div><span class="pill">' + (hygiene.nativeKiOverlaps || []).length + '</span></div>' +
          '</div>' +
        '</div>' +
      '</div>';

    const list = root.querySelector('#ovMems');
    const mems = (state.memories || []).slice(0, 6);
    if (!mems.length) {
      list.innerHTML = '<div class="muted">No memories yet.</div>';
      return;
    }
    for (const m of mems) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML =
        '<div class="row-main"><div class="row-title">' + esc(m.title) + '</div><div class="row-sub">' + esc(m.summary || m.relPath) + '</div></div>' +
        (m.project ? '<span class="pill">' + esc(m.project) + '</span>' : '');
      row.querySelector('.row-main').onclick = () => { activeTab = 'memories'; updateTabButtons(); openNotePreview(m.relPath, m.title); };
      list.appendChild(row);
    }
  }

  function renderMemories(root) {
    const canAttach = !!hostCapabilities.updateModelContext;
    const filtered = (state.memories || []).filter((m) => {
      if (!searchQuery) return true;
      const q = searchQuery.toLowerCase();
      return (m.title || '').toLowerCase().includes(q) || (m.summary || '').toLowerCase().includes(q) || (m.project || '').toLowerCase().includes(q);
    });

    root.innerHTML =
      '<div class="toolbar">' +
        '<input id="memSearch" placeholder="Filter memories by title, summary, or project..." value="' + esc(searchQuery) + '" />' +
        '<button id="btnToggleNew" class="primary">+ Memory</button>' +
      '</div>' +
      '<div id="newMemForm" class="card hidden">' +
        '<h3>Save Technical Memory</h3>' +
        '<div class="list">' +
          '<input id="nmTitle" placeholder="Title (e.g. Postgres Pool Timeout Fix)" />' +
          '<input id="nmProj" placeholder="Project (optional)" />' +
          '<input id="nmSummary" placeholder="1-line summary" />' +
          '<textarea id="nmContent" placeholder="Root cause & fix (Markdown, supports [[wikilinks]])"></textarea>' +
          '<div class="toolbar"><button id="btnSaveMem" class="primary">Save to Vault</button><button id="btnCancelMem">Cancel</button></div>' +
        '</div>' +
      '</div>' +
      (selectedNote ? (
        '<div class="card">' +
          '<h3><span>' + esc(selectedNote.title) + '</span><span class="hdr-actions">' +
            (canAttach ? '<button id="btnAttach" class="primary">Attach to Prompt</button>' : '') +
            '<button id="btnOpenObs">Open in Obsidian</button>' +
            '<button id="btnClosePrev">Close</button>' +
          '</span></h3>' +
          '<div class="preview">' + esc(selectedNote.content) + '</div>' +
        '</div>'
      ) : '') +
      '<div class="list" id="memList"></div>';

    root.querySelector('#memSearch').oninput = (e) => { searchQuery = e.target.value; renderMemories(root); };
    const form = root.querySelector('#newMemForm');
    root.querySelector('#btnToggleNew').onclick = () => form.classList.toggle('hidden');
    root.querySelector('#btnCancelMem').onclick = () => form.classList.add('hidden');
    root.querySelector('#btnSaveMem').onclick = async () => {
      const title = root.querySelector('#nmTitle').value.trim();
      const content = root.querySelector('#nmContent').value.trim();
      if (!title || !content) return toast('Title and content required');
      try {
        state = await callUiAction('save_memory', {
          title,
          project: root.querySelector('#nmProj').value.trim() || undefined,
          summary: root.querySelector('#nmSummary').value.trim() || title,
          content,
        });
        toast('Memory saved');
        render();
      } catch (e) { toast(e.message); }
    };

    if (selectedNote) {
      const btnA = root.querySelector('#btnAttach');
      if (btnA) btnA.onclick = () => attachNoteToPrompt(selectedNote.title, selectedNote.content);
      root.querySelector('#btnOpenObs').onclick = async () => {
        try { await callUiAction('open_obsidian', { notePath: selectedNote.relPath }); toast('Opened in Obsidian'); } catch (e) { toast(e.message); }
      };
      root.querySelector('#btnClosePrev').onclick = () => { selectedNote = null; render(); };
    }

    const list = root.querySelector('#memList');
    if (!filtered.length) {
      list.innerHTML = '<div class="muted">No matching memories.</div>';
      return;
    }
    for (const m of filtered.slice(0, 60)) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML =
        '<div class="row-main"><div class="row-title">' + esc(m.title) + '</div><div class="row-sub">' + esc(m.summary || '') + '</div></div>' +
        '<span class="pill">' + esc(m.updated || m.category || 'note') + '</span>';
      row.querySelector('.row-main').onclick = () => openNotePreview(m.relPath, m.title);
      list.appendChild(row);
    }
  }

  function renderProjects(root) {
    const projects = state.projects || [];
    root.innerHTML =
      '<div class="card"><h3>Add Project Antipattern</h3>' +
        '<div class="toolbar">' +
          '<input id="apProj" placeholder="Project name" style="max-width:180px" value="' + esc((projects[0] && projects[0].name) || '') + '" />' +
          '<input id="apRule" placeholder="Forbidden pattern / rule..." />' +
          '<button id="btnAddAp" class="primary">Add</button>' +
        '</div>' +
      '</div>' +
      '<div class="list" id="projList"></div>';

    root.querySelector('#btnAddAp').onclick = async () => {
      const project = root.querySelector('#apProj').value.trim();
      const rule = root.querySelector('#apRule').value.trim();
      if (!project || !rule) return toast('Project and rule required');
      try {
        state = await callUiAction('add_antipattern', { project, rule });
        toast('Antipattern saved');
        render();
      } catch (e) { toast(e.message); }
    };

    const list = root.querySelector('#projList');
    if (!projects.length) {
      list.innerHTML = '<div class="muted">No registered projects in 02_Proyectos/.</div>';
      return;
    }
    for (const p of projects) {
      const card = document.createElement('div');
      card.className = 'card';
      const aps = p.antipatterns || [];
      card.innerHTML =
        '<h3><span>' + esc(p.name) + '</span><span class="pill">' + esc(p.stack || 'project') + '</span></h3>' +
        (aps.length
          ? '<div class="list">' + aps.slice(0, 5).map((a) => '<div class="row"><div class="row-sub">' + esc(a) + '</div></div>').join('') + '</div>'
          : '<div class="muted">No antipatterns recorded.</div>');
      list.appendChild(card);
    }
  }

  function renderHygiene(root) {
    const h = state.hygiene || { duplicates: [], staleOrphans: [], brokenRefs: [], nativeKiOverlaps: [] };
    root.innerHTML =
      '<div class="toolbar">' +
        '<button id="btnAudit">Re-run Audit</button>' +
        '<button id="btnArchive" class="danger"' + ((h.duplicates || []).length ? '' : ' disabled') + '>Safe Archive Duplicates (' + (h.duplicates || []).length + ')</button>' +
      '</div>' +
      '<div class="grid-2">' +
        '<div class="card"><h3>Duplicate Candidates (' + (h.duplicates || []).length + ')</h3><div class="list" id="hyDups"></div></div>' +
        '<div class="card"><h3>Native KI Overlaps (' + (h.nativeKiOverlaps || []).length + ')</h3><div class="list" id="hyKis"></div></div>' +
      '</div>' +
      '<div class="card"><h3>Stale Unlinked Notes (' + (h.staleOrphans || []).length + ')</h3><div class="list" id="hyOrph"></div></div>';

    root.querySelector('#btnAudit').onclick = async () => {
      try { state = await callUiAction('consolidate', { dryRun: true }); toast('Audit complete'); render(); } catch (e) { toast(e.message); }
    };
    root.querySelector('#btnArchive').onclick = async () => {
      try { state = await callUiAction('consolidate', { dryRun: false, archive: true }); toast('Duplicates moved to 99_Archivo/Memorias/'); render(); } catch (e) { toast(e.message); }
    };

    const dups = root.querySelector('#hyDups');
    dups.innerHTML = (h.duplicates || []).length
      ? h.duplicates.map((d) => '<div class="row"><div class="row-main"><div class="row-title">' + esc(d.duplicate) + '</div><div class="row-sub">Keep: ' + esc(d.keep) + '</div></div><span class="pill warn">' + Math.round(d.similarity * 100) + '%</span></div>').join('')
      : '<div class="muted">Clean — no duplicates detected.</div>';

    const kis = root.querySelector('#hyKis');
    kis.innerHTML = (h.nativeKiOverlaps || []).length
      ? h.nativeKiOverlaps.map((k) => '<div class="row"><div class="row-main"><div class="row-title">' + esc(k.vaultNote) + '</div><div class="row-sub">KI: ' + esc(k.nativeKi) + ' (' + esc(k.surface) + ')</div></div><span class="pill">' + Math.round(k.similarity * 100) + '%</span></div>').join('')
      : '<div class="muted">No overlapping native KIs.</div>';

    const orph = root.querySelector('#hyOrph');
    orph.innerHTML = (h.staleOrphans || []).length
      ? h.staleOrphans.slice(0, 15).map((o) => '<div class="row"><div class="row-main"><div class="row-title">' + esc(o.title) + '</div><div class="row-sub">' + esc(o.relPath) + '</div></div><span class="pill">' + esc(o.lastModified) + '</span></div>').join('')
      : '<div class="muted">No stale orphan notes.</div>';
  }

  function renderScope(root) {
    const sc = state.scope || {};
    const routes = sc.routes || [];
    const poolSkills = sc.poolSkills || [];
    const poolPlugins = sc.poolPlugins || [];
    root.innerHTML =
      '<div class="kpis">' +
        '<div class="kpi"><div class="val">' + routes.length + '</div><div class="lbl">Workspace Routes</div></div>' +
        '<div class="kpi"><div class="val">' + poolSkills.length + '</div><div class="lbl">Pool Skills</div></div>' +
        '<div class="kpi"><div class="val">' + poolPlugins.length + '</div><div class="lbl">Pool MCPs</div></div>' +
        '<div class="kpi"><div class="val">' + (sc.triggers || []).length + '</div><div class="lbl">Intent Triggers</div></div>' +
      '</div>' +
      '<div class="card"><h3>Scoped Folders</h3><div class="list">' +
        (routes.length
          ? routes.map((r) => '<div class="row"><div class="row-main"><div class="row-title">' + esc(r.id || (r.match && r.match[0]) || 'route') + '</div><div class="row-sub">' + esc((r.match || []).join(', ')) + '</div></div><span class="pill">' + ((r.mandatorySkills || []).length) + ' mandatory</span></div>').join('')
          : '<div class="muted">No workspace scope routes configured.</div>') +
      '</div></div>';
  }

  function layoutGraph() {
    const g = state && state.graph ? state.graph : { nodes: [], edges: [] };
    const nodes = (g.nodes || []).slice(0, 90);
    const idSet = new Set(nodes.map((n) => n.id));
    graphEdges = (g.edges || []).filter((e) => idSet.has(e.source) && idSet.has(e.target));

    const W = 720, H = 360, cx = W / 2, cy = H / 2;
    graphNodes = nodes.map((n, i) => {
      const a = (i / Math.max(nodes.length, 1)) * Math.PI * 2;
      const r = n.type === 'hub' ? 0 : 75 + (i % 3) * 55;
      return Object.assign({}, n, { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, vx: 0, vy: 0 });
    });

    const idx = new Map(graphNodes.map((n) => [n.id, n]));
    for (let iter = 0; iter < 45; iter++) {
      for (let i = 0; i < graphNodes.length; i++) {
        for (let j = i + 1; j < graphNodes.length; j++) {
          const a = graphNodes[i], b = graphNodes[j];
          const dx = b.x - a.x || 0.1, dy = b.y - a.y || 0.1;
          const d2 = dx * dx + dy * dy + 16;
          const f = 900 / d2;
          a.vx -= dx * f; a.vy -= dy * f;
          b.vx += dx * f; b.vy += dy * f;
        }
      }
      for (const e of graphEdges) {
        const a = idx.get(e.source), b = idx.get(e.target);
        if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        a.vx += dx * 0.015; a.vy += dy * 0.015;
        b.vx -= dx * 0.015; b.vy -= dy * 0.015;
      }
      for (const n of graphNodes) {
        n.vx = (n.vx + (cx - n.x) * 0.01) * 0.72;
        n.vy = (n.vy + (cy - n.y) * 0.01) * 0.72;
        n.x = Math.max(24, Math.min(W - 24, n.x + n.vx));
        n.y = Math.max(24, Math.min(H - 24, n.y + n.vy));
      }
    }
  }

  function drawGraph() {
    const canvas = document.getElementById('graph');
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, rect.width || 680);
    const h = 360;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    const sx = w / 720, sy = h / 360;
    const colors = { hub: '#a78bfa', memory: '#38bdf8', skill: '#34d399', project: '#fbbf24', session: '#f472b6', other: '#94a3b8' };
    const idx = new Map(graphNodes.map((n) => [n.id, n]));

    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.lineWidth = 1;
    for (const e of graphEdges) {
      const a = idx.get(e.source), b = idx.get(e.target);
      if (!a || !b) continue;
      ctx.beginPath();
      ctx.moveTo(a.x * sx, a.y * sy);
      ctx.lineTo(b.x * sx, b.y * sy);
      ctx.stroke();
    }

    const fg = getComputedStyle(document.documentElement).getPropertyValue('--fg').trim() || '#e6e8ef';
    ctx.font = '10px system-ui, sans-serif';
    for (const n of graphNodes) {
      const x = n.x * sx, y = n.y * sy;
      const r = n.type === 'hub' ? 8 : 5;
      ctx.fillStyle = colors[n.type] || colors.other;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = fg;
      ctx.fillText(String(n.label || n.id).slice(0, 22), x + r + 3, y + 3);
    }
  }

  function renderGraphTab(root) {
    root.innerHTML =
      '<div class="card"><h3>Knowledge Graph <span class="pill">' + (graphNodes.length || ((state.graph && state.graph.nodes) || []).length) + ' nodes</span></h3>' +
        '<canvas id="graph"></canvas>' +
        '<div class="legend">' +
          '<span style="--c:#a78bfa">Hub</span>' +
          '<span style="--c:#38bdf8">Memory</span>' +
          '<span style="--c:#34d399">Skill</span>' +
          '<span style="--c:#fbbf24">Project</span>' +
          '<span style="--c:#f472b6">Session</span>' +
        '</div>' +
      '</div>';
    layoutGraph();
    requestAnimationFrame(drawGraph);
    const canvas = root.querySelector('#graph');
    canvas.onclick = (ev) => {
      const rect = canvas.getBoundingClientRect();
      const x = ((ev.clientX - rect.left) / rect.width) * 720;
      const y = ((ev.clientY - rect.top) / rect.height) * 360;
      let hit = null, best = 18;
      for (const n of graphNodes) {
        const d = Math.hypot(n.x - x, n.y - y);
        if (d < best) { best = d; hit = n; }
      }
      if (hit && hit.path) {
        activeTab = 'memories';
        updateTabButtons();
        openNotePreview(hit.path, hit.label || hit.id);
      }
    };
  }

  function updateTabButtons() {
    document.querySelectorAll('#tabBar button').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === activeTab);
    });
  }

  function render() {
    const root = document.getElementById('content');
    if (!state) {
      root.innerHTML = '<div class="muted">Loading vault snapshot...</div>';
      return;
    }
    if (activeTab === 'overview') renderOverview(root);
    else if (activeTab === 'graph') renderGraphTab(root);
    else if (activeTab === 'memories') renderMemories(root);
    else if (activeTab === 'projects') renderProjects(root);
    else if (activeTab === 'hygiene') renderHygiene(root);
    else if (activeTab === 'scope') renderScope(root);
    notifySize();
  }

  document.querySelectorAll('#tabBar button').forEach((b) => {
    b.onclick = () => { activeTab = b.dataset.tab; updateTabButtons(); render(); };
  });

  document.getElementById('btnRefresh').onclick = async () => {
    try { state = await callUiAction('refresh'); toast('Refreshed'); render(); } catch (e) { toast(e.message); }
  };
  document.getElementById('btnSync').onclick = async () => {
    try { state = await callUiAction('sync_now'); toast('Vault & KIs synced'); render(); } catch (e) { toast(e.message); }
  };

  async function boot() {
    try {
      const initRes = await sendRequest('ui/initialize', {
        appInfo: { name: 'Obsidian Brain', version: APP_VERSION },
        appCapabilities: {},
        protocolVersion: '2026-01-26',
      });
      if (initRes) {
        hostCapabilities = initRes.hostCapabilities || {};
        applyHostContext(initRes.hostContext);
      }
      sendNotification('ui/notifications/initialized', {});
      if (!state) {
        try {
          state = await callUiAction('refresh');
          render();
        } catch (e) {}
      }
    } catch (e) {
      document.getElementById('content').innerHTML = '<div class="muted">Standalone preview (no MCP Apps host detected).</div>';
    }
  }

  boot();
})();
</script>
</body>
</html>`;
}

module.exports = {
  APP_RESOURCE_URI,
  APP_MIME_TYPE,
  getMcpAppHtml,
};
