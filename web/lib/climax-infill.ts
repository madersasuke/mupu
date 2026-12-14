import { MAX_VIDEO_SECONDS } from './media-limits.ts';
import type { LibraryPicture } from './library-edit.ts';
import { motionMusicEnergyAt } from './motion-music-guide.ts';
import { fitRegionRendition, type RegionRenditionReport } from './music-fit.ts';
import { frameAtOrAfter, replaceMusicRegion, type MusicRegionReport } from './music-region.ts';

export const SUNO_INFILL_MIN_SECONDS = 10;
export const SUNO_INFILL_MAX_SECONDS = 60;

export interface SunoInstrumentalBreakPreset {
  label: string;
  tag: string;
  keywords: readonly string[];
}

/** Exact INSTRUMENTAL_BREAK_PRESETS supported by www.suno.cn LocalAdjustmentInput (`gen_infill`). */
export const SUNO_INSTRUMENTAL_BREAK_PRESETS: readonly SunoInstrumentalBreakPreset[] = [
  {
    label: '电吉他独奏',
    tag: '[Instrumental Break: Distorted Guitar Solo]',
    keywords: ['rock', 'metal', 'guitar', 'cyberpunk', 'punk', '摇滚', '电吉他', '重金属', '燃', '热血'],
  },
  {
    label: '木吉他独奏',
    tag: '[Instrumental Break: Acoustic Guitar Solo]',
    keywords: ['folk', 'acoustic', 'warm', 'country', 'travel', '民谣', '木吉他', '吉他', '温暖', '治愈', '旅行'],
  },
  {
    label: '钢琴独奏',
    tag: '[Instrumental Break: Piano Solo]',
    keywords: ['piano', 'ballad', 'romantic', 'emotional', 'gentle', '钢琴', '抒情', '浪漫', '安静', '平静', '柔和'],
  },
  {
    label: '架子鼓独奏',
    tag: '[Instrumental Break: Drum Solo]',
    keywords: ['drum', 'percussion', 'taiko', 'war', 'battle', 'rhythm', 'action', '鼓', '打击乐', '战鼓', '战争', '战斗', '节奏', '踩点', '混剪', '爆发'],
  },
  {
    label: '贝斯独奏',
    tag: '[Instrumental Break: Bass Solo]',
    keywords: ['funk', 'groove', 'bass', 'jazz-funk', 'r&b', '贝斯', '律动', '放克'],
  },
  {
    label: '萨克斯独奏',
    tag: '[Instrumental Break: Saxophone Solo]',
    keywords: ['jazz', 'sax', 'noir', 'city', 'night', '爵士', '萨克斯', '都市', '夜景'],
  },
  {
    label: '小提琴独奏',
    tag: '[Instrumental Break: Violin Solo]',
    keywords: ['violin', 'strings', 'orchestral', 'dramatic', 'epic', 'classical', '小提琴', '弦乐', '管弦', '史诗', '戏剧', '古典'],
  },
  {
    label: '大提琴独奏',
    tag: '[Instrumental Break: Cello Solo]',
    keywords: ['cello', 'deep', 'sad', 'melancholic', 'somber', 'dark', '大提琴', '悲伤', '深沉', '苍凉', '暗黑', '低沉'],
  },
  {
    label: '长笛独奏',
    tag: '[Instrumental Break: Flute Solo]',
    keywords: ['flute', 'pastoral', 'breeze', 'nature', 'fresh', '长笛', '自然', '清新', '田园'],
  },
  {
    label: '小号独奏',
    tag: '[Instrumental Break: Trumpet Solo]',
    keywords: ['trumpet', 'brass', 'fanfare', 'heroic', 'victory', 'march', '小号', '铜管', '号角', '英雄', '凯旋', '进行曲'],
  },
  {
    label: '口琴独奏',
    tag: '[Instrumental Break: Harmonica Solo]',
    keywords: ['harmonica', 'blues', 'nostalgic', 'western', '口琴', '怀旧', '布鲁斯', '西部'],
  },
  {
    label: '古筝独奏',
    tag: '[Instrumental Break: Guzheng Solo]',
    keywords: ['guzheng', 'chinese', 'oriental', 'wuxia', 'xianxia', 'ancient', '古筝', '国风', '中国风', '古风', '武侠', '仙侠'],
  },
  {
    label: '二胡独奏',
    tag: '[Instrumental Break: Erhu Solo]',
    keywords: ['erhu', 'tragic', 'historical', 'dynasty', 'three kingdoms', '二胡', '悲壮', '历史', '三国', '古战场', '苍劲'],
  },
  {
    label: '合成器独奏',
    tag: '[Instrumental Break: Synth Solo]',
    keywords: ['synth', 'electronic', 'edm', 'sci-fi', 'tech', 'neon', 'future', '合成器', '电子', '科技', '科幻', '赛博', '霓虹'],
  },
] as const;

const VOCAL_REQUEST_RE = /人声|唱歌|歌词|主唱|合唱|男声|女声|饶舌|说唱|\b(?:vocal|vocals|sing|singer|singing|lyrics|rap|choir)\b/i;

export type ClimaxTargetKind = 'climax' | 'lift' | 'calm';

export interface SunoInfillPlanInput {
  durationSeconds: number;
  startSeconds: number;
  endSeconds: number;
  instruction?: string;
  style?: string;
  stylePrompt?: string;
  mood?: string;
  bpm?: number;
  targetKind?: ClimaxTargetKind;
  targetEnergy?: number;
  hitPointsInWindow?: readonly number[];
}

export interface SunoInfillPlan {
  startSeconds: number;
  endSeconds: number;
  regionDurationSeconds: number;
  targetKind: ClimaxTargetKind;
  presetLabel: string;
  presetTag: string;
  infillLyrics: string;
  musicStyle: string;
  instruction: string;
  hitPointsInWindow: number[];
}

export interface PreClimaxShiftPlan {
  /** End of the desired opening cue where bloated intro gets trimmed (e.g. 8.0s). */
  cutStartSeconds: number;
  /** Where the delayed middle sections actually start in the source audio (e.g. 21.0s). */
  cutEndSeconds: number;
  /** Redundant intro duration removed so middle sections shift earlier (e.g. 13.0s). */
  trimmedIntroSeconds: number;
  /** Source start of the delayed middle sections (e.g. 21.0s). */
  sourceMiddleStartSeconds: number;
  /** Source end of the delayed middle sections (e.g. 36.0s). */
  sourceMiddleEndSeconds: number;
  /** Target start after shifting earlier (e.g. 8.0s). */
  targetMiddleStartSeconds: number;
  /** Target end after shifting earlier, right at picture climax start (e.g. 23.0s). */
  targetMiddleEndSeconds: number;
}

export interface ClimaxAlignmentRecommendation extends SunoInfillPlan {
  reason: string;
  preClimaxShift?: PreClimaxShiftPlan;
}

export interface ClimaxAlignmentReport {
  needsLocalAdjustment: boolean;
  canSunoInfill: boolean;
  overallAgreement: number;
  pictureClimaxSeconds: number;
  pictureClimaxStartSeconds: number;
  pictureClimaxEndSeconds: number;
  audioClimaxSeconds: number;
  climaxOffsetSeconds: number;
  pictureClimaxEnergy: number;
  audioEnergyAtPictureClimax: number;
  climaxEnergyDeficit: number;
  mismatchKind: 'aligned' | 'climax-deficit' | 'climax-shifted' | 'overpowering-calm' | 'transition-missed' | 'early-fadeout';
  transitions?: DynamicTransition[];
  earlyFadeout?: boolean;
  repairStrategy?: 'none' | 'local-infill' | 'regenerate-whole';
  dynamicCurve?: { time: number; picture: number; music: number }[];
  reason: string;
  preClimaxShift?: PreClimaxShiftPlan;
  recommendation?: ClimaxAlignmentRecommendation;
}

export interface DynamicTransition {
  pictureSeconds: number;
  direction: 'rise' | 'drop';
  expectedContrast: number;
  measuredContrast: number;
  strongestChangeSeconds: number;
  offsetSeconds: number;
  matched: boolean;
}

