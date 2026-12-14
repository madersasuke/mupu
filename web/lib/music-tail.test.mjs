import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMusicTail } from './music-tail.ts';

function pcm(duration = 6, levels = [() => .2, () => .2]) {
  const sampleRate = 8000, length = Math.round(duration * sampleRate);
  const channels = levels.map(level => Float32Array.from({ length }, (_, frame) => level(frame / sampleRate) * Math.sin(2 * Math.PI * 200 * frame / sampleRate)));
  return { sampleRate, length, numberOfChannels: channels.length, channels, getChannelData: index => channels[index] };
}

test('raw ending must decay even when the whole candidate is less than two seconds from picture length', () => {
  const source = pcm(5.99);
  assert.ok(source.length / source.sampleRate - 4 < 2);
  const report = checkMusicTail(source);
  assert.equal(report.accepted, false);
  assert.equal(report.reason, 'tail-not-decayed');
  assert.ok(report.finalRms > .1);
  assert.equal(report.musicalEndingVerified, false);
});

test('checks an existing decay without modifying PCM or claiming a musical cadence', () => {
  const source = pcm(6, [t => .2 * Math.min(1, ((6 - t) / 2) ** 2), t => .15 * Math.min(1, ((6 - t) / 2) ** 2)]);
  const before = source.channels.map(channel => channel.slice());
  const report = checkMusicTail(source);
  assert.equal(report.accepted, true);
  assert.equal(report.reason, 'decayed');
  assert.ok(report.tailRatio <= .25);
  assert.ok(report.finalRms <= .0031622776601683794);
  assert.equal(report.musicalEndingVerified, false);
  assert.deepEqual(source.channels, before);
});

test('opposite stereo phase, one loud channel, and a quiet but sustained ending cannot hide a hard cutoff', () => {
  for (const source of [pcm(6, [() => .2, () => -.2]), pcm(6, [() => 0, () => .2]), pcm(6, [() => .001])])
    assert.equal(checkMusicTail(source).accepted, false);
});

test('a final isolated spike fails even if its RMS is low', () => {
  const source = pcm(6, [t => .2 * Math.min(1, ((6 - t) / 2) ** 2)]);
  source.channels[0][source.length - 1] = .05;
  const report = checkMusicTail(source);
  assert.ok(report.finalRms < .0031622776601683794);
  assert.equal(report.reason, 'end-not-quiet');
  assert.equal(report.accepted, false);
});

test('silence, insufficient context and malformed PCM cannot pass the tail gate', () => {
  assert.equal(checkMusicTail(pcm(6, [() => 0])).reason, 'silent-context');
  assert.equal(checkMusicTail(pcm(3)).reason, 'insufficient-audio');
  const invalid = pcm(); invalid.channels[1][invalid.length - 1] = NaN;
  assert.equal(checkMusicTail(invalid).reason, 'invalid-pcm');
  assert.equal(checkMusicTail({ ...pcm(), sampleRate: 0 }).accepted, false);
  assert.equal(checkMusicTail({ ...pcm(), getChannelData() { throw new Error('bad buffer'); } }).accepted, false);
});
