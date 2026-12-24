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

const EDIT_TOOL_RE = /^(?:edit_file|write_file|replace_file_content|multi_replace_file_content|mcp_agy-fast_fast_apply_edits)$/i;
const MCP_EDIT_TOOL_RE = /^(?:apply_edits|fast_apply_edits|edit_file|write_file)$/i;
const MAX_TRANSCRIPT_TAIL_BYTES = 256 * 1024;
const MIN_CHECKPOINT_INTERVAL_MS = 10 * 60 * 1000;
const MERGE_WINDOW_MINUTES = 30;
const MAX_DAILY_MILESTONES = 8;
const MAX_ACTIVE_HOTSPOTS = 12;
const HOTSPOT_STOP_RE = /^(?:el|la|los|las|un|una|de|del|en|con|por|para|que|se|y|o|a|the|and|for|with|from|into|this|that|edicion|cambios|arreglado|actualizado|implementado|optimizado|modificado|corregido|fixed|updated|added)$/i;
const VAGUE_PROMPT_RE = /^(?:vale|ok|si|sí|hazlo|arregla(?:lo)?|mejora(?:lo)?|sigue|dale|aplica(?:lo)?|continua|continúa|perfecto|genial|listo|adelante|arranca|apruebo|go|yes|do it|fix it|continue|proceed|y eso|arreglalo y mejoralo|vale mejoralo|si mejoralo|hazlo ahora|porfa|gracias|pero hazlo todo.*|pon este menu en marcha.*|pasalo a produccion.*|puedes dejar potente.*|si tu integra.*|yo no quiero que me pida.*)[\s.,!?¡¿+]*$/i;
const FILLER_REPLY_RE = /^(?:listo|hecho|perfecto|claro|ok|vale|genial|entendido|done|sure|all set|cambios aplicados|actualizado)[.,!:\s]*$/i;
const WAIT_STATUS_RE = /(?:^(?:[⏳⌛🔄🚀🕒]\s*|(?:esperando|ejecutando|empaquetando|subiendo|compilando|instalando|construyendo|desplegando|procesando|verificando|waiting|running|building|deploying|packaging|pushing|installing|checking|loading)\b)|\bwaiting for (?:the |local )?(?:api|web|build|adversarial|qa|deploy|server))/i;
const NOISE_ONLY_FILE_RE = /^(?:\.agents\/|AGENTS\.md$|.*\/MENU_AUDIT_TRACKER\.md$|^MENU_AUDIT_TRACKER\.md$)/i;

function readGitBranchFast(wsRoot) {
  if (!wsRoot) return '';
  try {
    const headPath = path.join(wsRoot, '.git', 'HEAD');
    if (!fs.existsSync(headPath)) return '';
    const raw = fs.readFileSync(headPath, 'utf8').trim();
    const m = raw.match(/^ref:\s*refs\/heads\/(.+)$/);
    return m ? m[1].trim() : '';
  } catch (e) {
    return '';
  }
}

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

const EDIT_HINT_RE = /edit_file|write_file|replace_file_content|multi_replace_file_content|apply_edits|obsidian_session/i;
const LINE_KEEP_RE = /tool_calls|toolCall|"USER_INPUT"|"PLANNER_RESPONSE"/;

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

function formatRelFile(rawPath, wsRoot, vaultPath) {
  const clean = String(rawPath || '').trim();
  if (!clean) return null;
  const resolved = path.isAbsolute(clean) ? path.resolve(clean) : (wsRoot ? path.resolve(wsRoot, clean) : path.resolve(clean));
  const normRes = resolved.replace(/\\/g, '/').toLowerCase();
  // Skip edits inside .gemini or inside the Obsidian Vault itself
  if (normRes.includes('/.gemini/')) return null;
  if (vaultPath) {
    const normVault = path.resolve(vaultPath).replace(/\\/g, '/').toLowerCase();
    if (normRes.startsWith(normVault + '/') || normRes === normVault) return null;
  }
  if (wsRoot) {
    const rel = path.relative(wsRoot, resolved).replace(/\\/g, '/');
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.length <= 42 ? rel : path.basename(resolved);
    }
  }
  return path.basename(resolved);
}

