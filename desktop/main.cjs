'use strict';

const { app, BrowserWindow, dialog, session, shell, ipcMain, safeStorage } = require('electron');
const { runSunoBrowserMode, createSunoBrowser } = require('./suno-browser-window.cjs');
if (process.argv.includes('--mupu-suno-browser')) {
  runSunoBrowserMode({ app, BrowserWindow });
} else {
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPersistentLocalServer } = require('./persistent-origin.cjs');
const sunoSkill = require('./suno-skill.cjs');
const { runSunoJob } = require('./suno-runner.cjs');
const { downloadGeneratedAudio } = require('../server/src/music-reference.cjs');
const { runYueJob } = require('./yue-runner.cjs');
const { runCompanyMusicJob } = require('./company-music-runner.cjs');
const { loadYueCredentials } = require('./yue-auth.cjs');
const { createUpdateManager } = require('./update-manager.cjs');
const { createCompanyConnection } = require('./company-connection.cjs');
const { createCodexAccount } = require('./codex-account.cjs');

let mainWindow;
let localServer;
let localOrigin;
let updateManager;
let sunoBrowser;
let companyConnection;
let codexAccount;
function debug(message) {
  if (!process.env.MUPU_DEBUG) return;
  fs.appendFileSync(path.join(os.tmpdir(), 'mupu-startup.log'), `${new Date().toISOString()} ${message}\n`);
}
debug('main module loaded');

function safeExternal(url) {
  try { return new URL(url).protocol === 'https:'; }
  catch { return false; }
}

