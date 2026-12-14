import { MAX_VIDEO_SECONDS } from './media-limits.ts';
/**
 * Fit one or two already decoded instrumental candidates to picture.
 *
 * This module preserves each song's source order. It never removes a phrase,
 * repeats a phrase, inserts silence, or changes playbackRate. A conservative
 * WSOLA overlap-add pass is used only for a small duration correction.
 */
import { validateMotionMusicGuide, type MotionMusicGuide } from './motion-music-guide.ts';
import { validateNarrativeCueSpec, type NarrativeCueSpec, type ScoringMode } from './narrative-arrangement.ts';
import { checkMusicTail, type MusicTailCheck } from './music-tail.ts';
import type { MiniMaxCompletionAudit } from './yue-jobs.ts';

export interface MotionAlignmentReport {
  sourceSha256: string;
  windowSeconds: number;
  comparedWindows: number;
  informative: boolean;
  correlation: number | null;
  meanShapeError: number;
  accepted: boolean;
}
export interface MusicFitCue {
  start: number;
  end: number;
  energy: number;
  narrative?: NarrativeCueSpec;
}

export interface MusicFitOptions {
  scoringMode?: ScoringMode;
  candidates: readonly [AudioBuffer] | readonly [AudioBuffer, AudioBuffer];
  videoDuration: number;
  hitPoints: readonly number[];
  cues: readonly MusicFitCue[];
  motionGuide?: MotionMusicGuide;
}

export interface CandidateFitReport {
  index: 0 | 1;
  sourceDurationSeconds: number;
  durationDeltaSeconds: number;
  durationLimitSeconds: number;
  durationAccepted: boolean;
  onsetCount: number;
  meanHitErrorSeconds: number | null;
  hitAccentDb: readonly (number | null)[];
  rhythmScore: number;
  energyScore: number;
  motionAlignment: MotionAlignmentReport | null;
  durationScore: number;
  totalScore: number;
  accepted: boolean;
  issues: string[];
  warnings: string[];
  performanceAdaptation?: { evaluatedDurationSeconds: number; durationRatio: number };
}

export interface MusicFitReport {
  accepted: boolean;
  selectedIndex: 0 | 1;
  candidates: readonly CandidateFitReport[];
  sourceDurationSeconds: number;
  requestedVideoDurationSeconds: number;
  targetDurationSeconds: number;
  outputDurationSeconds: number | null;
  targetSamples: number;
  outputSamples: number | null;
  sampleRate: number;
  method: 'identity' | 'wsola' | 'none';
  spliceCount: 0;
  sourceOrderPreserved: true;
  meanHitErrorSeconds: number | null;
  originalAudibleStartSeconds: number | null;
  originalAudibleEndSeconds: number | null;
  outputAudibleStartSeconds: number | null;
  outputAudibleEndSeconds: number | null;
  preservedHeadSeconds: number;
  preservedTailSeconds: number;
  firstSamplesPreserved: boolean;
  lastSamplesPreserved: boolean;
  limitations: string[];
  outputMotionAlignment: MotionAlignmentReport | null;
  minimaxEnding?: { naturalEosVerified: true; sourceTail: MusicTailCheck; outputTail: MusicTailCheck | null };
}

export interface MusicFitResult {
  /** Null means no candidate passed the conservative quality gate. */
  buffer: AudioBuffer | null;
  report: MusicFitReport;
}

interface AudioFeatures {
  hop: number;
  rms: Float32Array;
  peakRms: number;
  onsets: number[];
  audibleStart: number | null;
  audibleEnd: number | null;
}

const MAX_RELATIVE_CORRECTION = 0.015;
const MAX_ABSOLUTE_CORRECTION_SECONDS = 0.45;
export const MUSIC_DURATION_TOLERANCE_SECONDS = 2;
export const MUSIC_FIT_POLICY_VERSION = 4;
const MAX_MEAN_HIT_ERROR_SECONDS = 0.35;
const MIN_LOCAL_HIT_ACCENT_DB = 2;
const MIN_ENERGY_SCORE = 0.38;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const round = (value: number, places = 4) => Number(value.toFixed(places));

function validateBuffer(buffer: AudioBuffer): void {
  if (!buffer || !Number.isInteger(buffer.length) || buffer.length <= 0 ||
      !Number.isFinite(buffer.sampleRate) || buffer.sampleRate < 3_000 ||
      !Number.isInteger(buffer.numberOfChannels) || buffer.numberOfChannels < 1 ||
      buffer.numberOfChannels > 8 || typeof buffer.getChannelData !== 'function') {
    throw new TypeError('请提供两首已成功解码的音频。');
  }
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    if (buffer.getChannelData(channel).length !== buffer.length) throw new TypeError('音频声道长度无效。');
  }
}

