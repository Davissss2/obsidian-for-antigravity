# Changelog

All notable changes to the **Obsidian for Antigravity** extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.15.0] - 2026-12-24

### Added
- **Zero-Scan Memory — Repo GPS Map, Live Hotspots & File-Pointer Recall (`src/sync-engine.js`, `src/stop-checkpoint-hook.js`, `src/project-context-fast.js`, `src/intent-trigger-hook.js`, `src/mcp-server.js`)**:
  - Added deterministic `buildRepoMapFast()` (<25 ms, 0 LLM calls, monorepo-aware up to depth 3) writing a compact `## Mapa del Código` (key modules, entrypoints, and `dev`/`build`/`test`/`deploy` commands) into `02_Proyectos/<proj>/ARCHITECTURE.md`, preserving `aliases:`, rules, antipatterns, and hotspots.
  - Added live `## Hotspots Activos` auto-learning in `stop-checkpoint-hook.js` (FIFO cap of 12 recent `topic -> files` entries, 0 LLM tokens) so Obsidian remembers which files belong to each feature across sessions.
  - Upgraded `SessionStart` to inject compact `Mapa:` (entrypoints & commands) while removing redundant local `.agents/skills/` listing; upgraded `PreInvocation` to inject verified `[Obsidian Map]` file pointers and `[files: ...]` on memories so the agent opens exact files directly instead of scanning hundreds of files.
  - Added `obsidian_read(mode="map")` to fetch the full Repo GPS Map + Hotspots in a single low-token call.
  - Fixed cross-project recall leaks: blocked self-recall of meta-skill `antigravity-obsidian` on normal prompts and enforced strict project isolation so skills/memories from unrelated projects never leak via generic words.
- **User-Wide Skill Quota Protection & 1-Click Compaction (`src/vault-hygiene.js`, `src/sync-engine.js`, `src/mcp-server.js`, `src/mcp-app-ui.js`)**:
  - Lowered bloated skill threshold from `25 KB` to **`12 KB`** (~3k tokens) and expanded `consolidateVault()` to scan real local `SKILL.md` files across Vault (`01_Skills/`), Global (`~/.gemini/config/skills/`), and Workspace (`.agents/skills/`).
  - Added **`duplicateSkills`** detection for both multi-scope exact collisions (same skill in global + workspace) and near-duplicate skill bodies (`Jaccard >= 0.65`) with estimated wasted tokens.
  - Added **`compact_skill`** action in `obsidian_vault`, `obsidian_ui_action`, and a 1-click **Compact** button in the Obsidian Brain UI Hygiene tab: safely backs up the original to `99_Archivo/Skills/`, moves historical/changelog/overflow sections to searchable `00_Agente/Memorias/Historico Skill - <name>.md`, keeps rules/credentials/active workflows slim (<6.5 KB), and syncs local `SKILL.md` copies.
  - Added a throttled (max 1x/24h, 0 tokens on clean vaults) `SessionStart` hygiene nudge when skills exceed `15 KB`, plus `section=` guidance in `rules/AGENTS.md`.
- **Auto-`takeaway` & `bloatWarning` (`src/sync-engine.js`, `src/vault-hygiene.js`)**:
  - `saveNewMemory()` automatically derives a concise `takeaway:` frontmatter field when omitted so 1-line `PreInvocation` recall always delivers actionable context; `consolidateVault(archive: true)` backfills missing takeaways and archives non-project noise sessions (`* - Usuario.md`).
  - `saveHermesSkill()` emits a `bloatWarning` whenever a saved skill exceeds `12 KB`.
- **Generic Project `aliases:` Support (`src/project-context-fast.js`)**:
  - Reads `aliases: [...]` frontmatter in `02_Proyectos/<proj>/ARCHITECTURE.md` to unify memory/session recall across multi-name projects.

### Improved
- **4-Tool Ultra-Lean MCP Surface (`-65%` schema tokens) (`src/mcp-server.js`, `src/skill-installer.js`)**:
  - Consolidated 10 model-visible MCP tools (~1,444 schema tokens) into **4 crystal-clear tools** (`obsidian_read`, `obsidian_save`, `obsidian_admin`, `obsidian_hub_ui`, plus app-only `obsidian_ui_action`), slashing schema overhead by ~65% and removing tool-choice friction while preserving 100% backwards-compatibility for all previous tool names as hidden aliases.
- **Prompt-Cache Immutability Guard (`src/sync-engine.js`)**:
  - Removed mutable `Version: X.Y` strings from global `~/.gemini/config/skills/<name>/SKILL.md` frontmatter descriptions and switched to `writeFileIfChanged()` so mid-session skill saves no longer invalidate the system prompt prefix (preventing 200k–350k uncached token wipes).
- **Zero-Waste Hook Pipeline (`src/plugin-installer.js`, `src/workspace-router.js`, `src/intent-trigger-hook.js`, `src/skill-gate-hook.js`, `src/stop-checkpoint-hook.js`)**:
  - Auto-toggles `obsidian-skill-gate.enabled` in `hooks.json` (`false` = 0 ms overhead when no route/trigger enables gating; flips to `true` automatically when `enforceSkillRead` / `enforceBeforeEdit` is configured) plus 0-require fast-exit in `skill-gate-hook.js`.
  - `intent-trigger-hook.js` skips trivial acks and slash commands before loading modules, loads `workspace-routes.json` once, uses 1 compiled RegExp per trigger, supports manifest freshness TTL (`45s`), and skips disk writes when state does not change.
  - `stop-checkpoint-hook.js` uses incremental `lastCheckpointByteOffset` + string pre-filter (0 `JSON.parse` on Q&A turns), prioritizes `agentSummary` over colloquial user prompts, ignores `.agents/`-only churn, and consolidates edits within a 30-min window (cap 8 milestones/day).
- **MCP Server Lazy Module Loading (`src/mcp-server.js`)**:
  - Defers `require()` of `sync-engine.js` (228 KB), `mcp-app-ui.js` (82 KB), `workspace-router.js` (44 KB), `tools-engine.js` (19 KB), `project-context-fast.js` (51 KB), and `vault-detector.js` via `lazyModule()` proxies (~87 ms cold handshake, lower idle RAM).

## [1.14.6] - 2026-12-22

### Fixed
- **Skip Transient Async-Wait Turns in `Stop` Auto-Checkpoint (`src/stop-checkpoint-hook.js`)**:
  - Filtered transient background-task pause replies (e.g. `⏳ Ejecutando...`, `Waiting...`, `Building...`) so `Stop` never writes premature progress lines into `03_Sesiones/` and avoids throttling the real completion checkpoint.
  - Added short approval prompts (`arranca`, `apruebo`, `vale mejoralo`, `si mejoralo`) to `VAGUE_PROMPT_RE` so auto-checkpoints prefer meaningful agent summaries.

## [1.14.5] - 2026-12-22

### Improved
- **Token-Bounded & Section-Targeted Skill/Note Reads (`src/sync-engine.js`, `src/mcp-server.js`)**:
  - Added `section`, `maxChars` (default `5000`, keeping small skills verbatim), `offset`, and `full` parameters to `obsidian_skill(action="get")` so large skills (e.g. 100+ KB runbooks) stop dumping ~25k–30k tokens into context when only credentials or a single section are needed.
  - Added `extractMarkdownSection()` / `listMarkdownSections()` and exposed optional `section` on `obsidian_peek` so agents can fetch a single `## ` heading cleanly (~95% fewer tokens) with a compact TOC of remaining headings.
- **Exact-Match Auto-Recall Noise Pruning & Direct Section Hints (`src/project-context-fast.js`, `src/intent-trigger-hook.js`)**:
  - Pruned weak non-exact secondary hits (`<55%` of top score) whenever `PreInvocation` finds an exact skill-name match (eliminating sibling noise like unrelated project skills), while keeping multiple hits if explicitly named.
  - Added `suggestedSection: "Credenciales"` hints on operational/SSH prompts so `PreInvocation` guides the AI straight to `obsidian_skill(action="get", skill_name="...", section="Credenciales")`.
- **Bloated Skill Hygiene Audit (`src/vault-hygiene.js`, `src/cli.js`)**:
  - Added informational `bloatedSkills` detection (`01_Skills/*.md >= 25 KB`, with `sizeKB` and `approxTokens`) to `consolidateVault()` and `npm run doctor` without breaking `healthy: true`.

## [1.14.4] - 2026-12-22

### Fixed
- **Automatic Skill Recall & Cross-Project Entity Matching in `PreInvocation` (`src/project-context-fast.js`, `src/intent-trigger-hook.js`)**:
  - Included deduplicated vault skills (`01_Skills/`) in `recallMemoriesFast()` with `<2ms` freshness overlay so operational skills containing SSH hosts, URLs, and credentials (e.g. `beta`, `qr-precios`, `fleet-mdm`) are recalled automatically instead of falling through to unrelated historical memories.
  - Added exact skill/project entity matching so short 3–4 character project/server names (`beta`, `crm`, `mdm`, `erp`, `vnc`) and explicit cross-workspace references bypass the `>=5`-char / `df<=2` / current-workspace-only filters and emit actionable `[Obsidian Skill Recall] "<name>" -> obsidian_skill(action="get", skill_name="<name>")` pointers.
- **Skill Indexing, YAML Multiline Descriptions & BM25 Normalization (`src/sync-engine.js`)**:
  - Fixed `parseSkillMd()` to parse YAML folded/literal block scalars (`>-`, `>+`, `|-`, `|+`) instead of storing literal `">-"`.
  - Deduplicated `01_Skills/` vs `02_Proyectos/*/Skills/` in `context-manifest.json`, indexed `project` + credentials-prioritized `bodyExcerpt` on skills, extended `getContextManifest()` freshness detection to `01_Skills/`, and capped BM25 length normalization so rich skills are not over-penalized.
- **Multi-Term Search & Section-Aware Peek (`src/mcp-server.js`, `src/sync-engine.js`)**:
  - Upgraded `obsidian_search` (`obsidian_triage` `mode="search"`) to accent-insensitive multi-term matching in any word order across skill bodies/projects/memories (fixes non-contiguous queries like `"credenciales beta"`).
  - Updated `obsidian_triage` to surface top matching skills with direct `obsidian_skill(action="get", skill_name="...")` hints, and updated `peekMemory()` to prioritize credentials/SSH/access sections and list available `## ` headings when truncating long notes/skills.

### Improved
- **Proactive Lookup Protocol in Cache-Safe `AGENTS.md` (`src/skill-installer.js`)**:
  - Updated `buildCompactBrainRule()` (ES/EN, `balanced`/`full`/`ultra`, 100% static) to explicitly require querying `obsidian_triage` or `obsidian_skill(get)` before claiming credentials, SSH/server access, URLs, or project context are missing.

