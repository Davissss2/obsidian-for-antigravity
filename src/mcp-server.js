#!/usr/bin/env node
/**
 * Antigravity <-> Obsidian MCP Server (v1.9.0)
 * Exposes 16 canonical, token-lean tools over stdio JSON-RPC.
 * Works natively in Antigravity App (2.0), Antigravity IDE, and Antigravity CLI.
 * Preserves backwards-compatible handlers for legacy tool aliases without listing duplicates.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const { ensureOrCreateDefaultVault } = require('./vault-detector');
const syncEngine = require('./sync-engine');
const toolsEngine = require('./tools-engine');
const workspaceRouter = require('./workspace-router');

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
  const vault = ensureOrCreateDefaultVault(customPath);
  return vault ? vault.path : null;
}

function resolveEffectiveWorkspace(args = {}) {
  const candidate = args.workspacePath || args.workspace || args.cwd;
  if (candidate && typeof candidate === 'string' && fs.existsSync(candidate)) {
    return syncEngine.resolveWorkspaceRoot(candidate);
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

// 16 Canonical Token-Lean Tools
const TOOLS = [
  {
    name: 'obsidian_project_context',
    description: 'Snapshot compacto (<200 tokens) del proyecto activo: stack, antipatrones, ultima sesion y skills.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Nombre del proyecto (opcional)' },
        workspacePath: { type: 'string', description: 'Ruta absoluta del workspace activo (recomendado en Antigravity App)' },
      },
    },
  },
  {
    name: 'obsidian_triage',
    description: 'Triage BM25 ultra-compacto (<80 tokens) sobre memorias, skills y blueprints del vault.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Terminos clave, error o tema' },
        project: { type: 'string', description: 'Proyecto activo para priorizar resultados (opcional)' },
        limit: { type: 'number', description: 'Max memorias a retornar (default 2)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'obsidian_peek',
    description: 'Extrae resumen y solucion tecnica de una nota sin leer metadatos ni relleno.',
    inputSchema: {
      type: 'object',
      properties: {
        noteName: { type: 'string', description: 'Titulo o ruta relativa de la nota' },
      },
      required: ['noteName'],
    },
  },
  {
    name: 'obsidian_search',
    description: 'Busca notas en el vault por texto o carpeta Hermes.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Termino de busqueda' },
        folder: { type: 'string', enum: ['Memoria', 'Skills', 'Proyectos', 'Sesiones', 'Todas'], description: 'Carpeta (default Todas)' },
        limit: { type: 'number', description: 'Max resultados (default 8)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'obsidian_read_note',
    description: 'Lee una nota de Obsidian con limite de caracteres y paginacion.',
    inputSchema: {
      type: 'object',
      properties: {
        noteNameOrPath: { type: 'string', description: 'Nombre o ruta relativa de la nota' },
        maxChars: { type: 'number', description: 'Limite de caracteres (default 4000)' },
        offset: { type: 'number', description: 'Desplazamiento inicial en caracteres (default 0)' },
      },
      required: ['noteNameOrPath'],
    },
  },
  {
    name: 'obsidian_save_memory',
    description: 'Guarda solucion tecnica, causa raiz o decision arquitectonica en 00_Agente/Memorias/.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Titulo de la memoria' },
        content: { type: 'string', description: 'Contenido tecnico en Markdown' },
        summary: { type: 'string', description: 'Resumen de 1-2 frases' },
        category: { type: 'string', description: 'Categoria (bugfix, arquitectura, backend, etc.)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Etiquetas' },
        project: { type: 'string', description: 'Proyecto vinculado' },
        workspacePath: { type: 'string', description: 'Ruta del workspace activo (opcional)' },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'memory_update',
    description: 'Actualiza memoria acotada Hermes en 00_Agente/ (USER.md <=1500c, MEMORY.md <=2500c).',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['USER.md', 'MEMORY.md'], description: 'Archivo destino' },
        operation: { type: 'string', enum: ['append', 'replace', 'prune'], description: 'Operacion' },
        content: { type: 'string', description: 'Texto a anadir o reemplazar' },
      },
      required: ['target', 'operation', 'content'],
    },
  },
  {
    name: 'skill_get',
    description: 'Lee procedimiento operativo de una skill viva desde 01_Skills/ o .agents/skills/.',
    inputSchema: {
      type: 'object',
      properties: {
        skill_name: { type: 'string', description: 'Nombre de la skill' },
        workspacePath: { type: 'string', description: 'Ruta del workspace para skills locales (opcional)' },
      },
      required: ['skill_name'],
    },
  },
  {
    name: 'skill_save',
    description: 'Crea o actualiza una skill procedural en 01_Skills/ y Antigravity (global o project).',
    inputSchema: {
      type: 'object',
      properties: {
        skill_name: { type: 'string', description: 'Nombre de la skill (kebab-case o snake_case)' },
        content: { type: 'string', description: 'Instrucciones operativas en Markdown' },
        description: { type: 'string', description: 'Descripcion breve (opcional)' },
        scope: { type: 'string', enum: ['global', 'project'], description: 'Ambito: global o project (default global)' },
        version_bump: { type: 'boolean', description: 'Incrementa version menor' },
        triggers: { type: 'array', items: { type: 'string' }, description: 'Palabras clave activadoras' },
        workspacePath: { type: 'string', description: 'Ruta del workspace si scope=project' },
      },
      required: ['skill_name', 'content'],
    },
  },
  {
    name: 'obsidian_antipattern',
    description: 'Gestiona trampas y errores prohibidos de un proyecto (add|list) sincronizados a .agents/rules/.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'list'], description: 'Accion a ejecutar' },
        rule: { type: 'string', description: 'Regla prohibida (requerido en action=add)' },
        project: { type: 'string', description: 'Nombre del proyecto (opcional)' },
        workspacePath: { type: 'string', description: 'Ruta del workspace activo (opcional)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'obsidian_session',
    description: 'Gestiona checkpoints de sesion en 03_Sesiones/ (save|last|list|recall|prune).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'last', 'list', 'recall', 'prune'], description: 'Operacion de sesion' },
        project: { type: 'string', description: 'Nombre del proyecto' },
        summary: { type: 'string', description: 'Resumen (requerido en save)' },
        content: { type: 'string', description: 'Detalles tecnicos (save)' },
        query: { type: 'string', description: 'Termino a buscar (recall)' },
        limit: { type: 'number', description: 'Limite de resultados (list/recall)' },
        max_days: { type: 'number', description: 'Dias maximos a retener (prune, default 30)' },
        keep_per_project: { type: 'number', description: 'Sesiones minimas por proyecto (prune, default 3)' },
        dry_run: { type: 'boolean', description: 'Simular poda (prune)' },
        workspacePath: { type: 'string', description: 'Ruta del workspace activo (opcional)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'obsidian_learn',
    description: 'Persiste preferencia global o regla de proyecto ([Proyecto] regla) en Obsidian y .agents/rules/.',
    inputSchema: {
      type: 'object',
      properties: {
        habit: { type: 'string', description: 'Preferencia o regla obligatoria' },
        project: { type: 'string', description: 'Proyecto especifico (opcional)' },
        workspacePath: { type: 'string', description: 'Ruta del workspace activo (opcional)' },
      },
      required: ['habit'],
    },
  },
  {
    name: 'obsidian_tool',
    description: 'Gestiona herramientas dinamicas instaladas por el usuario (list|install|create|run|uninstall).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'install', 'create', 'run', 'uninstall'], description: 'Operacion' },
        repoUrl: { type: 'string', description: 'URL repo GitHub (install)' },
        name: { type: 'string', description: 'Nombre de herramienta (create/install)' },
        description: { type: 'string', description: 'Descripcion (create/install)' },
        command: { type: 'string', description: 'Comando ejecutable (create)' },
        type: { type: 'string', enum: ['cli', 'script'], description: 'Tipo (create)' },
        toolName: { type: 'string', description: 'Nombre o id de herramienta (run/uninstall)' },
        args: { type: 'array', items: { type: 'string' }, description: 'Argumentos (run)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'obsidian_status',
    description: 'Estado de conexion del vault y estadisticas compactas.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'obsidian_sync_all',
    description: 'Sincroniza skills, memorias, proyecto y manifest del vault.',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: { type: 'string', description: 'Ruta del workspace activo (opcional)' },
        syncToKnowledge: { type: 'boolean', description: 'Exportar tambien a knowledge/ (default false)' },
      },
    },
  },
  {
    name: 'obsidian_open_note',
    description: 'Abre una nota en la aplicacion Obsidian Desktop.',
    inputSchema: {
      type: 'object',
      properties: {
        notePath: { type: 'string', description: 'Ruta relativa o nombre de nota' },
      },
      required: ['notePath'],
    },
  },
  {
    name: 'obsidian_workspace_scope',
    description: 'Asigna skills/MCPs de pool, reglas fijas, lectura obligatoria y triggers por intencion (PreInvocation/PreToolUse) por carpeta.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['inspect', 'configure', 'remove', 'pool_move', 'pool_import', 'pool_restore', 'set_trigger', 'remove_trigger', 'list_triggers', 'recommend', 'audit', 'list_routes'], description: 'Operacion de scoping' },
        workspacePath: { type: 'string', description: 'Ruta absoluta de la carpeta/proyecto' },
        id: { type: 'string', description: 'ID unico de ruta o trigger' },
        match: { type: 'array', items: { type: 'string' }, description: 'Patrones de carpeta/glob (vacio = global en triggers)' },
        skills: { type: 'array', items: { type: 'string' }, description: 'Skills del pool a montar o activar' },
        mandatorySkills: { type: 'array', items: { type: 'string' }, description: 'Skills a inyectar por hook SessionStart en este proyecto' },
        readAllSkills: { type: 'boolean', description: 'true exige leer TODAS las skills locales y montadas del proyecto' },
        enforceSkillRead: { type: 'boolean', description: 'true bloquea ediciones via PreToolUse hasta leer skills obligatorias' },
        plugins: { type: 'array', items: { type: 'string' }, description: 'Plugins/MCPs del pool a montar en .agents/plugins.json' },
        projectRules: { type: 'array', items: { type: 'string' }, description: 'Reglas siempre activas escritas en .agents/rules/workflow-rules.md' },
        hookHint: { type: 'string', description: 'Directiva compacta inyectada en SessionStart solo en este proyecto' },
        projectHooks: { type: 'object', description: 'Hooks nativos a fusionar en .agents/hooks.json (opcional)' },
        obsidianContext: { type: 'boolean', description: 'false silencia el contexto Obsidian en esta carpeta (default true)' },
        gitExclude: { type: 'boolean', description: 'Anade .agents/*.json/rules a .git/info/exclude (opcional)' },
        keywords: { type: 'array', items: { type: 'string' }, description: 'Palabras clave que disparan el trigger PreInvocation (set_trigger)' },
        regex: { type: 'string', description: 'Regex opcional para disparar el trigger PreInvocation (set_trigger)' },
        ruleHint: { type: 'string', description: 'Regla compacta inyectada cuando salta el trigger (set_trigger)' },
        repeatPerTurn: { type: 'boolean', description: 'true dispara el trigger en cada turno que coincida (default una vez por sesion)' },
        kind: { type: 'string', enum: ['skill', 'mcp'], description: 'Tipo para pool_move (default skill)' },
        name: { type: 'string', description: 'Nombre de skill o servidor MCP para pool_move/pool_import/pool_restore' },
        sourcePath: { type: 'string', description: 'Ruta origen de carpeta de skill (con SKILL.md) para pool_import' },
        overwrite: { type: 'boolean', description: 'Sobrescribir si ya existe en pool' },
        cleanMaterialized: { type: 'boolean', description: 'Limpiar .agents/skills.json y plugins.json al eliminar ruta' },
      },
      required: ['action'],
    },
  },
];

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
        const result = syncEngine.triageContext(vaultPath, args.query, {
          project: args.project,
          limit: args.limit || 2,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
        };
      }

      case 'obsidian_peek': {
        const result = syncEngine.peekMemory(vaultPath, args.noteName);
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
        const query = (args.query || '').toLowerCase().trim();
        if (!query) {
          return { content: [{ type: 'text', text: 'Consulta vacia.' }] };
        }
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
            if (includeMem) {
              for (const m of (manifest.memories || [])) {
                const hay = `${m.title || ''} ${m.summary || ''} ${m.bodyExcerpt || ''} ${(m.tags || []).join(' ')}`.toLowerCase();
                if (hay.includes(query)) addMatch(m.title, m.relPath, m.summary || m.bodyExcerpt);
              }
            }
            if (includeSki) {
              for (const s of (manifest.skills || [])) {
                const hay = `${s.name || ''} ${s.description || ''}`.toLowerCase();
                if (hay.includes(query)) addMatch(s.name, s.relPath, s.description);
              }
            }
            if (includePro) {
              for (const b of (manifest.blueprints || [])) {
                const hay = `${b.title || ''} ${b.summary || ''} ${b.bodyExcerpt || ''}`.toLowerCase();
                if (hay.includes(query)) addMatch(b.title, b.relPath, b.summary || b.bodyExcerpt);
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
                    if (item.name.toLowerCase().includes(query) || content.toLowerCase().includes(query)) {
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
              ? JSON.stringify(matches)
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
        });
        syncEngine.generateHub(vaultPath, ws);
        return {
          content: [{
            type: 'text',
            text: `Memoria "${result.title}" guardada en Obsidian: ${result.path}`,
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
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              status: 'ok',
              skillsCount: result.skillsCount,
              memoriesCount: result.memoriesCount,
              hub: result.hub,
            }),
          }],
        };
      }

      case 'obsidian_learn': {
        const ws = resolveEffectiveWorkspace(args);
        const habit = args.habit || '';
        let project = args.project || null;
        if (!project) {
          const projTagMatch = habit.match(/^\[([a-zA-Z0-9_\-.]+)\]/);
          if (projTagMatch) project = projTagMatch[1];
        }
        const isGlobal = !project || project.toLowerCase() === 'global';
        const now = new Date().toISOString().split('T')[0];
        const entry = `- \`[${now}]\` ${habit}`;
        let target = '';

        if (isGlobal) {
          // Enforce Hermes bounded quota (1500 chars) on USER.md via updateBoundedMemory
          const upd = syncEngine.updateBoundedMemory(vaultPath, 'USER.md', 'append', `\`[${now}]\` ${habit}`);
          if (upd.isError) {
            return {
              isError: true,
              content: [{
                type: 'text',
                text: `${upd.error}\nCurrent: ${upd.current_chars || 0}/${upd.limit}\n${upd.instruction || ''}`,
              }],
            };
          }
          target = '00_Agente/USER.md';
        } else {
          const safeProject = syncEngine.sanitizeFilename
            ? syncEngine.sanitizeFilename(project)
            : project.replace(/[<>:"/\\|?*\x00-\x1F]/g, '-').trim();
          const projDir = path.join(vaultPath, '02_Proyectos', safeProject);
          const archFile = path.join(projDir, 'ARCHITECTURE.md');
          const flatFile = path.join(vaultPath, '02_Proyectos', `${safeProject}.md`);
          const projFile = fs.existsSync(archFile) ? archFile : (fs.existsSync(flatFile) ? flatFile : archFile);
          if (!isPathInsideVault(vaultPath, projFile)) {
            return { isError: true, content: [{ type: 'text', text: 'Nombre de proyecto invalido fuera del vault.' }] };
          }
          if (!fs.existsSync(path.dirname(projFile))) fs.mkdirSync(path.dirname(projFile), { recursive: true });
          let pContent = fs.existsSync(projFile) ? fs.readFileSync(projFile, 'utf8') : `# Arquitectura — ${safeProject}\n\n## Reglas y Condiciones Obligatorias del Proyecto\n`;
          const h = '## Reglas y Condiciones Obligatorias del Proyecto';
          if (pContent.includes(h)) {
            pContent = pContent.replace(h, `${h}\n${entry}`);
          } else {
            pContent += `\n${h}\n${entry}\n`;
          }
          fs.writeFileSync(projFile, pContent, 'utf8');
          try {
            syncEngine.syncProjectRulesToWorkspace(vaultPath, ws, safeProject);
          } catch (e) {}
          target = path.relative(vaultPath, projFile).replace(/\\/g, '/');
        }
        return {
          content: [{ type: 'text', text: `Aprendizaje persistido en ${target}: ${entry}` }],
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
        const result = syncEngine.getSkill(vaultPath, sName, ws);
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
          capabilities: { tools: {} },
          serverInfo: {
            name: 'antigravity-obsidian-mcp',
            version: '1.9.3',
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
