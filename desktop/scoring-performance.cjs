'use strict';

// Musical facts shared by the adapters; each provider still owns its caption
// syntax, metadata fields and instrumental section tags. Source method:
// skills/ai-video-scoring-prompts/references/capabilities/write-scoring-prompt.md
const clean = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
function musicalPerformance(value) {
  const text = clean(value).split(/主奏在声音参考|画面证据|不确定|Picture evidence:|Uncertainty:/i)[0]
    .replace(/^本段编配[：:]\s*/, '').trim();
  if (!/[\u3400-\u9fff]/.test(text)) return text;
  const terms = [
    [/无鼓|撤鼓|鼓退出|不加鼓|不追加鼓/, 'Percussion rests.'],
    [/悬停|悬置/, 'Suspended pulse with sustained harmony.'],
    [/低音持续|持续低音|低音踏板/, 'A sustained low pedal anchors the harmony.'],
    [/附点|马蹄/, 'Dotted rhythmic figures.'],
    [/半拍|半速/, 'Heavy half-time accents.'],
    [/切分|错位重音/, 'Syncopated accents.'],
    [/滚奏|短滚/, 'Short rolls with rhythmic breathing space.'],
    [/短音|细分|断奏/, 'Articulate short-note figures and rhythmic subdivisions.'],
    [/长音|长线|长乐句|连奏/, 'Long expressive melodic phrases.'],
    [/稀疏|留白/, 'Sparse sustained texture with space between phrases.'],
    [/问答|呼应|应答/, 'Instrumental call and response.'],
    [/终止|主音|收束/, 'Resolve the motif with a complete tonic cadence.'],
  ];
  return terms.filter(([pattern]) => pattern.test(text)).map(([, english]) => english).join(' ');
}

function harmonicIntent(cue) {
  const mood = clean(cue.narrative?.mood) || clean(cue.emotion);
  if (/suspense|ominous|tense|悬疑|戒备|隐忍|不安|紧张|压力/i.test(mood))
    return 'Harmonic tension: a sustained low pedal, sparse suspensions and restrained dissonance.';
  if (/sad|sorrow|solemn|悲|苍凉/i.test(mood))
    return 'Long lower-register phrases and restrained harmonic suspensions carry the emotion.';
  if (/joyful|playful|愉悦|欢乐|轻快/i.test(mood))
    return 'Light articulation, open upper-register voicings and buoyant harmonic motion.';
  if (/resolved|reflective|释然|平静|余韵|收束/i.test(mood))
    return 'Let harmonic tension settle into the established tonal center.';
  return '';
}

function cueAccentInstruction(plan, cue) {
  const hits = [...new Set((Array.isArray(plan.hitPoints) ? plan.hitPoints : [])
    .filter(time => Number.isFinite(time) && time >= cue.start && time < cue.end))].sort((a,b)=>a-b);
  if (!hits.length) return '';
  const times = hits.map(time=>`${Number(time.toFixed(3))}s`).join(', ');
  const suspended = cue.narrative?.arrangement?.groove === 'suspended'
    || /percussion rests|suspended pulse/i.test(musicalPerformance(cue.description));
  return `At ${times}, ${suspended
    ? 'shape a brief harmonic swell; percussion remains silent'
    : 'place a coordinated accent within the existing instrumental phrase; keep the pulse and melody connected'}.`;
}

module.exports = { musicalPerformance, harmonicIntent, cueAccentInstruction };