function analyze(buffer: AudioBuffer): AudioFeatures {
  const hop = Math.max(64, Math.round(buffer.sampleRate * 0.025));
  const frames = Math.ceil(buffer.length / hop);
  const rms = new Float32Array(frames);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  let peakRms = 0;
  for (let frame = 0; frame < frames; frame++) {
    const first = frame * hop;
    const last = Math.min(buffer.length, first + hop);
    let sum = 0;
    for (const samples of channels) {
      for (let index = first; index < last; index++) {
        const value = samples[index];
        if (!Number.isFinite(value)) throw new TypeError('音频包含无效采样。');
        sum += value * value;
      }
    }
    const value = Math.sqrt(sum / ((last - first) * channels.length));
    rms[frame] = value;
    peakRms = Math.max(peakRms, value);
  }

  const audibleThreshold = Math.max(0.001, peakRms * 0.035);
  let firstAudible = -1;
  let lastAudible = -1;
  for (let index = 0; index < frames; index++) {
    if (rms[index] >= audibleThreshold) {
      if (firstAudible < 0) firstAudible = index;
      lastAudible = index;
    }
  }

  const attack = new Float32Array(frames);
  let peakAttack = 0;
  for (let index = 2; index < frames; index++) {
    const preceding = (rms[index - 1] + rms[index - 2]) * 0.5;
    const value = Math.max(0, rms[index] - preceding);
    attack[index] = value;
    peakAttack = Math.max(peakAttack, value);
  }
  const attackThreshold = Math.max(peakRms * 0.045, peakAttack * 0.2, 0.002);
  const onsets: number[] = [];
  const refractory = Math.max(1, Math.round(0.15 * buffer.sampleRate / hop));
  for (let index = 2; index < frames - 1; index++) {
    if (attack[index] < attackThreshold ||
        attack[index] < attack[index - 1] || attack[index] < attack[index + 1]) continue;
    const onset = index * hop / buffer.sampleRate;
    if (onsets.length && index * hop / buffer.sampleRate - onsets[onsets.length - 1] < refractory * hop / buffer.sampleRate) {
      if (attack[index] > attack[Math.round(onsets[onsets.length - 1] * buffer.sampleRate / hop)]) {
        onsets[onsets.length - 1] = onset;
      }
    } else {
      onsets.push(onset);
    }
  }
  return {
    hop, rms, peakRms, onsets,
    audibleStart: firstAudible < 0 ? null : firstAudible * hop / buffer.sampleRate,
    audibleEnd: lastAudible < 0 ? null : Math.min(buffer.duration, (lastAudible + 1) * hop / buffer.sampleRate),
  };
}

function cleanHits(points: readonly number[], duration: number): number[] {
  return [...new Set(points.filter(point => Number.isFinite(point) && point >= 0 && point < duration))]
    .sort((a, b) => a - b).slice(0, 80);
}

function hitError(onsets: readonly number[], hits: readonly number[], ratio: number): number | null {
  if (!hits.length) return null;
  if (!onsets.length) return 0.75;
  let total = 0;
  for (const hit of hits) {
    let nearest = 0.75;
    for (const onset of onsets) nearest = Math.min(nearest, Math.abs(hit - onset * ratio));
    total += nearest;
  }
  return total / hits.length;
}

/** A nearby onset only counts as a picture accent if it adds audible local energy. */
function hitAccents(features: AudioFeatures, buffer: AudioBuffer, hits: readonly number[], ratio: number): (number | null)[] {
  const framesPerSecond = buffer.sampleRate / features.hop;
  const power = (start: number, end: number): number | null => {
    const first = clamp(Math.floor(start * framesPerSecond), 0, features.rms.length);
    const last = clamp(Math.ceil(end * framesPerSecond), first, features.rms.length);
    if (last - first < 2) return null;
    let total = 0;
    for (let index = first; index < last; index++) total += features.rms[index] ** 2;
    return total / (last - first);
  };
  return hits.map(hit => {
    const sourceTime = hit / ratio;
    const before = power(sourceTime - 0.3, sourceTime - 0.05);
    const after = power(sourceTime, sourceTime + 0.15);
    if (before === null || after === null) return null;
    return 10 * Math.log10((after + 1e-9) / (before + 1e-9));
  });
}

function energyAgreement(
  features: AudioFeatures, buffer: AudioBuffer, cues: readonly MusicFitCue[], duration: number,
): number {
  const clean = cues.filter(cue => Number.isFinite(cue.start) && Number.isFinite(cue.end) &&
    Number.isFinite(cue.energy) && cue.end > cue.start && cue.start < duration);
  if (!clean.length) return 0.75;
  const measured = clean.map(cue => {
    const start = clamp(Math.floor(cue.start / duration * buffer.length / features.hop), 0, features.rms.length - 1);
    const end = clamp(Math.ceil(Math.min(duration, cue.end) / duration * buffer.length / features.hop), start + 1, features.rms.length);
    let sum = 0;
    for (let index = start; index < end; index++) sum += features.rms[index];
    return sum / (end - start);
  });
  const maxMeasured = Math.max(...measured, 0.00001);
  const maxVisual = Math.max(...clean.map(cue => clamp(cue.energy, 0, 100)), 1);
  let error = 0;
  for (let index = 0; index < measured.length; index++) {
    error += Math.abs(measured[index] / maxMeasured - clamp(clean[index].energy, 0, 100) / maxVisual);
  }
  return clamp(1 - error / measured.length, 0, 1);
}

/** Compare source and rendered dynamics at the SAME picture times. Never shift
 * or rescale a candidate's clock to make it look aligned. One-second windows
 * suppress individual instrument transients; this is a dynamics heuristic,
 * not proof of musical quality, tempo, instrumentation, or absence of vocals.
 */
