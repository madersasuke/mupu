'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createCodexAccount, createCodexEnvironment, CODEX_AUTH_ARGS } = require('./codex-account.cjs');

const PRIVATE = 'never-expose-account-secret-or@example.org';
const AUTH_URL = 'https://auth.openai.com/oauth/authorize?response_type=code&client_id=test-client&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=private-oauth-state&code_challenge=private-pkce-challenge&code_challenge_method=S256';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate) {
  const deadline = Date.now() + 1000;
  while (!predicate() && Date.now() < deadline) await wait(2);
  assert.ok(predicate(), 'expected the owned mock process/state within one second');
}

async function setup(t, descriptors = [], overrides = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-codex-account-')));
  const cliPath = path.join(root, 'codex.exe');
  const codexHome = path.join(root, 'userdata', 'codex-account');
  await fs.writeFile(cliPath, 'mock binary file; never executable in these tests');
  const calls = [];
  const opened = [];
  const children = [];
  const spawn = (file, args, options) => {
    calls.push({ file, args, options });
    const descriptor = descriptors[calls.length - 1] || { code: 1, output: 'Not logged in\n' };
    if (descriptor.spawnThrows) throw new Error(PRIVATE);
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.kills = 0;
    child.kill = () => { child.kills += 1; queueMicrotask(() => child.emit('close', null)); return true; };
    child.write = (text, stream = 'stderr') => child[stream].emit('data', Buffer.from(text));
    child.close = code => child.emit('close', code);
    children.push(child);
    if (!descriptor.pending) queueMicrotask(() => {
      if (descriptor.error) child.emit('error', new Error(PRIVATE));
      else { child.write(descriptor.output || ''); child.close(descriptor.code ?? 0); }
    });
    return child;
  };
  const manager = createCodexAccount({ cliPath, codexHome, spawn, env: {}, openExternal: async url => opened.push(url), ...overrides });
  t.after(async () => { manager.dispose(); await fs.rm(root, { recursive: true, force: true }); });
  return { manager, calls, opened, children, root, cliPath, codexHome };
}

test('startup checks status only, deduplicates, and requires the dedicated keyring ChatGPT configuration', async t => {
  const { manager, calls, opened, codexHome, cliPath } = await setup(t, [{ output: 'Not logged in\n', code: 1 }], {
    env: { PATH: 'kept-path', OPENAI_API_KEY: PRIVATE, OPENAI_BASE_URL: 'https://bad.example', CODEX_API_KEY: PRIVATE,
      CODEX_HOME: path.join(os.tmpdir(), 'operator-codex'), CODEX_CONFIG: 'operator', ANTHROPIC_API_KEY: PRIVATE,
      GEMINI_API_KEY: PRIVATE, OPENROUTER_BASE_URL: 'https://bad.example', RUST_LOG: 'trace', ELECTRON_RUN_AS_NODE: '1' },
  });
  assert.equal(manager.start(), undefined);
  manager.start();
  const pending = manager.check();
  assert.equal(manager.check(), pending);
  assert.equal((await pending).status, 'signed-out');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, cliPath);
  assert.deepEqual(calls[0].args, ['-c', 'cli_auth_credentials_store="keyring"', '-c', 'forced_login_method="chatgpt"',
    '-c', 'features.secret_auth_storage=true', 'login', 'status']);
  assert.ok(Object.isFrozen(CODEX_AUTH_ARGS));
  assert.equal(calls[0].options.env.CODEX_HOME, codexHome);
  assert.equal(calls[0].options.cwd, codexHome);
  assert.equal(calls[0].options.env.PATH, 'kept-path');
  assert.equal(calls[0].options.env.OPENAI_API_KEY, undefined);
  assert.equal(calls[0].options.env.OPENAI_BASE_URL, undefined);
  assert.equal(calls[0].options.env.CODEX_API_KEY, undefined);
  assert.equal(calls[0].options.env.CODEX_CONFIG, undefined);
  assert.equal(calls[0].options.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(calls[0].options.env.GEMINI_API_KEY, undefined);
  assert.equal(calls[0].options.env.OPENROUTER_BASE_URL, undefined);
  assert.equal(calls[0].options.env.RUST_LOG, undefined);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.shell, false);
  assert.equal(opened.length, 0);
  assert.equal(manager.getState().needsLogin, true);
  assert.deepEqual(await fs.readdir(codexHome), []);
});

