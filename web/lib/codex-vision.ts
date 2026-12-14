import type { MusicStyle } from './projects';
import type { VideoInfo } from './video-analysis';
import { buildVisionContactSheet } from './contact-sheet.ts';
import { inferVisualStyle, type VisualStyleSuggestion } from './visual-style.ts';
import { getMusicDirection, type MusicDirectionId } from './music-styles.ts';
import { validateMusicProfile, type MusicProfile } from './music-profile.ts';
import { validateNarrativeArrangementSpec, type NarrativeCueArrangement } from './narrative-arrangement.ts';

export type ScoringMode = 'standard' | 'narrative';
export const NARRATIVE_MOODS = ['joyful', 'suspenseful', 'heroic', 'sad', 'calm', 'ominous', 'resolved', 'neutral'] as const;
export type NarrativeArcSegment = {
  start: number; end: number; label: string; emotion: string;
  mood: typeof NARRATIVE_MOODS[number]; energy: number; tension: number;
  transition: 'gradual' | 'sudden'; reason: string; uncertainty: string[];
  arrangement?: NarrativeCueArrangement;
};
type VisionIdentity = {
  source: 'codex_vision';
  /** Inferred from sampled still frames, not from unseen action or dialogue. */
  sceneDescription: string;
  visualStyle: string;
  narrativeTone: string;
  musicDirection: string;
  suggestedMusicStyle: MusicStyle;
  /** Optional for analyses saved before the specific music identity contract. */
  musicDirectionId?: MusicDirectionId;
  musicProfile?: MusicProfile;
  uncertainty: string[];
  confidence: number;
};
export type CodexVisionAnalysis = VisionIdentity & ({
  scoringMode?: 'standard';
  emotionByThirds: [
    { mood: string; energy: number; reason: string },
    { mood: string; energy: number; reason: string },
    { mood: string; energy: number; reason: string },
  ];
} | {
  scoringMode: 'narrative'; duration: number; frameTimes: number[];
  narrativeArc: NarrativeArcSegment[];
});

export type VisionAnalysisResult =
  | { kind: 'codex'; analysis: CodexVisionAnalysis }
  | { kind: 'fallback'; analysis: VisualStyleSuggestion; reason: string };

const STYLES: MusicStyle[] = ['epic', 'ambient', 'tension', 'guofeng', 'emotional', 'electronic'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validFrameTimes(value: unknown, duration: number, minimum = 4): value is number[] {
  return Array.isArray(value) && value.length >= minimum && value.length <= 32
    && value.every((time, index) => typeof time === 'number' && Number.isFinite(time) && time >= 0
      && time <= duration && (index === 0 || time > value[index - 1]));
}

export function validNarrativeArc(value: unknown, duration: number): value is NarrativeArcSegment[] {
  if (!Number.isFinite(duration) || duration <= 0 || !Array.isArray(value) || value.length < 1) return false;
  let end = 0;
  for (const segment of value) {
    if (!isObject(segment) || typeof segment.start !== 'number' || typeof segment.end !== 'number'
      || !Number.isFinite(segment.start) || !Number.isFinite(segment.end) || Math.abs(segment.start - end) > 0.000001
      || segment.start < 0 || segment.end <= segment.start || segment.end > duration) return false;
    for (const key of ['label', 'emotion', 'reason'] as const) {
      if (typeof segment[key] !== 'string' || !segment[key].trim()) return false;
    }
    if (!NARRATIVE_MOODS.includes(segment.mood as NarrativeArcSegment['mood'])
      || !['gradual', 'sudden'].includes(segment.transition as string)) return false;
    if (![segment.energy, segment.tension].every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 100)) return false;
    if (!Array.isArray(segment.uncertainty) || !segment.uncertainty.every(item => typeof item === 'string')) return false;
    try { validateNarrativeArrangementSpec(segment.arrangement); } catch { return false; }
    end = segment.end;
  }
  return Math.abs(end - duration) <= 0.000001;
}

