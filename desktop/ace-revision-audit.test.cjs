'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { expectedRevisionAudit, revisionForInput, validateAceRevisionAudit, validateAceRevisionCoverage, validateAceRevisionGraph } = require('./ace-revision-audit.cjs');
const { buildMusicModelGraph } = require('./music-model-graphs.cjs');

function fixture(seconds = 24, repairRanges = [{ start: 6, end: 12 }]) {
  const input = { id: randomUUID(), provider: 'ace-step15xl', draftSha256: 'd'.repeat(64), videoDuration: seconds, seed: 42,
    prompt: 'Keep the source theme and orchestration.', plan: { bpm: 100, keyscale: 'D minor', revision: {
      version: 1, baseAudioSha256: 'a'.repeat(64), baseRevisionId: randomUUID(), oldVideoSha256: 'b'.repeat(64),
      newVideoSha256: 'c'.repeat(64), sourceDurationSeconds: 24, repairRanges } } };
  const bundle = buildMusicModelGraph({ provider: input.provider, input, uploadedAudio: {
    name: `mupu_cover_${input.id}_${input.draftSha256}.wav`, type: 'input', subfolder: '' } });
  const audit = expectedRevisionAudit(input);
  return { input, bundle, audit, item: { outputs: { '31': { text: [JSON.stringify(audit)] } } } };
}

test('JS validator agrees with the independent Python node across fractional, tail and float boundary contracts', () => {
  const cases = [24, 24.000000000000004, 49.782993, 1.52, 1.5200000000000002, 1, 1.000000001, 180, 179.999999999, 181, 600]
    .map(seconds => ({ seconds, ranges: [{ start: .101, end: .302 }, { start: seconds - .1, end: seconds }] }));
  const source = `import importlib.util,json,sys\nspec=importlib.util.spec_from_file_location('revision',sys.argv[1])\nm=importlib.util.module_from_spec(spec)\nspec.loader.exec_module(m)\nvalues=json.loads(sys.stdin.read())\nprint(json.dumps([m.plan_mask(__import__('math').ceil(v['seconds']*44100)*25//44100,json.dumps(v['ranges']),v['seconds']) for v in values]))`;
  const result = spawnSync('python', ['-c', source, path.join(__dirname, 'ace-revision-node.py')], {
    input: JSON.stringify(cases), encoding: 'utf8', timeout: 20_000, windowsHide: true });
  assert.equal(result.status, 0, 'CPU plan comparison must run without a model or credentials');
  const expected = JSON.parse(result.stdout);
  cases.forEach((value, index) => assert.deepEqual(fixture(value.seconds, value.ranges).audit, expected[index], String(value.seconds)));
});

test('valid mask audit confirms the exact generative frames without asserting PCM or musical quality', () => {
  const f = fixture(49.782993);
  const audit = validateAceRevisionAudit(f);
  assert.equal(audit.sourceFrames, 1244);
  assert.equal(audit.targetFrames, 1245);
  assert.equal(audit.paddedFrames, 1);
  assert.deepEqual(audit.generationFrameRanges, [[150, 300], [1244, 1245]]);
  const coverage = validateAceRevisionCoverage(audit, { sampleRate: 48000, channels: 2, frames: 2390400, duration: 49.8 });
  assert.equal(coverage.targetAudioCovered, true);
  assert.equal(coverage.waveformPreservationVerified, false);
  assert.equal(coverage.samplingCompleted, false);
  assert.equal(coverage.officialNativeRepaint, false);
  assert.equal(coverage.finalOutsidePcmMustBeCopiedFromOriginal, true);
});

test('all source, range, padding, completion and metadata claims are verified exactly', () => {
  const mutations = [
    a => a.targetSeconds++, a => a.rendered44100Frames--, a => a.sourceFrames--, a => a.targetFrames--,
    a => a.paddedFrames--, a => a.requestedRanges[0].startFrame++, a => a.generationFrameRanges.pop(),
    a => a.maskShape[0]++, a => a.paddingMethod = 'zero-silence', a => a.paddingMaskedForGeneration = false,
    a => a.paddingIsCompletedAudio = true, a => a.samplingCompleted = true, a => a.waveformPreservationVerified = true,
    a => a.officialNativeRepaint = true, a => a.unchecked = true,
  ];
  for (const mutate of mutations) {
    const f = fixture(49.782993); mutate(f.audit); f.item.outputs['31'].text[0] = JSON.stringify(f.audit);
    assert.throws(() => validateAceRevisionAudit(f), { code: 'COMPANY_MUSIC_AUDIT_INVALID' });
  }
  const f = fixture();
  assert.throws(() => validateAceRevisionAudit({ ...f, rendered44100Frames: 1058401 }), { code: 'COMPANY_MUSIC_AUDIT_INVALID' });
});