function extractEditedFilesFromCall(tc, filesSet, wsRoot, vaultPath) {
  if (!tc || !tc.args || typeof tc.args !== 'object') return;
  const args = tc.args;
  for (const key of ['Path', 'path', 'TargetFile', 'targetFile', 'file_path']) {
    if (args[key]) {
      const v = unquote(String(args[key]));
      if (typeof v === 'string' && v.trim()) {
        const formatted = formatRelFile(v, wsRoot, vaultPath);
        if (formatted) filesSet.add(formatted);
      }
    }
  }
  if (args.edits) {
    const edits = typeof args.edits === 'string' ? unquote(args.edits) : args.edits;
    if (Array.isArray(edits)) {
      for (const e of edits) {
        if (e && typeof e.path === 'string' && e.path.trim()) {
          const formatted = formatRelFile(e.path, wsRoot, vaultPath);
          if (formatted) filesSet.add(formatted);
        }
      }
    }
  }
}

function isTransientWaitEntry(ent) {
  const raw = typeof ent.content === 'string'
    ? ent.content
    : (typeof ent.response === 'string' ? ent.response : '');
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const nonEmptyLines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (nonEmptyLines.length > 2) return false;
  return nonEmptyLines.every((l) => WAIT_STATUS_RE.test(l) || /\.\.\.$/.test(l) && l.length <= 120 && WAIT_STATUS_RE.test(l.replace(/^[^a-zA-Z0-9áéíóúñÁÉÍÓÚÑ⏳⌛🔄🚀🕒]+/, '')));
}

