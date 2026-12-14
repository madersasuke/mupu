import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  SUNO_INFILL_MIN_SECONDS,
  SUNO_INFILL_MAX_SECONDS,
  SUNO_INSTRUMENTAL_BREAK_PRESETS,
  chooseSunoInstrumentalBreakPreset,
  normalizeSunoInfillWindow,
  buildSunoInfillPlan,
  analyzeClimaxAlignment,
  fitSunoRegionInfill,
  diagnoseSunoInfillBoundaries,
  diagnoseSunoWholeSongBoundaries,
  conformSectionsToPicture,
  compareMusicCandidates,
} from './climax-infill.ts';

class TestAudioBuffer {
  constructor({ length, numberOfChannels = 2, sampleRate = 8000 }) {
    this.length = length;
    this.numberOfChannels = numberOfChannels;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(index) {
    return this.channels[index];
  }
}
globalThis.AudioBuffer = TestAudioBuffer;

function distinctiveMusic(duration) {
  const buffer = new TestAudioBuffer({ length: Math.round(duration * 8000), numberOfChannels: 1 });
  for (let i = 0; i < buffer.length; i++) {
    const t = i / 8000, note = Math.floor(t / .21);
    const frequency = 100 + ((Math.imul(note + 1, 541) ^ Math.imul(note + 31, 337)) >>> 0) % 2100;
    buffer.channels[0][i] = .2 * Math.sin(2 * Math.PI * frequency * t) + .07 * Math.sin(2 * Math.PI * frequency * 1.498 * t);
  }
  return buffer;
}

function musicSlice(buffer, start, end) {
  const sliced = new TestAudioBuffer({ length: Math.round((end - start) * 8000), numberOfChannels: 1 });
  sliced.channels[0].set(buffer.channels[0].subarray(Math.round(start * 8000), Math.round(end * 8000)));
  return sliced;
}

test('even a raw section with matching context requires native whole-song assembly', () => {
  const original = distinctiveMusic(50), candidate = musicSlice(original, 19, 31);
  const diagnosis = diagnoseSunoInfillBoundaries(original, candidate, 20, 30);
  assert.equal(diagnosis.status, 'consistent-context');
  assert.throws(() => fitSunoRegionInfill({ original, candidates: [candidate], start: 20, end: 30 }), error =>
    error.code === 'SUNO_INFILL_NATIVE_ASSEMBLY_REQUIRED' && error.nextAction === 'get-native-whole-song');
});

test('native section with mismatched incoming and outgoing handles is rejected before creating a replay seam', () => {
  const original = distinctiveMusic(66), candidate = new TestAudioBuffer({ length: 12.76 * 8000, numberOfChannels: 1 });
  candidate.channels[0].set(musicSlice(original, 23.6, 27.6).channels[0]);
  candidate.channels[0].set(distinctiveMusic(4.76).channels[0], 4 * 8000);
  candidate.channels[0].set(musicSlice(original, 34.3, 38.3).channels[0], 8.76 * 8000);
  const diagnosis = diagnoseSunoInfillBoundaries(original, candidate, 25.6, 36.3);
  assert.equal(diagnosis.status, 'needs-native-assembly');
  assert.ok(Math.abs(diagnosis.mappingDriftSeconds - 1.94) < .08);
  assert.throws(() => fitSunoRegionInfill({ original, candidates: [candidate], start: 25.6, end: 36.3 }), error =>
    error.code === 'SUNO_INFILL_CONTEXT_DRIFT' && error.nextAction === 'get-native-whole-song');
  // A rejected clip must not hide an independently usable second candidate.
  const valid = musicSlice(original, 0, original.duration);
  const fitted = fitSunoRegionInfill({ original, candidates: [candidate, valid], start: 25.6, end: 36.3 });
  assert.equal(fitted.selectedCandidateIndex, 1);
  assert.equal(fitted.boundaryDiagnostics[0].status, 'needs-native-assembly');
});

test('ambiguous raw sections cannot use PCM preservation as native assembly approval', () => {
  const original = makeBufferWithEnvelope(40, () => .4), candidate = makeBufferWithEnvelope(12, () => .5);
  const diagnosis = diagnoseSunoInfillBoundaries(original, candidate, 15, 25);
  assert.equal(diagnosis.status, 'inconclusive');
  assert.throws(() => fitSunoRegionInfill({ original, candidates: [candidate], start: 15, end: 25 }), error =>
    error.code === 'SUNO_INFILL_NATIVE_ASSEMBLY_REQUIRED');
});

const guanyuSource = 'D:/Antigravity project/Mupu Music/references/bgm/mupu/candidates/suno-v4/v4-1.mp3';
const guanyuCandidates = [0, 1].map(i => fileURLToPath(new URL(`../../productions/skill-opt-20261114/infill-candidates/infill-${i}.mp3`, import.meta.url)));
test('Guanyu native12.76s section results require native whole-song assembly, not a picture-energy crop',
  { skip: ![guanyuSource, ...guanyuCandidates].every(existsSync) }, async () => {
    const require = createRequire(import.meta.url), agent = require('../../scripts/mupu-agent.cjs');
    const original = await agent.decode({}, guanyuSource);
    const candidates = await Promise.all(guanyuCandidates.map(file => agent.decode({}, file)));
    for (const candidate of candidates) {
      const diagnosis = diagnoseSunoInfillBoundaries(original, candidate, 25.6, 36.3);
      assert.equal(diagnosis.status, 'needs-native-assembly');
      assert.ok(Math.abs(diagnosis.mappingDriftSeconds - 1.92) < .08);
    }
    assert.throws(() => fitSunoRegionInfill({ original, candidates, start: 25.6, end: 36.3 }), /needs-native-assembly/);
  });

test('a native whole song with a changed timeline must not be sliced back at old timestamps', () => {
  const original = makeBufferWithEnvelope(66, () => .4);
  const whole = makeBufferWithEnvelope(64.08, () => .5);
  assert.throws(() => fitSunoRegionInfill({ original, candidates: [whole], start: 25.6, end: 36.3 }),
    error => error.code === 'SUNO_INFILL_WHOLE_TIMELINE_CHANGED' && error.nextAction === 'keep-edited-base');
});

test('equal-length whole songs require independent outer anchors and preserve the locked64.28s ending', () => {
  const original=distinctiveMusic(65.033333),whole=new TestAudioBuffer({length:original.length,numberOfChannels:1});
  // Equal duration, but a shared native/codec offset: use the matched origin,
  // not the old timestamp. The dropped end is outside the selected replacement.
  whole.channels[0].set(original.channels[0].subarray(0,original.length-1600),1600);
  const result=fitSunoRegionInfill({original,candidates:[whole],start:46.5,end:58.5});
  assert.equal(result.candidateMode,'full-song-slice');
  assert.equal(result.boundaryDiagnostics[0].status,'consistent-context');
  assert.ok(Math.abs(result.renditionReport.sourceStartSeconds-46.7)<.041);
  assert.equal(result.renditionReport.method,'identity');
  assert.deepEqual(result.buffer.channels[0].subarray(0,46.5*8000),original.channels[0].subarray(0,46.5*8000));
  assert.deepEqual(result.buffer.channels[0].subarray(58.5*8000),original.channels[0].subarray(58.5*8000));
  assert.equal(result.buffer.channels[0][64.28*8000],original.channels[0][64.28*8000]);
  assert.equal(result.musicalContinuityVerified,false);
});

test('equal total length cannot hide one extra regenerated second followed by a truncated suffix', () => {
  const original=distinctiveMusic(50),whole=new TestAudioBuffer({length:original.length,numberOfChannels:1});
  whole.channels[0].set(musicSlice(original,0,20).channels[0]);
  whole.channels[0].set(distinctiveMusic(13).channels[0],20*8000);
  whole.channels[0].set(musicSlice(original,32,49).channels[0],33*8000);
  const diagnosis=diagnoseSunoWholeSongBoundaries(original,whole,20,32);
  assert.equal(diagnosis.status,'inconsistent-context');
  assert.ok(Math.abs(diagnosis.mappingDriftSeconds-1)<.05);
  assert.throws(()=>fitSunoRegionInfill({original,candidates:[whole],start:20,end:32}),
    error=>error.code==='SUNO_INFILL_WHOLE_CONTEXT_DRIFT'&&error.nextAction==='keep-edited-base');
  // An explicit retime allowance must not waive the two-boundary safety check.
  assert.throws(()=>fitSunoRegionInfill({original,candidates:[whole],start:20,end:32,allowRetime:true}),
    error=>error.code==='SUNO_INFILL_WHOLE_CONTEXT_DRIFT');
  const valid=musicSlice(original,0,50);
  assert.equal(fitSunoRegionInfill({original,candidates:[whole,valid],start:20,end:32}).selectedCandidateIndex,1);
});

test('ambiguous equal-length whole-song context is not accepted as a locked local replacement', () => {
  const original=makeBufferWithEnvelope(40,()=>.4),whole=makeBufferWithEnvelope(40,()=>.5);
  assert.equal(diagnoseSunoWholeSongBoundaries(original,whole,15,25).status,'inconclusive');
  assert.throws(()=>fitSunoRegionInfill({original,candidates:[whole],start:15,end:25}),
    error=>error.code==='SUNO_INFILL_WHOLE_CONTEXT_UNVERIFIED');
});

const contextFFmpeg=fileURLToPath(new URL('../../build/agent-runtime/ffmpeg.exe',import.meta.url));
test('real MP3 reencoding can retain reliable full-song anchors without PCM equality or WSOLA',
  {skip:!existsSync(contextFFmpeg)},()=>{
    const original=distinctiveMusic(50),performed=musicSlice(original,0,50);
    for(let n=20*8000;n<32*8000;n++)performed.channels[0][n]=.18*Math.sin(2*Math.PI*330*n/8000);
    const directory=mkdtempSync(join(tmpdir(),'mupu-whole-context-')),file=join(directory,'native.mp3');
    try{
      execFileSync(contextFFmpeg,['-v','error','-f','f32le','-ar','8000','-ac','1','-i','pipe:0','-c:a','libmp3lame','-b:a','64k',file],
        {input:Buffer.from(performed.channels[0].buffer),maxBuffer:8*1024*1024,windowsHide:true});
      const decoded=execFileSync(contextFFmpeg,['-v','error','-i',file,'-f','f32le','-ar','8000','-ac','1','-'],
        {maxBuffer:8*1024*1024,windowsHide:true});
      const whole=new TestAudioBuffer({length:decoded.length/4,numberOfChannels:1});
      whole.channels[0].set(new Float32Array(decoded.buffer,decoded.byteOffset,decoded.length/4));
      assert.notEqual(whole.channels[0][8000],original.channels[0][8000]);
      const result=fitSunoRegionInfill({original,candidates:[whole],start:20,end:32});
      assert.equal(result.boundaryDiagnostics[0].status,'consistent-context');
      assert.equal(result.renditionReport.method,'identity');
      assert.deepEqual(result.buffer.channels[0].subarray(32*8000),original.channels[0].subarray(32*8000));
      assert.equal(result.musicalContinuityVerified,false);
    }finally{
      if(existsSync(file))unlinkSync(file);
      rmdirSync(directory);
    }
  });

test('candidate comparison checks a middle launch even when the final climax is correct', () => {
  const picture = { duration: 65, cues: [
    { start: 0, end: 12, energy: 75 }, { start: 12, end: 31, energy: 30 },
    { start: 31, end: 48, energy: 75 }, { start: 48, end: 52, energy: 30 },
    { start: 52, end: 65, energy: 95 }], hitPoints: [] };
  const envelope = t => t < 12 ? .5 : t < 31 ? .1 : t < 48 ? .5 : t < 52 ? .1 : .8;
  const good = makeBufferWithEnvelope(65, envelope);
  const wrongMiddle = makeBufferWithEnvelope(65, t => t >= 31 && t < 38 ? .1 : envelope(t));
  const report = analyzeClimaxAlignment(wrongMiddle, picture);
  assert.equal(report.transitions.find(t => t.pictureSeconds === 31).matched, false);
  assert.equal(report.needsLocalAdjustment, true);
  const comparison = compareMusicCandidates([wrongMiddle, good], picture);
  assert.equal(comparison.selectedCandidateIndex, 1);
  assert.equal(comparison.ranked[0].alignment.transitions.every(t => t.matched), true);
  assert.equal(comparison.listeningVerified, false);
});

test('early fadeout and multiple wrong turns recommend whole-song regeneration', () => {
  const picture = { duration: 65, cues: [
    {start:0,end:12,energy:75},{start:12,end:31,energy:30},
    {start:31,end:52,energy:75},{start:52,end:65,energy:95}], hitPoints: [] };
  const buffer = makeBufferWithEnvelope(65, t => t < 52 ? .6 : t < 57 ? .9 : .9 * Math.exp(-(t - 57) / 2));
  const report = analyzeClimaxAlignment(buffer, picture);
  assert.equal(report.earlyFadeout, true);
  assert.equal(report.repairStrategy, 'regenerate-whole');
  assert.equal(compareMusicCandidates([buffer], picture).selectedCandidateIndex, null);
  // A final short natural tail is allowed rather than forced full-volume audio at EOF.
  const tailOnly = makeBufferWithEnvelope(65, t => t < 12 ? .5 : t < 31 ? .1 : t < 52 ? .5 : t < 63 ? .9 : .9 * (65-t)/2);
  assert.equal(analyzeClimaxAlignment(tailOnly, picture).earlyFadeout, false);
});

test('raw infill context cannot be cropped to fit by picture energy, including allowRetime opt-in', () => {
  const original = makeBufferWithEnvelope(60, t => t < 30 ? .1 : .8);
  const clip = makeBufferWithEnvelope(12, t => t < 6 ? .05 : .7);
  const picture = { duration: 60, cues: [{ start: 0, end: 30, energy: 30 }, { start: 30, end: 60, energy: 90 }], hitPoints: [30] };
  const before = original.channels.map(channel => channel.slice());
  for (const allowRetime of [false, true]) {
    assert.throws(() => fitSunoRegionInfill({ original, candidates: [clip], start: 25, end: 35, picture, targetKind: 'lift', allowRetime }),
      error => error.code === 'SUNO_INFILL_NATIVE_ASSEMBLY_REQUIRED');
  }
  assert.deepEqual(original.channels, before);
});

function makeBufferWithEnvelope(durationSeconds, envelopeFn, sampleRate = 8000) {
  const length = Math.round(durationSeconds * sampleRate);
  const buffer = new TestAudioBuffer({ length, numberOfChannels: 2, sampleRate });
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const amp = envelopeFn(t);
    const wave =
      Math.sin(2 * Math.PI * 220 * t) * 0.65 +
      Math.sin(2 * Math.PI * 440 * t) * 0.35;
    buffer.channels[0][i] = amp * wave;
    buffer.channels[1][i] = amp * wave * 0.95;
  }
  return buffer;
}

