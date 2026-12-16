---
trigger: always_on
description: Reglas y Condiciones Obligatorias del Proyecto — obsidian-for-antigravity
---

# Reglas Obligatorias del Proyecto (obsidian-for-antigravity)

## Condiciones y Flujo de Trabajo
- [obsidian-for-antigravity] Versionado procedural estricto: incrementar siempre el patch version (ej: 1.7.0 -> 1.7.1) en cada ciclo para permitir publicación inmediata en marketplaces sin conflictos.
- [obsidian-for-antigravity] La extensión es una herramienta 100% autónoma para la IA: la IA gestiona la memoria, guarda checkpoints, crea scripts y mantiene blueprints por sí misma sin depender de que el usuario lo pida manualmente.
- [obsidian-for-antigravity] If Obsidian is missing on system, notify user with download link and vault directory picker; consolidate project registry into single knowledge item to avoid token waste.
- [obsi] Flujo de entrega obligatorio: siempre actualizar CHANGELOG.md y README.md con la nueva version, generar el paquete VSIX con vsce, mantener en git unicamente el .vsix mas reciente (eliminar anteriores con git rm), y hacer commit (Conventional Commits en ingles) y git push origin main siempre.
