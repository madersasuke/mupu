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

test('client request ID recovers a job after a lost POST response without paying again', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-suno-request-'));
  let origin;
  let calls = 0;
  let runnerRequestId;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await configureSuno({ dataRoot, supportedModes: ['prompt-only', 'arrange-draft'], runJob: async job => {
    calls++;
    runnerRequestId = job.requestId;
    await gate;
    const audioPath = path.join(job.workDir, 'result.mp3');
    await fs.writeFile(audioPath, 'ID3recovered');
    return { audioPath, filename: 'result.mp3' };
  } });
  const server = createServer(async (request, response) => {
    if (!await handleApi(request, response, origin)) { response.writeHead(404); response.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  const requestId = randomUUID();
  const aliasId = randomUUID();
  const original = makePcm16Wav({ duration: 24 });
  const changed = Buffer.from(original);
  changed[changed.length - 1] = 1;
  const post = async (id, bytes = original, scoreSha256 = 'a'.repeat(64)) => {
    const form = new FormData();
    form.append('mode', 'arrange-draft');
    form.append('requestId', id);
    form.append('draftSong', new File([bytes], 'draft.wav', { type: 'audio/wav' }));
    form.append('draftSha256', createHash('sha256').update(bytes).digest('hex'));
    form.append('scoreSha256', scoreSha256);
    form.append('prompt', 'keep the complete score');
    form.append('projectId', 'recovery-test');
    form.append('projectName', 'recovery');
    form.append('videoDuration', '24');
    return fetch(`${origin}/api/suno/jobs`, { method: 'POST', headers: { Origin: origin }, body: form });
  };
  try {
    const missing = await fetch(`${origin}/api/suno/requests/${requestId}`);
    assert.equal(missing.status, 404);

    const accepted = await post(requestId);
    assert.equal(accepted.status, 202);
    // Simulate a client that never received or parsed the accepted response.
    const recovered = await (await fetch(`${origin}/api/suno/requests/${requestId}`)).json();
    assert.equal(recovered.mode, 'arrange-draft');
    assert.equal(recovered.scoreSha256, 'a'.repeat(64));
    assert.ok(recovered.id);
    assert.equal((await (await post(requestId)).json()).id, recovered.id);
    const conflict = await post(requestId, changed);
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, 'REQUEST_ID_CONFLICT');
    const changedScore = await post(requestId, original, 'b'.repeat(64));
    assert.equal(changedScore.status, 409, 'same WAV with changed score cannot reuse a paid request ID');

    // An identical job with another request ID gets a durable lookup alias.
    assert.equal((await (await post(aliasId)).json()).id, recovered.id);
    assert.equal((await (await fetch(`${origin}/api/suno/requests/${aliasId}`)).json()).id, recovered.id);
    assert.equal(calls, 1);
    assert.equal(runnerRequestId, requestId);
    const record = JSON.parse(await fs.readFile(path.join(dataRoot, recovered.id, 'job.json'), 'utf8'));
    assert.deepEqual(record.requestIds, [requestId, aliasId]);
    release();
    for (let attempt = 0; attempt < 100; attempt++) {
      const status = await (await fetch(`${origin}/api/suno/requests/${requestId}`)).json();
      if (status.status === 'completed') break;
      if (attempt === 99) assert.fail('recovered job did not finish');
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.equal(calls, 1);
  } finally {
    release();
    await new Promise(resolve => server.close(resolve));
    const resolved = path.resolve(dataRoot);
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('mupu-suno-request-')) {
      await fs.rm(resolved, { recursive: true, force: true });
    }
  }
});
