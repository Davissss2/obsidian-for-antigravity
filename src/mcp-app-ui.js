const fs = require('fs');
const { PLUGIN_VERSION } = require('./version');

const APP_RESOURCE_URI = 'ui://obsidian/hub.html';
const APP_MIME_TYPE = 'text/html;profile=mcp-app';

const INLINE_LOGO_SVG = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <linearGradient id="obg" x1="15%" y1="5%" x2="85%" y2="95%">
      <stop offset="0%" stop-color="#C084FC"/>
      <stop offset="50%" stop-color="#8B5CF6"/>
      <stop offset="100%" stop-color="#4F46E5"/>
    </linearGradient>
  </defs>
  <polygon points="12,1.5 19,6.8 15.8,22.2 12,18.2 8.2,22.2 5,6.8" fill="url(#obg)"/>
  <polygon points="12,1.5 19,6.8 12,18.2" fill="#E9D5FF" opacity="0.32"/>
  <line x1="12" y1="6.6" x2="8.4" y2="11.6" stroke="#fff" stroke-width="1" stroke-linecap="round" opacity="0.9"/>
  <line x1="12" y1="6.6" x2="15.6" y2="11.6" stroke="#fff" stroke-width="1" stroke-linecap="round" opacity="0.9"/>
  <line x1="8.4" y1="11.6" x2="12" y2="15.2" stroke="#fff" stroke-width="1" stroke-linecap="round" opacity="0.9"/>
  <line x1="15.6" y1="11.6" x2="12" y2="15.2" stroke="#fff" stroke-width="1" stroke-linecap="round" opacity="0.9"/>
  <circle cx="12" cy="6.6" r="1.45" fill="#fff"/>
  <circle cx="8.4" cy="11.6" r="1.3" fill="#67E8F9"/>
  <circle cx="15.6" cy="11.6" r="1.3" fill="#67E8F9"/>
  <circle cx="12" cy="15.2" r="1.4" fill="#F472B6"/>