test('normalizeSunoInfillWindow clamps to 10-60s and snaps to beat grid when bpm provided', () => {
  assert.equal(SUNO_INFILL_MIN_SECONDS, 10);
  assert.equal(SUNO_INFILL_MAX_SECONDS, 60);
  assert.equal(SUNO_INSTRUMENTAL_BREAK_PRESETS.length, 14);

  const shortExpanded = normalizeSunoInfillWindow(36, 18, 22, 120);
  assert.ok(shortExpanded.endSeconds - shortExpanded.startSeconds >= 10);
  assert.ok(shortExpanded.startSeconds >= 0 && shortExpanded.endSeconds <= 36);

  const longClamped = normalizeSunoInfillWindow(90, 5, 80, 120);
  assert.equal(longClamped.endSeconds - longClamped.startSeconds, 60);

  assert.throws(() => normalizeSunoInfillWindow(8, 0, 8), /10/);
});

test('chooseSunoInstrumentalBreakPreset selects appropriate preset for Chinese war, sci-fi, and calm piano', () => {
  const war = chooseSunoInstrumentalBreakPreset({
    style: '国风史诗战争',
    stylePrompt: 'Epic Three Kingdoms war soundtrack, taiko drum',
    targetKind: 'climax',
  });
  assert.equal(war.tag, '[Instrumental Break: Drum Solo]');

  const erhu = chooseSunoInstrumentalBreakPreset({
    style: '三国历史苍凉',
    stylePrompt: 'Historical Three Kingdoms tragic theme',
    targetKind: 'climax',
  });
  assert.equal(erhu.tag, '[Instrumental Break: Erhu Solo]');

  const synth = chooseSunoInstrumentalBreakPreset({
    style: '赛博科技电子',
    targetKind: 'climax',
  });
  assert.equal(synth.tag, '[Instrumental Break: Synth Solo]');

  const calm = chooseSunoInstrumentalBreakPreset({
    style: '电影叙事抒情',
    targetKind: 'calm',
  });
  assert.equal(calm.tag, '[Instrumental Break: Piano Solo]');
});

