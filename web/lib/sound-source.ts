import { MAX_VIDEO_SECONDS, MAX_VIDEO_BYTES } from './media-limits.ts';
import { detectMotionHits, measureMotionFrame, motionLuminance } from './motion-features';

/** Motion sonification is a sound-source stage, before musical composition. */
export type SoundSourceMode = 'ambient' | 'granular' | 'mixed';

export interface MotionSample {
  time: number;
  /** Upper/lower regional frame-change energy and visual speed proxy, all 0–1. */
  upper: number;
  lower: number;
  speed: number;
  /** −1…1; positive is upward movement. Low-confidence movement yields zero. */
  vertical: number;
}

export interface MotionAnalysis {
  duration: number;
  width: number;
  height: number;
  /** Requested frame-sampling rate, not an estimate of the file's native FPS. */
  fps: number;
  /** Number of frames that were actually decoded and read from the canvas. */
  sampledFrames: number;
  samples: MotionSample[];
  hitPoints: number[];
}

export interface MotionSourceOptions { fps?: 12 | 24 }
export interface SoundSourceOptions {
  mode: SoundSourceMode;
  /** 0–100, default 70. */
  intensity?: number;
  seed?: number;
}

const SAMPLE_RATE = 44_100;
const MAX_DURATION = MAX_VIDEO_SECONDS;
const MAX_BYTES = MAX_VIDEO_BYTES;
const clamp = (n: number, low = 0, high = 1) => Math.min(high, Math.max(low, n));
const finite = (n: number | undefined, fallback: number) => n !== undefined && Number.isFinite(n) ? n : fallback;

function cancelled(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error ? signal.reason : new DOMException('操作已取消', 'AbortError');
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw cancelled(signal);
}

function reportProgress(callback?: (n: number) => void) {
  let previous = -1;
  return (n: number) => {
    const next = clamp(n, 0, 100);
    if (next !== 100 && next - previous < 0.25) return;
    previous = Math.max(previous, next);
    try { callback?.(previous); } catch { /* UI callbacks must not strand media resources. */ }
  };
}

const yieldToBrowser = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function videoFailure(video: HTMLVideoElement): Error {
  if (video.error?.code === 3 || video.error?.code === 4) {
    return new Error('当前浏览器无法解码这个视频，请转为 H.264 编码的 MP4 后再分析运动。');
  }
  return new Error('视频读取失败，请确认文件完整后重试。');
}

/** All listeners are installed before src/currentTime is changed. */
function waitForMedia(
  video: HTMLVideoElement,
  events: string[],
  ready: () => boolean,
  signal: AbortSignal,
  timeoutMs: number,
  timeoutMessage: string,
  trigger?: () => void,
  requireEvent = false,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let sawEvent = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timeout !== undefined) clearTimeout(timeout);
      events.forEach(event => video.removeEventListener(event, onEvent));
      video.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      if (video.error) finish(videoFailure(video));
      else if ((!requireEvent || sawEvent) && ready()) finish();
    };
    const onEvent = () => { sawEvent = true; check(); };
    const onError = () => finish(videoFailure(video));
    const onAbort = () => finish(cancelled(signal));
    if (signal.aborted) { finish(cancelled(signal)); return; }
    events.forEach(event => video.addEventListener(event, onEvent));
    video.addEventListener('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
    timeout = setTimeout(() => finish(new Error(timeoutMessage)), timeoutMs);
    try { trigger?.(); check(); }
    catch (error) { finish(error instanceof Error ? error : new Error('读取视频时发生错误。')); }
  });
}

/**
 * Read 12 (or 24) real frames/second from a local file, without uploading it.
 * This measures frame changes and conservative block displacement; it does not
 * identify actions, people, emotions, or the source video's native frame rate.
 * Progress is actual completed work, on a 0–100 scale.
 */