export function validAnalysis(value: unknown): value is CodexVisionAnalysis {
  if (!isObject(value) || value.source !== 'codex_vision') return false;
  for (const key of ['sceneDescription', 'visualStyle', 'narrativeTone', 'musicDirection'] as const) {
    if (typeof value[key] !== 'string' || !value[key].trim()) return false;
  }
  if (!STYLES.includes(value.suggestedMusicStyle as MusicStyle)) return false;
  if (value.musicDirectionId !== undefined) {
    const direction = getMusicDirection(value.musicDirectionId);
    if (!direction || direction.baseStyle !== value.suggestedMusicStyle) return false;
  }
  if (value.musicProfile !== undefined && !validateMusicProfile(value.musicProfile)) return false;
  if (typeof value.confidence !== 'number' || !Number.isFinite(value.confidence) || value.confidence < 0 || value.confidence > 1) return false;
  if (!Array.isArray(value.uncertainty) || !value.uncertainty.every(item => typeof item === 'string')) return false;
  if (value.scoringMode === 'narrative') return value.musicDirectionId !== undefined && value.musicProfile !== undefined
    && typeof value.duration === 'number' && validFrameTimes(value.frameTimes, value.duration)
    && value.confidence <= (value.frameTimes.length < 12 ? .6 : .8)
    && validNarrativeArc(value.narrativeArc, value.duration) && value.emotionByThirds === undefined;
  if ((value.scoringMode !== undefined && value.scoringMode !== 'standard') || value.narrativeArc !== undefined) return false;
  if (!Array.isArray(value.emotionByThirds) || value.emotionByThirds.length !== 3) return false;
  return value.emotionByThirds.every(item => isObject(item) && typeof item.mood === 'string' && typeof item.reason === 'string'
    && typeof item.energy === 'number' && Number.isInteger(item.energy) && item.energy >= 0 && item.energy <= 100);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('视觉联系表编码失败。'));
    reader.onerror = () => reject(new Error('视觉联系表读取失败。'));
    reader.readAsDataURL(blob);
  });
}

/** The full source video stays local. On an unavailable CLI, return measured visual fallback. */
export async function analyzeCodexVision(info: VideoInfo, signal?: AbortSignal, mode: ScoringMode = 'standard'): Promise<VisionAnalysisResult> {
  const fallback = inferVisualStyle(info);
  if (signal?.aborted) throw signal.reason ?? new DOMException('视觉分析已取消', 'AbortError');
  const controller = new AbortController();
  const relayAbort = () => controller.abort(signal?.reason ?? new DOMException('视觉分析已取消', 'AbortError'));
  signal?.addEventListener('abort', relayAbort, { once: true });
  const deadline = setTimeout(() => controller.abort(new Error('Codex 画面分析超时。')), 150_000);
  try {
    if (mode !== 'standard' && mode !== 'narrative') throw new Error('视觉分析模式无效。');
    const sheet = await buildVisionContactSheet(info, mode);
    if (sheet.jpeg.size > 2_000_000) throw new Error(mode === 'narrative' ? '联系表超过 2 MB，无法完成复杂叙事分析。' : '联系表超过 2 MB，已使用本地视觉建议。');
    const imageDataUrl = await blobToDataUrl(sheet.jpeg);
    const response = await fetch('/api/vision/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageDataUrl, duration: info.duration, frameTimes: sheet.frameTimes,
        ...(mode === 'narrative' ? { scoringMode: mode } : {}) }),
      signal: controller.signal,
    });
    const body: unknown = await response.json();
    if (!response.ok) {
      const message = isObject(body) && typeof body.message === 'string' ? body.message : `Codex 视觉服务不可用（HTTP ${response.status}）。`;
      throw new Error(message);
    }
    if (!validAnalysis(body)) throw new Error('Codex 返回的视觉分析格式无效。');
    if (mode === 'narrative' && (body.scoringMode !== 'narrative' || body.duration !== info.duration
      || JSON.stringify(body.frameTimes) !== JSON.stringify(sheet.frameTimes))) throw new Error('复杂叙事分析未对应本次画面证据，尚未完成。');
    if (mode === 'standard' && body.scoringMode === 'narrative') throw new Error('视觉分析模式不匹配。');
    return { kind: 'codex', analysis: body };
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('视觉分析已取消', 'AbortError');
    const reason = error instanceof Error ? error.message : 'Codex 视觉分析不可用。';
    return { kind: 'fallback', analysis: fallback, reason: mode === 'narrative' ? `复杂叙事分析尚未完成：${reason}` : reason };
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', relayAbort);
  }
}
