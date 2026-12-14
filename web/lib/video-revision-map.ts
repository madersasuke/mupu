import type { VideoInfo } from './video-analysis';

/** Small, JSON-safe descriptors; never contains the sampled image or an embedding. */
export type RevisionFrameFeature = {
  version: 1;
  luma: number[];
  color: number[];
  brightness: number;
  contrast: number;
  detail: number;
  informative: boolean;
  reason?: 'dark' | 'flat';
};
export type RevisionFeatureFrame = { time: number; feature: RevisionFrameFeature | null };
export type RevisionFeatureVideo = {
  duration: number;
  cutPoints: number[];
  frames: RevisionFeatureFrame[];
};
export type RevisionMatch = {
  oldStart: number; oldEnd: number; newStart: number; newEnd: number;
  confidence: number;
  kind: 'retained' | 'moved';
  evidence: { oldTime: number; newTime: number; similarity: number }[];
  /** Sampling uncertainty, not an exact edit boundary or a pixel identity guarantee. */
  boundaryUncertaintySeconds: number;
};
export type RevisionUnmatched = {
  start: number; end: number;
  kind: 'removed' | 'added' | 'uncertain';
  reason: 'no-visual-match' | 'low-information' | 'ambiguous' | 'weak-match' | 'decode-failed' | 'unsampled' | 'comparison-incomplete';
};
export type VideoRevisionMap = {
  version: 1; oldDuration: number; newDuration: number;
  /** Explicit audio arrangement plan; these are not same-shot visual matches. */
  sourceKind?: 'uploaded-bgm';
  matches: RevisionMatch[];
  oldUnmatched: RevisionUnmatched[];
  newUnmatched: RevisionUnmatched[];
  samplingLimited: true;
  resolution: { oldSeconds: number; newSeconds: number };
  warnings: string[];
};

const W = 12, H = 8;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const mean = (values: number[]) => values.reduce((sum, n) => sum + n, 0) / Math.max(1, values.length);
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** Area-pool pixels so JPEG noise and decoder scaling do not become visual identity. */
export function extractRevisionFrameFeature(pixels: { width: number; height: number; data: ArrayLike<number> }): RevisionFrameFeature {
  const { width, height, data } = pixels;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || data.length !== width * height * 4) {
    throw new Error('视频版本特征的像素尺寸无效。');
  }
  const luma = Array(W * H).fill(0) as number[], count = luma.slice();
  const color = Array(4 * 3 * 3).fill(0) as number[], colorCount = Array(12).fill(0) as number[];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const pixel = (y * width + x) * 4;
    const alpha = data[pixel + 3] / 255;
    const r = data[pixel] * alpha, g = data[pixel + 1] * alpha, b = data[pixel + 2] * alpha;
    const cell = Math.min(H - 1, Math.floor(y * H / height)) * W + Math.min(W - 1, Math.floor(x * W / width));
    luma[cell] += .2126 * r + .7152 * g + .0722 * b; count[cell]++;
    const tile = Math.min(2, Math.floor(y * 3 / height)) * 4 + Math.min(3, Math.floor(x * 4 / width));
    color[tile * 3] += r; color[tile * 3 + 1] += g; color[tile * 3 + 2] += b; colorCount[tile]++;
  }
  const nearest = (x: number, y: number, channel: number) => {
    const i = (Math.min(height - 1, Math.floor(y * height)) * width + Math.min(width - 1, Math.floor(x * width))) * 4;
    return data[i + channel] * data[i + 3] / 255;
  };
  for (let i = 0; i < luma.length; i++) {
    const x = (i % W + .5) / W, y = (Math.floor(i / W) + .5) / H;
    luma[i] = Math.round(count[i] ? luma[i] / count[i] : .2126 * nearest(x, y, 0) + .7152 * nearest(x, y, 1) + .0722 * nearest(x, y, 2));
  }
  for (let i = 0; i < color.length; i++) {
    const tile = Math.floor(i / 3);
    color[i] = Math.round(colorCount[tile] ? color[i] / colorCount[tile] : nearest((tile % 4 + .5) / 4, (Math.floor(tile / 4) + .5) / 3, i % 3));
  }
  const brightness = mean(luma) / 255;
  const contrast = Math.sqrt(mean(luma.map(n => (n / 255 - brightness) ** 2)));
  const detail = mean(gradients(luma).map(Math.abs)) / 255;
  const reason = brightness < .035 ? 'dark' : contrast < .025 || detail < .012 ? 'flat' : undefined;
  return { version: 1, luma, color, brightness: round(brightness), contrast: round(contrast), detail: round(detail), informative: !reason, ...(reason ? { reason } : {}) };
}

