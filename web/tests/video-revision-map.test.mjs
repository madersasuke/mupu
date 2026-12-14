import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeVideoRevision, extractRevisionFrameFeature, matchVideoRevision } from '../lib/video-revision-map.ts';
import { reconformAudio } from '../lib/audio-reconform.ts';

// Deterministic textured pictures with different spatial composition, not mocked scores.
function pixels(seed, brightness = 0) {
  const width = 48, height = 32, data = new Uint8ClampedArray(width * height * 4);
  let state = seed >>> 0;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 12; x++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const level = 35 + (state >>> 24) * .7 + brightness;
    for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) {
      const i = ((y * 4 + dy) * width + x * 4 + dx) * 4;
      data.set([level, level * .85 + 20, level * .7 + 25, 255], i);
    }
  }
  return { width, height, data };
}
const feature = (id, brightness = 0) => extractRevisionFrameFeature(pixels(id, brightness));
function slowFeature(time, brightness = 0) {
  const width = 48, height = 32, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const level = 110 + 45 * Math.sin(x * .28 + time * .23) + 34 * Math.cos(y * .37 + time * .13) +
      25 * Math.sin(x * .13 + y * .21 + time * .32) + brightness;
    data.set([level, level * .8 + 20, level * .65 + 32, 255], (y * width + x) * 4);
  }
  return extractRevisionFrameFeature({ width, height, data });
}
const slowSequence = () => ({ duration: 12, cutPoints: [], frames: Array.from({ length: 24 }, (_, i) =>
  ({ time: i * .5 + .25, feature: slowFeature(i * .5 + .25) })) });
const sequence = (ids, step = 1, cutPoints = []) => ({ duration: ids.length * step, cutPoints,
  frames: ids.map((id, i) => ({ time: (i + .5) * step, feature: id === null ? null : feature(id) })) });
const info = (video, revisionFrames = video.frames) => ({ duration: video.duration, width: 1920, height: 1080,
  frames: video.frames.map(f => ({ time: f.time, dataUrl: 'data:image/jpeg;base64,AAAA', motion: 0, brightness: .4 })),
  cutPoints: video.cutPoints, revisionFrames });
function partitions(map) {
  for (const side of ['old', 'new']) {
    const ranges = [...map.matches.map(m => ({ start: m[side + 'Start'], end: m[side + 'End'] })), ...map[side + 'Unmatched']]
      .sort((a, b) => a.start - b.start);
    assert.equal(ranges[0].start, 0);
    assert.equal(ranges.at(-1).end, map[side + 'Duration']);
    for (let i = 0; i < ranges.length; i++) {
      assert.ok(ranges[i].end > ranges[i].start);
      if (i) assert.ok(Math.abs(ranges[i].start - ranges[i - 1].end) < 1e-9, 'no overlap or unexplained gap');
    }
  }
}

test('same sequence survives mild exposure change with explicit sampling uncertainty', () => {
  const old = sequence([11, 22, 33, 44]);
  const next = { ...old, frames: old.frames.map((f, i) => ({ ...f, feature: feature([11, 22, 33, 44][i], 7) })) };
  const map = matchVideoRevision(old, next);
  assert.equal(map.matches.length, 1);
  assert.equal(map.matches[0].kind, 'retained');
  assert.equal(map.matches[0].evidence.length, 4);
  assert.ok(map.matches[0].confidence > .97);
  assert.equal(map.matches[0].boundaryUncertaintySeconds, .5);
  assert.equal(map.samplingLimited, true);
  assert.deepEqual(map.newUnmatched, []);
  partitions(map);
});

test('insertion keeps the opening, moves the following frames and identifies only new material', () => {
  const map = matchVideoRevision(sequence([11, 22, 33, 44]), sequence([11, 22, 101, 102, 33, 44]));
  assert.deepEqual(map.matches.map(({ oldStart, oldEnd, newStart, newEnd, kind }) => [oldStart, oldEnd, newStart, newEnd, kind]),
    [[0, 2, 0, 2, 'retained'], [2, 4, 4, 6, 'moved']]);
  assert.deepEqual(map.newUnmatched, [{ start: 2, end: 4, kind: 'added', reason: 'no-visual-match' }]);
  assert.deepEqual(map.oldUnmatched, []); partitions(map);
});

