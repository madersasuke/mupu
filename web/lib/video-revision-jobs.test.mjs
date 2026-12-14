import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { canonicalVideoRevisionMusicPlan, readVideoRevisionTask, saveVideoRevisionTask, submitVideoRevision,
  verifyVideoRevisionJob, waitVideoRevision } from './video-revision-jobs.ts';

const STORAGE = 'mupu-video-revision-job-v1';
const id = n => `${n.toString(16).padStart(8, '0')}-1111-4111-8111-111111111111`;
const hash = value => createHash('sha256').update(value).digest('hex');
const ABC = 'X:1\nM:4/4\nK:Dm\nD2F2A2d2|\n';
const duration = 2;
function wav() {
  const frames = Math.ceil(duration * 44100), b = Buffer.alloc(44 + frames * 4);
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(44100, 24); b.writeUInt32LE(176400, 28);
  b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(frames * 4, 40);
  return b;
}
const bytes = wav();
const revision = { version: 1, baseRevisionId: id(1), baseAudioSha256: 'a'.repeat(64), oldVideoSha256: 'b'.repeat(64),
  newVideoSha256: 'c'.repeat(64), sourceDurationSeconds: 3, repairRanges: [{ start: .5, end: 1 }] };
function plan() {
  // Deliberately use renderer order (key before profile), not server validation order.
  return { version: 1, bpm: 96, style: 'guofeng', keyscale: 'D minor', timesignature: '4',
    musicProfile: { stylePrompt: 'Instrumental guqin ensemble', instruments: ['Guqin', 'Pipa'], mood: ['Resolute'], avoid: ['Vocals'] },
    cues: [{ start: 0, end: 2, label: 'Finale', emotion: 'calm', energy: 40 }], hitPoints: [1],
    motionGuide: { sourceSha256: 'd'.repeat(64), videoDuration: duration, intervalSeconds: .5, points: [{ time: 0, energy: .4 }, { time: 1, energy: .7 }] }, revision };
}
function input(patch = {}) {
  return { projectId: 'project-a', projectName: '新版 A', baseRevisionId: id(1), baseAudioSha256: revision.baseAudioSha256,
    videoDuration: duration, seed: 42, draftWav: new Blob([bytes], { type: 'audio/wav' }), draftSha256: hash(bytes),
    scoreAbc: ABC, abcSha256: hash(ABC), scoreSha256: 'e'.repeat(64), prompt: 'Pure instrumental ensemble', musicPlan: JSON.stringify(plan()), ...patch };
}
function task(patch = {}) {
  return { requestId: id(2), projectId: 'project-a', baseRevisionId: id(1), baseAudioSha256: revision.baseAudioSha256,
    provider: 'ace-step15xl', mode: 'reference', draftSha256: hash(bytes), scoreSha256: 'e'.repeat(64), abcSha256: hash(ABC),
    musicPlanSha256: hash(canonicalVideoRevisionMusicPlan(JSON.stringify(plan()), duration).text), targetDurationSeconds: duration,
    seed: 42, revision, status: 'unknown', ...patch };
}
function job(saved, patch = {}) {
  return { id: id(3), provider: saved.provider, mode: saved.mode, status: 'queued', draftSha256: saved.draftSha256,
    scoreSha256: saved.scoreSha256, abcSha256: saved.abcSha256, sourceAbcSha256: saved.abcSha256,
    planSha256: saved.musicPlanSha256, videoDuration: saved.targetDurationSeconds, ...patch };
}
function complete(saved, patch = {}) {
  return job(saved, { status: 'completed', candidateCount: 1,
    referenceAudit: { jobId: id(3), provider: 'ace-step15xl', referenceKind: 'audio-cover', draftSha256: saved.draftSha256,
      scoreSha256: saved.scoreSha256, sourceAbcSha256: saved.abcSha256, graphSha256: 'f'.repeat(64), promptId: id(4),
      sourceDurationSeconds: duration, outputDurationSeconds: duration, audioReferenceConsumed: true }, ...patch });
}
function mock(t, fetcher) {
  const store = new Map(), previousFetch = globalThis.fetch, previousStorage = globalThis.localStorage;
  globalThis.fetch = fetcher;
  globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key) };
  t.after(() => { globalThis.fetch = previousFetch; if (previousStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = previousStorage; });
  return store;
}
const signal = () => new AbortController().signal;