function motionAgreement(features: AudioFeatures, buffer: AudioBuffer, guide?: MotionMusicGuide): MotionAlignmentReport | null {
  if (!guide) return null;
  const expected: number[] = [], measured: number[] = [];
  const windowSeconds = 1;
  for (let start = 0; start < guide.videoDuration; start += windowSeconds) {
    const end = Math.min(start + windowSeconds, guide.videoDuration);
    if (end - start < 0.25 && expected.length) break;
    const points = guide.points.slice(Math.round(start / guide.intervalSeconds), Math.ceil(end / guide.intervalSeconds));
    expected.push(Math.sqrt(points.reduce((sum, point) => sum + point.energy ** 2, 0) / points.length));
    const first = Math.floor(start * buffer.sampleRate / features.hop);
    const last = Math.ceil(end * buffer.sampleRate / features.hop);
    let sum = 0;
    for (let i = first; i < last; i++) sum += (features.rms[i] ?? 0) ** 2;
    measured.push(Math.sqrt(sum / Math.max(1, last - first)));
  }
  const normalize = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const scale = Math.max(sorted[Math.floor((sorted.length - 1) * 0.95)] ?? 0, 1e-8);
    return values.map(value => clamp(value / scale, 0, 1));
  };
  const a = normalize(expected), b = normalize(measured), count = a.length;
  const meanA = a.reduce((s, v) => s + v, 0) / count, meanB = b.reduce((s, v) => s + v, 0) / count;
  let aa = 0, bb = 0, ab = 0, error = 0;
  for (let i = 0; i < count; i++) {
    aa += (a[i] - meanA) ** 2; bb += (b[i] - meanB) ** 2;
    ab += (a[i] - meanA) * (b[i] - meanB); error += Math.abs(a[i] - b[i]);
  }
  const informative = count >= 3 && Math.sqrt(aa / count) >= 0.05;
  const correlation = aa > 1e-10 && bb > 1e-10 ? clamp(ab / Math.sqrt(aa * bb), -1, 1) : null;
  const meanShapeError = error / count;
  // Conservative screening of clear inversions, flat renditions and shifted
  // crescendos. These thresholds do not claim calibrated perceptual accuracy.
  const accepted = !informative || (Math.sqrt(bb / count) >= 0.025 && correlation !== null && correlation >= 0.35 && meanShapeError <= 0.35);
  return { sourceSha256: guide.sourceSha256, windowSeconds, comparedWindows: count, informative,
    correlation: correlation === null ? null : round(correlation), meanShapeError: round(meanShapeError), accepted };
}

function candidateReport(
  buffer: AudioBuffer, features: AudioFeatures, index: 0 | 1, duration: number,
  hits: readonly number[], cues: readonly MusicFitCue[], guide?: MotionMusicGuide, narrative = false,
): CandidateFitReport {
  const targetSamples = Math.round(duration * buffer.sampleRate);
  const delta = (targetSamples - buffer.length) / buffer.sampleRate;
  const limit = MUSIC_DURATION_TOLERANCE_SECONDS;
  const durationAccepted = Math.abs(duration - buffer.duration) < limit;
  const correctionLimit = Math.min(MAX_ABSOLUTE_CORRECTION_SECONDS, duration * MAX_RELATIVE_CORRECTION);
  const ratio = Math.abs(delta) <= correctionLimit ? targetSamples / buffer.length : 1;
  const meanError = hitError(features.onsets, hits, ratio);
  const accentDb = hitAccents(features, buffer, hits, ratio);
  const weakAccents = accentDb.filter(value => value !== null && value < MIN_LOCAL_HIT_ACCENT_DB).length;
  const rhythmScore = meanError === null ? 0.75 : clamp(1 - meanError / 0.75, 0, 1);
  const energyScore = energyAgreement(features, buffer, cues, duration);
  const motionAlignment = motionAgreement(features, buffer, guide);
  const durationScore = clamp(1 - Math.abs(delta) / Math.max(limit, 0.00001), 0, 1);
  const dynamicsScore = motionAlignment?.informative ? clamp((motionAlignment.correlation ?? 0), 0, 1) : energyScore;
  const totalScore = 100 * (rhythmScore * 0.5 + dynamicsScore * 0.35 + durationScore * 0.15);
  const issues: string[] = [];
  const warnings: string[] = [];
  // Suspense can deliberately sustain while picture motion is intense. These
  // acoustic statistics cannot decide whether a harmonic/emotional turn worked.
  const rhythmIssues = narrative ? warnings : issues;
  if (narrative) warnings.push('复杂叙事的情绪与衔接尚未由音频统计验证，请与画面同步试听。');
  if (features.peakRms < 0.002) issues.push('音轨几乎没有可听声音。');
  if (!durationAccepted) issues.push(`整曲与画面相差 ${Math.abs(delta).toFixed(2)} 秒，需要小于 ${limit} 秒才能自动采用。`);
  if (hits.length && (meanError === null || meanError > MAX_MEAN_HIT_ERROR_SECONDS)) {
    rhythmIssues.push(`运动重音平均误差 ${meanError?.toFixed(2) ?? '未知'} 秒，节奏匹配不足。`);
  }
  // Instrument attacks and mixed-track loudness are not reliable hard gates.
  // Keep this diagnostic without rejecting a complete, usable composition.
  if (weakAccents) warnings.push(`${weakAccents} 个运动重音附近的局部攻击或响度提升较弱，仅供试听参考。`);
  if (cues.length >= 2 && energyScore < MIN_ENERGY_SCORE) {
    rhythmIssues.push('音乐的段落动态与画面能量走势不匹配。');
  }
  if (motionAlignment && !motionAlignment.accepted) rhythmIssues.push(`成曲起伏与声音源码在原时间轴上不一致（动态相关度 ${motionAlignment.correlation?.toFixed(2) ?? '无法测得'}）。`);
  return {
    index, sourceDurationSeconds: round(buffer.length / buffer.sampleRate),
    durationDeltaSeconds: round(delta), durationLimitSeconds: round(limit), durationAccepted,
    onsetCount: features.onsets.length, meanHitErrorSeconds: meanError === null ? null : round(meanError),
    hitAccentDb: accentDb.map(value => value === null ? null : round(value, 2)),
    rhythmScore: round(rhythmScore), energyScore: round(energyScore), motionAlignment,
    durationScore: round(durationScore), totalScore: round(totalScore, 1),
    accepted: issues.length === 0, issues, warnings,
  };
}