test('deletion reports old-only material without stretching the remaining pictures', () => {
  const map = matchVideoRevision(sequence([11, 22, 101, 102, 33, 44]), sequence([11, 22, 33, 44]));
  assert.deepEqual(map.oldUnmatched, [{ start: 2, end: 4, kind: 'removed', reason: 'no-visual-match' }]);
  assert.deepEqual(map.matches.map(m => [m.oldStart, m.oldEnd, m.newStart, m.newEnd]), [[0, 2, 0, 2], [4, 6, 2, 4]]);
  partitions(map);
});

test('multi-shot reorder permits crossing matches and preserves each local interval', () => {
  const map = matchVideoRevision(sequence([11, 22, 33, 44, 55, 66], 1, [2, 4]), sequence([55, 66, 11, 22, 33, 44], 1, [2, 4]));
  assert.deepEqual(map.matches.map(m => [m.oldStart, m.oldEnd, m.newStart, m.newEnd]), [[4, 6, 0, 2], [0, 2, 2, 4], [2, 4, 4, 6]]);
  assert.ok(map.matches.every(m => m.kind === 'moved'));
  assert.deepEqual(map.oldUnmatched, []); assert.deepEqual(map.newUnmatched, []); partitions(map);
});

test('complete replacement with the same palette does not match merely on style or duration', () => {
  const map = matchVideoRevision(sequence([11, 22, 33, 44]), sequence([101, 202, 303, 404]));
  assert.deepEqual(map.matches, []);
  assert.deepEqual(map.oldUnmatched, [{ start: 0, end: 4, kind: 'removed', reason: 'no-visual-match' }]);
  assert.deepEqual(map.newUnmatched, [{ start: 0, end: 4, kind: 'added', reason: 'no-visual-match' }]); partitions(map);
});

test('near-black and flat title backgrounds are uncertain even when identical', () => {
  for (const level of [0, 2, 128, 255]) {
    const image = pixels(5); image.data.fill(level); for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
    const flat = extractRevisionFrameFeature(image);
    assert.equal(flat.informative, false);
    const video = sequence([1, 2]); video.frames.forEach(f => { f.feature = flat; });
    const map = matchVideoRevision(video, video);
    assert.deepEqual(map.matches, []);
    assert.ok([...map.oldUnmatched, ...map.newUnmatched].every(r => r.kind === 'uncertain' && r.reason === 'low-information'));
    partitions(map);
  }
  assert.equal(extractRevisionFrameFeature({ width: 1, height: 1, data: [200, 200, 200, 255] }).informative, false);
});

test('repeated identical informative frames remain ambiguous rather than assigned by time', () => {
  const map = matchVideoRevision(sequence([11, 11, 22, 22]), sequence([22, 22, 11, 11]));
  assert.deepEqual(map.matches, []);
  assert.ok([...map.oldUnmatched, ...map.newUnmatched].every(r => r.kind === 'uncertain' && r.reason === 'ambiguous'));
  partitions(map);
});

test('neighboring samples in a nonperiodic slow shot form one local candidate with honest time uncertainty', () => {
  const old = slowSequence(), map = matchVideoRevision(old, old);
  assert.equal(map.matches.length, 1);
  const match = map.matches[0];
  assert.equal(match.kind, 'retained'); assert.equal(match.evidence.length, old.frames.length);
  assert.ok(match.boundaryUncertaintySeconds > .25, 'include similar neighboring samples, not just half the sampling step');
  assert.ok(match.boundaryUncertaintySeconds < 3, 'unique slow progression still leaves a useful interior');
  assert.deepEqual(map.newUnmatched, []); partitions(map);
});

test('a slow shot can move after inserted pictures without forcing an overall time stretch', () => {
  const old = slowSequence(), next = { duration: 14, cutPoints: [2], frames: [
    ...sequence([101, 102, 103, 104], .5).frames,
    ...old.frames.map(frame => ({ ...frame, time: frame.time + 2 })),
  ] };
  const map = matchVideoRevision(old, next);
  assert.equal(map.matches.length, 1);
  assert.deepEqual([map.matches[0].oldStart, map.matches[0].oldEnd, map.matches[0].newStart, map.matches[0].newEnd], [0, 12, 2, 14]);
  assert.equal(map.matches[0].kind, 'moved');
  assert.deepEqual(map.newUnmatched, [{ start: 0, end: 2, kind: 'added', reason: 'no-visual-match' }]);
  partitions(map);
});

