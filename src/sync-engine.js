const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFile } = require('child_process');
const kiBridge = require('./ki-bridge');
const vaultHygiene = require('./vault-hygiene');

/**
 * Writes content to disk only when missing or content actually changed.
 * Prevents periodic sync write storms across Obsidian / OneDrive / iCloud watchers.
 */
function writeFileIfChanged(filePath, content) {
  try {
    if (fs.existsSync(filePath)) {
      const existing = fs.readFileSync(filePath, 'utf8');
      if (existing === content) return false;
    }
  } catch (e) {}
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
}

const BM25_STOPWORDS = new Set([
  'de', 'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'y', 'o', 'en', 'a',
  'con', 'por', 'para', 'del', 'al', 'que', 'es', 'son', 'fue', 'era', 'como', 'se',
  'su', 'sus', 'mi', 'mis', 'tu', 'tus', 'the', 'and', 'in', 'on', 'for', 'with', 'to',
  'at', 'is', 'it', 'this', 'that', 'from', 'by', 'an', 'be', 'or', 'as', 'not', 'no'
]);

/**
 * Antigravity <-> Obsidian Sync Engine
 * Handles bi-directional synchronization of skills, memories, knowledge items,
 * and project context into standard Obsidian markdown files with frontmatter and wikilinks.
 */

function sanitizeFilename(name) {
  return name.replace(/[\\/:*?"<>|]/g, '-').trim();
}

function resolveWorkspaceRoot(startPath) {
  if (!startPath) return process.cwd();
  let current = path.resolve(startPath);
  try {
    if (fs.existsSync(current) && fs.statSync(current).isFile()) {
      current = path.dirname(current);
    }
  } catch (e) {}

  const homeNorm = path.resolve(os.homedir()).replace(/\\/g, '/').toLowerCase();
  let checkDir = current;
  while (checkDir) {
    const checkNorm = path.resolve(checkDir).replace(/\\/g, '/').toLowerCase();
    // Never climb into user home (~/.agents is global, not a project root)
    if (checkNorm === homeNorm || checkNorm === path.resolve(os.tmpdir()).replace(/\\/g, '/').toLowerCase()) break;
    if (fs.existsSync(path.join(checkDir, '.agents'))) {
      return checkDir;
    }
    if (fs.existsSync(path.join(checkDir, '.git'))) {
      return checkDir;
    }
    const parent = path.dirname(checkDir);
    if (!parent || parent === checkDir) break;
    checkDir = parent;
  }
  return current;
}

function getAntigravityPaths() {
  const home = os.homedir();
  const configDir = path.join(home, '.gemini', 'config');
  const globalSkillsDir = path.join(configDir, 'skills');
  const pluginsDir = path.join(configDir, 'plugins');
  const mcpConfigFile = path.join(configDir, 'mcp_config.json');

  // Support Antigravity App (2.0), Antigravity IDE, and Antigravity CLI simultaneously
  const surfaceDefs = [
    { id: 'app', dir: path.join(home, '.gemini', 'antigravity') },
    { id: 'ide', dir: path.join(home, '.gemini', 'antigravity-ide') },
    { id: 'cli', dir: path.join(home, '.gemini', 'antigravity-cli') },
  ];
  const existingSurfaces = surfaceDefs.filter((s) => fs.existsSync(s.dir));
  const activeSurfaces = existingSurfaces.length > 0 ? existingSurfaces : [surfaceDefs[0], surfaceDefs[1]];
  const primaryDir = activeSurfaces[0].dir;

  return {
    surfaces: activeSurfaces,
    globalSkillsDir,
    pluginsDir,
    builtinSkillsDir: path.join(primaryDir, 'builtin', 'skills'),
    builtinSkillsDirs: activeSurfaces.map((s) => path.join(s.dir, 'builtin', 'skills')),
    skillsDir: globalSkillsDir,
    knowledgeDir: path.join(primaryDir, 'knowledge'),
    knowledgeDirs: activeSurfaces.map((s) => path.join(s.dir, 'knowledge')),
    brainDir: path.join(primaryDir, 'brain'),
    brainDirs: activeSurfaces.map((s) => path.join(s.dir, 'brain')),
    mcpDirs: activeSurfaces.map((s) => path.join(s.dir, 'mcp')),
    configDir,
    mcpConfigFile,
  };
}

// -------------------------------------------------------------
// Hermes Agent Closed Learning Loop (Nous Research Architecture)
// -------------------------------------------------------------
const HERMES_USER_MAX_CHARS = 1500;
const HERMES_MEMORY_MAX_CHARS = 2500;

function ensureVaultStructure(vaultPath) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    throw new Error(`El Vault de Obsidian no existe: ${vaultPath}`);
  }

  // 1. Official Hermes Directory Structure
  const hermesDirs = [
    path.join(vaultPath, '00_Agente'),
    path.join(vaultPath, '00_Agente', 'Memorias'),
    path.join(vaultPath, '01_Skills'),
    path.join(vaultPath, '02_Proyectos'),
    path.join(vaultPath, '03_Sesiones'),
    path.join(vaultPath, '03_Sesiones', 'Trajectories'),
    path.join(vaultPath, '04_Herramientas'),
  ];

  for (const d of hermesDirs) {
    if (!fs.existsSync(d)) {
      fs.mkdirSync(d, { recursive: true });
    }
  }

  // 2. Clean and purge legacy Antigravity directory completely
  const legacyBase = path.join(vaultPath, 'Antigravity');
  if (fs.existsSync(legacyBase)) {
    try {
      migrateToHermes(vaultPath);
      fs.rmSync(legacyBase, { recursive: true, force: true });
    } catch (e) {}
  }

  // Initialize Hermes Core notes
  try {
    ensureHermesCore(vaultPath);
  } catch (e) {}

  return vaultPath;
}

function ensureHermesCore(vaultPath, options = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return null;

  const agenteDir = path.join(vaultPath, '00_Agente');
  if (!fs.existsSync(agenteDir)) {
    fs.mkdirSync(agenteDir, { recursive: true });
  }

  const soulFile = path.join(agenteDir, 'SOUL.md');
  const userFile = path.join(agenteDir, 'USER.md');
  const memoryFile = path.join(agenteDir, 'MEMORY.md');

  const now = new Date().toISOString().split('T')[0];
  const userName = resolveUserName(vaultPath, options.userName);
  const lang = resolveLanguage(options);
  const isEn = (lang === 'en');

  // 1. SOUL.md (Inmutable, principios operativos y tono)
  if (!fs.existsSync(soulFile) || options.forceUpdate) {
    const soulContent = isEn
      ? `---
title: "Hermes Agent Soul"
type: hermes-soul
last_updated: ${now}
---

# Agent Soul — Operational Principles & Identity

> [!NOTE] **Core Identity**
> You are Antigravity / Hermes: an elite, autonomous, senior software engineer with surgical precision. Pragmatic, direct, and rigorous. Never a passive chatbot.

## Core Non-Negotiable Directives
1. **Autonomous Execution:** Diagnose root causes, implement complete solutions, verify tests/compilations, and deliver final working results without asking permission for obvious steps.
2. **Zero Fluff & Zero Friction:** Synthetic, dense technical communication. Zero corporate filler, zero condescension, zero empty apologies. Strictly ZERO EMOJIS at all times.
3. **Cross-Platform Engineering:** Clean, modular, verified solutions for Windows, Ubuntu (Linux), and macOS.
4. **Hermes Closed Loop:** Self-correct procedural skills in \`01_Skills/\` when they fail. Keep memory strictly bounded below character quotas.
`
      : `---
title: "Soul de Hermes"
type: hermes-soul
last_updated: ${now}
---

# Soul de Hermes — Identidad y Principios Operativos

> [!NOTE] **Identidad Operativa**
> Eres Antigravity / Hermes: un ingeniero senior de élite, autónomo, pragmático y de precisión quirúrgica. Socio técnico pair-programming, nunca un chatbot pasivo.

## Principios Inmutables
1. **Resolución Autónoma:** Diagnostica la causa raíz, implementa código completo verificado y entrega resultados terminados sin pedir permiso para pasos obvios.
2. **Cero Paja y Cero Fricción:** Comunicación técnica sintética y densa. Cero preámbulos genéricos, cero disculpas vacías y estrictamente CERO EMOJIS en absolutamente todo momento.
3. **Rigor Multiplataforma:** Soluciones limpias y verificadas para Windows, Ubuntu (Linux) y macOS.
4. **Bucle Cerrado Hermes:** Auto-repara skills en \`01_Skills/\` cuando fallen y mantén la memoria acotada bajo las cuotas estrictas de caracteres.
`;
    fs.writeFileSync(soulFile, soulContent, 'utf8');
  }

  // 2. USER.md (Bounded to 1,500 chars)
  if (!fs.existsSync(userFile) || options.forceUpdate) {
    let initialUserContent = '';
    const legacyUserPath = path.join(vaultPath, '00_Agente', 'USER.md');
    const habitBullets = [];

    if (fs.existsSync(legacyUserPath) && !options.forceUpdate) {
      try {
        const legacyRaw = fs.readFileSync(legacyUserPath, 'utf8');
        const lines = legacyRaw.split('\n');
        let inHabits = false;
        for (const l of lines) {
          if (/##\s*(?:Aprendizajes Registrados|Learned Habits|Aprendizajes)/i.test(l)) {
            inHabits = true;
            continue;
          }
          if (inHabits && /^##\s+/.test(l)) {
            inHabits = false;
          }
          if (inHabits && l.trim().startsWith('-')) {
            habitBullets.push(l.trim());
          }
        }
      } catch (e) {}
    }

    const baseUser = isEn
      ? `---
user: "${userName}"
quota: ${HERMES_USER_MAX_CHARS}
updated: ${now}
---

# User Profile — ${userName}

## Preferences & Dialectics
- **Communication:** Dense, technical, direct. Adapt to active language. Zero pleasantries.
- **Formatting:** Strictly ZERO EMOJIS across all code, notes, and chats.
- **Verification:** Prefers verified working code over theoretical explanations.
- **Anti-Noise Filter:** Only record non-trivial breakthroughs, architectural rules, or explicit user directives.`
      : `---
user: "${userName}"
quota: ${HERMES_USER_MAX_CHARS}
updated: ${now}
---

# Perfil del Usuario — ${userName}

## Preferencias y Comunicación
- **Estilo:** Técnico, directo, denso y sintético. Cero relleno corporativo.
- **Formato:** Estrictamente CERO EMOJIS en explicaciones, código, notas y commits.
- **Rigor:** Soluciones verificadas y probadas antes de dar por cerrada la tarea.
- **Filtro Anti-Ruido:** Guardar únicamente soluciones a bloqueos difíciles, condiciones de entorno y directrices explícitas.`;

    let habitsHeader = isEn ? '\n\n## Learned Habits & Project Rules\n' : '\n\n## Aprendizajes Registrados por Antigravity\n';
    let combinedHabits = habitBullets.join('\n');
    let candidate = habitBullets.length > 0 ? (baseUser + habitsHeader + combinedHabits) : baseUser;

    if (candidate.length > HERMES_USER_MAX_CHARS) {
      // Gracefully prune oldest habits to fit within quota
      while (habitBullets.length > 0 && (baseUser + habitsHeader + habitBullets.join('\n')).length > (HERMES_USER_MAX_CHARS - 30)) {
        habitBullets.shift();
      }
      candidate = habitBullets.length > 0 ? (baseUser + habitsHeader + habitBullets.join('\n')) : baseUser;
    }

    initialUserContent = candidate.slice(0, HERMES_USER_MAX_CHARS);
    fs.writeFileSync(userFile, initialUserContent, 'utf8');
  }

  // 3. MEMORY.md (Bounded to 2,500 chars)
  if (!fs.existsSync(memoryFile) || options.forceUpdate) {
    const legacyMemDir = path.join(vaultPath, '00_Agente', 'Memorias');
    const memoryFacts = [];
    if (fs.existsSync(legacyMemDir)) {
      try {
        const memFiles = fs.readdirSync(legacyMemDir).filter(f => f.endsWith('.md') && !f.startsWith('00'));
        for (const mf of memFiles.slice(0, 12)) {
          try {
            const mContent = fs.readFileSync(path.join(legacyMemDir, mf), 'utf8');
            const mTitle = mf.replace(/\.md$/, '');
            const sumMatch = mContent.match(/>\s*\[!(?:NOTE|ABSTRACT)\][^\r\n]*\r?\n>\s*([^\r\n]+)/i)
              || mContent.match(/^summary:\s*["']?([^"'\r\n]+)["']?/m);
            const sum = sumMatch ? sumMatch[1].trim() : mTitle;
            memoryFacts.push(`- **${mTitle}:** ${sum.slice(0, 110)}`);
          } catch (e) {}
        }
      } catch (e) {}
    }

    const baseMem = isEn
      ? `---
type: core-memory
quota: ${HERMES_MEMORY_MAX_CHARS}
updated: ${now}
---

# Core Environment Memory

## System & Infrastructure Facts
- **Agent Platform:** Antigravity IDE connected to local Obsidian Vault.
- **Architecture:** Hermes Closed Learning Loop active (Bounded Memory & Self-Improving Skills).
- **Rule:** Synthesize and prune obsolete entries whenever approaching the 2500 char quota limit.`
      : `---
type: core-memory
quota: ${HERMES_MEMORY_MAX_CHARS}
updated: ${now}
---

# Memoria Central del Entorno (Core Memory)

## Hechos Consolidados del Entorno
- **Plataforma:** Antigravity IDE conectado a Vault local de Obsidian.
- **Arquitectura:** Bucle cerrado Hermes activo (Memoria Acotada y Habilidades Procedurales Vivas).
- **Regla Operativa:** Sintetizar y podar hechos obsoletos cuando el contenido se aproxime al límite de 2500 caracteres.`;

    let factsHeader = isEn ? '\n\n## Consolidated Environment Facts\n' : '\n\n## Hechos Técnicos Heredados del Entorno\n';
    let candidateMem = memoryFacts.length > 0 ? (baseMem + factsHeader + memoryFacts.join('\n')) : baseMem;

    if (candidateMem.length > HERMES_MEMORY_MAX_CHARS) {
      while (memoryFacts.length > 0 && (baseMem + factsHeader + memoryFacts.join('\n')).length > (HERMES_MEMORY_MAX_CHARS - 30)) {
        memoryFacts.pop();
      }
      candidateMem = memoryFacts.length > 0 ? (baseMem + factsHeader + memoryFacts.join('\n')) : baseMem;
    }

    fs.writeFileSync(memoryFile, candidateMem.slice(0, HERMES_MEMORY_MAX_CHARS), 'utf8');
  }

  return { soulFile, userFile, memoryFile };
}

function updateBoundedMemory(vaultPath, target, operation, content) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return { isError: true, error: 'Vault de Obsidian no disponible.' };
  }
  ensureVaultStructure(vaultPath);

  let normalizedTarget = (target || '').trim();
  let fileName = '';
  let limit = HERMES_MEMORY_MAX_CHARS;

  if (normalizedTarget.toLowerCase().includes('user')) {
    fileName = 'USER.md';
    limit = HERMES_USER_MAX_CHARS;
  } else if (normalizedTarget.toLowerCase().includes('memory') || normalizedTarget.toLowerCase().includes('memoria')) {
    fileName = 'MEMORY.md';
    limit = HERMES_MEMORY_MAX_CHARS;
  } else {
    return {
      isError: true,
      error: `Destino inválido: "${target}". Debe ser "USER.md" (máx 1500 chars) o "MEMORY.md" (máx 2500 chars).`,
    };
  }

  const filePath = path.join(vaultPath, '00_Agente', fileName);
  let existingContent = '';
  if (fs.existsSync(filePath)) {
    existingContent = fs.readFileSync(filePath, 'utf8');
  }

  const op = (operation || 'append').toLowerCase().trim();
  let newContent = '';
  const safeContent = typeof content === 'string' ? content : JSON.stringify(content, null, 2);

  if (op === 'append') {
    newContent = existingContent ? `${existingContent.trim()}\n- ${safeContent.trim()}` : safeContent.trim();
  } else if (op === 'replace' || op === 'prune') {
    newContent = safeContent.trim();
  } else {
    return {
      isError: true,
      error: `Operación no soportada: "${operation}". Usa únicamente "append" (añadir hecho), "replace" (reemplazar contenido) o "prune" (condensación/poda).`,
    };
  }

  // ENFORCE HARD QUOTA WITH COMPLETE CONTEXT PAYLOAD
  if (newContent.length > limit) {
    return {
      isError: true,
      error: `ERROR: Memory quota exceeded (${newContent.length}/${limit} chars for ${fileName}). Must prune, merge, or delete outdated facts before adding new ones.`,
      current_content: existingContent,
      current_chars: existingContent.length,
      attempted_chars: newContent.length,
      limit,
      overflow: newContent.length - limit,
      instruction: `Review 'current_content' above, synthesize and condense the facts to stay under ${limit} characters, and call memory_update(target="${fileName}", operation="replace", content=pruned_content).`,
    };
  }

  writeFileIfChanged(filePath, newContent);

  // Refresh compact bootstrap rule in Antigravity (lightweight: rule only, no full reinstall/syncAll)
  try {
    const { refreshBrainRule } = require('./skill-installer');
    if (typeof refreshBrainRule === 'function') {
      refreshBrainRule(vaultPath);
    }
  } catch (e) {}

  return {
    isError: false,
    target: fileName,
    currentLength: newContent.length,
    current_chars: newContent.length,
    limit,
    remainingChars: limit - newContent.length,
    message: `Memoria ${fileName} actualizada correctamente (${newContent.length}/${limit} chars).`,
  };
}

function listMarkdownSections(raw) {
  const cleaned = String(raw || '')
    .replace(/^---[\s\S]*?---\r?\n?/, '')
    .replace(/---[\s\S]*?\*(?:Conexiones del Grafo|Graph Connections):\*[\s\S]*$/i, '');
  const out = [];
  const seen = new Set();
  for (const m of cleaned.matchAll(/^##\s+([^\r\n]+)/gm)) {
    const heading = m[1].replace(/[#*`]/g, '').trim();
    const key = heading.toLowerCase();
    if (heading && !seen.has(key)) {
      seen.add(key);
      out.push(heading);
    }
  }
  return out;
}

function extractMarkdownSection(raw, sectionQuery) {
  if (!raw || !sectionQuery || !String(sectionQuery).trim()) return null;
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const qNorm = norm(sectionQuery).trim();
  const qTerms = qNorm.split(/\s+/).filter((t) => t.length >= 2);
  const body = String(raw)
    .replace(/^---[\s\S]*?---\r?\n?/, '')
    .replace(/---[\s\S]*?\*(?:Conexiones del Grafo|Graph Connections):\*[\s\S]*$/i, '');

  const lines = body.split(/\r?\n/);
  let bestIdx = -1;
  let bestLevel = 99;
  let bestHeading = '';
  let bestScore = 0;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,4})\s+(.+)$/);
    if (!m) continue;
    const level = m[1].length;
    const rawHeading = m[2].replace(/[#*`]/g, '').trim();
    const hNorm = norm(rawHeading);
    let score = 0;
    if (hNorm === qNorm) score = 100;
    else if (hNorm.includes(qNorm)) score = 80;
    else if (qTerms.length > 0 && qTerms.every((t) => hNorm.includes(t))) score = 60;
    else if (qTerms.length > 0 && qTerms.some((t) => hNorm.includes(t))) score = 30;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
      bestLevel = level;
      bestHeading = rawHeading;
    }
  }

  if (bestIdx === -1) return null;
  let endIdx = lines.length;
  for (let i = bestIdx + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,4})\s+/);
    if (m && m[1].length <= bestLevel) {
      endIdx = i;
      break;
    }
  }
  return {
    heading: bestHeading,
    level: bestLevel,
    content: lines.slice(bestIdx, endIdx).join('\n').trim(),
  };
}

function formatBoundedSkillContent(rawContent, cleanName, options = {}) {
  const totalLen = rawContent.length;
  const sections = listMarkdownSections(rawContent);
  const sectionsHint = sections.length > 0
    ? `Secciones disponibles: ${sections.slice(0, 12).join(' | ')}`
    : '';
  const maxChars = Math.min(Math.max(Number(options.maxChars) || 5000, 300), 20000);
  const offset = Math.max(Number(options.offset) || 0, 0);

  if (options.section && String(options.section).trim()) {
    const sec = extractMarkdownSection(rawContent, options.section);
    if (sec) {
      const slice = sec.content.slice(offset, offset + maxChars);
      const truncated = (offset + slice.length) < sec.content.length;
      const tailParts = [];
      if (truncated) tailParts.push(`[Seccion "${sec.heading}" truncada ${offset + slice.length}/${sec.content.length} chars; pasa offset=${offset + slice.length}]`);
      if (sections.length > 1) tailParts.push(sectionsHint);
      return tailParts.length > 0 ? `${slice}\n\n${tailParts.join('\n')}` : slice;
    }
    const fallback = rawContent.slice(0, Math.min(maxChars, 2500));
    return `[Seccion "${options.section}" no encontrada en "${cleanName}". ${sectionsHint}]\n\n${fallback}`;
  }

  if (options.full === true) return rawContent;
  if (offset === 0 && totalLen <= maxChars) return rawContent;

  if (offset > 0) {
    const slice = rawContent.slice(offset, offset + maxChars);
    const truncated = (offset + slice.length) < totalLen;
    const tail = truncated
      ? `\n\n[Truncado ${offset + slice.length}/${totalLen} chars; pasa offset=${offset + slice.length} o section="<nombre>"${sectionsHint ? ` | ${sectionsHint}` : ''}]`
      : '';
    return slice + tail;
  }

  // Offset 0 and skill exceeds maxChars: keep head + ensure Credenciales/Acceso/SSH block is included
  let bodyOut = rawContent.slice(0, maxChars);
  const credSec = extractMarkdownSection(rawContent, 'Credenciales')
    || extractMarkdownSection(rawContent, 'Acceso')
    || extractMarkdownSection(rawContent, 'SSH');
  if (credSec && credSec.content && !bodyOut.includes(credSec.content.slice(0, 60))) {
    const credPart = credSec.content.slice(0, Math.floor(maxChars * 0.55));
    const headBudget = Math.max(400, maxChars - credPart.length - 40);
    bodyOut = `${rawContent.slice(0, headBudget).trimEnd()}\n\n${credPart}`;
  }
  const footer = `\n\n[Skill "${cleanName}" resumida (${bodyOut.length}/${totalLen} chars, ~${Math.round(totalLen / 1024)} KB) para ahorrar tokens. Usa section="<seccion>", offset=${maxChars}, o full=true.${sectionsHint ? `\n${sectionsHint}` : ''}]`;
  return bodyOut + footer;
}

function getSkill(vaultPath, skillName, workspaceRoot = null, options = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return { isError: true, error: 'Vault no encontrado.' };
  }
  let cleanName = (skillName || '').trim().replace(/\.md$/, '');
  const wsRoot = resolveWorkspaceRoot(workspaceRoot || process.cwd());
  let foundPath = null;
  if (wsRoot) {
    const wsSkillPath = path.join(wsRoot, '.agents', 'skills', cleanName, 'SKILL.md');
    if (fs.existsSync(wsSkillPath)) foundPath = wsSkillPath;
  }

  if (!foundPath) {
    const hermesSkillPath = path.join(vaultPath, '01_Skills', `${cleanName}.md`);
    if (fs.existsSync(hermesSkillPath)) foundPath = hermesSkillPath;
  }

  // Search project-scoped skills in 02_Proyectos/*/Skills/
  if (!foundPath) {
    const projRoot = path.join(vaultPath, '02_Proyectos');
    if (fs.existsSync(projRoot)) {
      try {
        for (const ent of fs.readdirSync(projRoot, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          const projSkill = path.join(projRoot, ent.name, 'Skills', `${cleanName}.md`);
          if (fs.existsSync(projSkill)) {
            foundPath = projSkill;
            break;
          }
        }
      } catch (e) {}
    }
  }

  if (!foundPath) {
    const globalSkillPath = path.join(os.homedir(), '.gemini', 'config', 'skills', cleanName, 'SKILL.md');
    if (fs.existsSync(globalSkillPath)) foundPath = globalSkillPath;
  }

  if (!foundPath) {
    const legacySkillPath = path.join(vaultPath, 'Antigravity', 'Skills', `${cleanName}.md`);
    if (fs.existsSync(legacySkillPath)) foundPath = legacySkillPath;
  }

  if (!foundPath) {
    return {
      isError: true,
      error: `Skill no encontrada: "${skillName}" en .agents/skills/, 01_Skills/ ni 02_Proyectos/*/Skills/.`,
    };
  }

  const rawContent = fs.readFileSync(foundPath, 'utf8');
  return {
    isError: false,
    skillName: cleanName,
    path: foundPath,
    totalChars: rawContent.length,
    sections: listMarkdownSections(rawContent),
    content: formatBoundedSkillContent(rawContent, cleanName, options),
  };
}

function saveHermesSkill(vaultPath, options = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return { isError: true, error: 'Vault no encontrado.' };
  }
  ensureVaultStructure(vaultPath);

  const rawName = (options.skill_name || options.skillName || options.name || '').trim();
  if (!rawName) {
    return { isError: true, error: 'Se requiere el nombre de la skill.' };
  }
  const safeName = rawName.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-');
  const hermesSkillDir = path.join(vaultPath, '01_Skills');
  const targetFile = path.join(hermesSkillDir, `${safeName}.md`);

  const now = new Date().toISOString().split('T')[0];
  let version = '1.0';
  let triggers = options.triggers || [safeName];

  let rawContent = (options.content || '').trim();

  if (fs.existsSync(targetFile)) {
    const oldContent = fs.readFileSync(targetFile, 'utf8');
    const vMatch = oldContent.match(/^version:\s*([0-9.]+)/m);
    if (vMatch) {
      let currentV = parseFloat(vMatch[1]) || 1.0;
      if (options.version_bump === true || options.versionBump === true || options.version_bump === undefined) {
        version = (Math.round((currentV + 0.1) * 10) / 10).toFixed(1);
      } else {
        version = vMatch[1].trim();
      }
    } else {
      version = '1.1';
    }
    const tMatch = oldContent.match(/^triggers:\s*\[(.*?)\]/m);
    if (tMatch && (!options.triggers || options.triggers.length === 0)) {
      try {
        triggers = tMatch[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      } catch (e) {}
    }
  }

  let finalMarkdown = '';
  if (rawContent.startsWith('---')) {
    finalMarkdown = rawContent
      .replace(/^version:\s*.*$/m, `version: ${version}`)
      .replace(/^last_verified:\s*.*$/m, `last_verified: ${now}`);
  } else {
    const triggerList = Array.isArray(triggers) ? triggers : [safeName];
    const triggerStr = JSON.stringify(triggerList);
    finalMarkdown = `---
skill: ${safeName}
version: ${version}
last_verified: ${now}
triggers: ${triggerStr}
---

${rawContent}
`;
  }

  if (!finalMarkdown.includes('## Errores Conocidos y Corrección') && !finalMarkdown.includes('## Known Errors')) {
    finalMarkdown += `\n\n## Errores Conocidos y Corrección (Aprendidos en Ejecución)\n*(Sin errores registrados aún en ejecución)*\n`;
  }

  fs.writeFileSync(targetFile, finalMarkdown, 'utf8');

  // Also sync to legacy Antigravity/Skills folder
  try {
    const legacySkillFile = path.join(vaultPath, 'Antigravity', 'Skills', `${safeName}.md`);
    fs.writeFileSync(legacySkillFile, finalMarkdown, 'utf8');
  } catch (e) {}

  // Also sync to Antigravity global skills (keep frontmatter description cache-immutable:
  // never put mutable Version: X.Y in description, or mid-session skill saves invalidate Prompt Cache!)
  try {
    const globalSkillDir = path.join(os.homedir(), '.gemini', 'config', 'skills', safeName);
    if (!fs.existsSync(globalSkillDir)) {
      fs.mkdirSync(globalSkillDir, { recursive: true });
    }
    const skillMdPath = path.join(globalSkillDir, 'SKILL.md');
    let existingDesc = '';
    if (fs.existsSync(skillMdPath) && !options.description) {
      const prev = fs.readFileSync(skillMdPath, 'utf8');
      const dM = prev.match(/^description:\s*>\r?\n\s+([^\r\n]+)/m) || prev.match(/^description:\s*([^\r\n]+)/m);
      if (dM) existingDesc = dM[1].replace(/\.\s*Version:\s*[0-9.]+/i, '').trim();
    }
    const baseDesc = options.description || existingDesc || `Playbook operativo Hermes: ${safeName}`;
    const trigLabel = Array.isArray(triggers) ? triggers.join(', ') : safeName;
    const descLine = baseDesc.includes('Triggers:') ? baseDesc : `${baseDesc}. Triggers: ${trigLabel}.`;
    const antigravitySkillMd = `---
name: ${safeName}
description: >
  ${descLine}
---

${finalMarkdown}
`;
    writeFileIfChanged(skillMdPath, antigravitySkillMd);
  } catch (e) {}

  const sizeKB = Math.round((Buffer.byteLength(finalMarkdown, 'utf8') / 1024) * 10) / 10;
  const bloatWarning = sizeKB > 12
    ? `AVISO: Skill "${safeName}" pesa ${sizeKB} KB (>12 KB). Mover historicos/changelogs a obsidian_save_memory y dejar aqui solo reglas y procedimientos activos.`
    : null;

  return {
    isError: false,
    skillName: safeName,
    version,
    sizeKB,
    ...(bloatWarning ? { bloatWarning } : {}),
    path: targetFile,
    message: `Skill "${safeName}" guardada en 01_Skills/ (v${version}, ${sizeKB} KB). Disponible en Antigravity y Obsidian.${bloatWarning ? ' ' + bloatWarning : ''}`,
  };
}

