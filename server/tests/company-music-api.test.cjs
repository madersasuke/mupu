'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { makePcm16Wav } = require('./fixtures/wav.cjs');
const { NATIVE_GENERATE_SHA256 } = require('../../desktop/minimax-completion.cjs');
const modulePath = require.resolve('../src/suno-jobs.cjs');
const origin = 'http://127.0.0.1:19841';
const sha = value => createHash('sha256').update(value).digest('hex');
const abc = 'X:1\nT:Picture source\nL:1/4\nQ:1/4=120\nK:C\nCDEF|';
const draft = makePcm16Wav({ duration: 4, sampleRate: 8000, channels: 2 });
const providers = ['ace-step15xl', 'stable-audio3', 'minimax-music3'];
const plan = () => ({ version: 1, bpm: 120, style: '三国史诗',
  musicProfile: { stylePrompt: 'Instrumental orchestral Chinese battle score', instruments: ['guqin', 'pipa'], mood: ['heroic'], avoid: ['vocals'] },
  cues: [{ start: 0, end: 2, label: '开场', emotion: '庄重', energy: 20 }, { start: 2, end: 4, label: '冲锋', emotion: '激昂', energy: 90 }],
  hitPoints: [2, 3.5], motionGuide: { sourceSha256: 'a'.repeat(64), videoDuration: 4, intervalSeconds: 0.25,
    points: [{ time: 0, energy: 0.2 }, { time: 2, energy: 0.9 }, { time: 4, energy: 0.1 }] } });
