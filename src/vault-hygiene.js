const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Vault Consolidation, Skill Quota Guard & Hygiene Engine.
 * Prevents "vault rot" and token-quota exhaustion across memories, duplicate/bloated
 * skills (>12 KB), native KI overlaps, broken repo paths, and noise sessions —
 * dry-run by default, always archiving safely to 99_Archivo/.
 */

const KEEP_SKILL_SECTION_RE = /(?:regla|seguridad|credencial|acceso|ssh|servidor|entorno|arquitectura|comando|flujo|workflow|protocolo|uso|api|errores conocidos|known errors|checklist|objetivo|resumen operativo|conectar|auth|backoffice|deploy|despliegue)/i;
const HISTORY_SKILL_SECTION_RE = /(?:correcciones registradas|historial|changelog|incidencias resueltas|log de cambios|migraci[oó]n completada|auditor[ií]a \d{4}|resumen de correcciones|\b202[4-9]\b)/i;
const NOISE_SESSION_RE = / - (?:Usuario|Users|Desktop|Documents|Home)\.md$/i;

function extractWikilinks(markdown) {
  if (!markdown) return [];
  const links = new Set();
  const re = /\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  let m;
  while ((m = re.exec(markdown)) !== null) {
    const target = m[1].trim();
    if (!target || target.startsWith('00 ')) continue;
    links.add(target);
  }
  return [...links];
}

function jaccardSimilarity(tokensA, tokensB) {
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let inter = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) inter++;
  }
  const union = tokensA.size + tokensB.size - inter;
  return union > 0 ? inter / union : 0;
}

function extractReferencedPaths(markdown) {
  const clean = String(markdown || '').replace(/^---[\s\S]*?---\r?\n/, '');
  const matches = new Set();
  const re = /`([a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)+\.[a-zA-Z0-9]{1,8})`/g;
  let m;
  while ((m = re.exec(clean)) !== null) {
    const candidate = m[1].trim();
    if (candidate.startsWith('http') || candidate.includes('..') || candidate.startsWith('00_')) continue;
    matches.add(candidate);
  }
  return [...matches];
}