function gradients(luma: number[]) {
  const output: number[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (x + 1 < W) output.push(luma[i + 1] - luma[i]);
    if (y + 1 < H) output.push(luma[i + W] - luma[i]);
  }
  return output;
}
function validFeature(value: RevisionFrameFeature | null): value is RevisionFrameFeature {
  return !!value && value.version === 1 && Array.isArray(value.luma) && value.luma.length === W * H &&
    Array.isArray(value.color) && value.color.length === 36 && [...value.luma, ...value.color].every(n => Number.isFinite(n) && n >= 0 && n <= 255) &&
    [value.brightness, value.contrast, value.detail].every(Number.isFinite);
}
function informative(feature: RevisionFrameFeature | null): feature is RevisionFrameFeature {
  return validFeature(feature) && feature.informative && feature.brightness >= .035 && feature.contrast >= .025 && feature.detail >= .012;
}
function correlation(a: number[], b: number[], centered: boolean) {
  const am = centered ? mean(a) : 0, bm = centered ? mean(b) : 0;
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - am, y = b[i] - bm; dot += x * y; aa += x * x; bb += y * y; }
  return aa * bb > 1e-12 ? clamp(dot / Math.sqrt(aa * bb), 0, 1) : 0;
}
function similarity(a: RevisionFrameFeature | null, b: RevisionFrameFeature | null) {
  if (!informative(a) || !informative(b)) return 0;
  const structure = correlation(a.luma, b.luma, true);
  const edges = correlation(gradients(a.luma), gradients(b.luma), false);
  const colors = clamp(1 - mean(a.color.map((n, i) => Math.abs(n - b.color[i]))) / 100, 0, 1);
  // Color alone can never qualify a match; unrelated shots of the same art style stay separate.
  return .6 * structure + .25 * edges + .15 * colors;
}

type Cell = RevisionFeatureFrame & { start: number; end: number; index: number; uncertainty: number };
function prepare(video: RevisionFeatureVideo) {
  if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('视频版本时长无效。');
  const frames = video.frames.filter(f => Number.isFinite(f.time) && f.time >= 0 && f.time < video.duration)
    .map(f => ({ time: f.time, feature: validFeature(f.feature) ? f.feature : null })).sort((a, b) => a.time - b.time)
    .filter((f, i, all) => i === 0 || f.time - all[i - 1].time > 1e-6);
  const gaps = frames.slice(1).map((f, i) => f.time - frames[i].time).sort((a, b) => a - b);
  const step = gaps.length ? gaps[Math.floor(gaps.length / 2)] : video.duration;
  const cuts = [0, ...video.cutPoints.filter(n => Number.isFinite(n) && n > 0 && n < video.duration), video.duration].sort((a, b) => a - b);
  const cells: Cell[] = frames.map((frame, index) => {
    const left = frames[index - 1]?.time, right = frames[index + 1]?.time;
    const shotStart = [...cuts].reverse().find(c => c <= frame.time) ?? 0;
    const shotEnd = cuts.find(c => c > frame.time) ?? video.duration;
    const start = Math.max(shotStart, frame.time - step, left === undefined ? 0 : (left + frame.time) / 2);
    const end = Math.min(shotEnd, frame.time + step, right === undefined ? video.duration : (right + frame.time) / 2);
    return { ...frame, index, start, end, uncertainty: Math.max(frame.time - start, end - frame.time, step / 2) };
  });
  return { cells, cuts, step };
}
function bestTwo(values: number[]) {
  let index = -1, best = 0, second = 0;
  values.forEach((value, i) => { if (value > best) { second = best; best = value; index = i; } else if (value > second) second = value; });
  return { index, best, margin: best - second };
}

function bestLocalCandidate(values: number[], video: ReturnType<typeof prepare>) {
  const best = bestTwo(values), { cells, cuts, step } = video;
  if (best.index < 0) return { ...best, uncertainty: 0 };
  let left = best.index, right = best.index;
  const connected = (a: number, b: number) => cells[b].time - cells[a].time <= step * 1.5 &&
    !cuts.some(c => c > cells[a].time && c <= cells[b].time);
  // Nearby samples of one slowly changing shot are a single uncertain time range.
  // A separate repeated passage remains a competing candidate, even if visually close.
  while (left > 0 && values[left - 1] >= best.best - .025 && connected(left - 1, left)) left--;
  while (right + 1 < values.length && values[right + 1] >= best.best - .025 && connected(right, right + 1)) right++;
  const competitor = Math.max(0, ...values.filter((_, i) => i < left || i > right));
  return { ...best, margin: best.margin <= 1e-6 ? 0 : best.best - competitor,
    uncertainty: Math.max(cells[best.index].time - cells[left].start, cells[right].end - cells[best.index].time) };
}

