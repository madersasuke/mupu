'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { makePcm16Wav } = require('./fixtures/wav.cjs');

const sourceAbc = 'X:1\nM:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:Vocal\nz8 z8 |]\nV:Ins\nC8 E8 |]\n';
const performedAbc = 'X:1\nM:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:Vocal\nz8 z8 z8 |]\nV:Ins\nC8 E8 G8 |]\n';
const hash = value => createHash('sha256').update(value).digest('hex');
const origin = 'http://127.0.0.1:1234';
const draft = makePcm16Wav({ duration: 4 });
const changedDraft = Buffer.from(draft);
changedDraft.writeInt16LE(1000, 44);
const scoreSha256 = 'a'.repeat(64);

function freshManager() {
  delete require.cache[require.resolve('../src/suno-jobs.cjs')];
  return require('../src/suno-jobs.cjs');
}

function form(overrides = {}) {
  const fields = { provider: 'yue2', mode: 'score', requestId: randomUUID(), scoreAbc: sourceAbc, abcSha256: hash(sourceAbc), scoreSha256,
    draftSong: new File([draft], 'draft.wav', { type: 'audio/wav' }), draftSha256: hash(draft),
    prompt: 'instrumental', projectId: 'cover-project', projectName: 'Cover project', videoDuration: '4', seed: '42', ...overrides };
  const value = new FormData();
  for (const [key, item] of Object.entries(fields)) if (item !== null) value.append(key, item);
  return value;
}

function client(manager) {
  return {
    post: (overrides = {}, settings = {}) => {
      const body = settings.form || form(overrides);
      const url = '/api/music/jobs';
      return manager.handleSunoRequest(new Request(origin + url, { method: 'POST', headers: { Origin: origin, ...settings.headers }, body }), url);
    },
    get: suffix => {
      const url = '/api/music/' + suffix;
      return manager.handleSunoRequest(new Request(origin + url), url);
    },
  };
}

async function waitSaved(root, id, status) {
  for (let i = 0; i < 100; i++) {
    const saved = JSON.parse(await fs.readFile(path.join(root, id, 'job.json'), 'utf8'));
    if (saved.status === status) return saved;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`job ${id} did not reach ${status}`);
}

function coverAudit(job) {
  return { jobId: job.id, draftSha256: job.draftSha256, scoreSha256: job.scoreSha256, sourceAbcSha256: job.abcSha256,
    abcSha256: hash(performedAbc), sourceDurationSeconds: 4, scoreDurationSeconds: 6, instrumentalOnlyVerified: true, melodyPreserved: true };
}

async function clearRoot(root) {
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
  assert.match(path.basename(root), /^mupu-yue-cover-/);
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
}

