import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { validAnalysis, analyzeCodexVision, NARRATIVE_MOODS } from './codex-vision.ts';
import { MUSIC_DIRECTIONS } from './music-styles.ts';
import { applyCodexVision } from './apply-codex-vision.ts';
import { validateProject } from './projects.ts';
import { NARRATIVE_ARRANGEMENT_STYLES, NARRATIVE_LEADS, NARRATIVE_GROOVES, NARRATIVE_ARTICULATIONS } from './narrative-arrangement.ts';

const require = createRequire(import.meta.url);
const { checkedResult, DIRECTION_STYLES, responseSchema, narrativeResponseSchema } = require('../../server/src/codex-vision.cjs');
const legacy = require('../../server/tests/fixtures/codex-vision-response.json').result;
const musicProfile = {
  stylePrompt: 'Chinese historical battlefield underscore, restrained and solemn',
  instruments: ['guqin', 'low erhu ensemble', 'Chinese war drums'],
  mood: ['strategic', 'tense'], avoid: ['triumphant brass fanfares', 'EDM drops'],
};

test('every visible direction can pass the CLI schema and the frontend without becoming its broad default', () => {
  assert.deepEqual(responseSchema.properties.musicDirectionId.enum, MUSIC_DIRECTIONS.map(d => d.id));
  for (const direction of MUSIC_DIRECTIONS) {
    assert.equal(DIRECTION_STYLES[direction.id], direction.baseStyle);
    const result = checkedResult({ ...legacy, suggestedMusicStyle: direction.baseStyle, musicDirectionId: direction.id, musicProfile });
    assert.ok(validAnalysis(result), direction.id);
    assert.equal(result.musicDirectionId, direction.id);
    assert.deepEqual(result.musicProfile, musicProfile);
  }
});

test('old saved visual analysis remains valid and invalid new identity is not silently accepted', () => {
  assert.ok(validAnalysis(legacy));
  assert.equal(validAnalysis({ ...legacy, musicDirectionId: 'unknown-direction' }), false);
  assert.equal(validAnalysis({ ...legacy, musicDirectionId: 'chinese-historical', suggestedMusicStyle: 'epic' }), false);
  const historical = { ...legacy, suggestedMusicStyle: 'guofeng', musicDirectionId: 'chinese-historical', musicProfile };
  assert.ok(validAnalysis(historical));
  for (const invalid of [null, {}, { ...musicProfile, mood: [''] }, { ...musicProfile, instruments: [null] }, { ...musicProfile, avoid: ['EDM\nInjected text'] }]) {
    assert.equal(validAnalysis({ ...historical, musicProfile: invalid }), false);
    assert.equal(checkedResult({ ...historical, musicProfile: invalid }), null);
  }
});

function narrativeRaw() {
  const { emotionByThirds, ...identity } = legacy;
  return { ...identity, suggestedMusicStyle: 'guofeng', musicDirectionId: 'chinese-historical', musicProfile,
    narrativeArc: [
      { start: 0, end: 7, label: '温暖', emotion: '轻松愉悦', mood: 'joyful', energy: 50, tension: 10, transition: 'gradual', reason: '0 秒与 6 秒的暖色场景', uncertainty: [],
        arrangement: { style: 'lyrical', lead: 'plucked', groove: 'flowing', articulation: 'mixed' } },
      { start: 7, end: 24, label: '疑云', emotion: '悬念', mood: 'suspenseful', energy: 50, tension: 85, transition: 'sudden', reason: '9 秒的阴影画面', uncertainty: ['遮挡中的事件无法确定'],
        arrangement: { style: 'suspense', lead: 'bowed', groove: 'suspended', articulation: 'sustained' } },
    ] };
}
function narrativeAnalysis(frameTimes = [0, 6, 12, 18]) {
  return checkedResult(narrativeRaw(), { scoringMode: 'narrative', duration: 24, frameTimes });
}

test('both sides validate the variable narrative contract without accepting legacy thirds as narrative', () => {
  const result = narrativeAnalysis();
  assert.ok(validAnalysis(result));
  assert.deepEqual(narrativeResponseSchema.properties.narrativeArc.items.properties.mood.enum, NARRATIVE_MOODS);
  assert.equal(result.narrativeArc.length, 2);
  assert.equal(validAnalysis({ ...result, duration: 23 }), false);
  assert.equal(validAnalysis({ ...result, frameTimes: [0, 6, 6, 18] }), false);
  assert.equal(validAnalysis({ ...result, emotionByThirds: legacy.emotionByThirds }), false);
  assert.equal(validAnalysis({ ...result, musicProfile: undefined }), false);
  assert.equal(validAnalysis({ ...result, confidence: .9 }), false);
  assert.equal(validAnalysis({ ...result, narrativeArc: result.narrativeArc.map((s, i) => i ? { ...s, start: 8 } : s) }), false);
  assert.equal(validAnalysis({ ...result, narrativeArc: [{ ...result.narrativeArc[0], end: 24, tension: '5' }] }), false);
  assert.equal(validAnalysis({ ...legacy, scoringMode: 'narrative' }), false);
  assert.equal(validAnalysis({ ...legacy, scoringMode: 'invented' }), false);
});

