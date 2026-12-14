const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { configureSuno, handleApi } = require('../dist/api.cjs');
const { makePcm16Wav } = require('./fixtures/wav.cjs');

test('one Suno submission preserves both generated candidates for comparison', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-suno-pair-'));
  let origin;
  let calls = 0;
  await configureSuno({ dataRoot, runJob: async job => {
    calls++;
    const first = path.join(job.workDir, 'first.mp3');
    const second = path.join(job.workDir, 'second.mp3');
    await fs.writeFile(first, Buffer.from('ID3first'));
    await fs.writeFile(second, Buffer.from('ID3second'));
    return { candidates: [
      { path: first, filename: '第一首.mp3', title: 'A' },
      { path: second, filename: '第二首.mp3', title: 'B' },
    ] };
  } });
  const server = createServer(async (req, res) => {
    if (!await handleApi(req, res, origin)) { res.writeHead(404); res.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const wav = makePcm16Wav();
    const form = new FormData();
    form.append('reference', new File([wav], 'reference.wav', { type: 'audio/wav' }));
    form.append('prompt', '纯音乐，按画面节奏。');
    form.append('projectId', 'pair-test');
    form.append('projectName', '候选对比');
    form.append('videoDuration', '1');
    const created = await fetch(`${origin}/api/suno/jobs`, { method: 'POST', headers: { Origin: origin }, body: form });
    assert.equal(created.status, 202);
    const { id } = await created.json();
    let job;
    for (let attempt = 0; attempt < 100; attempt++) {
      job = await (await fetch(`${origin}/api/suno/jobs/${id}`)).json();
      if (job.status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.equal(job.status, 'completed');
    assert.equal(job.candidateCount, 2);
    assert.equal(calls, 1);
    const first = await fetch(`${origin}/api/suno/jobs/${id}/audio`);
    const second = await fetch(`${origin}/api/suno/jobs/${id}/audio/1`);
    assert.equal((await first.arrayBuffer()).byteLength, 8);
    assert.equal(Buffer.from(await second.arrayBuffer()).toString(), 'ID3second');
    assert.equal((await fetch(`${origin}/api/suno/jobs/${id}/audio/2`)).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dataRoot, { recursive: true, force: true });
  }
});