## [1.14.3] - 2026-12-16

### Fixed
- **Consolidated `obsidian_skill` Recognition in Pre-Edit Skill Gate (`src/skill-gate-hook.js`)**:
  - Updated `READ_TOOL_NAME_RE` and `call_mcp_tool` inspection to recognize `obsidian_skill` (`action: "get"`) and `obsidian_skill_get` while rejecting `action: "save"` so writing a skill never bypasses `enforceSkillRead`.
- **Bounded Tail-Chunk Transcript Parsing & Accurate Lazy-MCP Detection in `Stop` Hook (`src/stop-checkpoint-hook.js`)**:
  - Replaced full-file `fs.readFileSync()` of `transcript.jsonl` with a bounded 256 KB tail read from EOF to guarantee sub-50ms execution on multi-MB conversations.
  - Detected lazy-mode edits routed through `call_mcp_tool` (`apply_edits` / `fast_apply_edits`) and restricted `manualSessionSaved` suppression to `obsidian_session` with `action: "save"` (read-only `list`/`last`/`recall` no longer skip auto-checkpoints).
- **Zero-Shell Git User Detection (`src/sync-engine.js`)**:
  - Replaced `execSync('git config --global user.name')` with `execFileSync('git', ['config', '--global', 'user.name'], { shell: false })`.

### Improved
- **Single Source of Truth for Plugin Packaging (`src/plugin-installer.js`, `scripts/pack-plugin.js`)**:
  - Exported `PLUGIN_RUNTIME_FILES`, `UNIX_EXEC_SCRIPTS`, `buildPluginManifest`, `buildPluginMcpConfig`, and `buildPluginHooksConfig` from `src/plugin-installer.js` and reused them in `scripts/pack-plugin.js`, eliminating manifest/hook drift and stale version fallbacks.
- **Repository Engineering Workflow (`.agents/rules/project-workflow.md`, `.agents/skills/obsi-change`, `.agents/skills/obsi-release`)**:
  - Added a lean always-on engineering protocol plus on-demand change coupling and release runbook skills, backed by new regression assertions in `test/verify.test.js`.

## [1.14.2] - 2026-12-16

### Improved
- **Consolidated 10-Tool Canonical MCP Surface (`src/mcp-server.js`, `src/skill-installer.js`)**:
  - Reduced model-visible MCP tools from 19 down to 10 unmistakable verbs (`obsidian_project_context`, `obsidian_triage`, `obsidian_peek`, `obsidian_save_memory`, `obsidian_memory`, `obsidian_skill`, `obsidian_session`, `obsidian_workspace_scope`, `obsidian_vault`, `obsidian_hub_ui`) while keeping all 19+ legacy names working as hidden backwards-compatible aliases and cleaning stale schemas automatically.
  - Compacted `obsidian_triage` (triage & search modes) from verbose JSON to 1-line-per-hit text (~40-50% fewer response tokens).
- **Write-Time Deduplication & Instant Manifest Freshness (`src/sync-engine.js`, `src/mcp-server.js`)**:
  - `obsidian_save_memory` now prevents vault rot at write time by merging near-duplicate memories (Jaccard >= 0.78 within the same project) and refreshes `context-manifest.json` immediately.
  - `obsidian_learn` / `obsidian_memory` now delegates directly to `syncEngine.recordUserLearning()`, ensuring consistent deduplication and 1,500-char `USER.md` quota enforcement across MCP and CLI.
  - Added `<2ms` mtime freshness check inside `getContextManifest()` so manual or newly saved Obsidian notes appear immediately in `obsidian_triage` and `obsidian_search` instead of waiting up to 2 hours.
- **Idle-Zero Extension Sync & Auto Drift Healing (`extension.js`)**:
  - Added a fast vault/`.agents/` mtime signature check to the 3-minute periodic `autoSync` timer so `syncAll()` skips idle cycles.
  - Added automatic native plugin version drift check on extension activation so `~/.gemini/config/plugins/antigravity-obsidian/` stays synced automatically.

## [1.14.1] - 2026-12-16

### Improved
- **Prompt-Cache-Safe Static `rules/AGENTS.md` (`src/skill-installer.js`, `src/session-start-hook.js`, `src/project-context-fast.js`)**:
  - Removed mutable Core Memory and interruptive first-turn onboarding nags from always-on `rules/AGENTS.md` so updating `MEMORY.md` never invalidates the system-prompt prefix cache mid-session and active tasks are never hijacked.
  - Subordinated base style directives to active user/workspace rules and added a clear 1-line save decision map (`fix/ADR -> obsidian_save_memory | prohibition -> obsidian_antipattern | playbook -> skill_save | habit -> obsidian_learn | milestone -> obsidian_session`).
  - Moved compact Core Memory injection into `SessionStart` (once per chat) and reprioritized non-derivable context (antipatterns, unsynced rules, last session, memories, core memory) ahead of deducible `Stack:`.
- **Zero-Duplicate Rules & Smarter Context Deduplication (`src/sync-engine.js`, `src/project-context-fast.js`, `src/workspace-router.js`)**:
  - `SessionStart` now reads materialized `.agents/rules/project-rules.md` / `workflow-rules.md` and omits already-loaded rules/antipatterns while still surfacing unsynced Obsidian-only rules.
  - Added normalized deduplication across `recordUserLearning()`, `addProjectAntipattern()`, `syncProjectRulesToWorkspace()` (also stripping noisy `[YYYY-MM-DD]` prefixes and avoiding mtime churn via `writeFileIfChanged`), and `materializeWorkspaceRules()`, plus direct `USER.md` 1,500-char quota enforcement in `recordUserLearning()`.
  - Added `trigger: always_on` YAML frontmatter to materialized `.agents/rules/workflow-rules.md` so Antigravity and workspace subagents load workflow rules deterministically.
- **Faster Hooks & Deterministic Skill Gate (`src/intent-trigger-hook.js`, `src/skill-gate-hook.js`, `src/stop-checkpoint-hook.js`, `src/plugin-installer.js`)**:
  - Lazy-loaded `workspace-router.js` and `project-context-fast.js` after fast early-exits (`invocationNum > 0`, non-edit `call_mcp_tool`, non-`NO_TOOL_CALL`), cutting cold-start overhead on every tool-loop turn.
  - Upgraded `skill-gate-hook.js` with incremental `transcript.jsonl` byte-offset scanning, partial 1-5 line `read_file` peek rejection, `call_mcp_tool` edit gating (`apply_edits`), and enforcement of intent triggers configured with `enforceBeforeEdit: true`.
- **Higher-Precision Recall & Cleaner Auto-Checkpoints (`src/project-context-fast.js`, `src/stop-checkpoint-hook.js`, `src/sync-engine.js`)**:
  - Expanded ES/EN stopwords, tightened single-term recall threshold to eliminate false positives on casual meta prompts, fixed 1-hop graph neighbor project alias matching (`matchesAnyAlias`), added `takeaway` frontmatter support, and penalized memories whose workspace file references no longer exist.
  - Improved `Stop` auto-checkpoints with fast `.git/HEAD` non-default branch tagging and filtered filler/markdown-header reply lines.

## [1.14.0] - 2026-12-15

### Added
- **Full Management & Customization inside Obsidian Brain MCP App (`src/mcp-app-ui.js`, `src/mcp-server.js`)**:
  - **Archive & Delete Controls (0 extra model tokens via app-only `obsidian_ui_action`)**: Safe 2-click inline delete & archive for memories, notes, sessions, skills, project antipatterns (`remove_antipattern` / `obsidian_antipattern(action="remove")`), folder routes, and intent triggers.
  - **Skills & Sessions Studio Tab**: Browse, create, edit, and delete vault skills; browse, inspect, delete, or batch-prune old daily session checkpoints (`prune_sessions`).
  - **Interactive Zero-Token Scope Pool Manager**: Inspect global skills/MCPs currently burning prompt tokens and move them to `~/.gemini/skill-pool/` / `~/.gemini/plugin-pool/` in 1 click, restore from pool, and create/delete intent triggers or folder routes.
  - **Settings & Live Token Optimizer Tab**: Switch between **Ultra-Lean**, **Balanced**, and **Full** token profiles, toggle `SessionStart`, `PreInvocation` Auto-Recall, `Stop` Auto-Checkpoints, Proactive Lookup, and Auto-Save, customize AI Name/Callsign/Language/Style, and monitor live always-on rule token bytes and Hermes quotas.

### Improved
- **~40-65% Lower Token Consumption (`src/skill-installer.js`, `src/mcp-server.js`, `src/project-context-fast.js`, hooks)**:
  - Tightened always-on `rules/AGENTS.md` from ~1.67 KB (~420 tok) down to ~0.9 KB (~225 tok) in `balanced` mode and ~0.58 KB (~145 tok) in `ultra` mode.
  - Compressed all 19 model-visible MCP tool schemas in `src/mcp-server.js` (~40% fewer schema tokens) while placing all rich UI management actions behind app-only `visibility: ["app"]`.
  - Lowered default `SessionStart` budget from 1,400 to 1,000 chars (`680` in `ultra`) and `PreInvocation` recall cap from 760 to 540 chars (`360` in `ultra`).

## [1.13.1] - 2026-12-15

### Fixed
- **Plugin Logo & Display Identity (`media/icon.svg`, `src/plugin-installer.js`, `scripts/pack-plugin.js`)**: Bundled crisp vector `assets/logo.svg` into `~/.gemini/config/plugins/antigravity-obsidian/` and declared `"logo": "assets/logo.svg"`, `"displayName": "Obsidian Brain"`, and `suggestedPrompts` in `plugin.json` so Antigravity App 2.0 renders the custom Obsidian Brain icon instead of a generic puzzle placeholder.
- **Knowledge Graph Edges, Node Groups & Physics (`src/mcp-server.js`, `src/sync-engine.js`, `src/mcp-app-ui.js`)**: Fixed `buildHubSnapshot` reading `graph.edges` instead of `graph.links` (which caused 0 edges, all-gray nodes, and nodes pushed to canvas walls), linked frontmatter `project:` notes to project hubs, and replaced static layout with a real Obsidian-grade interactive force-directed graph (wheel zoom, pan, node dragging, hover neighbor highlighting, toggleable group filters, live search highlight, and slide-in note inspector).

### Improved
- **Flagship Native Antigravity 2.0 MCP App Studio (`src/mcp-app-ui.js`, `src/mcp-server.js`)**: Added inline Obsidian Brain vector logo, removed harsh browser focus outlines, full-viewport split-pane Memories explorer with rendered Markdown + clickable `[[wikilinks]]`, inline note editing (`save_note`), and 1-click Team Knowledge Sync (`team_sync`) inside Projects.

