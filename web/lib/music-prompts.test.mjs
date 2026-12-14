import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { buildMusicPrompts, MUSIC_STYLE_CODEPOINT_BUDGET, YUE_STYLE_CODEPOINT_BUDGET, pictureMusicTimeline, yueInstrumentalSections } from './music-prompts.ts';
import { MUSIC_DIRECTIONS } from './music-styles.ts';
import { narrativeCueTimeline } from './narrative-arrangement.ts';

const project = {
  style: 'epic', bpm: 117, intensity: 65, duration: 24,
  name: 'PRIVATE_PROJECT_NAME', videoName: 'PRIVATE_VIDEO_FILE.mp4',
  sourceSummary: 'PRIVATE_SOURCE_ANALYSIS at 6.37 seconds', brief: 'PRIVATE_PICTURE_REPORT',
  cues: [
    { id: 'A01', label: 'PRIVATE_SHOT_ONE', start: 0, end: 8, energy: 20, emotion: 'quiet', description: 'PRIVATE_ACTION_ONE' },
    { id: 'A02', label: 'PRIVATE_SHOT_TWO', start: 8, end: 16, energy: 94, emotion: 'triumphant', description: 'PRIVATE_ACTION_TWO' },
    { id: 'A03', label: 'PRIVATE_SHOT_THREE', start: 16, end: 24, energy: 30, emotion: 'calm', description: 'PRIVATE_ACTION_THREE' },
  ], hitPoints: [6.37, 12.83, 20.29],
};

const historicalProfile = {
  directionId: 'chinese-historical', baseStyle: 'guofeng',
  stylePrompt: 'Chinese historical battlefield underscore, solemn and strategic',
  instruments: ['guqin', 'dizi', 'Chinese war drums'], mood: ['stoic', 'regal'],
  avoid: ['EDM drops', 'bright pop drums'],
};

test('picture-derived music identity reaches both model style fields instead of disappearing into local notes', () => {
  for (const provider of ['suno', 'yue2']) {
    const result = buildMusicPrompts({ ...project, style: 'guofeng', musicDirection: 'chinese-historical', musicProfile: historicalProfile }, provider);
    assert.match(result.stylePrompt, /Chinese historical battlefield underscore/);
    assert.match(result.stylePrompt, /guqin/);
    assert.match(result.stylePrompt, /dizi/);
    assert.match(result.stylePrompt, /stoic/);
    assert.match(result.stylePrompt, /avoid EDM drops/);
    assert.doesNotMatch(result.stylePrompt, /heroic brass|majestic and triumphant/);
  }
});

test('a manual direction overrides a previous visual music profile, even inside the same base style', () => {
  const result = buildMusicPrompts({ ...project, style: 'guofeng', musicDirection: 'chinese-ethereal', musicProfile: historicalProfile }, 'yue2');
  assert.match(result.stylePrompt, /breathy xiao flute/);
  assert.doesNotMatch(result.stylePrompt, /battlefield|strategic|war drums|stoic/);
});

test('a long user correction remains before automatic suggestions and keeps pure instrumental constraints', () => {
  const correction = 'Chinese historical war score, guqin and restrained Chinese drums, solemn instead of triumphant. '.repeat(6);
  const result = buildMusicPrompts({ ...project, styleNote: correction, musicProfile: historicalProfile }, 'yue2');
  assert.ok(result.stylePrompt.indexOf('Chinese historical war score') < result.stylePrompt.indexOf('epic orchestral film score'));
  assert.ok(result.stylePrompt.includes('solemn instead of triumphant'));
  assert.match(result.stylePrompt, /no vocals, no singing, no choir, no spoken words/);
});

