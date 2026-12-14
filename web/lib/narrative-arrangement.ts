import { combineMotionAndCueEnergy, motionMusicEnergyAt, validateMotionMusicGuide, type MotionMusicGuide } from './motion-music-guide.ts';

export type ScoringMode = 'standard' | 'narrative';
export type NarrativeMood = 'joyful' | 'suspenseful' | 'heroic' | 'sad' | 'calm' | 'ominous' | 'resolved' | 'neutral';
export const NARRATIVE_ARRANGEMENT_STYLES = ['restrained', 'lyrical', 'driving', 'martial', 'suspense', 'resolving'] as const;
export const NARRATIVE_LEADS = ['ensemble', 'plucked', 'bowed', 'wind', 'piano', 'guitar', 'synth'] as const;
export const NARRATIVE_GROOVES = ['sparse', 'pulse', 'flowing', 'half-time', 'driving', 'suspended'] as const;
export const NARRATIVE_ARTICULATIONS = ['short', 'sustained', 'mixed'] as const;
export type NarrativeArrangementStyle = typeof NARRATIVE_ARRANGEMENT_STYLES[number];
export type NarrativeLead = typeof NARRATIVE_LEADS[number];
export type NarrativeGroove = typeof NARRATIVE_GROOVES[number];
export type NarrativeArticulation = typeof NARRATIVE_ARTICULATIONS[number];
export type NarrativeArrangementSpec = { style: NarrativeArrangementStyle; lead: NarrativeLead; groove: NarrativeGroove; articulation: NarrativeArticulation };
export type NarrativeCueArrangement = NarrativeArrangementSpec;
export type NarrativeCueSpec = { mood: NarrativeMood; tension: number; transition: 'gradual' | 'sudden'; arrangement?: NarrativeArrangementSpec };
const MOODS: readonly NarrativeMood[] = ['joyful', 'suspenseful', 'heroic', 'sad', 'calm', 'ominous', 'resolved', 'neutral'];
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
export function isNarrativeMood(value: unknown): value is NarrativeMood { return typeof value === 'string' && MOODS.includes(value as NarrativeMood); }

export function validateNarrativeArrangementSpec(value: unknown): NarrativeArrangementSpec | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('叙事编曲设置无效。');
  const descriptors = Object.getOwnPropertyDescriptors(value), fields = ['style', 'lead', 'groove', 'articulation'];
  if (Reflect.ownKeys(value).length !== fields.length || !fields.every(key => descriptors[key] && 'value' in descriptors[key])) throw new Error('叙事编曲需要完整的风格、主奏、律动和奏法，且不能包含未知字段。');
  const style = descriptors.style.value, lead = descriptors.lead.value, groove = descriptors.groove.value, articulation = descriptors.articulation.value;
  if (!NARRATIVE_ARRANGEMENT_STYLES.includes(style) || !NARRATIVE_LEADS.includes(lead) || !NARRATIVE_GROOVES.includes(groove) || !NARRATIVE_ARTICULATIONS.includes(articulation)) throw new Error('叙事编曲风格、主奏、律动或奏法无效。');
  return { style, lead, groove, articulation };
}

/** Undefined is the legacy cue shape; malformed supplied data must not silently
 * turn an intended emotional change into the default arrangement. */
export function validateNarrativeCueSpec(value: unknown): NarrativeCueSpec | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('叙事情绪设置无效。');
  const entries = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string' || !['mood', 'tension', 'transition', 'arrangement'].includes(key)) || !['mood', 'tension', 'transition'].every(key => entries[key] && 'value' in entries[key]) || (entries.arrangement && !('value' in entries.arrangement))) throw new Error('叙事情绪包含未知或缺失字段。');
  const mood = entries.mood.value, tension = entries.tension.value, transition = entries.transition.value;
  if (!isNarrativeMood(mood) || typeof tension !== 'number' || !Number.isFinite(tension) || tension < 0 || tension > 100 || !['gradual', 'sudden'].includes(transition)) throw new Error('叙事情绪、张力或转折方式无效。');
  const arrangement = validateNarrativeArrangementSpec(entries.arrangement?.value);
  return { mood, tension, transition, ...(arrangement ? { arrangement } : {}) };
}

