#!/usr/bin/env node
/**
 * Antigravity <-> Obsidian MCP Server
 * Exposes canonical, token-lean tools + native Antigravity 2.0 MCP App (ui://) over stdio JSON-RPC.
 * Works natively in Antigravity App (2.0), Antigravity IDE, and Antigravity CLI.
 * Preserves backwards-compatible handlers for legacy tool aliases without listing duplicates.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const { PLUGIN_VERSION } = require('./version');

const APP_RESOURCE_URI = 'ui://obsidian/hub.html';
const APP_MIME_TYPE = 'text/html;profile=mcp-app';

function lazyModule(modulePath) {
  let loaded = null;
  const load = () => (loaded || (loaded = require(modulePath)));
  return new Proxy({}, {
    get(_target, prop) {
      const mod = load();
      const val = mod[prop];
      return typeof val === 'function' ? val.bind(mod) : val;
    },
  });
}

const vaultDetector = lazyModule('./vault-detector');
const syncEngine = lazyModule('./sync-engine');
const toolsEngine = lazyModule('./tools-engine');
const workspaceRouter = lazyModule('./workspace-router');
const fastCtx = lazyModule('./project-context-fast');
const mcpAppUi = lazyModule('./mcp-app-ui');

function isPathInsideVault(vaultPath, targetPath) {
  if (!vaultPath || !targetPath) return false;
  try {
    const resolvedVault = fs.existsSync(vaultPath) ? fs.realpathSync(vaultPath) : path.resolve(vaultPath);
    const resolvedTarget = fs.existsSync(targetPath) ? fs.realpathSync(targetPath) : path.resolve(targetPath);
    const prefix = resolvedVault.endsWith(path.sep) ? resolvedVault : resolvedVault + path.sep;
    if (process.platform === 'win32') {
      return resolvedTarget.toLowerCase() === resolvedVault.toLowerCase()
        || resolvedTarget.toLowerCase().startsWith(prefix.toLowerCase());
    }
    return resolvedTarget === resolvedVault || resolvedTarget.startsWith(prefix);
  } catch (e) {
    return false;
  }
}

function openObsidianUriSafely(uri) {
  if (typeof uri !== 'string' || !/^obsidian:\/\/open\?vault=[^"'&\s]+&file=[^"'&\s]+$/i.test(uri)) {
    throw new Error('URI de Obsidian invalida.');
  }
  const child = process.platform === 'win32'
    ? spawn('rundll32.exe', ['url.dll,FileProtocolHandler', uri], { detached: true, stdio: 'ignore', shell: false })
    : (process.platform === 'darwin'
      ? spawn('open', [uri], { detached: true, stdio: 'ignore', shell: false })
      : spawn('xdg-open', [uri], { detached: true, stdio: 'ignore', shell: false }));
  child.unref();
}

function getVaultPath() {
  const customPath = process.env.OBSIDIAN_VAULT_PATH;
  const vault = vaultDetector.ensureOrCreateDefaultVault(customPath);
  return vault ? vault.path : null;
}

function resolveEffectiveWorkspace(args = {}) {
  const candidate = args.workspacePath || args.workspace || args.cwd;
  if (candidate && typeof candidate === 'string' && fs.existsSync(candidate)) {
    return fastCtx.resolveWorkspaceRoot(candidate);
  }
  return process.cwd();
}

function resolveProjectName(args = {}) {
  if (args.project && typeof args.project === 'string' && args.project.trim()) {
    return args.project.trim();
  }
  const ws = resolveEffectiveWorkspace(args);
  try {
    return syncEngine.detectWorkspaceStack(ws).name || path.basename(ws);
  } catch (e) {
    return path.basename(ws);
  }
}

// Canonical Ultra-Lean Tools (4 model-visible + 1 app-only = 5 total; ~65% smaller schema)
// All previous 10+19 tool names remain supported as hidden backwards-compatible aliases in executeTool().
const TOOLS = [
  {
    name: 'obsidian_read',
    description: 'Read/search Obsidian vault: BM25+graph triage/search (query), note/section peek (note), bounded skill read (skill, section), project snapshot (mode="context"), or repo GPS map+hotspots (mode="map").',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        note: { type: 'string' },
        skill: { type: 'string' },
        section: { type: 'string' },
        mode: { type: 'string', enum: ['triage', 'search', 'peek', 'full', 'context', 'map'] },
        project: { type: 'string' },
        folder: { type: 'string', enum: ['Memoria', 'Skills', 'Proyectos', 'Sesiones', 'Todas'] },
        maxChars: { type: 'number' },
        offset: { type: 'number' },
        workspacePath: { type: 'string' },
      },
    },
  },
  {
    name: 'obsidian_save',
    description: 'Save/manage persistent Obsidian knowledge: technical fix/ADR (memory), rules/antipatterns/core/user habits, procedural skills, or session checkpoints.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['memory', 'core', 'user', 'rule', 'antipattern', 'skill', 'session'] },
        action: { type: 'string', enum: ['save', 'add', 'append', 'replace', 'prune', 'remove', 'list', 'last', 'recall'] },
        title: { type: 'string' },
        content: { type: 'string' },
        summary: { type: 'string' },
        takeaway: { type: 'string' },
        project: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        scope: { type: 'string', enum: ['global', 'project'] },
        workspacePath: { type: 'string' },
      },
      required: ['kind'],
    },
  },
  {
    name: 'obsidian_admin',
    description: 'Vault admin, hygiene, skill compaction (>12KB), CLI tools & workspace scoping. See antigravity-obsidian SKILL for advanced params.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'sync', 'consolidate', 'compact_skill', 'open', 'tool', 'scope'] },
        name: { type: 'string' },
        dryRun: { type: 'boolean' },
        archive: { type: 'boolean' },
        params: { type: 'object' },
        workspacePath: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'obsidian_hub_ui',
    description: 'Open Obsidian Brain interactive UI panel.',
    inputSchema: {
      type: 'object',
      properties: { workspacePath: { type: 'string' } },
    },
    _meta: {
      ui: { resourceUri: APP_RESOURCE_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Obsidian Brain' },
          { type: 'global', title: 'Obsidian Brain' },
        ],
      },
    },
  },
  {
    name: 'obsidian_ui_action',
    description: 'Internal app-only UI actions for Obsidian Brain.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'refresh', 'read_note', 'save_note', 'delete_note',
            'save_memory', 'add_antipattern', 'remove_antipattern',
            'prune_sessions', 'save_skill', 'delete_skill',
            'save_settings', 'pool_move', 'pool_restore',
            'set_trigger', 'remove_trigger', 'remove_route',
            'sync_now', 'team_sync', 'consolidate', 'compact_skill', 'open_obsidian',
          ],
        },
        notePath: { type: 'string' },
        mode: { type: 'string', enum: ['archive', 'delete'] },
        title: { type: 'string' },
        summary: { type: 'string' },
        content: { type: 'string' },
        project: { type: 'string' },
        rule: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        kind: { type: 'string', enum: ['skill', 'mcp'] },
        id: { type: 'string' },
        keywords: { type: 'array', items: { type: 'string' } },
        skills: { type: 'array', items: { type: 'string' } },
        ruleHint: { type: 'string' },
        maxDays: { type: 'number' },
        keepPerProject: { type: 'number' },
        dryRun: { type: 'boolean' },
        archive: { type: 'boolean' },
        cleanMaterialized: { type: 'boolean' },
        settings: { type: 'object' },
        workspacePath: { type: 'string' },
      },
      required: ['action'],
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
];

function computeTokenMetrics(vaultPath, bridgeSettings) {
  const skillInstaller = require('./skill-installer');
  let ruleBytes = 0;
  try {
    const rulePath = skillInstaller.getNativePluginRulePath()
      || path.join(skillInstaller.getGlobalConfigDir(), 'rules', 'obsidian-brain.md');
    if (rulePath && fs.existsSync(rulePath)) {
      ruleBytes = fs.statSync(rulePath).size;
    }
  } catch (e) {}
  const quotas = syncEngine.getHermesQuotas(vaultPath) || {};
  const modelToolsCount = TOOLS.filter((t) => {
    const vis = t._meta && t._meta.ui && t._meta.ui.visibility;
    return !(Array.isArray(vis) && vis.length > 0 && !vis.includes('model'));
  }).length;
  return {
    tokenProfile: bridgeSettings.tokenProfile,
    alwaysOnRuleBytes: ruleBytes,
    alwaysOnRuleEstTokens: Math.ceil(ruleBytes / 4),
    sessionStartBudgetChars: bridgeSettings.sessionStartEnabled ? bridgeSettings.sessionStartMaxChars : 0,
    sessionStartEstTokens: bridgeSettings.sessionStartEnabled ? Math.ceil(bridgeSettings.sessionStartMaxChars / 4) : 0,
    recallBudgetChars: bridgeSettings.autoRecall ? bridgeSettings.recallMaxChars : 0,
    modelToolsCount,
    userChars: quotas.userChars || 0,
    userMax: quotas.userLimit || syncEngine.HERMES_USER_MAX_CHARS || 1500,
    memoryChars: quotas.memChars || 0,
    memoryMax: quotas.memLimit || syncEngine.HERMES_MEMORY_MAX_CHARS || 2500,
  };
}

function buildHubSnapshot(vaultPath, workspacePath) {
  const skillInstaller = require('./skill-installer');
  syncEngine.ensureVaultStructure(vaultPath);
  const stats = syncEngine.getVaultStats(vaultPath);
  const manifest = syncEngine.getContextManifest(vaultPath);
  const rawProjects = syncEngine.listProjects(vaultPath) || [];
  const projects = rawProjects.map((p) => ({
    name: p.name,
    stack: p.stack || '',
    relPath: p.relPath || '',
    antipatterns: syncEngine.listProjectAntipatterns(vaultPath, p.name) || [],
  }));
  const graph = syncEngine.getGraphData(vaultPath);
  const hygiene = syncEngine.consolidateVault(vaultPath, { dryRun: true, workspacePath });
  const nativeKnowledgeItems = syncEngine.listNativeKnowledgeItems();
  const routesCfg = workspaceRouter.loadRoutesConfig();
  const audit = workspaceRouter.auditGlobalScope();
  const bridgeState = skillInstaller.resolveBridgeState(vaultPath);
  const fastSettings = fastCtx.loadBridgeSettingsFast();

  // Sessions list (newest first)
  const sesDir = path.join(vaultPath, '03_Sesiones');
  const sessions = [];
  if (fs.existsSync(sesDir)) {
    try {
      const files = fs.readdirSync(sesDir)
        .filter((f) => f.endsWith('.md') && !f.startsWith('00'))
        .map((f) => {
          const fp = path.join(sesDir, f);
          const st = fs.statSync(fp);
          return { f, fp, mtime: st.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 60);
      for (const item of files) {
        const base = item.f.replace(/\.md$/, '');
        const dm = base.match(/^(\d{4}-\d{2}-\d{2})\s*-\s*(.+)$/);
        sessions.push({
          name: base,
          date: dm ? dm[1] : new Date(item.mtime).toISOString().split('T')[0],
          project: dm ? dm[2] : 'General',
          relPath: `03_Sesiones/${item.f}`,
        });
      }
    } catch (e) {}
  }

  const rawGraphNodes = (graph.nodes || []).slice(0, 260);
  const rawGraphEdges = (graph.links || graph.edges || []).slice(0, 600);
  const normalizedNodes = rawGraphNodes.map((n) => ({
    id: n.id,
    label: n.label || n.id,
    type: n.group || n.type || 'other',
    group: n.group || n.type || 'other',
    path: n.relPath || n.path || '',
    relPath: n.relPath || n.path || '',
  }));

  return {
    version: PLUGIN_VERSION,
    vaultName: path.basename(vaultPath),
    vaultPath,
    stats,
    memories: (manifest.memories || []).slice(0, 150).map((m) => ({
      title: m.title,
      category: m.category,
      project: m.project || '',
      summary: m.summary || '',
      tags: m.tags || [],
      relPath: m.relPath || '',
      updated: m.updated || '',
      links: m.links || [],
    })),
    skills: (manifest.skills || []).slice(0, 100).map((s) => ({
      name: s.name,
      scope: s.scope || 'global',
      project: s.project || '',
      description: s.description || '',
      relPath: s.relPath || '',
    })),
    sessions,
    projects,
    graph: {
      nodes: normalizedNodes,
      edges: rawGraphEdges,
    },
    hygiene: {
      scannedMemories: hygiene.scannedMemories,
      duplicates: hygiene.duplicates,
      brokenRefs: hygiene.brokenRefs,
      staleOrphans: hygiene.staleOrphans,
      nativeKiOverlaps: hygiene.nativeKiOverlaps,
      archived: hygiene.archived,
    },
    nativeKnowledgeItems,
    settings: {
      aiName: bridgeState.aiName,
      userCallsign: bridgeState.userCallsign,
      personality: bridgeState.personality,
      language: bridgeState.bridgeConfig.language || 'auto',
      tokenProfile: bridgeState.tokenProfile || fastSettings.tokenProfile,
      sessionStartEnabled: bridgeState.sessionStartEnabled !== false,
      autoRecall: bridgeState.autoRecall !== false,
      autoCheckpoint: bridgeState.autoCheckpoint !== false,
      proactiveLookup: bridgeState.proactiveLookup !== false,
      autoSave: bridgeState.autoSave !== false,
    },
    tokenMetrics: computeTokenMetrics(vaultPath, fastSettings),
    scope: {
      routes: routesCfg.routes || [],
      triggers: routesCfg.triggers || [],
      poolSkills: (audit.pool && audit.pool.skills) || [],
      poolPlugins: (audit.pool && audit.pool.plugins) || [],
      globalSkills: (audit.global && audit.global.skills) || [],
      globalMcps: (audit.global && audit.global.mcpServers) || [],
    },
  };
}

function findNoteInVault(vaultPath, noteNameOrPath) {
  let noteName = (noteNameOrPath || '').trim();
  if (!noteName) return null;
  if (noteName.includes('\0')) return null;
  // Reject explicit path traversal or absolute paths outside the vault
  if (path.isAbsolute(noteName) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(noteName)) {
    return null;
  }
  if (!noteName.endsWith('.md')) noteName += '.md';

  const candidates = [
    path.join(vaultPath, noteName),
    path.join(vaultPath, '00_Agente', 'Memorias', noteName),
    path.join(vaultPath, '01_Skills', noteName),
    path.join(vaultPath, '02_Proyectos', noteName),
    path.join(vaultPath, '02_Proyectos', noteName.replace(/\.md$/, ''), 'ARCHITECTURE.md'),
    path.join(vaultPath, '03_Sesiones', noteName),
    path.join(vaultPath, 'Antigravity', noteName),
  ];

  for (const c of candidates) {
    if (isPathInsideVault(vaultPath, c) && fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }

  const baseLower = path.basename(noteName).toLowerCase();
  const skipDirs = new Set(['.obsidian', '.git', '.trash', 'node_modules']);
  let found = null;
  function walk(dir) {
    if (found || !fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (f.isSymbolicLink()) continue;
      if (f.isDirectory()) {
        if (!skipDirs.has(f.name)) walk(path.join(dir, f.name));
      } else if (f.name.toLowerCase() === baseLower) {
        const candidate = path.join(dir, f.name);
        if (isPathInsideVault(vaultPath, candidate)) {
          found = candidate;
          return;
        }
      }
    }
  }
  walk(vaultPath);
  return found;
}

function handleSessionLast(vaultPath, pName) {
  const sesFolder = path.join(vaultPath, '03_Sesiones');
  if (!fs.existsSync(sesFolder)) {
    return { content: [{ type: 'text', text: 'No hay sesiones registradas.' }] };
  }
  const files = fs.readdirSync(sesFolder).filter((f) => f.endsWith('.md') && !f.startsWith('00'));
  const list = [];
  for (const f of files) {
    try {
      const fp = path.join(sesFolder, f);
      const c = fs.readFileSync(fp, 'utf8');
      let proj = '';
      const mP = c.match(/^project:\s*["']?([^"'\r\n]+)["']?/m);
      if (mP) proj = mP[1].trim();
      if (pName && proj.toLowerCase() !== pName.toLowerCase() && !f.toLowerCase().includes(pName.toLowerCase())) continue;
      const stat = fs.statSync(fp);
      list.push({ file: f, path: fp, content: c, mtime: stat.mtimeMs, project: proj });
    } catch (e) {}
  }
  list.sort((a, b) => b.mtime - a.mtime);
  if (list.length === 0) {
    return { content: [{ type: 'text', text: `Sin sesiones previas para ${pName || 'este workspace'}.` }] };
  }
  const latest = list[0];
  const milestones = [];
  const mRegex = /##\s*(\d{2}:\d{2})\s*[—–-]\s*([^\r\n]+)\r?\n([\s\S]*?)(?=(?:\r?\n##\s*\d{2}:\d{2}\s*[—–-])|(?:\r?\n---)|$)/g;
  let mMatch;
  while ((mMatch = mRegex.exec(latest.content)) !== null) {
    milestones.push({ time: mMatch[1], summary: mMatch[2].trim(), details: mMatch[3].trim() });
  }
  let summary = '';
  let details = '';
  if (milestones.length > 0) {
    const lastM = milestones[milestones.length - 1];
    summary = lastM.summary;
    details = lastM.details;
  } else {
    const mSum = latest.content.match(/>\s*\[!NOTE\]\s*\*\*(?:Último Hito|Resumen)[^\r\n]*\*\*\r?\n>\s*([^\r\n]+)/i)
      || latest.content.match(/^summary:\s*["']?([^"'\r\n]+)["']?/m);
    summary = mSum ? mSum[1].trim() : 'Sin resumen';
    const mWork = latest.content.match(/##\s*Trabajo Realizado y Decisiones Técnicas[^\r\n]*\r?\n([\s\S]*?)(?:---|\n##|$)/i);
    details = mWork ? mWork[1].trim() : '';
  }
  if (details.length > 1000) details = details.slice(0, 1000) + '...';
  return {
    content: [{
      type: 'text',
      text: `[SESION PREVIA: ${latest.project || 'General'}]\nResumen: ${summary}\n${details ? `\nDetalles:\n${details}` : ''}`,
    }],
  };
}

async function executeTool(name, args = {}) {
  const vaultPath = getVaultPath();
  if (!vaultPath) {
    return {
      isError: true,
      content: [{ type: 'text', text: 'Error: No se encontro ningun Vault de Obsidian activo en el sistema.' }],
    };
  }

  try {
    // Normalize legacy tool aliases to unified handlers
    if (name === 'obsidian_add_antipattern') {
      return executeTool('obsidian_antipattern', { ...args, action: 'add' });
    }
    if (name === 'obsidian_list_antipatterns') {
      return executeTool('obsidian_antipattern', { ...args, action: 'list' });
    }
    if (name === 'obsidian_session_save') {
      return executeTool('obsidian_session', { ...args, action: 'save' });
    }
    if (name === 'obsidian_session_last') {
      return executeTool('obsidian_session', { ...args, action: 'last' });
    }
    if (name === 'obsidian_session_list') {
      return executeTool('obsidian_session', { ...args, action: 'list' });
    }
    if (name === 'session_recall' || name === 'obsidian_session_recall') {
      return executeTool('obsidian_session', { ...args, action: 'recall' });
    }
    if (name === 'obsidian_session_prune' || name === 'session_prune') {
      return executeTool('obsidian_session', { ...args, action: 'prune' });
    }
    if (name === 'obsidian_save_skill') {
      return executeTool('skill_save', {
        skill_name: args.name || args.skill_name,
        content: args.instructions || args.content,
        description: args.description,
        scope: args.scope || 'global',
        triggers: args.triggers,
        workspacePath: args.workspacePath,
      });
    }
    if (name === 'obsidian_tool_create' || name === 'tool_create') {
      return executeTool('obsidian_tool', { ...args, action: 'create' });
    }
    if (name === 'obsidian_tool_install' || name === 'tool_install') {
      return executeTool('obsidian_tool', { ...args, action: 'install' });
    }
    if (name === 'obsidian_tool_list' || name === 'tool_list') {
      return executeTool('obsidian_tool', { ...args, action: 'list' });
    }
    if (name === 'obsidian_tool_run' || name === 'tool_run') {
      return executeTool('obsidian_tool', { ...args, action: 'run' });
    }
    if (name === 'obsidian_tool_uninstall' || name === 'tool_uninstall') {
      return executeTool('obsidian_tool', { ...args, action: 'uninstall' });
    }

    switch (name) {
      case 'obsidian_read': {
        if (args.skill) {
          return executeTool('skill_get', {
            skill_name: args.skill,
            section: args.section,
            maxChars: args.maxChars,
            offset: args.offset,
            full: args.mode === 'full',
            workspacePath: args.workspacePath,
          });
        }
        if (args.note || args.noteName) {
          return executeTool('obsidian_peek', {
            noteName: args.note || args.noteName,
            mode: args.mode === 'full' ? 'full' : 'peek',
            section: args.section,
            maxChars: args.maxChars,
            offset: args.offset,
          });
        }
        if (args.mode === 'map') {
          const ws = resolveEffectiveWorkspace(args);
          const projInfo = fastCtx.resolveProjectForWorkspace(vaultPath, { project: args.project, workspacePath: ws });
          const parts = [`[Obsidian Repo Map: ${projInfo.projectName || path.basename(ws)}]`];
          let hasSavedMap = false;
          if (projInfo.archFile && fs.existsSync(projInfo.archFile)) {
            const raw = fs.readFileSync(projInfo.archFile, 'utf8');
            const mSec = raw.match(/##\s*Mapa del C[oó]digo[^\r\n]*\r?\n([\s\S]*?)(?=\r?\n##\s|\r?\n---|$)/i);
            if (mSec && mSec[1].trim()) {
              parts.push('## Mapa del Código\n' + mSec[1].trim());
              hasSavedMap = true;
            }
            const hSec = raw.match(/##\s*Hotspots Activos[^\r\n]*\r?\n([\s\S]*?)(?=\r?\n##\s|\r?\n---|$)/i);
            if (hSec && hSec[1].trim()) {
              parts.push('## Hotspots Activos\n' + hSec[1].trim());
            }
          }
          if (!hasSavedMap && ws && fs.existsSync(ws)) {
            const liveMap = syncEngine.buildRepoMapFast(ws);
            if (liveMap.markdownLines.length > 0) {
              parts.push('## Mapa del Código (en vivo)\n' + liveMap.markdownLines.join('\n'));
            }
          }
          return { content: [{ type: 'text', text: parts.join('\n\n') }] };
        }
        if (args.mode === 'context' || (!args.query && (args.project || args.workspacePath))) {
          return executeTool('obsidian_project_context', {
            project: args.project,
            workspacePath: args.workspacePath,
          });
        }
        return executeTool('obsidian_triage', {
          query: args.query || '',
          mode: args.mode === 'search' ? 'search' : 'triage',
          project: args.project,
          folder: args.folder,
        });
      }

      case 'obsidian_save': {
        const kind = String(args.kind || 'memory').toLowerCase();
        if (kind === 'memory') {
          return executeTool('obsidian_save_memory', {
            title: args.title,
            content: args.content,
            summary: args.summary,
            takeaway: args.takeaway,
            project: args.project,
            tags: args.tags,
            workspacePath: args.workspacePath,
          });
        }
        if (kind === 'skill') {
          return executeTool('skill_save', {
            skill_name: args.title || args.skill_name || args.name,
            content: args.content,
            description: args.summary || args.description,
            scope: args.scope || 'global',
            triggers: args.tags,
            workspacePath: args.workspacePath,
          });
        }
        if (kind === 'session') {
          return executeTool('obsidian_session', {
            action: args.action || 'save',
            project: args.project,
            summary: args.summary || args.title,
            content: args.content,
            query: args.title || args.summary,
            workspacePath: args.workspacePath,
          });
        }
        return executeTool('obsidian_memory', {
          kind,
          action: args.action || 'add',
          content: args.content || args.summary || args.title,
          project: args.project,
          workspacePath: args.workspacePath,
        });
      }

      case 'obsidian_admin': {
        const extra = (args.params && typeof args.params === 'object') ? args.params : {};
        const merged = {
          ...extra,
          workspacePath: args.workspacePath || extra.workspacePath,
          name: args.name || extra.name,
          dryRun: args.dryRun !== undefined ? args.dryRun : extra.dryRun,
          archive: args.archive !== undefined ? args.archive : extra.archive,
        };
        const act = String(args.action || 'status').toLowerCase();
        if (act === 'scope') {
          return executeTool('obsidian_workspace_scope', {
            ...merged,
            action: extra.scopeAction || extra.action || 'inspect',
          });
        }
        return executeTool('obsidian_vault', {
          ...merged,
          action: act,
          toolAction: extra.toolAction || extra.action,
        });
      }

      case 'obsidian_project_context': {
        const ws = resolveEffectiveWorkspace(args);
        const snap = syncEngine.getProjectContextSnapshot(vaultPath, {
          project: args.project,
          workspacePath: ws,
          maxChars: 900,
        });
        return {
          content: [{ type: 'text', text: snap.text || `Sin contexto previo para ${snap.project || 'workspace actual'}.` }],
        };
      }

      case 'obsidian_triage': {
        if (args.mode === 'search' || args.folder) {
          return executeTool('obsidian_search', args);
        }
        const result = syncEngine.triageContext(vaultPath, args.query, {
          project: args.project,
          limit: args.limit || 2,
        });
        const outLines = [];
        const matchedSkills = Array.isArray(result.skillMatches) && result.skillMatches.length > 0
          ? result.skillMatches
          : (result.skillMatch ? [result.skillMatch] : []);
        for (const s of matchedSkills) {
          const proj = s.project ? `, ${s.project}` : '';
          outLines.push(`Skill: ${s.name} (${s.scope}${proj}) -> obsidian_skill(action="get", skill_name="${s.name}") — ${s.summary}`);
        }
        for (const m of result.memories || []) {
          const via = m.viaGraph ? ` [via [[${m.viaGraph}]]]` : '';
          const proj = m.project ? ` [${m.project}]` : '';
          outLines.push(`- [[${m.title}]]${proj}${via}: ${m.takeaway || m.summary || m.snippet || ''}`);
        }
        return {
          content: [{
            type: 'text',
            text: outLines.length > 0 ? outLines.join('\n') : `Sin antecedentes para "${args.query}".`,
          }],
        };
      }

      case 'obsidian_peek': {
        if (args.section) {
          const result = syncEngine.peekMemory(vaultPath, args.noteName || args.noteNameOrPath, {
            section: args.section,
            maxChars: args.maxChars,
          });
          if (result.error) {
            return { isError: true, content: [{ type: 'text', text: result.error }] };
          }
          return {
            content: [{
              type: 'text',
              text: `# ${result.title} [${result.section || result.category.toUpperCase()}]\n\n${result.solution}`,
            }],
          };
        }
        if (args.mode === 'full' || args.maxChars !== undefined || args.offset !== undefined) {
          return executeTool('obsidian_read_note', {
            noteNameOrPath: args.noteName || args.noteNameOrPath,
            maxChars: args.maxChars,
            offset: args.offset,
          });
        }
        const result = syncEngine.peekMemory(vaultPath, args.noteName || args.noteNameOrPath);
        if (result.error) {
          return { isError: true, content: [{ type: 'text', text: result.error }] };
        }
        return {
          content: [{
            type: 'text',
            text: `# ${result.title} [${result.category.toUpperCase()}]\nResumen: ${result.summary}\n\nSolucion:\n${result.solution}`,
          }],
        };
      }

      case 'obsidian_memory': {
        const kind = String(args.kind || 'rule').toLowerCase();
        const act = String(args.action || (kind === 'antipattern' ? 'list' : 'add')).toLowerCase();
        if (kind === 'antipattern') {
          return executeTool('obsidian_antipattern', {
            action: act,
            rule: args.content || args.rule,
            project: args.project,
            workspacePath: args.workspacePath,
          });
        }
        if (kind === 'core' || (kind === 'user' && (act === 'replace' || act === 'prune'))) {
          return executeTool('memory_update', {
            target: kind === 'core' ? 'MEMORY.md' : 'USER.md',
            operation: act === 'add' ? 'append' : act,
            content: args.content || '',
          });
        }
        return executeTool('obsidian_learn', {
          habit: args.content || args.habit || '',
          project: kind === 'user' ? 'global' : args.project,
          workspacePath: args.workspacePath,
        });
      }

      case 'obsidian_skill': {
        const act = String(args.action || 'get').toLowerCase();
        if (act === 'save') {
          return executeTool('skill_save', args);
        }
        return executeTool('skill_get', args);
      }

      case 'obsidian_vault': {
        const act = String(args.action || 'status').toLowerCase();
        if (act === 'sync') return executeTool('obsidian_sync_all', args);
        if (act === 'consolidate') return executeTool('obsidian_consolidate', args);
        if (act === 'compact_skill') {
          const ws = resolveEffectiveWorkspace(args);
          const skillTarget = args.name || args.skill_name || args.toolName;
          const res = syncEngine.compactSkill(vaultPath, skillTarget, {
            workspacePath: ws,
            targetMaxChars: args.targetMaxChars,
          });
          return {
            isError: res && res.status === 'error',
            content: [{ type: 'text', text: JSON.stringify(res) }],
          };
        }
        if (act === 'open') return executeTool('obsidian_open_note', args);
        if (act === 'tool') return executeTool('obsidian_tool', { ...args, action: args.toolAction || 'list' });
        return executeTool('obsidian_status', args);
      }

      case 'obsidian_status': {
        const stats = syncEngine.getVaultStats(vaultPath);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              connected: true,
              vaultName: path.basename(vaultPath),
              vaultPath,
              stats,
            }),
          }],
        };
      }

      case 'obsidian_search': {
        const normText = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        const query = normText(args.query || '').trim();
        if (!query) {
          return { content: [{ type: 'text', text: 'Consulta vacia.' }] };
        }
        const queryTerms = query.split(/\s+/).map((t) => t.trim()).filter((t) => t.length >= 2);
        const matchesHaystack = (rawHay) => {
          const hay = normText(rawHay);
          if (hay.includes(query)) return true;
          if (queryTerms.length > 1) return queryTerms.every((t) => hay.includes(t));
          return false;
        };
        const folderMap = {
          Memoria: path.join(vaultPath, '00_Agente', 'Memorias'),
          Skills: path.join(vaultPath, '01_Skills'),
          Proyectos: path.join(vaultPath, '02_Proyectos'),
          Sesiones: path.join(vaultPath, '03_Sesiones'),
        };
        const limit = Math.min(Math.max(Number(args.limit) || 8, 1), 25);

        // Fast path: query prebuilt manifest index first for Memoria/Skills/Proyectos/Todas
        const matches = [];
        const seenPaths = new Set();
        const addMatch = (title, relPath, preview) => {
          if (matches.length >= limit || seenPaths.has(relPath)) return;
          seenPaths.add(relPath);
          matches.push({ title, path: relPath, preview: (preview || '').slice(0, 140) });
        };

        if (!args.folder || args.folder === 'Todas' || args.folder === 'Memoria' || args.folder === 'Skills' || args.folder === 'Proyectos') {
          try {
            const manifest = syncEngine.getContextManifest(vaultPath);
            const includeMem = !args.folder || args.folder === 'Todas' || args.folder === 'Memoria';
            const includeSki = !args.folder || args.folder === 'Todas' || args.folder === 'Skills';
            const includePro = !args.folder || args.folder === 'Todas' || args.folder === 'Proyectos';
            if (includeSki) {
              for (const s of (manifest.skills || [])) {
                const hay = `${s.name || ''} ${s.project || ''} ${s.description || ''} ${s.bodyExcerpt || ''}`;
                if (matchesHaystack(hay)) addMatch(s.name, s.relPath, s.description || s.bodyExcerpt);
              }
            }
            if (includeMem) {
              for (const m of (manifest.memories || [])) {
                const hay = `${m.title || ''} ${m.project || ''} ${m.summary || ''} ${m.bodyExcerpt || ''} ${(m.tags || []).join(' ')}`;
                if (matchesHaystack(hay)) addMatch(m.title, m.relPath, m.summary || m.bodyExcerpt);
              }
            }
            if (includePro) {
              for (const b of (manifest.blueprints || [])) {
                const hay = `${b.title || ''} ${b.project || ''} ${b.summary || ''} ${b.bodyExcerpt || ''}`;
                if (matchesHaystack(hay)) addMatch(b.title, b.relPath, b.summary || b.bodyExcerpt);
              }
            }
          } catch (e) {}
        }

        // Fallback scan for Sessions or remaining slots (e.g. unindexed notes)
        if (matches.length < limit) {
          const baseSearchDir = (args.folder && folderMap[args.folder]) ? folderMap[args.folder] : vaultPath;
          if (fs.existsSync(baseSearchDir)) {
            const skipDirs = new Set(['.obsidian', '.git', '.trash', 'node_modules']);
            function scan(dir) {
              if (matches.length >= limit) return;
              for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
                if (matches.length >= limit) return;
                if (item.isSymbolicLink()) continue;
                const fullPath = path.join(dir, item.name);
                if (item.isDirectory()) {
                  if (!skipDirs.has(item.name)) scan(fullPath);
                } else if (item.isFile() && item.name.endsWith('.md')) {
                  const relPath = path.relative(vaultPath, fullPath).replace(/\\/g, '/');
                  if (seenPaths.has(relPath)) continue;
                  try {
                    const content = fs.readFileSync(fullPath, 'utf8');
                    if (matchesHaystack(`${item.name}\n${content}`)) {
                      addMatch(
                        item.name.replace(/\.md$/, ''),
                        relPath,
                        content.replace(/^---[\s\S]*?---\r?\n?/, '').slice(0, 140).replace(/\s+/g, ' ').trim()
                      );
                    }
                  } catch (e) {}
                }
              }
            }
            scan(baseSearchDir);
          }
        }

        return {
          content: [{
            type: 'text',
            text: matches.length > 0
              ? matches.map((m) => `- [[${m.title}]] (${m.path}): ${m.preview}`).join('\n')
              : `Sin notas coincidentes para "${args.query}".`,
          }],
        };
      }

      case 'obsidian_read_note': {
        const targetFile = findNoteInVault(vaultPath, args.noteNameOrPath);
        if (!targetFile) {
          return {
            isError: true,
            content: [{ type: 'text', text: `Nota no encontrada: ${args.noteNameOrPath}` }],
          };
        }

        const fullContent = fs.readFileSync(targetFile, 'utf8');
        const offset = Math.max(Number(args.offset) || 0, 0);
        const maxChars = Math.min(Math.max(Number(args.maxChars) || 4000, 200), 20000);
        const slice = fullContent.slice(offset, offset + maxChars);
        const truncated = (offset + maxChars) < fullContent.length;
        const suffix = truncated
          ? `\n\n[Truncado ${offset + slice.length}/${fullContent.length} chars; pasa offset=${offset + slice.length} para continuar]`
          : '';
        return {
          content: [{ type: 'text', text: slice + suffix }],
        };
      }

      case 'obsidian_save_memory': {
        const ws = resolveEffectiveWorkspace(args);
        const result = syncEngine.saveNewMemory(vaultPath, {
          ...args,
          project: args.project || resolveProjectName(args),
          dedupe: args.allowDuplicate !== true,
        });
        try { syncEngine.buildContextManifest(vaultPath); } catch (e) {}
        return {
          content: [{
            type: 'text',
            text: result.mergedInto
              ? `Memoria fusionada en existente "${result.mergedInto}" (evitado duplicado): ${result.path}`
              : `Memoria "${result.title}" guardada en Obsidian: ${result.path}`,
          }],
        };
      }

      case 'obsidian_antipattern': {
        const action = (args.action || 'list').toLowerCase();
        const ws = resolveEffectiveWorkspace(args);
        const pName = resolveProjectName(args);
        if (action === 'add') {
          if (!args.rule) {
            return { isError: true, content: [{ type: 'text', text: 'Falta parametro requerido: rule' }] };
          }
          const result = syncEngine.addProjectAntipattern(vaultPath, pName, args.rule, ws);
          return {
            content: [{
              type: 'text',
              text: result.error
                ? `Error: ${result.error}`
                : `Anti-patron guardado para "${pName}" y sincronizado a .agents/rules/project-rules.md: PROHIBIDO: ${args.rule}`,
            }],
          };
        }
        if (action === 'remove') {
          if (!args.rule) {
            return { isError: true, content: [{ type: 'text', text: 'Falta parametro requerido: rule' }] };
          }
          const result = syncEngine.removeProjectAntipattern(vaultPath, pName, args.rule, ws);
          return {
            content: [{
              type: 'text',
              text: `Anti-patron eliminado (${result.removed}) en "${pName}".`,
            }],
          };
        }
        const list = syncEngine.listProjectAntipatterns(vaultPath, pName);
        return {
          content: [{
            type: 'text',
            text: list.length > 0
              ? `Anti-patrones [${pName}]:\n${list.map((r) => `- ${r}`).join('\n')}`
              : `Sin anti-patrones registrados para "${pName}".`,
          }],
        };
      }

      case 'obsidian_session': {
        const action = (args.action || 'last').toLowerCase();
        const ws = resolveEffectiveWorkspace(args);
        if (action === 'save') {
          if (!args.summary) {
            return { isError: true, content: [{ type: 'text', text: 'Falta parametro requerido: summary' }] };
          }
          const pName = args.project || path.basename(ws);
          syncEngine.saveSessionCheckpoint(vaultPath, {
            project: pName,
            summary: args.summary,
            content: args.content,
            tags: args.tags,
          });
          const dateStr = new Date().toISOString().split('T')[0];
          const safeP = (pName || 'General').replace(/[\/:*?"<>|\\]/g, '-').trim();
          return {
            content: [{
              type: 'text',
              text: `Checkpoint guardado: 03_Sesiones/${dateStr} - ${safeP}.md | ${args.summary}`,
            }],
          };
        }
        if (action === 'last') {
          return handleSessionLast(vaultPath, args.project || '');
        }
        if (action === 'list') {
          const { sessions } = syncEngine.syncSessionsIndex(vaultPath);
          const limit = args.limit || 10;
          return {
            content: [{ type: 'text', text: JSON.stringify({ total: sessions.length, sessions: sessions.slice(0, limit) }) }],
          };
        }
        if (action === 'recall') {
          if (!args.query) {
            return { isError: true, content: [{ type: 'text', text: 'Falta parametro requerido: query' }] };
          }
          const result = syncEngine.sessionRecall(vaultPath, args.query, args.limit || 5);
          if (result.isError) {
            return { isError: true, content: [{ type: 'text', text: result.error }] };
          }
          const matchesText = result.results.length > 0
            ? result.results.map((r, i) => `${i + 1}. [[${r.file}]] (${r.path})\n   ${r.snippet}`).join('\n')
            : `Sin coincidencias en 03_Sesiones/ para "${args.query}".`;
          return {
            content: [{ type: 'text', text: `[SESSION RECALL "${result.query}" (${result.count})]\n${matchesText}` }],
          };
        }
        if (action === 'prune') {
          const result = syncEngine.pruneSessions(vaultPath, {
            maxDays: args.max_days,
            keepPerProject: args.keep_per_project,
            dryRun: args.dry_run,
          });
          return {
            content: [{
              type: 'text',
              text: result.dryRun
                ? `[SIMULACION PODA] Candidatas: ${result.prunedCount} | Conservar: ${result.keptCount}`
                : `Poda completada: eliminadas ${result.prunedCount}, conservadas ${result.keptCount}.`,
            }],
          };
        }
        return { isError: true, content: [{ type: 'text', text: `Accion de sesion no valida: ${action}` }] };
      }

      case 'obsidian_sync_all': {
        const ws = resolveEffectiveWorkspace(args);
        const result = syncEngine.syncAll(vaultPath, ws, { syncToKnowledge: !!args.syncToKnowledge });
        let teamSync = null;
        if (args.syncTeam === true && ws) {
          teamSync = syncEngine.syncTeamKnowledge(vaultPath, ws);
        }
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              status: 'ok',
              skillsCount: result.skillsCount,
              memoriesCount: result.memoriesCount,
              hub: result.hub,
              teamSync: teamSync || undefined,
            }),
          }],
        };
      }

      case 'obsidian_learn': {
        const ws = resolveEffectiveWorkspace(args);
        const habit = String(args.habit || '').trim();
        if (!habit) {
          return { isError: true, content: [{ type: 'text', text: 'Falta parametro requerido: habit' }] };
        }
        const res = syncEngine.recordUserLearning(vaultPath, habit, {
          project: args.project || null,
          workspacePath: ws,
        });
        if (!res || res.error) {
          return {
            isError: true,
            content: [{ type: 'text', text: (res && res.error) || 'No se pudo persistir aprendizaje.' }],
          };
        }
        const relTarget = res.target ? path.relative(vaultPath, res.target).replace(/\\/g, '/') : 'vault';
        return {
          content: [{
            type: 'text',
            text: res.duplicate
              ? `Aprendizaje ya registrado en ${relTarget} (duplicado omitido).`
              : `Aprendizaje persistido en ${relTarget}: ${res.entry}`,
          }],
        };
      }

      case 'obsidian_open_note': {
        const vaultName = path.basename(vaultPath);
        const encodedVault = encodeURIComponent(vaultName);
        let note = (args.notePath || '').replace(/\\/g, '/');
        if (note.endsWith('.md')) note = note.slice(0, -3);
        const encodedFile = encodeURIComponent(note);
        const uri = `obsidian://open?vault=${encodedVault}&file=${encodedFile}`;

        openObsidianUriSafely(uri);
        return {
          content: [{ type: 'text', text: `Nota abierta en Obsidian: ${uri}` }],
        };
      }

      case 'memory_update':
      case 'obsidian_memory_update': {
        const result = syncEngine.updateBoundedMemory(vaultPath, args.target, args.operation, args.content);
        if (result.isError) {
          return {
            isError: true,
            content: [{
              type: 'text',
              text: `${result.error}\nCurrent: ${result.current_chars || 0}/${result.limit} (attempted ${result.attempted_chars || 0})\n"""\n${result.current_content || ''}\n"""\n${result.instruction || ''}`,
            }],
          };
        }
        return {
          content: [{ type: 'text', text: result.message }],
        };
      }

      case 'skill_get':
      case 'obsidian_skill_get': {
        const sName = args.skill_name || args.skillName || args.name;
        const ws = resolveEffectiveWorkspace(args);
        const result = syncEngine.getSkill(vaultPath, sName, ws, {
          section: args.section,
          maxChars: args.maxChars,
          offset: args.offset,
          full: args.full,
        });
        if (result.isError) {
          return { isError: true, content: [{ type: 'text', text: result.error }] };
        }
        return {
          content: [{ type: 'text', text: result.content }],
        };
      }

      case 'skill_save':
      case 'obsidian_skill_save': {
        const ws = resolveEffectiveWorkspace(args);
        const scope = args.scope || 'global';
        if (scope === 'project') {
          const result = syncEngine.createSkill(vaultPath, ws, {
            name: args.skill_name || args.skillName || args.name,
            description: args.description || `Playbook de proyecto: ${args.skill_name || args.name}`,
            instructions: args.content || args.instructions,
            scope: 'project',
            triggers: args.triggers,
          });
          return {
            content: [{ type: 'text', text: `Skill de proyecto "${result.name}" guardada en .agents/skills/ y Obsidian.` }],
          };
        }
        const result = syncEngine.saveHermesSkill(vaultPath, {
          skill_name: args.skill_name || args.skillName || args.name,
          content: args.content || args.instructions,
          description: args.description,
          version_bump: args.version_bump !== undefined ? args.version_bump : args.versionBump,
          triggers: args.triggers,
        });
        if (result.isError) {
          return { isError: true, content: [{ type: 'text', text: result.error }] };
        }
        return {
          content: [{ type: 'text', text: result.message || `Skill "${result.skillName}" guardada (v${result.version}).` }],
        };
      }

      case 'obsidian_tool': {
        const action = (args.action || 'list').toLowerCase();
        if (action === 'list') {
          return { content: [{ type: 'text', text: JSON.stringify(toolsEngine.listTools(vaultPath)) }] };
        }
        if (action === 'create') {
          const res = toolsEngine.createTool({
            name: args.name,
            description: args.description,
            command: args.command,
            type: args.type || 'cli',
          }, vaultPath);
          return { content: [{ type: 'text', text: JSON.stringify(res) }] };
        }
        if (action === 'install') {
          const res = await toolsEngine.installFromGithub(args.repoUrl || args.url, {
            name: args.name,
            description: args.description,
          }, vaultPath);
          return { content: [{ type: 'text', text: JSON.stringify(res) }] };
        }
        if (action === 'run') {
          const res = await toolsEngine.runTool(args.toolName || args.name, args.args || []);
          return { content: [{ type: 'text', text: typeof res === 'string' ? res : JSON.stringify(res) }] };
        }
        if (action === 'uninstall') {
          const res = toolsEngine.uninstallTool(args.toolName || args.name, vaultPath);
          return { content: [{ type: 'text', text: JSON.stringify(res) }] };
        }
        return { isError: true, content: [{ type: 'text', text: `Accion de tool no valida: ${action}` }] };
      }

      case 'obsidian_workspace_scope': {
        const action = (args.action || 'inspect').toLowerCase();
        if (action === 'audit') {
          return { content: [{ type: 'text', text: JSON.stringify(workspaceRouter.auditGlobalScope()) }] };
        }
        if (action === 'list_routes') {
          return { content: [{ type: 'text', text: JSON.stringify(workspaceRouter.loadRoutesConfig()) }] };
        }
        if (action === 'inspect') {
          const ws = resolveEffectiveWorkspace(args);
          return { content: [{ type: 'text', text: JSON.stringify(workspaceRouter.inspectWorkspace(ws)) }] };
        }
        if (action === 'configure') {
          const res = workspaceRouter.configureWorkspaceRoute({
            id: args.id,
            workspacePath: args.workspacePath || args.workspace || args.cwd,
            match: args.match,
            exact: args.exact,
            skills: args.skills,
            mandatorySkills: args.mandatorySkills,
            readAllSkills: args.readAllSkills,
            enforceSkillRead: args.enforceSkillRead,
            plugins: args.plugins,
            projectRules: args.projectRules,
            hookHint: args.hookHint,
            projectHooks: args.projectHooks,
            obsidianContext: args.obsidianContext,
            materialize: args.materialize,
            gitExclude: args.gitExclude,
          });
          return { content: [{ type: 'text', text: JSON.stringify(res) }] };
        }
        if (action === 'remove') {
          const res = workspaceRouter.removeWorkspaceRoute({
            id: args.id,
            workspacePath: args.workspacePath || args.workspace || args.cwd,
            cleanMaterialized: args.cleanMaterialized,
          });
          return { content: [{ type: 'text', text: JSON.stringify(res) }] };
        }
        if (action === 'pool_move') {
          const kind = (args.kind || 'skill').toLowerCase();
          const res = kind === 'mcp'
            ? workspaceRouter.moveMcpToPool(args.name, { overwrite: !!args.overwrite })
            : workspaceRouter.moveSkillToPool(args.name, { overwrite: !!args.overwrite });
          return { content: [{ type: 'text', text: JSON.stringify(res) }] };
        }
        if (action === 'pool_import') {
          const res = workspaceRouter.importSkillToPool(args.sourcePath, {
            name: args.name,
            overwrite: !!args.overwrite,
          });
          return { content: [{ type: 'text', text: JSON.stringify(res) }] };
        }
        if (action === 'pool_restore') {
          const res = workspaceRouter.restoreSkillFromPool(args.name, {
            target: args.target,
            overwrite: !!args.overwrite,
          });
          return { content: [{ type: 'text', text: JSON.stringify(res) }] };
        }
        if (action === 'set_trigger') {
          const res = workspaceRouter.setIntentTrigger({
            id: args.id,
            keywords: args.keywords,
            regex: args.regex,
            skills: args.skills,
            ruleHint: args.ruleHint,
            match: args.match,
            workspacePath: args.workspacePath || args.workspace,
            repeatPerTurn: !!args.repeatPerTurn,
            enforceBeforeEdit: !!args.enforceBeforeEdit,
            enabled: args.enabled,
          });
          return { content: [{ type: 'text', text: JSON.stringify(res) }] };
        }
        if (action === 'remove_trigger') {
          const res = workspaceRouter.removeIntentTrigger(args.id || args.name);
          return { content: [{ type: 'text', text: JSON.stringify(res) }] };
        }
        if (action === 'list_triggers') {
          const cfg = workspaceRouter.loadRoutesConfig();
          return { content: [{ type: 'text', text: JSON.stringify({ triggers: cfg.triggers || [] }) }] };
        }
        if (action === 'recommend') {
          const ws = resolveEffectiveWorkspace(args);
          return { content: [{ type: 'text', text: JSON.stringify(workspaceRouter.recommendWorkspaceScope(ws)) }] };
        }
        return { isError: true, content: [{ type: 'text', text: `Accion de workspace_scope no valida: ${action}` }] };
      }

      case 'obsidian_consolidate': {
        const ws = resolveEffectiveWorkspace(args);
        const res = syncEngine.consolidateVault(vaultPath, {
          dryRun: args.dryRun !== false,
          archive: args.archive === true,
          staleDays: args.staleDays,
          duplicateThreshold: args.duplicateThreshold,
          workspacePath: ws,
          project: args.project,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(res) }],
        };
      }

      case 'obsidian_hub_ui': {
        const ws = resolveEffectiveWorkspace(args);
        const snapshot = buildHubSnapshot(vaultPath, ws);
        const s = snapshot.stats || {};
        return {
          content: [{
            type: 'text',
            text: `Obsidian Brain (${snapshot.vaultName}, v${PLUGIN_VERSION}): ${s.memories || 0} memorias, ${s.skills || 0} skills, ${s.projects || 0} proyectos, ${s.sessions || 0} sesiones, ${snapshot.nativeKnowledgeItems.length} KIs nativos, ${snapshot.hygiene.duplicates.length} duplicados.`,
          }],
          structuredContent: snapshot,
        };
      }

      case 'obsidian_ui_action': {
        const action = (args.action || 'refresh').toLowerCase();
        const ws = resolveEffectiveWorkspace(args);
        if (action === 'refresh') {
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'ok' }], structuredContent: snapshot };
        }
        if (action === 'read_note') {
          const found = findNoteInVault(vaultPath, args.notePath);
          if (!found) return { isError: true, content: [{ type: 'text', text: `Nota no encontrada: ${args.notePath}` }] };
          const relPath = path.relative(vaultPath, found).replace(/\\/g, '/');
          const content = fs.readFileSync(found, 'utf8').slice(0, 18000);
          return {
            content: [{ type: 'text', text: content }],
            structuredContent: { title: path.basename(found, '.md'), relPath, content },
          };
        }
        if (action === 'save_note') {
          const found = findNoteInVault(vaultPath, args.notePath);
          if (!found || !isPathInsideVault(vaultPath, found)) {
            return { isError: true, content: [{ type: 'text', text: `Ruta invalida para guardar: ${args.notePath}` }] };
          }
          if (typeof args.content !== 'string') {
            return { isError: true, content: [{ type: 'text', text: 'Se requiere content.' }] };
          }
          fs.writeFileSync(found, args.content, 'utf8');
          syncEngine.buildContextManifest(vaultPath);
          const relPath = path.relative(vaultPath, found).replace(/\\/g, '/');
          return {
            content: [{ type: 'text', text: 'Nota guardada.' }],
            structuredContent: { title: path.basename(found, '.md'), relPath, content: args.content },
          };
        }
        if (action === 'team_sync') {
          const res = syncEngine.syncTeamKnowledge(vaultPath, ws, { project: args.project });
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: JSON.stringify(res) }], structuredContent: { ...snapshot, lastTeamSync: res } };
        }
        if (action === 'save_memory') {
          if (!args.title || !args.content) {
            return { isError: true, content: [{ type: 'text', text: 'Se requiere title y content.' }] };
          }
          syncEngine.saveNewMemory(vaultPath, {
            title: args.title,
            summary: args.summary || args.title,
            content: args.content,
            project: args.project || null,
            category: 'general',
          });
          syncEngine.buildContextManifest(vaultPath);
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Memoria guardada.' }], structuredContent: snapshot };
        }
        if (action === 'add_antipattern') {
          if (!args.project || !args.rule) {
            return { isError: true, content: [{ type: 'text', text: 'Se requiere project y rule.' }] };
          }
          syncEngine.addProjectAntipattern(vaultPath, args.project, args.rule, ws);
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Antipatron guardado.' }], structuredContent: snapshot };
        }
        if (action === 'sync_now') {
          syncEngine.syncAll(vaultPath, ws, { syncToKnowledge: false });
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Sincronizacion completada.' }], structuredContent: snapshot };
        }
        if (action === 'consolidate') {
          syncEngine.consolidateVault(vaultPath, {
            dryRun: args.dryRun !== false,
            archive: args.archive === true,
            workspacePath: ws,
          });
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Auditoria completada.' }], structuredContent: snapshot };
        }
        if (action === 'compact_skill') {
          const res = syncEngine.compactSkill(vaultPath, args.name, { workspacePath: ws });
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return {
            isError: res && res.status === 'error',
            content: [{ type: 'text', text: JSON.stringify(res) }],
            structuredContent: { ...snapshot, lastCompact: res },
          };
        }
        if (action === 'delete_note') {
          const found = findNoteInVault(vaultPath, args.notePath);
          if (!found || !isPathInsideVault(vaultPath, found)) {
            return { isError: true, content: [{ type: 'text', text: `Nota no encontrada: ${args.notePath}` }] };
          }
          const rel = path.relative(vaultPath, found).replace(/\\/g, '/');
          const res = syncEngine.deleteOrArchiveNote(vaultPath, rel, args.mode === 'delete' ? 'delete' : 'archive');
          if (res.status !== 'ok') {
            return { isError: true, content: [{ type: 'text', text: res.error || 'Error eliminando nota.' }] };
          }
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: JSON.stringify(res) }], structuredContent: snapshot };
        }
        if (action === 'remove_antipattern') {
          if (!args.project || !args.rule) {
            return { isError: true, content: [{ type: 'text', text: 'Se requiere project y rule.' }] };
          }
          syncEngine.removeProjectAntipattern(vaultPath, args.project, args.rule, ws);
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Antipatron eliminado.' }], structuredContent: snapshot };
        }
        if (action === 'prune_sessions') {
          const res = syncEngine.pruneSessions(vaultPath, {
            maxDays: Number(args.maxDays) || 30,
            keepPerProject: Number(args.keepPerProject) || 3,
            dryRun: args.dryRun === true,
          });
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: JSON.stringify(res) }], structuredContent: { ...snapshot, lastPrune: res } };
        }
        if (action === 'save_skill') {
          if (!args.name || !args.content) {
            return { isError: true, content: [{ type: 'text', text: 'Se requiere name y content.' }] };
          }
          const res = syncEngine.saveHermesSkill(vaultPath, {
            skill_name: args.name,
            description: args.description || '',
            content: args.content,
          });
          if (res && res.isError) {
            return { isError: true, content: [{ type: 'text', text: res.error }] };
          }
          syncEngine.buildContextManifest(vaultPath);
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Skill guardada.' }], structuredContent: snapshot };
        }
        if (action === 'delete_skill') {
          if (!args.name) return { isError: true, content: [{ type: 'text', text: 'Se requiere name.' }] };
          syncEngine.deleteSkill(vaultPath, args.name);
          syncEngine.buildContextManifest(vaultPath);
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Skill eliminada.' }], structuredContent: snapshot };
        }
        if (action === 'save_settings') {
          const skillInstaller = require('./skill-installer');
          const s = (args.settings && typeof args.settings === 'object') ? args.settings : {};
          skillInstaller.refreshBrainRule(vaultPath, {
            aiName: s.aiName,
            userCallsign: s.userCallsign,
            personality: s.personality,
            personalityConfigured: true,
            language: s.language,
            tokenProfile: s.tokenProfile,
            sessionStartEnabled: s.sessionStartEnabled,
            autoRecall: s.autoRecall,
            autoCheckpoint: s.autoCheckpoint,
            proactiveLookup: s.proactiveLookup,
            autoSave: s.autoSave,
          });
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Ajustes aplicados.' }], structuredContent: snapshot };
        }
        if (action === 'pool_move') {
          const kind = (args.kind || 'skill').toLowerCase();
          if (kind === 'mcp') workspaceRouter.moveMcpToPool(args.name, { overwrite: true });
          else workspaceRouter.moveSkillToPool(args.name, { overwrite: true });
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Movido al pool zero-token.' }], structuredContent: snapshot };
        }
        if (action === 'pool_restore') {
          workspaceRouter.restoreSkillFromPool(args.name, { overwrite: true });
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Skill restaurada desde el pool.' }], structuredContent: snapshot };
        }
        if (action === 'set_trigger') {
          workspaceRouter.setIntentTrigger({
            id: args.id,
            keywords: args.keywords,
            skills: args.skills,
            ruleHint: args.ruleHint,
          });
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Trigger guardado.' }], structuredContent: snapshot };
        }
        if (action === 'remove_trigger') {
          workspaceRouter.removeIntentTrigger(args.id || args.name);
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Trigger eliminado.' }], structuredContent: snapshot };
        }
        if (action === 'remove_route') {
          workspaceRouter.removeWorkspaceRoute({ id: args.id, cleanMaterialized: args.cleanMaterialized === true });
          const snapshot = buildHubSnapshot(vaultPath, ws);
          return { content: [{ type: 'text', text: 'Ruta eliminada.' }], structuredContent: snapshot };
        }
        if (action === 'open_obsidian') {
          const vaultName = path.basename(vaultPath);
          let note = (args.notePath || '').replace(/\\/g, '/');
          if (note.endsWith('.md')) note = note.slice(0, -3);
          const uri = `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(note)}`;
          openObsidianUriSafely(uri);
          return { content: [{ type: 'text', text: `Abierto: ${uri}` }], structuredContent: { ok: true } };
        }
        return { isError: true, content: [{ type: 'text', text: `Accion UI invalida: ${action}` }] };
      }

      default:
        return {
          isError: true,
          content: [{ type: 'text', text: `Herramienta desconocida: ${name}` }],
        };
    }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Error ejecutando ${name}: ${err.message}` }],
    };
  }
}

function startStdioServer() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false,
  });

  rl.on('line', async (line) => {
    if (!line || !line.trim()) return;

    let request;
    try {
      request = JSON.parse(line.trim());
    } catch (err) {
      return;
    }

    const { id, method, params } = request;

    if (method === 'initialize') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {}, resources: {} },
          serverInfo: {
            name: 'antigravity-obsidian-mcp',
            version: PLUGIN_VERSION,
          },
        },
      }) + '\n');
      return;
    }

    if (method === 'notifications/initialized') return;

    if (method === 'ping') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: {},
      }) + '\n');
      return;
    }

    if (method === 'resources/list') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: APP_RESOURCE_URI,
              name: 'Obsidian Brain Hub',
              description: 'Interactive Obsidian Brain dashboard, graph, memory explorer, and vault hygiene UI for Antigravity 2.0.',
              mimeType: APP_MIME_TYPE,
              _meta: {
                ui: {
                  prefersBorder: false,
                },
              },
            },
          ],
        },
      }) + '\n');
      return;
    }

    if (method === 'resources/read') {
      const uri = params && params.uri;
      if (uri === APP_RESOURCE_URI) {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri: APP_RESOURCE_URI,
                mimeType: APP_MIME_TYPE,
                text: mcpAppUi.getMcpAppHtml(),
                _meta: {
                  ui: {
                    prefersBorder: false,
                  },
                },
              },
            ],
          },
        }) + '\n');
        return;
      }
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: { code: -32002, message: `Recurso no encontrado: ${uri}` },
      }) + '\n');
      return;
    }

    if (method === 'tools/list') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS },
      }) + '\n');
      return;
    }

    if (method === 'tools/call') {
      const { name, arguments: toolArgs } = params || {};
      const result = await executeTool(name, toolArgs || {});
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id,
        result,
      }) + '\n');
      return;
    }

    if (id !== undefined) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32601,
          message: `Metodo no soportado: ${method}`,
        },
      }) + '\n');
    }
  });
}

if (require.main === module) {
  startStdioServer();
}

module.exports = {
  TOOLS,
  executeTool,
  findNoteInVault,
  isPathInsideVault,
  startStdioServer,
};
