import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeSyntheticMusicProject } from '../tests/fixtures/synthetic-music-project.mjs';
import { serializeMusicPlan, companyReferenceKind, companyMusicMode, supportsPreviewAudio } from './company-music.ts';
import { hasCompleteReferenceAudit, hasCompleteYueAudit, matchesYueReceipt, persistYueJob, readYueJob } from './yue-jobs.ts';
import { buildMusicPrompts, pictureMusicTimeline } from './music-prompts.ts';
import { validateAudioRevision } from './audio-revisions.ts';

const project = makeSyntheticMusicProject();
const id = '33333333-1111-4111-8111-111111111111';
const abc = 'a'.repeat(64), score = 'b'.repeat(64), draft = 'c'.repeat(64);
const providers = ['ace-step15xl', 'stable-audio3', 'minimax-music3'];

test('ending retry is opt-in application state and leaves every ordinary plan byte unchanged', () => {
  const original = serializeMusicPlan(project);
  assert.equal(serializeMusicPlan(project, {}), original);
  assert.equal(serializeMusicPlan(project, { endingRetry: false }), original);
  assert.equal(Object.hasOwn(JSON.parse(original), 'endingRetry'), false);
  const retry = JSON.parse(serializeMusicPlan(project, { endingRetry: true }));
  assert.equal(retry.endingRetry, true);
  delete retry.endingRetry;
  assert.equal(JSON.stringify(retry), original);
  assert.equal(Object.hasOwn(project, 'endingRetry'), false);
});

test('narrative serialization preserves mood separately from motion and rejects missing or discontinuous segments', () => {
  const complex = { ...project, scoringMode: 'narrative', cues: project.cues.map((c, i) => ({ ...c, narrative: { mood: i % 2 ? 'suspenseful' : 'joyful', tension: i % 2 ? 85 : 20, transition: i % 2 ? 'sudden' : 'gradual' } })) };
  const plan = JSON.parse(serializeMusicPlan(complex));
  assert.equal(plan.scoringMode, 'narrative');
  assert.deepEqual(plan.cues.map(c => c.narrative), complex.cues.map(c => c.narrative));
  assert.deepEqual(plan.cues.map(c => c.energy), project.cues.map(c => c.energy));
  assert.equal(serializeMusicPlan({ ...project, scoringMode: 'standard' }), serializeMusicPlan(project));
  for (const change of [{ narrative: undefined }, { narrative: { mood: 'heroic', tension: 101, transition: 'gradual' } }, { start: .2 }]) {
    assert.throws(() => serializeMusicPlan({ ...complex, cues: complex.cues.map((c, i) => i ? c : { ...c, ...change }) }));
  }
});
function job(provider) {
  return { id, provider, mode: 'reference', status: 'completed', abcSha256: abc, scoreSha256: score, draftSha256: draft,
    referenceAudit: { jobId: id, provider, referenceKind: companyReferenceKind(provider), draftSha256: draft,
      scoreSha256: score, sourceAbcSha256: abc, graphSha256: 'd'.repeat(64), promptId: id,
      sourceDurationSeconds: project.duration, outputDurationSeconds: project.duration, audioReferenceConsumed: companyReferenceKind(provider) === 'audio-cover' } };
}

test('company plan preserves the original cue times, hits, motion source and actual sketch key', () => {
  const original = JSON.stringify(project), plan = JSON.parse(serializeMusicPlan(project));
  assert.equal(JSON.stringify(project), original);
  assert.equal(plan.keyscale, 'D minor'); assert.equal(plan.timesignature, '4');
  assert.equal(plan.bpm, 100); assert.equal(plan.motionGuide.sourceSha256, project.motionGuide.sourceSha256);
  assert.deepEqual(plan.hitPoints, project.hitPoints);
  assert.deepEqual(plan.cues.map(c => [c.start, c.end, c.energy, c.emotion]), project.cues.map(c => [c.start, c.end, c.energy, c.emotion]));
  assert.deepEqual(plan.musicProfile.instruments, project.musicProfile.instruments);
  assert.equal(plan.motionGuide.points.length, project.motionGuide.points.length);
  plan.motionGuide.points.forEach((point, i) => { assert.equal(point.time, project.motionGuide.points[i].time); assert.ok(Math.abs(point.energy - project.motionGuide.points[i].energy) <= 0.0005); });
  assert.ok(Buffer.byteLength(JSON.stringify(plan)) <= 32 * 1024);
  assert.equal(JSON.parse(serializeMusicPlan({ ...project, style: 'emotional', bpm: 500 })).keyscale, 'F major');
  assert.equal(JSON.parse(serializeMusicPlan({ ...project, bpm: 500 })).bpm, 180);
});