test('Cover accepts source ABC plus a bound PCM draft, exposes performed score, and resumes after restart without another compute', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-cover-'));
  const manager = freshManager();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let runs = 0;
  let captured;
  await manager.configureSuno({ dataRoot: root, runJob: async () => assert.fail('wrong provider'), runYueJob: async (job, update) => {
    runs++;
    captured = job;
    assert.equal(job.scoreAbc, sourceAbc);
    assert.equal(job.abcSha256, hash(sourceAbc));
    assert.equal(job.draftSha256, hash(draft));
    assert.deepEqual(await fs.readFile(job.draftSongPath), draft);
    await update({ attempted: true, stage: 'transcribe' });
    await gate;
    const result = path.join(job.workDir, 'runner-result.wav');
    await fs.writeFile(result, draft);
    return { path: result, scoreAbc: performedAbc, coverAudit: coverAudit(job), generationAudit: {
      truncated: false, frames: 100, durationSeconds: 4, abcSha256: hash(performedAbc),
    } };
  } });
  const api = client(manager);
  const requestId = randomUUID();
  try {
    const createdResponse = await api.post({ requestId });
    assert.equal(createdResponse.status, 202);
    const created = await createdResponse.json();
    assert.equal(created.draftSha256, hash(draft));
    assert.equal(created.abcSha256, hash(sourceAbc));
    assert.equal(created.verifiedDuration, 4);
    assert.equal(created.coverAudit, undefined);
    assert.equal((await api.get(`jobs/${created.id}/score`)).status, 409, 'an unfinished Cover cannot use the source score as its performed score');
    assert.equal((await (await api.post({ requestId })).json()).id, created.id);
    const alias = randomUUID();
    assert.equal((await (await api.post({ requestId: alias })).json()).id, created.id);
    const conflict = await api.post({ requestId, draftSong: new File([changedDraft], 'changed.wav'), draftSha256: hash(changedDraft) });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, 'REQUEST_ID_CONFLICT');
    release();
    const saved = await waitSaved(root, created.id, 'completed');
    assert.equal(runs, 1);
    assert.equal(saved.inputSha256, hash(sourceAbc));
    assert.equal(saved.coverAudit.abcSha256, hash(performedAbc));
    assert.equal(saved.generationAudit.abcSha256, hash(performedAbc));
    assert.equal(saved.fingerprint, hash(['yue2', 'score', 'cover-project', '4', 'instrumental', hash(sourceAbc), scoreSha256, '42', 'cover', hash(draft)].join('\0')));
    assert.equal(await fs.readFile(path.join(root, created.id, 'score.abc'), 'utf8'), sourceAbc);
    assert.equal(await fs.readFile(path.join(root, created.id, 'performed-score.abc'), 'utf8'), performedAbc);
    const completed = await (await api.get(`jobs/${created.id}`)).json();
    assert.deepEqual(completed.coverAudit, coverAudit(captured));
    assert.equal(completed.abcSha256, hash(sourceAbc));
    const actualScore = await (await api.get(`jobs/${created.id}/score`)).json();
    assert.equal(actualScore.scoreAbc, performedAbc);
    assert.equal(actualScore.abcSha256, hash(performedAbc));
    assert.equal(actualScore.scoreDurationSeconds, 6, 'transcription score duration may differ from the 4-second target');
    assert.equal((await api.get(`jobs/${created.id}/audio`)).status, 200);

    const restarted = freshManager();
    await restarted.configureSuno({ dataRoot: root, runJob: async () => assert.fail('wrong provider'), runYueJob: async () => assert.fail('completed task must not regenerate') });
    const recovered = client(restarted);
    assert.equal((await (await recovered.get(`requests/${alias}`)).json()).status, 'completed');
    assert.equal((await (await recovered.post({ requestId })).json()).id, created.id);
    assert.equal((await (await recovered.get(`jobs/${created.id}/score`)).json()).scoreDurationSeconds, 6);
    assert.equal((await recovered.post({ requestId, draftSong: new File([changedDraft], 'changed.wav'), draftSha256: hash(changedDraft) })).status, 409);

    await fs.writeFile(path.join(root, created.id, 'performed-score.abc'), performedAbc + 'changed');
    assert.notEqual((await recovered.get(`jobs/${created.id}/score`)).status, 200, 'score use rechecks its bytes');
    const damaged = freshManager();
    await damaged.configureSuno({ dataRoot: root, runJob: async () => assert.fail('wrong provider'), runYueJob: async () => assert.fail('corruption cannot trigger compute') });
    const corrupted = await (await client(damaged).get(`jobs/${created.id}`)).json();
    assert.equal(corrupted.status, 'unknown');
    assert.equal(corrupted.coverAudit, undefined);
    assert.equal(corrupted.generationAudit, undefined);
    assert.equal((await client(damaged).get(`jobs/${created.id}/audio`)).status, 409);
  } finally { release(); await clearRoot(root); }
});

