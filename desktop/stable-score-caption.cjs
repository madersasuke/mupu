'use strict';
const { musicalPerformance, harmonicIntent, cueAccentInstruction } = require('./scoring-performance.cjs');

// Musical arrangement, not a second copy of the visual analysis. Motion changes
// articulation/density; it must not erase the scene's emotional energy.
const clean = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const list = value => Array.isArray(value) ? value.map(clean).filter(Boolean).join(', ') : '';
const time = value => String(Number(value.toFixed(2)));
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const emotions = [
  [/悬疑|戒备|隐忍|不安|紧张|压力/, 'tense, restrained'],
  [/战意|雄壮|热血|激昂|力量|紧迫/, 'urgent, determined'],
  [/坚毅|苍凉|悲壮/, 'resolute, solemn'],
  [/愉悦|欢乐|轻快/, 'bright, playful'],
  [/释然|平静|余韵|舒展|收束/, 'settled, reflective'],
  [/悲伤|哀伤/, 'sorrowful'],
];
function mood(cue) {
  if (clean(cue.narrative?.mood)) return clean(cue.narrative.mood);
  const source = clean(cue.emotion);
  if (!/[\u3400-\u9fff]/.test(source)) return source;
  return emotions.filter(([pattern]) => pattern.test(source)).map(([, word]) => word).slice(0, 2).join(', ');
}
function stableScoreCaption(input) {
  const plan = input.plan || {}, profile = plan.musicProfile || {};
  const source = Array.isArray(plan.cues) && plan.cues.length ? plan.cues : [{ start: 0, end: input.videoDuration, energy: 50 }];
  const cues = source.map(cue => {
    if (!cue || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 0 || cue.start >= input.videoDuration || cue.end <= cue.start || cue.end > input.videoDuration + .05) throw new Error('画面配乐段落时间无效。');
    return { ...cue, end: Math.min(cue.end, input.videoDuration), energy: clamp(Number.isFinite(cue.energy) ? cue.energy : 50, 0, 100) };
  }).sort((a, b) => a.start - b.start);
  const points = Array.isArray(plan.motionGuide?.points) ? plan.motionGuide.points.filter(p => Number.isFinite(p?.time) && Number.isFinite(p.energy)) : [];
  const peak = Math.max(...cues.map(c => c.energy));
  const timeline = cues.map((cue, index) => {
    const previous = cues[index - 1], arrangement = cue.narrative?.arrangement || {};
    const final = index === cues.length - 1;
    const parts = [mood(cue)];
    // Authored performance instructions take precedence over generic dynamics.
    const performance = musicalPerformance(cue.description);
    if (performance) parts.push(performance);
    else {
      if (!index) parts.push('introduce the recurring theme');
      if (cue.energy >= 70 && cue.energy === peak) parts.push('main ensemble climax, lead theme over independent moving accompaniment and bass');
      else if (previous && cue.energy - previous.energy >= 10) parts.push('build momentum; add an answering voice and rhythmic detail');
      else if (previous && previous.energy - cue.energy >= 12) parts.push('release tension; broaden the melody and reduce percussion');
      else parts.push(cue.energy >= 60 ? 'develop the theme with layered accompaniment' : 'expressive melodic phrases over sustained harmony');
      const motion = points.filter(p => p.time >= cue.start && p.time < cue.end);
      if (motion.length > 1 && arrangement.groove !== 'suspended') {
        const first = motion.slice(0, Math.ceil(motion.length / 2));
        const last = motion.slice(Math.floor(motion.length / 2));
        const mean = ps => ps.reduce((s, p) => s + clamp(p.energy, 0, 1), 0) / ps.length;
        if (mean(last) - mean(first) > .12) parts.push('tighten rhythmic subdivisions toward the section end');
        else if (mean(first) - mean(last) > .12) parts.push('open the phrasing, keep harmonic momentum');
        else if (mean(motion) > .65) parts.push('interlocking rhythmic figures with short fills and rests');
      }
    }
    if (arrangement.groove === 'suspended') parts.push('suspended pulse, sustained texture, no regular drum attacks');
    else if (clean(arrangement.groove)) parts.push(`${clean(arrangement.groove)} groove`);
    if (clean(arrangement.lead)) parts.push(`${clean(arrangement.lead)} lead`);
    if (clean(arrangement.style)) parts.push(`${clean(arrangement.style)} arrangement`);
    if (clean(arrangement.articulation)) parts.push(clean(arrangement.articulation));
    if (clean(cue.narrative?.transition)) parts.push(`${clean(cue.narrative.transition)} musical transition`);
    parts.push(harmonicIntent(cue), cueAccentInstruction(plan, cue));
    if (final) parts.push('complete final tonic cadence before the final resonance; percussion ends, final chord resonates naturally within this interval');
    return `${time(cue.start)}-${time(cue.end)}s: ${parts.filter(Boolean).join('; ')}.`;
  });
  // Legacy callers put a complete machine-generated timeline in prompt. The
  // canonical cues above replace that duplicate; keep its musical introduction.
  const introduction = clean(String(input.prompt || '').split(/(?:Actual score )?Timeline\s*[:(]|时间线\s*[:：]/i)[0]);
  const direction = clean(profile.stylePrompt) || introduction || 'Cinematic instrumental score';
  const instruments = list(profile.instruments), avoid = list(profile.avoid), moods = list(profile.mood);
  return [
    'Instrumental music.',
    direction,
    clean(plan.styleNote) ? `User direction: ${clean(plan.styleNote)}` : '',
    instruments ? `Ensemble: ${instruments}. Use this palette for the melodic lead, supporting harmony and answering counterline in complementary registers; bass and percussion follow the specified ensemble and cue instructions.` : '',
    moods ? `Mood: ${moods}.` : '',
    'Purpose: video underscore for an already edited picture. Keep the base pulse coherent; vary phrasing, articulation, harmony and instrumental density across the cues.',
    `Tempo: ${plan.bpm || 100} BPM.${clean(plan.keyscale) ? ` Key: ${clean(plan.keyscale)}.` : ''} Duration: ${time(input.videoDuration)} seconds.`,
    'One evolving theme with connected phrases, changing orchestral density and rhythmic gestures. Develop melodies and countermelodies; avoid a static repeating backing loop. Clear spacious mix, articulate attacks, expressive dynamics and natural acoustic depth.',
    `Timeline (seconds):\n${timeline.join('\n')}`,
    avoid ? `Exclude: ${avoid}.` : '',
    'Instrumental only; no voices, singing, spoken words, humming, choir or vocal samples. Continuous composition with a clear opening and a resolved ending, no abrupt cuts.',
  ].filter(Boolean).join('\n');
}
module.exports = { stableScoreCaption };