test('actual model field contains the picture timeline without unrelated picture-report text', () => {
  for (const provider of ['suno', 'yue2']) {
    const result = buildMusicPrompts(project, provider);
    assert.equal(result.formatVersion, 'official-v2');
    assert.match(result.stylePrompt, /^Instrumental, /);
    assert.match(result.stylePrompt, /117 BPM/);
    assert.match(result.stylePrompt, /central dynamic peak/);
    assert.match(result.stylePrompt, /gentle release/);
    assert.match(result.stylePrompt, /continuous melodic theme/);
    assert.doesNotMatch(result.stylePrompt, /PRIVATE|A01|suno|YuE2|hash|检查|重试/i);
    for(const range of ['0-8s','8-16s','16-24s'])assert.ok(result.stylePrompt.includes(range));
    assert.match(result.stylePrompt,/0-8s:? soft/);
    assert.match(result.stylePrompt,/8-16s:? climax/);
    assert.match(result.stylePrompt,/16-24s:? release/);
    if(provider==='yue2')assert.match(result.stylePrompt,/6\.37, 12\.83, 20\.29s/);
    assert.match(result.arrangementNotes, /24\.00 s/);
    assert.match(result.arrangementNotes, /6\.37, 12\.83, 20\.29/);
    assert.match(result.arrangementNotes, /PRIVATE_PICTURE_REPORT/);
    assert.match(result.arrangementNotes, /PRIVATE_SOURCE_ANALYSIS/);
    assert.equal(result.lyrics, '');
    assert.equal(result.excludeStyles, 'vocals, singing, choir, spoken words');
  }
});

test('every visible fine direction supplies its own music tags and broad-style changes cannot use a stale direction', () => {
  const descriptions = new Set();
  for (const direction of MUSIC_DIRECTIONS) {
    const result = buildMusicPrompts({ ...project, style: direction.baseStyle, musicDirection: direction.id }, 'suno');
    for (const tag of direction.englishTags) assert.ok(result.stylePrompt.toLowerCase().includes(tag.toLowerCase()), `${direction.id}: ${tag}`);
    descriptions.add(result.stylePrompt);
  }
  assert.equal(descriptions.size, MUSIC_DIRECTIONS.length);
  const foreign = MUSIC_DIRECTIONS.find(direction => direction.baseStyle !== 'epic');
  assert.equal(buildMusicPrompts({ ...project, musicDirection: foreign.id }, 'suno').stylePrompt,
    buildMusicPrompts(project, 'suno').stylePrompt);
});

test('reference constraints use measured timbre and density while picture tempo owns the pulse', () => {
  const result = buildMusicPrompts({ ...project, musicReference: {
    name: 'PRIVATE_REF', prompt: 'PRIVATE_REFERENCE_REPORT', brightness: 'warm', rhythmicDensity: 'dense',
    tempoBpm: 73, dynamicRangeDb: 14,
  } }, 'yue2');
  assert.match(result.stylePrompt, /warm mellow timbre/);
  assert.match(result.stylePrompt, /detailed rhythmic texture/);
  assert.match(result.stylePrompt, /expressive dynamic contrast/);
  assert.match(result.stylePrompt, /117 BPM/);
  assert.doesNotMatch(result.stylePrompt, /73|PRIVATE_REF/);
  assert.match(result.arrangementNotes, /does not transcribe instruments or melody/);
});

test('the scoring brief preserves picture tempo while giving equal-energy fear and joy different musical instructions', () => {
  const fearful = {...project,cues:project.cues.map(cue=>({...cue,energy:80,emotion:'悬疑戒备'}))};
  const joyful = {...fearful,cues:fearful.cues.map(cue=>({...cue,emotion:'愉悦轻快'}))};
  for(const provider of ['suno','yue2']) {
    const fear = buildMusicPrompts(fearful,provider), joy=buildMusicPrompts(joyful,provider);
    assert.match(fear.stylePrompt,/suspended harmonic tension/);
    assert.match(joy.stylePrompt,/light buoyant articulation/);
    assert.match(fear.stylePrompt,/117 BPM/);assert.match(joy.stylePrompt,/117 BPM/);
    assert.match(fear.stylePrompt,/video underscore/);
    assert.match(fear.stylePrompt,/4\/4/);
    assert.match(fear.arrangementNotes,/Planned tonality: D minor/);
    assert.match(fear.arrangementNotes,/not measurements inferred from images/);
  }
});

test('user musical language is preserved and the internal codepoint budget never splits surrogate pairs', () => {
  const text = '温暖钢琴，少一点鼓声 🎹';
  const small = buildMusicPrompts({ ...project, styleNote: text }, 'suno');
  assert.ok(small.stylePrompt.includes(text));
  assert.match(small.arrangementNotes, /original language/);
  const large = buildMusicPrompts({ ...project, styleNote: '🎹'.repeat(800) }, 'yue2');
  assert.ok(Array.from(large.stylePrompt).length <= YUE_STYLE_CODEPOINT_BUDGET);
  assert.doesNotMatch(large.stylePrompt, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u);
  assert.match(large.stylePrompt, /no vocals, no singing, no choir, no spoken words/);
});