test('buildSunoInfillPlan rejects vocal requests and constructs valid instrumental break plan', () => {
  assert.throws(
    () =>
      buildSunoInfillPlan({
        durationSeconds: 30,
        startSeconds: 10,
        endSeconds: 22,
        instruction: '这里加一段女声高潮吟唱',
      }),
    /纯音乐/,
  );

  const plan = buildSunoInfillPlan({
    durationSeconds: 30,
    startSeconds: 12,
    endSeconds: 24,
    style: '史诗管弦混剪',
    stylePrompt: 'Monumental action-game trailer score at 130 BPM in 4/4',
    bpm: 130,
    targetKind: 'climax',
    hitPointsInWindow: [13.5, 16.0, 19.2],
  });
  assert.ok(plan.regionDurationSeconds >= 10 && plan.regionDurationSeconds <= 60);
  assert.ok(plan.infillLyrics.startsWith('[Instrumental Break:'));
  assert.match(plan.musicStyle, /instrumental only, no vocals/i);
  assert.match(plan.musicStyle, /130 BPM/);
});

test('analyzeClimaxAlignment detects shifted/missing climax and recommends a 10-60s Suno infill window', () => {
  const picture = {
    duration: 32,
    hitPoints: [4, 18.5, 21.0, 24.0, 26.5],
    cues: [
      { start: 0, end: 16, mood: '压抑铺垫', energy: 30 },
      { start: 16, end: 28, mood: '史诗决战高潮', energy: 92 },
      { start: 28, end: 32, mood: '余韵收尾', energy: 35 },
    ],
  };

  // Misaligned BGM: climax happens early at 3-9s, then drops very quiet during picture climax 16-28s.
  const misalignedBuffer = makeBufferWithEnvelope(32, t => {
    if (t >= 3 && t <= 9) return 0.85;
    if (t >= 16 && t <= 28) return 0.08;
    return 0.18;
  });

  const report = analyzeClimaxAlignment(misalignedBuffer, picture, {
    bpm: 120,
    style: '史诗管弦',
    stylePrompt: 'Epic orchestral battle trailer at 120 BPM',
  });
  assert.equal(report.needsLocalAdjustment, true);
  assert.equal(report.canSunoInfill, true);
  assert.ok(report.mismatchKind === 'climax-shifted' || report.mismatchKind === 'climax-deficit');
  assert.ok(report.recommendation);
  assert.ok(report.recommendation.regionDurationSeconds >= 10 && report.recommendation.regionDurationSeconds <= 60);
  assert.ok(report.recommendation.startSeconds <= 16.5 && report.recommendation.endSeconds >= 26);

  // Aligned BGM: quiet intro, strong climax at 16-28s, gentle tail.
  const alignedBuffer = makeBufferWithEnvelope(32, t => {
    if (t >= 16 && t <= 28) return 0.85;
    return 0.12;
  });
  const alignedReport = analyzeClimaxAlignment(alignedBuffer, picture, { bpm: 120 });
  assert.equal(alignedReport.needsLocalAdjustment, false);
  assert.equal(alignedReport.mismatchKind, 'aligned');
  assert.ok(alignedReport.overallAgreement > report.overallAgreement);
});