interface FramePlacement { source: number; target: number }
interface WsolaAlignment { driftPenalty: number; maxAdvanceRatio: number; minAdvanceRatio?: number; compareAllChannels?: boolean }

/** Select monotone source frames near the ideal mapping using waveform similarity. */
function framePlacements(input: Float32Array, outputLength: number, sampleRate: number,
  alignment: WsolaAlignment = { driftPenalty: 0.22, maxAdvanceRatio: 1.4 },
  comparisonChannels: readonly Float32Array[] = [input],
): { placements: FramePlacement[]; frame: number } {
  const inputLength = input.length;
  const frame = Math.max(128, Math.min(Math.round(sampleRate * 0.08), Math.floor(Math.min(inputLength, outputLength) / 3)));
  const hop = Math.max(32, Math.floor(frame / 4));
  const lastTarget = outputLength - frame;
  const lastSource = inputLength - frame;
  const targets: number[] = [];
  for (let target = 0; target < lastTarget; target += hop) targets.push(target);
  if (targets[targets.length - 1] !== lastTarget) targets.push(lastTarget);
  const placements: FramePlacement[] = [];
  const stride = Math.max(1, Math.round(sampleRate / 12_000));
  const correlationStep = Math.max(1, Math.round(sampleRate / 3_000));
  for (let index = 0; index < targets.length; index++) {
    const target = targets[index];
    const expected = lastTarget ? Math.round(target * lastSource / lastTarget) : 0;
    if (index === 0 || index === targets.length - 1) {
      placements.push({ source: index === 0 ? 0 : lastSource, target });
      continue;
    }
    const previous = placements[placements.length - 1];
    const advance = target - previous.target;
    const search = Math.max(stride, Math.round(sampleRate * 0.006));
    const minimum = Math.max(previous.source + Math.max(1, Math.round(advance * (alignment.minAdvanceRatio ?? 0.6))), expected - search);
    const maximum = Math.min(lastSource, previous.source + Math.round(advance * alignment.maxAdvanceRatio), expected + search);
    if (minimum > maximum) {
      placements.push({ source: clamp(expected, previous.source + 1, lastSource), target });
      continue;
    }
    const overlap = frame - advance;
    let best = clamp(expected, minimum, maximum);
    let bestScore = -Infinity;
    const evaluate = (candidate: number) => {
      let dot = 0, before = 0, after = 0;
      for (const samples of comparisonChannels) {
        for (let offset = 0; offset < overlap; offset += correlationStep) {
          const a = samples[previous.source + advance + offset];
          const b = samples[candidate + offset];
          dot += a * b;
          before += a * a;
          after += b * b;
        }
      }
      const similarity = dot / Math.sqrt(before * after + 1e-12);
      const score = similarity - Math.abs(candidate - expected) / search * alignment.driftPenalty;
      if (score > bestScore) { bestScore = score; best = candidate; }
    };
    for (let candidate = minimum; candidate <= maximum; candidate += stride) evaluate(candidate);
    evaluate(clamp(expected, minimum, maximum));
    placements.push({ source: best, target });
  }
  return { placements, frame };
}

function createBuffer(source: AudioBuffer, length: number): AudioBuffer {
  if (typeof globalThis.AudioBuffer === 'function') {
    return new AudioBuffer({ length, numberOfChannels: source.numberOfChannels, sampleRate: source.sampleRate });
  }
  if (typeof globalThis.OfflineAudioContext === 'function') {
    return new OfflineAudioContext(source.numberOfChannels, length, source.sampleRate)
      .createBuffer(source.numberOfChannels, length, source.sampleRate);
  }
  throw new Error('当前浏览器不支持本地音频处理。');
}

