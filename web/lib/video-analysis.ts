/** Browser-only video sampling. Frame difference is a visual rhythm signal, not semantic analysis. */
import { extractRevisionFrameFeature, type RevisionFeatureFrame } from './video-revision-map.ts';
import { MAX_VIDEO_SECONDS, MAX_VIDEO_BYTES } from './media-limits.ts';

export type VideoFrame = {
  time: number;
  dataUrl: string;
  /** Mean absolute luminance difference from the preceding sample, in [0, 1]. */
  motion: number;
  /** Mean frame luminance, in [0, 1]. */
  brightness: number;
  /** Mean HSV saturation of sampled pixels, in [0, 1]. Older analyses may omit it. */
  saturation?: number;
  /** Mean red-minus-blue color balance of sampled pixels, in [-1, 1]. */
  warmth?: number;
};

export type VideoInfo = {
  duration: number;
  width: number;
  height: number;
  frames: VideoFrame[];
  /** Compact descriptors at the original 0.5–1 s sampling cadence; no additional images. */
  revisionFrames?: RevisionFeatureFrame[];
  /** Older browsers cannot verify the presented frame's media timestamp. */
  samplingWarnings?: string[];
  /** Approximate candidate transitions, at the sampling resolution. These may include flashes. */
  cutPoints: number[];
};

export type RhythmCue = {
  id: string;
  start: number;
  end: number;
  label: string;
  emotion: string;
  /** Suggested musical intensity, in [0, 100]. */
  energy: number;
  description: string;
};

export type RhythmAnalysis = {
  cues: RhythmCue[];
  bpm: number;
  hitPoints: number[];
  summary: string;
};

export const VIDEO_LIMITS = { maxBytes: MAX_VIDEO_BYTES, maxDuration: MAX_VIDEO_SECONDS } as const;

type Sample = Omit<VideoFrame, "dataUrl">;
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const round = (n: number, digits = 2) => Number(n.toFixed(digits));
const average = (numbers: number[]) => numbers.reduce((sum, n) => sum + n, 0) / Math.max(1, numbers.length);
const quantile = (numbers: number[], fraction: number) => {
  if (!numbers.length) return 0;
  const sorted = [...numbers].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * clamp(fraction, 0, 1))];
};

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new DOMException("分析已取消", "AbortError");
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw abortError(signal);
}

function mediaError(video: HTMLVideoElement): Error {
  if (video.error?.code === 3 || video.error?.code === 4) {
    return new Error("浏览器无法解码这个视频。请导出为 H.264 编码的 MP4 后重试（部分 HEVC / H.265 或专业剪辑编码不受当前浏览器支持）。");
  }
  return new Error("视频读取失败。请确认文件完整，并尝试重新导出 MP4。");
}

/** Attach every listener before triggering media work; also handles already-satisfied states. */
function waitForVideo(
  video: HTMLVideoElement,
  events: string[],
  isReady: () => boolean,
  signal: AbortSignal,
  timeoutMs: number,
  timeoutMessage: string,
  trigger?: () => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      for (const event of events) video.removeEventListener(event, check);
      video.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      if (video.error) finish(mediaError(video));
      else if (isReady()) finish();
    };
    const onError = () => finish(mediaError(video));
    const onAbort = () => finish(abortError(signal));
    if (signal.aborted) {
      finish(abortError(signal));
      return;
    }
    for (const event of events) video.addEventListener(event, check);
    video.addEventListener("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish(new Error(timeoutMessage)), timeoutMs);
    try {
      trigger?.();
      check();
    } catch (error) {
      finish(error instanceof Error ? error : new Error("读取视频时发生错误"));
    }
  });
}

