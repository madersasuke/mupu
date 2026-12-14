import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectContactSheetFrames, buildVisionContactSheet } from '../lib/contact-sheet.ts';

function video(frameCount = 24) {
  return {
    duration: 24,
    width: 1920,
    height: 1080,
    cutPoints: [6, 12, 18],
    frames: Array.from({ length: frameCount }, (_, index) => ({
      time: index * 24 / frameCount,
      dataUrl: 'data:image/jpeg;base64,/9j/',
      brightness: 0.3,
      motion: 0.02,
    })),
  };
}

test('nine selected frames advance through opening, middle and ending', () => {
  const selected = selectContactSheetFrames(video());
  assert.equal(selected.length, 9);
  assert.ok(selected.every((frame, index) => index === 0 || frame.time > selected[index - 1].time));
  assert.deepEqual(selected.map(frame => Math.floor(frame.time / 8)), [0, 0, 0, 1, 1, 1, 2, 2, 2]);
});

test('missing or malformed keyframes fail clearly', () => {
  assert.throws(() => selectContactSheetFrames(video(8)), /不足 9 张/);
  const input = video();
  input.frames[0].dataUrl = 'data:image/png;base64,AAAA';
  assert.equal(selectContactSheetFrames(input).length, 9);
  input.frames.length = 9;
  assert.throws(() => selectContactSheetFrames(input), /不足 9 张/);
});

test('narrative selection keeps every actual chronological frame, including nonuniform cut evidence', () => {
  const input = video(32);
  input.frames[11].time += .125;
  const selected = selectContactSheetFrames(input, 'narrative');
  assert.deepEqual(selected, input.frames);
  assert.equal(selected.length, 32);
  assert.equal(selectContactSheetFrames(video(4), 'narrative').length, 4, 'short clips need not supply 24 frames');
  assert.throws(() => selectContactSheetFrames(video(3), 'narrative'), /不足 4 张/);
  const repeated = video(4);
  repeated.frames[1].time = repeated.frames[0].time;
  assert.throws(() => selectContactSheetFrames(repeated, 'narrative'), /不足 4 张/, 'duplicate decoder frames are not new evidence');
  const large = selectContactSheetFrames(video(80), 'narrative');
  assert.equal(large.length, 32);
  assert.equal(large[0].time, 0);
  assert.equal(large.at(-1).time, 79 * 24 / 80);
});

test('narrative sheet uses four rows and eight columns without rendering empty cells as evidence', async t => {
  const saved = { document: globalThis.document, Image: globalThis.Image };
  t.after(() => { for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
  } });
  const labels = [], draws = [];
  const context = { fillRect() {}, fillText(...args) { labels.push(args); }, drawImage(...args) { draws.push(args); } };
  const canvas = { getContext: () => context, toBlob(callback, mime) { callback(new Blob(['synthetic'], { type: mime })); } };
  globalThis.document = { createElement: () => canvas };
  globalThis.Image = class { naturalWidth = 640; naturalHeight = 360; set src(value) { queueMicrotask(() => this.onload()); } };
  const input = video(24);
  const result = await buildVisionContactSheet(input, 'narrative');
  assert.deepEqual([canvas.width, canvas.height], [1600, 900]);
  assert.equal(labels.length, 24);
  assert.equal(draws.length, 24);
  assert.deepEqual(result.frameTimes, input.frames.map(frame => frame.time));
  assert.match(labels[8][0], /^9 · 00:08\.00$/);
  assert.equal(labels[8][1], 8);
  assert.equal(labels[8][2], 443, 'ninth actual frame starts row two');
  assert.equal(result.jpeg.type, 'image/jpeg');
});
