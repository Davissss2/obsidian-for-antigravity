<p align="center">
  <img src="https://raw.githubusercontent.com/Davissss2/obsidian-for-antigravity/main/assets/hero-banner.jpg" alt="Obsidian for Antigravity" width="100%" />
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>Español</strong> · <a href="CHANGELOG.md">Changelog</a> · <a href="CONTRIBUTING.md">Contribuir</a>
</p>

# Obsidian for Antigravity (Guia en Español)

**Segundo Cerebro Tecnico Autonomo y Memoria Persistente de Bajo Contexto para Antigravity App (2.0), IDE y CLI.**

Conecta tu boveda local de [Obsidian](https://obsidian.md) con Antigravity AI sin nube ni API keys como **capa visual, determinista y auditable**: incluye **MCP App nativa para Antigravity App 2.0 (`ui://`)**, puente incremental multi-surface con Knowledge Items, recall BM25 con stemming + grafo 1-hop (`[[wikilinks]]`), higiene/consolidacion del vault, aislamiento de skills/MCPs con 0 tokens y un servidor MCP compacto.

---

## Que incluye (v1.15.0)

- **100% Local (Zero Cloud / Zero API Keys):** Todo vive en archivos Markdown estandar dentro de tu Vault de Obsidian.
- **MCP App Nativa en Antigravity App 2.0 (`ui://obsidian/hub.html`):** Panel interactivo `Obsidian Brain` en el panel lateral (`aux_pane`) y sidebar (`global`) con grafo canvas, buscador/creador de memorias, antipatrones, higiene, scope pool y boton "Attach to Prompt" (`ui/update-model-context`).
- **Puente Incremental Multi-Surface con Knowledge Items y Equipo (`src/ki-bridge.js`):** Escanea `app`, `ide` y `cli`, refresca KIs cambiados por hash preservando `## Notas Humanas` y sincroniza antipatrones/memorias `team` en `.agents/knowledge/` versionable en Git.
- **4 Hooks Nativos de Ciclo de Vida (Contexto Afinado):**
  - `SessionStart`: presupuesto priorizado sin cortes a mitad de palabra, normalizacion de alias/slugs de proyecto (`Recodul ERP` / `crm`), exclusion de directorios home/raiz (`Usuario`), ultima sesion limpia con archivos editados, reglas, antipatrones y memorias frescas.
  - `PreInvocation`: recall BM25 con **stemming ES/EN**, expansion de **1 salto por `[[wikilinks]]`** (salientes + backlinks), blueprints y snippet contextual en `invocationNum === 0` (0 tokens si no coincide).
  - `PreToolUse`: bloquea ediciones si `enforceSkillRead: true` esta activo hasta leer con `read_file` las `SKILL.md` obligatorias.
  - `Stop`: extrae resumen real del turno (sin prompts recortados ni duplicados consecutivos), rutas relativas limpias e ignora directorios home/vault.
- **Consolidacion e Higiene (`obsidian_consolidate` / `npm run consolidate`):** Detecta duplicados (Jaccard), rutas rotas del proyecto, huerfanas antiguas y solapes con KIs nativos, archivando de forma segura en `99_Archivo/Memorias/`.
- **Pool de Skills y MCPs con Cero Tokens (`obsidian_workspace_scope`):** Mueve skills y MCPs especificos a `~/.gemini/skill-pool/` y `~/.gemini/plugin-pool/` y montalos solo en la carpeta donde aplican.
- **4 Herramientas MCP Ultra-Finas (`-61.5%` tokens de schema) + Zero-Scan Memory (`Mapa:` + Hotspots vivos + File-Pointer Recall) + Proteccion de cuota en skills (>12 KB, duplicadas y `compact_skill` 1-clic) + CLI `doctor`:** Diagnostico instantaneo con `npm run doctor`. *(Todos los nombres de tools anteriores siguen siendo retrocompatibles.)*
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

O descarga directa sin `git`: descomprime [`antigravity-obsidian-plugin-1.15.0.zip`](antigravity-obsidian-plugin-1.15.0.zip) dentro de `~/.gemini/config/plugins/`.

### Extension IDE (VSIX / Open VSX)

```bash
ovsx install Davissss2.obsidian-for-antigravity
# o desde el paquete local:
code --install-extension obsidian-for-antigravity-1.15.0.vsix
```

---

## Comandos Clave

- `npm run doctor` — Diagnostico completo (vault, drift del plugin, hooks, KIs nativos, higiene y simulacion de `SessionStart`).
- `npm run consolidate` — Auditoria de duplicados, rutas rotas y notas huerfanas (`--apply` para archivar en `99_Archivo/Memorias/`).
- `node src/cli.js team-sync` — Sincroniza antipatrones y memorias `team` con `.agents/knowledge/`.
- `npm test` — Suite completa de regresion.
- `npm run pack-plugin` — Genera `antigravity-obsidian-plugin-<version>.zip`.
- `node src/cli.js scope audit` — Audita tokens desperdiciados por skills/MCPs globales.
- `/obsidian status`, `/obsidian triage <q>`, `/obsidian peek <nota>`, `/obsidian save <titulo>`, `/obsidian learn <regla>`, `/obsidian session last`.

---

## Licencia

MIT License — ver [LICENSE](LICENSE). Autor: [Davissss2](https://github.com/Davissss2).