test('canonical plan hash matches actual server validation including revision fields and key ordering', () => {
  const require = createRequire(import.meta.url);
  const { validateRevisionPlan } = require('../../desktop/ace-revision-graph.cjs');
  const source = readFileSync(new URL('../../server/src/suno-jobs.cjs', import.meta.url), 'utf8');
  const validator = source.slice(source.indexOf('function validatedMusicPlan('), source.indexOf('function validatedReferenceAudit('));
  const raw = JSON.stringify(plan());
  const expected = runInNewContext(validator + '\nJSON.stringify(validatedMusicPlan(raw, duration))',
    { Buffer, MEDIA_LIMITS: {maxVideoSeconds:Infinity,maxMotionPoints:3000}, MAX_PLAN: 262144, SunoApiError: Error, validateRevisionPlan, raw, duration });
  assert.notEqual(raw, expected);
  assert.equal(canonicalVideoRevisionMusicPlan(raw, duration).text, expected);
});

test('narrative revision canonical identity agrees with server and preserves all emotional controls', () => {
  const require = createRequire(import.meta.url);
  const { validateRevisionPlan } = require('../../desktop/ace-revision-graph.cjs');
  const { checkedArrangement, arrangementValues } = require('../../server/src/narrative-arrangement.cjs');
  const source = readFileSync(new URL('../../server/src/suno-jobs.cjs', import.meta.url), 'utf8');
  const validator = source.slice(source.indexOf('function validatedMusicPlan('), source.indexOf('function validatedReferenceAudit('));
  const p = plan(); p.scoringMode = 'narrative'; p.cues[0].narrative = { transition: 'sudden', tension: 80, mood: 'suspenseful',
    arrangement: { style: 'suspense', lead: 'bowed', groove: 'sparse', articulation: 'sustained' } };
  const raw = JSON.stringify(p);
  const expected = runInNewContext(`const checkedArrangement = ${checkedArrangement.toString()};\n` + validator + '\nJSON.stringify(validatedMusicPlan(raw, duration))',
    { Buffer, MEDIA_LIMITS: {maxVideoSeconds:Infinity,maxMotionPoints:3000}, MAX_PLAN: 262144, SunoApiError: Error, validateRevisionPlan, arrangementValues, raw, duration });
  assert.equal(canonicalVideoRevisionMusicPlan(raw, duration).text, expected);
});

test('the single POST follows durable identity reservation and carries exact full WAV and canonical source', async t => {
  const methods = [];
  mock(t, async (url, options) => {
    methods.push(options.method); assert.equal(url, '/api/music/jobs');
    const saved = readVideoRevisionTask(); assert.equal(saved.status, 'unknown');
    assert.equal(options.body.get('requestId'), saved.requestId);
    assert.equal(options.body.get('provider'), 'ace-step15xl'); assert.equal(options.body.get('mode'), 'reference');
    assert.equal(options.body.get('scoreAbc'), ABC); assert.equal(options.body.get('seed'), '42');
    assert.equal(hash(await options.body.get('draftSong').bytes()), saved.draftSha256);
    assert.equal(hash(options.body.get('musicPlan')), saved.musicPlanSha256);
    return Response.json(job(saved), { status: 202 });
  });
  const result = await submitVideoRevision(input({ scoreAbc: ABC.replaceAll('\n', '\r\n') }), signal(), () => {});
  assert.equal(result.jobId, id(3)); assert.equal(readVideoRevisionTask().status, 'unknown');
  assert.deepEqual(methods, ['POST']);
});

test('lost POST receipt and reload recover by request GET then download exactly one candidate', async t => {
  const calls = []; let recovering = false;
  mock(t, async (url, options = {}) => {
    calls.push([options.method || 'GET', url]);
    if (!recovering) throw new TypeError('network lost');
    if (url.endsWith('/audio')) return new Response(new Blob(['verified-candidate']));
    assert.equal(url, `/api/music/requests/${readVideoRevisionTask().requestId}`);
    return Response.json(complete(readVideoRevisionTask()));
  });
  await assert.rejects(submitVideoRevision(input(), signal(), () => {}), /network lost/);
  assert.equal(readVideoRevisionTask().jobId, undefined);
  await assert.rejects(submitVideoRevision(input({ projectId: 'other' }), signal(), () => {}), /找回/);
  recovering = true;
  const result = await waitVideoRevision(readVideoRevisionTask(), signal(), () => {});
  assert.equal(await result.blob.text(), 'verified-candidate'); assert.equal(result.task.status, 'completed');
  assert.deepEqual(calls.map(c => c[0]), ['POST', 'GET', 'GET']);
  assert.equal(calls[2][1], `/api/music/jobs/${id(3)}/audio`);
});

