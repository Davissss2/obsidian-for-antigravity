---
trigger: always_on
description: Protocolo de ingenieria y control de cambios obligatorio para obsidian-for-antigravity
---

# Project Workflow (obsi)

Sigue este ciclo en orden en cualquier tarea de codigo, configuracion o arquitectura en este repositorio.

## 1. Diagnosticar antes de editar
- Prohibido editar a ciegas: lee primero los archivos objetivo y sus dependencias acopladas.
- Identifica causa raiz, alcance exacto e invariantes afectadas antes de escribir codigo.

## 2. Gate de planificacion (freno obligatorio)
- **Cambio multi-archivo, arquitectura, hooks, MCP, UI, instalador o alcance ambiguo**:
  1. Carga la skill `.agents/skills/obsi-change/SKILL.md`.
  2. Presenta un plan breve (causa/objetivo, archivos a tocar, invariantes/riesgos, verificacion) y espera aprobacion del usuario antes de editar.
- **Fix trivial de 1 archivo** (typo, ajuste aislado, bug puntual sin ambiguedad): edita directamente manteniendo las fases 1, 3 y 4.

## 3. Cambio minimo y limpio
- Aplica cambios quirurgicos limitados al objetivo; cero refactors no pedidos.
- Respeta invariantes del proyecto:
  - Hooks (`SessionStart`, `PreInvocation`, `PreToolUse`, `Stop`): `<50ms`, siempre fail-open (`{}` o `{ decision: "allow" }`), prohibido cargar `src/sync-engine.js` en hot paths (usar `src/project-context-fast.js`).
  - Seguridad: `execFile`/`spawn` con `shell: false` (nunca shell injection).
  - Multiplataforma: normalizar rutas Windows/macOS/Linux.
  - Higiene de tokens y cache: nunca volcar indices sin limite en rules `always_on` ni `SessionStart`.

## 4. Verificacion obligatoria antes de cerrar
- Anade o actualiza tests de regresion en `test/verify.test.js` cuando cambies comportamiento.
- Ejecuta `npm test` y `npm run doctor`.
- Si tocaste scripts runtime del plugin (`src/*.js`), verifica que `src/plugin-installer.js` y `scripts/pack-plugin.js` esten sincronizados.
- Prohibido dar una tarea por terminada con tests rotos o sin ejecutar.

## 5. Entrega y release
- Al preparar una entrega/release (o al completar un ciclo publicable segun `project-rules.md`), carga y ejecuta `.agents/skills/obsi-release/SKILL.md` sin omitir pasos.
- Si el usuario pide explicitamente solo probar o guardar cambios en local sin release/push, respeta esa instruccion.
