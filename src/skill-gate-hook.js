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
const os = require('os');
const path = require('path');

const READ_TOOL_NAME_RE = /^(?:read_file|view_file|read_slices|mcp_agy-fast_fast_read_slices|obsidian_read|obsidian_skill|obsidian_skill_get|skill_get|call_mcp_tool)$/i;
const MCP_READ_SKILL_TOOL_RE = /^(?:obsidian_read|obsidian_skill|obsidian_skill_get|skill_get|read_slices|fast_read_slices)$/i;
const MCP_EDIT_TOOL_RE = /^(?:apply_edits|fast_apply_edits|edit_file|write_file)$/i;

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

function extractSkillAction(toolCall, isCallMcp) {
  if (!toolCall || !toolCall.args || typeof toolCall.args !== 'object') return '';
  let source = toolCall.args;
  if (isCallMcp) {
    const rawArgs = source.Arguments ?? source.arguments;
    if (typeof rawArgs === 'string') {
      try {
        const parsed = JSON.parse(unquoteJsonString(rawArgs));
        if (parsed && typeof parsed === 'object') source = parsed;
      } catch (e) {}
    } else if (rawArgs && typeof rawArgs === 'object') {
      source = rawArgs;
    }
  }
  const act = source.action ?? source.Action;
  return act ? unquoteJsonString(String(act)).toLowerCase() : '';
}

function matchToolCallAgainstSkills(toolCall, requiredSkills, readSet) {
  if (!toolCall || typeof toolCall !== 'object') return;
  const name = String(toolCall.name || '').trim();
  if (!READ_TOOL_NAME_RE.test(name)) return;

  const lowerName = name.toLowerCase();
  // For call_mcp_tool, only count obsidian_skill(get) / obsidian_skill_get / skill_get / read_slices
  if (lowerName === 'call_mcp_tool') {
    const tName = unquoteJsonString(toolCall.args && (toolCall.args.ToolName || toolCall.args.toolName || '')).toLowerCase();
    if (!MCP_READ_SKILL_TOOL_RE.test(tName)) return;
    if (tName === 'obsidian_skill' && extractSkillAction(toolCall, true) === 'save') return;
  } else if (lowerName === 'obsidian_skill') {
    if (extractSkillAction(toolCall, false) === 'save') return;
  }

  // Guard against tiny 1-5 line partial peeks masquerading as full skill read
  if (name.toLowerCase() === 'read_file' || name.toLowerCase() === 'view_file') {
    const startRaw = Number(unquoteJsonString(String(toolCall.args && (toolCall.args.StartLine ?? toolCall.args.startLine ?? ''))));
    const endRaw = Number(unquoteJsonString(String(toolCall.args && (toolCall.args.EndLine ?? toolCall.args.endLine ?? ''))));
    if (Number.isFinite(startRaw) && Number.isFinite(endRaw) && endRaw > 0 && (endRaw - startRaw) < 5) {
      return;
    }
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
        || blob.includes(`"skill":"${nLower}"`)
        || blob.includes(`"skill": "${nLower}"`)
        || (reqPathNorm && blob.includes(reqPathNorm))
      ) {
        readSet.add(req.name);
        break;
      }
    }
  }
}

function collectReadSkillsFromTranscript(transcriptPath, requiredSkills, startOffset = 0) {
  const readSet = new Set();
  let nextOffset = startOffset;
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return { readSet, nextOffset };
  try {
    const stat = fs.statSync(transcriptPath);
    const offset = (startOffset > 0 && startOffset <= stat.size) ? startOffset : 0;
    if (offset >= stat.size) return { readSet, nextOffset: stat.size };

    const fd = fs.openSync(transcriptPath, 'r');
    let raw = '';
    try {
      const len = stat.size - offset;
      const buf = Buffer.allocUnsafe(len);
      const bytesRead = fs.readSync(fd, buf, 0, len, offset);
      raw = buf.toString('utf8', 0, bytesRead);
      nextOffset = offset + bytesRead;
    } finally {
      fs.closeSync(fd);
    }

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
  return { readSet, nextOffset };
}

function hasAnySkillGateConfigured() {
  try {
    const routesPath = path.join(os.homedir(), '.gemini', 'config', 'workspace-routes.json');
    if (!fs.existsSync(routesPath)) return false;
    const raw = fs.readFileSync(routesPath, 'utf8');
    return /"(?:enforceSkillRead|enforceBeforeEdit)"\s*:\s*true/.test(raw);
  } catch (e) {
    return true;
  }
}

function isCallMcpEditTool(toolCall) {
  if (!toolCall || String(toolCall.name || '').toLowerCase() !== 'call_mcp_tool') return true;
  const tName = unquoteJsonString(String((toolCall.args && (toolCall.args.ToolName || toolCall.args.toolName)) || '')).toLowerCase();
  return MCP_EDIT_TOOL_RE.test(tName);
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw || !raw.trim()) { emit({ decision: 'allow' }); return; }
    const payload = JSON.parse(raw.trim());

    // When matched via call_mcp_tool, ignore non-edit MCP tools immediately (<1ms)
    if (!isCallMcpEditTool(payload.toolCall)) {
      emit({ decision: 'allow' });
      return;
    }

    const wsCandidates = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
    const workspacePath = (wsCandidates[0] && typeof wsCandidates[0] === 'string')
      ? wsCandidates[0]
      : (typeof payload.cwd === 'string' ? payload.cwd : '');

    if (!workspacePath) { emit({ decision: 'allow' }); return; }

    // Never block edits that manage .agents/ itself
    if (isEditingAgentsConfig(payload.toolCall)) {
      emit({ decision: 'allow' });
      return;
    }

    // 0-require fast-exit: skip loading 44 KB workspace-router when no route/trigger enables gating
    if (!hasAnySkillGateConfigured()) {
      emit({ decision: 'allow' });
      return;
    }

    const workspaceRouter = require('./workspace-router');
    const convId = payload.conversationId || 'default';
    const state = workspaceRouter.loadHookState(convId);

    const route = workspaceRouter.resolveWorkspaceRoute(workspacePath);
    const requiredMap = new Map();
    if (route && route.matched && route.enforceSkillRead) {
      for (const s of workspaceRouter.resolveRequiredSkillFiles(workspacePath, route)) {
        if (s && s.path) requiredMap.set(s.name, s);
      }
    }
    if (Array.isArray(state.pendingSkills)) {
      for (const s of state.pendingSkills) {
        if (s && s.name && s.path && !requiredMap.has(s.name)) {
          requiredMap.set(s.name, s);
        }
      }
    }

    const required = [...requiredMap.values()];
    if (required.length === 0) {
      emit({ decision: 'allow' });
      return;
    }

    const readSet = new Set(state.readSkills || []);
    const beforeSize = readSet.size;
    const prevOffset = (state.transcriptPath === payload.transcriptPath && typeof state.transcriptByteOffset === 'number')
      ? state.transcriptByteOffset
      : 0;

    const scanned = collectReadSkillsFromTranscript(payload.transcriptPath, required, prevOffset);
    for (const name of scanned.readSet) readSet.add(name);

    const offsetChanged = scanned.nextOffset !== prevOffset || state.transcriptPath !== payload.transcriptPath;
    if (readSet.size > beforeSize || offsetChanged) {
      state.readSkills = [...readSet];
      state.transcriptPath = payload.transcriptPath || '';
      state.transcriptByteOffset = scanned.nextOffset;
      if (Array.isArray(state.pendingSkills) && state.pendingSkills.length > 0) {
        state.pendingSkills = state.pendingSkills.filter((s) => s && !readSet.has(s.name));
      }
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