const fresh = () => { delete require.cache[modulePath]; return require(modulePath); };
function makeForm(options = {}) {
  const bytes = options.draft || draft;
  const values = { provider: 'ace-step15xl', mode: 'reference', requestId: randomUUID(), scoreAbc: abc,
    abcSha256: sha(abc), scoreSha256: 'b'.repeat(64), seed: '42', prompt: 'Pure instrumental. 0–2s restrained; 2–4s build and resolve.',
    draftSha256: sha(bytes), projectId: 'picture-score', projectName: '画面配乐', videoDuration: '4', musicPlan: JSON.stringify(plan()), ...options.fields };
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) if (value !== undefined) form.append(key, value);
  if (!options.omitDraft) form.append('draftSong', new File([bytes], 'draft.wav', { type: 'audio/wav' }));
  return form;
}
async function post(api, options) {
  const request = new Request(`${origin}/api/music/jobs`, { method: 'POST', headers: { Origin: origin }, body: makeForm(options) });
  const result = await api.handleSunoRequest(request, '/api/music/jobs');
  return { status: result.status, value: await result.json() };
}
async function get(api, suffix) {
  const pathname = `/api/music/${suffix}`;
  const result = await api.handleSunoRequest(new Request(`${origin}${pathname}`), pathname);
  return { status: result.status, value: await result.json() };
}
async function saved(root, id) { return JSON.parse(await fs.readFile(path.join(root, id, 'job.json'), 'utf8')); }
async function terminal(root, id) {
  for (let i = 0; i < 200; i++) {
    const job = await saved(root, id);
    if (['completed', 'failed', 'unknown'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('job did not become terminal');
}
async function setup(t, runner) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-company-api-')));
  t.after(async () => {
    assert.equal(path.dirname(root), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('mupu-company-api-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  const api = fresh();
  await api.configureSuno({ dataRoot: root, runJob: async () => assert.fail('Suno runner must not be called'), runCompanyMusicJob: runner });
  return { api, root };
}
function audit(job) {
  const audioReferenceConsumed = job.provider === 'ace-step15xl' && Boolean(job.plan.revision);
  return { jobId: job.id, provider: job.provider, referenceKind: audioReferenceConsumed ? 'audio-cover' : 'text-timeline',
    draftSha256: job.draftSha256, scoreSha256: job.scoreSha256, sourceAbcSha256: job.abcSha256,
    graphSha256: 'c'.repeat(64), promptId: randomUUID(), sourceDurationSeconds: 4, outputDurationSeconds: 4,
    audioReferenceConsumed };
}
async function finish(job) {
  const file = path.join(job.workDir, 'result.wav');
  await fs.writeFile(file, draft);
  return { candidates: [{ path: file }], referenceAudit: audit(job) };
}

const canonicalPlan = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
async function postText(api, fields = {}) {
  const musicPlan = fields.musicPlan ?? JSON.stringify(plan());
  const values = { provider: 'ace-step15xl', mode: 'text', requestId: randomUUID(), scoreSha256: 'b'.repeat(64),
    musicPlan, planSha256: sha(canonicalPlan(JSON.parse(musicPlan))), seed: '42', prompt: 'Instrumental, develop the theme and resolve.',
    projectId: 'picture-original', projectName: '画面结构原创', videoDuration: '4', ...fields };
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) if (value !== undefined) form.append(key, value);
  const response = await api.handleSunoRequest(new Request(`${origin}/api/music/jobs`, {
    method: 'POST', headers: { Origin: origin }, body: form }), '/api/music/jobs');
  return { status: response.status, value: await response.json() };
}
function textBinding(value, job) {
  for (const key of ['draftSha256', 'sourceAbcSha256', 'abcSha256']) delete value[key];
  return Object.assign(value, { inputKind: 'picture-structure', planSha256: job.planSha256, scoreSha256: job.scoreSha256 });
}
async function finishText(job, update, stopReason) {
  const output = stopReason ? await completedMinimax(job, stopReason) : await finish(job);
  textBinding(output.referenceAudit, job);
  if (output.completionAudit) textBinding(output.completionAudit, job);
  await update({ attempted: true, receipt: { id: job.id, provider: job.provider,
    promptId: output.referenceAudit.promptId, graphSha256: output.referenceAudit.graphSha256 } });
  return output;
}

test('long picture requests keep their complete duration and dense guide without a global generation cap',async t=>{
  const seen=[];
  const {api,root}=await setup(t,async(job,update)=>{seen.push(job.videoDuration);const output=await finishText(job,update);output.referenceAudit.sourceDurationSeconds=job.videoDuration;return output;});
  for(const seconds of [213,300,1800]){
    const music=plan(),step=Math.max(.25,seconds/3000);
    music.cues=[{start:0,end:seconds,label:'Complete picture',emotion:'solemn',energy:60}];
    music.motionGuide.videoDuration=seconds;music.motionGuide.intervalSeconds=step;
    music.motionGuide.points=Array.from({length:Math.min(3000,Math.ceil(seconds/step))},(_,i)=>({time:i*step,energy:.4}));
    const result=await postText(api,{videoDuration:String(seconds),musicPlan:JSON.stringify(music)});
    assert.equal(result.status,202);assert.equal((await terminal(root,result.value.id)).status,'completed');
    const current=(await get(api,`jobs/${result.value.id}`)).value;
    assert.equal(current.videoDuration,seconds);assert.equal(current.referenceAudit.sourceDurationSeconds,seconds);
  }
  assert.deepEqual(seen,[213,300,1800]);
});

test('ACE semantic preview control survives restart only on an audio-guided source-bound task', async t => {
  const {api,root}=await setup(t,async job=>{
    const result=await finish(job);
    Object.assign(result.referenceAudit,{referenceKind:'audio-cover',audioReferenceConsumed:true,previewControl:'semantic-codes-without-timbre'});
    return result;
  });
  const created=await post(api);assert.equal(created.status,202);
  assert.equal((await terminal(root,created.value.id)).status,'completed');
  const restarted=fresh();
  await restarted.configureSuno({dataRoot:root,runJob:async()=>assert.fail(),runCompanyMusicJob:async()=>assert.fail('must not regenerate')});
  const status=(await get(restarted,`jobs/${created.value.id}`)).value;
  assert.equal(status.referenceAudit.previewControl,'semantic-codes-without-timbre');
  assert.equal(status.referenceAudit.draftSha256,sha(draft));
  const wrong=await post(api,{fields:{provider:'stable-audio3'}});
  assert.equal((await terminal(root,wrong.value.id)).status,'unknown');
  assert.equal((await get(api,`jobs/${wrong.value.id}`)).value.referenceAudit,undefined);
});

function durationFailure(job, receipt) {
  return { jobId: job.id, provider: 'minimax-music3', promptId: receipt.promptId, graphSha256: receipt.graphSha256,
    draftSha256: job.draftSha256, scoreSha256: job.scoreSha256, sourceAbcSha256: job.abcSha256,
    targetDurationSeconds: job.videoDuration, actualDurationSeconds: job.videoDuration + 2, reason: 'duration-limit-without-eos' };
}

async function completedMinimax(job, stopReason = 'limit', window = {}) {
  const minFrames = window.minFrames ?? 50, maxFrames = window.maxFrames ?? 150;
  const actualFrames = window.actualFrames ?? (stopReason === 'limit' ? maxFrames : 100), audioFrames = Math.floor(actualFrames * 1764 / 512) * 512;
  const duration = audioFrames / 44100, referenceAudit = { ...audit(job), sourceDurationSeconds: job.videoDuration, outputDurationSeconds: duration };
  const completionAudit = { type: 'mupu-minimax-picture-control', version: 1, jobId: job.id, provider: 'minimax-music3', seed: job.seed,
    captionSHA: sha('caption'), lyricsSHA: sha('[Instrumental]'), nativeGenerateSHA: NATIVE_GENERATE_SHA256,
    minFrames, maxFrames, actualFrames, stopReason, seconds: actualFrames / 25, sampleRate: 44100, channels: 2,
    audioFrames, audioDurationSeconds: duration, naturalEosVerified: stopReason === 'eos', musicalEndingVerified: false,
    requiresEndingReview: stopReason === 'limit', promptId: referenceAudit.promptId, graphSha256: referenceAudit.graphSha256,
    draftSha256: job.draftSha256, scoreSha256: job.scoreSha256, sourceAbcSha256: job.abcSha256 };
  const file = path.join(job.workDir, 'result.wav');
  await fs.writeFile(file, makePcm16Wav({ duration, sampleRate: 44100, channels: 2 }));
  return { candidates: [{ path: file }], referenceAudit, completionAudit };
}

test('MiniMax natural EOS with one-frame minimum and twenty-percent headroom survives persistence with source bindings', async t => {
  const target = 60.836009, maxFrames = Math.floor(Math.min(180, target * 1.2) * 25);
  const { api, root } = await setup(t, job => completedMinimax(job, 'eos', { minFrames: 1, maxFrames, actualFrames: 1621 }));
  const requestPlan = plan();
  requestPlan.cues = [{ start: 0, end: 30, label: '开场', emotion: '庄重', energy: 20 }, { start: 30, end: target, label: '收尾', emotion: '平静', energy: 40 }];
  requestPlan.motionGuide.videoDuration = target;
  const request = { draft: makePcm16Wav({ duration: target, sampleRate: 8000, channels: 2 }),
    fields: { provider: 'minimax-music3', videoDuration: String(target), musicPlan: JSON.stringify(requestPlan) } };
  const { status, value } = await post(api, request); assert.equal(status, 202);
  assert.equal((await terminal(root, value.id)).status, 'completed');
  const resumed = fresh();
  await resumed.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async () => assert.fail('must not regenerate') });
  const output = (await get(resumed, `jobs/${value.id}`)).value, completion = output.completionAudit;
  assert.equal(output.status, 'completed'); assert.equal(completion.minFrames, 1); assert.equal(completion.maxFrames, 1825);
  assert.equal(completion.actualFrames, 1621); assert.equal(completion.audioDurationSeconds, 64.83011337868481);
  assert.equal(completion.naturalEosVerified, true); assert.equal(completion.requiresEndingReview, false);
  assert.equal(completion.draftSha256, output.draftSha256); assert.equal(completion.scoreSha256, output.scoreSha256);
  assert.equal(completion.sourceAbcSha256, output.abcSha256); assert.equal(completion.graphSha256, output.referenceAudit.graphSha256);
});

test('picture-structure jobs for all company models persist and reload without any draft or ABC input', async t => {
  const captured = [];
  const { api, root } = await setup(t, async (job, update) => {
    captured.push(job);
    assert.equal(job.mode, 'text'); assert.equal(job.inputKind, 'picture-structure');
    assert.equal(job.planSha256, sha(canonicalPlan(job.plan)));
    for (const key of ['draftSongPath', 'draftSha256', 'scoreAbc', 'scoreAbcPath', 'abcSha256', 'sourceAbcSha256']) assert.equal(Object.hasOwn(job, key), false, key);
    const inputs = await fs.readdir(job.workDir);
    for (const file of ['score.abc', 'draft-song.wav', 'reference.wav']) assert.equal(inputs.includes(file), false, file);
    return finishText(job, update, job.provider === 'minimax-music3' ? 'eos' : undefined);
  });
  const results = [];
  for (const provider of providers) {
    const { status, value } = await postText(api, { provider }); assert.equal(status, 202);
    assert.equal((await terminal(root, value.id)).status, 'completed');
    const output = (await get(api, `jobs/${value.id}`)).value; results.push(output);
    assert.equal(output.inputKind, 'picture-structure'); assert.equal(output.planSha256, sha(canonicalPlan(plan())));
    assert.equal(output.referenceAudit.planSha256, output.planSha256);
    assert.equal(output.referenceAudit.audioReferenceConsumed, false);
    for (const target of [output, output.referenceAudit, output.completionAudit].filter(Boolean)) {
      for (const key of ['draftSha256', 'abcSha256', 'sourceAbcSha256']) assert.equal(Object.hasOwn(target, key), false, key);
    }
    if (output.completionAudit) assert.equal(output.completionAudit.planSha256, output.planSha256);
    assert.equal((await get(api, `jobs/${value.id}/draft`)).status, 404);
    assert.equal((await get(api, `jobs/${value.id}/score`)).status, 404);
  }
  const resumed = fresh();
  await resumed.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async () => assert.fail('completed text jobs must not infer again') });
  for (const result of results) assert.deepEqual((await get(resumed, `jobs/${result.id}`)).value, result);
  assert.equal(captured.length, 3);
});

test('text route rejects audio/ABC, missing fields, false plan hashes and revision plans before invoking any runner', async t => {
  const { api, root } = await setup(t, async () => assert.fail('invalid text input must never infer'));
  for (const key of ['draftSong', 'draftSha256', 'draftSeed', 'scoreAbc', 'abcSha256', 'reference']) {
    assert.equal((await postText(api, { [key]: key === 'draftSong' || key === 'reference' ? new File([draft], 'draft.wav') : 'a'.repeat(64) })).value.code, 'INVALID_INPUT_MODE');
  }
  for (const key of ['musicPlan', 'planSha256', 'scoreSha256', 'seed']) assert.equal((await postText(api, { [key]: undefined })).value.code, 'INVALID_INPUT_MODE');
  assert.equal((await postText(api, { requestId: undefined })).value.code, 'INVALID_REQUEST_ID');
  assert.equal((await postText(api, { planSha256: 'f'.repeat(64) })).value.code, 'PLAN_HASH_MISMATCH');
  assert.equal((await postText(api, { planSha256: 'invalid' })).value.code, 'INVALID_PLAN_HASH');
  const reorderedPoints = plan(); reorderedPoints.hitPoints.reverse();
  assert.equal((await postText(api, { musicPlan: JSON.stringify(reorderedPoints), planSha256: sha(canonicalPlan(plan())) })).value.code, 'PLAN_HASH_MISMATCH');
  for (const invalid of [{ ...plan(), motionGuide: undefined }, { ...plan(), revision: {} }]) {
    assert.equal((await postText(api, { musicPlan: JSON.stringify(invalid) })).value.code, 'INVALID_MUSIC_PLAN');
  }
  assert.equal((await postText(api, { provider: 'yue2' })).value.code, 'YUE_UNAVAILABLE');
  assert.equal((await postText(api, { provider: 'suno' })).value.code, 'SUNO_MODE_UNAVAILABLE');
  assert.deepEqual(await fs.readdir(root), []);
});

test('canonical text plan keys deduplicate but changed arrays, emotion or seed cannot reuse an active request', async t => {
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const { api, root } = await setup(t, async (job, update) => { calls++; await gate; return finishText(job, update); });
  const requestId = randomUUID();
  const first = await postText(api, { requestId }); assert.equal(first.status, 202);
  const reorder = value => Array.isArray(value) ? value.map(reorder) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reorder(item)])) : value;
  try {
    const reversedKeys = await postText(api, { musicPlan: JSON.stringify(reorder(plan())) });
    assert.equal(reversedKeys.value.id, first.value.id);
    for (const fields of [{ seed: '43' }, { musicPlan: JSON.stringify({ ...plan(), style: 'solemn orchestral' }) },
      { musicPlan: JSON.stringify({ ...plan(), hitPoints: [3.5, 2] }) }]) assert.equal((await postText(api, { ...fields, requestId })).status, 409);
    release(); assert.equal((await terminal(root, first.value.id)).status, 'completed');
    assert.equal(calls, 1);
  } finally { release(); }
});