export async function analyzeMotionSource(
  file: File,
  onProgress?: (progress: number) => void,
  signal?: AbortSignal,
  options: MotionSourceOptions = {},
): Promise<MotionAnalysis> {
  checkAbort(signal);
  if (typeof document === 'undefined') throw new Error('请在浏览器中进行运动采样。');
  if (!file || file.size === 0) throw new Error('请先选择一个有效的视频文件。');
  if (file.size > MAX_BYTES) throw new Error('视频超过本机读取支持的 512 MB，请压缩码率并保留完整片长。');
  if (file.type && !file.type.startsWith('video/') && !/\.(mp4|m4v|mov|webm|ogv|avi|mkv)$/i.test(file.name)) {
    throw new Error('请选择 MP4、MOV 或 WebM 等视频文件。');
  }
  const fps = options.fps === 24 ? 24 : 12;
  const report = reportProgress(onProgress);
  const controller = new AbortController();
  const relayAbort = () => controller.abort(cancelled(signal));
  signal?.addEventListener('abort', relayAbort, { once: true });
  // Dense random-access decoding can take longer than the clip on some devices.
  const deadline = setTimeout(() => controller.abort(new Error('运动采样超时。请改用 12 FPS，缩短片段，或转为 H.264 MP4 后重试。')), fps === 24 ? 360_000 : 240_000);
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  let objectUrl: string | undefined;
  try {
    report(0);
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    objectUrl = URL.createObjectURL(file);
    await waitForMedia(video, ['loadedmetadata', 'durationchange'], () => video.readyState >= 1,
      controller.signal, 15_000, '读取视频信息超时，请尝试 H.264 MP4 文件。',
      () => { video.src = objectUrl!; video.load(); });
    const { duration, videoWidth: width, videoHeight: height } = video;
    if (!Number.isFinite(duration) || duration <= 0 || width <= 0 || height <= 0) {
      throw new Error('无法读取有效的视频时长或画面尺寸。');
    }
    if (duration > MAX_DURATION) throw new Error(`视频时长 ${Math.ceil(duration)} 秒，时长无效。`);
    report(1);
    await waitForMedia(video, ['loadeddata', 'canplay'], () => video.readyState >= 2,
      controller.signal, 12_000, '视频首帧读取超时，请重新导出为 H.264 MP4。');

    const scale = Math.min(128 / width, 80 / height, 1);
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('当前浏览器不支持画面采样，请使用新版 Chrome、Edge 或 Safari。');
    context.imageSmoothingEnabled = true;
    const totalFrames = Math.max(2, Math.ceil(duration * fps));
    const lastTime = Math.max(0, duration - Math.min(0.005, duration / 100));
    const samples: MotionSample[] = [];
    let previous: Float32Array | undefined;
    let previousTime = 0;
    for (let index = 0; index < totalFrames; index++) {
      checkAbort(controller.signal);
      const time = Math.min(lastTime, index / fps);
      if (Math.abs(video.currentTime - time) > 0.0001) {
        await waitForMedia(video, ['seeked'],
          () => !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - time) < 0.015,
          controller.signal, 8_000, '读取某一视频帧超时，请缩短片段或重新编码为 H.264 MP4。',
          () => { video.currentTime = time; }, true);
      }
      checkAbort(controller.signal);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const luminance = motionLuminance(context.getImageData(0, 0, canvas.width, canvas.height).data);
      const measured = previous
        ? measureMotionFrame(previous, luminance, canvas.width, canvas.height, 1 / Math.max(0.0001, time - previousTime))
        : { upper: 0, lower: 0, speed: 0, vertical: 0 };
      samples.push({ time, upper: measured.upper, lower: measured.lower, speed: measured.speed, vertical: measured.vertical });
      previous = luminance;
      previousTime = time;
      report(2 + 97 * (index + 1) / totalFrames);
      if ((index + 1) % 12 === 0) await yieldToBrowser();
    }
    checkAbort(controller.signal);
    const hitPoints = detectMotionHits(samples, duration);
    report(100);
    return { duration, width, height, fps, sampledFrames: samples.length, samples, hitPoints };
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', relayAbort);
    video.pause();
    video.removeAttribute('src');
    try { video.load(); } catch { /* A decoder failure must still release the object URL. */ }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    canvas.width = 1;
    canvas.height = 1;
  }
}