function measureTransitions(audio: ReturnType<typeof measureAudioContour>, cues: LibraryPicture['cues'], duration: number): DynamicTransition[] {
  return cues.slice(1).flatMap((cue, i) => {
    const previous = cues[i], delta = (cue.energy - previous.energy) / 100, time = cue.start;
    if (Math.abs(delta) < .18 || time < 1.5 || time > duration - 1.5) return [];
    // Windows stay inside the adjacent cues; middle turns carry the same weight
    // as the final launch. Loudness is evidence of contrast, not of emotion.
    const width = Math.min(2, (previous.end - previous.start) / 3, (cue.end - cue.start) / 3);
    if (width < .4) return [];
    const sign = Math.sign(delta), contrast = (t: number) =>
      (audio.meanBetween(t + .2, t + width) - audio.meanBetween(t - width, t - .2)) * sign;
    let best = time, strength = contrast(time);
    for (let t = Math.max(previous.start + width, time - 4); t <= Math.min(cue.end - width, time + 4); t += .1) {
      const value = contrast(t);
      if (value > strength) { best = t; strength = value; }
    }
    const measured = contrast(time), required = Math.min(.16, Math.max(.06, Math.abs(delta) * .3));
    return [{ pictureSeconds: time, direction: delta > 0 ? 'rise' as const : 'drop' as const,
      expectedContrast: Math.abs(delta), measuredContrast: measured,
      strongestChangeSeconds: roundTenth(best), offsetSeconds: roundTenth(Math.abs(best - time)),
      matched: measured >= required && Math.abs(best - time) <= 1.5 }];
  });
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function detectPreClimaxShift(
  audio: ReturnType<typeof measureAudioContour>,
  picture: LibraryPicture,
  cleanCues: ReadonlyArray<{ start: number; end: number; mood: string; energy: number }>,
  pictureClimaxStart: number,
  bpm?: number,
): PreClimaxShiftPlan | undefined {
  if (cleanCues.length < 3 || pictureClimaxStart < 10) return undefined;
  const openingCue = cleanCues[0];
  const cutStart = openingCue.end;
  const middleSpan = pictureClimaxStart - cutStart;
  if (cutStart < 3 || middleSpan < 6) return undefined;
  if (audio.audioClimaxSeconds <= pictureClimaxStart + 3.5) return undefined;

  // Measure baseline error on [cutStart, pictureClimaxStart] without shifting
  const step = 0.25;
  let baseErrSum = 0;
  let count = 0;
  for (let t = cutStart + 0.125; t < pictureClimaxStart; t += step) {
    baseErrSum += Math.abs(audio.at(t) - pictureTargetEnergyAt(picture, t));
    count++;
  }
  if (!count) return undefined;
  const baseErr = baseErrSum / count;

  const beat = bpm && Number.isFinite(bpm) && bpm >= 40 && bpm <= 240 ? 60 / bpm : 0.5;
  const maxDelay = Math.min(
    audio.audioClimaxSeconds - pictureClimaxStart + 2.0,
    picture.duration - pictureClimaxStart - 2.0,
  );
  if (maxDelay < 3.0) return undefined;

  let bestDelay = 0;
  let bestErr = baseErr;
  for (let d = Math.max(3.0, beat * 4); d <= maxDelay + 1e-6; d += beat) {
    let errSum = 0;
    for (let t = cutStart + 0.125; t < pictureClimaxStart; t += step) {
      errSum += Math.abs(audio.at(t + d) - pictureTargetEnergyAt(picture, t));
    }
    const err = errSum / count;
    if (err < bestErr - 0.04) {
      bestErr = err;
      bestDelay = d;
    }
  }
  if (bestDelay < 3.0) return undefined;

  const cutStartRounded = roundTenth(cutStart);
  const trimmedIntroSeconds = roundTenth(bestDelay);
  const cutEndRounded = roundTenth(cutStartRounded + trimmedIntroSeconds);
  const spanRounded = roundTenth(middleSpan);

  return {
    cutStartSeconds: cutStartRounded,
    cutEndSeconds: cutEndRounded,
    trimmedIntroSeconds,
    sourceMiddleStartSeconds: cutEndRounded,
    sourceMiddleEndSeconds: roundTenth(cutEndRounded + spanRounded),
    targetMiddleStartSeconds: cutStartRounded,
    targetMiddleEndSeconds: roundTenth(cutStartRounded + spanRounded),
  };
}

/**
 * Step 2 before Step 3: Trim bloated opening (`[cutStartSeconds, cutEndSeconds]`) at beat phase
 * and shift the delayed middle sections (`[sourceMiddleStartSeconds, sourceMiddleEndSeconds]`)
 * earlier into `[targetMiddleStartSeconds, targetMiddleEndSeconds]` with an equal-power crossfade,
 * before splicing the locally regenerated climax into `[targetMiddleEndSeconds, climaxEnd]`.
 */
export function reconformPreClimaxShift(
  source: AudioBuffer,
  shift: PreClimaxShiftPlan,
  fadeSeconds = 0.08,
): AudioBuffer {
  const rate = source.sampleRate;
  const out = new AudioBuffer({
    length: source.length,
    numberOfChannels: source.numberOfChannels,
    sampleRate: rate,
  });
  const cutStartFrame = frameAtOrAfter(shift.cutStartSeconds, rate);
  const srcMidStartFrame = frameAtOrAfter(shift.sourceMiddleStartSeconds, rate);
  const spanFrames = Math.min(
    frameAtOrAfter(shift.sourceMiddleEndSeconds - shift.sourceMiddleStartSeconds, rate),
    source.length - srcMidStartFrame,
    source.length - cutStartFrame,
  );
  const fadeFrames = Math.min(
    Math.max(1, Math.round(fadeSeconds * rate)),
    Math.floor(cutStartFrame / 2),
    Math.floor(spanFrames / 4),
  );

  for (let c = 0; c < source.numberOfChannels; c++) {
    const src = source.getChannelData(c);
    const dst = out.getChannelData(c);
    dst.set(src);
    for (let i = 0; i < spanFrames; i++) {
      dst[cutStartFrame + i] = src[srcMidStartFrame + i];
    }
    for (let i = 0; i < fadeFrames; i++) {
      const theta = ((i + 0.5) / fadeFrames) * (Math.PI * 0.5);
      const gainOut = Math.cos(theta);
      const gainIn = Math.sin(theta);
      const keepIdx = Math.min(source.length - 1, cutStartFrame + i);
      const shiftIdx = Math.min(source.length - 1, srcMidStartFrame + i);
      dst[cutStartFrame + i] = src[keepIdx] * gainOut + src[shiftIdx] * gainIn;
    }
  }
  return out;
}

export function chooseSunoInstrumentalBreakPreset(input: {
  style?: string;
  stylePrompt?: string;
  instruction?: string;
  mood?: string;
  targetKind?: ClimaxTargetKind;
}): SunoInstrumentalBreakPreset {
  const instructionText = String(input.instruction || '');
  for (const preset of SUNO_INSTRUMENTAL_BREAK_PRESETS) {
    if (instructionText.includes(preset.tag) || instructionText.includes(preset.label)) {
      return preset;
    }
  }
  const byTag = (tag: string) =>
    SUNO_INSTRUMENTAL_BREAK_PRESETS.find(item => item.tag === tag) || SUNO_INSTRUMENTAL_BREAK_PRESETS[3];

  const lowerInstruction = instructionText.toLowerCase();
  for (const preset of SUNO_INSTRUMENTAL_BREAK_PRESETS) {
    if (preset.keywords.some(keyword => lowerInstruction.includes(keyword.toLowerCase()))) {
      return preset;
    }
  }

  const combined = `${input.style || ''} ${input.stylePrompt || ''} ${input.mood || ''} ${instructionText}`.toLowerCase();
  const targetKind = input.targetKind || (
    /收束|减弱|留白|安静|平静|缓和|轻柔|降低|稀疏|calm|quiet|soft|gentle/.test(combined) ? 'calm' : 'climax'
  );

  if (targetKind === 'calm') {
    if (/国风|古风|古筝|武侠|仙侠|chinese|guzheng|oriental/.test(combined)) {
      return byTag('[Instrumental Break: Guzheng Solo]');
    }
    if (/悲|深沉|暗黑|苍凉|历史|三国|cello|somber|dark|melanchol/.test(combined)) {
      return byTag('[Instrumental Break: Cello Solo]');
    }
    if (/民谣|木吉他|温暖|旅行|folk|acoustic/.test(combined)) {
      return byTag('[Instrumental Break: Acoustic Guitar Solo]');
    }
    if (/自然|清新|田园|flute|pastoral/.test(combined)) {
      return byTag('[Instrumental Break: Flute Solo]');
    }
    return byTag('[Instrumental Break: Piano Solo]');
  }

  if (/三国|古战场|悲壮|二胡|erhu|dynasty|three kingdoms/.test(combined)) {
    return /战鼓|鼓点|冲锋|决战|爆发|节奏|踩点|drum|taiko|percussion/.test(combined)
      ? byTag('[Instrumental Break: Drum Solo]')
      : byTag('[Instrumental Break: Erhu Solo]');
  }
  if (/国风|古风|武侠|仙侠|古筝|guzheng|wuxia|xianxia/.test(combined)) {
    return byTag('[Instrumental Break: Guzheng Solo]');
  }
  if (/电子|科技|科幻|赛博|合成器|synth|electronic|cyber|sci-fi|edm|neon/.test(combined)) {
    return byTag('[Instrumental Break: Synth Solo]');
  }
  if (/摇滚|电吉他|金属|燃|rock|metal|distorted|punk/.test(combined)) {
    return byTag('[Instrumental Break: Distorted Guitar Solo]');
  }
  if (/号角|铜管|凯旋|英雄|进行曲|trumpet|brass|fanfare|heroic|march/.test(combined)) {
    return byTag('[Instrumental Break: Trumpet Solo]');
  }
  if (/爵士|萨克斯|都市|jazz|sax|noir/.test(combined)) {
    return byTag('[Instrumental Break: Saxophone Solo]');
  }
  if (/管弦|史诗|交响|弦乐|戏剧|电影|orchestra|symphon|epic|cinematic|violin|strings/.test(combined)) {
    return /鼓|打击|踩点|冲击|爆发|drum|percussion|impact/.test(combined)
      ? byTag('[Instrumental Break: Drum Solo]')
      : byTag('[Instrumental Break: Violin Solo]');
  }
  return byTag('[Instrumental Break: Drum Solo]');
}

export function normalizeSunoInfillWindow(
  durationSeconds: number,
  rawStartSeconds: number,
  rawEndSeconds: number,
  bpm?: number,
): { startSeconds: number; endSeconds: number } {
  if (!Number.isFinite(durationSeconds) || durationSeconds < SUNO_INFILL_MIN_SECONDS || durationSeconds > MAX_VIDEO_SECONDS) {
    throw new RangeError(`苏诺局部调整需要原曲总长在 ${SUNO_INFILL_MIN_SECONDS}–${MAX_VIDEO_SECONDS} 秒之间。`);
  }
  if (!Number.isFinite(rawStartSeconds) || !Number.isFinite(rawEndSeconds) || rawEndSeconds <= rawStartSeconds) {
    throw new RangeError('请提供有效的局部调整起止时间。');
  }
  const maxSpan = Math.min(SUNO_INFILL_MAX_SECONDS, durationSeconds);
  const minSpan = Math.min(SUNO_INFILL_MIN_SECONDS, maxSpan);
  let start = clamp(rawStartSeconds, 0, durationSeconds);
  let end = clamp(rawEndSeconds, 0, durationSeconds);

  if (bpm && Number.isFinite(bpm) && bpm >= 40 && bpm <= 240) {
    const beat = 60 / bpm;
    start = Math.floor(start / beat) * beat;
    end = Math.ceil(end / beat) * beat;
    start = clamp(start, 0, durationSeconds);
    end = clamp(end, 0, durationSeconds);
  }

  let span = end - start;
  if (span < minSpan) {
    const deficit = minSpan - span;
    const leadGrow = Math.min(start, deficit * 0.55);
    start -= leadGrow;
    end = Math.min(durationSeconds, end + (deficit - leadGrow));
    if (end - start < minSpan) {
      start = Math.max(0, end - minSpan);
    }
  } else if (span > maxSpan) {
    const center = (start + end) * 0.5;
    start = clamp(center - maxSpan * 0.5, 0, durationSeconds - maxSpan);
    end = start + maxSpan;
  }

  start = roundTenth(clamp(start, 0, durationSeconds - minSpan));
  end = roundTenth(clamp(end, start + minSpan, Math.min(durationSeconds, start + maxSpan)));
  if (end - start < minSpan - 1e-6) {
    end = roundTenth(Math.min(durationSeconds, start + minSpan));
    start = roundTenth(Math.max(0, end - minSpan));
  }
  return { startSeconds: start, endSeconds: end };
}

export function buildSunoInfillPlan(input: SunoInfillPlanInput): SunoInfillPlan {
  if (!input || typeof input !== 'object') {
    throw new TypeError('请提供局部调整规划参数。');
  }
  const instructionRaw = String(input.instruction || '').trim();
  if (VOCAL_REQUEST_RE.test(instructionRaw)) {
    throw new Error('幕谱仅生成纯音乐 BGM；局部调整指令不能加入人声或歌词。');
  }
  const { startSeconds, endSeconds } = normalizeSunoInfillWindow(
    input.durationSeconds,
    input.startSeconds,
    input.endSeconds,
    input.bpm,
  );
  const regionDurationSeconds = roundTenth(endSeconds - startSeconds);
  const targetKind: ClimaxTargetKind = input.targetKind || (
    /收束|减弱|留白|安静|平静|缓和|轻柔|降低|稀疏|calm|quiet|soft|gentle/i.test(instructionRaw)
      ? 'calm'
      : /过渡|递进|铺垫|爬升|lift|build/i.test(instructionRaw)
        ? 'lift'
        : 'climax'
  );
  const preset = chooseSunoInstrumentalBreakPreset({
    style: input.style,
    stylePrompt: input.stylePrompt,
    instruction: instructionRaw,
    mood: input.mood,
    targetKind,
  });

  const hits = (input.hitPointsInWindow || [])
    .filter(point => Number.isFinite(point) && point >= startSeconds && point <= endSeconds)
    .map(point => roundTenth(point - startSeconds))
    .slice(0, 8);

  const defaultInstruction = targetKind === 'calm'
    ? `将 ${startSeconds.toFixed(1)}s–${endSeconds.toFixed(1)}s 收束为平稳克制的纯器乐铺垫（${preset.label}），压低鼓组密度以贴合画面平静叙事`
    : targetKind === 'lift'
      ? `将 ${startSeconds.toFixed(1)}s–${endSeconds.toFixed(1)}s 调整为层层推进的纯器乐爬升段（${preset.label}），顺承画面节奏抬升`
      : `将 ${startSeconds.toFixed(1)}s–${endSeconds.toFixed(1)}s 重塑为高能量纯器乐高潮段（${preset.label}），强化重音冲击与配器厚度以契合画面高潮`;

  const instruction = instructionRaw || defaultInstruction;
  const basePrompt = String(input.stylePrompt || input.style || 'Cinematic instrumental soundtrack')
    .replace(/\s+/g, ' ')
    .trim();
  const sanitizedBase = basePrompt.slice(0, 260).replace(/[,;.\s]+$/, '');
  const bpmClause = input.bpm && Number.isFinite(input.bpm) && input.bpm >= 40 && input.bpm <= 240
    ? `${Math.round(input.bpm)} BPM`
    : '';
  const dynamicClause = targetKind === 'calm'
    ? `restrained atmospheric instrumental bridge, gentle dynamic dip, sparse percussion, smooth transition`
    : targetKind === 'lift'
      ? `rising instrumental build-up, crescendo tension, driving pulse leading into climax`
      : `explosive instrumental climax section, high dynamic energy, powerful percussion accents, full arrangement impact`;
  const hitClause = hits.length
    ? `synchronized rhythmic accents at ${hits.slice(0, 4).map(t => `+${t.toFixed(1)}s`).join(', ')}`
    : '';

  const styleParts = [
    sanitizedBase || 'Cinematic instrumental soundtrack',
    'instrumental only, no vocals',
    bpmClause,
    dynamicClause,
    hitClause,
  ].filter(Boolean);
  const musicStyle = styleParts.join(', ');

  return {
    startSeconds,
    endSeconds,
    regionDurationSeconds,
    targetKind,
    presetLabel: preset.label,
    presetTag: preset.tag,
    infillLyrics: preset.tag,
    musicStyle,
    instruction,
    hitPointsInWindow: hits,
  };
}

const ENERGY_HOP_SECONDS = 0.1;
// Musical section dynamic range (quiet verse ~ -18dB to loud chorus 0dB).
const ENERGY_FLOOR_DB = -20;
const CONTOUR_SECONDS = 0.8;
const CLIMAX_WINDOW_SECONDS = 3.0;
const ACCENT_WINDOW_SECONDS = 0.15;

function measureAudioContour(source: AudioBuffer) {
  if (!source || !Number.isSafeInteger(source.length) || source.length <= 0 ||
      !Number.isFinite(source.sampleRate) || source.sampleRate < 3_000 || source.sampleRate > 384_000 ||
      !Number.isInteger(source.numberOfChannels) || source.numberOfChannels < 1) {
    throw new TypeError('需要有效的已解码音轨以分析高潮契合度。');
  }
  const hop = Math.max(1, Math.round(source.sampleRate * ENERGY_HOP_SECONDS));
  const raw: number[] = [];
  let peak = 0;
  for (let first = 0; first < source.length; first += hop) {
    let sum = 0;
    let count = 0;
    for (let c = 0; c < source.numberOfChannels; c++) {
      const channel = source.getChannelData(c);
      for (let n = first; n < Math.min(first + hop, source.length); n += 4) {
        if (!Number.isFinite(channel[n])) throw new Error('音轨含无效采样。');
        sum += channel[n] ** 2;
        count++;
      }
    }
    const v = Math.sqrt(sum / Math.max(1, count));
    raw.push(v);
    peak = Math.max(peak, v);
  }
  const level = raw.map(v =>
    Math.max(0, Math.min(1, 1 - (20 * Math.log10(Math.max(v, 1e-9) / Math.max(peak, 1e-9))) / ENERGY_FLOOR_DB)),
  );
  const radius = Math.max(1, Math.round(CONTOUR_SECONDS / 2 / ENERGY_HOP_SECONDS));
  const prefix = [0];
  for (const v of level) prefix.push(prefix[prefix.length - 1] + v);
  const contour = level.map((_, i) => {
    const a = Math.max(0, i - radius);
    const b = Math.min(level.length, i + radius + 1);
    return (prefix[b] - prefix[a]) / (b - a);
  });

  const climaxRadius = Math.max(1, Math.round(CLIMAX_WINDOW_SECONDS / 2 / ENERGY_HOP_SECONDS));
  const sectionContour = level.map((_, i) => {
    const a = Math.max(0, i - climaxRadius);
    const b = Math.min(level.length, i + climaxRadius + 1);
    return (prefix[b] - prefix[a]) / (b - a);
  });

  const flux = level.map((v, i) =>
    i < 1 ? 0 : Math.max(0, v - Math.max(...level.slice(Math.max(0, i - 3), i))),
  );
  const sortedFlux = [...flux].filter(v => v > 0).sort((a, b) => a - b);
  const typicalAccent = Math.max(0.02, sortedFlux[Math.floor(sortedFlux.length * 0.9)] ?? 0);
  const index = (t: number) => Math.max(0, Math.min(level.length - 1, Math.floor(t / ENERGY_HOP_SECONDS)));

  let peakIndex = 0;
  for (let i = 1; i < sectionContour.length; i++) {
    if (sectionContour[i] > sectionContour[peakIndex]) peakIndex = i;
  }

  return {
    peak,
    at: (t: number) => contour[index(t)] ?? 0,
    sectionAt: (t: number) => sectionContour[index(t)] ?? 0,
    meanBetween: (start: number, end: number) => {
      const a = index(start);
      const b = Math.max(a + 1, Math.min(level.length, Math.ceil(end / ENERGY_HOP_SECONDS)));
      return (prefix[b] - prefix[a]) / Math.max(1, b - a);
    },
    accent: (t: number) => {
      let best = 0;
      for (let i = index(t - ACCENT_WINDOW_SECONDS); i <= index(t + ACCENT_WINDOW_SECONDS); i++) {
        best = Math.max(best, flux[i] ?? 0);
      }
      return Math.min(1, best / typicalAccent);
    },
    audioClimaxSeconds: roundTenth(Math.min(source.duration, (peakIndex + 0.5) * ENERGY_HOP_SECONDS)),
    audioClimaxEnergy: sectionContour[peakIndex] ?? 0,
  };
}

function pictureTargetEnergyAt(picture: LibraryPicture, t: number): number {
  const cue = picture.cues.find(c => t >= c.start && t < c.end) || picture.cues.at(-1);
  const cueEnergy = clamp((cue?.energy ?? 50) / 100, 0, 1);
  return picture.motionGuide
    ? clamp(cueEnergy * 0.65 + motionMusicEnergyAt(picture.motionGuide, t) * 0.35, 0, 1)
    : cueEnergy;
}

/**
 * Analyze whether a BGM's climax and dynamic contour match the video picture's climax & cues,
 * and produce a ready-to-run Suno `局部调整` (`gen_infill`) recommendation when misaligned.
 */
export function analyzeClimaxAlignment(
  buffer: AudioBuffer,
  picture: LibraryPicture,
  options: { bpm?: number; style?: string; stylePrompt?: string } = {},
): ClimaxAlignmentReport {
  const audio = measureAudioContour(buffer);
  const duration = Math.min(buffer.duration, picture.duration > 0 ? picture.duration : buffer.duration);
  const canSunoInfill = buffer.duration >= SUNO_INFILL_MIN_SECONDS;

  const cleanCues = (picture.cues || [])
    .filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start && c.start < duration)
    .map(c => ({
      start: clamp(c.start, 0, duration),
      end: clamp(c.end, 0, duration),
      mood: (c as { mood?: string; emotion?: string }).mood || c.emotion || '',
      energy: clamp(c.energy, 0, 100),
    }));

  const musicSamples: number[] = [];
  const targetSamples: number[] = [];
  for (let t = 0.125; t < duration; t += 0.25) {
    musicSamples.push(audio.at(t));
    targetSamples.push(pictureTargetEnergyAt(picture, t));
  }
  const n = Math.max(1, musicSamples.length);
  const mean = (arr: number[]) => arr.reduce((s, x) => s + x, 0) / n;
  const mm = mean(musicSamples);
  const mt = mean(targetSamples);
  let sq = 0;
  let cov = 0;
  let vm = 0;
  let vt = 0;
  for (let i = 0; i < musicSamples.length; i++) {
    sq += (musicSamples[i] - targetSamples[i]) ** 2;
    cov += (musicSamples[i] - mm) * (targetSamples[i] - mt);
    vm += (musicSamples[i] - mm) ** 2;
    vt += (targetSamples[i] - mt) ** 2;
  }
  const levelAgreement = 1 - Math.sqrt(sq / n);
  const contourAgreement = vt / n < 1e-4 || vm / n < 1e-6
    ? levelAgreement
    : 0.45 * levelAgreement + 0.55 * ((1 + cov / Math.sqrt(vm * vt)) / 2);
  const hits = [...new Set((picture.hitPoints || []).filter(t => Number.isFinite(t) && t > 0.5 && t < duration - 0.5))]
    .sort((a, b) => a - b)
    .slice(0, 80);
  const accentAgreement = hits.length
    ? hits.reduce((s, h) => s + audio.accent(h), 0) / hits.length
    : undefined;
  const overallAgreement = clamp(
    accentAgreement === undefined ? contourAgreement : contourAgreement * 0.75 + accentAgreement * 0.25,
    0,
    1,
  );

  // Locate picture climax cue or sliding 4s peak window.
  let pictureClimaxStart = 0;
  let pictureClimaxEnd = Math.min(duration, Math.max(4, duration * 0.4));
  let pictureClimaxEnergy = 0;
  let pictureClimaxMood = '';

  if (cleanCues.length) {
    let bestCue = cleanCues[0];
    let bestScore = -1;
    for (const cue of cleanCues) {
      let sum = 0;
      let steps = 0;
      for (let t = cue.start + 0.1; t < cue.end; t += 0.25) {
        sum += pictureTargetEnergyAt(picture, t);
        steps++;
      }
      const meanTarget = steps ? sum / steps : cue.energy / 100;
      if (meanTarget > bestScore) {
        bestScore = meanTarget;
        bestCue = cue;
      }
    }
    pictureClimaxStart = bestCue.start;
    pictureClimaxEnd = bestCue.end;
    pictureClimaxEnergy = clamp(bestScore, 0, 1);
    pictureClimaxMood = bestCue.mood;
  } else {
    const win = Math.min(6, Math.max(3, duration * 0.25));
    let bestStart = 0;
    let bestMean = -1;
    for (let s = 0; s + win <= duration; s += 0.5) {
      let sum = 0;
      let steps = 0;
      for (let t = s + 0.125; t < s + win; t += 0.25) {
        sum += pictureTargetEnergyAt(picture, t);
        steps++;
      }
      const m = sum / Math.max(1, steps);
      if (m > bestMean) {
        bestMean = m;
        bestStart = s;
      }
    }
    pictureClimaxStart = bestStart;
    pictureClimaxEnd = Math.min(duration, bestStart + win);
    pictureClimaxEnergy = clamp(bestMean, 0, 1);
  }

  // Within the picture climax cue, locate the peak 3s sub-window for precise offset measurement.
  let pictureClimaxSeconds = roundTenth((pictureClimaxStart + pictureClimaxEnd) * 0.5);
  let peakSubEnergy = -1;
  const subWin = Math.min(CLIMAX_WINDOW_SECONDS, pictureClimaxEnd - pictureClimaxStart);
  if (subWin > 0.5) {
    for (let s = pictureClimaxStart; s + subWin <= pictureClimaxEnd + 1e-6; s += 0.25) {
      let sum = 0;
      let count = 0;
      for (let t = s + 0.1; t < s + subWin; t += 0.2) {
        sum += pictureTargetEnergyAt(picture, t);
        count++;
      }
      const m = sum / Math.max(1, count);
      if (m > peakSubEnergy) {
        peakSubEnergy = m;
        pictureClimaxSeconds = roundTenth(s + subWin * 0.5);
      }
    }
  }

  const audioEnergyAtPictureClimax = clamp(audio.meanBetween(pictureClimaxStart, pictureClimaxEnd), 0, 1);
  const climaxOffsetSeconds = roundTenth(Math.abs(audio.audioClimaxSeconds - pictureClimaxSeconds));
  // Deficit compares picture climax demand & track's own climax potential against what actually plays during the picture climax.
  const expectedClimaxLevel = Math.max(pictureClimaxEnergy, Math.min(0.92, audio.audioClimaxEnergy));
  const climaxEnergyDeficit = clamp(expectedClimaxLevel - audioEnergyAtPictureClimax, 0, 1);

  // Also check if a calm narrative cue is overpowered by near-climax music when the climax itself is already satisfied.
  let worstCalmCue: { start: number; end: number; mood: string; excess: number } | undefined;
  for (const cue of cleanCues) {
    if (cue.end - cue.start < 4) continue;
    const cueTarget = cue.energy / 100;
    if (cueTarget <= 0.38) {
      const cueAudio = audio.meanBetween(cue.start, cue.end);
      const excess = cueAudio - cueTarget;
      if (cueAudio >= 0.78 && excess >= 0.35 && (!worstCalmCue || excess > worstCalmCue.excess)) {
        worstCalmCue = { start: cue.start, end: cue.end, mood: cue.mood, excess };
      }
    }
  }

  let mismatchKind: ClimaxAlignmentReport['mismatchKind'] = 'aligned';
  let reason = `当前 BGM 高潮位置（${audio.audioClimaxSeconds.toFixed(1)}s）与画面高潮（${pictureClimaxStart.toFixed(1)}s–${pictureClimaxEnd.toFixed(1)}s）起伏基本契合（匹配度 ${Math.round(overallAgreement * 100)}%）。`;
  let targetStart = Math.max(0, pictureClimaxStart - 2.0);
  let targetEnd = Math.min(buffer.duration, pictureClimaxEnd + 1.5);
  let targetKind: ClimaxTargetKind = 'climax';
  let targetMood = pictureClimaxMood;

  let preClimaxShift: PreClimaxShiftPlan | undefined;
  if (
    pictureClimaxEnergy >= 0.62 &&
    climaxOffsetSeconds > 2.2 &&
    (climaxEnergyDeficit >= 0.15 || audio.audioClimaxEnergy - audioEnergyAtPictureClimax >= 0.16)
  ) {
    mismatchKind = 'climax-shifted';
    preClimaxShift = detectPreClimaxShift(audio, picture, cleanCues, pictureClimaxStart, options.bpm);
    if (preClimaxShift) {
      targetStart = preClimaxShift.targetMiddleEndSeconds;
      targetEnd = Math.min(buffer.duration, pictureClimaxEnd);
      reason = `前奏铺垫多占了约 ${preClimaxShift.trimmedIntroSeconds.toFixed(1)}s（0–${preClimaxShift.cutEndSeconds.toFixed(1)}s），导致原曲 ${preClimaxShift.sourceMiddleStartSeconds.toFixed(1)}s–${preClimaxShift.sourceMiddleEndSeconds.toFixed(1)}s 的推进/蓄力段延后、高潮被挤到 ${audio.audioClimaxSeconds.toFixed(1)}s。已规划先在 ${preClimaxShift.cutStartSeconds.toFixed(1)}s 处等拍裁掉多余铺垫并将推进/蓄力段前移归位至 ${preClimaxShift.targetMiddleStartSeconds.toFixed(1)}s–${preClimaxShift.targetMiddleEndSeconds.toFixed(1)}s，再对 ${targetStart.toFixed(1)}s–${targetEnd.toFixed(1)}s 执行局部高潮重塑。`;
    } else {
      reason = `画面高潮在 ${pictureClimaxStart.toFixed(1)}s–${pictureClimaxEnd.toFixed(1)}s（峰值 ${pictureClimaxSeconds.toFixed(1)}s，目标能量 ${Math.round(pictureClimaxEnergy * 100)}%），但音乐高潮偏在 ${audio.audioClimaxSeconds.toFixed(1)}s（偏差 ${climaxOffsetSeconds.toFixed(1)}s，超出 ±1.5s 连贯微调范围），画面高潮段音乐能量仅 ${Math.round(audioEnergyAtPictureClimax * 100)}%。建议对该区间执行局部调整，重塑高潮爆发。`;
    }
  } else if (pictureClimaxEnergy >= 0.65 && climaxEnergyDeficit >= 0.18) {
    mismatchKind = 'climax-deficit';
    reason = `画面高潮段 ${pictureClimaxStart.toFixed(1)}s–${pictureClimaxEnd.toFixed(1)}s 需要 ${Math.round(pictureClimaxEnergy * 100)}% 的情绪张力，但当前音乐在该段平均能量仅 ${Math.round(audioEnergyAtPictureClimax * 100)}%（缺口 ${Math.round(climaxEnergyDeficit * 100)}%），起伏平淡。建议对该段做局部高潮强化。`;
  } else if (worstCalmCue) {
    mismatchKind = 'overpowering-calm';
    targetStart = Math.max(0, worstCalmCue.start - 1.0);
    targetEnd = Math.min(buffer.duration, worstCalmCue.end + 1.0);
    targetKind = 'calm';
    targetMood = worstCalmCue.mood;
    reason = `画面在 ${worstCalmCue.start.toFixed(1)}s–${worstCalmCue.end.toFixed(1)}s 为平稳叙事段，但当前音乐能量过高（超出目标 ${Math.round(worstCalmCue.excess * 100)}%），喧宾夺主。建议对该段做局部收束调整。`;
  }

  const transitions = measureTransitions(audio, picture.cues, duration);
  const missed = transitions.filter(t => !t.matched);
  const lastCue = cleanCues.at(-1);
  // Allow the final two seconds for a real cadence/tail. A sustained high final
  // cue should not dissolve several seconds before the picture is finished.
  const earlyFadeout = !!lastCue && lastCue.energy >= 65 && lastCue.end - lastCue.start >= 8
    && audio.meanBetween(Math.max(lastCue.start, duration - 5), duration - 2)
      < audio.meanBetween(Math.max(lastCue.start, duration - 9), duration - 5) - .2;
  if (mismatchKind === 'aligned' && missed.length) {
    mismatchKind = 'transition-missed';
    const turn = missed[0];
    targetStart = Math.max(0, turn.pictureSeconds - 3);
    targetEnd = Math.min(buffer.duration, turn.pictureSeconds + 7);
    targetKind = turn.direction === 'rise' ? 'lift' : 'calm';
    targetMood = cleanCues.find(c => c.start === turn.pictureSeconds)?.mood || '';
    reason = `画面转折 ${missed.map(t => `${t.pictureSeconds.toFixed(1)}s（${t.direction === 'rise' ? '起跳' : '回落'}）`).join('、')} 未体现足够且及时的音乐反差；结尾高潮匹配不能代替中段转折检查。`;
  }
  if (earlyFadeout) {
    if (mismatchKind === 'aligned') mismatchKind = 'early-fadeout';
    reason += ' 末段高能量画面结束前音乐已提前衰减，需保留高潮到最后短收束。';
  }
  const needsLocalAdjustment = mismatchKind !== 'aligned';
  const issueCount = missed.length + (earlyFadeout ? 1 : 0)
    + (['climax-deficit', 'climax-shifted', 'overpowering-calm'].includes(mismatchKind) ? 1 : 0);
  const repairStrategy = !needsLocalAdjustment ? 'none' as const
    : issueCount > 1 || !canSunoInfill ? 'regenerate-whole' as const : 'local-infill' as const;
  let recommendation: ClimaxAlignmentRecommendation | undefined;
  if (canSunoInfill) {
    const plan = buildSunoInfillPlan({
      durationSeconds: buffer.duration,
      startSeconds: targetStart,
      endSeconds: targetEnd,
      style: options.style,
      stylePrompt: options.stylePrompt,
      mood: targetMood,
      bpm: options.bpm,
      targetKind,
      targetEnergy: targetKind === 'calm' ? 0.35 : pictureClimaxEnergy,
      hitPointsInWindow: hits,
    });
    recommendation = {
      ...plan,
      reason,
      ...(preClimaxShift ? { preClimaxShift } : {}),
    };
  }

  return {
    needsLocalAdjustment,
    canSunoInfill,
    overallAgreement,
    pictureClimaxSeconds,
    pictureClimaxStartSeconds: roundTenth(pictureClimaxStart),
    pictureClimaxEndSeconds: roundTenth(pictureClimaxEnd),
    audioClimaxSeconds: audio.audioClimaxSeconds,
    climaxOffsetSeconds,
    pictureClimaxEnergy,
    audioEnergyAtPictureClimax,
    climaxEnergyDeficit,
    mismatchKind,
    dynamicCurve: musicSamples.flatMap((music, i) => i % 2 === 0
      ? [{ time: .125 + i * .25, picture: targetSamples[i], music }] : []),
    transitions,
    earlyFadeout,
    repairStrategy,
    reason,
    ...(preClimaxShift ? { preClimaxShift } : {}),
    ...(recommendation ? { recommendation } : {}),
  };
}