function stretchWholeSong(source: AudioBuffer, targetLength: number, alignment?: WsolaAlignment): { output: AudioBuffer; anchor: number } {
  const output = createBuffer(source, targetLength);
  if (source.length === targetLength) {
    for (let channel = 0; channel < source.numberOfChannels; channel++) {
      output.getChannelData(channel).set(source.getChannelData(channel));
    }
    return { output, anchor: source.length };
  }
  const anchor = Math.min(Math.round(source.sampleRate * 0.6), Math.floor(Math.min(source.length, targetLength) * 0.12));
  const inputLength = source.length - 2 * anchor;
  const middleLength = targetLength - 2 * anchor;
  const channels = Array.from({ length: source.numberOfChannels }, (_, channel) => source.getChannelData(channel));
  const comparisonChannels = alignment?.compareAllChannels
    ? channels.map(channel => channel.subarray(anchor, source.length - anchor)) : undefined;
  const { placements, frame } = framePlacements(channels[0].subarray(anchor, source.length - anchor), middleLength,
    source.sampleRate, alignment, comparisonChannels);
  const weights = new Float32Array(middleLength);
  const middle = channels.map(() => new Float32Array(middleLength));
  const window = new Float32Array(frame);
  for (let offset = 0; offset < frame; offset++) {
    window[offset] = 0.5 - 0.5 * Math.cos(2 * Math.PI * (offset + 0.5) / frame);
  }
  for (const placement of placements) {
    for (let offset = 0; offset < frame; offset++) {
      const target = placement.target + offset;
      const weight = window[offset];
      weights[target] += weight;
      for (let channel = 0; channel < channels.length; channel++) {
        middle[channel][target] += channels[channel][anchor + placement.source + offset] * weight;
      }
    }
  }
  const blend = Math.min(Math.round(source.sampleRate * 0.08), Math.floor(inputLength / 8), Math.floor(middleLength / 8));
  for (let channel = 0; channel < channels.length; channel++) {
    const original = channels[channel];
    const stretched = middle[channel];
    const result = output.getChannelData(channel);
    result.set(original.subarray(0, anchor), 0);
    result.set(original.subarray(source.length - anchor), targetLength - anchor);
    for (let index = 0; index < middleLength; index++) {
      let value = weights[index] > 1e-8 ? stretched[index] / weights[index] : 0;
      if (index < blend) {
        const mix = index / Math.max(1, blend);
        value = original[anchor + index] * (1 - mix) + value * mix;
      } else if (index >= middleLength - blend) {
        const mix = (index - (middleLength - blend)) / Math.max(1, blend);
        const originalPosition = source.length - anchor - blend + index - (middleLength - blend);
        value = value * (1 - mix) + original[originalPosition] * mix;
      }
      result[anchor + index] = value;
    }
  }
  return { output, anchor };
}

/** A library edit may remove complete phrases, then correct only a small residual.
 * Reuse the stereo WSOLA renderer and preserve the opening and final tail samples.
 */
export function correctLibraryEditDuration(source: AudioBuffer, duration: number): AudioBuffer {
  validateBuffer(source);
  const target = Math.round(duration * source.sampleRate);
  if (!Number.isFinite(duration) || duration < 1 || duration > MAX_VIDEO_SECONDS ||
    Math.abs(target - source.length) / source.sampleRate > Math.min(.45, duration * .015) + 1 / source.sampleRate) {
    throw new Error('完整乐句与目标片长差额过大，请换一个剪辑方案。');
  }
  return stretchWholeSong(source, target, { compareAllChannels: true, driftPenalty: .005, minAdvanceRatio: .2, maxAdvanceRatio: 2 }).output;
}

/** Move a few measured dynamic boundaries without deleting or repeating notes.
 * All source sections stay adjacent and in order. Each WSOLA section retains
 * its original boundary samples, so the join is the original PCM transition.
 */
export function retimeMusicPhrases(source: AudioBuffer, duration: number,
  anchors: readonly { sourceSeconds: number; outputSeconds: number }[]): AudioBuffer {
  validateBuffer(source);
  if (!Number.isFinite(duration) || duration < 3 || duration > MAX_VIDEO_SECONDS || anchors.length > 3) throw new Error('音乐起伏微调参数无效。');
  const rate = source.sampleRate;
  const points = [{ sourceSeconds: 0, outputSeconds: 0 }, ...anchors, { sourceSeconds: source.duration, outputSeconds: duration }];
  const output = createBuffer(source, Math.round(duration * rate));
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (![a.sourceSeconds,a.outputSeconds,b.sourceSeconds,b.outputSeconds].every(Number.isFinite)) throw new Error('音乐微调时间点无效。');
    const from = Math.round(a.sourceSeconds * rate), until = Math.round(b.sourceSeconds * rate);
    const at = Math.round(a.outputSeconds * rate), end = Math.round(b.outputSeconds * rate);
    const count = until - from, wanted = end - at, ratio = count / wanted;
    if (from < 0 || until > source.length || at < 0 || end > output.length || count < rate * 3 || wanted < rate * 3
      || ratio < .88 || ratio > 1.12 || Math.abs(count - wanted) > rate * 1.5) throw new Error('起伏位置偏差超过连贯微调范围，已保留原曲。');
    const part = createBuffer(source, count);
    for (let c = 0; c < source.numberOfChannels; c++) part.getChannelData(c).set(source.getChannelData(c).subarray(from, until));
    const adjusted = stretchWholeSong(part, wanted, { compareAllChannels: true, driftPenalty: .005, minAdvanceRatio: .2, maxAdvanceRatio: 2 }).output;
    for (let c = 0; c < source.numberOfChannels; c++) output.getChannelData(c).set(adjusted.getChannelData(c), at);
  }
  return output;
}

function exactEdges(source: AudioBuffer, output: AudioBuffer, count: number): { first: boolean; last: boolean } {
  for (let channel = 0; channel < source.numberOfChannels; channel++) {
    const before = source.getChannelData(channel);
    const after = output.getChannelData(channel);
    for (let index = 0; index < count; index++) {
      if (before[index] !== after[index]) return { first: false, last: false };
    }
  }
  for (let channel = 0; channel < source.numberOfChannels; channel++) {
    const before = source.getChannelData(channel);
    const after = output.getChannelData(channel);
    for (let index = 0; index < count; index++) {
      if (before[source.length - count + index] !== after[output.length - count + index]) {
        return { first: true, last: false };
      }
    }
  }
  return { first: true, last: true };
}