test('slow-shot mapping preserves real internal PCM, while a broad ambiguous time cluster cannot protect that interior', () => {
  const originalAudioBuffer = globalThis.AudioBuffer;
  globalThis.AudioBuffer = class {
    constructor({ length, numberOfChannels, sampleRate }) {
      Object.assign(this, { length, numberOfChannels, sampleRate, duration: length / sampleRate });
      this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    }
    getChannelData(channel) { return this.channels[channel]; }
  };
  try {
    const source = new AudioBuffer({ length: 12 * 8000, numberOfChannels: 2, sampleRate: 8000 });
    for (const channel of source.channels) channel.forEach((_, i) => { channel[i] = .15 * Math.sin(i * .173); });
    const shifted = old => ({ duration: 14, cutPoints: [2], frames: [
      ...sequence([101, 102, 103, 104], .5).frames, ...old.frames.map(frame => ({ ...frame, time: frame.time + 2 })),
    ] });
    const old = slowSequence(), map = matchVideoRevision(old, shifted(old));
    const result = reconformAudio({ source, revisionMap: map, bpm: 120 });
    const interiors = result.report.copySpans.filter(span => span.kind === 'matched');
    assert.ok(interiors.reduce((sum, span) => sum + span.endFrameExclusive - span.startFrame, 0) > 4 * 8000,
      'preserve more than four seconds of matching audio besides the fixed opening and ending');
    for (const span of interiors) for (let c = 0; c < 2; c++) {
      assert.deepEqual(result.draft.getChannelData(c).subarray(span.startFrame, span.endFrameExclusive),
        source.getChannelData(c).subarray(span.sourceStartFrame, span.sourceEndFrameExclusive));
    }
    const broad = { ...old, frames: old.frames.map(frame => ({ ...frame, feature: slowFeature(frame.time * .04) })) };
    const broadMap = matchVideoRevision(broad, shifted(broad));
    assert.ok(broadMap.matches.length > 0, 'a broad shot-level visual correspondence may exist');
    assert.ok(broadMap.matches.every(match => match.boundaryUncertaintySeconds >= 6));
    const uncertain = reconformAudio({ source, revisionMap: broadMap, bpm: 120 });
    assert.equal(uncertain.report.copySpans.filter(span => span.kind === 'matched').length, 0,
      'a shot match with uncertain internal timing is not a safe interior copy');
  } finally { globalThis.AudioBuffer = originalAudioBuffer; }
});

test('distant near-periodic copies still compete even when each copy has a slow local neighborhood', () => {
  const first = slowSequence();
  const old = { duration: 24, cutPoints: [12], frames: [...first.frames,
    ...first.frames.map(frame => ({ time: frame.time + 12, feature: slowFeature(frame.time, 1) })),
  ] };
  const map = matchVideoRevision(old, first);
  assert.deepEqual(map.matches, []);
  assert.ok(map.newUnmatched.every(range => range.reason === 'ambiguous'));
  partitions(map);
});

test('missing samples are not hidden by a long inferred interval or labelled as deletions', () => {
  const old = sequence([11, null, 33, 44]);
  const map = matchVideoRevision(old, sequence([11, 22, 33, 44]));
  assert.ok(map.oldUnmatched.some(r => r.start === 1 && r.end === 2 && r.reason === 'decode-failed'));
  assert.ok(map.newUnmatched.some(r => r.start === 1 && r.end === 2 && r.reason === 'comparison-incomplete' && r.kind === 'uncertain'));
  assert.ok(!map.matches.some(m => m.oldStart < 2 && m.oldEnd > 1)); partitions(map);
});

