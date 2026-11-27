const fs = require('fs');
const path = require('path');
const os = require('os');
const { getActiveOrConfiguredVault, ensureOrCreateDefaultVault } = require('./vault-detector');
const skillInstaller = require('./skill-installer');

/**
 * Native Antigravity Plugin Installer
 * Installs obsidian-for-antigravity as a first-class native plugin under:
 *   ~/.gemini/config/plugins/antigravity-obsidian/
 * Works natively across Antigravity App (2.0), Antigravity IDE, and Antigravity CLI
 * without requiring VS Code to be installed or open.
 */

const PLUGIN_ID = 'antigravity-obsidian';
const PLUGIN_VERSION = '1.9.1';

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

  // 2. Remove loose managed rules/obsidian-brain.md (preserve user manual rules)
  const looseRule = path.join(configDir, 'rules', 'obsidian-brain.md');
  if (fs.existsSync(looseRule)) {
    try {
      const content = fs.readFileSync(looseRule, 'utf8');
      if (!content.includes(skillInstaller.MANUAL_RULE_MARKER)) {
        fs.unlinkSync(looseRule);
        cleaned.push(looseRule);
      }
    } catch (e) {}
  }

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

  // 4. Remove duplicate loose SKILL.md (keep scripts/obsidian.js intact for existing CLI paths)
  const looseSkillMd = path.join(configDir, 'skills', PLUGIN_ID, 'SKILL.md');
  if (fs.existsSync(looseSkillMd)) {
    try {
      fs.unlinkSync(looseSkillMd);
      cleaned.push(looseSkillMd);
    } catch (e) {}
  }

  return cleaned;
}

function installAntigravityPlugin(targetVaultPath = null, options = {}) {
  const configDir = skillInstaller.getGlobalConfigDir();
  const pluginDir = getPluginDir();
  const scriptsDir = path.join(pluginDir, 'scripts');
  const rulesDir = path.join(pluginDir, 'rules');
  const skillDir = path.join(pluginDir, 'skills', PLUGIN_ID);

  for (const dir of [configDir, pluginDir, scriptsDir, rulesDir, skillDir]) {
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
  const filesToCopy = [
    ['obsidian-runner.js', 'obsidian.js'],
    ['mcp-server.js', 'mcp-server.js'],
    ['session-start-hook.js', 'session-start-hook.js'],
    ['sync-engine.js', 'sync-engine.js'],
    ['skill-installer.js', 'skill-installer.js'],
    ['vault-detector.js', 'vault-detector.js'],
    ['tools-engine.js', 'tools-engine.js'],
    ['plugin-installer.js', 'plugin-installer.js'],
  ];

  for (const [srcName, destName] of filesToCopy) {
    const srcPath = path.join(__dirname, srcName);
    const destPath = path.join(scriptsDir, destName);
    if (fs.existsSync(srcPath)) {
      fs.copyFileSync(srcPath, destPath);
      if (process.platform !== 'win32' && (destName === 'obsidian.js' || destName === 'mcp-server.js' || destName === 'session-start-hook.js')) {
        try { fs.chmodSync(destPath, 0o755); } catch (e) {}
      }
    }
  }

  // Also keep legacy scripts/obsidian.js path synced so existing shell aliases/commands work
  const legacyScriptsDir = path.join(configDir, 'skills', PLUGIN_ID, 'scripts');
  try {
    if (!fs.existsSync(legacyScriptsDir)) fs.mkdirSync(legacyScriptsDir, { recursive: true });
    for (const [srcName, destName] of filesToCopy) {
      const srcPath = path.join(__dirname, srcName);
      const destPath = path.join(legacyScriptsDir, destName);
      if (fs.existsSync(srcPath)) fs.copyFileSync(srcPath, destPath);
    }
  } catch (e) {}

  // 2. Write plugin.json manifest
  const pluginManifest = {
    name: PLUGIN_ID,
    version: PLUGIN_VERSION,
    description: 'Obsidian Second Brain, Hermes Bounded Memory, SessionStart Project Context Hook & Compact MCP Server for Antigravity App, IDE & CLI.',
    author: {
      name: 'Davissss2',
      url: 'https://github.com/Davissss2',
    },
    repository: 'https://github.com/Davissss2/obsidian-for-antigravity',
    homepage: 'https://github.com/Davissss2/obsidian-for-antigravity#readme',
  };
  fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(pluginManifest, null, 2), 'utf8');

  // 3. Write plugin mcp_config.json (auto-launched in Antigravity App, IDE & CLI)
  const mcpServerScript = path.join(scriptsDir, 'mcp-server.js').replace(/\\/g, '/');
  const pluginMcpConfig = {
    mcpServers: {
      [PLUGIN_ID]: {
        command: 'node',
        args: [mcpServerScript],
        env: {
          OBSIDIAN_VAULT_PATH: normalizedVaultPath,
        },
      },
    },
  };
  fs.writeFileSync(path.join(pluginDir, 'mcp_config.json'), JSON.stringify(pluginMcpConfig, null, 2), 'utf8');

  // 4. Write plugin hooks.json (SessionStart project context injector, <175 tokens)
  const hookScript = path.join(scriptsDir, 'session-start-hook.js').replace(/\\/g, '/');
  const hooksConfig = {
    'obsidian-session-context': {
      SessionStart: [
        {
          type: 'command',
          command: `node "${hookScript}"`,
          timeout: 5,
        },
      ],
    },
  };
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
  getPluginDir,
  isPluginInstalled,
  getPluginStatus,
  installAntigravityPlugin,
  uninstallAntigravityPlugin,
  deduplicateLooseGlobalArtifacts,
};