function seededRandom(seed: number): () => number {
  let state = seed | 0;
  if (!state) state = 0x6d2b79f5;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4_294_967_296;
  };
}

type NoiseBand = { low: number; high: number };
type Grain = {
  start: number; length: number; age: number;
  gain: number; left: number; right: number;
  lowAlpha: number; highAlpha: number; compensation: number;
  noise: number; low: number; high: number;
};

function normalizedSamples(analysis: MotionAnalysis): MotionSample[] {
  const sorted = analysis.samples
    .filter(sample => Number.isFinite(sample.time) && sample.time >= 0 && sample.time <= analysis.duration)
    .map(sample => ({
      time: sample.time,
      upper: clamp(finite(sample.upper, 0)), lower: clamp(finite(sample.lower, 0)),
      speed: clamp(finite(sample.speed, 0)), vertical: clamp(finite(sample.vertical, 0), -1, 1),
    })).sort((a, b) => a.time - b.time);
  const result: MotionSample[] = [];
  for (const sample of sorted) {
    if (result.length && sample.time === result[result.length - 1].time) result[result.length - 1] = sample;
    else result.push(sample);
  }
  return result;
}

function createAudioBuffer(length: number): AudioBuffer {
  if (typeof globalThis.AudioBuffer === 'function') {
    return new AudioBuffer({ length, numberOfChannels: 2, sampleRate: SAMPLE_RATE });
  }
  if (typeof globalThis.OfflineAudioContext === 'function') {
    return new OfflineAudioContext(2, length, SAMPLE_RATE).createBuffer(2, length, SAMPLE_RATE);
  }
  throw new Error('当前浏览器不支持本地音频处理，请使用新版 Chrome、Edge 或 Safari。');
}

/**
 * Produce real stereo PCM (44.1 kHz), using only filtered random noise and short
 * windowed noise grains. No oscillators, notes, instrument samples, model APIs,
 * recorded source audio, or musical scales are used.
 *
 * Each region is an independent noise layer. Upward movement brightens filters;
 * downward movement darkens them. Motion changes amplitude and grain density.
 * `mixed` is exactly 0.6 granular + 0.4 ambient before the shared linear gain.
 * Work yields every 8192 output samples, so rendering remains cancellable.
 */