test('unobserved regions stay unobserved and never become high-confidence full-video stretching', () => {
  const old = sequence([11, 22, 33, 44]);
  old.duration = 20; old.frames[2].time = 18; old.frames[3].time = 19;
  const map = matchVideoRevision(old, sequence([11, 22, 33, 44]));
  assert.ok(map.oldUnmatched.some(r => r.reason === 'unsampled' && r.end - r.start > 10));
  assert.ok(map.matches.every(m => m.oldEnd - m.oldStart < 4)); partitions(map);
});

test('sparse legacy samples declare lower resolution and do not infer subframe edit precision', () => {
  const map = matchVideoRevision(sequence([11, 22, 33, 44], 3), sequence([11, 22, 33, 44], 3));
  assert.equal(map.resolution.oldSeconds, 3);
  assert.ok(map.matches.every(m => m.boundaryUncertaintySeconds >= 1.5));
  assert.ok(map.warnings.some(w => w.includes('稀疏'))); partitions(map);
});

test('dense descriptors take priority without decoding thumbnails; inputs stay unchanged', async () => {
  const old = info(sequence([11, 22, 33, 44], .5)), next = info(sequence([11, 22, 101, 33, 44], .5));
  const original = JSON.stringify([old, next]), progress = [];
  const map = await analyzeVideoRevision(old, next, { onProgress: value => progress.push(value) });
  assert.equal(map.resolution.newSeconds, .5);
  assert.ok(map.matches.length >= 2);
  assert.equal(progress[0], 0); assert.equal(progress.at(-1), 1);
  assert.ok(progress.every((p, i) => i === 0 || p >= progress[i - 1]));
  assert.equal(JSON.stringify([old, next]), original); partitions(map);
});

test('legacy decode failure stays explicitly uncertain and an abort is never swallowed', async () => {
  const video = info(sequence([11, 22]), undefined); delete video.revisionFrames;
  const map = await analyzeVideoRevision(video, video);
  assert.deepEqual(map.matches, []);
  assert.ok(map.oldUnmatched.every(r => r.reason === 'decode-failed'));
  assert.ok(map.warnings.some(w => w.includes('旧版关键帧')));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(analyzeVideoRevision(video, video, { signal: controller.signal }), { name: 'AbortError' });
});

test('legacy local thumbnail decode produces features, removes known padding, and releases canvases', async () => {
  const originalDocument = globalThis.document, originalImage = globalThis.Image;
  const pictures = [pixels(11), pixels(22)], canvases = [], crops = [];
  let imageIndex = 0;
  globalThis.Image = class {
    naturalWidth = 640; naturalHeight = 960;
    set src(value) { if (value) { this.fixture = pictures[imageIndex++ % 2]; queueMicrotask(() => this.onload?.()); } }
  };
  globalThis.document = { createElement(name) {
    assert.equal(name, 'canvas');
    let picture;
    const canvas = { width: 0, height: 0, getContext() { return {
      drawImage(image, ...args) { picture = image.fixture; crops.push(args); },
      getImageData() { return picture; },
    }; } };
    canvases.push(canvas); return canvas;
  } };
  try {
    const video = info(sequence([11, 22])); delete video.revisionFrames;
    video.width = 1080; video.height = 1920;
    const result = await analyzeVideoRevision(video, video);
    assert.equal(result.matches.length, 1); assert.equal(result.matches[0].evidence.length, 2);
    assert.ok(crops.every(args => args[0] === 50 && args[1] === 0 && args[2] === 540 && args[3] === 960));
    assert.ok(canvases.every(c => c.width === 1 && c.height === 1));
    assert.ok(result.warnings.some(w => w.includes('旧版关键帧')));
  } finally { globalThis.document = originalDocument; globalThis.Image = originalImage; }
});

test('malformed pixels, duration and stored descriptors fail safely', () => {
  assert.throws(() => extractRevisionFrameFeature({ width: 2, height: 2, data: [] }), /尺寸/);
  assert.throws(() => matchVideoRevision(sequence([]), sequence([1])), /时长/);
  const invalid = sequence([11]); invalid.frames[0].feature.luma = [NaN];
  const map = matchVideoRevision(invalid, sequence([11]));
  assert.deepEqual(map.matches, []); assert.equal(map.oldUnmatched[0].reason, 'decode-failed');
});
