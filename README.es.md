<p align="center">
  <img src="https://raw.githubusercontent.com/Davissss2/obsidian-for-antigravity/main/assets/hero-banner.jpg" alt="Obsidian for Antigravity" width="100%" />
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>Español</strong> · <a href="CHANGELOG.md">Changelog</a> · <a href="CONTRIBUTING.md">Contribuir</a>
</p>

# Obsidian for Antigravity (Guia en Español)

**Segundo Cerebro Tecnico Autonomo y Memoria Persistente de Bajo Contexto para Antigravity App (2.0), IDE y CLI.**

Conecta tu boveda local de [Obsidian](https://obsidian.md) con Antigravity AI sin nube ni API keys mediante 4 hooks nativos, recall automatico de memoria por prompt, aislamiento de skills/MCPs con 0 tokens y un servidor MCP compacto de 17 herramientas.

---

## Que incluye (v1.12.1)

- **100% Local (Zero Cloud / Zero API Keys):** Todo vive en archivos Markdown estandar dentro de tu Vault de Obsidian.
- **4 Hooks Nativos de Ciclo de Vida:**
  - `SessionStart`: inyecta en ~350 tokens el stack real (con soporte monorepo), ultima sesion, reglas obligatorias, antipatrones (guion y numerados), memorias recientes del proyecto (incluso notas recien creadas a mano en Obsidian) y skills obligatorias.
  - `PreInvocation`: ejecuta recall BM25 automatico sobre tus memorias cuando `invocationNum === 0` y dispara skills dinamicas por intencion (0 tokens en turnos sin coincidencia ni bucles de tools).
  - `PreToolUse`: bloquea ediciones si `enforceSkillRead: true` esta activo hasta que la IA lea con `read_file` las `SKILL.md` obligatorias (compatible con rutas Windows del `transcript.jsonl` real).
  - `Stop`: guarda un micro-checkpoint diario en `03_Sesiones/` solo cuando el turno modifico archivos (sin spam y sin bloquear nunca el cierre).
- **Pool de Skills y MCPs con Cero Tokens (`obsidian_workspace_scope`):** Mueve skills y MCPs especificos a `~/.gemini/skill-pool/` y `~/.gemini/plugin-pool/` y montalos solo en la carpeta donde aplican.
- **17 Herramientas MCP Canonicas + CLI `doctor`:** Diagnostico instantaneo con `npm run doctor` para verificar drift del plugin, `hooks.json` y previsualizacion en vivo de `SessionStart`.
- **Respaldo Cifrado `.agvault` (AES-256-GCM + scrypt + gzip)** y auto-commit Git opcional del vault.

---

## Instalacion Rapida

### Plugin Nativo para Antigravity App (2.0), IDE y CLI (Recomendado)

```bash
git clone https://github.com/Davissss2/obsidian-for-antigravity.git
cd obsidian-for-antigravity
node install-plugin.js
npm run doctor
```

O descarga directa sin `git`: descomprime [`antigravity-obsidian-plugin-1.12.1.zip`](antigravity-obsidian-plugin-1.12.1.zip) dentro de `~/.gemini/config/plugins/`.

### Extension IDE (VSIX / Open VSX)

```bash
ovsx install Davissss2.obsidian-for-antigravity
# o desde el paquete local:
code --install-extension obsidian-for-antigravity-1.12.1.vsix
```

---

## Comandos Clave

- `npm run doctor` — Diagnostico completo (vault, drift del plugin, hooks y simulacion de `SessionStart`).
- `npm test` — Suite completa de regresion.
- `npm run pack-plugin` — Genera `antigravity-obsidian-plugin-<version>.zip`.
- `node src/cli.js scope audit` — Audita tokens desperdiciados por skills/MCPs globales.
- `/obsidian status`, `/obsidian triage <q>`, `/obsidian peek <nota>`, `/obsidian save <titulo>`, `/obsidian learn <regla>`, `/obsidian session last`.

---

## Licencia

MIT License — ver [LICENSE](LICENSE). Autor: [Davissss2](https://github.com/Davissss2).
