'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { configureSuno, handleSunoRequest, hasActiveMusicJobs } = require('../src/suno-jobs.cjs');

test('a verified missing remote task ends waiting, preserves its receipt and stays terminal on repeated reads/restart', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-missing-'));
  const id = randomUUID(), promptId = randomUUID();
  const abc = 'X:1\nM:4/4\nL:1/8\nK:C\nV:Ins\nC8|\n';
  const hash = s => createHash('sha256').update(s).digest('hex');
  const directory = path.join(root, id);
  let calls = 0;
  try {
    await fs.mkdir(directory);
    const receipt = { id, promptId, attempted: true, inputSha256: hash('composite-input') };
    await fs.writeFile(path.join(directory, 'yue-remote-attempt.json'), JSON.stringify(receipt));
    await fs.writeFile(path.join(directory, 'score.abc'), abc);
    await fs.writeFile(path.join(directory, 'prompt.txt'), 'instrumental');
    await fs.writeFile(path.join(directory, 'job.json'), JSON.stringify({
      id, provider: 'yue2', mode: 'score', status: 'running', attempted: true, projectId: 'test-project',
      prompt: 'instrumental', videoDuration: 4, inputSha256: hash(abc), scoreSha256: 'a'.repeat(64), seed: 42,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }));
    const config = { dataRoot: root, runJob: async () => assert.fail('No new Suno job'), runYueJob: async (job, update) => {
      assert.equal(job.recoverOnly, true);
      calls++;
      await update({ attempted: true, receipt });
      const error = new Error('No original prompt in queue or history');
      error.code = 'YUE_REMOTE_TASK_MISSING'; error.receipt = receipt;
      throw error;
    } };
    await configureSuno(config);
    const get = async () => (await handleSunoRequest(new Request('http://localhost/api/music/jobs/' + id), '/api/music/jobs/' + id)).json();
    await get();
    let result;
    for (let i = 0; i < 100; i++) {
      result = await get();
      if (result.status === 'failed') break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'remote_missing');
    assert.match(result.message, /原任务.*队列.*历史.*回执已保留/);
    assert.equal(result.progress, undefined);
    assert.equal(hasActiveMusicJobs(), false);
    for (let i = 0; i < 5; i++) assert.equal((await get()).status, 'failed');
    assert.equal(calls, 1);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, 'yue-remote-attempt.json'))), receipt);
    delete require.cache[require.resolve('../src/suno-jobs.cjs')];
    const restarted = require('../src/suno-jobs.cjs');
    await restarted.configureSuno(config);
    const afterRestart = await restarted.handleSunoRequest(new Request('http://localhost/api/music/jobs/' + id), '/api/music/jobs/' + id);
    assert.equal((await afterRestart.json()).status, 'failed');
    assert.equal(calls, 1, 'restart must not retry inference or restart a missing task');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
