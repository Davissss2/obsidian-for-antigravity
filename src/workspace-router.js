const fs = require('fs');
const path = require('path');
const os = require('os');

/**
 * Workspace Skill / Plugin(MCP) / Hook Router & Zero-Token Pool Manager
 *
 * Keeps non-universal skills & MCPs out of Antigravity global auto-discovery
 * (~/.gemini/skill-pool/ & ~/.gemini/plugin-pool/) so they consume 0 tokens in
 * unrelated workspaces, while letting the AI declaratively bind them per folder
 * via native .agents/skills.json, .agents/plugins.json, .agents/hooks.json,
 * and SessionStart mandatory-skill hook injection.
 */

const SKILL_POOL_HOME_REF = '~/.gemini/skill-pool';
const PLUGIN_POOL_HOME_REF = '~/.gemini/plugin-pool';
const SAFE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;
const MAX_REGEX_LEN = 300;
function stripAccents(str) {
  return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function simpleHash(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

function getHookStateDir() {
  return process.env.OBSIDIAN_HOOK_STATE_DIR || path.join(os.tmpdir(), 'ag-obsi-hooks');
}

function getHookStatePath(conversationId) {
  const safeId = String(conversationId || 'default').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return path.join(getHookStateDir(), `${safeId}.json`);
}

function loadHookState(conversationId) {
  const fp = getHookStatePath(conversationId);
  const parsed = readJsonSafe(fp);
  if (parsed && typeof parsed === 'object') {
    return {
      lastPromptHash: parsed.lastPromptHash || '',
      firedTriggers: Array.isArray(parsed.firedTriggers) ? parsed.firedTriggers : [],
      readSkills: Array.isArray(parsed.readSkills) ? parsed.readSkills : [],
      pendingSkills: Array.isArray(parsed.pendingSkills) ? parsed.pendingSkills : [],
      recalledMemories: Array.isArray(parsed.recalledMemories) ? parsed.recalledMemories : [],
      transcriptPath: typeof parsed.transcriptPath === 'string' ? parsed.transcriptPath : '',
      transcriptByteOffset: typeof parsed.transcriptByteOffset === 'number' ? parsed.transcriptByteOffset : 0,
      lastCheckpointStepIdx: typeof parsed.lastCheckpointStepIdx === 'number' ? parsed.lastCheckpointStepIdx : 0,
      lastCheckpointByteOffset: typeof parsed.lastCheckpointByteOffset === 'number' ? parsed.lastCheckpointByteOffset : 0,
      lastCheckpointAt: typeof parsed.lastCheckpointAt === 'number' ? parsed.lastCheckpointAt : 0,
      lastCheckpointFilesHash: parsed.lastCheckpointFilesHash || '',
    };
  }
  return {
    lastPromptHash: '',
    firedTriggers: [],
    readSkills: [],
    pendingSkills: [],
    recalledMemories: [],
    transcriptPath: '',
    transcriptByteOffset: 0,
    lastCheckpointStepIdx: 0,
    lastCheckpointByteOffset: 0,
    lastCheckpointAt: 0,
    lastCheckpointFilesHash: '',
  };
}

function pruneOldHookStates(maxAgeDays = 7, force = false) {
  const dir = getHookStateDir();
  if (!fs.existsSync(dir)) return { pruned: 0 };
  const marker = path.join(dir, '.last_prune');
  const now = Date.now();
  if (!force && fs.existsSync(marker)) {
    try {
      const mtime = fs.statSync(marker).mtimeMs;
      if (now - mtime < 3600 * 1000) return { pruned: 0, skipped: true };
    } catch (e) {}
  }
  const cutoff = now - (maxAgeDays * 24 * 60 * 60 * 1000);
  let pruned = 0;
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      const fp = path.join(dir, ent.name);
      try {
        const st = fs.statSync(fp);
        if (st.mtimeMs < cutoff) {
          fs.unlinkSync(fp);
          pruned++;
        }
      } catch (e) {}
    }
    fs.writeFileSync(marker, String(now), 'utf8');
  } catch (e) {}
  return { pruned };
}

function saveHookState(conversationId, state) {
  try {
    const dir = getHookStateDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const fp = getHookStatePath(conversationId);
    if (!fs.existsSync(fp)) pruneOldHookStates(7, false);
    fs.writeFileSync(fp, JSON.stringify({
      lastPromptHash: state.lastPromptHash || '',
      firedTriggers: dedupeStrings(state.firedTriggers || []),
      readSkills: dedupeStrings(state.readSkills || []),
      pendingSkills: Array.isArray(state.pendingSkills)
        ? state.pendingSkills.filter((s) => s && typeof s.name === 'string' && typeof s.path === 'string').slice(0, 12)
        : [],
      recalledMemories: dedupeStrings(state.recalledMemories || []),
      transcriptPath: typeof state.transcriptPath === 'string' ? state.transcriptPath : '',
      transcriptByteOffset: typeof state.transcriptByteOffset === 'number' ? state.transcriptByteOffset : 0,
      lastCheckpointStepIdx: typeof state.lastCheckpointStepIdx === 'number' ? state.lastCheckpointStepIdx : 0,
      lastCheckpointByteOffset: typeof state.lastCheckpointByteOffset === 'number' ? state.lastCheckpointByteOffset : 0,
      lastCheckpointAt: typeof state.lastCheckpointAt === 'number' ? state.lastCheckpointAt : 0,
      lastCheckpointFilesHash: state.lastCheckpointFilesHash || '',
      updatedAt: Date.now(),
    }), 'utf8');
  } catch (e) {}
}

function getConfigDir() {
  return path.join(os.homedir(), '.gemini', 'config');
}

function getRoutesConfigPath() {
  return path.join(getConfigDir(), 'workspace-routes.json');
}

function getSkillPoolDir() {
  return path.join(os.homedir(), '.gemini', 'skill-pool');
}

function getPluginPoolDir() {
  return path.join(os.homedir(), '.gemini', 'plugin-pool');
}

