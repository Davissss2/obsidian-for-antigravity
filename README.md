<p align="center">
  <img src="https://raw.githubusercontent.com/Davissss2/obsidian-for-antigravity/main/assets/hero-banner.jpg" alt="Obsidian for Antigravity — Zero-Cloud Persistent Second Brain for Antigravity AI" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/Davissss2/obsidian-for-antigravity/releases"><img src="https://img.shields.io/badge/version-1.15.0-7c3aed.svg?style=flat-square" alt="Version 1.15.0"></a>
  <a href="https://github.com/Davissss2/obsidian-for-antigravity/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Davissss2/obsidian-for-antigravity/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status"></a>
  <a href="https://open-vsx.org/extension/Davissss2/obsidian-for-antigravity"><img src="https://img.shields.io/badge/Open%20VSX-available-06b6d4.svg?style=flat-square" alt="Open VSX"></a>
  <img src="https://img.shields.io/badge/Antigravity-App%202.0%20%7C%20IDE%20%7C%20CLI-1e293b.svg?style=flat-square" alt="Antigravity App 2.0, IDE & CLI">
  <img src="https://img.shields.io/badge/Cloud%20%2F%20API%20Keys-0%20Required-10b981.svg?style=flat-square" alt="Zero Cloud">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8b5cf6.svg?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.es.md">Español</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="CONTRIBUTING.md">Contributing</a>
</p>

---

