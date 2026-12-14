'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { configureSuno, handleApi } = require('../dist/api.cjs');
const { parsePcm16Wav } = require('../src/wav-duration.cjs');
const { makePcm16Wav } = require('./fixtures/wav.cjs');

test('PCM WAV parser uses data frames and rejects malformed headers', () => {
  const wav = makePcm16Wav({ duration: 1.000125, sampleRate: 8000, channels: 2 });
  assert.deepEqual(parsePcm16Wav(wav), {
    durationSeconds: 1.000125, frames: 8001, sampleRate: 8000, channels: 2, bitsPerSample: 16,
  });
  const wrongSize = Buffer.from(wav);
  wrongSize.writeUInt32LE(36, 4);
  assert.throws(() => parsePcm16Wav(wrongSize), /INVALID_WAV/);
  const floatHeader = Buffer.from(wav);
  floatHeader.writeUInt16LE(3, 20);
  assert.throws(() => parsePcm16Wav(floatHeader), /INVALID_WAV/);
  assert.throws(() => parsePcm16Wav(wav.subarray(0, wav.length - 1)), /INVALID_WAV/);
});

test('Suno accepts sample tolerance and persists verified WAV duration; rejects mismatch before runner', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-suno-duration-'));
  let origin;
  let runs = 0;
  await configureSuno({ dataRoot, runJob: async job => {
    runs++;
    assert.equal(job.videoDuration, 1.04);
    assert.equal(job.verifiedDuration, 1);
    const audioPath = path.join(job.workDir, 'result.mp3');
    await fs.writeFile(audioPath, 'ID3duration-test');
    return { audioPath, filename: 'result.mp3' };
  } });
  const server = createServer(async (request, response) => {
    if (!await handleApi(request, response, origin)) { response.writeHead(404); response.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  async function post(videoDuration, wav = makePcm16Wav()) {
    const form = new FormData();
    form.append('reference', new File([wav], 'ref.wav', { type: 'audio/wav' }));
    form.append('prompt', 'duration validation');
    form.append('projectId', 'duration-test');
    form.append('projectName', 'duration test');
    if (videoDuration !== undefined) form.append('videoDuration', String(videoDuration));
    return fetch(`${origin}/api/suno/jobs`, { method: 'POST', headers: { Origin: origin }, body: form });
  }
  try {
    const missing = await post();
    assert.equal(missing.status, 400);
    const mismatch = await post(1.051);
    assert.equal(mismatch.status, 422);
    assert.equal((await mismatch.json()).code, 'REFERENCE_DURATION_MISMATCH');
    const bad = await post(1, Buffer.from('RIFF....WAVE'));
    assert.equal(bad.status, 415);
    assert.equal(runs, 0);

    const accepted = await post(1.04);
    assert.equal(accepted.status, 202);
    const created = await accepted.json();
    assert.equal(created.videoDuration, 1.04);
    assert.equal(created.verifiedDuration, 1);
    let status;
    for (let attempt = 0; attempt < 100; attempt++) {
      status = await (await fetch(`${origin}/api/suno/jobs/${created.id}`)).json();
      if (status.status === 'completed') {
        const saved = JSON.parse(await fs.readFile(path.join(dataRoot, created.id, 'job.json'), 'utf8'));
        if (saved.status === 'completed') break;
      }
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.equal(status.status, 'completed');
    assert.equal(status.videoDuration, 1.04);
    assert.equal(status.verifiedDuration, 1);
    assert.equal(runs, 1);
    const record = JSON.parse(await fs.readFile(path.join(dataRoot, created.id, 'job.json'), 'utf8'));
    assert.equal(record.videoDuration, 1.04);
    assert.equal(record.verifiedDuration, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    const resolved = path.resolve(dataRoot);
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('mupu-suno-duration-')) {
      await fs.rm(resolved, { recursive: true, force: true });
    }
  }
});
