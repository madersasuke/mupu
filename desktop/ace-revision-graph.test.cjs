'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validateRevisionPlan } = require('./ace-revision-graph.cjs');
const { buildMusicModelGraph } = require('./music-model-graphs.cjs');
const { validateAceRevisionGraph, expectedRevisionAudit } = require('./ace-revision-audit.cjs');
const base = () => ({ version: 1, baseAudioSha256: 'a'.repeat(64), baseRevisionId: '12345678-1234-4234-8234-123456789abc',
  oldVideoSha256: 'b'.repeat(64), newVideoSha256: 'c'.repeat(64), sourceDurationSeconds: 24, repairRanges: [{ start: .5, end: 1.5 }] });
const uploaded = () => { const { oldVideoSha256, ...rest } = base(); return { ...rest, sourceKind: 'uploaded-bgm', sourceDurationSeconds: 600 }; };

test('legacy canonical bytes and field order remain unchanged for frozen recovery', () => {
  const v = base();
  const expected = { version: 1, baseAudioSha256: v.baseAudioSha256, baseRevisionId: v.baseRevisionId,
    oldVideoSha256: v.oldVideoSha256, newVideoSha256: v.newVideoSha256, sourceDurationSeconds: v.sourceDurationSeconds,
    repairRanges: [{ start: .5, end: 1.5 }] };
  const reversed = Object.fromEntries(Object.entries(v).reverse());
  assert.equal(JSON.stringify(validateRevisionPlan(reversed, 2)), JSON.stringify(expected));
  assert.equal(Object.hasOwn(validateRevisionPlan(v, 2), 'sourceKind'), false);
});

test('uploaded BGM has an explicit kind without a fictional old video', () => {
  const value = uploaded(), canonical = validateRevisionPlan(value, 2);
  assert.deepEqual(Object.keys(canonical), ['version', 'sourceKind', 'baseAudioSha256', 'baseRevisionId', 'newVideoSha256', 'sourceDurationSeconds', 'repairRanges']);
  assert.equal(canonical.sourceKind, 'uploaded-bgm');
  assert.equal(canonical.sourceDurationSeconds, 600);
  assert.equal(Object.hasOwn(canonical, 'oldVideoSha256'), false);
  assert.deepEqual(value, uploaded(), 'validator must not mutate caller input');
});

test('source recordings keep their full duration while target drafts respect the ACE 600 second range', () => {
  for (const source of [base(), uploaded()]) {
    for (const seconds of [1, 182, 600, 1800]) assert.equal(validateRevisionPlan({ ...source, sourceDurationSeconds: seconds }, 2).sourceDurationSeconds, seconds);
    for (const seconds of [0, -1, Infinity, NaN]) assert.throws(() => validateRevisionPlan({ ...source, sourceDurationSeconds: seconds }, 2), { code: 'INVALID_REVISION_PLAN' });
  }
  for (const duration of [181, 480, 600]) assert.ok(validateRevisionPlan(uploaded(), duration));
  for (const duration of [0, 600.000001, Infinity, NaN]) assert.throws(() => validateRevisionPlan(uploaded(), duration), { code: 'INVALID_REVISION_PLAN' });
});

test('more than 64 repair ranges are retained with a 256 KiB resource boundary', () => {
  const plan = { ...base(), sourceDurationSeconds: 1800, repairRanges: Array.from({ length: 100 }, (_, i) => ({ start: i * 5, end: i * 5 + 1 })) };
  assert.deepEqual(validateRevisionPlan(plan, 600).repairRanges, plan.repairRanges);
  assert.throws(() => validateRevisionPlan({ ...plan, repairRanges: Array.from({ length: 20000 }, () => ({ start: 0, end: .01 })) }, 600), { code: 'INVALID_REVISION_PLAN' });
  const invalid = structuredClone(plan); invalid.repairRanges[80].start = 0;
  assert.throws(() => validateRevisionPlan(invalid, 600), { code: 'INVALID_REVISION_PLAN' });
});