/** Observe decoded presentation before any seek; currentTime alone is not the drawable frame. */
function presentedFrames(video: HTMLVideoElement, signal: AbortSignal) {
  const supported = typeof video.requestVideoFrameCallback === 'function';
  let callback: number | undefined, latest: number | undefined, serial = 0, closed = false;
  const listeners = new Set<() => void>();
  const observe = () => {
    callback = video.requestVideoFrameCallback((_now, metadata) => {
      callback = undefined;
      if (closed) return;
      if (Number.isFinite(metadata.mediaTime)) { latest = metadata.mediaTime; serial++; }
      for (const listener of [...listeners]) listener();
      if (!closed) observe();
    });
  };
  if (supported) observe();
  const close = () => {
    closed = true;
    if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    callback = undefined;
    for (const listener of [...listeners]) listener();
    listeners.clear();
  };
  return {
    supported, close,
    async seek(target: number): Promise<number> {
      throwIfAborted(signal);
      const changed = Math.abs(video.currentTime - target) > .001, before = serial;
      let seeked = !changed;
      const didSeek = () => { seeked = true; };
      video.addEventListener('seeked', didSeek);
      let stopWaiting: (() => void) | undefined;
      const presentation = supported ? new Promise<number>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const cleanup = () => { if (timer !== undefined) clearTimeout(timer); listeners.delete(check); signal.removeEventListener('abort', onAbort); };
        const finish = (error?: Error) => { cleanup(); error ? reject(error) : resolve(latest!); };
        const onAbort = () => finish(abortError(signal));
        const check = () => {
          if (signal.aborted) finish(abortError(signal));
          else if (closed) finish(new Error('视频帧读取已结束。'));
          // 24/25/30 fps frame times need not equal the requested fractional time.
          // A stale prior 0.5-second sample must never qualify for this target.
          else if (latest !== undefined && (!changed || serial > before) && Math.abs(latest - target) < .08) finish();
        };
        stopWaiting = cleanup; listeners.add(check); signal.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => finish(new Error('目标视频帧尚未解码呈现，请重新导出为标准 H.264 MP4 后重试。')), 8000);
        check();
      }) : undefined;
      try {
        const seek = waitForVideo(video, ['seeked', 'loadeddata', 'canplay'],
          () => seeked && !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - target) < .08,
          signal, 8000, '读取某个视频帧超时。请尝试缩短片段或重新编码为 H.264 MP4。',
          () => { if (changed) video.currentTime = target; });
        if (presentation) {
          const [, actualTime] = await Promise.all([seek, presentation]);
          throwIfAborted(signal); return actualTime;
        }
        await seek;
        // Compatibility path: wait for seeked itself, then two compositor turns.
        // It cannot prove mediaTime; that limitation is returned to the matcher.
        await new Promise<void>((resolve, reject) => {
          let first = 0, second = 0;
          const cleanup = () => { clearTimeout(timer); cancelAnimationFrame(first); cancelAnimationFrame(second); signal.removeEventListener('abort', onAbort); };
          const onAbort = () => { cleanup(); reject(abortError(signal)); };
          const timer = setTimeout(() => { cleanup(); reject(new Error('等待视频画面呈现超时。')); }, 8000);
          signal.addEventListener('abort', onAbort, { once: true });
          first = requestAnimationFrame(() => { second = requestAnimationFrame(() => { cleanup(); resolve(); }); });
          if (signal.aborted) onAbort();
        });
        throwIfAborted(signal); return target;
      } finally { stopWaiting?.(); video.removeEventListener('seeked', didSeek); }
    },
  };
}

function detectCuts(samples: Sample[], duration: number): number[] {
  const differences = samples.slice(1).map((sample) => sample.motion);
  const median = quantile(differences, 0.5);
  const mad = quantile(differences.map((value) => Math.abs(value - median)), 0.5);
  // A minimum absolute difference avoids labelling tiny changes in a static shot as cuts.
  const threshold = Math.max(0.065, median + 4 * mad, quantile(differences, 0.85) * 1.65);
  const candidates = samples
    .filter((sample) => sample.time > 0.4 && sample.time < duration - 0.4 && sample.motion > threshold)
    .sort((a, b) => b.motion - a.motion);
  const selected: Sample[] = [];
  for (const candidate of candidates) {
    if (selected.every((other) => Math.abs(candidate.time - other.time) >= 1.5)) selected.push(candidate);
    if (selected.length >= 24) break;
  }
  return selected.map((sample) => round(sample.time)).sort((a, b) => a - b);
}