</svg>`;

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
    --bg: var(--color-background-primary, #0b0d12);
    --bg2: var(--color-background-secondary, #12151e);
    --bg3: var(--color-background-tertiary, #1a1f2c);
    --fg: var(--color-text-primary, #eef1f7);
    --fg2: var(--color-text-secondary, #98a2b3);
    --fg3: var(--color-text-tertiary, #667085);
    --border: var(--color-border-primary, #252b3b);
    --accent: #8b5cf6;
    --accent-soft: rgba(139, 92, 246, 0.16);
    --accent-hover: #7c3aed;
    --ok: var(--color-text-success, #34d399);
    --warn: var(--color-text-warning, #fbbf24);
    --danger: var(--color-text-danger, #f87171);
    --font: var(--font-sans, Inter, system-ui, -apple-system, Segoe UI, sans-serif);
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  [data-theme="light"] {
    --bg: var(--color-background-primary, #f8f9fc);
    --bg2: var(--color-background-secondary, #ffffff);
    --bg3: var(--color-background-tertiary, #eef1f7);
    --fg: var(--color-text-primary, #111827);
    --fg2: var(--color-text-secondary, #4b5563);
    --fg3: var(--color-text-tertiary, #6b7280);
    --border: var(--color-border-primary, #e2e6ef);
    --accent-soft: rgba(139, 92, 246, 0.1);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    background: var(--bg); color: var(--fg);
    font-family: var(--font); font-size: 13px; line-height: 1.5;
    height: 100%; overflow: hidden;
    -webkit-font-smoothing: antialiased;
  }
  ::-webkit-scrollbar { width: 7px; height: 7px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: var(--border); border-radius: 99px; }
  ::-webkit-scrollbar-thumb:hover { background: var(--fg3); }

  .shell { display: flex; flex-direction: column; height: 100vh; }

  header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 10px 16px; border-bottom: 1px solid var(--border); background: var(--bg2);
    flex-shrink: 0;
  }
  .brand { display: flex; align-items: center; gap: 9px; font-weight: 600; font-size: 14px; letter-spacing: -0.01em; }
  .brand-logo { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 7px; background: var(--accent-soft); border: 1px solid rgba(139,92,246,0.28); }
  .vault-tag {
    font-size: 11px; font-weight: 500; color: var(--fg2); background: var(--bg3);
    padding: 2px 9px; border-radius: 999px; border: 1px solid var(--border);
    display: inline-flex; align-items: center; gap: 6px;
  }
  .live-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 8px var(--ok); }
  .hdr-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }

  button {
    appearance: none; border: 1px solid var(--border); background: var(--bg3); color: var(--fg);
    padding: 6px 11px; border-radius: 7px; font-size: 12px; font-weight: 500; cursor: pointer;
    font-family: inherit; display: inline-flex; align-items: center; gap: 6px;
    transition: background .14s, border-color .14s, color .14s, transform .08s;
  }
  button:focus { outline: none; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  button:hover:not(:disabled) { border-color: var(--accent); background: var(--accent-soft); }
  button:active:not(:disabled) { transform: translateY(0.5px); }
  button.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
  button.primary:hover:not(:disabled) { background: var(--accent-hover); border-color: var(--accent-hover); }
  button.ghost { background: transparent; border-color: transparent; color: var(--fg2); }
  button.ghost:hover:not(:disabled) { background: var(--bg3); color: var(--fg); border-color: var(--border); }
  button.danger { border-color: rgba(248,113,113,0.45); color: var(--danger); background: rgba(248,113,113,0.08); }
  button.danger:hover:not(:disabled) { border-color: var(--danger); background: rgba(248,113,113,0.2); }
  button.danger.armed { background: var(--danger); color: #fff; border-color: var(--danger); }
  button.sm { padding: 4px 8px; font-size: 11px; border-radius: 6px; }
  button.xs { padding: 2px 6px; font-size: 10.5px; border-radius: 5px; }
  button:disabled { opacity: .45; cursor: default; }

  nav.tabs {
    display: flex; gap: 2px; padding: 0 16px; border-bottom: 1px solid var(--border);
    background: var(--bg2); overflow-x: auto; flex-shrink: 0;
  }
  nav.tabs button {
    border: none; border-bottom: 2px solid transparent; border-radius: 0;
    background: transparent; color: var(--fg2); padding: 9px 11px; font-weight: 500; white-space: nowrap;
  }
  nav.tabs button:hover { background: transparent; color: var(--fg); border-color: transparent; }
  nav.tabs button.active { color: var(--fg); border-bottom-color: var(--accent); background: transparent; }
  nav.tabs .tab-badge {
    font-size: 10px; padding: 1px 6px; border-radius: 99px; background: var(--bg3); color: var(--fg2);
  }
  nav.tabs button.active .tab-badge { background: var(--accent-soft); color: #c4b5fd; }

  main {
    flex: 1; min-height: 0; overflow: auto; padding: 16px;
    display: flex; flex-direction: column; gap: 14px;
  }
  main.flush { padding: 12px 16px 14px; overflow: hidden; }

  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; }
  .kpi {
    background: var(--bg2); border: 1px solid var(--border); border-radius: 10px;
    padding: 12px 14px; position: relative; overflow: hidden; cursor: pointer;
    transition: border-color .15s, transform .12s;
  }
  .kpi::before { content: ""; position: absolute; top: 0; left: 0; right: 0; height: 2px; background: var(--kcolor, var(--accent)); opacity: .85; }
  .kpi:hover { border-color: var(--kcolor, var(--accent)); transform: translateY(-1px); }
  .kpi .val { font-size: 21px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.2; }
  .kpi .lbl { font-size: 10.5px; color: var(--fg2); margin-top: 3px; text-transform: uppercase; letter-spacing: .05em; }

  .card {
    background: var(--bg2); border: 1px solid var(--border); border-radius: 10px; padding: 14px;
    display: flex; flex-direction: column; gap: 10px;
  }
  .card h3 {
    margin: 0; font-size: 13px; font-weight: 600;
    display: flex; justify-content: space-between; align-items: center; gap: 8px;
  }
  .list { display: flex; flex-direction: column; gap: 6px; }
  .row {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 8px 10px; border-radius: 8px; background: var(--bg); border: 1px solid var(--border);
    transition: border-color .14s, background .14s;
  }
  .row.clickable { cursor: pointer; }
  .row.clickable:hover, .row.selected { border-color: var(--accent); background: var(--accent-soft); }
  .row-main { min-width: 0; flex: 1; }
  .row-title { font-weight: 600; font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row-sub { font-size: 11.5px; color: var(--fg2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px; }

  .pill {
    font-size: 10.5px; padding: 2px 7px; border-radius: 999px; background: var(--bg3);
    color: var(--fg2); border: 1px solid var(--border); white-space: nowrap; font-weight: 500;
  }
  .pill.accent { color: #c4b5fd; border-color: rgba(139,92,246,0.4); background: var(--accent-soft); }
  .pill.warn { color: var(--warn); border-color: rgba(251,191,36,0.45); background: rgba(251,191,36,0.08); }
  .pill.ok { color: var(--ok); border-color: rgba(52,211,153,0.4); background: rgba(52,211,153,0.08); }

  input, textarea, select {
    width: 100%; background: var(--bg); color: var(--fg); border: 1px solid var(--border);
    border-radius: 7px; padding: 7px 10px; font-family: inherit; font-size: 12.5px;
    transition: border-color .14s;
  }
  input:focus, textarea:focus, select:focus { outline: none; border-color: var(--accent); }
  textarea { min-height: 90px; resize: vertical; font-family: var(--mono); font-size: 12px; }
  label.fld { display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; color: var(--fg2); font-weight: 500; }

  .toggle-row {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 9px 11px; border-radius: 8px; background: var(--bg); border: 1px solid var(--border);
  }
  .toggle-row input[type="checkbox"] { width: 16px; height: 16px; accent-color: var(--accent); cursor: pointer; flex-shrink: 0; }

  .profile-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  @media (max-width: 680px) { .profile-grid { grid-template-columns: 1fr; } }
  .profile-card {
    padding: 10px 12px; border-radius: 9px; border: 1px solid var(--border); background: var(--bg);
    cursor: pointer; transition: border-color .15s, background .15s;
  }
  .profile-card:hover { border-color: var(--accent); }
  .profile-card.active { border-color: var(--accent); background: var(--accent-soft); }
  .profile-card .pt { font-weight: 600; font-size: 12.5px; display: flex; justify-content: space-between; align-items: center; }
  .profile-card .pd { font-size: 11px; color: var(--fg2); margin-top: 3px; }

  .meter { height: 7px; border-radius: 99px; background: var(--bg3); overflow: hidden; }
  .meter > span { display: block; height: 100%; border-radius: 99px; background: linear-gradient(90deg, #8b5cf6, #38bdf8); }

  .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; }
  .toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }

  /* Graph workspace */
  .graph-shell { display: flex; flex-direction: column; flex: 1; min-height: 0; gap: 10px; }
  .graph-bar {
    display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    background: var(--bg2); border: 1px solid var(--border); border-radius: 10px; padding: 8px 12px;
  }
  .graph-filters { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .chip {
    display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; padding: 4px 9px;
    border-radius: 99px; border: 1px solid var(--border); background: var(--bg); color: var(--fg);
    cursor: pointer; user-select: none; transition: opacity .15s, border-color .15s;
  }
  .chip .sw { width: 8px; height: 8px; border-radius: 50%; background: var(--c); }
  .chip.off { opacity: 0.35; }
  .chip:hover { border-color: var(--c); }

  .graph-stage { position: relative; flex: 1; min-height: 340px; display: flex; gap: 12px; overflow: hidden; }
  .graph-canvas-wrap {
    position: relative; flex: 1; min-width: 0; border-radius: 10px;
    background: radial-gradient(circle at 50% 45%, rgba(139,92,246,0.06), transparent 65%), var(--bg2);
    border: 1px solid var(--border); overflow: hidden;
  }
  canvas#graph { width: 100%; height: 100%; display: block; cursor: grab; }
  canvas#graph:active { cursor: grabbing; }
  .graph-hud {
    position: absolute; bottom: 10px; left: 10px; display: flex; gap: 6px; align-items: center;
    background: rgba(11,13,18,0.78); backdrop-filter: blur(6px);
    border: 1px solid var(--border); border-radius: 8px; padding: 4px 9px;
    font-size: 11px; color: var(--fg2); pointer-events: none;
  }
  [data-theme="light"] .graph-hud { background: rgba(255,255,255,0.88); }
  .graph-hover-tip {
    position: absolute; top: 10px; left: 10px; max-width: 320px;
    background: rgba(18,21,30,0.92); backdrop-filter: blur(8px);
    border: 1px solid var(--accent); border-radius: 8px; padding: 7px 10px;
    font-size: 11.5px; pointer-events: none; display: none;
  }
  [data-theme="light"] .graph-hover-tip { background: rgba(255,255,255,0.95); }

  /* Split-pane & inspector */
  .split { display: grid; grid-template-columns: minmax(250px, 340px) 1fr; gap: 12px; flex: 1; min-height: 0; }
  @media (max-width: 760px) { .split { grid-template-columns: 1fr; } }
  .pane-scroll { overflow-y: auto; min-height: 0; display: flex; flex-direction: column; gap: 6px; padding-right: 2px; }
  .inspector {
    width: 380px; max-width: 44%; flex-shrink: 0;
    background: var(--bg2); border: 1px solid var(--border); border-radius: 10px;
    display: flex; flex-direction: column; overflow: hidden;
  }
  .inspector-hdr {
    padding: 10px 12px; border-bottom: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
  }
  .inspector-body { padding: 12px; overflow-y: auto; flex: 1; min-height: 0; }

  /* Rendered Markdown */
  .md { font-size: 12.8px; line-height: 1.6; color: var(--fg); word-break: break-word; }
  .md h1 { font-size: 16px; margin: 0 0 10px; padding-bottom: 6px; border-bottom: 1px solid var(--border); }
  .md h2 { font-size: 14px; margin: 14px 0 6px; color: #c4b5fd; }
  [data-theme="light"] .md h2 { color: #6d28d9; }
  .md h3 { font-size: 13px; margin: 10px 0 4px; }
  .md p { margin: 0 0 8px; }
  .md ul { margin: 4px 0 8px; padding-left: 18px; }
  .md li { margin: 2px 0; }
  .md code {
    font-family: var(--mono); font-size: 11.5px; background: var(--bg3);
    padding: 1px 5px; border-radius: 4px; border: 1px solid var(--border);
  }
  .md pre {
    background: var(--bg); border: 1px solid var(--border); border-radius: 7px;
    padding: 10px; overflow-x: auto; font-family: var(--mono); font-size: 11.5px; margin: 8px 0;
  }
  .md pre code { background: none; border: none; padding: 0; }
  .md .callout {
    border-left: 3px solid var(--accent); background: var(--accent-soft);
    padding: 8px 10px; border-radius: 0 7px 7px 0; margin: 8px 0; font-size: 12px;
  }
  .md a.wikilink {
    color: #a78bfa; text-decoration: none; border-bottom: 1px dashed rgba(167,139,250,0.6);
    cursor: pointer; font-weight: 500;
  }
  .md a.wikilink:hover { color: #ddd6fe; border-bottom-style: solid; }
  [data-theme="light"] .md a.wikilink { color: #6d28d9; }

  .toast {
    position: fixed; bottom: 14px; right: 14px; background: var(--bg2); color: var(--fg);
    border: 1px solid var(--accent); box-shadow: 0 8px 24px rgba(0,0,0,0.35);
    padding: 8px 13px; border-radius: 8px; font-size: 12px; display: none; z-index: 60;
  }
  .muted { color: var(--fg2); font-size: 12px; }
  .empty-state {
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    text-align: center; padding: 36px 20px; color: var(--fg2); gap: 8px; flex: 1;
  }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="shell">
  <header>
    <div class="brand">
      <span class="brand-logo">${INLINE_LOGO_SVG}</span>
      <span>Obsidian Brain</span>
      <span id="vaultBadge" class="vault-tag"><span class="live-dot"></span><span>v${PLUGIN_VERSION}</span></span>
      <span id="tokBadge" class="pill accent" title="Estimated always-on rule token footprint">~0 tok</span>
    </div>
    <div class="hdr-actions">
      <button id="btnSync" title="Sync vault, skills, and native KIs">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>
        Sync
      </button>
      <button id="btnRefresh" title="Reload snapshot">Refresh</button>
    </div>
  </header>

  <nav class="tabs" id="tabBar">
    <button data-tab="overview" class="active">Overview</button>
    <button data-tab="graph">Graph <span class="tab-badge" id="bGraph">0</span></button>
    <button data-tab="memories">Memories <span class="tab-badge" id="bMems">0</span></button>
    <button data-tab="projects">Projects <span class="tab-badge" id="bProjs">0</span></button>
    <button data-tab="library">Skills &amp; Sessions</button>
    <button data-tab="scope">Scope Pool</button>
    <button data-tab="hygiene">Hygiene <span class="tab-badge" id="bHyg">0</span></button>
    <button data-tab="settings">Settings</button>
  </nav>

  <main id="content">
    <div class="empty-state">Connecting to Antigravity host...</div>
  </main>
</div>
<div id="toast" class="toast"></div>

<script>
(function () {
  const APP_VERSION = ${JSON.stringify(PLUGIN_VERSION)};
  const GROUP_COLORS = {
    hub: '#a855f7', soul: '#c084fc', project: '#f59e0b',
    memory: '#38bdf8', skill: '#10b981', session: '#ec4899', other: '#94a3b8',
  };
  const GROUP_LABELS = {
    hub: 'Hub', soul: 'Core', project: 'Projects', memory: 'Memories', skill: 'Skills', session: 'Sessions',
  };

  let nextRpcId = 1;
  const pending = new Map();
  let hostCapabilities = {};
  let activeTab = 'overview';
  let librarySub = 'skills';
  let state = null;
  let searchQuery = '';
  let projectFilter = '';
  let selectedNote = null;
  let editingNote = false;
  let armedConfirmKey = '';

  // Interactive graph state
  const enabledGroups = new Set(['hub', 'soul', 'project', 'memory', 'skill', 'session', 'other']);
  let graphSearch = '';
  let simNodes = [];
  let simEdges = [];
  let adjMap = new Map();
  let simAlpha = 0;
  let rafId = null;
  let cam = { x: 0, y: 0, zoom: 1 };
  let hoveredNode = null;
  let selectedGraphNode = null;
  let dragNode = null;
  let isPanning = false;
  let panStart = { x: 0, y: 0, cx: 0, cy: 0 };
  let pointerMoved = false;

  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.style.display = 'none'; }, 2800);
  }

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Two-click inline confirmation (safe inside sandboxed iframes where window.confirm is blocked)
  function armOrRun(btn, key, confirmLabel, fn) {
    if (armedConfirmKey === key) {
      armedConfirmKey = '';
      fn();
      return;
    }
    armedConfirmKey = key;
    btn.classList.add('armed');
    const orig = btn.textContent;
    btn.textContent = confirmLabel || 'Confirm?';
    setTimeout(() => {
      if (armedConfirmKey === key) {
        armedConfirmKey = '';
        btn.classList.remove('armed');
        btn.textContent = orig;
      }
    }, 3200);
  }

  function applyHostContext(ctx) {
    if (!ctx) return;
    if (ctx.theme) document.documentElement.setAttribute('data-theme', ctx.theme);
    const vars = ctx.styles && ctx.styles.variables;
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        if (typeof v === 'string') document.documentElement.style.setProperty(k, v);
      }
    }
  }

  function postRpc(payload) { window.parent.postMessage(payload, '*'); }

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

  function updateBadges() {
    if (!state) return;
    const s = state.stats || {};
    const tm = state.tokenMetrics || {};
    document.getElementById('vaultBadge').innerHTML =
      '<span class="live-dot"></span><span>' + esc(state.vaultName || 'Obsidian Vault') + ' · v' + esc(state.version || APP_VERSION) + '</span>';
    document.getElementById('tokBadge').textContent = (tm.tokenProfile || 'balanced') + ' · ~' + (tm.alwaysOnRuleEstTokens || 0) + ' tok';
    document.getElementById('bGraph').textContent = (state.graph && state.graph.nodes ? state.graph.nodes.length : 0);
    document.getElementById('bMems').textContent = s.memories || (state.memories || []).length;
    document.getElementById('bProjs').textContent = (state.projects || []).length;
    const h = state.hygiene || {};
    const hCount = (h.duplicates || []).length + (h.brokenRefs || []).length + (h.staleOrphans || []).length + (h.bloatedSkills || []).length + (h.duplicateSkills || []).length;
    document.getElementById('bHyg').textContent = hCount;
  }

  function ingestToolResult(result) {
    if (!result) return;
    if (result.structuredContent) state = result.structuredContent;
    else if (result.content && result.content[0] && result.content[0].text) {
      try { state = JSON.parse(result.content[0].text); } catch (e) {}
    }
    updateBadges();
    initGraphData();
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
      if (activeTab === 'graph') drawGraphFrame();
      return;
    }
    if (msg.method === 'ui/notifications/tool-result') {
      ingestToolResult(msg.params);
    }
  });

  function renderMarkdown(raw) {
    const body = String(raw || '').replace(/^---[\\s\\S]*?---\\r?\\n?/, '');
    const lines = body.split(/\\r?\\n/);
    let html = '', inCode = false, inList = false, codeBuf = [];

    function inlineFmt(str) {
      let s = esc(str);
      s = s.replace(/\\[\\[([^\\]|#]+)(?:\\|([^\\]]+))?\\]\\]/g, (_, target, label) =>
        '<a class="wikilink" data-wiki="' + esc(target.trim()) + '">' + esc((label || target).trim()) + '</a>'
      );
      s = s.replace(/\`([^\`]+)\`/g, '<code>$1</code>');
      s = s.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
      s = s.replace(/\\*([^*]+)\\*/g, '<em>$1</em>');
      return s;
    }

    for (const line of lines) {
      if (line.trim().startsWith('\`\`\`')) {
        if (inList) { html += '</ul>'; inList = false; }
        if (!inCode) { inCode = true; codeBuf = []; }
        else { html += '<pre><code>' + esc(codeBuf.join('\\n')) + '</code></pre>'; inCode = false; }
        continue;
      }
      if (inCode) { codeBuf.push(line); continue; }
      const t = line.trim();
      if (!t) { if (inList) { html += '</ul>'; inList = false; } continue; }
      if (t.startsWith('# ')) { if (inList) { html += '</ul>'; inList = false; } html += '<h1>' + inlineFmt(t.slice(2)) + '</h1>'; continue; }
      if (t.startsWith('## ')) { if (inList) { html += '</ul>'; inList = false; } html += '<h2>' + inlineFmt(t.slice(3)) + '</h2>'; continue; }
      if (t.startsWith('### ')) { if (inList) { html += '</ul>'; inList = false; } html += '<h3>' + inlineFmt(t.slice(4)) + '</h3>'; continue; }
      if (t.startsWith('> ')) {
        if (inList) { html += '</ul>'; inList = false; }
        const cleanQ = t.slice(2).replace(/^\\[![A-Z]+\\]\\s*/i, '');
        if (cleanQ) html += '<div class="callout">' + inlineFmt(cleanQ) + '</div>';
        continue;
      }
      if (/^[-*]\\s+/.test(t)) {
        if (!inList) { html += '<ul>'; inList = true; }
        html += '<li>' + inlineFmt(t.replace(/^[-*]\\s+/, '')) + '</li>';
        continue;
      }
      if (inList) { html += '</ul>'; inList = false; }
      if (/^---+$/.test(t)) { html += '<hr style="border:none;border-top:1px solid var(--border);margin:10px 0"/>'; continue; }
      html += '<p>' + inlineFmt(t) + '</p>';
    }
    if (inList) html += '</ul>';
    if (inCode) html += '<pre><code>' + esc(codeBuf.join('\\n')) + '</code></pre>';
    return html || '<div class="muted">Empty note.</div>';
  }

  function wireWikilinks(container) {
    if (!container) return;
    container.querySelectorAll('a.wikilink').forEach((a) => {
      a.onclick = () => openNotePreview(a.dataset.wiki, a.dataset.wiki);
    });
  }

  async function openNotePreview(notePath, title, stayHere) {
    try {
      editingNote = false;
      const data = await callUiAction('read_note', { notePath });
      selectedNote = { title: title || data.title || notePath, relPath: data.relPath || notePath, content: data.content || '' };
      if (!stayHere && activeTab !== 'memories' && activeTab !== 'graph' && activeTab !== 'library') {
        activeTab = 'memories';
        updateTabButtons();
      }
      render();
    } catch (e) { toast(e.message); }
  }

  async function removeSelectedNote(mode) {
    if (!selectedNote) return;
    try {
      const targetTitle = selectedNote.title;
      state = await callUiAction('delete_note', { notePath: selectedNote.relPath, mode });
      selectedNote = null;
      selectedGraphNode = null;
      editingNote = false;
      updateBadges();
      initGraphData();
      toast((mode === 'delete' ? 'Deleted ' : 'Archived ') + '"' + targetTitle + '"');
      render();
    } catch (e) { toast(e.message); }
  }

  /* ==================== INTERACTIVE FORCE GRAPH ==================== */
  function initGraphData() {
    const g = (state && state.graph) ? state.graph : { nodes: [], edges: [] };
    const rawNodes = g.nodes || [];
    const rawEdges = g.edges || g.links || [];
    const byId = new Map();
    const degree = new Map();
    for (const e of rawEdges) {
      degree.set(e.source, (degree.get(e.source) || 0) + 1);
      degree.set(e.target, (degree.get(e.target) || 0) + 1);
    }
    const groupAngles = { hub: 0, soul: 0.4, project: 1.5, memory: 2.8, skill: 4.1, session: 5.3, other: 6.0 };
    simNodes = rawNodes.map((n, i) => {
      const grp = n.group || n.type || 'other';
      const deg = degree.get(n.id) || 0;
      const baseAngle = (groupAngles[grp] || 0) + (i * 2.39996);
      const radius = grp === 'hub' ? 0 : (grp === 'project' ? 95 + (i % 5) * 20 : 150 + Math.sqrt(i + 1) * 32);
      const node = {
        id: n.id, label: n.label || n.id, group: grp, path: n.relPath || n.path || '', degree: deg,
        r: grp === 'hub' ? 11 : Math.min(9.5, 4.2 + Math.sqrt(deg) * 1.4),
        x: Math.cos(baseAngle) * radius, y: Math.sin(baseAngle) * radius, vx: 0, vy: 0,
      };
      byId.set(node.id, node);
      return node;
    });
    simEdges = [];
    adjMap = new Map();
    for (const e of rawEdges) {
      const s = byId.get(e.source), t = byId.get(e.target);
      if (!s || !t || s === t) continue;
      simEdges.push({ source: s, target: t });
      if (!adjMap.has(s.id)) adjMap.set(s.id, new Set());
      if (!adjMap.has(t.id)) adjMap.set(t.id, new Set());
      adjMap.get(s.id).add(t.id);
      adjMap.get(t.id).add(s.id);
    }
    simAlpha = 1.0;
    for (let k = 0; k < 65; k++) stepPhysics();
    simAlpha = 0.25;
  }

  function stepPhysics() {
    const visible = simNodes.filter((n) => enabledGroups.has(n.group));
    const nCount = visible.length;
    if (!nCount) return;
    for (let i = 0; i < nCount; i++) {
      const a = visible[i];
      for (let j = i + 1; j < nCount; j++) {
        const b = visible[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const dist2 = dx * dx + dy * dy + 25;
        if (dist2 > 140000) continue;
        const dist = Math.sqrt(dist2);
        const f = (1150 / dist2) * simAlpha;
        a.vx -= (dx / dist) * f; a.vy -= (dy / dist) * f;
        b.vx += (dx / dist) * f; b.vy += (dy / dist) * f;
      }
    }
    for (const e of simEdges) {
      const a = e.source, b = e.target;
      if (!enabledGroups.has(a.group) || !enabledGroups.has(b.group)) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const d = (dist - 78) * 0.042 * simAlpha;
      a.vx += (dx / dist) * d; a.vy += (dy / dist) * d;
      b.vx -= (dx / dist) * d; b.vy -= (dy / dist) * d;
    }
    for (const n of visible) {
      if (n === dragNode) { n.vx = 0; n.vy = 0; continue; }
      const gPull = n.group === 'hub' ? 0.14 : 0.022;
      n.vx = (n.vx - n.x * gPull * simAlpha) * 0.82;
      n.vy = (n.vy - n.y * gPull * simAlpha) * 0.82;
      const sp = Math.hypot(n.vx, n.vy);
      if (sp > 26) { n.vx = (n.vx / sp) * 26; n.vy = (n.vy / sp) * 26; }
      n.x += n.vx; n.y += n.vy;
    }
    simAlpha *= 0.965;
  }

  function fitGraphToView() {
    const canvas = document.getElementById('graph');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const visible = simNodes.filter((n) => enabledGroups.has(n.group));
    if (!visible.length || rect.width < 40 || rect.height < 40) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of visible) {
      if (n.x < minX) minX = n.x; if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y; if (n.y > maxY) maxY = n.y;
    }
    cam.x = (minX + maxX) / 2; cam.y = (minY + maxY) / 2;
    cam.zoom = Math.max(0.28, Math.min(1.65, Math.min((rect.width - 90) / Math.max(maxX - minX, 140), (rect.height - 90) / Math.max(maxY - minY, 140))));
  }

  function worldToScreen(wx, wy, w, h) { return { x: (wx - cam.x) * cam.zoom + w / 2, y: (wy - cam.y) * cam.zoom + h / 2 }; }
  function screenToWorld(sx, sy, w, h) { return { x: (sx - w / 2) / cam.zoom + cam.x, y: (sy - h / 2) / cam.zoom + cam.y }; }

  function drawGraphFrame() {
    const canvas = document.getElementById('graph');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, rect.width), h = Math.max(240, rect.height);
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const q = graphSearch.trim().toLowerCase();
    const focusNode = hoveredNode || selectedGraphNode;
    const focusNeighbors = focusNode ? (adjMap.get(focusNode.id) || new Set()) : null;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const labelFg = isLight ? '#111827' : '#e5e7eb';
    const labelBg = isLight ? 'rgba(255,255,255,0.84)' : 'rgba(11,13,18,0.8)';

    for (const e of simEdges) {
      const a = e.source, b = e.target;
      if (!enabledGroups.has(a.group) || !enabledGroups.has(b.group)) continue;
      const p1 = worldToScreen(a.x, a.y, w, h), p2 = worldToScreen(b.x, b.y, w, h);
      const isHot = focusNode && (a === focusNode || b === focusNode);
      ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y);
      ctx.strokeStyle = isHot ? 'rgba(167,139,250,0.85)' : (focusNode ? 'rgba(148,163,184,0.07)' : (isLight ? 'rgba(100,116,139,0.22)' : 'rgba(148,163,184,0.18)'));
      ctx.lineWidth = isHot ? 1.6 : 1;
      ctx.stroke();
    }

    const visible = simNodes.filter((n) => enabledGroups.has(n.group));
    const labelsToDraw = [];
    for (const n of visible) {
      const p = worldToScreen(n.x, n.y, w, h);
      if (p.x < -30 || p.x > w + 30 || p.y < -30 || p.y > h + 30) continue;
      const matchesSearch = q && (n.label.toLowerCase().includes(q) || n.group.includes(q));
      const isFocus = focusNode && (n === focusNode || focusNeighbors.has(n.id));
      const dimmed = (focusNode && !isFocus) || (q && !matchesSearch);
      const color = GROUP_COLORS[n.group] || GROUP_COLORS.other;
      const rad = Math.max(3.2, n.r * Math.min(1.35, Math.max(0.75, cam.zoom * 0.95)));
      ctx.save();
      ctx.globalAlpha = dimmed ? 0.16 : 1;
      if (n === focusNode || matchesSearch || n.group === 'hub') {
        ctx.beginPath(); ctx.arc(p.x, p.y, rad + 4.5, 0, Math.PI * 2);
        ctx.fillStyle = matchesSearch ? 'rgba(251,191,36,0.28)' : 'rgba(139,92,246,0.26)';
        ctx.fill();
      }
      ctx.beginPath(); ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
      ctx.fillStyle = matchesSearch ? '#fbbf24' : color;
      ctx.fill();
      if (n === selectedGraphNode || n === hoveredNode) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.8; ctx.stroke(); }
      ctx.restore();

      const showLabel = n === hoveredNode || n === selectedGraphNode || matchesSearch
        || (focusNode && isFocus) || n.group === 'hub' || n.group === 'project'
        || (cam.zoom >= 1.15 && !dimmed) || (n.degree >= 4 && cam.zoom >= 0.75 && !dimmed);
      if (showLabel) {
        labelsToDraw.push({ n, x: p.x, y: p.y + rad + 11, priority: (n === hoveredNode || n === selectedGraphNode) ? 3 : (matchesSearch || n.group === 'hub' ? 2 : 1) });
      }
    }

    labelsToDraw.sort((a, b) => b.priority - a.priority);
    const placedBoxes = [];
    ctx.font = '500 10.5px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const item of labelsToDraw.slice(0, 65)) {
      const txt = item.n.label.length > 26 ? item.n.label.slice(0, 25) + '…' : item.n.label;
      const tw = ctx.measureText(txt).width + 8, bx = item.x - tw / 2, by = item.y - 10, bh = 14;
      if (item.priority < 3 && placedBoxes.some((b) => bx < b.x + b.w && bx + tw > b.x && by < b.y + b.h && by + bh > b.y)) continue;
      placedBoxes.push({ x: bx, y: by, w: tw, h: bh });
      ctx.fillStyle = labelBg;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(bx, by, tw, bh, 4) : ctx.fillRect(bx, by, tw, bh); ctx.fill();
      ctx.fillStyle = labelFg; ctx.fillText(txt, item.x, item.y);
    }

    const hud = document.getElementById('graphHud');
    if (hud) {
      const visEdges = simEdges.filter((e) => enabledGroups.has(e.source.group) && enabledGroups.has(e.target.group)).length;
      hud.textContent = visible.length + ' nodes · ' + visEdges + ' links · ' + Math.round(cam.zoom * 100) + '% · scroll zoom, drag pan/nodes';
    }
  }

  function startGraphLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    function tick() {
      if (activeTab !== 'graph') { rafId = null; return; }
      if (simAlpha > 0.015 || dragNode) { stepPhysics(); drawGraphFrame(); rafId = requestAnimationFrame(tick); }
      else { drawGraphFrame(); rafId = null; }
    }
    rafId = requestAnimationFrame(tick);
  }

  function hitTestGraph(sx, sy, w, h) {
    const world = screenToWorld(sx, sy, w, h);
    let best = null, bestD = 16 / cam.zoom;
    for (const n of simNodes) {
      if (!enabledGroups.has(n.group)) continue;
      const d = Math.hypot(n.x - world.x, n.y - world.y);
      if (d < Math.max(bestD, n.r + 5 / cam.zoom)) { bestD = d; best = n; }
    }
    return best;
  }

  function buildNoteInspectorHtml(canAttach) {
    return '<div class="inspector-hdr">' +
      '<div style="min-width:0"><div class="row-title">' + esc(selectedNote.title) + '</div><div class="row-sub">' + esc(selectedNote.relPath) + '</div></div>' +
      '<div class="hdr-actions">' +
        (canAttach ? '<button id="btnAttach" class="primary sm">Attach</button>' : '') +
        '<button id="btnEditNote" class="sm">' + (editingNote ? 'Preview' : 'Edit') + '</button>' +
        '<button id="btnArchiveNote" class="sm">Archive</button>' +
        '<button id="btnDeleteNote" class="danger sm">Delete</button>' +
        '<button id="btnOpenObs" class="sm">Obsidian</button>' +
      '</div>' +
    '</div>' +
    '<div class="inspector-body" id="noteBody">' +
      (editingNote
        ? '<textarea id="noteEditor" style="height:300px">' + esc(selectedNote.content) + '</textarea><div class="toolbar" style="margin-top:8px"><button class="primary sm" id="btnSaveEdit">Save Changes</button></div>'
        : '<div class="md">' + renderMarkdown(selectedNote.content) + '</div>') +
    '</div>';
  }

  function wireNoteInspector(root) {
    if (!selectedNote) return;
    const btnA = root.querySelector('#btnAttach');
    if (btnA) btnA.onclick = () => attachNoteToPrompt(selectedNote.title, selectedNote.content);
    const btnE = root.querySelector('#btnEditNote');
    if (btnE) btnE.onclick = () => { editingNote = !editingNote; render(); };
    const btnArc = root.querySelector('#btnArchiveNote');
    if (btnArc) btnArc.onclick = () => removeSelectedNote('archive');
    const btnDel = root.querySelector('#btnDeleteNote');
    if (btnDel) btnDel.onclick = () => armOrRun(btnDel, 'del:' + selectedNote.relPath, 'Confirm Delete', () => removeSelectedNote('delete'));
    const btnO = root.querySelector('#btnOpenObs');
    if (btnO) btnO.onclick = async () => {
      try { await callUiAction('open_obsidian', { notePath: selectedNote.relPath }); toast('Opened in Obsidian'); } catch (e) { toast(e.message); }
    };
    const btnSave = root.querySelector('#btnSaveEdit');
    if (btnSave) {
      btnSave.onclick = async () => {
        try {
          selectedNote = await callUiAction('save_note', { notePath: selectedNote.relPath, content: root.querySelector('#noteEditor').value });
          editingNote = false; toast('Note saved'); render();
        } catch (e) { toast(e.message); }
      };
    }
    wireWikilinks(root.querySelector('#noteBody'));
  }

  function renderGraphTab(root) {
    root.className = 'flush';
    const counts = {};
    for (const n of simNodes) counts[n.group] = (counts[n.group] || 0) + 1;
    const filterChips = Object.keys(GROUP_LABELS).map((g) =>
      '<span class="chip' + (enabledGroups.has(g) ? '' : ' off') + '" data-group="' + g + '" style="--c:' + GROUP_COLORS[g] + '"><span class="sw"></span>' + GROUP_LABELS[g] + ' (' + (counts[g] || 0) + ')</span>'
    ).join('');
    const canAttach = !!hostCapabilities.updateModelContext;

    root.innerHTML =
      '<div class="graph-shell">' +
        '<div class="graph-bar">' +
          '<div class="graph-filters">' + filterChips + '</div>' +
          '<div class="toolbar">' +
            '<input id="gSearch" placeholder="Highlight node..." value="' + esc(graphSearch) + '" style="width:160px;padding:5px 9px" />' +
            '<button class="sm" id="btnFit">Fit</button>' +
            '<button class="sm" id="btnRelayout">Re-layout</button>' +
          '</div>' +
        '</div>' +
        '<div class="graph-stage">' +
          '<div class="graph-canvas-wrap">' +
            '<canvas id="graph"></canvas>' +
            '<div id="graphTip" class="graph-hover-tip"></div>' +
            '<div id="graphHud" class="graph-hud"></div>' +
          '</div>' +
          (selectedNote ? '<aside class="inspector">' + buildNoteInspectorHtml(canAttach) + '</aside>' : '') +
        '</div>' +
      '</div>';

    root.querySelectorAll('.chip').forEach((el) => {
      el.onclick = () => {
        const g = el.dataset.group;
        if (enabledGroups.has(g)) enabledGroups.delete(g); else enabledGroups.add(g);
        el.classList.toggle('off', !enabledGroups.has(g));
        simAlpha = 0.25; startGraphLoop();
      };
    });
    root.querySelector('#gSearch').oninput = (e) => { graphSearch = e.target.value; drawGraphFrame(); };
    root.querySelector('#btnFit').onclick = () => { fitGraphToView(); drawGraphFrame(); };
    root.querySelector('#btnRelayout').onclick = () => { initGraphData(); fitGraphToView(); startGraphLoop(); };
    wireNoteInspector(root);

    const canvas = root.querySelector('#graph');
    const tip = root.querySelector('#graphTip');
    canvas.onwheel = (ev) => {
      ev.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = ev.clientX - rect.left, sy = ev.clientY - rect.top;
      const before = screenToWorld(sx, sy, rect.width, rect.height);
      cam.zoom = Math.max(0.25, Math.min(4.0, cam.zoom * (ev.deltaY < 0 ? 1.12 : 0.89)));
      cam.x = before.x - (sx - rect.width / 2) / cam.zoom;
      cam.y = before.y - (sy - rect.height / 2) / cam.zoom;
      drawGraphFrame();
    };
    canvas.onmousedown = (ev) => {
      const rect = canvas.getBoundingClientRect();
      pointerMoved = false;
      const hit = hitTestGraph(ev.clientX - rect.left, ev.clientY - rect.top, rect.width, rect.height);
      if (hit) { dragNode = hit; simAlpha = Math.max(simAlpha, 0.35); startGraphLoop(); }
      else { isPanning = true; panStart = { x: ev.clientX, y: ev.clientY, cx: cam.x, cy: cam.y }; }
    };
    canvas.onmousemove = (ev) => {
      const rect = canvas.getBoundingClientRect();
      const sx = ev.clientX - rect.left, sy = ev.clientY - rect.top;
      if (dragNode) {
        pointerMoved = true;
        const wp = screenToWorld(sx, sy, rect.width, rect.height);
        dragNode.x = wp.x; dragNode.y = wp.y; simAlpha = Math.max(simAlpha, 0.25); drawGraphFrame(); return;
      }
      if (isPanning) {
        pointerMoved = true;
        cam.x = panStart.cx - (ev.clientX - panStart.x) / cam.zoom;
        cam.y = panStart.cy - (ev.clientY - panStart.y) / cam.zoom;
        drawGraphFrame(); return;
      }
      const hit = hitTestGraph(sx, sy, rect.width, rect.height);
      if (hit !== hoveredNode) {
        hoveredNode = hit;
        canvas.style.cursor = hit ? 'pointer' : 'grab';
        if (hit) {
          tip.style.display = 'block';
          tip.innerHTML = '<div style="font-weight:600">' + esc(hit.label) + '</div><div class="muted">' + esc(GROUP_LABELS[hit.group] || hit.group) + ' · ' + hit.degree + ' links · click to inspect</div>';
        } else tip.style.display = 'none';
        drawGraphFrame();
      }
    };
    window.onmouseup = () => {
      const clicked = (!pointerMoved && dragNode) ? dragNode : null;
      dragNode = null; isPanning = false;
      if (clicked && clicked.path) { selectedGraphNode = clicked; openNotePreview(clicked.path, clicked.label, true); }
    };
    requestAnimationFrame(() => { fitGraphToView(); startGraphLoop(); });
  }

  /* ==================== OVERVIEW ==================== */
  function renderOverview(root) {
    root.className = '';
    const s = state.stats || {};
    const tm = state.tokenMetrics || {};
    const edgeCount = (state.graph && state.graph.edges ? state.graph.edges.length : 0);
    const hygiene = state.hygiene || {};

    root.innerHTML =
      '<div class="kpis">' +
        '<div class="kpi" data-go="memories" style="--kcolor:#38bdf8"><div class="val">' + (s.memories || 0) + '</div><div class="lbl">Memories</div></div>' +
        '<div class="kpi" data-go="library" style="--kcolor:#10b981"><div class="val">' + (s.skills || 0) + '</div><div class="lbl">Skills</div></div>' +
        '<div class="kpi" data-go="projects" style="--kcolor:#f59e0b"><div class="val">' + (s.projects || 0) + '</div><div class="lbl">Projects</div></div>' +
        '<div class="kpi" data-go="library" style="--kcolor:#ec4899"><div class="val">' + (s.sessions || 0) + '</div><div class="lbl">Sessions</div></div>' +
        '<div class="kpi" data-go="graph" style="--kcolor:#a855f7"><div class="val">' + edgeCount + '</div><div class="lbl">Graph Links</div></div>' +
        '<div class="kpi" data-go="settings" style="--kcolor:#34d399"><div class="val">~' + (tm.alwaysOnRuleEstTokens || 0) + '</div><div class="lbl">Rule Tokens</div></div>' +
      '</div>' +
      '<div class="toolbar">' +
        '<button class="primary" id="ovOpenGraph">Explore Graph</button>' +
        '<button id="ovNewMem">+ Save Memory</button>' +
        '<button id="ovTokens">Token Profile: ' + esc(tm.tokenProfile || 'balanced') + '</button>' +
        '<button id="ovAudit">Run Hygiene Audit</button>' +
      '</div>' +
      '<div class="grid-2">' +
        '<div class="card"><h3>Recent Memories <span class="pill accent">' + (state.memories || []).length + '</span></h3><div class="list" id="ovMems"></div></div>' +
        '<div class="card"><h3>Token Budget &amp; Vault Health</h3>' +
          '<div class="list">' +
            '<div class="row clickable" data-go="settings"><div class="row-main"><div class="row-title">Always-on rule (AGENTS.md)</div><div class="row-sub">' + (tm.alwaysOnRuleBytes || 0) + ' bytes · profile: ' + esc(tm.tokenProfile || 'balanced') + '</div></div><span class="pill ok">~' + (tm.alwaysOnRuleEstTokens || 0) + ' tok</span></div>' +
            '<div class="row clickable" data-go="settings"><div class="row-main"><div class="row-title">SessionStart cap</div><div class="row-sub">Injected once per chat, project-scoped</div></div><span class="pill">' + (tm.sessionStartBudgetChars || 0) + ' chars</span></div>' +
            '<div class="row clickable" data-go="hygiene"><div class="row-main"><div class="row-title">Duplicates / Broken refs</div><div class="row-sub">Automated vault rot protection</div></div><span class="pill ' + (((hygiene.duplicates || []).length + (hygiene.brokenRefs || []).length) ? 'warn' : 'ok') + '">' + (hygiene.duplicates || []).length + ' / ' + (hygiene.brokenRefs || []).length + '</span></div>' +
            '<div class="row clickable" data-go="scope"><div class="row-main"><div class="row-title">Global skills/MCPs to pool</div><div class="row-sub">Move project-only tools to zero-token pool</div></div><span class="pill accent">' + ((state.scope && state.scope.globalSkills ? state.scope.globalSkills.length : 0) + (state.scope && state.scope.globalMcps ? state.scope.globalMcps.length : 0)) + ' global</span></div>' +
          '</div>' +
        '</div>' +
      '</div>';

    root.querySelectorAll('[data-go]').forEach((el) => {
      el.onclick = () => { activeTab = el.dataset.go; updateTabButtons(); render(); };
    });
    root.querySelector('#ovOpenGraph').onclick = () => { activeTab = 'graph'; updateTabButtons(); render(); };
    root.querySelector('#ovNewMem').onclick = () => { activeTab = 'memories'; updateTabButtons(); render(); const f = document.getElementById('newMemForm'); if (f) f.classList.remove('hidden'); };
    root.querySelector('#ovTokens').onclick = () => { activeTab = 'settings'; updateTabButtons(); render(); };
    root.querySelector('#ovAudit').onclick = async () => {
      try { state = await callUiAction('consolidate', { dryRun: true }); updateBadges(); activeTab = 'hygiene'; updateTabButtons(); render(); toast('Hygiene audit complete'); } catch (e) { toast(e.message); }
    };

    const list = root.querySelector('#ovMems');
    const mems = (state.memories || []).slice(0, 7);
    if (!mems.length) { list.innerHTML = '<div class="muted">No memories yet.</div>'; return; }
    for (const m of mems) {
      const row = document.createElement('div');
      row.className = 'row clickable';
      row.innerHTML = '<div class="row-main"><div class="row-title">' + esc(m.title) + '</div><div class="row-sub">' + esc(m.summary || m.relPath) + '</div></div>' + (m.project ? '<span class="pill">' + esc(m.project) + '</span>' : '');
      row.onclick = () => { activeTab = 'memories'; updateTabButtons(); openNotePreview(m.relPath, m.title); };
      list.appendChild(row);
    }
  }

  /* ==================== MEMORIES STUDIO ==================== */
  function renderMemories(root) {
    root.className = 'flush';
    const canAttach = !!hostCapabilities.updateModelContext;
    const allMems = state.memories || [];
    const projSet = [...new Set(allMems.map((m) => m.project).filter(Boolean))].sort();
    const filtered = allMems.filter((m) => {
      if (projectFilter && m.project !== projectFilter) return false;
      if (!searchQuery) return true;
      const q = searchQuery.toLowerCase();
      return (m.title || '').toLowerCase().includes(q) || (m.summary || '').toLowerCase().includes(q) || (m.project || '').toLowerCase().includes(q) || (m.tags || []).some((t) => t.toLowerCase().includes(q));
    });

    root.innerHTML =
      '<div class="toolbar">' +
        '<input id="memSearch" placeholder="Search memories, tags, or projects..." value="' + esc(searchQuery) + '" style="flex:1;min-width:180px" />' +
        '<select id="memProjFilter" style="width:170px"><option value="">All projects</option>' + projSet.map((p) => '<option value="' + esc(p) + '"' + (p === projectFilter ? ' selected' : '') + '>' + esc(p) + '</option>').join('') + '</select>' +
        '<button id="btnToggleNew" class="primary">+ New Memory</button>' +
      '</div>' +
      '<div id="newMemForm" class="card hidden">' +
        '<h3>Save Technical Memory</h3>' +
        '<div class="grid-2"><input id="nmTitle" placeholder="Title" /><input id="nmProj" placeholder="Project (optional)" value="' + esc(projectFilter) + '" /></div>' +
        '<input id="nmSummary" placeholder="Concise 1-line summary" />' +
        '<textarea id="nmContent" placeholder="Root cause &amp; fix in Markdown (supports [[wikilinks]])"></textarea>' +
        '<div class="toolbar"><button id="btnSaveMem" class="primary">Save to Vault</button><button id="btnCancelMem">Cancel</button></div>' +
      '</div>' +
      '<div class="split">' +
        '<div class="pane-scroll" id="memList"></div>' +
        '<div class="card" style="min-height:0;overflow:hidden;padding:0">' +
          (selectedNote ? buildNoteInspectorHtml(canAttach) : '<div class="empty-state">Select a memory on the left to read, edit, archive, delete, or attach it to your next prompt.</div>') +
        '</div>' +
      '</div>';

    root.querySelector('#memSearch').oninput = (e) => { searchQuery = e.target.value; renderMemories(root); const inp = root.querySelector('#memSearch'); inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); };
    root.querySelector('#memProjFilter').onchange = (e) => { projectFilter = e.target.value; renderMemories(root); };
    const form = root.querySelector('#newMemForm');
    root.querySelector('#btnToggleNew').onclick = () => form.classList.toggle('hidden');
    root.querySelector('#btnCancelMem').onclick = () => form.classList.add('hidden');
    root.querySelector('#btnSaveMem').onclick = async () => {
      const title = root.querySelector('#nmTitle').value.trim(), content = root.querySelector('#nmContent').value.trim();
      if (!title || !content) return toast('Title and content required');
      try {
        state = await callUiAction('save_memory', { title, project: root.querySelector('#nmProj').value.trim() || undefined, summary: root.querySelector('#nmSummary').value.trim() || title, content });
        updateBadges(); initGraphData(); toast('Memory saved'); render();
      } catch (e) { toast(e.message); }
    };
    wireNoteInspector(root);

    const list = root.querySelector('#memList');
    if (!filtered.length) { list.innerHTML = '<div class="empty-state">No matching memories.</div>'; return; }
    for (const m of filtered.slice(0, 120)) {
      const row = document.createElement('div');
      row.className = 'row clickable' + (selectedNote && selectedNote.relPath === m.relPath ? ' selected' : '');
      row.innerHTML = '<div class="row-main"><div class="row-title">' + esc(m.title) + '</div><div class="row-sub">' + esc(m.summary || '') + '</div></div><span class="pill">' + esc(m.project || m.updated || 'note') + '</span>';
      row.onclick = () => openNotePreview(m.relPath, m.title);
      list.appendChild(row);
    }
  }

  /* ==================== PROJECTS & ANTIPATTERNS ==================== */
  function renderProjects(root) {
    root.className = '';
    const projects = state.projects || [];
    root.innerHTML =
      '<div class="card"><h3>Add Project Antipattern &amp; Team Knowledge Sync</h3>' +
        '<div class="toolbar">' +
          '<input id="apProj" placeholder="Project name" style="max-width:190px" value="' + esc((projects[0] && projects[0].name) || '') + '" />' +
          '<input id="apRule" placeholder="Forbidden pattern or rule..." style="flex:1;min-width:200px" />' +
          '<button id="btnAddAp" class="primary">Add Rule</button>' +
          '<button id="btnTeamSync">Sync Team (.agents/knowledge)</button>' +
        '</div>' +
      '</div>' +
      '<div class="grid-2" id="projList"></div>';

    root.querySelector('#btnAddAp').onclick = async () => {
      const project = root.querySelector('#apProj').value.trim(), rule = root.querySelector('#apRule').value.trim();
      if (!project || !rule) return toast('Project and rule required');
      try { state = await callUiAction('add_antipattern', { project, rule }); updateBadges(); toast('Antipattern saved'); render(); } catch (e) { toast(e.message); }
    };
    root.querySelector('#btnTeamSync').onclick = async () => {
      try {
        const res = await callUiAction('team_sync', { project: root.querySelector('#apProj').value.trim() || undefined });
        state = res; const ts = res.lastTeamSync || {};
        toast('Team sync: +' + (ts.exported || []).length + ' exported, +' + (ts.imported || []).length + ' imported');
        render();
      } catch (e) { toast(e.message); }
    };

    const list = root.querySelector('#projList');
    if (!projects.length) { list.innerHTML = '<div class="muted">No registered projects in 02_Proyectos/.</div>'; return; }
    for (const p of projects) {
      const card = document.createElement('div');
      card.className = 'card';
      const aps = p.antipatterns || [];
      card.innerHTML =
        '<h3><span>' + esc(p.name) + '</span><span class="hdr-actions"><span class="pill accent">' + esc(p.stack || 'project') + '</span>' +
          (p.relPath ? '<button class="sm" data-open="' + esc(p.relPath) + '">Blueprint</button>' : '') +
        '</span></h3>' +
        (aps.length
          ? '<div class="list">' + aps.map((a, idx) =>
              '<div class="row"><div class="row-sub" style="white-space:normal;color:var(--fg)">' + esc(a) + '</div>' +
              '<button class="danger xs" data-rm-ap="' + idx + '" title="Delete antipattern">✕</button></div>'
            ).join('') + '</div>'
          : '<div class="muted">No antipatterns recorded yet.</div>');
      const openBtn = card.querySelector('[data-open]');
      if (openBtn) openBtn.onclick = () => openNotePreview(p.relPath, p.name + ' Architecture');
      card.querySelectorAll('[data-rm-ap]').forEach((btn) => {
        const ruleText = aps[Number(btn.dataset.rmAp)];
        btn.onclick = () => armOrRun(btn, 'ap:' + p.name + ':' + ruleText, 'Del?', async () => {
          try { state = await callUiAction('remove_antipattern', { project: p.name, rule: ruleText }); toast('Antipattern removed'); render(); } catch (e) { toast(e.message); }
        });
      });
      list.appendChild(card);
    }
  }

  /* ==================== SKILLS & SESSIONS ==================== */
  function renderLibrary(root) {
    root.className = 'flush';
    const canAttach = !!hostCapabilities.updateModelContext;
    const skills = state.skills || [];
    const sessions = state.sessions || [];

    root.innerHTML =
      '<div class="toolbar">' +
        '<button class="' + (librarySub === 'skills' ? 'primary' : '') + ' sm" id="subSkills">Skills (' + skills.length + ')</button>' +
        '<button class="' + (librarySub === 'sessions' ? 'primary' : '') + ' sm" id="subSessions">Sessions (' + sessions.length + ')</button>' +
        (librarySub === 'skills'
          ? '<button class="sm" id="btnNewSkill">+ New Skill</button>'
          : '<input id="pruneDays" type="number" value="30" min="1" style="width:72px;padding:4px 7px" title="Max days" /><button class="danger sm" id="btnPruneSes">Prune Old Sessions</button>') +
      '</div>' +
      '<div id="newSkillForm" class="card hidden">' +
        '<h3>Create Procedural Skill</h3>' +
        '<div class="grid-2"><input id="nsName" placeholder="skill-name (kebab-case)" /><input id="nsDesc" placeholder="Short description" /></div>' +
        '<textarea id="nsBody" placeholder="# Steps and rules in Markdown"></textarea>' +
        '<div class="toolbar"><button class="primary sm" id="btnSaveSkill">Save Skill</button><button class="sm" id="btnCancelSkill">Cancel</button></div>' +
      '</div>' +
      '<div class="split">' +
        '<div class="pane-scroll" id="libList"></div>' +
        '<div class="card" style="min-height:0;overflow:hidden;padding:0">' +
          (selectedNote ? buildNoteInspectorHtml(canAttach) : '<div class="empty-state">Select a skill or session checkpoint to inspect, edit, or delete.</div>') +
        '</div>' +
      '</div>';

    root.querySelector('#subSkills').onclick = () => { librarySub = 'skills'; render(); };
    root.querySelector('#subSessions').onclick = () => { librarySub = 'sessions'; render(); };
    wireNoteInspector(root);

    if (librarySub === 'skills') {
      const form = root.querySelector('#newSkillForm');
      root.querySelector('#btnNewSkill').onclick = () => form.classList.toggle('hidden');
      root.querySelector('#btnCancelSkill').onclick = () => form.classList.add('hidden');
      root.querySelector('#btnSaveSkill').onclick = async () => {
        const name = root.querySelector('#nsName').value.trim(), content = root.querySelector('#nsBody').value.trim();
        if (!name || !content) return toast('Name and instructions required');
        try {
          state = await callUiAction('save_skill', { name, description: root.querySelector('#nsDesc').value.trim(), content });
          updateBadges(); initGraphData(); toast('Skill saved'); render();
        } catch (e) { toast(e.message); }
      };

      const list = root.querySelector('#libList');
      if (!skills.length) { list.innerHTML = '<div class="empty-state">No skills in vault.</div>'; return; }
      for (const sk of skills) {
        const row = document.createElement('div');
        row.className = 'row clickable' + (selectedNote && selectedNote.relPath === sk.relPath ? ' selected' : '');
        row.innerHTML =
          '<div class="row-main"><div class="row-title">' + esc(sk.name) + '</div><div class="row-sub">' + esc(sk.description || sk.scope) + '</div></div>' +
          '<span class="pill">' + esc(sk.project || sk.scope) + '</span>' +
          '<button class="danger xs" title="Delete skill">✕</button>';
        row.querySelector('.row-main').onclick = () => openNotePreview(sk.relPath, sk.name, true);
        const delBtn = row.querySelector('button');
        delBtn.onclick = (e) => {
          e.stopPropagation();
          armOrRun(delBtn, 'dsk:' + sk.name, 'Del?', async () => {
            try { state = await callUiAction('delete_skill', { name: sk.name }); updateBadges(); initGraphData(); toast('Deleted skill ' + sk.name); render(); } catch (err) { toast(err.message); }
          });
        };
        list.appendChild(row);
      }
    } else {
      const pruneBtn = root.querySelector('#btnPruneSes');
      pruneBtn.onclick = () => armOrRun(pruneBtn, 'prune-ses', 'Confirm Prune?', async () => {
        const days = Number(root.querySelector('#pruneDays').value) || 30;
        try {
          const res = await callUiAction('prune_sessions', { maxDays: days, keepPerProject: 3, dryRun: false });
          state = res; updateBadges(); initGraphData();
          toast('Pruned ' + ((res.lastPrune && res.lastPrune.prunedCount) || 0) + ' old sessions');
          render();
        } catch (e) { toast(e.message); }
      });

      const list = root.querySelector('#libList');
      if (!sessions.length) { list.innerHTML = '<div class="empty-state">No session checkpoints in 03_Sesiones/.</div>'; return; }
      for (const se of sessions) {
        const row = document.createElement('div');
        row.className = 'row clickable' + (selectedNote && selectedNote.relPath === se.relPath ? ' selected' : '');
        row.innerHTML =
          '<div class="row-main"><div class="row-title">' + esc(se.project) + '</div><div class="row-sub">' + esc(se.date) + '</div></div>' +
          '<button class="danger xs" title="Delete session">✕</button>';
        row.querySelector('.row-main').onclick = () => openNotePreview(se.relPath, se.name, true);
        const delBtn = row.querySelector('button');
        delBtn.onclick = (e) => {
          e.stopPropagation();
          armOrRun(delBtn, 'dse:' + se.relPath, 'Del?', async () => {
            try {
              state = await callUiAction('delete_note', { notePath: se.relPath, mode: 'delete' });
              if (selectedNote && selectedNote.relPath === se.relPath) selectedNote = null;
              updateBadges(); initGraphData(); toast('Session deleted'); render();
            } catch (err) { toast(err.message); }
          });
        };
        list.appendChild(row);
      }
    }
  }

  /* ==================== SCOPE POOL (ZERO-TOKEN MANAGER) ==================== */
  function renderScope(root) {
    root.className = '';
    const sc = state.scope || {};
    const routes = sc.routes || [];
    const triggers = sc.triggers || [];
    const poolSkills = sc.poolSkills || [];
    const poolPlugins = sc.poolPlugins || [];
    const globalSkills = sc.globalSkills || [];
    const globalMcps = sc.globalMcps || [];

    root.innerHTML =
      '<div class="kpis">' +
        '<div class="kpi" style="--kcolor:#8b5cf6"><div class="val">' + routes.length + '</div><div class="lbl">Folder Routes</div></div>' +
        '<div class="kpi" style="--kcolor:#10b981"><div class="val">' + poolSkills.length + '</div><div class="lbl">Pool Skills (0 tok)</div></div>' +
        '<div class="kpi" style="--kcolor:#38bdf8"><div class="val">' + poolPlugins.length + '</div><div class="lbl">Pool MCPs (0 tok)</div></div>' +
        '<div class="kpi" style="--kcolor:#fbbf24"><div class="val">' + (globalSkills.length + globalMcps.length) + '</div><div class="lbl">Global Loaded</div></div>' +
      '</div>' +
      '<div class="grid-2">' +
        '<div class="card"><h3>Global Skills &amp; MCPs (Save Tokens)</h3>' +
          '<div class="muted">Move project-specific skills/MCPs to the zero-token pool so unrelated chats stay fast.</div>' +
          '<div class="list" id="globList"></div>' +
        '</div>' +
        '<div class="card"><h3>Zero-Token Pool</h3><div class="list" id="poolList"></div></div>' +
      '</div>' +
      '<div class="grid-2">' +
        '<div class="card"><h3>Scoped Folders</h3><div class="list" id="routeList"></div></div>' +
        '<div class="card"><h3>Dynamic Intent Triggers</h3>' +
          '<div class="toolbar">' +
            '<input id="trId" placeholder="id (e.g. ui-design)" style="width:120px" />' +
            '<input id="trKw" placeholder="keywords (csv)" style="flex:1;min-width:110px" />' +
            '<input id="trSk" placeholder="skills (csv)" style="width:120px" />' +
            '<button class="primary sm" id="btnAddTr">+ Add</button>' +
          '</div>' +
          '<div class="list" id="trigList"></div>' +
        '</div>' +
      '</div>';

    const globList = root.querySelector('#globList');
    const allGlob = [
      ...globalSkills.map((s) => ({ name: typeof s === 'string' ? s : s.name, kind: 'skill' })),
      ...globalMcps.map((m) => ({ name: typeof m === 'string' ? m : m.name, kind: 'mcp' })),
    ].filter((x) => x.name && x.name !== 'antigravity-obsidian');
    if (!allGlob.length) globList.innerHTML = '<div class="muted">No loose global skills or MCPs wasting tokens.</div>';
    for (const item of allGlob) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = '<div class="row-main"><div class="row-title">' + esc(item.name) + '</div><div class="row-sub">Global ' + item.kind + '</div></div><button class="sm">Move to Pool</button>';
      row.querySelector('button').onclick = async () => {
        try { state = await callUiAction('pool_move', { name: item.name, kind: item.kind }); toast('Moved ' + item.name + ' to zero-token pool'); render(); } catch (e) { toast(e.message); }
      };
      globList.appendChild(row);
    }

    const poolList = root.querySelector('#poolList');
    if (!poolSkills.length && !poolPlugins.length) poolList.innerHTML = '<div class="muted">Pool is empty.</div>';
    for (const ps of poolSkills) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = '<div class="row-main"><div class="row-title">' + esc(ps) + '</div><div class="row-sub">skill-pool (0 tokens idle)</div></div><button class="sm">Restore</button>';
      row.querySelector('button').onclick = async () => {
        try { state = await callUiAction('pool_restore', { name: ps }); toast('Restored ' + ps); render(); } catch (e) { toast(e.message); }
      };
      poolList.appendChild(row);
    }
    for (const pp of poolPlugins) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = '<div class="row-main"><div class="row-title">' + esc(pp) + '</div><div class="row-sub">plugin-pool MCP (0 tokens idle)</div></div><span class="pill accent">MCP</span>';
      poolList.appendChild(row);
    }

    const routeList = root.querySelector('#routeList');
    if (!routes.length) routeList.innerHTML = '<div class="muted">No folder routes configured yet.</div>';
    for (const r of routes) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML =
        '<div class="row-main"><div class="row-title">' + esc(r.id || 'route') + '</div><div class="row-sub">' + esc((r.match || []).join(', ')) + '</div></div>' +
        (r.enforceSkillRead ? '<span class="pill warn">gate ON</span>' : '<span class="pill">' + ((r.mandatorySkills || []).length) + ' skills</span>') +
        '<button class="danger xs" title="Delete route">✕</button>';
      const btn = row.querySelector('button');
      btn.onclick = () => armOrRun(btn, 'rt:' + r.id, 'Del?', async () => {
        try { state = await callUiAction('remove_route', { id: r.id, cleanMaterialized: false }); toast('Route removed'); render(); } catch (e) { toast(e.message); }
      });
      routeList.appendChild(row);
    }

    root.querySelector('#btnAddTr').onclick = async () => {
      const id = root.querySelector('#trId').value.trim();
      const keywords = root.querySelector('#trKw').value.split(',').map((s) => s.trim()).filter(Boolean);
      const skills = root.querySelector('#trSk').value.split(',').map((s) => s.trim()).filter(Boolean);
      if (!id || !keywords.length) return toast('Trigger ID and keywords required');
      try { state = await callUiAction('set_trigger', { id, keywords, skills }); toast('Trigger saved'); render(); } catch (e) { toast(e.message); }
    };

    const trigList = root.querySelector('#trigList');
    if (!triggers.length) trigList.innerHTML = '<div class="muted">No intent triggers configured.</div>';
    for (const t of triggers) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML =
        '<div class="row-main"><div class="row-title">' + esc(t.id) + '</div><div class="row-sub">' + esc((t.keywords || []).join(', ')) + '</div></div>' +
        '<span class="pill accent">' + esc((t.skills || []).join(', ')) + '</span>' +
        '<button class="danger xs" title="Delete trigger">✕</button>';
      const btn = row.querySelector('button');
      btn.onclick = () => armOrRun(btn, 'tr:' + t.id, 'Del?', async () => {
        try { state = await callUiAction('remove_trigger', { id: t.id }); toast('Trigger deleted'); render(); } catch (e) { toast(e.message); }
      });
      trigList.appendChild(row);
    }
  }

  /* ==================== HYGIENE ==================== */
  function renderHygiene(root) {
    root.className = '';
    const h = state.hygiene || { duplicates: [], staleOrphans: [], brokenRefs: [], nativeKiOverlaps: [], bloatedSkills: [], duplicateSkills: [] };
    const bloatList = h.bloatedSkills || [];
    const dupSkillList = h.duplicateSkills || [];
    root.innerHTML =
      '<div class="toolbar">' +
        '<button id="btnAudit">Re-run Audit</button>' +
        '<button id="btnArchive" class="danger"' + ((h.duplicates || []).length ? '' : ' disabled') + '>Safe Archive Duplicates (' + (h.duplicates || []).length + ')</button>' +
      '</div>' +
      '<div class="grid-2">' +
        '<div class="card"><h3>Bloated Skills (&gt;12 KB Quota Risk) <span class="pill ' + (bloatList.length ? 'warn' : 'ok') + '">' + bloatList.length + '</span></h3><div class="list" id="hyBloat"></div></div>' +
        '<div class="card"><h3>Duplicate / Overlapping Skills <span class="pill ' + (dupSkillList.length ? 'warn' : 'ok') + '">' + dupSkillList.length + '</span></h3><div class="list" id="hyDupSk"></div></div>' +
        '<div class="card"><h3>Duplicate Memories <span class="pill ' + ((h.duplicates || []).length ? 'warn' : 'ok') + '">' + (h.duplicates || []).length + '</span></h3><div class="list" id="hyDups"></div></div>' +
        '<div class="card"><h3>Broken File References <span class="pill ' + ((h.brokenRefs || []).length ? 'warn' : 'ok') + '">' + (h.brokenRefs || []).length + '</span></h3><div class="list" id="hyRefs"></div></div>' +
        '<div class="card"><h3>Native KI Overlaps <span class="pill">' + (h.nativeKiOverlaps || []).length + '</span></h3><div class="list" id="hyKis"></div></div>' +
        '<div class="card"><h3>Stale Unlinked Notes <span class="pill">' + (h.staleOrphans || []).length + '</span></h3><div class="list" id="hyOrph"></div></div>' +
      '</div>';

    root.querySelector('#btnAudit').onclick = async () => {
      try { state = await callUiAction('consolidate', { dryRun: true }); updateBadges(); toast('Audit refreshed'); render(); } catch (e) { toast(e.message); }
    };
    root.querySelector('#btnArchive').onclick = async () => {
      try { state = await callUiAction('consolidate', { dryRun: false, archive: true }); updateBadges(); initGraphData(); toast('Duplicates archived to 99_Archivo/Memorias/'); render(); } catch (e) { toast(e.message); }
    };

    const bloatEl = root.querySelector('#hyBloat');
    bloatEl.innerHTML = bloatList.length
      ? bloatList.map((b) => '<div class="row"><div class="row-main"><div class="row-title">' + esc(b.name) + ' <span class="pill">' + esc(b.source || 'vault') + '</span></div><div class="row-sub">' + esc(b.sizeKB) + ' KB (~' + esc(b.approxTokens) + ' tok) · ' + esc(b.relPath) + '</div></div><button data-compact="' + esc(b.name) + '">Compact</button></div>').join('')
      : '<div class="muted">Clean — all skills are lean (&lt;12 KB).</div>';
    bloatEl.querySelectorAll('[data-compact]').forEach((btn) => {
      btn.onclick = async () => {
        const sName = btn.dataset.compact;
        btn.disabled = true;
        try {
          state = await callUiAction('compact_skill', { name: sName });
          updateBadges();
          const c = state.lastCompact || {};
          toast(c.status === 'ok' ? ('Compacted ' + sName + ': ' + c.beforeKB + 'KB -> ' + c.afterKB + 'KB (~' + c.savedTokensApprox + ' tok saved)') : (c.message || 'Done'));
          render();
        } catch (e) { btn.disabled = false; toast(e.message); }
      };
    });

    const dupSkEl = root.querySelector('#hyDupSk');
    dupSkEl.innerHTML = dupSkillList.length
      ? dupSkillList.map((d) => '<div class="row"><div class="row-main"><div class="row-title">' + esc(d.skillA) + (d.skillB && d.skillB !== d.skillA ? ' &harr; ' + esc(d.skillB) : ' (multi-scope)') + '</div><div class="row-sub">' + esc((d.scopes || []).join(' | ')) + '</div></div><span class="pill warn">' + Math.round((d.similarity || 1) * 100) + '% · ~' + esc(d.approxWastedTokens || 0) + 't</span></div>').join('')
      : '<div class="muted">Clean — no duplicate or overlapping skills detected.</div>';

    const dups = root.querySelector('#hyDups');
    dups.innerHTML = (h.duplicates || []).length
      ? h.duplicates.map((d) => '<div class="row clickable" data-note="' + esc(d.duplicatePath) + '"><div class="row-main"><div class="row-title">' + esc(d.duplicate) + '</div><div class="row-sub">Keep: ' + esc(d.keep) + '</div></div><span class="pill warn">' + Math.round(d.similarity * 100) + '%</span></div>').join('')
      : '<div class="muted">Clean — no near-duplicates detected.</div>';

    const refs = root.querySelector('#hyRefs');
    refs.innerHTML = (h.brokenRefs || []).length
      ? h.brokenRefs.map((b) => '<div class="row clickable" data-note="' + esc(b.relPath) + '"><div class="row-main"><div class="row-title">' + esc(b.title) + '</div><div class="row-sub">Missing: ' + esc((b.missingFiles || []).join(', ')) + '</div></div></div>').join('')
      : '<div class="muted">Clean — all project file references exist.</div>';

    const kis = root.querySelector('#hyKis');
    kis.innerHTML = (h.nativeKiOverlaps || []).length
      ? h.nativeKiOverlaps.map((k) => '<div class="row"><div class="row-main"><div class="row-title">' + esc(k.vaultNote) + '</div><div class="row-sub">KI: ' + esc(k.nativeKi) + ' (' + esc(k.surface) + ')</div></div><span class="pill">' + Math.round(k.similarity * 100) + '%</span></div>').join('')
      : '<div class="muted">No overlapping native Knowledge Items.</div>';

    const orph = root.querySelector('#hyOrph');
    orph.innerHTML = (h.staleOrphans || []).length
      ? h.staleOrphans.slice(0, 15).map((o) => '<div class="row clickable" data-note="' + esc(o.relPath) + '"><div class="row-main"><div class="row-title">' + esc(o.title) + '</div><div class="row-sub">' + esc(o.relPath) + '</div></div><span class="pill">' + esc(o.lastModified) + '</span></div>').join('')
      : '<div class="muted">No stale unlinked orphan notes.</div>';

    root.querySelectorAll('[data-note]').forEach((el) => {
      el.onclick = () => openNotePreview(el.dataset.note, el.querySelector('.row-title').textContent);
    });
  }

  /* ==================== SETTINGS & TOKEN OPTIMIZER ==================== */
  function renderSettings(root) {
    root.className = '';
    const st = state.settings || {};
    const tm = state.tokenMetrics || {};
    let chosenProfile = st.tokenProfile || 'balanced';
    const userPct = Math.min(100, Math.round(((tm.userChars || 0) / Math.max(tm.userMax || 1500, 1)) * 100));
    const memPct = Math.min(100, Math.round(((tm.memoryChars || 0) / Math.max(tm.memoryMax || 2500, 1)) * 100));

    root.innerHTML =
      '<div class="card">' +
        '<h3>Token Consumption Profile <span class="pill ok">Always-on: ~' + (tm.alwaysOnRuleEstTokens || 0) + ' tok (' + (tm.alwaysOnRuleBytes || 0) + 'B)</span></h3>' +
        '<div class="profile-grid" id="profGrid">' +
          '<div class="profile-card' + (chosenProfile === 'ultra' ? ' active' : '') + '" data-prof="ultra"><div class="pt"><span>Ultra-Lean</span><span class="pill ok">Min tokens</span></div><div class="pd">~145 tok rule · 680c SessionStart · 1 recall hit</div></div>' +
          '<div class="profile-card' + (chosenProfile === 'balanced' ? ' active' : '') + '" data-prof="balanced"><div class="pt"><span>Balanced</span><span class="pill accent">Default</span></div><div class="pd">~240 tok rule · 1000c SessionStart · 2 recall hits</div></div>' +
          '<div class="profile-card' + (chosenProfile === 'full' ? ' active' : '') + '" data-prof="full"><div class="pt"><span>Full Context</span><span class="pill">Max recall</span></div><div class="pd">~260 tok rule · 1400c SessionStart · 4 memories</div></div>' +
        '</div>' +
        '<div class="grid-2">' +
          '<div><div class="row-sub" style="margin-bottom:4px">USER.md quota: ' + (tm.userChars || 0) + ' / ' + (tm.userMax || 1500) + ' chars</div><div class="meter"><span style="width:' + userPct + '%"></span></div></div>' +
          '<div><div class="row-sub" style="margin-bottom:4px">MEMORY.md quota: ' + (tm.memoryChars || 0) + ' / ' + (tm.memoryMax || 2500) + ' chars</div><div class="meter"><span style="width:' + memPct + '%"></span></div></div>' +
        '</div>' +
      '</div>' +
      '<div class="grid-2">' +
        '<div class="card"><h3>Lifecycle Hooks &amp; Automation</h3>' +
          '<label class="toggle-row"><div><div class="row-title">SessionStart Project Context</div><div class="row-sub">Inject stack, antipatterns &amp; last session once per chat</div></div><input type="checkbox" id="stSes"' + (st.sessionStartEnabled !== false ? ' checked' : '') + ' /></label>' +
          '<label class="toggle-row"><div><div class="row-title">PreInvocation Auto-Recall</div><div class="row-sub">Local BM25 + 1-hop graph recall on turn 0</div></div><input type="checkbox" id="stRec"' + (st.autoRecall !== false ? ' checked' : '') + ' /></label>' +
          '<label class="toggle-row"><div><div class="row-title">Stop Auto-Checkpoints</div><div class="row-sub">Log edited files in 03_Sesiones/ after code turns</div></div><input type="checkbox" id="stChk"' + (st.autoCheckpoint !== false ? ' checked' : '') + ' /></label>' +
          '<label class="toggle-row"><div><div class="row-title">Proactive Vault Lookup</div><div class="row-sub">Allow agent to peek/triage Obsidian proactively</div></div><input type="checkbox" id="stPro"' + (st.proactiveLookup !== false ? ' checked' : '') + ' /></label>' +
          '<label class="toggle-row"><div><div class="row-title">Auto-Save Fixes &amp; Skills</div><div class="row-sub">Persist non-trivial fixes without spam</div></div><input type="checkbox" id="stSav"' + (st.autoSave !== false ? ' checked' : '') + ' /></label>' +
        '</div>' +
        '<div class="card"><h3>Agent Identity &amp; Language</h3>' +
          '<div class="grid-2">' +
            '<label class="fld">AI Name<input id="stAiName" value="' + esc(st.aiName || 'Hermes') + '" /></label>' +
            '<label class="fld">User Callsign<input id="stCall" value="' + esc(st.userCallsign || 'Usuario') + '" /></label>' +
          '</div>' +
          '<label class="fld">Language<select id="stLang">' +
            '<option value="auto"' + (st.language === 'auto' ? ' selected' : '') + '>Auto</option>' +
            '<option value="es"' + (st.language === 'es' ? ' selected' : '') + '>Español</option>' +
            '<option value="en"' + (st.language === 'en' ? ' selected' : '') + '>English</option>' +
          '</select></label>' +
          '<label class="fld">Execution Style / Personality<textarea id="stPers" style="min-height:68px;font-family:inherit">' + esc(st.personality || '') + '</textarea></label>' +
          '<div class="toolbar"><button class="primary" id="btnSaveSettings">Save &amp; Apply Live</button></div>' +
        '</div>' +
      '</div>';

    root.querySelectorAll('.profile-card').forEach((c) => {
      c.onclick = () => {
        chosenProfile = c.dataset.prof;
        root.querySelectorAll('.profile-card').forEach((x) => x.classList.toggle('active', x.dataset.prof === chosenProfile));
      };
    });

    root.querySelector('#btnSaveSettings').onclick = async () => {
      try {
        state = await callUiAction('save_settings', {
          settings: {
            tokenProfile: chosenProfile,
            sessionStartEnabled: root.querySelector('#stSes').checked,
            autoRecall: root.querySelector('#stRec').checked,
            autoCheckpoint: root.querySelector('#stChk').checked,
            proactiveLookup: root.querySelector('#stPro').checked,
            autoSave: root.querySelector('#stSav').checked,
            aiName: root.querySelector('#stAiName').value.trim(),
            userCallsign: root.querySelector('#stCall').value.trim(),
            language: root.querySelector('#stLang').value,
            personality: root.querySelector('#stPers').value.trim(),
          },
        });
        updateBadges();
        toast('Settings applied live (AGENTS.md refreshed)');
        render();
      } catch (e) { toast(e.message); }
    };
  }

  function updateTabButtons() {
    document.querySelectorAll('#tabBar button').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === activeTab);
    });
  }

  function render() {
    const root = document.getElementById('content');
    if (!state) { root.innerHTML = '<div class="empty-state">Loading Obsidian Brain snapshot...</div>'; return; }
    if (activeTab === 'overview') renderOverview(root);
    else if (activeTab === 'graph') renderGraphTab(root);
    else if (activeTab === 'memories') renderMemories(root);
    else if (activeTab === 'projects') renderProjects(root);
    else if (activeTab === 'library') renderLibrary(root);
    else if (activeTab === 'scope') renderScope(root);
    else if (activeTab === 'hygiene') renderHygiene(root);
    else if (activeTab === 'settings') renderSettings(root);
  }

  document.querySelectorAll('#tabBar button').forEach((b) => {
    b.onclick = () => { activeTab = b.dataset.tab; updateTabButtons(); render(); };
  });

  document.getElementById('btnRefresh').onclick = async () => {
    try { state = await callUiAction('refresh'); updateBadges(); initGraphData(); toast('Refreshed'); render(); } catch (e) { toast(e.message); }
  };
  document.getElementById('btnSync').onclick = async () => {
    try { state = await callUiAction('sync_now'); updateBadges(); initGraphData(); toast('Vault & KIs synced'); render(); } catch (e) { toast(e.message); }
  };

  window.addEventListener('resize', () => { if (activeTab === 'graph') drawGraphFrame(); });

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
          updateBadges(); initGraphData(); render();
        } catch (e) {}
      }
    } catch (e) {
      document.getElementById('content').innerHTML = '<div class="empty-state">Standalone preview (no MCP Apps host detected).</div>';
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
