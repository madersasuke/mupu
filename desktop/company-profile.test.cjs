'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const { prepareCompanyProfile } = require('./company-profile.cjs');
const { YUE_ORIGIN } = require('./yue-auth.cjs');

// This test adapter exercises encrypted storage round trips, not Windows DPAPI.
function testSafeStorage() {
  const key = randomBytes(32);
  return { isEncryptionAvailable: () => true,
    encryptString(value) { const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]); },
    decryptString(value) { const cipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12)); cipher.setAuthTag(value.subarray(-16));
      return Buffer.concat([cipher.update(value.subarray(12, -16)), cipher.final()]).toString('utf8'); },
  };
}
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-company-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const userDataDir = path.join(root, 'data'); const exeDir = path.join(root, 'program');
  await fs.mkdir(exeDir); const safeStorage = testSafeStorage();
  const seedPath = path.join(exeDir, 'mupu-company-profile.json'); const storedPath = path.join(userDataDir, 'company-profile.bin');
  const apiKey = 'test-only-company-key-'.repeat(3);
  const seed = () => fs.writeFile(seedPath, JSON.stringify({ url: YUE_ORIGIN, api_key: apiKey }));
  return { userDataDir, exeDir, safeStorage, seedPath, storedPath, apiKey, seed };
}

test('first launch imports company seed into encrypted user store, deletes seed and emits no output', async (t) => {
  const f = await fixture(t); await f.seed();
  const messages = [];
  const log = t.mock.method(console, 'log', (...args) => messages.push(args));
  const error = t.mock.method(console, 'error', (...args) => messages.push(args));
  const result = await prepareCompanyProfile(f);
  assert.deepEqual(result, { url: YUE_ORIGIN, apiKey: f.apiKey });
  const encrypted = await fs.readFile(f.storedPath);
  assert.equal(encrypted.includes(Buffer.from(f.apiKey)), false);
  assert.equal(JSON.parse(f.safeStorage.decryptString(encrypted)).api_key, f.apiKey);
  await assert.rejects(fs.stat(f.seedPath), { code: 'ENOENT' });
  assert.deepEqual(messages, []); log.mock.restore(); error.mock.restore();
});

test('upgrade preserves encrypted settings and project files while removing redundant seed', async (t) => {
  const f = await fixture(t); await f.seed(); await prepareCompanyProfile(f);
  const before = await fs.readFile(f.storedPath);
  const project = path.join(f.userDataDir, 'project.json'); await fs.writeFile(project, 'keep project');
  await fs.writeFile(f.seedPath, JSON.stringify({ url: YUE_ORIGIN, api_key: 'different-upgrade-seed-'.repeat(3) }));
  const result = await prepareCompanyProfile(f);
  assert.equal(result.apiKey, f.apiKey); assert.deepEqual(await fs.readFile(f.storedPath), before);
  assert.equal(await fs.readFile(project, 'utf8'), 'keep project');
  await assert.rejects(fs.stat(f.seedPath), { code: 'ENOENT' });
});

test('invalid and oversized seeds fail with redacted errors and leave no encrypted config', async (t) => {
  const f = await fixture(t);
  for (const value of [JSON.stringify({ url: 'https://external.example/private-path', api_key: f.apiKey }), f.apiKey,
    JSON.stringify({ api_key: 'short' }), 'x'.repeat(16385)]) {
    await fs.writeFile(f.seedPath, value);
    await assert.rejects(prepareCompanyProfile(f), (error) => {
      assert.match(error.message, /公司初始配置无效/); assert.equal(error.message.includes(f.apiKey), false); return true;
    });
    await assert.rejects(fs.stat(f.storedPath), { code: 'ENOENT' });
  }
});

test('decryption failure never overwrites encrypted data with a newly supplied seed', async (t) => {
  const f = await fixture(t); await f.seed(); await prepareCompanyProfile(f);
  const before = await fs.readFile(f.storedPath); await f.seed();
  await assert.rejects(prepareCompanyProfile({ ...f, safeStorage: testSafeStorage() }), /无法解密/);
  assert.deepEqual(await fs.readFile(f.storedPath), before);
  assert.ok(await fs.stat(f.seedPath));
});

test('concurrent first launch coalesces imports and ignores stale temporary files', async (t) => {
  const f = await fixture(t); await f.seed(); await fs.mkdir(f.userDataDir);
  await fs.writeFile(`${f.storedPath}.${process.pid}.tmp`, 'stale interrupted import');
  const results = await Promise.all([prepareCompanyProfile(f), prepareCompanyProfile(f)]);
  assert.equal(results[0].apiKey, f.apiKey); assert.equal(results[1].apiKey, f.apiKey);
  assert.equal((await fs.readdir(f.userDataDir)).filter(name => name.endsWith('.tmp')).length, 1);
});

test('unavailable encryption never writes plaintext fallback, ordinary build can have no company profile', async (t) => {
  const f = await fixture(t);
  f.safeStorage.isEncryptionAvailable = () => false;
  assert.equal(await prepareCompanyProfile(f), undefined);
  await f.seed();
  await assert.rejects(prepareCompanyProfile(f), /凭据存储不可用/);
  await assert.rejects(fs.stat(f.storedPath), { code: 'ENOENT' });
});
