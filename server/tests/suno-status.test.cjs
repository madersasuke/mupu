const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { configureSuno, reconcileSunoJob, handleApi } = require('../dist/api.cjs');
const { makePcm16Wav } = require('./fixtures/wav.cjs');

test('Suno rejects foreign origin and preserves failed versus uncertain attempts', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-suno-status-'));
  let browserRuns = 0;
  await configureSuno({ dataRoot, runJob: async (job, update) => {
    browserRuns++;
    if (job.prompt === 'before') throw Error('definite pre-submit failure');
    if (job.prompt === 'encoding') throw Object.assign(Error('private-process-output'),{code:'SUNO_SCRIPT_ENCODING'});
    await update({ attempted: true, stage: 'submit' });
    throw Error('network lost after click');
  } });
  let origin;
  const server = createServer(async (req, res) => {
    if (!await handleApi(req, res, origin)) { res.writeHead(404); res.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  const post = async (prompt, requestOrigin, file = new File([makePcm16Wav()], 'ref.wav', { type: 'audio/wav' })) => {
    const form = new FormData();
    form.append('reference', file);
    form.append('prompt', prompt);
    form.append('projectId', 'p-1');
    form.append('projectName', 'Project');
    form.append('videoDuration', '1');
    return fetch(origin + '/api/suno/jobs', { method: 'POST', headers: { Origin: requestOrigin }, body: form });
  };
  const finished = async (id, status) => {
    for (let i = 0; i < 100; i++) {
      const job = await (await fetch(`${origin}/api/suno/jobs/${id}`)).json();
      if (job.status === status) return job;
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    throw Error(`did not reach ${status}`);
  };
  try {
    const foreign = await post('before', 'https://example.com');
    assert.equal(foreign.status, 403);
    assert.equal((await foreign.json()).code, 'ORIGIN_REJECTED');
    const invalid = await post('before', origin, new File(['not-a-wav'], 'ref.wav', { type: 'audio/wav' }));
    assert.equal(invalid.status, 415);
    const before = await (await post('before', origin)).json();
    const definite=await finished(before.id, 'failed');
    assert.doesNotMatch(definite.message,/检查登录状态/);
    const encoding=await (await post('encoding',origin)).json();
    const encodingFailed=await finished(encoding.id,'failed');
    assert.match(encodingFailed.message,/字符编码错误/);
    assert.doesNotMatch(encodingFailed.message,/private-process-output|检查登录状态/);
    assert.equal(JSON.parse(await fs.readFile(path.join(dataRoot,encoding.id,'job.json'),'utf8')).attempted,false);
    const after = await (await post('after', origin)).json();
    await finished(after.id, 'unknown');
    const retry = await (await post('after', origin)).json();
    assert.equal(retry.id, after.id);
    const ledger = JSON.parse(await fs.readFile(path.join(dataRoot, after.id, 'job.json'), 'utf8'));
    assert.equal(ledger.attempted, true);
    assert.equal(ledger.status, 'unknown');
    await assert.rejects(reconcileSunoJob({ id: before.id, audioPath: path.join(dataRoot, 'missing.mp3') }), { code: 'RECOVERY_NOT_ALLOWED' });
    await assert.rejects(reconcileSunoJob({ id: after.id, audioPath: 'relative.mp3' }), { code: 'LOCAL_AUDIO_REQUIRED' });
    await assert.rejects(reconcileSunoJob({ id: after.id, audioPath: '\\\\server\\share\\song.mp3' }), { code: 'LOCAL_AUDIO_REQUIRED' });
    const invalidAudio = path.join(dataRoot, 'not-audio.mp3');
    await fs.writeFile(invalidAudio, 'not audio');
    await assert.rejects(reconcileSunoJob({ id: after.id, audioPath: invalidAudio }), { code: 'INVALID_AUDIO' });
    assert.equal((await (await fetch(`${origin}/api/suno/jobs/${after.id}`)).json()).status, 'unknown');

    const recoveredAudio = path.join(dataRoot, 'original-suno-song.mp3');
    const audioBytes = Buffer.from('ID3recovered-suno-audio');
    await fs.writeFile(recoveredAudio, audioBytes);
    const recovered = await reconcileSunoJob({ id: after.id, audioPath: recoveredAudio });
    assert.equal(recovered.status, 'completed');
    assert.equal(recovered.progress, 100);
    const audio = await fetch(`${origin}/api/suno/jobs/${after.id}/audio`);
    assert.equal(audio.status, 200);
    assert.deepEqual(Buffer.from(await audio.arrayBuffer()), audioBytes);
    assert.equal(browserRuns, 3, 'manual recovery must not call the browser runner');
    const restoredLedger = JSON.parse(await fs.readFile(path.join(dataRoot, after.id, 'job.json'), 'utf8'));
    assert.equal(restoredLedger.status, 'completed');
    assert.equal(restoredLedger.attempted, true);
    assert.ok(restoredLedger.reconciledAt);
    await assert.rejects(reconcileSunoJob({ id: after.id, audioPath: recoveredAudio }), { code: 'RECOVERY_NOT_ALLOWED' });
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dataRoot, { recursive: true, force: true });
  }
});
