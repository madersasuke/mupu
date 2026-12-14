'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createSunoBrowser, runSunoBrowserMode } = require('./suno-browser-window.cjs');

function childMode(visible = false, { ignoreFirstShow = false } = {}) {
  const windows = [], switches = [];
  const proc = new EventEmitter();
  proc.argv = [`--mupu-suno-profile=${path.resolve('qa-output/fake-suno-profile')}`, ...(visible ? ['--mupu-suno-visible'] : [])];
  const app = new EventEmitter();
  app.setPath = (name, value) => { app.profile = { name, value }; };
  app.commandLine = { appendSwitch: (...values) => switches.push(values) };
  app.whenReady = () => Promise.resolve();
  app.quit = () => { app.quitCount = (app.quitCount || 0) + 1; };
  app.exit = (code) => { app.exitCode = code; };
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.visible = options.show && !ignoreFirstShow; this.showCount = 0; this.hideCount = 0;
      this.ignoreNextShow = ignoreFirstShow;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = (handler) => { this.openHandler = handler; };
      this.webContents.setBackgroundThrottling = (value) => { this.backgroundThrottling = value; };
      windows.push(this);
    }
    setFocusable(value) { this.focusable = value; }
    show() { this.showCount++; if (this.ignoreNextShow) { this.ignoreNextShow = false; return; } this.visible = true; this.emit('show'); }
    hide() { this.hideCount++; this.visible = false; }
    isVisible() { return this.visible; }
    isDestroyed() { return false; }
    async loadURL(value) { this.url = value; }
  }
  return { windows, switches, proc, app, Window };
}

test('generation child starts hidden, cannot focus, keeps timers active, and retains HTTPS isolation', async () => {
  const f = childMode();
  await runSunoBrowserMode({ app: f.app, BrowserWindow: f.Window, processLike: f.proc });
  const window = f.windows[0];
  assert.equal(window.options.show, false);
  assert.equal(window.options.focusable, false);
  assert.equal(window.showCount, 0);
  assert.equal(window.options.webPreferences.backgroundThrottling, false);
  assert.equal(window.backgroundThrottling, false);
  assert.equal(window.options.webPreferences.nodeIntegration, false);
  assert.equal(window.options.webPreferences.contextIsolation, true);
  assert.equal(window.options.webPreferences.sandbox, true);
  assert.ok(f.switches.some(([flag]) => flag === 'disable-background-timer-throttling'));
  assert.ok(f.switches.some(([flag]) => flag === 'disable-renderer-backgrounding'));
  const popup = window.openHandler({ url: 'https://www.suno.cn/login' });
  assert.equal(popup.action, 'allow');
  assert.equal(popup.overrideBrowserWindowOptions.show, false);
  assert.equal(popup.overrideBrowserWindowOptions.focusable, false);
  assert.equal(popup.overrideBrowserWindowOptions.webPreferences.backgroundThrottling, false);
  assert.equal(window.openHandler({ url: 'file:///C:/private.txt' }).action, 'deny');
  let prevented = false;
  window.webContents.emit('will-navigate', { preventDefault() { prevented = true; } }, 'http://unsafe.example');
  assert.equal(prevented, true);
  // Model a CDP target activation requesting Show: the visibility guard immediately hides it.
  window.show();
  assert.equal(window.visible, false);
  assert.equal(window.focusable, false);
  f.proc.emit('message', { type: 'mupu:suno-visibility', visible: 'true' });
  assert.equal(window.visible, false);
});

test('explicit login displays existing main and popup windows; hide keeps the session', async () => {
  const f = childMode(true);
  await runSunoBrowserMode({ app: f.app, BrowserWindow: f.Window, processLike: f.proc });
  const window = f.windows[0];
  assert.equal(window.options.show, true);
  assert.equal(window.focusable, true);
  const popupOptions = window.openHandler({ url: 'https://www.suno.cn/login' }).overrideBrowserWindowOptions;
  const popup = new f.Window(popupOptions);
  window.webContents.emit('did-create-window', popup);
  assert.equal(popup.backgroundThrottling, false);
  f.proc.emit('message', { type: 'mupu:suno-visibility', visible: false });
  assert.equal(window.visible, false); assert.equal(popup.visible, false);
  assert.equal(window.focusable, false); assert.equal(popup.focusable, false);
  f.proc.emit('message', { type: 'mupu:suno-visibility', visible: true });
  assert.equal(window.visible, true); assert.equal(popup.visible, true);
  assert.equal(window.focusable, true); assert.equal(popup.focusable, true);
  assert.equal(f.app.quitCount, undefined);
  f.proc.emit('disconnect'); assert.equal(f.app.quitCount, 1);
  f.app.emit('will-quit'); assert.equal(f.proc.listenerCount('message'), 0);
});

