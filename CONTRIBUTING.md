# Contributing to Obsidian for Antigravity

Thanks for considering a contribution! This project focuses on **zero-cloud reliability**, **strict token hygiene**, and **sub-50ms hook execution** across Windows, macOS, and Linux.

## Quick Setup

```bash
git clone https://github.com/Davissss2/obsidian-for-antigravity.git
cd obsidian-for-antigravity
npm test
npm run doctor
```

## Architecture Guidelines

- **Keep hooks lightweight:** `SessionStart`, `PreInvocation`, `PreToolUse`, and `Stop` hooks must stay fast (avoid loading `src/sync-engine.js` in hot paths; use `src/project-context-fast.js`) and always fail open (`{}` or `{ decision: "allow" }`).
- **Preserve token budgets:** Never dump unbounded vault indexes into always-on rules or `SessionStart`.
- **Cross-platform paths:** Normalize Windows backslashes and JSON-encoded transcript arguments cleanly.
- **No shell injection:** Always use `execFile` / `spawn` with `shell: false`.

## Pull Request Checklist

1. Add or update regression assertions in `test/verify.test.js`.
2. Ensure `npm test` passes cleanly.
3. Update `CHANGELOG.md` when introducing user-visible changes.
4. Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`).
