'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn: defaultSpawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');

const OUTPUT_LIMIT = 64 * 1024;
// The pinned CLI encrypts the full credential on disk and keeps only its key in
// Windows Credential Manager. Explicitly enable it for both login and analysis.
const CODEX_AUTH_ARGS = Object.freeze([
  '-c', 'cli_auth_credentials_store="keyring"',
  '-c', 'forced_login_method="chatgpt"',
  '-c', 'features.secret_auth_storage=true',
]);
const normalizePath = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);

function createCodexEnvironment({ codexHome, env: source = process.env } = {}) {
  if (typeof codexHome !== 'string' || !path.isAbsolute(codexHome) || /^[\\/]{2}/.test(codexHome)
    || normalizePath(codexHome) === normalizePath(path.join(os.homedir(), '.codex'))) {
    throw new TypeError('幕谱个人账号必须使用独立的应用数据目录。');
  }
  const env = { ...source };
  for (const name of Object.keys(env)) {
    if (/^(?:OPENAI|AZURE_OPENAI|CODEX|ANTHROPIC|CLAUDE|GEMINI|GOOGLE_AI|OPENROUTER|OLLAMA|LITELLM|MISTRAL|DEEPSEEK|QWEN|GROQ|TOGETHER|FIREWORKS|COHERE|HF_TOKEN)(?:_|$)/i.test(name)
      || /(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD)/i.test(name)
      || /^MUPU_.*(?:PROVIDER|MODEL|ENDPOINT|BASE_URL)/i.test(name)
      || /^(?:ELECTRON_RUN_AS_NODE|RUST_LOG|RUST_BACKTRACE|BROWSER)$/i.test(name)) delete env[name];
  }
  env.CODEX_HOME = codexHome;
  return env;
}

function cleanOutput(value) {
  return value.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
}