export async function renderSoundSource(
  analysis: MotionAnalysis,
  options: SoundSourceOptions,
  onProgress?: (progress: number) => void,
  signal?: AbortSignal,
): Promise<AudioBuffer> {
  checkAbort(signal);
  if (!Number.isFinite(analysis.duration) || analysis.duration <= 0 || analysis.duration > MAX_DURATION) {
    throw new Error('声音源码需要有效运动分析。');
  }
  if (!['ambient', 'granular', 'mixed'].includes(options.mode)) throw new Error('未知的声音源码模式。');
  if (!Array.isArray(analysis.samples)) throw new Error('缺少运动采样，请先分析画面。');
  const samples = normalizedSamples(analysis);
  if (!samples.length) throw new Error('没有有效的运动采样，请重新分析画面。');
  const intensity = clamp(finite(options.intensity, 70), 0, 100) / 100;
  const report = reportProgress(onProgress);
  report(0);
  const length = Math.max(1, Math.ceil(analysis.duration * SAMPLE_RATE));
  const buffer = createAudioBuffer(length);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  if (intensity === 0 || !samples.some(sample => sample.upper > 0.00001 || sample.lower > 0.00001)) {
    checkAbort(signal);
    report(100);
    return buffer; // A truly still image returns exact digital silence.
  }

  const seed = finite(options.seed, 1) | 0;
  const noise = seededRandom(seed ^ 0x36e76d21);
  const grainsRandom = seededRandom(seed ^ 0x75c42d8b);
  const bands: NoiseBand[] = Array.from({ length: 4 }, () => ({ low: 0, high: 0 }));
  const grains: Grain[] = [];
  const hits = [...new Set((analysis.hitPoints || []).filter(time => Number.isFinite(time) && time >= 0 && time < analysis.duration))].sort((a, b) => a - b);
  let hitIndex = 0;
  let sampleIndex = 0;
  let upperGain = 0;
  let lowerGain = 0;
  let upperHazard = 0;
  let lowerHazard = 0;
  let upperThreshold = -Math.log(Math.max(0.000001, grainsRandom()));
  let lowerThreshold = -Math.log(Math.max(0.000001, grainsRandom()));
  const attack = 1 - Math.exp(-1 / (SAMPLE_RATE * 0.004));
  const release = 1 - Math.exp(-1 / (SAMPLE_RATE * 0.025));
  const highUpper = 1 - Math.exp(-2 * Math.PI * 230 / SAMPLE_RATE);
  const highLower = 1 - Math.exp(-2 * Math.PI * 28 / SAMPLE_RATE);
  const ambientWeight = options.mode === 'ambient' ? 1 : options.mode === 'mixed' ? 0.4 : 0;
  const granularWeight = options.mode === 'granular' ? 1 : options.mode === 'mixed' ? 0.6 : 0;

  const spawnGrain = (start: number, region: 'upper' | 'lower', energy: number, speed: number, vertical: number, accent = false) => {
    if (energy < 0.0001 || grains.length >= 24) return;
    const upper = region === 'upper';
    const seconds = (upper ? 0.016 : 0.027) + grainsRandom() * (upper ? 0.05 : 0.07);
    const cutoff = clamp((upper ? 1_900 : 410) * Math.pow(2, vertical * 1.25) * (0.75 + speed * 0.9) * (0.7 + grainsRandom() * 0.6), upper ? 650 : 130, upper ? 7_800 : 2_200);
    const pan = (upper ? -0.25 : 0.25) + (grainsRandom() - 0.5) * 1.1;
    const angle = (clamp(pan, -1, 1) + 1) * Math.PI / 4;
    const density = (5 + 45 * speed + 35 * energy) * Math.sqrt(energy);
    grains.push({
      start, length: Math.max(1, Math.round(seconds * SAMPLE_RATE)), age: 0,
      gain: Math.pow(energy, 0.72) * (accent ? 1.3 : 0.85) / Math.sqrt(1 + density * seconds * 0.45),
      left: Math.cos(angle), right: Math.sin(angle),
      lowAlpha: 1 - Math.exp(-2 * Math.PI * cutoff / SAMPLE_RATE),
      highAlpha: 1 - Math.exp(-2 * Math.PI * (upper ? 420 : 55) / SAMPLE_RATE),
      compensation: Math.min(5.2, Math.sqrt(SAMPLE_RATE / (4 * cutoff))),
      noise: (grainsRandom() * 4_294_967_296) | 0 || 1, low: 0, high: 0,
    });
  };

  for (let chunkStart = 0; chunkStart < length; chunkStart += 8192) {
    checkAbort(signal);
    const chunkEnd = Math.min(length, chunkStart + 8192);
    for (let blockStart = chunkStart; blockStart < chunkEnd; blockStart += 128) {
      const blockEnd = Math.min(chunkEnd, blockStart + 128);
      const time = blockStart / SAMPLE_RATE;
      while (sampleIndex < samples.length - 2 && samples[sampleIndex + 1].time <= time) sampleIndex++;
      const a = samples[sampleIndex];
      const b = samples[Math.min(samples.length - 1, sampleIndex + 1)];
      const blend = b.time > a.time ? clamp((time - a.time) / (b.time - a.time)) : 0;
      const upper = a.upper + (b.upper - a.upper) * blend;
      const lower = a.lower + (b.lower - a.lower) * blend;
      const speed = a.speed + (b.speed - a.speed) * blend;
      const vertical = a.vertical + (b.vertical - a.vertical) * blend;
      const targetUpper = Math.pow(upper, 0.72);
      const targetLower = Math.pow(lower, 0.72);
      const cutoffUpper = clamp((1_500 + 3_300 * speed) * Math.pow(2, vertical * 1.4), 430, 9_000);
      const cutoffLower = clamp((170 + 670 * speed) * Math.pow(2, vertical * 1.4), 70, 2_400);
      const lowUpper = 1 - Math.exp(-2 * Math.PI * cutoffUpper / SAMPLE_RATE);
      const lowLower = 1 - Math.exp(-2 * Math.PI * cutoffLower / SAMPLE_RATE);
      const compensationUpper = Math.min(4, Math.sqrt(SAMPLE_RATE / (4 * cutoffUpper)));
      const compensationLower = Math.min(8, Math.sqrt(SAMPLE_RATE / (4 * cutoffLower)));
      const blockSeconds = (blockEnd - blockStart) / SAMPLE_RATE;
      const densityUpper = upper > 0.0001 ? (5 + 45 * speed + 35 * upper) * Math.sqrt(upper) : 0;
      const densityLower = lower > 0.0001 ? (5 + 45 * speed + 35 * lower) * Math.sqrt(lower) : 0;
      upperHazard = densityUpper ? upperHazard + densityUpper * blockSeconds : 0;
      lowerHazard = densityLower ? lowerHazard + densityLower * blockSeconds : 0;
      while (upperHazard >= upperThreshold) {
        upperHazard -= upperThreshold;
        spawnGrain(blockStart + Math.floor(grainsRandom() * (blockEnd - blockStart)), 'upper', upper, speed, vertical);
        upperThreshold = -Math.log(Math.max(0.000001, grainsRandom()));
      }
      while (lowerHazard >= lowerThreshold) {
        lowerHazard -= lowerThreshold;
        spawnGrain(blockStart + Math.floor(grainsRandom() * (blockEnd - blockStart)), 'lower', lower, speed, vertical);
        lowerThreshold = -Math.log(Math.max(0.000001, grainsRandom()));
      }
      while (hitIndex < hits.length && hits[hitIndex] * SAMPLE_RATE < blockEnd) {
        const start = Math.max(blockStart, Math.round(hits[hitIndex] * SAMPLE_RATE));
        spawnGrain(start, 'upper', upper, speed, vertical, true);
        spawnGrain(start, 'lower', lower, speed, vertical, true);
        hitIndex++;
      }

      for (let frame = blockStart; frame < blockEnd; frame++) {
        upperGain += (targetUpper - upperGain) * (targetUpper > upperGain ? attack : release);
        lowerGain += (targetLower - lowerGain) * (targetLower > lowerGain ? attack : release);
        const noiseUL = noise() * 2 - 1;
        const noiseUR = noise() * 2 - 1;
        const noiseLL = noise() * 2 - 1;
        const noiseLR = noise() * 2 - 1;
        bands[0].low += lowUpper * (noiseUL - bands[0].low);
        bands[0].high += highUpper * (noiseUL - bands[0].high);
        bands[1].low += lowUpper * (noiseUR - bands[1].low);
        bands[1].high += highUpper * (noiseUR - bands[1].high);
        bands[2].low += lowLower * (noiseLL - bands[2].low);
        bands[2].high += highLower * (noiseLL - bands[2].high);
        bands[3].low += lowLower * (noiseLR - bands[3].low);
        bands[3].high += highLower * (noiseLR - bands[3].high);
        const upperL = (bands[0].low - bands[0].high) * compensationUpper * upperGain;
        const upperR = (bands[1].low - bands[1].high) * compensationUpper * upperGain;
        const lowerL = (bands[2].low - bands[2].high) * compensationLower * lowerGain;
        const lowerR = (bands[3].low - bands[3].high) * compensationLower * lowerGain;
        const ambientL = Math.tanh(upperL * 0.75 + upperR * 0.16 + lowerL * 0.55 + lowerR * 0.15) * 0.9;
        const ambientR = Math.tanh(upperR * 0.55 + upperL * 0.15 + lowerR * 0.75 + lowerL * 0.16) * 0.9;
        let granularL = 0;
        let granularR = 0;
        for (let index = grains.length - 1; index >= 0; index--) {
          const grain = grains[index];
          if (frame < grain.start) continue;
          const position = grain.age / grain.length;
          const window = 16 * position * position * (1 - position) * (1 - position);
          grain.noise ^= grain.noise << 13;
          grain.noise ^= grain.noise >>> 17;
          grain.noise ^= grain.noise << 5;
          const white = (grain.noise >>> 0) / 2_147_483_648 - 1;
          grain.low += grain.lowAlpha * (white - grain.low);
          grain.high += grain.highAlpha * (white - grain.high);
          const value = (grain.low - grain.high) * grain.compensation * window * grain.gain;
          granularL += value * grain.left;
          granularR += value * grain.right;
          grain.age++;
          if (grain.age >= grain.length) { grains[index] = grains[grains.length - 1]; grains.pop(); }
        }
        // Limit each component before blending, preserving granular:ambient = 6:4.
        const granL = Math.tanh(granularL * 1.35) * 0.9;
        const granR = Math.tanh(granularR * 1.35) * 0.9;
        const edge = Math.min(1, frame / (SAMPLE_RATE * 0.008), (length - 1 - frame) / (SAMPLE_RATE * 0.015));
        const gain = intensity * edge;
        left[frame] = (ambientL * ambientWeight + granL * granularWeight) * gain;
        right[frame] = (ambientR * ambientWeight + granR * granularWeight) * gain;
      }
    }
    report(99 * chunkEnd / length);
    await yieldToBrowser();
  }
  checkAbort(signal);
  report(100);
  return buffer;
}