## [1.13.0] - 2026-12-15

### Added
- **Native Antigravity 2.0 MCP App (`src/mcp-app-ui.js`, `ui://obsidian/hub.html`)**: Exposes `resources/list` + `resources/read` (`text/html;profile=mcp-app`) and `obsidian_hub_ui` entrypoints (`aux_pane` + `global`) plus app-only `obsidian_ui_action` (`visibility: ["app"]`) for interactive graph visualization, memory explorer/creation, project antipatterns, vault hygiene, scope pool inspection, and 1-click "Attach to Prompt" (`ui/update-model-context`) natively inside Antigravity App 2.0.
- **Multi-Surface Incremental Knowledge Item Bridge & Team Sync (`src/ki-bridge.js`)**: Scans native Antigravity Knowledge Items across `app`, `ide`, and `cli` surfaces, updates changed KIs incrementally by SHA-256 hash (`ki_hash`) while preserving `## Notas Humanas` / `## Human Notes`, preserves `created_at` on opt-in export, and adds Git-friendly `.agents/knowledge/` team sync (`obsidian_sync_all(syncTeam: true)` / `node src/cli.js team-sync`).
- **1-Hop `[[wikilink]]` Graph Recall & Recency Weighting (`src/sync-engine.js`, `src/project-context-fast.js`)**: Indexes note wikilinks in `context-manifest.json` and expands high-confidence BM25 seeds by 1 graph hop (outgoing links + backlinks) with gentle recency weighting so connected fixes surface even when query terminology differs.
- **Vault Consolidation & Hygiene Engine (`src/vault-hygiene.js`, `obsidian_consolidate`, `npm run consolidate`)**: Detects near-duplicate memories (Jaccard similarity), broken workspace file references, stale unlinked orphans, and overlaps with native Antigravity KIs, with safe archival to `99_Archivo/Memorias/`.
- **Single-Source Dynamic Versioning (`src/version.js`)**: Resolves plugin/MCP version dynamically from `package.json` / `plugin.json`, eliminating hardcoded version drift in `src/mcp-server.js` and `src/plugin-installer.js`.
- **VS Code Command Palette Actions (`extension.js`, `package.json`)**: Added `Obsidian: Audit & Consolidate Vault Hygiene` and `Obsidian: Sync Team Knowledge (.agents/knowledge)`.

### Fixed
- **Context & Recall Precision (`src/project-context-fast.js`, `src/intent-trigger-hook.js`)**: Added ES/EN stemming in `recallMemoriesFast` (fixes missed plurals/inflections like `sesiones`/`sesion` and `errores`/`error`), focused body snippet injection + `[via [[Seed]]]` graph tags, blueprint recall, normalized project slug/alias matching (`Recodul ERP` / `crm`, `Antigravity Account` / `antigravity-account`), priority-budgeted `SessionStart` without mid-word truncation, and non-project home/root directory guards (`isNonProjectDir`).
- **Clean, Zero-Duplicate Auto-Checkpoints (`src/stop-checkpoint-hook.js`)**: Stops truncating filenames inside headings (`(arch_roof_ornament`), replaces vague prompts (`Arreglalo`, `Vale`) with the agent's concise final turn summary from `transcript.jsonl`, logs relative workspace paths, ignores home/vault/hidden `.gemini` edits, and deduplicates repeated same-day milestones by merging edited files in place.

## [1.12.1] - 2026-12-09

### Added
- **Live Manual Note Freshness Overlay (`src/project-context-fast.js`)**: Compares `00_Agente/Memorias/` file mtimes against `context-manifest.json` on the fly (<2ms) so notes created or edited manually in Obsidian Desktop immediately appear in `SessionStart` and `PreInvocation` recall without waiting for a sync.
- **Monorepo & Nested Subdirectory Stack Detection (`src/sync-engine.js`)**: Inspects nested app folders (`erp`, `apps/*`, `packages/*`, `backend`, `frontend`, `api`, `web`) when the repository root has no manifest, accurately detecting multi-package stacks (e.g., `NestJS + React + SQLite (TypeScript)`) instead of `General / No detectado`.
- **Live Diagnostic CLI (`npm run doctor` / `node src/cli.js doctor`)**: Audits vault detection, installed plugin drift against repo sources, `hooks.json` registration, stack detection, and dry-runs `SessionStart` + optional `PreInvocation` recall in a single JSON report.
- **Flagship Repository & CI Polish**: Added custom hero banner and Hermes closed-loop architecture visuals (`assets/`), English-first `README.md` + `README.es.md`, GitHub Actions CI matrix workflow (`.github/workflows/ci.yml` for Ubuntu + Windows), issue templates, and `CONTRIBUTING.md`.

## [1.12.0] - 2026-12-09

### Added
- **Rich Project Memory & Rules Injection in `SessionStart` (`src/project-context-fast.js`, `src/session-start-hook.js`)**: Reads `context-manifest.json` in O(1) to inject recent project memories (title + summary), mandatory `Reglas y Condiciones Obligatorias`, both bullet and numbered antipatterns (`1. **PROHIBIDO**`), latest daily milestone, and workspace-router directives with ancestor-path & alias matching (`crm/erp` -> `crm`, `recodul-erp`) within a clean `1400`-char budget.
- **Automatic Prompt-Time Memory Recall in `PreInvocation` (`src/intent-trigger-hook.js`)**: Runs fast accent-insensitive TF-IDF/BM25 recall against `context-manifest.json` on `invocationNum === 0`, automatically injecting top 1-2 high-confidence memories deduplicated per conversation (`0` tokens on tool-loop follow-ups or non-matching turns).
- **Zero-Spam Automatic Session Checkpointing (`src/stop-checkpoint-hook.js`, `Stop`)**: Appends a lightweight daily milestone in `03_Sesiones/YYYY-MM-DD - <project>.md` only when a completed turn actually edited workspace files (throttled, skips if `obsidian_session` already saved, always returns `{}` without blocking).

### Fixed
- **Fixed Windows `PreToolUse` Skill Gate (`src/skill-gate-hook.js`)**: Parsed real Antigravity `transcript.jsonl` `PLANNER_RESPONSE.tool_calls` entries with double-JSON-encoded Windows paths, ignored `SYSTEM_MESSAGE` injections so the gate never self-bypasses, normalized duplicate slashes, expanded matcher to `replace_file_content|multi_replace_file_content`, and switched `hooks.json` commands to portable `./scripts/...`.
- **Fixed Vault Index Corruption & Learning Persistence (`src/sync-engine.js`, `src/skill-installer.js`)**: Fixed double-escaped `\\n` and regexes in `syncKnowledgeToVault` that corrupted `00 Indice de Memoria.md`, pointed `recordUserLearning` to `02_Proyectos/<project>/ARCHITECTURE.md` first, parsed numbered antipatterns in `listProjectAntipatterns`, and kept plugin-namespaced MCP schemas (`antigravity-obsidian_antigravity-obsidian`) synchronized.

## [1.11.0] - 2026-12-03

### Added
- **Zero-Token Workspace Skill/MCP Router (`src/workspace-router.js`)**: Moves project-specific skills and MCP servers out of global auto-discovery into `~/.gemini/skill-pool/` and `~/.gemini/plugin-pool/` (0 tokens in unrelated workspaces) and mounts them natively per folder via `.agents/skills.json`, `.agents/plugins.json`, `.agents/hooks.json`, and `.agents/rules/workflow-rules.md` (with optional `.git/info/exclude`).
- **Dynamic Intent Skill Triggers (`src/intent-trigger-hook.js`, `PreInvocation`)**: Evaluates accent-insensitive keywords/regex on `lastUserInput` and injects a single 1-line `SKILL.md` directive per matched topic per conversation (`{}` / 0 tokens on non-matching turns and follow-up tool calls).
- **Deterministic Pre-Edit Skill Gate (`src/skill-gate-hook.js`, `PreToolUse`)**: Optional `enforceSkillRead: true` + `readAllSkills: true` per project verifies via `transcriptPath` that mandatory `SKILL.md` files were read before `edit_file`, `write_file`, or `apply_edits` (never blocks `.agents/` edits; 0ms overhead on read tools).
- **AI-Configurable MCP Tool (`obsidian_workspace_scope`, 17th Canonical Tool) & CLI (`scope`)**: Lets the agent audit global token waste, move/import skills & MCPs to pools, configure per-folder routes/rules/hooks, manage intent triggers, and run stack-based auto-recommendations (`recommend`).
- **Sidebar Scope, Pool & Triggers UI**: Added 1-click toggles (`readAllSkills`, `enforceSkillRead`, trigger ON/OFF, auto-recommend & mount, and global-to-pool migration) inside the Skills tab in `extension.js` and `media/main.js`.
- **Automatic Hook State TTL Cleanup**: Lazily prunes temporary `ag-obsi-hooks/*.json` state files older than 7 days.

## [1.9.3] - 2026-12-02

### Security
- **Eliminated Command Injection Surfaces (`execFile` / `spawn` with `shell: false`)**: Replaced shell-interpolated `exec`/`execSync` calls in `src/tools-engine.js`, `src/sync-engine.js` (`gitCommitVault`), `src/mcp-server.js`, `src/obsidian-runner.js`, and `extension.js` (`fallbackOpenUri`); added strict HTTPS GitHub URL validation and `--ignore-scripts` on `npm install`.
- **Blocked Path Traversal in MCP & Webview**: Added canonical `isPathInsideVault()` validation in `src/mcp-server.js` (`findNoteInVault`, `obsidian_learn`) and `extension.js` (`openNote`).
- **Webview CSP & XSS Hardening**: Added strict nonce-based `Content-Security-Policy`, `escapeHtml()`, and `safeJsonForScript()` in `extension.js`, and replaced `tooltip.innerHTML` with safe DOM nodes in `media/main.js`.

### Performance
- **4x Faster `SessionStart` Hook**: Added ultra-lightweight `src/project-context-fast.js` (~5 KB) so `src/session-start-hook.js` no longer loads the 200 KB `sync-engine.js` monolith on every new chat.
- **Zero Sync Write Storms & Lazy Graph Loading**: Added `writeFileIfChanged()` in `src/sync-engine.js`, deferred startup sync with `setImmediate`, lazy-loaded graph data on tab switch (`requestGraphData`), paused `requestAnimationFrame` when hidden, and added spatial-grid repulsion for >60 nodes in `media/main.js`.
- **Fixed BM25 Term Frequency & Manifest-Backed Search**: Fixed `computeFullBM25()` so TF reflects true frequencies (not deduplicated binary presence), wired `obsidian_search` to query `context-manifest.json` first, and upgraded encrypted backups to v2.1 (`scrypt` + `gzip` + `base64`, backwards-compatible with v2.0 hex).

