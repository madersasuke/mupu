'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildStableAudioGraph } = require('./stable-audio-graph.cjs');

const job = {
  id: 'a1234567-1234-4321-8765-123456789abc',
  videoDuration: 49.78,
  seed: 42,
  prompt: 'Chinese historical orchestral instrumental, erhu lead, pipa accompaniment, guqin harmony, xiao answers and war drums.',
  plan: {
    bpm: 100, keyscale: 'D minor',
    musicProfile: { stylePrompt: 'Acoustic cinematic Chinese ensemble', instruments: ['erhu', 'pipa', 'guqin', 'xiao', 'Chinese war drums'], mood: ['restrained', 'resolute'], avoid: ['synth leads'] },
    cues: [
      { start: 0, end: 10, label: 'Opening', emotion: 'restrained', energy: 25 },
      { start: 10, end: 32, label: 'Battle', emotion: 'urgent', energy: 95 },
      { start: 32, end: 49.78, label: 'Resolution', emotion: 'settled', energy: 30 },
    ],
    motionGuide: { points: [{ time: 0, energy: .1 }, { time: 8, energy: .2 }, { time: 10, energy: .7 }, { time: 24, energy: 1 }, { time: 31, energy: .8 }, { time: 32, energy: .4 }, { time: 49.78, energy: .1 }] },
    hitPoints: [4.25, 21.75, 47.3],
  },
};
const make = (input = {}) => buildStableAudioGraph({ input: { ...job, ...input } });
const caption = input => make(input).workflow['3'].inputs.text;

test('native text graph samples an empty latent without loading or encoding any draft audio', () => {
  const result = make(), graph = result.workflow;
  assert.equal(result.referenceKind, 'text-timeline');
  assert.deepEqual(graph['6'], { class_type: 'EmptyLatentAudio', inputs: { seconds: job.videoDuration, batch_size: 1 } });
  assert.deepEqual(graph['10'].inputs.latent_image, ['6', 0]);
  assert.deepEqual(graph['11'].inputs.samples, ['10', 0]);
  assert.deepEqual(graph[result.outputNodeId].inputs.audio, ['11', 0]);
  assert.equal(graph[result.outputNodeId].inputs.filename_prefix, `audio/Mupu/stable-audio3/mupu_${job.id}`);
  assert.ok(Object.values(graph).every(item => !['LoadAudio', 'VAEEncodeAudio', 'AudioConcat', 'EmptyAudio', 'TrimAudioDuration'].includes(item.class_type)));
  assert.equal(graph['1'].inputs.ckpt_name, 'stable_audio_3_medium.safetensors');
  assert.equal(graph['2'].inputs.clip_name, 't5gemma_b_b_ul2.safetensors');
  assert.equal(graph['2'].inputs.type, 'stable_audio');
  assert.equal(graph['10'].inputs.steps, 8);
  assert.equal(graph['10'].inputs.cfg, 1);
  assert.equal(graph['10'].inputs.sampler_name, 'lcm');
  assert.equal(graph['10'].inputs.scheduler, 'simple');
  assert.equal(graph['10'].inputs.denoise, 1);
  assert.match(graph['3'].inputs.text, /^Instrumental music\./);
  assert.match(graph['3'].inputs.text, /Instrumental only; no voices, singing, spoken words, humming, choir or vocal samples/);
  assert.equal(graph['4'].inputs.text, '');
  assert.equal(graph['5'].inputs.seconds_total, job.videoDuration);
});

test('native empty latent reports the nearest 4096-sample raw grid, which may be shorter or longer', () => {
  let shorter = false, longer = false;
  for (const duration of [1, 24, 49.78, 58.001234, 60.836009, 379.999, 380]) {
    const { workflow, metadata } = make({ videoDuration: duration, plan: {} });
    assert.equal(workflow['6'].inputs.seconds, duration);
    assert.equal(metadata.expectedRawSamples % 4096, 0);
    assert.equal(metadata.expectedRawSamples, Math.round(duration * 44100 / 4096) * 4096);
    assert.equal(metadata.expectedRawDuration, metadata.expectedRawSamples / 44100);
    assert.ok(Math.abs(metadata.expectedRawDuration - duration) <= 2048 / 44100 + 1e-12);
    assert.equal(metadata.nativeLatentStride, 4096);
    assert.equal(metadata.paddingSamples, undefined);
    assert.equal(metadata.referenceSamples, undefined);
    shorter ||= metadata.expectedRawDuration < duration;
    longer ||= metadata.expectedRawDuration > duration;
  }
  assert.ok(shorter && longer);
  assert.equal(make({ videoDuration: 60.836009, plan: {} }).metadata.expectedRawSamples, 2682880);
  // Python round is nearest-even, rather than JavaScript's upward half rounding.
  assert.equal(make({ videoDuration: 12.5 * 4096 / 44100, plan: {} }).metadata.expectedRawSamples, 12 * 4096);
  assert.equal(make({ videoDuration: 13.5 * 4096 / 44100, plan: {} }).metadata.expectedRawSamples, 14 * 4096);
});

