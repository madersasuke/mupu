import { SCORE_PRESETS, type ScoreOptions } from './score-engine.ts';
import type { MusicReferenceProfile } from './music-reference';
import { combineMotionAndCueEnergy, motionMusicEnergyAt, motionMusicStepCount, validateMotionMusicGuide } from './motion-music-guide.ts';
import { buildNarrativeArrangement } from './narrative-arrangement.ts';

export type YueScoreOptions = ScoreOptions & {
  styleReference?: Pick<MusicReferenceProfile, 'brightness' | 'rhythmicDensity' | 'dynamicRangeDb'>;
};

type Note = { tick: number; end: number; pitch: number; priority: number };
const TICKS_PER_QUARTER = 8;
const BAR = TICKS_PER_QUARTER * 4;
const LENGTHS = [48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1];
const MUSICAL_SUBDIVISIONS = [1, 2, 4, 8];
const MIN_MELODY_TICKS = 4;
const HARMONY: Record<string, string[]> = {
  epic: ['Dm', 'Bb', 'F/C', 'C'],
  ambient: ['Dm7', 'Fmaj7', 'G7sus4/C', 'Bb'],
  tension: ['Dm', 'Gm/D', 'Am/D', 'C#'],
  guofeng: ['Dm', 'Csus2', 'G', 'Dm'],
  emotional: ['F', 'Dm', 'Bb', 'C'],
  electronic: ['Dm', 'Bb', 'F/C', 'C'],
};

export type YueScore = {
  abc: string;
  report: {
    targetDurationSeconds: number;
    nominalDurationSeconds: number;
    effectiveBpm: number;
    timeGridSeconds: number;
    endingToleranceSeconds: number;
    seed: number;
    hitPoints: { requestedSeconds: number; encodedSeconds: number; errorSeconds: number }[];
    limitations: string[];
  };
};

function gcd(a: number, b: number): number { return b ? gcd(b, a % b) : a; }
function clamp(n: number, a: number, b: number): number { return Math.max(a, Math.min(b, n)); }
function splitLength(length: number): number[] {
  const parts: number[] = [];
  for (const n of LENGTHS) while (length >= n) { parts.push(n); length -= n; }
  return parts;
}
function rest(length: number): string { return splitLength(length).map(n => `z${n === 1 ? '' : n}`).join(''); }
function musicalSteps(requested: number): number {
  return MUSICAL_SUBDIVISIONS.reduce((best, value) => Math.abs(value - requested) < Math.abs(best - requested) ? value : best, 1);
}
function pitchName(midi: number, active: Map<string, number>): string {
  const names = ['C', '^C', 'D', '^D', 'E', 'F', '^F', 'G', '^G', 'A', '^A', 'B'];
  const pitch = Math.round(clamp(midi, 24, 108));
  const octave = Math.floor(pitch / 12) - 5;
  const base = names[pitch % 12];
  const letter = base.at(-1)!;
  const alteration = base.startsWith('^') ? 1 : 0;
  const accidental = alteration === (active.get(letter) ?? 0) ? '' : alteration ? '^' : '=';
  active.set(letter, alteration);
  return accidental + (octave <= 0 ? letter + ','.repeat(-octave)
    : letter.toLowerCase() + "'".repeat(octave - 1));
}

/** A monophonic instrumental score derived from the local engine's musical rules.
 * It deliberately exposes its quantization and projection limits. It is not a
 * transcription of the synthesized WAV or a promise of model audio timing.
 */