### Fixed
- **Standalone ZIP Installer & All 16 MCP Schemas**: Fixed `install-plugin.js` resolution inside the standalone ZIP bundle (`./scripts/plugin-installer`), unified all 16 MCP tool schemas from `src/mcp-server.js`, and added MCP `ping` support.
- **Core Reliability Fixes**: Unified duplicate `openNote` handler, fixed `uninstallTool` vault index update order, fixed broken `[Proyecto]` skill wikilinks, fixed `vault` closure staleness + `autoSync` enforcement + timer disposal in `extension.js`, fixed `isObsidianAppInstalled()` false positive, preserved `Antigravity/` before migration, enforced Hermes 1500-char quota in `obsidian_learn`, fixed `showSoul` paths/tab, removed hardcoded personal defaults, and activated `.github/workflows/ci.yml` (Linux + Windows).

## [1.9.2] - 2026-11-30

### Fixed
- **Zero Legacy Rule/Skill Re-Injection & Prompt Cache Preservation**:
  - Stopped `installAntigravityPlugin()` from recreating `~/.gemini/config/skills/antigravity-obsidian/scripts/`.
  - Added `cleanupLoosePluginDuplicates()` in `src/skill-installer.js` (invoked by `refreshBrainRule()` and `deduplicateLooseGlobalArtifacts()`) to archive loose `~/.gemini/config/rules/obsidian-brain.md` into `_disabled_backup/rules/` and delete `~/.gemini/config/skills/antigravity-obsidian/` completely when native plugin mode is active.
  - Skipped rewriting `rules/AGENTS.md` in `refreshBrainRule()` when rendered content is identical (`existingRule === ruleContent`), avoiding needless mtime churn and Prompt Cache invalidation.
  - Updated fallback paths in `extension.js` and `src/obsidian-runner.js` to prioritize `~/.gemini/config/plugins/antigravity-obsidian/`.

## [1.9.1] - 2026-11-27

### Added
- **Automated Regression Suite & GitHub Actions CI**: Added `test/verify.test.js` (`npm test`) and `.github/workflows/ci.yml` validating syntax, Hermes vault paths, `<3 KB` rule limit, zero `GEMINI.md` duplication, onboarding state preservation, `SessionStart` hook output, and 16-tool MCP server from non-workspace CWD.
- **Direct Download Plugin Bundle (`antigravity-obsidian-plugin-1.9.1.zip`)**: Added `scripts/pack-plugin.js` (`npm run pack-plugin`) to build a self-contained ZIP ready to extract into `~/.gemini/config/plugins/` for Antigravity App (2.0) users without `git`.

## [1.9.0] - 2026-11-27

### Added
- **Native Antigravity App (2.0) + IDE + CLI Plugin Support**:
  - Added `src/plugin-installer.js` and standalone root installer `install-plugin.js` (`node install-plugin.js`, `npm run install-plugin`, `node src/cli.js install-plugin`, and VS Code command `antigravityObsidian.installAppPlugin`).
  - Installs a self-contained native plugin into `~/.gemini/config/plugins/antigravity-obsidian/` with `plugin.json`, `mcp_config.json`, `hooks.json`, compact `rules/AGENTS.md`, and on-demand `skills/antigravity-obsidian/SKILL.md`, automatically deduplicating loose global rules/MCP entries.
  - Multi-surface path detection across `~/.gemini/antigravity/` (App 2.0), `~/.gemini/antigravity-ide/` (IDE), and `~/.gemini/antigravity-cli/` (CLI).
- **Native `SessionStart` Lifecycle Hook (`src/session-start-hook.js`)**:
  - Injects ONE ultra-compact project-scoped context snapshot (`<175 tokens` / `<680 chars`) at conversation startup using `workspacePaths` / `cwd`: project stack, active antipatterns, last session summary, and local project skill names — zero unrelated projects, zero startup MCP calls.
- **New `obsidian_project_context` MCP Tool & Project-Boosted BM25 Triage**:
  - Added `obsidian_project_context` (1-call `<200`-token project briefing) and optional `project` boost (`1.6x`) + blueprint indexing (`02_Proyectos/*/ARCHITECTURE.md`, `WORKFLOW.md`, `Skills/`) in `obsidian_triage`.
  - Added optional `workspacePath` parameter across MCP tools to fix `process.cwd()` resolution in Antigravity App (2.0) multi-project hubs.

### Changed
- **Consolidated Token-Lean MCP Toolset (25 -> 16 Canonical Tools)**:
  - Unified `obsidian_antipattern(action)`, `obsidian_session(action)`, `obsidian_tool(action)`, and merged `obsidian_save_skill` into `skill_save` while keeping full backwards-compatible switch handlers for all legacy tool names.
  - Switched MCP responses to compact JSON (no pretty-print bloat) and added `maxChars` (default `4000`) + `offset` pagination to `obsidian_read_note`.
  - Made `syncVaultToKnowledge` opt-in (`syncToKnowledge: false` by default) to avoid duplicating notes alongside MCP on periodic syncs.

### Fixed
- **Fixed Broken Hermes Vault Paths Across Core Subsystems**:
  - Fixed `peekMemory` (`src/sync-engine.js`) and `runPeek` / `read` (`src/obsidian-runner.js`) that still searched deleted legacy `Antigravity/Memoria/` paths instead of `00_Agente/Memorias/`, `01_Skills/`, `02_Proyectos/`, `03_Sesiones/`.
  - Fixed `obsidian_search` folder mapping (`Memoria`/`Skills`/`Proyectos`/`Sesiones`) and excluded `.obsidian`, `.git`, `.trash`, `node_modules`.
  - Fixed `exportVaultEncrypted`, `importVaultEncrypted` (added path traversal guard), `resetAllData`, `gitCommitVault`, `listProjects`, `listProjectAntipatterns`, and `buildContextManifest` `relPath` entries to operate on Hermes folders.

## [1.8.7] - 2026-11-27

### Fixed
- **Ultra-Compact Always-On Rule (`obsidian-brain.md`, ~90% prompt reduction)**:
  - Replaced the bloated 27.4 KB always-on rule (which exceeded Antigravity's truncation limit) with a compact `<3 KB` rule containing identity, compact Core Memory excerpt, and a 4-point operational protocol.
  - Removed redundant `SOUL.md` + `USER.md` dumps, the full `-- SKILLS INDEX` of all vault skills from unrelated projects, and the 35-command `/obsidian` manual (kept on-demand inside `SKILL.md`).
  - Added `<!-- antigravity-obsidian:manual -->` / `manualRule: true` protection so custom user-edited rules are never silently overwritten.
- **Eliminated Duplicate `GEMINI.md` Injection (3x -> 1x)**:
  - Stopped writing `~/.gemini/GEMINI.md` and `~/.gemini/config/GEMINI.md` in both `src/skill-installer.js` and `src/obsidian-runner.js`.
  - Added safe signature-checked cleanup (`cleanupLegacyGeminiMd`) that removes only extension-generated legacy `GEMINI.md` duplicates while preserving any user-authored `GEMINI.md`.
- **Eliminated Silent Full Reinstall & Double `syncAll` on Routine Operations**:
  - Introduced lightweight `refreshBrainRule()` for rule-only refreshes (`memory_update`, `learn`, `personality`, `syncNow`) without re-copying scripts, rewriting `SKILL.md`, or re-running `syncAll`.
  - Removed unnecessary rule regeneration from `saveHermesSkill` (`skill_save`) and removed duplicate double calls in `applyPersonalityUpdate`.
- **Fixed `PENDIENTE_ONBOARDING` Regression**:
  - Prevented VS Code's default `personalityConfigured: false` setting in `extension.js` and no-options calls to `installSkillAndRules(vaultPath)` from overriding `personalityConfigured: true` stored in `antigravity-obsidian.json` or the vault personality note.
  - Resetting onboarding now requires an explicit `forceReset: true`.
- **Deduplicated MCP Tool Registry & Schemas**:
  - Removed the 8 exact duplicate alias entries from `TOOLS` in `src/mcp-server.js` (`obsidian_memory_update`, `obsidian_skill_get`, `obsidian_skill_save`, `obsidian_session_recall`, `tool_create`, `tool_install`, `tool_list`, `tool_run`), reducing `tools/list` from 33 to 25 canonical tools while preserving backwards-compatible switch handlers.
  - Updated `installMcpSchemas()` to emit only canonical schema files and prune legacy duplicate JSON schemas.

## [1.8.6] - 2026-11-12

### Added
- **Multi-Tiered Technical Memory & Skills Workflow Architecture**:
  - **Recursive Workspace `.agents` & Subfolder Skill Discovery**: Recursively detects `.agents/skills` across workspace root and all nested subprojects (e.g. `crm/.agents`, `crm/erp/.agents`, etc.), ensuring nested project playbooks are never lost.
  - **Scoped Vault Organization**: Project skills are automatically structured in `02_Proyectos/<Proyecto>/Skills/<Skill>.md` and cross-linked into `02_Proyectos/<Proyecto>/ARCHITECTURE.md` under `## Skills del Proyecto`.
  - **Non-Destructive Project Skill Synchronization**: Fixed bug where switching workspaces wiped out other project skills in `01_Skills/`; skills from all projects are now preserved across sessions.
  - **Proactive Memory & Folder Bootstrap Workflow**: Enforces agent request initialization: on every prompt, identifies active directory/subproject, reads corresponding `.agents/skills/` and project technical memories, and applies them BEFORE writing code ("Estamos en la carpeta [X], revisando las skills de [X]...").
  - **Autonomous Knowledge Distillation Hierarchy**: Prioritizes 1) Procedural Skills (`.agents/skills/` & `01_Skills/`), 2) Deep Technical Memories (`00_Agente/Memorias/`), 3) Project Anti-Patterns (`02_Proyectos/<Proyecto>/ARCHITECTURE.md`), 4) Core Infrastructure (`MEMORY.md`), and 5) Lightweight Milestones (`03_Sesiones/`).
  - **Session Pruning & Retention Subsystem**: Added `syncEngine.pruneSessions`, CLI `session prune`, MCP tool `obsidian_session_prune`, and setting `antigravityObsidian.sessionRetentionDays` (default: 30) to eliminate obsolete logs and test projects while preserving active project milestones.
  - **UI Session Pruning Button**: Added "Podar Sesiones" button in the Sessions tab Webview and command `antigravityObsidian.pruneSessions`.

### Fixed
- **Eliminated Aggressive Auto-Checkpoint Log Flooding**:
  - Removed unconstrained session generation on window blur, 20s save debounce, and periodic timers that previously generated 96+ redundant session files.
  - Session checkpoints are now cleanly reserved for actual milestone closures.