test('text completion rejects legacy audio claims, unbound plans and mismatched remote identity', async t => {
  const variants = [out => { out.referenceAudit.planSha256 = 'f'.repeat(64); },
    out => { out.referenceAudit.inputKind = 'audio-cover'; }, out => { out.referenceAudit.draftSha256 = sha(draft); },
    out => { out.referenceAudit.sourceAbcSha256 = sha(abc); }, out => { out.referenceAudit.audioReferenceConsumed = true; },
    out => { out.referenceAudit.promptId = randomUUID(); }, out => { out.referenceAudit.graphSha256 = 'e'.repeat(64); },
    out => { out.completionAudit.planSha256 = 'e'.repeat(64); }, out => { out.completionAudit.sourceAbcSha256 = sha(abc); }];
  const { api, root } = await setup(t, async (job, update) => {
    const output = await finishText(job, update, 'eos'); variants[job.seed - 100](output); return output;
  });
  for (const [index] of variants.entries()) {
    const { value } = await postText(api, { provider: 'minimax-music3', seed: String(100 + index) });
    assert.equal((await terminal(root, value.id)).status, 'unknown');
    await assert.rejects(fs.stat(path.join(root, value.id, 'audio.wav')), { code: 'ENOENT' });
    const result = (await get(api, `jobs/${value.id}`)).value;
    assert.equal(result.failureCode, undefined); assert.equal(result.candidateCount, undefined);
  }
});

test('text MiniMax limit candidates and confirmed duration failures retain plan identity across reload', async t => {
  const { api, root } = await setup(t, async (job, update) => {
    if (job.seed === 42) return finishText(job, update, 'limit');
    const receipt = { id: job.id, provider: job.provider, promptId: randomUUID(), graphSha256: 'c'.repeat(64) };
    await update({ attempted: true, receipt });
    const failure = textBinding(durationFailure(job, receipt), job);
    if (job.seed === 44) failure.planSha256 = 'd'.repeat(64);
    throw Object.assign(new Error('duration limit'), { code: 'COMPANY_DURATION_LIMIT', confirmedFailure: true, durationFailure: failure });
  });
  const outputs = [];
  for (const seed of [42, 43, 44]) {
    const { value } = await postText(api, { provider: 'minimax-music3', seed: String(seed) });
    assert.equal((await terminal(root, value.id)).status, seed === 42 ? 'completed' : seed === 43 ? 'failed' : 'unknown');
    outputs.push((await get(api, `jobs/${value.id}`)).value);
  }
  assert.equal(outputs[0].completionAudit.naturalEosVerified, false);
  assert.equal(outputs[0].completionAudit.requiresEndingReview, true);
  assert.equal(outputs[1].durationFailure.planSha256, outputs[1].planSha256);
  assert.equal(outputs[1].durationFailure.inputKind, 'picture-structure');
  assert.equal(outputs[1].failureCode, 'COMPANY_DURATION_LIMIT'); assert.equal(outputs[1].candidateCount, undefined);
  assert.equal(outputs[2].failureCode, undefined);
  const resumed = fresh();
  await resumed.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async () => assert.fail('must not retry on reload') });
  for (const output of outputs) assert.deepEqual((await get(resumed, `jobs/${output.id}`)).value, output);
  const changed = await saved(root, outputs[1].id); changed.durationFailure.planSha256 = 'f'.repeat(64);
  await fs.writeFile(path.join(root, changed.id, 'job.json'), JSON.stringify(changed));
  const corrupted = fresh();
  await corrupted.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async () => assert.fail() });
  assert.equal((await get(corrupted, `jobs/${changed.id}`)).value.status, 'unknown');
});

