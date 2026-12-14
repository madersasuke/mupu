import assert from 'node:assert/strict';
import test from 'node:test';
import { frameAtOrAfter, replaceMusicRegion } from '../lib/music-region.ts';

class TestAudioBuffer {
  constructor({ length, numberOfChannels, sampleRate }) {
    this.length = length;
    this.numberOfChannels = numberOfChannels;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(channel) { return this.channels[channel]; }
}
globalThis.AudioBuffer = TestAudioBuffer;
const RATE = 8_000;

function sound(seconds, { channels = 2, sampleRate = RATE, sample } = {}) {
  const buffer = new TestAudioBuffer({ length: Math.round(seconds * sampleRate), numberOfChannels: channels, sampleRate });
  for (let channel = 0; channel < channels; channel++) {
    for (let frame = 0; frame < buffer.length; frame++) {
      buffer.channels[channel][frame] = sample ? sample(frame, channel, sampleRate)
        : Math.sin(2 * Math.PI * 220 * frame / sampleRate + channel * 0.17) * 0.3;
    }
  }
  return buffer;
}

function snapshot(buffer) { return buffer.channels.map(channel => new Float32Array(channel)); }

function assertOutsideUnchanged(original, result) {
  for (let channel = 0; channel < original.numberOfChannels; channel++) {
    const before = original.getChannelData(channel);
    const after = result.buffer.getChannelData(channel);
    assert.deepEqual(after.subarray(0, result.report.startFrame), before.subarray(0, result.report.startFrame));
    assert.deepEqual(after.subarray(result.report.endFrameExclusive), before.subarray(result.report.endFrameExclusive));
  }
}

test('canonical 44.1/48 kHz frames survive repeated seconds conversion without drifting one sample', () => {
  for (const [sampleRate, frame] of [[44_100, 11_027], [48_000, 12_001]]) {
    const second = frame / sampleRate;
    assert.ok(second * sampleRate > frame, 'fixture reproduces floating-point upward roundoff');
    let restored = frame;
    for (let conversion = 0; conversion < 12; conversion++) restored = frameAtOrAfter(restored / sampleRate, sampleRate);
    assert.equal(restored, frame);
    assert.equal(frameAtOrAfter(second, sampleRate), frame);
    assert.equal(frameAtOrAfter((frame + 0.5) / sampleRate, sampleRate), frame + 1);
    assert.equal(frameAtOrAfter((frame - 0.5) / sampleRate, sampleRate), frame);
    const original = sound(1, { sampleRate });
    const duration = 0.25;
    const regionFrames = Math.round(duration * sampleRate);
    const endFrame = frame + regionFrames;
    const result = replaceMusicRegion({ original, replacement: sound(duration, { sampleRate }),
      start: second, end: endFrame / sampleRate, fadeSeconds: 0 });
    assert.equal(result.report.startFrame, frame);
    assert.equal(result.report.endFrameExclusive, endFrame);
    assertOutsideUnchanged(original, result);
  }
});

test('copies every unselected stereo sample exactly without changing either input', () => {
  const original = sound(4);
  const replacement = sound(1, { sample: (frame, channel) => Math.sin(frame * 0.25 + channel) * 0.8 });
  const originalSnapshot = snapshot(original);
  const replacementSnapshot = snapshot(replacement);
  const result = replaceMusicRegion({ original, replacement, start: 1.2, end: 2.2 });
  assert.notEqual(result.buffer, original);
  assert.equal(result.buffer.length, original.length);
  assert.equal(result.buffer.numberOfChannels, original.numberOfChannels);
  assert.equal(result.buffer.sampleRate, original.sampleRate);
  assert.equal(result.report.startFrame, 9_600);
  assert.equal(result.report.endFrameExclusive, 17_600);
  assert.equal(result.report.fadeFrames, 320);
  assert.equal(result.report.outsideSelectionPreserved, true);
  assertOutsideUnchanged(original, result);
  assert.deepEqual(snapshot(original), originalSnapshot);
  assert.deepEqual(snapshot(replacement), replacementSnapshot);
  for (let channel = 0; channel < 2; channel++) {
    const first = result.report.startFrame + result.report.fadeFrames;
    const last = result.report.endFrameExclusive - result.report.fadeFrames;
    assert.deepEqual(result.buffer.channels[channel].subarray(first, last), replacement.channels[channel].subarray(320, -320));
  }
});

test('confines smooth convex fades to the selected samples and preserves boundary PCM', () => {
  const original = sound(3, { sample: () => -0.2 });
  const replacement = sound(1, { sample: () => 0.7 });
  const result = replaceMusicRegion({ original, replacement, start: 1, end: 2, fadeSeconds: 0.05 });
  const samples = result.buffer.channels[0];
  const { startFrame, endFrameExclusive, fadeFrames } = result.report;
  assertOutsideUnchanged(original, result);
  assert.equal(samples[startFrame], original.channels[0][startFrame]);
  assert.equal(samples[endFrameExclusive - 1], original.channels[0][endFrameExclusive - 1]);
  for (let frame = 1; frame < fadeFrames; frame++) {
    assert.ok(samples[startFrame + frame] >= samples[startFrame + frame - 1]);
    assert.ok(samples[endFrameExclusive - frame - 1] >= samples[endFrameExclusive - frame]);
  }
  for (const sample of samples.subarray(startFrame, endFrameExclusive)) {
    assert.ok(sample >= -0.200001 && sample <= 0.700001, 'crossfade must not add a gain boost');
  }
  assert.equal(samples[startFrame + fadeFrames], replacement.channels[0][fadeFrames]);
});

test('regions at zero, at the ending, and across the whole song keep exact duration', () => {
  const original = sound(3);
  for (const [start, end] of [[0, 1], [2, 3], [0, 3]]) {
    const result = replaceMusicRegion({ original, replacement: sound(end - start, { sample: () => 0.7 }), start, end });
    assert.equal(result.buffer.length, original.length);
    assertOutsideUnchanged(original, result);
    assert.equal(result.buffer.channels[0][0], original.channels[0][0]);
    assert.equal(result.buffer.channels[0].at(-1), original.channels[0].at(-1));
    assert.equal(result.buffer.channels[1][0], original.channels[1][0]);
    assert.equal(result.buffer.channels[1].at(-1), original.channels[1].at(-1));
  }
});

test('supports an explicitly unfaded replacement and sub-sample selection bounds', () => {
  const original = sound(2);
  const start = 0.5 + 0.2 / RATE;
  const end = 1 + 0.2 / RATE;
  const replacement = sound(0.5, { sample: () => 0.6 });
  const result = replaceMusicRegion({ original, replacement, start, end, fadeSeconds: 0 });
  assert.equal(result.report.startFrame, 4_001);
  assert.equal(result.report.endFrameExclusive, 8_001);
  assert.equal(result.report.fadeFrames, 0);
  assertOutsideUnchanged(original, result);
  assert.equal(result.buffer.channels[0][4_000], original.channels[0][4_000]);
  assert.equal(result.buffer.channels[0][4_001], replacement.channels[0][0]);
  assert.equal(result.buffer.channels[0][8_000], replacement.channels[0].at(-1));
  assert.equal(result.buffer.channels[0][8_001], original.channels[0][8_001]);
});

test('resamples only the replacement at its natural duration and expands mono', () => {
  const original = sound(2);
  const replacement = sound(0.5, { channels: 1, sampleRate: 16_000, sample: frame => frame / 16_000 });
  const result = replaceMusicRegion({ original, replacement, start: 0.5, end: 1, fadeSeconds: 0 });
  assertOutsideUnchanged(original, result);
  assert.equal(result.report.replacementSampleRate, 16_000);
  assert.equal(result.report.channelMapping, 'mono-expanded');
  assert.equal(result.buffer.sampleRate, RATE);
  for (let frame = 0; frame < 4_000; frame++) {
    assert.equal(result.buffer.channels[0][4_000 + frame], replacement.channels[0][frame * 2]);
    assert.equal(result.buffer.channels[1][4_000 + frame], replacement.channels[0][frame * 2]);
  }
});

test('averages replacement channels when the original is mono', () => {
  const original = sound(2, { channels: 1 });
  const replacement = sound(0.5, { sample: (_, channel) => channel === 0 ? 0.2 : 0.6 });
  const result = replaceMusicRegion({ original, replacement, start: 0.5, end: 1, fadeSeconds: 0 });
  assertOutsideUnchanged(original, result);
  assert.equal(result.report.channelMapping, 'mixed-to-mono');
  assert.equal(result.buffer.channels[0][5_000], Math.fround((replacement.channels[0][1_000] + replacement.channels[1][1_000]) / 2));
});

test('upsamples the replacement with interpolation without stretching its musical timeline', () => {
  const original = sound(2, { sampleRate: 16_000 });
  const replacement = sound(0.5, { sampleRate: RATE, sample: frame => -0.3 + frame * 0.0001 });
  const result = replaceMusicRegion({ original, replacement, start: 0.5, end: 1, fadeSeconds: 0 });
  assertOutsideUnchanged(original, result);
  assert.equal(result.report.durationDeltaSeconds, 0);
  for (let frame = 0; frame < replacement.length - 1; frame++) {
    assert.equal(result.buffer.channels[0][8_000 + frame * 2], replacement.channels[0][frame]);
    assert.equal(result.buffer.channels[0][8_001 + frame * 2],
      Math.fround((replacement.channels[0][frame] + replacement.channels[0][frame + 1]) / 2));
  }
});

test('an identical replacement does not add crossfade rounding or change signed zero', () => {
  const original = sound(3);
  original.channels[0][8_001] = -0;
  const replacement = sound(1);
  for (let channel = 0; channel < 2; channel++) {
    replacement.channels[channel].set(original.channels[channel].subarray(8_000, 16_000));
  }
  const result = replaceMusicRegion({ original, replacement, start: 1, end: 2 });
  assert.deepEqual(snapshot(result.buffer), snapshot(original));
  assert.equal(Object.is(result.buffer.channels[0][8_001], -0), true);
});

test('permits only one sample of duration rounding and refuses phrase trimming or stretching', () => {
  const original = sound(3);
  const oneSampleShort = sound(1 - 1 / RATE);
  const accepted = replaceMusicRegion({ original, replacement: oneSampleShort, start: 1, end: 2 });
  assert.equal(accepted.buffer.length, original.length);
  for (const duration of [0.9, 1.1, 1 - 2 / RATE, 1 + 2 / RATE]) {
    assert.throws(() => replaceMusicRegion({ original, replacement: sound(duration), start: 1, end: 2 }), /时长不一致/);
  }
});

test('caps fade length inside short regions without touching the song around them', () => {
  const original = sound(2);
  const replacement = sound(0.01, { sample: () => 0.4 });
  const result = replaceMusicRegion({ original, replacement, start: 1, end: 1.01, fadeSeconds: 20 });
  assert.equal(result.report.regionFrames, 80);
  assert.equal(result.report.fadeFrames, 40);
  assertOutsideUnchanged(original, result);
});

test('rejects invalid regions, fade times, samples, and ambiguous multi-channel layouts', () => {
  const original = sound(3);
  const replacement = sound(1);
  for (const [start, end] of [[-1, 0], [1, 1], [2, 1], [2, 4], [NaN, 2], [1, Infinity], [0.1 / RATE, 0.2 / RATE]]) {
    assert.throws(() => replaceMusicRegion({ original, replacement, start, end }), RangeError);
  }
  for (const fadeSeconds of [-0.01, NaN, Infinity]) {
    assert.throws(() => replaceMusicRegion({ original, replacement, start: 1, end: 2, fadeSeconds }), /衔接时长/);
  }
  const badSource = sound(1);
  badSource.channels[1][17] = NaN;
  assert.throws(() => replaceMusicRegion({ original, replacement: badSource, start: 1, end: 2 }), /无效采样/);
  const badOriginal = sound(3);
  badOriginal.channels[0][0] = Infinity;
  assert.throws(() => replaceMusicRegion({ original: badOriginal, replacement, start: 1, end: 2 }), /无效采样/);
  assert.throws(() => replaceMusicRegion({ original, replacement: sound(1, { channels: 4 }), start: 1, end: 2 }), /多声道布局/);
  assert.throws(() => replaceMusicRegion({ original: null, replacement, start: 1, end: 2 }), /已成功解码/);
  assert.throws(() => replaceMusicRegion(null), /局部替换参数/);
});