test('fitSunoRegionInfill chooses a validated native whole-song region and preserves outside samples bit-for-bit', () => {
  const picture = {
    duration: 30,
    hitPoints: [15, 18, 21],
    cues: [
      { start: 0, end: 12, mood: '铺垫', energy: 30 },
      { start: 12, end: 24, mood: '高潮爆发', energy: 90 },
      { start: 24, end: 30, mood: '收尾', energy: 35 },
    ],
  };

  const original = distinctiveMusic(30);
  const weakSectionCandidate = musicSlice(original, 0, 30);
  const strongSectionCandidate = musicSlice(original, 0, 30);
  for (let n = 12 * 8000; n < 24 * 8000; n++) {
    weakSectionCandidate.channels[0][n] *= .3;
    strongSectionCandidate.channels[0][n] *= 3;
  }

  const result = fitSunoRegionInfill({
    original,
    candidates: [weakSectionCandidate, strongSectionCandidate],
    start: 12,
    end: 24,
    picture,
    targetKind: 'climax',
  });

  assert.equal(result.selectedCandidateIndex, 1);
  assert.equal(result.candidateMode, 'full-song-slice');
  assert.equal(result.regionReport.outsideSelectionPreserved, true);
  assert.equal(result.regionReport.originalUnchanged, true);

  // Verify samples before 12s and after 24s are 100% identical to original
  const beforeEnd = result.regionReport.startFrame;
  const afterStart = result.regionReport.endFrameExclusive;
  for (let i = 0; i < beforeEnd; i++) {
    assert.equal(result.buffer.getChannelData(0)[i], original.getChannelData(0)[i]);
  }
  for (let i = afterStart; i < original.length; i++) {
    assert.equal(result.buffer.getChannelData(0)[i], original.getChannelData(0)[i]);
  }
  assert.ok(result.alignmentAfter);
  assert.equal(result.alignmentAfter.needsLocalAdjustment, false);
});

