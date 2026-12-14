import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractMotionMusicGuide, validateMotionMusicGuide, motionMusicEnergyAt, combineMotionAndCueEnergy, motionMusicStepCount } from './motion-music-guide.ts';
import { buildYueScore } from './yue-score.ts';

const hash = 'a'.repeat(64);
function pcm(levels, { sampleRate = 8_000, channels = 1, invertRight = false, duration = levels.length / 4 } = {}) {
  const length = Math.ceil(duration * sampleRate);
  const data = Array.from({ length: channels }, (_, channel) => Float32Array.from({ length }, (_, frame) => {
    const level = levels[Math.min(levels.length - 1, Math.floor(frame / sampleRate * 4))];
    return level * (frame % 2 ? -1 : 1) * (channel && invertRight ? -1 : 1);
  }));
  return { sampleRate, length, duration: length / sampleRate, numberOfChannels: channels, getChannelData: channel => data[channel] };
}

test('extracts normalized real RMS at 0.25 second window starts, including stereo anti-phase and silence', () => {
  const buffer = pcm([0, 0.05, 0.1, 0.025], { channels: 2, invertRight: true });
  const guide = extractMotionMusicGuide(buffer, hash.toUpperCase());
  assert.equal(guide.sourceSha256, hash);
  assert.equal(guide.intervalSeconds, 0.25);
  assert.equal(guide.videoDuration, 1);
  assert.deepEqual(guide.points.map(point => point.time), [0, 0.25, 0.5, 0.75]);
  const energies = guide.points.map(point => point.energy);
  assert.equal(energies[0], 0);
  // The percentile peak can saturate the single strongest window; ratios of
  // the other windows still come from measured squared PCM amplitudes.
  assert.equal(energies[2], 1);
  assert.ok(Math.abs(energies[1] / energies[3] - 2) < 0.00001);
  assert.ok(energies[1] > energies[3]);
  assert.deepEqual(extractMotionMusicGuide(pcm([0, 0, 0, 0]), hash).points.map(point => point.energy), [0, 0, 0, 0]);
  assert.deepEqual(extractMotionMusicGuide(pcm([0.000001, 0.000001]), hash).points.map(point => point.energy), [0, 0]);
});

test('steady noise is not expanded into an invented dramatic arc by minimum subtraction', () => {
  const levels = Array.from({ length: 32 }, (_, index) => 0.01 * (1 + Math.sin(index) * 0.01));
  const guide = extractMotionMusicGuide(pcm(levels), hash);
  assert.ok(Math.min(...guide.points.map(point => point.energy)) > 0.97);
  assert.ok(Math.max(...guide.points.map(point => point.energy)) - Math.min(...guide.points.map(point => point.energy)) < 0.03);
});

test('partial windows and the maximum supported film retain exact PCM-derived duration and bounded count', () => {
  for (const duration of [0.1, 1.001, 23.4, 180]) {
    const buffer = pcm([0.1], { duration });
    const guide = extractMotionMusicGuide(buffer, hash);
    assert.equal(guide.videoDuration, buffer.length / buffer.sampleRate);
    assert.equal(guide.points.length, Math.ceil(guide.videoDuration / 0.25));
    assert.ok(guide.points.length <= 720);
    assert.deepEqual(validateMotionMusicGuide(guide, duration), guide);
  }
});

test('malformed PCM and source identities are rejected instead of manufacturing a guide', () => {
  assert.throws(() => extractMotionMusicGuide(pcm([0.1]), 'not-the-wav-hash'), /校验值/);
  const invalidLength = {...pcm([0.1]),length:Infinity};
  assert.throws(() => extractMotionMusicGuide(invalidLength, hash), /PCM/);
  assert.throws(() => extractMotionMusicGuide(pcm([NaN]), hash), /无效采样/);
  assert.throws(() => extractMotionMusicGuide({ ...pcm([0.1]), numberOfChannels: 0 }, hash), /PCM/);
  assert.throws(() => extractMotionMusicGuide({ ...pcm([0.1]), getChannelData: () => new Float32Array(1) }, hash), /声道长度/);
});

test('restored guides require the exact bounded time grid, shape, energy range, and film identity', () => {
  const guide = extractMotionMusicGuide(pcm([0, 0.1, 0.2, 0.1]), hash);
  assert.equal(validateMotionMusicGuide(undefined, 1), undefined);
  const invalid = [
    null, {}, { ...guide, version: 2 }, { ...guide, sourceSha256: 'wrong' },
    { ...guide, intervalSeconds: 0.5 }, { ...guide, videoDuration: 2 },
    { ...guide, points: guide.points.slice(1) }, { ...guide, points: Array(4) },
    { ...guide, points: [{ time: 0, energy: NaN }, ...guide.points.slice(1)] },
    { ...guide, points: [{ time: 0.1, energy: 0 }, ...guide.points.slice(1)] },
    { ...guide, points: [{ time: 0, energy: 1.1 }, ...guide.points.slice(1)] },
    { ...guide, points: [{ time: 0, energy: -0.1 }, ...guide.points.slice(1)] },
  ];
  for (const value of invalid) assert.throws(() => validateMotionMusicGuide(value, 1), /动态数据无效/);
  assert.throws(() => validateMotionMusicGuide(guide, 1.01), /时长不符/);
  const restored = validateMotionMusicGuide(guide, 1);
  restored.points[0].energy = 1;
  assert.equal(guide.points[0].energy, 0, 'validation copies the persisted envelope');
});

