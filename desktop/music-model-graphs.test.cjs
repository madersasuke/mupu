'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildMusicModelGraph, buildAceSourceGraph, ACE_MODELS } = require('./music-model-graphs.cjs');
const input = {
  id: '52d562b9-b547-4627-81dc-c22e427cd923', draftSha256: 'a'.repeat(64),
  videoDuration: 60.836009, seed: 284704020,
  prompt: 'Chinese historical instrumental. Timeline: 0-7.61s restrained; 21.14-37s climax; 55.5-60.84s resolve.',
  plan: { bpm: 100, keyscale: 'D minor', timesignature: '4/4' },
};
const upload = { name: `mupu_cover_${input.id}_${input.draftSha256}.wav`, subfolder: '', type: 'input' };
const build = (changed = {}, uploadedAudio = upload) => buildAceSourceGraph({ input: { ...input, ...changed }, uploadedAudio });

test('narrative cover follows source modal changes without forcing a global minor token or removing the composed pulse', () => {
  const { workflow: graph, metadata } = build({ plan: { ...input.plan, scoringMode: 'narrative' } });
  assert.equal(graph['4'].class_type, 'MupuAceRevisionText');
  assert.equal(graph['4'].inputs.keyscale, '');
  assert.equal(graph['4'].inputs.preserve_source_pulse, undefined);
  assert.equal(graph['4'].inputs.bpm, input.plan.bpm);
  assert.equal(graph['4'].inputs.duration, input.videoDuration);
  assert.equal(graph['4'].inputs.lyrics, '[Instrumental]');
  assert.deepEqual(graph['7'].inputs.latent_image, ['21', 0]);
  assert.deepEqual(graph['22'].inputs.latent, ['21', 0]);
  assert.equal(metadata.keyscaleDefaulted, false);
  assert.equal(metadata.tonalityFromSource, true);
  const standard = build({ plan: { ...input.plan, scoringMode: 'standard' } });
  assert.deepEqual(standard, build());
});

test('ACE full draft feeds raw no-FSQ context in both CFG branches and initializes sampling', () => {
  const { workflow: graph, referenceKind, metadata, outputNodeId } = build();
  assert.equal(referenceKind, 'audio-cover');
  assert.equal(outputNodeId, '9');
  assert.equal(graph['20'].inputs.audio, upload.name);
  assert.deepEqual(graph['21'].inputs, { audio: ['20', 0], vae: ['3', 0] });
  assert.deepEqual(graph['22'].inputs, { conditioning: ['4', 0], latent: ['21', 0] });
  assert.deepEqual(graph['5'].inputs.conditioning, ['22', 0]);
  assert.equal(graph['30'].class_type, 'MupuAcePictureControl');
  assert.deepEqual(graph['30'].inputs.model, ['12', 0]);
  assert.deepEqual(graph['7'].inputs.model, ['30', 0]);
  assert.deepEqual(graph['7'].inputs.positive, ['22', 0]);
  assert.deepEqual(graph['7'].inputs.negative, ['5', 0]);
  assert.deepEqual(graph['7'].inputs.latent_image, ['21', 0]);
  assert.equal(Object.values(graph).some(node => node.class_type === 'EmptyAceStep1.5LatentAudio'), false);
  assert.equal(graph['4'].inputs.generate_audio_codes, false);
  assert.equal(graph['7'].inputs.denoise, 0.35);
  assert.equal(metadata.coverStrength, 1);
  assert.equal(metadata.coverStrengthAdjustable, false);
  assert.equal(metadata.coverStrengthMeaning, 'fraction-of-sampling-steps-with-source-context');
  assert.equal(metadata.coverMethod, 'cover-nofsq-source-initialized');
  assert.equal(metadata.rawSourceContext, true);
  assert.equal(metadata.sourceInitialized, true);
  assert.equal(metadata.notOfficialCoverNoiseStrength, true);
  assert.equal(metadata.cover_noise_strength, undefined);
  assert.equal(metadata.draftSha256, input.draftSha256);
});