test('only confirmed ChatGPT status can report signed in; API keys and unknown output cannot', async t => {
  for (const [descriptor, expected] of [
    [{ output: '\x1b[32mLogged in using ChatGPT\x1b[0m\n', code: 0 }, 'signed-in'],
    [{ output: `Logged in using an API key - ${PRIVATE}\n`, code: 0 }, 'signed-out'],
    [{ output: 'Not logged in using ChatGPT\n', code: 0 }, 'error'],
    [{ output: 'Logged in using ChatGPT\n', code: 1 }, 'error'],
    [{ output: `keyring unavailable: ${PRIVATE}\n`, code: 1 }, 'error'],
  ]) {
    const { manager } = await setup(t, [descriptor]);
    const result = await manager.check();
    assert.equal(result.status, expected);
    assert.equal(result.needsLogin, expected !== 'signed-in');
    assert.equal(JSON.stringify(result).includes(PRIVATE), false);
  }
});

test('a user login starts once and only succeeds after a fresh ChatGPT status verification', async t => {
  const { manager, calls, opened } = await setup(t, [
    { output: `Successfully logged in\n${PRIVATE}`, code: 0 }, { output: 'Logged in using ChatGPT\n', code: 0 },
  ]);
  const pending = manager.login();
  assert.equal(manager.login(), pending);
  assert.equal((await pending).status, 'signed-in');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.args.slice(CODEX_AUTH_ARGS.length)), [['login'], ['login', 'status']]);
  assert.ok(calls.every(call => call.args.includes('features.secret_auth_storage=true')));
  assert.equal(opened.length, 0, 'CLI owns the initial browser launch; the app must not open a duplicate');
  assert.equal(manager.getState().canReopenLogin, false);
  assert.equal(JSON.stringify(manager.getState()).includes(PRIVATE), false);
});

test('login exit zero with API-key status does not become a personal ChatGPT login', async t => {
  const { manager } = await setup(t, [{ output: 'Success\n', code: 0 }, { output: `Logged in using an API key - ${PRIVATE}\n`, code: 0 }]);
  assert.equal((await manager.login()).status, 'signed-out');
});

test('credential persistence errors explain the local save failure without exposing CLI output', async t => {
  for (const output of [
    `persist_failed: ${PRIVATE}`,
    `failed to write OAuth tokens to keyring: Attribute 'password encoded as UTF-16' is longer than platform limit of 2560 chars: ${PRIVATE}`,
    `Error saving credentials: ${PRIVATE}`,
  ]) {
    const { manager, calls } = await setup(t, [{ output, code: 1 }]);
    const states = [];
    manager.subscribe(value => states.push(value));
    const result = await manager.login();
    assert.equal(result.status, 'error');
    assert.equal(result.needsLogin, true);
    assert.match(result.message, /网页登录已完成.*凭据未能保存在本机/);
    assert.match(result.message, /检查更新后重新登录/);
    assert.equal(calls.length, 1, 'a failed save cannot proceed to a successful status check');
    assert.doesNotMatch(JSON.stringify(states), /never-expose|persist_failed|OAuth tokens|UTF-16/);
  }
  const { manager } = await setup(t, [{ output: `persist_failed: ${PRIVATE}`, code: 1 }]);
  const result = await manager.check();
  assert.equal(result.status, 'error');
  assert.match(result.message, /凭据未能保存在本机/);
  assert.equal(JSON.stringify(result).includes(PRIVATE), false);
});