export function fitMusicToVideo(options: MusicFitOptions): MusicFitResult {
  return fitMusic(options);
}

/** Requires the caller to verify the native receipt, score hash and non-truncation. */
export function fitYueMusicToVideo(options: MusicFitOptions, nativeComplete: boolean): MusicFitResult {
  if (nativeComplete !== true) throw new Error('缺少完整 YuE2 生成回执，不能对整曲变速。');
  return fitMusic(options, 'yue2');
}

export function canAdaptYueDuration(sourceDuration: number, targetDuration: number): boolean {
  return canAdaptPerformanceDuration(sourceDuration, targetDuration);
}

/** The caller verifies job/source bindings with verifiedMinimaxCompletion first.
 * A real EOS and passing untouched PCM tail are required before wider adaptation.
 */
export function fitMiniMaxMusicToVideo(options: MusicFitOptions, completion: MiniMaxCompletionAudit | undefined): MusicFitResult {
  if (!completion || completion.provider !== 'minimax-music3' || completion.stopReason !== 'eos'
    || completion.naturalEosVerified !== true || (completion.requiresEndingReview ?? false) !== false
    || !Number.isSafeInteger(completion.actualFrames) || completion.actualFrames < 1 || completion.actualFrames >= completion.maxFrames
    || !Number.isFinite(completion.audioDurationSeconds) || completion.audioDurationSeconds <= 0) {
    throw new Error('缺少可信的 MiniMax 自然 EOS 回执，不能对整曲变速。');
  }
  for (const source of options.candidates) {
    validateBuffer(source);
    // Browser decoding may resample FLAC to the device rate; compare duration.
    if (source.numberOfChannels !== 2 || Math.abs(source.length / source.sampleRate - completion.audioDurationSeconds) > .05) {
      throw new Error('MiniMax 实际音轨与自然 EOS 回执不一致，不能对整曲变速。');
    }
  }
  return fitMusic(options, 'minimax-music3');
}

function canAdaptPerformanceDuration(sourceDuration: number, targetDuration: number): boolean {
  const ratio = sourceDuration / targetDuration;
  return Number.isFinite(ratio) && targetDuration > 0 && ratio >= 0.8 && ratio <= 1.2;
}

