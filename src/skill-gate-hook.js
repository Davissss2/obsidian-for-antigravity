#!/usr/bin/env node
/**
 * Antigravity PreToolUse Lifecycle Hook — Mandatory Skill Read Gate
 *
 * Matcher: edit_file|write_file|replace_file_content|multi_replace_file_content|mcp_agy-fast_fast_apply_edits
 * - 0ms overhead on read/search tools (matcher only fires on write/edit tools).
 * - Returns { decision: 'allow' } immediately when workspace route does not set enforceSkillRead: true.
 * - When enforceSkillRead: true, parses real Antigravity transcript.jsonl (PLANNER_RESPONSE.tool_calls
 *   with JSON-stringified Windows args) and legacy toolCall entries to verify required SKILL.md files
 *   were actually read before allowing edits outside .agents/.
 * - Always fails open returning { decision: 'allow' } on unexpected errors.
 */

const fs = require('fs');
const workspaceRouter = require('./workspace-router');

const READ_TOOL_NAME_RE = /^(?:read_file|view_file|read_slices|mcp_agy-fast_fast_read_slices|skill_get|call_mcp_tool)$/i;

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

function isEditingAgentsConfig(toolCall) {
  if (!toolCall || !toolCall.args || typeof toolCall.args !== 'object') return false;
  const args = toolCall.args;
  const targets = [];
  for (const key of ['Path', 'path', 'TargetFile', 'targetFile', 'file_path']) {
    if (typeof args[key] === 'string') targets.push(args[key]);
  }
  if (Array.isArray(args.edits)) {
    for (const e of args.edits) {
      if (e && typeof e.path === 'string') targets.push(e.path);
    }
  }
  if (targets.length === 0) return false;
  return targets.every((t) => /(?:^|[\\/])\.agents(?:[\\/]|$)/i.test(String(t)));
}

function unquoteJsonString(val) {
  if (typeof val !== 'string') return '';
  let s = val.trim();
  // Real Antigravity transcript.jsonl double-JSON-encodes tool_calls args values
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
    try {
      const parsed = JSON.parse(s);
      if (typeof parsed === 'string') return parsed;
      return JSON.stringify(parsed);
    } catch (e) {}
  }
  return s;
}

function normalizePathText(str) {
  return String(str || '')
    .replace(/\\\\+/g, '/')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .toLowerCase();
}

function collectStringsFromArgs(args, out = []) {
  if (!args) return out;
  if (typeof args === 'string') {
    const unq = unquoteJsonString(args);
    out.push(unq);
    return out;
  }
  if (Array.isArray(args)) {
    for (const item of args) collectStringsFromArgs(item, out);
    return out;
  }
  if (typeof args === 'object') {
    for (const val of Object.values(args)) {
      collectStringsFromArgs(val, out);
    }
  }
  return out;
}

function matchToolCallAgainstSkills(toolCall, requiredSkills, readSet) {
  if (!toolCall || typeof toolCall !== 'object') return;
  const name = String(toolCall.name || '').trim();
  if (!READ_TOOL_NAME_RE.test(name)) return;

  // For call_mcp_tool, only count skill_get / fast_read_slices
  if (name.toLowerCase() === 'call_mcp_tool') {
    const tName = unquoteJsonString(toolCall.args && (toolCall.args.ToolName || toolCall.args.toolName || '')).toLowerCase();
    if (tName !== 'skill_get' && tName !== 'read_slices' && tName !== 'fast_read_slices') return;
  }

  const rawStrings = collectStringsFromArgs(toolCall.args || {});
  if (rawStrings.length === 0) return;

  const normBlobs = rawStrings.map(normalizePathText);

  for (const req of requiredSkills) {
    if (readSet.has(req.name)) continue;
    const nLower = req.name.toLowerCase();
    const reqPathNorm = req.path ? normalizePathText(req.path) : '';

    for (const blob of normBlobs) {
      if (
        blob.includes(`/${nLower}/skill.md`)
        || blob === nLower
        || blob.includes(`"skill_name":"${nLower}"`)
        || blob.includes(`"skill_name": "${nLower}"`)
        || (reqPathNorm && blob.includes(reqPathNorm))
      ) {
        readSet.add(req.name);
        break;
      }
    }
  }
}

function collectReadSkillsFromTranscript(transcriptPath, requiredSkills) {
  const readSet = new Set();
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return readSet;
  try {
    const raw = fs.readFileSync(transcriptPath, 'utf8');
    const lines = raw.split(/\r?\n/);

    for (const line of lines) {
      if (!line || !line.trim()) continue;
      // Fast pre-filter before JSON.parse: must reference a tool call
      if (!line.includes('tool_calls') && !line.includes('toolCall')) continue;

      let entry = null;
      try {
        entry = JSON.parse(line);
      } catch (e) {
        continue;
      }
      if (!entry || typeof entry !== 'object') continue;

      // Never treat SYSTEM_MESSAGE / USER_INPUT / hook injections as actual skill reads
      if (entry.type === 'SYSTEM_MESSAGE' || entry.type === 'USER_INPUT' || entry.systemMessage) {
        continue;
      }

      if (Array.isArray(entry.tool_calls)) {
        for (const tc of entry.tool_calls) {
          matchToolCallAgainstSkills(tc, requiredSkills, readSet);
        }
      }
      if (entry.toolCall && typeof entry.toolCall === 'object') {
        matchToolCallAgainstSkills(entry.toolCall, requiredSkills, readSet);
      }
    }
  } catch (e) {}
  return readSet;
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw || !raw.trim()) { emit({ decision: 'allow' }); return; }
    const payload = JSON.parse(raw.trim());

    const wsCandidates = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
    const workspacePath = (wsCandidates[0] && typeof wsCandidates[0] === 'string')
      ? wsCandidates[0]
      : (typeof payload.cwd === 'string' ? payload.cwd : '');

    if (!workspacePath) { emit({ decision: 'allow' }); return; }

    const route = workspaceRouter.resolveWorkspaceRoute(workspacePath);
    if (!route || !route.matched || !route.enforceSkillRead) {
      emit({ decision: 'allow' });
      return;
    }

    // Never block edits that manage .agents/ itself
    if (isEditingAgentsConfig(payload.toolCall)) {
      emit({ decision: 'allow' });
      return;
    }

    const required = workspaceRouter.resolveRequiredSkillFiles(workspacePath, route)
      .filter((s) => !!s.path);
    if (required.length === 0) {
      emit({ decision: 'allow' });
      return;
    }

    const convId = payload.conversationId || 'default';
    const state = workspaceRouter.loadHookState(convId);
    const readSet = new Set(state.readSkills || []);
    const beforeSize = readSet.size;

    const fromTranscript = collectReadSkillsFromTranscript(payload.transcriptPath, required);
    for (const name of fromTranscript) readSet.add(name);

    if (readSet.size > beforeSize) {
      state.readSkills = [...readSet];
      workspaceRouter.saveHookState(convId, state);
    }

    const missing = required.filter((s) => !readSet.has(s.name));
    if (missing.length === 0) {
      emit({ decision: 'allow' });
      return;
    }

    const list = missing.slice(0, 5).map((s) => `${s.name} (${s.path})`).join(', ');
    emit({
      decision: 'deny',
      reason: `Regla del proyecto (enforceSkillRead): lee primero con read_file las skills obligatorias antes de editar -> ${list}`,
    });
  } catch (e) {
    emit({ decision: 'allow' });
  }
}

main();
