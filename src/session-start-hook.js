#!/usr/bin/env node
/**
 * Antigravity SessionStart Lifecycle Hook — Obsidian Second Brain
 * Compatible with Antigravity App (2.0), Antigravity IDE, and Antigravity CLI.
 *
 * Reads hook payload from stdin ({ workspacePaths, cwd, ... }) and injects ONE
 * ultra-compact project-scoped context snapshot (<175 tokens) at session start.
 * Always fails open returning {} so it never blocks conversation startup.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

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

async function main() {
  try {
    const raw = await readStdin();
    let payload = {};
    if (raw && raw.trim()) {
      try {
        payload = JSON.parse(raw.trim());
      } catch (e) {}
    }

    const vaultPath = resolveVaultFast();
    if (!vaultPath) {
      emit({});
      return;
    }

    const wsCandidates = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
    const workspacePath = (wsCandidates[0] && typeof wsCandidates[0] === 'string')
      ? wsCandidates[0]
      : (typeof payload.cwd === 'string' ? payload.cwd : '');

    if (!workspacePath) {
      emit({});
      return;
    }

    // Load ultra-lightweight snapshot helper (<5KB) instead of 200KB sync-engine monolith
    let snapshotFn = null;
    try {
      const fastCtx = require('./project-context-fast');
      if (typeof fastCtx.getProjectContextSnapshotFast === 'function') {
        snapshotFn = fastCtx.getProjectContextSnapshotFast;
      }
    } catch (e) {}

    if (!snapshotFn) {
      const syncEngine = require('./sync-engine');
      if (typeof syncEngine.getProjectContextSnapshot === 'function') {
        snapshotFn = syncEngine.getProjectContextSnapshot;
      }
    }

    if (!snapshotFn) {
      emit({});
      return;
    }

    const snapshot = snapshotFn(vaultPath, {
      workspacePath,
      maxChars: 680,
    });

    if (!snapshot || !snapshot.text || !snapshot.hasProjectData) {
      emit({});
      return;
    }

    emit({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: snapshot.text,
          },
        },
      ],
    });
  } catch (e) {
    emit({});
  }
}

main();