function fitMusic(options: MusicFitOptions, completePerformance?: 'yue2' | 'minimax-music3'): MusicFitResult {
  if (!Array.isArray(options.candidates) || (options.candidates.length !== 1 && options.candidates.length !== 2) ||
      !Number.isFinite(options.videoDuration) || options.videoDuration <= 0 || options.videoDuration > MAX_VIDEO_SECONDS) {
    throw new TypeError('需要一至两首候选音轨及 0–600 秒的视频时长。');
  }
  for (const source of options.candidates) validateBuffer(source);
  const hits = cleanHits(options.hitPoints || [], options.videoDuration);
  const cues = options.cues || [];
  const narrative = options.scoringMode === 'narrative';
  if (narrative) {
    let end = 0;
    for (const cue of cues) {
      if (!validateNarrativeCueSpec(cue.narrative) || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || Math.abs(cue.start - end) > .02 || cue.end <= cue.start) throw new Error('复杂叙事段落尚未完成，无法核对成曲。');
      end = cue.end;
    }
    if (!cues.length || Math.abs(end - options.videoDuration) > .02) throw new Error('复杂叙事段落未覆盖完整画面。');
  }
  const guide = validateMotionMusicGuide(options.motionGuide, options.videoDuration);
  const originals = options.candidates;
  const originalFeatures = originals.map(analyze);
  const sourceTails = completePerformance === 'minimax-music3' ? originals.map(checkMusicTail) : undefined;
  const prepared = originals.map((source, index) => completePerformance && (!sourceTails || sourceTails[index].accepted) &&
    Math.abs(source.duration - options.videoDuration) >= MUSIC_DURATION_TOLERANCE_SECONDS &&
    canAdaptPerformanceDuration(source.duration, options.videoDuration)
      ? stretchWholeSong(source, Math.round(options.videoDuration * source.sampleRate), {
        driftPenalty: 0.005, minAdvanceRatio: 0.2, maxAdvanceRatio: 2, compareAllChannels: true,
      }) : { output: source, anchor: source.length });
  const sources = prepared.map(item => item.output);
  const features = sources.map((source, index) => source === originals[index] ? originalFeatures[index] : analyze(source));
  const candidateReports = sources.map((source, index) => {
    const report = candidateReport(source, features[index], index as 0 | 1, options.videoDuration, hits, cues, guide, narrative);
    if (sourceTails && !sourceTails[index].accepted) {
      report.accepted = false;
      report.issues.push('MiniMax 原始尾音检查未通过，已保留候选。');
    }
    if (source !== originals[index]) {
      report.sourceDurationSeconds = round(originals[index].duration);
      report.durationDeltaSeconds = round(options.videoDuration - originals[index].duration);
      report.performanceAdaptation = { evaluatedDurationSeconds: source.duration,
        durationRatio: originals[index].duration / options.videoDuration };
    }
    return report;
  });
  const eligible = candidateReports.filter(candidate => candidate.accepted);
  const ranked = eligible.length ? eligible : candidateReports;
  const selected = ranked.length === 1 || ranked[0].totalScore >= ranked[1].totalScore ? ranked[0] : ranked[1];
  const index = selected.index;
  const source = sources[index];
  const original = originals[index];
  const sourceFeatures = originalFeatures[index];
  const targetSamples = Math.round(options.videoDuration * source.sampleRate);
  const limitations = ['仅从 PCM 的节奏与动态评分，无法自动证明无人声；请人工试听原曲与最终导出。'];
  if (narrative) limitations.push('复杂叙事按情绪改变和声、奏法与织体，响度和起音差异仅作试听提示；通过时长与音频可用性检查不代表情绪已验证。');
  if (source !== original) limitations.push(`${completePerformance === 'minimax-music3' ? 'MiniMax Music 3' : 'YuE2'} 原曲 ${original.duration.toFixed(3)} 秒；整曲使用 WSOLA 保音高变速适配至 ${options.videoDuration.toFixed(3)} 秒，比例限制为 0.8–1.2，适配后重新核对声音源码动态与画面重音。可能产生音色伪影，请试听。`);
  if (guide) limitations.push('声音源码按原时间轴比较一秒窗口的动态走势；该指标无法证明旋律、鼓点或情绪完全契合。源码起伏过小时不作相关度判定。');
  if (!selected.accepted) {
    limitations.unshift(...candidateReports.flatMap(candidate =>
      candidate.issues.map(issue => `候选 ${candidate.index + 1}：${issue}`)));
    limitations.push('候选音轨未达到无切点整曲适配标准，请重新生成更接近片长和运动节奏的完整曲目。');
  }
  const base: MusicFitReport = {
    accepted: selected.accepted, selectedIndex: index, candidates: candidateReports,
    sourceDurationSeconds: round(original.length / original.sampleRate),
    requestedVideoDurationSeconds: options.videoDuration,
    targetDurationSeconds: targetSamples / source.sampleRate,
    outputDurationSeconds: null, targetSamples, outputSamples: null, sampleRate: source.sampleRate,
    method: 'none', spliceCount: 0, sourceOrderPreserved: true,
    meanHitErrorSeconds: selected.meanHitErrorSeconds,
    originalAudibleStartSeconds: sourceFeatures.audibleStart === null ? null : round(sourceFeatures.audibleStart),
    originalAudibleEndSeconds: sourceFeatures.audibleEnd === null ? null : round(sourceFeatures.audibleEnd),
    outputAudibleStartSeconds: null, outputAudibleEndSeconds: null,
    preservedHeadSeconds: 0, preservedTailSeconds: 0,
    firstSamplesPreserved: false, lastSamplesPreserved: false, limitations, outputMotionAlignment: null,
    ...(sourceTails ? { minimaxEnding: { naturalEosVerified: true as const, sourceTail: sourceTails[index], outputTail: null } } : {}),
  };
  if (!selected.accepted) return { buffer: null, report: base };
  const correctionLimit = Math.min(MAX_ABSOLUTE_CORRECTION_SECONDS, options.videoDuration * MAX_RELATIVE_CORRECTION);
  const renderSamples = Math.abs(targetSamples - source.length) / source.sampleRate <= correctionLimit ? targetSamples : source.length;
  const rendered = stretchWholeSong(source, renderSamples);
  const output = rendered.output, anchor = Math.min(rendered.anchor, prepared[index].anchor);
  const outputFeatures = analyze(output);
  const edges = exactEdges(original, output, anchor);
  const finalHitError = hitError(outputFeatures.onsets, hits, 1);
  const finalCheck = candidateReport(output, outputFeatures, index, options.videoDuration, hits, cues, guide, narrative);
  const outputTail = sourceTails ? checkMusicTail(output) : undefined;
  if (base.minimaxEnding) base.minimaxEnding.outputTail = outputTail!;
  if (outputTail && !outputTail.accepted) {
    finalCheck.accepted = false;
    finalCheck.issues.push('MiniMax 适配后尾音检查未通过，已保留原始候选。');
  }
  if (!edges.first || !edges.last || output.length !== renderSamples) {
    throw new Error('音频适配未通过首尾与精确采样长度检查。');
  }
  if (!finalCheck.accepted) {
    const issues = finalCheck.issues.map(issue => `整曲微调后：${issue}`);
    return { buffer: null, report: { ...base, accepted: false,
      candidates: candidateReports.map(candidate => candidate.index === index ? { ...candidate, accepted: false, issues: [...candidate.issues, ...issues] } : candidate),
      limitations: [...limitations, ...issues], outputMotionAlignment: finalCheck.motionAlignment } };
  }
  if (renderSamples !== targetSamples) {
    limitations.push('整曲与画面时长误差小于 2 秒，保留原曲全部采样，不作大幅拉伸或截断。');
  }
  if (renderSamples !== source.length) {
    limitations.push('WSOLA 微调可能产生局部音色伪影；导出前请试听整曲，尤其是重音与结尾。');
  }
  return {
    buffer: output,
    report: {
      ...base, method: renderSamples === original.length ? 'identity' : 'wsola',
      outputMotionAlignment: finalCheck.motionAlignment,
      outputDurationSeconds: output.length / output.sampleRate, outputSamples: output.length,
      meanHitErrorSeconds: finalHitError === null ? null : round(finalHitError),
      outputAudibleStartSeconds: outputFeatures.audibleStart === null ? null : round(outputFeatures.audibleStart),
      outputAudibleEndSeconds: outputFeatures.audibleEnd === null ? null : round(outputFeatures.audibleEnd),
      preservedHeadSeconds: anchor / source.sampleRate, preservedTailSeconds: anchor / source.sampleRate,
      firstSamplesPreserved: true, lastSamplesPreserved: true,
    },
  };
}

