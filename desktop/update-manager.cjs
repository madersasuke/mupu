'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isIP } = require('node:net');

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const MAX_PACKAGE_SIZE = 10 * 1024 * 1024 * 1024;

function isPrivateHost(host) {
  if (host === 'localhost' || host === '[::1]') return true;
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function normalizeFeedUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || value !== value.trim() || /[%\\\r\n\t]/.test(value)) {
    throw new Error('更新地址应为完整的 HTTP 或 HTTPS 网址。');
  }
  let url;
  try { url = new URL(value); } catch { throw new Error('更新地址格式不正确。'); }
  if (url.username || url.password || url.search || url.hash || /[%\\]/.test(url.pathname)) {
    throw new Error('更新地址不能包含账号、密码、参数或转义路径。');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isPrivateHost(url.hostname))) {
    throw new Error('公网更新地址必须使用 HTTPS；HTTP 仅允许公司私网和本机地址。');
  }
  if (/\.(?:ya?ml|json|exe)$/i.test(url.pathname)) throw new Error('请填写更新目录网址，不能直接指向文件。');
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/`;
  return url.href;
}

function stableVersion(value) {
  if (typeof value !== 'string' || !VERSION.test(value) || value.split('.').some((n) => !Number.isSafeInteger(Number(n)))) {
    throw new Error('更新清单版本号无效。');
  }
  return value;
}

function isNewerVersion(candidate, current) {
  const left = stableVersion(candidate).split('.').map(Number);
  const right = stableVersion(current).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) { if (left[i] !== right[i]) return left[i] > right[i]; }
  return false;
}

function validSha512(value) {
  return typeof value === 'string' && /^[A-Za-z\d+/]{86}==$/.test(value)
    && Buffer.from(value, 'base64').length === 64 && Buffer.from(value, 'base64').toString('base64') === value;
}

// Keep the update payload on the configured origin and within its directory.
// electron-updater separately verifies this SHA512 against the downloaded bytes.
function validateUpdateInfo(info, feedUrl, currentVersion, { requireNewer = true } = {}) {
  if (!info || typeof info !== 'object' || Array.isArray(info)) throw new Error('更新清单无效。');
  const version = stableVersion(info.version);
  if (requireNewer && !isNewerVersion(version, currentVersion)) throw new Error('更新版本必须高于当前版本。');
  if (info.packages || !Array.isArray(info.files) || info.files.length !== 1) {
    throw new Error('更新清单必须包含一个完整的 Windows 安装包。');
  }
  const file = info.files[0];
  if (!file || typeof file !== 'object' || !validSha512(file.sha512)
    || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > MAX_PACKAGE_SIZE) {
    throw new Error('更新安装包缺少有效的 SHA512 校验和或文件大小。');
  }
  const expectedName = `Mupu-Setup-${version}-x64.exe`;
  function verifyUrl(value) {
    if (typeof value !== 'string' || value.length > 2048 || /[%\\\s]/.test(value)) throw new Error('更新安装包路径无效。');
    const expectedUrl = new URL(expectedName, feedUrl).href;
    if (new URL(value, feedUrl).href !== expectedUrl) throw new Error('更新安装包必须位于更新目录并使用幕谱标准文件名。');
  }
  verifyUrl(file.url);
  if (info.path !== undefined) verifyUrl(info.path);
  if (info.sha512 !== undefined && info.sha512 !== file.sha512) throw new Error('更新清单校验和不一致。');
  return { version, sha512: file.sha512, size: file.size, filename: expectedName };
}

function readJson(filename) {
  if (!fs.existsSync(filename)) return undefined;
  const stat = fs.statSync(filename);
  if (!stat.isFile() || stat.size > 8192) throw new Error('更新配置文件无效。');
  return JSON.parse(fs.readFileSync(filename, 'utf8'));
}

function writeJson(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
    fs.renameSync(temporary, filename);
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}

function publicError(error) {
  const code = String(error?.code || '');
  if (/SHA512|CHECKSUM|SIGNATURE|AUTHENTICODE/.test(code)) return '更新包校验失败，请联系发布者重新发布；当前版本可继续使用。';
  if (/ENOTFOUND|ECONN|ETIMEDOUT|ERR_HTTP|ERR_UPDATER_CHANNEL_FILE_NOT_FOUND/.test(code)) {
    return '暂时无法连接更新服务，请检查公司网络或稍后重试。';
  }
  // Do not expose server responses, local paths, request headers, or URLs to the renderer.
  return '更新失败，请稍后重试或联系发布者；当前版本可继续使用。';
}

function createUpdateManager({ app, resourcesPath = process.resourcesPath, env = process.env,
  platform = process.platform, updaterFactory, beforeInstall = async () => {} } = {}) {
  if (!app || typeof app.getVersion !== 'function' || typeof app.getPath !== 'function') throw new Error('缺少 Electron app。');
  const version = app.getVersion();
  stableVersion(version);
  const settingsPath = path.join(app.getPath('userData'), 'update-settings.json');
  const resourceSettingsPath = path.join(resourcesPath || __dirname, 'update-config.json');
  const supported = app.isPackaged && platform === 'win32' && !env.PORTABLE_EXECUTABLE_DIR && !env.PORTABLE_EXECUTABLE_FILE;
  const reason = !app.isPackaged ? '开发模式不执行安装更新。'
    : platform !== 'win32' ? '当前仅支持 Windows 安装版更新。'
      : !supported ? '免安装版不能覆盖更新，请安装幕谱安装版后使用检查更新。' : undefined;
  let feedUrl;
  let configError = false;
  try {
    const saved = readJson(settingsPath);
    const embedded = readJson(resourceSettingsPath);
    const value = env.MUPU_UPDATE_URL || saved?.feedUrl || embedded?.feedUrl;
    if (value) feedUrl = normalizeFeedUrl(value);
  } catch { configError = true; }

  let state = { phase: !supported ? 'unsupported' : configError ? 'error' : feedUrl ? 'idle' : 'unconfigured',
    version, configured: Boolean(feedUrl), supported, ...(reason ? { reason, message: reason } : {}),
    ...(feedUrl ? { feedUrl } : {}),
    ...(configError ? { message: '更新地址配置无效，请联系发布者修复。' } : {}) };
  const subscribers = new Set();
  let updater;
  let active;
  let verifiedInfo;
  let disposed = false;
  const updaterListeners = [];

  function snapshot() { return { ...state }; }
  function setState(patch) {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of subscribers) { try { listener(snapshot()); } catch { /* A UI subscriber cannot break updating. */ } }
  }
  function cleanupUpdater() {
    if (updater) for (const [event, fn] of updaterListeners.splice(0)) updater.removeListener(event, fn);
    updater = undefined;
    verifiedInfo = undefined;
  }
  function listen(event, fn) { updater.on(event, fn); updaterListeners.push([event, fn]); }
  function getUpdater() {
    if (updater) return updater;
    const options = { provider: 'generic', url: feedUrl, channel: 'latest', useMultipleRangeRequest: false };
    updater = updaterFactory ? updaterFactory(options) : new (require('electron-updater').NsisUpdater)(options);
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.autoRunAppAfterInstall = true;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.disableWebInstaller = true;
    // Reuse the updater's cached installer, downloading only changed blocks.
    // Its differential path verifies the complete SHA512 and falls back to a
    // full download when the cache, blockmaps, or HTTP Range are unavailable.
    updater.disableDifferentialDownload = false;
    updater.logger = null;

    // Builds without a publish destination legitimately have no app-update.yml.
    // Supply only the cache name, never a fictitious provider address or signing identity.
    const bakedConfig = path.join(resourcesPath || __dirname, 'app-update.yml');
    if (!fs.existsSync(bakedConfig)) {
      const runtimeConfig = path.join(app.getPath('userData'), 'updater', 'runtime.yml');
      fs.mkdirSync(path.dirname(runtimeConfig), { recursive: true });
      fs.writeFileSync(runtimeConfig, 'updaterCacheDirName: mupu-score-desktop-updater\n');
      updater.updateConfigPath = runtimeConfig;
      // Setting updateConfigPath resets the provider in electron-updater v6.
      updater.setFeedURL(options);
    }
    listen('checking-for-update', () => setState({ phase: 'checking', message: '正在检查更新…', progress: undefined }));
    listen('update-available', (info) => {
      try {
        verifiedInfo = validateUpdateInfo(info, feedUrl, version);
        setState({ phase: 'available', availableVersion: verifiedInfo.version, progress: undefined, message: '发现新版本。' });
      } catch (error) {
        verifiedInfo = undefined;
        setState({ phase: 'error', availableVersion: undefined, progress: undefined, message: error.message });
      }
    });
    listen('update-not-available', () => { verifiedInfo = undefined; setState({ phase: 'up-to-date', availableVersion: undefined, message: '当前已是最新版本。' }); });
    listen('download-progress', (progress) => {
      if (state.phase !== 'downloading') return;
      const percent = Number(progress?.percent);
      if (Number.isFinite(percent)) setState({ progress: Math.max(0, Math.min(100, percent)) });
    });
    listen('update-downloaded', (info) => {
      try {
        const actual = validateUpdateInfo(info, feedUrl, version);
        if (state.phase !== 'downloading' || !verifiedInfo || actual.sha512 !== verifiedInfo.sha512 || actual.version !== verifiedInfo.version) {
          throw new Error('下载结果与已检查的更新不一致。');
        }
        setState({ phase: 'ready', progress: 100, message: '更新已下载并通过校验，可以安装并重启。' });
      } catch (error) { setState({ phase: 'error', progress: undefined, message: error.message }); }
    });
    listen('error', (error) => setState({ phase: 'error', progress: undefined, message: publicError(error) }));
    return updater;
  }
  function canOperate() { return !disposed && supported && Boolean(feedUrl); }
  function run(operation) {
    if (active) return active;
    active = Promise.resolve().then(operation).catch((error) => {
      setState({ phase: 'error', progress: undefined, message: publicError(error) });
      return snapshot();
    }).finally(() => { active = undefined; });
    return active;
  }
  return {
    getState: snapshot,
    subscribe(listener) { subscribers.add(listener); return () => subscribers.delete(listener); },
    configure({ feedUrl: value } = {}) {
      if (active || state.phase === 'downloading' || state.phase === 'ready') throw new Error('请完成当前更新后再修改更新地址。');
      const next = value ? normalizeFeedUrl(value) : undefined;
      writeJson(settingsPath, { version: 1, ...(next ? { feedUrl: next } : {}) });
      cleanupUpdater();
      feedUrl = next;
      setState({ phase: !supported ? 'unsupported' : next ? 'idle' : 'unconfigured', configured: Boolean(next), feedUrl: next,
        availableVersion: undefined, progress: undefined, message: reason || (next ? '更新地址已保存。' : '尚未配置更新服务。') });
      return snapshot();
    },
    check() {
      if (!canOperate() || state.phase === 'ready') return Promise.resolve(snapshot());
      return run(async () => {
        verifiedInfo = undefined;
        setState({ phase: 'checking', availableVersion: undefined, progress: undefined, message: '正在检查更新…' });
        await getUpdater().checkForUpdates();
        return snapshot();
      });
    },
    download() {
      if (!canOperate() || state.phase !== 'available' || !verifiedInfo) return Promise.resolve(snapshot());
      return run(async () => {
        setState({ phase: 'downloading', progress: 0, message: '正在下载更新…' });
        await getUpdater().downloadUpdate();
        return snapshot();
      });
    },
    install() {
      if (!canOperate() || state.phase !== 'ready' || !verifiedInfo) return Promise.resolve(snapshot());
      return run(async () => {
        try { await beforeInstall(); }
        catch (error) {
          if (error?.code !== 'MUPU_MUSIC_BUSY') throw error;
          setState({ phase: 'ready', message: '音乐正在生成，请完成后再重启安装。' });
          return snapshot();
        }
        // Only the updater's verified cached NSIS payload can be installed.
        // It preserves app.getPath('userData'); no uninstall/delete operation is performed here.
        // Silent NSIS upgrade, then reopen the app. First-time manual setup
        // keeps its installation-directory wizard independently of this flag.
        updater.quitAndInstall(true, true);
        return snapshot();
      });
    },
    dispose() { disposed = true; cleanupUpdater(); subscribers.clear(); },
  };
}

module.exports = { createUpdateManager, normalizeFeedUrl, validateUpdateInfo, validSha512, isNewerVersion };
