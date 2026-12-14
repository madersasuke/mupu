'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gzipSync, gunzipSync } = require('node:zlib');
const { publishUpdate, verifyUpdateDirectory } = require('../scripts/publish-update.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mupu-publish-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const releaseDir = path.join(root, 'release'); fs.mkdirSync(releaseDir);
  const destination = path.join(root, 'feed');
  function add(version, bytes = 'MZtest NSIS fixture') {
    const filename = path.join(releaseDir, `Mupu-Setup-${version}-x64.exe`);
    fs.writeFileSync(filename, bytes);
    fs.writeFileSync(`${filename}.blockmap`, gzipSync(JSON.stringify({ version: '2', files: [
      { name: 'file', offset: 0, checksums: ['fixture-checksum'], sizes: [Buffer.byteLength(bytes)] },
    ] })));
  }
  return { root, releaseDir, destination, add,
    signatureVerifier: async () => ({ verified: true, publisherName: 'Offline signature test publisher', timestampVerified: true }) };
}

test('publishing copies exact installer and produces checksum-verifiable generic feed', async (t) => {
  const f = fixture(t); f.add('1.7.0');
  const result = await publishUpdate({ ...f, version: '1.7.0' });
  assert.equal(result.version, '1.7.0');
  assert.equal(result.filename, 'Mupu-Setup-1.7.0-x64.exe');
  assert.deepEqual(fs.readFileSync(path.join(f.releaseDir, result.filename)), fs.readFileSync(path.join(f.destination, result.filename)));
  assert.deepEqual(fs.readFileSync(path.join(f.releaseDir, result.blockmap.filename)), fs.readFileSync(path.join(f.destination, result.blockmap.filename)));
  assert.equal((await verifyUpdateDirectory(f.destination, f)).sha512, result.sha512);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.destination, 'SHA256SUMS.json'))).files[result.filename], result.sha256);
});

test('new releases keep old blockmaps and publish both new files before replacing the manifest', async (t) => {
  const f = fixture(t); f.add('1.7.0'); f.add('1.7.1');
  await publishUpdate({ ...f, version: '1.7.0' });
  const previous = fs.readFileSync(path.join(f.destination, 'latest.yml'));
  const nextMap = path.join(f.releaseDir, 'Mupu-Setup-1.7.1-x64.exe.blockmap');
  const nextBytes = fs.readFileSync(nextMap);
  fs.unlinkSync(nextMap);
  await assert.rejects(publishUpdate({ ...f, version: '1.7.1' }), /ENOENT/);
  assert.deepEqual(fs.readFileSync(path.join(f.destination, 'latest.yml')), previous);
  fs.writeFileSync(nextMap, nextBytes);
  await publishUpdate({ ...f, version: '1.7.1' });
  for (const version of ['1.7.0', '1.7.1']) {
    for (const suffix of ['', '.blockmap']) assert.ok(fs.existsSync(path.join(f.destination, `Mupu-Setup-${version}-x64.exe${suffix}`)));
  }
  assert.equal((await verifyUpdateDirectory(f.destination, f)).version, '1.7.1');
});

test('malformed, wrong-size and replaced blockmaps cannot publish or pass verification', async (t) => {
  const f = fixture(t); f.add('1.7.0');
  const sourceMap = path.join(f.releaseDir, 'Mupu-Setup-1.7.0-x64.exe.blockmap');
  const original = fs.readFileSync(sourceMap);
  fs.writeFileSync(sourceMap, 'invalid');
  await assert.rejects(publishUpdate({ ...f, version: '1.7.0' }), /blockmap/);
  assert.equal(fs.existsSync(f.destination), false);
  const map = JSON.parse(gunzipSync(original));
  map.files[0].sizes[0] += 1;
  fs.writeFileSync(sourceMap, gzipSync(JSON.stringify(map)));
  await assert.rejects(publishUpdate({ ...f, version: '1.7.0' }), /大小不匹配/);
  fs.writeFileSync(sourceMap, original);
  await publishUpdate({ ...f, version: '1.7.0' });
  const before = fs.readFileSync(path.join(f.destination, 'latest.yml'));
  map.files[0].sizes[0] -= 1;
  map.files[0].checksums[0] = 'changed';
  const changed = gzipSync(JSON.stringify(map));
  fs.writeFileSync(sourceMap, changed);
  await assert.rejects(publishUpdate({ ...f, version: '1.7.0' }), /同版本 blockmap/);
  assert.deepEqual(fs.readFileSync(path.join(f.destination, 'latest.yml')), before);
  fs.writeFileSync(path.join(f.destination, path.basename(sourceMap)), changed);
  await assert.rejects(verifyUpdateDirectory(f.destination, f), /blockmap SHA256/);
});

