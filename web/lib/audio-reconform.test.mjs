import assert from 'node:assert/strict';
import test from 'node:test';
import { reconformAudio, finalizeReconform } from './audio-reconform.ts';

class TestAudioBuffer {
  constructor({ length, numberOfChannels, sampleRate }) {
    Object.assign(this, { length, numberOfChannels, sampleRate, duration: length / sampleRate });
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(channel) { return this.channels[channel]; }
}
globalThis.AudioBuffer = TestAudioBuffer;
const RATE = 8_000;
function music(seconds, { rate = RATE, channels = 2, frequency = 220 } = {}) {
  const buffer = new TestAudioBuffer({ length: Math.round(seconds * rate), sampleRate: rate, numberOfChannels: channels });
  for (let channel = 0; channel < channels; channel++) for (let frame = 0; frame < buffer.length; frame++) {
    buffer.channels[channel][frame] = Math.sin(frame / rate * Math.PI * 2 * frequency + channel * 0.2) * (0.1 + frame / buffer.length * 0.1);
  }
  return buffer;
}
function matched(oldStart, oldEnd, newStart, newEnd, options = {}) {
  return { oldStart, oldEnd, newStart, newEnd, confidence: 0.99,
    boundaryUncertaintySeconds: 0.1, kind: oldStart === newStart ? 'retained' : 'moved', evidence: [], ...options };
}
function revision(oldDuration, newDuration, matches = [], newUnmatched = []) {
  return { version: 1, oldDuration, newDuration, matches, oldUnmatched: [], newUnmatched,
    samplingLimited: true, resolution: { oldSeconds: 0.5, newSeconds: 0.5 }, warnings: [] };
}
function snapshot(buffer) { return buffer.channels.map(channel => new Uint8Array(channel.buffer).slice()); }
function assertCopies(buffer, source, spans) {
  for (const span of spans) for (let channel = 0; channel < source.numberOfChannels; channel++) {
    assert.deepEqual(buffer.channels[channel].subarray(span.startFrame, span.endFrameExclusive),
      source.channels[channel].subarray(span.sourceStartFrame, span.sourceEndFrameExclusive));
  }
}
function assertOutsideRepairs(actual, before, ranges) {
  for (let frame = 0; frame < before.length; frame++) {
    if (ranges.some(range => frame >= range.startFrame && frame < range.endFrameExclusive)) continue;
    for (let channel = 0; channel < before.numberOfChannels; channel++) {
      assert.equal(Object.is(actual.channels[channel][frame], before.channels[channel][frame]), true,
        `unselected channel ${channel}, frame ${frame} changed`);
    }
  }
}

test('identical matched timeline preserves every PCM sample and provides a complete buffer without generation', () => {
  const source = music(8);
  source.channels[0][0] = -0;
  const before = snapshot(source);
  const result = reconformAudio({ source, revisionMap: revision(8, 8, [matched(0, 8, 0, 8, { boundaryUncertaintySeconds: 0.5 })]), bpm: 120 });
  assert.equal(result.buffer, result.draft);
  assert.equal(result.report.complete, true);
  assert.equal(result.report.draftOnly, false);
  assert.deepEqual(result.repairRanges, []);
  assert.deepEqual(snapshot(result.draft), before);
  assert.deepEqual(snapshot(source), before);
  assert.equal(result.report.preservedFrames, source.length);
  assert.equal(result.report.protectedHead.startFrame, 0);
  assert.equal(result.report.protectedTail.endFrameExclusive, source.length);
});

test('moved shots copy reliable interiors but mark jump seams and uncertain sampled boundaries for repair', () => {
  const source = music(8), before = snapshot(source);
  const map = revision(8, 8, [matched(2, 4, 0, 2), matched(0, 2, 2, 4), matched(4, 8, 4, 8)]);
  const result = reconformAudio({ source, revisionMap: map, bpm: 120 });
  assert.equal(result.buffer, null);
  assert.equal(result.report.complete, false);
  assert.equal(result.report.draftOnly, true);
  assert.ok(result.repairRanges.some(range => range.reasons.includes('source-jump')));
  assert.ok(result.repairRanges.some(range => range.reasons.includes('uncertain')));
  assert.ok(result.report.copySpans.some(span => span.kind === 'matched' && span.sourceStartFrame !== span.startFrame));
  assertCopies(result.draft, source, result.report.copySpans);
  assert.deepEqual(snapshot(source), before);
  assert.ok(result.report.warnings.some(value => value.includes('音乐锚点')));
  assert.equal(result.report.preservedFrames + result.repairRanges.reduce((sum, range) => sum + range.endFrameExclusive - range.startFrame, 0), result.draft.length);
});

test('a new inserted interval remains a reference-only mask rather than a fake completed loop', () => {
  const source = music(8);
  const map = revision(8, 10, [matched(0, 4, 0, 4), matched(4, 8, 6, 10)],
    [{ start: 4, end: 6, kind: 'added', reason: 'no-visual-match' }]);
  const result = reconformAudio({ source, revisionMap: map, bpm: 120 });
  assert.equal(result.draft.length, 10 * RATE);
  assert.equal(result.draft.sampleRate, source.sampleRate);
  assert.equal(result.draft.numberOfChannels, source.numberOfChannels);
  assert.equal(result.buffer, null);
  assert.ok(result.repairRanges.some(range => range.startFrame <= 4 * RATE && range.endFrameExclusive >= 6 * RATE && range.reasons.includes('added')));
  assert.ok(result.report.referenceSpans.some(span => span.kind === 'structural-reference' && span.referenceOnly));
  assert.ok(result.report.referenceSpans.every(span => span.sourceEndFrameExclusive - span.sourceStartFrame === span.endFrameExclusive - span.startFrame));
  assertCopies(result.draft, source, result.report.copySpans);
});

test('with no visual correspondence the original theme remains model context and anchors, never a ready BGM', () => {
  const source = music(8);
  const result = reconformAudio({ source, revisionMap: revision(8, 20, [], [{ start: 0, end: 20, kind: 'uncertain', reason: 'ambiguous' }]), bpm: 120 });
  assert.equal(result.buffer, null);
  assert.equal(result.report.complete, false);
  assert.ok(result.report.protectedHead);
  assert.ok(result.report.protectedTail);
  assertCopies(result.draft, source, [result.report.protectedHead, result.report.protectedTail]);
  const structural = result.report.referenceSpans.filter(span => span.kind === 'structural-reference');
  assert.equal(structural.length, 1, 'one source excerpt is copied once, never tiled to fill a long gap');
  assert.equal(structural[0].sourceEndFrameExclusive - structural[0].sourceStartFrame, source.length);
  assert.ok(result.draft.channels[0].some(sample => Math.abs(sample) > 0.05));
  assert.ok(result.report.silentInputFrames > 0);
  assert.ok(result.report.limitations.some(value => value.includes('不是完成配乐')));
  for (const anchor of [result.report.protectedHead, result.report.protectedTail]) {
    assert.equal(result.repairRanges.some(range => range.startFrame < anchor.endFrameExclusive && range.endFrameExclusive > anchor.startFrame), false);
  }
});

test('an unequal-length match is repaired instead of stretching or normalizing the original song', () => {
  const source = music(8);
  const result = reconformAudio({ source, revisionMap: revision(8, 10, [matched(0, 8, 0, 10)]), bpm: 120 });
  assert.equal(result.report.method, 'copy-and-mask');
  assert.equal(result.buffer, null);
  assert.ok(result.repairRanges.some(range => range.reasons.includes('duration-mismatch')));
  assert.ok(result.report.copySpans.every(span => span.kind !== 'matched'));
  assertCopies(result.draft, source, result.report.copySpans);
});

test('final inpaint uses only repair samples and keeps protected original ending and every other sample exact', () => {
  const source = music(8), before = snapshot(source);
  const prepared = reconformAudio({ source, revisionMap: revision(8, 10, [matched(0, 4, 0, 4), matched(4, 8, 6, 10)]), bpm: 120 });
  const draftBefore = snapshot(prepared.draft), candidate = music(10, { frequency: 440 }), candidateBefore = snapshot(candidate);
  const finished = finalizeReconform(prepared.draft, candidate, prepared.report);
  assert.equal(finished.buffer.length, 10 * RATE);
  assert.equal(finished.report.complete, true);
  assert.equal(finished.report.outsideRepairPreserved, true);
  assert.equal(finished.report.requiresAudition, true);
  assertOutsideRepairs(finished.buffer, prepared.draft, prepared.repairRanges);
  assertCopies(finished.buffer, source, prepared.report.copySpans);
  const ending = prepared.report.protectedTail;
  assert.deepEqual(finished.buffer.channels[0].subarray(ending.startFrame), source.channels[0].subarray(ending.sourceStartFrame));
  const range = prepared.repairRanges.find(range => range.startFrame < 5 * RATE && range.endFrameExclusive > 5 * RATE);
  assert.ok(range);
  assert.equal(finished.buffer.channels[0][5 * RATE + 17], candidate.channels[0][5 * RATE + 17]);
  assert.equal(finished.buffer.channels[0][range.startFrame], prepared.draft.channels[0][range.startFrame]);
  assert.equal(finished.buffer.channels[0][range.endFrameExclusive - 1], prepared.draft.channels[0][range.endFrameExclusive - 1]);
  assert.deepEqual(snapshot(source), before);
  assert.deepEqual(snapshot(prepared.draft), draftBefore);
  assert.deepEqual(snapshot(candidate), candidateBefore);
});

test('finalization resamples only the complete candidate and accepts at most the last 50ms generation cell', () => {
  const source = music(4, { rate: 44_100, channels: 1 });
  const prepared = reconformAudio({ source, revisionMap: revision(4, 5), bpm: 120 });
  const candidate = music(5.04, { rate: 48_000, channels: 2, frequency: 440 });
  const finished = finalizeReconform(prepared.draft, candidate, prepared.report);
  assert.equal(finished.buffer.sampleRate, 44_100);
  assert.equal(finished.buffer.length, Math.round(5 * 44_100));
  assert.equal(finished.buffer.numberOfChannels, 1);
  assert.equal(finished.report.candidateChannelMapping, 'mixed-to-mono');
  assertOutsideRepairs(finished.buffer, prepared.draft, prepared.repairRanges);
  assert.throws(() => finalizeReconform(prepared.draft, music(5.06, { rate: 48_000 }), prepared.report), /末格容差/);
  assert.throws(() => finalizeReconform(prepared.draft, music(4.98, { rate: 48_000 }), prepared.report), /截尾音轨/);
});

test('rejects silence, a zero-filled missing tail, invalid samples and a report from another timeline', () => {
  const source = music(8);
  const prepared = reconformAudio({ source, revisionMap: revision(8, 10), bpm: 120 });
  const silent = music(10); for (const channel of silent.channels) channel.fill(0);
  assert.throws(() => finalizeReconform(prepared.draft, silent, prepared.report), /有效音乐/);
  const missing = music(10);
  const range = prepared.repairRanges[0];
  for (const channel of missing.channels) channel.fill(0, range.endFrameExclusive - RATE, range.endFrameExclusive);
  assert.throws(() => finalizeReconform(prepared.draft, missing, prepared.report), /静音或截尾/);
  const invalid = music(10); invalid.channels[0][0] = NaN;
  assert.throws(() => finalizeReconform(prepared.draft, invalid, prepared.report), /无效采样/);
  assert.throws(() => finalizeReconform(prepared.draft, music(10), { ...prepared.report, targetFrames: 1 }), /报告与.*不一致/);
  assert.throws(() => finalizeReconform(prepared.draft, music(10), { ...prepared.report, repairRanges: [] }), /空洞|覆盖|契约/);
});

test('persisted report validation rejects damaged copy, mask, source and protected frame contracts', () => {
  const source = music(8);
  const prepared = reconformAudio({ source, revisionMap: revision(8, 10, [matched(0, 4, 0, 4), matched(4, 8, 6, 10)]), bpm: 120 });
  const candidate = music(10, { frequency: 440 });
  const saved = JSON.parse(JSON.stringify(prepared.report));
  const restored = finalizeReconform(prepared.draft, candidate, saved);
  assertOutsideRepairs(restored.buffer, prepared.draft, saved.repairRanges);
  const damage = [
    value => { value.copySpans[0].sourceStartFrame = -1; },
    value => { value.copySpans[0].sourceEndFrameExclusive++; },
    value => { value.copySpans[0].endSeconds += 1; },
    value => { value.repairRanges[0].startFrame--; },
    value => { value.repairRanges[0].mustGenerate = false; },
    value => { value.repairRanges[0].reasons = ['unknown-action']; },
    value => { value.referenceSpans[0].referenceOnly = false; },
    value => { value.referenceSpans[0].sourceEndFrameExclusive = value.sourceFrames + 1; },
    value => { value.protectedHead.sourceStartFrame++; },
    value => { value.complete = true; value.draftOnly = false; },
    value => { value.preservedFrames++; },
    value => { value.silentInputFrames++; },
    value => { value.sourceDurationSeconds = 999; },
    value => { value.samplingResolution.oldSeconds = Infinity; },
  ];
  for (const corrupt of damage) {
    const report = structuredClone(saved);
    corrupt(report);
    assert.throws(() => finalizeReconform(prepared.draft, candidate, report), /报告|范围|契约/);
  }
  saved.extraPrivateField = 'must not be persisted into a result';
  saved.copySpans[0].extraPrivateField = 'must not propagate';
  saved.repairRanges[0].extraPrivateField = 'must not propagate';
  saved.referenceSpans[0].extraPrivateField = 'must not propagate';
  const safe = finalizeReconform(prepared.draft, candidate, saved);
  assert.equal('extraPrivateField' in safe.report, false);
  assert.equal('extraPrivateField' in safe.report.copySpans[0], false);
  assert.equal('extraPrivateField' in safe.report.repairRanges[0], false);
  assert.equal('extraPrivateField' in safe.report.referenceSpans[0], false);
});

test('rejects conflicting mappings and invalid input before changing the original buffer', () => {
  const source = music(8), before = snapshot(source);
  for (const map of [revision(8, 8, [matched(0, 4, 0, 4), matched(4, 8, 3, 7)]),
    revision(8, 8, [matched(0, 4, 0, 4, { confidence: NaN })]), revision(8, Infinity)]) {
    assert.throws(() => reconformAudio({ source, revisionMap: map, bpm: 120 }), /对应|区间/);
  }
  assert.throws(() => reconformAudio({ source, revisionMap: revision(8, 8), bpm: 0 }), /BPM/);
  assert.throws(() => reconformAudio({ source, revisionMap: revision(8, 8), bpm: 120, protectHeadSeconds: -1 }), /首尾保护/);
  assert.deepEqual(snapshot(source), before);
});

test('only an explicitly tagged uploaded BGM permits a longer source; ordinary videos and final candidates retain their limits', () => {
  const source = music(200, { channels: 1 });
  const map = { ...revision(200, 8), sourceKind: 'uploaded-bgm' };
  const prepared = reconformAudio({ source, revisionMap: map, bpm: 120 });
  assert.equal(prepared.report.sourceKind, 'uploaded-bgm');
  assert.equal(prepared.report.protectedTail.sourceEndFrameExclusive, source.length);
  const completed = finalizeReconform(prepared.draft, music(8, { channels: 1 }), JSON.parse(JSON.stringify(prepared.report)));
  assert.equal(completed.report.sourceKind, 'uploaded-bgm'); assert.equal(completed.buffer.length, 8 * RATE);
  assert.doesNotThrow(() => reconformAudio({ source, revisionMap: revision(200, 8), bpm: 120 }));
  assert.throws(() => reconformAudio({ source, revisionMap: { ...map, sourceKind: 'other' }, bpm: 120 }), /PCM|对应/);
  assert.throws(() => reconformAudio({ source, revisionMap: { ...map, newDuration: Infinity }, bpm: 120 }), /对应/);
  assert.throws(() => reconformAudio({ source, revisionMap: { ...map, oldDuration: 601 }, bpm: 120 }), /对应/);
  assert.throws(() => finalizeReconform(prepared.draft, music(183, { channels: 1 }), prepared.report), /PCM/);
  assert.throws(() => finalizeReconform(prepared.draft, music(8, { channels: 1 }), { ...prepared.report, sourceKind: 'other' }), /报告|契约/);
});
