const fs = require('fs');
const path = require('path');
const os = require('os');

/**
 * Ultra-lightweight Project Context & Memory Recall Engine for Antigravity Hooks.
 * Avoids loading the 200KB sync-engine monolith on SessionStart / PreInvocation / Stop.
 */

const STOPWORDS = new Set([
  'que', 'como', 'para', 'por', 'con', 'sin', 'sobre', 'entre', 'desde', 'hasta',
  'este', 'esta', 'estos', 'estas', 'ese', 'esa', 'esos', 'esas', 'aqui', 'alli',
  'pero', 'porque', 'cuando', 'donde', 'quien', 'cual', 'todo', 'toda', 'todos',
  'todas', 'uno', 'una', 'unos', 'unas', 'del', 'las', 'los', 'mas', 'menos',
  'muy', 'bien', 'mal', 'algo', 'nada', 'solo', 'tambien', 'ahora', 'antes',
  'despues', 'luego', 'puede', 'puedo', 'hacer', 'hace', 'hacemos', 'tengo',
  'tiene', 'tienen', 'esta', 'estan', 'esto', 'eso', 'vale', 'ok', 'si', 'no',
  'hola', 'buenas', 'gracias', 'porfa', 'favor', 'mira', 'dime', 'arregla',
  'arreglalo', 'aplica', 'cambia', 'revisa', 'pon', 'quita', 'sigue', 'dale',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'these', 'those', 'into',
  'about', 'have', 'has', 'had', 'not', 'but', 'are', 'was', 'were', 'been',
  'will', 'would', 'could', 'should', 'can', 'may', 'might', 'just', 'only',
  'some', 'any', 'all', 'more', 'most', 'very', 'also', 'then', 'than', 'when',
  'where', 'what', 'which', 'who', 'how', 'why', 'fix', 'please', 'thanks',
  'make', 'change', 'update', 'check', 'show', 'help', 'need', 'want', 'file',
  'code', 'work', 'working', 'using', 'used', 'module', 'modulo', 'cosa', 'cosas',
  'mejorar', 'mejora', 'mejorarias', 'app', 'aplicacion', 'contexto', 'problema',
  'problemas', 'instruccion', 'instrucciones', 'consuma', 'consumo', 'dato', 'datos',
  'sistema', 'proyecto', 'archivo', 'archivos', 'codigo', 'funcion', 'error', 'errores',
  'usar', 'usa', 'tener', 'tenga', 'demas', 'manera', 'correcta', 'bueno', 'buena',
  'poco', 'mucho', 'improve', 'better', 'issue', 'issues', 'context', 'problem',
  'problems', 'instruction', 'instructions', 'project', 'system', 'data', 'good',
  'nice', 'thing', 'things', 'confunda', 'siga', 'correcto', 'hacerlo', 'pueda',
]);

const OPERATIONAL_INTENT_RE = /\b(?:metete|mete|entra|entrar|conecta|conectate|conectar|ssh|credencial(?:es)?|acceso|accesos|password|contrasena|clave|claves|servidor|server|panel|backoffice|admin|deploy|despliega|despliegue|log|logs|bd|bbdd|mysql|mariadb|postgres|plesk|nginx|docker|entorno|produccion|staging|ip|puerto|url|login|token|api)\b/i;

