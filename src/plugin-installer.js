const fs = require('fs');
const path = require('path');
const os = require('os');
const { getActiveOrConfiguredVault, ensureOrCreateDefaultVault } = require('./vault-detector');
const skillInstaller = require('./skill-installer');
const { PLUGIN_VERSION } = require('./version');

/**
 * Native Antigravity Plugin Installer
 * Installs obsidian-for-antigravity as a first-class native plugin under:
 *   ~/.gemini/config/plugins/antigravity-obsidian/
 * Works natively across Antigravity App (2.0), Antigravity IDE, and Antigravity CLI
 * without requiring VS Code to be installed or open.
 */

const PLUGIN_ID = 'antigravity-obsidian';

function getPluginDir() {
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', PLUGIN_ID);
}

function isPluginInstalled() {
  return fs.existsSync(path.join(getPluginDir(), 'plugin.json'));
}

function getPluginStatus() {
  const pluginDir = getPluginDir();
  const manifestPath = path.join(pluginDir, 'plugin.json');
  const hooksPath = path.join(pluginDir, 'hooks.json');
  const mcpPath = path.join(pluginDir, 'mcp_config.json');
  const rulePath = path.join(pluginDir, 'rules', 'AGENTS.md');
  const skillPath = path.join(pluginDir, 'skills', PLUGIN_ID, 'SKILL.md');

  let version = null;
  if (fs.existsSync(manifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      version = m.version || null;
    } catch (e) {}
  }

  const surfaces = [];
  const home = os.homedir();
  for (const s of [
    { id: 'app', label: 'Antigravity App (2.0)', dir: path.join(home, '.gemini', 'antigravity') },
    { id: 'ide', label: 'Antigravity IDE', dir: path.join(home, '.gemini', 'antigravity-ide') },
    { id: 'cli', label: 'Antigravity CLI', dir: path.join(home, '.gemini', 'antigravity-cli') },
  ]) {
    if (fs.existsSync(s.dir)) surfaces.push(s);
  }

  return {
    installed: fs.existsSync(manifestPath),
    version,
    pluginDir,
    hasHooks: fs.existsSync(hooksPath),
    hasMcp: fs.existsSync(mcpPath),
    hasRule: fs.existsSync(rulePath),
    hasSkill: fs.existsSync(skillPath),
    detectedSurfaces: surfaces,
  };
}

/**
 * Deduplicates loose global config entries when running in native plugin mode
 * so Antigravity App / IDE / CLI never double-load the rule, skill, or MCP server.
 */
function deduplicateLooseGlobalArtifacts(configDir) {
  const cleaned = [];

  // 1. Remove legacy auto-generated GEMINI.md files
  const removedGemini = skillInstaller.cleanupLegacyGeminiMd(configDir);
  cleaned.push(...removedGemini);

  // 2 & 4. Archive loose rules/obsidian-brain.md to _disabled_backup/ and delete duplicate config/skills/antigravity-obsidian/
  const removedLoose = skillInstaller.cleanupLoosePluginDuplicates(configDir);
  cleaned.push(...removedLoose);

  // 3. Remove duplicate antigravity-obsidian entry in global mcp_config.json (preserve all other servers)
  const globalMcpPath = path.join(configDir, 'mcp_config.json');
  if (fs.existsSync(globalMcpPath)) {
    try {
      const raw = fs.readFileSync(globalMcpPath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.mcpServers && parsed.mcpServers[PLUGIN_ID]) {
        try {
          fs.copyFileSync(globalMcpPath, globalMcpPath + '.bak');
        } catch (e) {}
        delete parsed.mcpServers[PLUGIN_ID];
        fs.writeFileSync(globalMcpPath, JSON.stringify(parsed, null, 2), 'utf8');
        cleaned.push(`${globalMcpPath}#${PLUGIN_ID}`);
      }
    } catch (e) {}
  }

  return cleaned;
}

const PLUGIN_RUNTIME_FILES = [
  ['obsidian-runner.js', 'obsidian.js'],
  ['version.js', 'version.js'],
  ['ki-bridge.js', 'ki-bridge.js'],
  ['vault-hygiene.js', 'vault-hygiene.js'],
  ['mcp-app-ui.js', 'mcp-app-ui.js'],
  ['mcp-server.js', 'mcp-server.js'],
  ['session-start-hook.js', 'session-start-hook.js'],
  ['intent-trigger-hook.js', 'intent-trigger-hook.js'],
  ['skill-gate-hook.js', 'skill-gate-hook.js'],
  ['stop-checkpoint-hook.js', 'stop-checkpoint-hook.js'],
  ['project-context-fast.js', 'project-context-fast.js'],
  ['workspace-router.js', 'workspace-router.js'],
  ['sync-engine.js', 'sync-engine.js'],
  ['skill-installer.js', 'skill-installer.js'],
  ['vault-detector.js', 'vault-detector.js'],
  ['tools-engine.js', 'tools-engine.js'],
  ['plugin-installer.js', 'plugin-installer.js'],
];

