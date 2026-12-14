const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { configureSuno, handleApi } = require('../dist/api.cjs');
const { makePcm16Wav } = require('./fixtures/wav.cjs');

const wav = makePcm16Wav();

async function waitFor(origin, id, status) {
  for (let i = 0; i < 100; i++) {
    const response = await fetch(`${origin}/api/suno/jobs/${id}`);
    const job = await response.json();
    if (job.status === status) return job;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error(`job ${id} did not reach ${status}`);
}

test('Suno jobs persist inputs, dedupe pending work, and serve the completed audio', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-suno-test-'));
  let origin;
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  let active = 0, maxActive = 0, calls = 0;
  await configureSuno({ dataRoot, runJob: async (job, update) => {
    calls++;
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      assert.equal((await fs.readFile(job.referencePath)).subarray(0, 4).toString(), 'RIFF');
      assert.equal(job.videoDuration, 1);
      assert.equal(job.verifiedDuration, 1);
      assert.equal(await fs.readFile(job.promptPath, 'utf8'), job.prompt);
      await update({ stage: 'submit', message: '已进入提交阶段。', attempted: true, receipt: { taskId: 'task-123', attemptId: 'attempt-1', uploadAttemptId: 'upload-1', generationAttemptId: 'generation-1', draftSha256: 'a'.repeat(64), requestId: 'request-1', stage: 'upload\ncomplete', secret: 'discard-this', screenshotPath: 'C:\\sensitive.png' } });
      if (job.prompt === 'first') await firstGate;
      const audioPath = path.join(job.workDir, 'download.mp3');
      await fs.writeFile(audioPath, Buffer.from('ID3test-audio'));
      return { audioPath, filename: 'Suno 测试.mp3' };
    } finally { active--; }
  } });
  const server = createServer(async (req, res) => {
    if (!await handleApi(req, res, origin)) { res.writeHead(404); res.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  const post = async prompt => {
    const form = new FormData();
    form.append('reference', new File([wav], 'source.wav', { type: 'audio/wav' }));
    form.append('prompt', prompt);
    form.append('projectId', 'project-1');
    form.append('projectName', '测试项目');
    form.append('videoDuration', '1');
    const response = await fetch(origin + '/api/suno/jobs', { method: 'POST', headers: { Origin: origin }, body: form });
    assert.equal(response.status, 202);
    return response.json();
  };
  try {
    const first = await post('first');
    assert.equal(first.verifiedDuration, 1);
    await waitFor(origin, first.id, 'running');
    const duplicate = await post('first');
    assert.equal(duplicate.id, first.id);
    const second = await post('second');
    assert.notEqual(second.id, first.id);
    const record = JSON.parse(await fs.readFile(path.join(dataRoot, first.id, 'job.json'), 'utf8'));
    assert.equal(record.attempted, true);
    assert.equal(record.videoDuration, 1);
    assert.equal(record.verifiedDuration, 1);
    assert.equal(record.receipt.taskId, 'task-123');
    assert.deepEqual(Object.keys(record.receipt).sort(), ['attemptId', 'draftSha256', 'generationAttemptId', 'requestId', 'stage', 'taskId', 'uploadAttemptId']);
    assert.equal(record.receipt.stage, 'upload complete');
    assert.equal(JSON.stringify(record).includes('discard-this'), false);
    releaseFirst();
    const completed = await waitFor(origin, first.id, 'completed');
    assert.equal(completed.verifiedDuration, 1);
    await waitFor(origin, second.id, 'completed');
    assert.equal(calls, 2);
    assert.equal(maxActive, 1);
    const audio = await fetch(`${origin}/api/suno/jobs/${first.id}/audio`);
    assert.equal(audio.status, 200);
    assert.equal(audio.headers.get('content-type'), 'audio/mpeg');
    assert.equal(Buffer.from(await audio.arrayBuffer()).toString(), 'ID3test-audio');
  } finally {
    releaseFirst();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dataRoot, { recursive: true, force: true });
  }
});
