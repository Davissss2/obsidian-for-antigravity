#!/usr/bin/env node
/**
 * Antigravity Stop Lifecycle Hook — Zero-Spam Automatic Session Checkpointing
 *
 * Fires when the agent loop finishes a turn (terminationReason === "NO_TOOL_CALL").
 * - ALWAYS emits {} (never blocks termination, 0 tokens injected).
 * - Only writes a compact daily milestone in 03_Sesiones/YYYY-MM-DD - <project>.md when
 *   the current turn actually modified workspace files (edit_file / write_file / apply_edits)
 *   and did not already save a manual obsidian_session checkpoint.
 * - Throttled (min 10 min unless edited file set changed) to guarantee zero spam.
 */

const fs = require('fs');
const path = require('path');
const workspaceRouter = require('./workspace-router');
const fastCtx = require('./project-context-fast');

const EDIT_TOOL_RE = /^(?:edit_file|write_file|replace_file_content|multi_replace_file_content|mcp_agy-fast_fast_apply_edits)$/i;
const MIN_CHECKPOINT_INTERVAL_MS = 10 * 60 * 1000;

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function readStdin(timeoutMs = 500) {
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
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => { clearTimeout(timer); finish(); });
    process.stdin.on('error', () => { clearTimeout(timer); finish(); });
    try {
      if (process.stdin.isTTY) { clearTimeout(timer); finish(); }
    } catch (e) {}
  });
}

function unquote(val) {
  if (typeof val !== 'string') return '';
  const s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith('[') && s.endsWith(']')) || (s.startsWith('{') && s.endsWith('}'))) {
    try {
      const parsed = JSON.parse(s);
      return typeof parsed === 'string' ? parsed : parsed;
    } catch (e) {}
  }
  return s;
}

function extractEditedFilesFromCall(tc, filesSet) {
  if (!tc || !tc.args || typeof tc.args !== 'object') return;
  const args = tc.args;
  for (const key of ['Path', 'path', 'TargetFile', 'targetFile', 'file_path']) {
    if (args[key]) {
      const v = unquote(String(args[key]));
      if (typeof v === 'string' && v.trim()) {
        filesSet.add(path.basename(v.trim()));
      }
    }
  }
  if (args.edits) {
    const edits = typeof args.edits === 'string' ? unquote(args.edits) : args.edits;
    if (Array.isArray(edits)) {
      for (const e of edits) {
        if (e && typeof e.path === 'string' && e.path.trim()) {
          filesSet.add(path.basename(e.path.trim()));
        }
      }
    }
  }
}

function analyzeLatestTurn(transcriptPath, lastStepIdx) {
  const result = { editedFiles: [], manualSessionSaved: false, maxStepIdx: lastStepIdx || 0 };
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return result;

  try {
    const raw = fs.readFileSync(transcriptPath, 'utf8');
    const lines = raw.split(/\r?\n/).filter((l) => l && l.trim());
    const entries = [];
    for (const line of lines) {
      try {
        entries.push(JSON.parse(line));
      } catch (e) {}
    }

    // Find start of current turn (last USER_INPUT step)
    let turnStart = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i] && entries[i].type === 'USER_INPUT') {
        turnStart = i;
        break;
      }
    }

    const filesSet = new Set();
    for (let i = turnStart; i < entries.length; i++) {
      const ent = entries[i];
      if (!ent || typeof ent !== 'object') continue;
      if (typeof ent.step_index === 'number') {
        result.maxStepIdx = Math.max(result.maxStepIdx, ent.step_index);
        if (lastStepIdx && ent.step_index <= lastStepIdx) continue;
      }
      const calls = [];
      if (Array.isArray(ent.tool_calls)) calls.push(...ent.tool_calls);
      if (ent.toolCall && typeof ent.toolCall === 'object') calls.push(ent.toolCall);

      for (const tc of calls) {
        if (!tc || !tc.name) continue;
        const n = String(tc.name).trim();
        if (n === 'obsidian_session' || (n === 'call_mcp_tool' && String(unquote(tc.args && tc.args.ToolName)).includes('obsidian_session'))) {
          result.manualSessionSaved = true;
        }
        if (EDIT_TOOL_RE.test(n)) {
          extractEditedFilesFromCall(tc, filesSet);
        }
      }
    }

    result.editedFiles = [...filesSet].slice(0, 8);
  } catch (e) {}
  return result;
}

