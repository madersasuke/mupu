import { MAX_VIDEO_SECONDS } from './media-limits.ts';
import type { MotionMusicGuide } from './motion-music-guide';
import type { VideoRevisionMap, RevisionMatch } from './video-revision-map';

export type AudioPictureCue = { start: number; end: number; energy: number };
export type AudioPicturePoint = { time: number; rms: number; energy: number; onset: number };
export type AudioPicturePhrase = {
  start: number; end: number; energy: number; onset: number;
  startEvidence: 'track-edge' | 'energy-valley' | 'dynamic-change' | 'bounded-window';
  endEvidence: 'track-edge' | 'energy-valley' | 'dynamic-change' | 'bounded-window';
};
export type AudioPictureAnalysis = {
  version: 1; sourceDuration: number; intervalSeconds: number;
  points: AudioPicturePoint[]; phrases: AudioPicturePhrase[];
  bpm: null; phraseBoundariesVerified: false;
};
export type AudioPicturePlacement = {
  sourceStart: number; sourceEnd: number; targetStart: number; targetEnd: number;
  kind: 'opening' | 'body' | 'ending'; energyError: number; boundaryUncertaintySeconds: number;
};
export type AudioPicturePlanReport = {
  version: 1; sourceKind: 'uploaded-bgm'; sourceDuration: number; targetDuration: number;
  placements: AudioPicturePlacement[];
  /** Planned block coverage; reconform subsequently removes boundary and repair windows. */
  preservedSeconds: number; unmatchedSeconds: number;
  originalOrderEnergyError: number | null; selectedEnergyError: number;
  requiresAudition: true; limitations: string[];
};
export type AudioPicturePlan = { map: VideoRevisionMap; analysis: AudioPictureAnalysis; report: AudioPicturePlanReport };
const STEP = .125;
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const clamp = (n: number, low = 0, high = 1) => Math.max(low, Math.min(high, n));
const mean = (values: readonly number[]) => values.reduce((sum, n) => sum + n, 0) / Math.max(1, values.length);
const fail = (): never => { throw new Error('已有 BGM、画面起伏或配乐段落无效，请重新读取音频和视频。'); };