test('equal-energy scenes keep different musical gestures in the actual prompt, without picture-report prose', () => {
  const varied={...project,cues:project.cues.map((cue,i)=>({...cue,energy:65,
    description:['PRIVATE_REPORT 悬停，无鼓，长音','PRIVATE_REPORT 骑兵附点马蹄节奏','PRIVATE_REPORT 半拍重鼓，切分，短滚奏'][i]}))};
  const prompt=buildMusicPrompts(varied,'stable-audio3').stylePrompt;
  assert.match(prompt,/0-8s:.*percussion rests, suspended pulse/);
  assert.match(prompt,/8-16s:.*dotted galloping rhythm/);
  assert.match(prompt,/16-24s:.*heavy half-time accents, syncopated accents, short drum fills/);
  assert.doesNotMatch(prompt,/PRIVATE_REPORT/);
});

test('original motion guide drives timing descriptions and a style change preserves picture timing', () => {
  const guided={...project,cues:project.cues.map(c=>({...c,energy:50})),motionGuide:{version:1,sourceSha256:'a'.repeat(64),videoDuration:24,intervalSeconds:.25,
    points:Array.from({length:96},(_,i)=>({time:i/4,energy:i<32?.05:i<64?.95:.1}))}};
  const timeline=pictureMusicTimeline(guided);
  assert.match(timeline,/8-16s: climax, dense urgent pulse/);
  assert.match(timeline,/16-24s: release/);
  assert.equal(pictureMusicTimeline({...guided,style:'guofeng'}),timeline);
  for(const provider of ['suno','yue2'])assert.ok(buildMusicPrompts(guided,provider).stylePrompt.includes(timeline));
});

test('all 30 cue intervals survive long style notes and both provider budgets', () => {
  const many={...project,duration:180,styleNote:'🎹'.repeat(800),cues:Array.from({length:30},(_,i)=>({...project.cues[i%3],start:i*6,end:(i+1)*6}))};
  for(const provider of ['suno','yue2']){
    const prompt=buildMusicPrompts(many,provider).stylePrompt;
    for(let i=0;i<30;i++)assert.ok(prompt.includes(`${i*6}-${(i+1)*6}s`));
    assert.ok(Array.from(prompt).length<=(provider==='suno'?MUSIC_STYLE_CODEPOINT_BUDGET:YUE_STYLE_CODEPOINT_BUDGET));
    assert.match(prompt,/117 BPM/);
    if(provider==='yue2')assert.match(prompt,/no vocals, no singing, no choir, no spoken words/);
  }
});

test('quality feedback is translated to bounded musical traits and never forwards raw errors or locations', () => {
  const result = buildMusicPrompts(project, 'yue2', {
    feedback: '重音平均误差 0.832 秒；时长不匹配 C:\\PRIVATE_PATH\\a.wav; server secret=PRIVATE_SECRET; dynamic energy',
  });
  assert.match(result.stylePrompt, /clear rhythmic accents/);
  assert.match(result.stylePrompt, /distinct dynamic contrast/);
  assert.match(result.stylePrompt, /concise complete phrasing with a resolved final cadence/);
  assert.doesNotMatch(result.stylePrompt, /0\.832|PRIVATE|server|secret|平均误差|retry/i);
  assert.equal(buildMusicPrompts(project, 'yue2', { feedback: 'PRIVATE_UNKNOWN_ERROR' }).stylePrompt,
    buildMusicPrompts(project, 'yue2').stylePrompt);
});

