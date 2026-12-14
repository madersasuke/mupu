'use strict';
const { musicalPerformance, harmonicIntent, cueAccentInstruction } = require('./scoring-performance.cjs');
const clean = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const list = value => Array.isArray(value) ? value.map(clean).filter(Boolean) : [];

function moodFor(cue) {
  const value = clean(cue.narrative?.mood) || clean(cue.emotion);
  if (!/[\u3400-\u9fff]/.test(value)) return value;
  if (/悬疑|戒备|隐忍|不安|紧张|压力/.test(value)) return 'tense';
  if (/战意|雄壮|热血|激昂|力量|紧迫/.test(value)) return 'determined';
  if (/坚毅|苍凉|悲壮/.test(value)) return 'solemn';
  if (/愉悦|欢乐|轻快/.test(value)) return 'playful';
  if (/释然|平静|余韵|舒展|收束/.test(value)) return 'reflective';
  if (/悲伤|哀伤/.test(value)) return 'sorrowful';
  return '';
}

// ACE's Caption describes the sound; Lyrics carries concise structural tags.
// BPM/key/meter/duration belong to TextEncodeAceStepAudio1.5's native fields.
// https://github.com/ace-step/ACE-Step-1.5/blob/main/docs/en/Tutorial.md
function aceScoreCaption(input) {
  const plan = input.plan || {}, profile = plan.musicProfile || {};
  const cues = (plan.cues?.length ? plan.cues : [{start: 0, end: input.videoDuration, energy: 50}]).map(cue => {
    if (!cue || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 0 || cue.start >= input.videoDuration || cue.end <= cue.start || cue.end > input.videoDuration + .05) throw new Error('ACE 画面配乐段落时间无效。');
    return {...cue, energy: Math.max(0, Math.min(100, Number.isFinite(cue.energy) ? cue.energy : 50))};
  }).sort((a, b) => a.start - b.start);
  const mood = [...list(profile.mood), ...cues.map(moodFor)].join(', ');
  const direction = clean(profile.stylePrompt) || clean(String(input.prompt || '').split(/(?:Actual score )?Timeline\s*[:(]|时间线\s*[:：]/i)[0]);
  const user = clean(plan.styleNote);
  const positiveUser = user.replace(/(?:no|not|without|avoid|exclude)[^.;。；]*|(?:不要|避免|禁止)[^。；]*/gi, '');
  const explicitlyBright = /cheerful|joyful|playful|festive|celebrat|bright|欢快|愉悦|喜庆|轻快/i.test(positiveUser);
  const solemnBattle = /Three Kingdoms|battlefield|historical war|三国|战场/i.test(direction)
    && /solemn|somber|dark|tense|tension|tragic|肃杀|沉重|苍凉|紧张|隐忍|战意/i.test(mood + ' ' + user) && !explicitlyBright;
  const tone = value => solemnBattle ? value.replace(/heroic/gi, 'resolute').replace(/soaring full string theme/gi, 'intense bowed-string theme').replace(/galloping/gi, 'heavy').replace(/warm horn/gi, 'dark horn') : value;
  const tags = ['[Instrumental]'];
  const structure = cues.map((cue, index) => {
    const previous = cues[index - 1], arrangement = cue.narrative?.arrangement || {};
    const section = index === 0 ? 'Intro' : index === cues.length - 1 ? 'Outro'
      : cue.energy >= 75 ? 'Chorus' : previous.energy - cue.energy >= 12 ? 'Breakdown'
      : cue.energy - previous.energy >= 10 ? 'Pre-Chorus' : 'Verse';
    // One short performance qualifier, no prose or numeric instructions in lyrics.
    const qualifier = moodFor(cue).split(',')[0].replace(/[^a-z -]/gi, '').trim().slice(0, 24);
    const tag = `[${section}${qualifier ? ` - ${tone(qualifier)}` : ''}]`;
    if (tags.at(-1) !== tag) tags.push(tag);
    const parts = [musicalPerformance(cue.description)];
    if (!parts[0]) {
      parts.push(section === 'Chorus' ? 'Full ensemble develops the lead theme over moving inner voices and bass.'
        : section === 'Pre-Chorus' ? 'Add an answering instrument and tighten rhythmic subdivisions.'
        : section === 'Breakdown' ? 'Withdraw fast percussion; broaden the melody over sustained harmony.'
        : section === 'Outro' ? 'Resolve the recurring motif; release percussion and let the final chord resonate.'
        : section === 'Intro' ? 'Introduce the recurring motif with room for the ensemble to develop.'
        : 'Develop expressive melodic phrases with complementary accompaniment.');
      const points = (plan.motionGuide?.points || []).filter(p => Number.isFinite(p.energy) && p.time >= cue.start && p.time < cue.end);
      if (points.length && points.reduce((sum, p) => sum + p.energy, 0) / points.length > .65 && arrangement.groove !== 'suspended') parts.push('Interlocking rhythmic figures with short fills and rests.');
    }
    if (clean(arrangement.lead)) parts.push(`${clean(arrangement.lead)} carries the lead.`);
    if (arrangement.groove === 'suspended') parts.push('Suspend regular drum attacks.');
    else if (clean(arrangement.groove)) parts.push(`${clean(arrangement.groove)} pulse.`);
    if (clean(arrangement.articulation)) parts.push(clean(arrangement.articulation));
    if (clean(cue.narrative?.transition)) parts.push(`${clean(cue.narrative.transition)} transition.`);
    parts.push(harmonicIntent(cue), cueAccentInstruction(plan, cue));
    return {start: cue.start, end: Math.min(cue.end, input.videoDuration), section, description: tone(parts.filter(Boolean).join(' '))};
  });
  if (!/^\[Outro/.test(tags.at(-1))) tags.push('[Outro]');
  const ensemble = list(profile.instruments).join('; ');
  const caption = [
    solemnBattle ? 'Dark, grave Chinese historical battlefield instrumental. Solemn, tragic and resolute, with heavy martial tension; the powerful passages remain fierce and weighty.' : direction,
    ensemble ? `Instrumentation: ${ensemble}.` : '',
    'Video underscore with one recurring theme. Keep instrumental roles inside the specified palette; shape phrases, register and articulation around the changing scene emotion.',
    user ? `Musical direction: ${tone(user)}` : '',
    !solemnBattle && mood ? `Atmosphere: ${mood}.` : '',
    solemnBattle ? 'Grounded bass pedals, expressive sustained parts and tense suspended harmony within the specified ensemble. Drum accents follow the cue instructions, with rests and brief rolls where appropriate. Wide dynamic depth and connected orchestral phrasing.' : 'A coherent recurring theme, complementary instrumental registers, evolving accompaniment and expressive dynamics. Clear, spacious production.',
    ...structure.map(part => `${part.section}: ${part.description}`),
    list(profile.avoid).length ? `Exclude: ${list(profile.avoid).join(', ')}.` : '',
    'Pure instrumental throughout, no vocals, choir, humming or speech. Complete the theme with a resolved cadence, then leave room for its natural final resonance inside the ending phrase.',
  ].filter(Boolean).join('\n');
  return {caption, lyrics: tags.join('\n\n'), structure, policy: solemnBattle ? 'solemn-battlefield' : 'project-musical-direction'};
}
module.exports = {aceScoreCaption};