export interface RegionRenditionOptions {
  candidate: AudioBuffer;
  referenceDuration: number;
  start: number;
  end: number;
}

export interface RegionRenditionReport {
  sourceDurationSeconds: number;
  referenceDurationSeconds: number;
  sourceStartSeconds: number;
  sourceEndSeconds: number;
  startSeconds: number;
  endSeconds: number;
  outputSamples: number;
  sampleRate: number;
  method: 'identity' | 'wsola';
  /** Duration of the complete new rendition divided by the reference song duration. */
  durationRatio: number;
  limitations: string[];
}

/**
 * Prepare only the NEW phrase for an explicit local revision. Whole-song acceptance continues to
 * use fitMusicToVideo's conservative gate. The caller must independently reject native truncation.
 */
export function fitRegionRendition(options: RegionRenditionOptions): { buffer: AudioBuffer; report: RegionRenditionReport } {
  if (!options || !Number.isFinite(options.referenceDuration) || options.referenceDuration <= 0 ||
      options.referenceDuration > MAX_VIDEO_SECONDS || !Number.isFinite(options.start) || !Number.isFinite(options.end) ||
      options.start < 0 || options.end > options.referenceDuration || options.end - options.start < 0.5) {
    throw new RangeError('局部音乐适配需要有效的原曲时长及至少 0.5 秒的修改选区。');
  }
  const { candidate, referenceDuration, start, end } = options;
  validateBuffer(candidate);
  if (candidate.sampleRate > 384_000) throw new RangeError('新候选的采样率超出本地音乐处理范围。');
  const sourceDurationSeconds = candidate.length / candidate.sampleRate;
  const durationRatio = sourceDurationSeconds / referenceDuration;
  const ratioRoundoff = Number.EPSILON * Math.max(1, durationRatio) * 4;
  if (durationRatio < 0.72 - ratioRoundoff || durationRatio > 1.4 + ratioRoundoff) {
    throw new RangeError('新候选与原曲的时长比例超出局部乐句适配范围，请重新生成。');
  }
  // Validate all decoded samples, including those outside the requested phrase.
  analyze(candidate);
  const first = Math.max(0, Math.round(start / referenceDuration * candidate.length));
  const last = Math.min(candidate.length, Math.round(end / referenceDuration * candidate.length));
  const targetSamples = Math.round((end - start) * candidate.sampleRate);
  const phrase = createBuffer(candidate, last - first);
  for (let channel = 0; channel < candidate.numberOfChannels; channel++) {
    phrase.getChannelData(channel).set(candidate.getChannelData(channel).subarray(first, last));
  }
  const features = analyze(phrase);
  const phraseDuration = phrase.length / phrase.sampleRate;
  const edgeSilenceLimit = Math.min(0.3, phraseDuration * 0.25);
  const audibleThreshold = Math.max(0.001, features.peakRms * 0.035);
  const activeWindows = features.rms.filter(value => value >= audibleThreshold).length;
  if (features.peakRms < 0.002 || features.audibleStart === null || features.audibleEnd === null ||
      activeWindows < features.rms.length * 0.2) {
    throw new Error('对应乐句没有足够的有效音乐，已停止局部适配并保留原曲。');
  }
  if (features.audibleStart > edgeSilenceLimit || phraseDuration - features.audibleEnd > edgeSilenceLimit) {
    throw new Error('对应乐句的起止包含过长静音，无法确认可用的衔接，请重新生成。');
  }
  const { output } = stretchWholeSong(phrase, targetSamples, {
    driftPenalty: 0.005, minAdvanceRatio: 0.2, maxAdvanceRatio: 2, compareAllChannels: true,
  });
  // Analyze the result as well: malformed or silent WSOLA output must never be adopted.
  const outputFeatures = analyze(output);
  if (output.length !== targetSamples || outputFeatures.peakRms < 0.002) {
    throw new Error('局部乐句适配未通过精确长度与有效音频检查。');
  }
  const method = phrase.length === targetSamples ? 'identity' : 'wsola';
  const limitations = [
    '模型未返回逐音时码；当前按同一乐谱的全曲进度比例定位新乐句，可能偏离真实段落，请试听选区及两侧衔接。',
    '此函数仅处理新候选乐句，不证明旋律完整、无人声或原生生成未截断；原生完整性必须由外层回执单独核对。',
  ];
  if (method === 'wsola') limitations.push('新乐句使用 WSOLA 保音高变速，可能产生局部音色伪影；原曲未参与变速。');
  return {
    buffer: output,
    report: {
      sourceDurationSeconds, referenceDurationSeconds: referenceDuration,
      sourceStartSeconds: first / candidate.sampleRate, sourceEndSeconds: last / candidate.sampleRate,
      startSeconds: start, endSeconds: end, outputSamples: output.length, sampleRate: output.sampleRate,
      method, durationRatio, limitations,
    },
  };
}