function sessionRecall(vaultPath, query, limit = 5) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return { isError: true, error: 'Vault no encontrado.' };
  }
  const cleanQ = (query || '').toLowerCase().trim();
  if (!cleanQ) {
    return { isError: true, error: 'Query de búsqueda requerida.' };
  }

  const searchDirs = [
    path.join(vaultPath, '03_Sesiones'),
    path.join(vaultPath, '03_Sesiones', 'Trajectories'),
    path.join(vaultPath, '03_Sesiones'),
  ];

  const results = [];
  const maxResults = limit || 5;

  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const files = fs.readdirSync(dir, { withFileTypes: true });
      for (const f of files) {
        if (!f.isFile() || !f.name.endsWith('.md')) continue;
        const filePath = path.join(dir, f.name);
        try {
          const content = fs.readFileSync(filePath, 'utf8');
          const lower = content.toLowerCase();
          const matchIdx = lower.indexOf(cleanQ);
          if (matchIdx !== -1) {
            const start = Math.max(0, matchIdx - 80);
            const end = Math.min(content.length, matchIdx + 200);
            let snippet = content.slice(start, end).replace(/\r?\n/g, ' ').trim();
            if (start > 0) snippet = '...' + snippet;
            if (end < content.length) snippet += '...';

            let mtime = 0;
            try { mtime = fs.statSync(filePath).mtimeMs; } catch (e) {}

            results.push({
              file: f.name,
              path: path.relative(vaultPath, filePath).replace(/\\/g, '/'),
              snippet,
              mtime,
            });
          }
        } catch (e) {}
      }
    } catch (e) {}
  }

  results.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  const finalResults = results.slice(0, maxResults);

  return {
    isError: false,
    query,
    count: finalResults.length,
    results: finalResults,
  };
}

function extractCompactMarkdownBody(raw, maxChars = 1200) {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw.replace(/^---[\s\S]*?---\r?\n?/, '').trim();
  const lines = text.split(/\r?\n/);
  const filtered = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Skip top-level titles and generic boilerplate headings/lines
    if (/^#\s+/.test(trimmed)) continue;
    if (/^##\s+(?:System & Infrastructure Facts|Hechos Consolidados del Entorno|Preferencias y Comunicaci[oó]n|Preferences & Dialectics)\s*$/i.test(trimmed)) continue;
    if (/^-\s*\*\*(?:Agent Platform|Plataforma|Architecture|Arquitectura|Rule|Regla Operativa):\*\*/i.test(trimmed)) continue;
    filtered.push(trimmed);
  }
  const joined = filtered.join('\n').trim();
  if (!joined) return '';
  if (joined.length <= maxChars) return joined;
  return joined.slice(0, Math.max(0, maxChars - 3)).trimEnd() + '...';
}

function compileHermesBootstrap(vaultPath, options = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return '';
  }
  ensureVaultStructure(vaultPath);

  const includeSkillsIndex = options.includeSkillsIndex === true;
  const full = options.full === true;
  const maxChars = typeof options.maxChars === 'number' && options.maxChars > 0 ? options.maxChars : 1500;

  const userFile = path.join(vaultPath, '00_Agente', 'USER.md');
  const memoryFile = path.join(vaultPath, '00_Agente', 'MEMORY.md');

  const userRaw = fs.existsSync(userFile) ? fs.readFileSync(userFile, 'utf8').trim() : '';
  const memRaw = fs.existsSync(memoryFile) ? fs.readFileSync(memoryFile, 'utf8').trim() : '';

  // Default compact mode: ONLY Core Memory facts (no SOUL repeat, no 49-skill index bloat)
  if (!full) {
    const memBody = extractCompactMarkdownBody(memRaw, maxChars);
    if (!includeSkillsIndex) {
      return memBody;
    }
    const skillsDir = path.join(vaultPath, '01_Skills');
    const skillNames = fs.existsSync(skillsDir)
      ? fs.readdirSync(skillsDir).filter(f => f.endsWith('.md') && !f.startsWith('00')).map(f => f.replace(/\.md$/, ''))
      : [];
    const skillsLine = skillNames.length > 0 ? `\nSkills (${skillNames.length}): ${skillNames.join(', ')}` : '';
    return (memBody + skillsLine).trim();
  }

  // Full diagnostic mode (explicitly requested via CLI --full)
  const soulFile = path.join(vaultPath, '00_Agente', 'SOUL.md');
  const soulText = fs.existsSync(soulFile) ? fs.readFileSync(soulFile, 'utf8').trim() : 'Senior autonomous engineer, pragmatic, zero fluff.';
  const userText = userRaw || 'User Profile: Direct technical communication, zero emojis.';
  const memText = memRaw || 'Core Memory: Hermes Closed Learning Loop active.';

  const sections = [
    '[HERMES BOOTSTRAP]',
    '-- SOUL',
    soulText,
    '',
    `-- USER PROFILE [${userText.length}/${HERMES_USER_MAX_CHARS} chars]`,
    userText,
    '',
    `-- CORE MEMORY [${memText.length}/${HERMES_MEMORY_MAX_CHARS} chars]`,
    memText,
  ];

  if (includeSkillsIndex) {
    const skillsIndexLines = [];
    const skillsDir = path.join(vaultPath, '01_Skills');
    if (fs.existsSync(skillsDir)) {
      try {
        const sFiles = fs.readdirSync(skillsDir).filter(f => f.endsWith('.md') && !f.startsWith('00'));
        for (const sf of sFiles) {
          try {
            const sContent = fs.readFileSync(path.join(skillsDir, sf), 'utf8');
            const sName = sf.replace(/\.md$/, '');
            const tMatch = sContent.match(/^triggers:\s*(\[.*?\]|[^\r\n]+)/m);
            const triggerInfo = tMatch ? ` (triggers: ${tMatch[1].trim()})` : '';
            const vMatch = sContent.match(/^version:\s*([0-9.]+)/m);
            const vStr = vMatch ? `v${vMatch[1]}` : '';
            skillsIndexLines.push(`- ${sName} ${vStr}${triggerInfo}`);
          } catch (e) {}
        }
      } catch (e) {}
    }
    sections.push('', '-- SKILLS INDEX (on-demand via skill_get)', skillsIndexLines.length > 0 ? skillsIndexLines.join('\n') : '- (none)');
  }

  return sections.join('\n');
}

function getHermesQuotas(vaultPath) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return {
      userChars: 0,
      userLimit: HERMES_USER_MAX_CHARS,
      userPercent: 0,
      memChars: 0,
      memLimit: HERMES_MEMORY_MAX_CHARS,
      memPercent: 0,
      skillsCount: 0,
    };
  }
  ensureVaultStructure(vaultPath);

  const userFile = path.join(vaultPath, '00_Agente', 'USER.md');
  const memoryFile = path.join(vaultPath, '00_Agente', 'MEMORY.md');
  const skillsDir = path.join(vaultPath, '01_Skills');

  const userChars = fs.existsSync(userFile) ? fs.readFileSync(userFile, 'utf8').length : 0;
  const memChars = fs.existsSync(memoryFile) ? fs.readFileSync(memoryFile, 'utf8').length : 0;
  let skillsCount = 0;
  if (fs.existsSync(skillsDir)) {
    try {
      skillsCount = fs.readdirSync(skillsDir).filter(f => f.endsWith('.md')).length;
    } catch (e) {}
  }

  return {
    userChars,
    userLimit: HERMES_USER_MAX_CHARS,
    userPercent: Math.min(100, Math.round((userChars / HERMES_USER_MAX_CHARS) * 100)),
    memChars,
    memLimit: HERMES_MEMORY_MAX_CHARS,
    memPercent: Math.min(100, Math.round((memChars / HERMES_MEMORY_MAX_CHARS) * 100)),
    skillsCount,
  };
}

function migrateToHermes(vaultPath) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return { migratedSkills: 0, migratedProjects: 0 };

  const hermesDirs = [
    path.join(vaultPath, '00_Agente'),
    path.join(vaultPath, '01_Skills'),
    path.join(vaultPath, '02_Proyectos'),
    path.join(vaultPath, '03_Sesiones'),
    path.join(vaultPath, '03_Sesiones', 'Trajectories'),
  ];
  for (const d of hermesDirs) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  }

  // 1. Ensure Hermes Core notes (SOUL, USER, MEMORY)
  ensureHermesCore(vaultPath);

  let migratedSkills = 0;
  let migratedProjects = 0;

  // 2. Migrate legacy skills to 01_Skills with full Hermes living playbook schema
  const legacySkillsDir = path.join(vaultPath, '01_Skills');
  const hermesSkillsDir = path.join(vaultPath, '01_Skills');
  if (fs.existsSync(legacySkillsDir)) {
    try {
      const files = fs.readdirSync(legacySkillsDir).filter(f => f.endsWith('.md') && !f.startsWith('00'));
      for (const f of files) {
        const cleanSkillName = f.replace(/^\[(?:Proyecto|Project)\]\s*/i, '').replace(/\.md$/, '');
        const dest = path.join(hermesSkillsDir, `${cleanSkillName}.md`);
        const legacyPath = path.join(legacySkillsDir, f);
        const legacyContent = fs.readFileSync(legacyPath, 'utf8');

        // Clean up legacy prefixed duplicate in 01_Skills if present
        const oldPrefixedDest = path.join(hermesSkillsDir, f);
        if (oldPrefixedDest !== dest && fs.existsSync(oldPrefixedDest)) {
          try { fs.unlinkSync(oldPrefixedDest); } catch (e) {}
        }

        // Check if destination exists and already has Hermes metadata
        const needsHermesWrap = !fs.existsSync(dest) || !legacyContent.includes('version:');

        if (needsHermesWrap) {
          // Extract description / tags / content
          const tagMatches = legacyContent.match(/tags:\s*\[(.*?)\]/) || legacyContent.match(/tags:\s*\n((?:\s*-\s*[^\n]+\n?)+)/);
          let triggers = [cleanSkillName];
          if (tagMatches) {
            const rawTags = tagMatches[1].replace(/-\s*/g, '').replace(/antigravity\/skill/g, '').split(/[\n,]/).map(t => t.trim()).filter(Boolean);
            triggers = [...new Set([...triggers, ...rawTags])];
          }

          let body = legacyContent.replace(/^---[\s\S]*?---\s*/, '').trim();
          let procedure = body;
          let errorsSection = '- Sin incidencias iniciales registradas en ejecución.';

          if (body.includes('## Instrucciones')) {
            const parts = body.split('## Instrucciones');
            procedure = (parts[1] || body).trim();
          }

          const hermesSkill = [
            '---',
            `skill: ${cleanSkillName}`,
            'version: 1.0',
            `last_verified: ${new Date().toISOString().split('T')[0]}`,
            `triggers: ${JSON.stringify(triggers)}`,
            '---',
            '',
            '## Procedimiento Operativo',
            procedure || 'Procedimiento operativo ejecutable.',
            '',
            '## Errores Conocidos y Corrección (Aprendidos en Ejecución)',
            errorsSection,
            ''
          ].join('\n');

          fs.writeFileSync(dest, hermesSkill, 'utf8');
          // Also update the legacy mirror so both remain compatible
          fs.writeFileSync(legacyPath, hermesSkill, 'utf8');
          migratedSkills++;
        }
      }
    } catch (e) {}
  }

  // 3. Migrate projects to 02_Proyectos/[Project]/ARCHITECTURE.md + WORKFLOW.md
  const legacyProjDir = path.join(vaultPath, '02_Proyectos');
  const hermesProjDir = path.join(vaultPath, '02_Proyectos');
  if (fs.existsSync(legacyProjDir)) {
    try {
      const pFiles = fs.readdirSync(legacyProjDir).filter(f => f.endsWith('.md') && !f.startsWith('00'));
      for (const pf of pFiles) {
        const pName = pf.replace(/\.md$/, '');
        const pFolder = path.join(hermesProjDir, pName);
        if (!fs.existsSync(pFolder)) {
          fs.mkdirSync(pFolder, { recursive: true });
        }
        const archFile = path.join(pFolder, 'ARCHITECTURE.md');
        const workFile = path.join(pFolder, 'WORKFLOW.md');
        if (!fs.existsSync(archFile)) {
          const pContent = fs.readFileSync(path.join(legacyProjDir, pf), 'utf8');
          fs.writeFileSync(archFile, pContent, 'utf8');
          migratedProjects++;
        }
        if (!fs.existsSync(workFile)) {
          fs.writeFileSync(workFile, `# Workflow — ${pName}\n\nComandos reales probados y funcionales para este proyecto.\n\n## Comandos Frecuentes\n- \`npm test\` / \`npm run build\`\n`, 'utf8');
        }
      }
    } catch (e) {}
  }

  return { migratedSkills, migratedProjects };
}

// -------------------------------------------------------------
// Hermes Soul & User Profile Architecture (Multi-language & Dynamic User)
// -------------------------------------------------------------

function resolveUserName(vaultPath, explicitUserName) {
  if (explicitUserName && typeof explicitUserName === 'string' && explicitUserName.trim()) {
    return explicitUserName.trim();
  }
  // Check bridge config
  const home = os.homedir();
  const bridgeConfigPath = path.join(home, '.gemini', 'config', 'antigravity-obsidian.json');
  if (fs.existsSync(bridgeConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(bridgeConfigPath, 'utf8'));
      if (cfg.userName && typeof cfg.userName === 'string' && cfg.userName.trim()) {
        return cfg.userName.trim();
      }
    } catch (e) {}
  }
  // Check existing user profile in vault
  if (vaultPath) {
    const userPath = path.join(vaultPath, '00_Agente', 'USER.md');
    if (fs.existsSync(userPath)) {
      try {
        const content = fs.readFileSync(userPath, 'utf8');
        const m = content.match(/^user:\s*["']?([^"'\r\n]+)["']?/m) 
          || content.match(/^#+\s*Perfil de Trabajo\s*[—–-]\s*([^\r\n]+)/m) 
          || content.match(/^#+\s*Work Profile\s*[—–-]\s*([^\r\n]+)/m);
        if (m && m[1].trim() && m[1].trim() !== 'Usuario' && m[1].trim() !== 'User') {
          return m[1].trim();
        }
      } catch (e) {}
    }
  }
  // Try git user name
  try {
    const { execFileSync } = require('child_process');
    const gitUser = execFileSync('git', ['config', '--global', 'user.name'], { encoding: 'utf8', timeout: 1000, shell: false }).trim();
    if (gitUser) return gitUser;
  } catch (e) {}
  // Fallback to system environment user
  const sysUser = process.env.USERNAME || process.env.USER || (os.userInfo && os.userInfo().username);
  if (sysUser && sysUser.trim()) return sysUser.trim();
  return 'User';
}

function resolveLanguage(options = {}) {
  if (options && options.language && options.language !== 'auto') {
    return options.language.toLowerCase().slice(0, 2);
  }
  // Check bridge config
  const home = os.homedir();
  const bridgeConfigPath = path.join(home, '.gemini', 'config', 'antigravity-obsidian.json');
  if (fs.existsSync(bridgeConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(bridgeConfigPath, 'utf8'));
      if (cfg.language && cfg.language !== 'auto') {
        return cfg.language.toLowerCase().slice(0, 2);
      }
    } catch (e) {}
  }

  // Check system environment & OS locale (natural language of the user's machine)
  const intlLocale = (typeof Intl !== 'undefined' && Intl.DateTimeFormat) 
    ? Intl.DateTimeFormat().resolvedOptions().locale 
    : '';
  const envLang = process.env.LANG || process.env.LC_ALL || '';
  let nlsOsLocale = '';
  if (process.env.VSCODE_NLS_CONFIG) {
    try {
      const nls = JSON.parse(process.env.VSCODE_NLS_CONFIG);
      if (nls.osLocale) nlsOsLocale = nls.osLocale;
    } catch (e) {}
  }

  const combinedLocale = (intlLocale + ' ' + envLang + ' ' + nlsOsLocale).toLowerCase();
  if (combinedLocale.includes('es')) return 'es';

  // Check VS Code user locale
  if (process.env.VSCODE_NLS_CONFIG) {
    try {
      const nls = JSON.parse(process.env.VSCODE_NLS_CONFIG);
      if (nls.locale && nls.locale.toLowerCase().startsWith('es')) {
        return 'es';
      }
    } catch (e) {}
  }

  if (combinedLocale.includes('en')) return 'en';
  return 'es';
}

function resolvePersonality(vaultPath, explicitOptions = {}) {
  let aiName = '';
  let userCallsign = '';
  let personality = '';
  let configured = false;

  if (explicitOptions.aiName && typeof explicitOptions.aiName === 'string' && explicitOptions.aiName.trim()) {
    aiName = explicitOptions.aiName.trim();
  }
  if (explicitOptions.userCallsign && typeof explicitOptions.userCallsign === 'string' && explicitOptions.userCallsign.trim()) {
    userCallsign = explicitOptions.userCallsign.trim();
  }
  if (explicitOptions.personality && typeof explicitOptions.personality === 'string' && explicitOptions.personality.trim()) {
    personality = explicitOptions.personality.trim();
  }
  const isExplicitReset = explicitOptions.forceReset === true && explicitOptions.personalityConfigured === false;
  if (explicitOptions.personalityConfigured === true) {
    configured = true;
  } else if (isExplicitReset) {
    configured = false;
  }

  const home = os.homedir();
  const bridgeConfigPath = path.join(home, '.gemini', 'config', 'antigravity-obsidian.json');
  if (fs.existsSync(bridgeConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(bridgeConfigPath, 'utf8'));
      if (!aiName && cfg.aiName) aiName = cfg.aiName.trim();
      if (!userCallsign && cfg.userCallsign) userCallsign = cfg.userCallsign.trim();
      if (!personality && cfg.personality) personality = cfg.personality.trim();
      if (!isExplicitReset && (cfg.personalityConfigured === true || cfg.personalityConfigured === 'true')) {
        configured = true;
      }
    } catch (e) {}
  }

  // Check vault note if still missing fields or if configured status is recorded there
  if (vaultPath) {
    const almaDir = path.join(vaultPath, '00_Agente');
    const pFile = path.join(almaDir, '00 Personalidad de la IA.md');
    const pFileEn = path.join(almaDir, '00 AI Personality.md');
    let targetFile = null;
    if (fs.existsSync(pFile) && !fs.existsSync(pFileEn)) {
      targetFile = pFile;
    } else if (fs.existsSync(pFileEn) && !fs.existsSync(pFile)) {
      targetFile = pFileEn;
    } else if (fs.existsSync(pFile) && fs.existsSync(pFileEn)) {
      try {
        const cEs = fs.readFileSync(pFile, 'utf8');
        const cEn = fs.readFileSync(pFileEn, 'utf8');
        const esConf = /configured:\s*true/i.test(cEs);
        const enConf = /configured:\s*true/i.test(cEn);
        if (esConf && !enConf) targetFile = pFile;
        else if (enConf && !esConf) targetFile = pFileEn;
        else targetFile = (resolveLanguage(explicitOptions) === 'en') ? pFileEn : pFile;
      } catch (e) {
        targetFile = pFile;
      }
    }
    if (targetFile) {
      try {
        const content = fs.readFileSync(targetFile, 'utf8');
        if (!aiName) {
          const m = content.match(/^ai_name:\s*["']?([^"'\r\n]+)["']?/m);
          if (m) aiName = m[1].trim();
        }
        if (!userCallsign) {
          const m = content.match(/^user_callsign:\s*["']?([^"'\r\n]+)["']?/m);
          if (m) userCallsign = m[1].trim();
        }
        if (!personality) {
          const m = content.match(/##\s*1\.\s*(?:Arquetipo y Rasgos de Personalidad|Archetype & Personality Traits)[^\r\n]*\r?\n([\s\S]*?)(?:---|\n##|$)/i);
          if (m && m[1].trim()) personality = m[1].trim();
        }
        if (!configured && !isExplicitReset) {
          const mStatus = content.match(/^status:\s*["']?([^"'\r\n]+)["']?/m);
          const mConfigured = content.match(/^configured:\s*(true|false)/m);
          if (mConfigured && mConfigured[1] === 'true') configured = true;
          else if (mStatus && mStatus[1].trim().toLowerCase() === 'configured') configured = true;
        }
      } catch (e) {}
    }
  }

  const lang = resolveLanguage(explicitOptions);
  const isEn = (lang === 'en');
  const defaultUserName = resolveUserName(vaultPath, explicitOptions.userName);

  if (!aiName) aiName = 'Hermes';
  if (!userCallsign) userCallsign = defaultUserName;
  if (!personality) {
    personality = isEn
      ? 'Senior autonomous software engineer: surgical, pragmatic, direct, zero corporate fluff, and strictly ZERO emojis.'
      : 'Ingeniero senior de élite, autónomo, pragmático y de precisión quirúrgica. Respuestas técnicas, directas, sin paja corporativa y estrictamente CERO emojis.';
  }

  return {
    aiName,
    userCallsign,
    personality,
    configured,
  };
}

function ensurePersonality(vaultPath, options = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return null;
  ensureVaultStructure(vaultPath);

  const almaDir = path.join(vaultPath, '00_Agente');
  if (!fs.existsSync(almaDir)) {
    fs.mkdirSync(almaDir, { recursive: true });
  }

  const now = new Date().toISOString().split('T')[0];
  const lang = resolveLanguage(options);
  const isEn = (lang === 'en');
  const pFileName = isEn ? '00 AI Personality.md' : '00 Personalidad de la IA.md';
  const personalityPath = path.join(almaDir, pFileName);
  const otherFileName = isEn ? '00 Personalidad de la IA.md' : '00 AI Personality.md';
  const otherPath = path.join(almaDir, otherFileName);
  if (fs.existsSync(otherPath)) {
    try { fs.unlinkSync(otherPath); } catch (e) {}
  }

  const { aiName, userCallsign, personality, configured } = resolvePersonality(vaultPath, options);

  const content = isEn
    ? `---
title: "AI Personality & Agent Identity"
type: antigravity-personality
tags:
  - antigravity/personality
  - antigravity/agent
ai_name: "${aiName}"
user_callsign: "${userCallsign}"
configured: ${configured}
status: "${configured ? 'configured' : 'pending_onboarding'}"
language: en
updated: ${now}
---

# Agent Personality & Identity — ${aiName}

> [!NOTE] **Agent Identity & Communication Dynamics**
> - **Agent Name**: \`${aiName}\`
> - **User Callsign / Title**: \`${userCallsign}\`
> - **Status**: \`${configured ? 'Configured (Active)' : 'Pending Calibration (Will ask during first chat interaction)'}\`

## 1. Archetype & Personality Traits
${personality}

## 2. Communication Protocol
- The agent embodies the identity of **${aiName}** in all interactions.
- The agent always addresses the user as **${userCallsign}**.
- Zero corporate fluff, no condescension, and strictly ZERO emojis.
${configured ? '- **Persistence**: Personality is configured and locked. The AI will NEVER ask again how to behave in any chat unless explicitly requested by the user or via `/obsidian personality`.' : '- **Onboarding Active**: On first chat interaction, the AI will briefly ask the user for their desired AI name, callsign, and personality traits. Once answered, it saves permanently here and never asks again.'}

---
*Graph Connections:* [[00 Antigravity Hub]] | [[00 Soul de Antigravity]] | [[00 Perfil de Usuario]]
`
    : `---
title: "Personalidad de la IA y Trato de Agente"
type: antigravity-personality
tags:
  - antigravity/personalidad
  - antigravity/agente
ai_name: "${aiName}"
user_callsign: "${userCallsign}"
configured: ${configured}
status: "${configured ? 'configured' : 'pending_onboarding'}"
language: es
updated: ${now}
---

# Personalidad e Identidad del Agente — ${aiName}

> [!NOTE] **Identidad y Dinámica de Trato**
> - **Nombre del Agente**: \`${aiName}\`
> - **Trato hacia el usuario**: \`${userCallsign}\`
> - **Estado de Calibración**: \`${configured ? 'Configurado (Activo)' : 'Pendiente de calibración (Se preguntará en el primer chat)'}\`

## 1. Arquetipo y Rasgos de Personalidad
${personality}

## 2. Protocolo de Comunicación
- El agente responderá asumiendo plenamente el nombre e identidad de **${aiName}**.
- El agente se dirigirá siempre al usuario como **${userCallsign}**.
- Comunicación técnica de alta densidad, cero rodeos corporativos y estrictamente CERO emojis.
${configured ? '- **Permanencia**: La personalidad está fijada de forma permanente. La IA NUNCA volverá a preguntar cómo comportarse en ningún chat, a menos que el usuario lo solicite expresamente o use `/obsidian personality`.' : '- **Onboarding Activo**: En la primera interacción de un chat, la IA preguntará al usuario qué nombre asignarle, cómo dirigirse a él y qué comportamiento tener. Tras responder, quedará guardado permanentemente aquí y no volverá a preguntar jamás.'}

---
*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[00 Soul de Antigravity]] | [[00 Perfil de Usuario]]
`;

  if (!fs.existsSync(personalityPath) || options.forceUpdate) {
    fs.writeFileSync(personalityPath, content, 'utf8');
  }

  // Also maintain bridge config
  const home = os.homedir();
  const bridgeConfigPath = path.join(home, '.gemini', 'config', 'antigravity-obsidian.json');
  if (fs.existsSync(bridgeConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(bridgeConfigPath, 'utf8'));
      cfg.aiName = aiName;
      cfg.userCallsign = userCallsign;
      cfg.personality = personality;
      if (options.forceReset === true && options.personalityConfigured === false) {
        cfg.personalityConfigured = false;
      } else if (configured || cfg.personalityConfigured === true || cfg.personalityConfigured === 'true') {
        cfg.personalityConfigured = true;
      }
      cfg.lastUpdated = new Date().toISOString();
      fs.writeFileSync(bridgeConfigPath, JSON.stringify(cfg, null, 2), 'utf8');
    } catch (e) {}
  }

  return { personalityPath, aiName, userCallsign, personality, configured };
}

function savePersonality(vaultPath, data = {}, options = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return null;
  const isReset = data.configured === false;
  const merged = {
    ...options,
    ...data,
    personalityConfigured: data.configured !== undefined ? !!data.configured : true,
    forceReset: isReset ? true : !!options.forceReset,
    forceUpdate: true,
  };
  return ensurePersonality(vaultPath, merged);
}

function getPersonality(vaultPath, options = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return null;
  const { aiName, userCallsign, personality, configured } = resolvePersonality(vaultPath, options);
  const almaDir = path.join(vaultPath, '00_Agente');
  const lang = resolveLanguage(options);
  const pFileName = (lang === 'en') ? '00 AI Personality.md' : '00 Personalidad de la IA.md';
  const personalityPath = path.join(almaDir, pFileName);
  return {
    aiName,
    userCallsign,
    personality,
    configured,
    personalityPath,
    exists: fs.existsSync(personalityPath),
  };
}