/** Rank decoded originals, before edits. Never manufacture a pass by stretching,
 * gain riding or splicing. A ranking is not listening/style approval. */
export function compareMusicCandidates(candidates: readonly AudioBuffer[], picture: LibraryPicture) {
  if (!candidates.length) throw new Error('需要实际已解码的候选音轨。');
  const ranked = candidates.map((buffer, candidateIndex) => {
    const alignment = analyzeClimaxAlignment(buffer, picture);
    const transitions = alignment.transitions || [];
    const transitionAgreement = transitions.length ? transitions.filter(t => t.matched).length / transitions.length : 1;
    const durationDifferenceSeconds = buffer.duration - picture.duration;
    const durationUsable = Math.abs(durationDifferenceSeconds) < 2;
    const score = alignment.overallAgreement * .6 + transitionAgreement * .3
      + (alignment.earlyFadeout ? 0 : .1) - (durationUsable ? 0 : .2);
    return { candidateIndex, durationSeconds: buffer.duration, durationDifferenceSeconds,
      score, durationUsable, alignment, structurallyEligible: durationUsable && !alignment.needsLocalAdjustment };
  }).sort((a, b) => Number(b.structurallyEligible) - Number(a.structurallyEligible) || b.score - a.score);
  return { ranked, selectedCandidateIndex: ranked[0].structurallyEligible ? ranked[0].candidateIndex : null,
    bestCandidateIndex: ranked[0].candidateIndex,
    nextAction: ranked[0].structurallyEligible ? 'fit-whole-song' : ranked[0].alignment.repairStrategy,
    listeningVerified: false as const };
}

