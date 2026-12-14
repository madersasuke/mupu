import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scoreInputSnapshot, scoreSnapshotSha256, scoreStillMatches } from './score-input.ts';

const project = {
  id: 'project-1', videoSha256: 'a'.repeat(64), duration: 24,
  style: 'epic', bpm: 96, intensity: 65, fadeIn: 0.6, fadeOut: 2,
  brief: 'build to a decisive ending', sourceSummary: 'three motion accents',
  cues: [{ id: 'A01', start: 0, end: 24, label: 'main', emotion: 'hopeful', energy: 65, description: 'strings rise' }],
  hitPoints: [6, 12, 18], musicVolume: 75,
};

test('narrative mood, tension and transition invalidate drafts while standard preserves the legacy snapshot', () => {
  assert.equal(scoreInputSnapshot({ ...project, scoringMode: 'standard' }), scoreInputSnapshot(project));
  const complex = { ...project, scoringMode: 'narrative', cues: project.cues.map(c => ({ ...c, narrative: { mood: 'joyful', tension: 20, transition: 'gradual' } })) };
  const original = scoreInputSnapshot(complex);
  assert.notEqual(original, scoreInputSnapshot(project));
  for (const change of [{ mood: 'suspenseful' }, { tension: 80 }, { transition: 'sudden' }]) {
    assert.notEqual(original, scoreInputSnapshot({ ...complex, cues: complex.cues.map(c => ({ ...c, narrative: { ...c.narrative, ...change } })) }));
  }
  assert.equal(original, scoreInputSnapshot({ ...complex, narrativeAnalysis: { confidence: .5, uncertainty: ['抽帧有限'] } }));
  const arrangement = { style: 'martial', lead: 'plucked', groove: 'half-time', articulation: 'short' };
  const arranged = { ...complex, cues: complex.cues.map(c => ({ ...c, narrative: { ...c.narrative, arrangement } })) };
  const arrangedSnapshot = scoreInputSnapshot(arranged);
  assert.notEqual(original, arrangedSnapshot);
  for (const patch of [{ style: 'lyrical' }, { lead: 'bowed' }, { groove: 'suspended' }, { articulation: 'sustained' }]) {
    assert.notEqual(arrangedSnapshot, scoreInputSnapshot({ ...arranged, cues: arranged.cues.map(c => ({ ...c, narrative: { ...c.narrative, arrangement: { ...arrangement, ...patch } } })) }));
  }
});

test('draft score snapshot changes for every score and video input but ignores playback volume', () => {
  const baseline = scoreInputSnapshot(project);
  const changes = {
    videoSha256: 'b'.repeat(64), duration: 25, style: 'ambient', styleNote: 'warmer piano', bpm: 97,
    intensity: 66, fadeIn: 0.7, fadeOut: 2.1, brief: 'different arc',
    sourceSummary: 'different motion', musicDirection: 'chinese-wuxia', motionGuide: {version:1,sourceSha256:'d'.repeat(64),videoDuration:24,intervalSeconds:.25,points:[{time:0,energy:.8}]}, musicReference: {sha256:'c'.repeat(64),prompt:'measured warm texture'}, cues: [{ ...project.cues[0], energy: 80 }],
    musicProfile: { directionId:'chinese-historical',baseStyle:'guofeng',stylePrompt:'Chinese historical score',instruments:['guqin'],mood:['solemn'],avoid:['EDM'] },
    hitPoints: [6, 12, 19],
  };
  for (const [key, value] of Object.entries(changes)) {
    assert.notEqual(scoreInputSnapshot({ ...project, [key]: value }), baseline, key);
  }
  assert.equal(scoreInputSnapshot({ ...project, musicVolume: 20 }), baseline);
  assert.equal(scoreInputSnapshot({ ...project, cues: project.cues.map(cue => ({ ...cue })) }), baseline);
});

test('recovered draft hash rejects changed or mid-check score inputs', async () => {
  const expected = await scoreSnapshotSha256(scoreInputSnapshot(project));
  assert.equal(await scoreStillMatches(expected, () => project), true);
  assert.equal(await scoreStillMatches(expected, () => ({ ...project, fadeOut: 3 })), false);
  let reads = 0;
  assert.equal(await scoreStillMatches(expected, () => ++reads === 1 ? project : { ...project, hitPoints: [6, 12, 19] }), false);
  assert.equal(await scoreStillMatches(undefined, () => project), false, 'older jobs have no safe automatic import proof');
});


test('reference PCM identity and dynamic edits invalidate an existing generation', () => {
  const guide={version:1,sourceSha256:'d'.repeat(64),videoDuration:24,intervalSeconds:.25,points:[{time:0,energy:.2}]};
  const saved={...project,motionGuide:guide};
  assert.notEqual(scoreInputSnapshot(saved),scoreInputSnapshot({...saved,motionGuide:{...guide,sourceSha256:'e'.repeat(64)}}));
  assert.notEqual(scoreInputSnapshot(saved),scoreInputSnapshot({...saved,motionGuide:{...guide,points:[{time:0,energy:.9}]}}));
});