test('wrong job ID, provider, mode, plan/source hashes or target duration cannot be adopted', async t => {
  const store = mock(t, async () => { throw new Error('replaced'); });
  const patches = [{ id: 'invalid' }, { provider: 'stable-audio3' }, { mode: 'score' }, { draftSha256: '0'.repeat(64) },
    { abcSha256: '0'.repeat(64) }, { scoreSha256: '0'.repeat(64) }, { sourceAbcSha256: '0'.repeat(64) },
    { planSha256: '0'.repeat(64) }, { videoDuration: 3 }];
  for (const patch of patches) {
    store.clear(); let count = 0;
    globalThis.fetch = async () => { count++; return Response.json(job(readVideoRevisionTask(), patch), { status: 202 }); };
    await assert.rejects(submitVideoRevision(input(), signal(), () => {}), /不一致/);
    assert.equal(count, 1); assert.equal(readVideoRevisionTask().status, 'unknown'); assert.equal(readVideoRevisionTask().jobId, undefined);
  }
  assert.throws(() => verifyVideoRevisionJob(task({ jobId: id(3) }), job(task(), { id: id(9) })), /不一致/);
});

test('completion audit and single-candidate count are checked before any download', async t => {
  const store = mock(t, async () => { throw new Error('replaced'); });
  for (const patch of [{ candidateCount: 2 }, { referenceAudit: undefined },
    ...[{ audioReferenceConsumed: false }, { draftSha256: '0'.repeat(64) }, { graphSha256: 'bad' }, { sourceDurationSeconds: 4 },
      { provider: 'suno' }, { sourceAbcSha256: '0'.repeat(64) }].map(change => ({ referenceAudit: { ...complete(task()).referenceAudit, ...change } }))]) {
    store.clear(); const saved = task({ jobId: id(3) }); saveVideoRevisionTask(saved); let calls = 0;
    globalThis.fetch = async url => { calls++; assert.ok(!url.endsWith('/audio')); return Response.json(complete(saved, patch)); };
    await assert.rejects(waitVideoRevision(saved, signal(), () => {}), /完整性/);
    assert.equal(calls, 1); assert.equal(readVideoRevisionTask().status, 'unknown');
  }
});

test('known completed task retries only its GET and audio download after download failure', async t => {
  const saved = task({ jobId: id(3), status: 'completed' }); let succeed = false; const calls = [];
  mock(t, async (url, options = {}) => {
    calls.push(options.method || 'GET');
    return url.endsWith('/audio') ? succeed ? new Response(new Blob(['audio'])) : new Response('', { status: 503 }) : Response.json(complete(saved));
  });
  saveVideoRevisionTask(saved);
  await assert.rejects(waitVideoRevision(saved, signal(), () => {}), /取回/);
  succeed = true; assert.equal((await waitVideoRevision(readVideoRevisionTask(), signal(), () => {})).blob.size, 5);
  assert.deepEqual(calls, ['GET', 'GET', 'GET', 'GET']);
});

test('invalid WAV frame count, channels, sample rate or hashes never sends a request', async t => {
  let calls = 0; mock(t, async () => { calls++; throw new Error('must not fetch'); });
  const mono = Buffer.from(bytes); mono.writeUInt16LE(1, 22);
  const rate = Buffer.from(bytes); rate.writeUInt32LE(48000, 24);
  const short = Buffer.from(bytes.subarray(0, bytes.length - 4)); short.writeUInt32LE(short.length - 8, 4); short.writeUInt32LE(short.length - 44, 40);
  for (const patch of [{ draftSha256: '0'.repeat(64) }, { abcSha256: '0'.repeat(64) },
    ...[mono, rate, short].map(b => ({ draftWav: new Blob([b]), draftSha256: hash(b) }))]) {
    await assert.rejects(submitVideoRevision(input(patch), signal(), () => {}), /WAV|校验值/);
    assert.equal(readVideoRevisionTask(), null);
  }
  assert.equal(calls, 0);
});

