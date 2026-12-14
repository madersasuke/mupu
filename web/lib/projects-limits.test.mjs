import test from 'node:test';
import assert from 'node:assert/strict';
import { hasNarrativeAnalysis, listProjects, saveProject, validateProject } from './projects.ts';

function project(count = 64) {
  return {
    version: 1, id: 'original-project', name: '音乐工程', updatedAt: '2026-11-10T00:00:00.000Z',
    videoName: 'original.mp4', duration: count * 2, width: 1920, height: 1080,
    style: 'epic', brief: '', bpm: 96, intensity: 65, fadeIn: .6, fadeOut: 2,
    musicVolume: 75, originalVolume: 25, analysisKind: 'manual', summary: '', sourceKind: 'file',
    cues: Array.from({ length: count }, (_, i) => ({ id: `A${i + 1}`, start: i * 2, end: (i + 1) * 2,
      label: `段落 ${i + 1}`, emotion: '庄重', energy: 60, description: '保留完整主题。' })),
    hitPoints: Array.from({ length: 80 }, (_, i) => i + .5),
  };
}

test('saving more than 30 projects retains older projects and replaces only the matching id', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  } });
  try {
    for (let i = 0; i < 45; i++) saveProject({ ...project(), id: `project-${i}`, updatedAt: new Date(Date.UTC(2026, 10, 10, 0, i)).toISOString() });
    assert.equal(JSON.parse(values.get('mupu-projects-v1')).length, 45);
    assert.equal(listProjects().length, 45);
    assert.equal(listProjects().at(-1).id, 'project-0');
    assert.equal(listProjects()[0].id, 'project-44');
    saveProject({ ...project(), id: 'project-0', name: '修订原工程', updatedAt: '2026-11-11T00:00:00.000Z' });
    assert.equal(listProjects().length, 45);
    assert.equal(listProjects()[0].name, '修订原工程');
    assert.equal(listProjects().filter(item => item.id === 'project-0').length, 1);
    assert.equal(listProjects().find(item => item.id === 'project-1').name, '音乐工程');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});

test('project JSON import preserves all valid cues, hit points and full music text', () => {
  const input = project();
  for (const key of ['name', 'videoName', 'brief', 'summary', 'sourceSummary', 'styleNote']) input[key] = `${key}：${'完整音乐说明。'.repeat(1500)}尾句`;
  for (const key of ['label', 'emotion', 'description']) input.cues[0][key] = `${key}：${'保持主题与节奏。'.repeat(1500)}末尾`;
  const validPoints = input.hitPoints.slice();
  input.hitPoints.reverse();
  input.hitPoints.push(-1, input.duration, Infinity, NaN, '1');
  const snapshot = structuredClone(input);
  const imported = validateProject(input);
  assert.equal(imported.cues.length, 64);
  assert.deepEqual(imported.hitPoints, validPoints);
  for (const key of ['name', 'videoName', 'brief', 'summary', 'sourceSummary', 'styleNote']) assert.equal(imported[key], input[key], key);
  for (const key of ['label', 'emotion', 'description']) assert.equal(imported.cues[0][key], input.cues[0][key], key);
  assert.notEqual(imported.id, input.id);
  assert.deepEqual(input, snapshot);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(imported))).hitPoints, validPoints);
});

test('unlimited cue counts still require finite, ordered, continuous intervals within the film', () => {
  for (const patch of [{ duration: NaN }, { duration: Infinity }, { cues: [] }]) assert.throws(() => validateProject({ ...project(), ...patch }));
  for (const patch of [{ start: -.01 }, { start: Infinity }, { end: NaN }, { end: 0 }, { start: 3 }]) {
    const input = project();
    Object.assign(input.cues[0], patch);
    assert.throws(() => validateProject(input), JSON.stringify(patch));
  }
  const gap = project();
  gap.cues[20].start += .25;
  assert.throws(() => validateProject(gap));
  const overflow = project();
  overflow.cues.at(-1).end += 1;
  assert.throws(() => validateProject(overflow));
});

test('narrative readiness accepts more than 30 complete semantic cues while retaining video proof checks', () => {
  const input = project();
  input.videoSha256 = 'a'.repeat(64);
  input.scoringMode = 'narrative';
  input.narrativeAnalysis = { videoSha256: input.videoSha256, confidence: .5, frameTimes: [0, 40, 80, 127.5], uncertainty: [] };
  for (const cue of input.cues) cue.narrative = { mood: 'suspenseful', tension: 60, transition: 'gradual',
    arrangement: { style: 'restrained', lead: 'ensemble', groove: 'sparse', articulation: 'short' } };
  assert.equal(hasNarrativeAnalysis(input), true);
  assert.equal(hasNarrativeAnalysis({ ...input, videoSha256: 'b'.repeat(64) }), false);
  const invalid = structuredClone(input);
  invalid.cues[35].start += 1;
  assert.equal(hasNarrativeAnalysis(invalid), false);
});
