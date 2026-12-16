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

const path = require('path');

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function readStdin(timeoutMs = 700) {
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

    const vaultPath = skipObsidianCtx ? null : fastCtx.resolveVaultFast();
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