test('base version/range mismatches and missing revision plan are rejected before POST', async t => {
  let calls = 0; mock(t, async () => { calls++; throw new Error('must not fetch'); });
  for (const change of [{ baseAudioSha256: '0'.repeat(64) }, { baseRevisionId: id(9) },
    { repairRanges: [{ start: .8, end: .9 }, { start: .5, end: 1 }] }, { repairRanges: [{ start: 0, end: 3 }] }]) {
    await assert.rejects(submitVideoRevision(input({ musicPlan: JSON.stringify({ ...plan(), revision: { ...revision, ...change } }) }), signal(), () => {}), /无法核对/);
  }
  await assert.rejects(submitVideoRevision(input({ musicPlan: JSON.stringify({ ...plan(), revision: undefined }) }), signal(), () => {}), /无法核对/);
  assert.equal(calls, 0);
});

test('storage failure, corrupt pending record and overlapping submit all prevent duplicate POSTs', async t => {
  let calls = 0; const store = mock(t, async () => { calls++; return Response.json(job(readVideoRevisionTask()), { status: 202 }); });
  const set = globalThis.localStorage.setItem; globalThis.localStorage.setItem = () => { throw new Error('quota denied'); };
  await assert.rejects(submitVideoRevision(input(), signal(), () => {}), /quota denied/); assert.equal(calls, 0);
  globalThis.localStorage.setItem = () => {};
  await assert.rejects(submitVideoRevision(input(), signal(), () => {}), /未能持久保存/); assert.equal(calls, 0);
  globalThis.localStorage.setItem = set; store.set(STORAGE, '{bad');
  await assert.rejects(submitVideoRevision(input(), signal(), () => {}), /找回/); assert.equal(store.get(STORAGE), '{bad'); assert.equal(calls, 0);
  store.clear(); const results = await Promise.allSettled([submitVideoRevision(input(), signal(), () => {}), submitVideoRevision(input(), signal(), () => {})]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1); assert.equal(calls, 1);
});

test('cancellation after fingerprinting or before POST leaves no phantom task', async t => {
  let calls = 0; mock(t, async () => { calls++; throw new Error('must not fetch'); });
  const controller = new AbortController(), realDigest = crypto.subtle.digest.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'digest', async (...args) => { const result = await realDigest(...args); controller.abort(); return result; });
  await assert.rejects(submitVideoRevision(input(), controller.signal, () => {}), { name: 'AbortError' });
  assert.equal(readVideoRevisionTask(), null); assert.equal(calls, 0);
  t.mock.restoreAll(); const next = new AbortController();
  await assert.rejects(submitVideoRevision(input(), next.signal, saved => { if (saved) next.abort(); }), { name: 'AbortError' });
  assert.equal(readVideoRevisionTask(), null); assert.equal(calls, 0);
});

test('HTTP uncertainty preserves original request; recovery 404 never submits again', async t => {
  let count = 0;
  mock(t, async (url, options = {}) => { count++; return Response.json({ error: 'Original receipt unavailable' }, { status: options.method === 'POST' ? 503 : 404 }); });
  await assert.rejects(submitVideoRevision(input(), signal(), () => {}), /unavailable/);
  const saved = readVideoRevisionTask(); assert.ok(saved?.requestId);
  await assert.rejects(waitVideoRevision(saved, signal(), () => {}), /unavailable/);
  assert.equal(readVideoRevisionTask().requestId, saved.requestId); assert.equal(count, 2);
});

test('definite request rejections clear reservation and notify the UI so corrected input can retry', async t => {
  const notifications = [], statuses = [400, 403, 413, 415, 422]; let count = 0;
  mock(t, async () => {
    const saved = readVideoRevisionTask(); assert.ok(saved?.requestId); count++;
    if (statuses.length) return Response.json({ error: 'Input rejected before acceptance' }, { status: statuses.shift() });
    return Response.json(job(saved), { status: 202 });
  });
  for (let i = 0; i < 5; i++) {
    await assert.rejects(submitVideoRevision(input(), signal(), value => notifications.push(value)), /before acceptance/);
    assert.equal(readVideoRevisionTask(), null);
    assert.equal(notifications.at(-1), null);
  }
  assert.equal((await submitVideoRevision(input(), signal(), () => {})).jobId, id(3));
  assert.equal(count, 6);
});