test('Step 2 -> Step 3 pipeline: trims bloated 0-21s intro to shift 21-36s middle sections to 8-23s before infilling 23-40s climax', () => {
  const picture = {
    duration: 45,
    hitPoints: [8, 18, 23, 28, 34, 40],
    cues: [
      { start: 0, end: 8, emotion: '开场铺垫', energy: 40 },
      { start: 8, end: 18, emotion: '行进推进', energy: 72 },
      { start: 18, end: 23, emotion: '骤停蓄力', energy: 22 },
      { start: 23, end: 40, emotion: '史诗高潮', energy: 95 },
      { start: 40, end: 45, emotion: '收尾', energy: 35 },
    ],
  };

  // Actual text-generated 45s audio where intro dragged on 0-21s, march is 21-30s, breakdown is 30-38s, climax squeezed to 38-42s
  const driftedAudio = makeBufferWithEnvelope(45, t => {
    if (t < 21) return 0.14; // bloated intro
    if (t < 30) return 0.45; // march (delayed by ~13s)
    if (t < 38) return 0.08; // erhu breakdown (delayed by ~12s)
    if (t < 42) return 0.90; // short squeezed climax
    return 0.12; // ending
  });

  const report = analyzeClimaxAlignment(driftedAudio, picture, { bpm: 130, style: '三国史诗战争' });
  assert.equal(report.needsLocalAdjustment, true);
  assert.equal(report.mismatchKind, 'climax-shifted');
  assert.ok(report.preClimaxShift, 'should detect preClimaxShift for bloated intro');
  assert.equal(report.preClimaxShift.cutStartSeconds, 8);
  assert.ok(report.preClimaxShift.trimmedIntroSeconds >= 11 && report.preClimaxShift.trimmedIntroSeconds <= 14.5);
  assert.equal(report.preClimaxShift.targetMiddleStartSeconds, 8);
  assert.equal(report.preClimaxShift.targetMiddleEndSeconds, 23);

  const rec = report.recommendation;
  assert.ok(rec);
  const climaxCandidate = makeBufferWithEnvelope(rec.endSeconds - rec.startSeconds, () => 0.88);
  assert.throws(() => fitSunoRegionInfill({
    original: driftedAudio, candidates: [climaxCandidate], start: rec.startSeconds, end: rec.endSeconds,
    picture, targetKind: 'climax', preClimaxShift: report.preClimaxShift,
  }), error => error.nextAction === 'get-native-whole-song');
  // A strong replacement fragment does not prove either native integration or
  // repair of the still-misaligned middle march/dip.
  assert.ok(report.transitions.some(t => !t.matched));
  assert.equal(report.repairStrategy, 'regenerate-whole');
});

