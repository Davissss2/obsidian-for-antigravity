const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/**
 * Multi-Surface Incremental Knowledge Item (KI) & Team Knowledge Bridge.
 * - Syncs native Antigravity KIs across App (2.0), IDE, and CLI without clobbering human notes.
 * - Preserves original created_at timestamps and skips round-trip rewrites when exporting opt-in KIs.
 * - Supports Git-friendly team knowledge sync via <workspace>/.agents/knowledge/.
 */

function sha256Short(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 16);
}

function sanitizeId(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function parseUpdatedMs(meta, fallbackPath) {
  const candidates = [meta && meta.updated_at, meta && meta.created_at];
  for (const c of candidates) {
    if (!c) continue;
    const ms = Date.parse(c);
    if (!Number.isNaN(ms)) return ms;
  }
  try {
    return fs.statSync(fallbackPath).mtimeMs;
  } catch (e) {
    return 0;
  }
}

function readKiArtifacts(itemDir) {
  let artifactsMd = '';
  const artifactsDir = path.join(itemDir, 'artifacts');
  if (!fs.existsSync(artifactsDir)) return artifactsMd;

  try {
    const artFiles = fs.readdirSync(artifactsDir).sort();
    for (const af of artFiles) {
      const afPath = path.join(artifactsDir, af);
      if (!fs.statSync(afPath).isFile() || (!af.endsWith('.md') && !af.endsWith('.txt'))) continue;
      let artContent = fs.readFileSync(afPath, 'utf8');
      artContent = artContent.replace(/^---[\s\S]*?---\r?\n/, '').trim();
      artContent = artContent.replace(/---[\s\S]*?\*(?:Conexiones del Grafo|Graph Connections):\*[\s\S]*$/, '').trim();
      if (artContent) {
        artifactsMd += `\n### Documento: ${af}\n\n${artContent}\n`;
      }
    }
  } catch (e) {}
  return artifactsMd;
}

function extractHumanNotesSection(existingMd) {
  if (!existingMd) return '';
  const m = existingMd.match(/(##\s*(?:Notas Humanas|Human Notes)[\s\S]*?)(?:\r?\n---\r?\n\*(?:Conexiones del Grafo|Graph Connections):\*|$)/i);
  return m && m[1] ? m[1].trim() : '';
}

function collectNativeKnowledgeItems(getAntigravityPaths) {
  const pathsInfo = getAntigravityPaths();
  const surfaces = Array.isArray(pathsInfo.surfaces) && pathsInfo.surfaces.length > 0
    ? pathsInfo.surfaces
    : [{ id: 'app', dir: path.dirname(pathsInfo.knowledgeDir) }];

  const byOriginId = new Map();

  for (const surface of surfaces) {
    const kDir = path.join(surface.dir, 'knowledge');
    if (!fs.existsSync(kDir)) continue;
    let items = [];
    try {
      items = fs.readdirSync(kDir, { withFileTypes: true });
    } catch (e) {
      continue;
    }

    for (const item of items) {
      if (!item.isDirectory()) continue;
      const itemDir = path.join(kDir, item.name);
      const metaFile = path.join(itemDir, 'metadata.json');
      if (!fs.existsSync(metaFile)) continue;

      try {
        const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        if (!meta || meta.source === 'obsidian-vault') continue;

        const updatedMs = parseUpdatedMs(meta, metaFile);
        const existing = byOriginId.get(item.name);
        if (!existing || updatedMs > existing.updatedMs) {
          byOriginId.set(item.name, {
            originId: item.name,
            surface: surface.id,
            itemDir,
            metaFile,
            meta,
            updatedMs,
          });
        }
      } catch (e) {}
    }
  }

  return [...byOriginId.values()];
}

function listNativeKnowledgeItems(ctx) {
  const { getAntigravityPaths } = ctx;
  return collectNativeKnowledgeItems(getAntigravityPaths).map((k) => ({
    originId: k.originId,
    title: k.meta.title || k.originId,
    summary: k.meta.summary || '',
    surface: k.surface,
    updatedAt: k.meta.updated_at || k.meta.created_at || '',
  }));
}

function syncKnowledgeToVault(vaultPath, ctx) {
  const { ensureVaultStructure, getAntigravityPaths, sanitizeFilename, writeFileIfChanged } = ctx;
  ensureVaultStructure(vaultPath);
  const memoriaFolder = path.join(vaultPath, '00_Agente', 'Memorias');
  const syncedMemories = [];
  const nativeKIs = collectNativeKnowledgeItems(getAntigravityPaths);

  for (const ki of nativeKIs) {
    try {
      const meta = ki.meta;
      const title = meta.title || ki.originId;
      const summary = meta.summary || 'Sin resumen';
      const safeTitle = sanitizeFilename(title);
      const obsFile = path.join(memoriaFolder, `${safeTitle}.md`);
      const artifactsMd = readKiArtifacts(ki.itemDir);
      const kiHash = sha256Short(`${title}\n${summary}\n${artifactsMd}`);

      let humanSection = '';
      if (fs.existsSync(obsFile)) {
        const currentRaw = fs.readFileSync(obsFile, 'utf8');
        const currentHashMatch = currentRaw.match(/^ki_hash:\s*"?([a-f0-9]+)"?/m);
        const currentOriginMatch = currentRaw.match(/^origin_id:\s*"?([^"\r\n]+)"?/m);

        // If this note is a manual/non-KI note with the same name, never overwrite it
        if (!currentOriginMatch && !/^category:\s*"?knowledge-item"?/m.test(currentRaw)) {
          syncedMemories.push({ title, path: obsFile, summary, originId: ki.originId, surface: ki.surface, status: 'kept-manual' });
          continue;
        }
        // Incremental skip if hash is identical
        if (currentHashMatch && currentHashMatch[1] === kiHash) {
          syncedMemories.push({ title, path: obsFile, summary, originId: ki.originId, surface: ki.surface, status: 'unchanged' });
          continue;
        }
        humanSection = extractHumanNotesSection(currentRaw);
      }

      const createdDate = (meta.created_at || new Date().toISOString()).split('T')[0];
      const updatedDate = (meta.updated_at || new Date().toISOString()).split('T')[0];
      const humanBlock = humanSection ? `\n${humanSection}\n` : '';

      const obsContent = `---
title: "${String(title).replace(/"/g, '\\"')}"
type: antigravity-memory
category: knowledge-item
origin_id: "${ki.originId}"
surface: "${ki.surface}"
ki_hash: "${kiHash}"
tags:
  - antigravity/memoria
  - antigravity/knowledge-base
created: ${createdDate}
updated: ${updatedDate}
---

# ${title}

> [!ABSTRACT] **Resumen de Conocimiento**
> ${summary}

## Artefactos y Referencias Técnicas

${artifactsMd || '*No se registraron artefactos adicionales.*'}
${humanBlock}
---
*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[00 Indice de Memoria]]
`;

      writeFileIfChanged(obsFile, obsContent);
      syncedMemories.push({ title, path: obsFile, summary, originId: ki.originId, surface: ki.surface, status: 'synced' });
    } catch (e) {}
  }

  // Include all existing vault memories
  if (fs.existsSync(memoriaFolder)) {
    const memFiles = fs.readdirSync(memoriaFolder).filter((f) => f.endsWith('.md') && !f.startsWith('00'));
    for (const f of memFiles) {
      const fullPath = path.join(memoriaFolder, f);
      const title = f.replace(/\.md$/, '');
      if (!syncedMemories.some((m) => m.title === title || sanitizeFilename(m.title) === title)) {
        try {
          const content = fs.readFileSync(fullPath, 'utf8');
          const sumMatch = content.match(/>\s*\[!(?:NOTE|ABSTRACT|INFO)\][^\r\n]*\r?\n>\s*([^\r\n]+)/i);
          const summary = sumMatch ? sumMatch[1].trim() : 'Sin resumen';
          syncedMemories.push({ title, path: fullPath, summary });
        } catch (e) {}
      }
    }
  }

  // Generate Memory Index Note
  const indexFile = path.join(memoriaFolder, '00 Indice de Memoria.md');
  let indexMd = `---
title: "Indice de Memoria de Antigravity"
type: antigravity-index
tags:
  - antigravity/indice
  - antigravity/memoria
updated: ${new Date().toISOString().split('T')[0]}
---

# Banco de Memoria & Knowledge Items

Total de memorias y bases de conocimiento registradas: **${syncedMemories.length}**

| Memoria / Proyecto | Resumen | Enlace Obsidian |
|---|---|---|
`;

  for (const m of syncedMemories) {
    const cleanSum = String(m.summary || 'Sin resumen').replace(/\|/g, '/').replace(/\r?\n/g, ' ').slice(0, 120);
    indexMd += `| **${m.title}** | ${cleanSum} | [[${sanitizeFilename(m.title)}]] |\n`;
  }

  indexMd += `\n---\n*Volver al:* [[00 Antigravity Hub]]\n`;
  writeFileIfChanged(indexFile, indexMd);

  return syncedMemories;
}

function syncVaultToKnowledge(vaultPath, ctx) {
  const { getAntigravityPaths, syncProjectsIndex, writeFileIfChanged } = ctx;
  const { knowledgeDir } = getAntigravityPaths();
  if (!fs.existsSync(knowledgeDir)) {
    fs.mkdirSync(knowledgeDir, { recursive: true });
  }

  const memoriaDir = path.join(vaultPath, '00_Agente', 'Memorias');
  const proyectosDir = path.join(vaultPath, '02_Proyectos');
  let exportedCount = 0;

  function processFile(filePath) {
    const content = fs.readFileSync(filePath, 'utf8');
    const base = path.basename(filePath, '.md');
    if (base.startsWith('00')) return;

    const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    let title = base;
    let summary = '';
    let originId = null;
    let category = '';
    let createdFromFm = null;
    let body = content;

    if (fmMatch) {
      body = content.slice(fmMatch[0].length).trim();
      const lines = fmMatch[1].split('\n');
      for (const l of lines) {
        const tm = l.match(/^title:\s*"?([^"\r\n]+)"?$/);
        if (tm && tm[1]) title = tm[1].trim();
        const om = l.match(/^origin_id:\s*"?([^"\r\n]+)"?$/);
        if (om && om[1]) originId = om[1].trim();
        const cm = l.match(/^category:\s*"?([^"\r\n]+)"?$/);
        if (cm && cm[1]) category = cm[1].trim().toLowerCase();
        const crm = l.match(/^created:\s*"?([^"\r\n]+)"?$/);
        if (crm && crm[1]) createdFromFm = crm[1].trim();
      }
    }

    // Never round-trip native Antigravity Knowledge Items back into knowledgeDir
    if (category === 'knowledge-item' && originId) {
      return;
    }

    const bqMatch = body.match(/>\s*\[!.*?\]\s*\*\*.*?\*\*\r?\n>\s*([^\r\n]+)/);
    if (bqMatch && bqMatch[1]) {
      summary = bqMatch[1].trim();
    } else {
      summary = body.replace(/#.*|\r?\n/g, ' ').slice(0, 220).trim() + '...';
    }

    const id = originId || sanitizeId(title) || sanitizeId(base);
    const targetDir = path.join(knowledgeDir, id);
    const artifactsDir = path.join(targetDir, 'artifacts');
    const metaPath = path.join(targetDir, 'metadata.json');
    const artifactPath = path.join(artifactsDir, `${base}.md`);
    const contentHash = sha256Short(`${title}\n${summary}\n${content}`);

    if (!fs.existsSync(artifactsDir)) fs.mkdirSync(artifactsDir, { recursive: true });

    let existingMeta = null;
    if (fs.existsSync(metaPath)) {
      try {
        existingMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch (e) {}
    }

    if (existingMeta && existingMeta.content_hash === contentHash && fs.existsSync(artifactPath)) {
      return;
    }

    let createdAt = existingMeta && existingMeta.created_at ? existingMeta.created_at : null;
    if (!createdAt && createdFromFm) {
      createdAt = /^\d{4}-\d{2}-\d{2}$/.test(createdFromFm) ? `${createdFromFm}T00:00:00.000Z` : createdFromFm;
    }
    if (!createdAt) {
      try {
        const st = fs.statSync(filePath);
        createdAt = (st.birthtimeMs > 0 ? st.birthtime : st.mtime).toISOString();
      } catch (e) {
        createdAt = new Date().toISOString();
      }
    }

    const meta = {
      title,
      summary,
      source: 'obsidian-vault',
      content_hash: contentHash,
      created_at: createdAt,
      updated_at: new Date().toISOString(),
      references: [],
    };

    writeFileIfChanged(metaPath, JSON.stringify(meta, null, 2));
    writeFileIfChanged(artifactPath, content);
    exportedCount++;
  }

  if (fs.existsSync(memoriaDir)) {
    for (const f of fs.readdirSync(memoriaDir)) {
      if (f.endsWith('.md')) processFile(path.join(memoriaDir, f));
    }
  }

  // Clean legacy individual project knowledge items to avoid prompt token waste
  try {
    const items = fs.readdirSync(knowledgeDir, { withFileTypes: true });
    for (const item of items) {
      if (!item.isDirectory()) continue;
      if (item.name.startsWith('proyecto-') && item.name !== 'proyectos-antigravity') {
        const metaPath = path.join(knowledgeDir, item.name, 'metadata.json');
        if (fs.existsSync(metaPath)) {
          try {
            const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            if (meta.source === 'obsidian-vault' || (meta.title && meta.title.startsWith('Proyecto:'))) {
              fs.rmSync(path.join(knowledgeDir, item.name), { recursive: true, force: true });
            }
          } catch (e) {}
        }
      }
    }
  } catch (e) {}

  // Export single consolidated Knowledge Item for projects while preserving created_at
  if (fs.existsSync(proyectosDir)) {
    const indexResult = syncProjectsIndex(vaultPath);
    const targetDir = path.join(knowledgeDir, 'proyectos-antigravity');
    const artifactsDir = path.join(targetDir, 'artifacts');
    const metaPath = path.join(targetDir, 'metadata.json');
    if (!fs.existsSync(artifactsDir)) fs.mkdirSync(artifactsDir, { recursive: true });

    let indexContent = '';
    if (indexResult.indexPath && fs.existsSync(indexResult.indexPath)) {
      indexContent = fs.readFileSync(indexResult.indexPath, 'utf8');
    }

    let prevCreatedAt = null;
    if (fs.existsSync(metaPath)) {
      try {
        const prev = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (prev && prev.created_at) prevCreatedAt = prev.created_at;
      } catch (e) {}
    }

    const idxHash = sha256Short(indexContent);
    const meta = {
      title: 'Proyectos Registrados — Antigravity',
      summary: 'Registro consolidado de proyectos vinculados en Antigravity con ruta, stack tecnológico y skills asociadas.',
      source: 'obsidian-vault',
      content_hash: idxHash,
      created_at: prevCreatedAt || new Date().toISOString(),
      updated_at: new Date().toISOString(),
      references: [],
    };

    writeFileIfChanged(metaPath, JSON.stringify(meta, null, 2));
    writeFileIfChanged(path.join(artifactsDir, '00 Indice de Proyectos.md'), indexContent);
  }

  return { exportedCount };
}

