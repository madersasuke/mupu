import { MAX_VIDEO_SECONDS } from './media-limits.ts';
import type { VideoRevisionMap } from './video-revision-map';
import { frameAtOrAfter } from './music-region.ts';

export type AudioRepairReason = 'added' | 'uncertain' | 'unmapped' | 'duration-mismatch' | 'source-jump' | 'opening' | 'ending';
export type AudioFrameRange = {
  startFrame: number; endFrameExclusive: number; startSeconds: number; endSeconds: number;
};
export type AudioRepairRange = AudioFrameRange & { reasons: AudioRepairReason[]; mustGenerate: true };
export type AudioCopySpan = AudioFrameRange & {
  sourceStartFrame: number; sourceEndFrameExclusive: number;
  kind: 'matched' | 'opening-anchor' | 'ending-anchor';
};
export type AudioReferenceSpan = AudioFrameRange & {
  sourceStartFrame: number; sourceEndFrameExclusive: number;
  kind: 'structural-reference' | 'matched-context' | 'boundary-context';
  referenceOnly: true;
};
export type AudioReconformOptions = {
  source: AudioBuffer; revisionMap: VideoRevisionMap; bpm: number;
  protectHeadSeconds?: number; protectTailSeconds?: number;
};
export type AudioReconformReport = {
  version: 1; method: 'copy-and-mask'; complete: boolean; draftOnly: boolean;
  sourceKind?: 'uploaded-bgm';
  sampleRate: number; channels: number; sourceFrames: number; targetFrames: number;
  sourceDurationSeconds: number; requestedNewDurationSeconds: number; newDurationSeconds: number; bpm: number;
  samplingResolution: { oldSeconds: number; newSeconds: number };
  copySpans: AudioCopySpan[]; referenceSpans: AudioReferenceSpan[]; repairRanges: AudioRepairRange[];
  protectedHead: AudioCopySpan | null; protectedTail: AudioCopySpan | null;
  preservedFrames: number; referenceOnlyFrames: number; silentInputFrames: number;
  warnings: string[]; limitations: string[];
};
export type AudioReconformResult = {
  /** Model input only while repairRanges is nonempty. References and empty frames are not a finished BGM. */
  draft: AudioBuffer;
  /** Only available when no generation is required. */
  buffer: AudioBuffer | null;
  repairRanges: AudioRepairRange[];
  report: AudioReconformReport;
};
export type AudioReconformFinalReport = Omit<AudioReconformReport, 'complete' | 'draftOnly'> & {
  complete: true; draftOnly: false; outsideRepairPreserved: true; requiresAudition: true;
  candidateDurationSeconds: number; candidateSampleRate: number;
  candidateChannelMapping: 'identity' | 'mono-expanded' | 'mixed-to-mono';
  crossfadeFrames: number[];
};
type FrameRange = { startFrame: number; endFrameExclusive: number };
type PendingRange = FrameRange & { reasons: AudioRepairReason[] };
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const integer = (value: unknown): value is number => finite(value) && Number.isSafeInteger(value);