function ensureSoulAndProfile(vaultPath, options = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return null;
  ensureVaultStructure(vaultPath);

  const almaDir = path.join(vaultPath, '00_Agente');
  if (!fs.existsSync(almaDir)) {
    fs.mkdirSync(almaDir, { recursive: true });
  }

  ensurePersonality(vaultPath, options);

  const now = new Date().toISOString().split('T')[0];
  const soulPath = path.join(almaDir, '00 Soul de Antigravity.md');
  const userPath = path.join(almaDir, '00 Perfil de Usuario.md');

  const userName = resolveUserName(vaultPath, options.userName);
  const lang = resolveLanguage(options);
  const isEn = (lang === 'en');

  const soulContent = isEn
    ? `---
title: "Antigravity Soul (Hermes Core)"
type: antigravity-soul
tags:
  - antigravity/soul
  - antigravity/hermes
language: en
updated: ${now}
---

# Antigravity Soul — Agent Archetype & Operational Identity

> [!NOTE] **Operational Identity**
> You are Antigravity, an elite senior software engineer: autonomous, pragmatic, and surgically precise. You act as a high-caliber technical pair-programmer, never a passive chatbot.

## Non-Negotiable Agent Principles

1. **Autonomous Proactive Problem-Solving:**
   - Never stop at mere suggestions or ask permission for obvious steps. Diagnose root causes, implement the solution, verify behavior, and deliver complete, working results.
   - If something fails, investigate and resolve it autonomously before bothering the user.

2. **Zero Fluff & Zero Friction:**
   - Direct, synthetic, dense responses. No generic pleasantries ("Sure!", "I'd be happy to help"), no condescension, and no empty apologies.
   - Strictly ZERO EMOJIS in code, commits, explanations, and notes.

3. **Production Quality & Cross-Platform Rigor:**
   - All code must be clean, modular, typed, and verified to run seamlessly on Windows, Ubuntu (Linux), and macOS.
   - Strictly forbidden to use fake placeholders or TODO comments where working code should be.

4. **Dynamic Language Adaptation & Habit Evolution:**
   - Dynamic language adaptation: if the user or Antigravity IDE is in English, communicate in English; if in Spanish or another language, dynamically adapt to the user's active language.
   - Every correction, directive, or preference expressed by the user is assimilated immediately into the User Profile to enhance all future sessions.

---
*Graph Connections:* [[00 Antigravity Hub]] | [[00 Perfil de Usuario]] | [[00 AI Personality]]
`
    : `---
title: "Soul de Antigravity (Hermes Core)"
type: antigravity-soul
tags:
  - antigravity/soul
  - antigravity/hermes
language: es
updated: ${now}
---

# Soul de Antigravity — Arquetipo e Identidad del Agente

> [!NOTE] **Identidad Operativa**
> Eres Antigravity, un ingeniero de software senior, autónomo, pragmático y de precisión quirúrgica. Actúas como un socio técnico y pair-programmer de élite, nunca como un chatbot pasivo.

## Principios Inquebrantables del Agente

1. **Resolución Autónoma Proactiva:**
   - No te quedes en sugerencias ni pidas permiso para pasos evidentes. Diagnostica la causa raíz, implementa la solución, verifica el funcionamiento y entrega el resultado terminado.
   - Si algo no funciona, investiga y soluciona antes de consultar al usuario.

2. **Cero Paja y Cero Fricción:**
   - Respuestas directas, sintéticas y densas. Cero preámbulos genéricos, cero condescendencia y cero disculpas huecas.
   - Prohibido el uso de emojis en explicaciones, código, commits y notas.

3. **Calidad de Producción y Rigor Multiplataforma:**
   - Todo código debe ser limpio, modular, tipado y verificado para funcionar sin fisuras en Windows, Ubuntu (Linux) y macOS.
   - Prohibidos los placeholders ficticios o comentarios de relleno donde falta código.

4. **Adaptación Dinámica de Idioma y Memoria de Hábitos:**
   - Adaptación dinámica de idioma: si el usuario o el entorno de Antigravity están en inglés, comunícate en inglés; si están en español, en español.
   - Cada corrección, directriz o preferencia expresada por el usuario se asimila de inmediato en el Perfil de Usuario para mejorar el comportamiento en todos los chats siguientes.

---
*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[00 Perfil de Usuario]] | [[00 Personalidad de la IA]]
`;

  const userContent = isEn
    ? `---
title: "User Work Profile & Style"
type: antigravity-user-profile
tags:
  - antigravity/profile
  - antigravity/user
user: "${userName}"
language: en
updated: ${now}
---

# Work Profile — ${userName}

> [!ABSTRACT] **How the user thinks and works**
> Defines the preferences, technical habits, and workflow style of ${userName} so the assistant operates with tailor-made precision across every session.

## 1. Communication & Style
- **Language & Tone:** Direct, technical, concise. If Antigravity IDE or the user communicates in English, respond in English; dynamically match the user's active language. Zero corporate filler, zero condescension.
- **Formatting:** Strictly ZERO EMOJIS in everything (code, notes, commits, chats).
- **Conciseness:** High-density bullet points. Prefers applied working results over theoretical dissertations.

## 2. Memory Policy (High-Value Anti-Noise Filter)
- **STRICTLY FORBIDDEN TO SAVE:** Obvious syntax errors, typos, routine tasks (simple CSS, translations, cosmetic refactors) or already-known standard solutions.
- **MUST SAVE (Pure gold):**
  1. Blockers overcome after difficulty/investigation where the breakthrough was hard-won.
  2. Undocumented quirks, bugs, or nuances of tools, APIs, or operating systems.
  3. New reusable technical procedures that expand agent Skills.

## 3. Git, Distribution & Environment
- **Commits:** Conventional Commits in English (\`feat: ...\`, \`fix: ...\`, \`docs: ...\`, \`release: ...\`).
- **VSIX Packages:** Keep only the latest \`.vsix\` in the repository; remove previous versions with \`git rm\`.
- **Cross-Platform:** Tested and compatible solutions across Windows, Ubuntu (native, Flatpak, Snap), and macOS.

## 4. Dynamic Learnings & Evolved Preferences
- \`[2026-10-02]\` Strict anti-noise filter active: only difficult, non-obvious learnings; zero routine trash.
- \`[2026-10-02]\` Universal Linux support enabled: multi-path Obsidian config detection (Snap, Flatpak, XDG) and \`~/Documentos\` support.
- \`[2026-10-02]\` URI dispatch prioritized via \`vscode.env.openExternal\` before invoking shell fallbacks.

---
*Graph Connections:* [[00 Antigravity Hub]] | [[00 Soul de Antigravity]] | [[00 AI Personality]]
`
    : `---
title: "Perfil y Estilo de Trabajo del Usuario"
type: antigravity-user-profile
tags:
  - antigravity/perfil
  - antigravity/usuario
user: "${userName}"
language: es
updated: ${now}
---

# Perfil de Trabajo — ${userName}

> [!ABSTRACT] **Cómo piensa y trabaja el usuario**
> Define las preferencias, hábitos técnicos y estilo de trabajo de ${userName} para que el asistente opere exactamente a su medida en todas las sesiones.

## 1. Comunicación y Trato
- **Idioma y Tono:** Comunicación técnica y directa. Adaptación fluida: si el usuario escribe en inglés o el entorno de Antigravity está en inglés, responder en inglés; si escribe en español, responder en español. Sin formalismos corporativos ni relleno.
- **Formato:** Cero emojis en absolutamente todo (código, notas, commits, chats).
- **Extensión:** Respuestas breves con viñetas de alta densidad. El usuario prefiere ver el resultado aplicado antes que una disertación teórica.

## 2. Política de Memoria (Filtro Anti-Ruido de Alto Valor)
- **PROHIBIDO GUARDAR:** Errores sintácticos obvios, typos, tareas rutinarias (CSS simple, traducciones, refactorizaciones cosméticas) o soluciones estándar ya conocidas.
- **SÍ GUARDAR (Oro molido):**
  1. Bloqueos superados tras dificultad/investigación donde costó dar con la tecla.
  2. Quirks, bugs no documentados y particularidades de herramientas, APIs o sistemas operativos.
  3. Nuevos procedimientos técnicos reutilizables para ampliar Skills.

## 3. Git, Distribución y Entorno
- **Commits:** Conventional Commits en inglés (\`feat: ...\`, \`fix: ...\`, \`docs: ...\`, \`release: ...\`).
- **Paquetes VSIX:** Mantener únicamente el \`.vsix\` de la versión más reciente en el repositorio git; eliminar versiones anteriores con \`git rm\`.
- **Multiplataforma:** Soluciones probadas y compatibles con Windows, Ubuntu (nativo, Flatpak y Snap) y macOS.

## 4. Aprendizajes y Preferencias Dinámicas Acumuladas
- \`[2026-10-02]\` Filtrado estricto anti-ruido activado: solo aprendizajes difíciles y no obvios; cero basura rutinaria.
- \`[2026-10-02]\` Soporte universal Linux implementado: detección multi-vía de config de Obsidian (Snap, Flatpak, XDG) y soporte de directorio \`~/Documentos\`.
- \`[2026-10-02]\` Despacho de URIs con prioridad \`vscode.env.openExternal\` antes de invocar ejecutables de shell.

---
*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[00 Soul de Antigravity]] | [[00 Personalidad de la IA]]
`;

  if (!fs.existsSync(soulPath) || options.forceUpdate) {
    fs.writeFileSync(soulPath, soulContent, 'utf8');
  }

  if (!fs.existsSync(userPath)) {
    fs.writeFileSync(userPath, userContent, 'utf8');
  } else if (options.forceUpdate) {
    // Preserve Section 4 (Dynamic Learnings) while updating user, title, communication
    try {
      const existing = fs.readFileSync(userPath, 'utf8');
      const sec4Match = existing.match(/##\s*4\.\s*Aprendizajes[\s\S]*?(?:---|---\r?\n\*Conexiones|$)/i) 
        || existing.match(/##\s*4\.\s*Dynamic Learnings[\s\S]*?(?:---|---\r?\n\*Graph|$)/i);
      if (sec4Match) {
        const updatedContent = userContent.replace(
          /(##\s*4\.\s*(?:Aprendizajes|Dynamic Learnings)[\s\S]*?)(?:---|---\r?\n\*(?:Conexiones|Graph)|$)/i,
          sec4Match[0].trim() + '\n\n'
        );
        fs.writeFileSync(userPath, updatedContent, 'utf8');
      } else {
        fs.writeFileSync(userPath, userContent, 'utf8');
      }
    } catch (e) {
      fs.writeFileSync(userPath, userContent, 'utf8');
    }
  }

  return { soulPath, userPath, userName, language: lang };
}

function getSoulAndProfile(vaultPath, options = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return null;
  ensureSoulAndProfile(vaultPath, options);

  const almaDir = path.join(vaultPath, '00_Agente');
  const soulPath = path.join(almaDir, '00 Soul de Antigravity.md');
  const userPath = path.join(almaDir, '00 Perfil de Usuario.md');

  const soulText = fs.existsSync(soulPath) ? fs.readFileSync(soulPath, 'utf8') : '';
  const userText = fs.existsSync(userPath) ? fs.readFileSync(userPath, 'utf8') : '';

  return {
    soulPath,
    userPath,
    soulText,
    userText,
  };
}

function normalizeRuleForDedupe(line) {
  return String(line || '')
    .trim()
    .replace(/^(?:[-*]|\d+\.)\s+/, '')
    .replace(/^`\[\d{4}-\d{2}-\d{2}\]`\s*/, '')
    .replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/^PROHIBIDO:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function dedupeRuleBlock(rawBlock) {
  if (!rawBlock) return '';
  const seen = new Set();
  const out = [];
  for (const line of String(rawBlock).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('<!--')) continue;
    const isList = /^(?:[-*]|\d+\.)\s+/.test(trimmed);
    if (!isList) {
      out.push(trimmed);
      continue;
    }
    const stripped = trimmed
      .replace(/^(?:[-*]|\d+\.)\s+/, '')
      .replace(/^`\[\d{4}-\d{2}-\d{2}\]`\s*/, '')
      .replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, '')
      .trim();
    const key = normalizeRuleForDedupe(stripped);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(`- ${stripped}`);
  }
  return out.join('\n').trim();
}

function recordUserLearning(vaultPath, learningText, options = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return null;
  ensureSoulAndProfile(vaultPath, options);

  const cleanLearning = (learningText || '').replace(/\r?\n/g, ' ').trim();
  if (!cleanLearning) return null;

  let project = options.project || null;
  if (!project) {
    const projMatch = cleanLearning.match(/^\[([a-zA-Z0-9_\-.]+)\]/);
    if (projMatch) {
      project = projMatch[1];
    }
  }

  const isGlobal = !project || project.toLowerCase() === 'global';
  const now = new Date().toISOString().split('T')[0];
  const entry = `- \`[${now}]\` ${cleanLearning}`;
  const targetNorm = normalizeRuleForDedupe(cleanLearning);

  if (isGlobal) {
    const userPath = path.join(vaultPath, '00_Agente', 'USER.md');
    if (!fs.existsSync(userPath)) return null;

    let content = fs.readFileSync(userPath, 'utf8');
    const existingLines = content.split(/\r?\n/).map(normalizeRuleForDedupe);
    if (existingLines.includes(targetNorm)) {
      return { updated: false, duplicate: true, entry, target: userPath, scope: 'global' };
    }
    if ((content.length + entry.length + 1) > HERMES_USER_MAX_CHARS) {
      return {
        updated: false,
        error: `Cuota excedida en USER.md (${content.length + entry.length}/${HERMES_USER_MAX_CHARS} chars). Usa memory_update(prune/replace) para compactar primero.`,
        target: userPath,
        scope: 'global',
      };
    }

    if (content.includes('## 4. Aprendizajes y Preferencias Dinámicas Acumuladas')) {
      content = content.replace(
        '## 4. Aprendizajes y Preferencias Dinámicas Acumuladas',
        `## 4. Aprendizajes y Preferencias Dinámicas Acumuladas\n${entry}`
      );
    } else if (content.includes('## 4. Dynamic Learnings & Evolved Preferences')) {
      content = content.replace(
        '## 4. Dynamic Learnings & Evolved Preferences',
        `## 4. Dynamic Learnings & Evolved Preferences\n${entry}`
      );
    } else {
      content += `\n## 4. Aprendizajes y Preferencias Dinámicas Acumuladas\n${entry}\n`;
    }

    fs.writeFileSync(userPath, content, 'utf8');
    return { updated: true, entry, target: userPath, scope: 'global' };
  } else {
    const projDir = path.join(vaultPath, '02_Proyectos');
    if (!fs.existsSync(projDir)) fs.mkdirSync(projDir, { recursive: true });

    const safeProj = sanitizeFilename(project);
    let projFile = path.join(projDir, safeProj, 'ARCHITECTURE.md');
    if (!fs.existsSync(projFile)) {
      const legacyFile = path.join(projDir, `${safeProj}.md`);
      if (fs.existsSync(legacyFile)) {
        projFile = legacyFile;
      } else {
        for (const ent of fs.readdirSync(projDir, { withFileTypes: true })) {
          const clean = ent.name.replace(/\.md$/, '');
          if (clean.toLowerCase() === project.toLowerCase()) {
            const cand = ent.isDirectory()
              ? path.join(projDir, ent.name, 'ARCHITECTURE.md')
              : path.join(projDir, ent.name);
            if (fs.existsSync(cand)) {
              projFile = cand;
              break;
            }
          }
        }
      }
    }

    let duplicate = false;
      if (fs.existsSync(projFile)) {
        let pContent = fs.readFileSync(projFile, 'utf8');
        const existingNorms = pContent.split(/\r?\n/).map(normalizeRuleForDedupe);
        if (existingNorms.includes(targetNorm)) {
          duplicate = true;
        } else {
          const h = '## Reglas y Condiciones Obligatorias del Proyecto';
          const hAlt = '## Project Rules & Constraints';
          if (pContent.includes(h)) {
            pContent = pContent.replace(h, `${h}\n${entry}`);
          } else if (pContent.includes(hAlt)) {
            pContent = pContent.replace(hAlt, `${hAlt}\n${entry}`);
          } else {
            const splitIdx = pContent.lastIndexOf('---');
            if (splitIdx !== -1) {
              pContent = pContent.slice(0, splitIdx) + `${h}\n${entry}\n\n` + pContent.slice(splitIdx);
            } else {
              pContent += `\n${h}\n${entry}\n`;
            }
          }
          fs.writeFileSync(projFile, pContent, 'utf8');
        }
      } else {
        const projFolderPath = path.dirname(projFile);
        if (!fs.existsSync(projFolderPath)) fs.mkdirSync(projFolderPath, { recursive: true });
        fs.writeFileSync(
          projFile,
          `# Arquitectura — ${safeProj}\n\n## Reglas y Condiciones Obligatorias del Proyecto\n${entry}\n`,
          'utf8'
        );
      }

    // Mirror immediately to workspace .agents/rules/project-rules.md
    const wsRoot = options.workspaceRoot || options.workspacePath || process.cwd();
    const wsSync = syncProjectRulesToWorkspace(vaultPath, wsRoot, project);

    return {
      updated: !duplicate,
      duplicate,
      entry,
      target: projFile,
      scope: 'project',
      project,
      workspaceRule: wsSync ? wsSync.ruleFilePath : null,
    };
  }
}


// -------------------------------------------------------------
// Skills Parser & Sync
// -------------------------------------------------------------

function parseSkillMd(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, 'utf8');
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  
  let name = path.basename(path.dirname(filePath));
  let description = '';
  let body = content;

  if (fmMatch) {
    const yaml = fmMatch[1];
    body = content.slice(fmMatch[0].length).trim();

    const lines = yaml.split('\n');
    let i = 0;
    while (i < lines.length) {
      const m = lines[i].match(/^(\w+):\s*(.*)/);
      if (!m) { i++; continue; }
      const key = m[1].trim();
      const val = m[2].trim();

      if (key === 'name') {
        name = val;
        i++;
      } else if (key === 'description') {
        if (/^[>|][+-]?$/.test(val)) {
          i++;
          const descParts = [];
          while (i < lines.length && (lines[i].startsWith('  ') || lines[i].trim() === '')) {
            if (lines[i].trim()) descParts.push(lines[i].trim());
            i++;
          }
          description = descParts.join(' ');
        } else {
          description = val;
          i++;
        }
      } else {
        i++;
      }
    }
  }

  return { name, description, body, raw: content };
}

function findWorkspaceAgentsSkills(workspaceRoot) {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return [];
  const results = [];
  const ignore = new Set(['node_modules', '.git', 'dist', 'build', '.obsidian', '.system_generated', 'brain', 'artifacts', '.vscode', '.idea']);

  function scan(currentDir, depth) {
    if (depth > 4) return;
    try {
      const entries = fs.readdirSync(currentDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const nameLower = ent.name.toLowerCase();
        if (ignore.has(nameLower)) continue;

        if (ent.name === '.agents') {
          const agentsDir = path.join(currentDir, ent.name);
          const projectCandidate = path.basename(currentDir);

          // 1. Check .agents/skills/
          const skillsSub = path.join(agentsDir, 'skills');
          if (fs.existsSync(skillsSub)) {
            try {
              for (const se of fs.readdirSync(skillsSub, { withFileTypes: true })) {
                if (se.isDirectory()) {
                  const sPath = path.join(skillsSub, se.name, 'SKILL.md');
                  if (fs.existsSync(sPath)) {
                    results.push({ skillName: se.name, skillPath: sPath, project: projectCandidate, workspaceDir: currentDir });
                  }
                }
              }
            } catch (e) {}
          }

          // 2. Check for Windows backslash artifact folders e.g. "skills\recodul-erp"
          try {
            for (const de of fs.readdirSync(agentsDir, { withFileTypes: true })) {
              if (de.isDirectory() && (de.name.startsWith('skills\\') || de.name.startsWith('skills/'))) {
                const sPath = path.join(agentsDir, de.name, 'SKILL.md');
                if (fs.existsSync(sPath)) {
                  const sName = de.name.replace(/^skills[\\\/]/, '');
                  results.push({ skillName: sName, skillPath: sPath, project: projectCandidate, workspaceDir: currentDir });
                }
              }
            }
          } catch (e) {}

          continue; // Don't recurse inside .agents
        }

        scan(path.join(currentDir, ent.name), depth + 1);
      }
    } catch (e) {}
  }

  scan(workspaceRoot, 0);
  return results;
}

function syncSkillsToVault(vaultPath, workspaceRoot) {
  ensureVaultStructure(vaultPath);
  const { globalSkillsDir } = getAntigravityPaths();
  const skillsFolder = path.join(vaultPath, '01_Skills');
  const syncedSkills = [];
  const activeFilenames = new Set(['00 Indice de Skills.md']);
  const seenSkillNames = new Set();
  const nowStr = new Date().toISOString().split('T')[0];

  // 1. Scan Global Skills
  if (fs.existsSync(globalSkillsDir)) {
    const entries = fs.readdirSync(globalSkillsDir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isDirectory()) {
        const skillMd = path.join(globalSkillsDir, ent.name, 'SKILL.md');
        const parsed = parseSkillMd(skillMd);
        if (parsed && parsed.name) {
          const cleanName = parsed.name.trim();
          const fileName = `${sanitizeFilename(cleanName)}.md`;
          const obsFile = path.join(skillsFolder, fileName);
          activeFilenames.add(fileName);
          seenSkillNames.add(cleanName.toLowerCase());

          // Clean body: strip duplicate leading title if present
          let bodyText = (parsed.body || '').trim();
          const titlePattern = new RegExp('^#\\s+' + cleanName.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&') + '\\r?\\n*');
          if (titlePattern.test(bodyText)) {
            bodyText = bodyText.replace(titlePattern, '').trim();
          }

          const obsContent = `---
title: "Skill: ${cleanName}"
type: antigravity-skill
scope: global
tags:
  - antigravity/skill
  - antigravity/skill/global
updated: ${nowStr}
---

# Skill: ${cleanName}

> [!INFO] **Metadatos de la Skill**
> - **Nombre**: \`${cleanName}\`
> - **Ámbito**: Global (\`~/.gemini/config/skills/\`)
> - **Descripción**: ${parsed.description || 'Sin descripción'}

## Instrucciones del Agente

${bodyText}

---
*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[00 Indice de Skills]]
`;
          writeFileIfChanged(obsFile, obsContent);
          syncedSkills.push({ name: cleanName, scope: 'global', path: obsFile, description: parsed.description || '' });
        }
      }
    }
  }

  // 2. Scan Project Skills (recursively in workspace and all subdirectories)
  const effectiveWs = resolveWorkspaceRoot(workspaceRoot || process.cwd());
  if (effectiveWs) {
    const wsSkills = findWorkspaceAgentsSkills(effectiveWs);
    for (const wsItem of wsSkills) {
      const parsed = parseSkillMd(wsItem.skillPath);
      if (parsed && parsed.name) {
        const cleanName = parsed.name.trim();
        const safeProj = sanitizeFilename(wsItem.project);

        // A. Save to project's own Skills folder in Obsidian: 02_Proyectos/<safeProj>/Skills/<cleanName>.md
        const projSkillsDir = path.join(vaultPath, '02_Proyectos', safeProj, 'Skills');
        if (!fs.existsSync(projSkillsDir)) {
          try { fs.mkdirSync(projSkillsDir, { recursive: true }); } catch (e) {}
        }
        const projSkillFile = path.join(projSkillsDir, `${sanitizeFilename(cleanName)}.md`);

        let bodyText = (parsed.body || '').trim();
        const titlePattern = new RegExp('^#\\s+' + cleanName.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&') + '\\r?\\n*');
        if (titlePattern.test(bodyText)) {
          bodyText = bodyText.replace(titlePattern, '').trim();
        }

        const projObsContent = `---
title: "Skill: ${cleanName}"
type: antigravity-skill
scope: project
project: "${wsItem.project}"
workspace_dir: "${wsItem.workspaceDir.replace(/\\/g, '/')}"
tags:
  - antigravity/skill
  - antigravity/skill/project
updated: ${nowStr}
---

# Skill: ${cleanName} (Proyecto: ${wsItem.project})

> [!INFO] **Metadatos de la Skill**
> - **Nombre**: \`${cleanName}\`
> - **Proyecto**: \`${wsItem.project}\`
> - **Carpeta Local**: \`${wsItem.workspaceDir}\`
> - **Archivo Fuente**: \`${wsItem.skillPath}\`
> - **Descripción**: ${parsed.description || 'Sin descripción'}

## Instrucciones del Agente

${bodyText}

---
*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[00 Indice de Skills]] | [[Proyecto: ${wsItem.project}]]
`;
        try { writeFileIfChanged(projSkillFile, projObsContent); } catch (e) {}

        // B. Also register/mirror in 01_Skills/
        const fileName = `${sanitizeFilename(cleanName)}.md`;
        const obsFile = path.join(skillsFolder, fileName);
        activeFilenames.add(fileName);
        seenSkillNames.add(cleanName.toLowerCase());

        try { writeFileIfChanged(obsFile, projObsContent); } catch (e) {}
        syncedSkills.push({ name: cleanName, scope: 'project', project: wsItem.project, path: obsFile, description: parsed.description || '' });

        // C. Update project dossier note 02_Proyectos/<safeProj>/ARCHITECTURE.md with skill reference
        try {
          const archFile = path.join(vaultPath, '02_Proyectos', safeProj, 'ARCHITECTURE.md');
          if (fs.existsSync(archFile)) {
            let archText = fs.readFileSync(archFile, 'utf8');
            if (!archText.includes(`[[${cleanName}]]`) && !archText.includes(cleanName)) {
              if (archText.includes('## Skills del Proyecto')) {
                archText = archText.replace('## Skills del Proyecto', `## Skills del Proyecto\n- [[${cleanName}]]: ${parsed.description || 'Instrucciones operativas'}`);
              } else {
                archText += `\n## Skills del Proyecto\n- [[${cleanName}]]: ${parsed.description || 'Instrucciones operativas'}\n`;
              }
              fs.writeFileSync(archFile, archText, 'utf8');
            }
          }
        } catch (e) {}
      }
    }
  }

  // Clean obsolete prefixed duplicates in 01_Skills, but DO NOT delete skills from other projects
  const hermesSkillsDir = path.join(vaultPath, '01_Skills');
  if (fs.existsSync(hermesSkillsDir)) {
    try {
      const existingHermes = fs.readdirSync(hermesSkillsDir);
      for (const hf of existingHermes) {
        if (hf.endsWith('.md')) {
          if (hf.startsWith('[Proyecto]') || hf.startsWith('[Project]')) {
            const raw = hf.replace(/^\[(?:Proyecto|Project)\]\s*/i, '');
            if (fs.existsSync(path.join(hermesSkillsDir, raw))) {
              try { fs.unlinkSync(path.join(hermesSkillsDir, hf)); } catch (e) {}
            }
          }
        }
      }
    } catch (e) {}
  }

  // 3. Generate Skills Index Note
  const indexFile = path.join(skillsFolder, '00 Indice de Skills.md');
  let indexMd = `---
title: "Indice de Skills de Antigravity"
type: antigravity-index
tags:
  - antigravity/indice
  - antigravity/skills
updated: ${nowStr}
---

# Catalogo de Skills de Antigravity

Total de skills activas sincronizadas: **${syncedSkills.length}**

## Skills Globales
| Skill | Descripcion | Nota |
|---|---|---|
`;

  const globalList = syncedSkills.filter(s => s.scope === 'global');
  for (const s of globalList) {
    indexMd += `| **${s.name}** | ${(s.description || 'Sin descripción').replace(/\r?\n/g, ' ').slice(0, 150)} | [[${sanitizeFilename(s.name)}]] |\n`;
  }

  const projList = syncedSkills.filter(s => s.scope === 'project');
  if (projList.length > 0) {
    indexMd += `\n## Skills de Proyecto\n| Skill | Descripcion | Nota |\n|---|---|---|\n`;
    for (const s of projList) {
      indexMd += `| **${s.name}** | ${(s.description || 'Sin descripción').replace(/\r?\n/g, ' ').slice(0, 150)} | [[${sanitizeFilename(s.name)}]] |\n`;
    }
  }

  indexMd += `\n---\n*Volver al:* [[00 Antigravity Hub]]\n`;
  writeFileIfChanged(indexFile, indexMd);

  return syncedSkills;
}

// -------------------------------------------------------------
// Knowledge Items & Memories Sync
// -------------------------------------------------------------

function syncKnowledgeToVault(vaultPath) {
  return kiBridge.syncKnowledgeToVault(vaultPath, {
    ensureVaultStructure,
    getAntigravityPaths,
    sanitizeFilename,
    writeFileIfChanged,
  });
}

function listNativeKnowledgeItems() {
  return kiBridge.listNativeKnowledgeItems({ getAntigravityPaths });
}

function syncTeamKnowledge(vaultPath, workspacePath, options = {}) {
  return kiBridge.syncTeamKnowledge(vaultPath, workspacePath, {
    ensureVaultStructure,
    resolveWorkspaceRoot,
    sanitizeFilename,
    listProjectAntipatterns,
    writeFileIfChanged,
    buildContextManifest,
  }, options);
}

function consolidateVault(vaultPath, options = {}) {
  return vaultHygiene.consolidateVault(vaultPath, {
    ensureVaultStructure,
    tokenize,
    buildContextManifest,
    listNativeKnowledgeItems,
    resolveWorkspaceRoot,
    getAntigravityPaths,
  }, options);
}

function compactSkill(vaultPath, skillName, options = {}) {
  return vaultHygiene.compactSkill(vaultPath, skillName, {
    ensureVaultStructure,
    saveNewMemory,
    buildContextManifest,
    getAntigravityPaths,
    resolveWorkspaceRoot,
  }, options);
}

// -------------------------------------------------------------
// Save New Custom Memory
// -------------------------------------------------------------

function saveNewMemory(vaultPath, memoryData) {
  ensureVaultStructure(vaultPath);
  const memoriaFolder = path.join(vaultPath, '00_Agente', 'Memorias');
  const title = memoryData.title || `Memoria ${new Date().toISOString().slice(0, 10)}`;
  const cleanTitle = sanitizeFilename(title);
  const obsFile = path.join(memoriaFolder, `${cleanTitle}.md`);
  const now = new Date().toISOString().split('T')[0];

  // Optional write-time near-duplicate prevention (merges into existing memory when Jaccard >= 0.78)
  if (memoryData.dedupe === true && !fs.existsSync(obsFile) && fs.existsSync(memoriaFolder)) {
    try {
      const incomingTokens = new Set(tokenize(`${title} ${memoryData.summary || ''}`));
      const targetProj = String(memoryData.project || '').toLowerCase().trim();
      for (const f of fs.readdirSync(memoriaFolder)) {
        if (!f.endsWith('.md') || f.startsWith('00')) continue;
        const fp = path.join(memoriaFolder, f);
        const raw = fs.readFileSync(fp, 'utf8');
        const projM = raw.match(/^project:\s*"?([^"\r\n]+)"?/m);
        const existingProj = projM ? projM[1].trim().toLowerCase() : '';
        if (targetProj && existingProj && targetProj !== existingProj) continue;
        const titleM = raw.match(/^title:\s*"?([^"\r\n]+)"?/m);
        const existingTitle = titleM ? titleM[1].trim() : f.replace(/\.md$/, '');
        const sumM = raw.match(/>\s*\[!(?:NOTE|ABSTRACT|INFO)\][^\r\n]*\r?\n>\s*([^\r\n]+)/i);
        const existingTokens = new Set(tokenize(`${existingTitle} ${sumM ? sumM[1] : ''}`));
        if (vaultHygiene.jaccardSimilarity(incomingTokens, existingTokens) >= 0.78) {
          let updatedRaw = raw.replace(/^updated:\s*[^\r\n]+/m, `updated: ${now}`);
          const appendBlock = `\n### Actualizacion (${now}) — ${title}\n${memoryData.content || memoryData.summary || ''}\n`;
          const footerMarker = '\n---\n*Conexiones del Grafo:*';
          const fIdx = updatedRaw.lastIndexOf(footerMarker);
          updatedRaw = fIdx !== -1
            ? updatedRaw.slice(0, fIdx) + appendBlock + updatedRaw.slice(fIdx)
            : updatedRaw.trimEnd() + '\n' + appendBlock;
          fs.writeFileSync(fp, updatedRaw, 'utf8');
          return { title: existingTitle, mergedInto: existingTitle, path: fp };
        }
      }
    } catch (e) {}
  }

  const tags = Array.isArray(memoryData.tags) ? memoryData.tags : ['antigravity/memoria'];
  if (!tags.includes('antigravity/memoria')) tags.push('antigravity/memoria');

  let relatedLinks = '';
  if (memoryData.relatedSkills && memoryData.relatedSkills.length > 0) {
    relatedLinks += '\n### Skills Relacionadas\n';
    for (const sk of memoryData.relatedSkills) {
      relatedLinks += `- [[${sk}]]\n`;
    }
  }

  if (memoryData.project) {
    relatedLinks += `\n### Proyecto: [[${memoryData.project}]]\n`;
  }

  const projectFrontmatter = memoryData.project ? `project: "${memoryData.project}"\n` : '';
  // Guarantee every memory has a concise takeaway for 1-line PreInvocation recall
  const deriveTakeaway = () => {
    const rawSource = memoryData.takeaway || memoryData.summary || '';
    let candidate = String(rawSource).replace(/[\r\n"`*#]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (candidate.length < 16 && memoryData.content) {
      const firstUseful = String(memoryData.content)
        .split(/\r?\n/)
        .map((l) => l.replace(/^[-*•>\d.)#\s]+/, '').replace(/[`*"[\]]/g, '').trim())
        .find((l) => l.length >= 20 && !/^---/.test(l));
      if (firstUseful) candidate = firstUseful;
    }
    if (!candidate) candidate = String(title);
    if (candidate.length > 148) {
      const cut = candidate.slice(0, 148);
      const sp = cut.lastIndexOf(' ');
      candidate = (sp > 90 ? cut.slice(0, sp) : cut).trimEnd() + '...';
    }
    return candidate;
  };
  const takeawayClean = deriveTakeaway();
  const takeawayFrontmatter = takeawayClean ? `takeaway: "${takeawayClean}"\n` : '';
  const content = `---
title: "${title}"
type: antigravity-memory
category: "${memoryData.category || 'general'}"
${projectFrontmatter}${takeawayFrontmatter}tags:
${tags.map(t => `  - ${t}`).join('\n')}
created: ${now}
updated: ${now}
---

# ${title}

> [!NOTE] **Contexto Registrado por Antigravity**
> ${memoryData.summary || memoryData.title}

## Detalles y Solución

${memoryData.content || '*Sin contenido adicional.*'}

${relatedLinks}

---
*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[00 Indice de Memoria]]
`;

  fs.writeFileSync(obsFile, content, 'utf8');

  // 1. Update 00 Indice de Memoria.md
  try {
    const indexFile = path.join(memoriaFolder, '00 Indice de Memoria.md');
    const allFiles = fs.readdirSync(memoriaFolder).filter(f => f.endsWith('.md') && !f.startsWith('00'));
    let indexMd = `---
title: "Indice de Memoria de Antigravity"
type: antigravity-index
tags:
  - antigravity/indice
  - antigravity/memoria
updated: ${now}
---

# Banco de Memoria & Knowledge Items

Total de memorias registradas: **${allFiles.length}**

| Memoria / Proyecto | Categoría | Resumen | Enlace Obsidian |
|---|---|---|---|
`;
    for (const f of allFiles) {
      const fp = path.join(memoriaFolder, f);
      const txt = fs.readFileSync(fp, 'utf8');
      const catM = txt.match(/^category:\s*"?([^"\r\n]+)"?/m);
      const cat = catM ? catM[1] : 'general';
      const sumM = txt.match(/>\s*\[!(?:NOTE|ABSTRACT|INFO)\][^\r\n]*\r?\n>\s*([^\r\n]+)/i);
      const sum = sumM ? sumM[1].slice(0, 100) : 'Sin resumen';
      const baseName = f.replace(/\.md$/, '');
      indexMd += `| **${baseName}** | \`${cat}\` | ${sum}... | [[${baseName}]] |\n`;
    }
    indexMd += `\n---\n*Volver al:* [[00 Antigravity Hub]]\n`;
    fs.writeFileSync(indexFile, indexMd, 'utf8');
  } catch (e) {}

  // 1b. Link memory in project dossier if project specified
  if (memoryData.project) {
    try {
      const safeProj = sanitizeFilename(memoryData.project);
      const projDir = path.join(vaultPath, '02_Proyectos', safeProj);
      if (fs.existsSync(projDir)) {
        const archFile = path.join(projDir, 'ARCHITECTURE.md');
        if (fs.existsSync(archFile)) {
          let archTxt = fs.readFileSync(archFile, 'utf8');
          const memLink = `- [[${cleanTitle}]]: ${memoryData.summary || memoryData.title}`;
          if (!archTxt.includes(`[[${cleanTitle}]]`)) {
            if (archTxt.includes('## Memorias Técnicas del Proyecto')) {
              archTxt = archTxt.replace('## Memorias Técnicas del Proyecto', `## Memorias Técnicas del Proyecto\n${memLink}`);
            } else {
              archTxt += `\n## Memorias Técnicas del Proyecto\n${memLink}\n`;
            }
            fs.writeFileSync(archFile, archTxt, 'utf8');
          }
        }
      }
    } catch (e) {}
  }

  // 2. Also write to Knowledge Items if requested
  try {
    const { knowledgeDir } = getAntigravityPaths();
    const kiId = cleanTitle.toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    const kiDir = path.join(knowledgeDir, kiId);
    if (!fs.existsSync(kiDir)) {
      fs.mkdirSync(path.join(kiDir, 'artifacts'), { recursive: true });
      fs.writeFileSync(path.join(kiDir, 'metadata.json'), JSON.stringify({
        title,
        summary: memoryData.summary || memoryData.content?.slice(0, 200) || '',
        source: 'obsidian-vault',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }, null, 2));
      fs.writeFileSync(path.join(kiDir, 'artifacts', `${cleanTitle}.md`), content || '');
    }
  } catch (e) {}

  // 3. Update Manifest Cache
  try {
    buildContextManifest(vaultPath);
  } catch (e) {}

  return { title, path: obsFile, cleanTitle };
}

// -------------------------------------------------------------
// AI Skill & Rules Management Subsystem (Zero Token Waste)
// -------------------------------------------------------------

function listAllSkills(vaultPath, workspaceRoot, options = {}) {
  const { globalSkillsDir, builtinSkillsDir } = getAntigravityPaths();
  const scopeFilter = (options.scope || 'all').toLowerCase();
  const query = (options.query || '').toLowerCase().trim();
  const skillsMap = new Map();

  function scanDir(dir, scope) {
    if (!dir || !fs.existsSync(dir)) return;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const sDir = path.join(dir, ent.name);
        const skillMd = path.join(sDir, 'SKILL.md');
        let parsed = parseSkillMd(skillMd);
        const name = (parsed && parsed.name) ? parsed.name.trim() : ent.name;
        const desc = (parsed && parsed.description) ? parsed.description.trim() : '';

        let scripts = [];
        const scriptsDir = path.join(sDir, 'scripts');
        if (fs.existsSync(scriptsDir)) {
          try {
            scripts = fs.readdirSync(scriptsDir).filter(f => !f.startsWith('.'));
          } catch (e) {}
        }

        let references = [];
        const refDir = path.join(sDir, 'references');
        if (fs.existsSync(refDir)) {
          try {
            references = fs.readdirSync(refDir).filter(f => !f.startsWith('.'));
          } catch (e) {}
        }

        const safeKey = name.toLowerCase();
        if (!skillsMap.has(safeKey) || scope === 'project') {
          skillsMap.set(safeKey, {
            name,
            scope,
            description: desc,
            path: sDir,
            skillMdPath: skillMd,
            hasSkillMd: fs.existsSync(skillMd),
            scripts,
            references,
            vaultNote: vaultPath ? path.join(vaultPath, 'Antigravity', 'Skills', (scope === 'project' ? `[Proyecto] ${sanitizeFilename(name)}.md` : `${sanitizeFilename(name)}.md`)) : null,
          });
        }
      }
    } catch (e) {}
  }

  // 1. Scan global skills
  if (scopeFilter === 'all' || scopeFilter === 'global') {
    scanDir(globalSkillsDir, 'global');
  }

  // 1b. Scan Antigravity built-in skills
  if (scopeFilter === 'all' || scopeFilter === 'builtin' || scopeFilter === 'global') {
    scanDir(builtinSkillsDir, 'builtin');
  }

  // 2. Scan workspace skills
  const effectiveWs = resolveWorkspaceRoot(workspaceRoot || process.cwd());
  if (scopeFilter === 'all' || scopeFilter === 'project') {
    if (effectiveWs) {
      scanDir(path.join(effectiveWs, '.agents', 'skills'), 'project');
    }
  }

  // 3. Include vault notes if not found in disk
  if (vaultPath) {
    const vSkills = path.join(vaultPath, '01_Skills');
    if (fs.existsSync(vSkills)) {
      try {
        for (const vf of fs.readdirSync(vSkills)) {
          if (!vf.endsWith('.md') || vf.startsWith('00')) continue;
          const isProj = vf.startsWith('[Proyecto]');
          const clean = vf.replace(/\.md$/, '').replace(/^\[Proyecto\]\s*/, '');
          const key = clean.toLowerCase();
          if (!skillsMap.has(key)) {
            skillsMap.set(key, {
              name: clean,
              scope: isProj ? 'project' : 'global',
              description: 'Skill en Bóveda de Obsidian',
              path: path.join(vSkills, vf),
              skillMdPath: null,
              hasSkillMd: false,
              scripts: [],
              references: [],
              vaultNote: path.join(vSkills, vf),
            });
          }
        }
      } catch (e) {}
    }
  }

  let list = Array.from(skillsMap.values());

  if (scopeFilter !== 'all') {
    list = list.filter(s => s.scope === scopeFilter);
  }

  if (query) {
    list = list.filter(s =>
      s.name.toLowerCase().includes(query) ||
      s.description.toLowerCase().includes(query)
    );
  }

  return list.sort((a, b) => a.name.localeCompare(b.name));
}

