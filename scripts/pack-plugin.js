#!/usr/bin/env node
/**
 * Builds a standalone downloadable plugin bundle (antigravity-obsidian-plugin-<version>.zip)
 * for Antigravity App (2.0), IDE, and CLI users who prefer direct download over git clone.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const pluginInstaller = require(path.join(repoRoot, 'src', 'plugin-installer.js'));
const version = pkg.version || pluginInstaller.PLUGIN_VERSION;

const outZip = path.join(repoRoot, `antigravity-obsidian-plugin-${version}.zip`);
const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'obsi-pack-'));
const bundleDir = path.join(stageRoot, 'antigravity-obsidian');
const scriptsDir = path.join(bundleDir, 'scripts');
const rulesDir = path.join(bundleDir, 'rules');
const assetsDir = path.join(bundleDir, 'assets');
const skillDir = path.join(bundleDir, 'skills', 'antigravity-obsidian');

for (const d of [bundleDir, scriptsDir, rulesDir, assetsDir, skillDir]) {
  fs.mkdirSync(d, { recursive: true });
}

for (const [srcName, destName] of pluginInstaller.PLUGIN_RUNTIME_FILES) {
  const src = path.join(repoRoot, 'src', srcName);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(scriptsDir, destName));
}
fs.copyFileSync(path.join(repoRoot, 'install-plugin.js'), path.join(bundleDir, 'install-plugin.js'));
const srcLogo = path.join(repoRoot, 'media', 'icon.svg');
const hasLogo = fs.existsSync(srcLogo);
if (hasLogo) {
  fs.copyFileSync(srcLogo, path.join(assetsDir, 'logo.svg'));
}

fs.writeFileSync(path.join(bundleDir, 'plugin.json'), JSON.stringify(pluginInstaller.buildPluginManifest({
  version,
  hasLogo,
  author: pkg.author,
  repository: pkg.repository && pkg.repository.url ? pkg.repository.url : undefined,
  homepage: pkg.homepage,
}), null, 2), 'utf8');

fs.writeFileSync(path.join(bundleDir, 'mcp_config.json'), JSON.stringify(pluginInstaller.buildPluginMcpConfig({
  mcpServerScript: './scripts/mcp-server.js',
  env: {},
}), null, 2), 'utf8');

fs.writeFileSync(path.join(bundleDir, 'hooks.json'), JSON.stringify(pluginInstaller.buildPluginHooksConfig(), null, 2), 'utf8');

const skillInstaller = require(path.join(repoRoot, 'src', 'skill-installer.js'));
fs.writeFileSync(path.join(rulesDir, 'AGENTS.md'), skillInstaller.buildCompactBrainRule({
  vaultPath: 'auto-detected',
  aiName: 'Hermes',
  userCallsign: 'Usuario',
  personality: 'Ingeniero senior autonomo, directo, tecnico y pragmatico.',
  personalityConfigured: true,
  proactiveLookup: true,
  autoSave: true,
  isEn: false,
  normalizedScriptPath: './scripts/obsidian.js',
  coreMemorySnippet: '',
}), 'utf8');

fs.writeFileSync(path.join(skillDir, 'SKILL.md'), skillInstaller.buildSkillMd({
  isEn: false,
  vaultName: 'Obsidian Vault',
  vaultPath: 'auto-detected',
  normalizedScriptPath: './scripts/obsidian.js',
}), 'utf8');

if (fs.existsSync(outZip)) fs.unlinkSync(outZip);

try {
  if (process.platform === 'win32') {
    execFileSync('powershell', [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path "${bundleDir}" -DestinationPath "${outZip}" -Force`,
    ], { stdio: 'inherit' });
  } else {
    execFileSync('zip', ['-r', '-q', outZip, 'antigravity-obsidian'], { cwd: stageRoot, stdio: 'inherit' });
  }
  const size = fs.statSync(outZip).size;
  console.log(JSON.stringify({ status: 'ok', file: path.basename(outZip), bytes: size }));
} finally {
  fs.rmSync(stageRoot, { recursive: true, force: true });
}