function audioChannels(buffer: AudioBuffer, maxDuration = MAX_VIDEO_SECONDS): Float32Array[] {
  if (!buffer || !integer(buffer.length) || buffer.length < 1 || !finite(buffer.sampleRate) ||
      buffer.sampleRate < 8_000 || buffer.sampleRate > 192_000 || !integer(buffer.numberOfChannels) ||
      buffer.numberOfChannels < 1 || buffer.numberOfChannels > 8 || typeof buffer.getChannelData !== 'function' ||
      buffer.length / buffer.sampleRate > maxDuration) throw new Error('配乐 PCM 无效或超出本地处理范围。');
  return Array.from({ length: buffer.numberOfChannels }, (_, channel) => {
    const values = buffer.getChannelData(channel);
    if (!(values instanceof Float32Array) || values.length !== buffer.length) throw new Error('配乐声道数据无效。');
    for (const value of values) if (!Number.isFinite(value)) throw new Error('配乐包含无效采样。');
    return values;
  });
}
function createBuffer(source: AudioBuffer, length: number): AudioBuffer {
  if (typeof globalThis.AudioBuffer === 'function') return new AudioBuffer({ numberOfChannels: source.numberOfChannels, sampleRate: source.sampleRate, length });
  if (typeof globalThis.OfflineAudioContext === 'function') return new OfflineAudioContext(source.numberOfChannels, length, source.sampleRate)
    .createBuffer(source.numberOfChannels, length, source.sampleRate);
  throw new Error('当前浏览器不支持本地音频处理。');
}
function timed<T extends FrameRange>(range: T, rate: number): T & AudioFrameRange {
  return { ...range, startSeconds: range.startFrame / rate, endSeconds: range.endFrameExclusive / rate };
}
function length(range: FrameRange): number { return range.endFrameExclusive - range.startFrame; }
function intersect(a: FrameRange, b: FrameRange): FrameRange | null {
  const startFrame = Math.max(a.startFrame, b.startFrame), endFrameExclusive = Math.min(a.endFrameExclusive, b.endFrameExclusive);
  return endFrameExclusive > startFrame ? { startFrame, endFrameExclusive } : null;
}
function subtract(range: FrameRange, removed: readonly FrameRange[]): FrameRange[] {
  let pieces = [range];
  for (const cut of removed) {
    pieces = pieces.flatMap(piece => {
      const overlap = intersect(piece, cut);
      return !overlap ? [piece] : [
        ...(piece.startFrame < overlap.startFrame ? [{ startFrame: piece.startFrame, endFrameExclusive: overlap.startFrame }] : []),
        ...(piece.endFrameExclusive > overlap.endFrameExclusive ? [{ startFrame: overlap.endFrameExclusive, endFrameExclusive: piece.endFrameExclusive }] : []),
      ];
    });
  }
  return pieces;
}
function portion(span: AudioCopySpan, range: FrameRange, rate: number): AudioCopySpan {
  const sourceStartFrame = span.sourceStartFrame + range.startFrame - span.startFrame;
  return timed({ ...range, sourceStartFrame, sourceEndFrameExclusive: sourceStartFrame + length(range), kind: span.kind }, rate);
}
function complement(spans: readonly FrameRange[], frames: number): FrameRange[] {
  const holes: FrameRange[] = []; let cursor = 0;
  for (const span of spans) {
    if (span.startFrame > cursor) holes.push({ startFrame: cursor, endFrameExclusive: span.startFrame });
    cursor = Math.max(cursor, span.endFrameExclusive);
  }
  if (cursor < frames) holes.push({ startFrame: cursor, endFrameExclusive: frames });
  return holes;
}
function mergeRanges(ranges: PendingRange[], rate: number): AudioRepairRange[] {
  const merged: PendingRange[] = [];
  for (const range of ranges.filter(range => length(range) > 0).sort((a, b) => a.startFrame - b.startFrame)) {
    const previous = merged.at(-1);
    if (previous && previous.endFrameExclusive >= range.startFrame) {
      previous.endFrameExclusive = Math.max(previous.endFrameExclusive, range.endFrameExclusive);
      previous.reasons = [...new Set([...previous.reasons, ...range.reasons])];
    } else merged.push({ ...range, reasons: [...range.reasons] });
  }
  return merged.map(range => timed({ ...range, mustGenerate: true as const }, rate));
}