function assertSafeName(name, label = 'name') {
  if (typeof name !== 'string' || !SAFE_NAME_RE.test(name.trim())) {
    throw new Error(`Invalid ${label}: "${name}". Use alphanumeric, dot, underscore or hyphen.`);
  }
  return name.trim();
}

function expandHome(p) {
  if (!p || typeof p !== 'string') return '';
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

function normalizePathForMatch(p) {
  if (!p || typeof p !== 'string') return '';
  const expanded = expandHome(p.trim());
  const hasGlob = /[*?]/.test(expanded);
  const resolved = hasGlob ? expanded : path.resolve(expanded);
  let norm = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
  if (process.platform === 'win32') {
    norm = norm.toLowerCase();
  }
  return norm;
}

function globToRegExp(globPattern) {
  let norm = expandHome(String(globPattern || '').trim()).replace(/\\/g, '/').replace(/\/+$/, '');
  if (process.platform === 'win32') norm = norm.toLowerCase();
  const escaped = norm
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '(?:.+/)?')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`^${escaped}$`);
}

function matchesPattern(workspacePath, pattern, exact = false) {
  if (!workspacePath || !pattern) return false;
  const ws = normalizePathForMatch(workspacePath);
  const rawPat = String(pattern).trim();
  if (!ws || !rawPat) return false;

  if (/[*?]/.test(rawPat)) {
    const re = globToRegExp(rawPat);
    if (re.test(ws)) return true;
    // Allow "dir/**" to also match "dir" itself
    if (rawPat.replace(/\\/g, '/').endsWith('/**')) {
      const base = normalizePathForMatch(rawPat.replace(/\\/g, '/').slice(0, -3));
      if (ws === base) return true;
    }
    return false;
  }

  const pat = normalizePathForMatch(rawPat);
  if (ws === pat) return true;
  if (!exact && ws.startsWith(pat + '/')) return true;
  return false;
}

function patternSpecificity(pattern) {
  const clean = String(pattern || '').replace(/\\/g, '/');
  const wildcards = (clean.match(/[*?]/g) || []).length;
  const segments = clean.split('/').filter(Boolean).length;
  return (segments * 100) - (wildcards * 25) + clean.length;
}

function loadRoutesConfig() {
  const cfgPath = getRoutesConfigPath();
  const empty = { version: 1, routes: [], triggers: [] };
  if (!fs.existsSync(cfgPath)) return empty;
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      return {
        version: parsed.version || 1,
        routes: Array.isArray(parsed.routes) ? parsed.routes : [],
        triggers: Array.isArray(parsed.triggers) ? parsed.triggers : [],
      };
    }
  } catch (e) {}
  return empty;
}

function hasActiveSkillGate(cfg) {
  const routes = Array.isArray(cfg && cfg.routes) ? cfg.routes : [];
  const triggers = Array.isArray(cfg && cfg.triggers) ? cfg.triggers : [];
  return routes.some((r) => r && r.enabled !== false && r.enforceSkillRead === true)
    || triggers.some((t) => t && t.enabled !== false && t.enforceBeforeEdit === true);
}

function syncSkillGateHookEnabled(cfg) {
  try {
    const hooksPath = path.join(getConfigDir(), 'plugins', 'antigravity-obsidian', 'hooks.json');
    if (!fs.existsSync(hooksPath)) return false;
    const hooks = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    if (!hooks || !hooks['obsidian-skill-gate']) return false;
    const desired = hasActiveSkillGate(cfg);
    if (hooks['obsidian-skill-gate'].enabled === desired) return false;
    hooks['obsidian-skill-gate'].enabled = desired;
    fs.writeFileSync(hooksPath, JSON.stringify(hooks, null, 2) + '\n', 'utf8');
    return true;
  } catch (e) {
    return false;
  }
}

