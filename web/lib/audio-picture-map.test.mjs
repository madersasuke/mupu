import assert from 'node:assert/strict';
import test from 'node:test';
import { planAudioPictureMap } from './audio-picture-map.ts';
import { reconformAudio, finalizeReconform } from './audio-reconform.ts';

class TestAudioBuffer {
  constructor({ length, numberOfChannels, sampleRate }) {
    Object.assign(this, { length, numberOfChannels, sampleRate, duration: length / sampleRate });
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(c) { return this.channels[c]; }
}
globalThis.AudioBuffer = TestAudioBuffer;
const RATE = 8000;
function song(levels, seconds = 6, channels = 1) {
  const buffer = new TestAudioBuffer({ length: Math.round(levels.length * seconds * RATE), numberOfChannels: channels, sampleRate: RATE });
  for (let i = 0; i < buffer.length; i++) {
    const time = i / RATE, section = Math.min(levels.length - 1, Math.floor(time / seconds));
    const local = time - section * seconds;
    const phrase = Math.min(1, .2 + Math.min(local, seconds - local) * 2);
    const envelope = levels[section] * phrase * (.87 + .13 * Math.cos(time * Math.PI * 4));
    for (let c = 0; c < channels; c++) buffer.channels[c][i] = envelope * Math.sin(2 * Math.PI * (220 + c * 3) * time);
  }
  return buffer;
}
function picture(levels, seconds = 6) {
  const targetDuration = levels.length * seconds;
  return { targetDuration,
    motionGuide: { version: 1, sourceSha256: 'a'.repeat(64), videoDuration: targetDuration, intervalSeconds: .25,
      points: Array.from({ length: Math.ceil(targetDuration / .25) }, (_, i) => ({ time: i * .25, energy: levels[Math.min(levels.length - 1, Math.floor(i * .25 / seconds))] })) },
    cues: levels.map((energy, i) => ({ start: i * seconds, end: (i + 1) * seconds, energy: energy * 100 })) };
}
function noReuse(plan) {
  const ranges = [...plan.report.placements].sort((a, b) => a.sourceStart - b.sourceStart);
  for (let i = 1; i < ranges.length; i++) assert.ok(ranges[i].sourceStart >= ranges[i - 1].sourceEnd - 1 / RATE, 'no source sample range is used twice');
  for (const p of ranges) assert.ok(Math.abs((p.sourceEnd - p.sourceStart) - (p.targetEnd - p.targetStart)) < 1 / RATE, 'no source block is stretched');
}
function sameCopies(source, prepared) {
  for (const span of prepared.report.copySpans) for (let c = 0; c < source.numberOfChannels; c++) {
    assert.deepEqual(prepared.draft.channels[c].subarray(span.startFrame, span.endFrameExclusive), source.channels[c].subarray(span.sourceStartFrame, span.sourceEndFrameExclusive));
  }
}

test('longer music chooses complete continuous blocks using picture energy, preserving real source beginning and ending', () => {
  const source = song([.15, .8, .3, 1, .25, .55], 8, 2), before = source.channels.map(c => c.slice());
  const plan = planAudioPictureMap({ source, ...picture([.2, .9, .25, .5]) });
  assert.equal(plan.map.sourceKind, 'uploaded-bgm'); assert.equal(plan.map.oldDuration, 48); assert.equal(plan.map.newDuration, 24);
  assert.ok(plan.report.placements.some(p => p.kind === 'body')); noReuse(plan);
  assert.equal(plan.report.placements[0].sourceStart, 0); assert.equal(plan.report.placements.at(-1).sourceEnd, source.duration);
  assert.equal(plan.analysis.bpm, null); assert.equal(plan.analysis.phraseBoundariesVerified, false);
  const prepared = reconformAudio({ source, revisionMap: plan.map, bpm: 120 });
  assert.equal(prepared.draft.length, 24 * RATE); assert.equal(prepared.report.sourceKind, 'uploaded-bgm');
  assert.equal(prepared.report.protectedHead.sourceStartFrame, 0); assert.equal(prepared.report.protectedTail.sourceEndFrameExclusive, source.length);
  assert.ok(prepared.repairRanges.length); sameCopies(source, prepared);
  for (let c = 0; c < 2; c++) assert.deepEqual(source.channels[c], before[c]);
  assert.match(plan.report.limitations.join(' '), /并非同镜头|未估算|不能证明/);
});

test('shorter music leaves new duration for generation instead of repeating source intervals or disguising silence as final', () => {
  const source = song([.2, .85, .3, .6]);
  const plan = planAudioPictureMap({ source, ...picture([.2, .3, .9, .8, .4, .5, .8, .4], 6) });
  noReuse(plan); assert.equal(plan.map.newDuration, 48);
  assert.ok(plan.report.preservedSeconds <= source.duration + 1 / RATE); assert.ok(plan.report.unmatchedSeconds >= 24 - 1 / RATE);
  const prepared = reconformAudio({ source, revisionMap: plan.map, bpm: 120 });
  assert.equal(prepared.buffer, null); assert.equal(prepared.report.draftOnly, true); assert.ok(prepared.repairRanges.length);
  assert.ok(prepared.report.referenceSpans.every(p => p.referenceOnly)); sameCopies(source, prepared);
});

test('equal duration still compares picture dynamics and relocates a strong/quiet middle instead of returning an identity fit', () => {
  const source = song([.18, 1, .18, .5], 6);
  const plan = planAudioPictureMap({ source, ...picture([.18, .18, 1, .5]) });
  noReuse(plan);
  assert.ok(plan.report.placements.some(p => p.kind === 'body' && Math.abs(p.sourceStart - p.targetStart) > 2));
  assert.ok(plan.report.originalOrderEnergyError > .15);
  assert.ok(plan.report.selectedEnergyError < plan.report.originalOrderEnergyError);
  const prepared = reconformAudio({ source, revisionMap: plan.map, bpm: 120 });
  assert.ok(prepared.repairRanges.some(r => r.reasons.includes('source-jump'))); sameCopies(source, prepared);
  const candidate = song([.3, .5, .7, .4]); const finished = finalizeReconform(prepared.draft, candidate, prepared.report);
  for (let frame = 0; frame < finished.buffer.length; frame++) if (!prepared.repairRanges.some(r => frame >= r.startFrame && frame < r.endFrameExclusive)) {
    assert.equal(finished.buffer.channels[0][frame], prepared.draft.channels[0][frame]);
  }
});

test('600-second upload source is supported explicitly while the result stays within the video limit', () => {
  const source = song(Array.from({ length: 75 }, (_, i) => .2 + (i % 5) * .15), 8);
  const plan = planAudioPictureMap({ source, ...picture([.2, .8, .3, .65, .4]) });
  noReuse(plan); assert.equal(plan.map.oldDuration, 600); assert.equal(plan.map.newDuration, 30);
  const prepared = reconformAudio({ source, revisionMap: plan.map, bpm: 120 });
  assert.equal(prepared.report.sourceDurationSeconds, 600); assert.equal(prepared.draft.duration, 30);
  const finished = finalizeReconform(prepared.draft, song([.4, .5, .6, .7, .4]), JSON.parse(JSON.stringify(prepared.report)));
  assert.equal(finished.report.sourceKind, 'uploaded-bgm'); assert.equal(finished.buffer.duration, 30);
  assert.doesNotThrow(() => reconformAudio({ source, revisionMap: { ...plan.map, sourceKind: undefined }, bpm: 120 }));
  assert.throws(() => finalizeReconform(prepared.draft, song([.4, .5, .6, .7, .4]), { ...prepared.report, sourceKind: 'other' }), /报告|契约/);
});

test('silence, non-finite samples and malformed or differently timed picture guidance are rejected without mutating inputs', () => {
  const source = song([.2, .7, .3, .5]), target = picture([.2, .7, .3, .5]);
  const silent = song([0, 0, 0, 0]); assert.throws(() => planAudioPictureMap({ source: silent, ...target }), /静音|过低/);
  const invalid = song([.2, .7]); invalid.channels[0][invalid.length - 1] = NaN;
  assert.throws(() => planAudioPictureMap({ source: invalid, ...target }), /无效/);
  for (const change of [v => { v.targetDuration = 181; }, v => { v.motionGuide.videoDuration++; }, v => { v.motionGuide.points[1].time = 0; },
    v => { v.cues[1].start++; }, v => { v.cues[1].energy = Infinity; }]) {
    const bad = structuredClone(target); change(bad); assert.throws(() => planAudioPictureMap({ source, ...bad }), /无效/);
  }
  const before = structuredClone(target); planAudioPictureMap({ source, ...target }); assert.deepEqual(target, before);
});

test('fractional picture durations preserve exact output frames without overlapping placements or implicit resampling', () => {
  const source = song([.2, .9, .3, .8, .25, .5], 8);
  for (const duration of [17.003, 23.941, 31.337, 49.783333]) {
    const target = picture([.6], duration), plan = planAudioPictureMap({ source, ...target }); noReuse(plan);
    const placements = plan.report.placements;
    for (let i = 1; i < placements.length; i++) assert.ok(placements[i].targetStart >= placements[i - 1].targetEnd - 1e-9);
    assert.equal(placements.at(-1).targetEnd, duration);
    const prepared = reconformAudio({ source, revisionMap: plan.map, bpm: 120 });
    assert.equal(prepared.draft.length, Math.round(duration * RATE)); assert.equal(prepared.draft.sampleRate, RATE); sameCopies(source, prepared);
  }
});

test('long picture maps accept more than 64 cues and preserve source PCM across the full timeline', () => {
  const source = song([.2, .8, .35, .6, .4]), before = source.channels[0].slice();
  const target = picture(Array.from({ length: 65 }, (_, i) => .2 + (i % 4) * .15), 3);
  const plan = planAudioPictureMap({ source, ...target });
  assert.equal(plan.map.newDuration, 195);
  assert.equal(plan.report.placements.at(-1).targetEnd, 195);
  assert.ok(plan.report.unmatchedSeconds >= 195 - source.duration - 1 / RATE);
  noReuse(plan);
  const prepared = reconformAudio({ source, revisionMap: plan.map, bpm: 120 });
  assert.equal(prepared.draft.length, 195 * RATE);
  assert.equal(prepared.report.draftOnly, true);
  sameCopies(source, prepared);
  assert.deepEqual(source.channels[0], before);
  for (const change of [value => { value.cues[64].end = Infinity; }, value => { value.cues[40].start += .5; },
    value => { value.cues[0].start = -.01; }, value => { value.cues[20].energy = NaN; }]) {
    const invalid = structuredClone(target); change(invalid);
    assert.throws(() => planAudioPictureMap({ source, ...invalid }), /无效/);
  }
});