/** Local, mutually distinctive anchors. Shot order may change; no global time warp is inferred. */
export function matchVideoRevision(oldVideo: RevisionFeatureVideo, newVideo: RevisionFeatureVideo): VideoRevisionMap {
  const old = prepare(oldVideo), next = prepare(newVideo);
  const scores = next.cells.map(n => old.cells.map(o => similarity(o.feature, n.feature)));
  const newBest = scores.map(row => bestLocalCandidate(row, old));
  const oldBest = old.cells.map((_, i) => bestLocalCandidate(scores.map(row => row[i]), next));
  const pairs: { old: Cell; next: Cell; score: number; margin: number; uncertainty: number }[] = [];
  for (const n of next.cells) {
    const best = newBest[n.index], o = old.cells[best.index];
    if (!o || best.best < .9 || best.margin < .025 || oldBest[o.index].index !== n.index || oldBest[o.index].margin < .025) continue;
    pairs.push({ old: o, next: n, score: best.best, margin: Math.min(best.margin, oldBest[o.index].margin),
      uncertainty: Math.max(best.uncertainty, oldBest[o.index].uncertainty) });
  }
  const matches: RevisionMatch[] = [];
  let prior: typeof pairs[number] | undefined;
  for (const pair of pairs) {
    const { old: o, next: n, score } = pair;
    // An isolated anchor needs stronger evidence than a supported local sequence.
    const supported = pairs.some(p => p !== pair && Math.abs(p.old.index - o.index) === 1 && p.next.index - n.index === p.old.index - o.index);
    if (!supported && (score < .97 || pair.margin < .08)) { prior = undefined; continue; }
    const kind = Math.abs(o.time - n.time) <= Math.max(.12, Math.min(old.step, next.step) / 2) ? 'retained' : 'moved';
    const evidence = { oldTime: o.time, newTime: n.time, similarity: round(score) };
    const last = matches.at(-1);
    const deltaOld = prior ? o.time - prior.old.time : 0, deltaNew = prior ? n.time - prior.next.time : 0;
    const sameShot = prior && !old.cuts.some(c => c > prior!.old.time && c <= o.time) && !next.cuts.some(c => c > prior!.next.time && c <= n.time);
    if (last && prior && kind === last.kind && o.index === prior.old.index + 1 && n.index === prior.next.index + 1 &&
        Math.abs(last.oldEnd - o.start) < 1e-6 && Math.abs(last.newEnd - n.start) < 1e-6 && sameShot && deltaOld / deltaNew >= .7 && deltaOld / deltaNew <= 1.4) {
      last.oldEnd = o.end; last.newEnd = n.end; last.confidence = Math.min(last.confidence, round(score));
      last.boundaryUncertaintySeconds = Math.max(last.boundaryUncertaintySeconds, o.uncertainty, n.uncertainty, pair.uncertainty);
      last.evidence.push(evidence);
    } else {
      matches.push({ oldStart: o.start, oldEnd: o.end, newStart: n.start, newEnd: n.end, confidence: round(score), kind,
        evidence: [evidence], boundaryUncertaintySeconds: Math.max(o.uncertainty, n.uncertainty, pair.uncertainty) });
    }
    prior = pair;
  }
  const unmatched = (side: 'old' | 'new'): RevisionUnmatched[] => {
    const cells = side === 'old' ? old.cells : next.cells, bests = side === 'old' ? oldBest : newBest;
    const opposite = side === 'old' ? next : old;
    const oppositeComplete = opposite.cells.length > 0 && opposite.cells.every(c => informative(c.feature)) &&
      opposite.cells[0].start === 0 && opposite.cells.at(-1)!.end === (side === 'old' ? newVideo.duration : oldVideo.duration) &&
      opposite.cells.every((c, i) => i === 0 || Math.abs(c.start - opposite.cells[i - 1].end) < 1e-6);
    const duration = side === 'old' ? oldVideo.duration : newVideo.duration;
    const covered = matches.map(m => side === 'old' ? { start: m.oldStart, end: m.oldEnd } : { start: m.newStart, end: m.newEnd });
    const edges = [...new Set([0, duration, ...cells.flatMap(c => [c.start, c.end]), ...covered.flatMap(c => [c.start, c.end])])].sort((a, b) => a - b);
    const result: RevisionUnmatched[] = [];
    for (let i = 1; i < edges.length; i++) {
      const start = edges[i - 1], end = edges[i], center = (start + end) / 2;
      if (end - start < 1e-6 || covered.some(c => center >= c.start && center < c.end)) continue;
      const cell = cells.find(c => center >= c.start && center < c.end);
      let reason: RevisionUnmatched['reason'];
      if (!cell) reason = 'unsampled';
      else if (!cell.feature) reason = 'decode-failed';
      else if (!informative(cell.feature)) reason = 'low-information';
      else if (bests[cell.index].best < .74) reason = oppositeComplete ? 'no-visual-match' : 'comparison-incomplete';
      else if (bests[cell.index].best < .9) reason = 'weak-match';
      else reason = 'ambiguous';
      const kind = reason === 'no-visual-match' ? side === 'old' ? 'removed' : 'added' : 'uncertain';
      const last = result.at(-1);
      if (last && last.reason === reason && last.kind === kind && last.end === start) last.end = end;
      else result.push({ start, end, kind, reason });
    }
    return result;
  };
  const oldUnmatched = unmatched('old'), newUnmatched = unmatched('new');
  const warnings = ['对应范围来自采样画面，边界有采样误差；不能据此确认精确剪辑点或逐像素一致。'];
  if (Math.max(old.step, next.step) > 1.05) warnings.push('采样较稀疏，短镜头和片段内部改动可能未被观察到；未匹配或不确定范围需要重新配乐。');
  if ([...oldUnmatched, ...newUnmatched].some(r => r.kind === 'uncertain')) warnings.push('黑帧、低信息、重复画面或证据不足的范围未当作同镜头。');
  return { version: 1, oldDuration: oldVideo.duration, newDuration: newVideo.duration, matches, oldUnmatched, newUnmatched,
    samplingLimited: true, resolution: { oldSeconds: old.step, newSeconds: next.step }, warnings };
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('分析已取消', 'AbortError');
}
async function decodeFrame(dataUrl: string, info: VideoInfo, signal?: AbortSignal): Promise<RevisionFrameFeature> {
  throwIfAborted(signal);
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(dataUrl) || dataUrl.length > 500_000) throw new Error('缩略图无效。');
  if (typeof document === 'undefined') throw new Error('请在浏览器中解码视频缩略图。');
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const finish = (error?: Error) => { clearTimeout(timer); image.onload = null; image.onerror = null; signal?.removeEventListener('abort', abort); if (error) { image.src = ''; reject(error); } else resolve(); };
    const abort = () => finish(signal?.reason instanceof Error ? signal.reason : new DOMException('分析已取消', 'AbortError'));
    image.onload = () => finish(); image.onerror = () => finish(new Error('无法解码缩略图。'));
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => finish(new Error('缩略图解码超时。')), 5000);
    image.src = dataUrl;
  });
  throwIfAborted(signal);
  const canvas = document.createElement('canvas'); canvas.width = 96; canvas.height = 64;
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('无法读取缩略图像素。');
    // The legacy thumbnail canvas may letterbox portrait frames; remove only its known padding.
    const fit = Math.min(image.naturalWidth / info.width, image.naturalHeight / info.height);
    const w = info.width * fit, h = info.height * fit;
    context.drawImage(image, (image.naturalWidth - w) / 2, (image.naturalHeight - h) / 2, w, h, 0, 0, 96, 64);
    return extractRevisionFrameFeature(context.getImageData(0, 0, 96, 64));
  } finally { canvas.width = canvas.height = 1; image.src = ''; }
}

