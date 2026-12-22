#!/usr/bin/env node
/**
 * Antigravity <-> Obsidian Bridge CLI
 * Interfaz de línea de comandos para que las Skills de Antigravity
 * interactúen con Obsidian sin necesidad de servidores MCP.
 */

const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { detectVaults, getActiveOrConfiguredVault, ensureOrCreateDefaultVault } = require('./vault-detector');
const syncEngine = require('./sync-engine');

function getVault() {
  const custom = process.env.OBSIDIAN_VAULT_PATH;
  const vault = ensureOrCreateDefaultVault(custom);
  if (!vault || !vault.path || !fs.existsSync(vault.path)) {
    console.error(JSON.stringify({ error: 'No se encontró ningún Vault de Obsidian activo en el sistema.' }));
    process.exit(1);
  }
  return vault;
}

const [,, cmd, ...args] = process.argv;

function parseNamedArgs(argvList) {
  const params = {};
  for (let i = 0; i < argvList.length; i++) {
    const item = argvList[i];
    if (item.startsWith('--')) {
      const key = item.slice(2);
      const next = argvList[i + 1];
      if (next && !next.startsWith('--')) {
        params[key] = next;
        i++;
      } else {
        params[key] = true;
      }
    }
  }
  return params;
}

async function main() {
  const vault = getVault();
  const vaultPath = vault.path;

  switch (cmd) {
    case 'status': {
      const stats = syncEngine.getVaultStats(vaultPath);
      console.log(JSON.stringify({
        status: 'ok',
        vaultName: vault.name,
        vaultPath: vault.path,
        stats,
      }, null, 2));
      break;
    }

    case 'sync': {
      const workspaceRoot = process.cwd();
      const result = syncEngine.syncAll(vaultPath, workspaceRoot);
      console.log(JSON.stringify({
        status: 'ok',
        message: 'Sincronización completa finalizada',
        result,
      }, null, 2));
      break;
    }

    case 'reset': {
      const workspaceRoot = process.cwd();
      const result = syncEngine.resetAllData(vaultPath, workspaceRoot);
      console.log(JSON.stringify({
        status: 'ok',
        message: 'Reinicio de datos completado. Se borraron memorias y se empezará de cero.',
        result,
      }, null, 2));
      break;
    }

    case 'search': {
      const query = (args[0] || '').toLowerCase();
      const baseDir = vaultPath;
      const results = [];

      function scan(dir) {
        if (!fs.existsSync(dir)) return;
        for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
          const fp = path.join(dir, item.name);
          if (item.isDirectory()) scan(fp);
          else if (item.isFile() && item.name.endsWith('.md')) {
            const content = fs.readFileSync(fp, 'utf8');
            if (item.name.toLowerCase().includes(query) || content.toLowerCase().includes(query)) {
              results.push({
                name: item.name.replace(/\.md$/, ''),
                relative: path.relative(vaultPath, fp).replace(/\\/g, '/'),
                preview: content.slice(0, 180).replace(/\r?\n/g, ' '),
              });
            }
          }
        }
      }

      scan(baseDir);
      console.log(JSON.stringify(results.slice(0, 10), null, 2));
      break;
    }

    case 'read': {
      const target = args[0];
      if (!target) {
        console.error(JSON.stringify({ error: 'Debes especificar el nombre o ruta de la nota.' }));
        process.exit(1);
      }
      let foundPath = null;
      let cleanTarget = target.endsWith('.md') ? target : target + '.md';

      function searchNote(dir) {
        if (!fs.existsSync(dir)) return;
        for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
          const fp = path.join(dir, item.name);
          if (item.isDirectory()) searchNote(fp);
          else if (item.isFile() && item.name.toLowerCase() === path.basename(cleanTarget).toLowerCase()) {
            foundPath = fp;
            return;
          }
        }
      }

      searchNote(vaultPath);

      if (!foundPath || !fs.existsSync(foundPath)) {
        console.error(JSON.stringify({ error: `Nota no encontrada: ${target}` }));
        process.exit(1);
      }

      console.log(fs.readFileSync(foundPath, 'utf8'));
      break;
    }

    case 'save':
    case 'save-memory': {
      const params = parseNamedArgs(args);
      if (!params.title || !params.content) {
        console.error(JSON.stringify({ error: 'Se requiere --title y --content' }));
        process.exit(1);
      }

      const tags = params.tags ? params.tags.split(',').map(t => t.trim()) : ['antigravity/memoria'];
      const relatedSkills = params.skills ? params.skills.split(',').map(s => s.trim()) : [];

      const saved = syncEngine.saveNewMemory(vaultPath, {
        title: params.title,
        content: params.content,
        summary: params.summary || params.title,
        category: params.category || 'general',
        tags,
        relatedSkills,
        project: params.project || null,
      });

      syncEngine.generateHub(vaultPath, process.cwd());
      console.log(JSON.stringify({ status: 'ok', memory: saved }, null, 2));
      break;
    }

    case 'save-skill': {
      const params = parseNamedArgs(args);
      if (!params.name || !params.instructions) {
        console.error(JSON.stringify({ error: 'Se requiere --name e --instructions' }));
        process.exit(1);
      }

      const saved = syncEngine.saveSkill(vaultPath, {
        name: params.name,
        description: params.description || '',
        instructions: params.instructions,
      });

      syncEngine.syncSkillsToVault(vaultPath, process.cwd());
      syncEngine.generateHub(vaultPath, process.cwd());
      console.log(JSON.stringify({ status: 'ok', skill: saved }, null, 2));
      break;
    }

    case 'open': {
      const note = args[0] || '00_Agente/SOUL';
      const cleanNote = note.endsWith('.md') ? note.slice(0, -3) : note;
      const vaultName = encodeURIComponent(vault.name);
      const notePath = encodeURIComponent(cleanNote.replace(/\\/g, '/'));
      const uri = `obsidian://open?vault=${vaultName}&file=${notePath}`;

      if (process.platform === 'win32') {
        exec(`start "" "${uri}"`, () => {});
      } else if (process.platform === 'darwin') {
        exec(`open "${uri}"`, () => {});
      } else {
        exec(`xdg-open "${uri}"`, () => {});
      }

      console.log(JSON.stringify({ status: 'ok', uri }, null, 2));
      break;
    }

    case 'triage': {
      const query = args.join(' ');
      const result = syncEngine.triageContext(vaultPath, query);
      console.log(JSON.stringify(result, null, 2));
      break;
    }

    case 'peek': {
      const note = args.join(' ');
      const result = syncEngine.peekMemory(vaultPath, note);
      if (result.error) {
        console.error(JSON.stringify(result));
        process.exit(1);
      }
      console.log(`# ${result.title} [${result.category.toUpperCase()}]\n> **Resumen:** ${result.summary}\n\n### Solución:\n${result.solution}`);
      break;
    }

    case 'manifest': {
      const result = syncEngine.buildContextManifest(vaultPath);
      console.log(JSON.stringify({ status: 'ok', stats: result.stats, updatedAt: result.updatedAt }, null, 2));
      break;
    }

    case 'catalog': {
      const result = syncEngine.catalogContext(vaultPath);
      console.log(JSON.stringify(result, null, 2));
      break;
    }

    case 'skill':
    case 'skills': {
      const named = parseNamedArgs(args);
      let sub = (args[0] || '').toLowerCase();
      if (cmd === 'skills') {
        if (!sub || sub.startsWith('--')) sub = 'list';
        else if (['list', 'ls', 'search'].includes(sub)) sub = 'list';
        else if (!['create', 'new', 'add', 'edit', 'update', 'modify', 'view', 'show', 'peek', 'get', 'read', 'delete', 'remove', 'rm', 'script'].includes(sub)) {
          named.query = args[0];
          sub = 'list';
        }
      }

      if (!sub || sub === 'list' || sub === 'ls') {
        const scope = named.scope || (args[1] && ['global', 'project', 'all'].includes(args[1].toLowerCase()) ? args[1].toLowerCase() : 'all');
        const query = named.query || named.q || (args[1] && !['global', 'project', 'all'].includes(args[1].toLowerCase()) ? args[1] : '');
        const list = syncEngine.listAllSkills(vaultPath, process.cwd(), { scope, query });
        console.log(JSON.stringify(list, null, 2));
        break;
      }

      if (sub === 'view' || sub === 'show' || sub === 'get' || sub === 'read' || sub === 'peek') {
        const skillName = args[1];
        if (!skillName) {
          console.error(JSON.stringify({ error: 'Uso: node cli.js skill view <nombre> [--full|--scripts|--files]' }));
          process.exit(1);
        }
        const isPeek = sub === 'peek' || named.peek || (!named.full && !named.raw);
        const details = syncEngine.getSkillDetails(vaultPath, process.cwd(), skillName, {
          peek: isPeek,
          full: !!(named.full || named.raw),
          scripts: !!(named.scripts || named.files),
        });
        if (details.error) {
          console.error(JSON.stringify(details));
          process.exit(1);
        }
        if (named.json) {
          console.log(JSON.stringify(details, null, 2));
        } else {
          console.log(`[SKILL: ${details.name}] (Ámbito: ${details.scope})\nDescripción: ${details.description}\nUbicación: ${details.path}\n\n## Instrucciones:\n${details.instructions}`);
        }
        break;
      }

      if (sub === 'create' || sub === 'new' || sub === 'add') {
        const skillName = args[1];
        const desc = named.desc || named.description;
        const content = named.content || named.instructions || args.slice(2).join(' ');
        const scope = named.scope || 'global';
        const wsPath = named.workspace || process.cwd();

        if (!skillName) {
          console.error(JSON.stringify({ error: 'Uso: node cli.js skill create <nombre> --desc "<descripcion>" [--content "<instrucciones>"] [--scope global|project]' }));
          process.exit(1);
        }
        const res = syncEngine.createSkill(vaultPath, wsPath, {
          name: skillName,
          description: desc || `Skill ${skillName}`,
          content: content || 'Instrucciones operativas para el agente.',
          scope,
          workspacePath: wsPath,
          overwrite: !!named.overwrite,
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }

      if (sub === 'edit' || sub === 'update' || sub === 'modify') {
        const skillName = args[1];
        if (!skillName) {
          console.error(JSON.stringify({ error: 'Uso: node cli.js skill edit <nombre> [--desc "..."] [--content "..."] [--append "..."]' }));
          process.exit(1);
        }
        const res = syncEngine.editSkill(vaultPath, process.cwd(), {
          name: skillName,
          description: named.desc || named.description,
          content: named.content || named.instructions,
          append: named.append || named.add,
          scope: named.scope,
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }

      if (sub === 'delete' || sub === 'remove' || sub === 'rm') {
        const skillName = args[1];
        if (!skillName) {
          console.error(JSON.stringify({ error: 'Uso: node cli.js skill delete <nombre>' }));
          process.exit(1);
        }
        const res = syncEngine.deleteSkill(vaultPath, process.cwd(), { name: skillName });
        console.log(JSON.stringify(res, null, 2));
        break;
      }

      if (sub === 'script') {
        const skillName = args[1];
        const scriptAction = (args[2] || '').toLowerCase();
        const scriptFile = args[3];
        const code = named.code || named.content || '';
        if (scriptAction === 'add' && scriptFile && code) {
          const res = syncEngine.addSkillScript(vaultPath, process.cwd(), { skillName, scriptName: scriptFile, code });
          console.log(JSON.stringify(res, null, 2));
          break;
        }
        console.error(JSON.stringify({ error: 'Uso: node cli.js skill script <skill> add <file> --code "..."' }));
        process.exit(1);
      }

      console.error(JSON.stringify({ error: `Subcomando no reconocido: ${sub}` }));
      process.exit(1);
      break;
    }

    case 'rule':
    case 'rules': {
      const named = parseNamedArgs(args);
      const sub = (args[0] || 'list').toLowerCase();
      if (sub === 'list' || sub === 'ls') {
        const res = syncEngine.listRules(vaultPath, process.cwd());
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      if (sub === 'view' || sub === 'show' || sub === 'peek') {
        const ruleName = args[1];
        if (!ruleName) {
          console.error(JSON.stringify({ error: 'Uso: node cli.js rule view <nombre-regla>' }));
          process.exit(1);
        }
        const res = syncEngine.viewRule(vaultPath, process.cwd(), ruleName);
        console.log(`[REGLA: ${res.name}] (${res.scope})\nRuta: ${res.path}\n\n${res.peek}`);
        break;
      }
      if (sub === 'add' || sub === 'learn') {
        const ruleText = args.slice(1).join(' ') || named.rule || named.text;
        if (!ruleText) {
          console.error(JSON.stringify({ error: 'Uso: node cli.js rule add "[<Proyecto>] <regla obligatoria>"' }));
          process.exit(1);
        }
        const res = syncEngine.recordUserLearning(vaultPath, ruleText);
        try {
          const { refreshBrainRule } = require('./skill-installer');
          refreshBrainRule(vaultPath);
        } catch (e) {}
        console.log(JSON.stringify({ status: 'ok', message: 'Regla registrada.', res }, null, 2));
        break;
      }
      console.error(JSON.stringify({ error: `Subcomando de rule no reconocido: ${sub}` }));
      process.exit(1);
      break;
    }

    case 'project': {
      const sub = (args[0] || 'list').toLowerCase();
      const targetDir = args[1] ? path.resolve(args[1]) : process.cwd();

      if (sub === 'register') {
        const res = syncEngine.syncProject(vaultPath, targetDir);
        syncEngine.syncVaultToKnowledge(vaultPath);
        console.log(JSON.stringify({ status: 'ok', action: 'registered', project: res }, null, 2));
        break;
      }

      if (sub === 'status') {
        const res = syncEngine.isProjectRegistered(vaultPath, targetDir);
        console.log(JSON.stringify({ status: 'ok', workspacePath: targetDir, ...res }, null, 2));
        break;
      }

      const projects = syncEngine.getProjectsRegistry(vaultPath);
      console.log(JSON.stringify({ status: 'ok', count: projects.length, projects }, null, 2));
      break;
    }

    case 'personality': {
      const named = parseNamedArgs(args);
      let aiName = named['ai-name'];
      let userCallsign = named['user-callsign'];
      let personality = named['personality'];
      let reset = named['reset'] !== undefined;

      if (!aiName && !userCallsign && !personality && !reset && args.length > 0) {
        if (args[0] === 'reset') reset = true;
        else {
          aiName = args[0];
          if (args[1]) userCallsign = args[1];
          if (args.length > 2) personality = args.slice(2).join(' ');
        }
      }

      if (reset) {
        const res = syncEngine.savePersonality(vaultPath, { configured: false });
        try {
          const { refreshBrainRule } = require('./skill-installer');
          refreshBrainRule(vaultPath, { personalityConfigured: false, forceReset: true });
        } catch (e) {}
        console.log(JSON.stringify({ status: 'ok', configured: false, message: 'Personalidad reiniciada.' }, null, 2));
        break;
      }

      if (aiName || userCallsign || personality) {
        const res = syncEngine.savePersonality(vaultPath, {
          aiName,
          userCallsign,
          personality,
          configured: true,
        });
        try {
          const { refreshBrainRule } = require('./skill-installer');
          refreshBrainRule(vaultPath, {
            aiName: res.aiName,
            userCallsign: res.userCallsign,
            personality: res.personality,
            personalityConfigured: true,
          });
        } catch (e) {}
        console.log(JSON.stringify({
          status: 'ok',
          configured: true,
          aiName: res.aiName,
          userCallsign: res.userCallsign,
          personality: res.personality,
          message: 'Personalidad configurada correctamente.',
        }, null, 2));
        break;
      }

      const current = syncEngine.getPersonality(vaultPath);
      console.log(JSON.stringify({ status: 'ok', ...current }, null, 2));
      break;
    }

    case 'soul': {
      const data = syncEngine.getSoulAndProfile(vaultPath);
      console.log(JSON.stringify({
        status: 'ok',
        soul: data.soulText.slice(0, 400) + '...',
        profile: data.userText.slice(0, 400) + '...',
        soulPath: data.soulPath,
        userPath: data.userPath,
      }, null, 2));
      break;
    }

    case 'learn': {
      const learning = args.join(' ');
      if (!learning) {
        console.error(JSON.stringify({ error: 'Especifica la preferencia o aprendizaje sobre el usuario.' }));
        process.exit(1);
      }
      const res = syncEngine.recordUserLearning(vaultPath, learning);
      try {
        const { refreshBrainRule } = require('./skill-installer');
        refreshBrainRule(vaultPath);
      } catch (e) {}
      console.log(JSON.stringify({
        status: 'ok',
        message: 'Aprendizaje registrado en el Perfil de Usuario y actualizado en las reglas globales.',
        res,
      }, null, 2));
      break;
    }

    case 'memories': {
      const result = syncEngine.catalogContext(vaultPath);
      console.log(JSON.stringify(result.memories, null, 2));
      break;
    }

    case 'quotas': {
      console.log(JSON.stringify(syncEngine.getHermesQuotas(vaultPath), null, 2));
      break;
    }

    case 'bootstrap':
    case 'hermes-bootstrap': {
      const named = parseNamedArgs(args);
      console.log(syncEngine.compileHermesBootstrap(vaultPath, {
        full: named.full !== undefined,
        includeSkillsIndex: named.skills !== undefined,
      }));
      break;
    }

    case 'nudge': {
      console.log(`[INTERNAL NUDGE]: Revisa los turnos recientes de esta conversación.
1. ¿El usuario corrigió alguna preferencia tuya? -> Llama a memory_update(target="USER.md").
2. ¿Descubriste una lección técnica o regla del entorno? -> Llama a memory_update(target="MEMORY.md").
3. ¿Diseñaste o mejoraste un flujo repetible? -> Llama a skill_save(skill_name, content).
4. Si no hay nada duradero que guardar, responde directamente al usuario sin llamar herramientas de persistencia.`);
      break;
    }

    case 'memory':
    case 'memory-update': {
      const params = parseNamedArgs(args);
      let target = params.target || (['user', 'user.md', 'USER.md'].includes(args[0]) ? 'USER.md' : 'MEMORY.md');
      let operation = params.operation || params.op || 'append';
      let content = params.content || params.c;

      if (!content) {
        if (['append', 'replace', 'prune'].includes(args[1])) {
          operation = args[1];
          content = args.slice(2).join(' ');
        } else if (['append', 'replace', 'prune'].includes(args[0])) {
          operation = args[0];
          content = args.slice(1).join(' ');
        } else {
          content = args.filter(a => !a.startsWith('--')).join(' ');
        }
      }

      if (!content) {
        console.error(JSON.stringify({ error: 'Se requiere --content o texto para actualizar memoria acotada.' }));
        process.exit(1);
      }

      const res = syncEngine.updateBoundedMemory(vaultPath, { target, operation, content });
      if (res.error) {
        console.error(JSON.stringify(res, null, 2));
        process.exit(1);
      }
      console.log(JSON.stringify(res, null, 2));
      break;
    }

    case 'skill-get': {
      const skillName = args[0];
      if (!skillName) {
        console.error(JSON.stringify({ error: 'Uso: node cli.js skill-get <nombre-skill>' }));
        process.exit(1);
      }
      const res = syncEngine.getSkill(vaultPath, skillName);
      if (res.error) {
        console.error(JSON.stringify(res, null, 2));
        process.exit(1);
      }
      console.log(JSON.stringify(res, null, 2));
      break;
    }

    case 'skill-save': {
      const params = parseNamedArgs(args);
      const skillName = params.name || args.find(a => !a.startsWith('--'));
      const content = params.content || params.instructions || params.c;
      const versionBump = !!(params['version-bump'] || params.bump);
      const triggers = params.triggers ? params.triggers.split(',').map(t => t.trim()) : undefined;
      const description = params.desc || params.description;

      if (!skillName || !content) {
        console.error(JSON.stringify({ error: 'Uso: node cli.js skill-save <nombre> --content "..." [--version-bump] [--triggers "..."]' }));
        process.exit(1);
      }

      const res = syncEngine.saveHermesSkill(vaultPath, {
        name: skillName,
        content,
        versionBump,
        triggers,
        description,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }

    case 'session-recall': {
      const params = parseNamedArgs(args);
      const query = params.query || params.q || args.filter(a => !a.startsWith('--')).join(' ');
      const limit = parseInt(params.limit || params.max || '5', 10);
      if (!query) {
        console.error(JSON.stringify({ error: 'Uso: node cli.js session-recall "<terminos>" [--limit 5]' }));
        process.exit(1);
      }
      const res = syncEngine.sessionRecall(vaultPath, query, limit);
      console.log(JSON.stringify(res, null, 2));
      break;
    }

    case 'session-prune': {
      const params = parseNamedArgs(args);
      const maxDays = parseInt(params.days || params['max-days'] || '30', 10);
      const keep = parseInt(params.keep || '3', 10);
      const dryRun = args.includes('--dry-run') || !!params.dry;
      const res = syncEngine.pruneSessions(vaultPath, { maxDays, keepPerProject: keep, dryRun });
      console.log(JSON.stringify(res, null, 2));
      break;
    }

    case 'project-context': {
      const params = parseNamedArgs(args);
      const ws = params.workspace || params.path || process.cwd();
      const snap = syncEngine.getProjectContextSnapshot(vaultPath, {
        project: params.project,
        workspacePath: ws,
        maxChars: 900,
      });
      console.log(snap.text || JSON.stringify(snap, null, 2));
      break;
    }

    case 'install-plugin': {
      const pluginInstaller = require('./plugin-installer');
      const res = pluginInstaller.installAntigravityPlugin(vaultPath);
      console.log(JSON.stringify(res, null, 2));
      break;
    }

    case 'uninstall-plugin': {
      const pluginInstaller = require('./plugin-installer');
      const res = pluginInstaller.uninstallAntigravityPlugin();
      console.log(JSON.stringify(res, null, 2));
      break;
    }

    case 'plugin-status': {
      const pluginInstaller = require('./plugin-installer');
      console.log(JSON.stringify(pluginInstaller.getPluginStatus(), null, 2));
      break;
    }

    case 'doctor': {
      const pluginInstaller = require('./plugin-installer');
      const fastCtx = require('./project-context-fast');
      const workspaceRouter = require('./workspace-router');
      const params = parseNamedArgs(args);
      const targetWs = params.workspace || params.path || process.cwd();
      const query = params.query || '';

      const vaultPath = fastCtx.resolveVaultFast();
      const pluginStatus = pluginInstaller.getPluginStatus();
      const issues = [];

      if (!vaultPath) issues.push('No Obsidian vault detected.');
      if (!pluginStatus.installed) issues.push('Native plugin is not installed (run: npm run install-plugin).');

      // Check installed plugin script drift against local src/ if running inside repo
      const driftedScripts = [];
      if (pluginStatus.installed) {
        const dstDir = path.join(pluginStatus.pluginDir, 'scripts');
        const checkPairs = [
          ['version.js', 'version.js'],
          ['ki-bridge.js', 'ki-bridge.js'],
          ['vault-hygiene.js', 'vault-hygiene.js'],
          ['mcp-app-ui.js', 'mcp-app-ui.js'],
          ['session-start-hook.js', 'session-start-hook.js'],
          ['intent-trigger-hook.js', 'intent-trigger-hook.js'],
          ['skill-gate-hook.js', 'skill-gate-hook.js'],
          ['stop-checkpoint-hook.js', 'stop-checkpoint-hook.js'],
          ['project-context-fast.js', 'project-context-fast.js'],
          ['mcp-server.js', 'mcp-server.js'],
          ['workspace-router.js', 'workspace-router.js'],
        ];
        for (const [srcFile, dstFile] of checkPairs) {
          const sp = path.join(__dirname, srcFile);
          const dp = path.join(dstDir, dstFile);
          if (!fs.existsSync(dp)) {
            driftedScripts.push(`missing:${dstFile}`);
          } else if (fs.existsSync(sp) && fs.readFileSync(sp, 'utf8') !== fs.readFileSync(dp, 'utf8')) {
            driftedScripts.push(`outdated:${dstFile}`);
          }
        }
        if (driftedScripts.length > 0) {
          issues.push(`Plugin scripts drift detected (${driftedScripts.join(', ')}). Run: npm run install-plugin`);
        }
      }

      // Check hooks.json registered events
      let registeredHooks = [];
      const hooksJsonPath = path.join(pluginStatus.pluginDir, 'hooks.json');
      if (fs.existsSync(hooksJsonPath)) {
        try {
          const hCfg = JSON.parse(fs.readFileSync(hooksJsonPath, 'utf8'));
          for (const [k, v] of Object.entries(hCfg)) {
            if (v && typeof v === 'object') {
              const evs = Object.keys(v).filter((e) => e !== 'enabled');
              registeredHooks.push(`${k}(${evs.join(',')})`);
            }
          }
        } catch (e) {
          issues.push(`Invalid hooks.json: ${e.message}`);
        }
      } else {
        issues.push('Missing hooks.json in installed plugin.');
      }

      // Dry-run SessionStart snapshot + optional PreInvocation recall
      const route = workspaceRouter.resolveWorkspaceRoute(targetWs);
      const snap = vaultPath ? fastCtx.getProjectContextSnapshotFast(vaultPath, { workspacePath: targetWs }) : null;
      const projInfo = vaultPath ? fastCtx.resolveProjectForWorkspace(vaultPath, { workspacePath: targetWs }) : null;
      const recallPreview = (vaultPath && query)
        ? fastCtx.recallMemoriesFast(vaultPath, query, { project: projInfo.projectName, aliases: projInfo.aliases, limit: 2 })
        : [];

      const nativeKis = syncEngine.listNativeKnowledgeItems();
      const hygieneSummary = vaultPath
        ? syncEngine.consolidateVault(vaultPath, { dryRun: true, workspacePath: targetWs })
        : null;

      const report = {
        healthy: issues.length === 0,
        version: pluginStatus.version,
        vaultPath: vaultPath || null,
        workspacePath: path.resolve(targetWs),
        detectedProject: projInfo ? projInfo.projectName : null,
        detectedStack: syncEngine.detectWorkspaceStack(targetWs).stack,
        pluginInstalled: pluginStatus.installed,
        surfaces: pluginStatus.detectedSurfaces.map((s) => s.id),
        nativeKnowledgeItems: nativeKis.length,
        hygiene: hygieneSummary ? {
          duplicates: hygieneSummary.duplicates.length,
          brokenRefs: hygieneSummary.brokenRefs.length,
          staleOrphans: hygieneSummary.staleOrphans.length,
          nativeKiOverlaps: hygieneSummary.nativeKiOverlaps.length,
          bloatedSkills: Array.isArray(hygieneSummary.bloatedSkills) ? hygieneSummary.bloatedSkills.length : 0,
          bloatedSkillsTop: Array.isArray(hygieneSummary.bloatedSkills) ? hygieneSummary.bloatedSkills.slice(0, 5) : [],
        } : null,
        registeredHooks,
        driftedScripts,
        routeMatched: !!(route && route.matched),
        sessionStartChars: snap && snap.text ? snap.text.length : 0,
        sessionStartPreview: snap && snap.hasProjectData ? snap.text : '(empty)',
        recallPreview,
        issues,
      };
      console.log(JSON.stringify(report, null, 2));
      break;
    }

    case 'consolidate': {
      const params = parseNamedArgs(args);
      const apply = params.apply === true || params.apply === 'true' || params.archive === true || params.archive === 'true';
      const res = syncEngine.consolidateVault(vaultPath, {
        dryRun: !apply,
        archive: apply,
        staleDays: params['stale-days'] ? Number(params['stale-days']) : undefined,
        workspacePath: params.workspace || process.cwd(),
        project: params.project,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }

    case 'team-sync': {
      const params = parseNamedArgs(args);
      const res = syncEngine.syncTeamKnowledge(vaultPath, params.workspace || process.cwd(), {
        project: params.project,
        direction: params.direction || 'both',
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }

    case 'scope': {
      const workspaceRouter = require('./workspace-router');
      const sub = (args[0] || 'audit').toLowerCase();
      const params = parseNamedArgs(args.slice(1));
      const csv = (v) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : undefined);
      if (sub === 'audit') {
        console.log(JSON.stringify(workspaceRouter.auditGlobalScope(), null, 2));
      } else if (sub === 'routes') {
        console.log(JSON.stringify(workspaceRouter.loadRoutesConfig(), null, 2));
      } else if (sub === 'inspect') {
        console.log(JSON.stringify(workspaceRouter.inspectWorkspace(params.workspace || params.path || process.cwd()), null, 2));
      } else if (sub === 'configure') {
        console.log(JSON.stringify(workspaceRouter.configureWorkspaceRoute({
          id: params.id,
          workspacePath: params.workspace || params.path || process.cwd(),
          match: csv(params.match),
          skills: csv(params.skills),
          mandatorySkills: csv(params.mandatory || params['mandatory-skills']),
          readAllSkills: params['read-all-skills'] !== undefined ? params['read-all-skills'] !== 'false' : undefined,
          enforceSkillRead: params['enforce-skill-read'] !== undefined ? params['enforce-skill-read'] !== 'false' : undefined,
          plugins: csv(params.plugins),
          projectRules: params.rules ? String(params.rules).split('||').map((s) => s.trim()).filter(Boolean) : undefined,
          hookHint: params.hint || params['hook-hint'],
          obsidianContext: params['obsidian-context'] !== undefined ? params['obsidian-context'] !== 'false' : undefined,
          gitExclude: params['git-exclude'] === 'true' || params['git-exclude'] === true,
        }), null, 2));
      } else if (sub === 'pool-move') {
        const name = params.name || args[1];
        const kind = (params.kind || 'skill').toLowerCase();
        const res = kind === 'mcp'
          ? workspaceRouter.moveMcpToPool(name, { overwrite: !!params.overwrite })
          : workspaceRouter.moveSkillToPool(name, { overwrite: !!params.overwrite });
        console.log(JSON.stringify(res, null, 2));
      } else if (sub === 'pool-import') {
        const src = params.source || params.path || args[1];
        console.log(JSON.stringify(workspaceRouter.importSkillToPool(src, { name: params.name, overwrite: !!params.overwrite }), null, 2));
      } else if (sub === 'pool-restore') {
        const name = params.name || args[1];
        console.log(JSON.stringify(workspaceRouter.restoreSkillFromPool(name, { target: params.target, overwrite: !!params.overwrite }), null, 2));
      } else if (sub === 'trigger-set') {
        console.log(JSON.stringify(workspaceRouter.setIntentTrigger({
          id: params.id || args[1],
          keywords: csv(params.keywords),
          regex: params.regex,
          skills: csv(params.skills),
          ruleHint: params.hint || params['rule-hint'],
          match: csv(params.match),
          workspacePath: params.workspace,
          repeatPerTurn: params.repeat === 'true' || params.repeat === true,
        }), null, 2));
      } else if (sub === 'trigger-rm') {
        console.log(JSON.stringify(workspaceRouter.removeIntentTrigger(params.id || args[1]), null, 2));
      } else if (sub === 'triggers') {
        console.log(JSON.stringify({ triggers: workspaceRouter.loadRoutesConfig().triggers || [] }, null, 2));
      } else if (sub === 'recommend') {
        console.log(JSON.stringify(workspaceRouter.recommendWorkspaceScope(params.workspace || params.path || process.cwd()), null, 2));
      } else if (sub === 'remove') {
        console.log(JSON.stringify(workspaceRouter.removeWorkspaceRoute({
          id: params.id,
          workspacePath: params.workspace || params.path,
          cleanMaterialized: !!params.clean,
        }), null, 2));
      } else {
        console.error(`Accion scope desconocida: ${sub}`);
        process.exitCode = 1;
      }
      break;
    }

    default:
      console.log(`
Uso de Antigravity Obsidian CLI (Hermes Closed Loop, Zero Emojis, Bajo Contexto):
  node cli.js memory-update --target USER.md|MEMORY.md --operation append|replace|prune --content "..."
  node cli.js quotas                (Cuota de caracteres de memoria acotada)
  node cli.js bootstrap             (Compilación de arranque rápido [SYSTEM BOOTSTRAP: HERMES MEMORY ACTIVE])
  node cli.js nudge                 (Directiva interna invisible de reflexión [INTERNAL NUDGE])
  node cli.js skill-save <name> --content "..." [--version-bump] (Playbook vivo procedural)
  node cli.js skill-get <name>      (Procedimiento operativo de una skill)
  node cli.js session-recall "<q>"  (Búsqueda textual rápida en sesiones y trajectories)
  node cli.js triage "<query>"      (Triage ultra-compacto: Skill vs Memoria)
  node cli.js peek "<nombre-nota>"  (Solucion directa sin contaminar contexto)
  node cli.js save --title "..." --content "..." [--summary "..."] (Guardado atomico)
  node cli.js catalog               (Resumen 1-linea de skills y memorias)
  node cli.js skills                (Lista de skills activas con descripcion)
  node cli.js memories              (Lista de memorias con resumen)
  node cli.js status
  node cli.js sync
  node cli.js search <query>
  node cli.js read <nombre-de-nota>
  node cli.js open [nombre-de-nota]
      `);
      break;
  }
}

main().catch(err => {
  console.error(JSON.stringify({ error: err.message }));
  process.exit(1);
});
