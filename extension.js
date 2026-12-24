const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { detectVaults, getActiveOrConfiguredVault, ensureOrCreateDefaultVault, isObsidianAppInstalled } = require('./src/vault-detector');
const syncEngine = require('./src/sync-engine');
const { installSkillAndRules, refreshBrainRule } = require('./src/skill-installer');
const workspaceRouter = require('./src/workspace-router');

let statusBarItem;
let currentWebviewView = null;
let activeSyncTimeout = null;

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function isPathInsideVault(vaultPath, targetPath) {
  if (!vaultPath || !targetPath) return false;
  const resolvedVault = path.resolve(vaultPath);
  const resolvedTarget = path.resolve(targetPath);
  const prefix = resolvedVault.endsWith(path.sep) ? resolvedVault : resolvedVault + path.sep;
  if (process.platform === 'win32') {
    return resolvedTarget.toLowerCase() === resolvedVault.toLowerCase()
      || resolvedTarget.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return resolvedTarget === resolvedVault || resolvedTarget.startsWith(prefix);
}

function getWorkspaceRoot() {
  if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
    return vscode.workspace.workspaceFolders[0].uri.fsPath;
  }
  return null;
}

function openInObsidianApp(vaultName, notePath) {
  const encVault = encodeURIComponent(vaultName);
  let cleanNote = (notePath || '00_Agente/SOUL').replace(/\\/g, '/');
  if (cleanNote.endsWith('.md')) cleanNote = cleanNote.slice(0, -3);
  const encFile = encodeURIComponent(cleanNote);
  const uri = `obsidian://open?vault=${encVault}&file=${encFile}`;

  try {
    vscode.env.openExternal(vscode.Uri.parse(uri)).then(success => {
      if (!success) {
        fallbackOpenUri(uri);
      }
    }, () => {
      fallbackOpenUri(uri);
    });
  } catch (e) {
    fallbackOpenUri(uri);
  }
}

function fallbackOpenUri(uri) {
  if (typeof uri !== 'string' || !/^obsidian:\/\/open\?vault=[^"'&\s]+&file=[^"'&\s]+$/i.test(uri)) {
    return;
  }
  try {
    const child = process.platform === 'win32'
      ? spawn('rundll32.exe', ['url.dll,FileProtocolHandler', uri], { detached: true, stdio: 'ignore', shell: false })
      : (process.platform === 'darwin'
        ? spawn('open', [uri], { detached: true, stdio: 'ignore', shell: false })
        : spawn('xdg-open', [uri], { detached: true, stdio: 'ignore', shell: false }));
    child.unref();
  } catch (e) {}
}

function updateStatusBar(vault) {
  if (!statusBarItem) return;
  if (vault && vault.exists) {
    statusBarItem.text = `$(book) Obsidian: ${vault.name}`;
    statusBarItem.tooltip = `Conectado a Obsidian: ${vault.path}`;
    statusBarItem.command = 'antigravityObsidian.openHub';
    statusBarItem.show();
  } else {
    statusBarItem.text = `$(book) Obsidian: Offline`;
    statusBarItem.tooltip = 'No se encontró ningún Vault activo.';
    statusBarItem.command = 'antigravityObsidian.selectVault';
    statusBarItem.show();
  }
}

// Inline SVGs (Zero emojis)
const SVGS = {
  crystal: `<svg class="svg-icon" viewBox="0 0 24 24"><polygon points="12,2 18,7 15,22 12,18 9,22 6,7"/></svg>`,
  vault: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><polygon points="6 2 18 2 22 8 12 22 2 8 6 2"/><line x1="2" y1="8" x2="22" y2="8"/><polyline points="12 22 8 8 10 2"/><polyline points="12 22 16 8 14 2"/></svg>`,
  brain: `<svg class="svg-icon" viewBox="0 0 24 24"><path d="M12 2a4.5 4.5 0 0 0-4.5 4.5c0 .7.16 1.37.45 1.96A4.5 4.5 0 0 0 4 12.5a4.5 4.5 0 0 0 2.2 3.9A4.5 4.5 0 0 0 10.5 21a4.5 4.5 0 0 0 1.5-.26A4.5 4.5 0 0 0 13.5 21a4.5 4.5 0 0 0 4.3-4.6 4.5 4.5 0 0 0 2.2-3.9 4.5 4.5 0 0 0-3.95-4.04c.29-.59.45-1.26.45-1.96A4.5 4.5 0 0 0 12 2z"/></svg>`,
  zap: `<svg class="svg-icon" viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  network: `<svg class="svg-icon" viewBox="0 0 24 24"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>`,
  sync: `<svg class="svg-icon" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>`,
  open: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
  copy: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  plus: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  search: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  settings: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  globe: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`,
  save: `<svg class="svg-icon" viewBox="0 0 24 24"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>`,
  dashboard: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9"/><rect x="14" y="3" width="7" height="5"/><rect x="14" y="12" width="7" height="9"/><rect x="3" y="16" width="7" height="5"/></svg>`,
  check: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>`,
  trash: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`,
  alert: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  history: `<svg class="svg-icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  folder: `<svg class="svg-icon" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  lock: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
  upload: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`,
  download: `<svg class="svg-icon-sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
};

async function promptSelectVault(onSuccess) {
  const folderUri = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: 'Seleccionar Bóveda de Obsidian',
  });

  if (folderUri && folderUri[0]) {
    const selectedPath = folderUri[0].fsPath;
    await vscode.workspace.getConfiguration('antigravityObsidian').update('vaultPath', selectedPath, vscode.ConfigurationTarget.Global);
    const newVault = getActiveOrConfiguredVault(selectedPath);
    const config = vscode.workspace.getConfiguration('antigravityObsidian');
    const configuredLang = config.get('language') || 'auto';
    const configuredUser = config.get('userName') || '';
    installSkillAndRules(selectedPath, { language: configuredLang, userName: configuredUser, skipSync: true });
    syncEngine.syncAll(selectedPath, getWorkspaceRoot(), { language: configuredLang, userName: configuredUser });
    updateStatusBar(newVault);
    if (onSuccess) onSuccess();
    vscode.window.showInformationMessage(`Bóveda de Obsidian configurada: ${newVault ? newVault.name : selectedPath}`);
    return newVault;
  }
  return null;
}

class ObsidianPanelProvider {
  constructor(extensionUri, context) {
    this._extensionUri = extensionUri;
    this._context = context;
  }