export function buildYueScore(options: YueScoreOptions): YueScore {
  if (!Number.isFinite(options.duration) || options.duration < 1) {
    throw new Error('请先载入时长有效的视频。');
  }
  const bpm = Math.round(clamp(Number.isFinite(options.bpm) ? options.bpm : 96, 40, 180));
  const style = Object.hasOwn(SCORE_PRESETS, options.style) ? options.style as keyof typeof SCORE_PRESETS : 'epic';
  const preset = SCORE_PRESETS[style];
  const motionGuide = validateMotionMusicGuide(options.motionGuide, options.duration);
  const reference = options.styleReference;
  if (reference && (!['warm', 'balanced', 'bright'].includes(reference.brightness) ||
      !['sparse', 'moderate', 'dense'].includes(reference.rhythmicDensity) ||
      !Number.isFinite(reference.dynamicRangeDb) || reference.dynamicRangeDb < 0 || reference.dynamicRangeDb > 60)) {
    throw new Error('参考音乐的声音特征无效，请重新上传参考音频。');
  }
  const referenceRegister = reference?.brightness === 'warm' ? -12 : reference?.brightness === 'bright' ? 12 : 0;
  const beat = 60 / bpm;
  const secondsPerTick = beat / TICKS_PER_QUARTER;
  const totalTicks = Math.max(1, Math.round(options.duration / secondsPerTick));
  // Keep every sounding note on the existing grid. Only extend the final rest
  // to an eighth-note boundary so native notation can stay at L:1/32.
  const writtenTicks = Math.ceil(totalTicks / 4) * 4;
  const duration = totalTicks * secondsPerTick;
  const barSeconds = beat * 4;
  const bars = Math.ceil(totalTicks / BAR);
  const narrative = options.scoringMode === 'narrative' ? buildNarrativeArrangement(options, preset) : undefined;
  const seed = Number.isFinite(options.seed) ? options.seed >>> 0 : 1;
  const phase = seed % 8;
  const notes: Note[] = [];
  const chords: string[] = [];
  const motif = [0, 2, 1, 4, 2, 3, 1, 0];
  const cueList = (options.cues ?? []).filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
    .slice().sort((a, b) => a.start - b.start);
  const hits = [...new Set((options.hitPoints ?? []).filter(t => Number.isFinite(t) && t >= 0 && t < options.duration))].sort((a, b) => a - b);
  const energyAt = (t: number): number => {
    const cue = cueList.find(c => c.start <= t && t < c.end);
    const value = cue && Number.isFinite(cue.energy) ? cue.energy : 55;
    const intensity = Number.isFinite(options.intensity) ? options.intensity : 65;
    const cueEnergy = clamp(value / 100, 0, 1);
    const guidedEnergy = motionGuide ? combineMotionAndCueEnergy(cueEnergy, motionMusicEnergyAt(motionGuide, t)) : cueEnergy;
    return clamp(guidedEnergy * (0.58 + clamp(intensity, 0, 100) * 0.0042), 0, 1);
  };
  // Native section names follow the picture's actual energy arc. They cannot
  // move note events, and section-only lyrics are derived from these comments.
  const sectionAt = new Map<number, string>();
  if (narrative) {
    cueList.forEach((cue, index) => {
      const bar = clamp(Math.round(cue.start / barSeconds), 0, bars - 1);
      const mood = cue.narrative?.mood ?? 'neutral';
      sectionAt.set(bar, index === 0 ? 'intro'
        : mood === 'heroic' ? 'chorus' : mood === 'suspenseful' || mood === 'ominous' ? 'bridge' : 'verse');
    });
  } else if (cueList.length > 1) {
    const energies = cueList.map(cue => energyAt((cue.start + cue.end) / 2));
    const peak = Math.max(...energies), valley = Math.min(...energies);
    cueList.forEach((cue, index) => {
      const bar = clamp(Math.round(cue.start / barSeconds), 0, bars - 1);
      const energy = energies[index], previous = energies[Math.max(0, index - 1)];
      const section = index === 0 ? 'intro' : index === cueList.length - 1 ? 'outro'
        : peak - valley >= 0.18 && energy >= peak - 0.05 ? 'chorus'
        : energy > previous + 0.12 ? 'pre-chorus' : energy < previous - 0.12 ? 'bridge' : 'verse';
      sectionAt.set(bar, section);
    });
  } else {
    sectionAt.set(Math.floor(bars / 2), 'chorus');
  }
  sectionAt.set(0, 'intro');
  if (narrative && bars > 1) sectionAt.set(bars - 1, 'outro');
  if (bars > 1 && ![...sectionAt.values()].includes('outro')) sectionAt.set(bars - 1, 'outro');
  const add = (time: number, pitch: number, length: number, priority: number) => {
    const tick = Math.round(time / secondsPerTick);
    if (tick < 0 || tick >= totalTicks) return;
    // Main accents and tonic resolution retain their original pitches and priority.
    notes.push({ tick, end: Math.min(totalTicks, Math.max(tick + 1, Math.round((time + length) / secondsPerTick))),
      pitch: priority < 50 ? pitch + referenceRegister : pitch, priority });
  };
  if (narrative) {
    for (const note of narrative.notes) if (!note.cadence) add(note.at, note.midi, note.duration, 10);
    for (let bar = 0; bar < bars; bar++) {
      const h = narrative.harmonies.slice().reverse().find(harmony => harmony.at <= bar * barSeconds)!;
      chords.push(h.chordSymbol);
    }
  } else {
  for (let bar = 0; bar < bars; bar++) {
    const at = bar * barSeconds;
    const span = Math.min(barSeconds, duration - at);
    const ending = bar === bars - 1;
    const index = ending ? 0 : Math.floor(bar / preset.barsPerChord) % preset.chords.length;
    const chord = preset.chords[index];
    chords.push(HARMONY[style][index]);
    const energy = energyAt(at + span * 0.4);
    let steps = style === 'ambient' ? 2 : style === 'emotional' ? 4 : energy > 0.66 ? 8 : 4;
    if (style === 'guofeng') steps = energy > 0.72 ? 6 : 4;
    if (reference?.rhythmicDensity === 'sparse') steps = Math.max(2, Math.floor(steps * 0.65));
    else if (reference?.rhythmicDensity === 'dense') steps = Math.min(12, Math.ceil(steps * 1.4));
    // Picture energy and the written ending always override a reference's density.
    if (energy < 0.22) steps = 2;
    if (motionGuide) steps = motionMusicStepCount(steps, motionMusicEnergyAt(motionGuide, at + span * 0.4), ending);
    if (ending) steps = Math.min(steps, 4);
    // The native L:1/32 grid represents these beat divisions evenly. Arbitrary
    // 5/7/9-note divisions previously became uneven, clipped fragments.
    steps = musicalSteps(steps);
    const arp = [chord[2], chord[3], chord[1] + 12, chord[3]];
    for (let step = 0; step < steps; step++) {
      const offset = step * barSeconds / steps;
      if (offset >= span - 0.04 || (ending && offset > span - Math.min(beat, span * 0.3))) break;
      const stepEnergy = motionGuide ? energyAt(at + offset) : energy;
      if ((style === 'ambient' && (bar + step) % 3 === 1) || (stepEnergy < 0.45 && step % 4 === 3)) continue;
      if (motionGuide && stepEnergy < 0.24 && step % 2 === 1) continue;
      const pitch = style === 'guofeng'
        ? preset.melodyRoot + preset.scale[motif[(step + bar + phase) % motif.length] % preset.scale.length]
        : arp[(step + (bar % 2 ? 2 : 0) + phase) % arp.length];
      add(at + offset, pitch, beat * (style === 'ambient' ? 3.4 : 1.45), 10);
    }
    if (energy > 0.45 && bar % 4 === 2 && !ending && style !== 'tension' && style !== 'guofeng') {
      [chord[3], chord[2], chord[1] + 12].forEach((pitch, i) => {
        const offset = [0.5, 2, 3][i] * beat;
        if (offset < span - 0.12) add(at + offset, pitch, beat * 1.6, 20);
      });
    }
  }
  }
  // A written tonic resolution and short rest give the model a planned ending.
  const narrativeCadence = narrative?.notes.find(note => note.cadence);
  const resolve = narrativeCadence ? Math.min(narrativeCadence.at, (totalTicks - 1) * secondsPerTick)
    : Math.max(0, duration - Math.min(barSeconds * 0.5, 1.5));
  add(resolve, narrativeCadence?.midi ?? preset.melodyRoot,
    narrativeCadence?.duration ?? Math.max(secondsPerTick, duration - resolve - Math.min(0.15, duration * 0.03)), 50);
  const resolveTick = Math.round(resolve / secondsPerTick);
  const selected = new Map<number, Note>();
  for (const note of notes) {
    // Reserve the ending for its tonic. Picture accents must not restart the
    // melody after this final cadence.
    if (note.priority < 50 && note.tick >= resolveTick) continue;
    const old = selected.get(note.tick);
    if (!old || note.priority > old.priority) selected.set(note.tick, note);
  }
  const line = [...selected.values()].sort((a, b) => a.tick - b.tick);
  // A precise end position can fall just after a regular onset. Keep the tonic
  // and omit that earlier fragment instead of cutting it into a tiny note.
  for (let i = line.length - 2; i >= 0; i--) {
    if (line[i + 1].tick - line[i].tick < MIN_MELODY_TICKS) line.splice(i, 1);
  }
  const assigned = new Set<Note>();
  const hitNotes = hits.map(time => {
    const wanted = Math.min(totalTicks - 1, Math.round(time / secondsPerTick));
    let nearest = line.reduce((best, note) => Math.abs(note.tick - wanted) < Math.abs(best.tick - wanted) ? note : best);
    const index = line.indexOf(nearest), delta = wanted - nearest.tick;
    // Let a nearby existing phrase note carry the picture accent. Never add a
    // high-register note or steal the neighbouring notes' minimum duration.
    if (!assigned.has(nearest) && nearest.priority < 50 && Math.abs(delta) <= TICKS_PER_QUARTER / 2
        && wanted < resolveTick && wanted - (line[index - 1]?.tick ?? -MIN_MELODY_TICKS) >= MIN_MELODY_TICKS
        && (line[index + 1]?.tick ?? totalTicks) - wanted >= MIN_MELODY_TICKS) {
      nearest.tick = wanted;
      nearest.end = Math.min(totalTicks, nearest.end + delta);
    }
    // Restate the existing pitch for an isolated accent when both neighbours
    // retain their minimum note lengths. Never restart the final cadence.
    if (Math.abs(wanted - nearest.tick) * secondsPerTick > 0.35 && wanted < resolveTick) {
      const before = line.filter(note => note.tick < wanted).at(-1);
      const after = line.find(note => note.tick > wanted);
      if (wanted - (before?.tick ?? -MIN_MELODY_TICKS) >= MIN_MELODY_TICKS
          && (after?.tick ?? totalTicks) - wanted >= MIN_MELODY_TICKS) {
        nearest = { tick: wanted, end: Math.min(after?.tick ?? totalTicks, wanted + TICKS_PER_QUARTER), pitch: nearest.pitch, priority: 30 };
        line.push(nearest); line.sort((a, b) => a.tick - b.tick);
      }
    }
    assigned.add(nearest);
    return { time, note: nearest };
  });
  for (let i = 0; i < line.length; i++) line[i].end = Math.min(line[i].end, line[i + 1]?.tick ?? totalTicks);
  const hitReport = hitNotes.map(({ time, note }) => ({ requestedSeconds: time,
    encodedSeconds: note.tick * secondsPerTick, errorSeconds: note.tick * secondsPerTick - time }));
  const abcLines = ['X:1', 'T:', 'M:4/4', 'L:1/32', `Q:1/4=${bpm}`,
    'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"',
    'V: Ins clef=treble name="Ins Melody" snm="Inst."', 'K:C'];
  let lastMeter = '4/4';
  let lastSection = '';
  for (let bar = 0; bar < bars; bar++) {
    const start = bar * BAR;
    const end = Math.min(writtenTicks, start + BAR);
    const span = end - start;
    const divisor = gcd(span, 32);
    const meter = span === BAR ? '4/4' : `${span / divisor}/${32 / divisor}`;
    const section = sectionAt.get(bar);
    if (section && section !== lastSection) { abcLines.push(`% ${section}`); lastSection = section; }
    abcLines.push('V: Vocal');
    if (meter !== lastMeter) abcLines.push(`M:${meter}`);
    if (narrative) {
      // Keep intra-bar emotional harmonic changes on their original beat,
      // rather than delaying them until an unrelated section/bar boundary.
      let cursor = start, vocal = `"${chords[bar]}"`;
      for (const harmony of narrative.harmonies) {
        const tick = Math.round(harmony.at / secondsPerTick);
        if (tick <= start || tick >= end) continue;
        vocal += rest(tick - cursor) + `"${harmony.chordSymbol}"`; cursor = tick;
      }
      abcLines.push(`${vocal}${rest(end - cursor)}|`);
    } else abcLines.push(`"${chords[bar]}"${rest(span)}|`);
    abcLines.push('V: Ins');
    if (meter !== lastMeter) abcLines.push(`M:${meter}`);
    let cursor = start;
    let melody = '';
    const active = new Map<string, number>();
    for (const note of line) {
      if (note.tick >= end || note.end <= start) continue;
      const a = Math.max(start, note.tick), b = Math.min(end, note.end);
      if (a > cursor) melody += rest(a - cursor);
      const lengths = splitLength(b - a);
      melody += lengths.map((n, i) => `${pitchName(note.pitch, active)}${n === 1 ? '' : n}${i < lengths.length - 1 || b < note.end ? '-' : ''}`).join('');
      cursor = b;
    }
    if (cursor < end) melody += rest(end - cursor);
    abcLines.push(`${melody}|`);
    lastMeter = meter;
  }
  const limitations = [
    '乐谱沿用幕谱的和声、旋律动机和段落能量规则；它是简化的器乐谱，并非声音参考 WAV 的逐音转录。',
    'YuE2 原生乐谱只保留单条器乐旋律和和弦，鼓点、复调、延音及力度由模型演绎。',
    '谱面统一使用 L:1/32，保持每个旋律音符起止不变；只将最后的休止延长至八分音符边界，最多增加三个时间网格。模型音频可能偏离乐谱，仍须检查片长、重音、开头与收束。',
    '画面重音由附近旋律起音承接；稀疏段落存在足够音值空间时，重述同音区旋律以承接孤立重音。过密重音及终止后的重音仍会合并到已有起音，实际编码偏移列在重音报告中。谱面没有独立的鼓轨或力度控制。',
  ];
  if (narrative) limitations.push(...narrative.limitations, '复杂模式的器乐起音与和声使用声音参考的同一叙事编排；ABC 仍无法完整表达音色、连奏、断奏、复调与鼓点，须以实际生成音频验收。');
  if (narrativeCadence && resolve !== narrativeCadence.at) limitations.push('片尾可用时间短于原生乐谱网格，终止主音就近落在最后一个可表示的网格内；未将音符写到片尾之外。');
  if (totalTicks % BAR) limitations.push('末小节按实际谱长改变拍号，未补成完整 4/4 小节；模型对末小节的遵循需实测。');
  if (style === 'guofeng') limitations.push('无三音的 G 和声在模型谱中简化为 G 和弦。');
  if (reference) limitations.push('参考音乐的频谱明暗仅粗略映射到旋律音区，起音密度用于调整普通音符；画面拍速、片长、重音与终止位置优先，重音会就近落到实际旋律起音，未识别或转录参考旋律和乐器。');
  if (motionGuide) limitations.push('声音源码 WAV 的实际 RMS 动态逐段控制器乐起音密度，情绪段落只调节音乐能量基准；未把噪声混入成品，也未把音量测量解释为剧情情绪。');
  if (new Set(hitReport.map(h => h.encodedSeconds)).size !== hitReport.length) limitations.push('部分过近的画面重音由同一旋律起音承接，并非每个动作都有独立音符。');
  return { abc: abcLines.join('\n') + '\n', report: { targetDurationSeconds: options.duration,
    nominalDurationSeconds: writtenTicks * secondsPerTick, effectiveBpm: bpm, timeGridSeconds: secondsPerTick,
    endingToleranceSeconds: secondsPerTick * 3.5, seed, hitPoints: hitReport, limitations } };
}