test('same-version replacement and downgrade cannot rewrite current feed', async (t) => {
  const f = fixture(t); f.add('1.7.1'); f.add('1.7.0');
  await publishUpdate({ ...f, version: '1.7.1' });
  const before = fs.readFileSync(path.join(f.destination, 'latest.yml'), 'utf8');
  f.add('1.7.1', 'MZchanged');
  await assert.rejects(publishUpdate({ ...f, version: '1.7.1' }), /内容不同/);
  await assert.rejects(publishUpdate({ ...f, version: '1.7.0' }), /较旧版本/);
  assert.equal(fs.readFileSync(path.join(f.destination, 'latest.yml'), 'utf8'), before);
});

test('tampered payload is rejected by post-publication verification', async (t) => {
  const f = fixture(t); f.add('1.7.0');
  await publishUpdate({ ...f, version: '1.7.0' });
  fs.writeFileSync(path.join(f.destination, 'Mupu-Setup-1.7.0-x64.exe'), 'MZtampered fixture');
  await assert.rejects(verifyUpdateDirectory(f.destination, f), /不匹配/);
});

test('signature failure rejects publication before creating an update directory', async (t) => {
  const f = fixture(t); f.add('1.7.2');
  let inspected;
  await assert.rejects(publishUpdate({ ...f, version: '1.7.2', signatureVerifier: async (filename) => {
    inspected = filename;
    throw new Error('代码签名校验失败：安装包签名无效（NotSigned）。');
  } }), /NotSigned/);
  assert.equal(inspected, path.join(f.releaseDir, 'Mupu-Setup-1.7.2-x64.exe'));
  assert.equal(fs.existsSync(f.destination), false);
});

test('omitting the injected test verifier uses the real signature gate', async (t) => {
  const f = fixture(t); f.add('1.7.2');
  await assert.rejects(publishUpdate({ ...f, version: '1.7.2', signatureVerifier: undefined,
    signingPolicy: { version: 1, publisherName: 'Offline Test Publisher' } }), /代码签名校验失败/);
  assert.equal(fs.existsSync(f.destination), false);
});

test('same-version replacement remains blocked when a published payload has gone missing', async (t) => {
  const f = fixture(t); f.add('1.7.1');
  await publishUpdate({ ...f, version: '1.7.1' });
  const before = fs.readFileSync(path.join(f.destination, 'latest.yml'), 'utf8');
  fs.unlinkSync(path.join(f.destination, 'Mupu-Setup-1.7.1-x64.exe'));
  f.add('1.7.1', 'MZnewly signed but different bytes');
  await assert.rejects(publishUpdate({ ...f, version: '1.7.1' }), /同版本/);
  assert.equal(fs.readFileSync(path.join(f.destination, 'latest.yml'), 'utf8'), before);
});

test('an invalid verifier result and a file mutated during verification cannot publish', async (t) => {
  const f = fixture(t); f.add('1.7.2');
  await assert.rejects(publishUpdate({ ...f, version: '1.7.2', signatureVerifier: async () => ({ verified: false }) }), /签名验证未通过/);
  await assert.rejects(publishUpdate({ ...f, version: '1.7.2', signatureVerifier: async (filename) => {
    fs.appendFileSync(filename, 'modified');
    return { verified: true };
  } }), /源安装包发生变化/);
  assert.equal(fs.existsSync(f.destination), false);
});

test('post-publication verification checks trust as well as the file checksum', async (t) => {
  const f = fixture(t); f.add('1.7.2');
  await publishUpdate({ ...f, version: '1.7.2' });
  await assert.rejects(verifyUpdateDirectory(f.destination, { signatureVerifier: async () => {
    throw new Error('代码签名校验失败：代码签名证书不受本机信任。');
  } }), /不受本机信任/);
});