test('unknown kinds, a new-kind old-video field, and incomplete legacy identities fail closed', () => {
  for (const sourceKind of ['video-revision', '', 'uploaded-BGM', null, undefined, 1]) {
    assert.throws(() => validateRevisionPlan({ ...uploaded(), sourceKind }, 2), { code: 'INVALID_REVISION_PLAN' });
  }
  for (const oldVideoSha256 of ['b'.repeat(64), '', null, undefined]) {
    assert.throws(() => validateRevisionPlan({ ...uploaded(), oldVideoSha256 }, 2), { code: 'INVALID_REVISION_PLAN' });
  }
  const missing = base(); delete missing.oldVideoSha256;
  assert.throws(() => validateRevisionPlan(missing, 2), { code: 'INVALID_REVISION_PLAN' });
  assert.throws(() => validateRevisionPlan({ ...uploaded(), referenceUrl: 'https://unrelated.invalid' }, 2), { code: 'INVALID_REVISION_PLAN' });
});

test('uploaded source metadata never extends the model draft or bypasses its instrumental masked graph', () => {
  const input = { id: '12345678-1234-4234-8234-123456789abc', provider: 'ace-step15xl', draftSha256: 'd'.repeat(64),
    videoDuration: 2, seed: 42, prompt: 'Continue the same instrumental theme.', plan: { bpm: 96, revision: uploaded() } };
  const bundle = buildMusicModelGraph({ provider: input.provider, input, uploadedAudio: { name: `mupu_cover_${input.id}_${input.draftSha256}.wav`, type: 'input', subfolder: '' } });
  validateAceRevisionGraph(bundle, input);
  assert.equal(bundle.metadata.revision.sourceDurationSeconds, 600);
  assert.equal(bundle.workflow['31'].inputs.seconds, 2);
  assert.equal(bundle.workflow['4'].inputs.duration, 2);
  assert.equal(bundle.workflow['4'].inputs.lyrics, '[Instrumental]');
  assert.equal(bundle.workflow['4'].inputs.keyscale, '');
  assert.equal(bundle.workflow['4'].inputs.preserve_source_pulse, true);
  assert.equal(bundle.metadata.preserveSourcePulse, true);
  assert.equal(Object.values(bundle.workflow).filter(node => node.class_type === 'LoadAudio').length, 1);
  assert.deepEqual(bundle.workflow['22'].inputs.latent, ['31', 0]);
  assert.deepEqual(bundle.workflow['7'].inputs.latent_image, ['31', 0]);
  assert.equal(expectedRevisionAudit(input).sourceFrames, 50, 'model audit source is the target draft, not the 600 second local recording');
  bundle.metadata.revision = base();
  assert.throws(() => validateAceRevisionGraph(bundle, input), { code: 'COMPANY_MUSIC_INVALID' });
});

test('source pulse flag is frozen for uploaded BGM and legacy graphs preserve their prior defaults', () => {
  const input = { id: '12345678-1234-4234-8234-123456789abc', provider: 'ace-step15xl', draftSha256: 'd'.repeat(64),
    videoDuration: 2, seed: 42, prompt: 'Keep the reference pulse.', plan: { bpm: 96, revision: uploaded() } };
  const build = changed => buildMusicModelGraph({ provider: input.provider, input: changed || input,
    uploadedAudio: { name: `mupu_cover_${input.id}_${input.draftSha256}.wav`, type: 'input', subfolder: '' } });
  for (const value of [undefined, false, 'true', 1]) {
    const bundle = build();
    if (value === undefined) delete bundle.workflow['4'].inputs.preserve_source_pulse;
    else bundle.workflow['4'].inputs.preserve_source_pulse = value;
    assert.throws(() => validateAceRevisionGraph(bundle, input), { code: 'COMPANY_MUSIC_INVALID' });
  }
  const noMetadata = build(); delete noMetadata.metadata.preserveSourcePulse;
  assert.throws(() => validateAceRevisionGraph(noMetadata, input), { code: 'COMPANY_MUSIC_INVALID' });
  const legacyInput = { ...input, plan: { ...input.plan, revision: base() } }, legacy = build(legacyInput);
  assert.equal(Object.hasOwn(legacy.workflow['4'].inputs, 'preserve_source_pulse'), false);
  assert.equal(Object.hasOwn(legacy.metadata, 'preserveSourcePulse'), false);
  validateAceRevisionGraph(legacy, legacyInput);
  legacy.workflow['4'].inputs.preserve_source_pulse = true;
  assert.throws(() => validateAceRevisionGraph(legacy, legacyInput), { code: 'COMPANY_MUSIC_INVALID' });
});