test('text recovery reads only the frozen plan and cannot resume changed saved plans or audits', async t => {
  let submissions = 0;
  const { api, root } = await setup(t, async (job, update) => {
    submissions++;
    await fs.writeFile(path.join(job.workDir, 'company-remote-attempt.json'), JSON.stringify({
      id: job.id, provider: job.provider, attempted: true, inputSha256: 'd'.repeat(64), promptId: randomUUID() }));
    await update({ attempted: true }); throw new api.SunoUnknownError('transport interrupted');
  });
  const { value } = await postText(api); assert.equal((await terminal(root, value.id)).status, 'unknown');
  const resumed = fresh(); let recoveries = 0;
  await resumed.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async (job, update) => {
    recoveries++; assert.equal(job.recoverOnly, true); assert.equal(job.mode, 'text');
    assert.equal(job.planSha256, sha(canonicalPlan(plan()))); assert.equal(Object.hasOwn(job, 'draftSongPath'), false);
    return finishText(job, update);
  } });
  assert.equal(recoveries, 0);
  await Promise.all([get(resumed, `jobs/${value.id}`), get(resumed, `jobs/${value.id}`)]);
  assert.equal((await terminal(root, value.id)).status, 'completed'); assert.equal(submissions, 1); assert.equal(recoveries, 1);
  await fs.writeFile(path.join(root, value.id, 'music-plan.json'), JSON.stringify({ ...plan(), bpm: 121 }));
  const corrupted = fresh();
  await corrupted.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async () => assert.fail() });
  assert.equal((await saved(root, value.id)).status, 'unknown');
});

test('MiniMax saves limit candidates truthfully, accepts legacy EOS review defaults, and retains old downloadable jobs', async t => {
  const { api, root } = await setup(t, async (job, update) => {
    await update({ attempted: true });
    if (job.seed === 44) return finish(job);
    const output = await completedMinimax(job, job.seed === 42 ? 'limit' : 'eos');
    if (job.seed === 43) delete output.completionAudit.requiresEndingReview;
    return output;
  });
  const ids = [];
  for (const seed of [42, 43, 44]) {
    const { value } = await post(api, { fields: { provider: 'minimax-music3', seed: String(seed) } }); ids.push(value.id);
    assert.equal((await terminal(root, value.id)).status, 'completed');
    const output = (await get(api, `jobs/${value.id}`)).value;
    assert.equal(output.candidateCount, 1);
    if (seed === 44) assert.equal(output.completionAudit, undefined);
    else {
      assert.equal(output.completionAudit.naturalEosVerified, seed === 43);
      assert.equal(output.completionAudit.requiresEndingReview, seed === 42);
      assert.equal(output.completionAudit.musicalEndingVerified, false);
    }
    const route = `/api/music/jobs/${value.id}/audio`;
    assert.equal((await api.handleSunoRequest(new Request(origin + route), route)).status, 200);
  }
  const resumed = fresh();
  await resumed.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async () => assert.fail('must not regenerate') });
  for (const id of ids) assert.equal((await get(resumed, `jobs/${id}`)).value.status, 'completed');
  const record = await saved(root, ids[0]); record.completionAudit.naturalEosVerified = true;
  await fs.writeFile(path.join(root, ids[0], 'job.json'), JSON.stringify(record));
  const corrupted = fresh();
  await corrupted.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async () => assert.fail('must not regenerate') });
  assert.equal((await get(corrupted, `jobs/${ids[0]}`)).value.status, 'unknown');
  assert.equal((await get(corrupted, `jobs/${ids[0]}`)).value.completionAudit, undefined);
});

test('MiniMax completion rejects altered provenance, EOS claims and audio-grid measurements before storing audio', async t => {
  const changes = [
    { jobId: randomUUID() }, { provider: 'stable-audio3' }, { seed: -1 }, { seed: 999 }, { promptId: randomUUID() },
    { graphSha256: 'f'.repeat(64) }, { draftSha256: 'f'.repeat(64) }, { scoreSha256: 'f'.repeat(64) }, { sourceAbcSha256: 'f'.repeat(64) },
    { captionSHA: '' }, { lyricsSHA: '' }, { nativeGenerateSHA: 'f'.repeat(64) }, { minFrames: 150 }, { maxFrames: 4501 },
    { actualFrames: 149 }, { seconds: 5 }, { stopReason: 'eos' }, { naturalEosVerified: true }, { musicalEndingVerified: true },
    { requiresEndingReview: false }, { requiresEndingReview: undefined }, { channels: 1 }, { sampleRate: 48000 }, { audioFrames: 1 }, { audioDurationSeconds: 4 },
  ];
  const { api, root } = await setup(t, async (job, update) => {
    await update({ attempted: true });
    const output = await completedMinimax(job);
    Object.assign(output.completionAudit, changes[job.seed - 100]);
    return output;
  });
  for (const index of changes.keys()) {
    const { value } = await post(api, { fields: { provider: 'minimax-music3', seed: String(100 + index) } });
    assert.equal((await terminal(root, value.id)).status, 'unknown', JSON.stringify(changes[index]));
    assert.equal((await get(api, `jobs/${value.id}`)).value.completionAudit, undefined);
    await assert.rejects(fs.stat(path.join(root, value.id, 'audio.wav')), { code: 'ENOENT' });
  }
});

test('MiniMax endingRetry is canonical, changes request identity, and is absent from ordinary plans', async t => {
  const captured = [];
  const { api, root } = await setup(t, async job => { captured.push(job.plan); return finish(job); });
  const requestId = randomUUID(), base = { provider: 'minimax-music3', requestId };
  const first = await post(api, { fields: base });
  await terminal(root, first.value.id);
  assert.equal((await get(api, `jobs/${first.value.id}`)).value.planSha256, sha(JSON.stringify(plan())));
  const retryPlan = { ...plan(), endingRetry: true };
  assert.equal((await post(api, { fields: { ...base, musicPlan: JSON.stringify(retryPlan) } })).status, 409);
  for (const value of [false, null, 1, 'true', {}])
    assert.equal((await post(api, { fields: { provider: 'minimax-music3', musicPlan: JSON.stringify({ ...plan(), endingRetry: value }) } })).status, 400);
  for (const provider of ['ace-step15xl', 'stable-audio3'])
    assert.equal((await post(api, { fields: { provider, musicPlan: JSON.stringify(retryPlan) } })).status, 400);
  const next = await post(api, { fields: { provider: 'minimax-music3', musicPlan: JSON.stringify(retryPlan) } });
  assert.equal(next.status, 202);
  assert.notEqual(next.value.id, first.value.id);
  await terminal(root, next.value.id);
  assert.deepEqual(captured, [plan(), retryPlan]);
  assert.equal((await get(api, `jobs/${next.value.id}`)).value.planSha256, sha(JSON.stringify(retryPlan)));
});

