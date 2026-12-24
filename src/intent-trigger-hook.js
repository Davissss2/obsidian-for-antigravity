#!/usr/bin/env node
/**
 * Antigravity PreInvocation Lifecycle Hook — Dynamic Intent Skill Triggers & Automatic Memory Recall
 *
 * Inspects lastUserInput once per user turn (invocationNum === 0) against:
 *   1) Workspace/global intent triggers defined in ~/.gemini/config/workspace-routes.json
 *   2) Vault context-manifest.json memories via ultra-fast BM25-like recall
 *
 * Token hygiene:
 * - Immediate {} (<1ms, 0 tokens) on follow-up tool-loop calls (invocationNum > 0).
 * - Immediate {} (0 tokens) when neither triggers nor high-confidence memories match.
 * - Deduplicates triggers and recalled memories per conversationId.
 * - Always fails open returning {}.
 */

const TRIVIAL_PROMPT_RE = /^(?:\/(?:compact|plan|clear|help|goal|boost|caveman|status|grill-me)\b[\s]*|(?:ok|vale|si|sí|no|sigue|hazlo|dale|aplica(?:lo)?|continua|continúa|perfecto|genial|listo|adelante|gracias|go|yes|continue|proceed|do it)[\s.,!?¡¿]*)$/i;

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