export interface FitSunoRegionInfillOptions {
  original: AudioBuffer;
  candidates: readonly AudioBuffer[];
  start: number;
  end: number;
  picture?: LibraryPicture;
  targetKind?: ClimaxTargetKind;
  fadeSeconds?: number;
  preClimaxShift?: PreClimaxShiftPlan;
  /** Explicit opt-in only. Default local replacements also avoid WSOLA. */
  allowRetime?: boolean;
}

export interface FitSunoRegionInfillResult {
  buffer: AudioBuffer;
  selectedCandidateIndex: number;
  candidateMode: 'section-clip' | 'full-song-slice';
  renditionReport: RegionRenditionReport;
  regionReport: MusicRegionReport;
  preClimaxShiftApplied?: PreClimaxShiftPlan;
  alignmentAfter?: ClimaxAlignmentReport;
  boundaryDiagnostics: SunoInfillBoundaryDiagnostic[];
  musicalContinuityVerified: false;
}

export interface SunoInfillBoundaryDiagnostic {
  candidateIndex: number;
  status: 'inconclusive' | 'consistent-context' | 'needs-native-assembly' | 'inconsistent-context';
  incoming?: { candidateSeconds: number; originalSeconds: number; similarity: number; uniqueness: number; confident: boolean };
  outgoing?: { candidateSeconds: number; originalSeconds: number; similarity: number; uniqueness: number; confident: boolean };
  mappingDriftSeconds?: number;
  musicalContinuityVerified: false;
}