test('conformSectionsToPicture places each song section directly onto its picture cue, trims excess, fills shortage with beat-phase melody, and plans local regeneration for placeholder/seams', () => {
  const picture = {
    duration: 45,
    hitPoints: [8, 18, 23, 28, 34, 40],
    cues: [
      { start: 0, end: 8, emotion: '开场铺垫', energy: 40 },
      { start: 8, end: 18, emotion: '行进推进', energy: 72 },
      { start: 18, end: 23, emotion: '骤停蓄力', energy: 22 },
      { start: 23, end: 40, emotion: '史诗高潮', energy: 95 },
      { start: 40, end: 45, emotion: '收尾', energy: 35 },
    ],
  };

  // Drifted 45s track: 0-21s intro, 21-30s march, 30-38s breakdown, 38-42s climax (4s), 42-45s ending
  const driftedAudio = makeBufferWithEnvelope(45, t => {
    if (t < 21) return 0.14;
    if (t < 30) return 0.45;
    if (t < 38) return 0.08;
    if (t < 42) return 0.92;
    return 0.12;
  });

  const conformed = conformSectionsToPicture(driftedAudio, picture, {
    bpm: 130,
    style: '三国史诗战争',
    stylePrompt: 'Monumental Three Kingdoms war epic game trailer at 130 BPM',
  });

  // Output must cover the exact full 45s picture duration
  assert.equal(conformed.buffer.duration, 45);
  assert.equal(conformed.placements.length, 5);

  // Cue 0 (0-8s): trimmed excess from ~21s intro
  assert.equal(conformed.placements[0].action, 'trimmed-excess');
  assert.ok(conformed.placements[0].trimmedSeconds >= 11);

  // Cue 2 (18-23s breakdown): trimmed excess from ~8s breakdown
  assert.equal(conformed.placements[2].action, 'trimmed-excess');

  // Cue 3 (23-40s climax): real ~4s climax placed at 23s, remaining ~13s filled with beat-phase melody
  assert.equal(conformed.placements[3].action, 'placed-with-beat-phase-fill');
  assert.ok(conformed.placements[3].filledSeconds >= 11);

  // Alignment after direct section conform is immediately much higher than before
  assert.ok(conformed.alignmentAfterConform.overallAgreement > conformed.alignmentBefore.overallAgreement + 0.12);
  assert.equal(conformed.alignmentAfterConform.needsLocalAdjustment, false);
  // Dynamic agreement never closes placeholder or noncontinuous seam repairs.
  assert.equal(conformed.accepted, false);
  assert.equal(conformed.draftOnly, true);
  assert.equal(conformed.musicalContinuityVerified, false);

  // And placeholder/seam repairRanges + sunoInfillPlan are ready for local regeneration of the placeholder window
  assert.ok(conformed.repairRanges.some(r => r.kind === 'beat-phase-placeholder'));
  assert.ok(conformed.sunoInfillPlan);
  assert.ok(conformed.sunoInfillPlan.regionDurationSeconds >= 10 && conformed.sunoInfillPlan.regionDurationSeconds <= 60);
});


