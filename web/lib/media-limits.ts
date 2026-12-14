import limits from '../../shared/media-limits.json' with { type: 'json' };
/** Native model limits belong to their adapters, not to the picture timeline. */
export const MAX_VIDEO_SECONDS = Infinity;
export const MAX_VIDEO_BYTES = limits.maxVideoBytes;
export const MAX_PREVIEW_SECONDS = limits.maxPreviewSeconds;
export const MAX_PLAN_BYTES = limits.maxPlanBytes;
export const MAX_MOTION_POINTS = limits.maxMotionPoints;
export const MAX_REFERENCE_BYTES = limits.maxReferenceBytes;
export function previewDurationLimit(provider: string): number {
  const providers = limits.previewSecondsByProvider;
  return Object.hasOwn(providers, provider) ? providers[provider as keyof typeof providers] : 0;
}