/**
 * Git-friendly team knowledge sync via <workspace>/.agents/knowledge/.
 * Exports project antipatterns/rules & team-tagged memories (share: team or tag: team)
 * and imports team notes committed by teammates into the local Obsidian vault.
 */
function syncTeamKnowledge(vaultPath, workspacePath, ctx, options = {}) {
  const {
    ensureVaultStructure,
    resolveWorkspaceRoot,
    sanitizeFilename,
    listProjectAntipatterns,
    writeFileIfChanged,
    buildContextManifest,
  } = ctx;

  ensureVaultStructure(vaultPath);
  const wsRoot = resolveWorkspaceRoot(workspacePath);
  if (!wsRoot || !fs.existsSync(wsRoot)) {
    throw new Error('Workspace invalido para sincronizacion de equipo.');
  }

  const projectName = (options.project || path.basename(wsRoot)).trim();
  const teamDir = path.join(wsRoot, '.agents', 'knowledge');
  const direction = (options.direction || 'both').toLowerCase(); // 'export' | 'import' | 'both'
  const memDir = path.join(vaultPath, '00_Agente', 'Memorias');

  const exported = [];
  const imported = [];

  if (direction === 'export' || direction === 'both') {
    if (!fs.existsSync(teamDir)) fs.mkdirSync(teamDir, { recursive: true });

    // 1. Export project antipatterns snapshot
    const aps = listProjectAntipatterns(vaultPath, projectName);
    if (aps.length > 0) {
      const apMd = [
        '---',
        `project: "${projectName}"`,
        'type: team-antipatterns',
        `updated: ${new Date().toISOString().split('T')[0]}`,
        '---',
        '',
        `# Antipatrones del Equipo — ${projectName}`,
        '',
        ...aps.map((a) => `- ${a}`),
        '',
      ].join('\n');
      const apFile = path.join(teamDir, 'ANTIPATTERNS.md');
      if (writeFileIfChanged(apFile, apMd)) exported.push('ANTIPATTERNS.md');
    }

    // 2. Export team-shared memories matching this project
    if (fs.existsSync(memDir)) {
      const projLow = projectName.toLowerCase();
      for (const f of fs.readdirSync(memDir)) {
        if (!f.endsWith('.md') || f.startsWith('00')) continue;
        const fp = path.join(memDir, f);
        try {
          const raw = fs.readFileSync(fp, 'utf8');
          const isTeam = /^share:\s*"?team"?/mi.test(raw) || /^\s*-\s*(?:team|equipo|shared)\s*$/mi.test(raw);
          if (!isTeam) continue;
          const projMatch = raw.match(/^project:\s*"?([^"\r\n]+)"?/m);
          const noteProj = projMatch ? projMatch[1].trim().toLowerCase() : '';
          if (noteProj && noteProj !== projLow) continue;

          const dest = path.join(teamDir, f);
          if (writeFileIfChanged(dest, raw)) exported.push(f);
        } catch (e) {}
      }
    }
  }

  if ((direction === 'import' || direction === 'both') && fs.existsSync(teamDir)) {
    for (const f of fs.readdirSync(teamDir)) {
      if (!f.endsWith('.md') || f.toUpperCase() === 'ANTIPATTERNS.MD' || f.toUpperCase() === 'README.MD') continue;
      const src = path.join(teamDir, f);
      const dest = path.join(memDir, sanitizeFilename(f.replace(/\.md$/, '')) + '.md');
      try {
        const raw = fs.readFileSync(src, 'utf8');
        let normalized = raw;
        if (!/^---[\s\S]*?---/.test(raw)) {
          const title = f.replace(/\.md$/, '');
          normalized = `---\ntitle: "${title}"\ntype: antigravity-memory\ncategory: team\nproject: "${projectName}"\nshare: team\ntags:\n  - team\n  - ${sanitizeId(projectName)}\n---\n\n${raw}`;
        }
        const shouldImport = !fs.existsSync(dest) || fs.statSync(src).mtimeMs > fs.statSync(dest).mtimeMs;
        if (shouldImport && writeFileIfChanged(dest, normalized)) {
          imported.push(path.basename(dest));
        }
      } catch (e) {}
    }
  }

  if (imported.length > 0 && typeof buildContextManifest === 'function') {
    buildContextManifest(vaultPath);
  }

  return {
    status: 'ok',
    project: projectName,
    teamDir,
    exported,
    imported,
  };
}

module.exports = {
  sha256Short,
  collectNativeKnowledgeItems,
  listNativeKnowledgeItems,
  syncKnowledgeToVault,
  syncVaultToKnowledge,
  syncTeamKnowledge,
};