/** Context fingerprints locate a musical passage, not a sample-identical or listening-verified edit. */
function infillContextFeatures(buffer: AudioBuffer, from: number, until: number) {
  const rate = Math.min(8000, buffer.sampleRate), size = 1024, hopSeconds = .04;
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const pcm = new Float64Array(Math.max(0, Math.floor((until - from) * rate)));
  const ratio = buffer.sampleRate / rate;
  for (let i = 0; i < pcm.length; i++) {
    const first = Math.floor(from * buffer.sampleRate + i * ratio);
    const last = Math.min(buffer.length, Math.floor(from * buffer.sampleRate + (i + 1) * ratio));
    let sum = 0;
    for (let n = first; n < last; n++) for (const channel of channels) sum += channel[n];
    pcm[i] = sum / Math.max(1, (last - first) * channels.length);
  }
  const frames: Float64Array[] = [], times: number[] = [];
  const low = Math.ceil(80 * size / rate), high = Math.min(size / 2 - 1, Math.floor(3500 * size / rate));
  for (let first = 0; first + size <= pcm.length; first += Math.round(hopSeconds * rate)) {
    const real = new Float64Array(size), imaginary = new Float64Array(size);
    for (let i = 0; i < size; i++) real[i] = pcm[first + i] * (.5 - .5 * Math.cos(2 * Math.PI * i / (size - 1)));
    // Bounded radix-2 magnitude FFT; no new runtime dependency or phase assumptions.
    for (let i = 1, j = 0; i < size; i++) {
      let bit = size >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) [real[i], real[j]] = [real[j], real[i]];
    }
    for (let width = 2; width <= size; width <<= 1) {
      const angle = -2 * Math.PI / width, wr = Math.cos(angle), wi = Math.sin(angle);
      for (let base = 0; base < size; base += width) {
        let pr = 1, pi = 0;
        for (let i = 0; i < width / 2; i++) {
          const even = base + i, odd = even + width / 2;
          const r = real[odd] * pr - imaginary[odd] * pi, im = real[odd] * pi + imaginary[odd] * pr;
          real[odd] = real[even] - r; imaginary[odd] = imaginary[even] - im;
          real[even] += r; imaginary[even] += im;
          const next = pr * wr - pi * wi; pi = pr * wi + pi * wr; pr = next;
        }
      }
    }
    const feature = Float64Array.from({ length: high - low + 1 }, (_, i) => Math.log1p(Math.hypot(real[low + i], imaginary[low + i]) * .2));
    const mean = feature.reduce((sum, value) => sum + value, 0) / feature.length;
    let norm = 0;
    for (let i = 0; i < feature.length; i++) { feature[i] -= mean; norm += feature[i] ** 2; }
    norm = Math.sqrt(norm);
    if (norm > 1e-8) for (let i = 0; i < feature.length; i++) feature[i] /= norm;
    frames.push(feature); times.push(from + first / rate);
  }
  return { frames, times };
}

/** Reject only independently identifiable context anchors; repeated tones/unknown new music remain inconclusive. */
export function diagnoseSunoInfillBoundaries(
  original: AudioBuffer, candidate: AudioBuffer, start: number, end: number, candidateIndex = 0,
): SunoInfillBoundaryDiagnostic {
  const report: SunoInfillBoundaryDiagnostic = { candidateIndex, status: 'inconclusive', musicalContinuityVerified: false };
  // This check concerns short native replace-section results. A full song has a different time origin.
  if (candidate.duration > (end - start) * 1.4 || candidate.duration < 3 || original.sampleRate < 8000 || candidate.sampleRate < 8000) return report;
  const ref = infillContextFeatures(original, Math.max(0, start - 4), Math.min(original.duration, end + 4));
  const clip = infillContextFeatures(candidate, 0, candidate.duration);
  const count = Math.min(47, Math.floor(clip.frames.length / 3));
  if (count < 12) return report;
  const match = (first: number, expected: number) => {
    const scores: Array<{ score: number; at: number }> = [];
    for (let at = 0; at + count <= ref.frames.length; at++) {
      if (Math.abs(ref.times[at] - expected) > 4) continue;
      let score = 0;
      for (let n = 0; n < count; n++) {
        const a = clip.frames[first + n], b = ref.frames[at + n];
        for (let band = 0; band < a.length; band++) score += a[band] * b[band];
      }
      scores.push({ score: score / count, at });
    }
    scores.sort((a, b) => b.score - a.score);
    if (!scores.length) return undefined;
    const best = scores[0], competing = scores.find(s => Math.abs(ref.times[s.at] - ref.times[best.at]) > .4);
    const uniqueness = best.score - (competing?.score ?? best.score);
    return { candidateSeconds: clip.times[first], originalSeconds: ref.times[best.at], similarity: best.score,
      uniqueness, confident: best.score >= .65 && uniqueness >= .045 };
  };
  report.incoming = match(0, start);
  report.outgoing = match(clip.frames.length - count, end - count * .04);
  if (report.incoming?.confident && report.outgoing?.confident) {
    report.mappingDriftSeconds = (report.outgoing.originalSeconds - report.outgoing.candidateSeconds)
      - (report.incoming.originalSeconds - report.incoming.candidateSeconds);
    report.status = Math.abs(report.mappingDriftSeconds) > .5 ? 'needs-native-assembly' : 'consistent-context';
  }
  return report;
}

/** A full song's duration does not prove the two selected boundaries survived.
 * Match independently preserved outer context; the extra two-second gap avoids
 * treating the native editor's regenerated context handles as unchanged PCM. */
export function diagnoseSunoWholeSongBoundaries(
  original: AudioBuffer, candidate: AudioBuffer, start: number, end: number, candidateIndex = 0,
): SunoInfillBoundaryDiagnostic {
  const report: SunoInfillBoundaryDiagnostic = { candidateIndex, status: 'inconclusive', musicalContinuityVerified: false };
  if (original.sampleRate < 8000 || candidate.sampleRate < 8000) return report;
  const match = (from: number, until: number) => {
    if (until - from < .7) return undefined;
    const ref = infillContextFeatures(original, from, until);
    const search = infillContextFeatures(candidate, Math.max(0, from - 4), Math.min(candidate.duration, until + 4));
    const count = Math.min(47, ref.frames.length);
    if (count < 12 || search.frames.length < count) return undefined;
    const scores: Array<{ score: number; at: number }> = [];
    for (let at = 0; at + count <= search.frames.length; at++) {
      let score = 0;
      for (let n = 0; n < count; n++) {
        const a = ref.frames[n], b = search.frames[at + n];
        for (let band = 0; band < a.length; band++) score += a[band] * b[band];
      }
      scores.push({ score: score / count, at });
    }
    scores.sort((a, b) => b.score - a.score);
    const best = scores[0], competing = scores.find(value => Math.abs(search.times[value.at] - search.times[best.at]) > .4);
    if (!best || !competing) return undefined;
    const uniqueness = best.score - competing.score;
    return { candidateSeconds: search.times[best.at], originalSeconds: ref.times[0], similarity: best.score,
      uniqueness, confident: best.score >= .65 && uniqueness >= .045 };
  };
  report.incoming = match(Math.max(0, start - 4), Math.max(0, start - 2));
  report.outgoing = match(Math.min(original.duration, end + 2), Math.min(original.duration, end + 4));
  if (report.incoming?.confident && report.outgoing?.confident) {
    report.mappingDriftSeconds = (report.outgoing.candidateSeconds - report.outgoing.originalSeconds)
      - (report.incoming.candidateSeconds - report.incoming.originalSeconds);
    // 40ms fingerprints give coarse acoustic positions, not sample identity.
    // A >50ms independent disagreement must not be hidden by the splice fade.
    report.status = Math.abs(report.mappingDriftSeconds) <= .05 ? 'consistent-context' : 'inconsistent-context';
  }
  return report;
}

