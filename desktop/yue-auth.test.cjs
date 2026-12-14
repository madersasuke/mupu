'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadYueCredentials, validateCredentials, YUE_ORIGIN } = require('./yue-auth.cjs');

const key = 'test-only-key-that-is-not-a-real-secret-123456';
const json = value => JSON.stringify({ url: YUE_ORIGIN, api_key: key, ...value });

test('accepts configured HTTP origins and a single printable API key', () => {
  assert.deepEqual(validateCredentials({ api_key: key, url: `${YUE_ORIGIN}/` }), { url: YUE_ORIGIN, apiKey: key });
  assert.deepEqual(validateCredentials({api_key:key,url:'https://music.example.test'},{}),{url:'https://music.example.test',apiKey:key});
  for (const url of ['ftp://127.0.0.1:8189', `${YUE_ORIGIN}/prompt`, `${YUE_ORIGIN}?x=1`, `${YUE_ORIGIN}#x`,
    'http://user:password@127.0.0.1:8189', ' http://127.0.0.1:8189', 42, '', null]) {
    assert.throws(() => validateCredentials({ api_key: key, url }), { code: 'YUE_AUTH_CONFIG' });
  }
  for (const api_key of ['', 'short', `${key}\n`, ` ${key}`, `${key}\u0000`, '中'.repeat(32), 'x'.repeat(4097)]) {
    assert.throws(() => validateCredentials({ api_key, url: YUE_ORIGIN }), error => error.code === 'YUE_AUTH_CONFIG' && !error.message.includes(api_key || '<empty>'));
  }
});

test('backend environment key has priority and invalid explicit configuration fails closed', async () => {
  assert.deepEqual(await loadYueCredentials({ env: { MUPU_YUE_API_KEY: key, MUPU_YUE_AUTH_FILE: 'missing' }, authFiles: [] }), { url: YUE_ORIGIN, apiKey: key });
  await assert.rejects(loadYueCredentials({ env: { MUPU_YUE_API_KEY: '' }, authFiles: [] }), { code: 'YUE_AUTH_CONFIG' });
  await assert.rejects(loadYueCredentials({ env: { MUPU_YUE_AUTH_FILE: 'relative.json' }, authFiles: [] }), { code: 'YUE_AUTH_CONFIG' });
  await assert.rejects(loadYueCredentials({ env: { MUPU_YUE_AUTH_FILE: '\\\\host\\share\\auth.json' }, authFiles: [] }), { code: 'YUE_AUTH_CONFIG' });
  await assert.rejects(loadYueCredentials({ env: {}, authFiles: [] }), error => error.code === 'YUE_AUTH_CONFIG' && /程序旁/.test(error.message));
});

test('loads UTF-8 BOM JSON from ordered local files and rereads changed credentials', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-auth-'));
  try {
    const first = path.join(root, 'first.json'), second = path.join(root, 'second.json'), missing = path.join(root, 'missing.json');
    await fs.writeFile(first, '\uFEFF' + json());
    await fs.writeFile(second, json({ api_key: `${key}-second` }));
    assert.equal((await loadYueCredentials({ env: {}, authFiles: [missing, first, second] })).apiKey, key);
    await fs.writeFile(first, json({ api_key: `${key}-updated` }));
    assert.equal((await loadYueCredentials({ env: {}, authFiles: [first] })).apiKey, `${key}-updated`);
    assert.equal((await loadYueCredentials({ env: { MUPU_YUE_AUTH_FILE: second }, authFiles: [first] })).apiKey, `${key}-second`);
    await assert.rejects(loadYueCredentials({ env: { MUPU_YUE_AUTH_FILE: missing }, authFiles: [second] }), error => error.code === 'YUE_AUTH_CONFIG' && !error.message.includes(root));
    await fs.writeFile(first, json({ api_key: `${key}\n` }));
    await assert.rejects(loadYueCredentials({ env: {}, authFiles: [first, second] }), error => error.code === 'YUE_AUTH_CONFIG' && !error.message.includes(key) && !error.message.includes(root));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('uses user data and executable configuration without reading a legacy personal project', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-auth-paths-'));
  try {
    const userDataDir = path.join(root, 'user-data'), exeDir = path.join(root, 'app'), homeDir = path.join(root, 'home');
    const deployed = path.join(homeDir, 'Documents', 'ChatGPT', 'Comfyui', '.private');
    for (const dir of [userDataDir, exeDir, deployed]) await fs.mkdir(dir, { recursive: true });
    const options = { env: {}, userDataDir, exeDir, homeDir };
    await fs.writeFile(path.join(deployed, 'yue2-lan-auth.json'), json({ api_key: `${key}-deployed` }));
    await assert.rejects(loadYueCredentials(options),{code:'YUE_AUTH_CONFIG'});
    await fs.writeFile(path.join(exeDir, 'yue2-lan-auth.json'), json({ api_key: `${key}-app` }));
    assert.equal((await loadYueCredentials(options)).apiKey, `${key}-app`);
    await fs.writeFile(path.join(userDataDir, 'yue2-lan-auth.json'), json({ api_key: `${key}-user` }));
    assert.equal((await loadYueCredentials(options)).apiKey, `${key}-user`);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('rejects invalid, oversized, directory, and linked configuration without exposing input', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-auth-invalid-'));
  try {
    const invalid = path.join(root, 'invalid.json'), large = path.join(root, 'large.json');
    await fs.writeFile(invalid, `{api_key:${key}}`);
    await fs.writeFile(large, 'x'.repeat(16385));
    for (const file of [invalid, large, root]) await assert.rejects(loadYueCredentials({ env: {}, authFiles: [file] }), error => error.code === 'YUE_AUTH_CONFIG' && !error.message.includes(root) && !error.message.includes(key));
    await t.test('symbolic links are rejected when available', async st => {
      const linked = path.join(root, 'linked.json');
      try { await fs.symlink(invalid, linked); }
      catch (error) { if (error.code === 'EPERM') { st.skip('Windows symbolic link privilege unavailable'); return; } throw error; }
      await assert.rejects(loadYueCredentials({ env: {}, authFiles: [linked] }), { code: 'YUE_AUTH_CONFIG' });
    });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test('explicit environment origin is supported and cannot retarget a different saved credential', async () => {
  const custom='https://music.example.test';
  assert.deepEqual(await loadYueCredentials({env:{MUPU_YUE_ORIGIN:custom,MUPU_YUE_API_KEY:key},authFiles:[]}),{url:custom,apiKey:key});
  assert.throws(()=>validateCredentials({url:YUE_ORIGIN,api_key:key},{MUPU_YUE_ORIGIN:custom}),{code:'YUE_AUTH_CONFIG'});
  await assert.rejects(loadYueCredentials({env:{MUPU_YUE_ORIGIN:'https://user:secret@music.example.test',MUPU_YUE_API_KEY:key},authFiles:[]}),error=>error.code==='YUE_AUTH_CONFIG'&&!error.message.includes('secret'));
  await assert.rejects(loadYueCredentials({env:{MUPU_YUE_ORIGIN:custom},authFiles:[]}),{code:'YUE_AUTH_CONFIG'});
});
