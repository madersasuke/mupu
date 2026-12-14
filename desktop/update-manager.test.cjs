'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { createUpdateManager, normalizeFeedUrl, validateUpdateInfo } = require('./update-manager.cjs');

const sha512 = createHash('sha512').update('verified-installer').digest('base64');
function update(overrides = {}) {
  return { version: '1.7.1', files: [{ url: 'Mupu-Setup-1.7.1-x64.exe', sha512, size: 1024 }], ...overrides };
}
class FakeUpdater extends EventEmitter {
  checks = 0; downloads = 0; installs = [];
  info = update();
  setFeedURL(value) { this.feedOptions = value; }
  async checkForUpdates() { this.checks += 1; this.emit('checking-for-update'); this.emit('update-available', this.info); }
  async downloadUpdate() { this.downloads += 1; this.emit('download-progress', { percent: 44.5 }); this.emit('update-downloaded', this.info); return ['not-exposed.exe']; }
  quitAndInstall(...args) { this.installs.push(args); }
}
function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mupu-updater-'));
  const resource = path.join(dir, 'resources'); fs.mkdirSync(resource);
  const userData = path.join(dir, 'userdata'); fs.mkdirSync(userData);
  const marker = path.join(userData, 'project.json'); fs.writeFileSync(marker, 'keep my music');
  const app = { isPackaged: true, getVersion: () => '1.7.0', getPath: (name) => { assert.equal(name, 'userData'); return userData; } };
  const fake = new FakeUpdater();
  const configs = [];
  const manager = createUpdateManager({ app, resourcesPath: resource, platform: 'win32', env: {},
    updaterFactory: (config) => { configs.push(config); return fake; }, ...options, app: { ...app, ...options.app } });
  t.after(() => { manager.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { manager, fake, configs, userData, resource, marker, app };
}

test('feed URLs permit HTTPS and literal private HTTP only, without secrets or paths', () => {
  assert.equal(normalizeFeedUrl('http://127.0.0.1:8190/mupu'), 'http://127.0.0.1:8190/mupu/');
  assert.equal(normalizeFeedUrl('https://updates.example.org/mupu/'), 'https://updates.example.org/mupu/');
  for (const input of ['file:///C:/update', '\\\\host\\share', 'http://example.org/mupu', 'https://user:pass@example.org/mupu',
    'https://example.org/mupu?token=secret', 'https://example.org/latest.yml', 'http://172.32.0.1/mupu', 'https://example.org/%2e%2e/mupu',
    ' https://example.org/mupu', 'ftp://127.0.0.1/mupu']) {
    assert.throws(() => normalizeFeedUrl(input), Error, input);
  }
});

test('manifest validation blocks external URLs, arbitrary installers, missing digest and downgrades', () => {
  const feed = 'https://example.org/updates/';
  assert.equal(validateUpdateInfo(update(), feed, '1.7.0').version, '1.7.1');
  for (const info of [update({ files: [{ url: 'https://other.example/Mupu-Setup-1.7.1-x64.exe', sha512, size: 1024 }] }),
    update({ files: [{ url: 'file:///C:/evil.exe', sha512, size: 1024 }] }),
    update({ files: [{ url: '../Mupu-Setup-1.7.1-x64.exe', sha512, size: 1024 }] }),
    update({ files: [{ url: 'evil.exe', sha512, size: 1024 }] }),
    update({ files: [{ url: 'Mupu-Setup-1.7.1-x64.exe', size: 1024 }] }),
    update({ files: [{ url: 'Mupu-Setup-1.7.1-x64.exe', sha512: 'a'.repeat(128), size: 1024 }] }),
    update({ sha512: createHash('sha512').update('other').digest('base64') }),
    update({ version: '1.6.9' }), update({ packages: { x64: { path: 'web.7z' } } }), update({ files: [] })]) {
    assert.throws(() => validateUpdateInfo(info, feed, '1.7.0'));
  }
});

test('no configured service never loads or pretends to check an updater', async (t) => {
  const { manager, configs } = setup(t);
  assert.equal(manager.getState().phase, 'unconfigured');
  assert.equal(manager.getState().configured, false);
  await manager.check(); await manager.download(); await manager.install();
  assert.equal(configs.length, 0);
});

test('manual flow verifies manifest, reports progress and installs only verified cached payload', async (t) => {
  const { manager, fake, configs, marker } = setup(t);
  const phases = []; const progress = [];
  manager.subscribe((state) => { phases.push(state.phase); if (state.progress) progress.push(state.progress); });
  manager.configure({ feedUrl: 'http://127.0.0.1:8190/mupu' });
  await manager.install(); assert.equal(fake.installs.length, 0);
  assert.equal((await manager.check()).phase, 'available');
  assert.equal(fake.autoDownload, false); assert.equal(fake.autoInstallOnAppQuit, false);
  assert.equal(fake.allowDowngrade, false); assert.equal(fake.disableWebInstaller, true);
  assert.equal(fake.disableDifferentialDownload, false);
  assert.equal(configs[0].useMultipleRangeRequest, false);
  assert.equal(configs[0].url, 'http://127.0.0.1:8190/mupu/');
  assert.equal((await manager.download()).phase, 'ready');
  assert.ok(progress.includes(44.5)); assert.ok(progress.includes(100));
  assert.throws(() => manager.configure({ feedUrl: 'https://other.example/' }), /当前更新/);
  await manager.install(); assert.deepEqual(fake.installs, [[true, true]]);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'keep my music');
  assert.ok(phases.includes('checking') && phases.includes('downloading'));
});