function analyze(source: AudioBuffer): AudioPictureAnalysis {
  if (!source || !Number.isSafeInteger(source.length) || source.length < 1 || !finite(source.sampleRate)
    || source.sampleRate < 8000 || source.sampleRate > 192000 || ![1, 2].includes(source.numberOfChannels)
    || source.length / source.sampleRate < 1 || !finite(source.length / source.sampleRate) || typeof source.getChannelData !== 'function') return fail();
  const duration = source.length / source.sampleRate;
  const channels = Array.from({ length: source.numberOfChannels }, (_, c) => source.getChannelData(c));
  if (channels.some(c => !(c instanceof Float32Array) || c.length !== source.length)) return fail();
  const rms: number[] = [], peaks: number[] = [];
  for (let i = 0; i < Math.ceil(duration / STEP); i++) {
    const first = Math.round(i * STEP * source.sampleRate), last = Math.min(source.length, Math.round((i + 1) * STEP * source.sampleRate));
    let power = 0, peak = 0;
    for (const channel of channels) for (let frame = first; frame < last; frame++) {
      const sample = channel[frame]; if (!finite(sample)) return fail();
      power += sample * sample; peak = Math.max(peak, Math.abs(sample));
    }
    rms.push(Math.sqrt(power / Math.max(1, (last - first) * channels.length))); peaks.push(peak);
  }
  const sorted = [...rms].sort((a, b) => a - b), loud = sorted[Math.floor((sorted.length - 1) * .95)];
  if (Math.max(...peaks) < .001 || Math.sqrt(mean(rms.map(n => n * n))) < .0001) throw new Error('这份音频是静音或声音过低，无法规划配乐。');
  const reference = Math.max(loud, sorted.at(-1)! * .3, 1e-8);
  const energy = rms.map(n => clamp(n / reference));
  const onset = rms.map((n, i) => i ? clamp(3 * Math.max(0, n - rms[i - 1]) / reference
    + .2 * Math.max(0, peaks[i] - peaks[i - 1]) / Math.max(reference, peaks[i])) : 0);
  const smooth = energy.map((_, i) => mean(energy.slice(Math.max(0, i - 2), i + 3)));
  type Boundary = { time: number; evidence: AudioPicturePhrase['startEvidence'] };
  const boundaries: Boundary[] = [{ time: 0, evidence: 'track-edge' }];
  while (duration - boundaries.at(-1)!.time > 16) {
    const start = boundaries.at(-1)!.time;
    let best = -1, bestScore = -Infinity, evidence: Boundary['evidence'] = 'bounded-window';
    for (let i = Math.ceil((start + 4) / STEP); i < Math.min(smooth.length - 1, Math.floor((start + 16) / STEP)); i++) {
      const before = mean(smooth.slice(Math.max(0, i - 16), i)), after = mean(smooth.slice(i + 1, i + 17));
      const local = mean(smooth.slice(Math.max(0, i - 8), i + 9));
      const valley = smooth[i] <= smooth[i - 1] && smooth[i] <= smooth[i + 1] && smooth[i] < local * .87;
      const change = Math.abs(before - after) > .18;
      const score = (valley ? .7 : 0) + (change ? .55 : 0) + .15 * (1 - smooth[i])
        + .1 * (1 - mean(onset.slice(Math.max(0, i - 2), i + 3))) - .025 * Math.abs(i * STEP - start - 8);
      if (score > bestScore) { best = i; bestScore = score; evidence = valley ? 'energy-valley' : change ? 'dynamic-change' : 'bounded-window'; }
    }
    if (best < 0) break;
    boundaries.push({ time: Math.round(best * STEP * source.sampleRate) / source.sampleRate, evidence });
  }
  // Also retain strong acoustic section boundaries in the final <=16-second tail.
  for (let time = boundaries.at(-1)!.time + 4; time <= duration - 4; time += STEP) {
    const i = Math.round(time / STEP), before = mean(smooth.slice(Math.max(0, i - 12), i)), after = mean(smooth.slice(i + 1, i + 13));
    const valley = smooth[i] < mean(smooth.slice(Math.max(0, i - 8), i + 9)) * .8;
    if (valley || Math.abs(before - after) > .22) {
      boundaries.push({ time: Math.round(time * source.sampleRate) / source.sampleRate, evidence: valley ? 'energy-valley' : 'dynamic-change' });
      time += 4 - STEP;
    }
  }
  boundaries.push({ time: duration, evidence: 'track-edge' });
  const phrases = boundaries.slice(1).map((end, i) => {
    const start = boundaries[i], first = Math.floor(start.time / STEP), last = Math.ceil(end.time / STEP);
    return { start: start.time, end: end.time, energy: mean(energy.slice(first, last)), onset: mean(onset.slice(first, last)), startEvidence: start.evidence, endEvidence: end.evidence };
  });
  return { version: 1, sourceDuration: duration, intervalSeconds: STEP,
    points: rms.map((value, i) => ({ time: i * STEP, rms: value, energy: energy[i], onset: onset[i] })), phrases,
    bpm: null, phraseBoundariesVerified: false };
}

/** Plan contiguous original recording blocks against measured picture energy.
 * confidence=1 in this map means an explicit source-copy location, never detected visual/musical identity.
 */