test('company plan preserves optional scene descriptions and the existing style note', () => {
  const detailed = { ...project, styleNote: 'Unified orchestral theme with a resolved ending.',
    cues: project.cues.map((cue, index) => ({ ...cue, description: `Scene ${index}: the action builds.` })) };
  const plan = JSON.parse(serializeMusicPlan(detailed));
  assert.equal(plan.styleNote, detailed.styleNote);
  assert.deepEqual(plan.cues.map(cue => cue.description), detailed.cues.map(cue => cue.description));
  const legacy = JSON.parse(serializeMusicPlan({ ...project, styleNote: undefined,
    cues: project.cues.map(cue => ({ ...cue, description: undefined })) }));
  assert.equal(Object.hasOwn(legacy, 'styleNote'), false);
  assert.ok(legacy.cues.every(cue => !Object.hasOwn(cue, 'description')));
});

test('all three model prompts retain picture timing and instrumental constraints; MiniMax uses official sections', () => {
  for (const provider of providers) {
    const prompt = buildMusicPrompts(project, provider).stylePrompt;
    assert.ok(prompt.includes(pictureMusicTimeline(project)));
    for (const cue of project.cues) assert.ok(prompt.includes(`${Number(cue.start.toFixed(2))}-${Number(cue.end.toFixed(2))}s`));
    assert.match(prompt, /Guqin/); assert.match(prompt, /no vocals/i); assert.match(prompt, /no choir/i);
    assert.match(prompt, /Picture accents at/);
    if (provider === 'minimax-music3') {
      assert.match(prompt, /^Global Metadata:/); assert.match(prompt, /\nVocal Details:/); assert.match(prompt, /\nArrangement:/);
      assert.doesNotMatch(prompt, /retain the reference melody/);
    }
  }
});

test('manual directions replace stale visual profiles with a complete matching instrumental profile', () => {
  const manual = { ...project, style: 'epic', musicDirection: 'game-japanese-anime', musicStyleSource: 'manual' };
  const plan = JSON.parse(serializeMusicPlan(manual));
  assert.match(plan.musicProfile.stylePrompt, /Japanese shonen/);
  assert.ok(plan.musicProfile.instruments.includes('melodic electric guitar leads'));
  assert.ok(plan.musicProfile.mood.length > 0); assert.ok(plan.musicProfile.avoid.includes('Vocals'));
  assert.doesNotMatch(JSON.stringify(plan.musicProfile), /guqin|Three Kingdoms|war drums/i);
  assert.equal(plan.keyscale, 'D minor');
  assert.deepEqual(plan.cues.map(c => [c.start, c.end]), project.cues.map(c => [c.start, c.end]));
});

test('reference receipts bind provider, source, graph and actual reference capability independently of YuE proofs', () => {
  for (const provider of providers) {
    const current = job(provider), saved = { ...current, projectId: project.id, requestId: id };
    assert.equal(matchesYueReceipt(saved, current, project.id), true);
    assert.equal(hasCompleteReferenceAudit(current, provider, project.duration), true);
    assert.equal(hasCompleteYueAudit(current), false);
    assert.equal(matchesYueReceipt(saved, { ...current, provider: 'yue2', mode: 'score' }, project.id), false);
    for (const patch of [{ provider: 'other' }, { jobId: 'other' }, { draftSha256: 'e'.repeat(64) },
      { scoreSha256: abc }, { sourceAbcSha256: score }, { graphSha256: 'invalid' }, { promptId: 'invalid' },
      { sourceDurationSeconds: project.duration + 1 }, { outputDurationSeconds: NaN },
      { audioReferenceConsumed: !current.referenceAudit.audioReferenceConsumed },
      { referenceKind: current.referenceAudit.referenceKind === 'audio-cover' ? 'text-timeline' : 'audio-cover' }]) {
      assert.equal(hasCompleteReferenceAudit({ ...current, referenceAudit: { ...current.referenceAudit, ...patch } }, provider, project.duration), false, JSON.stringify(patch));
    }
    assert.equal(hasCompleteReferenceAudit({ ...current, referenceAudit: undefined }, provider, project.duration), false);
  }
});

