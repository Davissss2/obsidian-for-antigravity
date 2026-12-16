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
const version = pkg.version || '1.9.3';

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

const filesToCopy = [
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

for (const [srcName, destName] of filesToCopy) {
  const src = path.join(repoRoot, 'src', srcName);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(scriptsDir, destName));
}
fs.copyFileSync(path.join(repoRoot, 'install-plugin.js'), path.join(bundleDir, 'install-plugin.js'));
const srcLogo = path.join(repoRoot, 'media', 'icon.svg');
if (fs.existsSync(srcLogo)) {
  fs.copyFileSync(srcLogo, path.join(assetsDir, 'logo.svg'));
}

fs.writeFileSync(path.join(bundleDir, 'plugin.json'), JSON.stringify({
  name: 'antigravity-obsidian',
  displayName: 'Obsidian Brain',
  version,
  logo: 'assets/logo.svg',
  description: 'Obsidian Second Brain, Native Antigravity 2.0 MCP App UI, Multi-Surface KI Bridge, Graph Recall, Vault Hygiene & Scoped Skill/MCP Router.',
  suggestedPrompts: [
    'Open Obsidian Brain to inspect my knowledge graph and project memories',
    'Audit my Obsidian vault hygiene for duplicate memories or broken references',
    'Show project context, antipatterns, and recent sessions for this workspace',
  ],
  author: pkg.author,
  repository: pkg.repository && pkg.repository.url ? pkg.repository.url : 'https://github.com/Davissss2/obsidian-for-antigravity',
  homepage: pkg.homepage,
}, null, 2), 'utf8');

fs.writeFileSync(path.join(bundleDir, 'mcp_config.json'), JSON.stringify({
  mcpServers: {
    'antigravity-obsidian': {
      command: 'node',
      args: ['./scripts/mcp-server.js'],
      env: {},
    },
  },
}, null, 2), 'utf8');

fs.writeFileSync(path.join(bundleDir, 'hooks.json'), JSON.stringify({
  'obsidian-session-context': {
    SessionStart: [
      {
        type: 'command',
        command: 'node ./scripts/session-start-hook.js',
        timeout: 5,
      },
    ],
  },
  'obsidian-intent-triggers': {
    PreInvocation: [
      {
        type: 'command',
        command: 'node ./scripts/intent-trigger-hook.js',
        timeout: 3,
      },
    ],
  },
  'obsidian-skill-gate': {
    PreToolUse: [
      {
        matcher: 'edit_file|write_file|replace_file_content|multi_replace_file_content|mcp_agy-fast_fast_apply_edits|call_mcp_tool',
        hooks: [
          {
            type: 'command',
            command: 'node ./scripts/skill-gate-hook.js',
            timeout: 3,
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
        timeout: 4,
      },
    ],
  },
}, null, 2), 'utf8');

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