test('a local config cannot disable encrypted keyring storage for login or its verification', async t => {
  const { manager, codexHome, calls } = await setup(t, [
    { output: 'Successfully logged in\n', code: 0 }, { output: 'Logged in using ChatGPT\n', code: 0 },
  ]);
  await fs.mkdir(codexHome, { recursive: true });
  await fs.writeFile(path.join(codexHome, 'config.toml'), 'cli_auth_credentials_store = "file"\n[features]\nsecret_auth_storage = false\n');
  assert.equal((await manager.login()).status, 'signed-in');
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.deepEqual(call.args.slice(0, 6), ['-c', 'cli_auth_credentials_store="keyring"', '-c', 'forced_login_method="chatgpt"',
      '-c', 'features.secret_auth_storage=true']);
  }
  await assert.rejects(fs.stat(path.join(codexHome, 'auth.json')), { code: 'ENOENT' });
});

test('OAuth URL capture handles ANSI and split chunks, and only an explicit reopen opens the official URL', async t => {
  const { manager, calls, children, opened } = await setup(t, [{ pending: true }]);
  const states = [];
  manager.subscribe(value => states.push(value));
  const pending = manager.login();
  await until(() => calls.length === 1);
  const split = Math.floor(AUTH_URL.length / 2);
  children[0].write('\x1b[3');
  children[0].write(`2mAuthorize at:\n${AUTH_URL.slice(0, split)}`);
  assert.equal(manager.getState().canReopenLogin, false);
  children[0].write(`${AUTH_URL.slice(split)}\x1b[0m\n`);
  assert.equal(manager.getState().canReopenLogin, true);
  assert.equal(opened.length, 0);
  await manager.reopenLogin();
  assert.deepEqual(opened, [AUTH_URL]);
  assert.equal(JSON.stringify(states).includes('https://'), false);
  assert.equal(JSON.stringify(states).includes('private-oauth-state'), false);
  manager.cancel(); await pending;
  await manager.reopenLogin();
  assert.equal(opened.length, 1);
});

test('malformed, external, redirected-callback or incomplete OAuth links cannot be reopened', async t => {
  const { manager, calls, children, opened } = await setup(t, [{ pending: true }]);
  const pending = manager.login(); await until(() => calls.length === 1);
  for (const url of [
    AUTH_URL.replace('auth.openai.com', 'auth.openai.com.example.org'), AUTH_URL.replace('https:', 'http:'),
    AUTH_URL.replace('/oauth/authorize', '/other'), AUTH_URL.replace('localhost%3A1455', 'evil.example%3A1455'),
    AUTH_URL.replace('https://auth.', 'https://user:password@auth.'), `${AUTH_URL}&redirect_uri=http%3A%2F%2Flocalhost%2Fauth%2Fcallback`,
    'https://auth.openai.com/oauth/authorize?response_type=code',
  ]) children[0].write(`${url}\n`);
  await manager.reopenLogin();
  assert.equal(manager.getState().canReopenLogin, false);
  assert.deepEqual(opened, []);
  manager.cancel(); await pending;
});

test('cancel terminates only the owned login child and preserves signed-out state', async t => {
  const { manager, calls, children } = await setup(t, [{ pending: true }]);
  const pending = manager.login(); await until(() => calls.length === 1);
  assert.equal(manager.cancel().status, 'signed-out');
  await pending;
  assert.equal(children[0].kills, 1);
  assert.equal(manager.getState().needsLogin, true);
  assert.equal(manager.getState().canReopenLogin, false);
  assert.equal(calls.length, 1);
});

test('login timeout and oversized combined output cancel only their own child without exposing output', async t => {
  const timeoutCase = await setup(t, [{ pending: true }], { loginTimeoutMs: 15 });
  assert.equal((await timeoutCase.manager.login()).status, 'error');
  assert.equal(timeoutCase.children[0].kills, 1);
  const oversized = await setup(t, [{ pending: true }]);
  const pending = oversized.manager.login(); await until(() => oversized.calls.length === 1);
  oversized.children[0].write('a'.repeat(40 * 1024), 'stdout');
  oversized.children[0].write('b'.repeat(25 * 1024), 'stderr');
  assert.equal((await pending).status, 'error');
  assert.equal(oversized.children[0].kills, 1);
  assert.doesNotMatch(JSON.stringify(oversized.manager.getState()), /aaaa|bbbb/);
});

