const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { configureSuno, SunoUnknownError } = require('../dist/api.cjs');

test('restart leaves attempted work unknown and resumes only never-attempted queue', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-suno-restart-'));
  const interrupted = randomUUID(), untouched = randomUUID();
  for (const [id, status, attempted] of [[interrupted, 'running', true], [untouched, 'queued', false]]) {
    const dir = path.join(dataRoot, id);
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'reference.wav'), 'RIFF....WAVE');
    await fs.writeFile(path.join(dir, 'prompt.txt'), 'score');
    await fs.writeFile(path.join(dir, 'job.json'), JSON.stringify({
      id, status, attempted, projectId: 'project-1', projectName: 'project', prompt: 'score',
      fingerprint: id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }));
  }
  const called = [];
  try {
    await configureSuno({ dataRoot, runJob: async (job, update) => {
      called.push(job.id);
      await update({ attempted: true });
      const audio = path.join(job.workDir, 'result.mp3');
      await fs.writeFile(audio, 'ID3audio');
      return { path: audio, filename: 'result.mp3' };
    } });
    for (let i = 0; i < 100; i++) {
      const status = JSON.parse(await fs.readFile(path.join(dataRoot, untouched, 'job.json'), 'utf8')).status;
      if (status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    const uncertain = JSON.parse(await fs.readFile(path.join(dataRoot, interrupted, 'job.json'), 'utf8'));
    const completed = JSON.parse(await fs.readFile(path.join(dataRoot, untouched, 'job.json'), 'utf8'));
    assert.equal(uncertain.status, 'unknown');
    assert.equal(completed.status, 'completed');
    assert.deepEqual(called, [untouched]);
    assert.equal(new SunoUnknownError().code, 'UNKNOWN_SUBMISSION');
  } finally { await fs.rm(dataRoot, { recursive: true, force: true }); }
});
