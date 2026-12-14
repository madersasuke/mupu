import { audioBufferToWav } from './score-engine.ts';
import { MAX_VIDEO_BYTES } from './media-limits.ts';
import type { ProjectData } from './projects.ts';
import type { MotionAnalysis } from './sound-source.ts';

export interface AutomaticSourceResult {
  analysis: MotionAnalysis;
  mode: 'mixed';
  buffer: AudioBuffer;
  blob: Blob;
  summary: string;
}

interface AutomaticSourceOptions {
  signal?: AbortSignal;
  /** Actual finished work, on a 0–100 scale. */
  onProgress?: (progress: number) => void;
  seed?: number;
}

/** The optional third argument lets tests exercise failures without a decoder. */
export interface AutomaticSourceDependencies {
  analyzeMotionSource: typeof import('./sound-source.ts').analyzeMotionSource;
  renderSoundSource: typeof import('./sound-source.ts').renderSoundSource;
  buildSourcePrompt: typeof import('./sound-source.ts').buildSourcePrompt;
}

const MAX_BYTES = MAX_VIDEO_BYTES;
const SAMPLE_RATE = 44_100;

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException('操作已取消', 'AbortError');
  }
}

function stableSeed(file: File): number {
  let result = 0x811c9dc5;
  for (const character of `${file.name}\0${file.size}\0${file.lastModified}`) {
    result = Math.imul(result ^ character.charCodeAt(0), 0x01000193);
  }
  return result >>> 0;
}

function validateMotionAnalysis(analysis: MotionAnalysis): void {
  if (!Number.isFinite(analysis.duration) || analysis.duration <= 0) {
    throw new Error('声音源码需要有效的视频时长。');
  }
  const expectedFrames = Math.max(2, Math.ceil(analysis.duration * 12));
  if (analysis.fps !== 12 || analysis.sampledFrames !== expectedFrames || analysis.samples.length !== expectedFrames) {
    throw new Error('画面运动采样尚未完成，已停止生成声音源码。');
  }
  let previousTime = -1;
  for (const sample of analysis.samples) {
    if (!Number.isFinite(sample.time) || sample.time < 0 || sample.time >= analysis.duration || sample.time <= previousTime ||
        ![sample.upper, sample.lower, sample.speed].every(value => Number.isFinite(value) && value >= 0 && value <= 1) ||
        !Number.isFinite(sample.vertical) || Math.abs(sample.vertical) > 1) {
      throw new Error('画面运动采样无效，请重新读取视频。');
    }
    previousTime = sample.time;
  }
}

/**
 * Read real picture motion and automatically render its non-melodic timing
 * guide. The result is actual 44.1 kHz stereo PCM/WAV, not a synthetic timeline
 * or a request to a second model. Style and semantic interpretation stay with
 * the picture-analysis stage.
 */
export async function prepareAutomaticSource(
  file: File,
  options: AutomaticSourceOptions = {},
  dependencies?: AutomaticSourceDependencies,
): Promise<AutomaticSourceResult> {
  const { signal, onProgress } = options;
  checkAbort(signal);
  if (!file || file.size <= 0) throw new Error('请先选择有效的视频文件。');
  if (file.size > MAX_BYTES) throw new Error('视频超过本机读取支持的 512 MB，请压缩码率并保留完整片长。');
  if (options.seed !== undefined && !Number.isSafeInteger(options.seed)) throw new Error('声音源码随机种子无效。');
  let previous = 0;
  const report = (progress: number) => {
    if (signal?.aborted) return;
    previous = Math.max(previous, Math.min(100, Math.max(0, progress)));
    try { onProgress?.(previous); } catch { /* UI callbacks must not stop media cleanup. */ }
  };
  report(0);
  const source = dependencies ?? await import('./sound-source');
  checkAbort(signal);
  const analysis = await source.analyzeMotionSource(file, n => report(n * 0.8), signal, { fps: 12 });
  checkAbort(signal);
  validateMotionAnalysis(analysis);
  const mode = 'mixed' as const;
  const buffer = await source.renderSoundSource(analysis, { mode, intensity: 70, seed: options.seed ?? stableSeed(file) },
    n => report(80 + n * 0.19), signal);
  checkAbort(signal);
  if (buffer.sampleRate !== SAMPLE_RATE || buffer.numberOfChannels !== 2 || buffer.length !== Math.ceil(analysis.duration * SAMPLE_RATE)) {
    throw new Error('声音源码与视频时长或采样格式不一致，已停止使用。');
  }
  const blob = audioBufferToWav(buffer);
  checkAbort(signal);
  const summary = source.buildSourcePrompt(analysis, mode);
  checkAbort(signal);
  report(100);
  checkAbort(signal);
  return { analysis, mode, buffer, blob, summary };
}

/** Keep existing deliberate marks, then fill in distinct measured motion hits. */
export function mergeMotionHitPoints(
  existing: readonly number[],
  incoming: readonly number[],
  duration: number,
  max = 40,
): number[] {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(max) || max <= 0) return [];
  const limit = Math.min(40, Math.floor(max));
  const result: number[] = [];
  for (const point of [...existing, ...incoming]) {
    if (result.length >= limit) break;
    if (Number.isFinite(point) && point >= 0 && point < duration && result.every(hit => Math.abs(hit - point) + 1e-9 >= 0.18)) {
      result.push(point);
    }
  }
  return result.sort((a, b) => a - b);
}

/** Attaching measured motion must preserve the chosen style and visual cues. */
export function attachAutomaticSource(project: ProjectData, source: AutomaticSourceResult): ProjectData {
  if (!Number.isFinite(source.analysis.duration) || Math.abs(project.duration - source.analysis.duration) > 1 / SAMPLE_RATE) {
    throw new Error('声音源码属于其他视频时长，已停止关联。');
  }
  return {
    ...project,
    sourceMode: source.mode,
    sourceSummary: source.summary,
    referenceMode: 'source',
    hitPoints: mergeMotionHitPoints(project.hitPoints, source.analysis.hitPoints, project.duration),
  };
}

export interface YueAutoRetryState {
  status: string;
  qualityRejected: boolean;
  provider?: string;
  failureCode?: string;
  /** Set only after the terminal failure receipt is bound to the saved request and source. */
  durationFailureConfirmed?: boolean;
  /** Number of completed attempts in this click, including the initial one. */
  attempt: number;
  maxAttempts?: number;
  projectUnchanged: boolean;
  sourceUnchanged: boolean;
  unknownSubmission?: boolean;
  stopped?: boolean;
}

/** Only a completed quality rejection or a verified MiniMax ending failure may retry. */
export function shouldAutoRetryYue(state: YueAutoRetryState): boolean {
  const maximum = state.maxAttempts ?? 3;
  const retryable = state.status === 'completed' && state.qualityRejected === true
    || state.status === 'failed' && state.provider === 'minimax-music3'
      && state.failureCode === 'COMPANY_DURATION_LIMIT' && state.durationFailureConfirmed === true;
  return retryable &&
    state.projectUnchanged === true && state.sourceUnchanged === true &&
    state.unknownSubmission !== true && state.stopped !== true &&
    Number.isSafeInteger(state.attempt) && state.attempt >= 1 &&
    Number.isSafeInteger(maximum) && maximum >= 1 && state.attempt < Math.min(maximum, 3);
}