test('durable record rejects mutation of original identity and corrupt records read as unavailable', t => {
  const store = mock(t, async () => { throw new Error('no network'); });
  const saved = task(); saveVideoRevisionTask(saved);
  assert.throws(() => saveVideoRevisionTask({ ...saved, baseAudioSha256: '0'.repeat(64), revision: { ...revision, baseAudioSha256: '0'.repeat(64) } }), /身份已变化/);
  assert.equal(readVideoRevisionTask().baseAudioSha256, revision.baseAudioSha256);
  for (const patch of [{ provider: 'suno' }, { targetDurationSeconds: null }, { seed: -1 }, { musicPlanSha256: '' }, { revision: undefined }]) {
    store.set(STORAGE, JSON.stringify({ ...saved, ...patch })); assert.equal(readVideoRevisionTask(), null);
  }
});

function uploadedPlan(sourceDurationSeconds = 600) {
  const { oldVideoSha256, ...rest } = revision;
  return { ...plan(), revision: { ...rest, sourceKind: 'uploaded-bgm', sourceDurationSeconds } };
}
function uploadedTask(patch = {}) {
  const canonical = canonicalVideoRevisionMusicPlan(JSON.stringify(uploadedPlan()), duration);
  return task({ revision: canonical.revision, musicPlanSha256: hash(canonical.text), ...patch });
}

test('legacy canonical bytes stay fixed and uploaded-source canonical order matches the server without an old video', () => {
  const require = createRequire(import.meta.url), { validateRevisionPlan } = require('../../desktop/ace-revision-graph.cjs');
  const source = readFileSync(new URL('../../server/src/suno-jobs.cjs', import.meta.url), 'utf8');
  const validator = source.slice(source.indexOf('function validatedMusicPlan('), source.indexOf('function validatedReferenceAudit('));
  const legacy = plan();
  const expectedLegacy = JSON.stringify({ version: legacy.version, bpm: legacy.bpm, style: legacy.style,
    musicProfile: legacy.musicProfile, cues: legacy.cues, hitPoints: legacy.hitPoints, motionGuide: legacy.motionGuide,
    keyscale: legacy.keyscale, timesignature: legacy.timesignature, revision: {
      version: 1, baseAudioSha256: revision.baseAudioSha256, baseRevisionId: revision.baseRevisionId,
      oldVideoSha256: revision.oldVideoSha256, newVideoSha256: revision.newVideoSha256,
      sourceDurationSeconds: revision.sourceDurationSeconds, repairRanges: revision.repairRanges } });
  assert.equal(canonicalVideoRevisionMusicPlan(JSON.stringify(legacy), duration).text, expectedLegacy);
  for (const seconds of [182, 599.999999, 600]) {
    const raw = JSON.stringify(uploadedPlan(seconds));
    const expected = runInNewContext(validator + '\nJSON.stringify(validatedMusicPlan(raw, duration))',
      { Buffer, MEDIA_LIMITS: {maxVideoSeconds:Infinity,maxMotionPoints:3000}, MAX_PLAN: 262144, SunoApiError: Error, validateRevisionPlan, raw, duration });
    const actual = canonicalVideoRevisionMusicPlan(raw, duration);
    assert.equal(actual.text, expected);
    assert.equal(actual.revision.sourceKind, 'uploaded-bgm');
    assert.equal(Object.hasOwn(actual.revision, 'oldVideoSha256'), false);
    assert.deepEqual(Object.keys(actual.revision), ['version', 'sourceKind', 'baseAudioSha256', 'baseRevisionId', 'newVideoSha256', 'sourceDurationSeconds', 'repairRanges']);
    assert.notEqual(hash(actual.text), hash(expectedLegacy));
  }
});

test('uploaded source contracts reject unknown kinds, old-video fields and source overflow before any POST', async t => {
  let calls = 0; mock(t, async () => { calls++; throw new Error('must not fetch'); });
  const changes = [{ sourceKind: 'video-revision' }, { sourceKind: null }, { sourceKind: '' },
    { oldVideoSha256: revision.oldVideoSha256 }, { oldVideoSha256: null }, { sourceDurationSeconds: Infinity },
    { sourceDurationSeconds: 0 }, { repairRanges: [{ start: .5, end: 2.01 }] }];
  for (const change of changes) {
    const value = uploadedPlan(); value.revision = { ...value.revision, ...change };
    await assert.rejects(submitVideoRevision(input({ musicPlan: JSON.stringify(value) }), signal(), () => {}), /无法核对/);
    assert.equal(readVideoRevisionTask(), null);
  }
  const legacy = plan(); legacy.revision = { ...legacy.revision, sourceDurationSeconds: 720 };
  assert.equal(canonicalVideoRevisionMusicPlan(JSON.stringify(legacy), duration).revision.sourceDurationSeconds,720);
  await assert.rejects(submitVideoRevision(input({ videoDuration: Infinity, musicPlan: JSON.stringify(uploadedPlan()) }), signal(), () => {}), /无效/);
  assert.equal(calls, 0);
});

