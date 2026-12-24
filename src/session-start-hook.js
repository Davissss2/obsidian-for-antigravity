#!/usr/bin/env node
/**
 * Antigravity SessionStart Lifecycle Hook — Obsidian Second Brain
 * Compatible with Antigravity App (2.0), Antigravity IDE, and Antigravity CLI.
 *
 * Reads hook payload from stdin ({ workspacePaths, cwd, ... }) and injects ONE
 * compact project-scoped context snapshot (stack, last session, mandatory rules,
 * antipatterns, recent project memories, skills, and workspace-router directives).
 * Always fails open returning {} so it never blocks conversation startup.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

function checkDailySkillBloatNudge(vaultPath) {
  if (!vaultPath) return '';
  try {
    const stateDir = process.env.OBSIDIAN_HOOK_STATE_DIR || path.join(os.tmpdir(), 'ag-obsi-hooks');
    const marker = path.join(stateDir, '.last_hygiene_warn');
    const now = Date.now();
    if (fs.existsSync(marker)) {
      const mtime = fs.statSync(marker).mtimeMs;
      if (now - mtime < 24 * 60 * 60 * 1000) return '';
    }
    const skillsDir = path.join(vaultPath, '01_Skills');
    if (!fs.existsSync(skillsDir)) return '';
    const heavy = [];
    let totalBytes = 0;
    for (const f of fs.readdirSync(skillsDir)) {
      if (!f.endsWith('.md') || f.startsWith('00')) continue;
      try {
        const st = fs.statSync(path.join(skillsDir, f));
        if (st.size >= 15360) {
          heavy.push({ name: f.replace(/\.md$/, ''), size: st.size });
          totalBytes += st.size;
        }
      } catch (e) {}
    }
    if (heavy.length === 0) return '';
    heavy.sort((a, b) => b.size - a.size);
    if (!fs.existsSync(stateDir)) fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(marker, String(now), 'utf8');
    const approxK = Math.round(totalBytes / 4000);
    const topNames = heavy.slice(0, 3).map((h) => h.name).join(', ');
    return `Hygiene cuota: ${heavy.length} skill(s) >15KB (~${approxK}k tok: ${topNames}) -> usa obsidian_read(skill=..., section=...) u obsidian_admin(action="compact_skill").`;
  } catch (e) {
    return '';
  }
}

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function readStdin(timeoutMs = 350) {
  return new Promise((resolve) => {
    let data = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(data);
    };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => {
      clearTimeout(timer);
      finish();
    });
    process.stdin.on('error', () => {
      clearTimeout(timer);
      finish();
    });
    try {
      if (process.stdin.isTTY) {
        clearTimeout(timer);
        finish();
      }
    } catch (e) {}
  });
}

async function main() {
  try {
    const raw = await readStdin();
    let payload = {};
    if (raw && raw.trim()) {
      try {
        payload = JSON.parse(raw.trim());
      } catch (e) {}
    }

    const wsCandidates = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
    const workspacePath = (wsCandidates[0] && typeof wsCandidates[0] === 'string')
      ? wsCandidates[0]
      : (typeof payload.cwd === 'string' ? payload.cwd : '');

    if (!workspacePath) {
      emit({});
      return;
    }

    const fastCtx = require('./project-context-fast');

    // Fast workspace routing check (<1ms): mandatory skills, readAllSkills, hook hints, and opt-out
    let route = null;
    let requiredFiles = [];
    try {
      const workspaceRouter = require('./workspace-router');
      if (typeof workspaceRouter.resolveWorkspaceRoute === 'function') {
        route = workspaceRouter.resolveWorkspaceRoute(workspacePath);
        if (route && route.matched && typeof workspaceRouter.resolveRequiredSkillFiles === 'function') {
          requiredFiles = workspaceRouter.resolveRequiredSkillFiles(workspacePath, route);
        }
      }
    } catch (e) {}

    const settings = fastCtx.loadBridgeSettingsFast();
    const skipObsidianCtx = !settings.sessionStartEnabled || !!(route && route.matched && route.obsidianContext === false);
    const routeLines = [];
    if (route && route.matched) {
      if (requiredFiles.length > 0) {
        const prefix = route.enforceSkillRead
          ? 'Skills obligatorias (bloqueo antes de editar, leer con read_file): '
          : 'Skills obligatorias (leer antes de actuar): ';
        const formatted = (route.readAllSkills || route.enforceSkillRead)
          ? requiredFiles.slice(0, 6).map((s) => (s.path ? `${s.name} (${s.path})` : s.name)).join(', ')
          : requiredFiles.slice(0, 6).map((s) => s.name).join(', ');
        routeLines.push(prefix + formatted);
      }
      if (Array.isArray(route.hookHints) && route.hookHints.length > 0) {
        routeLines.push(`Hook proyecto: ${route.hookHints.join(' | ').slice(0, 200)}`);
      }
    }

    const vaultPath = skipObsidianCtx ? null : fastCtx.resolveVaultFast(settings);
    const routeBlock = routeLines.join('\n');
    const maxTotalChars = routeBlock ? Math.max(settings.sessionStartMaxChars, 1100) : settings.sessionStartMaxChars;
    // Reserve full space for routeBlock so mandatory skills & hookHint are never clipped
    const snapBudget = routeBlock ? Math.max(420, maxTotalChars - routeBlock.length - 2) : maxTotalChars;

    let snapshotText = '';
    if (vaultPath && !skipObsidianCtx) {
      const snapshot = fastCtx.getProjectContextSnapshotFast(vaultPath, {
        workspacePath,
        maxChars: snapBudget,
        memoriesLimit: settings.memoriesLimit,
        includeCoreMemory: settings.tokenProfile !== 'ultra',
      });
      if (snapshot && snapshot.text && snapshot.hasProjectData) {
        snapshotText = snapshot.text;
      }
    }

    const parts = [];
    if (snapshotText) {
      parts.push(snapshotText);
    } else if (routeBlock) {
      parts.push(`[Workspace Scope: ${path.basename(path.resolve(workspacePath))}]`);
    }
    if (routeBlock) parts.push(routeBlock);
    const hygieneNudge = (vaultPath && !skipObsidianCtx) ? checkDailySkillBloatNudge(vaultPath) : '';
    if (hygieneNudge) parts.push(hygieneNudge);

    if (parts.length === 0) {
      emit({});
      return;
    }

    let finalText = parts.join('\n');
    if (finalText.length > maxTotalChars) {
      if (routeBlock && routeBlock.length < maxTotalChars - 60) {
        const allowedSnap = maxTotalChars - routeBlock.length - 5;
        const head = (snapshotText || `[Workspace Scope: ${path.basename(path.resolve(workspacePath))}]`)
          .slice(0, Math.max(40, allowedSnap))
          .trimEnd() + '...';
        finalText = `${head}\n${routeBlock}`;
      } else {
        finalText = finalText.slice(0, maxTotalChars - 3).trimEnd() + '...';
      }
    }

    emit({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: finalText,
          },
        },
      ],
    });
  } catch (e) {
    emit({});
  }
}

main();
