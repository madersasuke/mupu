import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyCodexVision } from './apply-codex-vision.ts';
import { buildMusicPrompts } from './music-prompts.ts';
import { validateProject } from './projects.ts';
import { getMusicDirection } from './music-styles.ts';
import { narrativeArrangementTreatment, buildNarrativeArrangement } from './narrative-arrangement.ts';
import { SCORE_PRESETS } from './score-engine.ts';

const project = {
  version: 1, id: 'test', name: 'art-direction-regression', updatedAt: '', videoName: 'fixture.mp4',
  duration: 24, width: 1280, height: 720, style: 'epic', brief: '', bpm: 100, intensity: 65,
  fadeIn: .6, fadeOut: 2, musicVolume: 75, originalVolume: 0, analysisKind: 'rhythm', summary: '', sourceKind: 'file',
  cues: [{id:'A01',start:0,end:24,label:'main',emotion:'待定',energy:60,description:'measured motion'}], hitPoints:[6,12,18],
};
const vision = {
  source:'codex_vision', sceneDescription:'古代甲胄、军旗、沙盘与城战', visualStyle:'写实中国古代战争 CG', narrativeTone:'肃穆、权谋与战场压迫',
  musicDirection:'中国历史战争配乐，古琴点题、低弦和战争鼓阵渐进，完整终止。',
  suggestedMusicStyle:'epic', musicDirectionId:'chinese-historical',
  musicProfile:{stylePrompt:'Chinese historical battlefield underscore', instruments:['guqin','low bowed strings','Chinese war drums'],mood:['solemn','strategic'],avoid:['triumphant brass fanfares','EDM drops']},
  emotionByThirds:[{mood:'谋略',energy:30,reason:'军帐沙盘'},{mood:'紧迫',energy:70,reason:'交战'},{mood:'收束',energy:60,reason:'武将定格'}], uncertainty:[],confidence:.8,
};

test('historical visual identity survives application, project export/import, and both real model prompt builders', () => {
  const applied = applyCodexVision(project, vision);
  assert.equal(applied.style,'guofeng');
  assert.equal(applied.musicDirection,'chinese-historical');
  const restored = validateProject(JSON.parse(JSON.stringify(applied)));
  assert.deepEqual(restored.musicProfile,applied.musicProfile);
  for(const provider of ['suno','yue2']) {
    const prompt=buildMusicPrompts(restored,provider).stylePrompt;
    assert.match(prompt,/Chinese historical battlefield underscore/);
    assert.match(prompt,/guqin/);
    assert.match(prompt,/solemn/);
    assert.doesNotMatch(prompt,/heroic brass|majestic and triumphant/);
  }
});

test('reanalysis respects the user-selected direction and cannot restore incompatible automatic instruments', () => {
  const applied=applyCodexVision({...project,style:'guofeng',musicDirection:'chinese-ethereal',musicStyleSource:'user'},vision);
  assert.equal(applied.musicDirection,'chinese-ethereal');
  const prompt=buildMusicPrompts(applied,'yue2').stylePrompt;
  assert.match(prompt,/breathy xiao flute/);
  assert.doesNotMatch(prompt,/war drums|battlefield|strategic/);
  assert.equal(validateProject(JSON.parse(JSON.stringify(applied))).musicStyleSource,'user');
});

test('four company art families apply automatically and retain their palette in both generator requests', () => {
  const families = [
    ['chinese-three-kingdoms', 'Three Kingdoms strategy underscore', ['guqin', 'pipa', 'Chinese battle drums']],
    ['chinese-wuxia', 'Chinese wuxia instrumental score', ['dizi', 'guzheng', 'erhu']],
    ['cinematic-western-fantasy', 'Western high-fantasy orchestral score', ['French horns', 'symphonic strings', 'harp']],
    ['game-japanese-anime', 'Japanese shonen instrumental rock score', ['electric guitars', 'live rock drums', 'melodic strings']],
  ];
  const motionGuide = { version:1, sourceSha256:'a'.repeat(64), videoDuration:24, intervalSeconds:0.25,
    points:Array.from({length:96},(_,i)=>({time:i/4,energy:i<48?0.2:0.8})) };
  for (const [id, stylePrompt, instruments] of families) {
    const direction = getMusicDirection(id);
    assert.ok(direction, id);
    const applied = applyCodexVision({ ...project, motionGuide }, { ...vision, musicDirectionId:id,
      suggestedMusicStyle:direction.baseStyle, musicProfile:{stylePrompt,instruments,mood:['dramatic'],avoid:[]} });
    assert.equal(applied.musicDirection,id);
    assert.equal(applied.musicStyleSource,'auto');
    assert.deepEqual(applied.motionGuide,motionGuide);
    assert.deepEqual(applied.hitPoints,project.hitPoints);
    assert.equal(applied.bpm,project.bpm);
    const restored=validateProject(JSON.parse(JSON.stringify(applied)));
    for(const provider of ['suno','yue2']) {
      const prompt=buildMusicPrompts(restored,provider).stylePrompt;
      assert.ok(prompt.includes(stylePrompt),`${id}: genre missing in ${provider}`);
      for(const instrument of instruments)assert.ok(prompt.includes(instrument),`${id}: ${instrument} missing in ${provider}`);
      assert.match(prompt,/^Instrumental,/);
      assert.doesNotMatch(prompt,/heroic brass|majestic and triumphant/);
    }
  }
});