test('every submitted prompt keeps complementary ensemble roles even with a crowded timeline', () => {
  const many = { ...project, duration: 180, styleNote: '🎹'.repeat(800),
    cues: Array.from({ length: 30 }, (_, i) => ({ ...project.cues[i % 3], start: i * 6, end: (i + 1) * 6 })) };
  for (const provider of ['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const prompt = buildMusicPrompts(many, provider).stylePrompt;
    assert.match(prompt, /cohesive ensemble orchestration/);
    assert.match(prompt, /complementary melodic, harmonic and rhythmic roles/);
    assert.match(prompt, /one continuous melodic theme/);
    assert.match(prompt, /resolved ending/);
    assert.ok(prompt.includes(pictureMusicTimeline(many)));
    assert.ok(Array.from(prompt).length <= (provider === 'suno' ? MUSIC_STYLE_CODEPOINT_BUDGET : YUE_STYLE_CODEPOINT_BUDGET));
    if (provider !== 'suno') assert.match(prompt, /no vocals, no singing, no choir, no spoken words/);
  }
});

test('company prompts retain a long visual identity and full ensemble on quality retries', () => {
  const profile = { ...historicalProfile,
    stylePrompt: 'Chinese historical strategy underscore, restrained martial tension and solemn resolve; one coherent pentatonic musical language. '.repeat(3).slice(0, 360),
    instruments: ['Guqin phrases with spacious melodic breathing', 'Low-register erhu supporting the expressive melodic theme',
      'Pipa figures providing complementary rhythmic motion', 'Chinese war drums building a measured martial foundation', 'Low strings supporting sustained restrained harmonic tension'],
    mood: ['Restrained martial tension', 'Strategic vigilance', 'Solemn resolve', 'Elegiac grandeur'],
    avoid: ['Western brass fanfares and triumphant major-key marches', 'Festive folk flourishes that conflict with the visual mood',
      'Electronic dance drops and bright pop backbeats', 'Rock guitar riffs that change the historical identity', 'Unrelated instrumental solos that interrupt the shared theme'],
  };
  const input = { ...project, style: 'guofeng', musicDirection: profile.directionId, musicProfile: profile,
    styleNote: 'Keep this historical visual identity and make the ensemble feel unified. '.repeat(5).slice(0, 360) };
  const original = JSON.stringify(input);
  for (const provider of ['yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const initial = buildMusicPrompts(input, provider).stylePrompt;
    const retry = buildMusicPrompts(input, provider, { feedback: '重音和时长、能量未通过' }).stylePrompt;
    for (const prompt of [initial, retry]) {
      for (const field of [profile.stylePrompt, ...profile.instruments, ...profile.mood, ...profile.avoid.map(term => `avoid ${term}`)]) assert.ok(prompt.includes(field), `${provider} lost ${field}`);
      assert.ok(prompt.includes(pictureMusicTimeline(input)));
      assert.match(prompt, /no vocals, no singing, no choir, no spoken words/);
      assert.match(prompt, /cohesive ensemble orchestration/);
      assert.ok(Array.from(prompt).length <= YUE_STYLE_CODEPOINT_BUDGET);
    }
    assert.match(retry, /clear rhythmic accents/);
    assert.match(retry, /distinct dynamic contrast/);
  }
  assert.equal(JSON.stringify(input), original);
  assert.ok(Array.from(buildMusicPrompts(input, 'suno').stylePrompt).length <= MUSIC_STYLE_CODEPOINT_BUDGET);
});

test('Suno instrumental fields do not get invented lyric or time tags; arrangement mode preserves reference intent', () => {
  const plain = buildMusicPrompts(project, 'suno');
  const arranged = buildMusicPrompts(project, 'suno', { mode: 'arrange-draft', scoreAbc: '% intro\n% outro\n' });
  assert.equal(arranged.lyrics, '');
  assert.doesNotMatch(arranged.stylePrompt, /\[.*?\]/);
  assert.doesNotMatch(arranged.stylePrompt, /vocals|singing|choir|spoken words/);
  assert.match(buildMusicPrompts(project, 'yue2').stylePrompt, /no vocals, no singing, no choir, no spoken words/);
  assert.match(arranged.stylePrompt, /retain the reference melody and phrasing/);
  assert.doesNotMatch(plain.stylePrompt, /retain the reference melody/);
});

test('YuE2 section-only lyrics mirror actual native ABC comments without inventing or reordering them', () => {
  const abc = 'X:1\n% intro\nV: Vocal\n"C"z32|\n% verse\n% pre-chorus\n% chorus\n% verse\n% interlude\n% bridge\n% instrumental\n% outro\n% Unsupported Time 5 seconds\nw: forbidden sung text\n';
  const expected = '[Intro]\n\n[Verse]\n\n[Pre-Chorus]\n\n[Chorus]\n\n[Verse]\n\n[Interlude]\n\n[Bridge]\n\n[Instrumental]\n\n[Outro]';
  assert.equal(yueInstrumentalSections(abc), expected);
  assert.equal(buildMusicPrompts(project, 'yue2', { scoreAbc: abc }).lyrics, expected);
  assert.equal(yueInstrumentalSections('x'.repeat(256 * 1024 + 1)), '');
  assert.equal(yueInstrumentalSections('% unsupported\nnot a score'), '');
});

test('Suno and YuE2 keep separate native fields without nested model templates', () => {
  const abc = 'X:1\n% intro\n% verse\n% outro\n';
  for (const input of [project, narrativeProject]) {
    const suno = buildMusicPrompts(input, 'suno', { mode: 'arrange-draft', scoreAbc: abc });
    const yue = buildMusicPrompts(input, 'yue2', { scoreAbc: abc });
    assert.equal(suno.lyrics, '');
    assert.doesNotMatch(suno.stylePrompt, /no vocals|no singing|no choir|no spoken words|Picture accents at/);
    assert.match(suno.stylePrompt, /retain the reference melody and phrasing/);
    assert.equal(yue.lyrics, '[Intro]\n\n[Verse]\n\n[Outro]');
    assert.match(yue.stylePrompt, /no vocals, no singing, no choir, no spoken words/);
    assert.match(yue.stylePrompt, /Picture accents at/);
    for (const output of [suno, yue]) assert.doesNotMatch(output.stylePrompt, /\[Tags\]|\[Lyrics\]|\[Verse\]|Global Metadata:|Vocal Details:/);
    assert.deepEqual(buildMusicPrompts(input, 'yue2', { mode: 'arrange-draft', scoreAbc: abc }), yue,
      'Suno audio arrangement mode must not become a YuE2 instruction');
  }
});

test('company providers never inherit Suno audio arrangement mode', () => {
  for (const provider of ['yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    assert.deepEqual(buildMusicPrompts(narrativeProject, provider, { mode: 'arrange-draft' }), buildMusicPrompts(narrativeProject, provider));
  }
});

test('energy routes describe different musical arcs and invalid measurements never form model commands', () => {
  const building = buildMusicPrompts({ ...project, cues: project.cues.map((cue, index) => ({ ...cue, energy: [20, 40, 90][index] })) }, 'suno');
  assert.match(building.stylePrompt, /gradual crescendo toward the final section/);
  const stable = buildMusicPrompts({ ...project, cues: project.cues.map(cue => ({ ...cue, energy: 50 })) }, 'suno');
  assert.match(stable.stylePrompt, /subtle variations/);
  assert.notEqual(stable.stylePrompt, building.stylePrompt);
  const invalid = buildMusicPrompts({ ...project, bpm: NaN, cues: [], hitPoints: [NaN, Infinity, -1] }, 'yue2');
  assert.match(invalid.stylePrompt, /96 BPM/);
  assert.doesNotMatch(invalid.stylePrompt, /NaN|Infinity/);
  assert.throws(() => buildMusicPrompts(project, 'unsupported'), /不支持/);
});

const narrativeProject = {
  ...project, scoringMode: 'narrative',
  cues: project.cues.map((cue, i) => ({ ...cue, energy: 65,
    narrative: { mood: ['joyful', 'suspenseful', 'sad'][i], tension: [20, 88, 42][i], transition: i === 1 ? 'sudden' : 'gradual' } })),
};

test('standard scoring is byte-identical with an absent or explicit standard mode and ignores unused narrative controls', () => {
  const fixture = { style: 'epic', bpm: 120, intensity: 60, duration: 12,
    cues: [{ id: 'A01', start: 0, end: 12, label: 'test', emotion: 'test', energy: 60, description: 'test' }], hitPoints: [],
    motionGuide: { version: 1, sourceSha256: 'a'.repeat(64), videoDuration: 12, intervalSeconds: .25,
      points: Array.from({ length: 48 }, (_, i) => ({ time: i / 4, energy: .65 })) } };
  for (const provider of ['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const legacy = buildMusicPrompts(fixture, provider);
    assert.deepEqual(buildMusicPrompts({ ...fixture, scoringMode: 'standard' }, provider), legacy);
    assert.deepEqual(buildMusicPrompts({ ...fixture, scoringMode: 'standard', cues: fixture.cues.map(cue => ({ ...cue, narrative: { bad: true } })) }, provider), legacy);
  }
});

test('equal-energy narrative cues produce different emotional directions without a forced global climax', () => {
  const original = JSON.stringify(narrativeProject);
  for (const provider of ['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const result = buildMusicPrompts(narrativeProject, provider);
    assert.ok(result.stylePrompt.includes(`Timeline: ${narrativeCueTimeline(narrativeProject, provider === 'suno')}.`));
    for (const mood of ['joyful', 'suspenseful', 'sad']) assert.ok(result.stylePrompt.includes(mood));
    assert.doesNotMatch(result.stylePrompt, /majestic and triumphant|central dynamic peak|gradual crescendo toward the final section|gentle release after the climax|subtle variations in texture/i);
    assert.match(result.stylePrompt, provider === 'suno' ? /one theme and tonal center/ : /one continuous melodic theme/);
    if (provider !== 'suno') assert.match(result.stylePrompt, /shared tonal center/);
    assert.match(result.stylePrompt, /continuous groove/);
    assert.match(result.stylePrompt, /natural opening and resolved ending/);
    if (provider === 'suno') assert.doesNotMatch(result.stylePrompt, /vocals|singing|choir|spoken words|\[.*?\]/);
    else {
      assert.match(result.stylePrompt, /no vocals, no singing, no choir, no spoken words/);
      assert.match(result.stylePrompt, /6\.37, 12\.83, 20\.29s/);
    }
    const changed = { ...narrativeProject, cues: narrativeProject.cues.map(cue => ({ ...cue, narrative: { ...cue.narrative, mood: 'ominous' } })) };
    assert.notEqual(buildMusicPrompts(changed, provider).stylePrompt, result.stylePrompt);
  }
  assert.equal(JSON.stringify(narrativeProject), original);
});

test('narrative identity keeps musical vocabulary and instrument families without profile or user prose locking the whole mood', () => {
  const input = { ...narrativeProject, musicDirection: 'cinematic-epic',
    styleNote: 'Always triumphant with joyful strings; no electric guitar. Never suspenseful throughout.',
    musicProfile: { directionId: 'cinematic-epic', baseStyle: 'epic',
      stylePrompt: 'Celtic fantasy chamber score, majestic and triumphant throughout; never sad',
      instruments: ['heroic French horn', 'mournful violin', 'playful harp', 'Santoor', 'Mellotron flute'], mood: ['majestic', 'triumphant'], avoid: ['EDM drops'] } };
  for (const provider of ['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const result = buildMusicPrompts(input, provider);
    const identity = result.stylePrompt.split('Timeline:')[0];
    for (const term of ['Celtic', 'fantasy', 'chamber', 'French horn', 'violin', 'harp', 'Santoor', 'Mellotron flute']) assert.ok(identity.includes(term));
    assert.doesNotMatch(identity, /majestic|triumphant|mournful|playful|joyful|suspenseful|throughout|never sad|central dynamic peak/i);
    assert.match(identity, /avoid electric guitar/);
    assert.ok(result.stylePrompt.includes(narrativeCueTimeline(input, provider === 'suno')));
  }
});

test('Suno compact narrative keeps every mood, tension and transition alongside the complete core identity', () => {
  const moods = ['joyful', 'suspenseful', 'heroic', 'sad', 'calm', 'ominous', 'resolved', 'neutral'];
  const input = { ...narrativeProject, duration: 72, styleNote: 'triumphant '.repeat(100),
    cues: Array.from({ length: 12 }, (_, i) => ({ ...project.cues[0], start: i * 6, end: (i + 1) * 6,
      narrative: { mood: moods[i % moods.length], tension: i * 8, transition: i % 2 ? 'sudden' : 'gradual' } })) };
  const result = buildMusicPrompts(input, 'suno', { mode: 'arrange-draft' });
  assert.ok(result.stylePrompt.includes(narrativeCueTimeline(input, true)));
  for (let i = 0; i < input.cues.length; i++) {
    const cue = input.cues[i];
    assert.ok(result.stylePrompt.includes(`${i * 6}-${(i + 1) * 6}s ${cue.narrative.mood} tension${cue.narrative.tension} ${cue.narrative.transition}`));
  }
  for (const term of ['orchestral film score', 'brass', 'strings', 'timpani', 'retain the reference melody and phrasing']) assert.ok(result.stylePrompt.includes(term));
  assert.ok(Array.from(result.stylePrompt).length <= MUSIC_STYLE_CODEPOINT_BUDGET);
});

test('neutral Chinese user genres and unusual instrument descriptions survive without a global emotional instruction', () => {
  const input = { ...narrativeProject,
    styleNote: '蒸汽朋克华尔兹，手摇风琴与八音盒的齿轮质感，琴弦刮奏和竹制击打，后摇的空间感；全程热血胜利，悲伤的钢琴',
  };
  for (const provider of ['suno', 'yue2']) {
    const result = buildMusicPrompts(input, provider);
    for (const term of ['蒸汽朋克华尔兹', '手摇风琴与八音盒的齿轮质感', '琴弦刮奏和竹制击打', '后摇的空间感', '钢琴']) assert.ok(result.stylePrompt.includes(term));
    assert.doesNotMatch(result.stylePrompt, /全程热血胜利|悲伤的钢琴/);
    assert.ok(result.stylePrompt.includes(narrativeCueTimeline(input, provider === 'suno')));
    assert.ok(Array.from(result.stylePrompt).length <= (provider === 'suno' ? MUSIC_STYLE_CODEPOINT_BUDGET : YUE_STYLE_CODEPOINT_BUDGET));
  }
});

test('negative instrument directions remain exclusions when narrative identity is extracted', () => {
  const input = { ...narrativeProject, style: 'guofeng', musicDirection: 'chinese-historical',
    musicProfile: { ...historicalProfile, stylePrompt: 'Chinese chamber score, without brass', instruments: ['guqin', 'no piano'], avoid: ['violin'] } };
  const identity = buildMusicPrompts(input, 'yue2').stylePrompt.split('Timeline:')[0].split(', ');
  for (const term of ['brass', 'piano', 'violin']) {
    assert.ok(!identity.includes(term));
    assert.ok(identity.includes(`avoid ${term}`));
  }
  assert.ok(identity.includes('guqin'));
});

test('narrative exclusions keep the specific trait instead of forbidding its entire instrument or genre', () => {
  const avoid = ['Western brass fanfares', 'Playful folk flourishes', 'Rock guitar riffs'];
  const input = { ...narrativeProject, style: 'guofeng', musicDirection: 'chinese-historical',
    cues: [{ ...narrativeProject.cues[0], end: 24 }], musicProfile: { ...historicalProfile,
      stylePrompt: 'Chinese acoustic folk score', instruments: ['guqin', 'acoustic guitar'], avoid } };
  for (const provider of ['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const identity = buildMusicPrompts(input, provider).stylePrompt.split('Timeline:')[0].split(', ');
    for (const trait of avoid) assert.ok(identity.includes(`avoid ${trait}`));
    for (const broader of ['Western', 'brass', 'folk', 'Rock', 'guitar']) assert.ok(!identity.includes(`avoid ${broader}`));
    assert.ok(identity.includes('folk'));
    assert.ok(identity.includes('acoustic guitar'));
  }
});

test('all sectional controls affect the actual prompt while sharing one theme and cultural ensemble', () => {
  const arrangement = { style: 'martial', lead: 'plucked', groove: 'half-time', articulation: 'short' };
  const input = { ...narrativeProject, style: 'guofeng', musicDirection: 'chinese-historical',
    musicProfile: { ...historicalProfile, instruments: ['Pipa', 'Xiao flute'] }, cues: [{ ...narrativeProject.cues[0], end: 24,
    narrative: { mood: 'suspenseful', tension: 65, transition: 'gradual', arrangement } }] };
  for (const provider of ['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const prompt = buildMusicPrompts(input, provider);
    assert.match(prompt.stylePrompt, /shared cultural ensemble/);
    assert.match(prompt.stylePrompt, /half-time/);
    assert.match(prompt.stylePrompt, provider === 'suno' ? /one theme/ : /one continuous melodic theme/);
    for (const [field, value] of Object.entries({ style: 'lyrical', lead: 'wind', groove: 'flowing', articulation: 'sustained' })) {
      const changed = { ...input, cues: input.cues.map(cue => ({ ...cue,
        narrative: { ...cue.narrative, arrangement: { ...arrangement, [field]: value } } })) };
      const next = buildMusicPrompts(changed, provider);
      assert.notEqual(next.stylePrompt, prompt.stylePrompt, `${provider}: ${field} disappeared before submission`);
      assert.notEqual(next.arrangementNotes, prompt.arrangementNotes);
    }
  }
});

test('each scene binds its lead to the current actual palette, with no invented missing instrument', () => {
  const input = { ...narrativeProject, style: 'guofeng', musicDirection: 'chinese-historical',
    musicProfile: { ...historicalProfile, instruments: ['Guqin', 'Pipa', 'Low-register erhu', 'Xiao flute', 'Chinese war drums'] },
    cues: narrativeProject.cues.map((cue, i) => ({ ...cue, narrative: { ...cue.narrative,
      arrangement: { style: ['driving', 'lyrical', 'resolving'][i], lead: ['plucked', 'bowed', 'wind'][i],
        groove: ['driving', 'flowing', 'suspended'][i], articulation: 'mixed' } } })) };
  for (const provider of ['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const prompt = buildMusicPrompts(input, provider);
    const timeline = prompt.stylePrompt.split('Timeline:')[1];
    for (const [start, end, instrument] of [[0, 8, 'Pipa'], [8, 16, 'Low-register erhu'], [16, 24, 'Xiao flute']]) {
      const from = timeline.indexOf(`${start}-${end}s`), next = timeline.indexOf(`${end}-`, from + 1);
      const section = timeline.slice(from, next < 0 ? undefined : next);
      assert.ok(section.includes(provider === 'suno' ? `lead ${instrument}` : `lead instrument: ${instrument}`), `${provider}: ${start}s actual lead missing`);
      assert.ok(prompt.arrangementNotes.includes(`lead instrument: ${instrument}`));
    }
    const missing = { ...input, cues: [{ ...input.cues[0], end: 24,
      narrative: { ...input.cues[0].narrative, arrangement: { ...input.cues[0].narrative.arrangement, lead: 'piano' } } }] };
    assert.throws(() => buildMusicPrompts(missing, provider), /主奏.*当前音乐风格.*重新分析/);
    const changedStyle = { ...input, style: 'epic', musicDirection: 'cinematic-epic' };
    assert.throws(() => buildMusicPrompts(changedStyle, provider), /主奏.*当前音乐风格.*重新分析/);
    assert.deepEqual(input.musicProfile.instruments, ['Guqin', 'Pipa', 'Low-register erhu', 'Xiao flute', 'Chinese war drums']);
  }
});

test('long narrative timelines keep all sections without an invented character budget', () => {
  const input = { ...narrativeProject, duration: 180,
    cues: Array.from({ length: 30 }, (_, i) => ({ ...project.cues[0], start: i * 6, end: (i + 1) * 6,
      narrative: { mood: 'suspenseful', tension: 88, transition: 'sudden' } })) };
  const suno = buildMusicPrompts(input, 'suno');
  for (const cue of input.cues) assert.ok(suno.stylePrompt.includes(`${cue.start}-${cue.end}s`));
  for (const provider of ['yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const result = buildMusicPrompts(input, provider);
    assert.ok(result.stylePrompt.includes(narrativeCueTimeline(input)));
    assert.ok(Array.from(result.stylePrompt).length <= YUE_STYLE_CODEPOINT_BUDGET);
  }
  const crowded = { ...input, cues: Array.from({ length: 90 }, (_, i) => ({ ...input.cues[0], start: i * 2, end: (i + 1) * 2 })) };
  const complete=buildMusicPrompts(crowded, 'yue2');
  assert.ok(complete.stylePrompt.includes(narrativeCueTimeline(crowded)));
  assert.ok(complete.stylePrompt.length>6000);
});

test('narrative models retain native instrumental section formats and reject malformed supplied emotions', () => {
  const abc = '% intro\n% verse\n% interlude\n% outro\n';
  assert.equal(buildMusicPrompts(narrativeProject, 'yue2', { scoreAbc: abc }).lyrics, '[Intro]\n\n[Verse]\n\n[Interlude]\n\n[Outro]');
  const minimax = buildMusicPrompts(narrativeProject, 'minimax-music3');
  assert.match(minimax.stylePrompt, /^Global Metadata:/);
  assert.match(minimax.stylePrompt, /\bTimeline\s*:/);
  assert.equal(minimax.lyrics, '[Intro]\n\n[Instrumental]\n\n[Outro]');
  assert.throws(() => buildMusicPrompts({ ...narrativeProject, cues: [{ ...narrativeProject.cues[0], narrative: { mood: 'heroic', tension: NaN, transition: 'gradual' } }] }, 'suno'), /叙事/);
});