/** Relocate explicit matched recording intervals; all novel or uncertain material remains a model mask. */
export function reconformAudio(options: AudioReconformOptions): AudioReconformResult {
  if (!options || !finite(options.bpm) || options.bpm < 30 || options.bpm > 240) throw new Error('配乐重排需要有效的 BPM。');
  const { source, revisionMap: map, bpm } = options;
  const uploaded = map?.sourceKind === 'uploaded-bgm';
  const channels = audioChannels(source), rate = source.sampleRate;
  if (!map || map.version !== 1 || map.sourceKind !== undefined && !uploaded || !finite(map.oldDuration) || map.oldDuration <= 0 ||
      uploaded && (Math.abs(map.oldDuration - source.length / rate) > 1 / rate || !Array.isArray(map.warnings) || map.warnings.length > 128 || map.warnings.some(w => typeof w !== 'string' || w.length > 4_000)) ||
      !finite(map.newDuration) || map.newDuration < 0.5 || map.newDuration > MAX_VIDEO_SECONDS || !Array.isArray(map.matches) ||
      map.matches.length > 2_048 || !Array.isArray(map.newUnmatched) || map.newUnmatched.length > 2_048 ||
      !map.resolution || !finite(map.resolution.oldSeconds) || !finite(map.resolution.newSeconds) ||
      map.resolution.oldSeconds < 0 || map.resolution.newSeconds < 0) throw new Error('新版剪辑对应数据无效。');
  const frames = Math.round(map.newDuration * rate), beat = 60 / bpm;
  for (const value of [options.protectHeadSeconds, options.protectTailSeconds]) {
    if (value !== undefined && (!finite(value) || value < 0 || value > 10)) throw new Error('首尾保护范围无效。');
  }
  const maxAnchor = Math.floor(Math.min(frames, source.length) / 4);
  const headFrames = Math.min(maxAnchor, Math.round((options.protectHeadSeconds ?? Math.min(2, beat * 2)) * rate));
  const tailFrames = Math.min(maxAnchor, Math.round((options.protectTailSeconds ?? Math.min(2, beat * 4)) * rate));
  const anchors: AudioCopySpan[] = [];
  if (headFrames) anchors.push(timed({ startFrame: 0, endFrameExclusive: headFrames, sourceStartFrame: 0, sourceEndFrameExclusive: headFrames, kind: 'opening-anchor' as const }, rate));
  if (tailFrames) anchors.push(timed({ startFrame: frames - tailFrames, endFrameExclusive: frames, sourceStartFrame: source.length - tailFrames, sourceEndFrameExclusive: source.length, kind: 'ending-anchor' as const }, rate));
  const protectedHead = anchors.find(span => span.kind === 'opening-anchor') ?? null;
  const protectedTail = anchors.find(span => span.kind === 'ending-anchor') ?? null;
  const pending: PendingRange[] = [], raw: AudioCopySpan[] = [], warnings: string[] = uploaded ? [...map.warnings] : [];
  const add = (start: number, end: number, reason: AudioRepairReason) => {
    const startFrame = clamp(start, 0, frames), endFrameExclusive = clamp(end, 0, frames);
    if (endFrameExclusive > startFrame) pending.push({ startFrame, endFrameExclusive, reasons: [reason] });
  };
  const matches = [...map.matches].sort((a, b) => a.newStart - b.newStart);
  let previousEnd = 0;
  for (const match of matches) {
    if (![match.oldStart, match.oldEnd, match.newStart, match.newEnd, match.confidence, match.boundaryUncertaintySeconds].every(finite) ||
        match.oldStart < 0 || match.oldEnd > map.oldDuration || match.oldEnd <= match.oldStart || match.newStart < 0 ||
        match.newEnd > map.newDuration || match.newEnd <= match.newStart || match.confidence < 0 || match.confidence > 1 ||
        match.boundaryUncertaintySeconds < 0 || match.newStart < previousEnd - 1e-9) throw new Error('剪辑对应区间无效或在新版时间轴重叠。');
    previousEnd = match.newEnd;
    const first = frameAtOrAfter(match.newStart, rate), last = Math.min(frames, frameAtOrAfter(match.newEnd, rate));
    const oldFirst = frameAtOrAfter(match.oldStart, rate), oldLast = frameAtOrAfter(match.oldEnd, rate);
    if (match.confidence < 0.9) { add(first, last, 'uncertain'); continue; }
    if (Math.abs((oldLast - oldFirst) - (last - first)) > 1 || oldLast > source.length) {
      add(first, last, 'duration-mismatch'); continue;
    }
    const uncertainty = Math.min(last - first, frameAtOrAfter(match.boundaryUncertaintySeconds, rate));
    const copyFirst = first + uncertainty, copyLast = Math.min(last - uncertainty, first + oldLast - oldFirst);
    add(first, Math.min(last, copyFirst), 'uncertain'); add(Math.max(first, copyLast), last, 'uncertain');
    if (copyLast <= copyFirst) continue;
    const sourceStartFrame = oldFirst + copyFirst - first;
    raw.push(timed({ startFrame: copyFirst, endFrameExclusive: copyLast, sourceStartFrame,
      sourceEndFrameExclusive: sourceStartFrame + copyLast - copyFirst, kind: 'matched' as const }, rate));
  }
  const rawWithoutAnchors = raw.flatMap(span => subtract(span, anchors).map(range => portion(span, range, rate)));
  for (const anchor of anchors) {
    if (raw.some(span => {
      const overlap = intersect(span, anchor);
      return overlap && span.sourceStartFrame - span.startFrame !== anchor.sourceStartFrame - anchor.startFrame;
    })) warnings.push(`${anchor.kind === 'opening-anchor' ? '开头' : '结尾'}保留原曲音乐锚点；该保护窗口优先于视觉对应。`);
  }
  const copies = [...rawWithoutAnchors, ...anchors].sort((a, b) => a.startFrame - b.startFrame);
  for (const hole of complement(copies, frames)) add(hole.startFrame, hole.endFrameExclusive, 'unmapped');
  for (const unmatched of map.newUnmatched) {
    if (!finite(unmatched.start) || !finite(unmatched.end) || unmatched.start < 0 || unmatched.end > map.newDuration || unmatched.end <= unmatched.start) {
      throw new Error('新版未对应区间无效。');
    }
    add(frameAtOrAfter(unmatched.start, rate), frameAtOrAfter(unmatched.end, rate), unmatched.kind === 'added' ? 'added' : 'uncertain');
  }
  const margin = Math.round(Math.min(0.25, Math.max(0.08, beat / 4)) * rate);
  for (let index = 1; index < copies.length; index++) {
    const left = copies[index - 1], right = copies[index], gap = right.startFrame - left.endFrameExclusive;
    if (left.sourceEndFrameExclusive + gap !== right.sourceStartFrame) add(left.endFrameExclusive - margin, right.startFrame + margin, 'source-jump');
  }
  if (!protectedHead && !copies.some(span => span.startFrame === 0 && span.sourceStartFrame === 0)) add(0, Math.round(beat * 2 * rate), 'opening');
  if (!protectedTail && !copies.some(span => span.endFrameExclusive === frames && span.sourceEndFrameExclusive === source.length)) add(frames - Math.round(beat * 4 * rate), frames, 'ending');
  // Expand inside known context before removing musical anchors. These copied handles support a
  // crossfade inside the mask; no modification can spill into an unchanged neighboring sample.
  const expanded = pending.flatMap(range => subtract({ startFrame: Math.max(0, range.startFrame - margin),
    endFrameExclusive: Math.min(frames, range.endFrameExclusive + margin) }, anchors).map(piece => ({ ...piece, reasons: range.reasons })));
  const repairRanges = mergeRanges(expanded, rate);
  const copySpans = copies.flatMap(span => subtract(span, repairRanges).map(range => portion(span, range, rate)));
  const draft = createBuffer(source, frames), draftChannels = Array.from({ length: channels.length }, (_, channel) => draft.getChannelData(channel));
  const copy = (start: number, end: number, target: number) => {
    for (let channel = 0; channel < channels.length; channel++) draftChannels[channel].set(channels[channel].subarray(start, end), target);
  };
  for (const span of copies) copy(span.sourceStartFrame, span.sourceEndFrameExclusive, span.startFrame);
  const referenceSpans: AudioReferenceSpan[] = [];
  const reference = (range: FrameRange, sourceStartFrame: number, kind: AudioReferenceSpan['kind']) => {
    const sourceEndFrameExclusive = sourceStartFrame + length(range);
    copy(sourceStartFrame, sourceEndFrameExclusive, range.startFrame);
    referenceSpans.push(timed({ ...range, sourceStartFrame, sourceEndFrameExclusive, kind, referenceOnly: true as const }, rate));
  };
  for (const hole of complement(copies, frames)) {
    const count = Math.min(length(hole), source.length), target = hole.startFrame + Math.floor((length(hole) - count) / 2);
    const sourceCenter = (hole.startFrame + hole.endFrameExclusive) / (2 * frames) * source.length;
    const sourceStart = clamp(Math.round(sourceCenter - count / 2), 0, source.length - count);
    reference({ startFrame: target, endFrameExclusive: target + count }, sourceStart, 'structural-reference');
  }
  for (const span of copies) for (const repair of repairRanges) {
    const overlap = intersect(span, repair);
    if (overlap) referenceSpans.push(timed({ ...overlap,
      sourceStartFrame: span.sourceStartFrame + overlap.startFrame - span.startFrame,
      sourceEndFrameExclusive: span.sourceStartFrame + overlap.endFrameExclusive - span.startFrame,
      kind: 'matched-context' as const, referenceOnly: true as const }, rate));
  }
  const handleFrames = Math.round(0.08 * rate);
  for (const repair of repairRanges) {
    const left = copySpans.find(span => span.endFrameExclusive === repair.startFrame);
    const right = copySpans.find(span => span.startFrame === repair.endFrameExclusive);
    if (left) {
      const count = Math.min(handleFrames, Math.floor(length(repair) / 4), source.length - left.sourceEndFrameExclusive);
      if (count > 0) reference({ startFrame: repair.startFrame, endFrameExclusive: repair.startFrame + count }, left.sourceEndFrameExclusive, 'boundary-context');
    }
    if (right) {
      const count = Math.min(handleFrames, Math.floor(length(repair) / 4), right.sourceStartFrame);
      if (count > 0) reference({ startFrame: repair.endFrameExclusive - count, endFrameExclusive: repair.endFrameExclusive }, right.sourceStartFrame - count, 'boundary-context');
    }
  }
  const silentInputFrames = complement([...copies, ...referenceSpans].sort((a, b) => a.startFrame - b.startFrame), frames)
    .reduce((sum, range) => sum + length(range), 0);
  const preservedFrames = copySpans.reduce((sum, span) => sum + length(span), 0);
  const referenceOnlyFrames = frames - preservedFrames - silentInputFrames;
  const complete = repairRanges.length === 0;
  const report: AudioReconformReport = {
    version: 1, method: 'copy-and-mask', complete, draftOnly: !complete, sampleRate: rate, channels: channels.length,
    ...(uploaded ? { sourceKind: 'uploaded-bgm' as const } : {}),
    sourceFrames: source.length, targetFrames: frames, sourceDurationSeconds: source.length / rate,
    requestedNewDurationSeconds: map.newDuration, newDurationSeconds: frames / rate, bpm,
    samplingResolution: { ...map.resolution }, copySpans, referenceSpans, repairRanges, protectedHead, protectedTail,
    preservedFrames, referenceOnlyFrames, silentInputFrames,
    warnings, limitations: [
      uploaded ? '对应范围是音频能量与画面起伏的段落规划，并非同镜头识别；段落边界与跳源接缝交由模型修复。'
        : '视觉对应来自采样；仅复制可信区间的内部，采样边界与跳源接缝交由模型修复。',
      'referenceSpans 仅是待重绘的原录音参考，零填充仅是模型输入；有修复范围时 draft 不是完成配乐。',
      'BPM 仅决定局部上下文窗口；未验证乐句、和声、风格或无人声，完成后仍须试听衔接。',
    ],
  };
  return { draft, buffer: complete ? draft : null, repairRanges, report };
}