function fitDirectSectionClip(
  candidate: AudioBuffer,
  referenceDuration: number,
  start: number,
  end: number,
  picture?: LibraryPicture,
  allowRetime = false,
): { buffer: AudioBuffer; report: RegionRenditionReport } {
  const regionDuration = end - start;
  let source = candidate, offset = 0;
  if (!allowRetime) {
    const wanted = Math.round(regionDuration * candidate.sampleRate);
    const excess = (candidate.length - wanted) / candidate.sampleRate;
    if (excess < -1 / candidate.sampleRate || excess > Math.min(2.5, regionDuration * .25)) {
      throw new Error('局部候选没有足够的原速片段，或额外上下文过长；默认不使用 WSOLA 拉伸。');
    }
    // Native section results may include short context handles. Select ONE
    // continuous original-speed interval; never loop, splice or stretch it.
    const contour = measureAudioContour(candidate);
    let best = Infinity;
    for (let at = 0; at <= Math.max(0, excess) + .001; at += .025) {
      let error = 0, count = 0;
      for (let t = start + .2; t < end - .2; t += .2) {
        error += picture ? Math.abs(contour.at(t - start + at) - pictureTargetEnergyAt(picture, t)) : Math.abs(at - excess / 2);
        count++;
      }
      // Include the local launch/drop, not the unchanged final climax, in the
      // offset selection. A louder clip alone must not win a calm-to-loud turn.
      for (const [i, cue] of (picture?.cues || []).entries()) {
        if (!i || cue.start < start + 1 || cue.start > end - 1) continue;
        const delta = (cue.energy - picture!.cues[i - 1].energy) / 100;
        if (Math.abs(delta) < .18) continue;
        const t = cue.start - start + at;
        const change = contour.meanBetween(t + .2, t + 1) - contour.meanBetween(t - 1, t - .2);
        error += Math.max(0, Math.abs(delta) * .3 - change * Math.sign(delta)) * Math.max(1, count);
      }
      if (error < best) { best = error; offset = at; }
    }
    source = new AudioBuffer({ length: wanted, numberOfChannels: candidate.numberOfChannels, sampleRate: candidate.sampleRate });
    const first = Math.min(candidate.length - wanted, Math.round(offset * candidate.sampleRate));
    offset = first / candidate.sampleRate;
    for (let c = 0; c < candidate.numberOfChannels; c++) source.getChannelData(c).set(candidate.getChannelData(c).subarray(first, first + wanted));
  }
  const rendition = fitRegionRendition({
    candidate: source,
    referenceDuration: regionDuration,
    start: 0,
    end: regionDuration,
  });
  const limitations = [
    '苏诺局部调整（gen_infill）生成的片段已对齐到选区长度，并在选区边界使用短交叉淡入淡出衔接，选区外采样保持 100% 原样。',
  ];
  if (!allowRetime) limitations.push(`从新生成片段 ${offset.toFixed(3)}s 连续取用 ${regionDuration.toFixed(3)}s，保持原速；未循环、硬拼接或使用 WSOLA。`);
  if (rendition.report.method === 'wsola') {
    limitations.push('局部替换片段使用 WSOLA 保音高微调对齐选区采样数，原曲未参与变速。');
  }
  return {
    buffer: rendition.buffer,
    report: {
      ...rendition.report,
      sourceDurationSeconds: candidate.duration,
      sourceStartSeconds: offset,
      sourceEndSeconds: offset + regionDuration,
      durationRatio: candidate.duration / regionDuration,
      referenceDurationSeconds: referenceDuration,
      startSeconds: start,
      endSeconds: end,
      limitations,
    },
  };
}

/**
 * Fit 1 or 2 Suno `局部调整` (`gen_infill`) candidate buffers into `[start, end]` of `original`,
 * accepting only native whole-song assemblies with independently matched outer boundaries.
 * Raw section clips remain diagnostic inputs until Suno has assembled their full song.
 */
export function fitSunoRegionInfill(options: FitSunoRegionInfillOptions): FitSunoRegionInfillResult {
  if (!options || typeof options !== 'object') {
    throw new TypeError('请提供苏诺局部调整音频融合参数。');
  }
  const { original, candidates, start, end, picture, targetKind = 'climax', fadeSeconds = 0.12 } = options;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new RangeError('未收到可用的局部调整候选音频。');
  }
  const referenceDuration = original.length / original.sampleRate;
  const regionDuration = end - start;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end > referenceDuration + 1e-4 ||
    regionDuration < SUNO_INFILL_MIN_SECONDS - 0.15 ||
    regionDuration > SUNO_INFILL_MAX_SECONDS + 0.15
  ) {
    throw new RangeError(`苏诺局部调整选区长度需在 ${SUNO_INFILL_MIN_SECONDS}–${SUNO_INFILL_MAX_SECONDS} 秒之间。`);
  }

  const startFrame = frameAtOrAfter(start, original.sampleRate);
  const endFrame = frameAtOrAfter(Math.min(referenceDuration, end), original.sampleRate);
  if (endFrame <= startFrame) {
    throw new RangeError('局部调整选区帧范围无效。');
  }

  let baseForSplice = original;
  let preClimaxShiftApplied: PreClimaxShiftPlan | undefined = options.preClimaxShift;
  // A local edit must not silently reconform the intro or any other unselected
  // region. Pre-conform remains an explicit caller operation only.
  if (preClimaxShiftApplied) {
    baseForSplice = reconformPreClimaxShift(original, preClimaxShiftApplied, Math.min(0.08, fadeSeconds));
  }

  const evaluated: Array<FitSunoRegionInfillResult & { score: number }> = [];
  const boundaryDiagnostics: SunoInfillBoundaryDiagnostic[] = [];
  let lastError: unknown;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      const candidateDuration = candidate.length / candidate.sampleRate;
      const sectionRatio = candidateDuration / regionDuration;
      const fullRatio = candidateDuration / referenceDuration;

      let candidateMode: 'section-clip' | 'full-song-slice';
      let rendition: { buffer: AudioBuffer; report: RegionRenditionReport };

      const matchesSection = sectionRatio >= 0.72 && sectionRatio <= 1.4;
      const matchesFull = fullRatio >= 0.72 && fullRatio <= 1.4;
      if (matchesSection && Math.abs(candidateDuration - referenceDuration) > .05
          && (!matchesFull || Math.abs(sectionRatio - 1) <= Math.abs(fullRatio - 1))) {
        const boundary = diagnoseSunoInfillBoundaries(baseForSplice, candidate, start, end, i);
        boundaryDiagnostics.push(boundary);
        // Matching or ambiguous handles are still a raw fragment, not the
        // native whole-song assembly required to validate both outer contexts.
        throw Object.assign(new Error('needs-native-assembly: 局部片段必须先在 Suno 获取原生整首歌，再独立核对入口和出口；不能按能量裁切或以选区外 PCM 未变代替整合。'),
          { code: boundary.status === 'needs-native-assembly' ? 'SUNO_INFILL_CONTEXT_DRIFT' : 'SUNO_INFILL_NATIVE_ASSEMBLY_REQUIRED',
            nextAction: 'get-native-whole-song', boundaryDiagnostics });
      } else if (matchesFull) {
        candidateMode = 'full-song-slice';
        // Preserve the edited base's locked timing. Equal total duration can
        // still hide a shortened phrase compensated by a longer outro.
        if (Math.abs(candidate.duration - referenceDuration) > .05) throw Object.assign(
          new Error('原生整曲总时轴已变化，不能同秒切回已锁定底稿；保留原曲与失败结果，不拉伸或挪动末击。'),
          { code: 'SUNO_INFILL_WHOLE_TIMELINE_CHANGED', nextAction: 'keep-edited-base' });
        const boundary = diagnoseSunoWholeSongBoundaries(baseForSplice, candidate, start, end, i);
        boundaryDiagnostics.push(boundary);
        if (boundary.status !== 'consistent-context') throw Object.assign(
          new Error('原生整曲选区入口、出口未能可靠对应同一时轴，拒绝合入；保留底稿与候选，不按同秒硬裁、拉伸或挪动锁点。'),
          { code: boundary.status === 'inconsistent-context' ? 'SUNO_INFILL_WHOLE_CONTEXT_DRIFT' : 'SUNO_INFILL_WHOLE_CONTEXT_UNVERIFIED',
            nextAction: 'keep-edited-base', boundaryDiagnostics });
        const offset = ((boundary.incoming!.candidateSeconds - boundary.incoming!.originalSeconds)
          + (boundary.outgoing!.candidateSeconds - boundary.outgoing!.originalSeconds)) / 2;
        const first = Math.round((start + offset) * candidate.sampleRate), count = Math.round(regionDuration * candidate.sampleRate);
        if (first < 0 || first + count > candidate.length) throw new Error('双端对应后的原速选区超出候选范围，拒绝合入。');
        const clip = new AudioBuffer({ length: count, numberOfChannels: candidate.numberOfChannels, sampleRate: candidate.sampleRate });
        for (let c = 0; c < candidate.numberOfChannels; c++) clip.getChannelData(c).set(candidate.getChannelData(c).subarray(first, first + count));
        rendition = fitDirectSectionClip(clip, referenceDuration, start, end);
        rendition.report.sourceDurationSeconds = candidate.duration;
        rendition.report.sourceStartSeconds = first / candidate.sampleRate;
        rendition.report.sourceEndSeconds = (first + count) / candidate.sampleRate;
      } else {
        throw new RangeError(
          `候选音频时长（${candidateDuration.toFixed(1)}s）既不匹配选区时长（${regionDuration.toFixed(1)}s）也不匹配整曲时长（${referenceDuration.toFixed(1)}s）。`,
        );
      }

      const spliced = replaceMusicRegion({
        original: baseForSplice,
        replacement: rendition.buffer,
        start,
        end: Math.min(referenceDuration, end),
        fadeSeconds,
      });

      let score = 0.5;
      let alignmentAfter: ClimaxAlignmentReport | undefined;
      if (picture) {
        alignmentAfter = analyzeClimaxAlignment(spliced.buffer, picture);
        const contour = measureAudioContour(spliced.buffer);
        const windowEnergy = contour.meanBetween(start, Math.min(referenceDuration, end));
        const directionalBonus = targetKind === 'calm' ? 1 - windowEnergy : windowEnergy;
        const localTurns = (alignmentAfter.transitions || []).filter(t => t.pictureSeconds > start && t.pictureSeconds < end);
        const localContrast = localTurns.length ? localTurns.reduce((sum, t) =>
          sum + clamp(t.measuredContrast / Math.max(.06, t.expectedContrast * .3), 0, 1) * Math.max(0, 1 - t.offsetSeconds / 4), 0) / localTurns.length
          : directionalBonus;
        score =
          alignmentAfter.overallAgreement * 0.25 +
          localContrast * 0.65 +
          directionalBonus * 0.1;
      } else {
        const contour = measureAudioContour(spliced.buffer);
        const windowEnergy = contour.meanBetween(start, Math.min(referenceDuration, end));
        score = targetKind === 'calm' ? 1 - windowEnergy : windowEnergy;
      }

      evaluated.push({
        buffer: spliced.buffer,
        selectedCandidateIndex: i,
        candidateMode,
        renditionReport: rendition.report,
        regionReport: spliced.report,
        ...(preClimaxShiftApplied ? { preClimaxShiftApplied } : {}),
        ...(alignmentAfter ? { alignmentAfter } : {}),
        boundaryDiagnostics,
        musicalContinuityVerified: false,
        score,
      });
    } catch (err) {
      lastError = err;
    }
  }

  if (!evaluated.length) {
    throw lastError instanceof Error ? lastError : new Error('局部调整候选音频未能通过质量与时长校验。');
  }

  evaluated.sort((a, b) => b.score - a.score);
  const best = evaluated[0];
  return {
    buffer: best.buffer,
    selectedCandidateIndex: best.selectedCandidateIndex,
    candidateMode: best.candidateMode,
    renditionReport: best.renditionReport,
    regionReport: best.regionReport,
    ...(best.preClimaxShiftApplied ? { preClimaxShiftApplied: best.preClimaxShiftApplied } : {}),
    ...(best.alignmentAfter ? { alignmentAfter: best.alignmentAfter } : {}),
    boundaryDiagnostics,
    musicalContinuityVerified: false,
  };
}