test('continuous source sections keep all PCM without per-cue fade dips or invented gain', () => {
  const source = makeBufferWithEnvelope(15, () => .4);
  const picture = { duration: 15, hitPoints: [], cues: [
    { start: 0, end: 5, energy: 50 }, { start: 5, end: 10, energy: 50 }, { start: 10, end: 15, energy: 50 },
  ] };
  const result = conformSectionsToPicture(source, picture, { bpm: 120, fadeSeconds: .08 });
  assert.ok(result.placements.every(p => p.action === 'direct'));
  assert.deepEqual(result.buffer.channels, source.channels);
  assert.ok(result.seams.every(seam => seam.sourceContinuous && !seam.needsRegeneration));
  assert.deepEqual(result.repairRanges, []);
  assert.equal(result.accepted, true);
  assert.equal(result.draftOnly, false);
  assert.equal(result.musicalContinuityVerified, false);
});

test('multiple noncontinuous equal-RMS source joins all remain pending instead of passing loudness checks', () => {
  const source = makeBufferWithEnvelope(36, () => .4);
  for (const channel of source.channels) channel.fill(.25);
  const picture = { duration: 20, hitPoints: [], cues: [
    { start: 0, end: 5, energy: 50 }, { start: 5, end: 10, energy: 50 },
    { start: 10, end: 15, energy: 50 }, { start: 15, end: 20, energy: 50 },
  ] };
  const result = conformSectionsToPicture(source, picture, { bpm: 120 });
  const jumps = result.seams.filter(seam => !seam.sourceContinuous);
  assert.ok(jumps.length >= 2);
  for (const seam of jumps) {
    assert.ok(seam.seamScore > .72, 'similar loudness remains diagnostic only');
    assert.equal(seam.needsRegeneration, true);
    assert.equal(seam.musicalContinuityVerified, false);
    assert.ok(result.repairRanges.some(range => range.kind === 'unnatural-seam'
      && range.startSeconds < seam.timeSeconds && range.endSeconds > seam.timeSeconds));
  }
  assert.equal(result.accepted, false);
  assert.equal(result.draftOnly, true);
  // An outgoing continuation handle contributes at a real jump; unwritten
  // destination zeros must never turn this into a one-sided fade-in.
  const seam = jumps[0], previous = result.placements.find(p => p.targetEndSeconds === seam.timeSeconds);
  const frame = Math.round(seam.timeSeconds * 8000);
  const outgoingFrame = Math.round(previous.sourceUsedEndSeconds * 8000);
  assert.equal(result.buffer.channels[0][frame], source.channels[0][outgoingFrame]);
});