function consolidateVault(vaultPath, ctx, options = {}) {
  const {
    ensureVaultStructure,
    tokenize,
    buildContextManifest,
    listNativeKnowledgeItems,
    resolveWorkspaceRoot,
  } = ctx;

  ensureVaultStructure(vaultPath);
  const dryRun = options.dryRun !== false; // Safe by default
  const archiveDuplicates = options.archive === true && !dryRun;
  const staleDays = Math.max(Number(options.staleDays) || 120, 7);
  const duplicateThreshold = Math.min(Math.max(Number(options.duplicateThreshold) || 0.72, 0.4), 0.99);
  const wsRoot = options.workspacePath ? resolveWorkspaceRoot(options.workspacePath) : null;
  const projectAliases = new Set();
  if (options.project) projectAliases.add(String(options.project).toLowerCase().trim());
  if (wsRoot) {
    projectAliases.add(path.basename(wsRoot).toLowerCase());
    try {
      const pkgPath = path.join(wsRoot, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg && pkg.name) projectAliases.add(String(pkg.name).toLowerCase().replace(/^@[^/]+\//, ''));
      }
    } catch (e) {}
  }

  const memDir = path.join(vaultPath, '00_Agente', 'Memorias');
  const records = [];

  if (fs.existsSync(memDir)) {
    const files = fs.readdirSync(memDir).filter((f) => f.endsWith('.md') && !f.startsWith('00'));
    for (const f of files) {
      const fp = path.join(memDir, f);
      try {
        const raw = fs.readFileSync(fp, 'utf8');
        const st = fs.statSync(fp);
        const titleMatch = raw.match(/^title:\s*"?([^"\r\n]+)"?/m) || raw.match(/^#\s+(.+)$/m);
        const title = titleMatch ? titleMatch[1].trim() : f.replace(/\.md$/, '');
        const sumMatch = raw.match(/>\s*\[!(?:NOTE|ABSTRACT|INFO)\][^\r\n]*\r?\n>\s*([^\r\n]+)/i);
        const summary = sumMatch ? sumMatch[1].trim() : '';
        const projMatch = raw.match(/^project:\s*"?([^"\r\n]+)"?/m);
        const project = projMatch ? projMatch[1].trim() : '';
        const originMatch = raw.match(/^origin_id:\s*"?([^"\r\n]+)"?/m);
        const originId = originMatch ? originMatch[1].trim() : '';
        const links = extractWikilinks(raw);
        const tokens = new Set(tokenize(`${title} ${summary}`));

        records.push({
          file: f,
          fullPath: fp,
          relPath: `00_Agente/Memorias/${f}`,
          title,
          titleLower: title.toLowerCase(),
          summary,
          project,
          originId,
          links,
          tokens,
          size: raw.length,
          mtimeMs: st.mtimeMs,
          raw,
        });
      } catch (e) {}
    }
  }

  // Incoming link counts for orphan detection
  const incomingCount = new Map();
  for (const r of records) {
    for (const target of r.links) {
      const key = target.toLowerCase();
      incomingCount.set(key, (incomingCount.get(key) || 0) + 1);
    }
  }

  // 1. Duplicate / near-duplicate pairs
  const duplicates = [];
  const toArchive = new Map();
  for (let i = 0; i < records.length; i++) {
    for (let j = i + 1; j < records.length; j++) {
      const a = records[i];
      const b = records[j];
      if (a.project && b.project && a.project.toLowerCase() !== b.project.toLowerCase()) continue;

      const sim = jaccardSimilarity(a.tokens, b.tokens);
      if (sim < duplicateThreshold) continue;

      // Keep newer (or richer if timestamps are within 60s)
      const aWins = Math.abs(a.mtimeMs - b.mtimeMs) < 60000 ? a.size >= b.size : a.mtimeMs >= b.mtimeMs;
      const keep = aWins ? a : b;
      const drop = aWins ? b : a;

      duplicates.push({
        keep: keep.title,
        duplicate: drop.title,
        similarity: Math.round(sim * 100) / 100,
        duplicatePath: drop.relPath,
      });

      if (!toArchive.has(drop.fullPath)) {
        toArchive.set(drop.fullPath, { record: drop, reason: `duplicado de "${keep.title}" (${Math.round(sim * 100)}%)` });
      }
    }
  }

  // 2. Broken workspace file references (only check notes explicitly scoped to this workspace project)
  const brokenRefs = [];
  if (wsRoot && fs.existsSync(wsRoot)) {
    for (const r of records) {
      if (!r.project) continue;
      if (projectAliases.size > 0 && !projectAliases.has(r.project.toLowerCase())) continue;
      const refs = extractReferencedPaths(r.raw);
      const missing = refs.filter((rel) => !fs.existsSync(path.join(wsRoot, rel)));
      if (missing.length > 0) {
        brokenRefs.push({
          title: r.title,
          relPath: r.relPath,
          missingFiles: missing.slice(0, 6),
        });
      }
    }
  }

  // 3. Stale orphan notes
  const cutoffMs = Date.now() - staleDays * 24 * 60 * 60 * 1000;
  const staleOrphans = [];
  for (const r of records) {
    const incoming = incomingCount.get(r.titleLower) || incomingCount.get(r.file.replace(/\.md$/, '').toLowerCase()) || 0;
    if (r.mtimeMs < cutoffMs && r.links.length === 0 && incoming === 0) {
      staleOrphans.push({
        title: r.title,
        relPath: r.relPath,
        lastModified: new Date(r.mtimeMs).toISOString().split('T')[0],
      });
    }
  }

  // 4. Native Antigravity KI overlap audit
  const nativeKiOverlaps = [];
  if (typeof listNativeKnowledgeItems === 'function') {
    const nativeKIs = listNativeKnowledgeItems();
    for (const ki of nativeKIs) {
      const kiTokens = new Set(tokenize(`${ki.title} ${ki.summary}`));
      for (const r of records) {
        if (r.originId && r.originId === ki.originId) continue;
        const sim = jaccardSimilarity(kiTokens, r.tokens);
        if (sim >= 0.65) {
          nativeKiOverlaps.push({
            vaultNote: r.title,
            nativeKi: ki.title,
            surface: ki.surface,
            similarity: Math.round(sim * 100) / 100,
          });
        }
      }
    }
  }

  // 4b. Bloated & duplicate skills audit (>=12 KB wastes quota when loaded via read_file)
  const skillBloatBytes = Number(options.skillBloatBytes) || (12 * 1024);
  const skillDupThreshold = Math.min(Math.max(Number(options.skillDuplicateThreshold) || 0.65, 0.45), 0.99);
  const { bloatedSkills, duplicateSkills } = auditSkillsHygiene(vaultPath, ctx, {
    wsRoot,
    skillBloatBytes,
    skillDupThreshold,
  });

  // 5. Optional safe archive (never hard-delete) + noise session cleanup + takeaway backfill
  const archived = [];
  const archivedNoiseSessions = [];
  let backfilledTakeaways = 0;

  if (archiveDuplicates) {
    if (toArchive.size > 0) {
      const archiveDir = path.join(vaultPath, '99_Archivo', 'Memorias');
      if (!fs.existsSync(archiveDir)) fs.mkdirSync(archiveDir, { recursive: true });

      for (const { record, reason } of toArchive.values()) {
        try {
          if (!fs.existsSync(record.fullPath)) continue;
          const targetName = fs.existsSync(path.join(archiveDir, record.file))
            ? `${Date.now()}-${record.file}`
            : record.file;
          const dest = path.join(archiveDir, targetName);
          fs.renameSync(record.fullPath, dest);
          archived.push({ title: record.title, movedTo: `99_Archivo/Memorias/${targetName}`, reason });
        } catch (e) {}
      }
    }

    // Archive non-project noise sessions safely to 99_Archivo/Sesiones_Ruido/
    const sesDir = path.join(vaultPath, '03_Sesiones');
    if (fs.existsSync(sesDir)) {
      const archSesDir = path.join(vaultPath, '99_Archivo', 'Sesiones_Ruido');
      for (const f of fs.readdirSync(sesDir)) {
        if (!NOISE_SESSION_RE.test(f)) continue;
        try {
          if (!fs.existsSync(archSesDir)) fs.mkdirSync(archSesDir, { recursive: true });
          const dest = path.join(archSesDir, f);
          if (!fs.existsSync(dest)) {
            fs.renameSync(path.join(sesDir, f), dest);
            archivedNoiseSessions.push(f);
          }
        } catch (e) {}
      }
    }

    // Backfill concise takeaway frontmatter on memories missing it
    if (fs.existsSync(memDir)) {
      for (const f of fs.readdirSync(memDir)) {
        if (!f.endsWith('.md') || f.startsWith('00')) continue;
        const fp = path.join(memDir, f);
        try {
          const txt = fs.readFileSync(fp, 'utf8');
          if (!txt.startsWith('---') || /^takeaway:/m.test(txt)) continue;
          const sumM = txt.match(/>\s*\[!(?:NOTE|ABSTRACT|INFO)\][^\r\n]*\r?\n>\s*([^\r\n]+)/i);
          const titleM = txt.match(/^title:\s*"?([^"\r\n]+)"?/m);
          let cand = (sumM ? sumM[1] : (titleM ? titleM[1] : f.replace(/\.md$/, '')))
            .replace(/[\r\n"`*#]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (cand.length > 148) {
            const cut = cand.slice(0, 148);
            const sp = cut.lastIndexOf(' ');
            cand = (sp > 90 ? cut.slice(0, sp) : cut).trimEnd() + '...';
          }
          const updated = txt.replace(/^(---\r?\n[\s\S]*?)(^tags:)/m, `$1takeaway: "${cand}"\n$2`);
          if (updated !== txt) {
            fs.writeFileSync(fp, updated, 'utf8');
            backfilledTakeaways++;
          }
        } catch (e) {}
      }
    }

    if ((archived.length > 0 || archivedNoiseSessions.length > 0 || backfilledTakeaways > 0) && typeof buildContextManifest === 'function') {
      buildContextManifest(vaultPath);
    }
  }

  return {
    status: 'ok',
    dryRun,
    scannedMemories: records.length,
    duplicates,
    brokenRefs,
    staleOrphans,
    nativeKiOverlaps,
    bloatedSkills,
    duplicateSkills,
    archived,
    archivedNoiseSessions,
    backfilledTakeaways,
  };
}