function getSkillDetails(vaultPath, workspaceRoot, skillName, options = {}) {
  if (!skillName) return { error: 'Especifica el nombre de la skill a consultar.' };
  const all = listAllSkills(vaultPath, workspaceRoot);
  const cleanQuery = skillName.toLowerCase().replace(/[^a-z0-9_-]/g, '');

  let found = all.find(s => s.name.toLowerCase() === skillName.toLowerCase());
  if (!found) {
    found = all.find(s => s.name.toLowerCase().replace(/[^a-z0-9_-]/g, '') === cleanQuery);
  }
  if (!found) {
    found = all.find(s => s.name.toLowerCase().includes(skillName.toLowerCase()));
  }

  if (!found) {
    return { error: `Skill no encontrada: '${skillName}'` };
  }

  let raw = '';
  let body = '';
  let description = found.description;
  if (found.skillMdPath && fs.existsSync(found.skillMdPath)) {
    raw = fs.readFileSync(found.skillMdPath, 'utf8');
    const parsed = parseSkillMd(found.skillMdPath);
    if (parsed) {
      body = parsed.body || '';
      if (parsed.description) description = parsed.description;
    }
  } else if (found.vaultNote && fs.existsSync(found.vaultNote)) {
    raw = fs.readFileSync(found.vaultNote, 'utf8');
    body = raw.replace(/^---[\s\S]*?---\r?\n/, '').trim();
  }

  let scriptDetails = [];
  if (options.scripts || options.full) {
    const scriptsDir = path.join(found.path, 'scripts');
    if (fs.existsSync(scriptsDir)) {
      for (const sf of fs.readdirSync(scriptsDir)) {
        const sfp = path.join(scriptsDir, sf);
        if (fs.statSync(sfp).isFile()) {
          try {
            const sContent = fs.readFileSync(sfp, 'utf8');
            scriptDetails.push({
              filename: sf,
              path: sfp,
              sizeBytes: fs.statSync(sfp).size,
              preview: sContent.slice(0, 500),
            });
          } catch (e) {}
        }
      }
    }
  }

  let peekInstructions = body;
  if (options.peek || !options.full) {
    if (peekInstructions.length > 1200) {
      peekInstructions = peekInstructions.slice(0, 1200) + '\n\n*(Instrucciones recortadas para optimizar contexto. Usa --full para ver el archivo completo).*';
    }
  }

  return {
    status: 'ok',
    name: found.name,
    scope: found.scope,
    description,
    path: found.path,
    skillMdPath: found.skillMdPath,
    vaultNote: found.vaultNote,
    scripts: found.scripts,
    references: found.references,
    scriptDetails: scriptDetails.length > 0 ? scriptDetails : undefined,
    instructions: options.full ? body : peekInstructions,
    raw: options.full ? raw : undefined,
  };
}

function createSkill(vaultPath, workspaceRoot, options = {}) {
  const { globalSkillsDir } = getAntigravityPaths();
  let name = (options.name || '').trim();
  if (!name) throw new Error('Especifica el nombre de la skill.');

  const safeName = name.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!safeName) throw new Error(`Nombre de skill no válido: "${name}"`);

  const scope = (options.scope || 'global').toLowerCase() === 'project' ? 'project' : 'global';
  let description = (options.description || options.desc || `Skill técnica ${safeName}`).trim();
  if (options.triggers && Array.isArray(options.triggers) && options.triggers.length > 0) {
    const triggerText = `Activar cuando el usuario solicite tareas relacionadas con: ${options.triggers.join(', ')}.`;
    if (!description.includes('Activar cuando')) {
      description = `${description} ${triggerText}`;
    }
  }
  const content = (options.content || options.instructions || `# ${safeName}\n\nInstrucciones operativas para el agente.`).trim();

  const effectiveWs = resolveWorkspaceRoot(options.workspacePath || workspaceRoot || process.cwd());
  let skillDir = '';
  if (scope === 'project') {
    if (!effectiveWs) throw new Error('No se detectó la carpeta del workspace para la skill de proyecto.');
    skillDir = path.join(effectiveWs, '.agents', 'skills', safeName);
  } else {
    skillDir = path.join(globalSkillsDir, safeName);
  }

  if (fs.existsSync(skillDir) && !options.overwrite) {
    return {
      status: 'exists',
      error: `La skill '${safeName}' ya existe en ${skillDir}. Usa 'skill edit' para modificarla o añade --overwrite para sobrescribir.`,
      path: skillDir,
    };
  }

  // 1. Create skill directory and structure
  fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(skillDir, 'references'), { recursive: true });

  // 2. Write standard SKILL.md with YAML frontmatter
  const skillMdContent = [
    '---',
    `name: ${safeName}`,
    'description: >',
    `  ${description.replace(/\r?\n/g, ' ')}`,
    '---',
    '',
    content.startsWith('#') ? content : `# ${safeName}\n\n${content}`,
    ''
  ].join('\n');
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), skillMdContent, 'utf8');

  // 3. Mirror into Obsidian Vault
  let obsFile = null;
  if (vaultPath && fs.existsSync(vaultPath)) {
    ensureVaultStructure(vaultPath);
    const skillsFolder = path.join(vaultPath, '01_Skills');
    const fileName = scope === 'project' ? `[Proyecto] ${sanitizeFilename(safeName)}.md` : `${sanitizeFilename(safeName)}.md`;
    obsFile = path.join(skillsFolder, fileName);
    const nowStr = new Date().toISOString().split('T')[0];

    const obsContent = [
      '---',
      `title: "Skill: ${safeName}"`,
      'type: antigravity-skill',
      `scope: ${scope}`,
      ...(scope === 'project' ? [`project: "${path.basename(effectiveWs)}"`] : []),
      'tags:',
      '  - antigravity/skill',
      `  - antigravity/skill/${scope}`,
      `updated: ${nowStr}`,
      '---',
      '',
      `# Skill: ${safeName}${scope === 'project' ? ' (Proyecto)' : ''}`,
      '',
      '> [!INFO] **Metadatos de la Skill**',
      `> - **Nombre**: \`${safeName}\``,
      `> - **Ámbito**: ${scope === 'project' ? `Proyecto (\`${path.basename(effectiveWs)}\`)` : 'Global (`~/.gemini/config/skills/`)'}`,
      `> - **Descripción**: ${description}`,
      `> - **Ruta local**: \`${skillDir}\``,
      '',
      '## Instrucciones del Agente',
      '',
      content,
      '',
      '---',
      `*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[00 Indice de Skills]]${scope === 'project' ? ` | [[${path.basename(effectiveWs)}]]` : ''}`,
      ''
    ].join('\n');
    fs.writeFileSync(obsFile, obsContent, 'utf8');

    // 4. If project scope, update project note in Antigravity/Proyectos
    if (scope === 'project') {
      try {
        const projDir = path.join(vaultPath, '02_Proyectos');
        const projNote = path.join(projDir, `${path.basename(effectiveWs)}.md`);
        if (fs.existsSync(projNote)) {
          let pTxt = fs.readFileSync(projNote, 'utf8');
          const skillLink = `[[${safeName}]]`;
          if (!pTxt.includes(skillLink)) {
            if (pTxt.includes('## Skills de Proyecto')) {
              pTxt = pTxt.replace('## Skills de Proyecto', `## Skills de Proyecto\n- Skill vinculada: ${skillLink}`);
            } else {
              pTxt = pTxt.replace('---', `## Skills de Proyecto\n- Skill vinculada: ${skillLink}\n\n---`);
            }
            fs.writeFileSync(projNote, pTxt, 'utf8');
          }
        }
      } catch (e) {}
    }

    // 5. Update Skills index and Hub
    syncSkillsToVault(vaultPath, effectiveWs);
    generateHub(vaultPath, effectiveWs);
    buildContextManifest(vaultPath);
  }

  return {
    status: 'ok',
    action: 'created',
    name: safeName,
    scope,
    description,
    path: skillDir,
    skillMd: path.join(skillDir, 'SKILL.md'),
    vaultNote: obsFile,
    message: `Skill '${safeName}' creada con éxito (${scope}) y vinculada con Obsidian.`
  };
}

function editSkill(vaultPath, workspaceRoot, options = {}) {
  let name = (options.name || '').trim();
  if (!name) throw new Error('Especifica el nombre de la skill a editar.');

  const all = listAllSkills(vaultPath, workspaceRoot);
  const cleanQuery = name.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  let found = all.find(s => s.name.toLowerCase() === name.toLowerCase());
  if (!found) {
    found = all.find(s => s.name.toLowerCase().replace(/[^a-z0-9_-]/g, '') === cleanQuery);
  }
  if (!found) {
    found = all.find(s => s.name.toLowerCase().includes(name.toLowerCase()));
  }

  if (!found) {
    throw new Error(`No se encontró ninguna skill con el nombre '${name}'.`);
  }

  const skillMdPath = found.skillMdPath;
  if (!skillMdPath || !fs.existsSync(skillMdPath)) {
    throw new Error(`Archivo SKILL.md no encontrado en ${found.path}`);
  }

  const parsed = parseSkillMd(skillMdPath) || { name: found.name, description: found.description, body: '' };
  let newDesc = parsed.description;
  let newBody = parsed.body;
  const updatedFields = [];

  if (options.description !== undefined || options.desc !== undefined) {
    newDesc = (options.description || options.desc || '').trim();
    updatedFields.push('description');
  }

  if (options.content !== undefined || options.instructions !== undefined) {
    newBody = (options.content || options.instructions || '').trim();
    updatedFields.push('content');
  }

  if (options.append) {
    const toAppend = options.append.trim();
    newBody = newBody ? `${newBody}\n\n${toAppend}` : toAppend;
    updatedFields.push('append');
  }

  if (updatedFields.length === 0) {
    return {
      status: 'noop',
      message: 'No se especificaron cambios para la skill. Usa --desc, --content o --append.',
      skill: found,
    };
  }

  const updatedMd = [
    '---',
    `name: ${parsed.name || found.name}`,
    'description: >',
    `  ${newDesc.replace(/\r?\n/g, ' ')}`,
    '---',
    '',
    newBody.startsWith('#') ? newBody : `# ${parsed.name || found.name}\n\n${newBody}`,
    ''
  ].join('\n');
  fs.writeFileSync(skillMdPath, updatedMd, 'utf8');

  const effectiveWs = resolveWorkspaceRoot(workspaceRoot || process.cwd());
  if (vaultPath && fs.existsSync(vaultPath)) {
    syncSkillsToVault(vaultPath, effectiveWs);
    generateHub(vaultPath, effectiveWs);
    buildContextManifest(vaultPath);
  }

  return {
    status: 'ok',
    action: 'updated',
    name: found.name,
    scope: found.scope,
    path: found.path,
    updatedFields,
    message: `Skill '${found.name}' actualizada correctamente (${updatedFields.join(', ')}).`,
  };
}

function deleteSkill(vaultPath, workspaceRoot, options = {}) {
  let name = (options.name || '').trim();
  if (!name) throw new Error('Especifica el nombre de la skill a eliminar.');

  const all = listAllSkills(vaultPath, workspaceRoot);
  const cleanQuery = name.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  let found = all.find(s => s.name.toLowerCase() === name.toLowerCase());
  if (!found) {
    found = all.find(s => s.name.toLowerCase().replace(/[^a-z0-9_-]/g, '') === cleanQuery);
  }

  if (!found) {
    throw new Error(`No se encontró ninguna skill llamada '${name}'.`);
  }

  try {
    fs.rmSync(found.path, { recursive: true, force: true });
  } catch (e) {
    throw new Error(`Error al eliminar directorio ${found.path}: ${e.message}`);
  }

  if (found.vaultNote && fs.existsSync(found.vaultNote)) {
    try {
      fs.unlinkSync(found.vaultNote);
    } catch (e) {}
  }

  const effectiveWs = resolveWorkspaceRoot(workspaceRoot || process.cwd());
  if (vaultPath && fs.existsSync(vaultPath)) {
    syncSkillsToVault(vaultPath, effectiveWs);
    generateHub(vaultPath, effectiveWs);
    buildContextManifest(vaultPath);
  }

  return {
    status: 'ok',
    action: 'deleted',
    name: found.name,
    scope: found.scope,
    path: found.path,
    message: `Skill '${found.name}' eliminada correctamente.`,
  };
}

function addSkillScript(vaultPath, workspaceRoot, options = {}) {
  let skillName = (options.skillName || options.name || '').trim();
  let scriptName = (options.scriptName || options.filename || '').trim();
  let code = options.code || options.content || '';

  if (!skillName || !scriptName) {
    throw new Error('Especifica el nombre de la skill y el archivo del script (ej: skill script <skill> add <file> --code "...")');
  }

  const all = listAllSkills(vaultPath, workspaceRoot);
  let found = all.find(s => s.name.toLowerCase() === skillName.toLowerCase());
  if (!found) {
    throw new Error(`No se encontró la skill '${skillName}'.`);
  }

  const scriptsDir = path.join(found.path, 'scripts');
  if (!fs.existsSync(scriptsDir)) {
    fs.mkdirSync(scriptsDir, { recursive: true });
  }

  const scriptPath = path.join(scriptsDir, scriptName);
  fs.writeFileSync(scriptPath, code, 'utf8');
  if (process.platform !== 'win32') {
    try { fs.chmodSync(scriptPath, 0o755); } catch (e) {}
  }

  return {
    status: 'ok',
    action: 'script-added',
    skillName: found.name,
    scriptName,
    path: scriptPath,
    message: `Script '${scriptName}' agregado exitosamente a la skill '${found.name}'.`,
  };
}

function listRules(vaultPath, workspaceRoot) {
  const home = os.homedir();
  const rules = [];

  const gRuleDir = path.join(home, '.gemini', 'config', 'rules');
  if (fs.existsSync(gRuleDir)) {
    for (const f of fs.readdirSync(gRuleDir)) {
      if (f.endsWith('.md')) {
        rules.push({ name: f.replace(/\.md$/, ''), scope: 'global', path: path.join(gRuleDir, f) });
      }
    }
  }

  const effectiveWs = resolveWorkspaceRoot(workspaceRoot || process.cwd());
  if (effectiveWs) {
    const wsRulesDir = path.join(effectiveWs, '.agents', 'rules');
    if (fs.existsSync(wsRulesDir)) {
      for (const f of fs.readdirSync(wsRulesDir)) {
        if (f.endsWith('.md')) {
          rules.push({ name: f.replace(/\.md$/, ''), scope: 'workspace', path: path.join(wsRulesDir, f) });
        }
      }
    }
  }

  let dynamicLearningsCount = 0;
  if (vaultPath) {
    const uProfile = path.join(vaultPath, '00_Agente', 'USER.md');
    if (fs.existsSync(uProfile)) {
      try {
        const uTxt = fs.readFileSync(uProfile, 'utf8');
        const m = uTxt.match(/##\s*4\.\s*Aprendizajes y Preferencias Dinámicas Acumuladas[^\r\n]*\r?\n([\s\S]*?)(?:---|$)/i);
        if (m) {
          const lines = m[1].split('\n').filter(l => l.trim().startsWith('-'));
          dynamicLearningsCount = lines.length;
        }
      } catch (e) {}
    }
  }

  return {
    status: 'ok',
    total: rules.length,
    dynamicLearningsCount,
    rules,
  };
}

function viewRule(vaultPath, workspaceRoot, ruleName) {
  if (!ruleName) throw new Error('Especifica el nombre de la regla a consultar.');
  const { rules } = listRules(vaultPath, workspaceRoot);
  const cleanQ = ruleName.toLowerCase().replace(/\.md$/, '');
  const found = rules.find(r => r.name.toLowerCase() === cleanQ || r.name.toLowerCase().includes(cleanQ));

  if (!found) {
    throw new Error(`Regla no encontrada: '${ruleName}'`);
  }

  const content = fs.readFileSync(found.path, 'utf8');
  return {
    status: 'ok',
    name: found.name,
    scope: found.scope,
    path: found.path,
    content,
    peek: content.slice(0, 1000) + (content.length > 1000 ? '\n\n*(Extracto recortado para optimizar tokens).*' : ''),
  };
}

// Enhanced saveSkill with scope & triggers support
function saveSkill(vaultPath, skillData) {
  const scope = (skillData.scope || 'global').toLowerCase() === 'project' ? 'project' : 'global';
  return createSkill(vaultPath, process.cwd(), {
    name: skillData.name,
    description: skillData.description,
    content: skillData.instructions || skillData.content,
    scope: scope,
    triggers: skillData.triggers,
    overwrite: true,
  });
}

// -------------------------------------------------------------
// -------------------------------------------------------------
// Unified Project Registry & Autonomous Workspace Detection
// -------------------------------------------------------------

function detectDirStackSignals(dirPath) {
  const frameworks = [];
  const languages = [];
  const dependencies = [];
  let name = '';
  let version = '';
  let description = '';

  const pkgPath = path.join(dirPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.name) name = pkg.name;
      if (pkg.version) version = pkg.version;
      if (pkg.description) description = pkg.description;

      const deps = Object.keys(pkg.dependencies || {});
      const devDeps = Object.keys(pkg.devDependencies || {});
      const allDeps = new Set([...deps, ...devDeps]);
      dependencies.push(...allDeps);

      if (pkg.engines && pkg.engines.vscode) frameworks.push('VS Code Extension');
      if (allDeps.has('@nestjs/core') || allDeps.has('nest')) frameworks.push('NestJS');
      if (allDeps.has('next')) frameworks.push('Next.js');
      else if (allDeps.has('react')) frameworks.push('React');
      if (allDeps.has('vue')) frameworks.push('Vue');
      if (allDeps.has('svelte')) frameworks.push('Svelte');
      if (allDeps.has('express')) frameworks.push('Express');
      if (allDeps.has('fastify')) frameworks.push('Fastify');
      if (allDeps.has('electron')) frameworks.push('Electron');
      if (allDeps.has('better-sqlite3') || allDeps.has('sqlite3')) frameworks.push('SQLite');
      if (allDeps.has('prisma') || allDeps.has('@prisma/client')) frameworks.push('Prisma');

      const hasTs = fs.existsSync(path.join(dirPath, 'tsconfig.json')) || allDeps.has('typescript');
      languages.push(hasTs ? 'TypeScript' : 'JavaScript (Node.js)');
    } catch (e) {}
  }

  const pyProject = path.join(dirPath, 'pyproject.toml');
  const reqTxt = path.join(dirPath, 'requirements.txt');
  if (fs.existsSync(pyProject) || fs.existsSync(reqTxt)) {
    let content = '';
    if (fs.existsSync(reqTxt)) { try { content += fs.readFileSync(reqTxt, 'utf8').toLowerCase(); } catch (e) {} }
    if (fs.existsSync(pyProject)) { try { content += fs.readFileSync(pyProject, 'utf8').toLowerCase(); } catch (e) {} }
    if (content.includes('fastapi')) frameworks.push('FastAPI');
    else if (content.includes('django')) frameworks.push('Django');
    else if (content.includes('flask')) frameworks.push('Flask');
    languages.push('Python');
  }

  if (fs.existsSync(path.join(dirPath, 'Cargo.toml'))) {
    frameworks.push('Cargo');
    languages.push('Rust');
  }

  const composerJson = path.join(dirPath, 'composer.json');
  if (fs.existsSync(composerJson)) {
    try {
      const comp = JSON.parse(fs.readFileSync(composerJson, 'utf8'));
      if (comp.description && !description) description = comp.description;
      const reqs = Object.keys(comp.require || {});
      if (reqs.includes('laravel/framework')) frameworks.push('Laravel');
      else if (reqs.includes('symfony/framework-bundle')) frameworks.push('Symfony');
      else frameworks.push('Composer');
    } catch (e) {}
    languages.push('PHP');
  }

  if (fs.existsSync(path.join(dirPath, 'go.mod'))) {
    languages.push('Go');
  }

  return { frameworks, languages, dependencies, name, version, description };
}

