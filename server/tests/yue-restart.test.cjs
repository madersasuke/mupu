'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { configureSuno, handleSunoRequest } = require('../src/suno-jobs.cjs');

test('YuE2 restart resumes untouched scores and never replays interrupted or corrupted compute', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-restart-'));
  const interrupted = randomUUID(), untouched = randomUUID(), corrupted = randomUUID();
  const requestId = randomUUID();
  const score = 'X:1\nM:4/4\nL:1/8\nK:Dm\nV:Vocal\nz8|\nV:Ins\nD8|\n';
  const inputSha256 = createHash('sha256').update(score).digest('hex');
  const called = [];
  try {
    for (const [id, status, attempted] of [[interrupted, 'running', true], [untouched, 'queued', false], [corrupted, 'queued', false]]) {
      const dir = path.join(root, id);
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, 'score.abc'), id === corrupted ? score + 'changed' : score);
      await fs.writeFile(path.join(dir, 'prompt.txt'), 'instrumental');
      await fs.writeFile(path.join(dir, 'job.json'), JSON.stringify({
        id, provider: 'yue2', mode: 'score', status, attempted, projectId: 'p-1', projectName: 'score', prompt: 'instrumental',
        videoDuration: 4, inputSha256, scoreSha256: 'a'.repeat(64), fingerprint: id,
        requestIds: id === interrupted ? [requestId] : [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }));
    }
    await configureSuno({ dataRoot: root, runJob: async () => assert.fail('Suno runner cannot execute a native score'),
      runYueJob: async (job, update) => {
        called.push(job.id);
        assert.equal(job.scoreAbc, score);
        assert.equal(job.abcSha256, inputSha256);
        await update({ attempted: true, receipt: { taskId: 'persisted-yue-task' } });
        const audio = path.join(job.workDir, 'finished.mp3');
        await fs.writeFile(audio, 'ID3finished');
        return { path: audio, generationAudit: { truncated: false, frames: 100, durationSeconds: 4, abcSha256: inputSha256 } };
      },
    });
    for (let i = 0; i < 100; i++) {
      const done = JSON.parse(await fs.readFile(path.join(root, untouched, 'job.json'), 'utf8'));
      const bad = JSON.parse(await fs.readFile(path.join(root, corrupted, 'job.json'), 'utf8'));
      if (done.status === 'completed' && bad.status === 'failed') break;
      if (i === 99) assert.fail('recovered queue did not settle');
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.deepEqual(called, [untouched]);
    const get = pathname => handleSunoRequest(new Request('http://127.0.0.1:1234' + pathname), pathname);
    const uncertain = await (await get(`/api/music/requests/${requestId}`)).json();
    assert.equal(uncertain.id, interrupted);
    assert.equal(uncertain.provider, 'yue2');
    assert.equal(uncertain.status, 'unknown');
    assert.equal(uncertain.abcSha256, inputSha256);
    const bad = JSON.parse(await fs.readFile(path.join(root, corrupted, 'job.json'), 'utf8'));
    assert.equal(bad.attempted, false);
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^mupu-yue-restart-/);
    await fs.rm(root, { recursive: true, force: true });
  }
});