/**
 * Analyze a local clip without uploading it. Samples every 0.5–1 s, then returns 24–32
 * compact JPEG keyframes (640 px wide; unusually tall frames are fitted without cropping).
 * Progress is 0–1. Object URLs, timers and listeners are released on every exit path.
 */
export async function analyzeVideo(
  file: File,
  onProgress?: (progress: number) => void,
  signal?: AbortSignal,
): Promise<VideoInfo> {
  if (typeof document === "undefined") throw new Error("请在浏览器中分析视频");
  if (!file || file.size === 0) throw new Error("这个文件是空的，请选择一个有效视频");
  if (file.size > VIDEO_LIMITS.maxBytes) throw new Error("视频超过本机读取支持的 512 MB，请压缩码率后导入，片长不变。");
  if (file.type && !file.type.startsWith("video/") && !/\.(mp4|m4v|mov|webm|ogv|avi|mkv)$/i.test(file.name)) {
    throw new Error("请选择视频文件，例如 MP4、MOV 或 WebM");
  }
  if (signal?.aborted) throw abortError(signal);

  const controller = new AbortController();
  const relayAbort = () => controller.abort(signal?.reason ?? new DOMException("分析已取消", "AbortError"));
  signal?.addEventListener("abort", relayAbort, { once: true });
  const deadline = setTimeout(() => controller.abort(new Error("视频分析超时。请截取较短片段，或转为 H.264 MP4 后重试。")), 120_000);
  const video = document.createElement("video");
  // Keep a rendering participant for frame callbacks even while sampling paused
  // media. One nearly transparent pixel does not expose the source as a player.
  video.setAttribute('aria-hidden', 'true');
  Object.assign(video.style, { position: 'fixed', width: '1px', height: '1px', left: '0', bottom: '0', opacity: '.001', pointerEvents: 'none' });
  document.body.appendChild(video);
  const presentation = presentedFrames(video, controller.signal);
  const sampleCanvas = document.createElement("canvas");
  const keyCanvas = document.createElement("canvas");
  let objectUrl: string | undefined;

  try {
    throwIfAborted(controller.signal);
    onProgress?.(0);
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    objectUrl = URL.createObjectURL(file);
    await waitForVideo(
      video, ["loadedmetadata", "durationchange"], () => video.readyState >= 1,
      controller.signal, 15_000, "无法读取视频信息。请尝试 H.264 编码的 MP4 文件。",
      () => { video.src = objectUrl!; video.load(); },
    );
    const { duration, videoWidth: width, videoHeight: height } = video;
    if (!Number.isFinite(duration) || duration <= 0 || width <= 0 || height <= 0) {
      throw new Error("无法读取有效的视频时长或尺寸。请重新导出为标准 MP4 后重试。");
    }
    if (duration > VIDEO_LIMITS.maxDuration) {
      throw new Error(`视频时长 ${Math.ceil(duration)} 秒，当前支持最长 ${VIDEO_LIMITS.maxDuration / 60} 分钟的完整视频。`);
    }
    await waitForVideo(
      video, ["loadeddata", "canplay", "seeked"], () => video.readyState >= 2,
      controller.signal, 12_000, "视频首帧读取超时。请检查编码，或重新导出 MP4。",
    );
    onProgress?.(0.05);

    const sampleScale = Math.min(160 / width, 100 / height, 1);
    sampleCanvas.width = Math.max(1, Math.round(width * sampleScale));
    sampleCanvas.height = Math.max(1, Math.round(height * sampleScale));
    const sampleContext = sampleCanvas.getContext("2d", { willReadFrequently: true });
    keyCanvas.width = 640;
    keyCanvas.height = Math.max(1, Math.min(960, Math.round(640 * height / width)));
    const keyContext = keyCanvas.getContext("2d");
    if (!sampleContext || !keyContext) throw new Error("当前浏览器不支持画面抽帧，请使用新版 Chrome、Edge 或 Safari");

    // Never seek to duration: many decoders expose no drawable frame at the exact end.
    const lastTime = Math.max(0, duration - Math.min(0.05, duration / 20));
    const seek = async (time: number) => {
      throwIfAborted(controller.signal);
      const target = clamp(time, 0, lastTime);
      return presentation.seek(target);
    };

    const interval = Math.max(.5, duration / 240);
    const sampleTimes: number[] = [];
    for (let time = 0; time < lastTime; time += interval) sampleTimes.push(time);
    if (!sampleTimes.length || lastTime - sampleTimes[sampleTimes.length - 1] > 0.01) sampleTimes.push(lastTime);
    const samples: Sample[] = [];
    const revisionFrames: RevisionFeatureFrame[] = [];
    let previous: Float32Array | undefined;

    for (let index = 0; index < sampleTimes.length; index++) {
      const actualTime = await seek(sampleTimes[index]);
      sampleContext.drawImage(video, 0, 0, sampleCanvas.width, sampleCanvas.height);
      const rgba = sampleContext.getImageData(0, 0, sampleCanvas.width, sampleCanvas.height).data;
      revisionFrames.push({ time: actualTime, feature: extractRevisionFrameFeature({ width: sampleCanvas.width, height: sampleCanvas.height, data: rgba }) });
      const luminance = new Float32Array(rgba.length / 4);
      let brightness = 0;
      let difference = 0;
      let saturation = 0;
      let warmth = 0;
      for (let pixel = 0; pixel < luminance.length; pixel++) {
        const offset = pixel * 4;
        const red = rgba[offset] / 255;
        const green = rgba[offset + 1] / 255;
        const blue = rgba[offset + 2] / 255;
        const value = red * 0.2126 + green * 0.7152 + blue * 0.0722;
        const high = Math.max(red, green, blue);
        const low = Math.min(red, green, blue);
        luminance[pixel] = value;
        brightness += value;
        saturation += high > 0.08 ? (high - low) / high : 0;
        warmth += red - blue;
        if (previous) difference += Math.abs(value - previous[pixel]);
      }
      samples.push({
        time: actualTime,
        brightness: brightness / luminance.length,
        motion: previous ? difference / luminance.length : 0,
        saturation: saturation / luminance.length,
        warmth: warmth / luminance.length,
      });
      previous = luminance;
      onProgress?.(0.05 + 0.65 * (index + 1) / sampleTimes.length);
    }

    const cutPoints = detectCuts(samples, duration);
    const keyTimes = Array.from({ length: 24 }, (_, index) => lastTime * index / 23);
    const strongestCuts = [...cutPoints].sort((a, b) => {
      const near = (time: number) => samples.reduce((best, sample) => Math.abs(sample.time - time) < Math.abs(best.time - time) ? sample : best).motion;
      return near(b) - near(a);
    });
    for (const time of strongestCuts) {
      if (keyTimes.every((other) => Math.abs(time - other) > 0.12)) keyTimes.push(Math.min(lastTime, time));
      if (keyTimes.length >= 32) break;
    }
    keyTimes.sort((a, b) => a - b);
    const frames: VideoFrame[] = [];
    const fit = Math.min(keyCanvas.width / width, keyCanvas.height / height);
    const drawWidth = width * fit;
    const drawHeight = height * fit;

    for (let index = 0; index < keyTimes.length; index++) {
      const time = keyTimes[index];
      const actualTime = await seek(time);
      keyContext.fillStyle = "#08090c";
      keyContext.fillRect(0, 0, keyCanvas.width, keyCanvas.height);
      keyContext.drawImage(video, (keyCanvas.width - drawWidth) / 2, (keyCanvas.height - drawHeight) / 2, drawWidth, drawHeight);
      let dataUrl = keyCanvas.toDataURL("image/jpeg", 0.58);
      // Keep a compact request payload even for highly textured / portrait footage.
      for (const quality of [0.38, 0.22, 0.12, 0.06]) {
        if (dataUrl.length <= 140_000) break;
        dataUrl = keyCanvas.toDataURL("image/jpeg", quality);
      }
      const closest = samples.reduce((best, sample) => Math.abs(sample.time - actualTime) < Math.abs(best.time - actualTime) ? sample : best);
      frames.push({ time: round(actualTime, 3), dataUrl, motion: closest.motion, brightness: closest.brightness, saturation: closest.saturation, warmth: closest.warmth });
      onProgress?.(0.7 + 0.3 * (index + 1) / keyTimes.length);
    }
    throwIfAborted(controller.signal);
    return { duration, width, height, frames, cutPoints, revisionFrames,
      ...(!presentation.supported ? { samplingWarnings: ['当前浏览器不支持解码帧时间核对；已等待跳转完成和画面呈现，镜头对应仍有帧时间误差。'] } : {}) };
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", relayAbort);
    presentation.close();
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    sampleCanvas.width = sampleCanvas.height = 1;
    keyCanvas.width = keyCanvas.height = 1;
  }
}