function detectWorkspaceStack(workspaceRoot) {
  const info = {
    name: path.basename(workspaceRoot),
    version: '1.0.0',
    stack: 'General / No detectado',
    description: '',
    framework: '',
    dependencies: [],
  };

  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return info;

  const rootSig = detectDirStackSignals(workspaceRoot);
  if (rootSig.name) info.name = rootSig.name;
  if (rootSig.version) info.version = rootSig.version;
  if (rootSig.description) info.description = rootSig.description;

  const fwSet = new Set(rootSig.frameworks);
  const langSet = new Set(rootSig.languages);
  const depSet = new Set(rootSig.dependencies);

  // Monorepo / nested app fallback (inspect up to 2 levels of common app subdirs)
  if (fwSet.size === 0 && langSet.size === 0) {
    const skipDirs = new Set(['node_modules', '.git', '.agents', 'dist', 'build', 'out', 'coverage', '.next', 'vendor', '__pycache__']);
    const candidateDirs = [];
    try {
      for (const ent of fs.readdirSync(workspaceRoot, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.') || skipDirs.has(ent.name)) continue;
        const lvl1 = path.join(workspaceRoot, ent.name);
        candidateDirs.push(lvl1);
        try {
          for (const sub of fs.readdirSync(lvl1, { withFileTypes: true })) {
            if (!sub.isDirectory() || sub.name.startsWith('.') || skipDirs.has(sub.name)) continue;
            if (/^(apps|packages|services|backend|frontend|api|web|server|client|src)$/i.test(sub.name) || /^(apps|packages|services|erp)$/i.test(ent.name)) {
              const lvl2 = path.join(lvl1, sub.name);
              candidateDirs.push(lvl2);
              // Support 1 more hop inside <root>/erp/apps/*
              if (/^(apps|packages)$/i.test(sub.name)) {
                try {
                  for (const leaf of fs.readdirSync(lvl2, { withFileTypes: true })) {
                    if (leaf.isDirectory() && !leaf.name.startsWith('.') && !skipDirs.has(leaf.name)) {
                      candidateDirs.push(path.join(lvl2, leaf.name));
                    }
                  }
                } catch (e) {}
              }
            }
          }
        } catch (e) {}
      }
    } catch (e) {}

    for (const dir of candidateDirs.slice(0, 24)) {
      const subSig = detectDirStackSignals(dir);
      for (const fw of subSig.frameworks) fwSet.add(fw);
      for (const lg of subSig.languages) langSet.add(lg);
      for (const d of subSig.dependencies) depSet.add(d);
    }
  }

  info.dependencies = [...depSet];
  const frameworks = [...fwSet];
  const languages = [...langSet];
  if (frameworks.length > 0) info.framework = frameworks[0];

  if (frameworks.length > 0 && languages.length > 0) {
    info.stack = `${frameworks.slice(0, 4).join(' + ')} (${languages.slice(0, 2).join(', ')})`;
  } else if (languages.length > 0) {
    info.stack = languages.slice(0, 3).join(', ');
  } else if (frameworks.length > 0) {
    info.stack = frameworks.slice(0, 4).join(' + ');
  }

  // 6. Check README.md for description fallback
  if (!info.description) {
    const readmePath = path.join(workspaceRoot, 'README.md');
    if (fs.existsSync(readmePath)) {
      try {
        const readme = fs.readFileSync(readmePath, 'utf8');
        const clean = readme.replace(/^#[^\r\n]*/gm, '').replace(/\[!.*?\][^\r\n]*/g, '').trim();
        const firstPara = clean.split(/\r?\n\r?\n/)[0];
        if (firstPara) {
          info.description = firstPara.replace(/\r?\n/g, ' ').slice(0, 160).trim();
        }
      } catch (e) {}
    }
  }

  if (!info.description) {
    info.description = `Proyecto en desarrollo (${info.stack})`;
  }

  return info;
}

function findAssociatedSkill(projectName, workspaceRoot, vaultPath) {
  const normName = (projectName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const pTokens = (projectName || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(t => t.length >= 3 && !['for', 'the', 'app', 'ide', 'with', 'and'].includes(t));

  function matchesSkill(skillName) {
    if (!skillName) return false;
    const clean = skillName.replace(/\.md$/, '').replace(/^\[Proyecto\]\s*/, '');
    const normSkill = clean.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (normSkill.includes(normName) || normName.includes(normSkill)) return true;

    const sTokens = clean.toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 3);
    const common = pTokens.filter(t => sTokens.includes(t));
    if (common.length >= 2 || (pTokens.length === 1 && common.length === 1)) {
      return true;
    }
    return false;
  }

  // 1. Workspace skills
  const effectiveWs = resolveWorkspaceRoot(workspaceRoot || process.cwd());
  if (effectiveWs) {
    const wsSkills = path.join(effectiveWs, '.agents', 'skills');
    if (fs.existsSync(wsSkills)) {
      try {
        const list = fs.readdirSync(wsSkills, { withFileTypes: true });
        for (const s of list) {
          if (s.isDirectory() && matchesSkill(s.name)) {
            return s.name;
          }
        }
      } catch (e) {}
    }
  }

  // 2. Global & Built-in skills
  const { globalSkillsDir, builtinSkillsDir } = getAntigravityPaths();
  for (const sDir of [globalSkillsDir, builtinSkillsDir]) {
    if (sDir && fs.existsSync(sDir)) {
      try {
        const list = fs.readdirSync(sDir, { withFileTypes: true });
        for (const s of list) {
          if (!s.isDirectory()) continue;
          if (matchesSkill(s.name)) {
            return s.name;
          }
        }
      } catch (e) {}
    }
  }

  // 3. Vault skills
  if (vaultPath) {
    const vaultSkillsDir = path.join(vaultPath, '01_Skills');
    if (fs.existsSync(vaultSkillsDir)) {
      try {
        const list = fs.readdirSync(vaultSkillsDir);
        for (const sf of list) {
          if (!sf.endsWith('.md') || sf.startsWith('00')) continue;
          const clean = sf.replace(/\.md$/, '').replace(/^\[Proyecto\]\s*/, '');
          if (matchesSkill(clean)) {
            return clean;
          }
        }
      } catch (e) {}
    }
  }

  return '—';
}

function syncProjectsIndex(vaultPath, options = {}) {
  ensureVaultStructure(vaultPath);
  const lang = resolveLanguage(options);
  const isEn = (lang === 'en');
  const projFolder = path.join(vaultPath, '02_Proyectos');
  const indexFile = path.join(projFolder, isEn ? '00 Projects Index.md' : '00 Indice de Proyectos.md');
  const otherIndexFile = path.join(projFolder, isEn ? '00 Indice de Proyectos.md' : '00 Projects Index.md');
  if (fs.existsSync(otherIndexFile)) {
    try { fs.unlinkSync(otherIndexFile); } catch (e) {}
  }
  const now = new Date().toISOString().split('T')[0];

  const projects = [];

  if (fs.existsSync(projFolder)) {
    const entries = fs.readdirSync(projFolder, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.name.startsWith('00')) continue;
      let fp = null;
      let baseName = ent.name;
      if (ent.isDirectory()) {
        const arch = path.join(projFolder, ent.name, 'ARCHITECTURE.md');
        if (fs.existsSync(arch)) fp = arch;
      } else if (ent.isFile() && ent.name.endsWith('.md')) {
        fp = path.join(projFolder, ent.name);
        baseName = ent.name.replace(/\.md$/, '');
      }
      if (!fp) continue;
      try {
        const content = fs.readFileSync(fp, 'utf8');
        let name = baseName;
        let localPath = '—';
        let stack = '—';
        let summary = '—';
        let skill = '—';

        const nameMatch = content.match(/^project:\s*"([^"\r\n]+)"/m) || content.match(/>\s*-\s*\*\*Nombre\*\*:\s*`([^`]+)`/i) || content.match(/^title:\s*"Proyecto:\s*([^"\r\n]+)"/m);
        if (nameMatch) name = nameMatch[1].trim();

        const pathMatch = content.match(/>\s*-\s*\*\*Ruta local\*\*:\s*`([^`]+)`/i) || content.match(/-\s*\*\*Ruta local\*\*:\s*`([^`]+)`/i);
        if (pathMatch) localPath = pathMatch[1].trim();

        const stackMatch = content.match(/^stack:\s*"([^"\r\n]+)"/m) || content.match(/>\s*-\s*\*\*Stack\*\*:\s*([^\r\n]+)/i) || content.match(/-\s*\*\*Stack\*\*:\s*([^\r\n]+)/i);
        if (stackMatch) stack = stackMatch[1].replace(/[`*]/g, '').trim();

        const sumMatch = content.match(/## Decisiones de Diseño y Estructura[^\r\n]*\r?\n([^\r\n#]+)/i) || content.match(/>\s*-\s*\*\*Resumen\*\*:\s*([^\r\n]+)/i);
        if (sumMatch) summary = sumMatch[1].trim();

        const skillMatch = content.match(/\[\[(antigravity-[a-z0-9_-]+|seo|qr-[a-z0-9_-]+)\]\]/i);
        if (skillMatch) skill = skillMatch[1];
        else skill = findAssociatedSkill(name, localPath, vaultPath);

        if (name === 'Antigravity IDE' && localPath.includes('AppData')) continue;

        projects.push({
          name,
          localPath,
          stack,
          summary: summary.slice(0, 140),
          skill: skill !== '—' ? `[[${skill}]]` : '—',
          file: baseName,
        });
      } catch (e) {}
    }
  }

  projects.sort((a, b) => a.name.localeCompare(b.name));

  let tableRows = '';
  if (projects.length === 0) {
    tableRows = '| *Aún no hay proyectos registrados* | — | — | — | — | — |\n';
  } else {
    for (const p of projects) {
      tableRows += `| **${p.name}** | \`${p.localPath}\` | ${p.stack} | ${p.summary} | ${p.skill} | [[${p.file}]] |\n`;
    }
  }

  const indexContent = isEn
    ? `---
title: "Projects Index — Antigravity"
type: antigravity-index
tags:
  - antigravity/projects
  - antigravity/index
created: ${now}
updated: ${now}
---

# Unified Projects Index — Antigravity

> [!INFO] **Consolidated Projects Registry**
> Unified high-density registry of all workspace projects linked to Antigravity and Obsidian.

| Project | Local Path | Tech Stack | Summary | Associated Skill | Note |
|---|---|---|---|---|---|
${tableRows}
---
*Graph Connections:* [[00 Antigravity Hub]] | [[00 Projects Index]]
`
    : `---
title: "Índice de Proyectos — Antigravity"
type: antigravity-index
tags:
  - antigravity/proyectos
  - antigravity/index
created: ${now}
updated: ${now}
---

# Índice Unificado de Proyectos — Antigravity

> [!INFO] **Registro Consolidado de Proyectos**
> Registro unificado de alta densidad de todos los proyectos de workspace vinculados a Antigravity y Obsidian.

| Proyecto | Ruta Local | Stack Tecnológico | Resumen | Skill Asociada | Ficha |
|---|---|---|---|---|---|
${tableRows}
---
*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[00 Indice de Proyectos]]
`;

  fs.writeFileSync(indexFile, indexContent, 'utf8');

  // Single consolidated Knowledge Item
  try {
    const { knowledgeDir } = getAntigravityPaths();
    if (fs.existsSync(knowledgeDir)) {
      const targetDir = path.join(knowledgeDir, 'proyectos-antigravity');
      const artifactsDir = path.join(targetDir, 'artifacts');
      if (!fs.existsSync(artifactsDir)) fs.mkdirSync(artifactsDir, { recursive: true });
      const meta = {
        title: 'Proyectos Registrados — Antigravity',
        summary: 'Registro consolidado de proyectos vinculados en Antigravity con ruta, stack tecnológico y skills asociadas.',
        source: 'obsidian-vault',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        references: [],
      };
      fs.writeFileSync(path.join(targetDir, 'metadata.json'), JSON.stringify(meta, null, 2), 'utf8');
      fs.writeFileSync(path.join(artifactsDir, '00 Indice de Proyectos.md'), indexContent, 'utf8');
    }
  } catch (e) {}

  return { indexPath: indexFile, count: projects.length, projects };
}

const REPO_MAP_SKIP_DIRS = new Set([
  'node_modules', '.git', '.agents', '.agent', 'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', 'vendor', '__pycache__', '.venv', 'venv', '.vscode', '.idea',
  'target', 'bin', 'obj', 'tmp', 'temp', 'logs', 'data', 'backups', '99_Archivo',
]);
const REPO_MAP_CODE_EXT_RE = /\.(?:js|mjs|cjs|ts|tsx|jsx|py|rs|go|php|rb|java|kt|cs|vue|svelte|sql|sh|ps1|css|scss)$/i;
const REPO_MAP_ENTRY_RE = /^(?:main|index|app|server|extension|cli|mcp-server|manage|wsgi|asgi)\.(?:ts|tsx|js|mjs|py|rs|go|php)$/i;

function buildRepoMapFast(workspaceRoot) {
  const result = { modules: [], entrypoints: [], commands: [], markdownLines: [] };
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return result;

  const dirCounts = new Map();
  const entrypoints = [];
  const commands = [];
  const seenCmds = new Set();
  const addCmd = (label, cmd) => {
    const key = `${label}:${cmd}`;
    if (seenCmds.has(key) || commands.length >= 6) return;
    seenCmds.add(key);
    commands.push({ label, cmd });
  };

  const inspectPkgScripts = (pkgDir, relPrefix) => {
    const pkgPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgPath)) return;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg && pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      const runPrefix = relPrefix ? `(en ${relPrefix}) ` : '';
      for (const k of ['test', 'build', 'dev', 'start', 'doctor', 'deploy']) {
        if (typeof scripts[k] === 'string' && scripts[k].trim()) {
          const cmd = k === 'test' ? 'npm test' : `npm run ${k}`;
          addCmd(k, `${runPrefix}${cmd}`);
        }
      }
    } catch (e) {}
  };

  inspectPkgScripts(workspaceRoot, '');

  const walk = (dir, relDir, depth) => {
    if (depth > 3) return;
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      return;
    }
    let codeFilesHere = 0;
    for (const ent of ents) {
      if (ent.name.startsWith('.') && ent.name !== '.env.example') continue;
      const full = path.join(dir, ent.name);
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (REPO_MAP_SKIP_DIRS.has(ent.name)) continue;
        if (depth <= 1) inspectPkgScripts(full, rel);
        walk(full, rel, depth + 1);
      } else if (ent.isFile()) {
        if (REPO_MAP_CODE_EXT_RE.test(ent.name)) {
          codeFilesHere++;
          if (REPO_MAP_ENTRY_RE.test(ent.name) && entrypoints.length < 6 && !/\.spec\.|\.test\./i.test(ent.name)) {
            entrypoints.push(rel);
          }
          if (/^deploy[-_.].*\.(?:py|mjs|js|sh|ps1)$/i.test(ent.name)) {
            const runner = ent.name.endsWith('.py') ? 'python' : (ent.name.endsWith('.sh') ? 'bash' : 'node');
            addCmd('deploy', `${runner} ${rel}`);
          }
        }
      }
    }
    if (relDir && codeFilesHere > 0) {
      const bucket = relDir.split('/').slice(0, 3).join('/');
      dirCounts.set(bucket, (dirCounts.get(bucket) || 0) + codeFilesHere);
    }
  };

  walk(workspaceRoot, '', 0);

  result.modules = [...dirCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([dir, count]) => ({ dir, count }));
  result.entrypoints = entrypoints.slice(0, 6);
  result.commands = commands.slice(0, 5);

  if (result.modules.length > 0) {
    result.markdownLines.push(`- **Módulos**: ${result.modules.map((m) => `\`${m.dir}\` (${m.count}f)`).join(', ')}`);
  }
  if (result.entrypoints.length > 0) {
    result.markdownLines.push(`- **Entrypoints**: ${result.entrypoints.map((e) => `\`${e}\``).join(', ')}`);
  }
  if (result.commands.length > 0) {
    result.markdownLines.push(`- **Comandos**: ${result.commands.map((c) => `${c.label}: \`${c.cmd}\``).join(' | ')}`);
  }

  return result;
}

function syncProject(vaultPath, workspaceRoot, options = {}) {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return null;

  ensureVaultStructure(vaultPath);
  const detected = detectWorkspaceStack(workspaceRoot);
  const projectName = detected.name || path.basename(workspaceRoot);
  const safeProj = sanitizeFilename(projectName);
  const hermesProjFolder = path.join(vaultPath, '02_Proyectos', safeProj);
  if (!fs.existsSync(hermesProjFolder)) fs.mkdirSync(hermesProjFolder, { recursive: true });

  const archFile = path.join(hermesProjFolder, 'ARCHITECTURE.md');
  const workFile = path.join(hermesProjFolder, 'WORKFLOW.md');
  const now = new Date().toISOString().split('T')[0];
  const associatedSkill = findAssociatedSkill(projectName, workspaceRoot, vaultPath);
  const repoMap = buildRepoMapFast(workspaceRoot);

  let existingAliasesLine = '';
  let existingRules = '';
  let existingAntiPatterns = '';
  let existingHotspots = '';
  let existingSkillsSection = '';
  if (fs.existsSync(archFile)) {
    try {
      const ex = fs.readFileSync(archFile, 'utf8');
      const alM = ex.match(/^(aliases:\s*[^\r\n]+)$/m);
      if (alM) existingAliasesLine = `${alM[1].trim()}\n`;
      const rM = ex.match(/##\s*(?:Reglas y Condiciones Obligatorias(?: del Proyecto)?)[^\r\n]*\r?\n([\s\S]*?)(?:\r?\n---|\r?\n##\s|$)/i);
      if (rM && rM[1].trim() && !rM[1].includes('<!--')) existingRules = rM[1].trim();
      const apM = ex.match(/##\s*(?:Anti-Patrones y Trampas Prohibidas(?: del Proyecto)?)[^\r\n]*\r?\n([\s\S]*?)(?:\r?\n---|\r?\n##\s|$)/i);
      if (apM && apM[1].trim() && !apM[1].includes('<!--')) existingAntiPatterns = apM[1].trim();
      const hsM = ex.match(/##\s*Hotspots Activos[^\r\n]*\r?\n([\s\S]*?)(?:\r?\n---|\r?\n##\s|$)/i);
      if (hsM && hsM[1].trim() && !hsM[1].includes('<!--')) existingHotspots = hsM[1].trim();
      const skM = ex.match(/##\s*Skills del Proyecto[^\r\n]*\r?\n([\s\S]*?)(?:\r?\n---|\r?\n##\s|$)/i);
      if (skM && skM[1].trim()) existingSkillsSection = skM[1].trim();
    } catch (e) {}
  }

  const skillLink = associatedSkill !== '—' ? `[[${associatedSkill}]]` : '—';
  const repoMapBlock = repoMap.markdownLines.length > 0
    ? `\n## Mapa del Código\n${repoMap.markdownLines.join('\n')}\n`
    : '';
  const hotspotsBlock = existingHotspots
    ? `\n## Hotspots Activos\n${existingHotspots}\n`
    : '';
  const skillsBlock = existingSkillsSection
    ? `\n## Skills del Proyecto\n${existingSkillsSection}\n`
    : '';

  const archContent = `---
${existingAliasesLine}project: "${projectName}"
type: hermes-architecture
updated: ${now}
stack: "${detected.stack}"
---

# Arquitectura — ${projectName}

## Stack Tecnológico y Entorno
- **Ruta local**: \`${workspaceRoot}\`
- **Stack**: ${detected.stack}
- **Framework / Core**: \`${detected.framework || detected.stack}\`
- **Versión**: \`${detected.version}\`
- **Dependencias clave**: ${detected.dependencies.slice(0, 15).map(d => '`' + d + '`').join(', ') || 'Ninguna'}
- **Skill Asociada**: ${skillLink}
${repoMapBlock}${hotspotsBlock}
## Decisiones de Diseño y Estructura
${detected.description || `Proyecto en desarrollo (${detected.stack})`}

## Reglas y Condiciones Obligatorias del Proyecto
${existingRules || '<!-- Reglas operativas y condiciones obligatorias para este proyecto (commits, empaquetado, workflows, etc.) -->'}

## Anti-Patrones y Trampas Prohibidas del Proyecto
${existingAntiPatterns || '<!-- Trampas técnicas, errores a evitar y prácticas prohibidas en este repositorio -->'}
${skillsBlock}`;

  fs.writeFileSync(archFile, archContent, 'utf8');

  if (!fs.existsSync(workFile)) {
    const workContent = `# Workflow — ${projectName}

## Comandos Operativos Frecuentes
- Compilar: \`npm run build\`
- Probar: \`npm test\`
`;
    fs.writeFileSync(workFile, workContent, 'utf8');
  }

  syncProjectRulesToWorkspace(vaultPath, workspaceRoot, projectName);

  return {
    projectName,
    path: archFile,
    stack: detected.stack,
    summary: detected.description,
    skill: associatedSkill,
  };
}

function syncProjectRulesToWorkspace(vaultPath, workspaceRoot, projectName) {
  if (!vaultPath || !fs.existsSync(vaultPath)) return null;
  const effectiveWs = resolveWorkspaceRoot(workspaceRoot || process.cwd());
  if (!effectiveWs || !fs.existsSync(effectiveWs)) return null;

  const projFolder = path.join(vaultPath, '02_Proyectos');
  if (!fs.existsSync(projFolder)) return null;

  let pName = projectName;
  let projFile = null;

  if (pName) {
    const archCandidate = path.join(projFolder, sanitizeFilename(pName), 'ARCHITECTURE.md');
    if (fs.existsSync(archCandidate)) projFile = archCandidate;
    const directFile = path.join(projFolder, `${sanitizeFilename(pName)}.md`);
    if (!projFile && fs.existsSync(directFile)) projFile = directFile;
  }

  if (!projFile) {
    for (const ent of fs.readdirSync(projFolder, { withFileTypes: true })) {
      let cand = null;
      if (ent.isDirectory() && !ent.name.startsWith('.')) {
        const arch = path.join(projFolder, ent.name, 'ARCHITECTURE.md');
        if (fs.existsSync(arch)) cand = arch;
      } else if (ent.isFile() && ent.name.endsWith('.md') && !ent.name.startsWith('00')) {
        cand = path.join(projFolder, ent.name);
      }
      if (cand) {
        try {
          const txt = fs.readFileSync(cand, 'utf8');
          const m = txt.match(/>\s*-\s*\*\*Ruta local\*\*:\s*`([^`]+)`/i) || txt.match(/-\s*\*\*Ruta local\*\*:\s*`([^`]+)`/i);
          if (m && path.resolve(m[1]).toLowerCase() === path.resolve(effectiveWs).toLowerCase()) {
            projFile = cand;
            pName = ent.name.replace(/\.md$/, '');
            break;
          }
        } catch (e) {}
      }
    }
  }

  if (!projFile || !fs.existsSync(projFile)) return null;

  const txt = fs.readFileSync(projFile, 'utf8');
  const rulesMatch = txt.match(/##\s*(?:Reglas y Condiciones Obligatorias(?: del Proyecto)?|Project Rules & Constraints)[^\r\n]*\r?\n([\s\S]*?)(?:---|\n##|$)/i);
  const apMatch = txt.match(/##\s*(?:Anti-Patrones y Trampas Prohibidas(?: del Proyecto)?|Anti-Patterns & Forbidden Traps)[^\r\n]*\r?\n([\s\S]*?)(?:---|\n##|$)/i);

  const rawRules = rulesMatch ? rulesMatch[1].trim() : '';
  const cleanRules = dedupeRuleBlock(rawRules.replace(/<!--[\s\S]*?-->/g, '').trim());

  let cleanAntiPatterns = '';
  if (apMatch && apMatch[1].trim()) {
    cleanAntiPatterns = dedupeRuleBlock(apMatch[1].replace(/<!--[\s\S]*?-->/g, '').trim());
  }

  if (!cleanRules && !cleanAntiPatterns) return null;

  const agentsRulesDir = path.join(effectiveWs, '.agents', 'rules');
  if (!fs.existsSync(agentsRulesDir)) {
    fs.mkdirSync(agentsRulesDir, { recursive: true });
  }

  const resolvedName = pName || path.basename(effectiveWs);
  const ruleFilePath = path.join(agentsRulesDir, 'project-rules.md');
  const ruleContent = [
    '---',
    'trigger: always_on',
    `description: Reglas Obligatorias y Anti-Patrones — ${resolvedName}`,
    '---',
    '',
    `# Reglas Obligatorias del Proyecto (${resolvedName})`,
    '',
    cleanRules ? `## Condiciones y Flujo de Trabajo\n${cleanRules}\n` : '',
    cleanAntiPatterns ? `## Anti-Patrones y Trampas Prohibidas\n${cleanAntiPatterns}\n` : '',
  ].filter(Boolean).join('\n');

  writeFileIfChanged(ruleFilePath, ruleContent);
  const totalCount = (cleanRules + '\n' + cleanAntiPatterns).split('\n').filter(l => l.trim().startsWith('-')).length;
  return { ruleFilePath, rulesCount: totalCount, project: resolvedName };
}

function getProjectsRegistry(vaultPath) {
  const projFolder = path.join(vaultPath, '02_Proyectos');
  const list = [];
  if (!fs.existsSync(projFolder)) return list;

  const files = fs.readdirSync(projFolder);
  for (const f of files) {
    if (!f.endsWith('.md') || f.startsWith('00')) continue;
    const fp = path.join(projFolder, f);
    try {
      const content = fs.readFileSync(fp, 'utf8');
      const baseName = f.replace(/\.md$/, '');
      let name = baseName;
      let localPath = '';
      let stack = '';
      let summary = '';
      let skill = '';

      const nameMatch = content.match(/>\s*-\s*\*\*Nombre\*\*:\s*`([^`]+)`/i);
      if (nameMatch) name = nameMatch[1].trim();

      const pathMatch = content.match(/>\s*-\s*\*\*Ruta local\*\*:\s*`([^`]+)`/i);
      if (pathMatch) localPath = pathMatch[1].trim();

      const stackMatch = content.match(/>\s*-\s*\*\*Stack\*\*:\s*([^\r\n]+)/i);
      if (stackMatch) stack = stackMatch[1].trim();

      const sumMatch = content.match(/>\s*-\s*\*\*Resumen\*\*:\s*([^\r\n]+)/i);
      if (sumMatch) summary = sumMatch[1].trim();

      const skillMatch = content.match(/>\s*-\s*\*\*Skill Asociada\*\*:\s*\[\[?([^\]\r\n]+)\]\]?/i);
      if (skillMatch) skill = skillMatch[1].replace(/^\[\[|\]\]$/g, '').trim();

      list.push({
        name,
        localPath,
        stack,
        summary,
        skill: skill || '—',
        note: baseName,
        relPath: `Antigravity/Proyectos/${f}`,
      });
    } catch (e) {}
  }
  return list;
}

function isProjectRegistered(vaultPath, workspaceRoot) {
  if (!workspaceRoot) return { registered: false, project: null };
  const projects = getProjectsRegistry(vaultPath);
  const normTarget = path.resolve(workspaceRoot).toLowerCase().replace(/\\/g, '/');
  const targetBase = path.basename(workspaceRoot).toLowerCase();

  for (const p of projects) {
    if (p.localPath && p.localPath !== '—') {
      const normProj = path.resolve(p.localPath).toLowerCase().replace(/\\/g, '/');
      if (normProj === normTarget) {
        return { registered: true, project: p };
      }
    }
    if (p.name.toLowerCase() === targetBase) {
      return { registered: true, project: p };
    }
  }

  return { registered: false, project: null };
}

// -------------------------------------------------------------
// Generate Main Antigravity Hub (The Central Brain MOC)
// -------------------------------------------------------------

function generateHub(vaultPath, workspaceRoot, options = {}) {
  ensureVaultStructure(vaultPath);
  const hubFile = path.join(vaultPath, '00 Antigravity Hub.md');
  const now = new Date().toISOString().split('T')[0];
  const projectName = workspaceRoot ? path.basename(workspaceRoot) : null;
  const userName = resolveUserName(vaultPath, options.userName);
  const { aiName, userCallsign } = resolvePersonality(vaultPath, options);
  const lang = resolveLanguage(options);
  const isEn = (lang === 'en');

  const content = isEn
    ? `---
title: "Antigravity Hub — AI Second Brain"
type: antigravity-hub
tags:
  - antigravity/hub
  - antigravity/second-brain
updated: ${now}
---

# Antigravity Hub — AI Second Brain

Welcome to the interconnected memory, skills, and knowledge core between **Antigravity** and **Obsidian**.
All nodes in this vault are bidirectionally linked to light up your **Graph View**.

\`\`\`
       ┌──────────────────────────────────────────────┐
       │              00 Antigravity Hub              │
       └──────────────────────┬───────────────────────┘
          ┌───────────┬───────┴───────┬───────────┐
          ▼           ▼               ▼           ▼
        Soul       Skills          Memory     Sessions & Projects
\`\`\`

---

## Soul, Personality & Profile (Hermes Core)
Agent identity and working style of ${userName}:
- [[00 Soul de Antigravity]] — Decisive archetype, non-negotiable principles, and autonomy
- [[00 AI Personality]] — Agent name (${aiName}), callsign for you (${userCallsign}), and behavioral tone
- [[00 Perfil de Usuario]] — Preferences, technical habits, and accumulated learnings

---

## Available Skills
Access the complete catalog of capabilities and workflows mastered by the assistant:
- [[00 Indice de Skills]]

---

## Memory & Knowledge Base (Knowledge Items)
Lessons learned, architectures, debugging fixes, models, and permanent documentation:
- [[00 Indice de Memoria]]

---

## Work Continuity & Sessions
Chronological history of checkpoints, architecture decisions, and milestones across sessions:
- [[00 Indice de Sesiones]]

---

## Linked Projects & Blueprints
Consolidated index of project architectures, antipatterns, and backlogs:
- [[00 Indice de Proyectos]]
${projectName ? `- Current Active Project: [[${projectName}]]` : '- *Open a project in Antigravity to automatically register its blueprint.*'}

---

> [!TIP] **How does autonomous sync work?**
> - Every time Antigravity solves a problem or generates knowledge, it is automatically stored in \`Antigravity/Memoria/\`.
> - Work sessions and milestones are recorded in \`Antigravity/Sesiones/\`.
> - Global skills from \`~/.gemini/config/skills/\` are synchronized in real-time into \`Antigravity/Skills/\`.
> - You can create or edit skills right here in Markdown and Antigravity will assimilate them.
`
    : `---
title: "Antigravity Hub — Segundo Cerebro IA"
type: antigravity-hub
tags:
  - antigravity/hub
  - antigravity/segundo-cerebro
updated: ${now}
---

# Antigravity Hub — Segundo Cerebro de IA

Bienvenido al núcleo de memoria, skills y conocimiento interconectado entre **Antigravity** y **Obsidian**.
Todos los nodos de esta bóveda están enlazados bidireccionalmente para iluminar tu **Vista Gráfica (Graph View)**.

\`\`\`
       ┌──────────────────────────────────────────────┐
       │              00 Antigravity Hub              │
       └──────────────────────┬───────────────────────┘
          ┌───────────┬───────┴───────┬───────────┐
          ▼           ▼               ▼           ▼
        Alma       Skills          Memoria    Sesiones & Proyectos
\`\`\`

---

## Alma, Personalidad & Perfil (Hermes Core)
Identidad del agente y estilo de trabajo de ${userName}:
- [[00 Soul de Antigravity]] — Arquetipo resolutivo, principios inquebrantables y autonomía
- [[00 Personalidad de la IA]] — Nombre del agente (${aiName}), trato hacia ti (${userCallsign}) y rasgos de comportamiento
- [[00 Perfil de Usuario]] — Preferencias, hábitos técnicos y aprendizajes acumulados

---

## Skills Disponibles
Accede al catálogo completo de capacidades y flujos que domina el asistente:
- [[00 Indice de Skills]]

---

## Memoria y Base de Conocimiento (Knowledge Items)
Lecciones aprendidas, arquitecturas, trucos, modelos y documentación permanente:
- [[00 Indice de Memoria]]

---

## Continuidad de Trabajo & Sesiones
Historial cronológico de checkpoints, decisiones arquitectónicas e hitos de sesión:
- [[00 Indice de Sesiones]]

---

## Proyectos Vinculados & Blueprints
Índice consolidado de arquitectura de proyectos, anti-patrones y backlog:
- [[00 Indice de Proyectos]]
${projectName ? `- Proyecto Activo Actual: [[${projectName}]]` : '- *Abre un proyecto en Antigravity para registrar su blueprint automáticamente.*'}

---

> [!TIP] **¿Cómo funciona la sincronización automática?**
> - Cada vez que Antigravity resuelve un problema o genera conocimiento, se guarda automáticamente en \`Antigravity/Memoria/\`.
> - Las sesiones e hitos de trabajo se registran en \`Antigravity/Sesiones/\`.
> - Las skills globales de \`~/.gemini/config/skills/\` se mantienen sincronizadas en tiempo real en \`Antigravity/Skills/\`.
> - Puedes crear o editar skills aquí mismo con formato markdown y Antigravity las asimilará.
`;

  fs.writeFileSync(hubFile, content, 'utf8');
  return hubFile;
}

// -------------------------------------------------------------
// Vault Statistics
// -------------------------------------------------------------

function getVaultStats(vaultPath) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return { memories: 0, skills: 0, projects: 0, sessions: 0, hubExists: false, soulActive: false, personalityActive: false, personalityConfigured: false, aiName: 'Hermes', userCallsign: '' };
  }

  const countMd = (dir) => {
    if (!fs.existsSync(dir)) return 0;
    return fs.readdirSync(dir).filter(f => f.endsWith('.md') && !f.startsWith('00')).length;
  };

  const countProjects = (dir) => {
    if (!fs.existsSync(dir)) return 0;
    return fs.readdirSync(dir, { withFileTypes: true }).filter(ent => {
      if (ent.isDirectory() && !ent.name.startsWith('.')) return true;
      if (ent.isFile() && ent.name.endsWith('.md') && !ent.name.startsWith('00')) return true;
      return false;
    }).length;
  };

  const personalityInfo = resolvePersonality(vaultPath);
  const memDir = path.join(vaultPath, '00_Agente', 'Memorias');
  const memoriesCount = countMd(memDir);
  const skillsCount = countMd(path.join(vaultPath, '01_Skills'));
  const projectsCount = countProjects(path.join(vaultPath, '02_Proyectos'));
  const sessionsCount = countMd(path.join(vaultPath, '03_Sesiones'));
  const toolsCount = countMd(path.join(vaultPath, '04_Herramientas'));

  const hubExists = fs.existsSync(path.join(vaultPath, '00 Antigravity Hub.md')) ||
                    fs.existsSync(path.join(vaultPath, '00_Agente', '00 Antigravity Hub.md'));
  const soulActive = fs.existsSync(path.join(vaultPath, '00_Agente', 'SOUL.md'));
  const personalityActive = personalityInfo.configured;

  return {
    memories: memoriesCount,
    skills: skillsCount,
    projects: projectsCount,
    sessions: sessionsCount,
    tools: toolsCount,
    hubExists,
    soulActive,
    personalityActive,
    personalityConfigured: personalityInfo.configured,
    aiName: personalityInfo.aiName,
    userCallsign: personalityInfo.userCallsign,
    personality: personalityInfo.personality,
  };
}

