// null in public capability JSON means there is no application-wide time cap.
const limits = require('./media-limits.json');
const previewSecondsByProvider = Object.freeze({ ...limits.previewSecondsByProvider });
const previewDurationLimit = provider => Object.hasOwn(previewSecondsByProvider, provider) ? previewSecondsByProvider[provider] : 0;
const nativeDurationLimit = provider => ({ yue2: limits.yueNativeSeconds, 'ace-step15xl': limits.aceNativeSeconds,
  'stable-audio3': limits.stableNativeSeconds, 'minimax-music3': limits.minimaxNativeSeconds })[provider] || 0;
module.exports = Object.freeze({ ...limits, maxVideoSeconds: Infinity, previewSecondsByProvider, previewDurationLimit, nativeDurationLimit });