test('uploaded BGM submits only the exact target-length draft while source provenance may describe 600 local seconds', async t => {
  const calls = [];
  mock(t, async (url, options) => {
    calls.push([url, options.method]);
    const saved = readVideoRevisionTask(), form = options.body, submitted = JSON.parse(form.get('musicPlan'));
    assert.equal(saved.status, 'unknown'); assert.equal(saved.revision.sourceKind, 'uploaded-bgm');
    assert.equal(submitted.revision.sourceDurationSeconds, 600);
    assert.equal(Object.hasOwn(submitted.revision, 'oldVideoSha256'), false);
    assert.equal(form.get('videoDuration'), '2');
    assert.equal(hash(await form.get('draftSong').bytes()), hash(bytes));
    assert.equal(form.has('originalBgm'), false);
    assert.equal(form.has('reference'), false);
    assert.equal(hash(form.get('musicPlan')), saved.musicPlanSha256);
    return Response.json(job(saved), { status: 202 });
  });
  const saved = await submitVideoRevision(input({ musicPlan: JSON.stringify(uploadedPlan()) }), signal(), () => {});
  assert.equal(saved.revision.sourceKind, 'uploaded-bgm');
  assert.equal(saved.revision.sourceDurationSeconds, 600);
  assert.deepEqual(calls, [['/api/music/jobs', 'POST']]);
  assert.throws(() => verifyVideoRevisionJob(saved, complete(saved, { referenceAudit: {
    ...complete(saved).referenceAudit, sourceDurationSeconds: 600 } })), /完整性/, 'model input audit must measure the target draft');
});

test('uploaded request kind and source fingerprint survive lost receipt and GET-only recovery', async t => {
  const calls = []; let recovering = false;
  mock(t, async (url, options = {}) => {
    calls.push([options.method || 'GET', url]);
    if (!recovering) throw new TypeError('lost uploaded BGM receipt');
    const saved = readVideoRevisionTask(); assert.equal(saved.revision.sourceKind, 'uploaded-bgm');
    if (url.endsWith('/audio')) return new Response(new Blob(['candidate']));
    assert.equal(url, `/api/music/requests/${saved.requestId}`);
    return Response.json(complete(saved));
  });
  await assert.rejects(submitVideoRevision(input({ musicPlan: JSON.stringify(uploadedPlan()) }), signal(), () => {}), /lost uploaded/);
  const saved = readVideoRevisionTask();
  assert.equal(saved.revision.sourceKind, 'uploaded-bgm'); assert.equal(saved.revision.sourceDurationSeconds, 600);
  assert.equal(saved.jobId, undefined);
  await assert.rejects(submitVideoRevision(input(), signal(), () => {}), /找回/);
  recovering = true;
  const result = await waitVideoRevision(readVideoRevisionTask(), signal(), () => {});
  assert.equal(await result.blob.text(), 'candidate');
  assert.deepEqual(calls.map(value => value[0]), ['POST', 'GET', 'GET']);
  assert.equal(result.task.musicPlanSha256, saved.musicPlanSha256);
  assert.equal(result.task.revision.sourceKind, 'uploaded-bgm');
});

test('durable uploaded tasks cannot switch kind or mutate source duration under the same request', t => {
  const store = mock(t, async () => { throw new Error('no network'); });
  const saved = uploadedTask(); saveVideoRevisionTask(saved);
  for (const changed of [
    { ...saved, revision: { ...saved.revision, sourceDurationSeconds: 599 } },
    { ...saved, revision, musicPlanSha256: task().musicPlanSha256 },
    { ...saved, revision: { ...saved.revision, baseAudioSha256: 'f'.repeat(64) }, baseAudioSha256: 'f'.repeat(64) },
  ]) assert.throws(() => saveVideoRevisionTask(changed), /身份已变化/);
  assert.equal(readVideoRevisionTask().revision.sourceKind, 'uploaded-bgm');
  assert.equal(readVideoRevisionTask().revision.sourceDurationSeconds, 600);
  store.set(STORAGE, JSON.stringify({ ...saved, revision: { ...saved.revision, oldVideoSha256: revision.oldVideoSha256 } }));
  assert.equal(readVideoRevisionTask(), null);
});