function auditSkillsHygiene(vaultPath, ctx = {}, options = {}) {
  const { tokenize, getAntigravityPaths } = ctx;
  const wsRoot = options.wsRoot || null;
  const skillBloatBytes = Number(options.skillBloatBytes) || (12 * 1024);
  const skillDupThreshold = Number(options.skillDupThreshold) || 0.65;

  const entries = [];
  const byName = new Map();
  const seenPaths = new Set();

  const addSkillRecord = (name, source, fullPath, relPath) => {
    try {
      const normKey = path.resolve(fullPath).toLowerCase();
      if (seenPaths.has(normKey) || !fs.existsSync(fullPath)) return;
      seenPaths.add(normKey);
      const st = fs.statSync(fullPath);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const body = raw
        .replace(/^---[\s\S]*?---\r?\n?/, '')
        .replace(/^>\s*\[!INFO\][\s\S]*?(?=\r?\n##|\r?\n\r?\n|$)/i, '')
        .slice(0, 16000);
      const tokens = typeof tokenize === 'function' ? new Set(tokenize(`${name} ${body}`)) : new Set();
      const rec = {
        name,
        nameLower: String(name || '').toLowerCase().trim(),
        source,
        fullPath,
        relPath,
        sizeBytes: st.size,
        sizeKB: Math.round((st.size / 1024) * 10) / 10,
        approxTokens: Math.round(st.size / 4),
        tokens,
      };
      entries.push(rec);
      if (!byName.has(rec.nameLower)) byName.set(rec.nameLower, []);
      byName.get(rec.nameLower).push(rec);
    } catch (e) {}
  };

  // 1. Vault 01_Skills/*.md
  const vaultSkillsDir = path.join(vaultPath, '01_Skills');
  if (fs.existsSync(vaultSkillsDir)) {
    try {
      for (const f of fs.readdirSync(vaultSkillsDir)) {
        if (!f.endsWith('.md') || f.startsWith('00')) continue;
        addSkillRecord(f.replace(/\.md$/, ''), 'vault', path.join(vaultSkillsDir, f), `01_Skills/${f}`);
      }
    } catch (e) {}
  }

  // 2. Global ~/.gemini/config/skills/*/SKILL.md
  const globalSkillsDir = typeof getAntigravityPaths === 'function'
    ? getAntigravityPaths().globalSkillsDir
    : path.join(os.homedir(), '.gemini', 'config', 'skills');
  if (globalSkillsDir && fs.existsSync(globalSkillsDir)) {
    try {
      for (const d of fs.readdirSync(globalSkillsDir, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const fp = path.join(globalSkillsDir, d.name, 'SKILL.md');
        if (fs.existsSync(fp)) addSkillRecord(d.name, 'global', fp, `~/.gemini/config/skills/${d.name}/SKILL.md`);
      }
    } catch (e) {}
  }

  // 3. Workspace <ws>/.agents/skills/*/SKILL.md
  if (wsRoot && fs.existsSync(wsRoot)) {
    const wsSkillsDir = path.join(wsRoot, '.agents', 'skills');
    if (fs.existsSync(wsSkillsDir)) {
      try {
        for (const d of fs.readdirSync(wsSkillsDir, { withFileTypes: true })) {
          if (!d.isDirectory()) continue;
          const fp = path.join(wsSkillsDir, d.name, 'SKILL.md');
          if (fs.existsSync(fp)) addSkillRecord(d.name, 'workspace', fp, `.agents/skills/${d.name}/SKILL.md`);
        }
      } catch (e) {}
    }
  }

  // Bloated skills (prefer unique skill name keeping largest representation across vault/global/workspace)
  const bloatedByName = new Map();
  for (const r of entries) {
    if (r.sizeBytes < skillBloatBytes) continue;
    const prev = bloatedByName.get(r.nameLower);
    if (!prev || r.sizeBytes > prev.sizeBytes || (r.sizeBytes === prev.sizeBytes && r.source === 'vault')) {
      bloatedByName.set(r.nameLower, r);
    }
  }
  const bloatedSkills = [...bloatedByName.values()]
    .map((r) => ({
      name: r.name,
      source: r.source,
      relPath: r.relPath,
      sizeKB: r.sizeKB,
      approxTokens: r.approxTokens,
    }))
    .sort((a, b) => b.sizeKB - a.sizeKB);

  // Duplicate skills: (a) same name in both global + workspace, (b) near-duplicate body across distinct names
  const duplicateSkills = [];
  for (const [nameLower, list] of byName.entries()) {
    const localScopes = list.filter((r) => r.source === 'global' || r.source === 'workspace');
    if (localScopes.length >= 2) {
      duplicateSkills.push({
        kind: 'multi-scope',
        skillA: localScopes[0].name,
        skillB: localScopes[1].name,
        scopes: localScopes.map((s) => `${s.source}:${s.relPath}`),
        similarity: 1,
        approxWastedTokens: Math.min(localScopes[0].approxTokens, localScopes[1].approxTokens),
      });
    }
  }

  // Compare distinct skill names (pick one canonical record per name: vault > global > workspace)
  const canonicalSkills = [];
  for (const list of byName.values()) {
    const pick = list.find((r) => r.source === 'vault') || list.find((r) => r.source === 'global') || list[0];
    if (pick && pick.tokens.size >= 15) canonicalSkills.push(pick);
  }
  for (let i = 0; i < canonicalSkills.length; i++) {
    for (let j = i + 1; j < canonicalSkills.length; j++) {
      const a = canonicalSkills[i];
      const b = canonicalSkills[j];
      const sim = jaccardSimilarity(a.tokens, b.tokens);
      if (sim >= skillDupThreshold) {
        duplicateSkills.push({
          kind: 'similar-content',
          skillA: a.name,
          skillB: b.name,
          scopes: [a.relPath, b.relPath],
          similarity: Math.round(sim * 100) / 100,
          approxWastedTokens: Math.min(a.approxTokens, b.approxTokens),
        });
      }
    }
  }
  duplicateSkills.sort((a, b) => (b.approxWastedTokens || 0) - (a.approxWastedTokens || 0));

  return { bloatedSkills, duplicateSkills };
}

function splitMarkdownByH2(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const headLines = [];
  const sections = [];
  let current = null;
  let inCode = false;

  for (const line of lines) {
    if (/^```/.test(line.trim())) inCode = !inCode;
    if (!inCode && /^##\s+/.test(line)) {
      if (current) sections.push(current);
      current = { heading: line.replace(/^##\s+/, '').trim(), lines: [line] };
    } else if (current) {
      current.lines.push(line);
    } else {
      headLines.push(line);
    }
  }
  if (current) sections.push(current);

  return {
    head: headLines.join('\n').trimEnd(),
    sections: sections.map((s) => ({ heading: s.heading, text: s.lines.join('\n').trimEnd() })),
  };
}

function compactSkill(vaultPath, skillName, ctx = {}, options = {}) {
  const { ensureVaultStructure, saveNewMemory, buildContextManifest, getAntigravityPaths, resolveWorkspaceRoot } = ctx;
  if (!vaultPath || !skillName) {
    return { status: 'error', error: 'Se requiere vaultPath y nombre de skill.' };
  }
  if (typeof ensureVaultStructure === 'function') ensureVaultStructure(vaultPath);

  const cleanName = String(skillName).trim().replace(/\.md$/, '');
  const wsRoot = options.workspacePath && typeof resolveWorkspaceRoot === 'function'
    ? resolveWorkspaceRoot(options.workspacePath)
    : (options.workspacePath || null);
  const globalSkillsDir = typeof getAntigravityPaths === 'function'
    ? getAntigravityPaths().globalSkillsDir
    : path.join(os.homedir(), '.gemini', 'config', 'skills');

  const vaultFile = path.join(vaultPath, '01_Skills', `${cleanName}.md`);
  const globalFile = globalSkillsDir ? path.join(globalSkillsDir, cleanName, 'SKILL.md') : null;
  const wsFile = wsRoot ? path.join(wsRoot, '.agents', 'skills', cleanName, 'SKILL.md') : null;

  const primaryFile = [vaultFile, wsFile, globalFile].find((p) => p && fs.existsSync(p));
  if (!primaryFile) {
    return { status: 'error', error: `Skill no encontrada: "${cleanName}".` };
  }

  const raw = fs.readFileSync(primaryFile, 'utf8');
  const targetMaxChars = Math.min(Math.max(Number(options.targetMaxChars) || 6500, 2000), 14000);
  const beforeBytes = Buffer.byteLength(raw, 'utf8');
  if (beforeBytes <= targetMaxChars + 800 && options.force !== true) {
    return {
      status: 'already_compact',
      skillName: cleanName,
      beforeKB: Math.round((beforeBytes / 1024) * 10) / 10,
      message: `Skill "${cleanName}" ya es ligera (${Math.round((beforeBytes / 1024) * 10) / 10} KB).`,
    };
  }

  // Separate frontmatter from body
  let frontmatter = '';
  let body = raw;
  const fmMatch = raw.match(/^(---[\s\S]*?---\r?\n)/);
  if (fmMatch) {
    frontmatter = fmMatch[1];
    body = raw.slice(frontmatter.length);
  }
  const footerMarker = '\n---\n*Conexiones del Grafo:*';
  let footer = '';
  const fIdx = body.lastIndexOf(footerMarker);
  if (fIdx !== -1) {
    footer = body.slice(fIdx);
    body = body.slice(0, fIdx).trimEnd();
  }

  const { head, sections } = splitMarkdownByH2(body);
  const kept = [];
  const extracted = [];
  let budget = Math.max(1200, targetMaxChars - frontmatter.length - head.length - 300);

  // Pass 1: prioritize operational / rules / credentials sections; defer historical/dated sections
  const deferred = [];
  for (const sec of sections) {
    const isHist = HISTORY_SKILL_SECTION_RE.test(sec.heading);
    const isCore = KEEP_SKILL_SECTION_RE.test(sec.heading);
    if (isHist && !isCore) {
      extracted.push(sec);
    } else if (isCore && sec.text.length <= budget) {
      kept.push(sec);
      budget -= sec.text.length + 2;
    } else {
      deferred.push(sec);
    }
  }
  for (const sec of deferred) {
    if (sec.text.length <= budget) {
      kept.push(sec);
      budget -= sec.text.length + 2;
    } else if (kept.length === 0 && budget >= 1200) {
      kept.push({ heading: sec.heading, text: sec.text.slice(0, budget).trimEnd() + '\n\n*(Continuación movida al histórico)*' });
      extracted.push({ heading: `${sec.heading} (completo)`, text: sec.text });
      budget = 0;
    } else {
      extracted.push(sec);
    }
  }

  // Fallback when skill had no ## sections (one giant wall of text)
  if (sections.length === 0 && body.length > targetMaxChars) {
    const cut = Math.max(2000, targetMaxChars - frontmatter.length - 300);
    extracted.push({ heading: 'Contenido archivado', text: body.slice(cut).trim() });
    body = body.slice(0, cut).trimEnd();
  }

  if (extracted.length === 0) {
    return {
      status: 'already_compact',
      skillName: cleanName,
      beforeKB: Math.round((beforeBytes / 1024) * 10) / 10,
      message: `No se detectaron secciones excedentes para extraer en "${cleanName}".`,
    };
  }

  // 1. Safe backup in 99_Archivo/Skills/
  const backupDir = path.join(vaultPath, '99_Archivo', 'Skills');
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const backupPath = path.join(backupDir, `${cleanName}-${stamp}.md`);
  fs.writeFileSync(backupPath, raw, 'utf8');

  // 2. Save extracted historical/overflow content as a searchable Obsidian memory
  const historyTitle = `Historico Skill - ${cleanName}`;
  const projMatch = raw.match(/^project:\s*["']?([^"'\r\n]+)["']?/m);
  const project = projMatch ? projMatch[1].trim() : null;
  const extractedHeadings = extracted.map((s) => s.heading).slice(0, 8).join(', ');
  const extractedBody = extracted.map((s) => s.text).join('\n\n');
  let historyNotePath = '';
  if (typeof saveNewMemory === 'function') {
    const saved = saveNewMemory(vaultPath, {
      title: historyTitle,
      summary: `Secciones historicas/extensas extraidas de skill ${cleanName} (${extractedHeadings}) para ahorrar cuota de contexto.`,
      takeaway: `Historico archivado de skill ${cleanName}: ${extractedHeadings.slice(0, 95)}`,
      content: extractedBody,
      category: 'historico-skill',
      project,
      tags: ['antigravity/memoria', 'skill-history', cleanName],
      relatedSkills: [cleanName],
    });
    historyNotePath = saved && saved.path ? saved.path : '';
  }

  // 3. Assemble slimmed active skill
  const pointer = `\n\n> [!NOTE] **Histórico y detalles extensos archivados**\n> Secciones extraídas (${extracted.length}): ${extractedHeadings}.\n> Consultar bajo demanda vía \`obsidian_triage\` / \`obsidian_peek\` en [[${historyTitle}]].`;
  const slimBody = sections.length > 0
    ? [head, ...kept.map((s) => s.text)].filter(Boolean).join('\n\n') + pointer
    : body + pointer;
  const slimFull = frontmatter + slimBody + (footer ? footer : '\n');

  fs.writeFileSync(primaryFile, slimFull, 'utf8');

  // 4. Mirror slimmed version to matching local SKILL.md files (global / workspace) when present
  const syncedLocalPaths = [];
  if (options.syncLocal !== false) {
    for (const localPath of [wsFile, globalFile]) {
      if (!localPath || path.resolve(localPath) === path.resolve(primaryFile) || !fs.existsSync(localPath)) continue;
      try {
        const localRaw = fs.readFileSync(localPath, 'utf8');
        const localFmMatch = localRaw.match(/^(---[\s\S]*?---\r?\n)/);
        const localFm = localFmMatch ? localFmMatch[1] : '';
        const localNew = localFm + slimBody.replace(/^# Skill:[^\r\n]*\r?\n+/i, '') + '\n';
        fs.writeFileSync(localPath, localNew, 'utf8');
        syncedLocalPaths.push(localPath);
      } catch (e) {}
    }
  }

  if (typeof buildContextManifest === 'function') {
    try { buildContextManifest(vaultPath); } catch (e) {}
  }

  const afterBytes = Buffer.byteLength(slimFull, 'utf8');
  return {
    status: 'ok',
    skillName: cleanName,
    beforeKB: Math.round((beforeBytes / 1024) * 10) / 10,
    afterKB: Math.round((afterBytes / 1024) * 10) / 10,
    savedTokensApprox: Math.max(0, Math.round((beforeBytes - afterBytes) / 4)),
    extractedSections: extracted.map((s) => s.heading),
    historyNote: historyTitle,
    historyNotePath,
    backupPath,
    syncedLocalPaths,
  };
}

module.exports = {
  extractWikilinks,
  jaccardSimilarity,
  extractReferencedPaths,
  auditSkillsHygiene,
  compactSkill,
  consolidateVault,
};