function authorizationUrl(output) {
  const text = cleanOutput(output);
  // Wait for a complete line so a URL split between output chunks cannot be
  // mistaken for a finished URL with a truncated OAuth query.
  const complete = text.slice(0, Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1);
  for (const match of complete.matchAll(/https:\/\/[^\s<>"'`]+/g)) {
    if (match[0].length > 16_384) continue;
    let url;
    try { url = new URL(match[0]); } catch { continue; }
    if (url.protocol !== 'https:' || url.hostname !== 'auth.openai.com' || url.port || url.username || url.password
      || url.pathname !== '/oauth/authorize' || url.hash) continue;
    const required = ['response_type', 'client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method'];
    if (required.some(name => url.searchParams.getAll(name).length !== 1 || !url.searchParams.get(name))) continue;
    if (url.searchParams.get('response_type') !== 'code' || url.searchParams.get('code_challenge_method') !== 'S256') continue;
    let redirect;
    try { redirect = new URL(url.searchParams.get('redirect_uri')); } catch { continue; }
    if (redirect.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname)
      || redirect.username || redirect.password || redirect.pathname !== '/auth/callback' || redirect.search || redirect.hash) continue;
    return url.href;
  }
  return undefined;
}

function publicState(status, message, canReopenLogin = false) {
  return { status, message, needsLogin: ['signed-out', 'error', 'unavailable'].includes(status), canReopenLogin };
}

function credentialPersistenceFailed(result) {
  return result.kind === 'exited' && result.code !== 0
    && /(?:\bpersist_failed\b|failed to (?:write|save|persist) (?:OAuth tokens|credentials?)|error saving credentials|password encoded as UTF-16|platform limit of 2560)/i.test(result.output);
}

function createCodexAccount(options = {}) {
  const { cliPath, codexHome, openExternal } = options;
  if (typeof cliPath !== 'string' || !path.isAbsolute(cliPath) || /^[\\/]{2}/.test(cliPath)
    || typeof codexHome !== 'string' || !path.isAbsolute(codexHome) || /^[\\/]{2}/.test(codexHome)
    || typeof openExternal !== 'function') throw new TypeError('幕谱个人账号组件配置无效。');
  const inherited = options.env || process.env;
  const prohibitedHomes = [path.join(os.homedir(), '.codex'), inherited.CODEX_HOME,
    inherited.USERPROFILE && path.join(inherited.USERPROFILE, '.codex')].filter(Boolean);
  if (prohibitedHomes.some(value => path.isAbsolute(value) && normalizePath(value) === normalizePath(codexHome))) {
    throw new TypeError('幕谱个人账号必须使用独立的应用数据目录。');
  }
  const spawn = options.spawn || defaultSpawn;
  const statusTimeoutMs = options.statusTimeoutMs ?? 15_000;
  const loginTimeoutMs = options.loginTimeoutMs ?? 300_000;
  if (typeof spawn !== 'function' || !Number.isFinite(statusTimeoutMs) || statusTimeoutMs < 1 || statusTimeoutMs > 60_000
    || !Number.isFinite(loginTimeoutMs) || loginTimeoutMs < 1 || loginTimeoutMs > 300_000) throw new TypeError('幕谱个人账号检查参数无效。');
  const env = createCodexEnvironment({ env: inherited, codexHome });
  const listeners = new Set();
  const active = new Set();
  let state = publicState('checking', '正在检查个人 ChatGPT 账号。');
  let disposed = false;
  let started = false;
  let statusPromise;
  let loginPromise;
  let loginCancel;
  let generation = 0;
  let capturedUrl;

  const getState = () => ({ ...state });
  function publish(next) {
    if (disposed) return;
    state = next;
    for (const listener of listeners) { try { listener(getState()); } catch { /* A renderer cannot interrupt account cleanup. */ } }
  }

  async function prepare() {
    // Never import the operator's auth.json or user config. The CLI's keyring
    // namespace is derived from this dedicated CODEX_HOME directory.
    const cli = await fs.lstat(cliPath);
    if (!cli.isFile() || cli.isSymbolicLink()) throw new Error('unavailable');
    await fs.mkdir(codexHome, { recursive: true, mode: 0o700 });
    for (let current = path.resolve(codexHome); current !== path.dirname(current); current = path.dirname(current)) {
      const info = await fs.lstat(current);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('unavailable');
    }
    if (normalizePath(await fs.realpath(codexHome)) !== normalizePath(codexHome)) throw new Error('unavailable');
    for (const name of ['auth.json', 'config.toml']) {
      try {
        const info = await fs.lstat(path.join(codexHome, name));
        // This integration always uses the keyring. A plaintext auth file is
        // unexpected and must not silently import another CLI account.
        if (name === 'auth.json' || info.isSymbolicLink() || !info.isFile()) throw new Error('unavailable');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }

  function runCli(command, timeoutMs, onOutput) {
    return new Promise(resolve => {
      if (disposed) { resolve({ kind: 'cancelled' }); return; }
      let child;
      let finished = false;
      let timer;
      let output = '';
      let outputBytes = 0;
      const decoders = new Map();
      const stop = () => { try { child?.kill(); } catch { /* Only this invocation's child is ever addressed. */ } };
      const finish = result => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        active.delete(cancel);
        if (loginCancel === cancel) loginCancel = undefined;
        for (const [stream, data] of decoders) stream.removeListener?.('data', data.handler);
        resolve(result);
      };
      const cancel = () => { stop(); finish({ kind: 'cancelled' }); };
      try {
        child = spawn(cliPath, [...CODEX_AUTH_ARGS, 'login', ...command], {
          cwd: codexHome, env: { ...env }, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch { finish({ kind: 'unavailable' }); return; }
      active.add(cancel);
      if (command.length === 0) loginCancel = cancel;
      for (const stream of [child.stdout, child.stderr]) {
        if (!stream?.on) continue;
        const decoder = new StringDecoder('utf8');
        const handler = chunk => {
          if (finished) return;
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          outputBytes += buffer.length;
          if (outputBytes > OUTPUT_LIMIT) { stop(); finish({ kind: 'output-limit' }); return; }
          output += decoder.write(buffer);
          onOutput?.(output);
        };
        decoders.set(stream, { decoder, handler });
        stream.on('data', handler);
      }
      child.on('error', () => finish({ kind: 'unavailable' }));
      child.once('close', code => {
        if (finished) return;
        for (const { decoder } of decoders.values()) output += decoder.end();
        finish({ kind: 'exited', code, output: cleanOutput(output) });
      });
      timer = setTimeout(() => { stop(); finish({ kind: 'timeout' }); }, timeoutMs);
    });
  }

  function statusFromResult(result) {
    if (result.kind === 'unavailable') return publicState('unavailable', '幕谱内置的 Codex 组件不可用，请检查更新或重新安装完整版本。');
    if (result.kind === 'timeout') return publicState('error', '个人账号检查超时，请稍后重试。');
    if (result.kind === 'cancelled') return publicState('signed-out', '请使用自己的 ChatGPT 账号登录。');
    if (result.kind === 'output-limit') return publicState('error', '个人账号检查返回的数据异常，请重试或联系维护者。');
    if (credentialPersistenceFailed(result)) return publicState('error', '登录凭据未能保存在本机。请检查更新后重新登录。');
    if (result.code === 0 && /^Logged in using ChatGPT\s*$/m.test(result.output)) {
      return publicState('signed-in', '已使用个人 ChatGPT 账号登录。');
    }
    if (/logged in using.*api.?key/i.test(result.output)) {
      return publicState('signed-out', '当前未登录个人 ChatGPT 账号，请使用自己的账号授权。');
    }
    if (/^Not logged in\s*$/m.test(result.output)) return publicState('signed-out', '首次使用请登录自己的 ChatGPT 账号。');
    return publicState('error', '无法确认个人 ChatGPT 登录状态，请重试；若 Windows 凭据库不可用，请联系维护者。');
  }

  async function verifyStatus() {
    try { await prepare(); }
    catch { return publicState('unavailable', '幕谱个人账号组件或独立数据目录不可用，请检查更新或重新安装完整版本。'); }
    return statusFromResult(await runCli(['status'], statusTimeoutMs));
  }

  function check() {
    if (disposed) return Promise.resolve(getState());
    if (loginPromise) return Promise.resolve(getState());
    if (statusPromise) return statusPromise;
    statusPromise = Promise.resolve().then(async () => {
      publish(publicState('checking', '正在检查个人 ChatGPT 账号。'));
      const next = await verifyStatus();
      if (!loginPromise) publish(next);
      return getState();
    }).finally(() => { statusPromise = undefined; });
    return statusPromise;
  }

  function login() {
    if (disposed || state.status === 'signed-in') return Promise.resolve(getState());
    if (loginPromise) return loginPromise;
    const priorStatus = statusPromise;
    const current = ++generation;
    capturedUrl = undefined;
    loginPromise = Promise.resolve().then(async () => {
      if (priorStatus) await priorStatus;
      if (disposed || current !== generation) return getState();
      publish(publicState('signing-in', '请在浏览器中登录并授权自己的 ChatGPT 账号。'));
      try { await prepare(); }
      catch { publish(publicState('unavailable', '幕谱个人账号组件或独立数据目录不可用，请检查更新或重新安装完整版本。')); return getState(); }
      if (disposed || current !== generation) return getState();
      const result = await runCli([], loginTimeoutMs, output => {
        if (disposed || current !== generation || capturedUrl) return;
        const url = authorizationUrl(output);
        if (url) {
          capturedUrl = url;
          // Codex opens the system browser itself. A second open only happens
          // when the user explicitly chooses to reopen the authorization page.
          publish(publicState('signing-in', '请在浏览器中登录并授权自己的 ChatGPT 账号。', true));
        }
      });
      if (disposed || current !== generation) return getState();
      capturedUrl = undefined;
      if (result.kind === 'exited' && result.code === 0) {
        publish(publicState('signing-in', '授权已返回，正在确认个人 ChatGPT 登录状态。'));
        if (disposed || current !== generation) return getState();
        const verified = await verifyStatus();
        if (!disposed && current === generation) publish(verified);
      } else if (result.kind === 'cancelled') {
        publish(publicState('signed-out', '已取消登录，可稍后使用自己的 ChatGPT 账号授权。'));
      } else if (result.kind === 'timeout') {
        publish(publicState('error', '登录等待已超过 5 分钟，请重新发起登录。'));
      } else if (result.kind === 'unavailable') {
        publish(publicState('unavailable', '幕谱内置的 Codex 组件启动失败，请检查更新或重新安装完整版本。'));
      } else if (credentialPersistenceFailed(result)) {
        publish(publicState('error', '网页登录已完成，但登录凭据未能保存在本机。请检查更新后重新登录。'));
      } else {
        publish(publicState('error', 'ChatGPT 账号授权未完成，请重试；若 Windows 凭据库不可用，请联系维护者。'));
      }
      return getState();
    }).finally(() => { capturedUrl = undefined; loginPromise = undefined; });
    return loginPromise;
  }

  return {
    getState, check, login,
    start() { if (!disposed && !started) { started = true; void check(); } },
    async reopenLogin() {
      if (disposed || !loginPromise || !capturedUrl || state.status !== 'signing-in') return getState();
      // Validate again at the process boundary; never return the URL to a view.
      const valid = authorizationUrl(`${capturedUrl}\n`);
      if (!valid) return getState();
      const current = generation;
      try { await openExternal(valid); }
      catch {
        if (!disposed && current === generation && state.status === 'signing-in') {
          publish(publicState('signing-in', '授权网页暂时无法打开，请重试或取消后重新登录。', true));
        }
      }
      return getState();
    },
    cancel() {
      if (disposed || !loginPromise) return getState();
      generation += 1;
      capturedUrl = undefined;
      loginCancel?.();
      publish(publicState('signed-out', '已取消登录，可稍后使用自己的 ChatGPT 账号授权。'));
      return getState();
    },
    subscribe(listener) {
      if (typeof listener !== 'function') throw new TypeError('个人账号状态订阅器无效。');
      if (!disposed) listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      generation += 1;
      capturedUrl = undefined;
      for (const cancel of [...active]) cancel();
      listeners.clear();
    },
  };
}

module.exports = { createCodexAccount, createCodexEnvironment, CODEX_AUTH_ARGS };