/** Uses dense stored features first; legacy thumbnails are decoded locally, never uploaded. */
export async function analyzeVideoRevision(oldVideo: VideoInfo, newVideo: VideoInfo,
  options: { signal?: AbortSignal; onProgress?: (progress: number) => void } = {}): Promise<VideoRevisionMap> {
  throwIfAborted(options.signal);
  let completed = 0;
  const count = (v: VideoInfo) => v.revisionFrames?.length ? v.revisionFrames.length : v.frames.length;
  const total = count(oldVideo) + count(newVideo);
  options.onProgress?.(0);
  const read = async (video: VideoInfo): Promise<RevisionFeatureVideo> => {
    const frames: RevisionFeatureFrame[] = [];
    if (video.revisionFrames?.length) {
      for (const frame of video.revisionFrames) { throwIfAborted(options.signal); frames.push({ ...frame }); completed++; options.onProgress?.(completed / Math.max(1, total)); }
    } else {
      for (const frame of video.frames) {
        throwIfAborted(options.signal);
        let feature: RevisionFrameFeature | null = null;
        try { feature = await decodeFrame(frame.dataUrl, video, options.signal); } catch { throwIfAborted(options.signal); }
        frames.push({ time: frame.time, feature }); completed++; options.onProgress?.(completed / Math.max(1, total));
      }
    }
    return { duration: video.duration, cutPoints: video.cutPoints, frames };
  };
  const old = await read(oldVideo), next = await read(newVideo);
  throwIfAborted(options.signal);
  const result = matchVideoRevision(old, next);
  if (!oldVideo.revisionFrames?.length || !newVideo.revisionFrames?.length) result.warnings.push('至少一版仅有旧版关键帧，局部对应精度受关键帧间隔限制；重新分析视频可取得更密集特征。');
  result.warnings = [...new Set([...result.warnings, ...(oldVideo.samplingWarnings ?? []), ...(newVideo.samplingWarnings ?? [])])];
  options.onProgress?.(1);
  return result;
}
