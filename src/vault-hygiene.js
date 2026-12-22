const fs = require('fs');
const path = require('path');

/**
 * Vault Consolidation & Hygiene Engine.
 * Prevents "vault rot" across memories, native KI overlaps, broken repo paths,
 * and stale orphan notes — dry-run by default, archiving safely to 99_Archivo/.
 */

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

  // 4b. Bloated skills audit (>25 KB in 01_Skills/ wastes context tokens when loaded whole)
  const skillBloatBytes = Number(options.skillBloatBytes) || (25 * 1024);
  const bloatedSkills = [];
  const skillsDir = path.join(vaultPath, '01_Skills');
  if (fs.existsSync(skillsDir)) {
    try {
      for (const f of fs.readdirSync(skillsDir)) {
        if (!f.endsWith('.md') || f.startsWith('00')) continue;
        const fp = path.join(skillsDir, f);
        const st = fs.statSync(fp);
        if (st.size >= skillBloatBytes) {
          bloatedSkills.push({
            name: f.replace(/\.md$/, ''),
            relPath: `01_Skills/${f}`,
            sizeKB: Math.round((st.size / 1024) * 10) / 10,
            approxTokens: Math.round(st.size / 4),
          });
        }
      }
      bloatedSkills.sort((a, b) => b.sizeKB - a.sizeKB);
    } catch (e) {}
  }

  // 5. Optional safe archive (never hard-delete)
  const archived = [];
  if (archiveDuplicates && toArchive.size > 0) {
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

    if (archived.length > 0 && typeof buildContextManifest === 'function') {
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
    archived,
  };
}

module.exports = {
  extractWikilinks,
  jaccardSimilarity,
  extractReferencedPaths,
  consolidateVault,
};