test('narrative vision accepts complete sectional arrangements and rejects malformed supplied controls', () => {
  const result = narrativeAnalysis();
  const arrangement = { style: 'martial', lead: 'plucked', groove: 'half-time', articulation: 'short' };
  const withArrangement = value => ({ ...result, narrativeArc: result.narrativeArc.map((segment, i) => i ? segment : { ...segment, arrangement: value }) });
  assert.equal(validAnalysis({ ...result, narrativeArc: result.narrativeArc.map(({ arrangement, ...segment }) => segment) }), true, 'legacy saved analysis remains readable');
  assert.equal(validAnalysis(withArrangement(arrangement)), true);
  for (const [field, values] of Object.entries({ style: NARRATIVE_ARRANGEMENT_STYLES, lead: NARRATIVE_LEADS,
    groove: NARRATIVE_GROOVES, articulation: NARRATIVE_ARTICULATIONS })) {
    for (const value of values) assert.equal(validAnalysis(withArrangement({ ...arrangement, [field]: value })), true);
    assert.equal(validAnalysis(withArrangement({ ...arrangement, [field]: 'invented' })), false);
    const missing = { ...arrangement }; delete missing[field];
    assert.equal(validAnalysis(withArrangement(missing)), false);
  }
  for (const bad of [null, [], {}, { ...arrangement, volume: 90 }]) assert.equal(validAnalysis(withArrangement(bad)), false);
});

test('narrative frontend sends actual evidence and falls back on wrong mode, stale evidence, or unavailable CLI', async t => {
  const keys = ['document', 'Image', 'FileReader', 'fetch'];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } });
  globalThis.Image = class { naturalWidth = 640; naturalHeight = 360; set src(value) { queueMicrotask(() => this.onload()); } };
  globalThis.document = { createElement: () => ({ getContext: () => ({ fillRect() {}, fillText() {}, drawImage() {} }),
    toBlob(callback) { callback(new Blob(['synthetic JPEG'], { type: 'image/jpeg' })); } }) };
  globalThis.FileReader = class { readAsDataURL() { this.result = 'data:image/jpeg;base64,/9j/'; queueMicrotask(() => this.onload()); } };
  const info = { duration: 24, width: 1280, height: 720, cutPoints: [], frames: [0, 6, 12, 18].map(time => ({ time,
    dataUrl: 'data:image/jpeg;base64,/9j/', motion: .1, brightness: .4, warmth: .2, saturation: .3 })) };
  let sent, response = narrativeAnalysis();
  globalThis.fetch = async (url, init) => { sent = JSON.parse(init.body); return Response.json(response); };
  let result = await analyzeCodexVision(info, undefined, 'narrative');
  assert.equal(result.kind, 'codex');
  assert.equal(sent.scoringMode, 'narrative');
  assert.deepEqual(sent.frameTimes, [0, 6, 12, 18]);
  assert.equal(sent.frames, undefined, 'only a compact sheet is sent');
  for (const bad of [legacy, { ...narrativeAnalysis(), frameTimes: [0, 7, 12, 18] }, { ...narrativeAnalysis(), duration: 25,
    narrativeArc: [{ ...narrativeRaw().narrativeArc[0], end: 25 }] }]) {
    response = bad;
    result = await analyzeCodexVision(info, undefined, 'narrative');
    assert.equal(result.kind, 'fallback');
    assert.match(result.reason, /尚未完成/);
  }
  globalThis.fetch = async () => Response.json({ code: 'CODEX_UNAVAILABLE', message: '尚未完成' }, { status: 503 });
  result = await analyzeCodexVision(info, undefined, 'narrative');
  assert.equal(result.kind, 'fallback');
  assert.match(result.reason, /复杂叙事分析尚未完成/);
  let fetchCalls = 0;
  globalThis.fetch = async (url, init) => { fetchCalls++; sent = JSON.parse(init.body); return Response.json(legacy); };
  result = await analyzeCodexVision({ ...info, frames: info.frames.slice(0, 3) }, undefined, 'narrative');
  assert.equal(result.kind, 'fallback');
  assert.equal(fetchCalls, 0, 'insufficient actual frames do not trigger inference');
  const standardInfo = { ...info, frames: Array.from({ length: 24 }, (_, i) => ({ ...info.frames[0], time: i })) };
  result = await analyzeCodexVision(standardInfo);
  assert.equal(result.kind, 'codex');
  assert.deepEqual(Object.keys(sent), ['imageDataUrl', 'duration', 'frameTimes'], 'the default standard request is unchanged');
  assert.equal(sent.frameTimes.length, 9);
});