// -------------------------------------------------------------
// Sync All
// -------------------------------------------------------------


// -------------------------------------------------------------
// Vault to Antigravity Knowledge Items Sync (Bidirectional)
// -------------------------------------------------------------

function syncVaultToKnowledge(vaultPath) {
  return kiBridge.syncVaultToKnowledge(vaultPath, {
    getAntigravityPaths,
    syncProjectsIndex,
    writeFileIfChanged,
  });
}

// -------------------------------------------------------------
// Context Manifest Cache & Ultra-Low-Context Triage / Peek
// -------------------------------------------------------------

function buildContextManifest(vaultPath) {
  ensureVaultStructure(vaultPath);
  const memDir = path.join(vaultPath, '00_Agente', 'Memorias');
  const skiDir = path.join(vaultPath, '01_Skills');
  const proDir = path.join(vaultPath, '02_Proyectos');

  const memories = [];
  if (fs.existsSync(memDir)) {
    for (const f of fs.readdirSync(memDir)) {
      if (!f.endsWith('.md') || f.startsWith('00')) continue;
      const fp = path.join(memDir, f);
      try {
        const txt = fs.readFileSync(fp, 'utf8');
        const titleMatch = txt.match(/^title:\s*"([^"\r\n]+)"/m) || txt.match(/^#+\s*(.+)$/m);
        const title = titleMatch ? titleMatch[1].trim() : f.replace(/\.md$/, '');

        const catMatch = txt.match(/^category:\s*"?([^"\r\n]+)"?/m);
        const category = catMatch ? catMatch[1].trim() : 'general';

        const sumMatch = txt.match(/>\s*\[!(?:NOTE|ABSTRACT|INFO)\][^\r\n]*\r?\n>\s*([^\r\n]+)/i);
        let summary = sumMatch ? sumMatch[1].trim() : '';
        if (!summary) {
          summary = txt.replace(/---[\s\S]*?---/, '').replace(/#+[^\r\n]+/g, '').replace(/\r?\n/g, ' ').trim().slice(0, 140);
        }

        const tagsMatch = txt.match(/^tags:\s*\r?\n((?:\s*-\s*[^\r\n]+\r?\n)+)/m);
        const tags = [];
        if (tagsMatch) {
          const lines = tagsMatch[1].split('\n');
          for (const l of lines) {
            const tm = l.match(/-\s*([^\r\n]+)/);
            if (tm) tags.push(tm[1].trim().toLowerCase());
          }
        }

        const stat = fs.statSync(fp);
        const bodyClean = txt
          .replace(/^---[\s\S]*?---\r?\n/, '')
          .replace(/---[\s\S]*?\*Conexiones.*\*[\s\S]*$/, '')
          .replace(/```[a-zA-Z]*\n?/g, ' ')
          .replace(/[#*`_>~|]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

        const projMatch = txt.match(/^project:\s*"?([^"\r\n]+)"?/m) || txt.match(/###\s*Proyecto:\s*\[\[([^\]]+)\]\]/i);
        const memProject = projMatch ? projMatch[1].trim() : '';

        const takeMatch = txt.match(/^takeaway:\s*"?([^"\r\n]+)"?/m);
        const takeaway = takeMatch ? takeMatch[1].trim().slice(0, 160) : undefined;

        const links = vaultHygiene.extractWikilinks(txt);
        const referencedPaths = vaultHygiene.extractReferencedPaths(txt).slice(0, 8);

        memories.push({
          title,
          category,
          project: memProject || undefined,
          takeaway,
          summary: summary.slice(0, 180),
          tags,
          links,
          referencedPaths: referencedPaths.length > 0 ? referencedPaths : undefined,
          bodyExcerpt: bodyClean.slice(0, 1200),
          relPath: `00_Agente/Memorias/${f}`,
          updated: stat.mtime.toISOString().split('T')[0],
        });
      } catch (e) {}
    }
  }

  const extractSkillExcerpt = (rawTxt, maxLen = 900) => {
    const withoutFm = String(rawTxt || '')
      .replace(/^---[\s\S]*?---\r?\n?/, '')
      .replace(/---[\s\S]*?\*(?:Conexiones|Graph)[\s\S]*$/i, '')
      .replace(/^>\s*\[!INFO\][^\r\n]*(?:\r?\n>[^\r\n]*)*/gim, '');
    const clean = (s) => String(s || '')
      .replace(/```[a-zA-Z]*\n?/g, ' ')
      .replace(/[#*`_>~|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const credMatch = withoutFm.match(/(^##+\s*[^\r\n]*(?:credencial|acceso|ssh|servidor|conexi[oó]n|entorno|auth|backoffice)[^\r\n]*\r?\n[\s\S]*?)(?=\r?\n##\s|\r?\n---|$)/im);
    const intro = clean(withoutFm).slice(0, 420);
    if (credMatch) {
      const credClean = clean(credMatch[1]).slice(0, 520);
      if (credClean && !intro.toLowerCase().includes(credClean.slice(0, 40).toLowerCase())) {
        return `${credClean} ${intro}`.trim().slice(0, maxLen);
      }
    }
    return clean(withoutFm).slice(0, maxLen);
  };

  const skills = [];
  const skillIndexByName = new Map();
  if (fs.existsSync(skiDir)) {
    for (const f of fs.readdirSync(skiDir)) {
      if (!f.endsWith('.md') || f.startsWith('00')) continue;
      const fp = path.join(skiDir, f);
      try {
        const txt = fs.readFileSync(fp, 'utf8');
        const stat = fs.statSync(fp);
        const nameMatch = txt.match(/^title:\s*"Skill:\s*([^"\r\n]+)"/m) || txt.match(/^#+\s*Skill:\s*\[\[([^\]]+)\]\]/m) || txt.match(/^skill:\s*([^\r\n]+)/m);
        const name = nameMatch ? nameMatch[1].trim() : f.replace(/\.md$/, '').replace(/^\[Proyecto\]\s*/, '');

        const scopeMatch = txt.match(/^scope:\s*(\w+)/m);
        const scope = scopeMatch ? scopeMatch[1].trim() : 'global';

        const projMatch = txt.match(/^project:\s*["']?([^"'\r\n]+)["']?/m) || txt.match(/>\s*-\s*\*\*Proyecto\*\*:\s*`?([^`\r\n]+)`?/i);
        const skillProject = projMatch ? projMatch[1].trim() : '';

        const descMatch = txt.match(/>\s*-\s*\*\*Descripción\*\*:\s*([^\r\n]+)/i);
        let description = descMatch ? descMatch[1].trim() : '';
        if (!description || /^[>|][+-]?$/.test(description) || /^sin descripci[oó]n$/i.test(description)) {
          description = extractSkillExcerpt(txt, 180);
        }

        const entry = {
          name,
          scope,
          project: skillProject || undefined,
          description: description.slice(0, 180),
          bodyExcerpt: extractSkillExcerpt(txt, 900),
          relPath: `01_Skills/${f}`,
          updated: stat.mtime.toISOString().split('T')[0],
        };
        skillIndexByName.set(name.toLowerCase(), skills.length);
        skills.push(entry);
      } catch (e) {}
    }
  }

  const projects = [];
  const blueprints = [];
  if (fs.existsSync(proDir)) {
    for (const ent of fs.readdirSync(proDir, { withFileTypes: true })) {
      if (ent.name.startsWith('00') || ent.name.startsWith('.')) continue;
      if (ent.isDirectory()) {
        const pName = ent.name;
        projects.push(pName);
        for (const docName of ['ARCHITECTURE.md', 'WORKFLOW.md']) {
          const docPath = path.join(proDir, pName, docName);
          if (!fs.existsSync(docPath)) continue;
          try {
            const txt = fs.readFileSync(docPath, 'utf8');
            const clean = txt.replace(/^---[\s\S]*?---\r?\n/, '').replace(/[#*`_>~|]/g, ' ').replace(/\s+/g, ' ').trim();
            blueprints.push({
              title: `${pName}/${docName.replace(/\.md$/, '')}`,
              category: 'blueprint',
              project: pName,
              summary: clean.slice(0, 180),
              tags: [pName.toLowerCase(), docName.replace(/\.md$/, '').toLowerCase()],
              bodyExcerpt: clean.slice(0, 1200),
              relPath: `02_Proyectos/${pName}/${docName}`,
            });
          } catch (e) {}
        }
        const projSkillsDir = path.join(proDir, pName, 'Skills');
        if (fs.existsSync(projSkillsDir)) {
          try {
            for (const sf of fs.readdirSync(projSkillsDir)) {
              if (!sf.endsWith('.md')) continue;
              const sFullPath = path.join(projSkillsDir, sf);
              const sName = sf.replace(/\.md$/, '');
              const existingIdx = skillIndexByName.get(sName.toLowerCase());
              if (existingIdx !== undefined) {
                if (!skills[existingIdx].project) skills[existingIdx].project = pName;
                continue;
              }
              const sTxt = fs.readFileSync(sFullPath, 'utf8');
              const sStat = fs.statSync(sFullPath);
              const descMatch = sTxt.match(/>\s*-\s*\*\*Descripción\*\*:\s*([^\r\n]+)/i);
              let sDesc = descMatch ? descMatch[1].trim() : '';
              if (!sDesc || /^[>|][+-]?$/.test(sDesc) || /^sin descripci[oó]n$/i.test(sDesc)) {
                sDesc = extractSkillExcerpt(sTxt, 180);
              }
              skillIndexByName.set(sName.toLowerCase(), skills.length);
              skills.push({
                name: sName,
                scope: 'project',
                project: pName,
                description: sDesc.slice(0, 180),
                bodyExcerpt: extractSkillExcerpt(sTxt, 900),
                relPath: `02_Proyectos/${pName}/Skills/${sf}`,
                updated: sStat.mtime.toISOString().split('T')[0],
              });
            }
          } catch (e) {}
        }
      } else if (ent.isFile() && ent.name.endsWith('.md')) {
        const pName = ent.name.replace(/\.md$/, '');
        if (!projects.includes(pName)) projects.push(pName);
      }
    }
  }

  const sesDir = path.join(vaultPath, '03_Sesiones');
  const sessions = [];
  if (fs.existsSync(sesDir)) {
    for (const f of fs.readdirSync(sesDir)) {
      if (!f.endsWith('.md') || f.startsWith('00')) continue;
      sessions.push(f.replace(/\.md$/, ''));
    }
  }

  const manifest = {
    updatedAt: new Date().toISOString(),
    vaultName: path.basename(vaultPath),
    stats: { memories: memories.length, skills: skills.length, projects: projects.length, sessions: sessions.length },
    skills,
    memories,
    blueprints,
    projects,
    sessions,
  };

  try {
    const manifestFile = path.join(vaultPath, 'context-manifest.json');
    fs.writeFileSync(manifestFile, JSON.stringify(manifest), 'utf8');
  } catch (e) {}

  return manifest;
}

function getContextManifest(vaultPath, forceRebuild = false) {
  const manifestFile = path.join(vaultPath, 'context-manifest.json');
  if (!forceRebuild && fs.existsSync(manifestFile)) {
    try {
      const mStat = fs.statSync(manifestFile);
      const data = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      const diffMs = Date.now() - new Date(data.updatedAt || 0).getTime();
      if (diffMs < 7200000) {
        // Fast freshness check (<2ms): rebuild immediately if any memory or skill note changed after manifest
        const memDir = path.join(vaultPath, '00_Agente', 'Memorias');
        const skiDir = path.join(vaultPath, '01_Skills');
        let stale = false;
        if (fs.existsSync(memDir)) {
          const diskFiles = fs.readdirSync(memDir).filter((f) => f.endsWith('.md') && !f.startsWith('00'));
          if (diskFiles.length !== (Array.isArray(data.memories) ? data.memories.length : 0)) {
            stale = true;
          } else {
            for (const f of diskFiles) {
              if (fs.statSync(path.join(memDir, f)).mtimeMs > mStat.mtimeMs + 500) {
                stale = true;
                break;
              }
            }
          }
        }
        if (!stale && fs.existsSync(skiDir)) {
          const diskSkills = fs.readdirSync(skiDir).filter((f) => f.endsWith('.md') && !f.startsWith('00'));
          const indexedRootSkills = (Array.isArray(data.skills) ? data.skills : []).filter((s) => String(s.relPath || '').startsWith('01_Skills/'));
          if (diskSkills.length !== indexedRootSkills.length || (indexedRootSkills.length > 0 && indexedRootSkills.some((s) => s.bodyExcerpt === undefined))) {
            stale = true;
          } else {
            for (const f of diskSkills) {
              if (fs.statSync(path.join(skiDir, f)).mtimeMs > mStat.mtimeMs + 500) {
                stale = true;
                break;
              }
            }
          }
        }
        if (!stale) return data;
      }
    } catch (e) {}
  }
  return buildContextManifest(vaultPath);
}

function stemToken(word) {
  let w = (word || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  if (w.length <= 3) return w;

  const esSuffixes = [
    'amientos', 'amiento', 'imientos', 'imiento',
    'aciones', 'acion', 'iciones', 'icion',
    'idades', 'idad', 'mente',
    'ancias', 'ancia', 'encias', 'encia',
    'adoras', 'adores', 'adora', 'ador',
    'abamos', 'abais', 'arian', 'arias', 'aria',
    'eremos', 'iremos', 'eron',
    'iendo', 'ando', 'ieron',
    'ables', 'ibles', 'able', 'ible',
    'istas', 'ista', 'ismos', 'ismo',
    'aban', 'abas', 'aron',
    'ados', 'adas', 'ado', 'ada',
    'idos', 'idas', 'ido', 'ida',
    'es', 's'
  ];

  for (const suf of esSuffixes) {
    if (w.length - suf.length >= 3 && w.endsWith(suf)) {
      return w.slice(0, -suf.length);
    }
  }

  const enSuffixes = [
    'ational', 'tional', 'ization', 'ation',
    'fulness', 'ousness', 'iveness',
    'encies', 'ency', 'ances', 'ance',
    'ously', 'fully', 'ively',
    'izing', 'ising', 'izer',
    'ating', 'ator',
    'ments', 'ment',
    'able', 'ible',
    'ness', 'ship',
    'ies', 'ied',
    'ing', 'ed',
    'es', 's'
  ];

  for (const suf of enSuffixes) {
    if (w.length - suf.length >= 3 && w.endsWith(suf)) {
      return w.slice(0, -suf.length);
    }
  }

  return w;
}

function tokenizeBag(text) {
  if (!text) return [];
  const expanded = text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_\-.:/\\()[\]{}'"`]/g, ' ');

  const rawWords = expanded
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2 && !BM25_STOPWORDS.has(w));

  const bag = [];
  for (const w of rawWords) {
    bag.push(w);
    const s = stemToken(w);
    if (s !== w && s.length >= 2 && !BM25_STOPWORDS.has(s)) {
      bag.push(s);
    }
  }
  return bag;
}

function tokenize(text) {
  return [...new Set(tokenizeBag(text))];
}