function validateFinalization(draft: AudioBuffer, input: AudioReconformReport): AudioReconformReport {
  const fail = (): never => { throw new Error('重排报告与草稿采样契约不一致，请重新分析新版剪辑。'); };
  const record = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
        Object.values(Object.getOwnPropertyDescriptors(value)).some(item => !('value' in item))) return fail();
    return value as Record<string, unknown>;
  };
  const report = record(input), rate = draft.sampleRate;
  const uploaded = report.sourceKind === 'uploaded-bgm';
  if (report.version !== 1 || report.method !== 'copy-and-mask' || report.sampleRate !== rate ||
      report.sourceKind !== undefined && !uploaded ||
      report.channels !== draft.numberOfChannels || report.targetFrames !== draft.length || !integer(report.sourceFrames) ||
      report.sourceFrames < 1 || !finite(report.sourceDurationSeconds) ||
      Math.abs(report.sourceDurationSeconds - report.sourceFrames / rate) > 1e-9 ||
      !finite(report.newDurationSeconds) || Math.abs(report.newDurationSeconds - draft.length / rate) > 1e-9 ||
      !finite(report.requestedNewDurationSeconds) || report.requestedNewDurationSeconds < 0.5 || report.requestedNewDurationSeconds > MAX_VIDEO_SECONDS ||
      Math.round(report.requestedNewDurationSeconds * rate) !== draft.length || !finite(report.bpm) || report.bpm < 30 || report.bpm > 240 ||
      !Array.isArray(report.copySpans) || !Array.isArray(report.repairRanges) || !Array.isArray(report.referenceSpans) ||
      report.repairRanges.length > 4_096 || report.copySpans.length > 8_192 || report.referenceSpans.length > 32_768) return fail();
  const sourceFrames = report.sourceFrames;
  const rangeFrom = (value: unknown): AudioFrameRange => {
    const range = record(value);
    if (!integer(range.startFrame) || !integer(range.endFrameExclusive) || range.startFrame < 0 ||
        range.endFrameExclusive <= range.startFrame || range.endFrameExclusive > draft.length ||
        !finite(range.startSeconds) || !finite(range.endSeconds) || Math.abs(range.startSeconds - range.startFrame / rate) > 1e-9 ||
        Math.abs(range.endSeconds - range.endFrameExclusive / rate) > 1e-9) return fail();
    return timed({ startFrame: range.startFrame, endFrameExclusive: range.endFrameExclusive }, rate);
  };
  const sourceRangeFrom = (value: unknown) => {
    const range = rangeFrom(value), original = record(value);
    if (!integer(original.sourceStartFrame) || !integer(original.sourceEndFrameExclusive) || original.sourceStartFrame < 0 ||
        original.sourceEndFrameExclusive > sourceFrames || original.sourceEndFrameExclusive - original.sourceStartFrame !== length(range)) return fail();
    return { ...range, sourceStartFrame: original.sourceStartFrame, sourceEndFrameExclusive: original.sourceEndFrameExclusive };
  };
  const copyFrom = (value: unknown): AudioCopySpan => {
    const range = sourceRangeFrom(value), original = record(value);
    if (!['matched', 'opening-anchor', 'ending-anchor'].includes(String(original.kind))) return fail();
    return { ...range, kind: original.kind as AudioCopySpan['kind'] };
  };
  const copySpans = Array.from(report.copySpans, copyFrom);
  const reasonNames: AudioRepairReason[] = ['added', 'uncertain', 'unmapped', 'duration-mismatch', 'source-jump', 'opening', 'ending'];
  const repairRanges = Array.from(report.repairRanges, value => {
    const range = rangeFrom(value), original = record(value);
    if (original.mustGenerate !== true || !Array.isArray(original.reasons) || original.reasons.length < 1 || original.reasons.length > reasonNames.length ||
        original.reasons.some(reason => !reasonNames.includes(reason as AudioRepairReason))) return fail();
    return { ...range, reasons: [...new Set(original.reasons)] as AudioRepairReason[], mustGenerate: true as const };
  });
  for (const entries of [copySpans, repairRanges]) for (let index = 1; index < entries.length; index++) {
    if (entries[index].startFrame < entries[index - 1].endFrameExclusive) return fail();
  }
  const referenceSpans = Array.from(report.referenceSpans, value => {
    const range = sourceRangeFrom(value), original = record(value);
    if (original.referenceOnly !== true || !['structural-reference', 'matched-context', 'boundary-context'].includes(String(original.kind)) ||
        !repairRanges.some(repair => repair.startFrame <= range.startFrame && repair.endFrameExclusive >= range.endFrameExclusive)) return fail();
    return { ...range, kind: original.kind as AudioReferenceSpan['kind'], referenceOnly: true as const };
  });
  const ranges = [...copySpans, ...repairRanges].sort((a, b) => a.startFrame - b.startFrame);
  let cursor = 0;
  for (const range of ranges) {
    if (!integer(range.startFrame) || !integer(range.endFrameExclusive) || range.startFrame !== cursor ||
        range.endFrameExclusive <= range.startFrame || range.endFrameExclusive > draft.length) throw new Error('重排采样范围存在空洞、重叠或越界。');
    cursor = range.endFrameExclusive;
  }
  if (cursor !== draft.length) throw new Error('重排报告未覆盖完整音轨。');
  const protectedFrom = (value: unknown, kind: 'opening-anchor' | 'ending-anchor'): AudioCopySpan | null => {
    if (value === null) return null;
    const range = copyFrom(value);
    if (range.kind !== kind || !copySpans.some(span => JSON.stringify(span) === JSON.stringify(range)) ||
        (kind === 'opening-anchor' ? range.startFrame !== 0 || range.sourceStartFrame !== 0
          : range.endFrameExclusive !== draft.length || range.sourceEndFrameExclusive !== sourceFrames) ||
        repairRanges.some(repair => intersect(repair, range))) return fail();
    return range;
  };
  const protectedHead = protectedFrom(report.protectedHead, 'opening-anchor');
  const protectedTail = protectedFrom(report.protectedTail, 'ending-anchor');
  const preservedFrames = copySpans.reduce((sum, span) => sum + length(span), 0);
  const referencedUnion = mergeRanges(referenceSpans.map(span => ({ ...span, reasons: ['unmapped'] })), rate);
  const referenceOnlyFrames = referencedUnion.reduce((sum, span) => sum + length(span), 0);
  const silentInputFrames = draft.length - preservedFrames - referenceOnlyFrames;
  const complete = repairRanges.length === 0;
  if (report.complete !== complete || report.draftOnly !== !complete || report.preservedFrames !== preservedFrames ||
      report.referenceOnlyFrames !== referenceOnlyFrames || report.silentInputFrames !== silentInputFrames) return fail();
  const resolution = record(report.samplingResolution);
  if (!finite(resolution.oldSeconds) || !finite(resolution.newSeconds) || resolution.oldSeconds < 0 || resolution.oldSeconds > MAX_VIDEO_SECONDS ||
      resolution.newSeconds < 0 || resolution.newSeconds > MAX_VIDEO_SECONDS) return fail();
  const messages = (value: unknown, maxCount: number): string[] => {
    if (!Array.isArray(value) || value.length > maxCount || value.some(item => typeof item !== 'string' || item.length > 4_000 || /[\u0000-\u0008]/.test(item))) return fail();
    return [...value] as string[];
  };
  return {
    version: 1, method: 'copy-and-mask', complete, draftOnly: !complete, sampleRate: rate, channels: draft.numberOfChannels,
    ...(uploaded ? { sourceKind: 'uploaded-bgm' as const } : {}),
    sourceFrames, targetFrames: draft.length, sourceDurationSeconds: report.sourceDurationSeconds,
    requestedNewDurationSeconds: report.requestedNewDurationSeconds, newDurationSeconds: draft.length / rate, bpm: report.bpm,
    samplingResolution: { oldSeconds: resolution.oldSeconds, newSeconds: resolution.newSeconds },
    copySpans, referenceSpans, repairRanges, protectedHead, protectedTail, preservedFrames, referenceOnlyFrames, silentInputFrames,
    warnings: messages(report.warnings, 128), limitations: messages(report.limitations, 32),
  };
}