function musicProfile(style: string) {
  if (/electro|synth|电子/i.test(style)) return { bpm: 112, quiet: "稀疏电子脉冲", medium: "合成器与律动推进", strong: "加强低频与电子打击" };
  if (/piano|钢琴/i.test(style)) return { bpm: 76, quiet: "钢琴留白与长音", medium: "增加琶音与和声层次", strong: "加密钢琴节奏与低音" };
  if (/ambient|氛围|治愈/i.test(style)) return { bpm: 68, quiet: "环境铺底与空间留白", medium: "缓慢叠加音色层次", strong: "增强脉冲并扩大声场" };
  if (/epic|action|史诗|战斗/i.test(style)) return { bpm: 108, quiet: "低弦与稀疏鼓点铺陈", medium: "弦乐节奏逐渐推进", strong: "加强鼓组与管弦重音" };
  if (/suspense|悬疑|紧张/i.test(style)) return { bpm: 86, quiet: "低频持续音与留白", medium: "加入不规则脉冲", strong: "加密节奏并突出重音" };
  return { bpm: 94, quiet: "弦乐长音与空间铺陈", medium: "加入钢琴动机与轻打击", strong: "鼓组和弦乐共同推动" };
}

/** Deterministic arrangement suggestions derived only from measured visual change. */
export function makeRhythmCues(info: VideoInfo, style: string): RhythmAnalysis {
  if (!Number.isFinite(info.duration) || info.duration <= 0) throw new Error("视频时长无效，无法生成配乐段落");
  const duration = info.duration;
  const profile = musicProfile(style);
  const frames = info.frames
    .filter((frame) => Number.isFinite(frame.time) && Number.isFinite(frame.motion))
    .map((frame) => ({ ...frame, motion: clamp(frame.motion, 0, 1) }))
    .sort((a, b) => a.time - b.time);
  const cuts = [...new Set(info.cutPoints.filter((time) => Number.isFinite(time) && time > 0 && time < duration))].sort((a, b) => a - b);
  const count = clamp(Math.round(duration / 6), 3, 8);
  const unit = duration / count;
  const minimum = duration >= count * 3 ? 3 : unit;
  const boundaries = [0];
  const maxMotion = Math.max(0.025, ...frames.map((frame) => frame.motion));
  const steadyMotion = frames.filter((frame) => cuts.every((time) => Math.abs(time - frame.time) > 0.55)).map((frame) => frame.motion);
  const referenceMotion = Math.max(0.012, quantile(steadyMotion, 0.85));
  const peakThreshold = Math.max(0.04, quantile(frames.map((frame) => frame.motion), 0.8));
  const motionPeaks = frames.filter((frame, index) => frame.motion >= peakThreshold && frame.motion >= (frames[index - 1]?.motion ?? 0) && frame.motion >= (frames[index + 1]?.motion ?? 0));

  for (let index = 1; index < count; index++) {
    const ideal = index * unit;
    const low = boundaries[boundaries.length - 1] + minimum;
    const high = duration - (count - index) * minimum;
    const candidates = [
      ...cuts.map((time) => ({ time, bonus: 0.18 })),
      ...motionPeaks.map((frame) => ({ time: frame.time, bonus: 0.06 * frame.motion / maxMotion })),
    ].filter((point) => point.time >= low && point.time <= high && Math.abs(point.time - ideal) <= unit * 0.4);
    candidates.sort((a, b) => (Math.abs(a.time - ideal) / unit - a.bonus) - (Math.abs(b.time - ideal) / unit - b.bonus));
    boundaries.push(clamp(candidates[0]?.time ?? ideal, low, high));
  }
  boundaries.push(duration);

  const cues: RhythmCue[] = Array.from({ length: count }, (_, index) => {
    const start = boundaries[index];
    const end = boundaries[index + 1];
    const inside = frames.filter((frame) => frame.time >= start && (index === count - 1 ? frame.time <= end : frame.time < end));
    const motion = average(inside.map((frame) => frame.motion));
    // Winsorize the scoring signal so a single cut cannot overwhelm sustained motion.
    const sustained = average(inside.map((frame) => Math.min(frame.motion, referenceMotion * 1.3)));
    const energy = Math.round(clamp(18 + 56 * sustained / referenceMotion + 18 * clamp(motion / 0.12, 0, 1), 12, 98));
    const change = energy < 38 ? "较缓" : energy < 68 ? "中等" : "较强";
    const suggestion = energy < 38 ? profile.quiet : energy < 68 ? profile.medium : profile.strong;
    const transitions = cuts.filter((time) => time > start && time <= end).length;
    const label = index === 0 ? "开场铺陈" : index === count - 1 ? (energy > 66 ? "尾段强调" : "余韵收束") : energy > 66 ? "动势增强" : energy < 38 ? "留白过渡" : "节奏推进";
    const direction = energy < 38 ? "克制 / 空间感" : energy < 68 ? "流动 / 推进感" : "张力 / 冲击感";
    return {
      id: `C${String(index + 1).padStart(2, "0")}`,
      start: round(start, 3), end: round(end, 3), label,
      emotion: `${direction} · 待确认`, energy,
      description: `采样帧差均值 ${(motion * 100).toFixed(1)}%，画面变化${change}${transitions ? `，含 ${transitions} 个候选切点` : ""}；建议${suggestion}。这是配乐方向推测，请结合剧情试听确认。`,
    };
  });

  const hitPoints = [...cuts];
  for (const peak of [...motionPeaks].sort((a, b) => b.motion - a.motion)) {
    if (peak.time > 0.5 && peak.time < duration - 0.5 && hitPoints.every((time) => Math.abs(time - peak.time) > 1.5)) hitPoints.push(peak.time);
    if (hitPoints.length >= 16) break;
  }
  const overall = average(cues.map((cue) => cue.energy));
  const bpm = Math.round(clamp(profile.bpm + (overall - 45) * 0.22, 60, 148));
  return {
    cues, bpm,
    hitPoints: hitPoints.slice(0, 24).map((time) => round(time, 2)).sort((a, b) => a - b),
    summary: `本地节奏分析（不识别剧情或真实情绪）。根据 ${frames.length} 张关键帧的画面变化和 ${cuts.length} 个候选切点，将 ${round(duration, 1)} 秒视频组织为 ${count} 个连续配乐段落。${bpm} BPM 为编配建议，候选切点也可能来自闪光或快速运动，请试听并调整。`,
  };
}
