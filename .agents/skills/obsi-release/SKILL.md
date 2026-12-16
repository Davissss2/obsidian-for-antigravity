---
name: obsi-release
description: >-
  Complete release and delivery runbook for obsidian-for-antigravity (obsi):
  version bump, changelog and README sync, test and doctor gates, plugin zip
  packaging, local plugin reinstall, VSIX build, stale artifact cleanup,
  Conventional Commit, and git push origin main.
---

# obsi Release Runbook

Ejecuta estos pasos en orden exacto al cerrar un ciclo publicable de `obsidian-for-antigravity`.

## 1. Incrementar version (patch estricto salvo indicacion contraria)
- Incrementar `X.Y.Z` -> `X.Y.(Z+1)` en:
  1. `package.json` (`"version"`)
  2. `src/version.js` (`FALLBACK_VERSION`)

## 2. Sincronizar documentacion
- `CHANGELOG.md`: anadir entrada arriba para la nueva version con fecha y resumen conciso de cambios.
- `README.md`: actualizar badge de version, enlace a `antigravity-obsidian-plugin-<version>.zip` y comando `code --install-extension obsidian-for-antigravity-<version>.vsix`.
- `README.es.md`: actualizar encabezado de version, enlace al `.zip` y comando `.vsix`.

## 3. Gates de verificacion antes de empaquetar
Ejecutar y comprobar exit code `0`:
```powershell
npm test
npm run doctor
```
No continuar si algun test o check falla.

## 4. Empaquetar plugin y VSIX
1. Generar bundle ZIP del plugin:
   ```powershell
   npm run pack-plugin
   ```
2. Reinstalar plugin local para mantener el entorno actualizado:
   ```powershell
   npm run install-plugin
   ```
3. Generar paquete VSIX de la extension:
   ```powershell
   npx --yes @vscode/vsce package
   ```
4. Verificar que existen los artefactos nuevos en raiz:
   - `antigravity-obsidian-plugin-<version>.zip`
   - `obsidian-for-antigravity-<version>.vsix`

## 5. Limpiar artefactos anteriores en Git
- Eliminar con `git rm` cualquier `.vsix` y `antigravity-obsidian-plugin-*.zip` de versiones anteriores para conservar solo los de la version actual.
- Verificar `git status --short` para confirmar que no hay archivos temporales ni basura.

## 6. Commit y push
- Commit usando **Conventional Commits en ingles** (ej: `feat(release): v1.14.3 ...` o `fix(release): v1.14.3 ...`).
- Ejecutar `git push origin main`.
- Verificar `git status --short` limpio tras el push.

## 7. Memoria de sesion (opcional si hubo hito relevante)
- Guardar checkpoint conciso via `obsidian_session` (`action: "save"`) con la nueva version y archivos principales modificados.