## [1.8.5] - 2026-10-08

### Fixed
- **Infinite Scroll Expansion in Graph View**:
  - Eliminated the infinite feedback loop between `ResizeObserver` and inline canvas dimensions.
  - Positioned `#graph-canvas` with `position: absolute; width: 100%; height: 100%` so the canvas cannot recursively force `.graph-canvas-container` to expand.
  - Bounded `.graph-canvas-container` height with `height: 480px; max-height: 70vh; min-height: 320px;` and removed `min-height: calc(100vh - 120px)` from `#pane-grafo.active`.
  - Added threshold and `requestAnimationFrame` debouncing in the `ResizeObserver` handler to prevent repeated layout triggering.

## [1.8.4] - 2026-10-08

### Added
- **Dynamic AI Tools Engine & Hub (Zero Default Tools Policy)**:
  - Clean tools architecture (`src/tools-engine.js`) starting with zero default tools (`tools: []`). No hardcoded or fake tools (no fake web search or scrapers).
  - Autonomous GitHub Tool Installer (`obsidian_tool_install` / CLI `node obsidian.js tool install <repoUrl>`): Automatically clones GitHub repos, detects MCP servers, Antigravity Skills, or CLI scripts, executes `npm install` or `pip install`, registers in `mcp_config.json`, and records an interconnected note in `04_Herramientas/<tool>.md`.
  - Custom Tool Creator (`obsidian_tool_create` / CLI `node obsidian.js tool create <name>`): Allows creating custom tools from user commands or code.
  - Lifecycle Tool Management: `obsidian_tool_list`, `obsidian_tool_run`, and `obsidian_tool_uninstall` with bi-directional syncing into Obsidian (`04_Herramientas/00 Indice de Herramientas.md`).
  - Interactive "Herramientas" Tab in Webview: Provides a visual interface to install tools by URL, view active tools, and uninstall them.
  - New VS Code Commands: `antigravityObsidian.installTool` and `antigravityObsidian.listTools`.

### Fixed
- **Proactive Continuous Session Checkpointing**:
  - Overhauled session auto-checkpointing in `extension.js`. Edits to even a single file (`size >= 1`) now trigger a debounced checkpoint (20s of inactivity), an immediate checkpoint on window blur, and a 3-minute periodic check, ensuring work sessions are never lost.
  - Synchronized AI directives in `GEMINI.md` and `obsidian-brain.md` making session checkpointing (`obsidian_session_save`) autonomous and mandatory at task boundaries.
- **Antigravity Rule Loader Compatibility**:
  - Added mandatory `trigger: always_on` YAML frontmatter to `.agents/rules/project-rules.md` and `~/.gemini/config/rules/obsidian-brain.md` so Antigravity AI unconditionally loads second-brain rules.
  - Fixed path resolution bug in `src/skill-installer.js` where `home` was used instead of `os.homedir()`, guaranteeing native `~/.gemini/GEMINI.md` and `~/.gemini/config/GEMINI.md` are always created and maintained.
- **AI Persona & Identity Immediate Bootstrap**:
  - AI immediately adopts agent identity ("Pedro"), addresses user by name ("David"), and embodies the configured pragmatic, decisive personality from the very first message.

## [1.8.3] - 2026-10-07

### Fixed
- **Extension Host Infinite Loading on Startup**: Fixed SyntaxError in `extension.js` `activate()` caused by an unclosed `context.subscriptions.push()` on `setPersonality` command registration, which prevented the extension from activating and caused the sidebar Webview to be stuck in an infinite loading state.
- **Null Safety in Skills Folder Resolution**: Added safe null check for `targetSkiFolder` in `_getHtmlForWebview()` preventing deprecation warnings or runtime crashes when skill folders do not yet exist.

## [1.8.2] - 2026-10-07

### Added
- **Agent Identity & Callsign Personalization UI**: Added dedicated Webview settings card and VS Code command (`Obsidian: Configure AI Identity & User Callsign`) to configure Agent Name (`aiName`) and User Callsign (`userCallsign`), ensuring the AI addresses the user directly by name across all chats.
- **Interactive Force-Directed Graph Engine Overhaul**: Continuous Pointer Capture (`setPointerCapture`) preventing drag freezes when cursor leaves canvas or window, alpha-cooling velocity Verlet physics simulation, responsive flex viewport sizing, Auto-Fit to View (`fitGraphToView`), dedicated zoom buttons, and live node search filtering.
- **Hermes Graph Data Extraction**: Updated `getGraphData` to crawl `00_Agente/`, `01_Skills/`, `02_Proyectos/`, and `03_Sesiones/`, generating accurate wikilink connections across the vault.
- **Complete Workflow Documentation**: Overhauled `README.md` with step-by-step instructions, Hermes closed-loop architecture diagrams, and MCP/CLI reference.

## [1.8.1] - 2026-10-07

### Fixed
- **Extension Activation ReferenceError**: Fixed `ReferenceError: pConfigured is not defined` inside `extension.js` `activate()` that silently crashed the auto-installer on fresh or updated installations, preventing rules and skills from being deployed to `~/.gemini/config/`.
- **Zero-Config Resilient Multi-PC Vault Discovery**:
  - `getActiveOrConfiguredVault` and `ensureOrCreateDefaultVault` in `src/vault-detector.js` now cascade across all sources: explicit paths, `OBSIDIAN_VAULT_PATH`, `~/.gemini/config/antigravity-obsidian.json`, Obsidian Desktop registered vaults, and standard OS document paths (`Documents/Obsidian Vault`, `Documentos/Obsidian Vault`, `~/Obsidian Vault`).
  - Automatically provisions a default vault with complete Hermes architecture if no vault exists on the machine, preventing missing vault crashes on secondary or freshly configured PCs.
  - Replaced vault calls in `src/mcp-server.js` and `src/cli.js` with `ensureOrCreateDefaultVault`, completely eliminating the error `No se encontró ningún Vault de Obsidian activo en el sistema`.
- **Windows Spanish Locale Auto-Detection**:
  - Fixed locale resolution in `src/sync-engine.js` where `VSCODE_NLS_CONFIG` reported `userLocale: "en-us"` on Windows despite the system language being Spanish (`osLocale: "es-es"`). Now checks `Intl.DateTimeFormat().resolvedOptions().locale`, `process.env.LANG`, and `nls.osLocale`, correctly defaulting to Spanish.
- **Purged Legacy Directory and Unification**:
  - Removed all code creating or referencing the legacy `Antigravity/` folder (`Alma`, `Skills`, `Memoria`, `Proyectos`, `Sesiones`).
  - Standardized all operations onto the Hermes hierarchy (`00_Agente/`, `01_Skills/`, `02_Proyectos/`, `03_Sesiones/`).
  - Consolidated fragmented project variants into a single unified project structure.
- **Fixed Anti-pattern CLI Argument Parser**:
  - Fixed parser in `src/obsidian-runner.js` where `project antipattern add` was treating the action keyword `add` as a directory path.
  - Added native MCP server tools `obsidian_add_antipattern` and `obsidian_list_antipatterns`.
- **Interactive Force-Directed Graph Engine Overhaul**:
  - Rewrote canvas graph engine with continuous Pointer Capture (`setPointerCapture`), resolving node freezing and stuck drag when the cursor leaves the canvas or VS Code window.
  - Replaced hardcoded tick limit with an alpha-cooling velocity Verlet physics simulation with smooth damping and spring relaxation.
  - Added responsive flex viewport sizing, Auto-Fit to View (`fitGraphToView`), dedicated zoom in/out buttons, reset button, and live search node highlighting.
- **Agent Identity & User Callsign Personalization**:
  - Added dedicated configuration inputs in sidebar settings and quick-access button in panel for Agent Name (`aiName`) and User Callsign (`userCallsign`).
  - Added VS Code Command Palette command: `Obsidian: Configure AI Identity & User Callsign` (`antigravityObsidian.setPersonality`).
  - Synchronized personal identity directly to `00_Agente/00 Personalidad de la IA.md` and global rules so the AI addresses the user by their name in every chat.
- **Comprehensive Documentation Rewrite**:
  - Overhauled `README.md` explaining the complete step-by-step workflow, Hermes architecture, identity calibration, responsive graph navigation, and CLI/MCP command reference.

## [1.8.0] - 2026-10-06

### Added
- **Hermes Closed Learning Loop Architecture (Nous Research Integration)**:
  - **Bounded Memory with Hard Limits:** Enforced hard character quotas on `00_Agente/USER.md` (max 1,500 chars) and `00_Agente/MEMORY.md` (max 2,500 chars). When quota is exceeded, `memory_update` intentionally rejects the operation with an actionable payload forcing the agent to prune, condense, or delete obsolete facts.
  - **Self-Improving Living Skills:** Procedural playbooks stored in `01_Skills/[name].md` equipped with automatic semantic versioning (`1.0` -> `1.1`), activation triggers, operational procedures, and a mandatory auto-repair section (`## Errores Conocidos y Corrección (Aprendidos en Ejecución)`).
  - **Lifecycle Hooks & Internal Nudges:** Injected `[SYSTEM BOOTSTRAP: HERMES MEMORY ACTIVE]` fast bootstrap block into `rules/obsidian-brain.md` (System Prompt) and integrated invisible periodic reflection nudges (`[INTERNAL NUDGE]`) at task boundaries.
  - **Native Hermes MCP Tools & Prefixed Aliases:** Exposed `memory_update` (`append`, `replace`, `prune`), `skill_get`, `skill_save` (with version bump and edge cases), and `session_recall` (sub-millisecond FTS search over sessions and trajectories). Registered both standard and `obsidian_` prefixed schemas in `~/.gemini/antigravity-ide/mcp/antigravity-obsidian/`.
  - **Hermes Vault Hierarchy:** Standardized directory layout into `00_Agente/` (`SOUL.md`, `USER.md`, `MEMORY.md`), `01_Skills/`, `02_Proyectos/[Project]/` (`ARCHITECTURE.md` + `WORKFLOW.md`), and `03_Sesiones/Trajectories/`.
- **Seamless Auto-Migration from Legacy Versions**:
  - Implemented `migrateToHermes` in `src/sync-engine.js` automatically invoked on extension activation, vault synchronization, panel rendering, and CLI commands.
  - Automatically parses and migrates legacy `Antigravity/Alma/00 Perfil de Usuario.md` to `00_Agente/USER.md` without losing any previously learned user habits.
  - Seeds `00_Agente/MEMORY.md` from top technical memories in `Antigravity/Memoria/`.
  - Wraps legacy skills in `Antigravity/Skills/` into versioned Hermes playbooks in `01_Skills/` while preserving full backward compatibility.
  - Converts existing projects into modular `ARCHITECTURE.md` and `WORKFLOW.md` blueprints.