const UNIX_EXEC_SCRIPTS = new Set([
  'obsidian.js',
  'mcp-server.js',
  'session-start-hook.js',
  'intent-trigger-hook.js',
  'skill-gate-hook.js',
  'stop-checkpoint-hook.js',
]);

function buildPluginManifest(opts = {}) {
  const version = opts.version || PLUGIN_VERSION;
  const hasLogo = opts.hasLogo !== false;
  return {
    name: PLUGIN_ID,
    displayName: 'Obsidian Brain',
    version,
    description: 'Obsidian Second Brain, Native Antigravity 2.0 MCP App UI, Multi-Surface KI Bridge, Graph Recall, Vault Hygiene & Scoped Skill/MCP Router.',
    ...(hasLogo ? { logo: 'assets/logo.svg' } : {}),
    suggestedPrompts: [
      'Open Obsidian Brain to inspect my knowledge graph and project memories',
      'Audit my Obsidian vault hygiene for duplicate memories or broken references',
      'Show project context, antipatterns, and recent sessions for this workspace',
    ],
    author: opts.author || {
      name: 'Davissss2',
      url: 'https://github.com/Davissss2',
    },
    repository: opts.repository || 'https://github.com/Davissss2/obsidian-for-antigravity',
    homepage: opts.homepage || 'https://github.com/Davissss2/obsidian-for-antigravity#readme',
  };
}

function buildPluginMcpConfig(opts = {}) {
  const mcpServerScript = opts.mcpServerScript || './scripts/mcp-server.js';
  return {
    mcpServers: {
      [PLUGIN_ID]: {
        command: 'node',
        args: [mcpServerScript],
        env: opts.env || {},
      },
    },
  };
}

function hasConfiguredSkillGate() {
  try {
    const routesPath = path.join(os.homedir(), '.gemini', 'config', 'workspace-routes.json');
    if (!fs.existsSync(routesPath)) return false;
    const raw = fs.readFileSync(routesPath, 'utf8');
    return /"(?:enforceSkillRead|enforceBeforeEdit)"\s*:\s*true/.test(raw);
  } catch (e) {
    return false;
  }
}

function buildPluginHooksConfig(opts = {}) {
  const skillGateEnabled = typeof opts.skillGateEnabled === 'boolean'
    ? opts.skillGateEnabled
    : hasConfiguredSkillGate();
  return {
    'obsidian-session-context': {
      SessionStart: [
        {
          type: 'command',
          command: 'node ./scripts/session-start-hook.js',
          timeout: 4,
        },
      ],
    },
    'obsidian-intent-triggers': {
      PreInvocation: [
        {
          type: 'command',
          command: 'node ./scripts/intent-trigger-hook.js',
          timeout: 2,
        },
      ],
    },
    'obsidian-skill-gate': {
      enabled: skillGateEnabled,
      PreToolUse: [
        {
          matcher: 'edit_file|write_file|replace_file_content|multi_replace_file_content|mcp_agy-fast_fast_apply_edits|call_mcp_tool',
          hooks: [
            {
              type: 'command',
              command: 'node ./scripts/skill-gate-hook.js',
              timeout: 2,
            },
          ],
        },
      ],
    },
    'obsidian-stop-checkpoint': {
      Stop: [
        {
          type: 'command',
          command: 'node ./scripts/stop-checkpoint-hook.js',
          timeout: 3,
        },
      ],
    },
  };
}