  resolveWebviewView(webviewView) {
    currentWebviewView = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri],
    };

    const updateView = () => {
      webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);
    };

    // Auto-sync asynchronously after rendering initial panel so UI opens immediately
    const config = vscode.workspace.getConfiguration('antigravityObsidian');
    const configuredPath = config.get('vaultPath');
    const configuredLang = config.get('language') || 'auto';
    const configuredUser = config.get('userName') || '';
    const autoSyncEnabled = config.get('autoSync') !== false;
    const vault = ensureOrCreateDefaultVault(configuredPath);
    const workspaceRoot = getWorkspaceRoot();

    updateView();

    if (autoSyncEnabled && vault && vault.exists) {
      setImmediate(() => {
        try {
          syncEngine.syncAll(vault.path, workspaceRoot, { language: configuredLang, userName: configuredUser });
        } catch (e) {}
      });
    }

    webviewView.webview.onDidReceiveMessage(async (message) => {
      const currentVault = ensureOrCreateDefaultVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      const currentRoot = getWorkspaceRoot();
      const currentConfig = vscode.workspace.getConfiguration('antigravityObsidian');
      const activeLang = currentConfig.get('language') || 'auto';
      const activeUser = currentConfig.get('userName') || '';

      switch (message.type) {
        case 'syncNow': {
          if (currentVault && currentVault.path) {
            syncEngine.syncAll(currentVault.path, currentRoot, { language: activeLang, userName: activeUser });
            refreshBrainRule(currentVault.path, { language: activeLang, userName: activeUser });
            updateStatusBar(currentVault);
            updateView();
            webviewView.webview.postMessage({ type: 'syncComplete' });
          } else {
            vscode.window.showErrorMessage('No hay ninguna bóveda de Obsidian conectada.');
          }
          break;
        }

        case 'openHub': {
          if (currentVault && currentVault.path) {
            openInObsidianApp(currentVault.name, '00_Agente/SOUL');
          }
          break;
        }

        case 'openNote': {
          const requestedNote = message.path || message.note;
          if (currentVault && currentVault.path && requestedNote) {
            let noteRel = String(requestedNote).trim();
            if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(noteRel) || path.isAbsolute(noteRel)) break;
            if (!noteRel.endsWith('.md')) noteRel += '.md';
            const fullPath = path.resolve(currentVault.path, noteRel);
            if (isPathInsideVault(currentVault.path, fullPath) && fs.existsSync(fullPath)) {
              vscode.workspace.openTextDocument(fullPath).then(doc => vscode.window.showTextDocument(doc, { preview: false }));
            } else {
              openInObsidianApp(currentVault.name, noteRel.replace(/\.md$/, ''));
            }
          }
          break;
        }

        case 'requestGraphData': {
          if (currentVault && currentVault.path && fs.existsSync(currentVault.path)) {
            try {
              const lazyGraph = syncEngine.getGraphData(currentVault.path);
              webviewView.webview.postMessage({ type: 'graphData', data: lazyGraph });
            } catch (e) {
              webviewView.webview.postMessage({ type: 'graphData', data: { nodes: [], links: [] } });
            }
          } else {
            webviewView.webview.postMessage({ type: 'graphData', data: { nodes: [], links: [] } });
          }
          break;
        }

        case 'savePersonality': {
          const { userCallsign, aiName, personality } = message;
          const currentConfig = vscode.workspace.getConfiguration('antigravityObsidian');
          const safeAiName = (aiName || 'Hermes').trim();
          const safeCallsign = (userCallsign || activeUser || 'Usuario').trim();
          if (userCallsign) {
            await currentConfig.update('userCallsign', safeCallsign, vscode.ConfigurationTarget.Global);
            await currentConfig.update('userName', safeCallsign, vscode.ConfigurationTarget.Global);
          }
          if (aiName) {
            await currentConfig.update('aiName', safeAiName, vscode.ConfigurationTarget.Global);
          }
          if (personality) {
            await currentConfig.update('personality', personality, vscode.ConfigurationTarget.Global);
          }
          await currentConfig.update('personalityConfigured', true, vscode.ConfigurationTarget.Global);

          if (currentVault && currentVault.path) {
            syncEngine.ensurePersonality(currentVault.path, {
              userCallsign: safeCallsign,
              aiName: safeAiName,
              personality,
              personalityConfigured: true,
              forceUpdate: true
            });
            refreshBrainRule(currentVault.path, {
              userCallsign: safeCallsign,
              aiName: safeAiName,
              personality,
              personalityConfigured: true,
              userName: safeCallsign,
              language: activeLang
            });
            syncEngine.syncAll(currentVault.path, currentRoot, {
              userCallsign: safeCallsign,
              aiName: safeAiName,
              userName: safeCallsign,
              language: activeLang
            });
            updateView();
            vscode.window.showInformationMessage(`Identidad configurada: Agente: "${safeAiName}" | Trato hacia ti: "${safeCallsign}"`);
          }
          break;
        }

        case 'saveMemory': {
          if (currentVault && currentVault.path && message.data) {
            const saved = syncEngine.saveNewMemory(currentVault.path, {
              ...message.data,
              project: currentRoot ? path.basename(currentRoot) : null,
            });
            syncEngine.generateHub(currentVault.path, currentRoot, { language: activeLang, userName: activeUser });
            updateView();
            webviewView.webview.postMessage({ type: 'memorySaved', title: saved.title });
          }
          break;
        }

        case 'selectVault': {
          await promptSelectVault(() => {
            updateView();
          });
          break;
        }

        case 'reinstallSkill': {
          if (currentVault && currentVault.path) {
            installSkillAndRules(currentVault.path, { language: activeLang, userName: activeUser, skipSync: true });
            vscode.window.showInformationMessage('Skill de Obsidian actualizada para todos los chats.');
            updateView();
          }
          break;
        }

        case 'setLanguage': {
          const newLang = message.language || 'auto';
          await vscode.workspace.getConfiguration('antigravityObsidian').update('language', newLang, vscode.ConfigurationTarget.Global);
          if (currentVault && currentVault.path) {
            syncEngine.ensureSoulAndProfile(currentVault.path, { language: newLang, userName: activeUser, forceUpdate: true });
            installSkillAndRules(currentVault.path, { language: newLang, userName: activeUser, skipSync: true });
            syncEngine.generateHub(currentVault.path, currentRoot, { language: newLang, userName: activeUser });
            updateView();
            vscode.window.showInformationMessage(newLang === 'en' ? 'Language switched to English. Soul, Profile, and AI rules updated.' : `Idioma cambiado a ${newLang.toUpperCase()}. Soul, Perfil y reglas de IA actualizadas.`);
          }
          break;
        }

        case 'updateAiConfig': {
          const cfgData = message.data || message || {};
          const proactiveLookup = cfgData.proactiveLookup !== undefined ? !!cfgData.proactiveLookup : true;
          const autoSave = cfgData.autoSave !== undefined ? !!cfgData.autoSave : true;
          const language = cfgData.language !== undefined ? cfgData.language : activeLang;
          const userName = cfgData.userName !== undefined ? cfgData.userName : activeUser;

          await vscode.workspace.getConfiguration('antigravityObsidian').update('language', language, vscode.ConfigurationTarget.Global);
          if (userName !== undefined) {
            await vscode.workspace.getConfiguration('antigravityObsidian').update('userName', userName, vscode.ConfigurationTarget.Global);
          }

          if (currentVault && currentVault.path) {
            syncEngine.ensureSoulAndProfile(currentVault.path, { language, userName, forceUpdate: true });
            refreshBrainRule(currentVault.path, { proactiveLookup, autoSave, language, userName });
            syncEngine.generateHub(currentVault.path, currentRoot, { language, userName });
            vscode.window.showInformationMessage('Configuración de IA, idioma y perfil actualizados.');
            updateView();
          }
          break;
        }

        case 'resetAllData': {
          if (currentVault && currentVault.path) {
            const answer = await vscode.window.showWarningMessage(
              '¿Estás seguro de que deseas borrar toda la memoria y notas sincronizadas en Obsidian para empezar de cero? Esta acción eliminará las memorias anteriores y limpiará el contexto acumulado de la IA.',
              { modal: true },
              'Borrar Todo y Empezar de Cero',
              'Cancelar'
            );
            if (answer === 'Borrar Todo y Empezar de Cero') {
              syncEngine.resetAllData(currentVault.path, currentRoot);
              installSkillAndRules(currentVault.path);
              updateStatusBar(currentVault);
              updateView();
              vscode.window.showInformationMessage('Memoria de Obsidian y contexto de IA reiniciados correctamente. Empezando de cero.');
              webviewView.webview.postMessage({ type: 'resetComplete' });
            }
          } else {
            vscode.window.showErrorMessage('No hay ninguna bóveda de Obsidian conectada.');
          }
          break;
        }

        case 'showSessions': {
          if (currentVault && currentVault.path) {
            const idx = path.join(currentVault.path, '03_Sesiones', '00 Indice de Sesiones.md');
            if (fs.existsSync(idx)) {
              vscode.workspace.openTextDocument(idx).then(doc => vscode.window.showTextDocument(doc, { preview: false }));
            } else {
              openInObsidianApp(currentVault.name, '03_Sesiones/00 Indice de Sesiones');
            }
          }
          break;
        }

        case 'showProjects': {
          if (currentVault && currentVault.path) {
            const idx = path.join(currentVault.path, '02_Proyectos', '00 Indice de Proyectos.md');
            if (fs.existsSync(idx)) {
              vscode.workspace.openTextDocument(idx).then(doc => vscode.window.showTextDocument(doc, { preview: false }));
            } else {
              openInObsidianApp(currentVault.name, '02_Proyectos/00 Indice de Proyectos');
            }
          }
          break;
        }

        case 'scanProject': {
          vscode.commands.executeCommand('antigravityObsidian.scanProject');
          break;
        }

        case 'saveSession': {
          vscode.commands.executeCommand('antigravityObsidian.saveSession');
          break;
        }

        case 'pruneSessions': {
          vscode.commands.executeCommand('antigravityObsidian.pruneSessions');
          break;
        }

        case 'exportVault': {
          vscode.commands.executeCommand('antigravityObsidian.exportVault');
          break;
        }

        case 'importVault': {
          vscode.commands.executeCommand('antigravityObsidian.importVault');
          break;
        }

        case 'installMcp': {
          vscode.commands.executeCommand('antigravityObsidian.installMcp');
          break;
        }

        case 'disableMcp': {
          vscode.commands.executeCommand('antigravityObsidian.disableMcp');
          break;
        }

        case 'mcpStatus': {
          vscode.commands.executeCommand('antigravityObsidian.mcpStatus');
          break;
        }

        case 'installToolGithub': {
          if (!message.url) break;
          const toolsEngine = require('./src/tools-engine');
          await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `Instalando herramienta desde GitHub...`,
            cancellable: false
          }, async () => {
            try {
              const res = await toolsEngine.installFromGithub(message.url, {}, currentVault ? currentVault.path : null);
              vscode.window.showInformationMessage(`Herramienta "${res.name}" instalada correctamente.`);
              updateView();
            } catch (err) {
              vscode.window.showErrorMessage(`Error al instalar herramienta: ${err.message}`);
            }
          });
          break;
        }

        case 'uninstallTool': {
          if (!message.name) break;
          const toolsEngine = require('./src/tools-engine');
          try {
            const res = toolsEngine.uninstallTool(message.name, currentVault ? currentVault.path : null);
            vscode.window.showInformationMessage(`Herramienta "${message.name}" desinstalada.`);
            updateView();
          } catch (err) {
            vscode.window.showErrorMessage(`Error al desinstalar: ${err.message}`);
          }
          break;
        }

        case 'scopeToggleFlag': {
          const wsFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0]
            ? vscode.workspace.workspaceFolders[0].uri.fsPath : null;
          if (!wsFolder) {
            vscode.window.showWarningMessage('Abre una carpeta de proyecto para configurar su scope.');
            break;
          }
          const flag = message.flag === 'enforceSkillRead' ? 'enforceSkillRead' : 'readAllSkills';
          try {
            workspaceRouter.configureWorkspaceRoute({
              workspacePath: wsFolder,
              [flag]: !!message.value,
            });
            vscode.window.showInformationMessage(`Scope actualizado (${flag}=${!!message.value}) en ${path.basename(wsFolder)}.`);
            updateView();
          } catch (err) {
            vscode.window.showErrorMessage(`Error configurando scope: ${err.message}`);
          }
          break;
        }

        case 'scopeRecommendApply': {
          const wsFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0]
            ? vscode.workspace.workspaceFolders[0].uri.fsPath : null;
          if (!wsFolder) {
            vscode.window.showWarningMessage('Abre una carpeta de proyecto para auto-recomendar skills.');
            break;
          }
          try {
            const rec = workspaceRouter.recommendWorkspaceScope(wsFolder);
            const cur = workspaceRouter.resolveWorkspaceRoute(wsFolder);
            const mergedSkills = [...new Set([...(cur.skills || []), ...rec.recommendedSkills.map((s) => s.name)])];
            const mergedPlugins = [...new Set([...(cur.plugins || []), ...rec.recommendedPlugins.map((p) => p.name)])];
            if (mergedSkills.length === 0 && mergedPlugins.length === 0) {
              vscode.window.showInformationMessage('No se detectaron skills/MCPs adicionales en el pool para este stack.');
            } else {
              workspaceRouter.configureWorkspaceRoute({
                workspacePath: wsFolder,
                skills: mergedSkills,
                plugins: mergedPlugins,
              });
              vscode.window.showInformationMessage(`Montadas ${mergedSkills.length} skills y ${mergedPlugins.length} MCPs del pool en ${path.basename(wsFolder)}.`);
            }
            updateView();
          } catch (err) {
            vscode.window.showErrorMessage(`Error recomendando scope: ${err.message}`);
          }
          break;
        }

        case 'scopeToggleTrigger': {
          if (!message.id) break;
          try {
            const cfg = workspaceRouter.loadRoutesConfig();
            const trig = (cfg.triggers || []).find((t) => t && t.id === message.id);
            if (trig) {
              trig.enabled = !!message.enabled;
              workspaceRouter.saveRoutesConfig(cfg);
              updateView();
            }
          } catch (err) {
            vscode.window.showErrorMessage(`Error actualizando trigger: ${err.message}`);
          }
          break;
        }

        case 'scopeMoveSkillToPool': {
          if (!message.name) break;
          try {
            const res = workspaceRouter.moveSkillToPool(message.name, { overwrite: false });
            vscode.window.showInformationMessage(`Skill "${res.skill}" movida al pool cero-tokens.`);
            updateView();
          } catch (err) {
            vscode.window.showErrorMessage(`Error moviendo skill al pool: ${err.message}`);
          }
          break;
        }

        case 'openExternal': {
          if (message.url && /^https?:\/\//i.test(String(message.url))) {
            vscode.env.openExternal(vscode.Uri.parse(message.url));
          }
          break;
        }

        case 'refresh': {
          updateView();
          break;
        }
      }
    });
  }

  _getHtmlForWebview(webview) {
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'media', 'style.css'));
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'media', 'main.js'));

    const config = vscode.workspace.getConfiguration('antigravityObsidian');
    const configuredPath = config.get('vaultPath');
    const detection = detectVaults();
    const vault = ensureOrCreateDefaultVault(configuredPath);
    const workspaceRoot = getWorkspaceRoot();

    let stats = { memories: 0, skills: 0, projects: 0, sessions: 0, hubExists: false };
    let memoryList = [];
    let skillList = [];
    let sessionList = [];
    let projectList = [];
    let toolsList = [];
    // Graph data is loaded lazily via postMessage ('requestGraphData') when opening the Graph tab
    const graphData = null;
    let isVaultGit = false;

    try {
      const toolsEngine = require('./src/tools-engine');
      const toolsData = toolsEngine.listTools(vault ? vault.path : null);
      toolsList = toolsData.tools || [];
    } catch (e) {}

    let hermesQuotas = { userChars: 0, userLimit: 1500, userPercent: 0, memChars: 0, memLimit: 2500, memPercent: 0, skillsCount: 0 };

    if (vault && vault.path && fs.existsSync(vault.path)) {
      try {
        hermesQuotas = syncEngine.getHermesQuotas(vault.path);
      } catch (e) {}

      stats = syncEngine.getVaultStats(vault.path);
      sessionList = syncEngine.listSessions(vault.path, { limit: 40 });
      projectList = syncEngine.listProjects(vault.path);
      isVaultGit = fs.existsSync(path.join(vault.path, '.git'));

      // Read memory list
      const memFolder = path.join(vault.path, '00_Agente', 'Memorias');
      if (fs.existsSync(memFolder)) {
        memoryList = fs.readdirSync(memFolder)
          .filter(f => f.endsWith('.md') && !f.startsWith('00'))
          .map(f => {
            const fp = path.join(memFolder, f);
            const content = fs.readFileSync(fp, 'utf8');
            const title = f.replace(/\.md$/, '');
            
            const catMatch = content.match(/category:\s*["']?([^"'\n]+)["']?/i);
            const category = catMatch ? catMatch[1] : 'general';

            const sumMatch = content.match(/> \[!NOTE\][^\n]*\n>\s*([^\n]+)/i) || content.match(/> \[!ABSTRACT\][^\n]*\n>\s*([^\n]+)/i);
            const summary = sumMatch ? sumMatch[1] : content.replace(/---[\s\S]*?---/, '').replace(/#+[^\n]+/g, '').trim().slice(0, 150);
            
            const fileStat = fs.statSync(fp);
            const dateStr = fileStat.mtime.toISOString().split('T')[0];

            return { title, summary, category, date: dateStr, relPath: `00_Agente/Memorias/${title}` };
          });
      }

      // Read skill list (both 01_Skills and Antigravity/Skills)
      const skiFolder = path.join(vault.path, '01_Skills');
      const legacySkiFolder = null;
      const targetSkiFolder = fs.existsSync(skiFolder) && fs.readdirSync(skiFolder).filter(f => f.endsWith('.md')).length > 0
        ? skiFolder
        : legacySkiFolder;

      if (targetSkiFolder && fs.existsSync(targetSkiFolder)) {
        skillList = fs.readdirSync(targetSkiFolder)
          .filter(f => f.endsWith('.md') && !f.startsWith('00'))
          .map(f => {
            const fp = path.join(targetSkiFolder, f);
            const content = fs.readFileSync(fp, 'utf8');
            const title = f.replace(/\.md$/, '');
            const versionMatch = content.match(/version:\s*([0-9.]+)/);
            const vStr = versionMatch ? ` (v${versionMatch[1]})` : '';
            const scopeMatch = content.match(/scope:\s*(\w+)/);
            const scope = scopeMatch ? scopeMatch[1] : 'global';
            const descMatch = content.match(/> - \*\*Descripción\*\*:\s*([^\n]+)/) || content.match(/## Procedimiento Operativo\s*\n([^\n]+)/);
            const desc = (descMatch ? descMatch[1] : 'Skill viva automejorable') + vStr;
            const relPath = `01_Skills/${title}.md`;
            return { title, desc, scope, relPath };
          });
      }
    }

    const activeWsFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0]
      ? vscode.workspace.workspaceFolders[0].uri.fsPath : null;
    let scopeAudit = { globalSkillCount: 0, globalSkillTokensEst: 0, globalSkills: [], poolSkillCount: 0, poolPluginCount: 0, routeCount: 0, triggerCount: 0 };
    let scopeRoute = { matched: false, readAllSkills: false, enforceSkillRead: false, skills: [], mandatorySkills: [], plugins: [] };
    let scopeTriggers = [];
    try {
      scopeAudit = workspaceRouter.auditGlobalScope();
      if (activeWsFolder) scopeRoute = workspaceRouter.resolveWorkspaceRoute(activeWsFolder);
      scopeTriggers = workspaceRouter.loadRoutesConfig().triggers || [];
    } catch (e) {}

    const isConnected = !!(vault && vault.exists);
    const vaultName = isConnected ? vault.name : 'Offline';
    const vaultPath = isConnected ? vault.path : 'Seleccionar carpeta';

    let proactiveLookup = true;
    let autoSave = true;
    const os = require('os');
    const globalConfigPath = path.join(os.homedir(), '.gemini', 'config', 'antigravity-obsidian.json');
    if (fs.existsSync(globalConfigPath)) {
      try {
        const gc = JSON.parse(fs.readFileSync(globalConfigPath, 'utf8'));
        if (gc.proactiveLookup !== undefined) proactiveLookup = !!gc.proactiveLookup;
        if (gc.autoSave !== undefined) autoSave = !!gc.autoSave;
      } catch (e) {}
    }

    const configuredLang = config.get('language') || 'auto';
    const configuredUser = config.get('userName') || '';
    const ideLang = (vscode.env.language || 'en').toLowerCase();
    const effectiveLang = configuredLang === 'auto'
      ? (ideLang.startsWith('en') ? 'en' : (ideLang.startsWith('es') ? 'es' : 'en'))
      : configuredLang;
    const effectiveUser = syncEngine.resolveUserName(vault ? vault.path : null, configuredUser);
    const personalityInfo = syncEngine.resolvePersonality(vault ? vault.path : null, {
      userName: configuredUser,
      aiName: config.get('aiName'),
      userCallsign: config.get('userCallsign'),
      personality: config.get('personality')
    });
    const mcpStatus = syncEngine.getMcpStatus(vault ? vault.path : null);
    const nonce = crypto.randomBytes(16).toString('base64');

    return `<!DOCTYPE html>
<html lang="${escapeHtml(effectiveLang)}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource}; img-src ${webview.cspSource} data:;">
  <title>Obsidian for Antigravity</title>
  <link rel="stylesheet" href="${styleUri}">
</head>
<body>
  <!-- Header -->
  <div class="app-header">
    <div class="brand-wrapper">
      <div class="brand-badge">
        ${SVGS.crystal}
      </div>
      <div class="brand-info">
        <h1 data-i18n="brand_title">Obsidian for Antigravity</h1>
        <p data-i18n="brand_subtitle">Segundo Cerebro de Antigravity</p>
      </div>
    </div>
    <div class="header-right">
      <select class="lang-selector-compact lang-select" title="Language / Idioma">
        <option value="auto" ${configuredLang === 'auto' ? 'selected' : ''}>Auto (${ideLang.toUpperCase()})</option>
        <option value="es" ${configuredLang === 'es' ? 'selected' : ''}>ES</option>
        <option value="en" ${configuredLang === 'en' ? 'selected' : ''}>EN</option>
        <option value="fr" ${configuredLang === 'fr' ? 'selected' : ''}>FR</option>
        <option value="de" ${configuredLang === 'de' ? 'selected' : ''}>DE</option>
        <option value="zh" ${configuredLang === 'zh' ? 'selected' : ''}>ZH</option>
        <option value="ja" ${configuredLang === 'ja' ? 'selected' : ''}>JA</option>
      </select>
      <div class="status-badge" title="Status">
        <div class="status-pulse" style="${isConnected ? '' : 'background:#ef4444;box-shadow:none;'}"></div>
        <span data-i18n="${isConnected ? 'online' : 'offline'}">${isConnected ? 'Online' : 'Offline'}</span>
      </div>
    </div>
  </div>

  <!-- Vault Connection Banner -->
  <div class="vault-card">
    <div class="vault-top">
      <div class="vault-title">
        ${SVGS.vault} <span>${escapeHtml(vaultName)}</span>
      </div>
      <div class="vault-actions">
        <button class="icon-btn" id="btn-copy-path" data-path="${escapeHtml(vaultPath)}" title="Copiar ruta">${SVGS.copy}</button>
        <button class="icon-btn" id="btn-change-vault" title="Configurar">${SVGS.settings}</button>
      </div>
    </div>
    <div class="vault-path-badge" title="${escapeHtml(vaultPath)}">
      <span>${escapeHtml(vaultPath)}</span>
    </div>
  </div>

  ${!isConnected ? `
  <div class="obsidian-install-banner" style="background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.25);border-radius:12px;padding:14px;margin-bottom:12px;">
    <div style="display:flex;align-items:center;gap:8px;font-weight:600;color:#f87171;margin-bottom:6px;">
      ${SVGS.alert}
      <span>Obsidian no detectado en tu sistema</span>
    </div>
    <div style="font-size:12px;line-height:1.5;color:var(--text-muted);margin-bottom:12px;">
      Para habilitar el Segundo Cerebro de IA y memoria persistente, instala Obsidian en tu equipo o selecciona manualmente la carpeta de tu Bóveda.
    </div>
    <div style="display:flex;gap:8px;">
      <button class="btn-action btn-gradient" id="btn-install-obsidian" style="flex:1;">
        ${SVGS.globe} <span>Instalar Obsidian</span>
      </button>
      <button class="btn-action btn-outline" id="btn-select-vault-card" style="flex:1;">
        ${SVGS.vault} <span>Seleccionar Bóveda...</span>
      </button>
    </div>
  </div>
  ` : ''}

  <!-- Stats Row -->
  <div class="stats-row">
    <div class="stat-box active" data-tab="memoria">
      <div class="stat-num">${stats.memories}</div>
      <div class="stat-meta">${SVGS.brain} <span data-i18n="memories">Memorias</span></div>
    </div>
    <div class="stat-box" data-tab="skills">
      <div class="stat-num">${stats.skills}</div>
      <div class="stat-meta">${SVGS.zap} <span data-i18n="skills">Skills</span></div>
    </div>
    <div class="stat-box" data-tab="sesiones" id="stat-sessions" title="Bitácora de Sesiones">
      <div class="stat-num">${stats.sessions || sessionList.length || 0}</div>
      <div class="stat-meta">${SVGS.history} <span data-i18n="sessions">Sesiones</span></div>
    </div>
    <div class="stat-box" data-tab="proyectos" id="stat-projects" title="Índice de Proyectos">
      <div class="stat-num">${stats.projects || projectList.length || 0}</div>
      <div class="stat-meta">${SVGS.folder} <span data-i18n="projects">Proyectos</span></div>
    </div>
  </div>

  <!-- Pill Tabs -->
  <div class="tabs-nav">
    <button class="tab-pill active" data-tab="panel">
      ${SVGS.dashboard}
      <span class="tab-text" data-i18n="tab_panel">Panel</span>
    </button>
    <button class="tab-pill" data-tab="memoria">
      ${SVGS.brain}
      <span class="tab-text" data-i18n="tab_memories">Memorias</span>
      <span class="tab-badge">${memoryList.length}</span>
    </button>
    <button class="tab-pill" data-tab="skills">
      ${SVGS.zap}
      <span class="tab-text" data-i18n="tab_skills">Skills</span>
      <span class="tab-badge">${skillList.length}</span>
    </button>
    <button class="tab-pill" data-tab="sesiones">
      ${SVGS.history}
      <span class="tab-text" data-i18n="tab_sessions">Sesiones</span>
      <span class="tab-badge">${sessionList.length}</span>
    </button>
    <button class="tab-pill" data-tab="proyectos">
      ${SVGS.folder}
      <span class="tab-text" data-i18n="tab_projects">Proyectos</span>
      <span class="tab-badge">${projectList.length}</span>
    </button>
    <button class="tab-pill" data-tab="grafo">
      ${SVGS.network}
      <span class="tab-text" data-i18n="tab_graph">Grafo</span>
    </button>
    <button class="tab-pill" data-tab="crear">
      ${SVGS.plus}
      <span class="tab-text" data-i18n="tab_create">Crear</span>
    </button>
    <button class="tab-pill" data-tab="herramientas">
      ${SVGS.zap}
      <span class="tab-text">Herramientas</span>
      <span class="tab-badge">${toolsList.length}</span>
    </button>
    <button class="tab-pill" data-tab="ajustes">
      ${SVGS.settings}
      <span class="tab-text" data-i18n="tab_settings">Ajustes</span>
    </button>
  </div>

  <!-- TAB 1: PANEL / RESUMEN -->
  <div class="tab-pane active" id="pane-panel">
    <!-- Interactive Graph Card -->
    <div class="graph-preview-card" id="card-open-graph">
      <div class="graph-icon-wrap">${SVGS.network}</div>
      <div class="graph-title" data-i18n="graph_title">Explorar Grafo de Conocimiento</div>
      <div class="graph-desc" data-i18n="graph_desc">Abre Obsidian Graph View con todas tus notas interconectadas.</div>
    </div>

    <div class="action-grid">
      <button class="btn-action btn-gradient" id="btn-sync">
        ${SVGS.sync} <span class="btn-label" data-i18n="btn_sync">Sincronizar Bóveda</span>
      </button>
      <button class="btn-action btn-outline" id="btn-open-hub">
        ${SVGS.open} <span data-i18n="btn_open_hub">Abrir 00 Antigravity Hub</span>
      </button>
    </div>
    <div class="action-grid" style="margin-top:6px;">
      <button class="btn-action btn-outline" id="btn-scan-project">
        ${SVGS.search} <span data-i18n="btn_scan_project">Escanear Proyecto</span>
      </button>
      <button class="btn-action btn-outline" id="btn-save-session">
        ${SVGS.history} <span data-i18n="btn_save_session">Guardar Sesión</span>
      </button>
    </div>

    <div class="soul-card" id="card-soul">
      <div class="soul-header">
        <div class="soul-badge-wrap">
          ${SVGS.brain}
          <span class="soul-title" data-i18n="soul_title">Hermes Core — Identidad del Agente</span>
        </div>
        <span class="status-badge" style="background:rgba(16,185,129,0.15);color:#34d399;border:1px solid rgba(16,185,129,0.3);" data-i18n="soul_status_active">Activo</span>
      </div>
      <div class="soul-body">
        <div class="soul-row">
          <strong data-i18n="soul_label">Agente de IA:</strong>
          <span style="color:#a855f7;font-weight:600;">${escapeHtml(personalityInfo.aiName || 'Hermes')}</span>
          <span style="font-size:10px;color:var(--text-dim);">— Ingeniero senior autónomo, resolutivo, sin rodeos y CERO emojis</span>
        </div>
        <div class="soul-row">
          <strong>Trato hacia ti:</strong>
          <span style="color:#34d399;font-weight:600;">${escapeHtml(personalityInfo.userCallsign || effectiveUser || 'Usuario')}</span>
          <span style="font-size:10px;color:var(--text-dim);">(La IA siempre te llamará por este nombre en cada chat)</span>
        </div>
      </div>
      <div class="soul-actions">
        <button class="btn-open-link" id="btn-edit-personality">
          ${SVGS.settings} <span>Editar Identidad</span>
        </button>
        <button class="btn-open-link btn-open-note" data-note="00_Agente/00 Personalidad de la IA.md">
          ${SVGS.open} <span>Personalidad</span>
        </button>
        <button class="btn-open-link btn-open-note" data-note="00_Agente/USER.md">
          ${SVGS.open} <span data-i18n="soul_view_profile">USER.md</span>
        </button>
      </div>
    </div>

    <!-- Hermes Closed Learning Loop & Bounded Memory Card -->
    <div class="soul-card" style="margin-top:10px;">
      <div class="soul-header">
        <div class="soul-badge-wrap">
          ${SVGS.brain}
          <span class="soul-title">Hermes Closed Loop — Memoria Acotada</span>
        </div>
        <span class="status-badge" style="background:rgba(99,102,241,0.15);color:#818cf8;border:1px solid rgba(99,102,241,0.3);">V2 Activo</span>
      </div>
      <div class="soul-body">
        <div style="font-size:11px;color:var(--text-muted);margin-bottom:8px;">
          Límites estrictos de cuota para prevenir saturación de contexto y playbooks procedimentales vivos.
        </div>
        
        <!-- USER.md Meter -->
        <div style="margin-bottom:8px;">
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px;">
            <span><strong>00_Agente/USER.md</strong></span>
            <span style="color:${hermesQuotas.userPercent > 90 ? '#ef4444' : (hermesQuotas.userPercent > 70 ? '#f59e0b' : '#10b981')};font-family:monospace;">
              ${hermesQuotas.userChars} / ${hermesQuotas.userLimit} (${hermesQuotas.userPercent}%)
            </span>
          </div>
          <div style="height:6px;background:rgba(255,255,255,0.08);border-radius:3px;overflow:hidden;">
            <div style="height:100%;width:${hermesQuotas.userPercent}%;background:${hermesQuotas.userPercent > 90 ? '#ef4444' : (hermesQuotas.userPercent > 70 ? '#f59e0b' : '#10b981')};border-radius:3px;"></div>
          </div>
        </div>

        <!-- MEMORY.md Meter -->
        <div style="margin-bottom:8px;">
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px;">
            <span><strong>00_Agente/MEMORY.md</strong></span>
            <span style="color:${hermesQuotas.memPercent > 90 ? '#ef4444' : (hermesQuotas.memPercent > 70 ? '#f59e0b' : '#10b981')};font-family:monospace;">
              ${hermesQuotas.memChars} / ${hermesQuotas.memLimit} (${hermesQuotas.memPercent}%)
            </span>
          </div>
          <div style="height:6px;background:rgba(255,255,255,0.08);border-radius:3px;overflow:hidden;">
            <div style="height:100%;width:${hermesQuotas.memPercent}%;background:${hermesQuotas.memPercent > 90 ? '#ef4444' : (hermesQuotas.memPercent > 70 ? '#f59e0b' : '#10b981')};border-radius:3px;"></div>
          </div>
        </div>

        <!-- Skills Count Badge -->
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.06);">
          <span><strong>01_Skills/ (Playbooks Vivos):</strong></span>
          <span class="tag-badge" style="background:rgba(99,102,241,0.15);color:#818cf8;">${hermesQuotas.skillsCount} skills versionadas</span>
        </div>
      </div>
      <div class="soul-actions" style="margin-top:8px;">
        <button class="btn-open-link btn-open-note" data-note="00_Agente/USER.md">
          ${SVGS.open} <span>USER.md</span>
        </button>
        <button class="btn-open-link btn-open-note" data-note="00_Agente/MEMORY.md">
          ${SVGS.open} <span>MEMORY.md</span>
        </button>
        <button class="btn-open-link btn-open-note" data-note="00_Agente/SOUL.md">
          ${SVGS.open} <span>SOUL.md</span>
        </button>
      </div>
    </div>

    <!-- MCP Server Integration Card -->
    <div class="soul-card" style="margin-top:10px;">
      <div class="soul-header">
        ${SVGS.crystal} <span style="font-weight:600;">Servidor MCP (Model Context Protocol)</span>
        <span class="tag-badge" style="${mcpStatus.enabled ? 'background:rgba(34,197,94,0.15);color:#4ade80;' : 'background:rgba(239,68,68,0.15);color:#f87171;'}">
          ${mcpStatus.enabled ? 'Activo' : (mcpStatus.installed ? 'Desactivado' : 'No Instalado')}
        </span>
      </div>
      <div style="font-size:12px;color:var(--text-muted);margin:8px 0;line-height:1.4;">
        ${mcpStatus.enabled 
          ? 'Herramientas MCP nativas activadas en Antigravity. Preserva intactos todos tus demás servidores MCP.'
          : 'Operando vía Node CLI como fallback seguro. Puedes activar el servidor MCP en cualquier momento sin romper otros servidores.'}
      </div>
      <div style="display:flex;gap:8px;">
        ${mcpStatus.enabled ? `
          <button class="btn-action btn-outline" id="btn-disable-mcp" style="flex:1;">
            <span>Desactivar MCP (Usar Node)</span>
          </button>
        ` : `
          <button class="btn-action btn-gradient" id="btn-install-mcp" style="flex:1;">
            <span>Instalar / Activar MCP</span>
          </button>
        `}
      </div>
    </div>

    <div class="info-banner">
      <strong data-i18n="info_title">Sincronización Autónoma Activa</strong><br>
      <span data-i18n="info_desc">Antigravity aprende de tus conversaciones y guarda lecciones en tu Vault automáticamente sin pedir confirmación.</span>
    </div>
  </div>

  <!-- TAB 2: MEMORIAS -->
  <div class="tab-pane" id="pane-memoria">
    <div class="search-wrapper">
      <span class="search-icon-pos">${SVGS.search}</span>
      <input type="text" class="search-input" id="search-memories" data-i18n-ph="search_memories" placeholder="Buscar en memorias...">
    </div>

    <div class="filter-chips">
      <div class="chip active" data-category="all" data-i18n="filter_all">Todos</div>
      <div class="chip" data-category="arquitectura" data-i18n="filter_arch">Arquitectura</div>
      <div class="chip" data-category="bugfix" data-i18n="filter_bugfix">Bugfix</div>
      <div class="chip" data-category="knowledge-item" data-i18n="filter_knowledge">Knowledge</div>
      <div class="chip" data-category="general" data-i18n="filter_general">General</div>
    </div>

    <div class="cards-scroll-container" id="memories-list">
      ${memoryList.length === 0 ? `<div style="color:var(--text-muted);text-align:center;padding:20px;" data-i18n="no_memories">Sin memorias registradas aún</div>` : ''}
      ${memoryList.map(m => `
        <div class="note-item" data-title="${escapeHtml(m.title)}" data-cat="${escapeHtml(m.category)}">
          <div class="note-top">
            <span class="note-name">${escapeHtml(m.title)}</span>
            <span class="tag-badge">${escapeHtml(m.category)}</span>
          </div>
          <div class="note-snippet">${escapeHtml(m.summary)}</div>
          <div class="note-foot">
            <span class="note-date">${escapeHtml(m.date)}</span>
            <div style="display:flex;gap:6px;">
              <button class="btn-open-link btn-copy-wikilink" data-title="${escapeHtml(m.title)}">
                ${SVGS.copy} <span data-i18n="btn_copy">Copiar</span>
              </button>
              <button class="btn-open-link btn-open-note" data-note="${escapeHtml(m.relPath)}">
                ${SVGS.open} <span data-i18n="btn_open">Abrir</span>
              </button>
            </div>
          </div>
        </div>
      `).join('')}
    </div>
  </div>

  <!-- TAB 3: SKILLS -->
  <div class="tab-pane" id="pane-skills">
    <div class="card" style="margin-bottom:10px;padding:10px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <strong style="font-size:12px;">Scope, Pool y Triggers (0 Tokens)</strong>
        <span class="tag-badge">${escapeHtml(String(scopeAudit.globalSkillCount))} glob (~${escapeHtml(String(scopeAudit.globalSkillTokensEst))} tok) | ${escapeHtml(String(scopeAudit.poolSkillCount))} pool</span>
      </div>
      ${activeWsFolder ? `
        <div style="font-size:11px;color:var(--text-muted);margin-bottom:6px;">
          Proyecto: <strong>${escapeHtml(path.basename(activeWsFolder))}</strong> | Pool montado: ${escapeHtml(String((scopeRoute.skills || []).length))} skills, ${escapeHtml(String((scopeRoute.plugins || []).length))} MCPs
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:10px;font-size:11px;margin-bottom:8px;">
          <label style="display:flex;align-items:center;gap:4px;cursor:pointer;">
            <input type="checkbox" class="scope-flag-toggle" data-flag="readAllSkills" ${scopeRoute.readAllSkills ? 'checked' : ''}>
            <span>Leer todas las skills</span>
          </label>
          <label style="display:flex;align-items:center;gap:4px;cursor:pointer;">
            <input type="checkbox" class="scope-flag-toggle" data-flag="enforceSkillRead" ${scopeRoute.enforceSkillRead ? 'checked' : ''}>
            <span>Cerrojo PreToolUse</span>
          </label>
        </div>
        <button class="btn-action btn-outline" id="btn-scope-recommend" style="width:100%;margin-bottom:8px;font-size:11px;">
          Auto-recomendar y montar skills del pool
        </button>
      ` : ''}
      ${scopeTriggers.length > 0 ? `
        <div style="font-size:11px;color:var(--text-muted);margin-bottom:4px;">Triggers PreInvocation (${escapeHtml(String(scopeTriggers.length))}):</div>
        <div style="display:flex;flex-direction:column;gap:4px;margin-bottom:6px;">
          ${scopeTriggers.map(t => `
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;padding:3px 6px;border-radius:4px;background:rgba(255,255,255,0.03);">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:72%;" title="${escapeHtml((t.keywords || []).join(', '))}">
                <strong>${escapeHtml(t.id)}</strong> -> ${escapeHtml((t.skills || []).join(', '))}
              </span>
              <button class="btn-open-link btn-toggle-trigger" data-id="${escapeHtml(t.id)}" data-enabled="${t.enabled === false ? 'true' : 'false'}" style="font-size:10px;">
                ${t.enabled === false ? 'OFF' : 'ON'}
              </button>
            </div>
          `).join('')}
        </div>
      ` : ''}
      ${(scopeAudit.globalSkills || []).filter(s => !s.name.startsWith('caveman') && s.name !== 'cavecrew').length > 0 ? `
        <div style="font-size:11px;color:var(--text-muted);margin-bottom:4px;">Skills globales movibles al pool:</div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;">
          ${(scopeAudit.globalSkills || []).filter(s => !s.name.startsWith('caveman') && s.name !== 'cavecrew').slice(0, 8).map(s => `
            <button class="btn-open-link btn-move-to-pool" data-name="${escapeHtml(s.name)}" style="font-size:10px;" title="Mover a ~/.gemini/skill-pool (0 tokens globales)">
              ${escapeHtml(s.name)} (~${escapeHtml(String(s.tokensEst))}t) -> Pool
            </button>
          `).join('')}
        </div>
      ` : ''}
    </div>

    <div class="search-wrapper">
      <span class="search-icon-pos">${SVGS.search}</span>
      <input type="text" class="search-input" id="search-skills" data-i18n-ph="search_skills" placeholder="Filtrar skills...">
    </div>

    <div class="cards-scroll-container" id="skills-list">
      ${skillList.length === 0 ? `<div style="color:var(--text-muted);text-align:center;padding:20px;" data-i18n="no_skills">Sin skills sincronizadas aún</div>` : ''}
      ${skillList.map(s => `
        <div class="note-item" data-title="${escapeHtml(s.title)}">
          <div class="note-top">
            <span class="note-name">${escapeHtml(s.title)}</span>
            <span class="tag-badge ${s.scope === 'global' ? 'skill-global' : ''}">${escapeHtml(s.scope)}</span>
          </div>
          <div class="note-snippet">${escapeHtml(s.desc)}</div>
          <div class="note-foot">
            <span class="note-date">Active</span>
            <button class="btn-open-link btn-open-note" data-note="${escapeHtml(s.relPath)}">
              ${SVGS.open} <span data-i18n="btn_open">Abrir</span>
            </button>
          </div>
        </div>
      `).join('')}
    </div>
  </div>

  <!-- TAB: SESIONES -->
  <div class="tab-pane" id="pane-sesiones">
    <div class="search-wrapper">
      <span class="search-icon-pos">${SVGS.search}</span>
      <input type="text" class="search-input" id="search-sessions" data-i18n-ph="search_sessions" placeholder="Buscar en sesiones...">
    </div>

    <div style="display:flex;gap:6px;margin-bottom:10px;">
      <button class="btn-action btn-gradient" id="btn-new-session-tab" style="flex:1;">
        ${SVGS.history} <span data-i18n="btn_save_session">Guardar Checkpoint</span>
      </button>
      <button class="btn-action btn-outline" id="btn-prune-sessions-tab" style="flex:1;" title="Podar sesiones obsoletas (>30 días o proyectos de prueba)">
        ${SVGS.trash || SVGS.history} <span>Podar Sesiones</span>
      </button>
      <button class="btn-action btn-outline btn-open-note" data-note="03_Sesiones/00 Indice de Sesiones.md" style="flex:1;">
        ${SVGS.open} <span data-i18n="btn_open_index">Ver Índice</span>
      </button>
    </div>

    <div class="cards-scroll-container" id="sessions-list">
      ${sessionList.length === 0 ? `<div style="color:var(--text-muted);text-align:center;padding:20px;" data-i18n="no_sessions">Sin sesiones registradas aún</div>` : ''}
      ${sessionList.map(s => `
        <div class="note-item" data-title="${escapeHtml(s.title)}" data-project="${escapeHtml(s.project)}">
          <div class="note-top">
            <span class="note-name">${escapeHtml(s.title)}</span>
            <span class="tag-badge">${escapeHtml(s.project)}</span>
          </div>
          <div class="note-snippet">${escapeHtml(s.summary)}</div>
          <div class="note-foot">
            <span class="note-date">${escapeHtml(s.date)}</span>
            <div style="display:flex;gap:6px;">
              <button class="btn-open-link btn-copy-wikilink" data-title="${escapeHtml(s.title)}">
                ${SVGS.copy} <span data-i18n="btn_copy">Copiar</span>
              </button>
              <button class="btn-open-link btn-open-note" data-note="${escapeHtml(s.relPath)}">
                ${SVGS.open} <span data-i18n="btn_open">Abrir</span>
              </button>
            </div>
          </div>
        </div>
      `).join('')}
    </div>
  </div>

  <!-- TAB: PROYECTOS -->
  <div class="tab-pane" id="pane-proyectos">
    <div class="search-wrapper">
      <span class="search-icon-pos">${SVGS.search}</span>
      <input type="text" class="search-input" id="search-projects" data-i18n-ph="search_projects" placeholder="Buscar proyectos...">
    </div>

    <div style="display:flex;gap:6px;margin-bottom:10px;">
      <button class="btn-action btn-gradient" id="btn-scan-project-tab" style="flex:1;">
        ${SVGS.search} <span data-i18n="btn_scan_project">Escanear Workspace</span>
      </button>
      <button class="btn-action btn-outline btn-open-note" data-note="02_Proyectos/00 Indice de Proyectos.md" style="flex:1;">
        ${SVGS.open} <span data-i18n="btn_open_index">Ver Índice</span>
      </button>
    </div>

    <div class="cards-scroll-container" id="projects-list">
      ${projectList.length === 0 ? `<div style="color:var(--text-muted);text-align:center;padding:20px;" data-i18n="no_projects">Sin proyectos registrados aún</div>` : ''}
      ${projectList.map(p => `
        <div class="note-item" data-title="${escapeHtml(p.name)}" data-stack="${escapeHtml(p.stack)}">
          <div class="note-top">
            <span class="note-name">${escapeHtml(p.name)}</span>
            <span class="tag-badge project-badge">${escapeHtml(p.stack)}</span>
          </div>
          <div class="note-snippet">${escapeHtml(p.summary)}</div>
          <div style="display:flex;flex-wrap:wrap;gap:4px;margin:6px 0;font-size:10px;">
            ${p.skill ? `<span class="tag-badge skill-global">Skill: ${escapeHtml(p.skill)}</span>` : ''}
            ${p.totalTasks > 0 ? `<span class="tag-badge" style="background:rgba(59,130,246,0.15);color:#60a5fa;">Backlog: ${p.completedTasks}/${p.totalTasks}</span>` : ''}
            ${p.antipatternsCount > 0 ? `<span class="tag-badge" style="background:rgba(239,68,68,0.15);color:#f87171;">${p.antipatternsCount} trampas</span>` : ''}
          </div>
          <div class="note-foot">
            <span class="note-date">${escapeHtml(p.date)}</span>
            <div style="display:flex;gap:6px;">
              <button class="btn-open-link btn-copy-wikilink" data-title="Proyecto: ${escapeHtml(p.name)}">
                ${SVGS.copy} <span data-i18n="btn_copy">Copiar</span>
              </button>
              <button class="btn-open-link btn-open-note" data-note="${escapeHtml(p.relPath)}">
                ${SVGS.open} <span data-i18n="btn_open">Ficha</span>
              </button>
            </div>
          </div>
        </div>
      `).join('')}
    </div>
  </div>

  <!-- TAB: GRAFO INTERACTIVO -->
  <div class="tab-pane" id="pane-grafo">
    <div class="graph-controls-bar">
      <input type="text" class="search-input" id="search-graph-nodes" data-i18n-ph="search_graph" placeholder="Buscar nodo..." style="flex:1;">
      <div class="graph-btn-group">
        <button class="graph-btn" id="btn-fit-graph" title="Ajustar y centrar en pantalla">${SVGS.dashboard} Ajustar</button>
        <button class="graph-btn" id="btn-zoom-in" title="Acercar">+</button>
        <button class="graph-btn" id="btn-zoom-out" title="Alejar">−</button>
        <button class="graph-btn" id="btn-reset-graph" title="Reiniciar simulación">${SVGS.sync}</button>
        <button class="graph-btn btn-open-note" data-note="00_Agente/SOUL.md" title="Abrir en Obsidian">${SVGS.open}</button>
      </div>
    </div>

    <div class="graph-legend">
      <span class="legend-dot dot-hub"></span><span>Hub</span>
      <span class="legend-dot dot-soul"></span><span>Alma</span>
      <span class="legend-dot dot-skill"></span><span>Skills</span>
      <span class="legend-dot dot-memory"></span><span>Memoria</span>
      <span class="legend-dot dot-project"></span><span>Proyectos</span>
      <span class="legend-dot dot-session"></span><span>Sesiones</span>
    </div>

    <div class="graph-canvas-container" id="graph-container">
      <canvas id="graph-canvas"></canvas>
      <div id="graph-tooltip" class="graph-tooltip"></div>
    </div>
    <div style="font-size:10px;color:var(--text-dim);text-align:center;margin-top:6px;" data-i18n="graph_instructions">
      Arrastra nodos o el fondo | Doble clic para ajustar | Rueda para zoom | Clic en un nodo para abrir nota
    </div>
  </div>

  <!-- TAB 4: NUEVA MEMORIA -->
  <div class="tab-pane" id="pane-crear">
    <div class="form-panel">
      <form id="memory-form">
        <div class="field">
          <label data-i18n="form_title">Título de la Memoria / Solución</label>
          <input type="text" class="input-ctrl" id="mem-title" data-i18n-ph="form_title_ph" placeholder="Ej: Optimización SQLite WAL" required>
        </div>
        <div class="field">
          <label data-i18n="form_cat">Categoría</label>
          <select class="select-ctrl" id="mem-category">
            <option value="arquitectura" data-i18n="filter_arch">Arquitectura</option>
            <option value="bugfix" data-i18n="filter_bugfix">Bugfix</option>
            <option value="general" data-i18n="filter_general" selected>General</option>
          </select>
        </div>
        <div class="field">
          <label data-i18n="form_details">Detalles / Solución Técnica</label>
          <textarea class="textarea-ctrl" id="mem-content" data-i18n-ph="form_details_ph" placeholder="Escribe aquí los pasos..." required></textarea>
        </div>
        <div class="field">
          <label data-i18n="form_tags">Etiquetas (separadas por coma)</label>
          <input type="text" class="input-ctrl" id="mem-tags" data-i18n-ph="form_tags_ph" placeholder="ej: sqlite, backend">
        </div>
        <button type="submit" class="btn-action btn-gradient" style="margin-top:6px;">
          ${SVGS.save} <span data-i18n="btn_save">Guardar en Obsidian Vault</span>
        </button>
      </form>
    </div>
  </div>

  <!-- TAB 5: AJUSTES -->
  <div class="tab-pane" id="pane-ajustes">
    <div class="field">
      <label data-i18n="settings_user_name_label">Nombre de Usuario (Perfil Hermes):</label>
      <input type="text" class="input-ctrl" id="setting-user-name" value="${escapeHtml(configuredUser || effectiveUser)}" data-i18n-ph="settings_user_name_ph" placeholder="Tu nombre o alias" style="margin-bottom:12px;">
    </div>

    <div class="field">
      <label data-i18n="language_label">Idioma / Language:</label>
      <select class="select-ctrl lang-select" id="setting-language" style="margin-bottom:12px;">
        <option value="auto" ${configuredLang === 'auto' ? 'selected' : ''}>Automático / Detect (${ideLang.toUpperCase()})</option>
        <option value="es" ${configuredLang === 'es' ? 'selected' : ''}>Español (ES)</option>
        <option value="en" ${configuredLang === 'en' ? 'selected' : ''}>English (EN)</option>
        <option value="fr" ${configuredLang === 'fr' ? 'selected' : ''}>Français (FR)</option>
        <option value="de" ${configuredLang === 'de' ? 'selected' : ''}>Deutsch (DE)</option>
        <option value="zh" ${configuredLang === 'zh' ? 'selected' : ''}>中文 (ZH)</option>
        <option value="ja" ${configuredLang === 'ja' ? 'selected' : ''}>日本語 (JA)</option>
      </select>
    </div>

    <div class="info-banner" style="margin-top:0;margin-bottom:12px;">
      <strong data-i18n="settings_mode_title">Modo Nativo Directo Activo</strong><br>
      <span data-i18n="settings_mode_desc">La extensión sincroniza directamente tus archivos Markdown locales. Cero configuración, cero API keys.</span>
    </div>

    <!-- AI Conversations Proactive Memory Settings -->
    <div class="settings-section">
      <div class="settings-section-title">
        ${SVGS.crystal} <span>Identidad del Agente y Trato Personalizado:</span>
      </div>
      <div style="font-size:11px;color:var(--text-muted);margin-bottom:10px;line-height:1.5;">
        Configura el nombre de tu agente de IA y cómo debe dirigirse a ti en todas las conversaciones técnicas.
      </div>

      <div class="field">
        <label>Tu Nombre / Callsign (cómo te llama la IA):</label>
        <input type="text" class="input-ctrl" id="setting-user-callsign" value="${escapeHtml(personalityInfo.userCallsign || effectiveUser || 'Usuario')}" placeholder="Ej: Usuario, Jefe, Socio...">
      </div>

      <div class="field" style="margin-top:8px;">
        <label>Nombre del Agente de IA:</label>
        <input type="text" class="input-ctrl" id="setting-ai-name" value="${escapeHtml(personalityInfo.aiName || 'Hermes')}" placeholder="Ej: Hermes, Jarvis, Antigravity...">
      </div>

      <div class="field" style="margin-top:8px;">
        <label>Rasgos y Comportamiento:</label>
        <textarea class="textarea-ctrl" id="setting-personality" rows="2" placeholder="Estilo y comportamiento...">${escapeHtml(personalityInfo.personality || 'Completamente autónomo y resolutivo: soluciona problemas de raíz, directo y sin rodeos.')}</textarea>
      </div>

      <button class="btn-action btn-gradient" id="btn-save-personality" style="margin-top:8px;">
        ${SVGS.check} <span>Guardar Identidad y Trato</span>
      </button>
    </div>

    <div class="settings-section">
      <div class="settings-section-title">
        ${SVGS.brain} <span data-i18n="settings_ai_title">Comportamiento en Conversaciones de IA:</span>
      </div>

      <div class="toggle-card">
        <div class="toggle-info">
          <div class="toggle-title" data-i18n="settings_proactive_title">Consultar Vault al Iniciar Tareas</div>
          <div class="toggle-desc" data-i18n="settings_proactive_desc">La IA revisará si hay notas previas que le sirvan antes de investigar o asumir soluciones.</div>
        </div>
        <label class="switch">
          <input type="checkbox" id="toggle-proactive" ${proactiveLookup ? 'checked' : ''}>
          <span class="slider"></span>
        </label>
      </div>

      <div class="toggle-card">
        <div class="toggle-info">
          <div class="toggle-title" data-i18n="settings_autosave_title">Aprender y Guardar Automáticamente</div>
          <div class="toggle-desc" data-i18n="settings_autosave_desc">Guarda lecciones de bugs resueltos y decisiones arquitectónicas sin pedir confirmación.</div>
        </div>
        <label class="switch">
          <input type="checkbox" id="toggle-autosave" ${autoSave ? 'checked' : ''}>
          <span class="slider"></span>
        </label>
      </div>

      <button class="btn-action btn-gradient" id="btn-save-ai-settings" style="margin-top:8px;">
        ${SVGS.check} <span data-i18n="btn_save_ai_settings">Guardar y Aplicar a Todos los Chats</span>
      </button>
    </div>

    <div class="field">
      <label data-i18n="settings_vaults_detected">Bóvedas detectadas en este equipo:</label>
      <div style="font-size:11px; color:var(--text-muted); margin-bottom:8px; line-height:1.6;">
        ${detection.vaults.map(v => `• <strong>${escapeHtml(v.name)}</strong><br><span style="font-family:monospace;font-size:10px;color:var(--text-dim);">${escapeHtml(v.path)}</span>`).join('<br><br>') || 'Ninguna'}
      </div>
      <button class="btn-action btn-outline" id="btn-select-another">
        ${SVGS.settings} <span data-i18n="btn_select_another">Seleccionar otra carpeta...</span>
      </button>
    </div>

    <div class="field" style="margin-top:14px; border-top:1px solid var(--card-border); padding-top:12px;">
      <label data-i18n="settings_reinstall_title">Inyección en Chats de IA:</label>
      <button class="btn-action btn-outline" id="btn-reinstall">
        ${SVGS.sync} <span data-i18n="btn_reinstall">Refrescar Skill y Reglas Globales</span>
      </button>
      <div style="font-size:10px; color:var(--text-dim); margin-top:5px;" data-i18n="settings_reinstall_desc">
        Vuelve a comprobar que ~/.gemini/config/skills/ tenga la skill lista para todos los chats.
      </div>
    </div>
    <!-- Encrypted Backup & Git Integration -->
    <div class="settings-section">
      <div class="settings-section-title">
        ${SVGS.lock} <span data-i18n="settings_backup_title">Copia de Seguridad y Migración Cifrada:</span>
      </div>
      <div style="font-size:11px;color:var(--text-muted);margin-bottom:10px;line-height:1.5;" data-i18n="settings_backup_desc">
        Exporta todas las notas de Antigravity en un único archivo <code>.agvault</code> cifrado con AES-256-GCM y clave derivada con PBKDF2 bajo tu contraseña. Puedes restaurarlo en cualquier equipo o espacio de trabajo.
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn-action btn-gradient" id="btn-export-vault" style="flex:1;">
          ${SVGS.download} <span data-i18n="btn_export_vault">Exportar Cifrado</span>
        </button>
        <button class="btn-action btn-outline" id="btn-import-vault" style="flex:1;">
          ${SVGS.upload} <span data-i18n="btn_import_vault">Importar Respaldo</span>
        </button>
      </div>

      <div class="git-status-box" style="margin-top:12px;padding:10px;background:rgba(255,255,255,0.02);border:1px solid var(--card-border);border-radius:8px;">
        <div style="display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;color:${isVaultGit ? '#34d399' : 'var(--text-muted)'};">
          ${SVGS.network}
          <span>${isVaultGit ? 'Git Auto-Commit: Activo en Vault' : 'Git en Vault: No inicializado (opcional)'}</span>
        </div>
        <div style="font-size:10px;color:var(--text-dim);margin-top:4px;">
          ${isVaultGit ? 'Cada guardado importante genera un commit automático de historial en el repositorio Git de la bóveda.' : 'Si inicializas un repositorio git en tu Vault, las notas mantendrán historial de versiones automático.'}
        </div>
      </div>
    </div>

    <div class="danger-zone">
      <div class="danger-title">${SVGS.alert} <span data-i18n="settings_danger_title">Zona de Peligro / Empezar de Cero</span></div>
      <div class="danger-desc" data-i18n="settings_danger_desc">
        Borra todas las memorias acumuladas, limpia duplicados y resetea el contexto de la IA para empezar completamente limpio desde cero con Obsidian.
      </div>
      <button class="btn-action btn-danger" id="btn-reset-data">
        ${SVGS.trash} <span data-i18n="btn_reset_data">Borrar Todo y Empezar de Cero</span>
      </button>
    </div>
  </div>

  <!-- TAB: HERRAMIENTAS -->
  <div class="tab-pane" id="pane-herramientas">
    <div class="card-section" style="margin-bottom:12px;">
      <div class="card-title" style="display:flex;align-items:center;gap:8px;">
        ${SVGS.zap} <span>Instalar Herramienta desde GitHub</span>
      </div>
      <div style="font-size:11px;color:var(--text-muted);margin-bottom:10px;line-height:1.4;">
        Pasa la URL de un repositorio de GitHub (ej: https://github.com/owner/repo). El sistema clonará el repo, detectará si es MCP o CLI, instalará dependencias con npm/pip y lo registrará para la IA.
      </div>
      <div style="display:flex;gap:8px;">
        <input type="text" id="input-tool-github" class="input-text" placeholder="https://github.com/owner/repo" style="flex:1;" />
        <button class="btn-action btn-gradient" id="btn-install-tool-github">
          ${SVGS.download} <span>Instalar</span>
        </button>
      </div>
    </div>

    <div class="card-section">
      <div class="card-title" style="display:flex;align-items:center;gap:6px;margin-bottom:10px;">
        ${SVGS.crystal} <span>Herramientas Instaladas (${toolsList.length})</span>
      </div>
      ${toolsList.length === 0 ? `
        <div class="empty-state" style="padding:20px 10px;text-align:center;color:var(--text-muted);font-size:12px;background:rgba(255,255,255,0.02);border:1px dashed var(--card-border);border-radius:8px;">
          <div style="margin-bottom:6px;font-weight:600;color:var(--text-normal);">Cero herramientas por defecto</div>
          <div>No hay herramientas instaladas aún. Las herramientas las creará o instalará la IA a medida que se las des, o puedes instalarlas aquí arriba con un repo de GitHub.</div>
        </div>
      ` : `
        <div class="tools-grid" style="display:flex;flex-direction:column;gap:8px;">
          ${toolsList.map(t => `
            <div class="tool-card" style="padding:10px;background:rgba(255,255,255,0.03);border:1px solid var(--card-border);border-radius:8px;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;">
                <div>
                  <div style="font-weight:600;font-size:13px;color:var(--text-bright);">${escapeHtml(t.name)}</div>
                  <div style="font-size:10px;color:var(--accent-color);text-transform:uppercase;margin-top:2px;">${escapeHtml(t.type || 'tool')} ${t.mcpRegistered ? '• MCP' : ''}</div>
                </div>
                <button class="btn-icon btn-uninstall-tool" data-name="${escapeHtml(t.name)}" title="Desinstalar herramienta" style="background:none;border:none;cursor:pointer;color:#f87171;">
                  ${SVGS.trash}
                </button>
              </div>
              <div style="font-size:11px;color:var(--text-muted);margin-top:6px;line-height:1.4;">${escapeHtml(t.description || 'Sin descripción')}</div>
            </div>
          `).join('')}
        </div>
      `}
    </div>
  </div>

  <!-- Toast Bar -->
  <div class="toast-bar" id="toast"></div>

  <script nonce="${nonce}">
    window.INITIAL_GRAPH_DATA = ${safeJsonForScript(graphData)};
  </script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function activate(context) {
  const config = vscode.workspace.getConfiguration('antigravityObsidian');
  const configuredPath = config.get('vaultPath');
  
  // 1. Auto-provision vault: finds existing open vault or automatically creates one in Documents
  const { ensureOrCreateDefaultVault } = require('./src/vault-detector');
  const vault = ensureOrCreateDefaultVault(configuredPath);
  const workspaceRoot = getWorkspaceRoot();

  // Instantiate Webview provider
  const provider = new ObsidianPanelProvider(context.extensionUri, context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('antigravityObsidian.panel', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  // 2. Automatically install skill, global rules, and run deferred sync (non-blocking activation)
  setImmediate(() => {
    try {
      const pConfig = vscode.workspace.getConfiguration('antigravityObsidian');
      const pConfigured = pConfig.get('personalityConfigured');
      const pLang = pConfig.get('language') || 'auto';
      const pUser = pConfig.get('userName') || '';
      const autoSyncEnabled = pConfig.get('autoSync') !== false;
      const activeVault = ensureOrCreateDefaultVault(pConfig.get('vaultPath'));
      if (activeVault && activeVault.exists) {
        try {
          syncEngine.migrateToHermes(activeVault.path);
        } catch (e) {}
      }
      installSkillAndRules(activeVault ? activeVault.path : null, {
        personalityConfigured: pConfigured === true ? true : undefined,
        language: pLang,
        userName: pUser,
        skipSync: true,
      });
      // Auto-sync native plugin only when extension version is newer (never downgrade a newer CLI/App plugin)
      try {
        const pStatus = pluginInstaller.getPluginStatus();
        const cmpSemver = (a, b) => {
          const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
          const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
          for (let i = 0; i < 3; i++) {
            if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
          }
          return 0;
        };
        if (pStatus && pStatus.installed && cmpSemver(pluginInstaller.PLUGIN_VERSION, pStatus.version) > 0) {
          pluginInstaller.installAntigravityPlugin(activeVault ? activeVault.path : null, {
            language: pLang,
            userName: pUser,
          });
        }
      } catch (e) {}
      if (autoSyncEnabled && activeVault && activeVault.exists) {
        syncEngine.syncAll(activeVault.path, getWorkspaceRoot(), { language: pLang, userName: pUser });
      }
    } catch (err) {
      console.error('Error auto-installing Obsidian skill:', err);
    }
  });

  // 3. Automatic background sync & file watchers (resolves active vault dynamically & respects autoSync)
  const triggerDebouncedSync = () => {
    const cfg = vscode.workspace.getConfiguration('antigravityObsidian');
    if (cfg.get('autoSync') === false) return;
    if (activeSyncTimeout) clearTimeout(activeSyncTimeout);
    activeSyncTimeout = setTimeout(() => {
      activeSyncTimeout = null;
      const latestCfg = vscode.workspace.getConfiguration('antigravityObsidian');
      if (latestCfg.get('autoSync') === false) return;
      const currentVault = getActiveOrConfiguredVault(latestCfg.get('vaultPath'));
      if (currentVault && currentVault.exists) {
        try {
          syncEngine.syncAll(currentVault.path, getWorkspaceRoot(), {
            language: latestCfg.get('language') || 'auto',
            userName: latestCfg.get('userName') || '',
          });
          updateStatusBar(currentVault);
          if (currentWebviewView) {
            currentWebviewView.webview.postMessage({ type: 'syncComplete' });
          }
        } catch (e) {}
      }
    }, 2500);
  };
  context.subscriptions.push({
    dispose: () => {
      if (activeSyncTimeout) {
        clearTimeout(activeSyncTimeout);
        activeSyncTimeout = null;
      }
    }
  });

  // Watch Antigravity Global Skills directory
  const globalSkillsDir = path.join(os.homedir(), '.gemini', 'config', 'skills');
  if (fs.existsSync(globalSkillsDir)) {
    try {
      const watcher = fs.watch(globalSkillsDir, { recursive: true }, (event, filename) => {
        if (filename && !filename.includes('antigravity-obsidian')) {
          triggerDebouncedSync();
        }
      });
      context.subscriptions.push({ dispose: () => watcher.close() });
    } catch (e) {}
  }

  // Periodic auto-sync every 3 minutes — skips syncAll when vault & .agents/ mtime signature is unchanged
  let lastPeriodicSig = '';
  const computeSyncSignature = (vPath, wsPath) => {
    const dirs = [
      path.join(vPath, '00_Agente', 'Memorias'),
      path.join(vPath, '01_Skills'),
      path.join(vPath, '02_Proyectos'),
      path.join(vPath, '03_Sesiones'),
      wsPath ? path.join(wsPath, '.agents') : null,
    ].filter(Boolean);
    const parts = [];
    for (const d of dirs) {
      try {
        if (!fs.existsSync(d)) continue;
        const st = fs.statSync(d);
        parts.push(`${d}:${Math.floor(st.mtimeMs)}`);
      } catch (e) {}
    }
    return parts.join('|');
  };
  const periodicTimer = setInterval(() => {
    const latestCfg = vscode.workspace.getConfiguration('antigravityObsidian');
    if (latestCfg.get('autoSync') === false) return;
    const currentVault = getActiveOrConfiguredVault(latestCfg.get('vaultPath'));
    if (currentVault && currentVault.exists) {
      try {
        const wsRoot = getWorkspaceRoot();
        const sig = computeSyncSignature(currentVault.path, wsRoot);
        if (sig && sig === lastPeriodicSig) return;
        syncEngine.syncAll(currentVault.path, wsRoot, {
          language: latestCfg.get('language') || 'auto',
          userName: latestCfg.get('userName') || '',
        });
        lastPeriodicSig = computeSyncSignature(currentVault.path, wsRoot);
      } catch (e) {}
    }
  }, 180000);
  context.subscriptions.push({ dispose: () => clearInterval(periodicTimer) });

  // 4. Status Bar and notification (Zero config, immediate out-of-the-box readiness)
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  updateStatusBar(vault);
  context.subscriptions.push(statusBarItem);

  if (vault && vault.exists) {
    const initialized = context.globalState.get('obsidian_auto_initialized');
    if (!initialized) {
      vscode.window.showInformationMessage(
        `Obsidian for Antigravity: Conectado automáticamente (${vault.name}). Tu Segundo Cerebro y memoria persistente están listos en todos tus chats.`
      );
      context.globalState.update('obsidian_auto_initialized', true);
    }
  } else {
    vscode.window.showWarningMessage(
      'Obsidian for Antigravity: No se pudo conectar a una bóveda automáticamente. Selecciona tu carpeta de bóveda para empezar.',
      'Seleccionar Bóveda...'
    ).then(choice => {
      if (choice) promptSelectVault();
    });
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.openHub', () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (activeVault && activeVault.exists) {
        const { isObsidianAppInstalled } = require('./src/vault-detector');
        if (!isObsidianAppInstalled()) {
          vscode.window.showInformationMessage(
            `Tus notas están guardadas en "${activeVault.path}". Si deseas visualizarlas en la app oficial de Obsidian, puedes descargarla gratis.`,
            'Descargar Obsidian',
            'Abrir Carpeta de Notas'
          ).then(choice => {
            if (choice === 'Descargar Obsidian') {
              vscode.env.openExternal(vscode.Uri.parse('https://obsidian.md/download'));
            } else if (choice === 'Abrir Carpeta de Notas') {
              vscode.env.openExternal(vscode.Uri.file(activeVault.path));
            }
          });
        } else {
          openInObsidianApp(activeVault.name, '00_Agente/SOUL');
        }
      } else {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.setPersonality', async () => {
      await vscode.commands.executeCommand('antigravityObsidian.configurePersonality');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.syncNow', () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (activeVault && activeVault.exists) {
        syncEngine.syncAll(activeVault.path, getWorkspaceRoot());
        refreshBrainRule(activeVault.path);
        updateStatusBar(activeVault);
        vscode.window.showInformationMessage(`Sincronización con Obsidian completada (${activeVault.name}).`);
      } else {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.selectVault', async () => {
      await promptSelectVault(() => {
        if (currentWebviewView) {
          currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
        }
      });
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.newMemory', async () => {
      if (currentWebviewView) {
        currentWebviewView.webview.postMessage({ type: 'switchTab', tab: 'crear' });
      }
      const title = await vscode.window.showInputBox({
        prompt: 'Título de la Memoria / Solución Técnica',
        placeHolder: 'Ej: Optimización SQLite WAL y concurrencia',
      });
      if (!title) return;

      const content = await vscode.window.showInputBox({
        prompt: 'Contenido / Detalles de la Solución',
        placeHolder: 'Escribe aquí los pasos o solución...',
      });
      if (!content) return;

      const { ensureOrCreateDefaultVault } = require('./src/vault-detector');
      const activeVault = ensureOrCreateDefaultVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (activeVault && activeVault.exists) {
        syncEngine.saveNewMemory(activeVault.path, {
          title,
          content,
          project: getWorkspaceRoot() ? path.basename(getWorkspaceRoot()) : null,
        });
        syncEngine.generateHub(activeVault.path, getWorkspaceRoot());
        if (currentWebviewView) {
          currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
        }
        vscode.window.showInformationMessage(`Memoria "${title}" guardada en Obsidian.`);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.newSkill', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const name = await vscode.window.showInputBox({
        title: 'Crear Nueva Skill de IA',
        prompt: 'Nombre de la skill (ej: docker-deploy, nextjs-expert)',
        placeHolder: 'nombre-de-la-skill',
      });
      if (!name) return;

      const desc = await vscode.window.showInputBox({
        title: 'Descripción de la Skill',
        prompt: '¿Qué hace esta skill y cuándo debe activarse?',
        placeHolder: 'Guía y procedimientos para...',
      });
      if (!desc) return;

      const scopeChoice = await vscode.window.showQuickPick([
        { label: 'Global (~/.gemini/config/skills/)', value: 'global' },
        { label: 'Proyecto (.agents/skills/)', value: 'project' },
      ], { title: 'Ámbito de la Skill' });
      if (!scopeChoice) return;

      try {
        const res = syncEngine.createSkill(activeVault.path, getWorkspaceRoot(), {
          name,
          description: desc,
          content: `# ${name}\n\nInstrucciones operativas para el agente.`,
          scope: scopeChoice.value,
        });
        if (currentWebviewView) {
          currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
        }
        vscode.window.showInformationMessage(`Skill "${res.name}" creada exitosamente.`);
      } catch (e) {
        vscode.window.showErrorMessage(e.message);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.listSkills', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const idxFile = path.join(activeVault.path, '01_Skills', '00 Indice de Skills.md');
      if (fs.existsSync(idxFile)) {
        const doc = await vscode.workspace.openTextDocument(idxFile);
        await vscode.window.showTextDocument(doc, { preview: false });
      } else {
        vscode.window.showWarningMessage('El Índice de Skills aún no ha sido generado.');
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.showSoul', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const almaDir = path.join(activeVault.path, '00_Agente');
      const soulPath = fs.existsSync(path.join(almaDir, 'SOUL.md'))
        ? path.join(almaDir, 'SOUL.md')
        : path.join(almaDir, '00 Soul de Antigravity.md');
      const userPath = fs.existsSync(path.join(almaDir, 'USER.md'))
        ? path.join(almaDir, 'USER.md')
        : path.join(almaDir, '00 Perfil de Usuario.md');
      const personalityPath = fs.existsSync(path.join(almaDir, '00 AI Personality.md'))
        ? path.join(almaDir, '00 AI Personality.md')
        : path.join(almaDir, '00 Personalidad de la IA.md');

      const choice = await vscode.window.showQuickPick([
        { label: '$(sparkle) Ver Personalidad de la IA', description: path.basename(personalityPath), path: personalityPath },
        { label: '$(account) Ver Perfil de Usuario', description: path.basename(userPath), path: userPath },
        { label: '$(circuit-board) Ver Soul de Antigravity', description: path.basename(soulPath), path: soulPath },
        { label: '$(eye) Abrir en Panel Lateral', description: 'Webview', action: 'webview' },
      ], { placeHolder: 'Selecciona qué vista de Soul, Perfil o Personalidad consultar' });

      if (!choice) return;
      if (choice.action === 'webview') {
        if (currentWebviewView) {
          currentWebviewView.show?.(true);
          currentWebviewView.webview.postMessage({ type: 'switchTab', tab: 'panel' });
        }
      } else if (fs.existsSync(choice.path)) {
        const doc = await vscode.workspace.openTextDocument(choice.path);
        await vscode.window.showTextDocument(doc, { preview: false });
      } else {
        vscode.window.showWarningMessage(`No se encontró el archivo: ${choice.description}`);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.configurePersonality', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const current = syncEngine.getPersonality(activeVault.path);

      const aiName = await vscode.window.showInputBox({
        title: 'Calibrar Nombre del Agente IA',
        prompt: '¿Cómo quieres que se llame tu agente de IA? (ej: Hermes, Jarvis, Antigravity)',
        value: current.aiName || 'Hermes',
      });
      if (aiName === undefined) return;

      const userCallsign = await vscode.window.showInputBox({
        title: 'Calibrar Trato hacia Ti',
        prompt: '¿Cómo quieres que el agente se dirija a ti? (ej: Davis, Jefe, Comandante, Socio)',
        value: current.userCallsign || '',
      });
      if (userCallsign === undefined) return;

      const personality = await vscode.window.showInputBox({
        title: 'Calibrar Rasgos de Personalidad y Tono',
        prompt: 'Describe los rasgos o estilo de comportamiento del agente',
        value: current.personality || 'Elite senior software engineer, pragmático, quirúrgico, sin rodeos y cero emojis.',
      });
      if (personality === undefined) return;

      const saved = syncEngine.savePersonality(activeVault.path, {
        aiName: aiName.trim() || 'Hermes',
        userCallsign: userCallsign.trim() || 'User',
        personality: personality.trim(),
        configured: true,
      });

      const config = vscode.workspace.getConfiguration('antigravityObsidian');
      await config.update('aiName', saved.aiName, vscode.ConfigurationTarget.Global);
      await config.update('userCallsign', saved.userCallsign, vscode.ConfigurationTarget.Global);
      await config.update('personality', saved.personality, vscode.ConfigurationTarget.Global);
      await config.update('personalityConfigured', true, vscode.ConfigurationTarget.Global);

      refreshBrainRule(activeVault.path, {
        aiName: saved.aiName,
        userCallsign: saved.userCallsign,
        personality: saved.personality,
        personalityConfigured: true,
      });

      syncEngine.syncAll(activeVault.path, getWorkspaceRoot());

      if (currentWebviewView) {
        currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
      }

      vscode.window.showInformationMessage(`Personalidad calibrada: "${saved.aiName}" te llamará "${saved.userCallsign}".`);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.registerProject', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const root = getWorkspaceRoot();
      if (!root) {
        vscode.window.showWarningMessage('No hay ningún espacio de trabajo (workspace) abierto en este momento.');
        return;
      }

      const res = syncEngine.syncProject(activeVault.path, root);
      syncEngine.syncVaultToKnowledge(activeVault.path);

      if (currentWebviewView) {
        currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
      }

      vscode.window.showInformationMessage(`Proyecto "${res.projectName}" registrado en el Índice Unificado de Obsidian.`);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.showProjects', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const idxFile = path.join(activeVault.path, '02_Proyectos', '00 Indice de Proyectos.md');
      if (fs.existsSync(idxFile)) {
        const doc = await vscode.workspace.openTextDocument(idxFile);
        await vscode.window.showTextDocument(doc, { preview: false });
      } else {
        vscode.window.showWarningMessage('El Índice de Proyectos aún no ha sido generado.');
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.scanProject', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const root = getWorkspaceRoot();
      if (!root) {
        vscode.window.showWarningMessage('No hay ningún espacio de trabajo (workspace) abierto en este momento.');
        return;
      }

      await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: 'Obsidian: Escaneando arquitectura viva del proyecto...',
        cancellable: false
      }, async () => {
        try {
          // Direct in-process scan (fast, zero child_process latency)
          const res = syncEngine.syncProject(activeVault.path, root);
          syncEngine.syncProjectsIndex(activeVault.path);
          syncEngine.syncVaultToKnowledge(activeVault.path);
          if (currentWebviewView) {
            currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
          }
          const pName = (res && res.projectName) || path.basename(root);
          vscode.window.showInformationMessage(`Blueprint y arquitectura viva de "${pName}" actualizados en Obsidian.`);
        } catch (e) {
          vscode.window.showErrorMessage('Error al escanear arquitectura: ' + (e.message || JSON.stringify(e)));
        }
      });
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.saveSession', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const root = getWorkspaceRoot();
      const pName = root ? path.basename(root) : 'General';

      const summary = await vscode.window.showInputBox({
        title: `Guardar Checkpoint de Sesión: ${pName}`,
        prompt: 'Resumen conciso en una frase de los avances y decisiones clave',
        placeHolder: 'Ej: Implementado soporte de sesiones y escaneo profundo de módulos',
      });
      if (!summary) return;

      const content = await vscode.window.showInputBox({
        title: 'Detalles Técnicos y Próximos Pasos (Opcional)',
        prompt: 'Decisiones clave, módulos modificados o siguientes pasos',
        placeHolder: 'Ej: Registrados nuevos comandos CLI, reglas actualizadas, empaquetado 1.7.0',
      });

      try {
        // Direct in-process checkpoint saving and Git commit
        const res = syncEngine.saveSessionCheckpoint(activeVault.path, {
          project: pName,
          summary: summary.trim(),
          content: content ? content.trim() : '',
        });
        syncEngine.gitCommitVault(activeVault.path, `Sesión: ${summary.trim()}`);
        if (currentWebviewView) {
          currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
        }
        vscode.window.showInformationMessage(`Checkpoint de sesión guardado en Obsidian: "${pName}".`);
      } catch (e) {
        vscode.window.showErrorMessage('Error al guardar checkpoint de sesión: ' + (e.message || JSON.stringify(e)));
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.pruneSessions', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const days = vscode.workspace.getConfiguration('antigravityObsidian').get('sessionRetentionDays') || 30;
      const res = syncEngine.pruneSessions(activeVault.path, { maxDays: days, keepPerProject: 3 });
      if (currentWebviewView) {
        currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
      }
      vscode.window.showInformationMessage(`Poda de sesiones: ${res.prunedCount} sesiones obsoletas eliminadas (${res.keptCount} activas conservadas).`);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.exportVault', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const pwd = await vscode.window.showInputBox({
        title: 'Exportar Vault Cifrado (.agvault)',
        prompt: 'Introduce una contraseña para cifrar el archivo con AES-256-GCM',
        password: true,
      });
      if (!pwd) return;

      const confirmPwd = await vscode.window.showInputBox({
        title: 'Confirmar Contraseña',
        prompt: 'Repite la contraseña',
        password: true,
      });
      if (pwd !== confirmPwd) {
        vscode.window.showErrorMessage('Las contraseñas no coinciden.');
        return;
      }

      const defaultFileName = `antigravity-vault-${new Date().toISOString().split('T')[0]}.agvault`;
      const saveUri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultFileName),
        filters: { 'Antigravity Vault Cifrado': ['agvault', 'json'] },
        title: 'Guardar Archivo de Respaldo Cifrado',
      });
      if (!saveUri) return;

      try {
        const jsonStr = syncEngine.exportVaultEncrypted(activeVault.path, pwd);
        fs.writeFileSync(saveUri.fsPath, jsonStr, 'utf8');
        vscode.window.showInformationMessage(`Vault cifrado exportado exitosamente a: ${path.basename(saveUri.fsPath)}`);
      } catch (err) {
        vscode.window.showErrorMessage('Error al exportar vault: ' + err.message);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.importVault', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const openUris = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'Antigravity Vault Cifrado': ['agvault', 'json'] },
        title: 'Seleccionar Archivo .agvault para Restaurar',
      });
      if (!openUris || openUris.length === 0) return;

      const pwd = await vscode.window.showInputBox({
        title: 'Descifrar e Importar Vault',
        prompt: 'Introduce la contraseña con la que se cifró el archivo',
        password: true,
      });
      if (!pwd) return;

      try {
        const encJson = fs.readFileSync(openUris[0].fsPath, 'utf8');
        const res = syncEngine.importVaultEncrypted(activeVault.path, pwd, encJson);
        if (currentWebviewView) {
          currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
        }
        vscode.window.showInformationMessage(`Vault restaurado: ${res.restoredFiles} notas recuperadas exitosamente.`);
      } catch (err) {
        vscode.window.showErrorMessage('Error al restaurar vault: ' + err.message);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.showSessions', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const idxFile = path.join(activeVault.path, '03_Sesiones', '00 Indice de Sesiones.md');
      if (fs.existsSync(idxFile)) {
        const doc = await vscode.workspace.openTextDocument(idxFile);
        await vscode.window.showTextDocument(doc, { preview: false });
      } else {
        openInObsidianApp(activeVault.name, '03_Sesiones/00 Indice de Sesiones');
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.showStatus', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('Obsidian: Desconectado. No se encontró ninguna bóveda activa.');
        return;
      }
      const manifestPath = path.join(activeVault.path, 'context-manifest.json');
      let statsText = '';
      if (fs.existsSync(manifestPath)) {
        try {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          statsText = ` | Memorias: ${manifest.stats.memories} | Skills: ${manifest.stats.skills}`;
        } catch (e) {}
      }
      const action = await vscode.window.showInformationMessage(
        `Obsidian Conectado: ${activeVault.name}${statsText}`,
        'Abrir Hub',
        'Sincronizar'
      );
      if (action === 'Abrir Hub') {
        vscode.commands.executeCommand('antigravityObsidian.openHub');
      } else if (action === 'Sincronizar') {
        vscode.commands.executeCommand('antigravityObsidian.syncNow');
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.openGraph', () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (activeVault && activeVault.exists) {
        openInObsidianApp(activeVault.name, '00_Agente/SOUL');
      } else {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.installMcp', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      const vaultPath = activeVault ? activeVault.path : '';
      try {
        const res = syncEngine.installMcpServer(vaultPath);
        vscode.window.showInformationMessage(`Servidor MCP activado exitosamente en mcp_config.json. (${res.otherServers.length} otros servidores MCP preservados intactos).`);
        if (currentWebviewView) {
          currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
        }
      } catch (err) {
        vscode.window.showErrorMessage('Error al instalar servidor MCP: ' + err.message);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.installAppPlugin', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      const vaultPath = activeVault ? activeVault.path : null;
      try {
        const pluginInstaller = require('./src/plugin-installer');
        const res = pluginInstaller.installAntigravityPlugin(vaultPath);
        vscode.window.showInformationMessage(
          `Plugin nativo instalado en ${res.pluginDir} (Antigravity App 2.0 + IDE + CLI). Hook SessionStart y MCP activos.`
        );
        if (currentWebviewView) {
          currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
        }
      } catch (err) {
        vscode.window.showErrorMessage('Error al instalar plugin nativo para Antigravity App: ' + err.message);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.disableMcp', async () => {
      try {
        const res = syncEngine.disableMcpServer();
        if (res.status === 'ok') {
          vscode.window.showInformationMessage('Servidor MCP desactivado correctamente. Antigravity utilizará comandos Node CLI como fallback.');
        } else {
          vscode.window.showWarningMessage(res.message || 'No se pudo desactivar el servidor MCP.');
        }
        if (currentWebviewView) {
          currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
        }
      } catch (err) {
        vscode.window.showErrorMessage('Error al desactivar servidor MCP: ' + err.message);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.mcpStatus', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      const vaultPath = activeVault ? activeVault.path : '';
      try {
        const st = syncEngine.getMcpStatus(vaultPath);
        const stateStr = st.enabled ? 'Activo (Habilitado)' : (st.installed ? 'Desactivado (disabled: true)' : 'No instalado');
        const otherStr = st.otherServers.length > 0 ? st.otherServers.join(', ') : 'Ninguno';
        const msg = `MCP Obsidian: ${stateStr}\nOtros servidores en mcp_config.json: ${otherStr}\nArchivo: ${st.configPath}`;
        const action = await vscode.window.showInformationMessage(msg, st.enabled ? 'Desactivar MCP' : 'Instalar / Activar MCP', 'Abrir Archivo');
        if (action === 'Desactivar MCP') {
          vscode.commands.executeCommand('antigravityObsidian.disableMcp');
        } else if (action === 'Instalar / Activar MCP') {
          vscode.commands.executeCommand('antigravityObsidian.installMcp');
        } else if (action === 'Abrir Archivo' && fs.existsSync(st.configPath)) {
          const doc = await vscode.workspace.openTextDocument(st.configPath);
          await vscode.window.showTextDocument(doc);
        }
      } catch (err) {
        vscode.window.showErrorMessage('Error al consultar estado MCP: ' + err.message);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.installTool', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      const repoUrl = await vscode.window.showInputBox({
        title: 'Instalar Herramienta para la IA desde GitHub',
        prompt: 'Introduce la URL del repositorio de GitHub (ej: https://github.com/usuario/repo)',
        placeHolder: 'https://github.com/...'
      });
      if (!repoUrl) return;

      const toolsEngine = require('./src/tools-engine');
      await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: 'Instalando herramienta desde GitHub...',
        cancellable: false
      }, async () => {
        try {
          const res = await toolsEngine.installFromGithub(repoUrl, {}, activeVault ? activeVault.path : null);
          vscode.window.showInformationMessage(`Herramienta "${res.name}" instalada correctamente.`);
          if (currentWebviewView) {
            currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
          }
        } catch (e) {
          vscode.window.showErrorMessage(`Error al instalar herramienta: ${e.message}`);
        }
      });
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.listTools', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      const toolsEngine = require('./src/tools-engine');
      const data = toolsEngine.listTools(activeVault ? activeVault.path : null);
      if (data.total === 0) {
        vscode.window.showInformationMessage('No hay herramientas instaladas para la IA. Puedes instalar herramientas desde GitHub usando el panel lateral.');
      } else {
        const items = data.tools.map(t => ({
          label: `$(wrench) ${t.name}`,
          description: `${t.type.toUpperCase()}${t.mcpRegistered ? ' (MCP)' : ''}`,
          detail: t.description || 'Sin descripción'
        }));
        await vscode.window.showQuickPick(items, { title: `Herramientas Instaladas (${data.total})` });
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.consolidateVault', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (!activeVault || !activeVault.exists) {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
        return;
      }
      const ws = getWorkspaceRoot();
      const audit = syncEngine.consolidateVault(activeVault.path, { dryRun: true, workspacePath: ws });
      const msg = `Higiene del Vault (${audit.scannedMemories} memorias): ${audit.duplicates.length} duplicados, ${audit.brokenRefs.length} refs rotas, ${audit.staleOrphans.length} huérfanas, ${audit.nativeKiOverlaps.length} solapes KI.`;
      if (audit.duplicates.length > 0) {
        const pick = await vscode.window.showInformationMessage(msg, 'Archivar Duplicados en 99_Archivo/', 'Cerrar');
        if (pick === 'Archivar Duplicados en 99_Archivo/') {
          const applied = syncEngine.consolidateVault(activeVault.path, { dryRun: false, archive: true, workspacePath: ws });
          vscode.window.showInformationMessage(`Archivados ${applied.archived.length} duplicados de forma segura en 99_Archivo/Memorias/.`);
        }
      } else {
        vscode.window.showInformationMessage(msg);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.syncTeamKnowledge', async () => {
      const activeVault = getActiveOrConfiguredVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      const ws = getWorkspaceRoot();
      if (!activeVault || !activeVault.exists || !ws) {
        vscode.window.showWarningMessage('Se requiere una bóveda conectada y un workspace abierto.');
        return;
      }
      try {
        const res = syncEngine.syncTeamKnowledge(activeVault.path, ws);
        vscode.window.showInformationMessage(`Team Sync (.agents/knowledge): exportadas ${res.exported.length}, importadas ${res.imported.length}.`);
      } catch (err) {
        vscode.window.showErrorMessage(`Error en Team Sync: ${err.message}`);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityObsidian.resetData', async () => {
      const { ensureOrCreateDefaultVault } = require('./src/vault-detector');
      const activeVault = ensureOrCreateDefaultVault(vscode.workspace.getConfiguration('antigravityObsidian').get('vaultPath'));
      if (activeVault && activeVault.exists) {
        const answer = await vscode.window.showWarningMessage(
          '¿Estás seguro de que deseas borrar toda la memoria y notas sincronizadas en Obsidian para empezar de cero? Esta acción eliminará las memorias anteriores y limpiará el contexto acumulado de la IA.',
          { modal: true },
          'Borrar Todo y Empezar de Cero',
          'Cancelar'
        );
        if (answer === 'Borrar Todo y Empezar de Cero') {
          syncEngine.resetAllData(activeVault.path, getWorkspaceRoot());
          installSkillAndRules(activeVault.path);
          updateStatusBar(activeVault);
          if (currentWebviewView) {
            currentWebviewView.webview.html = provider._getHtmlForWebview(currentWebviewView.webview);
          }
          vscode.window.showInformationMessage('Memoria de Obsidian y contexto de IA reiniciados correctamente. Empezando de cero.');
        }
      } else {
        vscode.window.showWarningMessage('No hay ninguna bóveda de Obsidian conectada.');
      }
    })
  );
}

function deactivate() {
  if (activeSyncTimeout) {
    clearTimeout(activeSyncTimeout);
    activeSyncTimeout = null;
  }
  if (statusBarItem) {
    statusBarItem.dispose();
  }
}

module.exports = {
  activate,
  deactivate,
};