test('even subsecond melodic or silent placeholders remain draft repairs', () => {
  const source = makeBufferWithEnvelope(9.7, () => .4);
  const picture = { duration: 10, hitPoints: [], cues: [
    { start: 0, end: 5, energy: 50 }, { start: 5, end: 10, energy: 50 },
  ] };
  for (const fillMode of ['beat-phase-melody', 'silent-gap']) {
    const result = conformSectionsToPicture(source, picture, { bpm: 120, fillMode });
    assert.ok(result.repairRanges.some(range => range.kind === 'beat-phase-placeholder' && range.durationSeconds < .8));
    assert.equal(result.accepted, false);
    assert.equal(result.draftOnly, true);
  }
});


test('a strong incoming attack is preserved rather than attenuated by a seam fade', () => {
  const source = makeBufferWithEnvelope(24, () => 1);
  for (const channel of source.channels) for (let n = 0; n < channel.length; n++) {
    const t = n / 8000;
    channel[n] = (t < 8 ? .12 : t < 16 ? .8 : .12) * (.4 + .6 * Math.sin(2 * Math.PI * 220 * t));
  }
  const picture = { duration: 15, hitPoints: [5], cues: [
    { start: 0, end: 5, energy: 20 }, { start: 5, end: 10, energy: 90 }, { start: 10, end: 15, energy: 20 },
  ] };
  const result = conformSectionsToPicture(source, picture, { bpm: 120 });
  const incoming = result.placements[1];
  assert.equal(incoming.sourceUsedStartSeconds, 8);
  assert.deepEqual(result.buffer.channels[0].subarray(5 * 8000, 5 * 8000 + 160),
    source.channels[0].subarray(8 * 8000, 8 * 8000 + 160));
  assert.deepEqual(result.buffer.channels[0].subarray(5 * 8000 - 160, 5 * 8000),
    source.channels[0].subarray(5 * 8000 - 160, 5 * 8000));
  assert.equal(result.seams[0].needsRegeneration, true);
});