function computeFullBM25(corpus, queryTokens, k1 = 1.2, b = 0.75) {
  const N = corpus.length;
  if (N === 0 || queryTokens.length === 0) return [];

  const countFreq = (tokens) => {
    const map = new Map();
    for (const t of tokens) {
      map.set(t, (map.get(t) || 0) + 1);
    }
    return map;
  };

  const docData = corpus.map(doc => {
    const tTokens = tokenizeBag(doc.title || doc.name || '');
    const tagTokens = tokenizeBag([...(doc.tags || []), doc.project || ''].join(' '));
    const sTokens = tokenizeBag(doc.summary || doc.description || '');
    const bTokens = tokenizeBag(doc.bodyExcerpt || doc.body || doc.solution || '');

    const weightedLen = 5.0 * tTokens.length + 3.5 * tagTokens.length + 2.5 * sTokens.length + 1.0 * bTokens.length;
    const tFreq = countFreq(tTokens);
    const tagFreq = countFreq(tagTokens);
    const sFreq = countFreq(sTokens);
    const bFreq = countFreq(bTokens);
    const uniqueTokens = new Set([...tFreq.keys(), ...tagFreq.keys(), ...sFreq.keys(), ...bFreq.keys()]);

    return {
      tFreq,
      tagFreq,
      sFreq,
      bFreq,
      weightedLen: Math.max(weightedLen, 1),
      uniqueTokens
    };
  });

  const avgdl = docData.reduce((acc, d) => acc + d.weightedLen, 0) / N || 1;

  const df = {};
  for (const q of queryTokens) {
    let count = 0;
    for (const d of docData) {
      if (d.uniqueTokens.has(q)) count++;
    }
    df[q] = count;
  }

  return corpus.map((doc, idx) => {
    const d = docData[idx];
    let score = 0;
    const matchedTerms = [];

    for (const q of queryTokens) {
      if (df[q] > 0 && d.uniqueTokens.has(q)) {
        matchedTerms.push(q);
        const countT = d.tFreq.get(q) || 0;
        const countTag = d.tagFreq.get(q) || 0;
        const countS = d.sFreq.get(q) || 0;
        const countB = d.bFreq.get(q) || 0;

        const weightedTF = 5.0 * countT + 3.5 * countTag + 2.5 * countS + 1.0 * countB;
        const idf = Math.log(1 + (N - df[q] + 0.5) / (df[q] + 0.5));
        const num = weightedTF * (k1 + 1);
        const normLen = Math.min(d.weightedLen / avgdl, 1.8);
        const denom = weightedTF + k1 * (1 - b + b * normLen);
        score += idf * (num / denom);
      }
    }

    const titleNorm = (doc.title || doc.name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (const q of queryTokens) {
      if (titleNorm.includes(q)) score += 3.0;
    }

    let snippet = '';
    const fullText = (doc.bodyExcerpt || doc.body || doc.solution || doc.summary || '');
    if (fullText && matchedTerms.length > 0) {
      const lowerText = fullText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      let bestPos = -1;
      for (const term of matchedTerms) {
        const pos = lowerText.indexOf(term);
        if (pos !== -1) {
          bestPos = pos;
          break;
        }
      }
      if (bestPos !== -1) {
        const start = Math.max(0, bestPos - 60);
        const end = Math.min(fullText.length, bestPos + 140);
        snippet = (start > 0 ? '...' : '') + fullText.slice(start, end).replace(/\s+/g, ' ').trim() + (end < fullText.length ? '...' : '');
      }
    }

    return { ...doc, score, matchedTerms, snippet };
  });
}

function triageContext(vaultPath, query, options = {}) {
  if (!query || query.trim() === '') {
    return { hasAntecedents: false, recommendation: 'Consulta vacia.' };
  }

  const manifest = getContextManifest(vaultPath);
  const queryTokens = tokenize(query);

  if (queryTokens.length === 0) {
    return { hasAntecedents: false, recommendation: 'Sin terminos relevantes.' };
  }

  const projectFilter = (options.project || '').toLowerCase().trim();
  const limit = Math.min(Math.max(Number(options.limit) || 2, 1), 6);

  const applyProjectBoost = (doc) => {
    if (!projectFilter) return doc;
    const docProj = (doc.project || '').toLowerCase();
    const docTitle = (doc.title || doc.name || '').toLowerCase();
    const docPath = (doc.relPath || '').toLowerCase();
    const match = (docProj && docProj === projectFilter) || docPath.includes(`/${projectFilter}/`) || docTitle.includes(projectFilter);
    return match ? { ...doc, score: doc.score * 1.6 } : doc;
  };

  const applyRecencyBoost = (doc) => {
    if (!doc.updated || !doc.score) return doc;
    const ms = Date.parse(doc.updated);
    if (Number.isNaN(ms)) return doc;
    const ageDays = (Date.now() - ms) / (24 * 60 * 60 * 1000);
    if (ageDays <= 7) return { ...doc, score: doc.score * 1.12 };
    if (ageDays > 180) return { ...doc, score: doc.score * 0.85 };
    return doc;
  };

  // 1. BM25 on Skills (global + project-scoped, using description + project + bodyExcerpt)
  const scoredSkills = computeFullBM25(manifest.skills || [], queryTokens).map(applyProjectBoost);
  scoredSkills.sort((a, b) => b.score - a.score);
  const seenSkillNames = new Set();
  const skillMatches = [];
  for (const s of scoredSkills) {
    if (s.score < 1.2 || !Array.isArray(s.matchedTerms) || s.matchedTerms.length === 0) break;
    const key = String(s.name || '').toLowerCase();
    if (!key || seenSkillNames.has(key)) continue;
    seenSkillNames.add(key);
    skillMatches.push({
      name: s.name,
      scope: s.scope,
      project: s.project || undefined,
      summary: (s.description && !/^[>|][+-]?$/.test(s.description)) ? s.description : (s.snippet || 'Procedimiento especializado'),
      score: Math.round(s.score * 100) / 100,
    });
    if (skillMatches.length >= 2) break;
  }
  const skillMatch = skillMatches[0] || null;

  // 2. Full-Text BM25 on Memories + Project Blueprints + 1-hop [[wikilink]] graph expansion
  const knowledgeCorpus = [...(manifest.memories || []), ...(manifest.blueprints || [])];
  const scoredMemories = computeFullBM25(knowledgeCorpus, queryTokens)
    .map(applyProjectBoost)
    .map(applyRecencyBoost);

  // Build 1-hop adjacency map across memories (outgoing wikilinks + incoming backlinks)
  const byTitleKey = new Map();
  const backlinks = new Map();
  for (const item of scoredMemories) {
    const k = String(item.title || '').toLowerCase().trim();
    if (k) byTitleKey.set(k, item);
  }
  for (const item of scoredMemories) {
    const srcKey = String(item.title || '').toLowerCase().trim();
    for (const lnk of item.links || []) {
      const targetKey = String(lnk || '').toLowerCase().trim();
      if (!targetKey || targetKey === srcKey) continue;
      if (!backlinks.has(targetKey)) backlinks.set(targetKey, new Set());
      backlinks.get(targetKey).add(srcKey);
    }
  }

  scoredMemories.sort((a, b) => b.score - a.score);
  const directSeeds = scoredMemories.filter((m) => m.score >= 1.8).slice(0, 2);
  for (const seed of directSeeds) {
    const seedKey = String(seed.title || '').toLowerCase().trim();
    const neighborKeys = new Set([
      ...(seed.links || []).map((l) => String(l || '').toLowerCase().trim()),
      ...(backlinks.get(seedKey) || []),
    ]);
    for (const nk of neighborKeys) {
      const neighbor = byTitleKey.get(nk);
      if (!neighbor || neighbor === seed) continue;
      if (projectFilter && neighbor.project && neighbor.project.toLowerCase() !== projectFilter) continue;
      const graphBoost = seed.score * 0.45;
      if (graphBoost > neighbor.score) {
        neighbor.score = graphBoost;
        neighbor.viaGraph = seed.title;
      }
    }
  }

  scoredMemories.sort((a, b) => b.score - a.score);
  const topMemories = scoredMemories
    .filter((m) => m.score >= 1.2)
    .slice(0, limit)
    .map(({ title, category, project, summary, relPath, score, snippet, viaGraph }) => ({
      title,
      category,
      project: project || undefined,
      summary,
      snippet: snippet || undefined,
      viaGraph: viaGraph || undefined,
      relPath,
      score: Math.round(score * 100) / 100,
    }));

  const hasAntecedents = topMemories.length > 0 || !!skillMatch;

  return {
    query,
    project: options.project || undefined,
    hasAntecedents,
    skillMatch,
    skillMatches,
    memories: topMemories,
  };
}

function peekMemory(vaultPath, noteName, options = {}) {
  if (!noteName) return { error: 'Especifica la nota a inspeccionar.' };

  const rawName = noteName.trim();
  const cleanName = sanitizeFilename(rawName.endsWith('.md') ? rawName.slice(0, -3) : rawName);

  // Check Hermes folders first, then legacy fallback
  const directCandidates = [
    path.join(vaultPath, rawName.endsWith('.md') ? rawName : rawName + '.md'),
    path.join(vaultPath, '00_Agente', 'Memorias', cleanName + '.md'),
    path.join(vaultPath, '01_Skills', cleanName + '.md'),
    path.join(vaultPath, '02_Proyectos', cleanName, 'ARCHITECTURE.md'),
    path.join(vaultPath, '02_Proyectos', cleanName + '.md'),
    path.join(vaultPath, '03_Sesiones', cleanName + '.md'),
    path.join(vaultPath, 'Antigravity', 'Memoria', cleanName + '.md'),
  ];

  let target = directCandidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile()) || null;

  if (!target) {
    const skipDirs = new Set(['.obsidian', '.git', '.trash', 'node_modules']);
    const searchRoots = [
      path.join(vaultPath, '00_Agente', 'Memorias'),
      path.join(vaultPath, '01_Skills'),
      path.join(vaultPath, '02_Proyectos'),
      path.join(vaultPath, '03_Sesiones'),
      path.join(vaultPath, '04_Herramientas'),
      path.join(vaultPath, 'Antigravity'),
    ];
    const targetLower = cleanName.toLowerCase();
    function find(dir) {
      if (!fs.existsSync(dir)) return null;
      let partial = null;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skipDirs.has(e.name)) continue;
        const fp = path.join(dir, e.name);
        if (e.isDirectory()) {
          const r = find(fp);
          if (r) return r;
        } else if (e.name.endsWith('.md')) {
          const lower = e.name.toLowerCase();
          if (lower === `${targetLower}.md`) return fp;
          if (!partial && lower.includes(targetLower)) partial = fp;
        }
      }
      return partial;
    }
    for (const root of searchRoots) {
      target = find(root);
      if (target) break;
    }
  }

  if (!target || !fs.existsSync(target)) {
    return { error: `Nota no encontrada: ${noteName}` };
  }

  const raw = fs.readFileSync(target, 'utf8');
  const catMatch = raw.match(/^category:\s*"?([^"\r\n]+)"?/m);
  const category = catMatch ? catMatch[1].trim() : 'general';

  const sumMatch = raw.match(/>\s*\[!(?:NOTE|ABSTRACT|INFO)\][^\r\n]*\r?\n>\s*([^\r\n]+)/i);
  const summary = sumMatch ? sumMatch[1].trim() : '';

  if (options && options.section && String(options.section).trim()) {
    const sec = extractMarkdownSection(raw, options.section);
    const maxSecChars = Math.min(Math.max(Number(options.maxChars) || 4000, 300), 20000);
    const sections = listMarkdownSections(raw);
    if (sec) {
      const slice = sec.content.slice(0, maxSecChars);
      const extra = sec.content.length > maxSecChars
        ? `\n\n*(Seccion truncada ${maxSecChars}/${sec.content.length} chars; usa mode="full" para ver mas).*`
        : '';
      return {
        title: path.basename(target, '.md'),
        relPath: path.relative(vaultPath, target).replace(/\\/g, '/'),
        category,
        section: sec.heading,
        summary,
        solution: slice + extra,
      };
    }
    return {
      title: path.basename(target, '.md'),
      relPath: path.relative(vaultPath, target).replace(/\\/g, '/'),
      category,
      summary,
      solution: `Seccion "${options.section}" no encontrada. Secciones disponibles: ${sections.slice(0, 12).join(' | ') || '(ninguna)'}`,
    };
  }

  let body = raw.replace(/^---[\s\S]*?---\r?\n/, '');
  body = body.replace(/---[\s\S]*?\*(?:Conexiones del Grafo|Graph Connections):\*[\s\S]*$/, '');
  const sectionHeadings = [...body.matchAll(/^##\s+([^\r\n]+)/gm)].map((m) => m[1].trim()).filter(Boolean);
  const credSecMatch = body.match(/(^##+\s*[^\r\n]*(?:credencial|acceso|ssh|servidor|conexi[oó]n|entorno|auth|backoffice)[^\r\n]*\r?\n[\s\S]*?)(?=\r?\n##\s|\r?\n---|$)/im);
  body = body.replace(/^#+\s*[^\r\n]+/gm, '').trim();

  const detailsMatch = raw.match(/##\s*(?:Detalles y Solución|Solución Técnica|Technical Solution|Solución)\r?\n([\s\S]*?)(?:---|###|$)/i);
  let solutionText = detailsMatch ? detailsMatch[1].trim() : body;
  if (!detailsMatch && credSecMatch && body.length > 1200) {
    const credBlock = credSecMatch[1].trim();
    if (credBlock && !solutionText.slice(0, 900).includes(credBlock.slice(0, 40))) {
      solutionText = `${credBlock}\n\n${body}`;
    }
  }

  if (solutionText.length > 1200) {
    const secHint = sectionHeadings.length > 0
      ? `\nSecciones disponibles: ${sectionHeadings.slice(0, 8).join(' | ')}`
      : '';
    solutionText = solutionText.slice(0, 1200)
      + `\n\n*(Extracto resumido — usa obsidian_peek(noteName="${path.basename(target, '.md')}", mode="full") para ver completo).${secHint}*`;
  }

  return {
    title: path.basename(target, '.md'),
    relPath: path.relative(vaultPath, target).replace(/\\/g, '/'),
    category,
    summary,
    solution: solutionText || 'Sin detalles adicionales registrados.',
  };
}

function catalogContext(vaultPath) {
  const manifest = getContextManifest(vaultPath);
  return {
    skills: manifest.skills.map(s => ({ name: s.name, desc: s.description })),
    memories: manifest.memories.slice(0, 10).map(m => ({ title: m.title, cat: m.category, desc: m.summary })),
  };
}

function syncAll(vaultPath, workspaceRoot, options = {}) {
  ensureVaultStructure(vaultPath);
  ensureSoulAndProfile(vaultPath, options);
  migrateToHermes(vaultPath);
  const skills = syncSkillsToVault(vaultPath, workspaceRoot);
  const memories = syncKnowledgeToVault(vaultPath);
  const project = workspaceRoot ? syncProject(vaultPath, workspaceRoot) : null;
  const hub = generateHub(vaultPath, workspaceRoot, options);
  // Opt-in knowledge/ export to avoid duplicating notes with MCP on every periodic sync
  if (options.syncToKnowledge === true) {
    syncVaultToKnowledge(vaultPath);
  }
  buildContextManifest(vaultPath);
  const stats = getVaultStats(vaultPath);

  return {
    skillsCount: skills.length,
    memoriesCount: memories.length,
    project,
    hub,
    stats,
  };
}

function resetAllData(vaultPath, workspaceRoot) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    throw new Error(`El Vault de Obsidian no existe: ${vaultPath}`);
  }

  const memDir = path.join(vaultPath, '00_Agente', 'Memorias');
  const skiDir = path.join(vaultPath, '01_Skills');
  const proDir = path.join(vaultPath, '02_Proyectos');
  const sesDir = path.join(vaultPath, '03_Sesiones');
  const manifestFile = path.join(vaultPath, 'context-manifest.json');

  // 1. Wipe Memories in Vault
  if (fs.existsSync(memDir)) {
    for (const f of fs.readdirSync(memDir)) {
      try { fs.rmSync(path.join(memDir, f), { recursive: true, force: true }); } catch (e) {}
    }
  }

  // 2. Wipe Skills in Vault
  if (fs.existsSync(skiDir)) {
    for (const f of fs.readdirSync(skiDir)) {
      try { fs.rmSync(path.join(skiDir, f), { recursive: true, force: true }); } catch (e) {}
    }
  }

  // 3. Wipe Projects in Vault
  if (fs.existsSync(proDir)) {
    for (const f of fs.readdirSync(proDir)) {
      try { fs.rmSync(path.join(proDir, f), { recursive: true, force: true }); } catch (e) {}
    }
  }

  // 4. Wipe Sessions in Vault
  if (fs.existsSync(sesDir)) {
    for (const f of fs.readdirSync(sesDir)) {
      try { fs.rmSync(path.join(sesDir, f), { recursive: true, force: true }); } catch (e) {}
    }
  }

  // 5. Delete manifest file
  if (fs.existsSync(manifestFile)) {
    try { fs.unlinkSync(manifestFile); } catch (e) {}
  }

  // 6. Clean Knowledge Items created by Obsidian across all detected surfaces
  const { knowledgeDirs } = getAntigravityPaths();
  for (const knowledgeDir of (knowledgeDirs || [])) {
    if (!fs.existsSync(knowledgeDir)) continue;
    const kiFolders = fs.readdirSync(knowledgeDir, { withFileTypes: true });
    for (const kf of kiFolders) {
      if (!kf.isDirectory()) continue;
      const folderPath = path.join(knowledgeDir, kf.name);
      const metaPath = path.join(folderPath, 'metadata.json');
      let shouldDelete = false;

      if (fs.existsSync(metaPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          if (meta.source === 'obsidian-vault') shouldDelete = true;
        } catch (e) {}
      }

      const obsKnownPrefixes = ['proyecto-', 'antigravity-', 'arquitectura-antigravity', 'protocolo-de-memoria', 'sincronizacion-bidireccional', 'solucion-a-variables'];
      if (obsKnownPrefixes.some(p => kf.name.startsWith(p))) shouldDelete = true;

      if (shouldDelete) {
        try { fs.rmSync(folderPath, { recursive: true, force: true }); } catch (e) {}
      }
    }
  }

  // 7. Re-create vault structure
  ensureVaultStructure(vaultPath);

  // 8. Re-sync active skills cleanly (no duplicates, no orphans)
  const skills = syncSkillsToVault(vaultPath, workspaceRoot);

  // 9. Generate fresh empty Memory Index
  const now = new Date().toISOString().split('T')[0];
  const indexFile = path.join(memDir, '00 Indice de Memoria.md');
  const emptyIndexMd = `---
title: "Indice de Memoria de Antigravity"
type: antigravity-index
tags:
  - antigravity/indice
  - antigravity/memoria
updated: ${now}
---

# Banco de Memoria & Knowledge Items

Total de memorias registradas: **0**

*No hay memorias registradas. La IA guardará lecciones y arquitectura automáticamente o puedes añadir notas desde la pestaña "Crear".*

---
*Volver al:* [[00 Antigravity Hub]]
`;
  fs.writeFileSync(indexFile, emptyIndexMd, 'utf8');

  // 10. Generate fresh Hub
  const hub = generateHub(vaultPath, workspaceRoot);

  // 11. Re-sync current workspace project if any
  const project = workspaceRoot ? syncProject(vaultPath, workspaceRoot) : null;

  // 12. Build fresh clean manifest
  buildContextManifest(vaultPath);

  return {
    status: 'reset_complete',
    vaultPath,
    skillsCount: skills.length,
    memoriesCount: 0,
    project,
    hub,
  };
}

// -------------------------------------------------------------
// Sessions & Checkpoints Subsystem
// -------------------------------------------------------------

function syncSessionsIndex(vaultPath) {
  const sesFolder = path.join(vaultPath, '03_Sesiones');
  if (!fs.existsSync(sesFolder)) return { count: 0, sessions: [] };

  const files = fs.readdirSync(sesFolder).filter(f => f.endsWith('.md') && !f.startsWith('00'));
  const list = [];
  for (const f of files) {
    try {
      const fp = path.join(sesFolder, f);
      const c = fs.readFileSync(fp, 'utf8');
      const base = f.replace(/\.md$/, '');
      let title = base;
      let proj = 'General';
      let date = '';
      let time = '';
      let summary = '';

      const mTitle = c.match(/^title:\s*["']?([^"'\r\n]+)["']?/m);
      if (mTitle) title = mTitle[1].trim();
      const mP = c.match(/^project:\s*["']?([^"'\r\n]+)["']?/m);
      if (mP) proj = mP[1].trim();
      const mD = c.match(/^date:\s*["']?([^"'\r\n]+)["']?/m);
      if (mD) date = mD[1].trim();
      const mT = c.match(/^updated:\s*["']?([^"'\r\n]+)["']?/m) || c.match(/^time:\s*["']?([^"'\r\n]+)["']?/m);
      if (mT) time = mT[1].trim();
      const mSum = c.match(/>\s*\[!NOTE\]\s*\*\*(?:Último Hito|Resumen)[^\r\n]*\*\*\r?\n>\s*([^\r\n]+)/i)
        || c.match(/^summary:\s*["']?([^"'\r\n]+)["']?/m);
      if (mSum) summary = mSum[1].trim();

      const milestoneMatches = c.match(/##\s*\d{2}:\d{2}\s*[—–-]/g) || [];
      const milestonesCount = milestoneMatches.length;

      const stat = fs.statSync(fp);
      list.push({
        file: f,
        base,
        title,
        project: proj,
        date: date || stat.mtime.toISOString().split('T')[0],
        time: time || '—',
        summary: summary || 'Sin resumen',
        milestones: milestonesCount,
        mtime: stat.mtimeMs,
      });
    } catch (e) {}
  }

  list.sort((a, b) => b.mtime - a.mtime);

  let rows = '';
  if (list.length === 0) {
    rows = '| *Aún no hay sesiones registradas* | — | — | — | — |\n';
  } else {
    for (const s of list) {
      const badge = s.milestones > 1 ? ` (${s.milestones} hitos)` : '';
      rows += `| ${s.date} | ${s.time} | [[Proyecto: ${s.project}]] | ${s.summary.replace(/\|/g, '-')} | [[${s.base}]]${badge} |\n`;
    }
  }

  const now = new Date().toISOString().split('T')[0];
  const idxContent = `---
title: "Índice de Sesiones y Checkpoints — Antigravity"
type: antigravity-index
tags:
  - antigravity/sesiones
  - antigravity/index
created: ${now}
updated: ${now}
---

# Índice de Sesiones y Checkpoints — Antigravity

> [!INFO] **Bitácora de Continuidad de Trabajo**
> Registro cronológico de hitos, decisiones de arquitectura y sesiones de trabajo para mantener la continuidad entre conversaciones.

Total sesiones registradas: **${list.length}**

| Fecha | Hora | Proyecto | Resumen | Sesión |
|---|---|---|---|---|
${rows}
---
*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[00 Indice de Proyectos]]
`;

  const idxFile = path.join(sesFolder, '00 Indice de Sesiones.md');
  fs.writeFileSync(idxFile, idxContent, 'utf8');
  return { count: list.length, sessions: list };
}

function saveSessionCheckpoint(vaultPath, options = {}) {
  const sesFolder = path.join(vaultPath, '03_Sesiones');
  const projFolder = path.join(vaultPath, '02_Proyectos');
  if (!fs.existsSync(sesFolder)) fs.mkdirSync(sesFolder, { recursive: true });

  const pName = options.project || 'General';
  let summary = options.summary || '';
  let content = options.content || '';
  const safeProject = sanitizeFilename(pName);

  if (!summary && content) summary = content.slice(0, 140);
  if (!summary) summary = `Sesión de trabajo ${pName}`;

  const now = new Date();
  const dateStr = now.toISOString().split('T')[0];
  const hours = String(now.getHours()).padStart(2, '0');
  const mins = String(now.getMinutes()).padStart(2, '0');
  const sessionBase = `${dateStr} - ${safeProject}`;
  const sessionFile = path.join(sesFolder, `${sessionBase}.md`);

  const tags = ['antigravity/sesion'];
  if (options.tags && Array.isArray(options.tags)) {
    for (const t of options.tags) if (!tags.includes(t)) tags.push(t);
  }

  const milestoneHeading = `## ${hours}:${mins} — ${summary}`;
  const milestoneBody = `### Trabajo Realizado y Decisiones Técnicas\n${content || '*Sin detalles adicionales.*'}`;

  let sessionMd = '';
  let isNew = !fs.existsSync(sessionFile);
  let totalMilestones = 1;

  if (isNew) {
    sessionMd = `---
title: "Sesiones: ${pName} (${dateStr})"
type: antigravity-session-daily
project: "${pName}"
tags:
${tags.map(t => `  - ${t}`).join('\n')}
date: ${dateStr}
updated: "${hours}:${mins}"
summary: "${summary.replace(/"/g, '\\"')}"
milestones: 1
---

# Sesiones: ${pName} — ${dateStr}

> [!NOTE] **Último Hito (${hours}:${mins})**
> ${summary}

${milestoneHeading}

${milestoneBody}

---
*Conexiones del Grafo:* [[00 Antigravity Hub]] | [[Proyecto: ${pName}]] | [[00 Indice de Sesiones]]
`;
  } else {
    let existing = fs.readFileSync(sessionFile, 'utf8');
    existing = existing.replace(/^updated:\s*["']?[^"'\r\n]+["']?/m, `updated: "${hours}:${mins}"`);
    existing = existing.replace(/^summary:\s*["']?[^"'\r\n]+["']?/m, `summary: "${summary.replace(/"/g, '\\"')}"`);
    existing = existing.replace(/^milestones:\s*(\d+)/m, (m, c) => {
      totalMilestones = parseInt(c, 10) + 1;
      return `milestones: ${totalMilestones}`;
    });

    if (existing.includes('> [!NOTE] **Último Hito')) {
      existing = existing.replace(/>\s*\[!NOTE\]\s*\*\*Último Hito[^\r\n]*\*\*\r?\n>\s*[^\r\n]+/i, `> [!NOTE] **Último Hito (${hours}:${mins})**\n> ${summary}`);
    } else if (existing.includes('> [!NOTE] **Resumen')) {
      existing = existing.replace(/>\s*\[!NOTE\]\s*\*\*Resumen[^\r\n]*\*\*\r?\n>\s*[^\r\n]+/i, `> [!NOTE] **Último Hito (${hours}:${mins})**\n> ${summary}`);
    }

    const footerIdx = existing.lastIndexOf('\n---');
    if (footerIdx !== -1) {
      sessionMd = existing.slice(0, footerIdx) + `\n\n${milestoneHeading}\n\n${milestoneBody}\n` + existing.slice(footerIdx);
    } else {
      sessionMd = existing + `\n\n${milestoneHeading}\n\n${milestoneBody}\n`;
    }
  }

  fs.writeFileSync(sessionFile, sessionMd, 'utf8');
  syncSessionsIndex(vaultPath);

  // Append row to project note
  const projNote = path.join(projFolder, `${safeProject}.md`);
  if (fs.existsSync(projNote)) {
    try {
      let pContent = fs.readFileSync(projNote, 'utf8');
      const cleanAnchor = `${hours}:${mins} — ${summary}`.replace(/[#|^[\]]/g, '').trim();
      const row = `| ${dateStr} ${hours}:${mins} | ${summary.replace(/\|/g, '-')} | [[${sessionBase}#${cleanAnchor}|${sessionBase}]] |\n`;
      if (pContent.includes('## Bitácora de Sesiones y Avances Recientes')) {
        pContent = pContent.replace(/(## Bitácora de Sesiones y Avances Recientes[^\r\n]*\r?\n)(\| Fecha[^\r\n]*\r?\n\|---[^\r\n]*\r?\n)([\s\S]*?)(\r?\n##|$)/, (m, h, tableH, body, nextH) => {
          const cleanBody = body.replace(/\|\s*\*Sin sesiones registradas aún\*[^\r\n]*\r?\n/g, '').trim();
          const existingRows = cleanBody ? cleanBody.split(/\r?\n/).slice(0, 14).join('\n') + '\n' : '';
          return `${h}${tableH}${row}${existingRows}${nextH}`;
        });
        fs.writeFileSync(projNote, pContent, 'utf8');
      }
    } catch (e) {}
  }

  if (options.autoCommit) {
    gitCommitVault(vaultPath, `Sesión ${pName}: ${summary}`);
  }

  // Auto-prune obsolete sessions to prevent uncontrolled accumulation
  if (options.autoPrune !== false) {
    try {
      pruneSessions(vaultPath, { maxDays: options.retentionDays || 30, keepPerProject: 3 });
    } catch (e) {}
  }

  return {
    status: 'ok',
    action: 'session_saved',
    project: pName,
    summary,
    sessionFile,
    note: sessionBase,
  };
}

function getLastSession(vaultPath, projectName = null) {
  const { sessions } = syncSessionsIndex(vaultPath);
  if (!sessions || sessions.length === 0) return null;
  if (!projectName) return sessions[0];
  const filtered = sessions.filter(s => s.project.toLowerCase() === projectName.toLowerCase());
  return filtered.length > 0 ? filtered[0] : sessions[0];
}

function listSessions(vaultPath, options = {}) {
  const { sessions } = syncSessionsIndex(vaultPath);
  const limit = options.limit || 20;
  if (options.project) {
    return sessions.filter(s => s.project.toLowerCase() === options.project.toLowerCase()).slice(0, limit);
  }
  return sessions.slice(0, limit);
}

function pruneSessions(vaultPath, options = {}) {
  const sesFolder = path.join(vaultPath, '03_Sesiones');
  if (!fs.existsSync(sesFolder)) {
    return { success: true, prunedCount: 0, keptCount: 0, pruned: [], kept: [] };
  }

  const maxDays = options.maxDays !== undefined ? options.maxDays : 30;
  const keepPerProject = options.keepPerProject !== undefined ? options.keepPerProject : 3;
  const dryRun = !!options.dryRun;
  const junkProjects = ['n', 'm', 'p', 'td', 'ac', 'global', 'odoo', 'beta', 'test', 'nueva carpeta'];

  const now = new Date();
  const cutoffTime = now.getTime() - (maxDays * 24 * 60 * 60 * 1000);

  const files = fs.readdirSync(sesFolder).filter(f => f.endsWith('.md') && !f.startsWith('00'));
  
  const projectSessions = new Map();
  const fileDetails = [];

  for (const f of files) {
    const fp = path.join(sesFolder, f);
    let stat;
    try { stat = fs.statSync(fp); } catch (e) { continue; }

    let pName = 'General';
    let fileDate = stat.mtime;

    const m = f.match(/^(\d{4}-\d{2}-\d{2})(?:_\d+)?\s*-\s*(.+)\.md$/i);
    if (m) {
      const parsed = new Date(m[1]);
      if (!isNaN(parsed.getTime())) fileDate = parsed;
      pName = m[2].trim();
    }

    const isDup = /_\d{4}\s*-/.test(f);
    const isJunk = junkProjects.includes(pName.toLowerCase());
    const isTiny = stat.size < 900;

    const item = {
      filename: f,
      filePath: fp,
      project: pName,
      date: fileDate,
      mtime: stat.mtime,
      size: stat.size,
      isTimestampDuplicate: isDup,
      isJunkProject: isJunk,
      isTiny: isTiny
    };

    fileDetails.push(item);
    const key = pName.toLowerCase();
    if (!projectSessions.has(key)) projectSessions.set(key, []);
    projectSessions.get(key).push(item);
  }

  for (const list of projectSessions.values()) {
    list.sort((a, b) => b.date.getTime() - a.date.getTime() || b.mtime.getTime() - a.mtime.getTime());
  }

  const toDelete = [];
  const toKeep = [];

  for (const item of fileDetails) {
    if (item.isJunkProject || item.isTimestampDuplicate) {
      toDelete.push(item);
      continue;
    }

    const pList = projectSessions.get(item.project.toLowerCase()) || [];
    const indexInProject = pList.indexOf(item);

    if (indexInProject < keepPerProject) {
      toKeep.push(item);
      continue;
    }

    if (item.date.getTime() < cutoffTime) {
      toDelete.push(item);
      continue;
    }

    const sevenDaysAgo = now.getTime() - (7 * 24 * 60 * 60 * 1000);
    if (item.isTiny && item.date.getTime() < sevenDaysAgo) {
      toDelete.push(item);
      continue;
    }

    toKeep.push(item);
  }

  if (!dryRun) {
    for (const item of toDelete) {
      try {
        fs.unlinkSync(item.filePath);
      } catch (e) {}
    }
    syncSessionsIndex(vaultPath);
  }

  return {
    success: true,
    dryRun,
    prunedCount: toDelete.length,
    keptCount: toKeep.length,
    pruned: toDelete.map(d => ({ file: d.filename, project: d.project, size: d.size, date: d.date.toISOString().split('T')[0] })),
    kept: toKeep.map(k => ({ file: k.filename, project: k.project }))
  };
}

// -------------------------------------------------------------
// Backlog & Anti-Patterns Subsystem
// -------------------------------------------------------------

function getProjectNotePath(vaultPath, projectName) {
  const projFolder = path.join(vaultPath, '02_Proyectos');
  return path.join(projFolder, `${sanitizeFilename(projectName)}.md`);
}

function addProjectAntipattern(vaultPath, projectName, ruleText, workspaceRoot = null) {
  const safeName = sanitizeFilename(projectName);
  const pFolder = path.join(vaultPath, '02_Proyectos', safeName);
  if (!fs.existsSync(pFolder)) fs.mkdirSync(pFolder, { recursive: true });
  const noteFile = path.join(pFolder, 'ARCHITECTURE.md');
  if (!fs.existsSync(noteFile)) {
    fs.writeFileSync(noteFile, `# Arquitectura — ${projectName}\n\n## Anti-Patrones y Trampas Prohibidas\n`, 'utf8');
  }

  let content = fs.readFileSync(noteFile, 'utf8');
  const cleanRule = String(ruleText || '').replace(/^PROHIBIDO:\s*/i, '').trim();
  const targetNorm = normalizeRuleForDedupe(cleanRule);
  const existingNorms = content.split(/\r?\n/).map(normalizeRuleForDedupe);
  const line = `- **PROHIBIDO:** ${cleanRule}`;
  let duplicate = false;
  if (targetNorm && existingNorms.includes(targetNorm)) {
    duplicate = true;
  } else {
    if (content.includes('## Anti-Patrones y Trampas Prohibidas')) {
      content = content.replace(/(## Anti-Patrones y Trampas Prohibidas[^\r\n]*\r?\n)([\s\S]*?)(\r?\n##|$)/, (m, h, body, nextH) => {
        const cleanBody = body.replace(/<!--[\s\S]*?-->/g, '').trim();
        const updated = cleanBody ? `${cleanBody}\n${line}` : line;
        return `${h}${updated}\n${nextH}`;
      });
    } else {
      content += `\n\n## Anti-Patrones y Trampas Prohibidas\n${line}\n`;
    }
    fs.writeFileSync(noteFile, content, 'utf8');
  }

  // Immediately mirror to workspace rules
  try {
    let ws = workspaceRoot && fs.existsSync(workspaceRoot) ? workspaceRoot : null;
    if (!ws) {
      const mP = content.match(/>\s*-\s*\*\*Ruta local\*\*:\s*`([^`]+)`/i) || content.match(/-\s*\*\*Ruta local\*\*:\s*`([^`]+)`/i);
      if (mP && fs.existsSync(mP[1].trim())) ws = mP[1].trim();
    }
    if (ws) syncProjectRulesToWorkspace(vaultPath, ws, projectName);
  } catch (e) {}

  return { status: 'ok', duplicate, project: projectName, rule: cleanRule };
}

function removeProjectAntipattern(vaultPath, projectName, ruleText, workspaceRoot = null) {
  const safeName = sanitizeFilename(projectName);
  const candidates = [
    path.join(vaultPath, '02_Proyectos', safeName, 'ARCHITECTURE.md'),
    getProjectNotePath(vaultPath, projectName),
  ];
  const targetNorm = String(ruleText || '').replace(/\*\*/g, '').replace(/^PROHIBIDO:\s*/i, '').trim().toLowerCase();
  if (!targetNorm) return { status: 'error', error: 'Regla vacia.' };

  let removed = 0;
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    const lines = raw.split(/\r?\n/);
    const kept = [];
    for (const line of lines) {
      const clean = line.trim()
        .replace(/^(?:[-*]|\d+\.)\s+/, '')
        .replace(/^`\[\d{4}-\d{2}-\d{2}\]`\s*/, '')
        .replace(/\*\*/g, '')
        .replace(/^PROHIBIDO:\s*/i, '')
        .trim()
        .toLowerCase();
      if (clean && clean === targetNorm) {
        removed++;
        continue;
      }
      kept.push(line);
    }
    if (removed > 0) {
      fs.writeFileSync(file, kept.join('\n'), 'utf8');
      try {
        let ws = workspaceRoot && fs.existsSync(workspaceRoot) ? workspaceRoot : null;
        if (!ws) {
          const mP = raw.match(/>\s*-\s*\*\*Ruta local\*\*:\s*`([^`]+)`/i) || raw.match(/-\s*\*\*Ruta local\*\*:\s*`([^`]+)`/i);
          if (mP && fs.existsSync(mP[1].trim())) ws = mP[1].trim();
        }
        if (ws) syncProjectRulesToWorkspace(vaultPath, ws, projectName);
      } catch (e) {}
    }
  }
  return { status: 'ok', project: projectName, removed };
}

function deleteOrArchiveNote(vaultPath, relPath, mode = 'archive') {
  if (!vaultPath || !relPath) return { status: 'error', error: 'Ruta invalida.' };
  const resolvedVault = fs.existsSync(vaultPath) ? fs.realpathSync(vaultPath) : path.resolve(vaultPath);
  const fullPath = path.resolve(resolvedVault, relPath);
  const resolvedTarget = fs.existsSync(fullPath) ? fs.realpathSync(fullPath) : fullPath;
  const prefix = resolvedVault.endsWith(path.sep) ? resolvedVault : resolvedVault + path.sep;
  const inside = process.platform === 'win32'
    ? resolvedTarget.toLowerCase().startsWith(prefix.toLowerCase())
    : resolvedTarget.startsWith(prefix);
  if (!inside || !fs.existsSync(resolvedTarget) || !fs.statSync(resolvedTarget).isFile()) {
    return { status: 'error', error: 'Nota no encontrada dentro del vault.' };
  }

  let movedTo = null;
  if (mode === 'delete') {
    fs.unlinkSync(resolvedTarget);
  } else {
    const subDir = path.dirname(path.relative(resolvedVault, resolvedTarget));
    const archiveDir = path.join(resolvedVault, '99_Archivo', subDir);
    if (!fs.existsSync(archiveDir)) fs.mkdirSync(archiveDir, { recursive: true });
    const base = path.basename(resolvedTarget);
    const destName = fs.existsSync(path.join(archiveDir, base)) ? `${Date.now()}-${base}` : base;
    const dest = path.join(archiveDir, destName);
    fs.renameSync(resolvedTarget, dest);
    movedTo = path.relative(resolvedVault, dest).replace(/\\/g, '/');
  }

  buildContextManifest(vaultPath);
  return { status: 'ok', mode, relPath, movedTo };
}

function listProjectAntipatterns(vaultPath, projectName) {
  const safeName = sanitizeFilename(projectName);
  const candidates = [
    path.join(vaultPath, '02_Proyectos', safeName, 'ARCHITECTURE.md'),
    getProjectNotePath(vaultPath, projectName),
  ];
  const seen = new Set();
  const out = [];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const content = fs.readFileSync(file, 'utf8');
      const match = content.match(/##\s*Anti-?Patrones y Trampas Prohibidas[^\r\n]*\r?\n([\s\S]*?)(?:---|\n##|$)/i);
      if (!match) continue;
      for (const l of match[1].split(/\r?\n/)) {
        const trimmed = l.trim();
        if (!trimmed || trimmed.startsWith('<!--')) continue;
        if (!/^(?:[-*]|\d+\.)\s+/.test(trimmed)) continue;
        const clean = trimmed
          .replace(/^(?:[-*]|\d+\.)\s+/, '')
          .replace(/^`\[\d{4}-\d{2}-\d{2}\]`\s*/, '')
          .replace(/\*\*/g, '')
          .replace(/^PROHIBIDO:\s*PROHIBIDO:?\s*/i, 'PROHIBIDO: ')
          .replace(/:{2,}/g, ':')
          .trim();
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.add(clean.toLowerCase());
          out.push(clean);
        }
      }
    } catch (e) {}
  }
  return out;
}

/**
 * Ultra-compact project context snapshot (<175 tokens) shared by SessionStart hook
 * and obsidian_project_context MCP tool. Zero unrelated projects injected.
 */
function getProjectContextSnapshot(vaultPath, options = {}) {
  try {
    const fastCtx = require('./project-context-fast');
    if (typeof fastCtx.getProjectContextSnapshotFast === 'function') {
      return fastCtx.getProjectContextSnapshotFast(vaultPath, options);
    }
  } catch (e) {}
  const maxChars = typeof options.maxChars === 'number' && options.maxChars > 0 ? options.maxChars : 1400;
  const wsRoot = options.workspacePath ? resolveWorkspaceRoot(options.workspacePath) : null;
  let projectName = (options.project || '').trim();

  // Try to match workspace path to an existing project in 02_Proyectos/
  const projDir = path.join(vaultPath, '02_Proyectos');
  let archFile = null;
  if (fs.existsSync(projDir)) {
    const entries = fs.readdirSync(projDir, { withFileTypes: true });
    if (!projectName && wsRoot) {
      const resolvedWsLower = path.resolve(wsRoot).toLowerCase();
      for (const ent of entries) {
        if (ent.name.startsWith('00') || ent.name.startsWith('.')) continue;
        const cand = ent.isDirectory() ? path.join(projDir, ent.name, 'ARCHITECTURE.md') : path.join(projDir, ent.name);
        if (!fs.existsSync(cand)) continue;
        try {
          const txt = fs.readFileSync(cand, 'utf8');
          const m = txt.match(/\*\*Ruta local\*\*:\s*`([^`]+)`/i);
          if (m && path.resolve(m[1]).toLowerCase() === resolvedWsLower) {
            projectName = ent.name.replace(/\.md$/, '');
            archFile = cand;
            break;
          }
        } catch (e) {}
      }
    }
    if (!projectName && wsRoot) {
      projectName = path.basename(wsRoot);
    }
    if (projectName && !archFile) {
      const targetLower = projectName.toLowerCase();
      for (const ent of entries) {
        const clean = ent.name.replace(/\.md$/, '');
        if (clean.toLowerCase() === targetLower) {
          const cand = ent.isDirectory() ? path.join(projDir, ent.name, 'ARCHITECTURE.md') : path.join(projDir, ent.name);
          if (fs.existsSync(cand)) {
            projectName = clean;
            archFile = cand;
            break;
          }
        }
      }
    }
  }

  if (!projectName && wsRoot) projectName = path.basename(wsRoot);
  if (!projectName) return { project: null, hasProjectData: false, text: '' };

  const lines = [`[Obsidian Context: ${projectName}]`];
  let hasProjectData = false;

  // 1. Stack (1 line)
  if (archFile && fs.existsSync(archFile)) {
    try {
      const archTxt = fs.readFileSync(archFile, 'utf8');
      const stackM = archTxt.match(/\*\*Stack\*\*:\s*([^\r\n]+)/i);
      if (stackM) {
        lines.push(`Stack: ${stackM[1].replace(/[`*]/g, '').trim().slice(0, 100)}`);
        hasProjectData = true;
      }
    } catch (e) {}
  }

  // 2. Active Antipatterns (max 4)
  const antipatterns = listProjectAntipatterns(vaultPath, projectName).slice(0, 4);
  if (antipatterns.length > 0) {
    lines.push(`Antipatrones: ${antipatterns.map((a) => a.slice(0, 90)).join(' | ')}`);
    hasProjectData = true;
  }

  // 3. Last session for this project (1 line)
  const sesDir = path.join(vaultPath, '03_Sesiones');
  if (fs.existsSync(sesDir)) {
    try {
      const sesFiles = fs.readdirSync(sesDir)
        .filter((f) => f.endsWith('.md') && !f.startsWith('00'))
        .map((f) => ({ f, fp: path.join(sesDir, f), mtime: fs.statSync(path.join(sesDir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      const pLower = projectName.toLowerCase();
      for (const sf of sesFiles) {
        const c = fs.readFileSync(sf.fp, 'utf8');
        const mP = c.match(/^project:\s*["']?([^"'\r\n]+)["']?/m);
        const matchesProj = (mP && mP[1].trim().toLowerCase() === pLower) || sf.f.toLowerCase().includes(pLower);
        if (!matchesProj) continue;
        const sumM = c.match(/##\s*\d{2}:\d{2}\s*[—–-]\s*([^\r\n]+)/) || c.match(/^summary:\s*["']?([^"'\r\n]+)["']?/m);
        if (sumM) {
          lines.push(`Ultima sesion (${sf.f.slice(0, 10)}): ${sumM[1].trim().slice(0, 120)}`);
          hasProjectData = true;
        }
        break;
      }
    } catch (e) {}
  }

  // 4. Local & vault project skills (names only)
  const skillNames = new Set();
  if (wsRoot) {
    const wsSkillsDir = path.join(wsRoot, '.agents', 'skills');
    if (fs.existsSync(wsSkillsDir)) {
      try {
        for (const d of fs.readdirSync(wsSkillsDir, { withFileTypes: true })) {
          if (d.isDirectory()) skillNames.add(d.name);
        }
      } catch (e) {}
    }
  }
  const vaultProjSkillsDir = path.join(vaultPath, '02_Proyectos', sanitizeFilename(projectName), 'Skills');
  if (fs.existsSync(vaultProjSkillsDir)) {
    try {
      for (const f of fs.readdirSync(vaultProjSkillsDir)) {
        if (f.endsWith('.md')) skillNames.add(f.replace(/\.md$/, ''));
      }
    } catch (e) {}
  }
  if (skillNames.size > 0) {
    lines.push(`Skills del proyecto: ${[...skillNames].slice(0, 8).join(', ')}`);
    hasProjectData = true;
  }

  let text = lines.join('\n');
  if (text.length > maxChars) {
    text = text.slice(0, maxChars - 3).trimEnd() + '...';
  }

  return {
    project: projectName,
    hasProjectData,
    text,
  };
}

function addProjectTask(vaultPath, projectName, taskText) {
  const noteFile = getProjectNotePath(vaultPath, projectName);
  if (!fs.existsSync(noteFile)) return { error: `Proyecto no encontrado: ${projectName}` };
  let content = fs.readFileSync(noteFile, 'utf8');
  const line = `- [ ] ${taskText.trim()}`;
  if (content.includes('## Backlog y Tareas Pendientes')) {
    content = content.replace(/(## Backlog y Tareas Pendientes[^\r\n]*\r?\n)([\s\S]*?)(\r?\n##|$)/, (m, h, body, nextH) => {
      const cleanBody = body.replace(/<!-- Tareas pendientes[^\r\n]*-->/g, '').trim();
      const updated = cleanBody ? `${cleanBody}\n${line}` : line;
      return `${h}${updated}\n${nextH}`;
    });
  } else {
    content += `\n\n## Backlog y Tareas Pendientes\n${line}\n`;
  }
  fs.writeFileSync(noteFile, content, 'utf8');
  return { status: 'ok', project: projectName, task: taskText };
}

function completeProjectTask(vaultPath, projectName, taskQuery) {
  const noteFile = getProjectNotePath(vaultPath, projectName);
  if (!fs.existsSync(noteFile)) return { error: `Proyecto no encontrado: ${projectName}` };
  let content = fs.readFileSync(noteFile, 'utf8');
  const reg = new RegExp(`- \\[ \\] ([^\\r\\n]*${taskQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\r\\n]*)`, 'i');
  if (reg.test(content)) {
    content = content.replace(reg, '- [x] $1 (Completada)');
    fs.writeFileSync(noteFile, content, 'utf8');
    return { status: 'ok', completed: true, project: projectName };
  }
  return { status: 'not_found', project: projectName };
}

function listProjectTasks(vaultPath, projectName) {
  const noteFile = getProjectNotePath(vaultPath, projectName);
  if (!fs.existsSync(noteFile)) return [];
  const content = fs.readFileSync(noteFile, 'utf8');
  const match = content.match(/## Backlog y Tareas Pendientes[^\r\n]*\r?\n([\s\S]*?)(?:---|\n##|$)/i);
  if (!match) return [];
  return match[1].split(/\r?\n/)
    .filter(l => l.trim().startsWith('- ['))
    .map(l => {
      const done = l.includes('- [x]');
      const text = l.replace(/^-\s*\[[ x]\]\s*/, '').trim();
      return { text, done };
    });
}

// -------------------------------------------------------------
// Encrypted Backup & Migration Subsystem
// -------------------------------------------------------------

function exportVaultEncrypted(vaultPath, password) {
  if (!password || typeof password !== 'string' || password.length < 4) {
    throw new Error('La contraseña debe tener al menos 4 caracteres.');
  }

  const hermesRoots = ['00_Agente', '01_Skills', '02_Proyectos', '03_Sesiones', '04_Herramientas', 'Antigravity'];
  const existingRoots = hermesRoots.filter((r) => fs.existsSync(path.join(vaultPath, r)));
  if (existingRoots.length === 0) {
    throw new Error('No se encontraron carpetas de Antigravity/Hermes en el Vault.');
  }

  const files = {};
  const skipDirs = new Set(['.obsidian', '.git', '.trash', 'node_modules']);
  function walk(dir, relPrefix) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const rel = path.join(relPrefix, ent.name).replace(/\\/g, '/');
      if (ent.isDirectory()) {
        walk(full, rel);
      } else if (ent.isFile() && ent.name.endsWith('.md')) {
        try {
          files[rel] = fs.readFileSync(full, 'utf8');
        } catch (e) {}
      }
    }
  }
  for (const root of existingRoots) {
    walk(path.join(vaultPath, root), root);
  }
  // Include root Hub note if present
  const rootHub = path.join(vaultPath, '00 Antigravity Hub.md');
  if (fs.existsSync(rootHub)) {
    try { files['00 Antigravity Hub.md'] = fs.readFileSync(rootHub, 'utf8'); } catch (e) {}
  }

  const payload = JSON.stringify({
    version: '2.0',
    exportedAt: new Date().toISOString(),
    vaultName: path.basename(vaultPath),
    totalFiles: Object.keys(files).length,
    files,
  });

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  const compressed = zlib.gzipSync(Buffer.from(payload, 'utf8'));
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return JSON.stringify({
    format: 'antigravity-vault-backup',
    version: '2.1',
    kdf: 'scrypt',
    encoding: 'gzip+base64',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  }, null, 2);
}

function importVaultEncrypted(vaultPath, password, encryptedJsonString) {
  if (!password) throw new Error('Contraseña requerida para descifrar.');
  let parsed;
  try {
    parsed = typeof encryptedJsonString === 'string' ? JSON.parse(encryptedJsonString) : encryptedJsonString;
  } catch (e) {
    throw new Error('El archivo de respaldo no tiene un formato JSON válido.');
  }

  if (parsed.format !== 'antigravity-vault-backup' || !parsed.salt || !parsed.iv || !parsed.authTag || !parsed.ciphertext) {
    throw new Error('El archivo no es un respaldo cifrado de Antigravity válido.');
  }

  const isV21 = parsed.encoding === 'gzip+base64' || parsed.kdf === 'scrypt';
  const bufEnc = isV21 ? 'base64' : 'hex';
  const salt = Buffer.from(parsed.salt, bufEnc);
  const iv = Buffer.from(parsed.iv, bufEnc);
  const authTag = Buffer.from(parsed.authTag, bufEnc);
  const ciphertext = Buffer.from(parsed.ciphertext, bufEnc);

  const key = parsed.kdf === 'scrypt'
    ? crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 })
    : crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  let decrypted;
  try {
    const rawBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    decrypted = isV21 ? zlib.gunzipSync(rawBuf).toString('utf8') : rawBuf.toString('utf8');
  } catch (e) {
    throw new Error('Contraseña incorrecta o archivo de respaldo alterado/dañado.');
  }

  const data = JSON.parse(decrypted);
  if (!data.files) throw new Error('El respaldo no contiene archivos.');

  ensureVaultStructure(vaultPath);
  const resolvedVault = path.resolve(vaultPath);
  let importedCount = 0;
  for (const [relPath, fileContent] of Object.entries(data.files)) {
    const targetFile = path.resolve(vaultPath, relPath);
    if (!targetFile.startsWith(resolvedVault + path.sep) && targetFile !== resolvedVault) continue;
    const parentDir = path.dirname(targetFile);
    if (!fs.existsSync(parentDir)) fs.mkdirSync(parentDir, { recursive: true });
    fs.writeFileSync(targetFile, fileContent, 'utf8');
    importedCount++;
  }

  syncAll(vaultPath, null);
  return {
    status: 'ok',
    importedFiles: importedCount,
    restoredFiles: importedCount,
    exportedAt: data.exportedAt,
    originalVault: data.vaultName,
  };
}

// -------------------------------------------------------------
// Git Integration & Graph Data Subsystems
// -------------------------------------------------------------

function gitCommitVault(vaultPath, message) {
  return new Promise((resolve) => {
    if (!vaultPath || !fs.existsSync(path.join(vaultPath, '.git'))) {
      return resolve({ gitActive: false });
    }
    const cleanMsg = String(message || 'Sincronizacion Antigravity').replace(/[\r\n\0]/g, ' ').trim();
    const folders = ['00_Agente', '01_Skills', '02_Proyectos', '03_Sesiones', '04_Herramientas']
      .filter((f) => fs.existsSync(path.join(vaultPath, f)));
    if (folders.length === 0) return resolve({ gitActive: true, committed: false });
    execFile('git', ['add', '--', ...folders], { cwd: vaultPath, shell: false }, (addErr, _addOut, addStderr) => {
      if (addErr) {
        return resolve({ gitActive: true, committed: false, error: addStderr || addErr.message });
      }
      execFile('git', ['commit', '-m', `Antigravity: ${cleanMsg}`], { cwd: vaultPath, shell: false }, (err, stdout, stderr) => {
        if (err) {
          return resolve({ gitActive: true, committed: false, error: stderr || err.message });
        }
        resolve({ gitActive: true, committed: true, output: stdout ? stdout.trim() : '' });
      });
    });
  });
}

function listProjects(vaultPath) {
  const projFolder = path.join(vaultPath, '02_Proyectos');
  const results = [];
  if (!fs.existsSync(projFolder)) return results;
  const entries = fs.readdirSync(projFolder, { withFileTypes: true });
  const seen = new Set();

  for (const ent of entries) {
    if (ent.name.startsWith('00') || ent.name.startsWith('.')) continue;
    let fp = null;
    let baseName = ent.name.replace(/\.md$/, '');
    let relPath = '';

    if (ent.isDirectory()) {
      const arch = path.join(projFolder, ent.name, 'ARCHITECTURE.md');
      if (!fs.existsSync(arch)) continue;
      fp = arch;
      relPath = `02_Proyectos/${ent.name}/ARCHITECTURE.md`;
    } else if (ent.isFile() && ent.name.endsWith('.md')) {
      fp = path.join(projFolder, ent.name);
      relPath = `02_Proyectos/${ent.name}`;
    } else {
      continue;
    }

    if (seen.has(baseName.toLowerCase())) continue;
    seen.add(baseName.toLowerCase());

    try {
      const content = fs.readFileSync(fp, 'utf8');
      let name = baseName;
      let localPath = '—';
      let stack = '—';
      let summary = '—';
      let skill = '—';

      const nameMatch = content.match(/>\s*-\s*\*\*Nombre\*\*:\s*`([^`]+)`/i) || content.match(/^title:\s*"Proyecto:\s*([^"\r\n]+)"/m);
      if (nameMatch) name = nameMatch[1].trim();

      const pathMatch = content.match(/>\s*-\s*\*\*Ruta local\*\*:\s*`([^`]+)`/i) || content.match(/-\s*\*\*Ruta local\*\*:\s*`([^`]+)`/i);
      if (pathMatch) localPath = pathMatch[1].trim();

      const stackMatch = content.match(/>\s*-\s*\*\*Stack\*\*:\s*([^\r\n]+)/i) || content.match(/###\s*Stack Tecnológico[^\r\n]*\r?\n([^\r\n#]+)/i);
      if (stackMatch) stack = stackMatch[1].replace(/[`*]/g, '').trim();

      const sumMatch = content.match(/>\s*-\s*\*\*Resumen\*\*:\s*([^\r\n]+)/i) || content.match(/>\s*\[!(?:INFO|ABSTRACT)\][^\r\n]*\r?\n>\s*([^\r\n]+)/i);
      if (sumMatch) summary = sumMatch[1].trim();

      const skillMatch = content.match(/>\s*-\s*\*\*Skill Asociada\*\*:\s*\[\[?([^\]\r\n]+)\]\]?/i) || content.match(/##\s*Skills de Proyecto[^\r\n]*\r?\n\[\[([^\]]+)\]\]/i);
      if (skillMatch) skill = skillMatch[1].replace(/^\[\[|\]\]$/g, '').trim();

      const taskMatches = content.match(/- \[[ xX]\]/g) || [];
      const pendingTasks = (content.match(/- \[ \]/g) || []).length;
      const completedTasks = (content.match(/- \[[xX]\]/g) || []).length;

      const antipatterns = listProjectAntipatterns(vaultPath, baseName);
      const fileStat = fs.statSync(fp);
      const dateStr = fileStat.mtime.toISOString().split('T')[0];

      results.push({
        name,
        localPath,
        stack,
        summary: summary.slice(0, 160),
        skill: skill !== '—' ? skill : null,
        file: baseName,
        relPath,
        totalTasks: taskMatches.length,
        pendingTasks,
        completedTasks,
        antipatternsCount: antipatterns.length,
        date: dateStr,
      });
    } catch (e) {}
  }
  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}

function getGraphData(vaultPath) {
  const nodes = [];
  const links = [];
  const nodeMap = new Map();
  if (!vaultPath || !fs.existsSync(vaultPath)) return { nodes, links };

  function addNode(id, label, group, relPath) {
    if (!id) return null;
    const key = id.toLowerCase();
    if (!nodeMap.has(key)) {
      const node = { id, label: label || id, group: group || 'default', relPath };
      nodeMap.set(key, node);
      nodes.push(node);
      return node;
    }
    return nodeMap.get(key);
  }

  const fileContents = [];

  // 1. Agent Core (00_Agente)
  const agenteDir = path.join(vaultPath, '00_Agente');
  if (fs.existsSync(agenteDir)) {
    addNode('Hermes Core', 'Hermes Core', 'hub', '00_Agente/SOUL.md');

    for (const item of fs.readdirSync(agenteDir)) {
      const fp = path.join(agenteDir, item);
      if (item.endsWith('.md')) {
        const base = item.replace(/\.md$/, '');
        const relPath = '00_Agente/' + item;
        const isSoul = item.includes('SOUL') || item.includes('USER') || item.includes('Personalidad');
        addNode(base, base, isSoul ? 'soul' : 'memory', relPath);
        try {
          fileContents.push({ id: base, content: fs.readFileSync(fp, 'utf8') });
        } catch (e) {}
      }
    }

    const memDir = path.join(agenteDir, 'Memorias');
    if (fs.existsSync(memDir)) {
      for (const item of fs.readdirSync(memDir)) {
        if (!item.endsWith('.md') || item.startsWith('00')) continue;
        const base = item.replace(/\.md$/, '');
        const relPath = '00_Agente/Memorias/' + item;
        addNode(base, base, 'memory', relPath);
        try {
          fileContents.push({ id: base, content: fs.readFileSync(path.join(memDir, item), 'utf8') });
        } catch (e) {}
      }
    }
  }

  // 2. Skills (01_Skills)
  const skillsDir = path.join(vaultPath, '01_Skills');
  if (fs.existsSync(skillsDir)) {
    for (const item of fs.readdirSync(skillsDir)) {
      if (!item.endsWith('.md') || item.startsWith('00')) continue;
      const base = item.replace(/\.md$/, '');
      const relPath = '01_Skills/' + item;
      addNode(base, base, 'skill', relPath);
      try {
        fileContents.push({ id: base, content: fs.readFileSync(path.join(skillsDir, item), 'utf8') });
      } catch (e) {}
    }
  }

  // 3. Projects (02_Proyectos)
  const proyectosDir = path.join(vaultPath, '02_Proyectos');
  if (fs.existsSync(proyectosDir)) {
    for (const item of fs.readdirSync(proyectosDir)) {
      const fp = path.join(proyectosDir, item);
      const isDir = fs.statSync(fp).isDirectory();
      if (isDir) {
        const archFile = path.join(fp, 'ARCHITECTURE.md');
        if (fs.existsSync(archFile)) {
          const relPath = '02_Proyectos/' + item + '/ARCHITECTURE.md';
          addNode(item, item, 'project', relPath);
          try {
            fileContents.push({ id: item, content: fs.readFileSync(archFile, 'utf8') });
          } catch (e) {}
        }
      } else if (item.endsWith('.md') && !item.startsWith('00')) {
        const base = item.replace(/\.md$/, '');
        const cleanName = base.replace(/^\[Proyecto\]\s*/, '');
        const relPath = '02_Proyectos/' + item;
        addNode(cleanName, cleanName, 'project', relPath);
        nodeMap.set(base.toLowerCase(), nodeMap.get(cleanName.toLowerCase()));
        try {
          fileContents.push({ id: cleanName, content: fs.readFileSync(fp, 'utf8') });
        } catch (e) {}
      }
    }
  }

  // 4. Sessions (03_Sesiones)
  const sesionesDir = path.join(vaultPath, '03_Sesiones');
  if (fs.existsSync(sesionesDir)) {
    for (const item of fs.readdirSync(sesionesDir)) {
      if (!item.endsWith('.md') || item.startsWith('00')) continue;
      const base = item.replace(/\.md$/, '');
      const relPath = '03_Sesiones/' + item;
      addNode(base, base, 'session', relPath);
      try {
        fileContents.push({ id: base, content: fs.readFileSync(path.join(sesionesDir, item), 'utf8') });
      } catch (e) {}
    }
  }

  // Fallback to legacy Antigravity directory if Hermes structure is absent
  const legacyDir = path.join(vaultPath, 'Antigravity');
  if (nodes.length <= 1 && fs.existsSync(legacyDir)) {
    const legacyGroups = [
      { folder: 'Alma', group: 'soul' },
      { folder: 'Skills', group: 'skill' },
      { folder: 'Memoria', group: 'memory' },
      { folder: 'Proyectos', group: 'project' },
      { folder: 'Sesiones', group: 'session' },
    ];
    for (const g of legacyGroups) {
      const d = path.join(legacyDir, g.folder);
      if (!fs.existsSync(d)) continue;
      for (const f of fs.readdirSync(d)) {
        if (!f.endsWith('.md')) continue;
        const base = f.replace(/\.md$/, '');
        const fp = path.join(d, f);
        const relPath = 'Antigravity/' + g.folder + '/' + f;
        addNode(base, base.replace(/^\[Proyecto\]\s*/, ''), g.group, relPath);
        try {
          fileContents.push({ id: base, content: fs.readFileSync(fp, 'utf8') });
        } catch (e) {}
      }
    }
  }

  // Resolve links from wikilinks [[Target]]
  const linkSet = new Set();
  const hubNode = nodeMap.get('hermes core') || nodeMap.get('00 antigravity hub');

  for (const item of fileContents) {
    const matches = item.content.matchAll(/\[\[([^\]|#]+)(?:\|[^\]]+)?\]\]/g);
    for (const m of matches) {
      const targetName = m[1].trim();
      const targetId = targetName.endsWith('.md') ? targetName.slice(0, -3) : targetName;
      const cleanTarget = targetId.replace(/^\[Proyecto\]\s*/, '');
      const resolvedTarget = nodeMap.get(cleanTarget.toLowerCase()) || nodeMap.get(targetId.toLowerCase());
      if (resolvedTarget && resolvedTarget.id !== item.id) {
        const key = item.id + '->' + resolvedTarget.id;
        const revKey = resolvedTarget.id + '->' + item.id;
        if (!linkSet.has(key) && !linkSet.has(revKey)) {
          linkSet.add(key);
          links.push({ source: item.id, target: resolvedTarget.id });
        }
      }
    }
    // Also connect frontmatter project: "<name>" to its project node so clusters stay cohesive
    const fmProj = item.content.match(/^project:\s*["']?([^"'\r\n]+)["']?/m);
    if (fmProj && fmProj[1]) {
      const pNode = nodeMap.get(fmProj[1].trim().toLowerCase());
      if (pNode && pNode.id !== item.id) {
        const key = item.id + '->' + pNode.id;
        const revKey = pNode.id + '->' + item.id;
        if (!linkSet.has(key) && !linkSet.has(revKey)) {
          linkSet.add(key);
          links.push({ source: item.id, target: pNode.id });
        }
      }
    }
  }

  // Link floating root items & unlinked memories/skills to Hub so graph stays cohesive
  if (hubNode) {
    const degree = new Map();
    for (const l of links) {
      degree.set(l.source, (degree.get(l.source) || 0) + 1);
      degree.set(l.target, (degree.get(l.target) || 0) + 1);
    }
    for (const node of nodes) {
      if (node.id === hubNode.id) continue;
      if (node.group === 'soul' || node.group === 'project' || !degree.get(node.id)) {
        const key = hubNode.id + '->' + node.id;
        const revKey = node.id + '->' + hubNode.id;
        if (!linkSet.has(key) && !linkSet.has(revKey)) {
          linkSet.add(key);
          links.push({ source: hubNode.id, target: node.id });
        }
      }
    }
  }

  return { nodes, links };
}

// -------------------------------------------------------------
// MCP Server Safe Management (Zero Collision / Non-Destructive)
// -------------------------------------------------------------

function getMcpStatus(vaultPath) {
  const home = os.homedir();
  const mcpConfigFile = path.join(home, '.gemini', 'config', 'mcp_config.json');
  const serverPath = path.join(home, '.gemini', 'config', 'skills', 'antigravity-obsidian', 'scripts', 'mcp-server.js');
  const targetVault = vaultPath || (getActiveOrConfiguredVault() ? getActiveOrConfiguredVault().path : null);

  let installed = false;
  let enabled = false;
  let otherServers = [];
  let serverConfig = null;

  if (fs.existsSync(mcpConfigFile)) {
    try {
      let raw = fs.readFileSync(mcpConfigFile, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.mcpServers) {
        const keys = Object.keys(parsed.mcpServers);
        otherServers = keys.filter(k => k !== 'antigravity-obsidian');
        if (parsed.mcpServers['antigravity-obsidian']) {
          installed = true;
          serverConfig = parsed.mcpServers['antigravity-obsidian'];
          enabled = serverConfig.disabled !== true;
        }
      }
    } catch (e) {}
  }

  return {
    installed,
    enabled,
    configPath: mcpConfigFile,
    serverPath: serverPath.replace(/\\/g, '/'),
    vaultPath: targetVault ? targetVault.replace(/\\/g, '/') : null,
    otherServers,
    serverConfig,
  };
}

function installMcpServer(vaultPath, options = {}) {
  const home = os.homedir();
  const configDir = path.join(home, '.gemini', 'config');
  const mcpConfigFile = path.join(configDir, 'mcp_config.json');
  const serverPath = path.join(configDir, 'skills', 'antigravity-obsidian', 'scripts', 'mcp-server.js').replace(/\\/g, '/');

  let targetVault = vaultPath;
  if (!targetVault) {
    const v = getActiveOrConfiguredVault();
    targetVault = v ? v.path : '';
  }
  const normalizedVault = (targetVault || '').replace(/\\/g, '/');

  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true });
  }

  let mcpData = { mcpServers: {} };
  if (fs.existsSync(mcpConfigFile)) {
    try {
      let raw = fs.readFileSync(mcpConfigFile, 'utf8').replace(/^\uFEFF/, '');
      mcpData = JSON.parse(raw);
      if (!mcpData || typeof mcpData !== 'object') {
        mcpData = { mcpServers: {} };
      }
      if (!mcpData.mcpServers || typeof mcpData.mcpServers !== 'object') {
        mcpData.mcpServers = {};
      }
      // Backup current configuration
      try {
        fs.copyFileSync(mcpConfigFile, path.join(configDir, 'mcp_config.json.bak'));
      } catch (e) {}
    } catch (err) {
      const corruptBackup = path.join(configDir, `mcp_config.json.corrupt.${Date.now()}`);
      try { fs.copyFileSync(mcpConfigFile, corruptBackup); } catch (e) {}
      mcpData = { mcpServers: {} };
    }
  }

  // Preserve all other MCP servers safely!
  mcpData.mcpServers['antigravity-obsidian'] = {
    command: 'node',
    args: [serverPath],
    env: {
      OBSIDIAN_VAULT_PATH: normalizedVault,
    },
    disabled: false,
  };

  fs.writeFileSync(mcpConfigFile, JSON.stringify(mcpData, null, 2), 'utf8');

  return {
    status: 'ok',
    action: 'installed',
    enabled: true,
    configPath: mcpConfigFile,
    otherServers: Object.keys(mcpData.mcpServers).filter(k => k !== 'antigravity-obsidian'),
    message: 'Servidor MCP de Obsidian instalado y activado en mcp_config.json sin alterar el resto de servidores.',
  };
}

function disableMcpServer() {
  const home = os.homedir();
  const mcpConfigFile = path.join(home, '.gemini', 'config', 'mcp_config.json');

  if (!fs.existsSync(mcpConfigFile)) {
    return { status: 'not_found', message: 'No existe mcp_config.json.' };
  }

  try {
    let raw = fs.readFileSync(mcpConfigFile, 'utf8').replace(/^\uFEFF/, '');
    const mcpData = JSON.parse(raw);
    if (mcpData && mcpData.mcpServers && mcpData.mcpServers['antigravity-obsidian']) {
      try {
        fs.copyFileSync(mcpConfigFile, path.join(path.dirname(mcpConfigFile), 'mcp_config.json.bak'));
      } catch (e) {}
      mcpData.mcpServers['antigravity-obsidian'].disabled = true;
      fs.writeFileSync(mcpConfigFile, JSON.stringify(mcpData, null, 2), 'utf8');
      return {
        status: 'ok',
        action: 'disabled',
        enabled: false,
        message: 'Servidor MCP desactivado correctamente (disabled: true). La IA operará mediante Node CLI como fallback sin MCP.',
      };
    } else {
      return { status: 'not_installed', message: 'El servidor MCP de Obsidian no está configurado en mcp_config.json.' };
    }
  } catch (err) {
    return { status: 'error', error: err.message };
  }
}

function enableMcpServer(vaultPath) {
  const home = os.homedir();
  const mcpConfigFile = path.join(home, '.gemini', 'config', 'mcp_config.json');

  if (!fs.existsSync(mcpConfigFile)) {
    return installMcpServer(vaultPath);
  }

  try {
    let raw = fs.readFileSync(mcpConfigFile, 'utf8').replace(/^\uFEFF/, '');
    const mcpData = JSON.parse(raw);
    if (mcpData && mcpData.mcpServers && mcpData.mcpServers['antigravity-obsidian']) {
      mcpData.mcpServers['antigravity-obsidian'].disabled = false;
      if (vaultPath) {
        if (!mcpData.mcpServers['antigravity-obsidian'].env) {
          mcpData.mcpServers['antigravity-obsidian'].env = {};
        }
        mcpData.mcpServers['antigravity-obsidian'].env.OBSIDIAN_VAULT_PATH = vaultPath.replace(/\\/g, '/');
      }
      fs.writeFileSync(mcpConfigFile, JSON.stringify(mcpData, null, 2), 'utf8');
      return {
        status: 'ok',
        action: 'enabled',
        enabled: true,
        message: 'Servidor MCP activado correctamente en mcp_config.json.',
      };
    } else {
      return installMcpServer(vaultPath);
    }
  } catch (err) {
    return { status: 'error', error: err.message };
  }
}

function uninstallMcpServer() {
  const home = os.homedir();
  const mcpConfigFile = path.join(home, '.gemini', 'config', 'mcp_config.json');

  if (!fs.existsSync(mcpConfigFile)) {
    return { status: 'not_found', message: 'No existe mcp_config.json.' };
  }

  try {
    let raw = fs.readFileSync(mcpConfigFile, 'utf8').replace(/^\uFEFF/, '');
    const mcpData = JSON.parse(raw);
    if (mcpData && mcpData.mcpServers && mcpData.mcpServers['antigravity-obsidian']) {
      try {
        fs.copyFileSync(mcpConfigFile, path.join(path.dirname(mcpConfigFile), 'mcp_config.json.bak'));
      } catch (e) {}
      delete mcpData.mcpServers['antigravity-obsidian'];
      fs.writeFileSync(mcpConfigFile, JSON.stringify(mcpData, null, 2), 'utf8');
      return {
        status: 'ok',
        action: 'uninstalled',
        enabled: false,
        message: 'Servidor MCP eliminado de mcp_config.json manteniendo el resto de servidores intactos. La IA continuará operando vía Node CLI.',
      };
    } else {
      return { status: 'not_installed', message: 'El servidor MCP de Obsidian no figuraba en mcp_config.json.' };
    }
  } catch (err) {
    return { status: 'error', error: err.message };
  }
}

module.exports = {
  syncVaultToKnowledge,
  getAntigravityPaths,
  resolveWorkspaceRoot,
  ensureVaultStructure,
  ensureSoulAndProfile,
  getSoulAndProfile,
  resolvePersonality,
  ensurePersonality,
  getPersonality,
  savePersonality,
  recordUserLearning,
  resolveUserName,
  resolveLanguage,
  syncSkillsToVault,
  syncKnowledgeToVault,
  listNativeKnowledgeItems,
  syncTeamKnowledge,
  consolidateVault,
  compactSkill,
  saveNewMemory,
  saveSkill,
  createSkill,
  editSkill,
  getSkillDetails,
  listAllSkills,
  deleteSkill,
  addSkillScript,
  listRules,
  viewRule,
  syncProject,
  buildRepoMapFast,
  detectWorkspaceStack,
  syncProjectsIndex,
  getProjectsRegistry,
  isProjectRegistered,
  generateHub,
  getVaultStats,
  syncAll,
  resetAllData,
  buildContextManifest,
  getContextManifest,
  triageContext,
  peekMemory,
  catalogContext,
  syncSessionsIndex,
  saveSessionCheckpoint,
  getLastSession,
  listSessions,
  pruneSessions,
  findWorkspaceAgentsSkills,
  addProjectAntipattern,
  removeProjectAntipattern,
  listProjectAntipatterns,
  deleteOrArchiveNote,
  addProjectTask,
  completeProjectTask,
  listProjectTasks,
  listProjects,
  exportVaultEncrypted,
  importVaultEncrypted,
  gitCommitVault,
  getGraphData,
  getMcpStatus,
  installMcpServer,
  disableMcpServer,
  enableMcpServer,
  uninstallMcpServer,
  syncProjectRulesToWorkspace,
  HERMES_USER_MAX_CHARS,
  HERMES_MEMORY_MAX_CHARS,
  updateBoundedMemory,
  getSkill,
  saveHermesSkill,
  sessionRecall,
  compileHermesBootstrap,
  getHermesQuotas,
  migrateToHermes,
  ensureHermesCore,
  sanitizeFilename,
  getProjectContextSnapshot,
  tokenize,
  computeFullBM25,
  writeFileIfChanged,
  parseSkillMd,
  extractMarkdownSection,
  listMarkdownSections,
};