/** A factual Chinese handoff for the later composition step; no inferred emotion. */
export function buildSourcePrompt(analysis: MotionAnalysis, mode: SoundSourceMode): string {
  const labels: Record<SoundSourceMode, string> = {
    ambient: '氛围源码（连续滤波噪声）', granular: '颗粒源码（短噪声颗粒）', mixed: '混合源码（颗粒 60% + 氛围 40%）',
  };
  const samples = normalizedSamples(analysis);
  const average = (key: 'upper' | 'lower' | 'speed') => samples.reduce((sum, sample) => sum + sample[key], 0) / Math.max(1, samples.length);
  const clock = (time: number) => `${Math.floor(time / 60).toString().padStart(2, '0')}:${(time % 60).toFixed(1).padStart(4, '0')}`;
  const peaks = (analysis.hitPoints || []).filter(time => Number.isFinite(time) && time >= 0 && time < analysis.duration).slice(0, 8);
  const strongest = samples.reduce<MotionSample | undefined>((best, sample) => !best || sample.speed > best.speed ? sample : best, undefined);
  const peakText = peaks.length ? peaks.map(clock).join('、') : '未检出突出的运动峰值';
  const region = average('upper') > average('lower') * 1.15 ? '上半区运动较活跃' : average('lower') > average('upper') * 1.15 ? '下半区运动较活跃' : '上下区域的运动强度相近';
  const activity = strongest && strongest.speed > 0.01 ? `${region}；最强运动约在 ${clock(strongest.time)}` : '整体接近静止';
  return `以这份画面运动声化源码作为后续影视配乐的节奏与音色参考。片长 ${analysis.duration.toFixed(2)} 秒；${analysis.fps} FPS 采样，共读取 ${analysis.sampledFrames} 帧；模式：${labels[mode]}。源码由噪声合成，不含旋律或乐器采样。平均运动强度 ${(average('speed') * 100).toFixed(0)}%，${activity}。关键时点：${peakText}。保持动作快慢与声音密度、动作强弱与响度的对应；可靠的向上运动提高滤波频率，向下运动降低频率；静止处保留空间。以上只是运动采样结果，不代表情绪识别。`;
}