- **Webview Panel Visual Quota Meters**:
  - Integrated dynamic visual meters in the sidebar webview panel displaying real-time character consumption and percentages for `00_Agente/USER.md` (1500 limit) and `00_Agente/MEMORY.md` (2500 limit).
  - Added direct quick-access buttons to open `USER.md`, `MEMORY.md`, and `SOUL.md` directly in Obsidian Desktop.
- **CLI Command Suite Expansion**:
  - Added dedicated CLI commands to both `obsidian.js` and `cli.js`: `memory-update`, `quotas`, `bootstrap`, `nudge`, `skill-get`, `skill-save`, and `session-recall`.

---

## [1.7.5] - 2026-10-06

### Added
- **Intelligent Skill Scoping (Global vs Project) & Activation Triggers**:
  - Enhanced `createSkill` and `saveSkill` in `sync-engine.js` as well as `obsidian_save_skill` in `mcp-server.js` with explicit `scope` (`global` vs `project`) and `triggers` parameters.
  - Global / General Skills (transversal technologies like Roblox, Luau, Docker, Flutter, Tailwind) are automatically saved to `~/.gemini/config/skills/`, ensuring they load in **ALL** workspaces and projects across Antigravity.
  - Project Skills (repo-specific APIs and database workflows) are saved locally to `<workspace>/.agents/skills/`.
  - Automatically enriches `SKILL.md` frontmatter descriptions with trigger clauses (`Activar cuando el usuario solicite tareas relacionadas con: ...`), enabling Antigravity to automatically match user prompts (e.g. "hazme un juego de roblox") and display the skill for activation.
- **Proactive Skill Activation Directive**:
  - Updated AI system directives in `rules/obsidian-brain.md` ordering the assistant to check `<skills>` on every technical request, inspect relevant `SKILL.md` files with `view_file` BEFORE writing code, and adhere to procedures and helper scripts.

---

## [1.7.4] - 2026-10-06

### Added
- **Bidirectional Project Rules Mirroring into Workspace (`.agents/rules/project-rules.md`)**:
  - Implemented `syncProjectRulesToWorkspace` in `src/sync-engine.js` which automatically mirrors rules defined in `Antigravity/Proyectos/<Project>.md` into `<workspaceRoot>/.agents/rules/project-rules.md`.
  - Connects directly into Antigravity IDE's native prompt customization pipeline (`.agents/rules/`), ensuring mandatory project rules (commits, push workflows, changelog updates, VSIX packaging, branch policies) are injected into the system prompt's `<user_rules>` in every chat turn without requiring manual reminders.
  - Automatically triggered during `recordUserLearning`, `syncProject`, `syncAll`, and the `learn` command across both CLI and MCP.

### Changed
- **Strict MCP-First Protocol in AI System Rules**:
  - Refactored `src/skill-installer.js` and global rules in `rules/obsidian-brain.md` to establish **Priority 1: Native MCP Tools** via `call_mcp_tool` for all triage, peek, session checkpointing, memory saving, and habit learning.
  - Relegated Node CLI subprocesses (`run_command` with `node obsidian.js`) to Priority 2 (fallback only when MCP is disabled/offline or for non-tool CLI management commands).
  - Clarified tool descriptions in `src/mcp-server.js` (`obsidian_save_skill`) to prevent misconceptions regarding vault documentation versus Antigravity executables.

### Fixed
- **Clean MCP Schema Validation**:
  - Removed deprecated `$typeName` property from `mcp_config.json` that triggered VS Code schema validation warnings.

---

## [1.7.3] - 2026-10-05

### Fixed
- **Skill Discovery in Workspace Subdirectories (`resolveWorkspaceRoot`)**:
  - Implemented recursive parent directory resolution in `sync-engine.js` that traverses upwards looking for `.agents`, `.git`, or `package.json`.
  - Solves the problem where Antigravity and the extension failed to locate project skills when operating within nested subdirectories of a workspace.
  - Added Antigravity IDE built-in skills directory (`~/.gemini/antigravity-ide/builtin/skills`) to skill catalog discovery (`listAllSkills`).
- **Native Tool & Dual Mode Harmony in AI Rules**:
  - Refactored Section 2b of `rules/obsidian-brain.md` to eliminate restrictive phrasing that prevented the AI from inspecting skills with Antigravity's native `view_file` on `SKILL.md`.
  - Defined a clear **Dual Operating Mode**: Native MCP tools (`mcp_antigravity-obsidian_*`) as primary high-speed interface when active, standard IDE tools for file operations, and Node CLI as clean fallback when MCP is disabled.
- **MCP Server Syntax Error**:
  - Fixed syntax error in `src/mcp-server.js` (line 337: missing closing brace in `obsidian_sync_all` switch case handler) that prevented the MCP server from starting.

### Added
- **Non-Destructive Safe MCP Management**:
  - Added robust MCP configuration engine in `sync-engine.js` (`installMcpServer`, `disableMcpServer`, `enableMcpServer`, `getMcpStatus`, `uninstallMcpServer`) targeting `~/.gemini/config/mcp_config.json`.
  - Preserves all existing third-party MCP servers (e.g. Supabase, MongoDB) with automated `.bak` backup creation before any modification.
  - Added CLI commands: `node obsidian.js mcp [install|disable|enable|status|uninstall|start|config]`.
  - Added VS Code commands: `antigravityObsidian.installMcp`, `antigravityObsidian.disableMcp`, and `antigravityObsidian.mcpStatus`.
  - Added MCP Management control card to Extension Webview panel with one-click installation and toggling.
  - Added `/obsidian mcp [status|install|disable|enable]` chat slash command integration.

---

## [1.7.2] - 2026-10-05

### Fixed
- **Rule Duplication in Prompt Context (Zero Token Waste)**:
  - Eliminated writing identical copies of the Hermes Protocol to both `rules/obsidian-brain.md` and `GEMINI.md` / `AGENTS.md`.
  - Configured `rules/obsidian-brain.md` as the exclusive single source of truth for global rules.
  - Automatically cleans up legacy `GEMINI.md` and `AGENTS.md` in `~/.gemini/config/`, saving ~2,000 to ~3,000 redundant tokens in prompt context on every message turn.
- **PowerShell Escaping Fragility in CLI Commands**:
  - Added native Base64 payload decoding (`--b64`, `--content-b64`, `--base64`, `--summary-b64`) across `session save`, `save`, `learn`, `skill create`, and `skill edit`.
  - Added support for reading content directly from files (`--file <path>`) or standard input (`--stdin`).
  - Guarantees 100% reliable execution of multi-line Markdown, quotes, dollar signs (`$`), and backticks without PowerShell parser errors.

### Changed
- **Session Consolidation: Daily Log per Project Model**:
  - Replaced the fragmented single-checkpoint-per-file model (`YYYY-MM-DD_HHMM - Project.md`) with a consolidated **Daily Log per Project** (`Antigravity/Sesiones/YYYY-MM-DD - Project.md`).
  - Subsequent session checkpoints on the same day are appended as chronological milestone sections (`## HH:MM — Resumen`), updating frontmatter `updated`, `summary`, and `milestones` count.
  - Project blueprint bitácora links directly to milestone anchors (`[[YYYY-MM-DD - Project#HH:MM — Resumen|YYYY-MM-DD - Project]]`).
  - Added `node obsidian.js session consolidate` CLI command to automatically detect and merge historical or legacy fragmented session notes into clean daily logs.
- **Strictly Scoped Learnings (`learn`)**:
  - Scoped project conditions (e.g. `[ProjectName] condition` or `--project <name>`) are now stored exclusively in the target project's dossier (`Antigravity/Proyectos/<Project>.md`) under `## Reglas y Condiciones Obligatorias del Proyecto`.
  - Global user preferences without a project tag or tagged `[Global]` remain isolated in `Antigravity/Alma/00 Perfil de Usuario.md`.
  - Eliminates context bleeding where project-specific release or packaging workflows leaked into unrelated projects.

### Added
- **Full-Text BM25 Semantic Triage & Snippet Extraction**:
  - Upgraded context triage algorithm from simple substring/tag matching to true Okapi BM25 full-text ranking across titles (5x), tags (3.5x), summaries (2.5x), and full note body excerpts (1x).
  - Integrated bilingual Spanish & English suffix stemming and camelCase / snake_case code token splitting.
  - Extracts and returns context snippets highlighting the exact region of the note solution matching the query symptoms or technical errors.
- **Full-Featured MCP Server (Model Context Protocol)**:
  - Upgraded `src/mcp-server.js` with complete toolsuite: `obsidian_session_save` (Daily Log), `obsidian_session_last`, `obsidian_session_list`, `obsidian_learn` (scoped), `obsidian_triage`, `obsidian_peek`, `obsidian_search`, `obsidian_save_memory`, `obsidian_save_skill`, `obsidian_status`, `obsidian_open_note`.
  - Added CLI helper `node obsidian.js mcp [status|start|config]` allowing seamless stdio invocation or optional registration in Antigravity / Claude Desktop configurations.

---

## [1.7.1] - 2026-10-05

### Added
- **Native Interactive Force-Directed Graph View**:
  - Embedded HTML5 Canvas force-directed graph inside the Webview sidebar (`pane-grafo`).
  - Real-time physics simulation with Coulomb repulsion, Hooke springs along links, and velocity damping.
  - Interactive mouse wheel zoom, pan, node dragging with pin-and-release, hover tooltips with connection counts, search node filtering, and click-to-open note directly in IDE or Obsidian.
  - Color-coded node taxonomy: Hub (Purple), Soul (Pink), Skills (Blue), Memorias (Emerald), Proyectos (Amber), Sesiones (Cyan).
- **Interactive Webview Panes for "Sesiones" and "Proyectos"**:
  - Tab "Sesiones": Chronological timeline of all development sessions and checkpoints with project badge, date, summary snippet, and quick copy/open actions.
  - Tab "Proyectos": Rich project cards showing technology stack, detected dependencies, associated skill, backlog task progress (`X/Y completadas`), and anti-patterns count.
  - Responsive 8-pill navigation tabs (`panel`, `memoria`, `skills`, `sesiones`, `proyectos`, `grafo`, `crear`, `ajustes`).
- **Direct In-Process Execution Subsystem**:
  - Migrated UI actions (`scanProject`, `saveSession`, `syncProject`, `syncProjectsIndex`) to run directly in-process via `syncEngine.js`, eliminating `child_process.exec` overhead and reducing latency from 250ms to <5ms.
- **Passive Auto-Checkpointing Subsystem**:
  - Continuous workspace change tracker (`vscode.workspace.onDidSaveTextDocument` + `vscode.window.onDidChangeWindowState`) that tracks edited files and automatically saves session checkpoints to Obsidian when switching away from the IDE or after continuous work sessions.