test('status timeouts, spawn failures, and missing binaries are unavailable or sanitized errors', async t => {
  const timeoutCase = await setup(t, [{ pending: true }], { statusTimeoutMs: 15 });
  assert.equal((await timeoutCase.manager.check()).status, 'error');
  assert.equal(timeoutCase.children[0].kills, 1);
  for (const descriptor of [{ spawnThrows: true }, { error: true }]) {
    const f = await setup(t, [descriptor]);
    assert.equal((await f.manager.check()).status, 'unavailable');
  }
  const missing = await setup(t);
  await fs.unlink(missing.cliPath);
  assert.equal((await missing.manager.check()).status, 'unavailable');
  assert.equal(missing.calls.length, 0);
});

test('disposing cancels active children and stops future account changes or browser launches', async t => {
  const { manager, calls, children, opened } = await setup(t, [{ pending: true }]);
  let notifications = 0;
  manager.subscribe(() => { notifications += 1; });
  const pending = manager.login(); await until(() => calls.length === 1);
  manager.dispose();
  const previous = notifications;
  await pending;
  children[0].write(`${AUTH_URL}\n`);
  await manager.login(); await manager.check(); await manager.reopenLogin();
  manager.start(); manager.cancel();
  assert.equal(children[0].kills, 1);
  assert.equal(calls.length, 1);
  assert.equal(opened.length, 0);
  assert.equal(notifications, previous);
});

test('a cancelled login cannot publish a late verification result or kill its separate status child', async t => {
  const { manager, calls, children } = await setup(t, [{ output: 'Successfully logged in\n', code: 0 }, { pending: true }]);
  const pending = manager.login(); await until(() => calls.length === 2);
  manager.cancel();
  assert.equal(children[1].kills, 0);
  children[1].write('Logged in using ChatGPT\n'); children[1].close(0);
  await pending;
  assert.equal(manager.getState().status, 'signed-out');
});

test('operator home and junction aliases cannot become the app account directory', async t => {
  assert.throws(() => createCodexAccount({ cliPath: path.join(os.tmpdir(), 'codex.exe'), codexHome: path.join(os.homedir(), '.codex'), openExternal: () => {} }), /独立/);
  assert.throws(() => createCodexEnvironment({ codexHome: path.join(os.homedir(), '.codex') }), /独立/);
  const f = await setup(t);
  const target = path.join(f.root, 'operator-data'); await fs.mkdir(target);
  await fs.mkdir(path.dirname(f.codexHome), { recursive: true });
  await fs.symlink(target, f.codexHome, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await f.manager.check()).status, 'unavailable');
  assert.equal(f.calls.length, 0);
});

test('unexpected plaintext account files cannot be imported into the keyring-only app profile', async t => {
  const f = await setup(t);
  await fs.mkdir(f.codexHome, { recursive: true });
  await fs.writeFile(path.join(f.codexHome, 'auth.json'), JSON.stringify({ token: PRIVATE }));
  assert.equal((await f.manager.check()).status, 'unavailable');
  assert.equal(f.calls.length, 0);
  assert.equal(JSON.stringify(f.manager.getState()).includes(PRIVATE), false);
  assert.equal((await fs.readFile(path.join(f.codexHome, 'auth.json'), 'utf8')).includes(PRIVATE), true);
});

test('a failed browser reopen cannot restore signing-in after the user cancels', async t => {
  let rejectOpen;
  const f = await setup(t, [{ pending: true }], { openExternal: () => new Promise((_resolve, reject) => { rejectOpen = reject; }) });
  const pending = f.manager.login(); await until(() => f.calls.length === 1);
  f.children[0].write(`${AUTH_URL}\n`);
  const reopening = f.manager.reopenLogin();
  f.manager.cancel();
  rejectOpen(new Error(PRIVATE));
  await reopening; await pending;
  assert.equal(f.manager.getState().status, 'signed-out');
  assert.equal(JSON.stringify(f.manager.getState()).includes(PRIVATE), false);
});