test('ACE cover keeps metadata fields and its own instrumental caption with source-carried structure', () => {
  const { workflow: graph, metadata } = build();
  assert.equal(graph['4'].inputs.duration, input.videoDuration);
  assert.equal(graph['4'].inputs.bpm, input.plan.bpm);
  assert.equal(graph['4'].inputs.keyscale, 'D minor');
  assert.equal(graph['4'].inputs.timesignature, '4');
  assert.match(graph['4'].inputs.tags, /Chinese historical instrumental/);
  assert.doesNotMatch(graph['4'].inputs.tags, /Timeline:|\d+ BPM|D minor/);
  assert.equal(graph['4'].inputs.lyrics, '[Instrumental]');
  assert.equal(graph['4'].inputs.language, 'unknown');
  assert.equal(metadata.nativeDurationSeconds, 60.8);
  assert.equal(metadata.listeningVerified, false);
});

test('ACE retains official XL-SFT weights and fifty-step configuration', () => {
  const { workflow: graph } = build();
  assert.equal(graph['1'].inputs.unet_name, ACE_MODELS.diffusion);
  assert.equal(graph['1'].inputs.weight_dtype, 'default');
  assert.equal(graph['2'].inputs.clip_name2, ACE_MODELS.musicLm);
  assert.equal(graph['12'].inputs.shift, 3);
  for (const [key, value] of Object.entries({ steps: 50, cfg: 7, sampler_name: 'euler', scheduler: 'simple', denoise: 0.35 })) {
    assert.equal(graph['7'].inputs[key], value);
  }
  assert.equal(graph['7'].inputs.seed, graph['4'].inputs.seed);
  assert.equal(graph['7'].inputs.seed, input.seed);
  assert.equal(graph['9'].inputs.filename_prefix, `audio/ACEStep15XL/mupu_${input.id}`);
});

test('ACE reports the encoded source floor grid, including the actual rendered sample rounding', () => {
  for (const [videoDuration, nativeSeconds] of [[60.836009, 60.8], [60.84, 60.84], [60.879, 60.84], [1.03999, 1.04]]) {
    const { metadata } = build({ videoDuration });
    assert.equal(metadata.nativeDurationSeconds, nativeSeconds);
    assert.equal(metadata.durationSeconds, videoDuration);
    assert.equal(metadata.listeningVerified, false);
  }
});

test('ACE rejects absent or changed draft uploads rather than silently generating from text', () => {
  for (const receipt of [null, {}, { ...upload, name: '../' + upload.name }, { ...upload, name: 'another.wav' },
    { ...upload, subfolder: 'other' }, { ...upload, type: 'output' }]) {
    assert.throws(() => build({}, receipt), { code: 'MUSIC_MODEL_GRAPH_INVALID' });
  }
  assert.throws(() => build({ draftSha256: undefined }), { code: 'MUSIC_MODEL_GRAPH_INVALID' });
  assert.throws(() => build({ draftSha256: 'b'.repeat(64) }), { code: 'MUSIC_MODEL_GRAPH_INVALID' });
});

test('ACE validates duration, identity and musical metadata before graph creation', () => {
  for (const changed of [{ id: '../bad' }, { videoDuration: NaN }, { videoDuration: 600.001 }, { seed: -1 },
    { prompt: '' }, { plan: { bpm: 0 } }, { plan: { bpm: 100, keyscale: 'invented scale' } },
    { plan: { bpm: 100, timesignature: '7/8' } }]) {
    assert.throws(() => build(changed), { code: 'MUSIC_MODEL_GRAPH_INVALID' });
  }
  assert.equal(build({ plan: { bpm: 100 } }).metadata.keyscaleDefaulted, true);
  assert.throws(() => buildMusicModelGraph({ provider: 'missing', input, uploadedAudio: upload }),
    { code: 'MUSIC_MODEL_GRAPH_INVALID' });
});
