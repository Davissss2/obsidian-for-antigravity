---
name: obsi-change
description: >-
  Engineering checklist, file coupling matrix, and architecture invariants for
  making multi-file, feature, hook, MCP, UI, or installer changes in obsidian-for-antigravity (obsi).
  Load before planning or editing non-trivial changes in this repository.
---

# obsi Change Workflow

Usa esta skill antes de planificar o ejecutar cambios multi-archivo, de arquitectura, hooks, MCP, UI o instalador en `obsidian-for-antigravity`.

## 1. Mapa de acoplamiento (archivos que van juntos)

Antes de cerrar el plan, comprueba todas las filas aplicables:

| Si modificas o anades... | Debes revisar / actualizar tambien... |
| :--- | :--- |
| Nuevo modulo runtime en `src/*.js` | `src/plugin-installer.js` (`filesToCopy` + `chmod` Unix) y `scripts/pack-plugin.js` (`filesToCopy`) |
| Hooks (`src/*-hook.js`) | `src/plugin-installer.js` (`hooks.json`), `scripts/pack-plugin.js` (`hooks.json`), `test/verify.test.js` |
| Tools MCP en `src/mcp-server.js` | `src/skill-installer.js` (rules/SKILL + limpieza de esquemas legacy), `src/mcp-app-ui.js` (si la UI llama la tool), `test/verify.test.js` |
| UI MCP App (`src/mcp-app-ui.js`) | `src/mcp-server.js` (`obsidian_hub_ui` / `obsidian_ui_action`), `test/verify.test.js` |
| UI VS Code (`extension.js`, `media/main.js`, `media/style.css`) | `package.json` (`contributes.commands`, `views`, `configuration`) |
| Rules/Skills generadas del plugin | `src/skill-installer.js` (perfiles de token + idiomas EN/ES + cache safety), `test/verify.test.js` |
| CLI o comandos de diagnostico | `src/cli.js`, `src/obsidian-runner.js`, `package.json` (`scripts`) |
| Version del paquete | `package.json`, `src/version.js` (`FALLBACK_VERSION`), `README.md`, `README.es.md`, `CHANGELOG.md` |

## 2. Invariantes obligatorias de arquitectura

1. **Hooks ultrarrapidos y fail-open**:
   - `session-start-hook.js`, `intent-trigger-hook.js`, `skill-gate-hook.js`, `stop-checkpoint-hook.js` deben ejecutarse en `<50ms`.
   - Nunca importar `src/sync-engine.js` en rutas calientes de hooks; usar `src/project-context-fast.js`.
   - Ante cualquier error, devolver salida valida fail-open (`{}` o `{ decision: "allow" }`) con exit code `0`.
2. **Cero cloud y cero shell injection**:
   - Todo corre local (Node.js + Obsidian vault).
   - Usar `execFile`/`execFileSync`/`spawn` con `shell: false` y argumentos en array.
3. **Presupuesto de tokens y cache de prompt**:
   - No inyectar contenido dinamico variable (timestamps, contadores cambiantes) en `AGENTS.md` / rules `always_on` para no invalidar el prompt cache.
   - Mantener inyecciones de `SessionStart` y `PreInvocation` acotadas.
4. **Compatibilidad multiplataforma**:
   - Normalizar separadores Windows (`\\` -> `/`) y rutas JSON-escaped en transcripts y hooks.
   - Mantener `.vscodeignore` excluyendo `.agents/**`, `test/**`, `scripts/**`, `*.vsix`, `*.zip`.

## 3. Formato del plan previo (para aprobacion del usuario)

Presenta al usuario antes de editar:
- **Objetivo / causa**: que se resuelve en 1 linea.
- **Archivos a tocar**: lista exacta basada en el mapa de acoplamiento.
- **Invariantes / riesgos**: que restricciones se vigilan.
- **Verificacion**: tests nuevos/actualizados y comandos a ejecutar.

## 4. Verificacion minima tras editar

1. Anadir o actualizar aserciones de regresion en `test/verify.test.js`.
2. Ejecutar:
   ```powershell
   npm test
   npm run doctor
   ```
3. Si cambiaron archivos runtime del plugin (`src/*.js`), probar instalacion local si aplica (`npm run install-plugin` y `npm run plugin-status`) o indicar al usuario que falta reinstalar/empaquetar.