test('confirmed MiniMax duration failure persists identity without inventing a candidate or retrying on reload', async t => {
  let calls = 0;
  const { api, root } = await setup(t, async (job, update) => {
    calls++;
    const receipt = { id: job.id, provider: job.provider, promptId: randomUUID(), graphSha256: 'c'.repeat(64) };
    await update({ attempted: true, receipt });
    throw Object.assign(new Error('duration limit'), { code: 'COMPANY_DURATION_LIMIT', confirmedFailure: true, durationFailure: durationFailure(job, receipt) });
  });
  const { value } = await post(api, { fields: { provider: 'minimax-music3' } });
  assert.equal((await terminal(root, value.id)).status, 'failed');
  const output = (await get(api, `jobs/${value.id}`)).value;
  assert.equal(output.failureCode, 'COMPANY_DURATION_LIMIT');
  assert.equal(output.confirmedFailure, true);
  assert.equal(output.durationFailure.jobId, value.id);
  assert.equal(output.durationFailure.sourceAbcSha256, sha(abc));
  assert.match(output.message, /收尾未完成/);
  assert.doesNotMatch(output.message, /候选已保留/);
  assert.equal(output.candidateCount, undefined);
  assert.equal(output.referenceAudit, undefined);
  await assert.rejects(fs.stat(path.join(root, value.id, 'audio.wav')), { code: 'ENOENT' });
  const resumed = fresh();
  await resumed.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async () => assert.fail('reload must not infer') });
  assert.deepEqual((await get(resumed, `jobs/${value.id}`)).value, output);
  assert.equal(calls, 1);
  const record = await saved(root, value.id);
  record.durationFailure.sourceAbcSha256 = 'f'.repeat(64);
  await fs.writeFile(path.join(root, value.id, 'job.json'), JSON.stringify(record));
  const corrupted = fresh();
  await corrupted.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async () => assert.fail('invalid evidence must not infer') });
  const invalid = (await get(corrupted, `jobs/${value.id}`)).value;
  assert.equal(invalid.status, 'unknown');
  assert.equal(invalid.failureCode, undefined);
});

test('unbound duration errors and ordinary inference failures never expose the retryable duration code', async t => {
  const scenarios = [
    { confirmedFailure: false }, { omitAudit: true }, { audit: { jobId: randomUUID() } },
    { audit: { provider: 'stable-audio3' } }, { audit: { promptId: randomUUID() } }, { audit: { graphSha256: 'd'.repeat(64) } },
    { audit: { draftSha256: 'd'.repeat(64) } }, { audit: { scoreSha256: 'd'.repeat(64) } }, { audit: { sourceAbcSha256: 'd'.repeat(64) } },
    { audit: { targetDurationSeconds: 3 } }, { audit: { actualDurationSeconds: 0 } }, { audit: { reason: 'other' } },
    { provider: 'stable-audio3' }, { noReceipt: true }, { noAttempt: true, status: 'failed' },
    { code: 'COMPANY_INFERENCE_FAILED', status: 'failed' },
  ];
  const { api, root } = await setup(t, async (job, update) => {
    const scenario = scenarios[job.seed - 100];
    const receipt = { id: job.id, provider: job.provider, promptId: randomUUID(), graphSha256: 'c'.repeat(64) };
    await update({ attempted: !scenario.noAttempt, ...(scenario.noReceipt ? {} : { receipt }) });
    throw Object.assign(new Error('inference stopped'), { code: scenario.code || 'COMPANY_DURATION_LIMIT',
      confirmedFailure: scenario.confirmedFailure ?? true,
      durationFailure: scenario.omitAudit ? undefined : { ...durationFailure(job, receipt), ...scenario.audit } });
  });
  for (const [index, scenario] of scenarios.entries()) {
    const { value } = await post(api, { fields: { provider: scenario.provider || 'minimax-music3', seed: String(100 + index) } });
    assert.equal((await terminal(root, value.id)).status, scenario.status || 'unknown');
    const output = (await get(api, `jobs/${value.id}`)).value;
    assert.equal(output.failureCode, undefined);
    assert.equal(output.confirmedFailure, undefined);
    assert.equal(output.durationFailure, undefined);
    assert.equal(output.candidateCount, undefined);
  }
});

test('narrative timeline is canonical, survives recovery and changed emotion cannot reuse a request', async t => {
  const musicPlan = { ...plan(), scoringMode: 'narrative' };
  musicPlan.cues = musicPlan.cues.map((c, i) => ({ ...c, narrative: { mood: i ? 'suspenseful' : 'joyful', tension: i ? 85 : 20, transition: i ? 'sudden' : 'gradual' } }));
  let calls = 0;
  const { api, root } = await setup(t, async job => { calls++; assert.deepEqual(job.plan, musicPlan); return finish(job); });
  const requestId = randomUUID();
  const accepted = await post(api, { fields: { requestId, musicPlan: JSON.stringify(musicPlan) } });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.value));
  const completed = await terminal(root, accepted.value.id);
  assert.equal(completed.status, 'completed', JSON.stringify(completed));
  assert.equal((await get(api, `requests/${requestId}`)).value.planSha256, sha(JSON.stringify(musicPlan)));
  const changed = structuredClone(musicPlan); changed.cues[1].narrative.tension = 30;
  assert.equal((await post(api, { fields: { requestId, musicPlan: JSON.stringify(changed) } })).status, 409);
  const badPlans = [];
  for (const patch of [undefined, { mood: 'wrong', tension: 50, transition: 'gradual' }, { mood: 'calm', tension: 101, transition: 'sudden' }, { mood: 'calm', tension: 50, transition: 'cut' }, { mood: 'calm', tension: 50, transition: 'gradual', extra: true }]) {
    const bad = structuredClone(musicPlan); bad.cues[0].narrative = patch; badPlans.push(bad);
  }
  badPlans.push({ ...musicPlan, scoringMode: 'standard' }, { ...musicPlan, scoringMode: undefined });
  const gap = structuredClone(musicPlan); gap.cues[1].start = 2.5; badPlans.push(gap);
  const short = structuredClone(musicPlan); short.cues[1].end = 3.5; badPlans.push(short);
  for (const bad of badPlans) assert.equal((await post(api, { fields: { musicPlan: JSON.stringify(bad) } })).status, 400);
  assert.equal(calls, 1);
});

test('arrangement instructions survive the API and edits cannot reuse an old generation', async t => {
  const musicPlan = { ...plan(), scoringMode: 'narrative' };
  musicPlan.cues = musicPlan.cues.map(c => ({ ...c, narrative: { mood: 'heroic', tension: 50, transition: 'gradual',
    arrangement: { style: 'martial', lead: 'plucked', groove: 'half-time', articulation: 'short' } } }));
  let calls = 0;
  const { api, root } = await setup(t, async job => { calls++; assert.deepEqual(job.plan, musicPlan); return finish(job); });
  const requestId = randomUUID(), fields = { requestId, musicPlan: JSON.stringify(musicPlan) };
  const accepted = await post(api, { fields });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.value));
  assert.equal((await terminal(root, accepted.value.id)).status, 'completed');
  const persisted = JSON.parse(await fs.readFile(path.join(root, accepted.value.id, 'music-plan.json'), 'utf8'));
  assert.deepEqual(persisted.cues[0].narrative.arrangement, musicPlan.cues[0].narrative.arrangement);
  const changed = structuredClone(musicPlan); changed.cues[0].narrative.arrangement.groove = 'driving';
  assert.equal((await post(api, { fields: { requestId, musicPlan: JSON.stringify(changed) } })).status, 409);
  for (const arrangement of [null, {}, { style: 'martial', lead: 'plucked', groove: 'half-time' },
    { ...musicPlan.cues[0].narrative.arrangement, hidden: 'unconsumed' },
    { ...musicPlan.cues[0].narrative.arrangement, lead: 'invented' }]) {
    const bad = structuredClone(musicPlan); bad.cues[0].narrative.arrangement = arrangement;
    assert.equal((await post(api, { fields: { musicPlan: JSON.stringify(bad) } })).status, 400);
  }
  assert.equal(calls, 1);
});

