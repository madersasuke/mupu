'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { configureSuno, handleSunoRequest } = require('../src/suno-jobs.cjs');

const hash = value => createHash('sha256').update(value).digest('hex');

test('checking an interrupted YuE task recovers its original result without relaunching inference', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-recovery-'));
  const complete = randomUUID(), missing = randomUUID(), mismatched = randomUUID(), stillUnknown = randomUUID();
  const requestId = randomUUID();
  const abc = 'X:1\nM:4/4\nL:1/8\nK:C\nV:Vocal\nz8|\nV:Ins\nC8|\n';
  const inputSha256 = hash(abc);
  const calls = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    for (const id of [complete, missing, mismatched, stillUnknown]) {
      const directory = path.join(root, id);
      await fs.mkdir(directory);
      const prompt = id === stillUnknown ? 'unknown original task' : 'instrumental';
      await fs.writeFile(path.join(directory, 'score.abc'), abc);
      await fs.writeFile(path.join(directory, 'prompt.txt'), prompt);
      const fingerprint = hash(['yue2', 'score', 'p-1', '4', prompt, inputSha256, 'a'.repeat(64), '42'].join('\0'));
      await fs.writeFile(path.join(directory, 'job.json'), JSON.stringify({ id, provider: 'yue2', mode: 'score', status: 'running', attempted: true,
        projectId: 'p-1', projectName: 'Original project', prompt, videoDuration: 4, inputSha256, scoreSha256: 'a'.repeat(64), seed: 42,
        fingerprint, requestIds: id === complete ? [requestId] : [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }));
      if (id !== missing) await fs.writeFile(path.join(directory, 'yue-remote-attempt.json'), JSON.stringify({
        id: id === mismatched ? randomUUID() : id, attempted: true, inputSha256: hash('adapter-verified-composite-input'),
      }));
    }
    await configureSuno({ dataRoot: root, runJob: async () => assert.fail('Suno cannot recover company jobs'),
      runYueJob: async (job, update) => {
        assert.equal(job.recoverOnly, true, 'recovery must be a separate adapter mode that forbids remote launch');
        assert.equal(job.scoreAbc, abc);
        assert.equal(job.abcSha256, inputSha256);
        assert.equal(job.scoreSha256, 'a'.repeat(64));
        assert.equal(job.seed, 42);
        calls.push(job.id);
        await update({ attempted: true, stage: 'read-original-result' });
        if (job.id === stillUnknown) throw Error('Original company result is still unavailable');
        assert.equal(job.id, complete);
        assert.equal(job.requestId, requestId);
        await gate;
        const output = path.join(job.workDir, 'original.mp3');
        await fs.writeFile(output, 'ID3original-completed-result');
        return { path: output, generationAudit: { truncated: false, frames: 100, durationSeconds: 4, abcSha256: inputSha256 } };
      },
    });
    const get = async pathname => handleSunoRequest(new Request('http://127.0.0.1:1234' + pathname), pathname);
    for (const id of [missing, mismatched]) {
      const response = await (await get(`/api/music/jobs/${id}`)).json();
      assert.equal(response.status, 'unknown');
    }
    assert.equal(calls.length, 0, 'missing or foreign receipt cannot authorize even a recovery execution');
    const recovered = await (await get(`/api/music/requests/${requestId}`)).json();
    assert.equal(recovered.id, complete);
    assert.ok(['queued', 'running'].includes(recovered.status));
    await Promise.all(Array.from({ length: 10 }, () => get(`/api/music/jobs/${complete}`)));
    for (let i = 0; i < 100 && !calls.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(calls, [complete], 'parallel status reads must share one active recovery');
    release();
    for (let i = 0; i < 100; i++) {
      const saved = JSON.parse(await fs.readFile(path.join(root, complete, 'job.json'), 'utf8'));
      if (saved.status === 'completed') {
        assert.deepEqual(saved.requestIds, [requestId]);
        assert.equal(saved.inputSha256, inputSha256);
        assert.equal(saved.scoreSha256, 'a'.repeat(64));
        assert.equal(saved.fingerprint, hash(['yue2', 'score', 'p-1', '4', 'instrumental', inputSha256, 'a'.repeat(64), '42'].join('\0')));
        assert.equal(saved.generationAudit.abcSha256, inputSha256);
        assert.ok(saved.recoveryFinishedAt);
        break;
      }
      if (i === 99) assert.fail('same task recovery did not persist a completed result');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal((await get(`/api/music/jobs/${complete}/audio`)).status, 200);
    assert.equal((await (await get(`/api/music/requests/${requestId}`)).json()).status, 'completed');
    assert.deepEqual(calls, [complete]);

    await get(`/api/music/jobs/${stillUnknown}`);
    for (let i = 0; i < 100; i++) {
      const saved = JSON.parse(await fs.readFile(path.join(root, stillUnknown, 'job.json'), 'utf8'));
      if (saved.status === 'unknown' && saved.recoveryFinishedAt) break;
      if (i === 99) assert.fail('unresolved recovery did not settle');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    for (let i = 0; i < 5; i++) assert.equal((await (await get(`/api/music/jobs/${stillUnknown}`)).json()).status, 'unknown');
    assert.deepEqual(calls, [complete, stillUnknown], 'automatic status polling can observe unresolved recovery without restarting it');
  } finally {
    release();
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^mupu-yue-recovery-/);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  }
});