test('caption contains one canonical timeline, ensemble roles and natural cadence', () => {
  const text=caption({prompt:job.prompt+' Timeline: old machine report'});
  assert.equal((text.match(/Timeline\s*[:(]/g)||[]).length,1);
  for(const range of ['0-10s:', '10-32s:', '32-49.78s:']) assert.ok(text.includes(range));
  assert.match(text,/recurring theme/);assert.match(text,/main ensemble climax/);
  assert.match(text,/complete final tonic cadence/);assert.match(text,/answering counterline/);
  assert.match(text,/erhu, pipa, guqin, xiao, Chinese war drums/);
  assert.match(text,/Exclude: synth leads/);assert.match(text,/Tempo: 100 BPM/);assert.match(text,/Key: D minor/);
  assert.doesNotMatch(text,/old machine report|score energy|picture motion|performance intensity/);
});

test('authored performance and user direction survive without a duplicate timeline', () => {
  const plan=structuredClone(job.plan);plan.styleNote='Use brush drums, no cymbals';
  plan.cues[1].description='Alternating dotted strings and brass replies; one-beat breath spaces.';
  const text=caption({plan});assert.match(text,/Use brush drums, no cymbals/);
  assert.match(text,/Alternating dotted strings and brass replies/);
  assert.ok(text.length<3000);
});

test('narrative mood and suspended performance survive a strong motion segment', () => {
  const plan=structuredClone(job.plan);
  plan.cues[1].narrative={mood:'suspenseful',tension:92,transition:'sudden',arrangement:{style:'suspense',lead:'bowed',groove:'suspended',articulation:'sustained'}};
  const line=caption({plan}).split('\n').find(v=>v.startsWith('10-32s:'));
  for(const fragment of ['suspenseful','suspended pulse','no regular drum attacks','bowed lead','suspense arrangement','sustained','sudden musical transition']) assert.ok(line.includes(fragment));
  assert.doesNotMatch(line,/triumphant|assertive rhythmic attacks|interlocking rhythmic figures/);
});

test('motion changes rhythmic articulation while preserving emotionally strong low-motion scenes', () => {
  const quiet=structuredClone(job.plan);quiet.motionGuide.points=quiet.motionGuide.points.map(p=>({...p,energy:.05}));
  const text=caption({plan:quiet});assert.notEqual(text,caption());
  assert.match(text,/10-32s:.*main ensemble climax/);
  assert.doesNotMatch(text,/10-32s:.*sparse accompaniment/);
  const noCues=caption({plan:{motionGuide:quiet.motionGuide}});assert.match(noCues,/0-49\.78s:/);
});

test('source upload parameters are unnecessary and cannot leak a path into the graph', () => {
  const expected = make();
  assert.deepEqual(buildStableAudioGraph({ input: job }), expected);
  assert.deepEqual(buildStableAudioGraph({ input: job, uploadedAudio: { name: '../do-not-read.wav', subfolder: 'private' } }), expected);
  assert.doesNotMatch(JSON.stringify(expected.workflow), /do-not-read|\.wav|\.flac/);
});

test('invalid duration, prompt, identity or seed is rejected before a graph can be submitted', () => {
  for (const videoDuration of [0, -1, .99, 380.001, Infinity, NaN, '24']) assert.throws(() => make({ videoDuration }), /长度/);
  for (const seed of [-1, .5, Number.MAX_SAFE_INTEGER + 1, '42']) assert.throws(() => make({ seed }), /种子/);
  for (const prompt of ['', ' ', null]) assert.throws(() => make({ prompt }), /提示词/);
  assert.throws(() => make({ id: '../other' }), /ID/);
  assert.throws(() => buildStableAudioGraph(), /ID/);
  for (const cue of [null, { start: -1, end: 10 }, { start: 10, end: 10 }, { start: 0, end: 60 }, { start: 49.8, end: 49.81 }]) {
    assert.throws(() => make({ plan: { cues: [cue] } }), /段落时间/);
  }
});

test('complete long Chinese musical directions pass into the real text encoder without a software character cap',()=>{
  const prompt=`${'保持同一器乐主题，在和声、配器与节奏中保留完整音乐要求。'.repeat(1200)}最终收尾要求`;
  assert.ok(prompt.length>16000);
  const graph=make({prompt,plan:{...job.plan,musicProfile:{}}}).workflow;
  assert.ok(graph['3'].inputs.text.includes(prompt));
});

test('graph is deterministic, leaves nested inputs unchanged and truthfully labels soft textual guidance', () => {
  const before = structuredClone(job);
  assert.deepEqual(make(), make());
  assert.deepEqual(job, before);
  const { metadata } = make();
  assert.equal(metadata.mode, 'text-to-audio');
  assert.equal(metadata.referenceKind, 'text-timeline');
  assert.equal(metadata.structureControl, 'picture-plan-text');
  assert.equal(metadata.timingConstraint, 'text-timeline-soft-guidance-not-hard-timestamp-control');
  assert.equal(metadata.audioReferenceConsumed, false);
  assert.equal(metadata.hardTimingControl, false);
  assert.equal(metadata.timbreControl, 'text-prompt');
  assert.equal(metadata.durationPolicy, 'preserve-raw-audio-for-existing-fit-and-ending-audit');
  assert.equal(make({ seed: undefined }).metadata.seed, 20261024);
});