for (const initiallyVisible of [false, true]) {
  test(`explicit login survives Windows ignoring its first show (${initiallyVisible ? 'initial login' : 'existing background window'})`, async () => {
    const f = childMode(initiallyVisible, { ignoreFirstShow: true });
    await runSunoBrowserMode({ app: f.app, BrowserWindow: f.Window, processLike: f.proc });
    const window = f.windows[0];
    if (!initiallyVisible) {
      assert.equal(window.showCount, 0);
      assert.equal(window.visible, false);
      f.proc.emit('message', { type: 'mupu:suno-visibility', visible: true });
    }
    assert.equal(window.showCount, 2);
    assert.equal(window.visible, true);
    f.proc.emit('message', { type: 'mupu:suno-visibility', visible: false });
    assert.equal(window.showCount, 2, 'hiding must not call show');
    assert.equal(window.visible, false);
  });
}

function parentMode() {
  const spawned = [], stopped = [], calls = [];
  const app = { isPackaged: true, getPath: (name) => path.resolve('qa-output/fake-suno-' + name), getAppPath: () => path.resolve('.') };
  const child = new EventEmitter();
  child.exitCode = null; child.connected = true; child.messages = [];
  child.send = (message, callback) => { child.messages.push(message); callback?.(); };
  child.kill = () => { child.exitCode = 0; child.connected = false; child.emit('close', 0); };
  const files = {
    mkdir: async (...args) => calls.push(['mkdir', ...args]),
    rm: async (...args) => calls.push(['rm', ...args]),
    readFile: async () => '9334\n/browser-fake',
  };
  const options = { app, files, env: { PATH: 'test path', SUNO_TOKEN: 'private fixture', MUPU_YUE_API_KEY: 'private fixture', ELECTRON_RUN_AS_NODE: '1' },
    spawnChild: (...args) => { spawned.push(args); return child; },
    fetchImpl: async () => ({ ok: true, json: async () => [{ type: 'page', url: 'https://www.suno.cn/home/#/create' }] }),
    stopRuntime: async (value) => stopped.push(value), wait: async () => {} };
  return { app, child, files, options, spawned, stopped, calls };
}

test('parent starts generation hidden and manual show reuses its profile and IPC process', async () => {
  const f = parentMode(), browser = createSunoBrowser(f.options);
  assert.equal(await browser.start(), 'http://127.0.0.1:9334');
  assert.equal(f.spawned.length, 1);
  assert.equal(f.spawned[0][1].includes('--mupu-suno-visible'), false);
  assert.deepEqual(f.spawned[0][2].stdio, ['ignore', 'ignore', 'ignore', 'ipc']);
  assert.equal(f.spawned[0][2].windowsHide, true);
  assert.deepEqual(f.spawned[0][2].env, { PATH: 'test path' });
  assert.equal(f.child.messages.at(-1).visible, false);
  assert.ok(f.spawned[0][1].includes('--mupu-suno-profile=' + path.join(f.app.getPath('userData'), 'suno-browser-profile')));
  assert.equal(await browser.show(), 'http://127.0.0.1:9334');
  assert.equal(f.child.messages.at(-1).visible, true);
  assert.equal(f.spawned.length, 1);
  browser.hide(); assert.equal(f.child.messages.at(-1).visible, false);
  assert.equal(f.child.exitCode, null);
  await browser.dispose();
  assert.equal(f.stopped.length, 1); assert.equal(f.child.exitCode, 0);
});

test('manual login starts visible; a later generation explicitly hides the same window', async () => {
  const f = parentMode(), browser = createSunoBrowser(f.options);
  await browser.show();
  assert.equal(f.spawned[0][1].includes('--mupu-suno-visible'), true);
  await browser.start();
  assert.equal(f.child.messages.at(-1).visible, false);
  assert.equal(f.spawned.length, 1);
  await browser.dispose();
});

test('manual show preserves an existing login redirect instead of restarting its session', async () => {
  const f = parentMode();
  let redirect = false;
  f.options.fetchImpl = async () => ({ ok: true, json: async () => [{ type: 'page', url: redirect ? 'https://login.example.test/' : 'https://www.suno.cn/home/' }] });
  const browser = createSunoBrowser(f.options);
  await browser.start();
  redirect = true;
  assert.equal(await browser.show(), 'http://127.0.0.1:9334');
  assert.equal(f.spawned.length, 1);
  assert.equal(f.child.messages.at(-1).visible, true);
  await browser.dispose();
});

test('hide never creates a browser and concurrent login upgrades pending startup visibility', async () => {
  const f = parentMode();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  f.files.mkdir = async () => gate;
  const browser = createSunoBrowser(f.options);
  browser.hide(); assert.equal(f.spawned.length, 0);
  const generation = browser.start();
  const login = browser.show();
  release();
  assert.deepEqual(await Promise.all([generation, login]), ['http://127.0.0.1:9334', 'http://127.0.0.1:9334']);
  assert.equal(f.spawned.length, 1);
  assert.equal(f.spawned[0][1].includes('--mupu-suno-visible'), true);
  assert.equal(f.child.messages.at(-1).visible, true);
  await browser.dispose();
});
