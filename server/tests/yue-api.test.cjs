'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { configureSuno, handleApi } = require('../dist/api.cjs');
const { makePcm16Wav } = require('./fixtures/wav.cjs');

const abc = 'X:1\nT:Existing draft\nM:4/4\nL:1/8\nQ:1/4=120\nK:Dm\nV:Vocal\nz8 |]\nV:Ins\nD2 F2 A2 D2 |]\n';
const hash = value => createHash('sha256').update(value).digest('hex');

test('YuE2 native-score jobs validate input, recover without resubmission, and preserve Suno aliases', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-api-'));
  let origin, release;
  let yueRuns = 0, sunoRuns = 0;
  const captured = [];
  const gate = new Promise(resolve => { release = resolve; });
  await configureSuno({ dataRoot, yueMetadata: { model: 'YuE2', network: 'http://user:secret@internal/', transport: 'token-do-not-expose', token: 'do-not-expose' },
    runJob: async job => {
      sunoRuns++;
      const file = path.join(job.workDir, 'suno-result.mp3');
      await fs.writeFile(file, 'ID3suno');
      return { path: file };
    },
    runYueJob: async (job, update) => {
      yueRuns++;
      captured.push(job);
      assert.equal(await fs.readFile(job.scoreAbcPath, 'utf8'), job.scoreAbc);
      assert.equal(hash(job.scoreAbc), job.abcSha256);
      assert.equal(job.draftSongPath, undefined);
      assert.equal(job.referencePath, undefined);
      if (job.prompt === 'before') throw Error('schema rejected before compute at C:\\private\\input.abc');
      await update({ attempted: true, stage: 'submit', receipt: { taskId: 'yue-task', abcSha256: job.abcSha256, secret: 'do-not-expose' } });
      if (job.prompt === 'after') throw Error('connection lost after compute reserved');
      await gate;
      const file = path.join(job.workDir, 'yue-result.wav');
      await fs.writeFile(file, makePcm16Wav({ duration: 4 }));
      const generationAudit = job.prompt === 'missing-audit' ? undefined : {
        truncated: job.prompt === 'capped', frames: 100, durationSeconds: 4,
        abcSha256: job.prompt === 'wrong-audit-source' ? 'b'.repeat(64) : job.abcSha256,
      };
      return { candidates: [{ path: file, filename: 'YuE2 完整曲.wav' }], generationAudit };
    },
  });
  const server = createServer(async (request, response) => {
    if (!await handleApi(request, response, origin)) { response.writeHead(404); response.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  const requestId = randomUUID();
  const post = async (overrides = {}, { endpoint = '/api/music/jobs', requestOrigin = origin } = {}) => {
    const fields = { provider: 'yue2', mode: 'score', scoreAbc: abc, abcSha256: hash(abc), scoreSha256: 'a'.repeat(64),
      prompt: 'complete instrumental score', projectId: 'same-project', projectName: 'Native score', videoDuration: '4', requestId, seed: '42', ...overrides };
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) if (value !== null) form.append(name, value);
    return fetch(origin + endpoint, { method: 'POST', headers: { Origin: requestOrigin }, body: form });
  };
  const waitFor = async (id, target) => {
    for (let i = 0; i < 100; i++) {
      const value = await (await fetch(`${origin}/api/music/jobs/${id}`)).json();
      if (value.status === target) {
        const saved = JSON.parse(await fs.readFile(path.join(dataRoot, id, 'job.json'), 'utf8'));
        if (saved.status === target) return value;
      }
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.fail(`job did not reach ${target}`);
  };
  try {
    const capabilities = await (await fetch(`${origin}/api/music/capabilities`)).json();
    const provider = capabilities.providers.find(item => item.id === 'yue2');
    assert.equal(provider.configured, true);
    assert.equal(provider.transport, 'windows-direct');
    assert.equal(provider.network, 'company-host');
    assert.deepEqual(provider.modes, ['score']);
    assert.equal(JSON.stringify(capabilities).includes('do-not-expose'), false);
    assert.equal(JSON.stringify(capabilities).includes('secret'), false);
    assert.equal((await fetch(`${origin}/api/music/capabilities`, { headers: { Origin: 'https://foreign.example' } })).status, 403);
    assert.equal((await fetch(`${origin}/api/music/capabilities`, { method: 'POST' })).status, 405);
    assert.equal((await post({}, { requestOrigin: 'https://foreign.example' })).status, 403);
    assert.equal((await post({}, { endpoint: '/api/suno/jobs' })).status, 400);
    for (const fields of [{ mode: 'arrange-draft' }, { scoreAbc: '' }, { scoreAbc: '\0' }, { scoreAbc: 'a'.repeat(256 * 1024 + 1) },
      { scoreSha256: null }, { abcSha256: 'bad' }, { videoDuration: '0' }, { videoDuration: '0.5' }, { videoDuration: '900.01' }, { seed: '-1' }, { requestId: null },
      { reference: new File([makePcm16Wav()], 'ref.wav') }, { unknownField: 'extra' }]) assert.equal((await post(fields)).status, 400);
    const wrongHash = await post({ abcSha256: 'b'.repeat(64) });
    assert.equal(wrongHash.status, 422);
    assert.equal((await wrongHash.json()).code, 'ABC_HASH_MISMATCH');
    assert.equal(yueRuns, 0);

    const createdResponse = await post();
    assert.equal(createdResponse.status, 202);
    const created = await createdResponse.json();
    assert.equal(created.provider, 'yue2');
    assert.equal(created.mode, 'score');
    assert.equal(created.videoDuration, 4, 'YuE score supports films shorter than the Suno 20-second input floor');
    assert.equal(created.verifiedDuration, undefined, 'ABC declared length is not presented as measured audio duration');
    assert.equal(created.abcSha256, hash(abc));
    assert.equal(created.scoreSha256, 'a'.repeat(64));
    assert.equal((await (await post()).json()).id, created.id);
    const aliasId = randomUUID();
    const aliasResponse = await post({ requestId: aliasId });
    const aliasResult = await aliasResponse.json();
    assert.equal(aliasResponse.status, 202, `alias request failed: ${JSON.stringify(aliasResult)}`);
    assert.equal(aliasResult.id, created.id, `unexpected alias response: ${JSON.stringify(aliasResult)}`);
    assert.equal((await (await fetch(`${origin}/api/music/requests/${aliasId}`)).json()).id, created.id);
    assert.equal((await fetch(`${origin}/api/suno/requests/${aliasId}`)).status, 404);
    assert.equal((await fetch(`${origin}/api/suno/jobs/${created.id}`)).status, 404);
    for (const fields of [{ scoreAbc: abc + '\n', abcSha256: hash(abc + '\n') }, { scoreSha256: 'b'.repeat(64) }, { seed: '43' }]) {
      const conflict = await post(fields);
      assert.equal(conflict.status, 409);
      assert.equal((await conflict.json()).code, 'REQUEST_ID_CONFLICT');
    }

    const sunoForm = () => {
      const form = new FormData();
      form.append('reference', new File([makePcm16Wav({ duration: 4 })], 'ref.wav', { type: 'audio/wav' }));
      form.append('projectId', 'same-project'); form.append('projectName', 'Native score');
      form.append('prompt', 'complete instrumental score'); form.append('videoDuration', '4');
      return form;
    };
    const collision = sunoForm(); collision.append('requestId', requestId);
    assert.equal((await fetch(`${origin}/api/music/jobs`, { method: 'POST', headers: { Origin: origin }, body: collision })).status, 409);
    const sunoResponse = await fetch(`${origin}/api/suno/jobs`, { method: 'POST', headers: { Origin: origin }, body: sunoForm() });
    assert.equal(sunoResponse.status, 202);
    const suno = await sunoResponse.json();
    assert.equal(suno.provider, 'suno');
    assert.notEqual(suno.id, created.id);
    release();
    const completed = await waitFor(created.id, 'completed');
    await waitFor(suno.id, 'completed');
    assert.equal(completed.candidateCount, 1);
    assert.deepEqual(completed.generationAudit, { truncated: false, frames: 100, durationSeconds: 4, abcSha256: hash(abc) });
    assert.equal(yueRuns, 1);
    assert.equal(sunoRuns, 1);
    assert.equal(captured[0].seed, 42);
    const audio = await fetch(`${origin}/api/music/jobs/${created.id}/audio`);
    assert.equal(audio.status, 200);
    assert.equal(audio.headers.get('content-type'), 'audio/wav');
    assert.equal(Buffer.from(await audio.arrayBuffer()).toString('ascii', 0, 4), 'RIFF');
    assert.equal((await fetch(`${origin}/api/music/jobs/${suno.id}/audio`)).status, 200);
    assert.equal((await fetch(`${origin}/api/suno/jobs/${suno.id}/audio`)).status, 200);
    assert.equal((await (await post()).json()).id, created.id, 'completed request recovery cannot start a new compute');
    assert.equal(yueRuns, 1);
    const saved = JSON.parse(await fs.readFile(path.join(dataRoot, created.id, 'job.json'), 'utf8'));
    assert.equal(saved.attempted, true);
    assert.equal(saved.receipt.abcSha256, hash(abc));
    assert.equal(saved.receipt.secret, undefined);
    assert.deepEqual(saved.generationAudit, completed.generationAudit);
    assert.equal(await fs.readFile(path.join(dataRoot, created.id, 'score.abc'), 'utf8'), abc);
    assert.equal(saved.scoreAbc, undefined, 'source text is stored once in the dedicated ABC file');
    assert.equal(JSON.stringify(completed).includes(dataRoot), false);

    const failed = await (await post({ requestId: randomUUID(), prompt: 'before' })).json();
    const failedStatus = await waitFor(failed.id, 'failed');
    assert.match(failedStatus.message, /schema rejected before compute/);
    assert.equal(failedStatus.message.includes('private'), false);
    const uncertainId = randomUUID();
    const uncertain = await (await post({ requestId: uncertainId, prompt: 'after' })).json();
    const unknown = await waitFor(uncertain.id, 'unknown');
    assert.match(unknown.message, /YuE2/);
    assert.match(unknown.message, /connection lost after compute reserved/);
    assert.equal((await (await post({ requestId: uncertainId, prompt: 'after' })).json()).id, unknown.id);
    assert.equal(yueRuns, 3, 'a compute with an uncertain receipt is not automatically repeated');
    for (const prompt of ['missing-audit', 'wrong-audit-source']) {
      const rejected = await (await post({ requestId: randomUUID(), prompt })).json();
      const result = await waitFor(rejected.id, 'unknown');
      assert.match(result.message, /原生生成审计/);
      assert.equal(result.candidateCount, undefined);
    }
    const capped = await (await post({ requestId: randomUUID(), prompt: 'capped' })).json();
    const cappedResult = await waitFor(capped.id, 'completed');
    assert.equal(cappedResult.generationAudit.truncated, true, 'a known capped result remains visibly marked for the UI to reject');
  } finally {
    release();
    await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(path.resolve(dataRoot)), path.resolve(os.tmpdir()));
    assert.match(path.basename(dataRoot), /^mupu-yue-api-/);
    await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});

test('serializes durable saves so a delayed older snapshot cannot overwrite a request alias', async () => {
  const sourceFile = path.join(__dirname, '..', 'src', 'suno-jobs.cjs');
  const source = await fs.readFile(sourceFile, 'utf8');
  const files = new Map();
  const writes = [];
  let releaseFirst, firstStarted;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const started = new Promise(resolve => { firstStarted = resolve; });
  let renames = 0;
  const fakeFs = {
    writeFile: async (file, text) => { writes.push(text); files.set(file, text); },
    rename: async (from, to) => {
      if (++renames === 1) { firstStarted(); await firstGate; }
      files.set(to, files.get(from)); files.delete(from);
    },
    unlink: async file => { files.delete(file); },
  };
  // Isolate the persistence function with controlled I/O. No HTTP listener or
  // real job data is needed to reproduce two saves finishing in reverse order.
  const scopedRequire = require('node:module').createRequire(sourceFile);
  const sandbox = { require: name => name === 'node:fs/promises' ? fakeFs : scopedRequire(name), module: { exports: {} } };
  require('node:vm').runInNewContext(`${source}\nmodule.exports.testSave = save;`, sandbox, { filename: sourceFile });
  const save = sandbox.module.exports.testSave;
  const job = { workDir: path.join(os.tmpdir(), 'mupu-controlled-save'), id: randomUUID(), stage: 'older', requestIds: ['original'] };
  const first = save(job);
  await started;
  job.stage = 'newer'; job.requestIds.push('alias');
  const second = save(job);
  await new Promise(setImmediate);
  const writesBeforeRelease = writes.length;
  releaseFirst();
  await Promise.all([first, second]);
  assert.equal(writesBeforeRelease, 1, 'a second durable write must wait for the previous rename');
  const persisted = JSON.parse(files.get(path.join(job.workDir, 'job.json')));
  assert.equal(persisted.stage, 'newer');
  assert.deepEqual(persisted.requestIds, ['original', 'alias']);
});
