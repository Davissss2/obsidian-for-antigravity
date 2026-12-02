const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const repoRoot = path.resolve(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'obsi-ci-'));
const fakeHome = path.join(tmpRoot, 'home');
const fakeVault = path.join(tmpRoot, 'vault');
const fakeWs = path.join(tmpRoot, 'my-cool-app');

for (const d of [
  fakeHome,
  fakeVault,
  fakeWs,
  path.join(fakeHome, '.gemini', 'antigravity'),
  path.join(fakeHome, '.gemini', 'antigravity-ide'),
  path.join(fakeHome, '.gemini', 'antigravity-cli'),
  path.join(fakeHome, '.gemini', 'config', 'rules'),
  path.join(fakeWs, '.agents', 'skills', 'deploy-cool'),
  path.join(fakeVault, '.obsidian'),
]) {
  fs.mkdirSync(d, { recursive: true });
}

fs.writeFileSync(path.join(fakeWs, 'package.json'), JSON.stringify({ name: 'my-cool-app', dependencies: { express: '^4.0.0' } }), 'utf8');
fs.writeFileSync(path.join(fakeWs, '.agents', 'skills', 'deploy-cool', 'SKILL.md'), '---\nname: deploy-cool\n---\n# Deploy\n', 'utf8');
fs.writeFileSync(path.join(fakeVault, '.obsidian', 'secret-note.md'), 'secret-token-should-not-match', 'utf8');

os.homedir = () => fakeHome;
process.env.HOME = fakeHome;
process.env.USERPROFILE = fakeHome;
process.env.OBSIDIAN_VAULT_PATH = fakeVault;

const syncEngine = require(path.join(repoRoot, 'src', 'sync-engine.js'));
const skillInstaller = require(path.join(repoRoot, 'src', 'skill-installer.js'));
const pluginInstaller = require(path.join(repoRoot, 'src', 'plugin-installer.js'));
const toolsEngine = require(path.join(repoRoot, 'src', 'tools-engine.js'));

function runChild(scriptPath, stdinObj, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: cwd || tmpRoot,
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, OBSIDIAN_VAULT_PATH: fakeVault },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c.toString(); });
    child.stderr.on('data', (c) => { err += c.toString(); });
    child.on('close', (code) => resolve({ code, out: out.trim(), err: err.trim() }));
    child.on('error', reject);
    if (stdinObj !== undefined) {
      child.stdin.write(typeof stdinObj === 'string' ? stdinObj : JSON.stringify(stdinObj));
      child.stdin.end();
    }
  });
}

