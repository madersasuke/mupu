'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { configureSuno, handleApi } = require('../dist/api.cjs');
const { makePcm16Wav } = require('./fixtures/wav.cjs');

const abc = ['X:1', 'T:', 'M:4/4', 'L:1/32', 'Q:1/4=120',
  'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"',
  'V: Ins clef=treble name="Ins Melody" snm="Inst."', 'K:C', '% intro',
  'V: Vocal', '"Dm"z32|', 'V: Ins', 'C8D8E8F8|',
  '% outro', 'V: Vocal', '"Dm"z32|', 'V: Ins', 'G8A8c8z8|', ''].join('\n');
const hash = value => createHash('sha256').update(value).digest('hex');

test('saved native-score source remains bound to original generation, rejects tampering and never launches generation on GET', async t => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-score-source-test-'));
  let origin, yueRuns = 0, sunoRuns = 0;
  const style = 'Instrumental Chinese historical underscore, guqin and low strings, 120 BPM';
  await configureSuno({ dataRoot,
    runYueJob: async (job, update) => {
      yueRuns++;
      await update({ attempted: true, stage: 'reserved', receipt: { requestId: job.requestId, abcSha256: job.abcSha256 } });
      const file = path.join(job.workDir, 'native-source.wav');
      await fs.writeFile(file, makePcm16Wav({ duration: 4 }));
      return { candidates: [{ path: file }], generationAudit: { truncated: false, frames: 100, durationSeconds: 4, abcSha256: job.abcSha256 } };
    },
    runJob: async job => {
      sunoRuns++;
      const file = path.join(job.workDir, 'browser-source.mp3');
      await fs.writeFile(file, 'ID3synthetic-test-audio');
      return { path: file };
    },
  });
  const server = createServer(async (req, res) => {
    if (!await handleApi(req, res, origin)) { res.writeHead(404); res.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeIdleConnections?.();
    await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(path.resolve(dataRoot)), path.resolve(os.tmpdir()));
    assert.match(path.basename(dataRoot), /^mupu-score-source-test-/);
    await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  });
  const nativeForm = () => {
    const form = new FormData();
    for (const [key, value] of Object.entries({ provider: 'yue2', mode: 'score', requestId: randomUUID(),
      projectId: 'score-project-a', projectName: 'Score Source Test', videoDuration: '4',
      prompt: style, scoreAbc: abc, abcSha256: hash(abc), scoreSha256: 'a'.repeat(64), seed: '42' })) form.append(key, value);
    return form;
  };
  const post = form => fetch(`${origin}/api/music/jobs`, { method: 'POST', headers: { Origin: origin }, body: form });
  const wait = async id => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await fetch(`${origin}/api/music/jobs/${id}`);
      const data = await response.json();
      if (data.status === 'completed') return data;
      if (['failed', 'unknown'].includes(data.status)) assert.fail(`synthetic job rejected: ${JSON.stringify(data)}`);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('synthetic local job did not complete');
  };

  const created = await post(nativeForm());
  assert.equal(created.status, 202);
  const native = await created.json();
  await wait(native.id);
  assert.equal(yueRuns, 1);
  const endpoint = `${origin}/api/music/jobs/${native.id}/score`;
  const sourceResponse = await fetch(endpoint);
  assert.equal(sourceResponse.status, 200);
  assert.equal(sourceResponse.headers.get('cache-control'), 'no-store, private');
  const source = await sourceResponse.json();
  assert.deepEqual(source, { provider: 'yue2', jobId: native.id, scoreAbc: abc, abcSha256: hash(abc),
    stylePrompt: style, seed: 42, scoreDurationSeconds: 4 });
  assert.doesNotMatch(JSON.stringify(source), /workDir|api_key|Authorization|Bearer|native-source\.wav/);
  for (let index = 0; index < 3; index++) assert.equal((await fetch(endpoint)).status, 200);
  assert.equal(yueRuns, 1, 'reading saved source must not call native inference or recovery runner');
  assert.equal((await fetch(endpoint, { headers: { Origin: 'https://foreign.example' } })).status, 403);
  assert.equal((await fetch(endpoint, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await fetch(endpoint, { headers: { Origin: origin }, method: 'POST' })).status, 405);
  assert.equal(yueRuns, 1);

  const sunoForm = new FormData();
  sunoForm.append('reference', new File([makePcm16Wav({ duration: 4 })], 'reference.wav', { type: 'audio/wav' }));
  sunoForm.append('projectId', 'browser-project'); sunoForm.append('projectName', 'Browser source');
  sunoForm.append('videoDuration', '4'); sunoForm.append('prompt', 'Instrumental music');
  const browserCreated = await post(sunoForm);
  assert.equal(browserCreated.status, 202);
  const browser = await browserCreated.json();
  await wait(browser.id);
  const noScore = await fetch(`${origin}/api/music/jobs/${browser.id}/score`);
  assert.equal(noScore.status, 404);
  assert.equal((await noScore.json()).code, 'SCORE_NOT_FOUND');
  assert.equal(sunoRuns, 1);
  assert.equal(yueRuns, 1, 'Suno source lookup must not silently run conversion or YuE2');

  const scorePath = path.join(dataRoot, native.id, 'score.abc');
  await fs.writeFile(scorePath, abc.replace('C8D8', 'D8C8'));
  const tampered = await fetch(endpoint);
  assert.equal(tampered.status, 422);
  assert.equal((await tampered.json()).code, 'SCORE_HASH_MISMATCH');
  assert.equal(yueRuns, 1);
  await fs.writeFile(scorePath, abc);
  assert.equal((await fetch(endpoint)).status, 200);
  const missing = await fetch(`${origin}/api/music/jobs/${randomUUID()}/score`);
  assert.equal(missing.status, 404);
});