async function openWindow() {
  debug('preparing local server');
  debug(`user data ${app.getPath('userData')}`);
  const webRoot = app.isPackaged
    ? path.join(process.resourcesPath, 'web')
    : path.join(__dirname, '..', 'web', 'dist');
  const codexRoot = app.isPackaged ? path.join(process.resourcesPath, 'codex') : path.join(__dirname, '..', 'build', 'codex-runtime');
  const codexHome = path.join(app.getPath('userData'), 'codex-account');
  const codexCli = path.join(codexRoot, 'bin', 'codex.exe');
  process.env.MUPU_MANAGED_CODEX_CLI = codexCli;
  process.env.MUPU_MANAGED_CODEX_HOME = codexHome;
  codexAccount = createCodexAccount({ cliPath: codexCli, codexHome, openExternal: url => shell.openExternal(url) });
  const { handleApi, configureSuno, configureSoundEffects, hasActiveMusicJobs } = require('../server/dist/api.cjs');
  const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'));
  const getCompanyCredentials = () => loadYueCredentials({ userDataDir: app.getPath('userData'), exeDir });
  companyConnection = createCompanyConnection({ getCredentials: getCompanyCredentials });
  sunoBrowser = createSunoBrowser({ app });
  updateManager = createUpdateManager({ app, resourcesPath: process.resourcesPath,
    beforeInstall: async () => {
      if (hasActiveMusicJobs()) { const error = new Error('Music job active'); error.code = 'MUPU_MUSIC_BUSY'; throw error; }
      await sunoBrowser?.dispose();
    } });
  const trusted = event => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('拒绝非当前工作台请求。');
    const url = new URL(event.senderFrame.url);
    if (url.origin !== localOrigin) throw new Error('拒绝非当前工作台请求。');
  };
  const openSunoAuthorization = async url => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('mupu:suno-authorization', { url });
    await shell.openExternal(url);
  };
  for (const [channel, action] of Object.entries({
    'mupu:update-state': () => updateManager.getState(),
    'mupu:update-check': () => updateManager.check(),
    'mupu:update-download': () => updateManager.download(),
    'mupu:update-install': () => updateManager.install(),
    'mupu:suno-login': () => sunoSkill.login(openSunoAuthorization),
    'mupu:company-state': () => companyConnection.getState(),
    'mupu:company-check': () => companyConnection.check(),
    'mupu:codex-state': () => codexAccount.getState(),
    'mupu:codex-check': () => codexAccount.check(),
    'mupu:codex-login': () => codexAccount.login(),
    'mupu:codex-cancel': () => codexAccount.cancel(),
    'mupu:codex-reopen': () => codexAccount.reopenLogin(),
  })) ipcMain.handle(channel, async event => { trusted(event); return action(); });
  updateManager.subscribe(state => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('mupu:update-state', state); });
  codexAccount.subscribe(state => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('mupu:codex-state', state); });
  let updateServiceConnected = false;
  companyConnection.subscribe(state => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('mupu:company-state', state);
    if (state.checking) return;
    const connected = state.updates.status === 'connected';
    if (connected && !updateServiceConnected) {
      const updateState = updateManager.getState();
      if (updateState.supported && !['available', 'downloading', 'ready', 'checking'].includes(updateState.phase)) void updateManager.check();
    }
    updateServiceConnected = connected;
  });
  await configureSuno({
    dataRoot: path.join(app.getPath('userData'), 'suno-jobs'),
    supportedModes: ['text', 'infill'],
    runJob: async (job, update) => {
      if (job.mode === 'infill') {
        const browserEndpoint = await sunoBrowser.start();
        return runSunoJob(
          job,
          update,
          path.join(app.isPackaged ? process.resourcesPath : __dirname, 'suno-browser.py'),
          {
            browserEndpoint,
            userDataDir: app.getPath('userData'),
            onInteractionRequired: () => sunoBrowser.show(),
            onInteractionResolved: () => sunoBrowser.hide(),
          },
        );
      }
      return sunoSkill.runSunoSkillJob(job, update, {
        onAuthorization: openSunoAuthorization, onPurchase: url => shell.openExternal(url),
        onAuthorized: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('mupu:suno-authorization', { url: '' }); },
        encoderPath: path.join(webRoot, 'vendor/lame.min.js'),
        saveResult: async (url, destination) => {
          // Consume only the result link returned by the official task query.
          // This file download uses no Suno credentials or business API endpoint.
          // Generated results stream to disk without the 25 MiB reference cap.
          const output = await downloadGeneratedAudio(url, destination);
          return { path:output.path, filename:path.basename(output.path), sha256:output.sha256, size:output.size };
        },
      });
    },
    runYueJob: (job, update) => runYueJob(job, update, {
      workerPath: path.join(app.isPackaged ? process.resourcesPath : __dirname, 'yue-worker.py'),
      launcherPath: path.join(app.isPackaged ? process.resourcesPath : __dirname, 'yue-launch.ps1'),
      getCredentials: getCompanyCredentials,
    }),
    yueMetadata: { model: 'yue2_3b_bf16.safetensors', network: 'company-host', transport: 'authenticated-http' },
    runCompanyMusicJob: (job, update) => runCompanyMusicJob(job, update, { getCredentials: getCompanyCredentials }),
  });
  debug('Music manager ready');
  await configureSoundEffects({ dataRoot: path.join(app.getPath('userData'), 'sound-effects'),
    chooseFolder: async () => { const result = await dialog.showOpenDialog(mainWindow, { title: '选择音效素材目录', properties: ['openDirectory'] }); return result.canceled ? null : result.filePaths[0]; } });
  ({ server: localServer, origin: localOrigin } = await createPersistentLocalServer({ staticRoot: webRoot, handleApi, userDataDir: app.getPath('userData') }));
  debug(`local origin ${localOrigin}`);

  mainWindow = new BrowserWindow({
    title: '幕谱 · 影视配乐工作台',
    width: 1440,
    height: 900,
    minWidth: 1050,
    minHeight: 680,
    backgroundColor: '#171c19',
    icon: path.join(__dirname, '..', 'build', 'mupu.ico'),
    show: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (safeExternal(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${localOrigin}/`) || url === localOrigin) return;
    event.preventDefault();
    if (safeExternal(url)) void shell.openExternal(url);
  });
  mainWindow.webContents.on('did-fail-load', (_event, code, description) => {
    console.error('[mupu] page load failed', code, description);
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[mupu] renderer exited', details.reason);
  });
  await mainWindow.loadURL(localOrigin);
  debug('page loaded');
  companyConnection.start();
  codexAccount.start();
}

app.whenReady().then(async () => {
  debug('app ready');
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  session.defaultSession.on('will-download', (event, item) => {
    const suggested = path.basename(item.getFilename() || '幕谱导出');
    const savePath = dialog.showSaveDialogSync(mainWindow, {
      title: '保存幕谱文件',
      defaultPath: path.join(app.getPath('downloads'), suggested),
    });
    if (!savePath) { event.preventDefault(); return; }
    item.setSavePath(savePath);
  });
  try { await openWindow(); }
  catch (error) {
    debug(`startup failed ${error instanceof Error ? error.stack : error}`);
    console.error('[mupu] startup failed', error);
    dialog.showErrorBox('幕谱启动失败', error instanceof Error ? error.message : String(error));
    app.quit();
  }
});

app.on('window-all-closed', () => app.quit());
let quitAllowed = false;
let quitCleanup;
app.on('before-quit', event => {
  if (quitAllowed) return;
  event.preventDefault();
  if (quitCleanup) return;
  quitCleanup = Promise.resolve().then(async () => {
    codexAccount?.dispose(); companyConnection?.dispose(); localServer?.close(); updateManager?.dispose(); await sunoBrowser?.dispose();
  }).catch(() => debug('browser cleanup could not be fully confirmed')).finally(() => {
    quitAllowed = true; app.quit();
  });
});
}