test('ACE accepts audio cover receipts with matching consumption and unchanged provenance checks', () => {
  assert.equal(companyReferenceKind('ace-step15xl'), 'audio-cover');
  const current = job('ace-step15xl');
  const legacy = { ...current, referenceAudit: { ...current.referenceAudit, referenceKind: 'audio-cover', audioReferenceConsumed: true } };
  assert.equal(hasCompleteReferenceAudit(legacy, 'ace-step15xl', project.duration), true);
  for (const patch of [{ audioReferenceConsumed: false }, { referenceKind: 'text-timeline' },
    { draftSha256: 'e'.repeat(64) }, { scoreSha256: abc }, { sourceAbcSha256: score }, { graphSha256: 'invalid' }]) {
    assert.equal(hasCompleteReferenceAudit({ ...legacy, referenceAudit: { ...legacy.referenceAudit, ...patch } }, 'ace-step15xl', project.duration), false);
  }
});

test('audio-capable models use preview inputs; MiniMax automatically uses real text mode', () => {
  for (const provider of ['yue2','ace-step15xl']) {
    assert.equal(supportsPreviewAudio(provider), true);
    assert.equal(companyMusicMode(provider,'guided-draft'), provider === 'yue2' ? 'score' : 'reference');
    assert.equal(companyMusicMode(provider,'structure-original'),'text');
  }
  assert.equal(supportsPreviewAudio('suno'), true);
  assert.equal(supportsPreviewAudio('minimax-music3'), false);
  assert.equal(companyMusicMode('minimax-music3','guided-draft'),'text');
  assert.equal(supportsPreviewAudio('stable-audio3'),false);
  assert.equal(companyMusicMode('stable-audio3','guided-draft'),'text');
  assert.equal(companyReferenceKind('stable-audio3'),'text-timeline');
});

test('restart retains a new provider in the backward-compatible task store and provenance has no invented score', t => {
  const previous = globalThis.localStorage, values = new Map();
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
  t.after(() => { if (previous === undefined) delete globalThis.localStorage; else globalThis.localStorage = previous; });
  for (const provider of providers) {
    persistYueJob({ status: 'idle' });
    const current = { ...job(provider), projectId: project.id, requestId: id, status: 'running' };
    persistYueJob(current);
    const restored = readYueJob(); assert.equal(restored.status, 'unknown'); assert.equal(restored.provider, provider);
    assert.equal(matchesYueReceipt(restored, job(provider), project.id), true);
    assert.ok(values.has('mupu-yue-job-v1'));
    const revision = validateAudioRevision({ id, title: '原版', kind: provider, created: '2026-10-24T00:00:00Z',
      fingerprint: '{}', audioSha256: draft, generationSource: { provider, jobId: id, candidateIndex: 0 } });
    assert.equal(revision.generationSource.provider, provider); assert.equal(revision.scoreSource, undefined);
  }
});


test('public synthetic projects cover independent styles and time axes without private QA files', () => {
  for (const [style, duration, bpm] of [['epic', 24, 100], ['emotional', 11.5, 84], ['electronic', 65.25, 128]]) {
    const value = makeSyntheticMusicProject({ style, duration, bpm });
    const plan = JSON.parse(serializeMusicPlan(value));
    assert.equal(plan.style, style);
    assert.equal(plan.bpm, bpm);
    assert.equal(plan.motionGuide.videoDuration, duration);
    assert.equal(plan.cues[0].start, 0);
    assert.equal(plan.cues.at(-1).end, duration);
    assert.ok(plan.cues.every((cue, index) => !index || cue.start === plan.cues[index - 1].end));
    assert.deepEqual(plan.hitPoints, value.hitPoints);
  }
  const first = makeSyntheticMusicProject(), second = makeSyntheticMusicProject();
  first.cues[0].energy = 1;
  first.motionGuide.points[0].energy = 1;
  assert.equal(second.cues[0].energy, 28);
  assert.equal(second.motionGuide.points[0].energy, .4);
});