/** Adopt only explicitly masked samples from a complete model rendition; all other PCM is copied. */
export function finalizeReconform(draft: AudioBuffer, candidate: AudioBuffer, report: AudioReconformReport): {
  buffer: AudioBuffer; report: AudioReconformFinalReport;
} {
  const before = audioChannels(draft), generated = audioChannels(candidate, draft.duration + 2);
  report = validateFinalization(draft, report);
  const targetDuration = draft.length / draft.sampleRate, candidateDuration = candidate.length / candidate.sampleRate;
  if (candidateDuration < targetDuration - 1 / candidate.sampleRate - 1e-9 || candidateDuration > targetDuration + 0.05 + 1e-9) {
    throw new Error('模型候选未完整覆盖新版时长或超出末格容差，不能采用截尾音轨。');
  }
  let candidateChannelMapping: AudioReconformFinalReport['candidateChannelMapping'];
  if (candidate.numberOfChannels === draft.numberOfChannels) candidateChannelMapping = 'identity';
  else if (candidate.numberOfChannels === 1) candidateChannelMapping = 'mono-expanded';
  else if (draft.numberOfChannels === 1) candidateChannelMapping = 'mixed-to-mono';
  else throw new Error('模型候选声道布局与原曲不一致。');
  const candidateSample = (channel: number, targetFrame: number): number => {
    const at = targetFrame * candidate.sampleRate / draft.sampleRate;
    const first = Math.min(candidate.length - 1, Math.floor(at)), last = Math.min(candidate.length - 1, first + 1);
    const fraction = at - first;
    const sample = (values: Float32Array) => values[first] + (values[last] - values[first]) * fraction;
    if (candidateChannelMapping === 'mixed-to-mono') return generated.reduce((sum, values) => sum + sample(values), 0) / generated.length;
    return sample(generated[candidateChannelMapping === 'mono-expanded' ? 0 : channel]);
  };
  for (const range of report.repairRanges) {
    let power = 0, peak = 0, zeroRun = 0, longestZeroRun = 0;
    for (let frame = range.startFrame; frame < range.endFrameExclusive; frame++) {
      let framePeak = 0;
      for (let channel = 0; channel < before.length; channel++) {
        const value = candidateSample(channel, frame); power += value * value; peak = Math.max(peak, Math.abs(value));
        framePeak = Math.max(framePeak, Math.abs(value));
      }
      zeroRun = framePeak < 1e-8 ? zeroRun + 1 : 0; longestZeroRun = Math.max(longestZeroRun, zeroRun);
    }
    if (Math.sqrt(power / (length(range) * before.length)) < 0.0001 || peak < 0.001 ||
        longestZeroRun >= Math.max(2, Math.round(Math.min(0.5, length(range) / draft.sampleRate * 0.75) * draft.sampleRate))) {
      throw new Error('模型未给每个修复窗口提供有效音乐，不能用静音或截尾补齐。');
    }
  }
  const output = createBuffer(draft, draft.length), crossfadeFrames: number[] = [];
  for (let channel = 0; channel < before.length; channel++) output.getChannelData(channel).set(before[channel]);
  for (const range of report.repairRanges) {
    const fade = Math.min(Math.round(0.04 * draft.sampleRate), Math.floor(length(range) / 4));
    crossfadeFrames.push(fade);
    for (let channel = 0; channel < before.length; channel++) {
      const samples = output.getChannelData(channel);
      for (let frame = range.startFrame; frame < range.endFrameExclusive; frame++) {
        let mix = 1;
        const distance = Math.min(range.startFrame > 0 ? frame - range.startFrame : Infinity,
          range.endFrameExclusive < draft.length ? range.endFrameExclusive - frame - 1 : Infinity);
        if (fade > 0 && distance < fade) mix = fade === 1 ? 0 : 0.5 - 0.5 * Math.cos(Math.PI * distance / (fade - 1));
        const value = candidateSample(channel, frame);
        samples[frame] = mix === 0 ? before[channel][frame] : mix === 1 ? value : before[channel][frame] + (value - before[channel][frame]) * mix;
      }
    }
  }
  return { buffer: output, report: { ...report, complete: true, draftOnly: false, outsideRepairPreserved: true,
    requiresAudition: true, candidateDurationSeconds: candidateDuration, candidateSampleRate: candidate.sampleRate,
    candidateChannelMapping, crossfadeFrames,
    limitations: [...report.limitations, '只在修复窗口内采用候选并衔接；窗口外原录音保持逐采样一致。未自动验证旋律、和声、风格或纯音乐属性。'],
  } };
}