function saveRoutesConfig(cfg) {
  const cfgPath = getRoutesConfigPath();
  const dir = path.dirname(cfgPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const clean = {
    version: 1,
    routes: Array.isArray(cfg && cfg.routes) ? cfg.routes : [],
    triggers: Array.isArray(cfg && cfg.triggers) ? cfg.triggers : [],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(clean, null, 2) + '\n', 'utf8');
  syncSkillGateHookEnabled(clean);
  return cfgPath;
}

function dedupeStrings(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const s = String(item || '').trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

function resolveWorkspaceRoute(workspacePath, config = null) {
  const cfg = config || loadRoutesConfig();
  const result = {
    matched: false,
    routeIds: [],
    skills: [],
    mandatorySkills: [],
    plugins: [],
    hookHints: [],
    obsidianContext: true,
    readAllSkills: false,
    enforceSkillRead: false,
  };
  if (!workspacePath || !Array.isArray(cfg.routes) || cfg.routes.length === 0) {
    return result;
  }

  const hits = [];
  for (const route of cfg.routes) {
    if (!route || route.enabled === false) continue;
    const patterns = Array.isArray(route.match)
      ? route.match
      : (typeof route.match === 'string' ? [route.match] : []);
    let bestSpec = -1;
    for (const pat of patterns) {
      if (matchesPattern(workspacePath, pat, !!route.exact)) {
        bestSpec = Math.max(bestSpec, patternSpecificity(pat));
      }
    }
    if (bestSpec >= 0) {
      hits.push({ route, specificity: bestSpec });
    }
  }

  if (hits.length === 0) return result;
  // Apply from general to specific so specific overrides booleans
  hits.sort((a, b) => a.specificity - b.specificity);

  result.matched = true;
  for (const { route } of hits) {
    if (route.id) result.routeIds.push(route.id);
    if (Array.isArray(route.skills)) result.skills.push(...route.skills);
    if (Array.isArray(route.mandatorySkills)) result.mandatorySkills.push(...route.mandatorySkills);
    if (Array.isArray(route.plugins)) result.plugins.push(...route.plugins);
    if (typeof route.hookHint === 'string' && route.hookHint.trim()) {
      result.hookHints.push(route.hookHint.trim());
    }
    if (typeof route.obsidianContext === 'boolean') {
      result.obsidianContext = route.obsidianContext;
    }
    if (typeof route.readAllSkills === 'boolean') {
      result.readAllSkills = route.readAllSkills;
    }
    if (typeof route.enforceSkillRead === 'boolean') {
      result.enforceSkillRead = route.enforceSkillRead;
    }
  }

  result.routeIds = dedupeStrings(result.routeIds);
  result.skills = dedupeStrings(result.skills);
  result.mandatorySkills = dedupeStrings(result.mandatorySkills);
  result.plugins = dedupeStrings(result.plugins);
  result.hookHints = dedupeStrings(result.hookHints);
  return result;
}

function resolveSkillFilePath(skillName, workspacePath = null) {
  const safe = String(skillName || '').trim();
  if (!safe || !SAFE_NAME_RE.test(safe)) return null;
  const home = os.homedir();
  const candidates = [];
  if (workspacePath) {
    candidates.push(path.join(path.resolve(workspacePath), '.agents', 'skills', safe, 'SKILL.md'));
  }
  candidates.push(
    path.join(getSkillPoolDir(), safe, 'SKILL.md'),
    path.join(home, '.agents', 'skills', safe, 'SKILL.md'),
    path.join(getConfigDir(), 'skills', safe, 'SKILL.md'),
  );
  for (const c of candidates) {
    if (fs.existsSync(c)) return c.replace(/\\/g, '/');
  }
  return null;
}

function resolveRequiredSkillFiles(workspacePath, route = null) {
  const r = route || (workspacePath ? resolveWorkspaceRoute(workspacePath) : null);
  const names = [];
  if (r && Array.isArray(r.mandatorySkills)) {
    names.push(...r.mandatorySkills);
  }
  if (r && r.readAllSkills && workspacePath) {
    const ws = path.resolve(workspacePath);
    for (const s of listSkillsInDir(path.join(ws, '.agents', 'skills'))) {
      names.push(s.name);
    }
    if (Array.isArray(r.skills)) names.push(...r.skills);
    const skillsJson = readJsonSafe(path.join(ws, '.agents', 'skills.json'));
    if (skillsJson && Array.isArray(skillsJson.entries)) {
      for (const ent of skillsJson.entries) {
        if (ent && Array.isArray(ent.include_only)) {
          names.push(...ent.include_only);
        }
      }
    }
  }
  const uniqueNames = dedupeStrings(names);
  const resolved = [];
  for (const name of uniqueNames) {
    const filePath = resolveSkillFilePath(name, workspacePath);
    resolved.push({ name, path: filePath });
  }
  return resolved;
}

function materializeWorkspaceRules(workspacePath, projectRules) {
  if (projectRules === undefined) return { status: 'unchanged' };
  const rulesDir = path.join(path.resolve(workspacePath), '.agents', 'rules');
  const filePath = path.join(rulesDir, 'workflow-rules.md');

  let lines = [];
  if (Array.isArray(projectRules)) {
    lines = projectRules.map((r) => String(r || '').trim()).filter(Boolean);
  } else if (typeof projectRules === 'string' && projectRules.trim()) {
    lines = projectRules.split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
  }

  // Normalize & deduplicate rules so workflow-rules.md never bloats
  const seen = new Set();
  lines = lines.filter((l) => {
    const k = l.replace(/^[-*]\s+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  if (lines.length === 0) {
    if (fs.existsSync(filePath)) {
      try { fs.unlinkSync(filePath); } catch (e) {}
      return { path: filePath, status: 'removed', ruleCount: 0 };
    }
    return { path: filePath, status: 'unchanged', ruleCount: 0 };
  }

  if (!fs.existsSync(rulesDir)) fs.mkdirSync(rulesDir, { recursive: true });
  const body = [
    '---',
    'trigger: always_on',
    'description: Project Workflow Rules',
    '---',
    '',
    '# Project Workflow Rules',
    '',
    ...lines.map((l) => (l.startsWith('-') || l.startsWith('#') ? l : `- ${l}`)),
    '',
  ].join('\n');
  if (!fs.existsSync(filePath) || fs.readFileSync(filePath, 'utf8') !== body) {
    fs.writeFileSync(filePath, body, 'utf8');
  }
  return { path: filePath, status: 'written', ruleCount: lines.length };
}

function importSkillToPool(sourceDirPath, options = {}) {
  if (!sourceDirPath || typeof sourceDirPath !== 'string') {
    throw new Error('sourcePath is required.');
  }
  const resolvedSrc = path.resolve(expandHome(sourceDirPath));
  if (!fs.existsSync(path.join(resolvedSrc, 'SKILL.md'))) {
    throw new Error(`SKILL.md not found in sourcePath: ${resolvedSrc}`);
  }
  const skillName = assertSafeName(options.name || path.basename(resolvedSrc), 'skillName');
  const destDir = path.join(getSkillPoolDir(), skillName);
  if (fs.existsSync(destDir)) {
    if (!options.overwrite) {
      return { status: 'already_in_pool', skill: skillName, poolPath: destDir };
    }
    fs.rmSync(destDir, { recursive: true, force: true });
  }
  copyDirRecursive(resolvedSrc, destDir);
  return { status: 'imported_to_pool', skill: skillName, from: resolvedSrc, poolPath: destDir };
}

function validateTriggerRegex(pattern) {
  if (!pattern || typeof pattern !== 'string') return '';
  const trimmed = pattern.trim();
  if (!trimmed) return '';
  if (trimmed.length > MAX_REGEX_LEN) {
    throw new Error(`Trigger regex exceeds ${MAX_REGEX_LEN} chars.`);
  }
  try {
    // Validate compilation
    new RegExp(trimmed, 'i');
  } catch (e) {
    throw new Error(`Invalid trigger regex: ${e.message}`);
  }
  return trimmed;
}

function setIntentTrigger(params = {}) {
  const id = assertSafeName(params.id, 'trigger id');
  const skills = dedupeStrings(params.skills || []);
  const keywords = dedupeStrings(params.keywords || []);
  const regex = validateTriggerRegex(params.regex || '');
  if (skills.length === 0 && !(params.ruleHint && String(params.ruleHint).trim())) {
    throw new Error('Trigger requires at least one skill or a ruleHint.');
  }
  if (keywords.length === 0 && !regex) {
    throw new Error('Trigger requires keywords or regex.');
  }

  const match = Array.isArray(params.match)
    ? params.match.map((m) => String(m).trim()).filter(Boolean)
    : (params.workspacePath ? [path.resolve(expandHome(params.workspacePath)).replace(/\\/g, '/')] : []);

  const trigger = {
    id,
    enabled: params.enabled !== false,
    keywords,
    regex,
    skills,
    ruleHint: typeof params.ruleHint === 'string' ? params.ruleHint.trim().slice(0, 180) : '',
    match, // empty => global across all workspaces
    repeatPerTurn: !!params.repeatPerTurn,
    enforceBeforeEdit: !!params.enforceBeforeEdit,
  };

  const cfg = loadRoutesConfig();
  const idx = cfg.triggers.findIndex((t) => t && t.id === id);
  if (idx >= 0) cfg.triggers[idx] = trigger;
  else cfg.triggers.push(trigger);
  saveRoutesConfig(cfg);
  return { status: 'ok', trigger };
}

function removeIntentTrigger(id) {
  const safeId = assertSafeName(id, 'trigger id');
  const cfg = loadRoutesConfig();
  const before = cfg.triggers.length;
  cfg.triggers = cfg.triggers.filter((t) => t && t.id !== safeId);
  saveRoutesConfig(cfg);
  return { status: 'ok', removedCount: before - cfg.triggers.length };
}

function matchIntentTriggers(promptText, workspacePath = null, config = null) {
  const rawPrompt = String(promptText || '').trim();
  if (!rawPrompt) return [];
  const cfg = config || loadRoutesConfig();
  if (!Array.isArray(cfg.triggers) || cfg.triggers.length === 0) return [];

  const normPrompt = stripAccents(rawPrompt).toLowerCase();
  const matched = [];

  for (const trig of cfg.triggers) {
    if (!trig || trig.enabled === false) continue;

    // Optional workspace filter
    if (Array.isArray(trig.match) && trig.match.length > 0) {
      if (!workspacePath) continue;
      if (!trig.match.some((p) => matchesPattern(workspacePath, p, false))) continue;
    }

    let isHit = false;
    if (Array.isArray(trig.keywords) && trig.keywords.length > 0) {
      const escapedKws = [];
      for (const kw of trig.keywords) {
        const cleanKw = stripAccents(kw).toLowerCase().trim();
        if (cleanKw) escapedKws.push(cleanKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      }
      if (escapedKws.length > 0) {
        const kwRe = new RegExp(`(?:^|[^a-z0-9_])(?:${escapedKws.join('|')})(?:$|[^a-z0-9_])`, 'i');
        if (kwRe.test(normPrompt)) isHit = true;
      }
    }
    if (!isHit && trig.regex) {
      try {
        const re = new RegExp(stripAccents(trig.regex), 'i');
        if (re.test(normPrompt) || new RegExp(trig.regex, 'i').test(rawPrompt)) {
          isHit = true;
        }
      } catch (e) {}
    }

    if (isHit) {
      const skillEntries = dedupeStrings(trig.skills || []).map((name) => ({
        name,
        path: resolveSkillFilePath(name, workspacePath),
      }));
      matched.push({
        id: trig.id,
        skills: skillEntries,
        ruleHint: trig.ruleHint || '',
        repeatPerTurn: !!trig.repeatPerTurn,
        enforceBeforeEdit: !!trig.enforceBeforeEdit,
      });
    }
  }
  return matched;
}

function readJsonSafe(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    return fallback;
  }
}

function isManagedPoolEntry(entry, homeRef, absDir) {
  if (!entry || typeof entry.path !== 'string') return false;
  const p = entry.path.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (p === homeRef) return true;
  return normalizePathForMatch(p) === normalizePathForMatch(absDir);
}

function materializePoolJson(workspacePath, fileName, homeRef, absPoolDir, includeItems) {
  const agentsDir = path.join(path.resolve(workspacePath), '.agents');
  const filePath = path.join(agentsDir, fileName);
  const items = dedupeStrings(includeItems).sort();

  const existing = readJsonSafe(filePath, {});
  const obj = (existing && typeof existing === 'object' && !Array.isArray(existing)) ? { ...existing } : {};
  const existingEntries = Array.isArray(obj.entries) ? obj.entries : [];
  const otherEntries = existingEntries.filter((e) => !isManagedPoolEntry(e, homeRef, absPoolDir));

  if (items.length > 0) {
    otherEntries.push({
      path: homeRef,
      include_only: items,
    });
    obj.entries = otherEntries;
    if (!fs.existsSync(agentsDir)) fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    return { path: filePath, status: 'written', items };
  }

  if (!fs.existsSync(filePath)) {
    return { path: filePath, status: 'unchanged', items: [] };
  }

  if (otherEntries.length > 0 || (Array.isArray(obj.inherits) && obj.inherits.length > 0)) {
    if (otherEntries.length > 0) obj.entries = otherEntries;
    else delete obj.entries;
    fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    return { path: filePath, status: 'pruned', items: [] };
  }

  try { fs.unlinkSync(filePath); } catch (e) {}
  return { path: filePath, status: 'removed', items: [] };
}

function materializeWorkspaceSkills(workspacePath, skills) {
  return materializePoolJson(workspacePath, 'skills.json', SKILL_POOL_HOME_REF, getSkillPoolDir(), skills);
}

function materializeWorkspacePlugins(workspacePath, plugins) {
  return materializePoolJson(workspacePath, 'plugins.json', PLUGIN_POOL_HOME_REF, getPluginPoolDir(), plugins);
}

function materializeWorkspaceHooks(workspacePath, projectHooks) {
  if (!projectHooks || typeof projectHooks !== 'object' || Array.isArray(projectHooks)) {
    return { status: 'unchanged' };
  }
  const agentsDir = path.join(path.resolve(workspacePath), '.agents');
  const filePath = path.join(agentsDir, 'hooks.json');
  const existing = readJsonSafe(filePath, {});
  const merged = (existing && typeof existing === 'object' && !Array.isArray(existing)) ? { ...existing } : {};

  for (const [hookName, spec] of Object.entries(projectHooks)) {
    if (spec === null) {
      delete merged[hookName];
    } else if (spec && typeof spec === 'object') {
      merged[hookName] = spec;
    }
  }

  if (Object.keys(merged).length === 0) {
    if (fs.existsSync(filePath)) {
      try { fs.unlinkSync(filePath); } catch (e) {}
      return { path: filePath, status: 'removed' };
    }
    return { path: filePath, status: 'unchanged' };
  }

  if (!fs.existsSync(agentsDir)) fs.mkdirSync(agentsDir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  return { path: filePath, status: 'written', hooks: Object.keys(merged) };
}

function ensureGitLocalExclude(workspacePath, relPaths) {
  const gitDir = path.join(path.resolve(workspacePath), '.git');
  if (!fs.existsSync(gitDir) || !fs.statSync(gitDir).isDirectory()) return false;
  const infoDir = path.join(gitDir, 'info');
  const excludePath = path.join(infoDir, 'exclude');
  if (!fs.existsSync(infoDir)) fs.mkdirSync(infoDir, { recursive: true });
  let content = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
  const lines = content.split(/\r?\n/);
  const toAdd = relPaths.filter((r) => !lines.includes(r));
  if (toAdd.length === 0) return false;
  if (content.length > 0 && !content.endsWith('\n')) content += '\n';
  content += toAdd.join('\n') + '\n';
  fs.writeFileSync(excludePath, content, 'utf8');
  return true;
}

function readSkillMeta(skillDirPath) {
  const skillMd = path.join(skillDirPath, 'SKILL.md');
  if (!fs.existsSync(skillMd)) return null;
  try {
    const raw = fs.readFileSync(skillMd, 'utf8');
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    let description = '';
    if (fmMatch) {
      const fm = fmMatch[1];
      const descInline = fm.match(/^description:\s*([^\r\n>|][^\r\n]*)$/m);
      if (descInline) {
        description = descInline[1].trim().replace(/^['"]|['"]$/g, '');
      } else {
        const descBlock = fm.match(/^description:\s*[>|]-?\r?\n((?:[ \t]+[^\r\n]*\r?\n?)+)/m);
        if (descBlock) {
          description = descBlock[1].replace(/^[ \t]+/gm, '').replace(/\r?\n/g, ' ').trim();
        }
      }
    }
    const name = path.basename(skillDirPath);
    const promptBytes = Buffer.byteLength(`- ${name} (${skillMd}): ${description}\n`, 'utf8');
    return {
      name,
      path: skillDirPath,
      description: description.slice(0, 140),
      promptTokensEst: Math.ceil(promptBytes / 4),
    };
  } catch (e) {
    return null;
  }
}

function listSkillsInDir(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const out = [];
  try {
    for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const meta = readSkillMeta(path.join(dirPath, ent.name));
      if (meta) out.push(meta);
    }
  } catch (e) {}
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function listPoolSkills() {
  return listSkillsInDir(getSkillPoolDir());
}

function listPoolPlugins() {
  const dirPath = getPluginPoolDir();
  if (!fs.existsSync(dirPath)) return [];
  const out = [];
  try {
    for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const pDir = path.join(dirPath, ent.name);
      const manifest = readJsonSafe(path.join(pDir, 'plugin.json'));
      if (!manifest) continue;
      const mcp = readJsonSafe(path.join(pDir, 'mcp_config.json'));
      out.push({
        name: ent.name,
        description: manifest.description || '',
        hasMcp: !!(mcp && mcp.mcpServers && Object.keys(mcp.mcpServers).length > 0),
        hasHooks: fs.existsSync(path.join(pDir, 'hooks.json')),
      });
    }
  } catch (e) {}
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function listGlobalDiscovery() {
  const home = os.homedir();
  const homeAgentsSkills = listSkillsInDir(path.join(home, '.agents', 'skills')).map((s) => ({ ...s, source: '~/.agents/skills' }));
  const configSkills = listSkillsInDir(path.join(getConfigDir(), 'skills')).map((s) => ({ ...s, source: '~/.gemini/config/skills' }));

  const mcpCfg = readJsonSafe(path.join(getConfigDir(), 'mcp_config.json'), {});
  const globalMcps = Object.entries((mcpCfg && mcpCfg.mcpServers) || {}).map(([name, spec]) => ({
    name,
    disabled: !!(spec && spec.disabled),
    command: (spec && (spec.command || spec.url)) || '',
  }));

  const pluginsDir = path.join(getConfigDir(), 'plugins');
  const globalPlugins = [];
  if (fs.existsSync(pluginsDir)) {
    try {
      for (const ent of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const pDir = path.join(pluginsDir, ent.name);
        if (fs.existsSync(path.join(pDir, 'plugin.json'))) {
          globalPlugins.push({
            name: ent.name,
            hasMcp: fs.existsSync(path.join(pDir, 'mcp_config.json')),
            hasHooks: fs.existsSync(path.join(pDir, 'hooks.json')),
          });
        }
      }
    } catch (e) {}
  }

  return {
    globalSkills: [...homeAgentsSkills, ...configSkills],
    globalMcps,
    globalPlugins,
  };
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) {
      copyDirRecursive(s, d);
    } else if (ent.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function moveSkillToPool(skillName, options = {}) {
  const safe = assertSafeName(skillName, 'skillName');
  const home = os.homedir();
  const candidates = [
    path.join(home, '.agents', 'skills', safe),
    path.join(getConfigDir(), 'skills', safe),
  ];
  const srcDir = candidates.find((c) => fs.existsSync(path.join(c, 'SKILL.md')));
  const destDir = path.join(getSkillPoolDir(), safe);

  if (!srcDir) {
    if (fs.existsSync(path.join(destDir, 'SKILL.md'))) {
      return { status: 'already_in_pool', skill: safe, poolPath: destDir };
    }
    throw new Error(`Global skill not found: ${safe}`);
  }

  if (fs.existsSync(destDir)) {
    if (!options.overwrite) {
      throw new Error(`Skill "${safe}" already exists in pool (pass overwrite=true to replace).`);
    }
    fs.rmSync(destDir, { recursive: true, force: true });
  }

  copyDirRecursive(srcDir, destDir);
  if (!fs.existsSync(path.join(destDir, 'SKILL.md'))) {
    throw new Error(`Failed verifying copied skill in pool: ${destDir}`);
  }
  fs.rmSync(srcDir, { recursive: true, force: true });

  return {
    status: 'moved_to_pool',
    skill: safe,
    from: srcDir,
    poolPath: destDir,
  };
}

function restoreSkillFromPool(skillName, options = {}) {
  const safe = assertSafeName(skillName, 'skillName');
  const srcDir = path.join(getSkillPoolDir(), safe);
  if (!fs.existsSync(path.join(srcDir, 'SKILL.md'))) {
    throw new Error(`Pool skill not found: ${safe}`);
  }
  const targetBase = options.target === 'agents'
    ? path.join(os.homedir(), '.agents', 'skills')
    : path.join(getConfigDir(), 'skills');
  const destDir = path.join(targetBase, safe);
  if (fs.existsSync(destDir) && !options.overwrite) {
    throw new Error(`Target global skill already exists: ${destDir}`);
  }
  if (fs.existsSync(destDir)) fs.rmSync(destDir, { recursive: true, force: true });
  copyDirRecursive(srcDir, destDir);
  fs.rmSync(srcDir, { recursive: true, force: true });
  return { status: 'restored_to_global', skill: safe, to: destDir };
}

function moveMcpToPool(serverName, options = {}) {
  const safe = assertSafeName(serverName, 'serverName');
  const mcpPath = path.join(getConfigDir(), 'mcp_config.json');
  const mcpCfg = readJsonSafe(mcpPath);
  if (!mcpCfg || !mcpCfg.mcpServers || !mcpCfg.mcpServers[safe]) {
    const existingPool = path.join(getPluginPoolDir(), safe, 'mcp_config.json');
    if (fs.existsSync(existingPool)) {
      return { status: 'already_in_pool', plugin: safe, poolPath: path.dirname(existingPool) };
    }
    throw new Error(`Global MCP server not found in mcp_config.json: ${safe}`);
  }

  const serverSpec = { ...mcpCfg.mcpServers[safe] };
  delete serverSpec.disabled;

  const pluginDir = path.join(getPluginPoolDir(), safe);
  if (fs.existsSync(pluginDir) && !options.overwrite) {
    throw new Error(`Plugin "${safe}" already exists in plugin pool.`);
  }
  fs.mkdirSync(pluginDir, { recursive: true });

  fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify({
    name: safe,
    version: '1.0.0',
    description: `Workspace-scoped MCP plugin for ${safe} (moved from global mcp_config.json).`,
  }, null, 2) + '\n', 'utf8');

  fs.writeFileSync(path.join(pluginDir, 'mcp_config.json'), JSON.stringify({
    mcpServers: {
      [safe]: serverSpec,
    },
  }, null, 2) + '\n', 'utf8');

  try { fs.copyFileSync(mcpPath, mcpPath + '.bak'); } catch (e) {}
  delete mcpCfg.mcpServers[safe];
  fs.writeFileSync(mcpPath, JSON.stringify(mcpCfg, null, 2) + '\n', 'utf8');

  return {
    status: 'moved_to_pool',
    plugin: safe,
    poolPath: pluginDir,
    globalMcpUpdated: mcpPath,
  };
}

function configureWorkspaceRoute(params = {}) {
  const wsPath = params.workspacePath ? path.resolve(expandHome(params.workspacePath)) : null;
  const matchList = Array.isArray(params.match) && params.match.length > 0
    ? params.match.map((m) => String(m).trim()).filter(Boolean)
    : (wsPath ? [wsPath.replace(/\\/g, '/')] : []);

  if (matchList.length === 0) {
    throw new Error('workspacePath or match pattern is required.');
  }

  const id = params.id
    ? assertSafeName(params.id, 'id')
    : assertSafeName(path.basename(wsPath || matchList[0].replace(/\/\*+$/, '')) || 'workspace', 'id');

  const cfg = loadRoutesConfig();
  const idx = cfg.routes.findIndex((r) => r && r.id === id);
  const prev = idx >= 0 ? cfg.routes[idx] : {};

  const route = {
    id,
    match: matchList,
    exact: params.exact !== undefined ? !!params.exact : !!prev.exact,
    skills: params.skills !== undefined ? dedupeStrings(params.skills) : dedupeStrings(prev.skills || []),
    mandatorySkills: params.mandatorySkills !== undefined
      ? dedupeStrings(params.mandatorySkills)
      : dedupeStrings(prev.mandatorySkills || []),
    plugins: params.plugins !== undefined ? dedupeStrings(params.plugins) : dedupeStrings(prev.plugins || []),
    hookHint: params.hookHint !== undefined ? String(params.hookHint || '').trim() : (prev.hookHint || ''),
    obsidianContext: params.obsidianContext !== undefined
      ? !!params.obsidianContext
      : (prev.obsidianContext !== undefined ? !!prev.obsidianContext : true),
    readAllSkills: params.readAllSkills !== undefined ? !!params.readAllSkills : !!prev.readAllSkills,
    enforceSkillRead: params.enforceSkillRead !== undefined ? !!params.enforceSkillRead : !!prev.enforceSkillRead,
  };

  if (idx >= 0) cfg.routes[idx] = route;
  else cfg.routes.push(route);

  const routesFile = saveRoutesConfig(cfg);

  const materialized = {};
  const shouldMaterialize = params.materialize !== false && wsPath && fs.existsSync(wsPath);
  if (shouldMaterialize) {
    const resolved = resolveWorkspaceRoute(wsPath, cfg);
    const poolSkills = new Set(listPoolSkills().map((s) => s.name));
    const poolPlugins = new Set(listPoolPlugins().map((p) => p.name));

    const mountSkills = resolved.skills.filter((s) => poolSkills.has(s));
    const missingPoolSkills = resolved.skills.filter((s) => !poolSkills.has(s));
    const mountPlugins = resolved.plugins.filter((p) => poolPlugins.has(p));
    const missingPoolPlugins = resolved.plugins.filter((p) => !poolPlugins.has(p));

    materialized.skillsJson = materializeWorkspaceSkills(wsPath, mountSkills);
    materialized.pluginsJson = materializeWorkspacePlugins(wsPath, mountPlugins);
    if (params.projectHooks) {
      materialized.hooksJson = materializeWorkspaceHooks(wsPath, params.projectHooks);
    }
    if (params.projectRules !== undefined) {
      materialized.workflowRules = materializeWorkspaceRules(wsPath, params.projectRules);
    }
    if (missingPoolSkills.length > 0) materialized.missingPoolSkills = missingPoolSkills;
    if (missingPoolPlugins.length > 0) materialized.missingPoolPlugins = missingPoolPlugins;

    if (params.gitExclude) {
      const toExclude = [];
      if (mountSkills.length > 0) toExclude.push('.agents/skills.json');
      if (mountPlugins.length > 0) toExclude.push('.agents/plugins.json');
      if (params.projectHooks) toExclude.push('.agents/hooks.json');
      if (params.projectRules !== undefined && materialized.workflowRules && materialized.workflowRules.status === 'written') {
        toExclude.push('.agents/rules/workflow-rules.md');
      }
      if (toExclude.length > 0) {
        materialized.gitExcluded = ensureGitLocalExclude(wsPath, toExclude);
      }
    }
  }

  return {
    status: 'ok',
    route,
    routesFile,
    materialized,
  };
}

function removeWorkspaceRoute(params = {}) {
  const cfg = loadRoutesConfig();
  const targetId = params.id ? String(params.id).trim() : null;
  const wsPath = params.workspacePath ? path.resolve(expandHome(params.workspacePath)) : null;
  const before = cfg.routes.length;

  cfg.routes = cfg.routes.filter((r) => {
    if (!r) return false;
    if (targetId && r.id === targetId) return false;
    if (!targetId && wsPath) {
      const patterns = Array.isArray(r.match) ? r.match : [r.match];
      if (patterns.some((p) => normalizePathForMatch(p) === normalizePathForMatch(wsPath))) {
        return false;
      }
    }
    return true;
  });

  const removedCount = before - cfg.routes.length;
  saveRoutesConfig(cfg);

  const cleaned = {};
  if (params.cleanMaterialized && wsPath && fs.existsSync(wsPath)) {
    cleaned.skillsJson = materializeWorkspaceSkills(wsPath, []);
    cleaned.pluginsJson = materializeWorkspacePlugins(wsPath, []);
  }

  return { status: 'ok', removedCount, cleaned };
}

function recommendWorkspaceScope(workspacePath) {
  const ws = workspacePath ? path.resolve(expandHome(workspacePath)) : process.cwd();
  const signals = new Set();
  const addSignal = (s) => {
    const clean = stripAccents(String(s || '')).toLowerCase().trim();
    if (clean.length >= 2) signals.add(clean);
  };

  for (const part of ws.replace(/\\/g, '/').split('/').slice(-3)) {
    for (const tok of part.split(/[^a-zA-Z0-9]+/)) addSignal(tok);
  }

  if (fs.existsSync(ws)) {
    try {
      const entries = fs.readdirSync(ws, { withFileTypes: true }).slice(0, 80);
      for (const ent of entries) {
        const nameLower = ent.name.toLowerCase();
        if (nameLower.endsWith('.php')) addSignal('php');
        if (nameLower.endsWith('.tsx') || nameLower.endsWith('.jsx')) { addSignal('react'); addSignal('ui'); }
        if (nameLower.endsWith('.vue') || nameLower.endsWith('.svelte')) { addSignal('frontend'); addSignal('ui'); }
        if (nameLower.endsWith('.css') || nameLower.endsWith('.scss') || nameLower.endsWith('.html')) addSignal('ui');
        if (nameLower.endsWith('.sql')) addSignal('sql');
        if (nameLower === 'tailwind.config.js' || nameLower === 'tailwind.config.ts' || nameLower === 'tailwind.config.mjs') {
          addSignal('tailwind'); addSignal('ui');
        }
        if (nameLower === 'remotion.config.ts' || nameLower === 'remotion.config.js') addSignal('remotion');
        if (nameLower === 'config.xml' || nameLower.includes('prestashop')) addSignal('prestashop');
        if (nameLower === '_rea') addSignal('rea');
      }
    } catch (e) {}

    const pkg = readJsonSafe(path.join(ws, 'package.json'));
    if (pkg && typeof pkg === 'object') {
      if (pkg.name) for (const tok of String(pkg.name).split(/[^a-zA-Z0-9]+/)) addSignal(tok);
      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const dep of Object.keys(allDeps)) {
        const d = dep.toLowerCase();
        if (d.includes('remotion')) addSignal('remotion');
        if (d.includes('react') || d.includes('next') || d.includes('vue') || d.includes('svelte') || d.includes('tailwind') || d.includes('vite')) {
          addSignal('frontend'); addSignal('ui');
        }
        if (d.includes('postgres') || d.includes('pg') || d.includes('sqlite') || d.includes('supabase') || d.includes('prisma')) {
          addSignal('sql'); addSignal('database');
        }
        if (d.includes('express') || d.includes('fastify') || d.includes('koa')) addSignal('backend');
      }
    }

    const composer = readJsonSafe(path.join(ws, 'composer.json'));
    if (composer && typeof composer === 'object') {
      addSignal('php');
      const rawComp = JSON.stringify(composer).toLowerCase();
      if (rawComp.includes('prestashop')) addSignal('prestashop');
    }
  }

  const poolSkills = listPoolSkills();
  const poolPlugins = listPoolPlugins();
  const route = resolveWorkspaceRoute(ws);
  const mountedSet = new Set(route.skills || []);
  const mountedPluginsSet = new Set(route.plugins || []);

  const recSkills = [];
  for (const s of poolSkills) {
    const sTokens = stripAccents(`${s.name} ${s.description}`).toLowerCase();
    let score = 0;
    const reasons = [];
    for (const sig of signals) {
      if (sig === 'ui' && (s.name === 'antislop' || s.name === 'antislop-ui' || s.name === 'antislop-layoutmobile')) {
        score += 3; reasons.push('ui');
      } else if (sig === 'remotion' && s.name.startsWith('remotion-')) {
        score += 4; reasons.push('remotion');
      } else if (sig === 'prestashop' && (s.name.includes('prestashop') || s.name === 'tiendareco')) {
        score += 4; reasons.push('prestashop');
      } else if ((sig === 'crm' || sig === 'erp' || sig === 'recodul') && (s.name === 'erp-propio' || s.name === 'crm-metodologia' || s.name === 'control-integral')) {
        score += 4; reasons.push(sig);
      } else if (sig.length >= 4 && sTokens.includes(sig)) {
        score += 2; reasons.push(sig);
      }
    }
    if (score >= 3) {
      recSkills.push({
        name: s.name,
        score,
        reasons: dedupeStrings(reasons).slice(0, 3),
        alreadyMounted: mountedSet.has(s.name),
      });
    }
  }
  recSkills.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  const recPlugins = [];
  for (const p of poolPlugins) {
    const pTokens = stripAccents(`${p.name} ${p.description}`).toLowerCase();
    const hit = [...signals].find((sig) => sig.length >= 3 && (p.name.toLowerCase() === sig || pTokens.includes(sig)));
    if (hit) {
      recPlugins.push({
        name: p.name,
        reason: hit,
        alreadyMounted: mountedPluginsSet.has(p.name),
      });
    }
  }

  return {
    workspacePath: ws,
    detectedSignals: [...signals].slice(0, 15),
    recommendedSkills: recSkills.slice(0, 10),
    recommendedPlugins: recPlugins.slice(0, 5),
    missingFromMount: recSkills.filter((r) => !r.alreadyMounted).map((r) => r.name),
  };
}

function auditGlobalScope() {
  const global = listGlobalDiscovery();
  const poolSkills = listPoolSkills();
  const poolPlugins = listPoolPlugins();
  const routesCfg = loadRoutesConfig();

  const totalGlobalSkillTokensEst = global.globalSkills.reduce((acc, s) => acc + (s.promptTokensEst || 0), 0);

  return {
    globalSkillCount: global.globalSkills.length,
    globalSkillTokensEst: totalGlobalSkillTokensEst,
    globalSkills: global.globalSkills.map((s) => ({
      name: s.name,
      source: s.source,
      tokensEst: s.promptTokensEst,
    })),
    globalMcps: global.globalMcps,
    globalPlugins: global.globalPlugins,
    poolSkillCount: poolSkills.length,
    poolSkills: poolSkills.map((s) => s.name),
    poolPluginCount: poolPlugins.length,
    poolPlugins: poolPlugins.map((p) => p.name),
    routeCount: routesCfg.routes.length,
    triggerCount: (routesCfg.triggers || []).length,
  };
}

function inspectWorkspace(workspacePath) {
  const ws = workspacePath ? path.resolve(expandHome(workspacePath)) : null;
  const cfg = loadRoutesConfig();
  const route = ws ? resolveWorkspaceRoute(ws, cfg) : null;
  const requiredSkillFiles = ws ? resolveRequiredSkillFiles(ws, route) : [];
  const localSkills = ws ? listSkillsInDir(path.join(ws, '.agents', 'skills')).map((s) => s.name) : [];
  const skillsJson = ws ? readJsonSafe(path.join(ws, '.agents', 'skills.json')) : null;
  const pluginsJson = ws ? readJsonSafe(path.join(ws, '.agents', 'plugins.json')) : null;
  const hooksJson = ws ? readJsonSafe(path.join(ws, '.agents', 'hooks.json')) : null;
  const workflowRulesPath = ws ? path.join(ws, '.agents', 'rules', 'workflow-rules.md') : null;
  const activeTriggers = (cfg.triggers || []).filter((t) => {
    if (!t || t.enabled === false) return false;
    if (!Array.isArray(t.match) || t.match.length === 0) return true;
    return ws ? t.match.some((p) => matchesPattern(ws, p, false)) : false;
  });

  return {
    workspacePath: ws,
    route,
    requiredSkillFiles,
    localSkills,
    hasWorkflowRules: !!(workflowRulesPath && fs.existsSync(workflowRulesPath)),
    mountedSkillsJson: skillsJson,
    mountedPluginsJson: pluginsJson,
    mountedHooksJson: hooksJson ? Object.keys(hooksJson) : [],
    activeTriggers: activeTriggers.map((t) => ({ id: t.id, keywords: t.keywords, skills: t.skills })),
    availablePoolSkills: listPoolSkills().map((s) => s.name),
    availablePoolPlugins: listPoolPlugins().map((p) => p.name),
  };
}

module.exports = {
  SKILL_POOL_HOME_REF,
  PLUGIN_POOL_HOME_REF,
  getRoutesConfigPath,
  getSkillPoolDir,
  getPluginPoolDir,
  simpleHash,
  loadHookState,
  saveHookState,
  pruneOldHookStates,
  normalizePathForMatch,
  matchesPattern,
  loadRoutesConfig,
  saveRoutesConfig,
  resolveWorkspaceRoute,
  resolveSkillFilePath,
  resolveRequiredSkillFiles,
  materializeWorkspaceSkills,
  materializeWorkspacePlugins,
  materializeWorkspaceHooks,
  materializeWorkspaceRules,
  listPoolSkills,
  listPoolPlugins,
  listGlobalDiscovery,
  moveSkillToPool,
  importSkillToPool,
  restoreSkillFromPool,
  moveMcpToPool,
  setIntentTrigger,
  removeIntentTrigger,
  matchIntentTriggers,
  configureWorkspaceRoute,
  removeWorkspaceRoute,
  recommendWorkspaceScope,
  auditGlobalScope,
  inspectWorkspace,
};