test('Cover rejects missing paired fields, wrong PCM/hash/duration, and keeps same-origin and form limits', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-cover-'));
  const manager = freshManager();
  await manager.configureSuno({ dataRoot: root, runJob: async () => assert.fail('must not submit'), runYueJob: async () => assert.fail('must not submit') });
  const api = client(manager);
  try {
    const cases = [
      [{ draftSong: null }, 400, 'INVALID_INPUT_MODE'], [{ draftSha256: null }, 400, 'INVALID_INPUT_MODE'],
      [{ draftSha256: 'bad' }, 400, 'INVALID_DRAFT_HASH'], [{ draftSha256: '0'.repeat(64) }, 422, 'DRAFT_HASH_MISMATCH'],
      [{ draftSong: 'not-a-file' }, 400, 'INVALID_FORM'],
      [{ draftSong: new File(['invalid wav'], 'draft.wav') }, 415, 'WAV_REQUIRED'],
      [{ draftSong: new File([draft], 'draft.mp3') }, 415, 'WAV_REQUIRED'],
      [{ draftSong: new File([draft], 'draft.wav', { type: 'audio/mpeg' }) }, 415, 'WAV_REQUIRED'],
      [{ videoDuration: '4.2' }, 422, 'DRAFT_DURATION_MISMATCH'],
      [{ draftSong: new File([makePcm16Wav({ duration: 0.99 })], 'draft.wav'), videoDuration: '1' }, 422, 'DRAFT_DURATION_OUT_OF_RANGE'],
      [{ draftSong: new File([makePcm16Wav({ duration: 900.01 })], 'draft.wav'), videoDuration: '900' }, 422, 'DRAFT_DURATION_OUT_OF_RANGE'],
      [{ reference: new File([draft], 'motion.wav') }, 400, 'INVALID_INPUT_MODE'],
      [{ projectId: '../escape' }, 400, 'INVALID_FORM'], [{ unknown: 'field' }, 400, 'INVALID_FORM'],
    ];
    for (const [fields, status, code] of cases) {
      const response = await api.post(fields);
      assert.equal(response.status, status, JSON.stringify(fields));
      assert.equal((await response.json()).code, code);
    }
    const duplicate = form(); duplicate.append('draftSha256', hash(draft));
    assert.equal((await api.post({}, { form: duplicate })).status, 400);
    assert.equal((await api.post({}, { headers: { Origin: 'https://foreign.example' } })).status, 403);
    assert.equal((await api.post({}, { headers: { 'Content-Length': String(160 * 1024 * 1024 + 256 * 1024 + 256 * 1024 + 64 * 1024 + 1) } })).status, 413);
    assert.deepEqual(await fs.readdir(root), [], 'invalid input must not create a task folder');
  } finally { await clearRoot(root); }
});

test('Cover verifies all receipt identities, flags and timing before saving any score or final audio', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-cover-'));
  const faults = [
    ['missing-cover', output => { delete output.coverAudit; }],
    ['job-id', output => { output.coverAudit.jobId = randomUUID(); }],
    ...['draftSha256', 'scoreSha256', 'sourceAbcSha256', 'abcSha256'].map(key => [key, output => { output.coverAudit[key] = '0'.repeat(64); }]),
    ['instrumental', output => { output.coverAudit.instrumentalOnlyVerified = false; }],
    ['melody', output => { output.coverAudit.melodyPreserved = false; }],
    ['source-time', output => { output.coverAudit.sourceDurationSeconds = 4.1; }],
    ['score-time-missing', output => { delete output.coverAudit.scoreDurationSeconds; }],
    ['score-time-negative', output => { output.coverAudit.scoreDurationSeconds = -1; }],
    ['score-time-infinite', output => { output.coverAudit.scoreDurationSeconds = Infinity; }],
    ['score-time-excessive', output => { output.coverAudit.scoreDurationSeconds = 911; }],
    ['missing-score', output => { delete output.scoreAbc; }],
    ['wrong-score', output => { output.scoreAbc += 'changed'; }],
    ['old-native-audit', (output, job) => { output.generationAudit.abcSha256 = job.abcSha256; }],
    ['missing-native-audit', output => { delete output.generationAudit; }],
  ];
  const manager = freshManager();
  await manager.configureSuno({ dataRoot: root, runJob: async () => assert.fail('wrong provider'), runYueJob: async (job, update) => {
    await update({ attempted: true });
    const result = path.join(job.workDir, 'runner-result.wav');
    await fs.writeFile(result, draft);
    const output = { path: result, scoreAbc: performedAbc, coverAudit: coverAudit(job), generationAudit: {
      truncated: false, frames: 100, durationSeconds: 4, abcSha256: hash(performedAbc),
    } };
    faults.find(([name]) => name === job.prompt)[1](output, job);
    return output;
  } });
  const api = client(manager);
  try {
    for (const [name] of faults) {
      const created = await (await api.post({ prompt: name })).json();
      const saved = await waitSaved(root, created.id, 'unknown');
      assert.equal(saved.coverAudit, undefined, name);
      assert.equal(saved.audioFile, undefined, name);
      assert.equal(saved.generationAudit, undefined, name);
      await assert.rejects(fs.stat(path.join(root, created.id, 'audio.wav')), { code: 'ENOENT' });
      await assert.rejects(fs.stat(path.join(root, created.id, 'performed-score.abc')), { code: 'ENOENT' });
      assert.equal((await api.get(`jobs/${created.id}/audio`)).status, 409);
    }
  } finally { await clearRoot(root); }
});