export interface SectionConformPlacement {
  cueIndex: number;
  emotion: string;
  targetStartSeconds: number;
  targetEndSeconds: number;
  targetDurationSeconds: number;
  sourceDetectedStartSeconds: number;
  sourceDetectedEndSeconds: number;
  sourceDetectedDurationSeconds: number;
  /** Actual first/last source positions after trimming or looping, not DP bounds. */
  sourceUsedStartSeconds: number;
  sourceUsedEndSeconds: number;
  action: 'direct' | 'trimmed-excess' | 'placed-with-beat-phase-fill';
  trimmedSeconds: number;
  filledSeconds: number;
}

export interface SectionConformSeam {
  timeSeconds: number;
  seamScore: number;
  needsRegeneration: boolean;
  sourceContinuous: boolean;
  musicalContinuityVerified: false;
  repairStartSeconds: number;
  repairEndSeconds: number;
  reason: string;
}

export interface SectionConformRepairRange {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  kind: 'beat-phase-placeholder' | 'unnatural-seam' | 'combined-placeholder-and-seam';
  reason: string;
}

export interface SectionConformResult {
  /** Audition/reference buffer. Pending repairs make this a draft, never a completed BGM. */
  buffer: AudioBuffer;
  accepted: boolean;
  draftOnly: boolean;
  musicalContinuityVerified: false;
  placements: SectionConformPlacement[];
  seams: SectionConformSeam[];
  repairRanges: SectionConformRepairRange[];
  /** Ready-to-run Suno 10-60s local regeneration plan covering the primary placeholder / unnatural seam window. */
  sunoInfillPlan?: SunoInfillPlan;
  alignmentBefore: ClimaxAlignmentReport;
  alignmentAfterConform: ClimaxAlignmentReport;
}

/**
 * Dynamic-programming monotonic segmentation + direct section-to-cue assembly:
 * 1. Finds where each picture cue's musical counterpart actually landed in the drifted source audio.
 * 2. Places each song section (opening, march, breakdown, climax, ending) directly onto its picture cue window:
 *    - Excess duration in a bloated section (e.g. 21s intro vs 8s cue) is trimmed on the beat grid.
 *    - Shortage duration in a compressed section (e.g. 4s climax vs 17s cue) places the real climax first (`23-27s`)
 *      and fills the remaining shortage (`27-40s`) with an equal-beat phase melody loop so the full picture duration is covered.
 * 3. Measures every splice seam and marks placeholder windows + unnatural seams as `repairRanges` / `sunoInfillPlan`
 *    for targeted local regeneration.
 */
