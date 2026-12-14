import { MAX_VIDEO_SECONDS } from './media-limits.ts';
/** Persisted edit decisions. Segment times describe the render before optional WSOLA correction. */
export type LibraryEditPlan = {
  ruleSet: 'music-skills-collection-0.1.0';
  method: 'continuous-excerpt' | 'phrase-restructure' | 'loop-extension';
  sourceDurationSeconds: number; renderDurationSeconds: number; outputDurationSeconds: number;
  /** Older plans used outputDurationSeconds for the picture length as well. */
  videoDurationSeconds?: number;
  tempoBpm: number | null; tempoConfidence: number;
  segments: { sourceStartSeconds: number; sourceEndSeconds: number; outputStartSeconds: number; overlapSeconds: number; role: 'opening' | 'ending' | 'loop' | 'excerpt' }[];
  joins: { outputSeconds: number; sourceFromSeconds: number; sourceToSeconds: number; similarity: number; beatErrorSeconds: number }[];
  pictureCues: { start: number; end: number; energy: number; emotion: string }[];
  motionSourceSha256?: string;
  energyScore: number; baselineEnergyScore: number;
  durationCorrectionSeconds: number; preservedOpening: boolean; sourceEndingIncluded: boolean;
  sourceTailDecayed: boolean; listeningVerified: false; warnings: string[];
};

const finite = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const close = (a: number, b: number) => Math.abs(a - b) < .0003;
/** Old continuous edits have no plan. An invalid new plan must not silently lose its provenance. */
export function validateLibraryEditPlan(value: unknown): LibraryEditPlan | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const p = value as LibraryEditPlan;
  if (p.ruleSet !== 'music-skills-collection-0.1.0' || !['continuous-excerpt', 'phrase-restructure', 'loop-extension'].includes(p.method)
    || !finite(p.sourceDurationSeconds, 1, MAX_VIDEO_SECONDS) || !finite(p.renderDurationSeconds, .5, MAX_VIDEO_SECONDS + 1) || !finite(p.outputDurationSeconds, 1, MAX_VIDEO_SECONDS)
    || p.videoDurationSeconds !== undefined && (!finite(p.videoDurationSeconds, 1, MAX_VIDEO_SECONDS) || Math.abs(p.outputDurationSeconds - p.videoDurationSeconds) >= 2)
    || !(p.tempoBpm === null || finite(p.tempoBpm, 40, 220)) || !finite(p.tempoConfidence, 0, 1)
    || !finite(p.durationCorrectionSeconds, -.45, .45) || Math.abs(p.durationCorrectionSeconds) > p.outputDurationSeconds * .015 + 1e-7
    || !close(p.renderDurationSeconds + p.durationCorrectionSeconds, p.outputDurationSeconds)
    || !finite(p.energyScore, 0, 1) || !finite(p.baselineEnergyScore, 0, 1)
    || typeof p.preservedOpening !== 'boolean' || typeof p.sourceEndingIncluded !== 'boolean' || typeof p.sourceTailDecayed !== 'boolean'
    || p.listeningVerified !== false || !Array.isArray(p.segments) || p.segments.length < 1 || p.segments.length > 12
    || !Array.isArray(p.joins) || p.joins.length > p.segments.length - 1
    || !Array.isArray(p.pictureCues)
    || !Array.isArray(p.warnings) || p.warnings.length > 12 || p.warnings.some(s => typeof s !== 'string' || s.length > 240)
    || p.motionSourceSha256 !== undefined && !/^[a-f0-9]{64}$/.test(p.motionSourceSha256)) return undefined;
  let end = 0;
  for (const [i, s] of p.segments.entries()) {
    if (!s || !finite(s.sourceStartSeconds, 0, p.sourceDurationSeconds) || !finite(s.sourceEndSeconds, s.sourceStartSeconds + 1e-7, p.sourceDurationSeconds)
      || !finite(s.outputStartSeconds, 0, p.renderDurationSeconds) || !finite(s.overlapSeconds, 0, .25)
      || s.overlapSeconds >= s.sourceEndSeconds - s.sourceStartSeconds || s.overlapSeconds > end
      || !['opening', 'ending', 'loop', 'excerpt'].includes(s.role) || !close(s.outputStartSeconds, end - s.overlapSeconds)
      || i === 0 && s.overlapSeconds !== 0) return undefined;
    end = s.outputStartSeconds + s.sourceEndSeconds - s.sourceStartSeconds;
  }
  if (!close(end, p.renderDurationSeconds) || p.preservedOpening !== (p.segments[0].sourceStartSeconds === 0)
    || p.sourceEndingIncluded !== close(p.segments.at(-1)!.sourceEndSeconds, p.sourceDurationSeconds)) return undefined;
  if (p.method === 'continuous-excerpt' && (p.segments.length !== 1 || p.joins.length !== 0)
    || p.method === 'phrase-restructure' && (p.segments.length < 2 || p.segments.length > 3 || p.joins.length !== p.segments.length - 1)
    || p.method === 'loop-extension' && (p.segments.length < 3 || p.joins.length !== p.segments.length - 2)) return undefined;
  for (const j of p.joins) if (!j || !finite(j.outputSeconds, 0, p.renderDurationSeconds)
    || !finite(j.sourceFromSeconds, 0, p.sourceDurationSeconds) || !finite(j.sourceToSeconds, 0, p.sourceDurationSeconds)
    || !finite(j.similarity, 0, 1) || !finite(j.beatErrorSeconds, 0, .2)) return undefined;
  const pictureDuration = p.videoDurationSeconds ?? p.outputDurationSeconds;
  for (const c of p.pictureCues) if (!c || !finite(c.start, 0, pictureDuration) || !finite(c.end, c.start + 1e-7, pictureDuration + .02)
    || !finite(c.energy, 0, 100) || typeof c.emotion !== 'string' || c.emotion.length > 80) return undefined;
  return { ...p, segments: p.segments.map(s => ({ ...s })), joins: p.joins.map(j => ({ ...j })),
    pictureCues: p.pictureCues.map(c => ({ ...c })), warnings: [...p.warnings] };
}