test('missing, duplicate, malformed and excessive mask audit text is rejected', () => {
  for (const text of [undefined, [], ['{}', '{}'], [7], ['invalid'], [' '.repeat(1024 * 1024 + 1)]]) {
    const f = fixture(); f.item.outputs['31'].text = text;
    assert.throws(() => validateAceRevisionAudit(f), { code: 'COMPANY_MUSIC_AUDIT_INVALID' });
  }
});

test('dense long-film repair audits retain all ranges above the old count and 24 KiB limits', () => {
  const ranges=Array.from({length:2000},(_,i)=>({start:i*.25,end:i*.25+.1}));
  const f=fixture(600,ranges),text=f.item.outputs['31'].text[0];
  assert.ok(Buffer.byteLength(text)>24*1024);
  assert.ok(Buffer.byteLength(text)<=1024*1024);
  const validated=validateAceRevisionAudit(f);
  assert.equal(validated.targetFrames,15000);
  assert.equal(validated.requestedRanges.length,2000);
  assert.deepEqual(validated.requestedRanges.at(-1),f.audit.requestedRanges.at(-1));
  f.audit.requestedRanges[1500].endFrameExclusive++;
  f.item.outputs['31'].text[0]=JSON.stringify(f.audit);
  assert.throws(()=>validateAceRevisionAudit(f),{code:'COMPANY_MUSIC_AUDIT_INVALID'});
});

test('no mask audit is required for ordinary ACE, Stable or MiniMax jobs', () => {
  for (const provider of ['ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const input = { provider, plan: { bpm: 100 }, videoDuration: 24 };
    assert.equal(revisionForInput(input), undefined);
    assert.equal(validateAceRevisionAudit({ input }), undefined);
    assert.equal(validateAceRevisionCoverage(undefined), undefined);
    validateAceRevisionGraph({}, input);
  }
});

test('unsupported providers cannot carry a revision plan', () => {
  for (const provider of ['stable-audio3', 'minimax-music3']) {
    const f = fixture(); f.input.provider = provider;
    assert.throws(() => revisionForInput(f.input), { code: 'INVALID_REVISION_PLAN' });
  }
});

test('same source latent and raw context must reach the saved audio, with no preset key imposed', () => {
  const mutations = [
    g => g['21'].inputs.audio = ['other', 0], g => g['21'].inputs.vae = ['other', 0],
    g => g['31'].inputs.samples = ['other', 0], g => g['31'].inputs.seconds++,
    g => g['31'].inputs.ranges_json = '[{"start":0,"end":24}]',
    g => g['22'].inputs.latent = ['21', 0], g => g['22'].inputs.conditioning = ['5', 0],
    g => g['4'].class_type = 'TextEncodeAceStepAudio1.5', g => g['4'].inputs.keyscale = 'D minor',
    g => g['4'].inputs.generate_audio_codes = true, g => g['4'].inputs.lyrics = 'sung words',
    g => g['7'].inputs.latent_image = ['21', 0], g => g['7'].inputs.positive = ['4', 0],
    g => g['7'].inputs.model = ['12', 0], g => g['7'].inputs.denoise = .35,
    g => g['8'].inputs.samples = ['31', 0], g => g['9'].inputs.audio = ['20', 0],
  ];
  for (const mutate of mutations) {
    const f = fixture(); mutate(f.bundle.workflow);
    assert.throws(() => validateAceRevisionGraph(f.bundle, f.input), { code: 'COMPANY_MUSIC_INVALID' });
  }
  const f = fixture(); f.bundle.metadata.revision.newVideoSha256 = 'e'.repeat(64);
  assert.throws(() => validateAceRevisionGraph(f.bundle, f.input), { code: 'COMPANY_MUSIC_INVALID' });
});

test('one missing, excessive or wrong-format PCM frame cannot satisfy the audited decoder length', () => {
  const { audit } = fixture();
  for (const measurements of [
    { sampleRate: 48000, channels: 2, frames: 1151999, duration: 1151999 / 48000 },
    { sampleRate: 48000, channels: 2, frames: 1152001, duration: 1152001 / 48000 },
    { sampleRate: 44100, channels: 2, frames: 1058400, duration: 24 },
    { sampleRate: 48000, channels: 1, frames: 1152000, duration: 24 },
  ]) assert.throws(() => validateAceRevisionCoverage(audit, measurements), { code: 'COMPANY_MUSIC_AUDIT_INVALID' });
});
