'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { executablePatch, stagePayload, COMPONENTS, COMPANY_BOOTSTRAP } = require('../scripts/prepare-fast-update.cjs');
const { YUE_ORIGIN } = require('./yue-auth.cjs');
test('sparse executable metadata patches reconstruct exact bytes across coalescing boundaries', () => {
  const before = Buffer.alloc(4096, 7), after = Buffer.from(before);
  for (const offset of [0, 31, 63, 95, 127, 200, 201, 300, 4095]) after[offset] = 25;
  const patch = executablePatch(before, after), actual = Buffer.from(before);
  for (const item of patch.patches) Buffer.from(item.data, 'base64').copy(actual, item.offset);
  assert.deepEqual(actual, after);
  assert.equal(createHash('sha256').update(actual).digest('hex'), patch.sha256);
  assert.ok(patch.patches.reduce((sum,p) => sum + Buffer.from(p.data,'base64').length,0) < 200);
});
test('a different executable layout or huge binary change requires the complete installer', () => {
  for (const [before, after] of [[Buffer.alloc(9), Buffer.alloc(10)], [Buffer.alloc(1048577), Buffer.alloc(1048577,1)]]) {
    const patch = executablePatch(before, after);
    assert.deepEqual(patch.patches, []);
    assert.equal(patch.baseSha256, patch.sha256);
  }
});

test('one sparse payload reconstructs the exact new executable from skipped verified releases', () => {
  const first = Buffer.alloc(4096, 7), previous = Buffer.from(first), current = Buffer.from(first);
  first[15] = 99; previous[80] = 23; current[140] = 24;
  const update = executablePatch(previous, current, [first]);
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.deepEqual(update.baseSha256s, [digest(previous), digest(first)]);
  for (const source of [first, previous, current]) {
    const actual = Buffer.from(source);
    for (const item of update.patches) Buffer.from(item.data, 'base64').copy(actual, item.offset);
    assert.deepEqual(actual, current, 'Patch must reset metadata that changed only in an older release');
  }
  assert.ok(update.patches.reduce((sum, p) => sum + Buffer.from(p.data, 'base64').length, 0) < 256);
});

test('multi-release executable patches exclude incompatible layouts and bound the accepted bases', () => {
  const before = Buffer.alloc(4096, 7), after = Buffer.from(before); after[10] = 8;
  const update = executablePatch(before, after, [Buffer.alloc(9), Buffer.alloc(4097, 1), before]);
  assert.deepEqual(update.baseSha256s, [createHash('sha256').update(before).digest('hex')]);
});

function payloadFixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mupu-fast-build-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const source = path.join(base, 'app'), payload = path.join(base, 'payload');
  const write = (relative, value = 'synthetic package file') => {
    const file = path.join(source, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); return file;
  };
  for (const component of COMPONENTS) write(component === 'resources/web' ? `${component}/index.html` : component);
  write('resources/runtime/python.exe');
  return { source, payload, write };
}

test('ordinary payload stays credential-free; explicit team bootstrap is one bounded hashed optional component', (t) => {
  const f = payloadFixture(t);
  const ordinary = stagePayload(f.source, f.payload);
  assert.deepEqual(ordinary.components, COMPONENTS);
  const key = 'synthetic-build-bootstrap-'.repeat(3);
  const data = JSON.stringify({ url: YUE_ORIGIN, api_key: key });
  f.write(COMPANY_BOOTSTRAP, data);
  assert.throws(() => stagePayload(f.source, f.payload), /credential file/);
  const team = stagePayload(f.source, f.payload, { allowCompanyBootstrap: true });
  assert.deepEqual(team.components, [...COMPONENTS, COMPANY_BOOTSTRAP]);
  assert.deepEqual(team.payloadFiles.find(file => file.path === COMPANY_BOOTSTRAP), {
    path: COMPANY_BOOTSTRAP, size: Buffer.byteLength(data), sha256: createHash('sha256').update(data).digest('hex'),
  });
  assert.equal(team.immutable.some(file => file.path === COMPANY_BOOTSTRAP), false);
  assert.equal(JSON.stringify(team).includes(key), false);
  assert.equal(fs.readFileSync(path.join(f.payload, COMPANY_BOOTSTRAP), 'utf8'), data);
});

test('team opt-in never admits other credential names, nested seeds, directories or invalid bootstrap content', (t) => {
  const f = payloadFixture(t);
  for (const name of ['auth.json', 'company-profile.bin', 'yue2-lan-auth.json', 'codex_auth.age', '.env',
    'resources/web/.env.local', 'resources/web/mupu-company-profile.json', 'MUPU-COMPANY-PROFILE.JSON']) {
    const file = f.write(name);
    assert.throws(() => stagePayload(f.source, f.payload, { allowCompanyBootstrap: true }), /credential file/);
    fs.unlinkSync(file);
  }
  for (const data of ['', 'x'.repeat(16385), '{not json}', JSON.stringify({ url: 'https://synthetic-user:synthetic-password@outside.example', api_key: 'synthetic-invalid-key-'.repeat(3) })]) {
    f.write(COMPANY_BOOTSTRAP, data);
    assert.throws(() => stagePayload(f.source, f.payload, { allowCompanyBootstrap: true }), /Invalid company bootstrap file/);
  }
  fs.unlinkSync(path.join(f.source, COMPANY_BOOTSTRAP));
  fs.mkdirSync(path.join(f.source, COMPANY_BOOTSTRAP));
  assert.throws(() => stagePayload(f.source, f.payload, { allowCompanyBootstrap: true }), /credential file/);
});
