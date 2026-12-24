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
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, OBSIDIAN_VAULT_PATH: fakeVault, OBSIDIAN_HOOK_STATE_DIR: path.join(tmpRoot, 'hook-state') },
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
  const installedManifest = JSON.parse(fs.readFileSync(path.join(pluginRes.pluginDir, 'plugin.json'), 'utf8'));
  assert.strictEqual(installedManifest.logo, 'assets/logo.svg', 'plugin.json must declare relative logo asset');
  assert.strictEqual(installedManifest.displayName, 'Obsidian Brain');
  assert.strictEqual(fs.existsSync(path.join(pluginRes.pluginDir, 'assets', 'logo.svg')), true, 'assets/logo.svg must be installed in plugin dir');

  // Verify all 4 model-visible canonical MCP tool schemas are installed (app-only + consolidated legacy excluded)
  const ideSchemasDir = path.join(fakeHome, '.gemini', 'antigravity-ide', 'mcp', 'antigravity-obsidian');
  const installedSchemas = fs.readdirSync(ideSchemasDir).filter((f) => f.endsWith('.json'));
  assert.strictEqual(installedSchemas.length, 4, `expected 4 model-visible MCP schemas, got ${installedSchemas.length}`);
  assert.strictEqual(installedSchemas.includes('obsidian_ui_action.json'), false, 'app-only MCP tool must not be written to model schemas');
  assert.strictEqual(installedSchemas.includes('obsidian_search.json'), false, 'consolidated legacy schema must not remain on disk');
  assert.strictEqual(installedSchemas.includes('obsidian_triage.json'), false, 'superseded 10-tool schema must not remain on disk');

  // Verify standalone ZIP bundle installer layout (install-plugin.js beside scripts/ without src/)
  const fakeBundleDir = path.join(tmpRoot, 'zip-bundle');
  fs.mkdirSync(path.join(fakeBundleDir, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'install-plugin.js'), path.join(fakeBundleDir, 'install-plugin.js'));
  for (const f of ['version.js', 'ki-bridge.js', 'vault-hygiene.js', 'mcp-app-ui.js', 'plugin-installer.js', 'skill-installer.js', 'vault-detector.js', 'sync-engine.js', 'mcp-server.js', 'tools-engine.js', 'project-context-fast.js', 'workspace-router.js', 'session-start-hook.js', 'intent-trigger-hook.js', 'skill-gate-hook.js', 'stop-checkpoint-hook.js']) {
    fs.copyFileSync(path.join(repoRoot, 'src', f), path.join(fakeBundleDir, 'scripts', f));
  }
  const bundleStatus = await runChild(path.join(fakeBundleDir, 'install-plugin.js'), '', fakeBundleDir);
  assert.strictEqual(bundleStatus.code, 0, `standalone bundle install-plugin.js failed: ${bundleStatus.err}`);

  const ruleText = fs.readFileSync(path.join(pluginRes.pluginDir, 'rules', 'AGENTS.md'), 'utf8');
  assert.ok(Buffer.byteLength(ruleText, 'utf8') < 1300, `always-on balanced rule must stay <1.3KB, got ${Buffer.byteLength(ruleText, 'utf8')}`);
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

  // 1d. Verify syncKnowledgeToVault index has real newlines & recordUserLearning writes into ARCHITECTURE.md
  syncEngine.syncKnowledgeToVault(fakeVault);
  const memIdxText = fs.readFileSync(path.join(fakeVault, '00_Agente', 'Memorias', '00 Indice de Memoria.md'), 'utf8');
  assert.ok(!memIdxText.includes('\\n'), '00 Indice de Memoria.md must not contain literal \\n escapes');
  assert.ok(memIdxText.includes('Activar journal_mode WAL'), '00 Indice de Memoria.md must contain real memory summary');

  syncEngine.recordUserLearning(fakeVault, 'Usar siempre consultas parametrizadas', { project: 'my-cool-app', workspacePath: fakeWs });
  const archAfterLearn = fs.readFileSync(path.join(fakeVault, '02_Proyectos', 'my-cool-app', 'ARCHITECTURE.md'), 'utf8');
  assert.ok(archAfterLearn.includes('Usar siempre consultas parametrizadas'), 'recordUserLearning must persist into 02_Proyectos/<proj>/ARCHITECTURE.md');
  // Verify duplicate rule & antipattern suppression + USER.md direct quota guard
  const dupLearn = syncEngine.recordUserLearning(fakeVault, 'Usar siempre consultas parametrizadas', { project: 'my-cool-app', workspacePath: fakeWs });
  assert.strictEqual(dupLearn.duplicate, true, 'recordUserLearning must deduplicate identical project rules');
  const dupAp = syncEngine.addProjectAntipattern(fakeVault, 'my-cool-app', 'Nunca usar fs sync en hot paths', fakeWs);
  assert.strictEqual(dupAp.duplicate, true, 'addProjectAntipattern must deduplicate identical antipatterns');
  const projRulesText = fs.readFileSync(path.join(fakeWs, '.agents', 'rules', 'project-rules.md'), 'utf8');
  assert.strictEqual((projRulesText.match(/Usar siempre consultas parametrizadas/g) || []).length, 1, 'project-rules.md must never duplicate rules');
  assert.strictEqual((projRulesText.match(/Nunca usar fs sync/g) || []).length, 1, 'project-rules.md must never duplicate antipatterns');
  assert.ok(!projRulesText.includes('[202'), 'project-rules.md must strip noisy date prefixes');
  const quotaBlock = syncEngine.recordUserLearning(fakeVault, 'z'.repeat(1600), { project: 'global' });
  assert.ok(quotaBlock && quotaBlock.error, 'recordUserLearning must enforce USER.md 1500-char quota directly');

  // Verify AGENTS.md stays cache-immutable when MEMORY.md updates & never nags onboarding when unconfigured
  const ruleBeforeMem = fs.readFileSync(path.join(pluginRes.pluginDir, 'rules', 'AGENTS.md'), 'utf8');
  syncEngine.updateBoundedMemory(fakeVault, 'MEMORY.md', 'append', '- Fact: Redis cluster uses port 6380.');
  const afterMemRefresh = skillInstaller.refreshBrainRule(fakeVault);
  assert.strictEqual(afterMemRefresh.ruleUpdated, false, 'AGENTS.md must stay immutable when MEMORY.md updates to protect Prompt Cache');
  assert.strictEqual(fs.readFileSync(path.join(pluginRes.pluginDir, 'rules', 'AGENTS.md'), 'utf8'), ruleBeforeMem);
  const unconfRule = skillInstaller.buildCompactBrainRule({
    vaultPath: fakeVault, aiName: 'Pedro', userCallsign: 'Usuario', personality: '', personalityConfigured: false,
    proactiveLookup: true, autoSave: true, isEn: false, tokenProfile: 'balanced',
  });
  assert.ok(!unconfRule.includes('En primer turno pregunta'), 'unconfigured AGENTS.md must not hijack turns with onboarding prompts');

  // Also add a numbered antipattern to verify both numbered & bullet antipatterns are extracted
  fs.writeFileSync(
    path.join(fakeVault, '02_Proyectos', 'my-cool-app', 'ARCHITECTURE.md'),
    archAfterLearn.replace('## Anti-Patrones y Trampas Prohibidas del Proyecto', '## Anti-Patrones y Trampas Prohibidas del Proyecto\n1. **PROHIBIDO hardcodear claves API en frontend**'),
    'utf8'
  );
  const apsAfterNum = syncEngine.listProjectAntipatterns(fakeVault, 'my-cool-app');
  assert.ok(apsAfterNum.some((a) => a.includes('hardcodear claves API')), 'listProjectAntipatterns must parse numbered list items');

  // 1e. Live manual note freshness overlay + monorepo stack detection
  const manualNotePath = path.join(fakeVault, '00_Agente', 'Memorias', 'Manual Obsidian Redis Cache Tip.md');
  fs.writeFileSync(manualNotePath, [
    '---',
    'title: "Manual Obsidian Redis Cache Tip"',
    'project: "my-cool-app"',
    'tags:',
    '  - redis',
    '  - cache',
    '---',
    '# Manual Obsidian Redis Cache Tip',
    '> [!NOTE] **Contexto**',
    '> Usar Redis pipeline con TTL 120s para evitar stampede en consultas pesadas.',
    '## Detalles',
    'Redis pipeline reduce latencia de cache stampede en my-cool-app.',
  ].join('\n'), 'utf8');
  const futureTime = new Date(Date.now() + 5000);
  fs.utimesSync(manualNotePath, futureTime, futureTime);

  const fastCtxMod = require(path.join(repoRoot, 'src', 'project-context-fast.js'));
  const freshSnap = fastCtxMod.getProjectContextSnapshotFast(fakeVault, { workspacePath: fakeWs });
  assert.ok(freshSnap.text.includes('Manual Obsidian Redis Cache Tip'), 'SessionStart must immediately pick up newer manual Obsidian notes');
  const freshRecall = fastCtxMod.recallMemoriesFast(fakeVault, 'redis cache stampede pipeline', { project: 'my-cool-app' });
  assert.ok(freshRecall.some((m) => m.title === 'Manual Obsidian Redis Cache Tip'), 'PreInvocation recall must pick up newer manual Obsidian notes');
  const freshTriage = syncEngine.triageContext(fakeVault, 'redis cache stampede pipeline', { project: 'my-cool-app' });
  assert.ok(freshTriage.memories.some((m) => m.title === 'Manual Obsidian Redis Cache Tip'), 'getContextManifest must detect newer manual Obsidian notes immediately without waiting 2h');

  const monoWs = path.join(tmpRoot, 'mono-erp');
  fs.mkdirSync(path.join(monoWs, 'erp', 'apps', 'api'), { recursive: true });
  fs.mkdirSync(path.join(monoWs, 'erp', 'apps', 'web'), { recursive: true });
  fs.writeFileSync(path.join(monoWs, 'erp', 'apps', 'api', 'package.json'), JSON.stringify({ dependencies: { '@nestjs/core': '^10.0.0', 'better-sqlite3': '^9.0.0' } }), 'utf8');
  fs.writeFileSync(path.join(monoWs, 'erp', 'apps', 'api', 'tsconfig.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(monoWs, 'erp', 'apps', 'web', 'package.json'), JSON.stringify({ dependencies: { react: '^19.0.0' } }), 'utf8');
  const monoStack = syncEngine.detectWorkspaceStack(monoWs);
  assert.ok(monoStack.stack.includes('NestJS') && monoStack.stack.includes('React') && monoStack.stack.includes('SQLite'), `expected monorepo stack detection, got: ${monoStack.stack}`);

  // 3. SessionStart hook (smart dedupe against .agents/rules/project-rules.md, unsynced Obsidian antipatterns, core memory, and subfolder ancestor match)
  const subWs = path.join(fakeWs, 'apps', 'api');
  fs.mkdirSync(subWs, { recursive: true });
  const hookOut = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'session-start-hook.js'), {
    conversationId: 'ci-1', workspacePaths: [subWs], cwd: subWs,
  });
  assert.strictEqual(hookOut.code, 0);
  const sysMsg = JSON.parse(hookOut.out).injectSteps[0].systemMessage.systemMessage;
  assert.ok(sysMsg.length <= 1400, `SessionStart exceeded 1400 chars: ${sysMsg.length}`);
  assert.ok(sysMsg.includes('my-cool-app') && sysMsg.includes('hardcodear claves API') && sysMsg.includes('deploy-cool'));
  assert.strictEqual(sysMsg.includes('Nunca usar fs sync'), false, 'SessionStart must skip antipatterns already materialized in .agents/rules/project-rules.md');
  assert.strictEqual(sysMsg.includes('Usar siempre consultas parametrizadas'), false, 'SessionStart must skip rules already materialized in .agents/rules/project-rules.md');
  assert.ok(sysMsg.includes('SQLite WAL Concurrency Fix'), 'SessionStart must inject recent project memories');
  assert.ok(sysMsg.includes('Core:') && sysMsg.includes('Redis cluster uses port 6380'), 'SessionStart must inject compact Core Memory');
  assert.ok(!sysMsg.includes('unrelated-proj'));

  // 3b. Workspace Router: zero-token skill/MCP pool, folder materialization, mandatory hook & opt-out
  const workspaceRouter = require(path.join(repoRoot, 'src', 'workspace-router.js'));
  const noisySkillDir = path.join(fakeHome, '.agents', 'skills', 'noisy-erp');
  fs.mkdirSync(noisySkillDir, { recursive: true });
  fs.writeFileSync(path.join(noisySkillDir, 'SKILL.md'), '---\nname: noisy-erp\ndescription: Heavy ERP skill\n---\n# ERP\n', 'utf8');

  let rejectedTraversal = false;
  try {
    workspaceRouter.moveSkillToPool('../evil');
  } catch (e) {
    rejectedTraversal = true;
  }
  assert.strictEqual(rejectedTraversal, true, 'moveSkillToPool must reject path traversal');

  const movedSkill = workspaceRouter.moveSkillToPool('noisy-erp');
  assert.strictEqual(movedSkill.status, 'moved_to_pool');
  assert.strictEqual(fs.existsSync(noisySkillDir), false, 'global noisy skill must be removed after moving to pool');
  assert.strictEqual(fs.existsSync(path.join(fakeHome, '.gemini', 'skill-pool', 'noisy-erp', 'SKILL.md')), true);

  const movedMcp = workspaceRouter.moveMcpToPool('other-mcp');
  assert.strictEqual(movedMcp.status, 'moved_to_pool');
  assert.strictEqual(fs.existsSync(path.join(fakeHome, '.gemini', 'plugin-pool', 'other-mcp', 'mcp_config.json')), true);
  const globalMcpAfterPool = JSON.parse(fs.readFileSync(path.join(cfgDir, 'mcp_config.json'), 'utf8'));
  assert.strictEqual(globalMcpAfterPool.mcpServers['other-mcp'], undefined, 'global MCP must be removed after moving to plugin pool');

  const routeRes = workspaceRouter.configureWorkspaceRoute({
    workspacePath: fakeWs,
    skills: ['noisy-erp'],
    mandatorySkills: ['noisy-erp'],
    readAllSkills: true,
    enforceSkillRead: true,
    plugins: ['other-mcp'],
    projectRules: ['Usar siempre transacciones SQL', 'Validar inputs antes de guardar'],
    hookHint: 'Revisar noisy-erp primero',
    projectHooks: {
      'ci-guard': { PreInvocation: [{ type: 'command', command: 'echo ok' }] },
    },
  });
  assert.strictEqual(routeRes.status, 'ok');
  const mountedSkills = JSON.parse(fs.readFileSync(path.join(fakeWs, '.agents', 'skills.json'), 'utf8'));
  assert.deepStrictEqual(mountedSkills.entries[0], { path: '~/.gemini/skill-pool', include_only: ['noisy-erp'] });
  const mountedPlugins = JSON.parse(fs.readFileSync(path.join(fakeWs, '.agents', 'plugins.json'), 'utf8'));
  assert.deepStrictEqual(mountedPlugins.entries[0], { path: '~/.gemini/plugin-pool', include_only: ['other-mcp'] });
  const mountedHooks = JSON.parse(fs.readFileSync(path.join(fakeWs, '.agents', 'hooks.json'), 'utf8'));
  assert.ok(mountedHooks['ci-guard']);
  const workflowRules = fs.readFileSync(path.join(fakeWs, '.agents', 'rules', 'workflow-rules.md'), 'utf8');
  assert.ok(workflowRules.includes('trigger: always_on'), 'workflow-rules.md must include trigger: always_on frontmatter');
  assert.ok(workflowRules.includes('Usar siempre transacciones SQL'));

  // Hook must enforce readAllSkills (both local deploy-cool + pool noisy-erp) + hookHint inside 1400-char budget
  const hookScopedOut = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'session-start-hook.js'), {
    conversationId: 'ci-2', workspacePaths: [fakeWs], cwd: fakeWs,
  });
  assert.strictEqual(hookScopedOut.code, 0);
  const scopedSysMsg = JSON.parse(hookScopedOut.out).injectSteps[0].systemMessage.systemMessage;
  assert.ok(scopedSysMsg.length <= 1400, `hook output exceeded 1400 chars: ${scopedSysMsg.length}`);
  assert.ok(scopedSysMsg.includes('noisy-erp') && scopedSysMsg.includes('deploy-cool'), 'readAllSkills must include both pool and local skills');
  assert.ok(scopedSysMsg.includes('Hook proyecto: Revisar noisy-erp primero'));

  // 3c. PreToolUse skill gate: blocks edit_file until required SKILL.md files are read
  // Verify real Antigravity transcript.jsonl format (SYSTEM_MESSAGE with read_file mention MUST NOT bypass,
  // and PLANNER_RESPONSE.tool_calls with double-JSON-encoded Windows paths MUST pass!)
  const fakeTranscript = path.join(tmpRoot, 'transcript.jsonl');
  fs.writeFileSync(fakeTranscript, [
    JSON.stringify({
      step_index: 2,
      type: 'SYSTEM_MESSAGE',
      content: 'Skills obligatorias (bloqueo antes de editar, leer con read_file): noisy-erp (C:/Users/x/.gemini/skill-pool/noisy-erp/SKILL.md), deploy-cool (C:/Users/x/deploy-cool/SKILL.md)',
    }),
    JSON.stringify({
      systemMessage: { systemMessage: 'Skills obligatorias: noisy-erp (noisy-erp/SKILL.md), deploy-cool (deploy-cool/SKILL.md)' },
    }),
  ].join('\n') + '\n', 'utf8');

  const gateBlocked = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'skill-gate-hook.js'), {
    conversationId: 'ci-gate-1',
    workspacePaths: [fakeWs],
    cwd: fakeWs,
    transcriptPath: fakeTranscript,
    toolCall: { name: 'edit_file', args: { Path: path.join(fakeWs, 'index.js') } },
  });
  assert.strictEqual(gateBlocked.code, 0);
  const gateBlockedRes = JSON.parse(gateBlocked.out);
  assert.strictEqual(gateBlockedRes.decision, 'deny', 'skill gate must deny edits even when SYSTEM_MESSAGE mentions read_file + SKILL.md');
  assert.ok(gateBlockedRes.reason.includes('noisy-erp') && gateBlockedRes.reason.includes('deploy-cool'));

  // Edits inside .agents/ must never be self-blocked
  const gateAgents = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'skill-gate-hook.js'), {
    conversationId: 'ci-gate-1',
    workspacePaths: [fakeWs],
    cwd: fakeWs,
    transcriptPath: fakeTranscript,
    toolCall: { name: 'edit_file', args: { Path: path.join(fakeWs, '.agents', 'rules', 'workflow-rules.md') } },
  });
  assert.deepStrictEqual(JSON.parse(gateAgents.out), { decision: 'allow' }, 'skill gate must allow .agents/ edits');

  // Partial 2-line peek must NOT satisfy skill gate, and call_mcp_tool(apply_edits) must be blocked while read MCP tools pass
  fs.appendFileSync(fakeTranscript, JSON.stringify({
    step_index: 4,
    type: 'PLANNER_RESPONSE',
    tool_calls: [
      { name: 'read_file', args: { Path: JSON.stringify(path.join(fakeHome, '.gemini', 'skill-pool', 'noisy-erp', 'SKILL.md')), StartLine: 1, EndLine: 3 } },
    ],
  }) + '\n', 'utf8');
  const gatePartialPeek = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'skill-gate-hook.js'), {
    conversationId: 'ci-gate-1',
    workspacePaths: [fakeWs],
    cwd: fakeWs,
    transcriptPath: fakeTranscript,
    toolCall: { name: 'call_mcp_tool', args: { ToolName: 'apply_edits', Arguments: '{}' } },
  });
  assert.strictEqual(JSON.parse(gatePartialPeek.out).decision, 'deny', 'tiny partial read_file peek must not bypass skill gate and call_mcp_tool(apply_edits) must be gated');
  const gateMcpReadAllow = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'skill-gate-hook.js'), {
    conversationId: 'ci-gate-1',
    workspacePaths: [fakeWs],
    cwd: fakeWs,
    transcriptPath: fakeTranscript,
    toolCall: { name: 'call_mcp_tool', args: { ToolName: 'obsidian_status', Arguments: '{}' } },
  });
  assert.deepStrictEqual(JSON.parse(gateMcpReadAllow.out), { decision: 'allow' }, 'non-edit call_mcp_tool must always be allowed');

  // After real PLANNER_RESPONSE.tool_calls records read_file with double-JSON-encoded Windows paths, gate allows edit
  const winStyleNoisy = path.join(fakeHome, '.gemini', 'skill-pool', 'noisy-erp', 'SKILL.md').replace(/\//g, '\\');
  const winStyleLocal = path.join(fakeWs, '.agents', 'skills', 'deploy-cool', 'SKILL.md').replace(/\//g, '\\');
  fs.appendFileSync(fakeTranscript, [
    JSON.stringify({
      step_index: 6,
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        { name: 'read_file', args: { Path: JSON.stringify(winStyleNoisy) } },
        { name: 'read_file', args: { Path: JSON.stringify(winStyleLocal) } },
      ],
    }),
  ].join('\n') + '\n', 'utf8');
  const gatePassed = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'skill-gate-hook.js'), {
    conversationId: 'ci-gate-1',
    workspacePaths: [fakeWs],
    cwd: fakeWs,
    transcriptPath: fakeTranscript,
    toolCall: { name: 'edit_file', args: { Path: path.join(fakeWs, 'index.js') } },
  });
  assert.deepStrictEqual(JSON.parse(gatePassed.out), { decision: 'allow' }, 'skill gate must emit decision=allow once required SKILL.md files are read');

  // 3d. PreInvocation dynamic intent triggers + automatic memory recall + invocationNum guard
  const uiSkillSrc = path.join(tmpRoot, 'ext-ui-skill');
  fs.mkdirSync(uiSkillSrc, { recursive: true });
  fs.writeFileSync(path.join(uiSkillSrc, 'SKILL.md'), '---\nname: antislop-ui\ndescription: Pro UI skill\n---\n# UI\n', 'utf8');
  const importedUi = workspaceRouter.importSkillToPool(uiSkillSrc, { name: 'antislop-ui', overwrite: true });
  assert.strictEqual(importedUi.status, 'imported_to_pool');
  workspaceRouter.setIntentTrigger({
    id: 'ui-design',
    keywords: ['ui', 'diseño', 'css'],
    skills: ['antislop-ui'],
    ruleHint: 'Evitar gradientes genericos',
    enforceBeforeEdit: true,
  });

  // Follow-up invocationNum > 0 must immediately emit {} (0 tokens)
  const intentFollowup = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'intent-trigger-hook.js'), {
    conversationId: 'ci-intent-1', invocationNum: 2, workspacePaths: [fakeWs], cwd: fakeWs, lastUserInput: 'Mejora el diseno UI y SQLite WAL busy_timeout',
  });
  assert.deepStrictEqual(JSON.parse(intentFollowup.out), {}, 'invocationNum > 0 must skip immediately with {}');

  const intentMiss = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'intent-trigger-hook.js'), {
    conversationId: 'ci-intent-1', invocationNum: 0, workspacePaths: [fakeWs], cwd: fakeWs, lastUserInput: 'Que mejorarias de esta app para que consuma poco y no confunda a la ia',
  });
  assert.deepStrictEqual(JSON.parse(intentMiss.out), {}, 'casual/meta prompt must emit {} (0 tokens, no false-positive recall)');

  const intentHit = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'intent-trigger-hook.js'), {
    conversationId: 'ci-intent-1', invocationNum: 0, workspacePaths: [fakeWs], cwd: fakeWs, lastUserInput: 'Mejora el diseno UI de esta pantalla',
  });
  const intentHitMsg = JSON.parse(intentHit.out).injectSteps[0].systemMessage.systemMessage;
  assert.ok(intentHitMsg.includes('[Skill Trigger: ui-design]') && intentHitMsg.includes('antislop-ui/SKILL.md') && intentHitMsg.includes('Evitar gradientes genericos'));

  // Trigger with enforceBeforeEdit: true must block edits on unrouted workspace until triggered skill is read
  const intentTranscript = path.join(tmpRoot, 'intent-transcript.jsonl');
  fs.writeFileSync(intentTranscript, JSON.stringify({
    step_index: 1,
    type: 'PLANNER_RESPONSE',
    tool_calls: [{ name: 'call_mcp_tool', args: { ToolName: 'obsidian_skill', Arguments: JSON.stringify({ action: 'save', skill_name: 'antislop-ui' }) } }],
  }) + '\n', 'utf8');
  const intentGateDeny = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'skill-gate-hook.js'), {
    conversationId: 'ci-intent-1',
    workspacePaths: [tmpRoot],
    cwd: tmpRoot,
    transcriptPath: intentTranscript,
    toolCall: { name: 'edit_file', args: { Path: path.join(tmpRoot, 'app.css') } },
  });
  assert.strictEqual(JSON.parse(intentGateDeny.out).decision, 'deny', 'obsidian_skill(action=save) must NOT satisfy enforceBeforeEdit gate');
  assert.ok(JSON.parse(intentGateDeny.out).reason.includes('antislop-ui'));

  // Consolidated obsidian_skill(action=get) via call_mcp_tool MUST satisfy the skill gate
  fs.appendFileSync(intentTranscript, JSON.stringify({
    step_index: 2,
    type: 'PLANNER_RESPONSE',
    tool_calls: [{ name: 'call_mcp_tool', args: { ToolName: 'obsidian_skill', Arguments: JSON.stringify({ action: 'get', skill_name: 'antislop-ui' }) } }],
  }) + '\n', 'utf8');
  const intentGateAllowViaMcp = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'skill-gate-hook.js'), {
    conversationId: 'ci-intent-1',
    workspacePaths: [tmpRoot],
    cwd: tmpRoot,
    transcriptPath: intentTranscript,
    toolCall: { name: 'edit_file', args: { Path: path.join(tmpRoot, 'app.css') } },
  });
  assert.deepStrictEqual(JSON.parse(intentGateAllowViaMcp.out), { decision: 'allow' }, 'obsidian_skill(action=get) via call_mcp_tool must satisfy enforceBeforeEdit gate');

  // Automatic memory recall on relevant technical prompt (SQLite WAL)
  const intentMemHit = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'intent-trigger-hook.js'), {
    conversationId: 'ci-intent-1', invocationNum: 0, workspacePaths: [fakeWs], cwd: fakeWs, lastUserInput: 'Tengo error SQLITE_BUSY de concurrencia WAL en sqlite',
  });
  const intentMemMsg = JSON.parse(intentMemHit.out).injectSteps[0].systemMessage.systemMessage;
  assert.ok(intentMemMsg.includes('[Obsidian Memory Recall]') && intentMemMsg.includes('SQLite WAL Concurrency Fix'), 'PreInvocation must auto-recall relevant project memory');

  // Same memory must not repeat again in same conversationId
  const intentMemDedupe = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'intent-trigger-hook.js'), {
    conversationId: 'ci-intent-1', invocationNum: 0, workspacePaths: [fakeWs], cwd: fakeWs, lastUserInput: 'Sigue fallando SQLite WAL concurrency',
  });
  assert.deepStrictEqual(JSON.parse(intentMemDedupe.out), {}, 'already-recalled memory must not repeat in same conversationId');

  // 3d-bis. Stop hook automatic zero-spam session checkpointing (vague prompt -> agent summary + dedupe + home-dir guard)
  const stopTranscript = path.join(tmpRoot, 'stop-transcript.jsonl');
  fs.writeFileSync(stopTranscript, [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'Arreglalo y mejoralo' }),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      tool_calls: [{ name: 'edit_file', args: { Path: JSON.stringify(path.join(fakeWs, 'src', 'db.js')) } }],
    }),
    JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      content: '- Arreglado timeout SQLite WAL y pool de conexiones en src/db.js.',
    }),
  ].join('\n') + '\n', 'utf8');
  const stopOut = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'stop-checkpoint-hook.js'), {
    conversationId: 'ci-stop-1',
    terminationReason: 'NO_TOOL_CALL',
    continuationActive: false,
    workspacePaths: [fakeWs],
    cwd: fakeWs,
    transcriptPath: stopTranscript,
    lastUserInput: 'Arreglalo y mejoralo',
  });
  assert.strictEqual(stopOut.code, 0);
  assert.deepStrictEqual(JSON.parse(stopOut.out), {}, 'Stop hook must always emit {} (never block)');
  const todayStr = new Date().toISOString().split('T')[0];
  const autoSesFile = path.join(fakeVault, '03_Sesiones', `${todayStr} - my-cool-app.md`);
  assert.ok(fs.existsSync(autoSesFile), 'Stop hook must write daily session checkpoint when turn edited files');
  const autoSesContent = fs.readFileSync(autoSesFile, 'utf8');
  assert.ok(autoSesContent.includes('Arreglado timeout SQLite WAL'), 'vague prompt must use concise agent summary from transcript');
  assert.ok(autoSesContent.includes('`src/db.js`'), 'Stop hook must log clean relative workspace path');
  assert.ok(!autoSesContent.includes('Arreglalo y mejoralo'), 'Stop hook must not persist vague filler prompts');

  // Lazy call_mcp_tool(apply_edits) + read-only obsidian_session(list) + >300KB transcript tail-read
  const bigStopTranscript = path.join(tmpRoot, 'big-stop-transcript.jsonl');
  const fillerLine = JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'x'.repeat(4000) }) + '\n';
  fs.writeFileSync(bigStopTranscript, fillerLine.repeat(85) + [
    JSON.stringify({ step_index: 90, type: 'USER_INPUT', content: 'Actualiza rutas MCP en modo lazy' }),
    JSON.stringify({
      step_index: 91,
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        { name: 'call_mcp_tool', args: { ToolName: 'obsidian_session', Arguments: JSON.stringify({ action: 'list' }) } },
        { name: 'call_mcp_tool', args: { ToolName: 'apply_edits', Arguments: JSON.stringify({ edits: [{ path: 'src/lazy-mcp.js' }] }) } },
      ],
    }),
    JSON.stringify({
      step_index: 92,
      type: 'PLANNER_RESPONSE',
      content: '- Actualizado handler lazy MCP en src/lazy-mcp.js.',
    }),
  ].join('\n') + '\n', 'utf8');
  const stopLazyOut = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'stop-checkpoint-hook.js'), {
    conversationId: 'ci-stop-lazy',
    terminationReason: 'NO_TOOL_CALL',
    continuationActive: false,
    workspacePaths: [fakeWs],
    cwd: fakeWs,
    transcriptPath: bigStopTranscript,
    lastUserInput: 'Actualiza rutas MCP en modo lazy',
  });
  assert.deepStrictEqual(JSON.parse(stopLazyOut.out), {});
  const autoSesAfterLazy = fs.readFileSync(autoSesFile, 'utf8');
  assert.ok(autoSesAfterLazy.includes('`src/lazy-mcp.js`'), 'Stop hook must detect lazy call_mcp_tool(apply_edits) even on >300KB transcript and not skip on obsidian_session(list)');

  // Explicit obsidian_session(action=save) MUST suppress duplicate auto-checkpoint
  const manualSaveTranscript = path.join(tmpRoot, 'manual-save-transcript.jsonl');
  fs.writeFileSync(manualSaveTranscript, [
    JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'Guardar checkpoint manual' }),
    JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        { name: 'edit_file', args: { Path: JSON.stringify(path.join(fakeWs, 'src', 'never-auto-logged.js')) } },
        { name: 'call_mcp_tool', args: { ToolName: 'obsidian_session', Arguments: JSON.stringify({ action: 'save', summary: 'Manual save' }) } },
      ],
    }),
  ].join('\n') + '\n', 'utf8');
  await runChild(path.join(pluginRes.pluginDir, 'scripts', 'stop-checkpoint-hook.js'), {
    conversationId: 'ci-stop-manual',
    terminationReason: 'NO_TOOL_CALL',
    continuationActive: false,
    workspacePaths: [fakeWs],
    cwd: fakeWs,
    transcriptPath: manualSaveTranscript,
    lastUserInput: 'Guardar checkpoint manual',
  });
  assert.strictEqual(fs.readFileSync(autoSesFile, 'utf8').includes('never-auto-logged.js'), false, 'obsidian_session(action=save) must suppress duplicate auto-checkpoint');

  // Transient async-wait pause messages ("⏳ Ejecutando...") MUST NOT be logged as session milestones
  const waitTranscript = path.join(tmpRoot, 'wait-transcript.jsonl');
  fs.writeFileSync(waitTranscript, [
    JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'arranca' }),
    JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      tool_calls: [{ name: 'edit_file', args: { Path: JSON.stringify(path.join(fakeWs, 'src', 'transient-wait-edit.js')) } }],
    }),
    JSON.stringify({
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      content: '⏳ Ejecutando suite, empaquetando y subiendo a origin/main...',
    }),
  ].join('\n') + '\n', 'utf8');
  await runChild(path.join(pluginRes.pluginDir, 'scripts', 'stop-checkpoint-hook.js'), {
    conversationId: 'ci-stop-wait',
    terminationReason: 'NO_TOOL_CALL',
    continuationActive: false,
    workspacePaths: [fakeWs],
    cwd: fakeWs,
    transcriptPath: waitTranscript,
    lastUserInput: 'arranca',
  });
  assert.strictEqual(fs.readFileSync(autoSesFile, 'utf8').includes('transient-wait-edit.js'), false, 'Stop hook must skip transient async-wait status turns until final reply');

  // Security & single-source-of-truth invariants: no execSync in sync-engine, pack-plugin reuses plugin-installer
  const syncEngineSrc = fs.readFileSync(path.join(repoRoot, 'src', 'sync-engine.js'), 'utf8');
  assert.strictEqual(/\bexecSync\s*\(/.test(syncEngineSrc), false, 'src/sync-engine.js must not invoke shell-based execSync()');
  const packPluginSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'pack-plugin.js'), 'utf8');
  assert.ok(packPluginSrc.includes('plugin-installer.js') && packPluginSrc.includes('PLUGIN_RUNTIME_FILES') && packPluginSrc.includes('buildPluginHooksConfig'), 'scripts/pack-plugin.js must reuse plugin-installer single source of truth');

  // Home directory must NEVER produce a bogus project session or context snapshot
  const homeStopOut = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'stop-checkpoint-hook.js'), {
    conversationId: 'ci-stop-home',
    terminationReason: 'NO_TOOL_CALL',
    workspacePaths: [fakeHome],
    cwd: fakeHome,
    transcriptPath: stopTranscript,
    lastUserInput: 'Arreglar algo',
  });
  assert.deepStrictEqual(JSON.parse(homeStopOut.out), {});
  assert.strictEqual(fs.existsSync(path.join(fakeVault, '03_Sesiones', `${todayStr} - home.md`)), false, 'home dir must never create bogus session');
  assert.strictEqual(fastCtxMod.resolveProjectForWorkspace(fakeVault, { workspacePath: fakeHome }).projectName, null, 'home dir must not resolve as project');

  // 3e. Stack auto-recommendation + hook state TTL cleanup
  const uiWs = path.join(tmpRoot, 'landing-next');
  fs.mkdirSync(uiWs, { recursive: true });
  fs.writeFileSync(path.join(uiWs, 'package.json'), JSON.stringify({ name: 'landing-next', dependencies: { react: '^19.0.0', tailwindcss: '^4.0.0' } }), 'utf8');
  const rec = workspaceRouter.recommendWorkspaceScope(uiWs);
  assert.ok(rec.recommendedSkills.some((s) => s.name === 'antislop-ui'), 'recommend must suggest antislop-ui for React+Tailwind repo');

  const hookStateDir = path.join(tmpRoot, 'hook-state-ttl');
  fs.mkdirSync(hookStateDir, { recursive: true });
  const prevStateEnv = process.env.OBSIDIAN_HOOK_STATE_DIR;
  process.env.OBSIDIAN_HOOK_STATE_DIR = hookStateDir;
  const staleFile = path.join(hookStateDir, 'stale-conv.json');
  const freshFile = path.join(hookStateDir, 'fresh-conv.json');
  fs.writeFileSync(staleFile, '{}', 'utf8');
  fs.writeFileSync(freshFile, '{}', 'utf8');
  const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
  fs.utimesSync(staleFile, tenDaysAgo, tenDaysAgo);
  const pruneRes = workspaceRouter.pruneOldHookStates(7, true);
  if (prevStateEnv === undefined) delete process.env.OBSIDIAN_HOOK_STATE_DIR;
  else process.env.OBSIDIAN_HOOK_STATE_DIR = prevStateEnv;
  assert.strictEqual(pruneRes.pruned, 1);
  assert.strictEqual(fs.existsSync(staleFile), false);
  assert.strictEqual(fs.existsSync(freshFile), true);

  // Opt-out folder must emit {} (0 tokens)
  const silentWs = path.join(tmpRoot, 'silent-scratch');
  fs.mkdirSync(silentWs, { recursive: true });
  workspaceRouter.configureWorkspaceRoute({
    id: 'silent-scratch',
    workspacePath: silentWs,
    obsidianContext: false,
  });
  const hookSilentOut = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'session-start-hook.js'), {
    conversationId: 'ci-3', workspacePaths: [silentWs], cwd: silentWs,
  });
  assert.strictEqual(hookSilentOut.code, 0);
  assert.deepStrictEqual(JSON.parse(hookSilentOut.out), {});

  // 3f. Multi-surface incremental KI bridge + preserved created_at + team sync
  const ideKiDir = path.join(fakeHome, '.gemini', 'antigravity-ide', 'knowledge', 'native-ki-ide');
  fs.mkdirSync(path.join(ideKiDir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(ideKiDir, 'metadata.json'), JSON.stringify({
    title: 'Native IDE Knowledge',
    summary: 'Resumen v1 desde IDE',
    created_at: '2026-01-10T10:00:00.000Z',
    updated_at: '2026-01-10T10:00:00.000Z',
  }), 'utf8');
  fs.writeFileSync(path.join(ideKiDir, 'artifacts', 'overview.md'), 'Detalle inicial v1', 'utf8');
  syncEngine.syncKnowledgeToVault(fakeVault);
  const importedKiFile = path.join(fakeVault, '00_Agente', 'Memorias', 'Native IDE Knowledge.md');
  assert.ok(fs.existsSync(importedKiFile), 'syncKnowledgeToVault must scan secondary surfaces like ide');
  const kiRawV1 = fs.readFileSync(importedKiFile, 'utf8');
  assert.ok(kiRawV1.includes('Resumen v1 desde IDE'));
  // Add human notes and update KI in IDE surface -> incremental sync must update KI and keep human notes
  fs.writeFileSync(importedKiFile, kiRawV1.replace('---\n*Conexiones del Grafo:*', '## Notas Humanas\nAnotacion manual valiosa\n\n---\n*Conexiones del Grafo:*'), 'utf8');
  fs.writeFileSync(path.join(ideKiDir, 'metadata.json'), JSON.stringify({
    title: 'Native IDE Knowledge',
    summary: 'Resumen v2 actualizado',
    created_at: '2026-01-10T10:00:00.000Z',
    updated_at: '2026-02-15T12:00:00.000Z',
  }), 'utf8');
  syncEngine.syncKnowledgeToVault(fakeVault);
  const kiRawV2 = fs.readFileSync(importedKiFile, 'utf8');
  assert.ok(kiRawV2.includes('Resumen v2 actualizado'), 'incremental KI sync must refresh changed KI');
  assert.ok(kiRawV2.includes('Anotacion manual valiosa'), 'incremental KI sync must preserve ## Notas Humanas');

  // syncVaultToKnowledge must preserve created_at and skip native KI round-trip
  syncEngine.syncVaultToKnowledge(fakeVault);
  const exportedMetaPath = path.join(fakeHome, '.gemini', 'antigravity', 'knowledge', 'sqlite-wal-concurrency-fix', 'metadata.json');
  assert.ok(fs.existsSync(exportedMetaPath));
  const exportedMeta1 = JSON.parse(fs.readFileSync(exportedMetaPath, 'utf8'));
  const savedCreatedAt = exportedMeta1.created_at;
  syncEngine.syncVaultToKnowledge(fakeVault);
  const exportedMeta2 = JSON.parse(fs.readFileSync(exportedMetaPath, 'utf8'));
  assert.strictEqual(exportedMeta2.created_at, savedCreatedAt, 'syncVaultToKnowledge must preserve created_at');
  assert.strictEqual(fs.existsSync(path.join(fakeHome, '.gemini', 'antigravity', 'knowledge', 'native-ki-ide')), false, 'native KIs must not round-trip into knowledgeDir');

  // Team knowledge sync (.agents/knowledge/)
  syncEngine.saveNewMemory(fakeVault, {
    title: 'Team API Conventions',
    summary: 'Versionar endpoints bajo /api/v1.',
    content: 'Siempre usar prefijo /api/v1.',
    project: 'my-cool-app',
    tags: ['team', 'api'],
  });
  fs.mkdirSync(path.join(fakeWs, '.agents', 'knowledge'), { recursive: true });
  fs.writeFileSync(path.join(fakeWs, '.agents', 'knowledge', 'Teammate Postgres Tip.md'), '# Postgres Pool\nUsar max 10 conexiones.\n', 'utf8');
  const teamRes = syncEngine.syncTeamKnowledge(fakeVault, fakeWs, { project: 'my-cool-app' });
  assert.ok(teamRes.exported.includes('ANTIPATTERNS.md') && teamRes.exported.includes('Team API Conventions.md'));
  assert.ok(teamRes.imported.includes('Teammate Postgres Tip.md'));
  assert.ok(fs.existsSync(path.join(fakeVault, '00_Agente', 'Memorias', 'Teammate Postgres Tip.md')));

  // 3g. 1-hop [[wikilink]] graph recall + vault consolidation hygiene
  // Link SQLite WAL Concurrency Fix -> [[JWT Key Rotation Guide]] where target has ZERO lexical overlap with "sqlite wal"
  const sqliteNotePath = path.join(fakeVault, '00_Agente', 'Memorias', 'SQLite WAL Concurrency Fix.md');
  fs.appendFileSync(sqliteNotePath, '\nVer tambien [[JWT Key Rotation Guide]]\n', 'utf8');
  syncEngine.saveNewMemory(fakeVault, {
    title: 'JWT Key Rotation Guide',
    summary: 'Rotar claves criptograficas cada 30 dias sin downtime.',
    content: 'Usar pares Ed25519 con ventana de gracia.\nRef rota: `src/removed-legacy-auth.js`.',
    project: 'my-cool-app',
    tags: ['auth'],
  });
  syncEngine.buildContextManifest(fakeVault);
  const graphTriage = syncEngine.triageContext(fakeVault, 'sqlite wal concurrency', { project: 'my-cool-app', limit: 3 });
  assert.ok(graphTriage.memories.some((m) => m.title === 'JWT Key Rotation Guide' && m.viaGraph === 'SQLite WAL Concurrency Fix'), 'triageContext must expand 1-hop wikilink neighbors');
  const graphFastRecall = fastCtxMod.recallMemoriesFast(fakeVault, 'sqlite wal concurrency', { project: 'my-cool-app', limit: 3 });
  assert.ok(graphFastRecall.some((m) => m.title === 'JWT Key Rotation Guide' && m.viaGraph === 'SQLite WAL Concurrency Fix'), 'recallMemoriesFast must expand 1-hop graph neighbors');
  // Stemming + slug-normalized alias match check (Spanish plurals + spaced project alias)
  const stemRecall = fastCtxMod.recallMemoriesFast(fakeVault, 'rotaciones criptograficas claves', { project: 'My Cool App', limit: 2 });
  assert.ok(stemRecall.some((m) => m.title === 'JWT Key Rotation Guide' && m.snippet && m.snippet.length > 0), 'recallMemoriesFast must match Spanish stems and spaced project aliases with snippet');

  // Consolidation: detect near-duplicate + broken workspace ref + safe archive
  syncEngine.saveNewMemory(fakeVault, {
    title: 'SQLite WAL Concurrency Fix Duplicate',
    summary: 'Activar journal_mode WAL y busy_timeout 5000ms en SQLite.',
    content: 'Copia corta.',
    project: 'my-cool-app',
    tags: ['sqlite', 'wal'],
  });
  const hyDry = syncEngine.consolidateVault(fakeVault, { dryRun: true, workspacePath: fakeWs, project: 'my-cool-app' });
  assert.ok(hyDry.duplicates.length >= 1, 'consolidateVault dryRun must detect near-duplicate memory');
  assert.ok(hyDry.brokenRefs.some((b) => b.missingFiles.includes('src/removed-legacy-auth.js')), 'consolidateVault must detect broken workspace file refs');
  const hyApply = syncEngine.consolidateVault(fakeVault, { dryRun: false, archive: true, workspacePath: fakeWs, project: 'my-cool-app' });
  assert.ok(hyApply.archived.length >= 1, 'consolidateVault archive must safely move duplicates to 99_Archivo/Memorias/');
  assert.ok(fs.existsSync(path.join(fakeVault, '99_Archivo', 'Memorias')));

  // 4. Consolidated MCP server + Native Antigravity 2.0 MCP App (ui://) from non-workspace CWD
  const mcpResponses = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(pluginRes.pluginDir, 'scripts', 'mcp-server.js')], {
      cwd: tmpRoot,
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, OBSIDIAN_VAULT_PATH: fakeVault },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const resMap = {};
    let buf = '';
    let mcpTimeout = null;
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.id) resMap[msg.id] = msg;
        if (Object.keys(resMap).length >= 19) {
          clearTimeout(mcpTimeout);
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
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'obsidian_workspace_scope', arguments: { action: 'inspect', workspacePath: fakeWs } } },
      { jsonrpc: '2.0', id: 12, method: 'resources/list', params: {} },
      { jsonrpc: '2.0', id: 13, method: 'resources/read', params: { uri: 'ui://obsidian/hub.html' } },
      { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'obsidian_hub_ui', arguments: {} } },
      { jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: 'obsidian_ui_action', arguments: { action: 'refresh' } } },
      { jsonrpc: '2.0', id: 16, method: 'tools/call', params: { name: 'obsidian_consolidate', arguments: { dryRun: true, workspacePath: fakeWs } } },
      { jsonrpc: '2.0', id: 17, method: 'tools/call', params: { name: 'obsidian_memory', arguments: { kind: 'rule', content: 'Usar siempre consultas parametrizadas', project: 'my-cool-app', workspacePath: fakeWs } } },
      { jsonrpc: '2.0', id: 18, method: 'tools/call', params: { name: 'obsidian_save_memory', arguments: { title: 'SQLite WAL Concurrency Fix Notes', summary: 'Activar journal_mode WAL y busy_timeout 5000ms en SQLite.', content: 'Extra tip.', project: 'my-cool-app' } } },
      { jsonrpc: '2.0', id: 19, method: 'tools/call', params: { name: 'obsidian_vault', arguments: { action: 'status' } } },
    ];
    for (const r of reqs) child.stdin.write(JSON.stringify(r) + '\n');
    mcpTimeout = setTimeout(() => { child.kill(); reject(new Error('MCP timeout')); }, 6000);
  });

  const pkgVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version;
  assert.strictEqual(mcpResponses[1].result.serverInfo.version, pkgVersion, 'MCP initialize must report package version dynamically');
  assert.ok(mcpResponses[1].result.capabilities.resources, 'MCP initialize must declare resources capability for MCP App');

  const tools = mcpResponses[2].result.tools;
  assert.strictEqual(tools.length, 5, 'v1.15.0 must expose 4 model-visible tools + 1 app-only UI action');
  assert.strictEqual(new Set(tools.map((t) => t.name)).size, 5);
  const visibleSchemaBytes = Buffer.byteLength(JSON.stringify(tools.filter((t) => t.name !== 'obsidian_ui_action')), 'utf8');
  assert.ok(visibleSchemaBytes < 2600, `4-tool visible MCP schema must stay <2.6KB, got ${visibleSchemaBytes}B`);
  const hubTool = tools.find((t) => t.name === 'obsidian_hub_ui');
  assert.strictEqual(hubTool._meta.ui.resourceUri, 'ui://obsidian/hub.html');
  assert.strictEqual(hubTool._meta['com.google.antigravity/ui'].entrypoints.length, 2);
  const appOnlyTool = tools.find((t) => t.name === 'obsidian_ui_action');
  assert.deepStrictEqual(appOnlyTool._meta.ui.visibility, ['app']);

  assert.ok(mcpResponses[3].result.content[0].text.includes('my-cool-app'));
  assert.ok(!mcpResponses[4].result.isError && mcpResponses[4].result.content[0].text.includes('PRAGMA journal_mode=WAL'));
  assert.ok(mcpResponses[5].result.content[0].text.includes('Sin notas'));
  assert.ok(mcpResponses[6].result.content[0].text.includes('[Truncado'));
  assert.ok(mcpResponses[7].result.content[0].text.includes('Nunca usar fs sync'));
  assert.strictEqual(mcpResponses[8].result.isError, true, 'obsidian_read_note must block path traversal outside vault');
  assert.deepStrictEqual(mcpResponses[9].result, {}, 'MCP ping must return empty object');
  assert.strictEqual(mcpResponses[10].result.isError, true, 'obsidian_learn must enforce Hermes USER.md 1500-char quota');
  const scopeInspect = JSON.parse(mcpResponses[11].result.content[0].text);
  assert.strictEqual(scopeInspect.route.matched, true);
  assert.ok(scopeInspect.route.mandatorySkills.includes('noisy-erp'));

  const resList = mcpResponses[12].result.resources;
  assert.strictEqual(resList[0].uri, 'ui://obsidian/hub.html');
  assert.strictEqual(resList[0].mimeType, 'text/html;profile=mcp-app');
  const htmlContent = mcpResponses[13].result.contents[0].text;
  assert.ok(htmlContent.includes('ui/initialize') && htmlContent.includes('ui/update-model-context'));
  // Syntax-verify embedded MCP App JS script so runtime never breaks with a blank frame
  const scriptMatch = htmlContent.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch && scriptMatch[1], 'MCP App HTML must contain inline script');
  new Function(scriptMatch[1]);
  const hubStruct = mcpResponses[14].result.structuredContent;
  assert.ok(hubStruct && hubStruct.graph && hubStruct.hygiene && hubStruct.settings && hubStruct.tokenMetrics);
  assert.ok(hubStruct.graph.nodes.length > 0 && hubStruct.graph.edges.length > 0, 'hub graph must include real connected edges');
  assert.ok(hubStruct.graph.nodes.some((n) => n.group === 'memory' && n.path && n.path.endsWith('.md')), 'hub graph nodes must preserve group and relPath');
  assert.ok(mcpResponses[15].result.structuredContent && mcpResponses[15].result.structuredContent.stats);
  const consolidateOut = JSON.parse(mcpResponses[16].result.content[0].text);
  assert.strictEqual(consolidateOut.status, 'ok');
  assert.ok(mcpResponses[17].result.content[0].text.includes('duplicado omitido'), 'obsidian_memory(rule) via MCP must deduplicate existing project rules');
  assert.ok(mcpResponses[18].result.content[0].text.includes('fusionada'), 'obsidian_save_memory must auto-merge near-duplicate memory instead of creating vault rot');
  assert.ok(mcpResponses[19].result.content[0].text.includes('"connected":true'), 'obsidian_vault(status) must return vault status');

  // 5. Token profile ultra-lean + remove antipattern + archive/delete note verification
  const rmApRes = syncEngine.removeProjectAntipattern(fakeVault, 'my-cool-app', 'Nunca usar fs sync en hot paths', fakeWs);
  assert.ok(rmApRes.removed >= 1, 'removeProjectAntipattern must delete matching rule');
  assert.strictEqual(syncEngine.listProjectAntipatterns(fakeVault, 'my-cool-app').some((a) => a.includes('Nunca usar fs sync')), false);

  syncEngine.saveNewMemory(fakeVault, { title: 'Temp Note To Archive', summary: 'tmp', content: 'tmp', project: 'my-cool-app' });
  const arcRes = syncEngine.deleteOrArchiveNote(fakeVault, '00_Agente/Memorias/Temp Note To Archive.md', 'archive');
  assert.strictEqual(arcRes.status, 'ok');
  assert.ok(arcRes.movedTo && arcRes.movedTo.startsWith('99_Archivo/'));

  skillInstaller.refreshBrainRule(fakeVault, { tokenProfile: 'ultra', sessionStartEnabled: false });
  const ultraRule = fs.readFileSync(path.join(pluginRes.pluginDir, 'rules', 'AGENTS.md'), 'utf8');
  assert.ok(Buffer.byteLength(ultraRule, 'utf8') < 800, `ultra-lean rule must stay <800 bytes, got ${Buffer.byteLength(ultraRule, 'utf8')}`);
  const disabledSesRouted = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'session-start-hook.js'), {
    conversationId: 'ci-disabled-ses', workspacePaths: [fakeWs], cwd: fakeWs,
  });
  const disabledRoutedMsg = JSON.parse(disabledSesRouted.out).injectSteps[0].systemMessage.systemMessage;
  assert.strictEqual(disabledRoutedMsg.includes('[Obsidian Context:'), false, 'sessionStartEnabled: false must omit Obsidian Context while keeping mandatory route skills');
  const disabledSesPlain = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'session-start-hook.js'), {
    conversationId: 'ci-disabled-ses-2', workspacePaths: [uiWs], cwd: uiWs,
  });
  assert.deepStrictEqual(JSON.parse(disabledSesPlain.out), {}, 'sessionStartEnabled: false on unrouted workspace must emit {} (0 tokens)');

  // 5b. Skill recall (short 4-char cross-project skill like "beta"), YAML >- parser, manifest dedupe, multi-term search, peek sections & AGENTS.md lookup rule
  const foldedSkillDir = path.join(fakeWs, '.agents', 'skills', 'folded-desc');
  fs.mkdirSync(foldedSkillDir, { recursive: true });
  fs.writeFileSync(path.join(foldedSkillDir, 'SKILL.md'), [
    '---',
    'name: folded-desc',
    'description: >-',
    '  Playbook multilinea para despliegue seguro',
    '  en servidores remotos.',
    '---',
    '# Folded Desc',
    'Contenido.',
  ].join('\n'), 'utf8');
  const parsedFolded = syncEngine.parseSkillMd(path.join(foldedSkillDir, 'SKILL.md'));
  assert.strictEqual(parsedFolded.description, 'Playbook multilinea para despliegue seguro en servidores remotos.', 'parseSkillMd must parse YAML >- folded descriptions');

  const betaSkillMd = [
    '---',
    'title: "Skill: beta"',
    'type: antigravity-skill',
    'scope: project',
    'project: "beta"',
    'updated: 2026-12-21',
    '---',
    '# Skill: beta (Proyecto: beta)',
    '> [!INFO] **Metadatos de la Skill**',
    '> - **Nombre**: `beta`',
    '> - **Proyecto**: `beta`',
    '> - **Descripción**: Instrucciones y credenciales para conectar por SSH al servidor beta.tiendareco.com.',
    '',
    '## Reglas de Seguridad',
    'No tocar produccion. ' + 'Detalle operativo de relleno. '.repeat(60),
    '',
    '## Credenciales de Acceso',
    '- Alias SSH: `ssh serv38` (IP `93.95.210.71`, usuario `informaticaSSH`)',
    '- URL: `https://beta.tiendareco.com/`',
    '',
    '## Historico de Fixes',
    'Listado historico.',
  ].join('\n');
  fs.mkdirSync(path.join(fakeVault, '01_Skills'), { recursive: true });
  fs.mkdirSync(path.join(fakeVault, '02_Proyectos', 'beta', 'Skills'), { recursive: true });
  fs.writeFileSync(path.join(fakeVault, '01_Skills', 'beta.md'), betaSkillMd, 'utf8');
  fs.writeFileSync(path.join(fakeVault, '02_Proyectos', 'beta', 'Skills', 'beta.md'), betaSkillMd, 'utf8');
  syncEngine.saveNewMemory(fakeVault, {
    title: 'Despliegue Fleet MDM en Beta',
    summary: 'Despliegue Docker Fleet MDM en servidor beta mdm.example.com',
    content: 'Detalle historico MDM en beta.',
    project: 'MDM',
    tags: ['mdm', 'beta'],
  });
  const dedupedManifest = syncEngine.buildContextManifest(fakeVault);
  const betaSkillEntries = dedupedManifest.skills.filter((s) => s.name === 'beta');
  assert.strictEqual(betaSkillEntries.length, 1, 'buildContextManifest must deduplicate 01_Skills vs 02_Proyectos/*/Skills');
  assert.strictEqual(betaSkillEntries[0].project, 'beta', 'manifest skill must preserve project');
  assert.ok(betaSkillEntries[0].bodyExcerpt && betaSkillEntries[0].bodyExcerpt.includes('serv38'), 'manifest skill must index credentials/SSH in bodyExcerpt');

  // Freshness overlay for newly added 01_Skills/*.md without rebuilding manifest
  const freshSkillPath = path.join(fakeVault, '01_Skills', 'erp-fresh.md');
  fs.writeFileSync(freshSkillPath, [
    '---',
    'title: "Skill: erp-fresh"',
    'scope: project',
    'project: "erp-fresh"',
    '---',
    '> [!INFO] **Metadatos**',
    '> - **Descripción**: Credenciales SSH para servidor erp-fresh.',
    '## Credenciales de Acceso',
    '- Alias: `ssh erp99`',
  ].join('\n'), 'utf8');
  const freshSkillTime = new Date(Date.now() + 5000);
  fs.utimesSync(freshSkillPath, freshSkillTime, freshSkillTime);

  // Cross-workspace recall from my-cool-app when user asks to connect to "beta"
  const betaRecall = fastCtxMod.recallMemoriesFast(fakeVault, 'metete en beta y revisa el error', { project: 'my-cool-app', limit: 2 });
  assert.ok(betaRecall.length >= 1 && betaRecall[0].kind === 'skill' && betaRecall[0].skillName === 'beta', `expected Skill beta as #1 cross-workspace recall, got: ${JSON.stringify(betaRecall)}`);
  const freshSkillRecall = fastCtxMod.recallMemoriesFast(fakeVault, 'conecta a erp-fresh por ssh', { project: 'my-cool-app', limit: 2 });
  assert.ok(freshSkillRecall.some((r) => r.kind === 'skill' && r.skillName === 'erp-fresh'), 'loadContextManifestFast must pick up fresh 01_Skills edits immediately');

  // End-to-end PreInvocation hook check with actionable skill recall + section="Credenciales" + sibling noise pruning
  const siblingSkillPath = path.join(fakeVault, '01_Skills', 'tercocer.md');
  fs.writeFileSync(siblingSkillPath, [
    '---',
    'title: "Skill: tercocer"',
    'scope: project',
    'project: "beta"',
    '---',
    '> [!INFO] **Metadatos**',
    '> - **Descripción**: Catalogo comercial de azulejos Tercocer 2026.',
    '## Catalogo',
    'Tarifas y margenes de azulejos.',
  ].join('\n'), 'utf8');
  syncEngine.buildContextManifest(fakeVault);

  const betaRecallPruned = fastCtxMod.recallMemoriesFast(fakeVault, 'metete en beta y revisa el error', { project: 'my-cool-app', limit: 2 });
  assert.strictEqual(betaRecallPruned.length, 1, `exact skill recall must prune unrelated sibling noise, got: ${JSON.stringify(betaRecallPruned)}`);
  assert.strictEqual(betaRecallPruned[0].skillName, 'beta');
  assert.strictEqual(betaRecallPruned[0].suggestedSection, 'Credenciales');

  const bothExplicitRecall = fastCtxMod.recallMemoriesFast(fakeVault, 'compara beta y tercocer', { project: 'my-cool-app', limit: 2 });
  assert.strictEqual(bothExplicitRecall.length, 2, 'explicitly naming two skills must keep both in recall');

  const betaHookOut = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'intent-trigger-hook.js'), {
    conversationId: 'ci-beta-recall',
    invocationNum: 0,
    lastUserInput: 'metete en beta y mira los logs de nginx',
    workspacePaths: [fakeWs],
    cwd: fakeWs,
  });
  assert.strictEqual(betaHookOut.code, 0);
  const betaHookMsg = JSON.parse(betaHookOut.out).injectSteps[0].systemMessage.systemMessage;
  assert.ok(betaHookMsg.includes('[Obsidian Skill Recall]') && betaHookMsg.includes('obsidian_read(skill="beta", section="Credenciales")'), `PreInvocation must inject actionable section-targeted skill recall for beta, got: ${betaHookMsg}`);
  assert.strictEqual(betaHookMsg.includes('tercocer'), false, `PreInvocation must not inject sibling noise tercocer when user asked for beta: ${betaHookMsg}`);

  // Bounded getSkill() + section extraction + bloatedSkills hygiene (>25 KB)
  const hugeSkillPath = path.join(fakeVault, '01_Skills', 'huge-beta.md');
  const hugeBody = [
    '---',
    'title: "Skill: huge-beta"',
    'scope: project',
    'project: "beta"',
    '---',
    '# Skill: huge-beta',
    '## Reglas de Seguridad',
    'No tocar produccion.',
    '',
    '## Historico Largo',
    'Linea de log historico repetitiva para simular skill inflada. '.repeat(500),
    '',
    '## Credenciales de Acceso',
    '- Alias SSH: `ssh huge44`',
    '- IP: `10.99.88.77`',
    '',
    '## Otros Procedimientos',
    'Notas finales.',
  ].join('\n');
  fs.writeFileSync(hugeSkillPath, hugeBody, 'utf8');
  const boundedSkill = syncEngine.getSkill(fakeVault, 'huge-beta', fakeWs);
  assert.ok(boundedSkill.content.length < 6200, `default getSkill must bound huge skills, got ${boundedSkill.content.length} chars`);
  assert.ok(boundedSkill.content.includes('ssh huge44') && boundedSkill.content.includes('Secciones disponibles:'), 'bounded getSkill must retain Credenciales block and list sections');
  const sectionOnlySkill = syncEngine.getSkill(fakeVault, 'huge-beta', fakeWs, { section: 'Credenciales' });
  assert.ok(sectionOnlySkill.content.length < 1000 && sectionOnlySkill.content.includes('10.99.88.77') && !sectionOnlySkill.content.includes('Linea de log historico'), 'section-scoped getSkill must return only requested section');
  const fullSkill = syncEngine.getSkill(fakeVault, 'huge-beta', fakeWs, { full: true });
  assert.strictEqual(fullSkill.content.length, hugeBody.length, 'getSkill({ full: true }) must return complete content');
  const peekSec = syncEngine.peekMemory(fakeVault, 'huge-beta', { section: 'Credenciales' });
  assert.ok(peekSec.solution.includes('10.99.88.77') && peekSec.solution.length < 600, 'peekMemory({ section }) must extract targeted section');
  const bloatAudit = syncEngine.consolidateVault(fakeVault, { dryRun: true, workspacePath: fakeWs });
  assert.ok(Array.isArray(bloatAudit.bloatedSkills) && bloatAudit.bloatedSkills.some((b) => b.name === 'huge-beta' && b.sizeKB >= 25), 'consolidateVault must flag bloated skills >= 25 KB');

  // Triage by host inside skill bodyExcerpt + Peek prioritizing credentials section & listing headings
  const triageByHost = syncEngine.triageContext(fakeVault, 'ssh serv38 credenciales');
  assert.ok(triageByHost.skillMatch && triageByHost.skillMatch.name === 'beta', 'triageContext must match skill by SSH host in bodyExcerpt');
  const peekBeta = syncEngine.peekMemory(fakeVault, 'beta');
  assert.ok(peekBeta.solution.includes('serv38') && peekBeta.solution.includes('Secciones disponibles:'), `peekMemory must prioritize credentials block and list sections on long skills, got: ${peekBeta.solution.slice(0, 220)}`);

  // Multi-term accent-insensitive MCP search ("credenciales beta" non-contiguous)
  const mcpSearchRes = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(pluginRes.pluginDir, 'scripts', 'mcp-server.js')], {
      cwd: tmpRoot,
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, OBSIDIAN_VAULT_PATH: fakeVault },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buf = '';
    const map = {};
    const timer = setTimeout(() => { child.kill(); reject(new Error('MCP search timeout')); }, 5000);
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const l of lines) {
        if (!l.trim()) continue;
        const msg = JSON.parse(l);
        if (msg.id) map[msg.id] = msg;
        if (Object.keys(map).length >= 4) {
          clearTimeout(timer);
          child.kill();
          resolve(map);
        }
      }
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'obsidian_triage', arguments: { query: 'credenciales beta', mode: 'search' } } }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'obsidian_triage', arguments: { query: 'ssh serv38', mode: 'triage' } } }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'obsidian_skill', arguments: { action: 'get', skill_name: 'huge-beta', section: 'Credenciales' } } }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'obsidian_peek', arguments: { noteName: 'huge-beta', section: 'Credenciales' } } }) + '\n');
  });
  assert.ok(mcpSearchRes[1].result.content[0].text.includes('[[beta]]'), `multi-term obsidian_search must find beta for "credenciales beta", got: ${mcpSearchRes[1].result.content[0].text}`);
  assert.ok(mcpSearchRes[2].result.content[0].text.includes('obsidian_skill(action="get", skill_name="beta")'), `obsidian_triage must return actionable skill hint, got: ${mcpSearchRes[2].result.content[0].text}`);
  assert.ok(mcpSearchRes[3].result.content[0].text.includes('ssh huge44') && mcpSearchRes[3].result.content[0].text.length < 1000, 'MCP obsidian_skill(get, section) must return compact targeted section');
  assert.ok(mcpSearchRes[4].result.content[0].text.includes('10.99.88.77') && mcpSearchRes[4].result.content[0].text.length < 800, 'MCP obsidian_peek(section) must return compact targeted section');

  // Verify AGENTS.md lookup protocol enforces querying Obsidian before claiming missing credentials (ES/EN/ultra)
  const ruleEsCheck = skillInstaller.buildCompactBrainRule({
    vaultPath: fakeVault, aiName: 'Pedro', userCallsign: 'Usuario', personality: '', personalityConfigured: true,
    proactiveLookup: true, autoSave: true, isEn: false, tokenProfile: 'balanced',
  });
  const ruleEnCheck = skillInstaller.buildCompactBrainRule({
    vaultPath: fakeVault, aiName: 'Pedro', userCallsign: 'User', personality: '', personalityConfigured: true,
    proactiveLookup: true, autoSave: true, isEn: true, tokenProfile: 'balanced',
  });
  assert.ok(ruleEsCheck.includes('credenciales') && ruleEsCheck.includes('obsidian_read'), 'ES AGENTS.md must instruct querying Obsidian via obsidian_read before claiming missing credentials');
  assert.ok(ruleEnCheck.includes('credentials') && ruleEnCheck.includes('obsidian_read'), 'EN AGENTS.md must instruct querying Obsidian via obsidian_read before claiming missing credentials');

  // v1.15.0: duplicateSkills detection (multi-scope + similar content), 12KB bloat threshold,
  // compactSkill() backup+history split+local sync, auto-takeaway, bloatWarning, and auto-toggle skill-gate
  const dupGlobalDir = path.join(fakeHome, '.gemini', 'config', 'skills', 'dup-scope-skill');
  const dupWsDir = path.join(fakeWs, '.agents', 'skills', 'dup-scope-skill');
  fs.mkdirSync(dupGlobalDir, { recursive: true });
  fs.mkdirSync(dupWsDir, { recursive: true });
  const sharedSkillBody = '---\nname: dup-scope-skill\ndescription: Shared test skill\n---\n# Shared\n' + 'Regla operativa critica servidor produccion nginx php mariadb backup. '.repeat(25);
  fs.writeFileSync(path.join(dupGlobalDir, 'SKILL.md'), sharedSkillBody, 'utf8');
  fs.writeFileSync(path.join(dupWsDir, 'SKILL.md'), sharedSkillBody, 'utf8');
  fs.writeFileSync(path.join(fakeVault, '01_Skills', 'clone-beta.md'), hugeBody.replace('huge-beta', 'clone-beta'), 'utf8');

  const v115Audit = syncEngine.consolidateVault(fakeVault, { dryRun: true, workspacePath: fakeWs });
  assert.ok(Array.isArray(v115Audit.duplicateSkills) && v115Audit.duplicateSkills.some((d) => d.kind === 'multi-scope' && d.skillA === 'dup-scope-skill'), 'consolidateVault must detect multi-scope duplicate skills');
  assert.ok(v115Audit.duplicateSkills.some((d) => d.kind === 'similar-content'), 'consolidateVault must detect near-duplicate skill bodies');

  // Compact huge-beta -> slim active skill retaining Credenciales + searchable history memory + backup in 99_Archivo/Skills/
  const localHugeDir = path.join(fakeHome, '.gemini', 'config', 'skills', 'huge-beta');
  fs.mkdirSync(localHugeDir, { recursive: true });
  fs.writeFileSync(path.join(localHugeDir, 'SKILL.md'), hugeBody, 'utf8');
  const compactRes = syncEngine.compactSkill(fakeVault, 'huge-beta', { workspacePath: fakeWs });
  assert.strictEqual(compactRes.status, 'ok', 'compactSkill must succeed on huge-beta');
  assert.ok(compactRes.afterKB < 8 && compactRes.savedTokensApprox > 4000, `compactSkill must slash size & tokens, got ${JSON.stringify(compactRes)}`);
  assert.ok(fs.existsSync(compactRes.backupPath), 'compactSkill must back up original in 99_Archivo/Skills/');
  assert.ok(fs.existsSync(compactRes.historyNotePath), 'compactSkill must write searchable history note in 00_Agente/Memorias/');
  const slimmedVaultSkill = fs.readFileSync(hugeSkillPath, 'utf8');
  assert.ok(slimmedVaultSkill.includes('ssh huge44') && slimmedVaultSkill.includes('[[Historico Skill - huge-beta]]'), 'slimmed skill must keep Credenciales and link history note');
  const slimmedLocalSkill = fs.readFileSync(path.join(localHugeDir, 'SKILL.md'), 'utf8');
  assert.ok(slimmedLocalSkill.length < 8500 && slimmedLocalSkill.includes('ssh huge44'), 'compactSkill must sync slimmed content to local SKILL.md');

  // Auto-takeaway on saveNewMemory + >12KB bloatWarning & Prompt-Cache immutable description on saveHermesSkill
  const autoTkMem = syncEngine.saveNewMemory(fakeVault, {
    title: 'Auto Takeaway Test',
    summary: 'Siempre usar prepared statements en PostgreSQL para evitar SQL injection.',
    content: 'Detalles de seguridad SQL.',
    project: 'my-cool-app',
  });
  assert.ok(/^takeaway:\s*"Siempre usar prepared statements/m.test(fs.readFileSync(autoTkMem.path, 'utf8')), 'saveNewMemory must auto-generate takeaway');
  const bloatSaveRes = syncEngine.saveHermesSkill(fakeVault, { skill_name: 'warn-big-skill', content: '# Big\n' + 'detalle operativo '.repeat(900) });
  assert.ok(bloatSaveRes.sizeKB > 12 && bloatSaveRes.bloatWarning, 'saveHermesSkill must emit bloatWarning >12 KB');
  const globalWarnSkill = path.join(fakeHome, '.gemini', 'config', 'skills', 'warn-big-skill', 'SKILL.md');
  const descV1 = fs.readFileSync(globalWarnSkill, 'utf8').match(/^description:\s*>\r?\n\s+([^\r\n]+)/m)[1];
  assert.ok(!/Version:\s*[0-9.]+/i.test(descV1), 'global SKILL.md frontmatter description must NOT embed mutable Version (protects Prompt Cache)');
  syncEngine.saveHermesSkill(fakeVault, { skill_name: 'warn-big-skill', content: '# Big v2\n' + 'detalle operativo '.repeat(900) });
  const descV2 = fs.readFileSync(globalWarnSkill, 'utf8').match(/^description:\s*>\r?\n\s+([^\r\n]+)/m)[1];
  assert.strictEqual(descV2, descV1, 'global SKILL.md frontmatter description must remain cache-immutable across version bumps');

  // Direct verification of new 4-tool canonical MCP surface (obsidian_read, obsidian_save, obsidian_admin)
  const mcpServerMod = require(path.join(pluginRes.pluginDir, 'scripts', 'mcp-server.js'));
  const prevVaultEnv = process.env.OBSIDIAN_VAULT_PATH;
  process.env.OBSIDIAN_VAULT_PATH = fakeVault;
  try {
    const readSkillRes = await mcpServerMod.executeTool('obsidian_read', { skill: 'beta', section: 'Credenciales' });
    assert.ok(!readSkillRes.isError && readSkillRes.content[0].text.includes('serv38'), 'obsidian_read(skill, section) must return targeted credentials');
    const readCtxRes = await mcpServerMod.executeTool('obsidian_read', { mode: 'context', workspacePath: fakeWs });
    assert.ok(!readCtxRes.isError && readCtxRes.content[0].text.includes('my-cool-app'), 'obsidian_read(mode=context) must return project snapshot');
    const saveMemRes = await mcpServerMod.executeTool('obsidian_save', { kind: 'memory', title: 'Unified Save Test', summary: 'Guardado via obsidian_save unificado.', content: 'Detalle tecnico.', project: 'my-cool-app' });
    assert.ok(!saveMemRes.isError && saveMemRes.content[0].text.includes('Unified Save Test'), 'obsidian_save(kind=memory) must save cleanly');
    const adminStatusRes = await mcpServerMod.executeTool('obsidian_admin', { action: 'status' });
    assert.ok(!adminStatusRes.isError && adminStatusRes.content[0].text.includes('"connected":true'), 'obsidian_admin(status) must return vault status');

    // Zero-Scan Memory tests: buildRepoMapFast, SessionStart Mapa:, Stop Hotspots, PreInvocation [Obsidian Map],
    // obsidian_read(mode=map), and strict anti-leak (block antigravity-obsidian self-recall & unrelated project skills)
    const monoWs = path.join(tmpRoot, 'mono-erp');
    fs.mkdirSync(path.join(monoWs, 'apps', 'api', 'src'), { recursive: true });
    fs.mkdirSync(path.join(monoWs, 'apps', 'web', 'src'), { recursive: true });
    fs.mkdirSync(path.join(monoWs, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(monoWs, 'package.json'), JSON.stringify({ name: 'mono-erp', scripts: { test: 'node test.js', build: 'tsc' } }), 'utf8');
    fs.writeFileSync(path.join(monoWs, 'apps', 'api', 'src', 'main.ts'), 'console.log("api");', 'utf8');
    fs.writeFileSync(path.join(monoWs, 'apps', 'api', 'src', 'presupuestos.service.ts'), 'export const p = 1;', 'utf8');
    fs.writeFileSync(path.join(monoWs, 'apps', 'web', 'src', 'App.tsx'), 'export default function App(){}', 'utf8');
    fs.writeFileSync(path.join(monoWs, 'scripts', 'deploy-prod.py'), 'print("deploy")', 'utf8');

    const mapRes = syncEngine.buildRepoMapFast(monoWs);
    assert.ok(mapRes.entrypoints.some((e) => e.includes('apps/api/src/main.ts')), 'buildRepoMapFast must detect monorepo entrypoints');
    assert.ok(mapRes.commands.some((c) => c.label === 'deploy' && c.cmd.includes('deploy-prod.py')), 'buildRepoMapFast must detect deploy scripts');

    const syncedMono = syncEngine.syncProject(fakeVault, monoWs);
    const monoArchTxt = fs.readFileSync(syncedMono.path, 'utf8');
    assert.ok(monoArchTxt.includes('## Mapa del Código') && monoArchTxt.includes('apps/api/src/main.ts'), 'syncProject must write ## Mapa del Código');

    // SessionStart must inject compact Mapa:
    const monoSnap = fastCtxMod.getProjectContextSnapshotFast(fakeVault, { workspacePath: monoWs, maxChars: 1000 });
    assert.ok(monoSnap.text.includes('Mapa:') && monoSnap.text.includes('deploy-prod.py'), `SessionStart must inject compact Mapa:, got: ${monoSnap.text}`);

    // Stop hook must upsert ## Hotspots Activos on real code edit
    const monoStopTr = path.join(tmpRoot, 'mono-stop.jsonl');
    fs.writeFileSync(monoStopTr, [
      JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'Arregla presupuestos ventas en API' }),
      JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Path: JSON.stringify(path.join(monoWs, 'apps', 'api', 'src', 'presupuestos.service.ts')) } }] }),
      JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', content: 'Corregido calculo de presupuestos ventas en presupuestos.service.ts.' }),
    ].join('\n') + '\n', 'utf8');
    await runChild(path.join(pluginRes.pluginDir, 'scripts', 'stop-checkpoint-hook.js'), {
      conversationId: 'ci-mono-stop', terminationReason: 'NO_TOOL_CALL', workspacePaths: [monoWs], cwd: monoWs, transcriptPath: monoStopTr, lastUserInput: 'Arregla presupuestos ventas en API',
    });
    const monoArchAfterStop = fs.readFileSync(syncedMono.path, 'utf8');
    assert.ok(monoArchAfterStop.includes('## Hotspots Activos') && monoArchAfterStop.includes('presupuestos.service.ts'), 'Stop hook must record edited file in ## Hotspots Activos');

    // PreInvocation must emit [Obsidian Map] with exact verified file path
    const monoPiOut = await runChild(path.join(pluginRes.pluginDir, 'scripts', 'intent-trigger-hook.js'), {
      conversationId: 'ci-mono-pi', invocationNum: 0, lastUserInput: 'revisa un fallo en presupuestos ventas', workspacePaths: [monoWs], cwd: monoWs,
    });
    const monoPiMsg = JSON.parse(monoPiOut.out).injectSteps[0].systemMessage.systemMessage;
    assert.ok(monoPiMsg.includes('[Obsidian Map]') && monoPiMsg.includes('presupuestos.service.ts'), `PreInvocation must inject [Obsidian Map] file pointer, got: ${monoPiMsg}`);

    // obsidian_read(mode="map") must return Mapa del Código + Hotspots Activos
    const readMapRes = await mcpServerMod.executeTool('obsidian_read', { mode: 'map', workspacePath: monoWs });
    assert.ok(!readMapRes.isError && readMapRes.content[0].text.includes('## Mapa del Código') && readMapRes.content[0].text.includes('## Hotspots Activos'), 'obsidian_read(mode=map) must return code map and hotspots');

    // Strict anti-leak: block meta-skill antigravity-obsidian AND unrelated project skill harmness-vault-memory
    fs.writeFileSync(path.join(fakeVault, '01_Skills', 'antigravity-obsidian.md'), '---\ntitle: "Skill: antigravity-obsidian"\nscope: global\n---\nObsidian memoria vault MCP.\n', 'utf8');
    fs.writeFileSync(path.join(fakeVault, '01_Skills', 'harmness-vault-memory.md'), '---\ntitle: "Skill: harmness-vault-memory"\nscope: project\nproject: "Harmness"\n---\nDiseno de memoria vault estilo Hermes en Rust para Harmness.\n', 'utf8');
    syncEngine.buildContextManifest(fakeVault);
    const antiLeakRec = fastCtxMod.recallMemoriesFast(fakeVault, 'la idea con obsidian es darle memoria al agente y vault sin tokens', { project: 'mono-erp', aliases: ['mono-erp'], wsRoot: monoWs, limit: 3 });
    assert.strictEqual(antiLeakRec.some((r) => r.skillName === 'antigravity-obsidian'), false, 'must never self-recall antigravity-obsidian meta-skill on normal prompts');
    assert.strictEqual(antiLeakRec.some((r) => r.skillName === 'harmness-vault-memory'), false, 'must never leak another project skill (Harmness) via generic words like memoria/vault');
  } finally {
    if (prevVaultEnv === undefined) delete process.env.OBSIDIAN_VAULT_PATH;
    else process.env.OBSIDIAN_VAULT_PATH = prevVaultEnv;
  }

  // Auto-toggle obsidian-skill-gate.enabled when workspace-routes removes all gates
  const routesBefore = workspaceRouter.loadRoutesConfig();
  routesBefore.routes = [];
  routesBefore.triggers = [];
  workspaceRouter.saveRoutesConfig(routesBefore);
  const hooksAfterNoGates = JSON.parse(fs.readFileSync(path.join(pluginRes.pluginDir, 'hooks.json'), 'utf8'));
  assert.strictEqual(hooksAfterNoGates['obsidian-skill-gate'].enabled, false, 'removing all skill gates must auto-disable obsidian-skill-gate in hooks.json');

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