function sanitizeFilename(name) {
  return String(name || '').replace(/[\\/:*?"<>|]/g, '-').trim();
}

function stripAccents(str) {
  return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function normalizePath(p) {
  if (!p || typeof p !== 'string') return '';
  let norm = path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
  if (process.platform === 'win32') norm = norm.toLowerCase();
  return norm;
}

function normalizeSlug(s) {
  return stripAccents(String(s || ''))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function trimWordBoundary(str, maxLen) {
  const s = String(str || '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(' ');
  const trimmed = lastSpace > Math.floor(maxLen * 0.55) ? cut.slice(0, lastSpace) : cut;
  return trimmed.replace(/[\s,;:(/-]+$/, '') + '...';
}

function isNonProjectDir(dirPath) {
  if (!dirPath) return true;
  const norm = normalizePath(dirPath);
  if (!norm || norm === '/' || /^[a-z]:$/i.test(norm)) return true;
  const home = normalizePath(os.homedir());
  const blocked = new Set([
    home,
    normalizePath(path.join(os.homedir(), 'Desktop')),
    normalizePath(path.join(os.homedir(), 'Documents')),
    normalizePath(path.join(os.homedir(), 'Downloads')),
    normalizePath(os.tmpdir()),
  ]);
  return blocked.has(norm);
}

function stemFast(tok) {
  if (!tok || tok.length < 4) return tok;
  if (tok.endsWith('aciones') && tok.length > 8) return tok.slice(0, -5);
  if (tok.endsWith('iciones') && tok.length > 8) return tok.slice(0, -5);
  if (tok.endsWith('ciones') && tok.length > 7) return tok.slice(0, -4);
  if (tok.endsWith('siones') && tok.length > 7) return tok.slice(0, -4);
  if (tok.endsWith('amientos') && tok.length > 9) return tok.slice(0, -7);
  if (tok.endsWith('imientos') && tok.length > 9) return tok.slice(0, -7);
  if (tok.endsWith('idades') && tok.length > 7) return tok.slice(0, -5);
  if (tok.endsWith('ando') || tok.endsWith('iendo')) return tok.length > 6 ? tok.slice(0, -4) : tok;
  if (tok.endsWith('ing') && tok.length > 5) return tok.slice(0, -3);
  if (tok.endsWith('ies') && tok.length > 4) return tok.slice(0, -3) + 'y';
  if (tok.endsWith('es') && tok.length > 4 && !/(?:ss|us|is)$/.test(tok)) return tok.slice(0, -2);
  if (tok.endsWith('ed') && tok.length > 4) return tok.slice(0, -2);
  if (tok.endsWith('s') && tok.length > 3 && !/(?:ss|us|is|os)$/.test(tok)) return tok.slice(0, -1);
  return tok;
}

let _cachedBridgeSettings = null;

function loadBridgeSettingsFast(forceReload = false) {
  if (_cachedBridgeSettings && !forceReload) return _cachedBridgeSettings;
  const defaults = {
    vaultPath: '',
    tokenProfile: 'balanced',
    sessionStartEnabled: true,
    autoRecall: true,
    autoCheckpoint: true,
    sessionStartMaxChars: 1000,
    recallMaxChars: 540,
    recallLimit: 2,
    memoriesLimit: 3,
  };
  const bridgePath = path.join(os.homedir(), '.gemini', 'config', 'antigravity-obsidian.json');
  try {
    if (!fs.existsSync(bridgePath)) {
      _cachedBridgeSettings = defaults;
      return defaults;
    }
    const cfg = JSON.parse(fs.readFileSync(bridgePath, 'utf8'));
    const profile = ['ultra', 'balanced', 'full'].includes(String(cfg.tokenProfile || '').toLowerCase())
      ? String(cfg.tokenProfile).toLowerCase()
      : 'balanced';
    const presets = {
      ultra: { sessionStartMaxChars: 680, recallMaxChars: 360, recallLimit: 1, memoriesLimit: 2 },
      balanced: { sessionStartMaxChars: 1000, recallMaxChars: 540, recallLimit: 2, memoriesLimit: 3 },
      full: { sessionStartMaxChars: 1400, recallMaxChars: 760, recallLimit: 2, memoriesLimit: 4 },
    };
    const p = presets[profile];
    _cachedBridgeSettings = {
      vaultPath: typeof cfg.vaultPath === 'string' ? cfg.vaultPath : '',
      tokenProfile: profile,
      sessionStartEnabled: cfg.sessionStartEnabled !== false,
      autoRecall: cfg.autoRecall !== false,
      autoCheckpoint: cfg.autoCheckpoint !== false,
      sessionStartMaxChars: (typeof cfg.sessionStartMaxChars === 'number' && cfg.sessionStartMaxChars >= 400)
        ? Math.min(cfg.sessionStartMaxChars, 1400)
        : p.sessionStartMaxChars,
      recallMaxChars: p.recallMaxChars,
      recallLimit: p.recallLimit,
      memoriesLimit: p.memoriesLimit,
    };
    return _cachedBridgeSettings;
  } catch (e) {
    return defaults;
  }
}

function resolveVaultFast(preloadedSettings = null) {
  if (process.env.OBSIDIAN_VAULT_PATH && fs.existsSync(process.env.OBSIDIAN_VAULT_PATH)) {
    return process.env.OBSIDIAN_VAULT_PATH;
  }
  const settings = preloadedSettings || loadBridgeSettingsFast();
  if (settings && settings.vaultPath && fs.existsSync(settings.vaultPath)) {
    return settings.vaultPath;
  }
  try {
    const { getActiveOrConfiguredVault } = require('./vault-detector');
    const v = getActiveOrConfiguredVault();
    if (v && v.path && fs.existsSync(v.path)) return v.path;
  } catch (e) {}
  return null;
}

function resolveWorkspaceRoot(startPath) {
  if (!startPath) return process.cwd();
  let current = path.resolve(startPath);
  try {
    if (fs.existsSync(current) && fs.statSync(current).isFile()) {
      current = path.dirname(current);
    }
  } catch (e) {}

  const homeNorm = normalizePath(os.homedir());
  let checkDir = current;
  while (checkDir) {
    const checkNorm = normalizePath(checkDir);
    // Never climb into user home (~/.agents is global, not a project root)
    if (checkNorm === homeNorm || isNonProjectDir(checkDir)) break;
    if (fs.existsSync(path.join(checkDir, '.agents')) || fs.existsSync(path.join(checkDir, '.git'))) {
      return checkDir;
    }
    const parent = path.dirname(checkDir);
    if (!parent || parent === checkDir) break;
    checkDir = parent;
  }
  return current;
}

function getProjectCandidateFiles(vaultPath, projectName) {
  const safeName = sanitizeFilename(projectName);
  return [
    path.join(vaultPath, '02_Proyectos', safeName, 'ARCHITECTURE.md'),
    path.join(vaultPath, '02_Proyectos', `[Proyecto] ${safeName}.md`),
    path.join(vaultPath, '02_Proyectos', `${safeName}.md`),
  ];
}

function extractListSectionItems(content, headingRegex) {
  if (!content) return [];
  const match = content.match(headingRegex);
  if (!match) return [];
  const out = [];
  for (const l of match[1].split(/\r?\n/)) {
    const trimmed = l.trim();
    if (!trimmed || trimmed.startsWith('<!--')) continue;
    // Match both unordered bullets (- / *) and numbered items (1. / 2.)
    if (!/^(?:[-*]|\d+\.)\s+/.test(trimmed)) continue;
    let clean = trimmed
      .replace(/^(?:[-*]|\d+\.)\s+/, '')
      .replace(/^`\[\d{4}-\d{2}-\d{2}\]`\s*/, '')
      .replace(/\*\*/g, '')
      .replace(/^PROHIBIDO:\s*PROHIBIDO:?\s*/i, 'PROHIBIDO: ')
      .replace(/:{2,}/g, ':')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean && !/^PROHIBIDO:\s*$/i.test(clean)) {
      out.push(clean);
    }
  }
  return out;
}

function listProjectAntipatternsFast(vaultPath, projectName) {
  const candidates = getProjectCandidateFiles(vaultPath, projectName);
  const seen = new Set();
  const out = [];
  const headingRe = /##\s*Anti-?Patrones y Trampas Prohibidas[^\r\n]*\r?\n([\s\S]*?)(?:\r?\n---|\r?\n##\s|$)/i;
  for (const noteFile of candidates) {
    if (!fs.existsSync(noteFile)) continue;
    try {
      const content = fs.readFileSync(noteFile, 'utf8');
      for (const item of extractListSectionItems(content, headingRe)) {
        const key = item.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push(item);
        }
      }
    } catch (e) {}
  }
  return out;
}

function listProjectRulesFast(vaultPath, projectName) {
  const candidates = getProjectCandidateFiles(vaultPath, projectName);
  const seen = new Set();
  const out = [];
  const headingRe = /##\s*(?:Reglas y Condiciones Obligatorias del Proyecto|Project Rules & Constraints)[^\r\n]*\r?\n([\s\S]*?)(?:\r?\n---|\r?\n##\s|$)/i;
  for (const noteFile of candidates) {
    if (!fs.existsSync(noteFile)) continue;
    try {
      const content = fs.readFileSync(noteFile, 'utf8');
      for (const item of extractListSectionItems(content, headingRe)) {
        const key = item.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push(item);
        }
      }
    } catch (e) {}
  }
  return out;
}

function readPackageName(wsRoot) {
  if (!wsRoot) return '';
  const pkgPath = path.join(wsRoot, 'package.json');
  if (!fs.existsSync(pkgPath)) return '';
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (pkg && typeof pkg.name === 'string' && pkg.name.trim()) {
      return pkg.name.trim().replace(/^@[^/]+\//, '');
    }
  } catch (e) {}
  return '';
}

function resolveProjectForWorkspace(vaultPath, options = {}) {
  const wsRoot = options.workspacePath ? resolveWorkspaceRoot(options.workspacePath) : null;
  let projectName = (options.project || '').trim();
  let archFile = null;
  const aliases = new Set();

  if (!projectName && wsRoot && isNonProjectDir(wsRoot)) {
    return { wsRoot, projectName: null, archFile: null, aliases: [] };
  }

  if (wsRoot) {
    const base = path.basename(wsRoot);
    if (base) aliases.add(base.toLowerCase());
    const pkgName = readPackageName(wsRoot);
    if (pkgName) aliases.add(pkgName.toLowerCase());
  }

  const projDir = vaultPath ? path.join(vaultPath, '02_Proyectos') : '';
  if (projDir && fs.existsSync(projDir)) {
    let entries = [];
    try {
      entries = fs.readdirSync(projDir, { withFileTypes: true });
    } catch (e) {}

    // 1. Exact or longest ancestor match against **Ruta local**: `...`
    if (!projectName && wsRoot) {
      const normWs = normalizePath(wsRoot);
      const normRawWs = options.workspacePath ? normalizePath(options.workspacePath) : normWs;
      let bestLen = -1;
      for (const ent of entries) {
        if (ent.name.startsWith('00') || ent.name.startsWith('.')) continue;
        const cand = ent.isDirectory() ? path.join(projDir, ent.name, 'ARCHITECTURE.md') : path.join(projDir, ent.name);
        if (!fs.existsSync(cand)) continue;
        try {
          const txt = fs.readFileSync(cand, 'utf8');
          const m = txt.match(/\*\*Ruta local\*\*:\s*`([^`]+)`/i);
          if (!m) continue;
          const normCand = normalizePath(m[1]);
          if (!normCand) continue;
          const exact = normCand === normWs || normCand === normRawWs;
          const ancestor = normWs.startsWith(normCand + '/') || normRawWs.startsWith(normCand + '/');
          if ((exact || ancestor) && normCand.length > bestLen) {
            bestLen = normCand.length;
            projectName = ent.name.replace(/\.md$/, '');
            archFile = cand;
          }
        } catch (e) {}
      }
    }

    // 2. Name / package.json alias match in 02_Proyectos/
    if (!projectName && wsRoot) {
      for (const ent of entries) {
        if (ent.name.startsWith('00') || ent.name.startsWith('.')) continue;
        const clean = ent.name.replace(/\.md$/, '');
        if (aliases.has(clean.toLowerCase())) {
          const cand = ent.isDirectory() ? path.join(projDir, ent.name, 'ARCHITECTURE.md') : path.join(projDir, ent.name);
          if (fs.existsSync(cand)) {
            projectName = clean;
            archFile = cand;
            break;
          }
        }
      }
    }

    if (!projectName && wsRoot) projectName = path.basename(wsRoot);

    if (projectName && !archFile) {
      const targetLower = projectName.toLowerCase();
      for (const ent of entries) {
        const clean = ent.name.replace(/\.md$/, '');
        if (clean.toLowerCase() === targetLower) {
          const cand = ent.isDirectory() ? path.join(projDir, ent.name, 'ARCHITECTURE.md') : path.join(projDir, ent.name);
          if (fs.existsSync(cand)) {
            projectName = clean;
            archFile = cand;
            break;
          }
        }
      }
    }
  }

  if (!projectName && wsRoot) projectName = path.basename(wsRoot);
  if (projectName) aliases.add(projectName.toLowerCase());

  // Extract additional aliases from ARCHITECTURE.md (associated skills / project title / headings)
  if (archFile && fs.existsSync(archFile)) {
    try {
      const archTxt = fs.readFileSync(archFile, 'utf8');
      const fmProj = archTxt.match(/^project:\s*["']?([^"'\r\n]+)["']?/m);
      if (fmProj && fmProj[1].trim()) aliases.add(fmProj[1].trim().toLowerCase());
      const fmAliasesInline = archTxt.match(/^aliases:\s*\[([^\]]+)\]/m);
      if (fmAliasesInline) {
        for (const a of fmAliasesInline[1].split(',')) {
          const ca = a.replace(/["']/g, '').trim().toLowerCase();
          if (ca.length >= 2) aliases.add(ca);
        }
      }
      const fmTitle = archTxt.match(/^title:\s*["']?(?:Proyecto:\s*)?([^"'\r\n]+)["']?/m);
      if (fmTitle && fmTitle[1].trim()) {
        const cleanTitle = fmTitle[1].replace(/^Arquitectura\s*[—–-]\s*/i, '').trim();
        if (cleanTitle.length >= 2 && cleanTitle.length <= 48) aliases.add(cleanTitle.toLowerCase());
      }
      const h1 = archTxt.match(/^#\s+(?:Proyecto:\s*|Arquitectura\s*[—–-]\s*)?([^\r\n]+)/m);
      if (h1 && h1[1].trim()) {
        const cleanH1 = h1[1].replace(/\s*\(.*\)\s*$/, '').trim();
        if (cleanH1.length >= 2 && cleanH1.length <= 48) aliases.add(cleanH1.toLowerCase());
      }
      const skillAssoc = archTxt.match(/\*\*Skill Asociada\*\*:\s*\[\[([^\]]+)\]\]/i);
      if (skillAssoc && skillAssoc[1].trim()) aliases.add(skillAssoc[1].trim().toLowerCase());
    } catch (e) {}
  }

  if (vaultPath && projectName) {
    const projSkillsDir = path.join(vaultPath, '02_Proyectos', sanitizeFilename(projectName), 'Skills');
    if (fs.existsSync(projSkillsDir)) {
      try {
        for (const f of fs.readdirSync(projSkillsDir)) {
          if (f.endsWith('.md')) aliases.add(f.replace(/\.md$/, '').toLowerCase());
        }
      } catch (e) {}
    }
  }

  return {
    wsRoot,
    projectName: projectName || null,
    archFile,
    aliases: [...aliases],
  };
}

function parseMemoryFileFast(fp, fileName) {
  try {
    const txt = fs.readFileSync(fp, 'utf8');
    const stat = fs.statSync(fp);
    const titleM = txt.match(/^title:\s*"([^"\r\n]+)"/m) || txt.match(/^#+\s*(.+)$/m);
    const title = titleM ? titleM[1].trim() : fileName.replace(/\.md$/, '');
    const catM = txt.match(/^category:\s*"?([^"\r\n]+)"?/m);
    const category = catM ? catM[1].trim() : 'general';
    const sumM = txt.match(/>\s*\[!(?:NOTE|ABSTRACT|INFO)\][^\r\n]*\r?\n>\s*([^\r\n]+)/i);
    let summary = sumM ? sumM[1].trim() : '';
    if (!summary) {
      summary = txt.replace(/^---[\s\S]*?---/, '').replace(/#+[^\r\n]+/g, '').replace(/\r?\n/g, ' ').trim().slice(0, 140);
    }
    const tags = [];
    const tagsM = txt.match(/^tags:\s*\r?\n((?:\s*-\s*[^\r\n]+\r?\n?)+)/m);
    if (tagsM) {
      for (const l of tagsM[1].split(/\r?\n/)) {
        const tm = l.match(/-\s*([^\r\n]+)/);
        if (tm) tags.push(tm[1].trim().toLowerCase());
      }
    }
    const projM = txt.match(/^project:\s*["']?([^"'\r\n]+)["']?/m) || txt.match(/###\s*Proyecto:\s*\[\[([^\]]+)\]\]/i);
    const project = projM ? projM[1].trim() : '';
    const takeM = txt.match(/^takeaway:\s*["']?([^"'\r\n]+)["']?/m);
    const takeaway = takeM ? takeM[1].trim().slice(0, 160) : undefined;
    const bodyClean = txt
      .replace(/^---[\s\S]*?---\r?\n/, '')
      .replace(/---[\s\S]*?\*Conexiones.*\*[\s\S]*$/, '')
      .replace(/```[a-zA-Z]*\n?/g, ' ')
      .replace(/[#*`_>~|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const links = [];
    const linkSeen = new Set();
    const linkRe = /\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
    let lm;
    while ((lm = linkRe.exec(txt)) !== null) {
      const target = lm[1].trim();
      if (!target || target.startsWith('00 ') || linkSeen.has(target.toLowerCase())) continue;
      linkSeen.add(target.toLowerCase());
      links.push(target);
    }
    const referencedPaths = [];
    const refSeen = new Set();
    const refRe = /`([a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)+\.[a-zA-Z0-9]{1,8})`/g;
    let rm;
    while ((rm = refRe.exec(txt)) !== null) {
      const cand = rm[1].trim();
      if (!cand || cand.startsWith('http') || cand.includes('..') || cand.startsWith('00_') || refSeen.has(cand)) continue;
      refSeen.add(cand);
      referencedPaths.push(cand);
      if (referencedPaths.length >= 8) break;
    }
    return {
      title,
      category,
      project: project || undefined,
      takeaway,
      summary: summary.slice(0, 180),
      tags,
      links,
      referencedPaths: referencedPaths.length > 0 ? referencedPaths : undefined,
      bodyExcerpt: bodyClean.slice(0, 1200),
      relPath: `00_Agente/Memorias/${fileName}`,
      updated: stat.mtime.toISOString().split('T')[0],
    };
  } catch (e) {
    return null;
  }
}

function extractSkillBodyExcerptFast(rawTxt, maxLen = 900) {
  const withoutFm = String(rawTxt || '')
    .replace(/^---[\s\S]*?---\r?\n?/, '')
    .replace(/---[\s\S]*?\*(?:Conexiones|Graph)[\s\S]*$/i, '')
    .replace(/^>\s*\[!INFO\][^\r\n]*(?:\r?\n>[^\r\n]*)*/gim, '');
  const cleanText = (s) => String(s || '')
    .replace(/```[a-zA-Z]*\n?/g, ' ')
    .replace(/[#*`_>~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Prioritize credentials / SSH / access section so hosts, IPs, URLs & auth keywords stay indexed
  const credMatch = withoutFm.match(/(^##+\s*[^\r\n]*(?:credencial|acceso|ssh|servidor|conexi[oó]n|entorno|auth|backoffice)[^\r\n]*\r?\n[\s\S]*?)(?=\r?\n##\s|\r?\n---|$)/im);
  const intro = cleanText(withoutFm).slice(0, 420);
  if (credMatch) {
    const credClean = cleanText(credMatch[1]).slice(0, 520);
    if (credClean && !intro.toLowerCase().includes(credClean.slice(0, 40).toLowerCase())) {
      return `${credClean} ${intro}`.trim().slice(0, maxLen);
    }
  }
  return cleanText(withoutFm).slice(0, maxLen);
}

function parseSkillFileFast(fp, fileName) {
  try {
    const txt = fs.readFileSync(fp, 'utf8');
    const stat = fs.statSync(fp);
    const nameMatch = txt.match(/^title:\s*"Skill:\s*([^"\r\n]+)"/m)
      || txt.match(/^#+\s*Skill:\s*\[\[([^\]]+)\]\]/m)
      || txt.match(/^#+\s*Skill:\s*([^\r\n(]+)/m)
      || txt.match(/^skill:\s*["']?([^"'\r\n]+)["']?/m);
    const name = nameMatch ? nameMatch[1].trim() : fileName.replace(/\.md$/, '').replace(/^\[Proyecto\]\s*/, '');
    const scopeMatch = txt.match(/^scope:\s*["']?(\w+)["']?/m);
    const scope = scopeMatch ? scopeMatch[1].trim() : 'global';
    const projMatch = txt.match(/^project:\s*["']?([^"'\r\n]+)["']?/m)
      || txt.match(/>\s*-\s*\*\*Proyecto\*\*:\s*`?([^`\r\n]+)`?/i);
    const project = projMatch ? projMatch[1].trim() : '';
    const descMatch = txt.match(/>\s*-\s*\*\*Descripci[oó]n\*\*:\s*([^\r\n]+)/i);
    let description = descMatch ? descMatch[1].trim() : '';
    if (!description || /^[>|][+-]?$/.test(description) || /^sin descripci[oó]n$/i.test(description)) {
      description = extractSkillBodyExcerptFast(txt, 180);
    }
    const bodyExcerpt = extractSkillBodyExcerptFast(txt, 900);
    return {
      name,
      scope,
      project: project || undefined,
      description: description.slice(0, 180),
      bodyExcerpt,
      relPath: `01_Skills/${fileName}`,
      updated: stat.mtime.toISOString().split('T')[0],
    };
  } catch (e) {
    return null;
  }
}

function deduplicateSkillsListFast(skillsList) {
  if (!Array.isArray(skillsList) || skillsList.length === 0) return [];
  const byName = new Map();
  for (const s of skillsList) {
    if (!s || !s.name) continue;
    const key = String(s.name).toLowerCase().trim();
    const isCanonical = String(s.relPath || '').startsWith('01_Skills/');
    const existing = byName.get(key);
    if (!existing) {
      byName.set(key, { ...s });
      continue;
    }
    const existingCanonical = String(existing.relPath || '').startsWith('01_Skills/');
    if (isCanonical && !existingCanonical) {
      byName.set(key, {
        ...s,
        project: s.project || existing.project,
        bodyExcerpt: s.bodyExcerpt || existing.bodyExcerpt,
      });
    } else {
      if (!existing.project && s.project) existing.project = s.project;
      if (!existing.bodyExcerpt && s.bodyExcerpt) existing.bodyExcerpt = s.bodyExcerpt;
      if ((!existing.description || /^[>|][+-]?$/.test(existing.description)) && s.description && !/^[>|][+-]?$/.test(s.description)) {
        existing.description = s.description;
      }
    }
  }
  return [...byName.values()];
}

function loadContextManifestFast(vaultPath, options = {}) {
  if (!vaultPath) return null;
  const manifestPath = path.join(vaultPath, 'context-manifest.json');
  let manifest = null;
  let manifestMtime = 0;
  if (fs.existsSync(manifestPath)) {
    try {
      manifestMtime = fs.statSync(manifestPath).mtimeMs;
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (e) {
      manifest = null;
    }
  }

  const freshnessSkipMs = typeof options.freshnessSkipMs === 'number' ? options.freshnessSkipMs : 0;
  if (manifest && freshnessSkipMs > 0 && manifestMtime > 0 && (Date.now() - manifestMtime) < freshnessSkipMs) {
    return manifest;
  }

  // Freshness overlay: pick up manual/newer Obsidian notes in 00_Agente/Memorias/ (<2ms)
  const memDir = path.join(vaultPath, '00_Agente', 'Memorias');
  if (fs.existsSync(memDir)) {
    try {
      const baseMems = (manifest && Array.isArray(manifest.memories)) ? [...manifest.memories] : [];
      const byRel = new Map(baseMems.map((m) => [m.relPath, m]));
      const diskFiles = fs.readdirSync(memDir).filter((f) => f.endsWith('.md') && !f.startsWith('00'));
      const diskRels = new Set();
      let changed = false;

      for (const f of diskFiles) {
        const rel = `00_Agente/Memorias/${f}`;
        diskRels.add(rel);
        const fp = path.join(memDir, f);
        let mtime = 0;
        try { mtime = fs.statSync(fp).mtimeMs; } catch (e) { continue; }
        if (!byRel.has(rel) || mtime > manifestMtime + 500) {
          const parsed = parseMemoryFileFast(fp, f);
          if (parsed) {
            byRel.set(rel, parsed);
            changed = true;
          }
        }
      }

      // Drop deleted notes from in-memory view
      for (const rel of [...byRel.keys()]) {
        if (!diskRels.has(rel)) {
          byRel.delete(rel);
          changed = true;
        }
      }

      if (!manifest) {
        manifest = { memories: [...byRel.values()], skills: [], blueprints: [], projects: [], sessions: [] };
      } else if (changed) {
        manifest = { ...manifest, memories: [...byRel.values()] };
      }
    } catch (e) {}
  }

  // Freshness overlay for 01_Skills/ (<2ms stat check) + deduplication
  const skillsDir = path.join(vaultPath, '01_Skills');
  if (fs.existsSync(skillsDir)) {
    try {
      const baseSkills = (manifest && Array.isArray(manifest.skills)) ? deduplicateSkillsListFast(manifest.skills) : [];
      const byRel = new Map(baseSkills.map((s) => [s.relPath, s]));
      const diskFiles = fs.readdirSync(skillsDir).filter((f) => f.endsWith('.md') && !f.startsWith('00'));
      const diskRels = new Set();
      let changed = manifest && Array.isArray(manifest.skills) && baseSkills.length !== manifest.skills.length;

      for (const f of diskFiles) {
        const rel = `01_Skills/${f}`;
        diskRels.add(rel);
        const fp = path.join(skillsDir, f);
        let mtime = 0;
        try { mtime = fs.statSync(fp).mtimeMs; } catch (e) { continue; }
        const cur = byRel.get(rel);
        if (!cur || mtime > manifestMtime + 500) {
          const parsed = parseSkillFileFast(fp, f);
          if (parsed) {
            if (cur && cur.project && !parsed.project) parsed.project = cur.project;
            byRel.set(rel, parsed);
            changed = true;
          }
        }
      }

      for (const rel of [...byRel.keys()]) {
        if (rel.startsWith('01_Skills/') && !diskRels.has(rel)) {
          byRel.delete(rel);
          changed = true;
        }
      }

      const finalSkills = deduplicateSkillsListFast([...byRel.values()]);
      if (!manifest) {
        manifest = { memories: [], skills: finalSkills, blueprints: [], projects: [], sessions: [] };
      } else if (changed) {
        manifest = { ...manifest, skills: finalSkills };
      }
    } catch (e) {}
  }

  return manifest;
}

function matchesAnyAlias(candidate, aliasSet, aliasSlugs) {
  if (!candidate) return false;
  const low = String(candidate).toLowerCase().trim();
  if (!low) return false;
  if (aliasSet.has(low)) return true;
  const slug = normalizeSlug(low);
  return slug.length >= 2 && aliasSlugs.has(slug);
}

function listProjectMemoriesFast(vaultPath, projectName, aliases = [], limit = 4) {
  if (!vaultPath || !projectName) return { total: 0, items: [] };
  const rawAliases = [projectName.toLowerCase(), ...(aliases || []).map((a) => String(a).toLowerCase())];
  const aliasSet = new Set(rawAliases);
  const aliasSlugs = new Set(rawAliases.map(normalizeSlug).filter((s) => s.length >= 2));
  const manifest = loadContextManifestFast(vaultPath);
  const matches = [];

  if (manifest && Array.isArray(manifest.memories)) {
    for (const m of manifest.memories) {
      if (!m || !m.title) continue;
      const mProj = (m.project || '').toLowerCase().trim();
      const mTags = Array.isArray(m.tags) ? m.tags.map((t) => String(t).toLowerCase()) : [];
      const hit = matchesAnyAlias(mProj, aliasSet, aliasSlugs)
        || mTags.some((t) => matchesAnyAlias(t, aliasSet, aliasSlugs));
      if (hit) {
        matches.push({
          title: m.title,
          summary: (m.summary || '').replace(/\s+/g, ' ').trim(),
          relPath: m.relPath || '',
          updated: m.updated || '',
        });
      }
    }
  } else {
    const memDir = path.join(vaultPath, '00_Agente', 'Memorias');
    if (fs.existsSync(memDir)) {
      try {
        for (const f of fs.readdirSync(memDir)) {
          if (!f.endsWith('.md') || f.startsWith('00')) continue;
          const fp = path.join(memDir, f);
          const txt = fs.readFileSync(fp, 'utf8');
          const projM = txt.match(/^project:\s*["']?([^"'\r\n]+)["']?/m) || txt.match(/###\s*Proyecto:\s*\[\[([^\]]+)\]\]/i);
          const mProj = projM ? projM[1].trim().toLowerCase() : '';
          if (!matchesAnyAlias(mProj, aliasSet, aliasSlugs)) continue;
          const titleM = txt.match(/^title:\s*"([^"\r\n]+)"/m);
          const sumM = txt.match(/>\s*\[!(?:NOTE|ABSTRACT|INFO)\][^\r\n]*\r?\n>\s*([^\r\n]+)/i);
          const stat = fs.statSync(fp);
          matches.push({
            title: titleM ? titleM[1].trim() : f.replace(/\.md$/, ''),
            summary: sumM ? sumM[1].trim() : '',
            relPath: `00_Agente/Memorias/${f}`,
            updated: stat.mtime.toISOString().split('T')[0],
          });
        }
      } catch (e) {}
    }
  }

  matches.sort((a, b) => String(b.updated).localeCompare(String(a.updated)) || a.title.localeCompare(b.title));
  return {
    total: matches.length,
    items: matches.slice(0, limit),
  };
}

function tokenizeQueryFast(text) {
  const clean = stripAccents(String(text || '')).toLowerCase();
  const raw = clean.split(/[^a-z0-9_.-]+/).filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const tok of raw) {
    const t = tok.replace(/^[._-]+|[._-]+$/g, '');
    if (t.length < 3) continue;
    if (/^\d+$/.test(t)) continue;
    if (STOPWORDS.has(t)) continue;
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

function matchesWholeEntityFast(queryNorm, entityRaw) {
  const norm = stripAccents(String(entityRaw || '')).toLowerCase().trim();
  if (!norm || norm.length < 3 || STOPWORDS.has(norm)) return false;
  const escaped = norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[-_]+/g, '[-_\\s]+');
  const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`);
  return re.test(queryNorm);
}

function recallMemoriesFast(vaultPath, queryText, options = {}) {
  const qTokens = tokenizeQueryFast(queryText);
  if (qTokens.length === 0) return [];

  const manifest = loadContextManifestFast(vaultPath, { freshnessSkipMs: options.freshnessSkipMs || 0 });
  const memList = (manifest && Array.isArray(manifest.memories)) ? manifest.memories : [];
  const skillList = (manifest && Array.isArray(manifest.skills) && options.includeSkills !== false)
    ? deduplicateSkillsListFast(manifest.skills)
    : [];
  const bpList = (manifest && Array.isArray(manifest.blueprints) && options.includeBlueprints !== false)
    ? manifest.blueprints
    : [];
  if (!manifest || (memList.length + skillList.length + bpList.length) === 0) {
    return [];
  }

  const limit = Math.min(Math.max(Number(options.limit) || 2, 1), 4);
  const excludeSet = new Set((options.excludeTitles || []).map((t) => String(t).toLowerCase()));
  const rawAliases = [
    ...(options.project ? [String(options.project).toLowerCase()] : []),
    ...((options.aliases || []).map((a) => String(a).toLowerCase())),
  ];
  const aliasSet = new Set(rawAliases);
  const aliasSlugs = new Set(rawAliases.map(normalizeSlug).filter((s) => s.length >= 2));

  const queryNorm = stripAccents(String(queryText || '')).toLowerCase();
  const hasOperationalIntent = OPERATIONAL_INTENT_RE.test(queryNorm);

  // Detect projects/environments explicitly named in the user prompt (even 3-4 chars like beta/crm/mdm/erp/vnc)
  const explicitProjects = new Set();
  const explicitProjectSlugs = new Set();
  const projectCandidates = new Set([
    ...((Array.isArray(manifest.projects) ? manifest.projects : []).map((p) => String(p || '').trim())),
    ...skillList.map((s) => String(s.project || '').trim()),
    ...skillList.map((s) => String(s.name || '').trim()),
  ]);
  for (const cand of projectCandidates) {
    if (!cand) continue;
    if (matchesWholeEntityFast(queryNorm, cand)) {
      const low = cand.toLowerCase();
      explicitProjects.add(low);
      const sl = normalizeSlug(low);
      if (sl.length >= 3) explicitProjectSlugs.add(sl);
    }
  }

  const skillDocs = skillList.map((s) => {
    const cleanDesc = (s.description && !/^[>|][+-]?$/.test(s.description)) ? s.description : '';
    const sTags = [String(s.name || '').toLowerCase()];
    if (s.project) sTags.push(String(s.project).toLowerCase());
    return {
      _kind: 'skill',
      skillName: s.name,
      scope: s.scope || 'global',
      title: s.name,
      project: s.project || '',
      summary: cleanDesc,
      takeaway: '',
      tags: sTags,
      links: [],
      bodyExcerpt: s.bodyExcerpt || cleanDesc,
      relPath: s.relPath || '',
      updated: s.updated || '',
    };
  });

  const corpus = [
    ...skillDocs,
    ...memList.map((m) => ({ ...m, _kind: 'memory' })),
    ...bpList.map((b) => ({ ...b, _kind: 'blueprint' })),
  ];
  const docs = corpus.filter((m) => {
    if (!m || !m.title) return false;
    const tLow = String(m.title).toLowerCase();
    if (excludeSet.has(tLow)) return false;
    if (m._kind === 'skill' && excludeSet.has(`skill:${tLow}`)) return false;
    return true;
  });
  if (docs.length === 0) return [];

  // Build normalized searchable fields & stemmed query matchers
  const queryMatchers = qTokens.map((tok) => {
    const stem = stemFast(tok);
    const escTok = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escStem = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = stem.length >= 4
      ? new RegExp(`(?:^|[^a-z0-9])(?:${escTok}|${escStem}[a-z0-9]{0,5})(?:$|[^a-z0-9])`)
      : new RegExp(`(?:^|[^a-z0-9])${escTok}(?:$|[^a-z0-9])`);
    return { tok, stem, re };
  });

  const prepared = docs.map((m) => {
    const titleNorm = stripAccents(m.title || '').toLowerCase();
    const summaryNorm = stripAccents(m.summary || '').toLowerCase();
    const tagsNorm = stripAccents((m.tags || []).join(' ')).toLowerCase();
    const bodyNorm = stripAccents(m.bodyExcerpt || '').toLowerCase();
    const combined = `${titleNorm} ${summaryNorm} ${tagsNorm} ${bodyNorm}`;
    return { m, titleNorm, summaryNorm, tagsNorm, bodyNorm, combined };
  });

  const df = new Map();
  for (const qm of queryMatchers) {
    let count = 0;
    for (const d of prepared) {
      if (qm.re.test(d.combined)) count++;
    }
    df.set(qm.tok, count);
  }

  const N = prepared.length;
  const scored = [];
  for (const d of prepared) {
    let score = 0;
    let matchedTerms = 0;
    let titleOrTagHits = 0;
    let firstMatchedStem = '';
    let maxMatchedTokLen = 0;
    let minMatchedDf = Infinity;

    for (const qm of queryMatchers) {
      const docFreq = df.get(qm.tok) || 0;
      if (docFreq === 0) continue;
      const inTitle = qm.re.test(d.titleNorm);
      const inTags = qm.re.test(d.tagsNorm);
      const inSummary = qm.re.test(d.summaryNorm);
      const inBody = qm.re.test(d.bodyNorm);
      if (!inTitle && !inTags && !inSummary && !inBody) continue;

      matchedTerms++;
      if (!firstMatchedStem) firstMatchedStem = qm.stem;
      if (qm.tok.length > maxMatchedTokLen) maxMatchedTokLen = qm.tok.length;
      if (docFreq < minMatchedDf) minMatchedDf = docFreq;
      const idf = Math.log((N + 1) / (docFreq + 0.5)) + 1.0;
      let tfWeight = 0;
      if (inTitle) { tfWeight += 3.0; titleOrTagHits++; }
      if (inTags) { tfWeight += 2.2; titleOrTagHits++; }
      if (inSummary) tfWeight += 1.6;
      if (inBody) tfWeight += 0.9;
      score += idf * tfWeight;
    }

    const isSkill = d.m._kind === 'skill';
    const skillNameLower = isSkill ? String(d.m.skillName || d.m.title || '').toLowerCase().trim() : '';
    // Never self-recall the plugin's own meta-skill unless user explicitly invokes /obsidian or admin/MCP config
    if (isSkill && skillNameLower === 'antigravity-obsidian' && !/(?:\/obsidian\b|\bobsidian_admin\b|\bobsidian_vault\b|\bmcp_config\b)/i.test(queryText)) {
      continue;
    }
    const isExactSkillName = isSkill && matchesWholeEntityFast(queryNorm, d.m.skillName || d.m.title);
    const mProj = (d.m.project || '').toLowerCase().trim();
    const isSameProject = aliasSet.size > 0 && matchesAnyAlias(mProj, aliasSet, aliasSlugs);
    const isExplicitNamedProject = explicitProjects.size > 0 && (
      matchesAnyAlias(mProj, explicitProjects, explicitProjectSlugs)
      || (isSkill && matchesAnyAlias(d.m.skillName || d.m.title, explicitProjects, explicitProjectSlugs))
    );

    if (isExactSkillName) {
      score += 9.5;
      if (hasOperationalIntent || d.m.scope === 'project') score += 3.5;
      if (matchedTerms === 0) matchedTerms = 1;
      titleOrTagHits++;
    } else if (isSkill && isExplicitNamedProject && hasOperationalIntent && matchedTerms > 0) {
      score += 4.5;
    }

    if (matchedTerms === 0) continue;

    // Require strong relevance: exact vault skill name OR >=2 distinct query terms OR 1 rare, specific title/tag hit
    const strongExactSkill = isExactSkillName;
    const strongNamedProjectSkill = isSkill && isExplicitNamedProject && hasOperationalIntent && score >= 5.5;
    const strongSingle = matchedTerms === 1 && titleOrTagHits > 0 && maxMatchedTokLen >= 5 && minMatchedDf <= 2 && score >= 6.0;
    const strongMulti = matchedTerms >= 2 && score >= 4.5;
    if (!strongExactSkill && !strongNamedProjectSkill && !strongSingle && !strongMulti) continue;

    if (isSameProject) {
      score *= 1.6;
    } else if (isExplicitNamedProject) {
      score *= (isSkill && hasOperationalIntent) ? 1.45 : 1.15;
    }

    if (d.m.updated) {
      const ms = Date.parse(d.m.updated);
      if (!Number.isNaN(ms)) {
        const ageDays = (Date.now() - ms) / (24 * 60 * 60 * 1000);
        if (ageDays <= 7) score *= 1.1;
        else if (ageDays > 180) score *= 0.85;
      }
    }
    // Verify referencedPaths against live workspace (penalize stale memories, keep verified file pointers)
    const wsCheckRoot = options.wsRoot || (options.workspacePath ? resolveWorkspaceRoot(options.workspacePath) : null);
    let verifiedFiles = [];
    if (wsCheckRoot && isSameProject && Array.isArray(d.m.referencedPaths) && d.m.referencedPaths.length > 0) {
      verifiedFiles = d.m.referencedPaths.filter((rel) => fs.existsSync(path.join(wsCheckRoot, rel))).slice(0, 3);
      if (verifiedFiles.length === 0) score *= 0.5;
    }
    // Strict cross-project isolation: never leak another project's notes/skills via generic words
    // (e.g. "memoria", "vault", "api"); require explicit project or exact skill name in prompt.
    if (aliasSet.size > 0 && mProj && !isSameProject && !isExplicitNamedProject && !isExactSkillName) continue;

    // Extract focused context snippet around matched term in bodyExcerpt
    let snippet = '';
    const rawBody = String(d.m.bodyExcerpt || '').replace(/\s+/g, ' ').trim();
    if (rawBody && firstMatchedStem) {
      const idxPos = d.bodyNorm.indexOf(firstMatchedStem);
      if (idxPos !== -1) {
        const start = Math.max(0, idxPos - 45);
        const end = Math.min(rawBody.length, idxPos + 115);
        snippet = (start > 0 ? '...' : '') + rawBody.slice(start, end).trim() + (end < rawBody.length ? '...' : '');
      }
    }

    const hasCredsSignal = isSkill && /\b(?:credencial|ssh|password|contrasena|acceso|backoffice|serv\d+|usuario\s+ssh|ip\s*:)\b/i.test(d.combined);
    scored.push({
      kind: d.m._kind || 'memory',
      skillName: isSkill ? (d.m.skillName || d.m.title) : undefined,
      suggestedSection: (isSkill && hasOperationalIntent && hasCredsSignal) ? 'Credenciales' : undefined,
      _exactSkill: isExactSkillName,
      title: d.m.title,
      project: d.m.project || '',
      takeaway: d.m.takeaway || '',
      summary: (d.m.summary || '').replace(/\s+/g, ' ').trim(),
      snippet,
      relPath: d.m.relPath || '',
      files: verifiedFiles.length > 0 ? verifiedFiles : undefined,
      links: Array.isArray(d.m.links) ? d.m.links : [],
      score: Math.round(score * 100) / 100,
    });
  }

  // 1-hop [[wikilink]] graph expansion when we have a strong seed and spare slots
  scored.sort((a, b) => b.score - a.score);
  // If top hit is an exact skill-name match (e.g. "beta"), prune weak non-exact secondary noise (<55% score)
  if (scored.length > 1 && scored[0].kind === 'skill' && scored[0]._exactSkill) {
    const topScore = scored[0].score;
    const pruned = [scored[0]];
    for (let i = 1; i < scored.length; i++) {
      if (scored[i]._exactSkill || scored[i].score >= topScore * 0.55) {
        pruned.push(scored[i]);
      }
    }
    scored.length = 0;
    scored.push(...pruned);
  }
  if (scored.length > 0 && scored.length < limit) {
    const scoredTitles = new Set(scored.map((s) => s.title.toLowerCase()));
    const byTitle = new Map();
    const backlinks = new Map();
    for (const d of prepared) {
      if (d.m._kind === 'skill') continue;
      const k = d.m.title.toLowerCase().trim();
      byTitle.set(k, d.m);
      for (const lnk of d.m.links || []) {
        const tk = String(lnk || '').toLowerCase().trim();
        if (!tk || tk === k) continue;
        if (!backlinks.has(tk)) backlinks.set(tk, new Set());
        backlinks.get(tk).add(k);
      }
    }

    const seed = scored.find((s) => s.kind !== 'skill');
    if (seed) {
      const seedKey = seed.title.toLowerCase().trim();
      const neighborKeys = new Set([
        ...(seed.links || []).map((l) => String(l || '').toLowerCase().trim()),
        ...(backlinks.get(seedKey) || []),
      ]);
      for (const nk of neighborKeys) {
        if (scored.length >= limit) break;
        const nb = byTitle.get(nk);
        if (!nb || scoredTitles.has(nb.title.toLowerCase())) continue;
        const nbProj = (nb.project || '').toLowerCase().trim();
        if (aliasSet.size > 0 && nbProj && !matchesAnyAlias(nbProj, aliasSet, aliasSlugs) && !matchesAnyAlias(nbProj, explicitProjects, explicitProjectSlugs)) continue;
        scoredTitles.add(nb.title.toLowerCase());
        scored.push({
          kind: nb._kind || 'memory',
          title: nb.title,
          project: nb.project || '',
          takeaway: nb.takeaway || '',
          summary: (nb.summary || '').replace(/\s+/g, ' ').trim(),
          relPath: nb.relPath || '',
          viaGraph: seed.title,
          score: Math.round(seed.score * 0.45 * 100) / 100,
        });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ links, _exactSkill, ...rest }) => rest);
}

function cleanLegacySessionHeading(rawHeading, hasFilesSuffix = false) {
  let s = String(rawHeading || '').replace(/\s+/g, ' ').trim();
  // Strip broken unclosed parenthetical file tails left by older stop-checkpoint versions
  s = s.replace(/\s*\([^)]*$/, '').trim();
  if (hasFilesSuffix) {
    // Avoid duplicating file lists when legacy heading already ends with (a.js, b.js)
    s = s.replace(/\s*\([^()]*\.[a-z0-9]{1,6}(?:,\s*[^()]*)*\)\s*$/i, '').trim();
  }
  return trimWordBoundary(s, 110);
}

function findLatestSessionLine(vaultPath, projectName, aliases = []) {
  const sesDir = path.join(vaultPath, '03_Sesiones');
  if (!fs.existsSync(sesDir)) return null;
  try {
    const rawAliases = [projectName.toLowerCase(), ...(aliases || []).map((a) => String(a).toLowerCase())];
    const aliasSet = new Set(rawAliases);
    const aliasSlugs = new Set(rawAliases.map(normalizeSlug).filter((s) => s.length >= 2));

    const sesFiles = fs.readdirSync(sesDir)
      .filter((f) => f.endsWith('.md') && !f.startsWith('00'))
      .map((f) => {
        const fp = path.join(sesDir, f);
        const fLow = f.toLowerCase();
        const fSlug = normalizeSlug(f.replace(/^\d{4}-\d{2}-\d{2}\s*-\s*/, '').replace(/\.md$/, ''));
        const nameMatch = [...aliasSet].some((a) => a.length >= 2 && fLow.includes(a))
          || (fSlug.length >= 2 && aliasSlugs.has(fSlug));
        return { f, fp, mtime: fs.statSync(fp).mtimeMs, nameMatch };
      })
      .sort((a, b) => (b.nameMatch - a.nameMatch) || (b.mtime - a.mtime));

    for (const sf of sesFiles) {
      const c = fs.readFileSync(sf.fp, 'utf8');
      const mP = c.match(/^project:\s*["']?([^"'\r\n]+)["']?/m);
      const projVal = mP ? mP[1].trim().toLowerCase() : '';
      const matchesProj = matchesAnyAlias(projVal, aliasSet, aliasSlugs) || sf.nameMatch;
      if (!matchesProj) continue;

      // Pick the LAST milestone in the daily log + its edited files bullet if present
      const mRe = /##\s*\d{2}:\d{2}\s*[—–-]\s*([^\r\n]+)(?:\r?\n-\s*Archivos editados:\s*([^\r\n]+))?/g;
      let lastHit = null;
      let lastFiles = '';
      let m;
      while ((m = mRe.exec(c)) !== null) {
        lastHit = m[1].trim();
        lastFiles = m[2] ? m[2].replace(/`/g, '').trim() : '';
      }
      if (!lastHit) {
        const sumM = c.match(/^summary:\s*["']?([^"'\r\n]+)["']?/m);
        if (sumM) lastHit = sumM[1].trim();
      }
      if (lastHit) {
        const cleanHit = cleanLegacySessionHeading(lastHit, !!lastFiles);
        const filesSuffix = lastFiles
          ? ` [${lastFiles.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 4).join(', ')}]`
          : '';
        return `Ultima sesion (${sf.f.slice(0, 10)}): ${cleanHit}${filesSuffix}`;
      }
      break;
    }
  } catch (e) {}
  return null;
}

function normalizeRuleTextFast(str) {
  return String(str || '')
    .trim()
    .replace(/^(?:[-*]|\d+\.)\s+/, '')
    .replace(/^`\[\d{4}-\d{2}-\d{2}\]`\s*/, '')
    .replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/^PROHIBIDO:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function loadMaterializedWorkspaceRulesSet(wsRoot) {
  const set = new Set();
  if (!wsRoot) return set;
  for (const name of ['project-rules.md', 'workflow-rules.md']) {
    const fp = path.join(wsRoot, '.agents', 'rules', name);
    if (!fs.existsSync(fp)) continue;
    try {
      const raw = fs.readFileSync(fp, 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!/^(?:[-*]|\d+\.)\s+/.test(trimmed)) continue;
        const norm = normalizeRuleTextFast(trimmed);
        if (norm) set.add(norm);
      }
    } catch (e) {}
  }
  return set;
}

function readCompactCoreMemoryFast(vaultPath, maxChars = 220) {
  if (!vaultPath) return '';
  const memFile = path.join(vaultPath, '00_Agente', 'MEMORY.md');
  if (!fs.existsSync(memFile)) return '';
  try {
    const raw = fs.readFileSync(memFile, 'utf8').replace(/^---[\s\S]*?---\r?\n?/, '');
    const items = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || /^#+/.test(trimmed)) continue;
      if (/^-\s*\*\*(?:Agent Platform|Plataforma|Architecture|Arquitectura|Rule|Regla Operativa):\*\*/i.test(trimmed)) continue;
      const clean = trimmed.replace(/^[-*]\s+/, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
      if (clean) items.push(clean);
    }
    if (items.length === 0) return '';
    return trimWordBoundary(items.join(' | '), maxChars);
  } catch (e) {
    return '';
  }
}

function readProjectCodeMapFast(archFile, maxChars = 240) {
  if (!archFile || !fs.existsSync(archFile)) return '';
  try {
    const raw = fs.readFileSync(archFile, 'utf8');
    const secM = raw.match(/##\s*Mapa del C[oó]digo[^\r\n]*\r?\n([\s\S]*?)(?=\r?\n##\s|\r?\n---|$)/i);
    if (!secM || !secM[1]) return '';
    const parts = [];
    for (const line of secM[1].split(/\r?\n/)) {
      const clean = line.replace(/^-\s*/, '').replace(/\*\*([^*]+)\*\*:\s*/g, '$1: ').replace(/`/g, '').trim();
      if (clean) parts.push(clean);
    }
    if (parts.length === 0) return '';
    return trimWordBoundary(parts.join(' | '), maxChars);
  } catch (e) {
    return '';
  }
}

function recallHotspotsFast(vaultPath, queryText, options = {}) {
  const archFile = options.archFile || (vaultPath && options.project
    ? path.join(vaultPath, '02_Proyectos', sanitizeFilename(options.project), 'ARCHITECTURE.md')
    : null);
  if (!archFile || !fs.existsSync(archFile)) return [];
  const qTokens = tokenizeQueryFast(queryText);
  if (qTokens.length === 0) return [];

  const qStems = qTokens.map((t) => stemFast(t));
  const excludeSet = new Set((options.excludeKeys || []).map((k) => String(k).toLowerCase()));
  const wsRoot = options.wsRoot || null;
  const limit = Math.min(Math.max(Number(options.limit) || 2, 1), 3);

  try {
    const raw = fs.readFileSync(archFile, 'utf8');
    const secM = raw.match(/##\s*Hotspots Activos[^\r\n]*\r?\n([\s\S]*?)(?=\r?\n##\s|\r?\n---|$)/i);
    if (!secM || !secM[1]) return [];

    const scored = [];
    for (const line of secM[1].split(/\r?\n/)) {
      const lm = line.match(/^-\s*\*\*([^*]+)\*\*:\s*(.+)$/);
      if (!lm) continue;
      const topic = lm[1].trim();
      const dedupeKey = `map:${topic.toLowerCase()}`;
      if (excludeSet.has(dedupeKey)) continue;

      const rawFiles = lm[2].split(',').map((s) => s.replace(/`/g, '').trim()).filter(Boolean);
      const validFiles = wsRoot
        ? rawFiles.filter((rel) => {
            if (rel.includes('/')) return fs.existsSync(path.join(wsRoot, rel));
            return true;
          })
        : rawFiles;
      if (validFiles.length === 0) continue;

      const normTopic = stripAccents(topic).toLowerCase();
      const normFiles = stripAccents(validFiles.join(' ')).toLowerCase();
      let hits = 0;
      let score = 0;
      for (let i = 0; i < qTokens.length; i++) {
        const tok = qTokens[i];
        const stem = qStems[i];
        if (normTopic.includes(tok) || (stem.length >= 4 && normTopic.includes(stem))) {
          hits++;
          score += 3;
        } else if (normFiles.includes(tok) || (stem.length >= 4 && normFiles.includes(stem))) {
          hits++;
          score += 2;
        }
      }
      if (hits === 0) continue;
      if (hits >= 2 || (hits === 1 && score >= 3 && qTokens.some((t) => t.length >= 5 && normTopic.includes(t)))) {
        scored.push({ topic, files: validFiles.slice(0, 4), dedupeKey, score });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit);
  } catch (e) {
    return [];
  }
}

function getProjectContextSnapshotFast(vaultPath, options = {}) {
  const maxChars = typeof options.maxChars === 'number' && options.maxChars > 0 ? options.maxChars : 1400;
  const resolved = resolveProjectForWorkspace(vaultPath, options);
  const { wsRoot, projectName, archFile, aliases } = resolved;

  if (!projectName) return { project: null, aliases: [], hasProjectData: false, text: '' };

  const header = `[Obsidian Context: ${projectName}]`;
  // Priority-ordered optional lines: non-derivable knowledge (antipatterns, unsynced rules,
  // last session, memories, core memory) always beats static deducible stack info.
  const prioritized = [];
  let hasProjectData = false;
  const localRulesSet = options.dedupeWorkspaceRules === false
    ? new Set()
    : loadMaterializedWorkspaceRulesSet(wsRoot);

  // 1. Active Antipatterns not already materialized in .agents/rules/project-rules.md
  const allAntipatterns = listProjectAntipatternsFast(vaultPath, projectName);
  const antipatterns = allAntipatterns
    .filter((a) => !localRulesSet.has(normalizeRuleTextFast(a)))
    .slice(0, 4);
  if (antipatterns.length > 0) {
    prioritized.push({
      priority: 1,
      line: `Antipatrones: ${antipatterns.map((a) => trimWordBoundary(a, 105)).join(' | ')}`,
    });
    hasProjectData = true;
  } else if (allAntipatterns.length > 0) {
    hasProjectData = true;
  }

  // 2. Unsynced project mandatory rules from ARCHITECTURE.md
  const allRules = listProjectRulesFast(vaultPath, projectName);
  const rules = allRules
    .filter((r) => !localRulesSet.has(normalizeRuleTextFast(r)))
    .slice(0, 3);
  if (rules.length > 0) {
    prioritized.push({
      priority: 2,
      line: `Reglas: ${rules.map((r) => trimWordBoundary(r, 110)).join(' | ')}`,
    });
    hasProjectData = true;
  } else if (allRules.length > 0) {
    hasProjectData = true;
  }

  // 2.5. Compact Repo GPS Map (entrypoints, key modules & build/test/deploy commands)
  const mapLine = readProjectCodeMapFast(archFile, 240);
  if (mapLine) {
    prioritized.push({ priority: 2.5, line: `Mapa: ${mapLine}` });
    hasProjectData = true;
  }

  // 3. Last session checkpoint (most recent milestone + edited files)
  const sesLine = findLatestSessionLine(vaultPath, projectName, aliases);
  if (sesLine) {
    prioritized.push({ priority: 3, line: sesLine });
    hasProjectData = true;
  }

  // 4. Recent project memories from context-manifest.json
  const memLimit = typeof options.memoriesLimit === 'number' ? options.memoriesLimit : 3;
  const mems = listProjectMemoriesFast(vaultPath, projectName, aliases, memLimit);
  if (mems.items.length > 0) {
    const formatted = mems.items.map((m) => {
      const sum = m.summary ? ` — ${trimWordBoundary(m.summary, 65)}` : '';
      return `${trimWordBoundary(m.title, 58)}${sum}`;
    });
    prioritized.push({
      priority: 4,
      line: `Memorias (${mems.total}): ${formatted.join(' | ')}`,
    });
    hasProjectData = true;
  }

  // 5. Compact Core Memory (injected once per chat via SessionStart to keep AGENTS.md cache-immutable)
  if (options.includeCoreMemory !== false) {
    const coreLine = readCompactCoreMemoryFast(vaultPath, 210);
    if (coreLine) {
      prioritized.push({ priority: 5, line: `Core: ${coreLine}` });
    }
  }

  // 6. Vault-only project skills (skip local .agents/skills/ since Antigravity already lists them natively)
  const skillNames = new Set();
  const vaultProjSkillsDir = path.join(vaultPath, '02_Proyectos', sanitizeFilename(projectName), 'Skills');
  if (fs.existsSync(vaultProjSkillsDir)) {
    try {
      for (const f of fs.readdirSync(vaultProjSkillsDir)) {
        if (f.endsWith('.md')) skillNames.add(f.replace(/\.md$/, ''));
      }
    } catch (e) {}
  }
  if (skillNames.size > 0) {
    prioritized.push({ priority: 6, line: `Skills vault: ${[...skillNames].slice(0, 8).join(', ')}` });
    hasProjectData = true;
  }

  // 7. Stack (lowest priority — deducible from workspace manifests, skipped if budget is tight)
  if (archFile && fs.existsSync(archFile)) {
    try {
      const archTxt = fs.readFileSync(archFile, 'utf8');
      const stackM = archTxt.match(/\*\*Stack\*\*:\s*([^\r\n]+)/i);
      if (stackM) {
        const cleanStack = stackM[1].replace(/[`*]/g, '').trim();
        if (cleanStack && !/^general\s*\/\s*no detectado$/i.test(cleanStack)) {
          prioritized.push({ priority: 7, line: `Stack: ${trimWordBoundary(cleanStack, 100)}` });
          hasProjectData = true;
        }
      }
    } catch (e) {}
  }

  prioritized.sort((a, b) => a.priority - b.priority);

  // Fit lines cleanly inside maxChars without cutting mid-word
  const lines = [header];
  let totalLen = header.length;
  for (const item of prioritized) {
    const needed = 1 + item.line.length;
    if (totalLen + needed <= maxChars) {
      lines.push(item.line);
      totalLen += needed;
    } else {
      const remaining = maxChars - totalLen - 1;
      if (remaining >= 45) {
        lines.push(trimWordBoundary(item.line, remaining));
        totalLen = maxChars;
      }
    }
  }

  const text = lines.join('\n');

  return {
    project: projectName,
    aliases,
    hasProjectData,
    text,
  };
}

module.exports = {
  loadBridgeSettingsFast,
  resolveVaultFast,
  resolveWorkspaceRoot,
  resolveProjectForWorkspace,
  isNonProjectDir,
  normalizeSlug,
  stemFast,
  trimWordBoundary,
  listProjectAntipatternsFast,
  listProjectRulesFast,
  listProjectMemoriesFast,
  recallMemoriesFast,
  recallHotspotsFast,
  readProjectCodeMapFast,
  getProjectContextSnapshotFast,
};
