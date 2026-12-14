'use strict';
const MEDIA_LIMITS = require('../shared/media-limits.cjs');

const SHA = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function validateRevisionPlan(value, duration) {
  const bad = () => { const error = new Error('新版适配的原音轨或补写范围无法核对。'); error.code = 'INVALID_REVISION_PLAN'; throw error; };
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['version','sourceKind','baseAudioSha256','baseRevisionId','oldVideoSha256','newVideoSha256','sourceDurationSeconds','repairRanges'].includes(key))
    || value.version !== 1 || !UUID.test(value.baseRevisionId || '')
    || ![value.baseAudioSha256,value.newVideoSha256].every(v => SHA.test(v || ''))
    || !Number.isFinite(value.sourceDurationSeconds) || value.sourceDurationSeconds <= 0
    || !Number.isFinite(duration) || duration <= 0 || duration > MEDIA_LIMITS.aceNativeSeconds
    || !Array.isArray(value.repairRanges) || !value.repairRanges.length
    || Buffer.byteLength(JSON.stringify(value), 'utf8') > MEDIA_LIMITS.maxPlanBytes) bad();
  const uploadedBgm = Object.hasOwn(value, 'sourceKind');
  if (uploadedBgm ? value.sourceKind !== 'uploaded-bgm' || Object.hasOwn(value, 'oldVideoSha256')
    : !SHA.test(value.oldVideoSha256 || '')) bad();
  let previous = 0;
  const repairRanges = value.repairRanges.map(range => {
    if (!range || typeof range !== 'object' || Array.isArray(range) || Object.keys(range).some(key => !['start','end'].includes(key))
      || !Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < previous
      || range.end <= range.start || range.end > duration) bad();
    previous = range.end;
    return { start: range.start, end: range.end };
  });
  // Omitted sourceKind is the original video-revision contract. Preserve its
  // exact property order and bytes so existing frozen plan hashes still recover.
  // The original recording remains local; only the target draft reaches ACE.
  return { version: 1, ...(uploadedBgm ? { sourceKind: 'uploaded-bgm' } : {}),
    baseAudioSha256: value.baseAudioSha256, baseRevisionId: value.baseRevisionId,
    ...(!uploadedBgm ? { oldVideoSha256: value.oldVideoSha256 } : {}), newVideoSha256: value.newVideoSha256,
    sourceDurationSeconds: value.sourceDurationSeconds, repairRanges };
}

function addAceRevisionMask(bundle, input) {
  if (input.plan?.revision === undefined) return bundle;
  const revision = validateRevisionPlan(input.plan.revision, input.videoDuration);
  const workflow = bundle.workflow;
  workflow['4'].class_type = 'MupuAceRevisionText';
  workflow['4'].inputs.keyscale = '';
  const uploadedBgm = revision.sourceKind === 'uploaded-bgm';
  if (uploadedBgm) workflow['4'].inputs.preserve_source_pulse = true;
  workflow['31'] = { class_type: 'MupuAceRevisionMask', inputs: { samples: ['21', 0],
    ranges_json: JSON.stringify(revision.repairRanges), seconds: input.videoDuration } };
  workflow['22'].inputs.latent = ['31', 0];
  workflow['7'].inputs.latent_image = ['31', 0];
  workflow['7'].inputs.denoise = 1;
  return { ...bundle, metadata: { ...bundle.metadata, revision, denoise: 1, keyscale: '', keyscaleDefaulted: false,
    ...(uploadedBgm ? { preserveSourcePulse: true } : {}),
    coverMethod: 'source-context-masked-revision', nativeFullCover: false,
    nativeDurationSeconds: Math.ceil(Math.ceil(input.videoDuration * 44100) * 25 / 44100) / 25,
    outsidePcmPreservedByModel: false, finalOutsidePcmMustBeCopiedFromOriginal: true,
    officialNativeRepaint: false } };
}
module.exports = { validateRevisionPlan, addAceRevisionMask };