async function main() {
  // Seed vault with 50 skills + memories + project + session
  syncEngine.ensureVaultStructure(fakeVault);
  syncEngine.ensureHermesCore(fakeVault, { language: 'es', userName: 'Usuario' });
  for (let i = 1; i <= 50; i++) {
    const id = String(i).padStart(2, '0');
    fs.writeFileSync(path.join(fakeVault, '01_Skills', `other-skill-${id}.md`), `---\nskill: other-skill-${id}\nversion: 1.0\n---\n# Skill ${id}\n`, 'utf8');
  }
  syncEngine.saveNewMemory(fakeVault, {
    title: 'SQLite WAL Concurrency Fix',
    summary: 'Activar journal_mode WAL y busy_timeout 5000ms en SQLite.',
    content: '## Detalles y Solución\nUsar PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; para evitar SQLITE_BUSY.\n' + 'x'.repeat(500),
    category: 'bugfix',
    project: 'my-cool-app',
    tags: ['sqlite', 'wal'],
  });
  syncEngine.saveNewMemory(fakeVault, {
    title: 'Unrelated SQLite Note',
    summary: 'Nota de otro proyecto.',
    content: 'Otro proyecto usando sqlite.',
    category: 'bugfix',
    project: 'unrelated-proj',
    tags: ['sqlite'],
  });
  syncEngine.syncProject(fakeVault, fakeWs);
  syncEngine.addProjectAntipattern(fakeVault, 'my-cool-app', 'Nunca usar fs sync en hot paths', fakeWs);
  syncEngine.saveSessionCheckpoint(fakeVault, {
    project: 'my-cool-app',
    summary: 'Migrado modulo auth a JWT rotativo',
    content: 'Archivos tocados: auth.js',
  });

  // 1. Hermes vault fixes
  const peek = syncEngine.peekMemory(fakeVault, 'SQLite WAL Concurrency Fix');
  assert.ok(!peek.error, `peekMemory failed: ${peek.error}`);
  assert.ok(peek.relPath.startsWith('00_Agente/Memorias/'));
  assert.ok(peek.solution.includes('PRAGMA journal_mode=WAL'));

  const aps = syncEngine.listProjectAntipatterns(fakeVault, 'my-cool-app');
  assert.ok(aps.some((a) => a.includes('Nunca usar fs sync')));
  assert.ok(fs.existsSync(path.join(fakeWs, '.agents', 'rules', 'project-rules.md')));

  const manifest = syncEngine.buildContextManifest(fakeVault);
  assert.ok(manifest.memories.every((m) => m.relPath.startsWith('00_Agente/Memorias/')));
  assert.ok(manifest.blueprints && manifest.blueprints.length > 0);

  const triage = syncEngine.triageContext(fakeVault, 'sqlite', { project: 'my-cool-app' });
  assert.strictEqual(triage.hasAntecedents, true);
  assert.strictEqual(triage.memories[0].project, 'my-cool-app');

  const projects = syncEngine.listProjects(fakeVault);
  assert.ok(projects.some((p) => p.name === 'my-cool-app' && p.relPath.startsWith('02_Proyectos/')));

  const encrypted = syncEngine.exportVaultEncrypted(fakeVault, 'testpass123');
  const encMeta = JSON.parse(encrypted);
  assert.strictEqual(encMeta.version, '2.1');
  assert.strictEqual(encMeta.encoding, 'gzip+base64');
  const restoreDir = path.join(tmpRoot, 'vault-restored');
  fs.mkdirSync(restoreDir, { recursive: true });
  const restored = syncEngine.importVaultEncrypted(restoreDir, 'testpass123', encrypted);
  assert.ok(restored.restoredFiles >= 4);
  assert.ok(fs.existsSync(path.join(restoreDir, '00_Agente', 'Memorias', 'SQLite WAL Concurrency Fix.md')));

  // 1b. BM25 real term frequency + project skill wikilink check
  syncEngine.syncSkillsToVault(fakeVault, fakeWs);
  const skillsIdx = fs.readFileSync(path.join(fakeVault, '01_Skills', '00 Indice de Skills.md'), 'utf8');
  assert.ok(skillsIdx.includes('[[deploy-cool]]'), 'project skill index must link without broken [Proyecto] prefix');
  assert.ok(!skillsIdx.includes('[[[Proyecto]'), 'project skill index must not contain broken prefixed link');

  const bm25Res = syncEngine.computeFullBM25([
    { title: 'Note A', bodyExcerpt: 'postgres tuning' },
    { title: 'Note B', bodyExcerpt: 'postgres postgres postgres postgres tuning' },
  ], syncEngine.tokenize('postgres'));
  assert.ok(bm25Res[1].score > bm25Res[0].score, 'BM25 must weight higher term frequency strictly above single mention');

  // 1c. Tools engine security: reject non-GitHub / shell-injection URLs + clean uninstall index update
  let rejectedUrl = false;
  try {
    await toolsEngine.installFromGithub('https://github.com/a/b"; echo pwned', {}, fakeVault);
  } catch (e) {
    rejectedUrl = true;
  }
  assert.strictEqual(rejectedUrl, true, 'installFromGithub must reject shell-injection URLs');

  toolsEngine.createTool({ name: 'demo-cli', description: 'Demo CLI tool', command: 'node --version' }, fakeVault);
  assert.ok(fs.readFileSync(path.join(fakeVault, '04_Herramientas', '00 Indice de Herramientas.md'), 'utf8').includes('demo-cli'));
  toolsEngine.uninstallTool('demo-cli', fakeVault);
  assert.ok(!fs.readFileSync(path.join(fakeVault, '04_Herramientas', '00 Indice de Herramientas.md'), 'utf8').includes('demo-cli'), 'uninstallTool must remove tool from vault index');

  // 2. Native plugin + compact rule + deduplication + onboarding guard
  const cfgDir = path.join(fakeHome, '.gemini', 'config');
  fs.writeFileSync(path.join(cfgDir, 'antigravity-obsidian.json'), JSON.stringify({
    vaultPath: fakeVault, aiName: 'Pedro', userCallsign: 'Usuario', personalityConfigured: true, language: 'es',
  }), 'utf8');
  fs.writeFileSync(path.join(cfgDir, 'GEMINI.md'), '# Directivas e Identidad de Antigravity AI (Hermes Core)\n*Directivas del Sistema Obsidian for Antigravity*', 'utf8');
  fs.writeFileSync(path.join(fakeHome, '.gemini', 'GEMINI.md'), '# Directivas e Identidad de Antigravity AI (Hermes Core)\n*Directivas del Sistema Obsidian for Antigravity*', 'utf8');
  fs.writeFileSync(path.join(cfgDir, 'rules', 'obsidian-brain.md'), '---\ntrigger: always_on\n---\n' + 'Legacy bloated rule '.repeat(1400), 'utf8');
  const looseSkillScripts = path.join(cfgDir, 'skills', 'antigravity-obsidian', 'scripts');
  fs.mkdirSync(looseSkillScripts, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'skills', 'antigravity-obsidian', 'SKILL.md'), '---\nname: antigravity-obsidian\n---\nOld skill', 'utf8');
  fs.writeFileSync(path.join(looseSkillScripts, 'obsidian.js'), '// old runner', 'utf8');
  fs.writeFileSync(path.join(cfgDir, 'mcp_config.json'), JSON.stringify({
    mcpServers: {
      'other-mcp': { command: 'node', args: ['other.js'] },
      'antigravity-obsidian': { command: 'node', args: ['old.js'] },
    },
  }, null, 2), 'utf8');

  const pluginRes = pluginInstaller.installAntigravityPlugin(fakeVault);
  assert.strictEqual(pluginRes.status, 'ok');
  assert.deepStrictEqual(pluginRes.surfaces.sort(), ['app', 'cli', 'ide']);

  // Verify all 16 canonical MCP tool schemas are installed (not just 7)
  const ideSchemasDir = path.join(fakeHome, '.gemini', 'antigravity-ide', 'mcp', 'antigravity-obsidian');
  const installedSchemas = fs.readdirSync(ideSchemasDir).filter((f) => f.endsWith('.json'));
  assert.strictEqual(installedSchemas.length, 16, `expected 16 MCP schemas, got ${installedSchemas.length}`);

  // Verify standalone ZIP bundle installer layout (install-plugin.js beside scripts/ without src/)
  const fakeBundleDir = path.join(tmpRoot, 'zip-bundle');
  fs.mkdirSync(path.join(fakeBundleDir, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'install-plugin.js'), path.join(fakeBundleDir, 'install-plugin.js'));
  for (const f of ['plugin-installer.js', 'skill-installer.js', 'vault-detector.js', 'sync-engine.js', 'mcp-server.js', 'tools-engine.js', 'project-context-fast.js', 'session-start-hook.js']) {
    fs.copyFileSync(path.join(repoRoot, 'src', f), path.join(fakeBundleDir, 'scripts', f));
  }
  const bundleStatus = await runChild(path.join(fakeBundleDir, 'install-plugin.js'), '', fakeBundleDir);
  assert.strictEqual(bundleStatus.code, 0, `standalone bundle install-plugin.js failed: ${bundleStatus.err}`);

  const ruleText = fs.readFileSync(path.join(pluginRes.pluginDir, 'rules', 'AGENTS.md'), 'utf8');
  assert.ok(Buffer.byteLength(ruleText, 'utf8') < 3000, 'always-on rule must stay <3KB');
  assert.ok(!ruleText.includes('other-skill-01'), 'rule must not dump 50 vault skills');
  assert.ok(!ruleText.includes('PENDIENTE_ONBOARDING'), 'configured state must not regress');
  assert.ok(ruleText.includes('configurado (no pedir onboarding)'));

  assert.strictEqual(fs.existsSync(path.join(cfgDir, 'GEMINI.md')), false);
  assert.strictEqual(fs.existsSync(path.join(fakeHome, '.gemini', 'GEMINI.md')), false);
  assert.strictEqual(fs.existsSync(path.join(cfgDir, 'rules', 'obsidian-brain.md')), false);
  assert.strictEqual(fs.existsSync(path.join(cfgDir, '_disabled_backup', 'rules', 'obsidian-brain.md')), true);
  assert.strictEqual(fs.existsSync(path.join(cfgDir, 'skills', 'antigravity-obsidian')), false);
  const globalMcp = JSON.parse(fs.readFileSync(path.join(cfgDir, 'mcp_config.json'), 'utf8'));
  assert.ok(globalMcp.mcpServers['other-mcp']);
  assert.strictEqual(globalMcp.mcpServers['antigravity-obsidian'], undefined);

  // Non-force false must never revert personalityConfigured, must not rewrite identical rule,
  // and must clean up any stray loose duplicates when plugin mode is active
  fs.writeFileSync(path.join(cfgDir, 'rules', 'obsidian-brain.md'), '---\ntrigger: always_on\n---\nStray rule', 'utf8');
  fs.mkdirSync(path.join(cfgDir, 'skills', 'antigravity-obsidian'), { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'skills', 'antigravity-obsidian', 'SKILL.md'), 'stray skill', 'utf8');
  const resNoReset = skillInstaller.refreshBrainRule(fakeVault, { personalityConfigured: false });
  assert.strictEqual(resNoReset.personalityConfigured, true);
  assert.strictEqual(resNoReset.ruleUpdated, false);
  assert.strictEqual(fs.existsSync(path.join(cfgDir, 'rules', 'obsidian-brain.md')), false);
  assert.strictEqual(fs.existsSync(path.join(cfgDir, 'skills', 'antigravity-obsidian')), false);

  // 3. SessionStart hook
  const hookOut = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'session-start-hook.js'), {
    conversationId: 'ci-1', workspacePaths: [fakeWs], cwd: fakeWs,
  });
  assert.strictEqual(hookOut.code, 0);
  const sysMsg = JSON.parse(hookOut.out).injectSteps[0].systemMessage.systemMessage;
  assert.ok(sysMsg.length <= 700);
  assert.ok(sysMsg.includes('my-cool-app') && sysMsg.includes('Nunca usar fs sync') && sysMsg.includes('deploy-cool'));
  assert.ok(!sysMsg.includes('unrelated-proj'));

  // 4. Consolidated 16-tool MCP server from non-workspace CWD
  const mcpResponses = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(pluginRes.pluginDir, 'scripts', 'mcp-server.js')], {
      cwd: tmpRoot,
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, OBSIDIAN_VAULT_PATH: fakeVault },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const resMap = {};
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.id) resMap[msg.id] = msg;
        if (Object.keys(resMap).length >= 10) {
          child.kill();
          resolve(resMap);
        }
      }
    });
    child.on('error', reject);
    const reqs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'obsidian_project_context', arguments: { workspacePath: fakeWs } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'obsidian_peek', arguments: { noteName: 'SQLite WAL Concurrency Fix' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'obsidian_search', arguments: { query: 'secret-token', folder: 'Todas' } } },
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'obsidian_read_note', arguments: { noteNameOrPath: 'SQLite WAL Concurrency Fix', maxChars: 220 } } },
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'obsidian_list_antipatterns', arguments: { workspacePath: fakeWs } } },
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'obsidian_read_note', arguments: { noteNameOrPath: '../my-cool-app/package.json' } } },
      { jsonrpc: '2.0', id: 9, method: 'ping', params: {} },
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'obsidian_learn', arguments: { habit: 'x'.repeat(2000) } } },
    ];
    for (const r of reqs) child.stdin.write(JSON.stringify(r) + '\n');
    setTimeout(() => { child.kill(); reject(new Error('MCP timeout')); }, 6000);
  });

  const tools = mcpResponses[2].result.tools;
  assert.strictEqual(tools.length, 16);
  assert.strictEqual(new Set(tools.map((t) => t.name)).size, 16);
  assert.ok(mcpResponses[3].result.content[0].text.includes('my-cool-app'));
  assert.ok(!mcpResponses[4].result.isError && mcpResponses[4].result.content[0].text.includes('PRAGMA journal_mode=WAL'));
  assert.ok(mcpResponses[5].result.content[0].text.includes('Sin notas'));
  assert.ok(mcpResponses[6].result.content[0].text.includes('[Truncado'));
  assert.ok(mcpResponses[7].result.content[0].text.includes('Nunca usar fs sync'));
  assert.strictEqual(mcpResponses[8].result.isError, true, 'obsidian_read_note must block path traversal outside vault');
  assert.deepStrictEqual(mcpResponses[9].result, {}, 'MCP ping must return empty object');
  assert.strictEqual(mcpResponses[10].result.isError, true, 'obsidian_learn must enforce Hermes USER.md 1500-char quota');

  console.log(JSON.stringify({
    status: 'PASS',
    mcpTools: tools.length,
    ruleBytes: Buffer.byteLength(ruleText, 'utf8'),
    hookChars: sysMsg.length,
  }));
}

main()
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exitCode = 1;
  })
  .finally(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) {}
  });