test('the shared rhythm schedule follows reference rises while preserving cue energy and a sparse ending', () => {
  const guide = extractMotionMusicGuide(pcm([0, 0.1, 0.1, 0]), hash);
  assert.equal(motionMusicEnergyAt(guide, -1), 0);
  assert.equal(motionMusicEnergyAt(guide, 0.125), 0.5);
  assert.equal(motionMusicEnergyAt(guide, 100), 0);
  assert.ok(combineMotionAndCueEnergy(0.6, 1) > combineMotionAndCueEnergy(0.6, 0) * 4);
  assert.ok(combineMotionAndCueEnergy(0.9, 0.5) > combineMotionAndCueEnergy(0.2, 0.5));
  for (const base of [2, 4, 6, 8]) assert.ok(motionMusicStepCount(base, 1) > motionMusicStepCount(base, 0));
  assert.ok(motionMusicStepCount(12, 1, true) <= 4);
});

const options = {
  duration: 24, bpm: 96, style: 'epic', seed: 42, intensity: 80, fadeIn: 0.5, fadeOut: 2,
  hitPoints: [6, 12, 18], cues: [{ start: 0, end: 24, energy: 80 }],
};
const guideFor = levels => extractMotionMusicGuide(pcm(levels, { duration: 24 }), hash);
const instrumentLines = abc => abc.split('V: Ins\n').slice(1).map(block => block.split('\n').filter(line => !/^M:/.test(line))[0]);
const attacks = line => (line.match(/[A-Ga-g][,']*\d*/g) ?? []).length;
const instrumentalOnsets = abc => {
  const onsets = [];
  let tick = 0, tied = false;
  for (const line of instrumentLines(abc)) {
    for (const token of line.matchAll(/([=^_]?[A-Ga-g][,']*|z)(\d*)(-?)/g)) {
      if (token[1] !== 'z' && !tied) onsets.push(tick);
      tied = token[1] !== 'z' && Boolean(token[3]);
      tick += Number(token[2] || 1);
    }
  }
  return onsets;
};
const cadenceTail = line => {
  const tokens = [...line.matchAll(/([=^_]?[A-Ga-g][,']*|z)(\d*)(-?)/g)];
  let index = tokens.length - 1;
  while (index >= 0 && tokens[index][1] === 'z') index--;
  while (index > 0 && tokens[index - 1][3]) index--;
  return tokens.slice(index).map(token => token[0]).join('');
};

test('actual native instrument notes vary with the WAV envelope while retaining picture accent requests and instrumental rests', () => {
  for (const style of ['epic', 'ambient', 'tension', 'guofeng', 'emotional', 'electronic']) {
    const quiet = buildYueScore({ ...options, style, motionGuide: guideFor([0]) });
    const active = buildYueScore({ ...options, style, motionGuide: guideFor([0.1]) });
    assert.notEqual(quiet.abc, active.abc, style);
    assert.ok(instrumentLines(active.abc).reduce((sum, line) => sum + attacks(line), 0)
      > instrumentLines(quiet.abc).reduce((sum, line) => sum + attacks(line), 0), `${style} must change note attacks, not just a report`);
    for (const result of [quiet, active]) {
      assert.deepEqual(result.report.hitPoints.map(hit => hit.requestedSeconds), options.hitPoints);
      const unitDenominator=Number(/^L:1\/(\d+)$/m.exec(result.abc)[1]);
      const notatedUnitSeconds=4*60/result.report.effectiveBpm/unitDenominator;
      const onsets = instrumentalOnsets(result.abc).map(tick => tick * notatedUnitSeconds);
      for (const hit of result.report.hitPoints) {
        assert.ok(onsets.some(time => Math.abs(time - hit.encodedSeconds) < 1e-7));
        assert.ok(Math.abs(hit.errorSeconds - (hit.encodedSeconds - hit.requestedSeconds)) < 1e-7);
      }
    }
    assert.equal(quiet.report.nominalDurationSeconds, active.report.nominalDurationSeconds);
    assert.equal(quiet.report.effectiveBpm, active.report.effectiveBpm);
    for (const result of [quiet, active]) {
      assert.match(result.abc, /% outro/);
      for (const block of result.abc.split('V: Vocal\n').slice(1)) {
        const vocal = block.split('V: Ins\n')[0].replace(/"[^"]*"/g, '').replace(/^M:.*$/gm, '');
        assert.doesNotMatch(vocal, /[A-Ga-g]/, 'Vocal part remains only rests');
      }
    }
    assert.deepEqual(cadenceTail(instrumentLines(quiet.abc).at(-1)), cadenceTail(instrumentLines(active.abc).at(-1)),
      'final tonic cadence retains priority over ordinary notes while the preceding phrase can follow motion');
  }
});

test('swapping early and late PCM energy changes the corresponding actual melody passages', () => {
  const rising = guideFor([...Array(48).fill(0), ...Array(48).fill(0.1)]);
  const falling = guideFor([...Array(48).fill(0.1), ...Array(48).fill(0)]);
  const riseLines = instrumentLines(buildYueScore({ ...options, motionGuide: rising }).abc);
  const fallLines = instrumentLines(buildYueScore({ ...options, motionGuide: falling }).abc);
  assert.ok(attacks(riseLines[0]) < attacks(fallLines[0]));
  assert.ok(attacks(riseLines[6]) > attacks(fallLines[6]));
  assert.throws(() => buildYueScore({ ...options, motionGuide: { ...rising, sourceSha256: '' } }), /动态数据无效/);
});
