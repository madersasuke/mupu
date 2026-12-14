'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { createPersistentLocalServer } = require('./persistent-origin.cjs');

async function close(server) { if (server.listening) await new Promise(resolve => server.close(resolve)); }
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-origin-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const staticRoot = path.join(root, 'web'); const userDataDir = path.join(root, 'data');
  await fs.mkdir(staticRoot); await fs.mkdir(userDataDir); await fs.writeFile(path.join(staticRoot, 'index.html'), 'real local app');
  return { staticRoot, userDataDir };
}
async function portBlocker(port = 0) {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return server;
}

test('a real server restart preserves origin and saved port without changing existing user files', async (t) => {
  const options = await fixture(t);
  const first = await createPersistentLocalServer(options);
  assert.equal(await (await fetch(first.origin)).text(), 'real local app');
  const filename = path.join(options.userDataDir, 'local-origin.json'); const config = await fs.readFile(filename, 'utf8');
  await fs.writeFile(path.join(options.userDataDir, 'project.json'), 'existing project');
  await close(first.server);
  const second = await createPersistentLocalServer(options); t.after(() => close(second.server));
  assert.equal(second.origin, first.origin);
  assert.equal(await (await fetch(second.origin)).text(), 'real local app');
  assert.equal(await fs.readFile(filename, 'utf8'), config);
  assert.equal(await fs.readFile(path.join(options.userDataDir, 'project.json'), 'utf8'), 'existing project');
});

test('an occupied saved port explicitly fails and never switches to a new origin', async (t) => {
  const options = await fixture(t); const first = await createPersistentLocalServer(options);
  const port = first.server.address().port; await close(first.server);
  const blocker = await portBlocker(port); t.after(() => close(blocker));
  const config = await fs.readFile(path.join(options.userDataDir, 'local-origin.json'), 'utf8');
  await assert.rejects(createPersistentLocalServer(options), { code: 'MUPU_ORIGIN_IN_USE' });
  assert.equal(await fs.readFile(path.join(options.userDataDir, 'local-origin.json'), 'utf8'), config);
});

test('first upgrade recovers the most recently modified valid legacy IndexedDB origin', async (t) => {
  const options = await fixture(t);
  const held = await portBlocker(); const port = held.address().port; await close(held);
  const indexRoot = path.join(options.userDataDir, 'IndexedDB');
  const oldest = path.join(indexRoot, 'http_127.0.0.1_65534.indexeddb.leveldb');
  const latest = path.join(indexRoot, `http_127.0.0.1_${port}.indexeddb.leveldb`);
  await fs.mkdir(oldest, { recursive: true }); await fs.writeFile(path.join(oldest, 'LOG'), 'older project');
  await fs.utimes(path.join(oldest, 'LOG'), new Date(1000), new Date(1000)); await fs.utimes(oldest, new Date(1000), new Date(1000));
  await fs.mkdir(latest); await fs.writeFile(path.join(latest, 'LOG'), 'latest project');
  await fs.mkdir(path.join(indexRoot, 'http_127.0.0.1_99999.indexeddb.leveldb'));
  const current = await createPersistentLocalServer(options); t.after(() => close(current.server));
  assert.equal(new URL(current.origin).port, String(port));
  assert.equal(JSON.parse(await fs.readFile(path.join(options.userDataDir, 'local-origin.json'))).port, port);
  assert.equal(await fs.readFile(path.join(latest, 'LOG'), 'utf8'), 'latest project');
});

test('corrupt saved origin is not discarded and no replacement config is written', async (t) => {
  const options = await fixture(t); const filename = path.join(options.userDataDir, 'local-origin.json');
  await fs.writeFile(filename, '{invalid but retained');
  await assert.rejects(createPersistentLocalServer(options), { code: 'MUPU_ORIGIN_CONFIG' });
  assert.equal(await fs.readFile(filename, 'utf8'), '{invalid but retained');
});
