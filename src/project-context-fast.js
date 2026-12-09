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
]);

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

function resolveVaultFast() {
  if (process.env.OBSIDIAN_VAULT_PATH && fs.existsSync(process.env.OBSIDIAN_VAULT_PATH)) {
    return process.env.OBSIDIAN_VAULT_PATH;
  }
  const bridgePath = path.join(os.homedir(), '.gemini', 'config', 'antigravity-obsidian.json');
  if (fs.existsSync(bridgePath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(bridgePath, 'utf8'));
      if (cfg.vaultPath && fs.existsSync(cfg.vaultPath)) return cfg.vaultPath;
    } catch (e) {}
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

  let checkDir = current;
  while (checkDir) {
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

  // Extract additional aliases from ARCHITECTURE.md (associated skills / project skills)
  if (archFile && fs.existsSync(archFile)) {
    try {
      const archTxt = fs.readFileSync(archFile, 'utf8');
      const fmProj = archTxt.match(/^project:\s*["']?([^"'\r\n]+)["']?/m);
      if (fmProj && fmProj[1].trim()) aliases.add(fmProj[1].trim().toLowerCase());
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
    const bodyClean = txt
      .replace(/^---[\s\S]*?---\r?\n/, '')
      .replace(/---[\s\S]*?\*Conexiones.*\*[\s\S]*$/, '')
      .replace(/```[a-zA-Z]*\n?/g, ' ')
      .replace(/[#*`_>~|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      title,
      category,
      project: project || undefined,
      summary: summary.slice(0, 180),
      tags,
      bodyExcerpt: bodyClean.slice(0, 1200),
      relPath: `00_Agente/Memorias/${fileName}`,
      updated: stat.mtime.toISOString().split('T')[0],
    };
  } catch (e) {
    return null;
  }
}

function loadContextManifestFast(vaultPath) {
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

  return manifest;
}

function listProjectMemoriesFast(vaultPath, projectName, aliases = [], limit = 4) {
  if (!vaultPath || !projectName) return { total: 0, items: [] };
  const aliasSet = new Set([projectName.toLowerCase(), ...(aliases || []).map((a) => String(a).toLowerCase())]);
  const manifest = loadContextManifestFast(vaultPath);
  const matches = [];

  if (manifest && Array.isArray(manifest.memories)) {
    for (const m of manifest.memories) {
      if (!m || !m.title) continue;
      const mProj = (m.project || '').toLowerCase().trim();
      const mTags = Array.isArray(m.tags) ? m.tags.map((t) => String(t).toLowerCase()) : [];
      const hit = (mProj && aliasSet.has(mProj)) || mTags.some((t) => aliasSet.has(t));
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
          if (!mProj || !aliasSet.has(mProj)) continue;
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

function recallMemoriesFast(vaultPath, queryText, options = {}) {
  const qTokens = tokenizeQueryFast(queryText);
  if (qTokens.length === 0) return [];

  const manifest = loadContextManifestFast(vaultPath);
  if (!manifest || !Array.isArray(manifest.memories) || manifest.memories.length === 0) {
    return [];
  }

  const limit = Math.min(Math.max(Number(options.limit) || 2, 1), 4);
  const excludeSet = new Set((options.excludeTitles || []).map((t) => String(t).toLowerCase()));
  const aliasSet = new Set([
    ...(options.project ? [String(options.project).toLowerCase()] : []),
    ...((options.aliases || []).map((a) => String(a).toLowerCase())),
  ]);

  const docs = manifest.memories.filter((m) => m && m.title && !excludeSet.has(String(m.title).toLowerCase()));
  if (docs.length === 0) return [];

  // Build normalized searchable fields & document frequencies for IDF
  const prepared = docs.map((m) => {
    const titleNorm = stripAccents(m.title || '').toLowerCase();
    const summaryNorm = stripAccents(m.summary || '').toLowerCase();
    const tagsNorm = stripAccents((m.tags || []).join(' ')).toLowerCase();
    const bodyNorm = stripAccents(m.bodyExcerpt || '').toLowerCase();
    const combined = `${titleNorm} ${summaryNorm} ${tagsNorm} ${bodyNorm}`;
    return { m, titleNorm, summaryNorm, tagsNorm, bodyNorm, combined };
  });

  const df = new Map();
  for (const tok of qTokens) {
    let count = 0;
    for (const d of prepared) {
      if (d.combined.includes(tok)) count++;
    }
    df.set(tok, count);
  }

  const N = prepared.length;
  const scored = [];
  for (const d of prepared) {
    let score = 0;
    let matchedTerms = 0;
    let titleOrTagHits = 0;

    for (const tok of qTokens) {
      const docFreq = df.get(tok) || 0;
      if (docFreq === 0) continue;
      // Word-boundary check to prevent noisy substring matches (e.g., "ui" in "build")
      const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|[^a-z0-9])${esc}(?:$|[^a-z0-9])`);
      const inTitle = re.test(d.titleNorm);
      const inTags = re.test(d.tagsNorm);
      const inSummary = re.test(d.summaryNorm);
      const inBody = !inTitle && !inTags && !inSummary ? re.test(d.bodyNorm) : d.bodyNorm.includes(tok);
      if (!inTitle && !inTags && !inSummary && !inBody) continue;

      matchedTerms++;
      const idf = Math.log((N + 1) / (docFreq + 0.5)) + 1.0;
      let tfWeight = 0;
      if (inTitle) { tfWeight += 3.0; titleOrTagHits++; }
      if (inTags) { tfWeight += 2.2; titleOrTagHits++; }
      if (inSummary) tfWeight += 1.6;
      if (inBody) tfWeight += 0.9;
      score += idf * tfWeight;
    }

    if (matchedTerms === 0) continue;

    // Require strong relevance: >=2 distinct query terms OR 1 rare title/tag hit
    const strongSingle = matchedTerms === 1 && titleOrTagHits > 0 && score >= 5.2;
    const strongMulti = matchedTerms >= 2 && score >= 4.5;
    if (!strongSingle && !strongMulti) continue;

    const mProj = (d.m.project || '').toLowerCase().trim();
    const isSameProject = aliasSet.size > 0 && mProj && aliasSet.has(mProj);
    if (isSameProject) score *= 1.6;
    // Penalize unrelated project memories unless the match is very strong
    if (aliasSet.size > 0 && mProj && !isSameProject && score < 8.5) continue;

    scored.push({
      title: d.m.title,
      project: d.m.project || '',
      summary: (d.m.summary || '').replace(/\s+/g, ' ').trim(),
      relPath: d.m.relPath || '',
      score: Math.round(score * 100) / 100,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

function findLatestSessionLine(vaultPath, projectName, aliases = []) {
  const sesDir = path.join(vaultPath, '03_Sesiones');
  if (!fs.existsSync(sesDir)) return null;
  try {
    const aliasSet = new Set([projectName.toLowerCase(), ...(aliases || []).map((a) => String(a).toLowerCase())]);
    const sesFiles = fs.readdirSync(sesDir)
      .filter((f) => f.endsWith('.md') && !f.startsWith('00'))
      .map((f) => {
        const fp = path.join(sesDir, f);
        const fLow = f.toLowerCase();
        const nameMatch = [...aliasSet].some((a) => a.length >= 2 && fLow.includes(a));
        return { f, fp, mtime: fs.statSync(fp).mtimeMs, nameMatch };
      })
      .sort((a, b) => (b.nameMatch - a.nameMatch) || (b.mtime - a.mtime));

    for (const sf of sesFiles) {
      const c = fs.readFileSync(sf.fp, 'utf8');
      const mP = c.match(/^project:\s*["']?([^"'\r\n]+)["']?/m);
      const projVal = mP ? mP[1].trim().toLowerCase() : '';
      const matchesProj = (projVal && aliasSet.has(projVal)) || sf.nameMatch;
      if (!matchesProj) continue;

      // Pick the LAST milestone in the daily log (most recent work), not the first
      const mRe = /##\s*\d{2}:\d{2}\s*[—–-]\s*([^\r\n]+)/g;
      let lastHit = null;
      let m;
      while ((m = mRe.exec(c)) !== null) {
        lastHit = m[1].trim();
      }
      if (!lastHit) {
        const sumM = c.match(/^summary:\s*["']?([^"'\r\n]+)["']?/m);
        if (sumM) lastHit = sumM[1].trim();
      }
      if (lastHit) {
        return `Ultima sesion (${sf.f.slice(0, 10)}): ${lastHit.slice(0, 140)}`;
      }
      break;
    }
  } catch (e) {}
  return null;
}

function getProjectContextSnapshotFast(vaultPath, options = {}) {
  const maxChars = typeof options.maxChars === 'number' && options.maxChars > 0 ? options.maxChars : 1400;
  const resolved = resolveProjectForWorkspace(vaultPath, options);
  const { wsRoot, projectName, archFile, aliases } = resolved;

  if (!projectName) return { project: null, aliases: [], hasProjectData: false, text: '' };

  const lines = [`[Obsidian Context: ${projectName}]`];
  let hasProjectData = false;

  // 1. Stack (skip placeholder "General / No detectado")
  if (archFile && fs.existsSync(archFile)) {
    try {
      const archTxt = fs.readFileSync(archFile, 'utf8');
      const stackM = archTxt.match(/\*\*Stack\*\*:\s*([^\r\n]+)/i);
      if (stackM) {
        const cleanStack = stackM[1].replace(/[`*]/g, '').trim();
        if (cleanStack && !/^general\s*\/\s*no detectado$/i.test(cleanStack)) {
          lines.push(`Stack: ${cleanStack.slice(0, 100)}`);
          hasProjectData = true;
        }
      }
    } catch (e) {}
  }

  // 2. Last session checkpoint (most recent milestone)
  const sesLine = findLatestSessionLine(vaultPath, projectName, aliases);
  if (sesLine) {
    lines.push(sesLine);
    hasProjectData = true;
  }

  // 3. Project mandatory rules from ARCHITECTURE.md
  const rules = listProjectRulesFast(vaultPath, projectName).slice(0, 3);
  if (rules.length > 0) {
    lines.push(`Reglas: ${rules.map((r) => r.slice(0, 110)).join(' | ')}`);
    hasProjectData = true;
  }

  // 4. Active Antipatterns (both bullet & numbered lists, max 4)
  const antipatterns = listProjectAntipatternsFast(vaultPath, projectName).slice(0, 4);
  if (antipatterns.length > 0) {
    lines.push(`Antipatrones: ${antipatterns.map((a) => a.slice(0, 105)).join(' | ')}`);
    hasProjectData = true;
  }

  // 5. Recent project memories from context-manifest.json (titles + concise summaries)
  const mems = listProjectMemoriesFast(vaultPath, projectName, aliases, 4);
  if (mems.items.length > 0) {
    const formatted = mems.items.map((m) => {
      const sum = m.summary ? ` — ${m.summary.slice(0, 75)}` : '';
      return `${m.title.slice(0, 65)}${sum}`;
    });
    lines.push(`Memorias (${mems.total}, usar obsidian_peek): ${formatted.join(' | ')}`);
    hasProjectData = true;
  }

  // 6. Local & vault project skills
  const skillNames = new Set();
  if (wsRoot) {
    const wsSkillsDir = path.join(wsRoot, '.agents', 'skills');
    if (fs.existsSync(wsSkillsDir)) {
      try {
        for (const d of fs.readdirSync(wsSkillsDir, { withFileTypes: true })) {
          if (d.isDirectory()) skillNames.add(d.name);
        }
      } catch (e) {}
    }
  }
  const vaultProjSkillsDir = path.join(vaultPath, '02_Proyectos', sanitizeFilename(projectName), 'Skills');
  if (fs.existsSync(vaultProjSkillsDir)) {
    try {
      for (const f of fs.readdirSync(vaultProjSkillsDir)) {
        if (f.endsWith('.md')) skillNames.add(f.replace(/\.md$/, ''));
      }
    } catch (e) {}
  }
  if (skillNames.size > 0) {
    lines.push(`Skills del proyecto: ${[...skillNames].slice(0, 8).join(', ')}`);
    hasProjectData = true;
  }

  let text = lines.join('\n');
  if (text.length > maxChars) {
    text = text.slice(0, maxChars - 3).trimEnd() + '...';
  }

  return {
    project: projectName,
    aliases,
    hasProjectData,
    text,
  };
}

module.exports = {
  resolveVaultFast,
  resolveWorkspaceRoot,
  resolveProjectForWorkspace,
  listProjectAntipatternsFast,
  listProjectRulesFast,
  listProjectMemoriesFast,
  recallMemoriesFast,
  getProjectContextSnapshotFast,
};
