'use strict';
/** Scale a soft picture plan into one model's actual native context. The raw
 * song is retained; the existing phrase editor subsequently fits the picture. */
function forNativeDuration(input, maximum) {
  if (!input || !Number.isFinite(input.videoDuration) || input.videoDuration <= 0 || input.mode !== 'text' || input.videoDuration <= maximum) return input;
  const ratio = maximum / input.videoDuration, plan = input.plan || {};
  return { ...input, videoDuration: maximum, plan: { ...plan,
    cues: plan.cues?.map(cue => ({ ...cue, start: cue.start * ratio, end: cue.end * ratio })),
    hitPoints: plan.hitPoints?.map(time => time * ratio),
    ...(plan.motionGuide ? { motionGuide: { ...plan.motionGuide, videoDuration: maximum,
      intervalSeconds: plan.motionGuide.intervalSeconds * ratio,
      points: plan.motionGuide.points.map(point => ({ ...point, time: point.time * ratio })) } } : {}) } };
}
module.exports = { forNativeDuration };