function extractAgentSummaryFromEntry(ent, trimFn) {
  const raw = typeof ent.content === 'string'
    ? ent.content
    : (typeof ent.response === 'string' ? ent.response : '');
  if (!raw || raw.trim().length < 12) return '';
  if (isTransientWaitEntry(ent)) return '';
  const lines = raw.split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('```') && !l.startsWith('|') && !/^#{1,4}\s/.test(l))
    .map((l) => l.replace(/^[-*•>\d.)\s]+/, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[`*]/g, '').trim())
    .filter((l) => l.length >= 16 && !/^\{/.test(l) && !FILLER_REPLY_RE.test(l) && !WAIT_STATUS_RE.test(l));
  if (lines.length === 0) return '';
  return trimFn(lines[0], 105);
}

function parseMcpToolArgs(args) {
  if (!args || typeof args !== 'object') return null;
  const raw = args.Arguments ?? args.arguments;
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    const first = unquote(raw);
    if (first && typeof first === 'object') return first;
    if (typeof first === 'string') {
      const second = unquote(first);
      if (second && typeof second === 'object') return second;
    }
  }
  return null;
}

function isManualSessionSaveCall(tc) {
  if (!tc || !tc.name) return false;
  const n = String(tc.name).trim().toLowerCase();
  if (n === 'obsidian_session_save') return true;
  if (n === 'obsidian_session') {
    const act = tc.args && (tc.args.action ?? tc.args.Action);
    return String(unquote(String(act || ''))).toLowerCase() === 'save';
  }
  if (n === 'call_mcp_tool' && tc.args) {
    const tName = String(unquote(String(tc.args.ToolName || tc.args.toolName || ''))).toLowerCase();
    if (tName === 'obsidian_session_save') return true;
    if (tName === 'obsidian_session') {
      const mcpArgs = parseMcpToolArgs(tc.args);
      const act = mcpArgs && (mcpArgs.action ?? mcpArgs.Action);
      return String(unquote(String(act || ''))).toLowerCase() === 'save';
    }
  }
  return false;
}

function getEffectiveEditArgs(tc) {
  if (!tc || !tc.name) return null;
  const n = String(tc.name).trim();
  if (EDIT_TOOL_RE.test(n)) return tc.args || null;
  if (n.toLowerCase() === 'call_mcp_tool' && tc.args) {
    const tName = String(unquote(String(tc.args.ToolName || tc.args.toolName || ''))).toLowerCase();
    if (MCP_EDIT_TOOL_RE.test(tName)) {
      return parseMcpToolArgs(tc.args);
    }
  }
  return null;
}

function readTranscriptDelta(transcriptPath, prevOffset = 0, maxBytes = MAX_TRANSCRIPT_TAIL_BYTES) {
  const stat = fs.statSync(transcriptPath);
  if (stat.size <= 0) return { raw: '', nextOffset: 0 };
  let offset = (prevOffset > 0 && prevOffset <= stat.size) ? prevOffset : Math.max(0, stat.size - maxBytes);
  if (stat.size - offset > maxBytes) offset = stat.size - maxBytes;
  if (offset >= stat.size) return { raw: '', nextOffset: stat.size };
  const len = stat.size - offset;
  const fd = fs.openSync(transcriptPath, 'r');
  try {
    const buf = Buffer.allocUnsafe(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, offset);
    let raw = buf.toString('utf8', 0, bytesRead);
    if (offset > 0 && offset !== prevOffset) {
      const firstNl = raw.indexOf('\n');
      if (firstNl !== -1) raw = raw.slice(firstNl + 1);
    }
    return { raw, nextOffset: offset + bytesRead };
  } finally {
    fs.closeSync(fd);
  }
}

function analyzeLatestTurn(transcriptPath, lastStepIdx, lastByteOffset, wsRoot, vaultPath, trimFn) {
  const result = {
    editedFiles: [],
    manualSessionSaved: false,
    maxStepIdx: lastStepIdx || 0,
    nextByteOffset: lastByteOffset || 0,
    agentSummary: '',
    isTransientWait: false,
  };
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return result;

  try {
    const { raw, nextOffset } = readTranscriptDelta(transcriptPath, lastByteOffset || 0);
    result.nextByteOffset = nextOffset;
    if (!raw || !EDIT_HINT_RE.test(raw)) {
      return result;
    }

    const lines = raw.split(/\r?\n/);
    const entries = [];
    for (const line of lines) {
      if (!line || !LINE_KEEP_RE.test(line)) continue;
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
        if (isManualSessionSaveCall(tc)) {
          result.manualSessionSaved = true;
        }
        const editArgs = getEffectiveEditArgs(tc);
        if (editArgs) {
          extractEditedFilesFromCall({ args: editArgs }, filesSet, wsRoot, vaultPath);
        }
      }

      if (ent.type === 'PLANNER_RESPONSE' && (!ent.tool_calls || ent.tool_calls.length === 0)) {
        if (isTransientWaitEntry(ent)) {
          result.isTransientWait = true;
        } else {
          result.isTransientWait = false;
          const candidate = extractAgentSummaryFromEntry(ent, trimFn);
          if (candidate) result.agentSummary = candidate;
        }
      }
    }

    result.editedFiles = [...filesSet].slice(0, 8);
  } catch (e) {}
  return result;
}

function parseHHMMToMinutes(hhmm) {
  const m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

function extractHotspotTopic(summary, editedFiles) {
  const clean = String(summary || '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .replace(/[`*#"'()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = clean.split(/\s+/).filter((w) => w.length >= 3 && !HOTSPOT_STOP_RE.test(w));
  if (words.length >= 2) return words.slice(0, 4).join(' ').slice(0, 46);
  if (editedFiles.length > 0) {
    const base = path.basename(editedFiles[0], path.extname(editedFiles[0])).replace(/[-_.]+/g, ' ').trim();
    if (base.length >= 3) return base.slice(0, 40);
  }
  return '';
}

function tokenizeHotspot(str) {
  return new Set(
    String(str || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !HOTSPOT_STOP_RE.test(t))
  );
}

function upsertProjectHotspot(vaultPath, projectName, summary, editedFiles) {
  if (!vaultPath || !projectName || !Array.isArray(editedFiles) || editedFiles.length === 0) return false;
  try {
    const safeProj = String(projectName).replace(/[\\/:*?"<>|]/g, '-').trim();
    const archFile = path.join(vaultPath, '02_Proyectos', safeProj, 'ARCHITECTURE.md');
    if (!fs.existsSync(archFile)) return false;

    const topic = extractHotspotTopic(summary, editedFiles);
    if (!topic) return false;

    const raw = fs.readFileSync(archFile, 'utf8');
    const secRe = /(##\s*Hotspots Activos[^\r\n]*\r?\n)([\s\S]*?)(?=\r?\n##\s|\r?\n---|$)/i;
    const match = raw.match(secRe);
    const items = [];

    if (match && match[2]) {
      for (const line of match[2].split(/\r?\n/)) {
        const lm = line.match(/^-\s*\*\*([^*]+)\*\*:\s*(.+)$/);
        if (!lm) continue;
        const files = lm[2].split(',').map((s) => s.replace(/`/g, '').trim()).filter(Boolean);
        if (files.length > 0) items.push({ topic: lm[1].trim(), files });
      }
    }

    const newTopicTokens = tokenizeHotspot(topic);
    const newFilesSet = new Set(editedFiles.map((f) => f.toLowerCase()));
    let mergedIdx = -1;

    for (let i = 0; i < items.length; i++) {
      const exTokens = tokenizeHotspot(items[i].topic);
      let overlap = 0;
      for (const t of newTopicTokens) if (exTokens.has(t)) overlap++;
      const topicSim = (newTopicTokens.size && exTokens.size) ? overlap / Math.min(newTopicTokens.size, exTokens.size) : 0;

      let fileOverlap = 0;
      for (const f of items[i].files) if (newFilesSet.has(f.toLowerCase())) fileOverlap++;
      const fileSim = fileOverlap / Math.max(1, Math.min(items[i].files.length, editedFiles.length));

      if (topicSim >= 0.6 || fileSim >= 0.5) {
        mergedIdx = i;
        break;
      }
    }

    if (mergedIdx !== -1) {
      const existing = items.splice(mergedIdx, 1)[0];
      const mergedFiles = [...new Set([...editedFiles, ...existing.files])].slice(0, 5);
      items.unshift({ topic: topic.length >= existing.topic.length ? topic : existing.topic, files: mergedFiles });
    } else {
      items.unshift({ topic, files: [...new Set(editedFiles)].slice(0, 5) });
    }

    const bodyLines = items
      .slice(0, MAX_ACTIVE_HOTSPOTS)
      .map((it) => `- **${it.topic}**: ${it.files.map((f) => `\`${f}\``).join(', ')}`)
      .join('\n');

    let updated;
    if (match) {
      updated = raw.slice(0, match.index) + `${match[1]}${bodyLines}\n` + raw.slice(match.index + match[0].length);
    } else {
      const mapAnchor = raw.match(/##\s*Mapa del C[oó]digo[^\r\n]*\r?\n[\s\S]*?(?=\r?\n##\s|$)/i);
      if (mapAnchor) {
        const insertAt = mapAnchor.index + mapAnchor[0].length;
        updated = raw.slice(0, insertAt) + `\n\n## Hotspots Activos\n${bodyLines}\n` + raw.slice(insertAt);
      } else {
        updated = raw.trimEnd() + `\n\n## Hotspots Activos\n${bodyLines}\n`;
      }
    }

    if (updated !== raw) {
      fs.writeFileSync(archFile, updated, 'utf8');
      return true;
    }
  } catch (e) {}
  return false;
}

function appendAutoCheckpoint(vaultPath, projectName, summary, editedFiles, trimFn) {
  const sesDir = path.join(vaultPath, '03_Sesiones');
  if (!fs.existsSync(sesDir)) fs.mkdirSync(sesDir, { recursive: true });

  const now = new Date();
  const dateStr = now.toISOString().split('T')[0];
  const timeStr = now.toTimeString().slice(0, 5);
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const safeProj = String(projectName || 'General').replace(/[\\/:*?"<>|]/g, '-').trim();
  const filePath = path.join(sesDir, `${dateStr} - ${safeProj}.md`);

  const cleanSum = trimFn(
    String(summary || 'Cambios en workspace').replace(/[\r\n]+/g, ' ').replace(/["`]/g, "'"),
    105
  );
  const filesLine = editedFiles.length > 0 ? `- Archivos editados: ${editedFiles.map((f) => `\`${f}\``).join(', ')}` : '';
  const milestoneBlock = `\n## ${timeStr} — ${cleanSum}\n${filesLine}\n`;

  if (fs.existsSync(filePath)) {
    let existing = fs.readFileSync(filePath, 'utf8');
    const updatedLine = `updated: ${dateStr}`;
    if (/^updated:\s*[^\r\n]+/m.test(existing)) {
      existing = existing.replace(/^updated:\s*[^\r\n]+/m, updatedLine);
    }

    // Consolidate into the latest milestone if same summary, within MERGE_WINDOW_MINUTES (30m),
    // or daily milestone cap (MAX_DAILY_MILESTONES=8) already reached — prevents 30-60 noisy blocks/day.
    const milestoneRe = /(##\s*(\d{2}:\d{2})\s*[—–-]\s*([^\r\n]+)\r?\n)(-\s*Archivos editados:\s*[^\r\n]+)?/g;
    let lastMatch = null;
    let milestoneCount = 0;
    let m;
    while ((m = milestoneRe.exec(existing)) !== null) {
      milestoneCount++;
      lastMatch = m;
    }

    if (lastMatch) {
      const lastMins = parseHHMMToMinutes(lastMatch[2]);
      const deltaMins = (lastMins >= 0 && nowMins >= lastMins) ? (nowMins - lastMins) : 999;
      const sameHeading = String(lastMatch[3] || '').trim().toLowerCase() === cleanSum.trim().toLowerCase();
      const shouldMerge = sameHeading || deltaMins <= MERGE_WINDOW_MINUTES || milestoneCount >= MAX_DAILY_MILESTONES;

      if (shouldMerge) {
        const prevFiles = lastMatch[4]
          ? lastMatch[4].replace(/^-\s*Archivos editados:\s*/i, '').split(',').map((s) => s.replace(/`/g, '').trim()).filter(Boolean)
          : [];
        const mergedFiles = [...new Set([...prevFiles, ...editedFiles])].slice(0, 12);
        const mergedLine = mergedFiles.length > 0 ? `- Archivos editados: ${mergedFiles.map((f) => `\`${f}\``).join(', ')}` : '';
        const prevSum = String(lastMatch[3] || '').trim();
        const bestSum = (prevSum.length >= 22 && !/^Edicion en /i.test(prevSum) && (/^Edicion en /i.test(cleanSum) || cleanSum.length < 18))
          ? prevSum
          : cleanSum;
        const replacement = `## ${timeStr} — ${bestSum}\n${mergedLine}`;
        existing = existing.slice(0, lastMatch.index) + replacement + existing.slice(lastMatch.index + lastMatch[0].length);
        fs.writeFileSync(filePath, existing, 'utf8');
        return filePath;
      }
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

    // Lazy-load heavy modules only on eligible completed turns
    const workspaceRouter = require('./workspace-router');
    const fastCtx = require('./project-context-fast');

    let route = null;
    try {
      route = workspaceRouter.resolveWorkspaceRoute(workspacePath);
    } catch (e) {}
    if (route && route.matched && route.obsidianContext === false) {
      emit({});
      return;
    }

    const settings = fastCtx.loadBridgeSettingsFast();
    if (!settings.autoCheckpoint) {
      emit({});
      return;
    }

    const vaultPath = fastCtx.resolveVaultFast(settings);
    if (!vaultPath) { emit({}); return; }

    const projInfo = fastCtx.resolveProjectForWorkspace(vaultPath, { workspacePath });
    if (!projInfo.projectName || fastCtx.isNonProjectDir(projInfo.wsRoot || workspacePath)) {
      emit({});
      return;
    }

    const convId = payload.conversationId || 'default';
    const state = workspaceRouter.loadHookState(convId);
    const prevByteOffset = (state.transcriptPath === payload.transcriptPath && typeof state.lastCheckpointByteOffset === 'number')
      ? state.lastCheckpointByteOffset
      : 0;
    const turn = analyzeLatestTurn(
      payload.transcriptPath,
      state.lastCheckpointStepIdx || 0,
      prevByteOffset,
      projInfo.wsRoot,
      vaultPath,
      fastCtx.trimWordBoundary
    );

    // Zero-spam gate: only record if meaningful workspace files (not only .agents/ or trackers) were edited,
    // turn is not a transient async-wait pause, and no manual session save occurred
    const meaningfulFiles = turn.editedFiles.filter((f) => !NOISE_ONLY_FILE_RE.test(f));
    if (turn.manualSessionSaved || turn.isTransientWait || meaningfulFiles.length === 0) {
      if (turn.nextByteOffset > prevByteOffset && payload.transcriptPath) {
        state.transcriptPath = payload.transcriptPath;
        state.lastCheckpointByteOffset = turn.nextByteOffset;
        if (turn.maxStepIdx > (state.lastCheckpointStepIdx || 0)) state.lastCheckpointStepIdx = turn.maxStepIdx;
        workspaceRouter.saveHookState(convId, state);
      }
      emit({});
      return;
    }

    const filesHash = workspaceRouter.simpleHash(meaningfulFiles.slice().sort().join(','));
    const nowMs = Date.now();
    const tooSoon = state.lastCheckpointAt && (nowMs - state.lastCheckpointAt < MIN_CHECKPOINT_INTERVAL_MS);
    if (tooSoon && state.lastCheckpointFilesHash === filesHash) {
      emit({});
      return;
    }

    const projectName = projInfo.projectName;
    const branch = readGitBranchFast(projInfo.wsRoot);
    const branchPrefix = branch && branch !== 'main' && branch !== 'master' ? `[${branch}] ` : '';
    const userPrompt = typeof payload.lastUserInput === 'string' ? payload.lastUserInput.replace(/\s+/g, ' ').trim() : '';
    const isVague = !userPrompt || userPrompt.length < 14 || VAGUE_PROMPT_RE.test(userPrompt);
    // Prefer agent's technical summary over colloquial user prompts for high-signal recall
    const rawSummary = turn.agentSummary
      ? turn.agentSummary
      : (!isVague
          ? fastCtx.trimWordBoundary(userPrompt, 95)
          : `Edicion en ${meaningfulFiles.slice(0, 4).join(', ')}`);
    const summary = branchPrefix + rawSummary;

    appendAutoCheckpoint(vaultPath, projectName, summary, meaningfulFiles, fastCtx.trimWordBoundary);
    upsertProjectHotspot(vaultPath, projectName, summary, meaningfulFiles);

    state.transcriptPath = payload.transcriptPath || state.transcriptPath || '';
    state.lastCheckpointStepIdx = turn.maxStepIdx;
    state.lastCheckpointByteOffset = turn.nextByteOffset;
    state.lastCheckpointAt = nowMs;
    state.lastCheckpointFilesHash = filesHash;
    workspaceRouter.saveHookState(convId, state);

    emit({});
  } catch (e) {
    emit({});
  }
}

main();