**Turn any local [Obsidian](https://obsidian.md) vault into an autonomous, zero-cloud Second Brain for Antigravity AI.**

AI coding agents either suffer from total amnesia across chats or rely on opaque per-machine memory blobs you cannot inspect, link, or share. **Obsidian for Antigravity** acts as the **human-auditable control plane & visual layer** over Antigravity AI: a **native Antigravity 2.0 MCP App UI (`ui://`)**, **multi-surface incremental Knowledge Item bridge**, **1-hop `[[wikilink]]` graph recall**, **vault consolidation**, a **Zero-Token Skill/MCP Pool**, and a **compact MCP server** — all stored as plain Markdown in your local Obsidian vault.

---

## Why Obsidian for Antigravity?

| Capability | Raw AI Agent | Cloud RAG / Memory SaaS | **Obsidian for Antigravity** |
| :--- | :---: | :---: | :---: |
| **100% Local Markdown (Zero Cloud / Zero API Keys)** | — | No | **Yes** |
| **Automatic Context at Chat Start (`SessionStart`)** | No | Manual / Heavy | **Yes (~350 tokens, project-scoped)** |
| **Automatic Prompt-Time Memory Recall (`PreInvocation`)** | No | Extra latency | **Yes (<5ms local BM25, 0 tok idle)** |
| **Enforced Pre-Edit Skill Gate (`PreToolUse`)** | No | No | **Yes (blocks edits until `SKILL.md` read)** |
| **Zero-Spam Daily Auto-Checkpoints (`Stop`)** | No | No | **Yes (only when files were edited)** |
| **Live Manual Obsidian Edits Picked Up Immediately** | No | Sync delay | **Yes (mtime freshness overlay)** |
| **Zero-Token Per-Folder Skill & MCP Isolation** | No | No | **Yes (`skill-pool` / `plugin-pool`)** |
| **Encrypted Portable Vault Backups (`.agvault`)** | No | Vendor lock-in | **Yes (AES-256-GCM + scrypt)** |

---

## Architecture: Hermes Closed-Loop Memory

<p align="center">
  <img src="https://raw.githubusercontent.com/Davissss2/obsidian-for-antigravity/main/assets/architecture-loop.jpg" alt="Hermes Closed-Loop Memory Architecture" width="100%" />
</p>

### 4 Native Antigravity Lifecycle Hooks

1. **`SessionStart` (`src/session-start-hook.js`)** — Fires once per chat and injects one compact, project-scoped briefing (`<=1,400` chars): detected stack (monorepo-aware), latest session milestone, mandatory project rules, bullet + numbered antipatterns, top recent memories (with live freshness overlay for manual Obsidian edits), and per-folder mandatory skills.
2. **`PreInvocation` (`src/intent-trigger-hook.js`)** — Runs strictly on `invocationNum === 0` (0ms on tool-loop follow-ups). Combines accent-insensitive **dynamic skill triggers** with **automatic BM25 memory recall** against `context-manifest.json` + fresh notes. Emits `{}` (0 tokens) when nothing matches, and deduplicates every recalled memory per conversation.
3. **`PreToolUse` (`src/skill-gate-hook.js`)** — Optional per-project `enforceSkillRead: true` guard on write/edit tools (`edit_file`, `write_file`, `replace_file_content`, `multi_replace_file_content`, `apply_edits`). Parses real Antigravity `transcript.jsonl` tool calls across Windows/macOS/Linux to verify mandatory `SKILL.md` files were actually read before editing.
4. **`Stop` (`src/stop-checkpoint-hook.js`)** — Always fails open (`{}`). When a completed turn edited workspace files (and didn't already call `obsidian_session`), records a throttled, compact milestone in `03_Sesiones/YYYY-MM-DD - <project>.md` so your next chat always has real continuity.

### Strict Token Hygiene

| Component | Token Cost | Behavior |
| :--- | :---: | :--- |
| Always-on Core Rule (`rules/AGENTS.md`) | **< 450 tokens** (`< 2 KB`) | Identity, core memory excerpt, 4-line protocol |
| `SessionStart` Project Snapshot | **~200–350 tokens** | Only active project + ancestor/alias match |
| `PreInvocation` Auto-Recall / Trigger | **0 tokens** on miss | Only fires on `invocationNum === 0` + high-confidence hits |
| `obsidian_triage` / `obsidian_peek` | **< 80 tokens** | Surgical solution extraction without reading full notes |
| Bounded Core Memory (`USER.md` / `MEMORY.md`) | **1,500 / 2,500 chars max** | Hermes quota enforcement prevents prompt bloat |

---

## 30-Second Quickstart

### Option 1: Native Plugin for Antigravity App (2.0), IDE & CLI (Recommended)

Works across all Antigravity surfaces without requiring VS Code:

```bash
git clone https://github.com/Davissss2/obsidian-for-antigravity.git
cd obsidian-for-antigravity
node install-plugin.js
```

Verify your live setup (vault, hooks, drift check, and simulated `SessionStart` preview):

```bash
npm run doctor
```

### Option 2: Direct ZIP Bundle (No Git Required)

1. Download [`antigravity-obsidian-plugin-1.15.0.zip`](antigravity-obsidian-plugin-1.15.0.zip) from this repository.
2. Extract it into `~/.gemini/config/plugins/`.
3. Run `node ~/.gemini/config/plugins/antigravity-obsidian/install-plugin.js` (or restart Antigravity).

### Option 3: VS Code / Antigravity IDE Extension (VSIX or Open VSX)

```bash
# From Open VSX
ovsx install Davissss2.obsidian-for-antigravity

# Or install the packaged VSIX directly
code --install-extension obsidian-for-antigravity-1.15.0.vsix
```

Then run `Obsidian: Install Native Plugin for Antigravity App (2.0) + IDE + CLI` from the Command Palette.

---

## Zero-Token Skill & MCP Pool Routing

Stop loading 30+ project-specific skills and heavy MCP servers into unrelated chats. Move them to `~/.gemini/skill-pool/` and `~/.gemini/plugin-pool/`, then mount them declaratively per folder:

```bash
# Audit current global token waste
node src/cli.js scope audit

# Move a heavy skill or MCP server out of global auto-discovery into the zero-token pool
node src/cli.js scope pool-move --name my-erp-skill --kind skill
node src/cli.js scope pool-move --name heavy-db-mcp --kind mcp

# Bind skills, MCPs, mandatory read gate & workflow rules to a specific workspace
node src/cli.js scope configure --workspace "/path/to/project" \
  --skills my-erp-skill --mandatory my-erp-skill \
  --enforce-skill-read true --plugins heavy-db-mcp

# Auto-recommend pool skills/plugins based on your workspace stack
node src/cli.js scope recommend --workspace "/path/to/project"
```

---

## Canonical MCP Toolset (4 Ultra-Lean Model Tools + Native MCP App)

| Category | MCP Tools | Purpose |
| :--- | :--- | :--- |
| **Native 2.0 UI App** | `obsidian_hub_ui` (`aux_pane` + `global`) | Interactive graph, memory reader/creator, projects, hygiene & "Attach to Prompt" inside Antigravity App 2.0 |
| **Context & Retrieval** | `obsidian_project_context`, `obsidian_triage`, `obsidian_peek`, `obsidian_search`, `obsidian_read_note` | Instant project briefing, BM25 + 1-hop `[[wikilink]]` graph triage, surgical fix extraction, paginated reading |
| **Memory & Hygiene** | `obsidian_save_memory`, `memory_update`, `obsidian_learn`, `obsidian_antipattern`, `obsidian_consolidate` | Technical fixes, bounded `USER.md`/`MEMORY.md`, rules synced to `.agents/rules/`, duplicate & broken-ref archival |
| **Skills & Folder Scoping** | `skill_get`, `skill_save`, `obsidian_workspace_scope` | Versioned procedural playbooks + zero-token skill/MCP pool routing & intent triggers |
| **Session Continuity** | `obsidian_session` (`save`\|`last`\|`list`\|`recall`\|`prune`) | Daily milestones, recall across sessions, automatic retention pruning |
| **Bridge, Team & Vault** | `obsidian_tool`, `obsidian_status`, `obsidian_sync_all` (`syncTeam`), `obsidian_open_note` | Incremental multi-surface KI bridge, Git `.agents/knowledge/` team sync, GitHub CLI tools, Obsidian Desktop URI |

---

## Obsidian Vault Structure

```text
Obsidian Vault/
├── 00 Antigravity Hub.md            # Central MOC dashboard & stats
├── context-manifest.json            # Pre-indexed BM25 manifest (with live mtime overlay)
├── 00_Agente/
│   ├── SOUL.md                      # Agent identity & execution style
│   ├── USER.md                      # Bounded user profile (<=1,500 chars)
│   ├── MEMORY.md                    # Bounded core facts (<=2,500 chars)
│   └── Memorias/                    # Atomic root-cause fixes & architecture decisions
├── 01_Skills/                       # Versioned procedural playbooks
├── 02_Proyectos/
│   └── <Project>/
│       ├── ARCHITECTURE.md          # Stack, mandatory rules, antipatterns & linked memories
│       ├── WORKFLOW.md              # Project workflow notes
│       └── Skills/                  # Project-scoped skills
├── 03_Sesiones/                     # Daily milestones & Stop-hook auto-checkpoints
└── 04_Herramientas/                 # Dynamic CLI/script tools registry
```

---

## CLI & Slash Commands

| Slash Command | CLI Equivalent | Description |
| :--- | :--- | :--- |
| `/obsidian status` | `npm run doctor` / `node src/cli.js status` | Full diagnostic health check & live hook preview |
| `/obsidian triage <q>` | `node src/cli.js triage "<q>"` | Ultra-compact BM25 triage (<80 tokens) |
| `/obsidian peek <note>` | `node src/cli.js peek "<note>"` | Extract root cause & solution cleanly |
| `/obsidian save <title>` | `node src/cli.js save --title "..." --content "..."` | Persist technical memory to vault |
| `/obsidian learn <rule>` | `node src/cli.js learn "<rule>"` | Save global habit or `[Project] rule` |
| `/obsidian session last` | `node src/cli.js session last` | Recall last session milestone |
| `/obsidian scope audit` | `node src/cli.js scope audit` | Audit global skill/MCP token overhead |
| `/obsidian export` | `node src/cli.js export --password "..."` | Export AES-256-GCM encrypted `.agvault` backup |

---

## Development & Testing

```bash
npm test            # Full regression suite (hooks, BM25, MCP, skill gate, Stop hook, encryption)
npm run doctor      # Live vault, plugin drift & hook dry-run diagnostics
npm run pack-plugin # Build standalone antigravity-obsidian-plugin-<version>.zip
```

---

## Contributing & Support

Contributions, bug reports, and feature ideas are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

If **Obsidian for Antigravity** saves you tokens or stops your AI agent from repeating the same bugs twice, consider **starring the repository** so more Antigravity & Obsidian users can discover it.

---

<p align="center">
  Built with precision by <a href="https://github.com/Davissss2"><strong>Davissss2</strong></a> · Released under the <a href="LICENSE">MIT License</a>
</p>
