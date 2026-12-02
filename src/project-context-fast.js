const fs = require('fs');
const path = require('path');

/**
 * Ultra-lightweight Project Context Snapshot (<5KB) for SessionStart hook.
 * Avoids loading the 200KB sync-engine monolith on every conversation start.
 */

function sanitizeFilename(name) {
  return String(name || '').replace(/[\\/:*?"<>|]/g, '-').trim();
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

function listProjectAntipatternsFast(vaultPath, projectName) {
  const candidates = getProjectCandidateFiles(vaultPath, projectName);
  const seen = new Set();
  const out = [];
  for (const noteFile of candidates) {
    if (!fs.existsSync(noteFile)) continue;
    try {
      const content = fs.readFileSync(noteFile, 'utf8');
      const match = content.match(/##\s*Anti-?Patrones y Trampas Prohibidas[^\r\n]*\r?\n([\s\S]*?)(?:---|\n##|$)/i);
      if (!match) continue;
      for (const l of match[1].split(/\r?\n/)) {
        const trimmed = l.trim();
        if (!trimmed.startsWith('-') || trimmed.includes('<!--')) continue;
        const clean = trimmed.replace(/^-\s*(\*\*[^*]+\*\*:?)?/, '').trim();
        if (clean && !seen.has(clean)) {
          seen.add(clean);
          out.push(clean);
        }
      }
    } catch (e) {}
  }
  return out;
}

function getProjectContextSnapshotFast(vaultPath, options = {}) {
  const maxChars = typeof options.maxChars === 'number' && options.maxChars > 0 ? options.maxChars : 680;
  const wsRoot = options.workspacePath ? resolveWorkspaceRoot(options.workspacePath) : null;
  let projectName = (options.project || '').trim();

  const projDir = path.join(vaultPath, '02_Proyectos');
  let archFile = null;
  if (fs.existsSync(projDir)) {
    const entries = fs.readdirSync(projDir, { withFileTypes: true });
    if (!projectName && wsRoot) {
      const resolvedWsLower = path.resolve(wsRoot).toLowerCase();
      for (const ent of entries) {
        if (ent.name.startsWith('00') || ent.name.startsWith('.')) continue;
        const cand = ent.isDirectory() ? path.join(projDir, ent.name, 'ARCHITECTURE.md') : path.join(projDir, ent.name);
        if (!fs.existsSync(cand)) continue;
        try {
          const txt = fs.readFileSync(cand, 'utf8');
          const m = txt.match(/\*\*Ruta local\*\*:\s*`([^`]+)`/i);
          if (m && path.resolve(m[1]).toLowerCase() === resolvedWsLower) {
            projectName = ent.name.replace(/\.md$/, '');
            archFile = cand;
            break;
          }
        } catch (e) {}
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
  if (!projectName) return { project: null, hasProjectData: false, text: '' };

  const lines = [`[Obsidian Context: ${projectName}]`];
  let hasProjectData = false;

  if (archFile && fs.existsSync(archFile)) {
    try {
      const archTxt = fs.readFileSync(archFile, 'utf8');
      const stackM = archTxt.match(/\*\*Stack\*\*:\s*([^\r\n]+)/i);
      if (stackM) {
        lines.push(`Stack: ${stackM[1].replace(/[`*]/g, '').trim().slice(0, 100)}`);
        hasProjectData = true;
      }
    } catch (e) {}
  }

  const antipatterns = listProjectAntipatternsFast(vaultPath, projectName).slice(0, 4);
  if (antipatterns.length > 0) {
    lines.push(`Antipatrones: ${antipatterns.map((a) => a.slice(0, 90)).join(' | ')}`);
    hasProjectData = true;
  }

  const sesDir = path.join(vaultPath, '03_Sesiones');
  if (fs.existsSync(sesDir)) {
    try {
      const pLower = projectName.toLowerCase();
      const sesFiles = fs.readdirSync(sesDir)
        .filter((f) => f.endsWith('.md') && !f.startsWith('00'))
        .map((f) => {
          const fp = path.join(sesDir, f);
          return { f, fp, mtime: fs.statSync(fp).mtimeMs, nameMatch: f.toLowerCase().includes(pLower) };
        })
        .sort((a, b) => (b.nameMatch - a.nameMatch) || (b.mtime - a.mtime));

      for (const sf of sesFiles) {
        const c = fs.readFileSync(sf.fp, 'utf8');
        const mP = c.match(/^project:\s*["']?([^"'\r\n]+)["']?/m);
        const matchesProj = (mP && mP[1].trim().toLowerCase() === pLower) || sf.nameMatch;
        if (!matchesProj) continue;
        const sumM = c.match(/##\s*\d{2}:\d{2}\s*[—–-]\s*([^\r\n]+)/) || c.match(/^summary:\s*["']?([^"'\r\n]+)["']?/m);
        if (sumM) {
          lines.push(`Ultima sesion (${sf.f.slice(0, 10)}): ${sumM[1].trim().slice(0, 120)}`);
          hasProjectData = true;
        }
        break;
      }
    } catch (e) {}
  }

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
    hasProjectData,
    text,
  };
}

module.exports = {
  getProjectContextSnapshotFast,
  listProjectAntipatternsFast,
  resolveWorkspaceRoot,
};
