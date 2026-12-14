import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fitMusicToVideo, fitYueMusicToVideo, fitMiniMaxMusicToVideo, MUSIC_FIT_POLICY_VERSION } from './music-fit.ts';
import { checkMusicTail } from './music-tail.ts';
import { verifiedMinimaxCompletion } from './yue-jobs.ts';
import { parsePcm16Wav } from '../../server/src/wav-duration.cjs';

class TestAudioBuffer {
  constructor({ length, numberOfChannels, sampleRate }) {
    this.length = length;
    this.numberOfChannels = numberOfChannels;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(index) { return this.channels[index]; }
}
globalThis.AudioBuffer = TestAudioBuffer;

function motionFixture(inverted = false) {
  const duration = 24;
  const guide = { version: 1, sourceSha256: 'a'.repeat(64), videoDuration: duration, intervalSeconds: 0.25,
    points: Array.from({ length: duration * 4 }, (_, i) => ({ time: i / 4, energy: Math.floor(i / 8) % 2 ? 0.85 : 0.15 })) };
  const buffer = new TestAudioBuffer({ length: duration * 8000, numberOfChannels: 1, sampleRate: 8000 });
  for (let i = 0; i < buffer.length; i++) {
    const energy = guide.points[Math.floor(i / 2000)].energy;
    buffer.channels[0][i] = (inverted ? 1 - energy : energy) * 0.5 * Math.sin(2 * Math.PI * 220 * i / 8000);
  }
  return { buffer, guide };
}

test('rejects source dynamics inverted within a cue even when duration and cue averages match', () => {
  const { buffer, guide } = motionFixture(true);
  const result = fitMusicToVideo({ candidates: [buffer], videoDuration: 24, hitPoints: [],
    cues: [{ start: 0, end: 24, energy: 50 }], motionGuide: guide });
  assert.equal(result.report.accepted, false);
  assert.equal(result.buffer, null);
  assert.ok(result.report.candidates[0].issues.some(issue => issue.includes('声音源码')));
});

test('narrative acoustic diagnostics do not falsely reject sustained suspense but retain length and silence gates', () => {
  const { buffer, guide } = motionFixture(true);
  const options = { scoringMode: 'narrative', candidates: [buffer], videoDuration: 24, hitPoints: [1.1, 4.3, 9.8],
    cues: [{ start: 0, end: 24, energy: 80, narrative: { mood: 'suspenseful', tension: 85, transition: 'gradual' } }], motionGuide: guide };
  const result = fitMusicToVideo(options);
  assert.equal(result.report.accepted, true);
  assert.equal(result.report.candidates[0].motionAlignment.accepted, false);
  assert.ok(result.report.candidates[0].warnings.some(w => w.includes('尚未由音频统计验证')));
  assert.ok(result.report.candidates[0].warnings.some(w => w.includes('声音源码')));
  assert.equal(fitMusicToVideo({ ...options, scoringMode: 'standard' }).report.accepted, false);
  assert.throws(() => fitMusicToVideo({ ...options, cues: [{ start: 0, end: 24, energy: 50 }] }));
  const silent = new TestAudioBuffer({ length: 24 * 8000, numberOfChannels: 1, sampleRate: 8000 });
  assert.equal(fitMusicToVideo({ ...options, candidates: [silent] }).report.accepted, false);
  const long = new TestAudioBuffer({ length: 40 * 8000, numberOfChannels: 1, sampleRate: 8000 });
  long.channels[0].set(buffer.channels[0]);
  assert.equal(fitMusicToVideo({ ...options, candidates: [long] }).report.accepted, false);
});

test('accepts a candidate following the source dynamics at the original timestamps', () => {
  const { buffer, guide } = motionFixture();
  const result = fitMusicToVideo({ candidates: [buffer], videoDuration: 24, hitPoints: [],
    cues: [{ start: 0, end: 24, energy: 50 }], motionGuide: guide });
  assert.equal(result.report.accepted, true);
  assert.equal(result.report.outputMotionAlignment.sourceSha256, guide.sourceSha256);
  assert.equal(result.report.outputMotionAlignment.correlation, 1);
});

test('rejects flat and time-shifted dynamics without moving the picture reference to fit', () => {
  for (const mode of ['flat','shifted']) {
    const { buffer, guide } = motionFixture();
    if (mode === 'flat') for(let i=0;i<buffer.length;i++)buffer.channels[0][i]=0.2*Math.sin(2*Math.PI*220*i/8000);
    else { const copy=buffer.channels[0].slice(); for(let i=0;i<buffer.length;i++)buffer.channels[0][i]=copy[(i+8000)%copy.length]; }
    const result=fitMusicToVideo({candidates:[buffer],videoDuration:24,hitPoints:[],cues:[],motionGuide:guide});
    assert.equal(result.report.accepted,false,mode);
    assert.equal(result.report.candidates[0].motionAlignment.accepted,false,mode);
  }
});

const SAMPLE_RATE = 8_000;
const PICTURE_HITS = [6, 12, 18];
const CUES = [
  { start: 0, end: 8, energy: 25 },
  { start: 8, end: 16, energy: 85 },
  { start: 16, end: 24, energy: 40 },
];

function song(duration, hits, invertedEnergy = false, pulseLevel = 0.38) {
  const buffer = new TestAudioBuffer({
    length: Math.round(duration * SAMPLE_RATE),
    numberOfChannels: 2,
    sampleRate: SAMPLE_RATE,
  });
  for (let index = 0; index < buffer.length; index++) {
    const time = index / SAMPLE_RATE;
    const section = time < duration / 3 ? 0 : time < duration * 2 / 3 ? 1 : 2;
    const dynamic = invertedEnergy ? [0.65, 0.15, 0.55][section] : [0.16, 0.52, 0.25][section];
    const pulse = hits.some(hit => time >= hit && time < hit + 0.055) ? pulseLevel : 0;
    const value = (dynamic + pulse) * Math.sin(2 * Math.PI * 220 * time);
    buffer.channels[0][index] = value;
    buffer.channels[1][index] = value * 0.92;
  }
  return buffer;
}

function zeroCrossings(samples, sampleRate, start, duration) {
  const first = Math.round(start * sampleRate);
  const last = Math.round((start + duration) * sampleRate);
  let crossings = 0;
  for (let index = first + 1; index < last; index++) {
    if (samples[index - 1] <= 0 && samples[index] > 0) crossings++;
  }
  return crossings;
}

test('complete YuE performance adapts within 20 percent, preserves pitch and exact original edges', () => {
  const source = song(27.6, PICTURE_HITS.map(hit => hit * 1.15));
  const options = { candidates: [source], videoDuration: 24, hitPoints: PICTURE_HITS, cues: CUES };
  assert.equal(fitMusicToVideo(options).buffer, null, 'Suno duration policy stays unchanged');
  assert.throws(() => fitYueMusicToVideo(options, false), /完整/);
  const { buffer, report } = fitYueMusicToVideo(options, true);
  assert.equal(report.accepted, true);
  assert.equal(buffer.length, 24 * SAMPLE_RATE);
  assert.equal(report.sourceDurationSeconds, 27.6);
  assert.equal(report.method, 'wsola');
  assert.ok(Math.abs(report.candidates[0].performanceAdaptation.durationRatio - 1.15) < 1e-8);
  const anchor = Math.round(report.preservedHeadSeconds * SAMPLE_RATE);
  assert.equal(anchor, 4800);
  for (let channel = 0; channel < source.numberOfChannels; channel++) {
    assert.deepEqual(buffer.getChannelData(channel).subarray(0, anchor), source.getChannelData(channel).subarray(0, anchor));
    assert.deepEqual(buffer.getChannelData(channel).subarray(-anchor), source.getChannelData(channel).subarray(-anchor));
    assert.ok(Math.abs(zeroCrossings(buffer.getChannelData(channel), SAMPLE_RATE, 8, 1) - 220) <= 2);
  }
});

test('YuE whole-song adaptation rejects excessive drift and rechecks motion dynamics', () => {
  for (const duration of [18, 29.5, 106.48]) {
    assert.equal(fitYueMusicToVideo({ candidates: [song(duration, [])], videoDuration: 24, hitPoints: [], cues: [] }, true).buffer, null);
  }
  const { guide } = motionFixture();
  const source = song(27.6, []);
  // Dynamic shape runs opposite to the guide after duration correction.
  for (let i = 0; i < source.length; i++) {
    const energy = guide.points[Math.min(guide.points.length - 1, Math.floor(i / SAMPLE_RATE / 1.15 * 4))].energy;
    for (const channel of source.channels) channel[i] = (1 - energy) * .5 * Math.sin(2 * Math.PI * 220 * i / SAMPLE_RATE);
  }
  const result = fitYueMusicToVideo({ candidates: [source], videoDuration: 24, hitPoints: [], cues: [], motionGuide: guide }, true);
  assert.equal(result.buffer, null);
  assert.equal(result.report.candidates[0].motionAlignment.accepted, false);
});

function miniMaxProof(source, patch = {}) {
  return { provider: 'minimax-music3', stopReason: 'eos', naturalEosVerified: true, requiresEndingReview: false,
    actualFrames: Math.round(source.duration * 25), maxFrames: Math.ceil(source.duration * 25) + 100,
    audioDurationSeconds: source.duration, ...patch };
}

function decayTail(source) {
  for (const samples of source.channels) for (let frame = Math.round((source.duration - 1) * source.sampleRate); frame < source.length; frame++) {
    samples[frame] *= ((source.length - frame) / source.sampleRate) ** 3;
  }
  return source;
}

test('MiniMax wide fitting requires natural EOS, preserves pitch and ends, and cannot promote a cap or changed audio', () => {
  const source = decayTail(song(27.6, PICTURE_HITS.map(hit => hit * 1.15)));
  const options = { candidates: [source], videoDuration: 24, hitPoints: PICTURE_HITS, cues: CUES };
  for (const proof of [undefined, miniMaxProof(source, { stopReason: 'limit', naturalEosVerified: false, requiresEndingReview: true }),
    miniMaxProof(source, { provider: 'yue2' }), miniMaxProof(source, { naturalEosVerified: false }),
    miniMaxProof(source, { audioDurationSeconds: 22 })]) assert.throws(() => fitMiniMaxMusicToVideo(options, proof), /MiniMax/);
  assert.equal(fitMusicToVideo(options).buffer, null, 'generic and limit candidates keep the sub-two-second gate');
  const { buffer, report } = fitMiniMaxMusicToVideo(options, miniMaxProof(source));
  assert.equal(report.accepted, true); assert.equal(buffer.length, 24 * SAMPLE_RATE);
  assert.equal(report.minimaxEnding.sourceTail.accepted, true); assert.equal(report.minimaxEnding.outputTail.accepted, true);
  assert.ok(report.limitations.some(text => text.includes('MiniMax Music 3')));
  assert.ok(!report.limitations.some(text => text.includes('YuE2')));
  for (let channel = 0; channel < 2; channel++) {
    assert.deepEqual(buffer.channels[channel].subarray(0, 4800), source.channels[channel].subarray(0, 4800));
    assert.deepEqual(buffer.channels[channel].subarray(-4800), source.channels[channel].subarray(-4800));
    assert.ok(Math.abs(zeroCrossings(buffer.channels[channel], SAMPLE_RATE, 8, 1) - 220) <= 2);
  }
});

test('MiniMax refuses high-energy raw tails and adaptation outside the bounded ratio', () => {
  const loud = song(27.6, []);
  const rejected = fitMiniMaxMusicToVideo({ candidates: [loud], videoDuration: 24, hitPoints: [], cues: [] }, miniMaxProof(loud));
  assert.equal(rejected.buffer, null); assert.equal(rejected.report.minimaxEnding.sourceTail.accepted, false);
  assert.equal(rejected.report.minimaxEnding.outputTail, null);
  assert.ok(rejected.report.candidates[0].issues.some(text => text.includes('原始尾音')));
  for (const duration of [18, 29.5]) {
    const source = decayTail(song(duration, []));
    assert.equal(fitMiniMaxMusicToVideo({ candidates: [source], videoDuration: 24, hitPoints: [], cues: [] }, miniMaxProof(source)).buffer, null);
  }
});

test('MiniMax rechecks the adapted tail when time expansion moves the preceding decay context', () => {
  const source = song(20.4, []);
  for (const samples of source.channels) for (let frame = Math.round((source.duration - 4) * SAMPLE_RATE); frame < source.length; frame++) {
    const remaining = source.duration - frame / SAMPLE_RATE;
    const amplitude = remaining > 3.05 && remaining < 3.2 ? .2 : .002;
    samples[frame] = amplitude * Math.sin(2 * Math.PI * 220 * frame / SAMPLE_RATE);
  }
  assert.equal(checkMusicTail(source).accepted, true);
  const result = fitMiniMaxMusicToVideo({ candidates: [source], videoDuration: 24, hitPoints: [], cues: [] }, miniMaxProof(source));
  assert.equal(result.buffer, null);
  assert.equal(result.report.minimaxEnding.sourceTail.accepted, true);
  assert.equal(result.report.minimaxEnding.outputTail.accepted, false);
  assert.ok(result.report.candidates[0].issues.some(text => text.includes('适配后尾音')));
});

const actualMiniMax = new URL('../../delivery/minimax-complete-20261026/minimax-music3/', import.meta.url);
test('actual 64.830113-second MiniMax EOS cue fits the original 60.836009-second picture with both tails intact',
  { skip: !existsSync(new URL('native-output.wav', actualMiniMax)) }, () => {
    const json = name => JSON.parse(readFileSync(new URL(name, actualMiniMax), 'utf8'));
    const input = json('input.json'), result = json('result.json'), receipt = result.referenceAudit;
    const job = { id: input.id, provider: 'minimax-music3', mode: 'reference', status: 'completed',
      draftSha256: input.draftSha256, scoreSha256: input.scoreSha256, abcSha256: input.abcSha256,
      referenceAudit: receipt, completionAudit: result.completionAudit };
    const completion = verifiedMinimaxCompletion(job, input.videoDuration);
    assert.ok(completion); assert.equal(completion.minFrames, 1);
    assert.equal(completion.maxFrames, Math.floor(Math.min(180, input.videoDuration * 1.2) * 25));
    assert.equal(completion.actualFrames, 1621);
    const bytes = readFileSync(new URL('native-output.wav', actualMiniMax)), info = parsePcm16Wav(bytes);
    assert.equal(info.frames, completion.audioFrames); assert.equal(info.sampleRate, 44100);
    assert.equal(info.durationSeconds, 64.83011337868481);
    const source = new TestAudioBuffer({ length: info.frames, sampleRate: info.sampleRate, numberOfChannels: info.channels });
    let dataStart;
    for (let at = 12; at < bytes.length;) {
      const size = bytes.readUInt32LE(at + 4);
      if (bytes.toString('ascii', at, at + 4) === 'data') { dataStart = at + 8; break; }
      at += 8 + size + (size & 1);
    }
    assert.ok(dataStart);
    for (let channel = 0; channel < 2; channel++) for (let frame = 0; frame < source.length; frame++) {
      source.channels[channel][frame] = bytes.readInt16LE(dataStart + (frame * 2 + channel) * 2) / 32768;
    }
    const originalDigests = source.channels.map(samples => createHash('sha256').update(Buffer.from(samples.buffer)).digest('hex'));
    const project = JSON.parse(readFileSync(new URL('../../delivery/ace-narrative-20261025/project.json', import.meta.url), 'utf8'));
    assert.equal(project.id, input.projectId);
    assert.equal(project.motionGuide.sourceSha256, input.plan.motionGuide.sourceSha256);
    assert.deepEqual(project.motionGuide.points.map(point => ({ time: point.time, energy: Number(point.energy.toFixed(3)) })), input.plan.motionGuide.points);
    assert.equal(createHash('sha256').update(readFileSync(new URL('../../delivery/ace-narrative-20261025/source-motion.wav', import.meta.url))).digest('hex'), project.motionGuide.sourceSha256);
    const options = { candidates: [source], videoDuration: input.videoDuration, hitPoints: input.plan.hitPoints,
      cues: input.plan.cues, motionGuide: project.motionGuide, scoringMode: input.plan.scoringMode };
    assert.equal(fitMusicToVideo(options).buffer, null, 'old duration gate reproduced');
    const { buffer, report } = fitMiniMaxMusicToVideo(options, completion);
    assert.equal(report.accepted, true); assert.equal(report.method, 'wsola');
    assert.equal(buffer.length, Math.round(input.videoDuration * 44100));
    assert.equal(report.outputSamples, report.targetSamples);
    assert.ok(Math.abs(buffer.duration - input.videoDuration) <= 1 / 44100);
    assert.equal(report.minimaxEnding.sourceTail.accepted, true); assert.equal(report.minimaxEnding.outputTail.accepted, true);
    assert.equal(checkMusicTail(buffer).accepted, true);
    assert.equal(report.firstSamplesPreserved, true); assert.equal(report.lastSamplesPreserved, true);
    assert.equal(report.spliceCount, 0); assert.equal(report.sourceOrderPreserved, true);
    for (let channel = 0; channel < 2; channel++) {
      assert.deepEqual(buffer.channels[channel].subarray(-26460), source.channels[channel].subarray(-26460));
      assert.equal(createHash('sha256').update(Buffer.from(source.channels[channel].buffer)).digest('hex'), originalDigests[channel]);
    }
    assert.equal(MUSIC_FIT_POLICY_VERSION, 4);
  });

test('selects the better whole song and makes only a small pitch-preserving correction', () => {
  const matching = song(23.9, [6, 12, 18]);
  const drifting = song(24.05, [5.55, 11.55, 17.55], true);
  const { buffer, report } = fitMusicToVideo({
    candidates: [matching, drifting], videoDuration: 24,
    hitPoints: PICTURE_HITS, cues: CUES,
  });
  assert.equal(report.accepted, true);
  assert.equal(report.selectedIndex, 0);
  assert.ok(buffer);
  assert.equal(buffer.length, 24 * SAMPLE_RATE);
  assert.equal(report.outputSamples, buffer.length);
  assert.equal(report.spliceCount, 0);
  assert.equal(report.sourceOrderPreserved, true);
  assert.equal(report.method, 'wsola');
  assert.equal(report.firstSamplesPreserved, true);
  assert.equal(report.lastSamplesPreserved, true);
  assert.ok(report.preservedHeadSeconds >= 0.5);
  assert.ok(report.preservedTailSeconds >= 0.5);
  const anchor = Math.round(report.preservedHeadSeconds * SAMPLE_RATE);
  assert.deepEqual(buffer.getChannelData(0).subarray(0, anchor), matching.getChannelData(0).subarray(0, anchor));
  assert.deepEqual(buffer.getChannelData(0).subarray(-anchor), matching.getChannelData(0).subarray(-anchor));
  const inputPitch = zeroCrossings(matching.getChannelData(0), SAMPLE_RATE, 3, 1);
  const outputPitch = zeroCrossings(buffer.getChannelData(0), SAMPLE_RATE, 3, 1);
  assert.ok(Math.abs(outputPitch - inputPitch) <= 5, `pitch crossings changed ${inputPitch} -> ${outputPitch}`);
  assert.ok(report.meanHitErrorSeconds !== null && report.meanHitErrorSeconds < 0.2);
});

test('rejects 29.5 to 24 seconds rather than cutting out a middle phrase', () => {
  const result = fitMusicToVideo({
    candidates: [song(29.5, [6, 12, 23.5]), song(29.2, [6, 12, 23.2])],
    videoDuration: 24, hitPoints: PICTURE_HITS, cues: CUES,
  });
  assert.equal(result.buffer, null);
  assert.equal(result.report.accepted, false);
  assert.equal(result.report.spliceCount, 0);
  assert.equal(result.report.outputSamples, null);
  assert.ok(result.report.limitations.some(text => text.includes('重新生成')));
  assert.ok(result.report.candidates.every(candidate => !candidate.durationAccepted));
});

test('rejects a short song for a long picture instead of looping or padding silence', () => {
  const result = fitMusicToVideo({
    candidates: [song(8, [2, 4, 6]), song(9, [2, 5, 7])],
    videoDuration: 24, hitPoints: PICTURE_HITS, cues: CUES,
  });
  assert.equal(result.buffer, null);
  assert.equal(result.report.accepted, false);
  assert.equal(result.report.method, 'none');
  assert.equal(result.report.spliceCount, 0);
  assert.ok(result.report.limitations.some(text => text.includes('重新生成')));
});

test('rejects duration-matched candidates when their accents miss picture hits', () => {
  const result = fitMusicToVideo({
    candidates: [song(24, []), song(24.1, [2.4, 8.4, 14.4], true)],
    videoDuration: 24, hitPoints: PICTURE_HITS, cues: CUES,
  });
  assert.equal(result.buffer, null);
  assert.equal(result.report.accepted, false);
  assert.ok(result.report.candidates.every(candidate => candidate.issues.some(issue => issue.includes('节奏匹配不足'))));
});

test('applies the same quality gate to one real candidate', () => {
  const accepted = fitMusicToVideo({
    candidates: [song(24, PICTURE_HITS)], videoDuration: 24,
    hitPoints: PICTURE_HITS, cues: CUES,
  });
  assert.equal(accepted.report.candidates.length, 1);
  assert.equal(accepted.report.selectedIndex, 0);
  assert.equal(accepted.report.accepted, true);
  assert.equal(accepted.buffer.length, 24 * SAMPLE_RATE);
  const rejected = fitMusicToVideo({
    candidates: [song(29.5, PICTURE_HITS)], videoDuration: 24,
    hitPoints: PICTURE_HITS, cues: CUES,
  });
  assert.equal(rejected.report.candidates.length, 1);
  assert.equal(rejected.report.accepted, false);
  assert.equal(rejected.buffer, null);
});

test('weak nearby accents remain advisory when the whole track otherwise fits', () => {
  const result = fitMusicToVideo({
    candidates: [song(24, PICTURE_HITS, false, 0.15)], videoDuration: 24,
    hitPoints: PICTURE_HITS, cues: CUES,
  });
  assert.ok(result.buffer);
  assert.equal(result.report.accepted, true);
  assert.ok(result.report.candidates[0].meanHitErrorSeconds < 0.2);
  assert.ok(result.report.candidates[0].warnings.some(issue => issue.includes('局部攻击')));
  assert.deepEqual(result.report.candidates[0].issues, []);
});

test('accepts either side of a sub-2-second duration difference without cutting or stretching the original', () => {
  for (const duration of [56.070125, 57.33, 58.81, 60.069875]) {
    const source=song(duration, []);
    const {buffer,report}=fitMusicToVideo({candidates:[source],videoDuration:58.07,hitPoints:[],cues:[]});
    assert.equal(report.accepted,true,`duration ${duration}`);
    assert.equal(report.method,'identity');
    assert.equal(buffer.length,source.length);
    assert.equal(report.outputSamples,source.length);
    assert.equal(report.targetSamples,Math.round(58.07*SAMPLE_RATE));
    for(let c=0;c<2;c++)assert.deepEqual(buffer.getChannelData(c),source.getChannelData(c));
  }
});

test('exactly 2 seconds or larger stays outside the duration tolerance', () => {
  for(const duration of [56,60,55.999875,60.000125]){
    const {buffer,report}=fitMusicToVideo({candidates:[song(duration,[])],videoDuration:58,hitPoints:[],cues:[]});
    assert.equal(report.accepted,false);assert.equal(buffer,null);
    assert.equal(report.candidates[0].durationAccepted,false);
  }
});