test('scene descriptions and style notes survive validation and participate in the request fingerprint', async t => {
  const musicPlan = { ...plan(), styleNote: 'Unified orchestral theme with a resolved ending.' };
  musicPlan.cues[0].description = 'A quiet approach before the charge.';
  let calls = 0;
  const { api, root } = await setup(t, async job => { calls++; assert.deepEqual(job.plan, musicPlan); return finish(job); });
  const requestId = randomUUID();
  const created = await post(api, { fields: { requestId, musicPlan: JSON.stringify(musicPlan) } });
  assert.equal(created.status, 202);
  const completed = await terminal(root, created.value.id);
  assert.equal(completed.status, 'completed');
  assert.equal((await get(api, `jobs/${created.value.id}`)).value.planSha256, sha(JSON.stringify(musicPlan)));
  for (const field of ['description', 'styleNote']) {
    const changed = structuredClone(musicPlan);
    if (field === 'description') changed.cues[0].description = 'An urgent opening.';
    else changed.styleNote = 'Restrained chamber music.';
    assert.equal((await post(api, { fields: { requestId, musicPlan: JSON.stringify(changed) } })).status, 409);
  }
  assert.equal(calls, 1);
});

test('all three providers persist picture plan and provenance, validate receipts, expose honest reference modes', async t => {
  const captured = [];
  const { api, root } = await setup(t, async (job, update) => {
    captured.push(job);
    await update({ attempted: true });
    assert.deepEqual(job.plan, plan());
    assert.equal(job.sourceAbcSha256, sha(abc));
    assert.equal(job.abcSha256, sha(abc));
    assert.equal(job.seed, 42);
    assert.deepEqual(await fs.readFile(job.draftSongPath), draft);
    return finish(job);
  });
  for (const provider of providers) {
    const created = await post(api, { fields: { provider } });
    assert.equal(created.status, 202, JSON.stringify(created.value));
    const completed = await terminal(root, created.value.id);
    assert.equal(completed.status, 'completed', JSON.stringify(completed));
    const output = (await get(api, `jobs/${created.value.id}`)).value;
    assert.equal(output.referenceAudit.referenceKind, 'text-timeline');
    assert.equal(output.referenceAudit.audioReferenceConsumed, false);
    assert.equal(output.draftSha256, sha(draft));
    assert.equal(output.abcSha256, sha(abc));
    assert.equal(output.sourceAbcSha256, sha(abc));
    assert.equal(output.planSha256, sha(JSON.stringify(plan())));
    assert.equal((await get(api, `jobs/${created.value.id}/score`)).status, 404, 'source ABC cannot masquerade as performed score');
  }
  assert.equal(captured.length, 3);
  const capabilities = (await get(api, 'capabilities')).value.providers;
  for (const provider of providers) {
    const item = capabilities.find(item => item.id === provider);
    assert.equal(item.available, true);
    assert.equal(item.maxVideoSeconds, null);
    assert.equal(item.maxPreviewSeconds, provider === 'ace-step15xl' ? 600 : 0);
    assert.equal(item.input, provider === 'ace-step15xl' ? 'audio-cover' : 'text-timeline');
    assert.deepEqual(item.modes, provider === 'ace-step15xl' ? ['reference', 'text'] : ['text']);
  }
  const request = new Request(`${origin}/api/music/jobs`, { method: 'POST', headers: { Origin: 'https://foreign.invalid' }, body: makeForm() });
  assert.equal((await api.handleSunoRequest(request, '/api/music/jobs')).status, 403);
});

test('ACE accepts text and legacy cover receipts only with matching consumption and source hashes', async t => {
  const scenarios = [
    { patch: { referenceKind: 'text-timeline', audioReferenceConsumed: false }, status: 'completed' },
    { patch: { referenceKind: 'audio-cover', audioReferenceConsumed: true }, status: 'completed' },
    { patch: { referenceKind: 'text-timeline', audioReferenceConsumed: true }, status: 'unknown' },
    { patch: { referenceKind: 'audio-cover', audioReferenceConsumed: false }, status: 'unknown' },
    { patch: { referenceKind: 'audio-cover', audioReferenceConsumed: true, scoreSha256: 'f'.repeat(64) }, status: 'unknown' },
  ];
  const { api, root } = await setup(t, async job => {
    const result = await finish(job);
    Object.assign(result.referenceAudit, scenarios[job.seed - 90].patch);
    return result;
  });
  for (const [index, scenario] of scenarios.entries()) {
    const created = await post(api, { fields: { seed: String(90 + index) } });
    assert.equal(created.status, 202);
    const completed = await terminal(root, created.value.id);
    assert.equal(completed.status, scenario.status, JSON.stringify(completed));
    if (scenario.status === 'completed') assert.equal((await get(api, `jobs/${created.value.id}`)).value.referenceAudit.referenceKind, scenario.patch.referenceKind);
  }
});

test('video revision preserves the frozen ranges and identity and refuses unrelated engines before inference', async t => {
  let calls = 0;
  const revision = { version: 1, baseAudioSha256: 'a'.repeat(64), baseRevisionId: randomUUID(),
    oldVideoSha256: 'd'.repeat(64), newVideoSha256: 'e'.repeat(64), sourceDurationSeconds: 3,
    repairRanges: [{ start: 1, end: 2 }] };
  const musicPlan = { ...plan(), revision };
  const { api, root } = await setup(t, async job => { calls++; assert.deepEqual(job.plan.revision, revision); return finish(job); });
  for (const provider of ['stable-audio3', 'minimax-music3'])
    assert.equal((await post(api, { fields: { provider, musicPlan: JSON.stringify(musicPlan) } })).status, 400);
  const rejected = { ...musicPlan, revision: { ...revision, repairRanges: [{ start: 1, end: 2 }, { start: 1.5, end: 3 }] } };
  assert.equal((await post(api, { fields: { musicPlan: JSON.stringify(rejected) } })).status, 400);
  assert.equal(calls, 0);
  const requestId = randomUUID();
  const accepted = await post(api, { fields: { requestId, musicPlan: JSON.stringify(musicPlan) } });
  assert.equal(accepted.status, 202);
  await terminal(root, accepted.value.id);
  assert.equal((await get(api, `requests/${requestId}`)).value.planSha256, sha(JSON.stringify(musicPlan)));
  assert.equal((await post(api, { fields: { requestId, musicPlan: JSON.stringify({ ...musicPlan,
    revision: { ...revision, baseAudioSha256: 'f'.repeat(64) } }) } })).status, 409);
  assert.equal(calls, 1);
});