type Cue = { start: number; end: number; energy?: number; narrative?: NarrativeCueSpec };
type NarrativeInput = { duration: number; bpm: number; seed: number; intensity: number; cues: Cue[]; motionGuide?: MotionMusicGuide };
type HarmonicPreset = { melodyRoot: number; scale: number[] };
export type NarrativePerformance = { mood: NarrativeMood; tension: number; energy: number; brightness: number; attackSeconds: number; gate: number; pad: number; bass: number; pulse: number; lead: number; density: number; arrangement?: NarrativeArrangementSpec };
export type NarrativeHarmony = { at: number; duration: number; notes: number[]; bassMidi: number; chordSymbol: string; performance: NarrativePerformance };
export type NarrativeNote = { at: number; duration: number; midi: number; velocity: number; attackSeconds: number; mood: NarrativeMood; cadence: boolean; lead?: NarrativeLead; articulation?: NarrativeArticulation; role?: 'theme' | 'cadence' };
export type NarrativePulse = { at: number; strength: number; dark: boolean; kind?: 'kick' | 'snare' | 'tick'; accent?: 'heavy' | 'light' };
export type NarrativeRoleEvent = { at: number; duration: number; role: 'harmony' | 'bass'; notes: number[]; energy: number; level: number; brightness: number };
export type NarrativeArrangement = { duration: number; bpm: number; tonicMidi: number; motif: readonly number[]; harmonies: NarrativeHarmony[]; notes: NarrativeNote[]; pulses: NarrativePulse[]; roles: NarrativeRoleEvent[]; resolveAt: number; limitations: string[] };

const TREATMENTS: Record<NarrativeMood, { zh: string; en: string; scale?: number[]; density: number; brightness: number; attackSeconds: number; gate: number; pad: number; bass: number; pulse: number; lead: number }> = {
  joyful: { zh: '同一调性中心的明亮和声，主题轻巧跳跃，短音与轻盈脉动。', en: 'bright same-tonic harmony, playful detached theme, light pulse', scale: [0, 2, 4, 5, 7, 9, 11], density: 6, brightness: 1.4, attackSeconds: .006, gate: .52, pad: .65, bass: .65, pulse: .3, lead: 1 },
  suspenseful: { zh: '主音持续低音、暗色悬留和声与稀疏起音，保持克制悬疑。', en: 'tonic pedal, dark suspended harmony, sparse withheld notes', scale: [0, 1, 3, 5, 7, 8, 11], density: 2, brightness: .55, attackSeconds: .055, gate: 1.6, pad: 1, bass: .85, pulse: .16, lead: .6 },
  heroic: { zh: '同一主题扩大音程，开放五度与更坚定的演奏，增强统一乐器家族。', en: 'wider-interval same theme, open fifths, assertive unified ensemble', scale: [0, 2, 3, 5, 7, 9, 10], density: 5, brightness: 1.15, attackSeconds: .01, gate: .95, pad: 1.1, bass: 1, pulse: .85, lead: 1.05 },
  sad: { zh: '同中心小调色彩，主题下行变形与连奏，稀疏而柔和。', en: 'same-tonic minor colors, descending legato theme, soft sparse texture', scale: [0, 2, 3, 5, 7, 8, 10], density: 3, brightness: .7, attackSeconds: .035, gate: 1.45, pad: .8, bass: .55, pulse: .08, lead: .8 },
  calm: { zh: '开放柔和和声与较长音值，维持主题和轻缓呼吸。', en: 'open gentle harmony, long theme notes, unhurried breathing', density: 2, brightness: .8, attackSeconds: .05, gate: 1.7, pad: .8, bass: .5, pulse: .06, lead: .65 },
  ominous: { zh: '同主音暗色邻音与低音持续，低密度脉动积累不安。', en: 'dark same-tonic neighbor tones and bass pedal, restrained uneasy pulse', scale: [0, 1, 3, 5, 7, 8, 10], density: 2, brightness: .45, attackSeconds: .06, gate: 1.75, pad: 1, bass: 1, pulse: .24, lead: .58 },
  resolved: { zh: '主题回归主音、长音与渐疏织体；中段局部落定，片尾才完整终止。', en: 'theme returns to tonic with longer notes and thinning texture; local repose until final cadence', density: 2, brightness: .95, attackSeconds: .025, gate: 1.5, pad: .9, bass: .6, pulse: .07, lead: .8 },
  neutral: { zh: '沿用同一主题、调性中心与乐器家族，保守连贯地承接画面。', en: 'continue the same theme, tonic center and instrument family', density: 4, brightness: 1, attackSeconds: .015, gate: 1, pad: .85, bass: .75, pulse: .35, lead: .85 },
};
export function narrativeTreatment(mood: NarrativeMood): string { return TREATMENTS[mood].zh; }
export function describeNarrativeMood(mood: NarrativeMood): string { return TREATMENTS[mood].en; }

