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

test('draft mode stays disabled until the browser runner explicitly opts in', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-suno-draft-disabled-'));
  let origin;
  let runs = 0;
  await configureSuno({ dataRoot, runJob: async () => { runs++; throw new Error('runner must not start'); } });
  const server = createServer(async (request, response) => {
    if (!await handleApi(request, response, origin)) { response.writeHead(404); response.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const draft = makePcm16Wav({ duration: 24 });
    const form = new FormData();
    form.append('mode', 'arrange-draft');
    form.append('draftSong', new File([draft], 'complete-draft.wav', { type: 'audio/wav' }));
    form.append('draftSha256', createHash('sha256').update(draft).digest('hex'));
    form.append('prompt', 'add accompaniment');
    form.append('projectId', 'draft-disabled-test');
    form.append('projectName', '草稿');
    form.append('videoDuration', '24');
    const response = await fetch(`${origin}/api/suno/jobs`, { method: 'POST', headers: { Origin: origin }, body: form });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'SUNO_MODE_UNAVAILABLE');
    assert.equal(runs, 0);
    assert.deepEqual(await fs.readdir(dataRoot), []);
  } finally {
    await new Promise(resolve => server.close(resolve));
    const resolved = path.resolve(dataRoot);
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('mupu-suno-draft-disabled-')) {
      await fs.rm(resolved, { recursive: true, force: true });
    }
  }
});