export function planAudioPictureMap(input: {
  source: AudioBuffer; targetDuration: number; motionGuide: MotionMusicGuide; cues: readonly AudioPictureCue[];
}): AudioPicturePlan {
  if (!input || !finite(input.targetDuration) || input.targetDuration < 3 || input.targetDuration > MAX_VIDEO_SECONDS) return fail();
  const { source, targetDuration: duration, motionGuide: guide, cues } = input;
  if (!guide || guide.version !== 1 || !finite(guide.videoDuration) || Math.abs(guide.videoDuration - duration) > .001
    || !finite(guide.intervalSeconds) || guide.intervalSeconds < .25 || !/^[a-f0-9]{64}$/i.test(guide.sourceSha256) || !Array.isArray(guide.points)
    || guide.points.length !== Math.min(3000, Math.ceil(duration / guide.intervalSeconds)) || guide.points.some((p, i) => !p || !finite(p.time)
      || Math.abs(p.time - i * guide.intervalSeconds) > 1e-7 || !finite(p.energy) || p.energy < 0 || p.energy > 1)
    || !Array.isArray(cues) || !cues.length) return fail();
  let end = 0;
  for (const cue of cues) {
    if (!cue || ![cue.start, cue.end, cue.energy].every(finite) || cue.start < 0 || Math.abs(cue.start - end) > .02
      || cue.end <= cue.start || cue.end > duration + .001 || cue.energy < 0 || cue.energy > 100) return fail();
    end = cue.end;
  }
  if (Math.abs(end - duration) > .02) return fail();
  const analysis = analyze(source), rate = source.sampleRate, sourceDuration = analysis.sourceDuration;
  const sourceAt = (time: number) => analysis.points[clamp(Math.floor(time / STEP), 0, analysis.points.length - 1)];
  const targetAt = (time: number) => {
    const cue = cues.find(c => time >= c.start && time < c.end) || cues.at(-1)!;
    const at = clamp(time / .25, 0, guide.points.length - 1), i = Math.floor(at);
    const motion = guide.points[i].energy + (guide.points[Math.min(i + 1, guide.points.length - 1)].energy - guide.points[i].energy) * (at - i);
    return clamp(.7 * motion + .3 * cue.energy / 100);
  };
  const error = (sourceStart: number, targetStart: number, length: number) => {
    const count = Math.max(2, Math.ceil(length / .25)); let total = 0;
    for (let i = 0; i < count; i++) total += Math.abs(sourceAt(sourceStart + (i + .5) / count * length).energy - targetAt(targetStart + (i + .5) / count * length));
    return total / count;
  };
  const quantize = (time: number) => Math.round(time * rate) / rate;
  const first = analysis.phrases[0], last = analysis.phrases.at(-1)!;
  const head = quantize(Math.min(first.end, 4, duration / 4, sourceDuration / 4));
  const tail = quantize(Math.min(last.end - last.start, 6, duration / 4, sourceDuration / 4));
  const placements: AudioPicturePlacement[] = [
    { sourceStart: 0, sourceEnd: head, targetStart: 0, targetEnd: head, kind: 'opening', energyError: error(0, 0, head), boundaryUncertaintySeconds: 0 },
    { sourceStart: sourceDuration - tail, sourceEnd: sourceDuration, targetStart: duration - tail, targetEnd: duration, kind: 'ending', energyError: error(sourceDuration - tail, duration - tail, tail), boundaryUncertaintySeconds: 0 },
  ];
  const overlaps = (a: number, b: number) => placements.some(p => a < p.sourceEnd - 1 / rate && b > p.sourceStart + 1 / rate);
  type Candidate = { start: number; end: number; uncertainty: number; onset: number };
  const candidates: Candidate[] = [];
  for (let i = 0; i < analysis.phrases.length; i++) for (let j = i; j < analysis.phrases.length; j++) {
    const start = analysis.phrases[i].start, finish = analysis.phrases[j].end, length = finish - start;
    if (length > 24) break;
    if (length < 3 || overlaps(start, finish)) continue;
    const weak = [analysis.phrases[i].startEvidence, analysis.phrases[j].endEvidence].includes('bounded-window');
    candidates.push({ start, end: finish, uncertainty: weak ? .5 : .25,
      onset: mean(analysis.points.slice(Math.floor(start / STEP), Math.ceil(finish / STEP)).map(p => p.onset)) });
  }
  // Cue boundaries and sustained picture-energy changes define target windows;
  // short changes stay inside a window rather than turning music into tiny clips.
  const cutOptions = [head, duration - tail, ...cues.flatMap(c => [c.start, c.end])];
  for (let t = head + 4; t <= duration - tail - 4; t += .5) {
    const before = mean(Array.from({ length: 4 }, (_, i) => targetAt(t - 1 + i * .25)));
    const after = mean(Array.from({ length: 4 }, (_, i) => targetAt(t + i * .25)));
    if (Math.abs(before - after) > .2) cutOptions.push(t);
  }
  const cuts = [head];
  const minimumWindow = candidates.length ? clamp(Math.min(...candidates.map(c => c.end - c.start)), 4, 12) : 4;
  for (const time of [...new Set(cutOptions)].sort((a, b) => a - b)) {
    if (time > head && time < duration - tail && time - cuts.at(-1)! >= minimumWindow && duration - tail - time >= minimumWindow) cuts.push(time);
  }
  cuts.push(duration - tail);
  let previousSourceEnd = head;
  for (let slot = 1; slot < cuts.length; slot++) {
    let cursor = cuts[slot - 1]; const stop = cuts[slot];
    while (stop - cursor >= 3) {
      let chosen: { candidate: Candidate; start: number; score: number; error: number } | undefined;
      for (const candidate of candidates) {
        const length = candidate.end - candidate.start;
        if (length > stop - cursor + 1e-9 || overlaps(candidate.start, candidate.end)) continue;
        const floorFrame = (time: number) => Math.floor(time * rate) / rate;
        for (const start of [...new Set([cursor, floorFrame((cursor + stop - length) / 2), floorFrame(stop - length)])]) {
          if (start < cursor - 1e-9 || start + length > stop + 1e-9) continue;
          const mismatch = error(candidate.start, start, length);
          const continuity = Math.abs(candidate.start - previousSourceEnd) < 1 / rate ? 0 : .035;
          const expectedActivity = mean(Array.from({ length: Math.max(1, Math.ceil(length)) }, (_, i) => targetAt(start + Math.min(length - .01, i + .5))));
          const score = mismatch + .08 * Math.abs(candidate.onset - expectedActivity * .25) + continuity
            + .06 * (1 - length / (stop - cursor)) + .015 * Math.abs(candidate.start / sourceDuration - start / duration);
          if (!chosen || score < chosen.score - 1e-9) chosen = { candidate, start, score, error: mismatch };
        }
      }
      if (!chosen || chosen.error > .42) break;
      const candidate = chosen.candidate, start = quantize(chosen.start), finish = quantize(start + candidate.end - candidate.start);
      placements.push({ sourceStart: candidate.start, sourceEnd: candidate.end, targetStart: start, targetEnd: finish,
        kind: 'body', energyError: chosen.error, boundaryUncertaintySeconds: candidate.uncertainty });
      previousSourceEnd = candidate.end; cursor = finish;
    }
  }
  placements.sort((a, b) => a.targetStart - b.targetStart);
  const gaps = (ranges: { start: number; end: number }[], total: number) => {
    const result: { start: number; end: number }[] = []; let cursor = 0;
    for (const range of ranges.sort((a, b) => a.start - b.start)) { if (range.start - cursor > 1 / rate) result.push({ start: cursor, end: range.start }); cursor = Math.max(cursor, range.end); }
    if (total - cursor > 1 / rate) result.push({ start: cursor, end: total }); return result;
  };
  const matches: RevisionMatch[] = placements.map(p => ({ oldStart: p.sourceStart, oldEnd: p.sourceEnd,
    newStart: p.targetStart, newEnd: p.targetEnd, confidence: 1, kind: Math.abs(p.sourceStart - p.targetStart) < 1 / rate ? 'retained' : 'moved',
    evidence: [{ oldTime: (p.sourceStart + p.sourceEnd) / 2, newTime: (p.targetStart + p.targetEnd) / 2, similarity: 1 }],
    boundaryUncertaintySeconds: p.boundaryUncertaintySeconds }));
  const limitations = [
    '这是原曲音频能量、起音活动与画面起伏的段落规划，并非同镜头识别；confidence 仅表示指定原录音复制位置已知。',
    'RMS、能量谷与起音变化不能证明完整乐句、调性、和声、情绪或无人声；未估算或验证原曲 BPM，仍须试听。',
    '只移动连续原录音块，不拉伸整曲、不改变原曲增益、不循环已用片段；空洞与不连续接缝必须由模型补写。',
    '首尾使用原文件真正的开头与结尾；短片可能只能保留首尾的一部分，不能保证保留整段序奏或尾奏。',
  ];
  const preserved = placements.reduce((sum, p) => sum + p.targetEnd - p.targetStart, 0);
  const map: VideoRevisionMap = { version: 1, sourceKind: 'uploaded-bgm', oldDuration: sourceDuration, newDuration: duration,
    matches, oldUnmatched: gaps(placements.map(p => ({ start: p.sourceStart, end: p.sourceEnd })), sourceDuration)
      .map(range => ({ ...range, kind: 'uncertain', reason: 'unsampled' })),
    newUnmatched: gaps(placements.map(p => ({ start: p.targetStart, end: p.targetEnd })), duration)
      .map(range => ({ ...range, kind: 'uncertain', reason: 'comparison-incomplete' })),
    samplingLimited: true, resolution: { oldSeconds: STEP, newSeconds: .25 }, warnings: limitations };
  return { map, analysis, report: { version: 1, sourceKind: 'uploaded-bgm', sourceDuration, targetDuration: duration, placements,
    preservedSeconds: preserved, unmatchedSeconds: Math.max(0, duration - preserved),
    originalOrderEnergyError: Math.abs(sourceDuration - duration) < 1 / rate ? error(0, 0, duration) : null,
    selectedEnergyError: placements.reduce((sum, p) => sum + p.energyError * (p.targetEnd - p.targetStart), 0) / preserved,
    requiresAudition: true, limitations } };
}