test('an interrupted Cover recovers only its existing receipt, while a changed queued draft never reaches the runner', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-cover-'));
  const interrupted = randomUUID(), queued = randomUUID(), corrupted = randomUUID();
  const requestId = randomUUID();
  const calls = [];
  try {
    for (const id of [interrupted, queued, corrupted]) {
      const directory = path.join(root, id);
      await fs.mkdir(directory);
      await fs.writeFile(path.join(directory, 'score.abc'), sourceAbc);
      await fs.writeFile(path.join(directory, 'draft-song.wav'), id === corrupted ? changedDraft : draft);
      await fs.writeFile(path.join(directory, 'prompt.txt'), 'instrumental');
      await fs.writeFile(path.join(directory, 'job.json'), JSON.stringify({ id, provider: 'yue2', mode: 'score',
        status: id === interrupted ? 'running' : 'queued', attempted: id === interrupted,
        projectId: 'cover-project', projectName: 'Cover project', prompt: 'instrumental', videoDuration: 4, verifiedDuration: 4,
        inputSha256: hash(sourceAbc), scoreSha256, draftSha256: hash(draft), seed: 42,
        fingerprint: 'old-persisted-value', requestIds: id === interrupted ? [requestId] : [],
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }));
      if (id === interrupted) await fs.writeFile(path.join(directory, 'yue-remote-attempt.json'), JSON.stringify({
        id, attempted: true, inputSha256: hash('original-composite-input-with-cover'),
      }));
    }
    const manager = freshManager();
    await manager.configureSuno({ dataRoot: root, runJob: async () => assert.fail('wrong provider'), runYueJob: async (job, update) => {
      calls.push(job.id);
      assert.notEqual(job.id, corrupted);
      assert.equal(job.recoverOnly, job.id === interrupted ? true : undefined);
      assert.equal(job.draftSha256, hash(draft));
      assert.deepEqual(await fs.readFile(job.draftSongPath), draft);
      await update({ attempted: true });
      const result = path.join(job.workDir, 'original-result.wav');
      await fs.writeFile(result, draft);
      return { path: result, scoreAbc: performedAbc, coverAudit: coverAudit(job), generationAudit: {
        truncated: false, frames: 100, durationSeconds: 4, abcSha256: hash(performedAbc),
      } };
    } });
    const api = client(manager);
    await waitSaved(root, queued, 'completed');
    const failed = await waitSaved(root, corrupted, 'failed');
    assert.equal(failed.attempted, false);
    assert.deepEqual(calls, [queued]);
    await api.get(`requests/${requestId}`);
    const recovered = await waitSaved(root, interrupted, 'completed');
    assert.ok(recovered.recoveryFinishedAt);
    assert.equal(recovered.coverAudit.abcSha256, hash(performedAbc));
    assert.equal((await (await api.post({ requestId })).json()).id, interrupted);
    assert.deepEqual(calls, [queued, interrupted], 'recovering a request cannot repeat the original compute');
    assert.equal((await (await api.get(`jobs/${interrupted}/score`)).json()).scoreDurationSeconds, 6);
  } finally { await clearRoot(root); }
});