- **Okapi BM25 / TF-IDF Context Retrieval & Triage**:
  - Pure JavaScript BM25 ranking algorithm embedded in `syncEngine.js` with document frequency and length normalization to score and rank memories and skills with surgically minimal context (<80 tokens).
- **Encrypted Vault Backup/Migration (.agvault) & Git Auto-Commit**:
  - `exportVaultEncrypted` and `importVaultEncrypted`: Export all notes in `Antigravity/` into a single password-protected `.agvault` file using AES-256-GCM and PBKDF2 (100,000 iterations, SHA-512) for secure backup and migration across machines.
  - Automated silent Git commits (`gitCommitVault`) on note saves and checkpoints if `.git` is initialized in the vault.
  - Dedicated UI backup card in Ajustes with `#btn-export-vault` and `#btn-import-vault`.
  - Registered commands `antigravityObsidian.exportVault` and `antigravityObsidian.importVault`.
- **Continuity Memory & Session Checkpoints Subsystem**:
  - `node obsidian.js session save --summary "..." --content "..." [--project "..."]`: Creates atomic session checkpoints in `Antigravity/Sesiones/<date>_<time> - <project>.md`.
  - `node obsidian.js session last [--project "..."]`: Sub-250ms continuity recall consuming <50 tokens, giving the AI immediate context of recent decisions and progress.
  - `node obsidian.js session list [--limit N]`: Chronological listing of sessions and milestones across all projects.
  - Maintained `00 Indice de Sesiones.md` and bi-directional session log table in project blueprints (`## Bitácora de Sesiones y Avances Recientes`).
  - Added chat slash commands `/obsidian session save`, `/obsidian session last`, `/obsidian session list`, `/obsidian export`, and `/obsidian import`.
- **Living Architectural Blueprints & Deep Scanning**:
  - `node obsidian.js project scan [path]`: Deep recursive structural scanner that maps directories, architectural roles (`src/`, `components/`, `controllers/`, `services/`, `models/`, `routes/`, `views/`, etc.), key entrypoints (`extension.js`, `index.ts`, `main.py`, etc.), npm scripts, and databases/ORMs (Prisma, Drizzle, SQLite, Mongo, Postgres).
  - Automatically updates project notes in `Antigravity/Proyectos/<Project>.md` preserving custom rules, anti-patterns, backlog, sessions, and linked memories.
- **Anti-Patterns & Repository Traps Registry**:
  - `node obsidian.js project antipattern add "<trap/rule>" [--project "..."]`: Permanently records forbidden coding patterns, quirks, and repository gotchas to avoid repeating mistakes.
  - `node obsidian.js project antipattern list [--project "..."]`: Distilled overview of known traps.
- **Bi-Directional Backlog Synchronization**:
  - `node obsidian.js project backlog add "<task>" [--project "..."]`: Adds tasks directly into Markdown notes with `- [ ] <task>`.
  - `node obsidian.js project backlog done "<task>" [--project "..."]`: Marks tasks as completed (`- [x] <task>`).
  - `node obsidian.js project backlog list [--project "..."]`: Inspects open and closed tasks.
- **Balanced 50/50 Persistence Policy**:
  - Recalibrated AI agent recording filter in `obsidian-brain.md`, `GEMINI.md`, and `AGENTS.md` from hyper-strict to a balanced policy that actively records structural milestones, architectural decisions, and session continuity checkpoints alongside non-trivial bugfixes.

---

## [1.6.0] - 2026-10-02

### Added
- **Autonomous AI Skill Management Suite (Zero Token Waste)**:
  - First-class CLI and slash commands designed specifically for AI agents to create, inspect, modify, and manage skills in one atomic execution without manual directory creation or token-heavy file searches:
    - `node obsidian.js skill list [--scope global|project]`: Instant listing of all skills across global (`~/.gemini/config/skills`), workspace (`.agents/skills`), and Obsidian Vault (`Antigravity/Skills/`), including script and reference file counts.
    - `node obsidian.js skill view <name> [--full|--scripts|--files]`: Low-context distilled peek of operational skill instructions (<1200 characters), with options to inspect helper scripts or view raw contents.
    - `node obsidian.js skill create <name> --desc "<desc>" --content "<instructions>" [--scope global|project]`: Atomic creation of compliant Antigravity skills with YAML frontmatter, directory scaffolding (`scripts/`, `references/`), bidirectional sync into Obsidian Vault (`Antigravity/Skills/`), and automatic index regeneration (`00 Indice de Skills.md`, `00 Antigravity Hub.md`).
    - `node obsidian.js skill edit <name> [--desc "..."] [--content "..."] [--append "..."]`: Clean modification of skill metadata, body replacement, or incremental instruction appending.
    - `node obsidian.js skill delete <name>`: Safe deletion of skill directory and clean unlinking of Obsidian mirror notes.
    - `node obsidian.js skill script <skill> add <file> --code "..."`: Direct helper script attachment with automatic executable permissions (`chmod 755`).
- **Rule Inspection & Management Subsystem**:
  - `node obsidian.js rule list`: Lists active global (`rules/obsidian-brain.md`, `GEMINI.md`), workspace (`.agents/rules/`), and dynamic learned conditions.
  - `node obsidian.js rule view <name>`: Direct inspection of specific rule files without context pollution.
  - `node obsidian.js rule add "[<Project>] <rule>"`: Direct shortcut to learn and persist mandatory folder and workflow conditions.
- **Agent Rules & Slash Commands Expansion**:
  - Injected Section `2b. Autonomous Skill & Rule Management` into global rules (`obsidian-brain.md`, `GEMINI.md`, `AGENTS.md`) and `SKILL.md` to instruct the AI agent to execute skill operations directly with zero searching.
  - Added chat slash commands `/obsidian skill [list|view|create|edit|delete]` and `/obsidian rule [list|view|add]`.
  - Added VS Code commands `antigravityObsidian.newSkill` and `antigravityObsidian.listSkills`.

---

## [1.5.2] - 2026-10-02

### Added
- **Fast 1-Line Identity & Configuration Commands (Zero Code Searching)**:
  - Added dedicated CLI subcommands:
    - `node obsidian.js name "<newName>"`: Updates AI agent name immediately in 1 line.
    - `node obsidian.js user "<newCallsign>"`: Updates user callsign / title immediately in 1 line.
    - `node obsidian.js config get`: Instant JSON dump of active configuration.
    - `node obsidian.js config set <key> <val>`: Update any configuration parameter.
  - Added chat slash commands: `/obsidian name <name>`, `/obsidian user <callsign>`, `/obsidian config [get|set]`.
  - Injected explicit 1-line execution instructions into Section 0 of global rules (`GEMINI.md`, `AGENTS.md`, `obsidian-brain.md`) and `SKILL.md`, allowing any AI agent in any session to execute identity modifications without hesitation, guesswork, or searching through code files.
- **Universal Zero-Config Out-of-the-Box Experience Across All Machines**:
  - Removed blocking modal alerts if Obsidian desktop is not installed. The Second Brain provisions and operates autonomously with local markdown files, Knowledge Items, and rules without requiring any manual setup.
  - Hardened auto-provisioning in `vault-detector.js` and `obsidian-runner.js` with fallback to user home directory (`~/Obsidian Vault`) and automatic creation of all core folders (`Alma`, `Memoria`, `Skills`, `Proyectos`, `Sesiones`, `.obsidian`).
  - Automatic bridge registration: `antigravity-obsidian.json` is created immediately on startup if missing.

### Fixed
- **Node.js Deprecation Warning `[DEP0187]`**: Fixed `getAntigravityPaths()` return object to include `skillsDir`, preventing undefined from being passed to `fs.existsSync`.
- **Dual-Language Personality Note Resolution & Cleanup**: Fixed logic where both English and Spanish personality notes could coexist; the updater now cleans up opposite language notes and prefers configured notes across `status`, `soul`, and `personality`.

---

## [1.5.1] - 2026-10-02

### Fixed
- **Persistent AI Personality Calibration (One-Time Setup)**:
  - Fixed an issue where the AI agent asked for personality calibration multiple times (asking in the first chat and then asking again in subsequent chats instead of retaining the configuration).
  - Deployed all required helper modules (`skill-installer.js`, `sync-engine.js`, `vault-detector.js`) alongside `obsidian.js` in `~/.gemini/config/skills/antigravity-obsidian/scripts/` so script executions are fully self-contained and never fail with missing module errors.
  - Built direct, immediate rule rewriting in `obsidian-runner.js`: `rules/obsidian-brain.md`, `GEMINI.md`, and `AGENTS.md` are now immediately rewritten upon personality calibration, completely replacing onboarding prompts with the active Hermes persona and locked state.
  - Hardened state persistence in `syncEngine.resolvePersonality` and `syncEngine.ensurePersonality`: prevents periodic or startup sync operations from reverting `personalityConfigured` to false once calibrated.
  - Added robust vault path detection and default vault auto-provisioning in `obsidian-runner.js`.
  - Fixed syntax error in `cli.js` (`case 'skills'`).

---

## [1.5.0] - 2026-10-02

### Added
- **AI Agent Personality & Custom Identity Calibration**:
  - Introduced dedicated AI Personality note (`00 Personalidad de la IA.md` / `00 AI Personality.md`) in `Antigravity/Alma/` alongside Soul and User Profile.
  - Added full customization for Agent Name (e.g. Hermes, Jarvis) and User Callsign (e.g. Davissss2, Chief, Commander), with configurable tone and demeanor.
  - Added VS Code command `antigravityObsidian.configurePersonality` with interactive input dialogs.
  - Added slash command `/obsidian personality [args]` and CLI subcommand `node obsidian.js personality`.
- **First-Chat Onboarding Protocol**:
  - Autonomous calibration trigger: when `personalityConfigured` is false, the assistant greets the user on their first chat interaction to calibrate identity and behavior preferences.
  - Upon user response, preferences are saved immediately and locked (`personalityConfigured: true`), ensuring the assistant never asks again across future sessions.
- **Unified Consolidated Project Registry (Zero Token Waste)**:
  - Eliminated token pollution from fragmented per-project Knowledge Items. All tracked projects are aggregated into a single high-density Knowledge Item (`proyectos-antigravity`) and master index note (`00 Indice de Proyectos.md` / `00 Projects Index.md`).
  - Single compact table mapping Project Name, Local Path, Tech Stack, 1-Line Summary, Associated Skill, and Obsidian Note Link.
  - Automated cleanup of legacy individual `proyecto-*` Knowledge Item folders to maintain a minimal token footprint in all chat sessions.