const STYLE_WORDS: Record<NarrativeArrangementStyle, [string, string]> = {
  restrained: ['restrained sparse accompaniment', '克制留白的伴奏'], lyrical: ['lyrical theme with breathing space', '留有呼吸的抒情主题'],
  driving: ['driving short-note development', '短音连续推进'], martial: ['martial bass and weighted percussion', '低音与有分量的军鼓脉动'],
  suspense: ['sparse dark sustained texture', '稀疏暗色持续织体'], resolving: ['thinning accompaniment into the tonic cadence', '伴奏渐疏并回归主音终止'],
};
const LEAD_WORDS: Record<NarrativeLead, [string, string]> = {
  ensemble: ['unified ensemble theme', '合奏主题'], plucked: ['plucked-string theme', '拨弦主题'], bowed: ['sustained bowed-string theme', '弓弦长线主题'],
  wind: ['breathing wind theme', '管乐呼吸主题'], piano: ['piano theme', '钢琴主题'], guitar: ['guitar theme', '吉他主题'], synth: ['synthesizer theme', '合成器主题'],
};
const GROOVE_WORDS: Record<NarrativeGroove, [string, string]> = {
  sparse: ['sparse downbeats', '稀疏重拍'], pulse: ['steady light pulse', '稳定轻脉动'], flowing: ['flowing light subdivisions', '流动轻细分'],
  'half-time': ['half-time heavy downbeat and beat-three backbeat', '半拍律动：减少重鼓，第三拍承接后拍'], driving: ['driving quarter-note drums and subdivisions', '四拍推进鼓点与细分'], suspended: ['suspended pulse with no drum attacks', '悬停律动，不追加鼓点'],
};
const ARTICULATION_WORDS: Record<NarrativeArticulation, [string, string]> = {
  short: ['short detached notes', '清晰短音'], sustained: ['long sustained phrases', '持续长乐句'], mixed: ['alternating connected and detached notes', '连奏与短音交替'],
};
export function describeNarrativeArrangement(arrangement: NarrativeArrangementSpec): string {
  const a = validateNarrativeArrangementSpec(arrangement)!;
  return [STYLE_WORDS[a.style][0], LEAD_WORDS[a.lead][0], GROOVE_WORDS[a.groove][0], ARTICULATION_WORDS[a.articulation][0]].join(', ');
}
export function narrativeArrangementTreatment(arrangement: NarrativeArrangementSpec): string {
  const a = validateNarrativeArrangementSpec(arrangement)!;
  return [STYLE_WORDS[a.style][1], LEAD_WORDS[a.lead][1], GROOVE_WORDS[a.groove][1], ARTICULATION_WORDS[a.articulation][1]].join('；') + '。主奏在声音参考中使用合成控制音，并非真实乐器录音。';
}

function cleanCues(cues: Cue[], duration: number): Cue[] {
  return cues.filter(cue => Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.start >= 0 && cue.end > cue.start && cue.start < duration)
    .map(cue => ({ ...cue, end: Math.min(duration, cue.end), narrative: validateNarrativeCueSpec(cue.narrative) }))
    .sort((a, b) => a.start - b.start);
}
function spec(cue?: Cue): NarrativeCueSpec { return cue?.narrative ?? { mood: 'neutral', tension: 50, transition: 'gradual' }; }

/** The compact format still carries every actual emotional boundary. The
 * caller must reject an over-budget plan instead of dropping later moods. */