function installAntigravityPlugin(targetVaultPath = null, options = {}) {
  const configDir = skillInstaller.getGlobalConfigDir();
  const pluginDir = getPluginDir();
  const scriptsDir = path.join(pluginDir, 'scripts');
  const rulesDir = path.join(pluginDir, 'rules');
  const assetsDir = path.join(pluginDir, 'assets');
  const skillDir = path.join(pluginDir, 'skills', PLUGIN_ID);

  for (const dir of [configDir, pluginDir, scriptsDir, rulesDir, assetsDir, skillDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  // Resolve or auto-provision vault
  const vault = options.autoCreateVault !== false
    ? ensureOrCreateDefaultVault(targetVaultPath)
    : getActiveOrConfiguredVault(targetVaultPath);
  const vaultPath = vault ? vault.path : (targetVaultPath || '');
  const normalizedVaultPath = (vaultPath || '').replace(/\\/g, '/');

  // 1. Copy self-contained runtime scripts into plugin/scripts/
  for (const [srcName, destName] of PLUGIN_RUNTIME_FILES) {
    const srcPath = path.join(__dirname, srcName);
    const destPath = path.join(scriptsDir, destName);
    if (fs.existsSync(srcPath)) {
      fs.copyFileSync(srcPath, destPath);
      if (process.platform !== 'win32' && UNIX_EXEC_SCRIPTS.has(destName)) {
        try { fs.chmodSync(destPath, 0o755); } catch (e) {}
      }
    }
  }

  // 1b. Copy crisp vector plugin logo into assets/logo.svg (rendered in Antigravity App 2.0 sidebar & Plugins UI)
  const logoCandidates = [
    path.join(__dirname, '..', 'media', 'icon.svg'),
    path.join(__dirname, '..', 'assets', 'logo.svg'),
  ];
  const destLogo = path.join(assetsDir, 'logo.svg');
  let hasLogo = false;
  for (const srcLogo of logoCandidates) {
    if (fs.existsSync(srcLogo)) {
      fs.copyFileSync(srcLogo, destLogo);
      hasLogo = true;
      break;
    }
  }

  // 2. Write plugin.json manifest
  const pluginManifest = buildPluginManifest({ version: PLUGIN_VERSION, hasLogo });
  fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(pluginManifest, null, 2), 'utf8');

  // 3. Write plugin mcp_config.json (auto-launched in Antigravity App, IDE & CLI)
  const mcpServerScript = path.join(scriptsDir, 'mcp-server.js').replace(/\\/g, '/');
  const pluginMcpConfig = buildPluginMcpConfig({
    mcpServerScript,
    env: {
      OBSIDIAN_VAULT_PATH: normalizedVaultPath,
    },
  });
  fs.writeFileSync(path.join(pluginDir, 'mcp_config.json'), JSON.stringify(pluginMcpConfig, null, 2), 'utf8');

  // 4. Write plugin hooks.json (portable relative commands per Antigravity plugin hook spec)
  const hooksConfig = buildPluginHooksConfig();
  fs.writeFileSync(path.join(pluginDir, 'hooks.json'), JSON.stringify(hooksConfig, null, 2), 'utf8');

  // 5. Write on-demand SKILL.md inside plugin
  const cliScriptPath = path.join(scriptsDir, 'obsidian.js').replace(/\\/g, '/');
  const state = skillInstaller.resolveBridgeState(vaultPath, options);
  const skillMdContent = skillInstaller.buildSkillMd({
    isEn: state.isEn,
    vaultName: state.vaultName,
    vaultPath: state.vaultPath,
    normalizedScriptPath: cliScriptPath,
  });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), skillMdContent, 'utf8');

  // 6. Write compact rules/AGENTS.md via refreshBrainRule (plugin-aware)
  const ruleInfo = skillInstaller.refreshBrainRule(vaultPath, options);

  // 7. Install canonical MCP schemas across ALL detected Antigravity surfaces (App + IDE + CLI)
  skillInstaller.installMcpSchemas();

  // 8. Deduplicate loose global rules/MCP/SKILL so nothing loads twice
  const deduplicated = options.keepLooseDuplicates ? [] : deduplicateLooseGlobalArtifacts(configDir);

  return {
    status: 'ok',
    pluginId: PLUGIN_ID,
    version: PLUGIN_VERSION,
    pluginDir,
    vaultPath: state.vaultPath,
    vaultName: state.vaultName,
    rulePath: ruleInfo.rulePath,
    hooksPath: path.join(pluginDir, 'hooks.json'),
    mcpConfigPath: path.join(pluginDir, 'mcp_config.json'),
    deduplicated,
    surfaces: getPluginStatus().detectedSurfaces.map((s) => s.id),
  };
}

function uninstallAntigravityPlugin() {
  const pluginDir = getPluginDir();
  if (!fs.existsSync(pluginDir)) {
    return { status: 'not_installed', pluginDir };
  }
  fs.rmSync(pluginDir, { recursive: true, force: true });
  return {
    status: 'ok',
    uninstalled: true,
    pluginDir,
  };
}

module.exports = {
  PLUGIN_ID,
  PLUGIN_VERSION,
  PLUGIN_RUNTIME_FILES,
  UNIX_EXEC_SCRIPTS,
  buildPluginManifest,
  buildPluginMcpConfig,
  buildPluginHooksConfig,
  getPluginDir,
  isPluginInstalled,
  getPluginStatus,
  installAntigravityPlugin,
  uninstallAntigravityPlugin,
  deduplicateLooseGlobalArtifacts,
};