function appendAutoCheckpoint(vaultPath, projectName, summary, editedFiles) {
  const sesDir = path.join(vaultPath, '03_Sesiones');
  if (!fs.existsSync(sesDir)) fs.mkdirSync(sesDir, { recursive: true });

  const now = new Date();
  const dateStr = now.toISOString().split('T')[0];
  const timeStr = now.toTimeString().slice(0, 5);
  const safeProj = String(projectName || 'General').replace(/[\\/:*?"<>|]/g, '-').trim();
  const filePath = path.join(sesDir, `${dateStr} - ${safeProj}.md`);

  const cleanSum = String(summary || 'Cambios en workspace')
    .replace(/[\r\n]+/g, ' ')
    .replace(/["`]/g, "'")
    .trim()
    .slice(0, 110);
  const filesLine = editedFiles.length > 0 ? `- Archivos editados: ${editedFiles.map((f) => `\`${f}\``).join(', ')}` : '';
  const milestoneBlock = `\n## ${timeStr} — ${cleanSum}\n${filesLine}\n`;

  if (fs.existsSync(filePath)) {
    let existing = fs.readFileSync(filePath, 'utf8');
    const updatedLine = `updated: ${dateStr}`;
    if (/^updated:\s*[^\r\n]+/m.test(existing)) {
      existing = existing.replace(/^updated:\s*[^\r\n]+/m, updatedLine);
    }
    const footerMarker = '\n---\n*Conexiones del Grafo:*';
    const footerIdx = existing.lastIndexOf(footerMarker);
    if (footerIdx !== -1) {
      existing = existing.slice(0, footerIdx) + milestoneBlock + existing.slice(footerIdx);
    } else {
      existing = existing.trimEnd() + '\n' + milestoneBlock;
    }
    fs.writeFileSync(filePath, existing, 'utf8');
  } else {
    const content = [
      '---',
      `title: "Sesión ${dateStr} — ${safeProj}"`,
      'type: antigravity-session',
      `project: "${safeProj}"`,
      `summary: "${cleanSum}"`,
      `date: ${dateStr}`,
      `updated: ${dateStr}`,
      'tags:',
      '  - antigravity/sesion',
      '  - antigravity/auto-checkpoint',
      '---',
      '',
      `# Sesión de Trabajo: ${safeProj} (${dateStr})`,
      milestoneBlock.trimEnd(),
      '',
      '---',
      `*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[00 Indice de Sesiones]] | [[${safeProj}]]`,
      '',
    ].join('\n');
    fs.writeFileSync(filePath, content, 'utf8');
  }

  return filePath;
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw || !raw.trim()) { emit({}); return; }
    const payload = JSON.parse(raw.trim());

    // Only checkpoint on normal completed turns
    if (payload.terminationReason && payload.terminationReason !== 'NO_TOOL_CALL') {
      emit({});
      return;
    }
    if (payload.continuationActive) {
      emit({});
      return;
    }

    const wsCandidates = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
    const workspacePath = (wsCandidates[0] && typeof wsCandidates[0] === 'string')
      ? wsCandidates[0]
      : (typeof payload.cwd === 'string' ? payload.cwd : '');
    if (!workspacePath) { emit({}); return; }

    let route = null;
    try {
      route = workspaceRouter.resolveWorkspaceRoute(workspacePath);
    } catch (e) {}
    if (route && route.matched && route.obsidianContext === false) {
      emit({});
      return;
    }

    const vaultPath = fastCtx.resolveVaultFast();
    if (!vaultPath) { emit({}); return; }

    const convId = payload.conversationId || 'default';
    const state = workspaceRouter.loadHookState(convId);
    const turn = analyzeLatestTurn(payload.transcriptPath, state.lastCheckpointStepIdx || 0);

    // Zero-spam gate: only record if workspace files were edited and no manual session save occurred
    if (turn.manualSessionSaved || turn.editedFiles.length === 0) {
      emit({});
      return;
    }

    const filesHash = workspaceRouter.simpleHash(turn.editedFiles.slice().sort().join(','));
    const nowMs = Date.now();
    const tooSoon = state.lastCheckpointAt && (nowMs - state.lastCheckpointAt < MIN_CHECKPOINT_INTERVAL_MS);
    if (tooSoon && state.lastCheckpointFilesHash === filesHash) {
      emit({});
      return;
    }

    const projInfo = fastCtx.resolveProjectForWorkspace(vaultPath, { workspacePath });
    const projectName = projInfo.projectName || path.basename(path.resolve(workspacePath));
    const userPrompt = typeof payload.lastUserInput === 'string' ? payload.lastUserInput.trim() : '';
    const summary = userPrompt
      ? `${userPrompt.slice(0, 90)} (${turn.editedFiles.slice(0, 3).join(', ')})`
      : `Edicion de ${turn.editedFiles.slice(0, 4).join(', ')}`;

    appendAutoCheckpoint(vaultPath, projectName, summary, turn.editedFiles);

    state.lastCheckpointStepIdx = turn.maxStepIdx;
    state.lastCheckpointAt = nowMs;
    state.lastCheckpointFilesHash = filesHash;
    workspaceRouter.saveHookState(convId, state);

    emit({});
  } catch (e) {
    emit({});
  }
}

main();