test('malicious manifest cannot start any download or installation', async (t) => {
  const { manager, fake } = setup(t);
  manager.configure({ feedUrl: 'https://example.org/updates/' });
  fake.info = update({ files: [{ url: 'https://attacker.example/payload.exe', sha512, size: 1024 }] });
  assert.equal((await manager.check()).phase, 'error');
  await manager.download(); await manager.install();
  assert.equal(fake.downloads, 0); assert.equal(fake.installs.length, 0);
});

test('corrupt downloaded bytes reported by updater prevent installation and hide raw server data', async (t) => {
  const { manager, fake } = setup(t);
  manager.configure({ feedUrl: 'https://example.org/updates/' });
  await manager.check();
  fake.downloadUpdate = async () => { const error = new Error('secret request header C:/private'); error.code = 'ERR_UPDATER_INVALID_SIGNATURE'; fake.emit('error', error); throw error; };
  const state = await manager.download(); assert.equal(state.phase, 'error'); assert.match(state.message, /校验失败/);
  assert.doesNotMatch(state.message, /secret|private/);
  await manager.install(); assert.equal(fake.installs.length, 0);
});

test('concurrent checks share one request and portable/development never update', async (t) => {
  const { manager, fake } = setup(t);
  manager.configure({ feedUrl: 'http://localhost:8190/mupu/' });
  await Promise.all([manager.check(), manager.check()]); assert.equal(fake.checks, 1);
  for (const options of [{ env: { PORTABLE_EXECUTABLE_DIR: 'C:/portable' } }, { platform: 'linux' },
    { app: { isPackaged: false } }]) {
    const fixture = setup(t, options);
    fixture.manager.configure({ feedUrl: 'http://127.0.0.1:8190/mupu/' });
    assert.equal((await fixture.manager.check()).phase, 'unsupported');
    assert.equal(fixture.configs.length, 0);
  }
});

test('feed settings persist independently from projects and an embedded address is optional', async (t) => {
  const { manager, userData, app, resource } = setup(t);
  manager.configure({ feedUrl: 'https://example.org/updates' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, 'update-settings.json'))), { version: 1, feedUrl: 'https://example.org/updates/' });
  const another = createUpdateManager({ app, resourcesPath: resource, env: {}, platform: 'win32' });
  t.after(() => another.dispose());
  assert.equal(another.getState().feedUrl, 'https://example.org/updates/');
  assert.equal(another.getState().phase, 'idle');
});

test('an active music job keeps the verified update ready and installs only after the job completes', async (t) => {
  let busy = true;
  const { manager, fake } = setup(t, { beforeInstall: async () => {
    if (busy) throw Object.assign(new Error('private job detail'), { code: 'MUPU_MUSIC_BUSY' });
  } });
  manager.configure({ feedUrl: 'http://127.0.0.1:8190/updates/' });
  await manager.check(); await manager.download();
  const state = await manager.install();
  assert.equal(state.phase, 'ready'); assert.equal(state.message, '音乐正在生成，请完成后再重启安装。');
  assert.equal(fake.installs.length, 0);
  busy = false;
  assert.equal((await manager.install()).phase, 'ready');
  assert.deepEqual(fake.installs, [[true, true]]);
});

test('the installed updater implementation translates silent relaunch into /S and --force-run', () => {
  const { NsisUpdater } = require('electron-updater');
  const calls=[];
  const probe={installerPath:'C:\\verified-cache\\Mupu-Setup-test-x64.exe',
    downloadedUpdateHelper:{packageFile:null},
    spawnLog(file,args){calls.push({file,args});return Promise.resolve();},
    dispatchError(){assert.fail('A valid verified update command should not dispatch an error');}};
  assert.equal(NsisUpdater.prototype.doInstall.call(probe,{isSilent:true,isForceRunAfter:true}),true);
  assert.deepEqual(calls,[{file:probe.installerPath,args:['--updated','/S','--force-run']}]);
});