export function narrativeCueTimeline(input: { duration: number; cues: Cue[] }, compact = false): string {
  const time = (n: number) => String(Number(n.toFixed(2)));
  return cleanCues(input.cues, input.duration).map(cue => {
    const n = spec(cue);
    const arrangement = n.arrangement ? compact ? ` ${n.arrangement.style}/${n.arrangement.lead}/${n.arrangement.groove}/${n.arrangement.articulation}` : `; ${describeNarrativeArrangement(n.arrangement)}` : '';
    return (compact ? `${time(cue.start)}-${time(cue.end)}s ${n.mood} tension${Math.round(n.tension)} ${n.transition}`
      : `${time(cue.start)}-${time(cue.end)}s ${n.mood}, tension ${Math.round(n.tension)}/100, ${n.transition} transition: ${describeNarrativeMood(n.mood)}`) + arrangement;
  }).join('; ');
}

function treatment(cueSpec: NarrativeCueSpec) {
  const p = { ...TREATMENTS[cueSpec.mood] }, a = cueSpec.arrangement;
  if (!a) return p;
  if (a.style === 'restrained') { p.density *= .65; p.pulse *= .55; p.pad *= .75; p.lead *= .85; }
  if (a.style === 'lyrical') { p.density *= .65; p.gate *= 1.3; p.lead *= 1.1; p.pad *= .85; }
  if (a.style === 'driving') { p.density *= 1.5; p.pulse = Math.max(.6, p.pulse); p.gate = Math.min(.8, p.gate); p.attackSeconds = Math.min(.012, p.attackSeconds); }
  if (a.style === 'martial') { p.pulse = Math.max(.8, p.pulse); p.bass *= 1.15; p.brightness *= .9; }
  if (a.style === 'suspense') { p.density *= .65; p.pad *= 1.1; p.pulse *= .4; p.brightness *= .7; }
  if (a.style === 'resolving') { p.density *= .5; p.gate = Math.max(1.8, p.gate); p.pulse *= .1; p.pad *= .9; }
  if (a.groove === 'sparse') p.density = Math.min(2, p.density);
  if (a.groove === 'flowing') p.density = Math.max(4, p.density);
  if (a.groove === 'driving') { p.density = Math.max(8, p.density); p.pulse = Math.max(.6, p.pulse); }
  if (a.groove === 'half-time') p.pulse = Math.max(.7, p.pulse);
  if (a.groove === 'suspended') { p.density = 1; p.pulse = 0; p.gate = Math.max(1.9, p.gate); }
  if (a.articulation === 'short') { p.gate = Math.min(.58, p.gate); p.attackSeconds = Math.min(.012, p.attackSeconds); }
  if (a.articulation === 'sustained') {
    p.gate = Math.max(1.6, p.gate); p.attackSeconds = Math.max(.04, p.attackSeconds);
    if (a.lead === 'bowed' || a.lead === 'wind') p.density = Math.min(1, p.density);
  }
  return p;
}