function narrativeVision() {
  const { emotionByThirds, ...identity } = vision;
  return { ...identity, scoringMode: 'narrative', suggestedMusicStyle: 'guofeng', confidence: .6, duration: 24,
    frameTimes: [0, 3, 6, 9, 12, 15, 18, 21],
    narrativeArc: [
      { start: 0, end: 5, label: '轻快', emotion: '愉悦', mood: 'joyful', energy: 50, tension: 10, transition: 'gradual', reason: '暖色聚会画面', uncertainty: [] },
      { start: 5, end: 9, label: '转暗', emotion: '悬疑', mood: 'suspenseful', energy: 50, tension: 85, transition: 'sudden', reason: '阴影处人物', uncertainty: ['人物意图未知'] },
      { start: 9, end: 20, label: '奋起', emotion: '热血', mood: 'heroic', energy: 80, tension: 45, transition: 'gradual', reason: '人物迎向亮处', uncertainty: [] },
      { start: 20, end: 24, label: '落定', emotion: '安定', mood: 'resolved', energy: 30, tension: 5, transition: 'gradual', reason: '结尾安静场景', uncertainty: [] },
    ].map((segment, i) => ({ ...segment, arrangement: [
      { style: 'lyrical', lead: 'plucked', groove: 'flowing', articulation: 'short' },
      { style: 'suspense', lead: 'bowed', groove: 'suspended', articulation: 'sustained' },
      { style: 'martial', lead: 'ensemble', groove: 'half-time', articulation: 'mixed' },
      { style: 'resolving', lead: 'plucked', groove: 'sparse', articulation: 'sustained' },
    ][i] })) };
}

test('narrative applies actual nonuniform turns with one-theme metadata and preserves measured rhythm', () => {
  const motionGuide = { version: 1, sourceSha256: 'b'.repeat(64), videoDuration: 24, intervalSeconds: .25, points: [] };
  const source = { ...project, scoringMode: 'narrative', videoSha256: 'a'.repeat(64), motionGuide };
  const applied = applyCodexVision(source, narrativeVision());
  assert.deepEqual(applied.cues.map(cue => [cue.start, cue.end]), [[0, 5], [5, 9], [9, 20], [20, 24]]);
  assert.deepEqual(applied.cues.map(cue => cue.narrative.mood), ['joyful', 'suspenseful', 'heroic', 'resolved']);
  assert.equal(applied.cues[0].energy, applied.cues[1].energy, 'different emotion must survive equal energy');
  assert.equal(applied.cues[1].narrative.tension, 85);
  assert.equal(applied.cues[1].narrative.transition, 'sudden');
  assert.equal(applied.motionGuide, motionGuide);
  assert.equal(applied.hitPoints, source.hitPoints);
  assert.equal(applied.bpm, source.bpm);
  assert.match(applied.brief, /一首连贯纯器乐/);
  assert.match(applied.cues[1].description, /同一主题/);
  assert.equal(applied.narrativeAnalysis.videoSha256, source.videoSha256);
  assert.deepEqual(applied.narrativeAnalysis.frameTimes, narrativeVision().frameTimes);
  assert.ok(applied.narrativeAnalysis.uncertainty.includes('人物意图未知'));
  assert.match(applied.summary, /8 张/);
  assert.doesNotMatch(applied.summary, /三等分|9 张/);
});

test('narrative cannot apply stale mode, bad ranges or duration, or claim source proof without the current video hash', () => {
  const source = { ...project, scoringMode: 'narrative', videoSha256: 'a'.repeat(64) };
  assert.throws(() => applyCodexVision(project, narrativeVision()), /模式/);
  assert.throws(() => applyCodexVision(source, vision), /模式/);
  assert.throws(() => applyCodexVision({ ...source, duration: 25 }, narrativeVision()), /不一致/);
  assert.throws(() => applyCodexVision(source, { ...narrativeVision(), narrativeArc: [] }), /不一致/);
  for (const videoSha256 of [undefined, '', 'not-a-hash']) {
    const applied = applyCodexVision({ ...source, videoSha256 }, narrativeVision());
    assert.equal(applied.narrativeAnalysis, undefined);
  }
  const one = narrativeVision(); one.narrativeArc = [{ ...one.narrativeArc[0], end: 24 }];
  assert.equal(applyCodexVision(source, one).cues.length, 1);
});

