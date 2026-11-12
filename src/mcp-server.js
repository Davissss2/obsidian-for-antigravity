#!/usr/bin/env node
/**
 * Antigravity <-> Obsidian MCP Server
 * Exposes Obsidian vault tools to Antigravity AI agents via Model Context Protocol (stdio).
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { exec } = require('child_process');
const { detectVaults, getActiveOrConfiguredVault, ensureOrCreateDefaultVault } = require('./vault-detector');
const syncEngine = require('./sync-engine');
const toolsEngine = require('./tools-engine');

// Resolve active vault (auto-detects or auto-provisions seamlessly on any PC)
function getVaultPath() {
  const customPath = process.env.OBSIDIAN_VAULT_PATH;
  const vault = ensureOrCreateDefaultVault(customPath);
  return vault ? vault.path : null;
}

// Tool definitions for MCP
const TOOLS = [
  {
    name: 'obsidian_add_antipattern',
    description: 'Registra un anti-patrón, trampa técnica o error recurrente a evitar para un proyecto en Obsidian y lo sincroniza de inmediato con las reglas obligatorias del workspace (.agents/rules/project-rules.md).',
    inputSchema: {
      type: 'object',
      properties: {
        rule: { type: 'string', description: 'Regla o error prohibido a no repetir (ej: "Nunca reducir el delay anti-ban de escaneo", "No usar toggleChatFocus")' },
        project: { type: 'string', description: 'Nombre del proyecto (opcional, detectado automáticamente)' },
      },
      required: ['rule'],
    },
  },
  {
    name: 'obsidian_list_antipatterns',
    description: 'Lista los anti-patrones y trampas prohibidas registradas para un proyecto.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Nombre del proyecto (opcional)' },
      },
    },
  },
  {
    name: 'obsidian_triage',
    description: 'Triage de ultra-bajo contexto (<100 tokens). Determina si existe una Skill o Memoria previa para una tarea o error sin gastar tokens.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Problema, término técnico, nombre de proyecto o error a consultar' },
      },
      required: ['query'],
    },
  },
  {
    name: 'obsidian_peek',
    description: 'Extrae exclusivamente el resumen y la solución técnica de una nota de memoria, ahorrando el 90% del contexto vs lectura completa.',
    inputSchema: {
      type: 'object',
      properties: {
        noteName: { type: 'string', description: 'Título o nombre de la nota a inspeccionar' },
      },
      required: ['noteName'],
    },
  },
  {
    name: 'obsidian_status',
    description: 'Obtiene el estado de conexión con Obsidian, ruta de la bóveda (vault) activa y estadísticas de memorias y skills sincronizadas.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'obsidian_search',
    description: 'Busca notas, memorias o skills en la bóveda de Obsidian por palabra clave o etiqueta.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Término de búsqueda o palabra clave' },
        folder: { type: 'string', enum: ['Memoria', 'Skills', 'Proyectos', 'Todas'], description: 'Carpeta en la que buscar (por defecto Todas)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'obsidian_read_note',
    description: 'Lee el contenido completo de una nota de Obsidian (por ruta relativa o nombre de nota).',
    inputSchema: {
      type: 'object',
      properties: {
        noteNameOrPath: { type: 'string', description: 'Nombre de la nota (ej: "Latalaya" o "Memoria/Latalaya.md")' },
      },
      required: ['noteNameOrPath'],
    },
  },
  {
    name: 'obsidian_save_memory',
    description: 'Guarda una nueva memoria, lección aprendida, solución técnica o contexto en Obsidian (y en la base de conocimiento de Antigravity).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Título claro de la memoria o solución técnica' },
        content: { type: 'string', description: 'Contenido detallado en formato Markdown' },
        summary: { type: 'string', description: 'Resumen conciso de 1-2 frases' },
        category: { type: 'string', description: 'Categoría (ej: arquitectura, bugfix, backend, frontend)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Lista de etiquetas (ej: ["nodejs", "prestashop"])' },
        relatedSkills: { type: 'array', items: { type: 'string' }, description: 'Nombres de skills relacionadas' },
        project: { type: 'string', description: 'Nombre del proyecto vinculado' },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'obsidian_save_skill',
    description: 'Registra o actualiza una skill: escribe el SKILL.md operativo en Antigravity y su ficha documental vinculada en el Vault de Obsidian. Permite categorizar como "global" (general para todos los proyectos, ej: roblox, docker) o "project" (local de este proyecto).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Identificador único de la skill en minúsculas y guiones (ej: roblox, flutter, tailwind)' },
        description: { type: 'string', description: 'Descripción clara de las capacidades técnicas de la skill' },
        instructions: { type: 'string', description: 'Instrucciones completas en formato Markdown para el agente' },
        scope: {
          type: 'string',
          enum: ['global', 'project'],
          description: 'Categorización de ámbito: "global" (general, disponible en TODOS los proyectos y carpetas) o "project" (local, exclusiva del workspace actual). Por defecto "global".',
        },
        triggers: {
          type: 'array',
          items: { type: 'string' },
          description: 'Palabras clave o frases activadoras para que el modelo sepa cuándo leer y utilizar esta skill (ej: ["roblox", "juego de roblox", "luau"]).',
        },
      },
      required: ['name', 'description', 'instructions'],
    },
  },
  {
    name: 'obsidian_sync_all',
    description: 'Ejecuta una sincronización completa de todas las skills, memorias y proyectos entre Antigravity y Obsidian.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'obsidian_session_save',
    description: 'Guarda un checkpoint de sesión o hito de trabajo en el Daily Log del proyecto en Obsidian (Antigravity/Sesiones/YYYY-MM-DD - Proyecto.md).',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Nombre del proyecto de trabajo' },
        summary: { type: 'string', description: 'Resumen conciso del hito o tarea completada' },
        content: { type: 'string', description: 'Detalles técnicos, archivos modificados y decisiones tomadas' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Etiquetas opcionales' },
      },
      required: ['summary'],
    },
  },
  {
    name: 'obsidian_session_last',
    description: 'Recupera el último hito o sesión de trabajo registrada para un proyecto para recordar contexto previo sin quemar tokens.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Nombre del proyecto a consultar (opcional)' },
      },
    },
  },
  {
    name: 'obsidian_session_list',
    description: 'Lista los checkpoints y sesiones de trabajo recientes del vault.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Número máximo de sesiones a retornar (por defecto 10)' },
      },
    },
  },
  {
    name: 'obsidian_session_prune',
    description: 'Poda y elimina sesiones obsoletas, logs antiguos (>30 días) o carpetas de prueba del vault manteniendo únicamente los últimos hitos relevantes por proyecto.',
    inputSchema: {
      type: 'object',
      properties: {
        max_days: { type: 'number', description: 'Días máximos de antigüedad a conservar (por defecto 30)' },
        keep_per_project: { type: 'number', description: 'Número mínimo de sesiones recientes a mantener por proyecto (por defecto 3)' },
        dry_run: { type: 'boolean', description: 'Si es true, solo simula y lista los ficheros sin eliminarlos' },
      },
    },
  },
  {
    name: 'obsidian_learn',
    description: 'Registra un hábito, preferencia o regla de trabajo del usuario. Si incluye [Proyecto] o project, se almacena exclusivamente en el dossier del proyecto.',
    inputSchema: {
      type: 'object',
      properties: {
        habit: { type: 'string', description: 'Preferencia, hábito técnico o condición obligatoria aprendida' },
        project: { type: 'string', description: 'Proyecto específico al que aplica (opcional)' },
      },
      required: ['habit'],
    },
  },
  {
    name: 'obsidian_open_note',
    description: 'Abre una nota directamente en la ventana de la aplicación de escritorio Obsidian del usuario.',
    inputSchema: {
      type: 'object',
      properties: {
        notePath: { type: 'string', description: 'Ruta relativa o nombre de la nota a abrir en Obsidian' },
      },
      required: ['notePath'],
    },
  },
  // Hermes Closed Learning Loop Tools (Nous Research Architecture)
  {
    name: 'memory_update',
    description: 'Actualiza la memoria acotada (Bounded Memory) de Hermes en 00_Agente/ (USER.md máx 1500 chars, MEMORY.md máx 2500 chars). Si excede la cuota permitida, rechaza la operación con error de cuota intencionado para forzar al modelo a podar, fusionar o eliminar hechos obsoletos.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['USER.md', 'MEMORY.md'], description: 'Destino a actualizar ("USER.md" para preferencias o "MEMORY.md" para hechos del entorno)' },
        operation: { type: 'string', enum: ['append', 'replace', 'prune'], description: 'Operación: "append" (añadir hecho), "replace" (reemplazar) o "prune" (condensación/poda)' },
        content: { type: 'string', description: 'Contenido nuevo o versión condensada y podada' },
      },
      required: ['target', 'operation', 'content'],
    },
  },
  {
    name: 'skill_get',
    description: 'Lee el contenido completo y procedimiento operativo de una skill viva (playbook versionado) desde 01_Skills/.',
    inputSchema: {
      type: 'object',
      properties: {
        skill_name: { type: 'string', description: 'Nombre de la skill a consultar (ej: ssh_sudo_paramiko, build_docker_ssh)' },
      },
      required: ['skill_name'],
    },
  },
  {
    name: 'skill_save',
    description: 'Crea o auto-repara una habilidad procedural viva en 01_Skills/. Si ya existía, incrementa la versión e incorpora los nuevos aprendizajes y edge cases corregidos.',
    inputSchema: {
      type: 'object',
      properties: {
        skill_name: { type: 'string', description: 'Nombre de la skill en snake_case o kebab-case' },
        content: { type: 'string', description: 'Contenido completo en Markdown con Procedimiento Operativo y Errores Conocidos y Corrección' },
        version_bump: { type: 'boolean', description: 'Si es true, incrementa la versión menor (ej: 1.1 -> 1.2)' },
        triggers: { type: 'array', items: { type: 'string' }, description: 'Palabras clave activadoras (opcional)' },
      },
      required: ['skill_name', 'content'],
    },
  },
  {
    name: 'session_recall',
    description: 'Búsqueda por texto rápido sobre la carpeta 03_Sesiones/ y Trajectories para recuperar detalles de chats antiguos sin saturar el contexto.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Término, error o proyecto a buscar en las sesiones anteriores' },
        limit: { type: 'number', description: 'Número máximo de resultados (por defecto 5)' },
      },
      required: ['query'],
    },
  },
  // Aliases for obsidian_ prefix
  {
    name: 'obsidian_memory_update',
    description: 'Alias para memory_update.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['USER.md', 'MEMORY.md'] },
        operation: { type: 'string', enum: ['append', 'replace', 'prune'] },
        content: { type: 'string' },
      },
      required: ['target', 'operation', 'content'],
    },
  },
  {
    name: 'obsidian_skill_get',
    description: 'Alias para skill_get.',
    inputSchema: {
      type: 'object',
      properties: {
        skill_name: { type: 'string' },
      },
      required: ['skill_name'],
    },
  },
  {
    name: 'obsidian_skill_save',
    description: 'Alias para skill_save.',
    inputSchema: {
      type: 'object',
      properties: {
        skill_name: { type: 'string' },
        content: { type: 'string' },
        version_bump: { type: 'boolean' },
      },
      required: ['skill_name', 'content'],
    },
  },
  {
    name: 'obsidian_session_recall',
    description: 'Alias para session_recall.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['query'],
    },
  },
  // AI Dynamic Tools (GitHub Installer, Custom Tool Creator, Runner & Manager)
  {
    name: 'obsidian_tool_create',
    description: 'Crea una herramienta personalizada para la IA (nombre, comando, descripción) proporcionada por el usuario o interfaz.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Nombre o identificador de la herramienta' },
        description: { type: 'string', description: 'Descripción clara de la herramienta' },
        command: { type: 'string', description: 'Comando o script ejecutable para la herramienta' },
        type: { type: 'string', enum: ['cli', 'script'], description: 'Tipo de herramienta (por defecto cli)' }
      },
      required: ['name', 'description']
    }
  },
  {
    name: 'tool_create',
    description: 'Alias para obsidian_tool_create.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Nombre de la herramienta' },
        description: { type: 'string', description: 'Descripción de la herramienta' },
        command: { type: 'string', description: 'Comando ejecutable' },
        type: { type: 'string', description: 'Tipo de herramienta' }
      },
      required: ['name', 'description']
    }
  },
  {
    name: 'obsidian_tool_install',
    description: 'Instala de forma autónoma una herramienta para la IA a partir de un repositorio de GitHub (ej: https://github.com/user/repo o user/repo). Clona el repositorio, detecta si es servidor MCP, Skill de Antigravity o CLI, instala dependencias con npm/pip, lo registra en mcp_config.json y genera su nota en Obsidian.',
    inputSchema: {
      type: 'object',
      properties: {
        repoUrl: { type: 'string', description: 'URL del repositorio de GitHub (ej: https://github.com/owner/repo o owner/repo)' },
        name: { type: 'string', description: 'Nombre identificador opcional para la herramienta' },
        description: { type: 'string', description: 'Descripción opcional de las funciones de la herramienta' }
      },
      required: ['repoUrl']
    }
  },
  {
    name: 'tool_install',
    description: 'Alias para obsidian_tool_install.',
    inputSchema: {
      type: 'object',
      properties: {
        repoUrl: { type: 'string', description: 'URL del repositorio de GitHub' },
        name: { type: 'string', description: 'Nombre opcional' },
        description: { type: 'string', description: 'Descripción opcional' }
      },
      required: ['repoUrl']
    }
  },
  {
    name: 'obsidian_tool_list',
    description: 'Lista todas las herramientas de IA disponibles e instaladas (búsqueda web, scraper, servidores MCP y herramientas CLI de GitHub).',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'tool_list',
    description: 'Alias para obsidian_tool_list.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'obsidian_tool_run',
    description: 'Ejecuta una herramienta de IA instalada previamente con sus argumentos correspondientes.',
    inputSchema: {
      type: 'object',
      properties: {
        toolName: { type: 'string', description: 'Nombre o id de la herramienta a ejecutar' },
        args: { type: 'array', items: { type: 'string' }, description: 'Argumentos o parámetros para la herramienta' }
      },
      required: ['toolName']
    }
  },
  {
    name: 'tool_run',
    description: 'Alias para obsidian_tool_run.',
    inputSchema: {
      type: 'object',
      properties: {
        toolName: { type: 'string', description: 'Nombre de la herramienta' },
        args: { type: 'array', items: { type: 'string' }, description: 'Argumentos' }
      },
      required: ['toolName']
    }
  },
  {
    name: 'obsidian_tool_uninstall',
    description: 'Desinstala una herramienta de IA previamente instalada desde GitHub y limpia sus registros.',
    inputSchema: {
      type: 'object',
      properties: {
        toolName: { type: 'string', description: 'Nombre de la herramienta a desinstalar' }
      },
      required: ['toolName']
    }
  },
];

// Tool Executors
async function executeTool(name, args) {
  const vaultPath = getVaultPath();
  if (!vaultPath) {
    return {
      isError: true,
      content: [{ type: 'text', text: 'Error: No se encontró ningún Vault de Obsidian activo en el sistema. Asegúrate de tener Obsidian instalado y una bóveda creada.' }],
    };
  }

  try {
    switch (name) {
    case 'obsidian_add_antipattern': {
      const pName = args.project || (syncEngine.detectWorkspaceStack(process.cwd()).name);
      const result = syncEngine.addProjectAntipattern(vaultPath, pName, args.rule);
      return {
        content: [{
          type: 'text',
          text: result.error
            ? `Error: ${result.error}`
            : `Anti-patron registrado en Obsidian y sincronizado en .agents/rules/project-rules.md para "${pName}":\n- PROHIBIDO: ${args.rule}`,
        }],
      };
    }

    case 'obsidian_list_antipatterns': {
      const pName = args.project || (syncEngine.detectWorkspaceStack(process.cwd()).name);
      const list = syncEngine.listProjectAntipatterns(vaultPath, pName);
      return {
        content: [{
          type: 'text',
          text: list.length > 0
            ? `Anti-patrones registrados para "${pName}":\n${list.map(r => `- ${r}`).join('\n')}`
            : `No hay anti-patrones registrados aún para "${pName}".`,
        }],
      };
    }

      case 'obsidian_triage': {
        const result = syncEngine.triageContext(vaultPath, args.query);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(result, null, 2),
          }],
        };
      }

      case 'obsidian_peek': {
        const result = syncEngine.peekMemory(vaultPath, args.noteName);
        if (result.error) {
          return { isError: true, content: [{ type: 'text', text: result.error }] };
        }
        return {
          content: [{
            type: 'text',
            text: `# ${result.title} [${result.category.toUpperCase()}]\n> **Resumen:** ${result.summary}\n\n### Solución:\n${result.solution}`,
          }],
        };
      }

      case 'obsidian_status': {
        const stats = syncEngine.getVaultStats(vaultPath);
        const vaultName = path.basename(vaultPath);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              connected: true,
              vaultName,
              vaultPath,
              stats,
            }, null, 2),
          }],
        };
      }

      case 'obsidian_search': {
        const query = (args.query || '').toLowerCase();
        const folder = args.folder && args.folder !== 'Todas' ? args.folder : null;
        const baseSearchDir = folder 
          ? path.join(vaultPath, folder)
          : vaultPath;

        if (!fs.existsSync(baseSearchDir)) {
          return { content: [{ type: 'text', text: 'No se encontraron notas en la ubicación especificada.' }] };
        }

        const matches = [];
        function scan(dir) {
          for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
            const fullPath = path.join(dir, item.name);
            if (item.isDirectory()) {
              scan(fullPath);
            } else if (item.isFile() && item.name.endsWith('.md')) {
              const content = fs.readFileSync(fullPath, 'utf8');
              if (item.name.toLowerCase().includes(query) || content.toLowerCase().includes(query)) {
                const relPath = path.relative(vaultPath, fullPath);
                matches.push({
                  title: item.name.replace(/\.md$/, ''),
                  path: relPath,
                  preview: content.slice(0, 200).replace(/\r?\n/g, ' '),
                });
              }
            }
          }
        }
        scan(baseSearchDir);

        return {
          content: [{
            type: 'text',
            text: matches.length > 0
              ? JSON.stringify(matches.slice(0, 10), null, 2)
              : `No se encontraron notas que coincidan con "${args.query}".`,
          }],
        };
      }

      case 'obsidian_read_note': {
        let noteName = args.noteNameOrPath.trim();
        if (!noteName.endsWith('.md')) noteName += '.md';

        // Try direct relative path
        let targetFile = path.join(vaultPath, noteName);
        if (!fs.existsSync(targetFile)) {
          // Try under Antigravity
          targetFile = path.join(vaultPath, 'Antigravity', noteName);
        }
        if (!fs.existsSync(targetFile)) {
          // Search recursively
          let found = null;
          function find(dir) {
            for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
              const fp = path.join(dir, f.name);
              if (f.isDirectory()) find(fp);
              else if (f.name.toLowerCase() === path.basename(noteName).toLowerCase()) {
                found = fp;
                break;
              }
            }
          }
          find(vaultPath);
          targetFile = found;
        }

        if (!targetFile || !fs.existsSync(targetFile)) {
          return {
            isError: true,
            content: [{ type: 'text', text: `Nota no encontrada: ${args.noteNameOrPath}` }],
          };
        }

        const noteContent = fs.readFileSync(targetFile, 'utf8');
        return {
          content: [{ type: 'text', text: noteContent }],
        };
      }

      case 'obsidian_save_memory': {
        const result = syncEngine.saveNewMemory(vaultPath, args);
        syncEngine.generateHub(vaultPath, process.cwd());
        return {
          content: [{
            type: 'text',
            text: `✅ Memoria "${result.title}" guardada exitosamente en Obsidian:\n${result.path}`,
          }],
        };
      }

      case 'obsidian_save_skill': {
        const result = syncEngine.saveSkill(vaultPath, {
          name: args.name,
          description: args.description,
          instructions: args.instructions,
          scope: args.scope || 'global',
          triggers: args.triggers,
        });
        syncEngine.syncSkillsToVault(vaultPath, process.cwd());
        syncEngine.generateHub(vaultPath, process.cwd());
        const scopeLabel = (args.scope || 'global') === 'project' ? 'local de este proyecto (.agents/skills/)' : 'global (disponible en TODOS los proyectos en ~/.gemini/config/skills/)';
        return {
          content: [{
            type: 'text',
            text: `Skill "${result.name}" guardada y categorizada como ${scopeLabel}. Ficha vinculada en Obsidian y ejecutable disponible en Antigravity.`,
          }],
        };
      }

      case 'obsidian_sync_all': {
        const result = syncEngine.syncAll(vaultPath, process.cwd());
        return {
          content: [{
            type: 'text',
            text: `Sincronizacion completa con Obsidian finalizada:\n- Skills sincronizadas: ${result.skillsCount}\n- Memorias sincronizadas: ${result.memoriesCount}\n- Hub actualizado: ${result.hub}`,
          }],
        };
      }

      case 'obsidian_session_save': {
        const pName = args.project || path.basename(process.cwd());
        const result = syncEngine.saveSessionCheckpoint(vaultPath, {
          project: pName,
          summary: args.summary,
          content: args.content,
          tags: args.tags,
        });
        const dateStr = new Date().toISOString().split('T')[0];
        const safeP = (pName || 'General').replace(/[\/:*?"<>|\\]/g, '-').trim();
        return {
          content: [{
            type: 'text',
            text: `Checkpoint guardado exitosamente en Daily Log de ${pName}:\nAntigravity/Sesiones/${dateStr} - ${safeP}.md\nResumen: ${args.summary}`,
          }],
        };
      }

      case 'obsidian_session_last': {
        const pName = args.project || '';
        const sesFolder = path.join(vaultPath, '03_Sesiones');
        if (!fs.existsSync(sesFolder)) {
          return { content: [{ type: 'text', text: 'No hay sesiones registradas.' }] };
        }
        const files = fs.readdirSync(sesFolder).filter(f => f.endsWith('.md') && !f.startsWith('00'));
        const list = [];
        for (const f of files) {
          try {
            const fp = path.join(sesFolder, f);
            const c = fs.readFileSync(fp, 'utf8');
            let proj = '';
            const mP = c.match(/^project:\s*["']?([^"'\r\n]+)["']?/m);
            if (mP) proj = mP[1].trim();
            if (pName && proj.toLowerCase() !== pName.toLowerCase() && !f.toLowerCase().includes(pName.toLowerCase())) continue;
            const stat = fs.statSync(fp);
            list.push({ file: f, path: fp, content: c, mtime: stat.mtimeMs, project: proj });
          } catch (e) {}
        }
        list.sort((a, b) => b.mtime - a.mtime);
        if (list.length === 0) {
          return { content: [{ type: 'text', text: `Sin sesiones previas para ${pName || 'este workspace'}.` }] };
        }
        const latest = list[0];
        const milestones = [];
        const mRegex = /##\s*(\d{2}:\d{2})\s*[—–-]\s*([^\r\n]+)\r?\n([\s\S]*?)(?=(?:\r?\n##\s*\d{2}:\d{2}\s*[—–-])|(?:\r?\n---)|$)/g;
        let mMatch;
        while ((mMatch = mRegex.exec(latest.content)) !== null) {
          milestones.push({ time: mMatch[1], summary: mMatch[2].trim(), details: mMatch[3].trim() });
        }
        let summary = '';
        let details = '';
        if (milestones.length > 0) {
          const lastM = milestones[milestones.length - 1];
          summary = lastM.summary;
          details = lastM.details;
        } else {
          const mSum = latest.content.match(/>\s*\[!NOTE\]\s*\*\*(?:Último Hito|Resumen)[^\r\n]*\*\*\r?\n>\s*([^\r\n]+)/i)
            || latest.content.match(/^summary:\s*["']?([^"'\r\n]+)["']?/m);
          summary = mSum ? mSum[1].trim() : 'Sin resumen';
          const mWork = latest.content.match(/##\s*Trabajo Realizado y Decisiones Técnicas[^\r\n]*\r?\n([\s\S]*?)(?:---|\n##|$)/i);
          details = mWork ? mWork[1].trim() : '';
        }
        return {
          content: [{
            type: 'text',
            text: `[SESION PREVIA: ${latest.project || 'General'}]\nResumen: ${summary}\n\nDetalles:\n${details}`,
          }],
        };
      }

      case 'obsidian_session_list': {
        const { sessions } = syncEngine.syncSessionsIndex(vaultPath);
        const limit = args.limit || 10;
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({ total: sessions.length, sessions: sessions.slice(0, limit) }, null, 2),
          }],
        };
      }

      case 'obsidian_session_prune':
      case 'session_prune': {
        const result = syncEngine.pruneSessions(vaultPath, {
          maxDays: args.max_days,
          keepPerProject: args.keep_per_project,
          dryRun: args.dry_run
        });
        return {
          content: [{
            type: 'text',
            text: result.dryRun
              ? `[SIMULACIÓN DE PODA]:\n- Sesiones candidatas a eliminar: ${result.prunedCount}\n- Sesiones a conservar: ${result.keptCount}`
              : `Poda de sesiones completada:\n- Eliminadas ${result.prunedCount} sesiones obsoletas.\n- Conservadas ${result.keptCount} sesiones activas en el vault.`
          }],
        };
      }

      case 'obsidian_learn': {
        const habit = args.habit || '';
        let project = args.project || null;
        if (!project) {
          const projTagMatch = habit.match(/^\[([a-zA-Z0-9_\-.]+)\]/);
          if (projTagMatch) project = projTagMatch[1];
        }
        const isGlobal = !project || project.toLowerCase() === 'global';
        const now = new Date().toISOString().split('T')[0];
        const entry = `- \`[${now}]\` ${habit}`;
        let target = '';

        if (isGlobal) {
          const userFile = path.join(vaultPath, '00_Agente', 'USER.md');
          if (fs.existsSync(userFile)) {
            let uContent = fs.readFileSync(userFile, 'utf8');
            if (uContent.includes('## 4. Aprendizajes y Preferencias Dinámicas Acumuladas')) {
              uContent = uContent.replace('## 4. Aprendizajes y Preferencias Dinámicas Acumuladas', `## 4. Aprendizajes y Preferencias Dinámicas Acumuladas\n${entry}`);
            } else {
              uContent += `\n## 4. Aprendizajes y Preferencias Dinámicas Acumuladas\n${entry}\n`;
            }
            fs.writeFileSync(userFile, uContent, 'utf8');
          }
          target = '00 Perfil de Usuario.md';
        } else {
          const projDir = path.join(vaultPath, '02_Proyectos');
          if (!fs.existsSync(projDir)) fs.mkdirSync(projDir, { recursive: true });
          const projFile = path.join(projDir, `${project}.md`);
          if (fs.existsSync(projFile)) {
            let pContent = fs.readFileSync(projFile, 'utf8');
            const h = '## Reglas y Condiciones Obligatorias del Proyecto';
            if (pContent.includes(h)) {
              pContent = pContent.replace(h, `${h}\n${entry}`);
            } else {
              const splitIdx = pContent.lastIndexOf('---');
              if (splitIdx !== -1) pContent = pContent.slice(0, splitIdx) + `${h}\n${entry}\n\n` + pContent.slice(splitIdx);
              else pContent += `\n${h}\n${entry}\n`;
            }
            fs.writeFileSync(projFile, pContent, 'utf8');
            try {
              syncEngine.syncProjectRulesToWorkspace(vaultPath, process.cwd(), project);
            } catch (e) {}
          }
          target = `Antigravity/Proyectos/${project}.md`;
        }
        return {
          content: [{
            type: 'text',
            text: `Aprendizaje asimilado y persistido en ${target}:\n${entry}`,
          }],
        };
      }

      case 'obsidian_open_note': {
        const vaultName = path.basename(vaultPath);
        const encodedVault = encodeURIComponent(vaultName);
        let note = args.notePath.replace(/\\/g, '/');
        if (note.endsWith('.md')) note = note.slice(0, -3);
        const encodedFile = encodeURIComponent(note);
        const uri = `obsidian://open?vault=${encodedVault}&file=${encodedFile}`;

        if (process.platform === 'win32') {
          exec(`start "" "${uri}"`);
        } else if (process.platform === 'darwin') {
          exec(`open "${uri}"`);
        } else {
          exec(`xdg-open "${uri}"`);
        }

        return {
          content: [{ type: 'text', text: `Nota abierta en la app Obsidian: ${uri}` }],
        };
      }

      case 'memory_update':
      case 'obsidian_memory_update': {
        const result = syncEngine.updateBoundedMemory(vaultPath, args.target, args.operation, args.content);
        if (result.isError) {
          return {
            isError: true,
            content: [{
              type: 'text',
              text: `${result.error}\n\n[CONTEXT FOR CONDENSATION / PRUNING]:\nCurrent characters: ${result.current_chars || 0}/${result.limit}\nAttempted: ${result.attempted_chars || 0} chars (Overflow: +${result.overflow || 0})\n\nCurrent content in ${result.target || args.target}:\n"""\n${result.current_content || ''}\n"""\n\n${result.instruction || 'Condense and prune obsolete facts, then call memory_update with operation="replace" (or "prune").'}`
            }],
          };
        }
        return {
          content: [{
            type: 'text',
            text: result.message,
          }],
        };
      }

      case 'skill_get':
      case 'obsidian_skill_get': {
        const sName = args.skill_name || args.skillName || args.name;
        const result = syncEngine.getSkill(vaultPath, sName);
        if (result.isError) {
          return { isError: true, content: [{ type: 'text', text: result.error }] };
        }
        return {
          content: [{
            type: 'text',
            text: result.content,
          }],
        };
      }

      case 'skill_save':
      case 'obsidian_skill_save': {
        const result = syncEngine.saveHermesSkill(vaultPath, {
          skill_name: args.skill_name || args.skillName || args.name,
          content: args.content,
          version_bump: args.version_bump !== undefined ? args.version_bump : args.versionBump,
          triggers: args.triggers,
        });
        if (result.isError) {
          return { isError: true, content: [{ type: 'text', text: result.error }] };
        }
        return {
          content: [{
            type: 'text',
            text: result.message || `Skill "${result.skillName}" guardada en 01_Skills/ (v${result.version}).`,
          }],
        };
      }

      case 'session_recall':
      case 'obsidian_session_recall': {
        const result = syncEngine.sessionRecall(vaultPath, args.query, args.limit || 5);
        if (result.isError) {
          return { isError: true, content: [{ type: 'text', text: result.error }] };
        }
        const matchesText = result.results.length > 0
          ? result.results.map((r, i) => `${i + 1}. [[${r.file}]] (${r.path})\n   ${r.snippet}`).join('\n\n')
          : `Sin coincidencias en 03_Sesiones/ para "${args.query}".`;
        return {
          content: [{
            type: 'text',
            text: `[SESSION RECALL: "${result.query}" - ${result.count} coincidencias]\n\n${matchesText}`,
          }],
        };
      }

      case 'obsidian_tool_create':
      case 'tool_create': {
        const res = toolsEngine.createTool({
          name: args.name,
          description: args.description,
          command: args.command,
          type: args.type || 'cli',
        }, vaultPath);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(res, null, 2),
          }],
        };
      }


      case 'obsidian_tool_install':
      case 'tool_install': {
        const repoUrl = args.repoUrl || args.url;
        const res = await toolsEngine.installFromGithub(repoUrl, {
          name: args.name,
          description: args.description,
        }, vaultPath);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(res, null, 2),
          }],
        };
      }

      case 'obsidian_tool_list':
      case 'tool_list': {
        const res = toolsEngine.listTools(vaultPath);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(res, null, 2),
          }],
        };
      }

      case 'obsidian_tool_run':
      case 'tool_run': {
        const tName = args.toolName || args.name;
        const tArgs = args.args || [];
        const res = await toolsEngine.runTool(tName, tArgs);
        return {
          content: [{
            type: 'text',
            text: typeof res === 'string' ? res : JSON.stringify(res, null, 2),
          }],
        };
      }

      case 'obsidian_tool_uninstall':
      case 'tool_uninstall': {
        const tName = args.toolName || args.name;
        const res = toolsEngine.uninstallTool(tName, vaultPath);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(res, null, 2),
          }],
        };
      }

      default:
        return {
          isError: true,
          content: [{ type: 'text', text: `Herramienta desconocida: ${name}` }],
        };
    }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Error ejecutando ${name}: ${err.message}` }],
    };
  }
}

// Stdio JSON-RPC Loop
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false,
});

rl.on('line', async (line) => {
  if (!line || !line.trim()) return;

  let request;
  try {
    request = JSON.parse(line.trim());
  } catch (err) {
    return;
  }

  const { id, method, params } = request;

  if (method === 'initialize') {
    const response = {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: 'antigravity-obsidian-mcp',
          version: '1.0.0',
        },
      },
    };
    process.stdout.write(JSON.stringify(response) + '\n');
    return;
  }

  if (method === 'notifications/initialized') {
    return;
  }

  if (method === 'tools/list') {
    const response = {
      jsonrpc: '2.0',
      id,
      result: {
        tools: TOOLS,
      },
    };
    process.stdout.write(JSON.stringify(response) + '\n');
    return;
  }

  if (method === 'tools/call') {
    const { name, arguments: toolArgs } = params || {};
    const result = await executeTool(name, toolArgs || {});
    const response = {
      jsonrpc: '2.0',
      id,
      result,
    };
    process.stdout.write(JSON.stringify(response) + '\n');
    return;
  }

  if (id !== undefined) {
    const response = {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Método no soportado: ${method}`,
      },
    };
    process.stdout.write(JSON.stringify(response) + '\n');
  }
});