test('uploaded BGM accepts a 600 second local source, retains target draft limits and freezes the discriminated plan hash', async t => {
  let calls = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const revision = { version: 1, sourceKind: 'uploaded-bgm', baseAudioSha256: 'a'.repeat(64), baseRevisionId: randomUUID(),
    newVideoSha256: 'e'.repeat(64), sourceDurationSeconds: 600, repairRanges: [{ start: 1, end: 2 }] };
  const musicPlan = { ...plan(), revision }, requestId = randomUUID();
  const { api, root } = await setup(t, async job => {
    calls++; assert.deepEqual(job.plan.revision, revision);
    assert.equal(job.videoDuration, 4);
    assert.deepEqual(await fs.readFile(job.draftSongPath), draft);
    await gate; return finish(job);
  });
  try {
    const accepted = await post(api, { fields: { requestId, musicPlan: JSON.stringify(musicPlan) } });
    assert.equal(accepted.status, 202, JSON.stringify(accepted.value));
    const reordered = { ...musicPlan, revision: Object.fromEntries(Object.entries(revision).reverse()) };
    assert.equal((await post(api, { fields: { requestId, musicPlan: JSON.stringify(reordered) } })).value.id, accepted.value.id);
    const recovered = (await get(api, `requests/${requestId}`)).value;
    assert.equal(recovered.planSha256, sha(JSON.stringify(musicPlan)));
    assert.equal(recovered.videoDuration, 4);
    for (const change of [{ sourceDurationSeconds: 599 }, { baseAudioSha256: 'f'.repeat(64) }, { newVideoSha256: 'f'.repeat(64) }]) {
      assert.equal((await post(api, { fields: { requestId, musicPlan: JSON.stringify({ ...musicPlan, revision: { ...revision, ...change } }) } })).status, 409);
    }
    const { sourceKind, ...legacyBase } = revision;
    assert.equal((await post(api, { fields: { requestId, musicPlan: JSON.stringify({ ...musicPlan,
      revision: { ...legacyBase, oldVideoSha256: 'd'.repeat(64), sourceDurationSeconds: 3 } }) } })).status, 409);
    release();
    assert.equal((await terminal(root, accepted.value.id)).status, 'completed');
    assert.equal((await get(api, `requests/${requestId}`)).value.id, accepted.value.id);
    assert.equal(calls, 1);
  } finally { release(); }
});

test('uploaded BGM rejects invalid kind, old-video fiction, invalid source and unrelated engines before runner invocation', async t => {
  let calls = 0;
  const revision = { version: 1, sourceKind: 'uploaded-bgm', baseAudioSha256: 'a'.repeat(64), baseRevisionId: randomUUID(),
    newVideoSha256: 'e'.repeat(64), sourceDurationSeconds: 600, repairRanges: [{ start: 1, end: 2 }] };
  const { api } = await setup(t, async () => { calls++; });
  const changes = [{ sourceKind: 'video-revision' }, { sourceKind: null }, { oldVideoSha256: 'd'.repeat(64) },
    { oldVideoSha256: null }, { sourceDurationSeconds: null }, { sourceDurationSeconds: 0 },
    { repairRanges: [{ start: 1, end: 5 }] }, { baseAudioSha256: 'wrong' }, { newVideoSha256: 'wrong' }];
  for (const change of changes) {
    assert.equal((await post(api, { fields: { musicPlan: JSON.stringify({ ...plan(), revision: { ...revision, ...change } }) } })).status, 400);
  }
  for (const provider of ['stable-audio3', 'minimax-music3']) {
    assert.equal((await post(api, { fields: { provider, musicPlan: JSON.stringify({ ...plan(), revision }) } })).status, 400);
  }
  for (const videoDuration of ['181', '600']) assert.equal((await post(api, { fields: { videoDuration, musicPlan: JSON.stringify({ ...plan(), revision }) } })).status, 400);
  assert.equal(calls, 0);
});

test('strict form, plan whitelist, finite ranges and byte/hash checks reject before invoking a model', async t => {
  let calls = 0;
  const { api } = await setup(t, async () => { calls++; });
  const variants = [
    { fields: { musicPlan: undefined } }, { fields: { seed: undefined } }, { fields: { abcSha256: undefined } }, { omitDraft: true },
    { fields: { mode: 'score' } }, { fields: { draftSha256: '0'.repeat(64) } }, { fields: { abcSha256: '0'.repeat(64) } },
    { fields: { videoDuration: '4.1' } }, { fields: { seed: '-1' } }, { fields: { musicPlan: 'x'.repeat(32769) } },
    ...[
      { ...plan(), surprise: true }, { ...plan(), version: 2 }, { ...plan(), bpm: 0 }, { ...plan(), bpm: 120.5 },
      { ...plan(), cues: [{ start: 3, end: 2, label: '', emotion: '', energy: 50 }] },
      { ...plan(), cues: [{ start: 0, end: 4, label: '', emotion: '', energy: 101 }] },
      ...[null, 42].map(description => ({ ...plan(), cues: plan().cues.map(cue => ({ ...cue, description })) })),
      ...[null, 42].map(styleNote => ({ ...plan(), styleNote })),
      { ...plan(), hitPoints: [5] }, { ...plan(), musicProfile: { ...plan().musicProfile, voice: 'male' } },
      { ...plan(), motionGuide: { ...plan().motionGuide, points: [{ time: 0, energy: 1.1 }] } },
      { ...plan(), motionGuide: { ...plan().motionGuide, videoDuration: 5 } },
    ].map(item => ({ fields: { musicPlan: JSON.stringify(item) } })),
    { fields: { musicPlan: JSON.stringify(plan()).replace('"bpm":120', '"bpm":1e999') } },
    { fields: { musicPlan: JSON.stringify(plan()).replace('"version":1', '"__proto__":{},"version":1') } },
  ];
  for (const options of variants) {
    const result = await post(api, options);
    assert.ok([400, 415, 422].includes(result.status), JSON.stringify(result));
  }
  assert.equal(calls, 0);
});

test('request id and active fingerprints include seed, draft and normalized plan without duplicate inference', async t => {
  let calls = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const { api, root } = await setup(t, async (job, update) => { calls++; await update({ attempted: true }); await gate; return finish(job); });
  const requestId = randomUUID();
  const first = await post(api, { fields: { requestId } });
  const id = first.value.id;
  try {
    const duplicate = await post(api);
    assert.equal(duplicate.value.id, id);
    const keyReordered = Object.fromEntries(Object.entries(plan()).reverse());
    assert.equal((await post(api, { fields: { musicPlan: JSON.stringify(keyReordered) } })).value.id, id);
    assert.equal((await post(api, { fields: { requestId, seed: '43' } })).status, 409);
    assert.equal((await post(api, { fields: { requestId, musicPlan: JSON.stringify({ ...plan(), style: '日式热血' }) } })).status, 409);
    const changedDraft = Buffer.from(draft); changedDraft[44] ^= 1;
    assert.equal((await post(api, { draft: changedDraft, fields: { requestId } })).status, 409);
    const different = await post(api, { fields: { seed: '43' } });
    assert.notEqual(different.value.id, id);
    release();
    assert.equal((await terminal(root, id)).status, 'completed');
    assert.equal((await terminal(root, different.value.id)).status, 'completed');
    assert.equal(calls, 2);
  } finally { release(); }
});