test('scene arrangement reaches cue controls and real prompts even when mood and energy are unchanged', () => {
  const source = { ...project, scoringMode: 'narrative', videoSha256: 'a'.repeat(64) };
  const input = narrativeVision();
  input.musicProfile = { ...input.musicProfile, instruments: ['Guqin', 'Pipa', 'Low-register erhu', 'Xiao flute', 'Chinese war drums'] };
  const arrangements = [
    { style: 'martial', lead: 'plucked', groove: 'half-time', articulation: 'short' },
    { style: 'lyrical', lead: 'wind', groove: 'flowing', articulation: 'sustained' },
  ];
  input.narrativeArc = input.narrativeArc.slice(0, 2).map((segment, i) => ({ ...segment, start: i * 12, end: (i + 1) * 12,
    mood: 'suspenseful', energy: 50, tension: 65, transition: 'gradual', arrangement: arrangements[i] }));
  const applied = applyCodexVision(source, input);
  assert.deepEqual(applied.cues.map(cue => cue.narrative.arrangement), arrangements);
  assert.notEqual(applied.cues[0].narrative.arrangement, arrangements[0], 'copy validated controls rather than retaining a mutable analysis alias');
  for (let i = 0; i < 2; i++) assert.ok(applied.cues[i].description.includes(narrativeArrangementTreatment(arrangements[i])));
  const changed = structuredClone(input);
  changed.narrativeArc[1].arrangement = { ...arrangements[0] };
  const reworked = applyCodexVision(source, changed);
  for (const provider of ['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const prompt = buildMusicPrompts(applied, provider);
    assert.match(prompt.stylePrompt, /half-time/);
    assert.match(prompt.stylePrompt, /flowing/);
    assert.notEqual(prompt.stylePrompt, buildMusicPrompts(reworked, provider).stylePrompt);
    assert.notEqual(prompt.arrangementNotes, buildMusicPrompts(reworked, provider).arrangementNotes);
  }
  assert.deepEqual(input.narrativeArc.map(cue => cue.arrangement), arrangements, 'analysis is not mutated');
});

test('analysis normalizes unavailable leads once in stored cues so draft and prompt use the same plan', () => {
  const source = { ...project, scoringMode: 'narrative', videoSha256: 'a'.repeat(64),
    musicStyleSource: 'user', musicDirection: 'game-japanese-anime' };
  const input = narrativeVision();
  input.narrativeArc = input.narrativeArc.slice(0, 2).map((segment, i) => ({ ...segment, start: i * 12, end: (i + 1) * 12,
    arrangement: { style: 'lyrical', lead: 'wind', groove: 'flowing', articulation: 'sustained' } }));
  const applied = applyCodexVision(source, input);
  assert.ok(applied.cues.every(cue => cue.narrative.arrangement.lead === 'ensemble'));
  assert.ok(applied.cues.every(cue => cue.description.includes('合奏主题')));
  const arrangement = buildNarrativeArrangement({ ...applied, seed: 42 }, SCORE_PRESETS[applied.style]);
  assert.ok(arrangement.notes.length > 0);
  assert.ok(arrangement.notes.every(note => note.lead === 'ensemble'));
  const prompt = buildMusicPrompts(applied, 'ace-step15xl').stylePrompt.split('Timeline:')[1];
  assert.match(prompt, /unified ensemble theme/);
  assert.doesNotMatch(prompt, /breathing wind theme|Xiao/);
  assert.ok(input.narrativeArc.every(segment => segment.arrangement.lead === 'wind'), 'original analysis is preserved');
});

test('standard analysis keeps the full existing cue instructions, Chinese direction and complete evidence notes', () => {
  const longText = `${'原曲主题保持连贯，配器与和声承接画面情绪。'.repeat(200)}完整末句`;
  const source = { ...project, cues: project.cues.map(cue => ({ ...cue, description: `用户已有音乐要求：${longText}` })) };
  const complete = { ...vision, sceneDescription: `可见内容：${longText}`, musicDirection: `完整配乐思路：${longText}`,
    emotionByThirds: vision.emotionByThirds.map((third, index) => ({ ...third, mood: `第 ${index} 段情绪：${longText}`, reason: `第 ${index} 段证据：${longText}` })),
    uncertainty: Array.from({ length: 10 }, (_, i) => `未确认 ${i}：${longText}`) };
  const before = structuredClone(source), applied = applyCodexVision(source, complete);
  assert.ok(applied.brief.startsWith(complete.musicDirection));
  assert.ok(applied.summary.includes(complete.emotionByThirds[2].reason));
  assert.ok(applied.summary.includes(complete.uncertainty.at(-1)));
  assert.ok(applied.cues[0].description.startsWith(source.cues[0].description));
  assert.ok(applied.cues[0].description.includes(complete.emotionByThirds[1].reason));
  assert.equal(applied.cues[0].emotion, complete.emotionByThirds[1].mood);
  assert.deepEqual(source, before);
});
