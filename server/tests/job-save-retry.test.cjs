'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os'), path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { makePcm16Wav } = require('./fixtures/wav.cjs');
const modulePath = require.resolve('../src/suno-jobs.cjs');
const origin = 'http://127.0.0.1:19841';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function setup(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-job-save-retry-')));
  delete require.cache[modulePath];
  const api = require(modulePath);
  let calls = 0;
  await api.configureSuno({ dataRoot: root, runJob: async (job, update) => {
    calls++; await update({ attempted: true });
    const output = path.join(job.workDir, 'result.mp3');
    await fs.writeFile(output, Buffer.from('ID3isolated-test-result'));
    return { path: output };
  } });
  const original = { rename: fs.rename, writeFile: fs.writeFile, unlink: fs.unlink };
  t.after(async () => {
    Object.assign(fs, original);
    assert.equal(path.dirname(root), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('mupu-job-save-retry-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  const post = async requestId => {
    const form = new FormData();
    for (const [key, value] of Object.entries({ provider: 'suno', mode: 'prompt-only', requestId,
      prompt: 'Instrumental music', projectId: 'retry-fixture', projectName: 'Synthetic fixture', videoDuration: '4' })) form.append(key, value);
    form.append('reference', new File([makePcm16Wav({ duration: 4, sampleRate: 8000, channels: 1 })], 'reference.wav', { type: 'audio/wav' }));
    const result = await api.handleSunoRequest(new Request(origin + '/api/music/jobs', { method: 'POST', headers: { Origin: origin }, body: form }), '/api/music/jobs');
    return { status: result.status, body: await result.json() };
  };
  const terminal = async id => {
    for (let i = 0; i < 150; i++) {
      const job = JSON.parse(await fs.readFile(path.join(root, id, 'job.json'), 'utf8'));
      if (['completed', 'unknown', 'failed'].includes(job.status)) return job;
      await sleep(10);
    }
    assert.fail('isolated fixture job did not reach its persisted terminal state');
  };
  return { api, root, original, post, terminal, calls: () => calls };
}

function injectRenameFailure(fixture, { code, status = 'completed', failures = 3 }) {
  const attempts = [], writes = [], deletedTargets = [], renameTargets = [];
  const target = file => typeof file === 'string' && file.startsWith(fixture.root + path.sep) && path.basename(file) === 'job.json';
  fs.writeFile = async function(file, bytes, ...args) {
    if (typeof file === 'string' && file.startsWith(fixture.root + path.sep) && /^\.job-.*\.tmp$/.test(path.basename(file))) {
      const job = JSON.parse(bytes);
      if (job.status === status) writes.push({ file, bytes: Buffer.from(bytes) });
    }
    return fixture.original.writeFile.call(this, file, bytes, ...args);
  };
  fs.unlink = async function(file, ...args) { if (target(file)) deletedTargets.push(file); return fixture.original.unlink.call(this, file, ...args); };
  fs.rename = async function(from, to, ...args) {
    if (typeof to === 'string' && path.basename(to) === 'job.json') renameTargets.push(to);
    if (target(to)) {
      const bytes = await fs.readFile(from), next = JSON.parse(bytes);
      if (next.status === status) {
        const previous = await fs.readFile(to).catch(error => { if (error.code !== 'ENOENT') throw error; return undefined; });
        attempts.push({ from, to, bytes, previous, time: performance.now() });
        if (attempts.length <= failures) { const error = new Error(`isolated ${code} rename refusal`); error.code = code; throw error; }
      }
    }
    return fixture.original.rename.call(this, from, to, ...args);
  };
  return { attempts, writes, deletedTargets, renameTargets };
}

test('transient record replacement retries the same snapshot and never resubmits a model', async t => {
  for (const code of ['EPERM', 'EBUSY', 'EACCES']) await t.test(code, async t => {
    const fixture = await setup(t), probe = injectRenameFailure(fixture, { code }), requestId = randomUUID();
    const response = await fixture.post(requestId);
    assert.equal(response.status, 202, JSON.stringify(response.body));
    const job = await fixture.terminal(response.body.id);
    assert.equal(job.status, 'completed', JSON.stringify({ job, fixtureRoot: fixture.root, canonicalRoot: await fs.realpath(fixture.root), renameTargets: probe.renameTargets }));
    assert.equal(fixture.calls(), 1);
    assert.equal(probe.attempts.length, 4, JSON.stringify({ fixtureRoot: fixture.root, canonicalRoot: await fs.realpath(fixture.root), renameTargets: probe.renameTargets }));
    assert.equal(probe.writes.length, 1, 'the serialized snapshot is written once, not rebuilt on retries');
    assert.equal(new Set(probe.attempts.map(item => item.from)).size, 1);
    for (const attempt of probe.attempts) {
      assert.deepEqual(attempt.bytes, probe.writes[0].bytes);
      assert.equal(JSON.parse(attempt.previous).status, 'running', 'the previous durable ledger remains until atomic success');
    }
    for (let i = 1; i < 4; i++) assert.ok(probe.attempts[i].time - probe.attempts[i - 1].time >= [25, 75, 150][i - 1] - 5, 'bounded backoff must be applied');
    assert.deepEqual(probe.deletedTargets, []);
    const duplicate = await fixture.post(requestId);
    assert.equal(duplicate.body.id, job.id);
    assert.equal(fixture.calls(), 1);
  });
});

test('sustained replacement refusal stays unknown after one submitted model run and preserves the existing ledger', async t => {
  const fixture = await setup(t), probe = injectRenameFailure(fixture, { code: 'EPERM', failures: Infinity }), requestId = randomUUID();
  const response = await fixture.post(requestId);
  assert.equal(response.status, 202);
  const job = await fixture.terminal(response.body.id);
  assert.equal(job.status, 'unknown', JSON.stringify(job));
  assert.equal(fixture.calls(), 1);
  assert.equal(probe.attempts.length, 4, 'sustained failures cannot retry forever: ' + JSON.stringify({ fixtureRoot: fixture.root, canonicalRoot: await fs.realpath(fixture.root), renameTargets: probe.renameTargets }));
  assert.equal(new Set(probe.attempts.map(item => item.from)).size, 1);
  assert.equal(probe.writes.length, 1);
  assert.ok(probe.attempts.every(item => JSON.parse(item.previous).status === 'running'));
  assert.deepEqual(probe.deletedTargets, []);
  assert.ok(!((await fs.readdir(path.dirname(probe.attempts[0].from))).some(file => file.startsWith('.job-'))), 'only the failed temporary file is cleaned up');
  assert.equal((await fixture.post(requestId)).body.id, job.id);
  assert.equal(fixture.calls(), 1);
});

test('nontransient persistence failures fail immediately and never enqueue generation', async t => {
  const fixture = await setup(t), probe = injectRenameFailure(fixture, { code: 'EIO', status: 'queued', failures: Infinity });
  const response = await fixture.post(randomUUID());
  assert.equal(response.status, 500, JSON.stringify({ fixtureRoot: fixture.root, canonicalRoot: await fs.realpath(fixture.root), renameTargets: probe.renameTargets }));
  assert.equal(response.body.code, 'INTERNAL_ERROR');
  assert.equal(probe.attempts.length, 1, JSON.stringify({ fixtureRoot: fixture.root, canonicalRoot: await fs.realpath(fixture.root), renameTargets: probe.renameTargets }));
  assert.equal(probe.writes.length, 1);
  assert.equal(fixture.calls(), 0);
  assert.deepEqual(probe.deletedTargets, []);
  await assert.rejects(fs.stat(probe.attempts[0].to), { code: 'ENOENT' });
});
