'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildMinimaxMusicGraph } = require('./minimax-music-graph.cjs');
const input = { id: '52d562b9-b547-4627-81dc-c22e427cd923', videoDuration: 60.836009,
  seed: 691911002, prompt: 'Chinese historical instrumental. Timeline: 0-21s build; 21-37s climax; 37-60.84s release.',
  plan: { bpm: 100, musicProfile: { instruments: ['guqin', 'erhu', 'pipa', 'war drums'], avoid: ['EDM'] } } };

test('complete long Chinese musical directions reach the native caption without a software character cap',()=>{
  const prompt=`${'保持同一器乐主题，在和声、配器与节奏中保留完整音乐要求。'.repeat(1200)}最终收尾要求`;
  assert.ok(prompt.length>20000);
  const graph=buildMinimaxMusicGraph({input:{...input,prompt,plan:{bpm:100}}}).workflow;
  assert.ok(graph['4'].inputs.caption.includes(prompt));
});

test('MiniMax leaves room for the real 64.84-second ending instead of truncating at 62.8 seconds', () => {
  const { workflow: graph, metadata } = buildMinimaxMusicGraph({ input });
  assert.equal(graph['4'].class_type, 'MupuMiniMaxMusic3PictureEncode');
  assert.equal(graph['4'].inputs.min_duration, .04);
  assert.equal(graph['4'].inputs.max_duration, 73);
  // The actual failed project reached its natural EOS at AR frame 1621.
  // A duration cap is not an instruction to perform a musical cadence.
  assert.ok(graph['4'].inputs.max_duration * 25 > 1621);
  assert.equal(metadata.timingControl, 'native-eos-with-bounded-headroom');
  assert.equal(metadata.completeSongFitRatioLimit, .2);
  assert.equal(graph['4'].inputs.job_id, input.id);
  assert.deepEqual(graph['6'].inputs.seconds, ['4', 1]);
  assert.equal(metadata.nativeEndStatusAvailable, true);
  assert.equal(metadata.pictureTimingGuaranteed, false);
  assert.equal(metadata.audioReferenceConsumed, false);
  assert.equal(metadata.melodyPreserved, false);
  assert.equal(metadata.musicalEndingVerified, false);
});

test('duration window remains positive and within support at both boundaries', () => {
  for (const duration of [1, 1.01, 60.84, 179.99, 180]) {
    const { workflow } = buildMinimaxMusicGraph({ input: { ...input, videoDuration: duration } });
    const node = workflow['4'].inputs;
    assert.ok(node.min_duration > 0 && node.min_duration < node.max_duration);
    assert.ok(node.max_duration <= 300);
    assert.ok(Math.abs(node.min_duration * 25 - Math.round(node.min_duration * 25)) < 1e-8);
    assert.ok(Math.abs(node.max_duration * 25 - Math.round(node.max_duration * 25)) < 1e-8);
  }
});

test('instrumental tags stay separate from actual picture style and timed arrangement', () => {
  const { workflow } = buildMinimaxMusicGraph({ input });
  assert.match(workflow['4'].inputs.caption, /21-37s climax/);
  assert.match(workflow['4'].inputs.caption, /guqin, erhu, pipa, war drums/);
  assert.match(workflow['4'].inputs.caption, /No singing, speech, humming, chanting, choir or vocal samples/);
  assert.match(workflow['4'].inputs.caption, /Exclude: EDM/);
  assert.match(workflow['4'].inputs.lyrics, /^(?:\[(?:Intro|Instrumental|Outro)\]\s*)+$/);
  assert.equal(Object.values(workflow).some(node => node.class_type === 'LoadAudio'), false);
});

test('Chinese picture analysis becomes English performance instructions and aligned section tags', () => {
  const value = structuredClone(input);
  value.plan.cues = [
    { start: 0, end: 20, energy: 30, description: '本段编配：稀疏暗色持续织体；弓弦长线主题；悬停律动，不追加鼓点；持续长乐句。主奏在声音参考中使用合成控制音，并非真实乐器录音。画面证据：第1帧为骑兵。不确定：人物身份未知。', narrative: { mood: 'suspenseful', arrangement: {lead:'bowed', groove:'suspended', articulation:'sustained'} } },
    { start: 20, end: 55, energy: 90, description: '本段编配：短音推进，切分与短滚奏。画面证据：交锋。', narrative: { mood:'ominous', arrangement: {lead:'ensemble', groove:'driving', articulation:'short'} } },
    { start: 55, end: 60.836009, energy: 30, description: '本段编配：回归主音终止；持续长乐句。画面证据：题字收束。', narrative: {mood:'resolved', arrangement:{lead:'bowed',groove:'suspended',articulation:'sustained'}} },
  ];
  value.plan.endingRetry = true;
  const node = buildMinimaxMusicGraph({input:value}).workflow['4'].inputs;
  assert.doesNotMatch(node.caption, /[\u3400-\u9fff]|synthetic control|picture evidence/i);
  assert.match(node.caption, /suspended|sustained/);
  assert.match(node.caption, /syncopated|short rolls/i);
  assert.match(node.caption, /resolve by 59\.336 seconds/);
  assert.equal(node.lyrics, '[Intro]\n\n[Instrumental]\n\n[Outro]');
  for (const section of node.lyrics.split(/\s*\n\s*/).filter(Boolean)) assert.ok(node.caption.includes(section));
});
