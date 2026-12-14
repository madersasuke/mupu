import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { prepareYueCoverDraft } from './yue-cover-draft.ts';
import { buildYueScore } from './yue-score.ts';

const project = { duration: 4, bpm: 96, style: 'guofeng', intensity: 65, fadeIn: .6, fadeOut: 1,
  cues: [{ id: 'quiet', start: 0, end: 2, label: 'quiet', emotion: 'quiet', energy: 20, description: '' },
    { id: 'climax', start: 2, end: 4, label: 'climax', emotion: 'urgent', energy: 85, description: '' }],
  hitPoints: [1.25, 2.75], motionGuide: { version: 1, sourceSha256: 'a'.repeat(64), videoDuration: 4,
    intervalSeconds: .25, points: Array.from({ length: 16 }, (_, i) => ({ time: i / 4, energy: i < 8 ? .2 : .85 })) } };
function pcm(options) {
  const sampleRate = 44100, length = Math.ceil(options.duration * sampleRate);
  const data = Float32Array.from({ length }, (_, i) => .1 * Math.sin(i / sampleRate * 440 * Math.PI * 2));
  return { sampleRate, numberOfChannels: 2, length, duration: length / sampleRate, getChannelData: () => data };
}

test('company cover passes complex mode and semantic arc to both real score builder and audio renderer', async () => {
  const complex = { ...project, scoringMode: 'narrative', cues: project.cues.map((c, i) => ({ ...c, narrative: { mood: i ? 'suspenseful' : 'joyful', tension: i ? 85 : 20, transition: i ? 'sudden' : 'gradual' } })) };
  let received;
  const result = await prepareYueCoverDraft(complex, 42, undefined, async options => { received = options; return pcm(options); });
  assert.equal(received.scoringMode, 'narrative');
  assert.deepEqual(received.cues, complex.cues);
  assert.equal(result.score.abc, buildYueScore(received).abc);
  assert.notEqual(result.score.abc, buildYueScore({ ...received, scoringMode: 'standard' }).abc);
});

test('uploaded WAV and source ABC receive the same initial picture rhythm and chosen seed', async () => {
  let received;
  const result = await prepareYueCoverDraft(project, 31415, undefined, async options => { received = options; return pcm(options); });
  assert.equal(received.seed, 31415);
  assert.deepEqual(received.motionGuide, project.motionGuide);
  assert.deepEqual(received.cues, project.cues);
  assert.deepEqual(received.hitPoints, project.hitPoints);
  assert.equal(result.score.abc, buildYueScore(received).abc);
  const wav = Buffer.from(await result.blob.arrayBuffer());
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 44100);
  assert.equal(wav.readUInt32LE(40) / 4 / 44100, project.duration);
  assert.equal(result.draftSha256, createHash('sha256').update(wav).digest('hex'));
});

test('missing picture dynamics or an incorrectly rendered duration prevents any draft upload', async () => {
  let renders = 0;
  await assert.rejects(prepareYueCoverDraft({ ...project, motionGuide: undefined }, 42, undefined,
    async options => { renders++; return pcm(options); }), /声音源码动态/);
  assert.equal(renders, 0);
  await assert.rejects(prepareYueCoverDraft(project, 42, undefined,
    async options => pcm({ ...options, duration: options.duration - .5 })), /时长或采样格式/);
});

test('style changes preserve the initial timeline passed to the draft renderer', async () => {
  const seen = [];
  for (const style of ['guofeng', 'epic']) {
    await prepareYueCoverDraft({ ...project, style }, 42, undefined, async options => { seen.push(options); return pcm(options); });
  }
  for (const field of ['seed', 'motionGuide', 'cues', 'hitPoints', 'duration']) assert.deepEqual(seen[0][field], seen[1][field], field);
  assert.notEqual(seen[0].style, seen[1].style);
});