test('wrong or missing reference audit is unknown and cannot be promoted by manual Suno recovery', async t => {
  let call = 0;
  const { api, root } = await setup(t, async (job, update) => {
    await update({ attempted: true });
    const output = await finish(job);
    if (call++ === 0) delete output.referenceAudit;
    else output.referenceAudit.audioReferenceConsumed = true;
    return output;
  });
  for (const provider of ['ace-step15xl', 'minimax-music3']) {
    const { value } = await post(api, { fields: { provider } });
    assert.equal((await terminal(root, value.id)).status, 'unknown');
    assert.equal((await get(api, `jobs/${value.id}`)).value.referenceAudit, undefined);
    await assert.rejects(fs.stat(path.join(root, value.id, 'audio.wav')), { code: 'ENOENT' });
    await assert.rejects(api.reconcileSunoJob({ id: value.id, audioPath: path.join(root, value.id, 'result.wav') }), { code: 'RECOVERY_NOT_ALLOWED' });
    assert.equal((await post(api, { fields: { provider } })).value.id, value.id);
  }
  assert.equal(call, 2);
});

test('restart and concurrent reads recover only the saved original company attempt', async t => {
  let submissions = 0;
  const { api, root } = await setup(t, async (job, update) => {
    submissions++;
    await fs.writeFile(path.join(job.workDir, 'company-remote-attempt.json'), JSON.stringify({
      id: job.id, provider: job.provider, attempted: true, inputSha256: 'd'.repeat(64), promptId: randomUUID() }));
    await update({ attempted: true });
    throw new api.SunoUnknownError('transport interrupted');
  });
  const { value } = await post(api);
  assert.equal((await terminal(root, value.id)).status, 'unknown');
  const resumed = fresh(); let recoveries = 0;
  await resumed.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async (job, update) => {
    recoveries++;
    assert.equal(job.recoverOnly, true);
    assert.equal(job.id, value.id);
    assert.deepEqual(job.plan, plan());
    await update({ attempted: true });
    return finish(job);
  } });
  assert.equal(recoveries, 0, 'reload alone does not restart unknown inference');
  await Promise.all([get(resumed, `jobs/${value.id}`), get(resumed, `jobs/${value.id}`)]);
  assert.equal((await terminal(root, value.id)).status, 'completed');
  assert.equal(submissions, 1);
  assert.equal(recoveries, 1);
});

test('completed records revalidate their audit and picture plan on restart', async t => {
  const { api, root } = await setup(t, async (job, update) => { await update({ attempted: true }); return finish(job); });
  const ids = [];
  for (const provider of providers) {
    const { value } = await post(api, { fields: { provider } }); ids.push(value.id);
    assert.equal((await terminal(root, value.id)).status, 'completed');
  }
  const record = await saved(root, ids[0]); record.referenceAudit.draftSha256 = 'f'.repeat(64);
  await fs.writeFile(path.join(root, ids[0], 'job.json'), JSON.stringify(record));
  await fs.writeFile(path.join(root, ids[1], 'music-plan.json'), JSON.stringify({ ...plan(), bpm: 121 }));
  const resumed = fresh();
  await resumed.configureSuno({ dataRoot: root, runJob: async () => assert.fail(), runCompanyMusicJob: async () => assert.fail('must not submit on restart') });
  assert.equal((await saved(root, ids[0])).status, 'unknown');
  assert.equal((await saved(root, ids[1])).status, 'unknown');
  assert.equal((await get(resumed, `jobs/${ids[2]}`)).value.status, 'completed');
});

test('only an explicit confirmed model failure becomes failed after submission', async t => {
  let calls = 0;
  const { api, root } = await setup(t, async (job, update) => {
    calls++; await update({ attempted: true });
    const error = new Error('model error'); error.code = 'COMPANY_INFERENCE_FAILED';
    if (job.provider === 'ace-step15xl') error.confirmedFailure = true;
    throw error;
  });
  for (const provider of ['ace-step15xl', 'stable-audio3']) {
    const { value } = await post(api, { fields: { provider } });
    const expected = provider === 'ace-step15xl' ? 'failed' : 'unknown';
    assert.equal((await terminal(root, value.id)).status, expected);
    assert.equal((await get(api, `jobs/${value.id}`)).value.status, expected);
  }
  assert.equal(calls, 2);
});


test('reuse exact original draft across models and restart without creating a job or losing older output', async t => {
  let calls = 0;
  const { api, root } = await setup(t, async job => { calls++; return finish(job); });
  const first = await post(api, { fields: { draftSeed: '42' } });
  assert.equal(first.status, 202);
  await terminal(root, first.value.id);
  const lookup = async (target, projectId = 'picture-score', scoreSha256 = 'b'.repeat(64)) => {
    const request = new Request(origin + '/api/music/drafts?' + new URLSearchParams({ projectId, scoreSha256 }));
    return target.handleSunoRequest(request, '/api/music/drafts');
  };
  const cached = await (await lookup(api)).json();
  assert.equal(cached.jobId, first.value.id);
  assert.equal(cached.draftSha256, sha(draft));
  assert.equal(cached.draftSeed, 42);
  assert.equal(cached.scoreAbc, abc);
  const second = await post(api, { fields: { provider: 'minimax-music3', seed: '999', draftSeed: '42' } });
  await terminal(root, second.value.id);
  assert.notEqual(first.value.id, second.value.id);
  assert.equal((await saved(root, second.value.id)).seed, 999);
  assert.equal((await saved(root, second.value.id)).draftSeed, 42);
  const reopened = fresh();
  await reopened.configureSuno({ dataRoot: root, runJob: async () => assert.fail('lookup must not regenerate'), runCompanyMusicJob: async () => assert.fail('lookup must not regenerate') });
  assert.equal((await (await lookup(reopened)).json()).jobId, first.value.id);
  const route = '/api/music/jobs/' + cached.jobId + '/draft';
  const audio = await reopened.handleSunoRequest(new Request(origin + route), route);
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()), draft);
  assert.equal((await lookup(reopened, 'other-project')).status, 404);
  assert.equal((await lookup(reopened, 'picture-score', 'd'.repeat(64))).status, 404);
  assert.equal((await lookup(reopened, '../bad')).status, 400);
  assert.equal(calls, 2);
  for (const result of [first, second]) {
    const route = '/api/music/jobs/' + result.value.id + '/audio';
    assert.equal((await reopened.handleSunoRequest(new Request(origin + route), route)).status, 200);
  }
  await fs.writeFile(path.join(root, first.value.id, 'draft-song.wav'), 'corrupt');
  assert.equal((await lookup(reopened)).status, 422);
});
