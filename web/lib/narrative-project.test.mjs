import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasNarrativeAnalysis, validateProject } from './projects.ts';
const project = { version: 1, name: 'Narrative', style: 'guofeng', musicDirection: 'chinese-three-kingdoms', duration: 24, width: 960, height: 540, videoSha256: 'a'.repeat(64), scoringMode: 'narrative',
  narrativeAnalysis: { videoSha256: 'a'.repeat(64), confidence: .5, frameTimes: [0, 7.5, 15, 23.5], uncertainty: ['有限抽帧'] },
  cues: [{ id: 'A01', start: 0, end: 9.25, label: '愉悦', emotion: '轻快', energy: 60, description: '', narrative: { mood: 'joyful', tension: 20, transition: 'gradual' } },
    { id: 'A02', start: 9.25, end: 24, label: '疑云', emotion: '不安', energy: 60, description: '', narrative: { mood: 'suspenseful', tension: 85, transition: 'sudden' } }], hitPoints: [9.25] };
for (const cue of project.cues) cue.narrative.arrangement = { style: 'restrained', lead: 'ensemble', groove: 'sparse', articulation: 'short' };
test('narrative readiness requires same video proof and continuous semantic cues, not just an old style', () => {
  assert.equal(hasNarrativeAnalysis(project), true);
  for (const patch of [{ scoringMode: 'standard' }, { videoSha256: 'b'.repeat(64) }, { narrativeAnalysis: undefined },
    { narrativeAnalysis: { ...project.narrativeAnalysis, frameTimes: [1, 2, 2, 3] } },
    { narrativeAnalysis: { ...project.narrativeAnalysis, confidence: NaN } },
    { narrativeAnalysis: { ...project.narrativeAnalysis, frameTimes: [1, 2, 3, 25] } },
    { cues: project.cues.map(c => ({ ...c, narrative: undefined })) },
    { cues: project.cues.map(c => ({ ...c, narrative: { ...c.narrative, arrangement: undefined } })) },
    { cues: project.cues.map(c => ({ ...c, narrative: { ...c.narrative, arrangement: { ...c.narrative.arrangement, lead: 'synth' } } })) },
    { cues: project.cues.map((c, i) => i ? { ...c, start: 10 } : c) }]) assert.equal(hasNarrativeAnalysis({ ...project, ...patch }), false);
});

test('legacy emotion-only projects remain readable and are reanalyzed before new generation', () => {
  const legacy = structuredClone(project);
  for (const cue of legacy.cues) delete cue.narrative.arrangement;
  assert.equal(validateProject(legacy).cues.length, 2);
  assert.equal(hasNarrativeAnalysis(legacy), false);
});
test('JSON imports retain complex plan but require the video evidence to be reassociated', () => {
  const imported = validateProject(project);
  assert.equal(imported.scoringMode, 'narrative');
  assert.deepEqual(imported.cues.map(c => c.narrative), project.cues.map(c => c.narrative));
  assert.equal(imported.narrativeAnalysis, undefined);
  assert.equal(hasNarrativeAnalysis(imported), false);
  assert.throws(() => validateProject({ ...project, scoringMode: 'standard' }));
  assert.throws(() => validateProject({ ...project, cues: project.cues.map(c => ({ ...c, narrative: { ...c.narrative, tension: 1000 } })) }));
});
