#!/usr/bin/env node
/**
 * Standalone Native Plugin Installer for Antigravity App (2.0), Antigravity IDE & CLI
 *
 * Usage:
 *   node install-plugin.js                    # Install / update native plugin
 *   node install-plugin.js --vault "<path>"   # Specify custom Obsidian vault path
 *   node install-plugin.js --status           # Show plugin & detected surfaces status
 *   node install-plugin.js --uninstall        # Remove native plugin cleanly
 */

const fs = require('fs');
const path = require('path');
const pluginInstaller = fs.existsSync(path.join(__dirname, 'src', 'plugin-installer.js'))
  ? require('./src/plugin-installer')
  : require('./scripts/plugin-installer');

const args = process.argv.slice(2);

function getFlag(name) {
  const idx = args.indexOf(`--${name}`);
  if (idx === -1) return undefined;
  const next = args[idx + 1];
  if (!next || next.startsWith('--')) return true;
  return next;
}

if (args.includes('--help') || args.includes('-h')) {
  console.log([
    'Obsidian for Antigravity — Native Plugin Installer (Antigravity App 2.0 / IDE / CLI)',
    '',
    'Usage:',
    '  node install-plugin.js                    Install or update native plugin',
    '  node install-plugin.js --vault "<path>"   Use specific Obsidian vault folder',
    '  node install-plugin.js --status           Inspect installation & surfaces',
    '  node install-plugin.js --uninstall        Remove native plugin',
  ].join('\n'));
  process.exit(0);
}

if (args.includes('--status')) {
  console.log(JSON.stringify(pluginInstaller.getPluginStatus(), null, 2));
  process.exit(0);
}

if (args.includes('--uninstall')) {
  const res = pluginInstaller.uninstallAntigravityPlugin();
  console.log(JSON.stringify(res, null, 2));
  process.exit(0);
}

const vaultFlag = getFlag('vault');
const targetVault = typeof vaultFlag === 'string' ? path.resolve(vaultFlag) : null;

try {
  const res = pluginInstaller.installAntigravityPlugin(targetVault);
  console.log(JSON.stringify(res, null, 2));
} catch (err) {
  console.error(JSON.stringify({ status: 'error', error: err.message }));
  process.exit(1);
}