- **Autonomous Workspace Project Detection & Stack Extraction**:
  - Intelligent stack inspection supporting Node.js (`package.json`), Python (`pyproject.toml`, `requirements.txt`), Rust (`Cargo.toml`), PHP (`composer.json`), Go (`go.mod`), and `README.md`.
  - Automatic detection of associated workspace and global skills (e.g. `antigravity-obsidian`, `control-integral-qr`, `tiendareco`).
  - Automated project registration via `/obsidian project register [path]` and CLI `node obsidian.js project register`.
- **Project Commands in Palette & Chat**:
  - Registered `antigravityObsidian.registerProject` and `antigravityObsidian.showProjects` in VS Code Command Palette.
  - Added `/obsidian project [register|list|status]` to Chat Slash Commands protocol.

---

## [1.4.1] - 2026-10-02

### Added
- **Automatic Project-Level Rules & Conditions Persistence**: The assistant now automatically captures project-specific constraints, workflow conditions, and directory guidelines when instructed by the user.
- **Bi-Level `learn` Persistence**: The `learn` command and Hermes Core now automatically detect project tags (e.g. `[obsi]` or `--project <name>`) and write the rule both into the User Profile (`00 Perfil de Usuario.md`) and into the Project's dedicated note (`Antigravity/Proyectos/<Project>.md`) under `## Reglas y Condiciones Obligatorias del Proyecto`.
- **Project Rules Preservation in Sync Engine**: `syncProject` now permanently preserves user-defined and assistant-learned project conditions during vault resynchronization cycles.
- **Mandatory Directive in Hermes Core**: Global rules (`GEMINI.md`, `AGENTS.md`, and `obsidian-brain.md`) now mandate immediate recording of any user workflow rule or condition without hesitation or waiting to be reminded.

---

## [1.4.0] - 2026-10-02

### Added
- **Chat Slash Commands (`/obsidian`)**: Direct chat control protocol in Antigravity. Users can type slash commands directly in any conversation (`/obsidian`, `/obsidian status`, `/obsidian save`, `/obsidian soul`, `/obsidian learn`, `/obsidian triage`, `/obsidian peek`, `/obsidian catalog`, `/obsidian skills`, `/obsidian memories`, `/obsidian open`, `/obsidian help`) to trigger instantaneous actions without conversational overhead.
- **Dynamic Multi-Language Adaptation**: Full multilingual engine supporting `auto`, `en`, `es`, `fr`, `de`, `zh`, and `ja`. In `auto` mode, the extension detects the active Antigravity IDE / VS Code display language or OS locale and generates language-tailored rules and Soul/Profile notes.
- **Dynamic User Name Resolution**: Removed static user name hardcoding. User identity dynamically resolves in cascade across extension settings (`antigravityObsidian.userName`), bridge state, vault profile, Git global config (`user.name`), and operating system username.
- **Bilingual Hermes Core Templates**: Native English and Spanish templates for `00 Soul de Antigravity.md` and `00 Perfil de Usuario.md`, ensuring fluent pair-programming in either language while preserving accumulated dynamic preferences.
- **Command Palette Expansion**: Registered new VS Code commands `antigravityObsidian.showSoul` (View Soul & User Profile), `antigravityObsidian.showStatus` (Connection Status & Stats), and `antigravityObsidian.openGraph` (Open Graph View in App).
- **Webview Internationalization & Settings**: Added user name configuration and language selection controls to the Settings panel with live reactive i18n translations across English, Spanish, French, German, Chinese, and Japanese.
- **Flexible Argument Parsing in CLI**: `obsidian.js save` now accepts freeform positional arguments and automatic summary/content fallbacks, allowing seamless natural language note recording.

### Changed
- Refactored global rule generators (`GEMINI.md`, `AGENTS.md`, and `rules/obsidian-brain.md`) to dynamically adjust language and user profile directives.
- Cleaned all legacy and regex emoji matches across all source code and sync templates to ensure strict zero-emoji technical formatting.

---

## [1.3.0] - 2026-10-02

### Added
- **Hermes Core Architecture (Agent Soul & User Profile)**: Introduced multi-tier memory replicating the Hermes agentic framework. Separates technical persistence (vault notes/skills) from the Agent's Soul (`00 Soul de Antigravity.md`) and the User's Profile (`00 Perfil de Usuario.md`).
- **Dynamic Learning Loop (`learn` Command)**: The agent continuously learns user preferences, working habits, and coding styles across chats. Any user correction or preferred guideline is permanently memorized into `00 Perfil de Usuario.md` and compiled into global IDE instructions.
- **Active Soul & Profile Dashboard Card**: Added a dedicated Hermes Core status card in the extension sidebar panel with quick navigation buttons to inspect and edit the Soul and User Profile in Obsidian with one click.
- **CLI Commands `soul` and `learn`**: Added `node obsidian.js soul` to display the active Soul & Profile, and `node obsidian.js learn "<learning>"` for instant atomic preference registration.
- **Memory Reset Safety Shield**: `resetAllData` now preserves `Antigravity/Alma` so user habits and identity are never lost when clearing temporary technical memories.

---

## [1.2.2] - 2026-10-02

### Added
- **Full Ubuntu & Linux Cross-Platform Compatibility**: Enhanced vault auto-detection to support native package/AppImage setups (`~/.config/obsidian`), Flatpak sandboxes (`~/.var/app/md.obsidian.Obsidian`), and Snap packages (`~/snap/obsidian/current`). Added support for localized Spanish `~/Documentos` directories and automatic `0o755` executable permissions for Linux CLI scripts.
- **Full macOS Cross-Platform Compatibility**: Added native support for macOS configuration path (`~/Library/Application Support/obsidian/obsidian.json`), iCloud Drive synced vaults (`~/Library/Mobile Documents/iCloud~md~obsidian/Documents`), and desktop document fallbacks.
- **Universal External URI Opening**: Upgraded Obsidian desktop URI dispatching in `extension.js` to prioritize `vscode.env.openExternal` with native fallback cascades, guaranteeing seamless `obsidian://open` deep-linking across Windows, macOS, and Linux (Wayland & X11).

---

## [1.2.1] - 2026-10-02

### Added
- **Strict High-Value Filter for Autonomous Recording**: Eliminated over-documentation and routine clutter. The autonomous memory engine now strictly prohibits saving trivial bugs, typos, standard syntax fixes, routine CSS adjustments, or solutions where the procedure was already known.
- **Selective Learning & Skill Expansion**: The agent now exclusively registers records when overcoming difficult technical blockers after investigation or trial-and-error, discovering tricky environment/tool gotchas, or crafting reusable workflows that improve Skills for future chats.
- **Global Directive Synchronization**: Updated rule generation templates in `src/skill-installer.js` so `GEMINI.md`, `AGENTS.md`, and `SKILL.md` enforce this high-density filter across all workspaces.

---

## [1.2.0] - 2026-10-02

### Added
- **Complete Memory Reset & Start Fresh Button**: Added a dedicated danger zone action button in the Webview Settings panel (`btn-reset-data`) and VS Code command `antigravityObsidian.resetData` to wipe all accumulated memories, remove duplicate Knowledge Items, and reset AI context to start completely clean from scratch with Obsidian.
- **Native SVG Icon Set**: Added native inline SVGs for `check`, `trash`, and `alert` in `extension.js`.

### Fixed
- **Fixed Button Rendering `undefined`**: Resolved missing `SVGS.check` icon in the *Save & Apply to All Chats* button, which previously caused the button to render the literal text `undefined`.
- **Eliminated Duplicate Skills & Stale Project Notes**: `syncSkillsToVault` now avoids re-creating global skills under project names and automatically cleans up stale or orphaned skill notes from previous workspaces in `Antigravity/Skills/`.
- **Prevented Infinite Recursive Knowledge Sync Loop**: Eliminated recursive re-nesting between `syncKnowledgeToVault` and `syncVaultToKnowledge` by tagging exported notes with `source: 'obsidian-vault'` and stripping redundant nested frontmatters and headers.
- **Fixed Obsidian Graph View Links**: Replaced inconsistent emoji-bearing links (`[[00 🧠 Antigravity Hub]]`) with exact filename matches (`[[00 Antigravity Hub]]`, `[[00 Indice de Skills]]`, `[[00 Indice de Memoria]]`), ensuring the Graph View renders cleanly without phantom or broken nodes.

---

## [1.1.0] - 2026-10-02

### Added
- **Ultra-Low Context Triage (`triage`)**: Fast keyword evaluation (<80 tokens) determining whether a query maps to an active Skill, existing Memory, or requires no vault lookup, avoiding context window bloat.
- **Selective Solution Extraction (`peek`)**: Targeted solution inspection that extracts the exact technical fix and executive summary without leaking raw metadata, changelogs, or graph links (saving ~90% of tokens per lookup).
- **Atomic Multi-Index Persistence (`save` / `save-memory`)**: Automatically updates note files, `00 Indice de Memoria.md`, `00 Antigravity Hub.md`, `context-manifest.json`, and bidirectional Antigravity Knowledge Items simultaneously.
- **Short Capability Descriptions**: Dense 1-line capability summaries across all skills and memories to empower the agent to select the right tool with minimum token usage.
- **Zero-Emoji Technical Formatting**: Removed decorative emojis, conversational boilerplate, and redundant headers from all generated notes, indexes, rules, and prompts to guarantee high-density, professional technical records.
- **New CLI Shortcuts**: Added convenient commands `save`, `catalog`, `skills`, and `memories` for streamlined agent and developer workflows.

### Fixed
- Fixed undefined `data` parameter in `updateAiConfig` message handler in `extension.js`.
- Fixed template literal variable escaping in `skill-installer.js` for seamless Windows cross-platform compatibility.
- Fixed bidirectional Knowledge Item artifact generation and metadata referencing.

---

## [1.0.0] - 2026-10-02

### Initial Release
- **Autonomous Second Brain**: Automatic AI memory injection into all Antigravity chats via `~/.gemini/config/rules/obsidian-brain.md` and the `antigravity-obsidian` skill.
- **Zero-Config Vault Detection**: Auto-detects local Obsidian vaults on Windows (`%APPDATA%\obsidian\obsidian.json`), macOS, and Linux without requiring API keys or third-party servers.
- **Bidirectional Skill Synchronization**: Seamlessly mirrors skills between `~/.gemini/config/skills/` and `Antigravity/Skills/` with Obsidian frontmatter and wikilinks.
- **Graph View Integration**: Central Map of Content (`00 Antigravity Hub.md`) connecting memories, skills, and projects to illuminate Obsidian's interactive Graph View.
- **Activity Bar Webview Panel**: Dedicated sidebar panel with quick navigation, deep links (`obsidian://open`), search filters, and manual sync buttons.
- **Native Packaging**: Official VSIX package distribution and icon branding.
