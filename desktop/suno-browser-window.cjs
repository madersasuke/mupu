'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { stopSunoRuntime } = require('./runtime-paths.cjs');
const SITE_URL = 'https://www.suno.cn/home/#/create?model=suno';

function runSunoBrowserMode({ app, BrowserWindow, processLike = process }) {
  const profileArg = processLike.argv.find(value => value.startsWith('--mupu-suno-profile='));
  const profile = profileArg?.slice('--mupu-suno-profile='.length);
  if (!profile || !path.isAbsolute(profile) || /^[\\/]{2}/.test(profile)) {
    app.exit(2); return;
  }
  app.setPath('userData', profile);
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
  app.commandLine.appendSwitch('remote-debugging-port', '0');
  for (const flag of ['disable-background-timer-throttling', 'disable-renderer-backgrounding', 'disable-backgrounding-occluded-windows']) {
    app.commandLine.appendSwitch(flag);
  }
  let visible = processLike.argv.includes('--mupu-suno-visible');
  const windows = new Set();
  const preferences = { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false };
  function showRequestedWindow(window) {
    if (!visible || window.isDestroyed()) return;
    window.show();
    // Windows can consume the first ShowWindow call with the child's STARTF_USESHOWWINDOW/SW_HIDE.
    if (!window.isVisible()) window.show();
  }
  const changeVisibility = (message) => {
    if (!message || message.type !== 'mupu:suno-visibility' || typeof message.visible !== 'boolean') return;
    visible = message.visible;
    for (const window of windows) {
      if (window.isDestroyed()) continue;
      window.setFocusable(visible);
      if (visible) showRequestedWindow(window);
      else window.hide();
    }
  };
  processLike.on('message', changeVisibility);
  const disconnected = () => app.quit();
  processLike.once('disconnect', disconnected);
  app.once('will-quit', () => {
    processLike.removeListener('message', changeVisibility);
    processLike.removeListener('disconnect', disconnected);
  });
  function trackWindow(window) {
    windows.add(window);
    // Electron-created popups may retain their default throttling despite the open-handler override.
    window.webContents.setBackgroundThrottling(false);
    window.once('closed', () => windows.delete(window));
    // CDP target activation must not expose or focus a background generation window.
    window.on('show', () => { if (!visible) window.hide(); });
    window.setFocusable(visible);
    if (visible) showRequestedWindow(window);
    else window.hide();
    window.webContents.setWindowOpenHandler(({ url }) => {
      try { return { action: new URL(url).protocol === 'https:' ? 'allow' : 'deny',
        overrideBrowserWindowOptions: { show: visible, focusable: visible, webPreferences: { ...preferences } } }; }
      catch { return { action: 'deny' }; }
    });
    window.webContents.on('did-create-window', trackWindow);
    window.webContents.on('will-navigate', (event, url) => {
      try { if (new URL(url).protocol !== 'https:') event.preventDefault(); } catch { event.preventDefault(); }
    });
  }
  const ready = app.whenReady().then(async () => {
    const window = new BrowserWindow({ title: '幕谱 · Suno 会员登录', width: 1280, height: 900,
      show: visible, focusable: visible, backgroundColor: '#171c19', webPreferences: { ...preferences } });
    trackWindow(window);
    await window.loadURL(SITE_URL).catch(() => {});
  });
  app.on('window-all-closed', () => app.quit());
  return ready;
}

function createSunoBrowser({ app, env = process.env, spawnChild = spawn, files = fs,
  fetchImpl = (...args) => fetch(...args), wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  stopRuntime = stopSunoRuntime }) {
  const profile = path.join(app.getPath('userData'), 'suno-browser-profile');
  let child;
  let starting;
  let endpoint;
  let visible = false;
  function sendVisibility() {
    if (!child?.connected || child.exitCode !== null) return;
    try { child.send({ type: 'mupu:suno-visibility', visible }, () => {}); } catch { /* The child may be closing. */ }
  }
  async function stopOwnedBrowser() {
    const owned = child;
    const ownedEndpoint = endpoint;
    child = undefined;
    endpoint = undefined;
    if (ownedEndpoint) await stopRuntime({
      env, resourcesPath: app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'build'),
      userDataDir: app.getPath('userData'), browserEndpoint: ownedEndpoint,
    }).catch(() => {});
    if (!owned || owned.exitCode !== null) return;
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 3000);
      owned.once('close', () => { clearTimeout(timer); resolve(); });
      owned.kill();
    });
  }
  const healthy = async () => {
    if (!endpoint || !child || child.exitCode !== null) return false;
    try {
      const response = await fetchImpl(`${endpoint}/json/list`, { signal: AbortSignal.timeout(1500) });
      if (!response.ok) return false;
      const targets = await response.json();
      return Array.isArray(targets) && targets.some(target => target.type === 'page' && /^https:\/\/www\.suno\.cn\//.test(target.url || ''));
    }
    catch { return false; }
  };
  async function start({ visible: showWindow = false } = {}) {
    visible = showWindow === true;
    sendVisibility();
    // Login can redirect the existing page away from Suno; showing it must not restart that session.
    if (visible && endpoint && child?.connected && child.exitCode === null) return endpoint;
    if (await healthy()) return endpoint;
    if (starting) return starting;
    starting = (async () => {
      await stopOwnedBrowser();
      await files.mkdir(profile, { recursive: true });
      const activeFile = path.join(profile, 'DevToolsActivePort');
      await files.rm(activeFile, { force: true });
      const args = [...(app.isPackaged ? [] : [app.getAppPath()]), '--mupu-suno-browser', `--mupu-suno-profile=${profile}`,
        ...(visible ? ['--mupu-suno-visible'] : [])];
      const childEnv = { ...env };
      for (const key of Object.keys(childEnv)) if (/KEY|TOKEN|SECRET|PASSWORD|^ELECTRON_RUN_AS_NODE$/i.test(key)) delete childEnv[key];
      child = spawnChild(app.getPath('exe'), args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: childEnv });
      sendVisibility();
      let spawnError;
      child.once('error', error => { spawnError = error; });
      for (let attempt = 0; attempt < 150; attempt++) {
        if (spawnError || child.exitCode !== null) throw new Error('内置 Suno 浏览器启动失败，请重新打开幕谱。');
        try {
          const port = Number((await files.readFile(activeFile, 'utf8')).split(/\r?\n/)[0]);
          if (Number.isInteger(port) && port > 0 && port <= 65535) {
            endpoint = `http://127.0.0.1:${port}`;
            if (await healthy()) return endpoint;
          }
        } catch { /* Chromium is still starting. */ }
        await wait(200);
      }
      await stopOwnedBrowser();
      throw new Error('内置 Suno 浏览器启动超时。请检查电脑是否限制程序运行。');
    })();
    try { return await starting; } finally { starting = undefined; }
  }
  return { start, show: () => start({ visible: true }), hide() { visible = false; sendVisibility(); },
    async dispose() { await starting?.catch(() => {}); await stopOwnedBrowser(); } };
}
module.exports = { runSunoBrowserMode, createSunoBrowser };
