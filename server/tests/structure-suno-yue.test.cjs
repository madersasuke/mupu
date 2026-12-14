'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { makePcm16Wav } = require('./fixtures/wav.cjs');
const modulePath = require.resolve('../src/suno-jobs.cjs'), origin = 'http://127.0.0.1:19841';
const sha = value => createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const plan = { version: 1, bpm: 100, style: 'Three Kingdoms', musicProfile: { stylePrompt: 'Solemn battle score',
  instruments: ['low strings', 'battle drums'], mood: ['restrained', 'heroic'], avoid: ['vocals'] },
  cues: [{ start: 0, end: 2, label: '蓄势', emotion: '克制', energy: 20 }, { start: 2, end: 4, label: '冲锋', emotion: '紧张', energy: 85 }],
  hitPoints: [2], motionGuide: { sourceSha256: 'a'.repeat(64), videoDuration: 4, intervalSeconds: .25,
    points: [{ time: 0, energy: .2 }, { time: 2, energy: .9 }, { time: 4, energy: .1 }] } };
function form(provider, requestId, patch = {}) {
  const f = new FormData();
  const fields = { provider, mode: 'text', requestId, musicPlan: canonical(plan), planSha256: sha(canonical(plan)), seed: '42',
    scoreSha256: 'b'.repeat(64), prompt: 'Instrumental, solemn orchestral battle score. 0-2s sparse; 2-4s build then resolve.',
    projectId: 'picture-structure', projectName: '三国', videoDuration: '4', ...patch };
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) f.append(key, value);
  return f;
}
async function post(api, provider, requestId, patch) {
  const r = await api.handleSunoRequest(new Request(origin + '/api/music/jobs', { method: 'POST', headers: { Origin: origin }, body: form(provider, requestId, patch) }), '/api/music/jobs');
  return { status: r.status, data: await r.json() };
}
async function terminal(api, id) {
  for (let i = 0; i < 200; i++) {
    const route = '/api/music/jobs/' + id, r = await api.handleSunoRequest(new Request(origin + route), route), job = await r.json();
    if (['completed', 'failed', 'unknown'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('No terminal music result');
}
for (const provider of ['suno', 'yue2']) test(`${provider} uses a plan-only text task, preserves identity across restart and never requests a draft`, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-structure-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let calls = 0;
  const runner = async (job, update) => {
    calls++;
    assert.equal(job.mode, 'text'); assert.equal(job.inputKind, 'picture-structure');
    assert.deepEqual(job.plan, plan); assert.equal(job.planSha256, sha(canonical(plan)));
    for (const name of ['referencePath', 'draftSongPath', 'draftSha256', 'scoreAbc', 'scoreAbcPath', 'abcSha256']) assert.equal(Object.hasOwn(job, name), false, name);
    const receipt = { id: job.id, provider, promptId: randomUUID(), graphSha256: 'c'.repeat(64), generationAttemptId: randomUUID(),
      promptSha256: sha(job.prompt), planSha256: job.planSha256, scoreSha256: job.scoreSha256 };
    await update({ attempted: true, receipt });
    const file = path.join(job.workDir, 'generated.wav'); await fs.writeFile(file, makePcm16Wav({ duration: 4, sampleRate: 8000, channels: 2 }));
    return { candidates: [{ path: file }], ...(provider === 'suno' ? { structureAudit: { jobId: job.id, provider, inputKind: 'picture-structure',
      planSha256: job.planSha256, scoreSha256: job.scoreSha256, promptSha256: sha(job.prompt), generationAttemptId: receipt.generationAttemptId,
      instrumentalEnabled: true, audioReferenceConsumed: false } } : { referenceAudit: { jobId: job.id, provider, inputKind: 'picture-structure',
        referenceKind: 'text-timeline', audioReferenceConsumed: false, planSha256: job.planSha256, scoreSha256: job.scoreSha256,
        graphSha256: receipt.graphSha256, promptId: receipt.promptId, sourceDurationSeconds: 4, outputDurationSeconds: 4 },
      generationAudit: { truncated: false, frames: 100, durationSeconds: 4, abcSha256: 'd'.repeat(64), generatedAbcSha256: 'e'.repeat(64) } }) };
  };
  function fresh() { delete require.cache[modulePath]; return require(modulePath); }
  const settings = { dataRoot: root, supportedModes: ['prompt-only', 'arrange-draft', 'text'],
    runJob: provider === 'suno' ? runner : async () => assert.fail('Wrong runner'),
    runYueJob: provider === 'yue2' ? runner : undefined, yueMetadata: { transport: 'authenticated-http' } };
  const api = fresh(); await api.configureSuno(settings);
  const requestId = randomUUID(), created = await post(api, provider, requestId);
  assert.equal(created.status, 202); assert.equal(created.data.planSha256, sha(canonical(plan)));
  const completed = await terminal(api, created.data.id); assert.equal(completed.status, 'completed', completed.message);
  const duplicate = await post(api, provider, requestId); assert.equal(duplicate.data.id, created.data.id); assert.equal(calls, 1);
  for (const name of ['score.abc', 'draft-song.wav', 'reference.wav']) await assert.rejects(fs.access(path.join(root, created.data.id, name)));
  for (const name of ['draftSha256', 'abcSha256', 'sourceAbcSha256']) assert.equal(Object.hasOwn(completed, name), false);
  const restarted = fresh(); await restarted.configureSuno(settings);
  assert.equal((await terminal(restarted, created.data.id)).status, 'completed'); assert.equal(calls, 1);
  for (const patch of [{ draftSha256: 'a'.repeat(64) }, { scoreAbc: 'X:1\nK:C\nC|' }, { reference: 'not audio' }, { seed: undefined }]) {
    assert.equal((await post(restarted, provider, randomUUID(), patch)).status, 400);
  }
  assert.equal((await post(restarted, provider, randomUUID(), { planSha256: 'f'.repeat(64) })).status, 422);
  assert.equal(calls, 1);
});

test('Suno text recovery adopts only the original bound two-song result without replaying generation', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-suno-text-recover-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let calls = 0;
  delete require.cache[modulePath]; const api = require(modulePath);
  await api.configureSuno({ dataRoot: root, supportedModes: ['text'], runJob: async (job, update) => {
    calls++;
    await update({ attempted: true, receipt: { id: job.id, provider: 'suno', generationAttemptId: randomUUID(),
      promptSha256: sha(job.prompt), planSha256: job.planSha256, scoreSha256: job.scoreSha256 } });
    throw new api.SunoUnknownError('Interrupted after the single original submission');
  } });
  const id = (await post(api, 'suno', randomUUID())).data.id;
  assert.equal((await terminal(api, id)).status, 'unknown');
  const dir = path.join(root, id), job = JSON.parse(await fs.readFile(path.join(dir, 'job.json'), 'utf8'));
  const candidates = [];
  for (const rate of [8000, 11025]) {
    const bytes = makePcm16Wav({ duration: 4, sampleRate: rate, channels: 2 }), file = path.join(dir, `original-${rate}.wav`);
    await fs.writeFile(file, bytes); candidates.push({ path: file, sha256: sha(bytes) });
  }
  const result = { receipt: job.receipt, promptSha256: sha(job.prompt), candidates,
    structureAudit: { jobId: id, provider: 'suno', inputKind: 'picture-structure', planSha256: job.planSha256,
      scoreSha256: job.scoreSha256, promptSha256: sha(job.prompt), generationAttemptId: job.receipt.generationAttemptId,
      instrumentalEnabled: true, audioReferenceConsumed: false } };
  const resultFile = path.join(dir, 'result.json');
  for (const altered of [
    { ...result, structureAudit: { ...result.structureAudit, planSha256: 'f'.repeat(64) } },
    { ...result, structureAudit: { ...result.structureAudit, instrumentalEnabled: false } },
    { ...result, receipt: { ...result.receipt, generationAttemptId: randomUUID() } },
    { ...result, candidates: [{ ...candidates[0], sha256: 'f'.repeat(64) }, candidates[1]] },
  ]) {
    await fs.writeFile(resultFile, JSON.stringify(altered));
    assert.equal((await terminal(api, id)).status, 'unknown');
    assert.equal(calls, 1);
  }
  await fs.writeFile(resultFile, JSON.stringify(result));
  const recovered = await terminal(api, id);
  assert.equal(recovered.status, 'completed'); assert.equal(recovered.candidateCount, 2);
  assert.equal(recovered.structureAudit.generationAttemptId, job.receipt.generationAttemptId);
  assert.equal(calls, 1);
});

test('Suno source endpoint exposes candidate serialNo and infill mode runs local adjustment with 2 candidates', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-suno-infill-api-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  delete require.cache[modulePath]; const api = require(modulePath);
  let infillJobSeen = null;
  await api.configureSuno({
    dataRoot: root,
    supportedModes: ['text', 'infill'],
    runJob: async (job, update) => {
      if (job.mode === 'text') {
        const receipt = { id: job.id, provider: 'suno', generationAttemptId: randomUUID(), promptSha256: sha(job.prompt), planSha256: job.planSha256, scoreSha256: job.scoreSha256 };
        await update({ attempted: true, receipt });
        const f0 = path.join(job.workDir, 'c0.wav'), f1 = path.join(job.workDir, 'c1.wav');
        await fs.writeFile(f0, makePcm16Wav({ duration: 32, sampleRate: 8000, channels: 2 }));
        await fs.writeFile(f1, makePcm16Wav({ duration: 32, sampleRate: 8000, channels: 2 }));
        return {
          candidates: [{ path: f0, serialNo: '11223344' }, { path: f1, serialNo: '55667788' }],
          structureAudit: { jobId: job.id, provider: 'suno', inputKind: 'picture-structure', planSha256: job.planSha256, scoreSha256: job.scoreSha256, promptSha256: sha(job.prompt), generationAttemptId: receipt.generationAttemptId, instrumentalEnabled: true, audioReferenceConsumed: false },
        };
      }
      infillJobSeen = job;
      const receipt = { id: job.id, provider: 'suno', mode: 'infill', continueSerialNo: job.continueSerialNo, startSeconds: job.startSeconds, endSeconds: job.endSeconds, generationAttemptId: randomUUID() };
      await update({ attempted: true, receipt });
      const f0 = path.join(job.workDir, 'infill0.wav'), f1 = path.join(job.workDir, 'infill1.wav');
      await fs.writeFile(f0, makePcm16Wav({ duration: 14, sampleRate: 8000, channels: 2 }));
      await fs.writeFile(f1, makePcm16Wav({ duration: 14, sampleRate: 8000, channels: 2 }));
      return { candidates: [
        { path:f0, serialNo:'99001122', nativeWholeSong:true, sourceSerialNo:'88001122', providerType:'concat', signedUrl:'https://example.invalid/?token=never-persist' },
        { path:f1, serialNo:'99001123', nativeWholeSong:true, sourceSerialNo:'88001123', providerType:'concat_infilling', arbitraryPayload:{secret:'never-persist'} },
      ], receipt };
    },
  });
  const plan32 = {
    ...plan,
    cues: [
      { start: 0, end: 10, label: '蓄势', emotion: '克制', energy: 25 },
      { start: 10, end: 24, label: '高潮冲锋', emotion: '爆发', energy: 92 },
      { start: 24, end: 32, label: '收束', emotion: '余韵', energy: 30 },
    ],
    hitPoints: [10, 18, 24],
    motionGuide: {
      sourceSha256: 'a'.repeat(64),
      videoDuration: 32,
      intervalSeconds: 0.25,
      points: [{ time: 0, energy: 0.2 }, { time: 16, energy: 0.92 }, { time: 32, energy: 0.15 }],
    },
  };
  const baseCreated = await post(api, 'suno', randomUUID(), {
    videoDuration: '32',
    musicPlan: canonical(plan32),
    planSha256: sha(canonical(plan32)),
  });
  assert.equal(baseCreated.status, 202);
  const baseCompleted = await terminal(api, baseCreated.data.id);
  assert.equal(baseCompleted.status, 'completed');

  const sourceRes = await api.handleSunoRequest(new Request(`${origin}/api/music/jobs/${baseCreated.data.id}/suno-source?candidate=1`), `/api/music/jobs/${baseCreated.data.id}/suno-source`);
  assert.equal(sourceRes.status, 200);
  const sourceData = await sourceRes.json();
  assert.equal(sourceData.serialNo, '55667788');
  assert.equal(sourceData.candidateIndex, 1);

  const infillForm = new FormData();
  for (const [k, v] of Object.entries({
    provider: 'suno',
    mode: 'infill',
    requestId: randomUUID(),
    projectId: 'picture-structure',
    projectName: '三国',
    videoDuration: '32',
    prompt: 'High-energy orchestral climax, 100 BPM, instrumental only, no singing or choir, without vocals and rap.',
    continueSerialNo: sourceData.serialNo,
    sourceJobId: baseCreated.data.id,
    candidateIndex: '1',
    baseAudioSha256: 'e'.repeat(64),
    startSeconds: '10',
    endSeconds: '24',
    infillLyrics: '[Instrumental Break: Drum Solo]',
    sourceTitle: sourceData.title,
    scoreSha256: sourceData.scoreSha256,
  })) infillForm.append(k, String(v));

  const infillRes = await api.handleSunoRequest(new Request(origin + '/api/music/jobs', { method: 'POST', headers: { Origin: origin }, body: infillForm }), '/api/music/jobs');
  assert.equal(infillRes.status, 202);
  const infillCreated = await infillRes.json();
  const infillCompleted = await terminal(api, infillCreated.id);
  assert.equal(infillCompleted.status, 'completed');
  assert.equal(infillCompleted.candidateCount, 2);
  assert.deepEqual(infillCompleted.candidateMetadata, [
    {nativeWholeSong:true, sourceSerialNo:'88001122', providerType:'concat'},
    {nativeWholeSong:true, sourceSerialNo:'88001123', providerType:'concat_infilling'},
  ]);
  const storedInfill = JSON.parse(await fs.readFile(path.join(root, infillCreated.id, 'job.json'), 'utf8'));
  assert.equal(JSON.stringify(storedInfill).includes('never-persist'), false);
  assert.equal(JSON.stringify(infillCompleted).includes('never-persist'), false);
  assert.deepEqual(storedInfill.audioCandidates.map(({nativeWholeSong,sourceSerialNo,providerType}) => ({nativeWholeSong,sourceSerialNo,providerType})), infillCompleted.candidateMetadata);
  assert.equal(infillJobSeen.continueSerialNo, '55667788');
  assert.equal(infillJobSeen.startSeconds, 10);
  assert.equal(infillJobSeen.endSeconds, 24);
  assert.equal(infillJobSeen.infillLyrics, '[Instrumental Break: Drum Solo]');
});
