'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { configureSuno, handleApi } = require('../dist/api.cjs');
const { makePcm16Wav } = require('./fixtures/wav.cjs');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('complete draft is exclusive, duration and SHA verified, and duplicate submissions share one job', async () => {
  const dataRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-suno-draft-')));
  let origin;
  let runs = 0;
  let captured;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await configureSuno({ dataRoot, supportedModes: ['prompt-only', 'arrange-draft'], runJob: async job => {
    runs++;
    captured = job;
    await gate;
    const audioPath = path.join(job.workDir, 'result.mp3');
    await fs.writeFile(audioPath, 'ID3draft-test');
    return { audioPath, filename: 'result.mp3' };
  } });
  const server = createServer(async (request, response) => {
    if (!await handleApi(request, response, origin)) { response.writeHead(404); response.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  const draft = makePcm16Wav({ duration: 24, sampleRate: 8000, channels: 2 });
  const scoreSha256 = 'a'.repeat(64);
  const post = async ({ bytes = draft, declaredHash = sha256(bytes), scoreHash = scoreSha256, duration = '24', includeReference = false, mode = 'arrange-draft' } = {}) => {
    const form = new FormData();
    form.append('mode', mode);
    form.append('draftSong', new File([bytes], 'complete-draft.wav', { type: 'audio/wav' }));
    form.append('draftSha256', declaredHash);
    if (scoreHash !== null) form.append('scoreSha256', scoreHash);
    if (includeReference) form.append('reference', new File([bytes], 'motion.wav', { type: 'audio/wav' }));
    form.append('prompt', '保留上传完整曲目的结构，仅增加纯器乐伴奏。');
    form.append('projectId', 'draft-mode-test');
    form.append('projectName', '完整草稿');
    form.append('videoDuration', duration);
    return fetch(`${origin}/api/suno/jobs`, { method: 'POST', headers: { Origin: origin }, body: form });
  };
  try {
    assert.equal((await post({ includeReference: true })).status, 400);
    const tooShort = await post({ duration: '19.9' });
    assert.equal(tooShort.status, 422);
    assert.equal((await tooShort.json()).code, 'DRAFT_DURATION_OUT_OF_RANGE');
    const tooShortWav = await post({ bytes: makePcm16Wav({ duration: 19.98, sampleRate: 8000, channels: 2 }), duration: '20' });
    assert.equal(tooShortWav.status, 422);
    assert.equal((await tooShortWav.json()).code, 'DRAFT_DURATION_OUT_OF_RANGE');
    assert.equal((await post({ scoreHash: null })).status, 400);
    const invalidScoreHash = await post({ scoreHash: 'invalid' });
    assert.equal(invalidScoreHash.status, 400);
    assert.equal((await invalidScoreHash.json()).code, 'INVALID_SCORE_HASH');
    const wrongHash = await post({ declaredHash: '0'.repeat(64) });
    assert.equal(wrongHash.status, 422);
    assert.equal((await wrongHash.json()).code, 'DRAFT_HASH_MISMATCH');
    const wrongDuration = await post({ duration: '24.1' });
    assert.equal(wrongDuration.status, 422);
    assert.equal((await wrongDuration.json()).code, 'DRAFT_DURATION_MISMATCH');
    assert.equal((await post({ bytes: Buffer.from('RIFF....WAVE') })).status, 415);
    assert.equal((await post({ mode: 'prompt-only' })).status, 400);
    assert.equal(runs, 0);

    const createdResponse = await post();
    assert.equal(createdResponse.status, 202);
    const created = await createdResponse.json();
    assert.equal(created.mode, 'arrange-draft');
    assert.equal(created.verifiedDuration, 24);
    assert.equal(created.draftSha256, sha256(draft));
    assert.equal(created.scoreSha256, scoreSha256);
    assert.equal((await post()).status, 202);
    const duplicate = await (await post()).json();
    assert.equal(duplicate.id, created.id);
    const textForm = new FormData();
    textForm.append('mode', 'prompt-only');
    textForm.append('reference', new File([draft], 'motion.wav', { type: 'audio/wav' }));
    textForm.append('prompt', '保留上传完整曲目的结构，仅增加纯器乐伴奏。');
    textForm.append('projectId', 'draft-mode-test');
    textForm.append('projectName', '完整草稿');
    textForm.append('videoDuration', '24');
    const textResponse = await fetch(`${origin}/api/suno/jobs`, { method: 'POST', headers: { Origin: origin }, body: textForm });
    assert.equal(textResponse.status, 202);
    const textJob = await textResponse.json();
    assert.notEqual(textJob.id, created.id, 'same WAV under a different mode is a separate job');
    assert.equal(runs, 1);
    assert.equal(captured.mode, 'arrange-draft');
    assert.equal(captured.draftSha256, sha256(draft));
    assert.equal(captured.scoreSha256, scoreSha256);
    assert.equal(captured.referencePath, undefined);
    assert.equal(captured.draftSongPath, path.join(dataRoot, created.id, 'draft-song.wav'));
    assert.deepEqual(await fs.readFile(captured.draftSongPath), draft);
    await assert.rejects(fs.stat(path.join(dataRoot, created.id, 'reference.wav')), { code: 'ENOENT' });
    const saved = JSON.parse(await fs.readFile(path.join(dataRoot, created.id, 'job.json'), 'utf8'));
    assert.equal(saved.mode, 'arrange-draft');
    assert.equal(saved.draftSha256, sha256(draft));
    assert.equal(saved.scoreSha256, scoreSha256);

    release();
    for (let attempt = 0; attempt < 100; attempt++) {
      const status = await (await fetch(`${origin}/api/suno/jobs/${created.id}`)).json();
      if (status.status === 'completed') {
        assert.equal(status.mode, 'arrange-draft');
        assert.equal(status.draftSha256, sha256(draft));
        assert.equal(status.scoreSha256, scoreSha256);
        break;
      }
      if (attempt === 99) assert.fail('draft job did not finish');
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    for (let attempt = 0; attempt < 100; attempt++) {
      const status = await (await fetch(`${origin}/api/suno/jobs/${textJob.id}`)).json();
      if (status.status === 'completed') break;
      if (attempt === 99) assert.fail('prompt-only job did not finish');
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.equal(runs, 2);
  } finally {
    release();
    await new Promise(resolve => server.close(resolve));
    const resolved = await fs.realpath(dataRoot);
    if (path.dirname(resolved) === await fs.realpath(os.tmpdir()) && path.basename(resolved).startsWith('mupu-suno-draft-')) {
      await fs.rm(resolved, { recursive: true, force: true });
    }
  }
});