function performance(cues: Cue[], guide: MotionMusicGuide | undefined, intensity: number, beat: number, time: number): NarrativePerformance {
  const index = cues.findIndex(cue => cue.start <= time && time < cue.end), cue = cues[index], current = spec(cue), target = treatment(current);
  const previous = treatment(spec(index > 0 ? cues[index - 1] : cue));
  const blend = current.transition === 'sudden' || index <= 0 ? 1 : clamp((time - cue.start) / (beat * 4), 0, 1);
  const ease = blend * blend * (3 - 2 * blend);
  const energy = clamp((Number.isFinite(cue?.energy) ? cue!.energy! : 55) / 100, 0, 1);
  const guided = guide ? combineMotionAndCueEnergy(energy, motionMusicEnergyAt(guide, time)) : energy;
  const out: NarrativePerformance = { mood: current.mood, tension: current.tension / 100, energy: guided * (.58 + clamp(intensity, 0, 100) * .0042), brightness: 1, attackSeconds: 0, gate: 1, pad: 1, bass: 1, pulse: 1, lead: 1, density: 1 };
  for (const key of ['brightness', 'attackSeconds', 'gate', 'pad', 'bass', 'pulse', 'lead', 'density'] as const) out[key] = previous[key] + (target[key] - previous[key]) * ease;
  if (current.arrangement) out.arrangement = current.arrangement;
  // Tension colors articulation/texture. It never reclassifies loud movement as
  // joy or heroism; even the strongest suspense pulse stays restrained.
  out.brightness *= 1 - out.tension * (current.mood === 'suspenseful' || current.mood === 'ominous' ? .2 : .06);
  out.pulse *= .6 + .4 * out.tension;
  return out;
}
const PITCH_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const pitchName = (midi: number) => PITCH_NAMES[(midi % 12 + 12) % 12];
function nearestVoicing(notes: number[], previous: number[] | undefined): number[] {
  if (!previous) return notes;
  // Common-tone voice leading without interpolating pitches or changing the
  // tonic. Keep voices ordered, in the same playable two-octave register.
  return notes.map((note, i) => [note - 12, note, note + 12].filter(n => n >= 43 && n <= 81)
    .reduce((best, n) => Math.abs(n - previous[Math.min(i, previous.length - 1)]) < Math.abs(best - previous[Math.min(i, previous.length - 1)]) ? n : best, note)).sort((a, b) => a - b);
}
function harmony(root: number, mood: NarrativeMood, bar: number, third: number, final: boolean): { notes: number[]; bassMidi: number; chordSymbol: string } {
  const tonic = root - 12, name = pitchName(root), phase = Math.floor(bar / 2) % 4;
  let intervals: number[], bass = tonic - 12, symbol: string;
  if (final || mood === 'resolved') { intervals = [0, third, 7, 12]; symbol = name + (third === 3 ? 'm' : ''); }
  else if (mood === 'suspenseful') { intervals = phase % 2 ? [0, 5, 7, 13] : [0, 2, 7, 12]; symbol = name + (phase % 2 ? 'sus4' : 'sus2'); }
  else if (mood === 'ominous') { intervals = [0, 1, 7, phase % 2 ? 10 : 12]; symbol = name + 'm'; }
  else if (mood === 'calm') { intervals = [0, 7, 14, 19]; symbol = name + 'sus2'; }
  else {
    const minor = mood === 'sad' || mood === 'heroic' || (mood === 'neutral' && third === 3), triadThird = minor ? 3 : 4;
    const offsets = minor ? [0, 8, 5, 7] : [0, 9, 5, 7], offset = offsets[phase];
    const chordThird = phase === 1 ? (minor ? 4 : 3) : phase === 2 && minor ? 3 : phase === 3 ? 0 : triadThird;
    intervals = phase === 3 ? [offset, offset + 7, offset + 12, offset + 14] : [offset, offset + chordThird, offset + 7, offset + 12];
    bass += offset; symbol = pitchName(root + offset) + (phase === 3 ? 'sus2' : chordThird === 3 ? 'm' : '');
  }
  return { notes: intervals.map(n => tonic + n), bassMidi: bass, chordSymbol: symbol };
}

/** One continuous composition. Mood changes harmonic color and the performance
 * of the same motif; motion only changes the pulse/density within that mood.
 * This is an authored arrangement, not emotion recognition or vocal detection. */
