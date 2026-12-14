import assert from 'node:assert/strict';
import test from 'node:test';
import { fitRegionRendition, fitMusicToVideo } from './music-fit.ts';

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

function rendition(duration, channels = 2, sample = undefined) {
  const buffer = new TestAudioBuffer({ length: Math.round(duration * RATE), numberOfChannels: channels, sampleRate: RATE });
  for (let channel = 0; channel < channels; channel++) {
    for (let frame = 0; frame < buffer.length; frame++) {
      buffer.channels[channel][frame] = sample ? sample(frame / RATE, channel)
        : (0.16 + 0.025 * Math.sin(frame / RATE)) * Math.sin(frame / RATE * 2 * Math.PI * (channel ? 330 : 220));
    }
  }
  return buffer;
}

function pitch(samples, start, duration) {
  const first = Math.round(start * RATE), last = Math.round((start + duration) * RATE);
  let crossings = 0;
  for (let frame = first + 1; frame < last; frame++) {
    if (samples[frame - 1] <= 0 && samples[frame] > 0) crossings++;
  }
  return crossings / duration;
}

function spectralPeak(samples, expected) {
  const start = 2 * RATE, count = RATE;
  let strongest = { frequency: 0, power: 0 };
  for (let frequency = expected - 12; frequency <= expected + 12; frequency += 0.5) {
    let real = 0, imaginary = 0;
    for (let frame = 0; frame < count; frame++) {
      const value = samples[start + frame] * Math.sin(Math.PI * frame / (count - 1)) ** 2;
      const phase = 2 * Math.PI * frequency * frame / RATE;
      real += value * Math.cos(phase);
      imaginary += value * Math.sin(phase);
    }
    const power = real * real + imaginary * imaginary;
    if (power > strongest.power) strongest = { frequency, power };
  }
  return strongest.frequency;
}

test('fits only the selected new phrase from a 30.68-second rendition to a six-second reference region', () => {
  const candidate = rendition(30.68);
  const before = candidate.channels.map(samples => samples.slice());
  const { buffer, report } = fitRegionRendition({ candidate, referenceDuration: 24, start: 6, end: 12 });
  assert.equal(buffer.length, 6 * RATE);
  assert.equal(buffer.sampleRate, RATE);
  assert.equal(buffer.numberOfChannels, 2);
  assert.equal(report.method, 'wsola');
  assert.equal(report.sourceDurationSeconds, 30.68);
  assert.equal(report.referenceDurationSeconds, 24);
  assert.equal(report.sourceStartSeconds, 7.67);
  assert.equal(report.sourceEndSeconds, 15.34);
  assert.equal(report.durationRatio, 30.68 / 24);
  assert.equal(report.outputSamples, buffer.length);
  assert.notEqual(buffer, candidate);
  assert.deepEqual(candidate.channels, before);
  for (let channel = 0; channel < 2; channel++) {
    const expectedPitch = channel ? 330 : 220;
    const measuredPitch = pitch(buffer.channels[channel], 1, 4);
    assert.ok(Math.abs(measuredPitch - expectedPitch) < 5, `channel ${channel}: pitch changed ${expectedPitch} -> ${measuredPitch}`);
    const dominantFrequency = spectralPeak(buffer.channels[channel], expectedPitch);
    assert.ok(Math.abs(dominantFrequency - expectedPitch) <= 1, `channel ${channel}: spectral peak ${dominantFrequency}`);
    const naivePitch = expectedPitch * (report.sourceEndSeconds - report.sourceStartSeconds) / 6;
    assert.ok(Math.abs(measuredPitch - naivePitch) > 30, 'this must not be ordinary playback-rate conversion');
    assert.ok(buffer.channels[channel].some(value => Math.abs(value) > 0.1));
  }
  assert.ok(report.limitations.some(value => value.includes('未返回逐音时码')));
  assert.ok(report.limitations.some(value => value.includes('原生完整性')));
});

test('unchanged duration uses an exact new-phrase copy and handles first/last boundaries and mono', () => {
  const candidate = rendition(24, 1);
  for (const [start, end] of [[0, 4], [20, 24], [0, 24], [3.25, 3.75]]) {
    const result = fitRegionRendition({ candidate, referenceDuration: 24, start, end });
    assert.equal(result.report.method, 'identity');
    assert.equal(result.buffer.numberOfChannels, 1);
    assert.equal(result.buffer.length, Math.round((end - start) * RATE));
    assert.equal(result.report.sourceStartSeconds, start);
    assert.equal(result.report.sourceEndSeconds, end);
    assert.deepEqual(result.buffer.channels[0], candidate.channels[0].subarray(Math.round(start * RATE), Math.round(end * RATE)));
  }
});

test('conservative ratio boundaries allow only an explicit new-phrase time adjustment', () => {
  for (const durationRatio of [0.72, 1.4]) {
    const candidate = rendition(24 * durationRatio, 1);
    const result = fitRegionRendition({ candidate, referenceDuration: 24, start: 6, end: 12 });
    assert.equal(result.buffer.length, 6 * RATE);
    assert.ok(Math.abs(result.report.durationRatio - durationRatio) < 1e-12);
    assert.equal(result.report.method, 'wsola');
    const measuredPitch = pitch(result.buffer.channels[0], 1, 4);
    assert.ok(Math.abs(measuredPitch - 220) < 6, `ratio ${durationRatio}: pitch ${measuredPitch}`);
    assert.ok(Math.abs(spectralPeak(result.buffer.channels[0], 220) - 220) <= 1);
  }
  for (const duration of [8, 24 * 0.72 - 1 / RATE, 24 * 1.4 + 1 / RATE, 50]) {
    assert.throws(() => fitRegionRendition({ candidate: rendition(duration), referenceDuration: 24, start: 6, end: 12 }), /时长比例/);
  }
});

test('rejects silence, a phrase with a missing silent head/tail, and non-finite candidate samples', () => {
  assert.throws(() => fitRegionRendition({ candidate: rendition(24, 1, () => 0), referenceDuration: 24, start: 6, end: 12 }), /有效音乐/);
  for (const silentInterval of [[6, 7], [11, 12]]) {
    const candidate = rendition(24, 1, second => second >= silentInterval[0] && second < silentInterval[1]
      ? 0 : 0.2 * Math.sin(second * Math.PI * 440));
    assert.throws(() => fitRegionRendition({ candidate, referenceDuration: 24, start: 6, end: 12 }), /过长静音/);
  }
  const invalid = rendition(24);
  invalid.channels[1][0] = NaN;
  assert.throws(() => fitRegionRendition({ candidate: invalid, referenceDuration: 24, start: 6, end: 12 }), /无效采样/);
});

test('rejects invalid intervals and never changes the existing whole-song duration gate', () => {
  const candidate = rendition(30.68);
  for (const selection of [{ referenceDuration: 0, start: 0, end: 1 }, { referenceDuration: Infinity, start: 0, end: 1 },
    { referenceDuration: 24, start: -1, end: 1 }, { referenceDuration: 24, start: 2, end: 2.4 },
    { referenceDuration: 24, start: 23, end: 25 }, { referenceDuration: 24, start: NaN, end: 2 }]) {
    assert.throws(() => fitRegionRendition({ candidate, ...selection }), /修改选区/);
  }
  const wholeSong = fitMusicToVideo({ candidates: [candidate], videoDuration: 24, hitPoints: [], cues: [] });
  assert.equal(wholeSong.buffer, null);
  assert.equal(wholeSong.report.accepted, false);
  assert.equal(wholeSong.report.method, 'none');
  assert.equal(wholeSong.report.candidates[0].durationAccepted, false);
});