async function main() {
  try {
    const raw = await readStdin();
    if (!raw || !raw.trim()) { emit({}); return; }
    const payload = JSON.parse(raw.trim());

    // Per Antigravity PreInvocation spec: fires before every model call in a tool loop.
    // Gate turn-level triggers & memory recall strictly on invocationNum === 0.
    if (typeof payload.invocationNum === 'number' && payload.invocationNum > 0) {
      emit({});
      return;
    }

    const prompt = typeof payload.lastUserInput === 'string' ? payload.lastUserInput.trim() : '';
    if (!prompt || prompt.length < 3 || TRIVIAL_PROMPT_RE.test(prompt)) { emit({}); return; }

    // Lazy-load modules only on turn 0 with meaningful non-trivial prompt
    const workspaceRouter = require('./workspace-router');
    const fastCtx = require('./project-context-fast');

    const hasInvocationNum = typeof payload.invocationNum === 'number';
    const convId = payload.conversationId || 'default';
    const promptHash = workspaceRouter.simpleHash(prompt);
    const state = workspaceRouter.loadHookState(convId);

    // Same user turn (fallback dedupe if host omits invocationNum): skip immediately
    if (state.lastPromptHash === promptHash) {
      emit({});
      return;
    }

    const wsCandidates = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
    const workspacePath = (wsCandidates[0] && typeof wsCandidates[0] === 'string')
      ? wsCandidates[0]
      : (typeof payload.cwd === 'string' ? payload.cwd : '');

    let stateDirty = !hasInvocationNum;
    state.lastPromptHash = promptHash;

    // Single routes config load shared across intent triggers & workspace route check
    const routesCfg = workspaceRouter.loadRoutesConfig();

    // 1. Dynamic intent skill triggers
    const hits = workspaceRouter.matchIntentTriggers(prompt, workspacePath, routesCfg);
    const freshHits = hits.filter((h) => h.repeatPerTurn || !state.firedTriggers.includes(h.id));

    const lines = [];
    if (freshHits.length > 0) {
      const ids = [];
      const skillRefs = [];
      const seenSkills = new Set();
      const hints = [];

      for (const h of freshHits) {
        ids.push(h.id);
        if (!h.repeatPerTurn) {
          state.firedTriggers.push(h.id);
          stateDirty = true;
        }
        for (const s of h.skills) {
          if (seenSkills.has(s.name)) continue;
          seenSkills.add(s.name);
          skillRefs.push(s.path ? `${s.name} (${s.path})` : s.name);
          if (h.enforceBeforeEdit && s.path) {
            if (!Array.isArray(state.pendingSkills)) state.pendingSkills = [];
            if (!state.pendingSkills.some((p) => p && p.name === s.name)) {
              state.pendingSkills.push({ name: s.name, path: s.path });
              stateDirty = true;
            }
          }
        }
        if (h.ruleHint) hints.push(h.ruleHint);
      }

      const tParts = [`[Skill Trigger: ${ids.join(', ')}]`];
      if (skillRefs.length > 0) {
        tParts.push(`Lee y aplica antes de responder: ${skillRefs.slice(0, 4).join(', ')}`);
      }
      if (hints.length > 0) {
        tParts.push(`Regla: ${hints.join(' | ').slice(0, 160)}`);
      }
      lines.push(tParts.join(' '));
    }

    // 2. Automatic BM25-like memory recall from Obsidian vault (respects obsidianContext: false & autoRecall setting)
    const settings = fastCtx.loadBridgeSettingsFast();
    let route = null;
    try {
      route = workspacePath ? workspaceRouter.resolveWorkspaceRoute(workspacePath, routesCfg) : null;
    } catch (e) {}
    const skipObsidianCtx = !settings.autoRecall || !!(route && route.matched && route.obsidianContext === false);

    if (!skipObsidianCtx && prompt.length >= 6) {
      const vaultPath = fastCtx.resolveVaultFast(settings);
      if (vaultPath) {
        const projInfo = fastCtx.resolveProjectForWorkspace(vaultPath, { workspacePath });
        // 2a. Zero-Scan Hotspot File-Pointer Recall (points agent directly to relevant files)
        const hotspots = typeof fastCtx.recallHotspotsFast === 'function'
          ? fastCtx.recallHotspotsFast(vaultPath, prompt, {
              project: projInfo.projectName,
              archFile: projInfo.archFile,
              wsRoot: projInfo.wsRoot,
              limit: 2,
              excludeKeys: state.recalledMemories || [],
            })
          : [];
        if (hotspots.length > 0) {
          if (!Array.isArray(state.recalledMemories)) state.recalledMemories = [];
          const mapItems = [];
          for (const hs of hotspots) {
            state.recalledMemories.push(hs.dedupeKey);
            stateDirty = true;
            mapItems.push(`${hs.topic} -> ${hs.files.join(', ')}`);
          }
          lines.push(`[Obsidian Map] ${mapItems.join(' | ')}`);
        }

        // 2b. Semantic memory & skill recall (strict project isolation + verified file pointers)
        const recalled = fastCtx.recallMemoriesFast(vaultPath, prompt, {
          project: projInfo.projectName,
          aliases: projInfo.aliases,
          wsRoot: projInfo.wsRoot,
          limit: settings.recallLimit,
          excludeTitles: state.recalledMemories || [],
          freshnessSkipMs: 45000,
        });
        if (recalled.length > 0) {
          if (!Array.isArray(state.recalledMemories)) state.recalledMemories = [];
          const skillItems = [];
          const memItems = [];
          for (const m of recalled) {
            const dedupeKey = m.kind === 'skill' ? `skill:${m.skillName || m.title}` : m.title;
            state.recalledMemories.push(dedupeKey);
            stateDirty = true;
            const detail = m.takeaway
              ? fastCtx.trimWordBoundary(m.takeaway, 120)
              : (m.summary && m.summary.length >= 16
                  ? fastCtx.trimWordBoundary(m.summary, 115)
                  : (m.snippet ? fastCtx.trimWordBoundary(m.snippet, 115) : ''));
            if (m.kind === 'skill') {
              const sName = m.skillName || m.title;
              const secArg = m.suggestedSection ? `, section="${m.suggestedSection}"` : '';
              skillItems.push(`"${sName}" -> obsidian_read(skill="${sName}"${secArg})${detail ? ` (${detail})` : ''}`);
            } else {
              const viaTag = m.viaGraph ? ` [via [[${m.viaGraph}]]]` : '';
              const filesTag = Array.isArray(m.files) && m.files.length > 0 ? ` [files: ${m.files.join(', ')}]` : '';
              memItems.push(`[[${m.title}]]${viaTag}${detail ? `: ${detail}` : ''}${filesTag}`);
            }
          }
          if (skillItems.length > 0) {
            lines.push(`[Obsidian Skill Recall] ${skillItems.join(' | ')}`);
          }
          if (memItems.length > 0) {
            lines.push(`[Obsidian Memory Recall] ${memItems.join(' | ')}`);
          }
        }
      }
    }

    if (stateDirty) {
      workspaceRouter.saveHookState(convId, state);
    }

    if (lines.length === 0) {
      emit({});
      return;
    }

    let msg = lines.join('\n');
    const maxRecallChars = settings.recallMaxChars || 540;
    if (msg.length > maxRecallChars) {
      msg = fastCtx.trimWordBoundary(msg, maxRecallChars);
    }

    emit({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: msg,
          },
        },
      ],
    });
  } catch (e) {
    emit({});
  }
}

main();