test('long-film parsing, application and project import preserve every segment and complete Chinese musical intent', () => {
  const input = { scoringMode: 'narrative', duration: 800, frameTimes: [0, 200, 400, 799] };
  const raw = narrativeRaw();
  const musicalText = `${'保持同一主题，用和声、音域与编配承接画面情绪，结尾完整收束。'.repeat(160)}完整音乐思路末句`;
  for (const key of ['sceneDescription', 'visualStyle', 'narrativeTone', 'musicDirection']) raw[key] = `${key}：${musicalText}`;
  raw.musicProfile = { stylePrompt: `${'Chinese historical instrumental theme, expressive modal phrasing and related orchestration. '.repeat(12)}Complete profile ending.`,
    instruments: ['Guqin', 'Erhu ensemble', 'Pipa', 'Dizi flute', 'Xiao flute', 'Chinese war drums', 'Low bowed strings'].map(name => `${name}, ${'spacious connected phrasing with a complementary instrumental role. '.repeat(3)}`.trim()),
    mood: Array.from({ length: 7 }, (_, i) => `Character ${i}: ${'restrained dramatic tension and lyrical breadth. '.repeat(3)}`.trim()),
    avoid: Array.from({ length: 8 }, (_, i) => `Avoid unrelated style ${i}: ${'unmotivated pop patterns and theatrical flourishes. '.repeat(3)}`.trim()) };
  raw.confidence = 1;
  raw.uncertainty = Array.from({ length: 10 }, (_, i) => `全局未确认 ${i}：${'抽帧不能证实对白与人物意图。'.repeat(45)}`);
  const template = raw.narrativeArc[0];
  raw.narrativeArc = Array.from({ length: 40 }, (_, i) => ({ ...template, start: i * 20, end: (i + 1) * 20,
    label: `第 ${i + 1} 段：${'可见转折的完整说明。'.repeat(12)}`,
    emotion: `第 ${i + 1} 段：${'戒备中保留抒情，调式张力逐渐释放。'.repeat(12)}`,
    reason: `第 ${i + 1} 段：${musicalText}`,
    uncertainty: Array.from({ length: 5 }, (_, index) => `分段 ${i + 1} 未确认项 ${index}：${'保留抽帧证据限制。'.repeat(65)}`) }));
  const before = structuredClone(raw);
  const decoded = checkedResult(raw, input);
  assert.ok(decoded);
  assert.ok(validAnalysis(decoded));
  assert.equal(decoded.narrativeArc.length, 40);
  assert.equal(decoded.confidence, .6, 'longer text or more segments never imply additional observed frames');
  assert.deepEqual(decoded.frameTimes, input.frameTimes);
  assert.deepEqual(decoded.musicProfile, raw.musicProfile);
  assert.deepEqual(decoded.uncertainty.slice(0, 10), raw.uncertainty);
  assert.match(decoded.uncertainty.at(-1), /实际仅 4 张/);

  const source = { version: 1, id: 'long-film', name: '完整长片', duration: 800, style: 'guofeng', scoringMode: 'narrative',
    videoSha256: 'a'.repeat(64), sourceKind: 'file', cues: [], hitPoints: [700], bpm: 96, intensity: 65 };
  const applied = applyCodexVision(source, decoded);
  assert.equal(applied.cues.length, 40);
  assert.ok(applied.brief.startsWith(raw.musicDirection));
  assert.ok(applied.summary.length > 3000);
  assert.ok(applied.summary.includes(raw.narrativeArc.at(-1).reason));
  assert.deepEqual(applied.musicProfile.instruments, raw.musicProfile.instruments);
  for (const [index, segment] of raw.narrativeArc.entries()) {
    assert.equal(applied.cues[index].label, segment.label);
    assert.equal(applied.cues[index].emotion, segment.emotion);
    assert.ok(applied.cues[index].description.includes(segment.reason));
    assert.ok(applied.cues[index].description.includes(segment.uncertainty.at(-1)));
    assert.ok(applied.narrativeAnalysis.uncertainty.includes(segment.uncertainty.at(-1)));
  }
  const imported = validateProject(JSON.parse(JSON.stringify(applied)));
  assert.deepEqual(imported.cues, applied.cues.map((cue, index) => ({ ...cue, id: `A${String(index + 1).padStart(2, '0')}` })));
  assert.equal(imported.brief, applied.brief);
  assert.equal(imported.summary, applied.summary);
  assert.deepEqual(imported.musicProfile, applied.musicProfile);
  assert.deepEqual(raw, before);

  for (const mutate of [value => { value.narrativeArc[35].start += .1; }, value => { value.narrativeArc[35].end = Infinity; },
    value => { value.narrativeArc.at(-1).end = 799; }, value => { value.narrativeArc[35].energy = NaN; },
    value => { value.narrativeArc[35].reason = ' '; }, value => { value.musicProfile.instruments[6] = null; },
    value => { value.musicProfile.stylePrompt += '\u0000'; }]) {
    const invalid = structuredClone(decoded); mutate(invalid);
    assert.equal(checkedResult(invalid, input), null);
    assert.equal(validAnalysis(invalid), false);
    assert.throws(() => applyCodexVision(source, invalid), /不一致/);
  }
});