export function conformSectionsToPicture(
  source: AudioBuffer,
  picture: LibraryPicture,
  options: {
    bpm?: number;
    style?: string;
    stylePrompt?: string;
    fadeSeconds?: number;
    fillMode?: 'beat-phase-melody' | 'silent-gap';
  } = {},
): SectionConformResult {
  const audio = measureAudioContour(source);
  const rate = source.sampleRate;
  const sourceDuration = source.length / rate;
  const targetDuration = picture.duration > 0 ? picture.duration : sourceDuration;
  const fadeSeconds = options.fadeSeconds ?? 0.08;
  const fillMode = options.fillMode ?? 'beat-phase-melody';
  const bpm = options.bpm && Number.isFinite(options.bpm) && options.bpm >= 40 && options.bpm <= 240 ? options.bpm : 120;
  const beat = 60 / bpm;

  const alignmentBefore = analyzeClimaxAlignment(source, picture, {
    bpm,
    style: options.style,
    stylePrompt: options.stylePrompt,
  });

  const cues = (picture.cues || [])
    .filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start && c.start < targetDuration)
    .map((c, idx) => ({
      index: idx,
      start: clamp(c.start, 0, targetDuration),
      end: clamp(c.end, 0, targetDuration),
      emotion: (c as { mood?: string; emotion?: string }).mood || c.emotion || `段落${idx + 1}`,
      energy: clamp(c.energy, 0, 100),
    }));

  if (cues.length < 2) {
    throw new RangeError('段落对位剪辑需要画面包含至少 2 个配乐段落（cues）。');
  }

  // Normalize cue energies to [0, 1] relative to the picture's own min/max cue energy,
  // and also normalize the audio's section contour to [0, 1] relative to the track's min/max.
  const cueEnergies = cues.map(c => c.energy / 100);
  const cueMin = Math.min(...cueEnergies);
  const cueMax = Math.max(...cueEnergies);
  const cueNorm = cueEnergies.map(e => (cueMax - cueMin > 0.08 ? (e - cueMin) / (cueMax - cueMin) : e));

  const gridStep = 0.5;
  const gridTimes: number[] = [];
  for (let t = 0; t < sourceDuration - 0.25; t += gridStep) {
    gridTimes.push(roundTenth(t));
  }
  gridTimes.push(roundTenth(sourceDuration));
  const G = gridTimes.length;
  const K = cues.length;

  const gridValues = gridTimes.map(t => audio.at(Math.min(sourceDuration - 0.05, t)));
  const aMin = Math.min(...gridValues);
  const aMax = Math.max(...gridValues);
  const normAudioMean = (t0: number, t1: number) => {
    const raw = audio.meanBetween(t0, t1);
    return aMax - aMin > 0.05 ? clamp((raw - aMin) / (aMax - aMin), 0, 1) : raw;
  };

  // DP table: dp[k][g] = min cost to place cues 0..k ending at gridTimes[g]
  const INF = 1e9;
  const dp: number[][] = Array.from({ length: K }, () => Array(G).fill(INF));
  const parent: number[][] = Array.from({ length: K }, () => Array(G).fill(-1));

  const minSecPerSection = Math.max(1.5, Math.min(2.5, sourceDuration / (K * 2.5)));

  for (let k = 0; k < K; k++) {
    const targetNorm = cueNorm[k];
    const isPeakCue = cueEnergies[k] >= cueMax - 0.02;
    const isValleyCue = k > 0 && k < K - 1 && cueEnergies[k] < cueEnergies[k - 1] - 0.12 && cueEnergies[k] < cueEnergies[k + 1] - 0.12;
    for (let gEnd = k + 1; gEnd < G; gEnd++) {
      if (k === K - 1 && gEnd !== G - 1) continue;
      if (k < K - 1 && gEnd === G - 1) continue;
      const tEnd = gridTimes[gEnd];

      const gStartMin = k === 0 ? 0 : k;
      const gStartMax = k === 0 ? 0 : gEnd - 1;
      for (let gStart = gStartMin; gStart <= gStartMax; gStart++) {
        if (k > 0 && dp[k - 1][gStart] >= INF) continue;
        const tStart = gridTimes[gStart];
        const segDur = tEnd - tStart;
        if (segDur < minSecPerSection) continue;

        const m = normAudioMean(tStart, tEnd);
        let cost = Math.abs(m - targetNorm) * segDur * 1.4;
        if (isPeakCue) {
          cost += (1 - m) * segDur * 1.2;
        }
        if (isValleyCue) {
          cost += m * segDur * 0.9;
        }
        // Slight duration prior so equal-energy neighbors don't collapse arbitrarily
        const cueDur = cues[k].end - cues[k].start;
        cost += Math.abs(segDur - cueDur) * 0.035;

        // Reward placing boundary at an acoustic energy change in the source
        if (gStart > 0) {
          const beforeM = normAudioMean(Math.max(0, tStart - 1.5), tStart);
          const afterM = normAudioMean(tStart, Math.min(sourceDuration, tStart + 1.5));
          const jump = Math.abs(afterM - beforeM);
          cost -= jump * 0.45;
        }

        const total = (k === 0 ? 0 : dp[k - 1][gStart]) + cost;
        if (total < dp[k][gEnd]) {
          dp[k][gEnd] = total;
          parent[k][gEnd] = gStart;
        }
      }
    }
  }

  // Backtrack optimal boundaries
  const bounds: number[] = new Array(K + 1).fill(0);
  bounds[K] = sourceDuration;
  let currG = G - 1;
  for (let k = K - 1; k >= 0; k--) {
    const prevG = parent[k][currG];
    bounds[k] = prevG >= 0 ? gridTimes[prevG] : (k / K) * sourceDuration;
    currG = Math.max(0, prevG);
  }
  bounds[0] = 0;

  // Assemble the full targetDuration buffer
  const totalFrames = Math.round(targetDuration * rate);
  const out = new AudioBuffer({
    length: totalFrames,
    numberOfChannels: source.numberOfChannels,
    sampleRate: rate,
  });

  const placements: SectionConformPlacement[] = [];
  const repairRanges: SectionConformRepairRange[] = [];

  let lastSourceEndFrame: number | undefined;
  let lastDestinationEndFrame = 0;
  const boundaryAttack = (frame: number) => {
    const width = Math.max(1, Math.round(.01 * rate));
    if (frame < width || frame + width > source.length) return false;
    let before = 0, after = 0;
    for (let c = 0; c < source.numberOfChannels; c++) {
      const samples = source.getChannelData(c);
      for (let n = 0; n < width; n++) {
        before += samples[frame - width + n] ** 2;
        after += samples[frame + n] ** 2;
      }
    }
    return after > Math.max(before * 4, width * source.numberOfChannels * .0001);
  };
  const copyWithCrossfade = (
    dstStartFrame: number,
    dstEndFrame: number,
    srcStartFrame: number,
    crossfadeFrames: number,
  ) => {
    const span = Math.max(0, Math.min(dstEndFrame - dstStartFrame, totalFrames - dstStartFrame));
    if (span <= 0) return;
    const outgoing = lastDestinationEndFrame === dstStartFrame ? lastSourceEndFrame : undefined;
    const continuous = outgoing === srcStartFrame;
    // Continuous source samples need no fade. For real jumps, use the outgoing
    // source's continuation handle, never unwritten zeros in the output. Keep
    // attacks intact rather than damping them to disguise an unverified seam.
    const fade = outgoing === undefined || continuous || boundaryAttack(srcStartFrame) || boundaryAttack(outgoing)
      ? 0 : Math.min(crossfadeFrames, span, source.length - outgoing);
    for (let c = 0; c < source.numberOfChannels; c++) {
      const srcChan = source.getChannelData(c);
      const dstChan = out.getChannelData(c);
      for (let i = 0; i < span; i++) {
        const sIdx = clamp(srcStartFrame + i, 0, source.length - 1);
        const dIdx = dstStartFrame + i;
        if (i < fade) {
          // Complementary weights avoid coherent equal-power gain boosts.
          const mix = fade === 1 ? 1 : .5 - .5 * Math.cos(Math.PI * i / (fade - 1));
          const prior = srcChan[outgoing! + i];
          dstChan[dIdx] = prior === srcChan[sIdx] ? prior : prior + (srcChan[sIdx] - prior) * mix;
        } else {
          dstChan[dIdx] = srcChan[sIdx];
        }
      }
    }
    lastSourceEndFrame = Math.min(source.length, srcStartFrame + span);
    lastDestinationEndFrame = dstStartFrame + span;
  };

  const crossfadeFramesDefault = Math.max(1, Math.round(fadeSeconds * rate));

  for (let k = 0; k < K; k++) {
    const cue = cues[k];
    const tStart = cue.start;
    const tEnd = k === K - 1 ? targetDuration : cue.end;
    const tDur = tEnd - tStart;
    const sStart = bounds[k];
    const sEnd = bounds[k + 1];
    const sDur = sEnd - sStart;

    const dstStartF = frameAtOrAfter(tStart, rate);
    const dstEndF = k === K - 1 ? totalFrames : frameAtOrAfter(tEnd, rate);
    const neededFrames = Math.max(0, dstEndF - dstStartF);
    const availStartF = frameAtOrAfter(sStart, rate);
    const availEndF = frameAtOrAfter(sEnd, rate);
    const availFrames = Math.max(1, availEndF - availStartF);

    if (Math.abs(availFrames - neededFrames) <= 1) {
      // Direct placement
      copyWithCrossfade(dstStartF, dstEndF, availStartF, k === 0 ? 0 : crossfadeFramesDefault);
      placements.push({
        cueIndex: k,
        emotion: cue.emotion,
        targetStartSeconds: roundTenth(tStart),
        targetEndSeconds: roundTenth(tEnd),
        targetDurationSeconds: roundTenth(tDur),
        sourceDetectedStartSeconds: roundTenth(sStart),
        sourceDetectedEndSeconds: roundTenth(sEnd),
        sourceDetectedDurationSeconds: roundTenth(sDur),
        sourceUsedStartSeconds: availStartF / rate,
        sourceUsedEndSeconds: lastSourceEndFrame! / rate,
        action: 'direct',
        trimmedSeconds: 0,
        filledSeconds: 0,
      });
    } else if (sDur > tDur) {
      // Excess duration: trim excess on beat grid.
      // For opening (k === 0), keep from 0s; for ending or pre-climax build/pause, keep the tail leading into the next transition!
      const keepFromTail = k > 0 && (k === K - 1 || cueEnergies[Math.min(K - 1, k + 1)] > cueEnergies[k] + 0.25);
      const chosenSrcStartF = keepFromTail
        ? Math.max(availStartF, availEndF - neededFrames)
        : availStartF;
      copyWithCrossfade(dstStartF, dstEndF, chosenSrcStartF, k === 0 ? 0 : crossfadeFramesDefault);
      placements.push({
        cueIndex: k,
        emotion: cue.emotion,
        targetStartSeconds: roundTenth(tStart),
        targetEndSeconds: roundTenth(tEnd),
        targetDurationSeconds: roundTenth(tDur),
        sourceDetectedStartSeconds: roundTenth(sStart),
        sourceDetectedEndSeconds: roundTenth(sEnd),
        sourceDetectedDurationSeconds: roundTenth(sDur),
        sourceUsedStartSeconds: chosenSrcStartF / rate,
        sourceUsedEndSeconds: lastSourceEndFrame! / rate,
        action: 'trimmed-excess',
        trimmedSeconds: roundTenth(sDur - tDur),
        filledSeconds: 0,
      });
    } else {
      // Shortage duration (e.g. 4s real climax vs 17s target climax):
      // 1) Place the real section [sStart, sEnd] right at the start of the target cue [tStart, tStart + sDur]
      const realEndF = Math.min(dstEndF, dstStartF + availFrames);
      copyWithCrossfade(dstStartF, realEndF, availStartF, k === 0 ? 0 : crossfadeFramesDefault);

      // 2) Fill the remaining shortage [realEndF, dstEndF] with equal-beat phase melody from this section
      const shortageStartSec = roundTenth(realEndF / rate);
      const shortageEndSec = roundTenth(dstEndF / rate);
      const filledSec = roundTenth(shortageEndSec - shortageStartSec);

      if (fillMode === 'beat-phase-melody' && realEndF < dstEndF) {
        // Choose a beat-quantized loop unit from the real section (at least 2 beats, or full availFrames)
        const beatFrames = Math.max(1, Math.round(beat * rate));
        const unitBeats = Math.max(1, Math.floor(availFrames / beatFrames));
        const unitFrames = unitBeats >= 2 ? unitBeats * beatFrames : availFrames;
        const unitStartF = Math.max(availStartF, availEndF - unitFrames);
        let cursorF = realEndF;
        while (cursorF < dstEndF) {
          const chunkEndF = Math.min(dstEndF, cursorF + unitFrames);
          copyWithCrossfade(cursorF, chunkEndF, unitStartF, Math.min(crossfadeFramesDefault, Math.floor(unitFrames / 4)));
          cursorF = chunkEndF;
        }
      }

      placements.push({
        cueIndex: k,
        emotion: cue.emotion,
        targetStartSeconds: roundTenth(tStart),
        targetEndSeconds: roundTenth(tEnd),
        targetDurationSeconds: roundTenth(tDur),
        sourceDetectedStartSeconds: roundTenth(sStart),
        sourceDetectedEndSeconds: roundTenth(sEnd),
        sourceDetectedDurationSeconds: roundTenth(sDur),
        sourceUsedStartSeconds: availStartF / rate,
        sourceUsedEndSeconds: lastSourceEndFrame! / rate,
        action: 'placed-with-beat-phase-fill',
        trimmedSeconds: 0,
        filledSeconds: filledSec,
      });

      if (realEndF < dstEndF) {
        repairRanges.push({
          startSeconds: shortageStartSec,
          endSeconds: shortageEndSec,
          durationSeconds: filledSec,
          kind: 'beat-phase-placeholder',
          reason: `段落「${cue.emotion}」缺少真实演奏 ${filledSec.toFixed(1)}s；${shortageStartSec.toFixed(1)}s–${shortageEndSec.toFixed(1)}s 仅为${fillMode === 'silent-gap' ? '静音' : '等拍旋律循环'}占位参考，仍待修复，不能作为完成配乐。`,
        });
      }
    }
  }

  // Evaluate splice seams between adjacent cues
  const conformedAudio = measureAudioContour(out);
  const seams: SectionConformSeam[] = [];
  for (let k = 1; k < K; k++) {
    const seamSec = roundTenth(cues[k].start);
    const prevPlacement = placements[k - 1];
    const currPlacement = placements[k];
    const isContiguousInSource =
      prevPlacement.filledSeconds === 0 && currPlacement.filledSeconds === 0 &&
      Math.abs(prevPlacement.targetEndSeconds - currPlacement.targetStartSeconds) <= 1 / rate &&
      Math.abs(prevPlacement.sourceUsedEndSeconds - currPlacement.sourceUsedStartSeconds) <= .5 / rate;

    const beforeLevel = conformedAudio.meanBetween(Math.max(0, seamSec - 0.8), seamSec);
    const afterLevel = conformedAudio.meanBetween(seamSec, Math.min(targetDuration, seamSec + 0.8));
    const expectedJump = Math.abs(cueEnergies[k] - cueEnergies[k - 1]);
    const actualJump = Math.abs(afterLevel - beforeLevel);
    const jumpError = Math.abs(actualJump - expectedJump);
    const seamScore = isContiguousInSource ? 1 : clamp(1 - jumpError * 0.85, 0, 1);
    // RMS agreement is diagnostic only: every actual source jump remains
    // pending until its musical boundary has been reviewed/repaired.
    const needsRegen = !isContiguousInSource;
    const repairStart = roundTenth(Math.max(0, seamSec - Math.max(1.5, beat * 2)));
    const repairEnd = roundTenth(Math.min(targetDuration, seamSec + Math.max(1.5, beat * 2)));

    seams.push({
      timeSeconds: seamSec,
      seamScore: roundTenth(seamScore * 100) / 100,
      needsRegeneration: needsRegen,
      sourceContinuous: isContiguousInSource,
      musicalContinuityVerified: false,
      repairStartSeconds: repairStart,
      repairEndSeconds: repairEnd,
      reason: isContiguousInSource
        ? `在 ${seamSec.toFixed(1)}s 保持原曲连续采样，无剪辑接缝。`
        : `在 ${seamSec.toFixed(1)}s 处由原曲 ${prevPlacement.sourceUsedEndSeconds.toFixed(3)}s 切入 ${currPlacement.sourceUsedStartSeconds.toFixed(3)}s；动态诊断 ${Math.round(seamScore * 100)}% 不证明乐句连续，此接点仍待修复或试听核对。`,
    });

    if (needsRegen) {
      repairRanges.push({
        startSeconds: repairStart,
        endSeconds: repairEnd,
        durationSeconds: roundTenth(repairEnd - repairStart),
        kind: 'unnatural-seam',
        reason: `${seamSec.toFixed(1)}s 为非连续源接点；响度相近不能证明旋律、和声或拍位连续，仍待局部修复或试听核对。`,
      });
    }
  }

  // Build a ready-to-run Suno 10-60s infill plan covering the primary placeholder / seam repair window
  let sunoInfillPlan: SunoInfillPlan | undefined;
  if (repairRanges.length && targetDuration >= SUNO_INFILL_MIN_SECONDS) {
    // Prioritize the longest placeholder range (e.g. the climax shortage 27-40s + its transitions)
    const primary = [...repairRanges].sort((a, b) => b.durationSeconds - a.durationSeconds)[0];
    const rawStart = Math.max(0, primary.startSeconds - 2.0);
    const rawEnd = Math.min(targetDuration, primary.endSeconds + 1.0);
    sunoInfillPlan = buildSunoInfillPlan({
      durationSeconds: targetDuration,
      startSeconds: rawStart,
      endSeconds: rawEnd,
      style: options.style,
      stylePrompt: options.stylePrompt,
      bpm,
      targetKind: 'climax',
      hitPointsInWindow: picture.hitPoints,
    });
  }

  const alignmentAfterConform = analyzeClimaxAlignment(out, picture, {
    bpm,
    style: options.style,
    stylePrompt: options.stylePrompt,
  });

  return {
    buffer: out,
    accepted: repairRanges.length === 0,
    draftOnly: repairRanges.length > 0,
    musicalContinuityVerified: false,
    placements,
    seams,
    repairRanges,
    ...(sunoInfillPlan ? { sunoInfillPlan } : {}),
    alignmentBefore,
    alignmentAfterConform,
  };
}