export function buildNarrativeArrangement(input: NarrativeInput, preset: HarmonicPreset): NarrativeArrangement {
  if (!Number.isFinite(input.duration) || input.duration < 1 || !Number.isFinite(preset.melodyRoot) || !preset.scale.length) throw new Error('叙事编排的片长或调性设置无效。');
  const bpm = Math.round(clamp(Number.isFinite(input.bpm) ? input.bpm : 96, 40, 180)), beat = 60 / bpm, barSeconds = beat * 4;
  const cues = cleanCues(input.cues ?? [], input.duration), guide = validateMotionMusicGuide(input.motionGuide, input.duration);
  const intensity = Number.isFinite(input.intensity) ? input.intensity : 65, phase = (Number.isFinite(input.seed) ? input.seed >>> 0 : 1) % 8;
  const motif = [0, 2, 1, 4, 2, 3, 1, 0], root = preset.melodyRoot;
  const third = preset.scale.includes(4) && !preset.scale.includes(3) ? 4 : 3;
  const finalCue = cues.at(-1), finalArrangement = finalCue?.narrative?.arrangement;
  const sustainedEnding = finalArrangement?.style === 'resolving' && finalArrangement.groove === 'suspended' && finalArrangement.articulation === 'sustained';
  const desiredEnding = sustainedEnding ? input.duration - Math.min(barSeconds * 2, (finalCue!.end - finalCue!.start) * .8) : 0;
  const endingBeat = Math.ceil(desiredEnding / beat) * beat;
  // A very short final cue can contain no following beat at all. Retain its
  // real available time instead of rounding a cadence beyond the film.
  const resolveAt = sustainedEnding
    ? clamp(endingBeat < input.duration ? endingBeat : desiredEnding, 0, input.duration - Math.min(.008, input.duration * .1))
    : Math.max(0, input.duration - Math.min(barSeconds * .5, 1.5));
  const events = new Set<number>([0]);
  for (let at = barSeconds; at < input.duration; at += barSeconds) events.add(at);
  for (const cue of cues) {
    const at = Math.ceil(cue.start / beat - 1e-9) * beat;
    if (at < resolveAt) events.add(at);
  }
  events.add(resolveAt);
  const starts = [...events].filter(at => at < input.duration).sort((a, b) => a - b), harmonies: NarrativeHarmony[] = [], notes: NarrativeNote[] = [], pulses: NarrativePulse[] = [];
  for (let i = 0; i < starts.length; i++) {
    const at = starts[i], duration = (starts[i + 1] ?? input.duration) - at, p = performance(cues, guide, intensity, beat, at);
    const h = harmony(root, p.mood, Math.floor(at / barSeconds), third, at >= resolveAt);
    h.notes = nearestVoicing(h.notes, harmonies.at(-1)?.notes);
    harmonies.push({ at, duration, ...h, performance: p });
  }
  const hasExplicitArrangement = cues.some(cue => cue.narrative?.arrangement);
  for (let bar = 0; bar * barSeconds < resolveAt; bar++) {
    const at = bar * barSeconds, p = performance(cues, guide, intensity, beat, at + Math.min(barSeconds * .4, input.duration - at));
    // Use a fixed half-beat master grid. Density selects whole musical divisions
    // without restarting the motif or the beat phase at emotional boundaries.
    const requested = p.density * (.55 + .75 * p.energy);
    const steps = hasExplicitArrangement ? 8 : [1, 2, 4, 8].reduce((best, n) => Math.abs(n - requested) < Math.abs(best - requested) ? n : best, 1);
    for (let step = 0; step < steps; step++) {
      const time = at + step * barSeconds / steps;
      if (time >= resolveAt - .05) break;
      const current = performance(cues, guide, intensity, beat, time), mood = current.mood, treatment = TREATMENTS[mood];
      const actualSteps = hasExplicitArrangement ? [1, 2, 4, 8].reduce((best, n) => Math.abs(n - current.density * (.55 + .75 * current.energy)) < Math.abs(best - current.density * (.55 + .75 * current.energy)) ? n : best, 1) : steps;
      if (hasExplicitArrangement && step % (8 / actualSteps) !== 0) continue;
      if (current.energy < .22 && step % 2 === 1) continue;
      const scale = treatment.scale ?? preset.scale.filter(n => n < 12), gridIndex = Math.round(time / (beat / 2));
      const degree = motif[(gridIndex + phase + Math.floor(bar / 2)) % motif.length];
      let midi = root + scale[degree % scale.length];
      if (mood === 'sad') midi = root - (scale[degree % scale.length] || 0);
      else if (mood === 'heroic' && degree >= 3) midi = root + 7 + scale[(degree - 3) % scale.length];
      else if (mood === 'suspenseful') midi = root + scale[degree % 3];
      else if (mood === 'ominous') midi = root - 12 + [0, 1, 7][degree % 3];
      else if (mood === 'resolved') midi = root + [0, third, 7][degree % 3];
      const slot = barSeconds / actualSteps, a = current.arrangement;
      const gate = a?.articulation === 'mixed' ? (gridIndex % 4 === 0 ? Math.max(1.2, current.gate) : Math.min(.65, current.gate)) : current.gate;
      notes.push({ at: time, duration: Math.min(slot * gate, resolveAt - time), midi,
        velocity: current.lead * (.4 + .6 * current.energy) * (step % 2 ? .82 : 1), attackSeconds: current.attackSeconds, mood, cadence: false,
        ...(a ? { lead: a.lead, articulation: a.articulation, role: 'theme' as const } : {}) });
    }
  }
  const remainingEnding = input.duration - resolveAt;
  const cadenceDuration = finalArrangement ? remainingEnding - Math.min(.15, remainingEnding * .15)
    : Math.max(.01, remainingEnding - Math.min(.15, input.duration * .03));
  notes.push({ at: resolveAt, duration: cadenceDuration, midi: root, velocity: .58,
    attackSeconds: finalArrangement?.articulation === 'sustained' ? .06 : .025, mood: 'resolved', cadence: true,
    ...(finalArrangement ? { lead: finalArrangement.lead, articulation: finalArrangement.articulation, role: 'cadence' as const } : {}) });
  notes.sort((a, b) => a.at - b.at);
  for (let i = 0; i < notes.length - 1; i++) notes[i].duration = Math.min(notes[i].duration, notes[i + 1].at - notes[i].at);
  for (let i = 0; i * beat < resolveAt; i++) {
    const at = i * beat, p = performance(cues, guide, intensity, beat, at);
    if (p.arrangement) {
      const groove = p.arrangement.groove, position = i % 4, strength = p.pulse * (.3 + .7 * p.energy), dark = p.mood === 'suspenseful' || p.mood === 'ominous';
      const push = (time: number, kind: 'kick' | 'snare' | 'tick', weight: number, accent: 'heavy' | 'light') => {
        if (time < resolveAt && performance(cues, guide, intensity, beat, time).arrangement?.groove === groove) pulses.push({ at: time, strength: strength * weight, dark, kind, accent });
      };
      if (groove === 'sparse' && position === 0) push(at, 'kick', .55, 'light');
      if (groove === 'pulse' && position % 2 === 0) push(at, 'kick', .7, 'light');
      if (groove === 'flowing') { if (position === 0) push(at, 'kick', .55, 'light'); push(at + beat * .5, 'tick', .45, 'light'); }
      if (groove === 'half-time') {
        if (position === 0) push(at, 'kick', 1.35, 'heavy');
        if (position === 2) push(at, 'snare', 1, 'heavy');
      }
      if (groove === 'driving') {
        push(at, 'kick', position === 0 ? 1 : .82, position === 0 ? 'heavy' : 'light');
        if (position % 2 === 1) push(at, 'snare', .75, 'light');
        push(at + beat * .5, 'tick', .4, 'light');
      }
      // Suspended explicitly emits no drum attacks. It sustains the existing
      // tonal/melodic thread rather than inserting a rest or a separate song.
      continue;
    }
    const every = p.mood === 'heroic' || p.mood === 'joyful' ? (p.energy > .7 ? 1 : 2) : 4;
    if (i % every === 0) pulses.push({ at, strength: p.pulse * (.3 + .7 * p.energy), dark: p.mood === 'suspenseful' || p.mood === 'ominous' });
  }
  const roles: NarrativeRoleEvent[] = harmonies.flatMap(harmony => [
    { at: harmony.at, duration: harmony.duration, role: 'harmony' as const, notes: harmony.notes, energy: harmony.performance.energy, level: harmony.performance.pad, brightness: harmony.performance.brightness },
    { at: harmony.at, duration: harmony.duration * .96, role: 'bass' as const, notes: [harmony.bassMidi], energy: harmony.performance.energy, level: harmony.performance.bass, brightness: 1 },
  ]);
  return { duration: input.duration, bpm, tonicMidi: root, motif, harmonies, notes, pulses, roles, resolveAt,
    limitations: ['结构化情绪控制同一动机的和声色彩、织体与演奏；不是从响度推断情绪，也不验证无人声或模型风格。',
      '保持同一主音中心，允许同中心调式借用；转折在原拍相内承接，谱面不能完整表达合成器的演奏与复调。',
      '原生 ABC 的和弦词表有限，暗色降二邻音等扩展和声简化为受支持的 sus2、sus4 或小三和弦；声音参考保留实际暗色邻音。',
      ...(hasExplicitArrangement ? ['段落编曲控制实际主奏、音长、伴奏角色和鼓点；草稿主奏为合成控制音，并非真实琵琶、弓弦或管乐录音，模型是否完成编配需实际试听。'] : [])] };
}
