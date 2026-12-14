'use strict';

const { isDeepStrictEqual } = require('node:util');
const { validateRevisionPlan } = require('./ace-revision-graph.cjs');

function invalid(message = 'ACE 新版补写回执与原曲、目标范围或实际音轨不一致，停止导入。', code = 'COMPANY_MUSIC_AUDIT_INVALID') {
  const error = new Error(message); error.code = code; throw error;
}

function revisionForInput(input) {
  if (input?.plan?.revision === undefined) return undefined;
  if (input.provider !== 'ace-step15xl') invalid('新版局部补写必须使用支持完整原曲上下文的 ACE 引擎。', 'INVALID_REVISION_PLAN');
  return validateRevisionPlan(input.plan.revision, input.videoDuration);
}

const link = (value, id, slot = 0) => Array.isArray(value) && value.length === 2 && value[0] === id && value[1] === slot;
const snap = value => Math.abs(value - Math.round(value)) <= Math.max(Number.EPSILON * Math.abs(value) * 4, 1e-10) ? Math.round(value) : value;

/** Exact counterpart of the deployed CPU-only plan_mask, bound to the rendered WAV. */
function expectedRevisionAudit(input, rendered44100Frames = Math.ceil(input?.videoDuration * 44100)) {
  const revision = revisionForInput(input);
  if (!revision) return undefined;
  if (!Number.isSafeInteger(rendered44100Frames) || rendered44100Frames !== Math.ceil(input.videoDuration * 44100)) invalid();
  const numerator = rendered44100Frames * 25;
  const sourceFrames = Math.floor(numerator / 44100), targetFrames = Math.ceil(numerator / 44100);
  const paddedFrames = targetFrames - sourceFrames;
  const requestedRanges = revision.repairRanges.map(({ start, end }) => ({ start, end,
    startFrame: Math.max(0, Math.floor(snap(start * 25))), endFrameExclusive: Math.min(targetFrames, Math.ceil(snap(end * 25))) }));
  const intervals = requestedRanges.map(range => [range.startFrame, range.endFrameExclusive]);
  if (paddedFrames) intervals.push([sourceFrames, targetFrames]);
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const generationFrameRanges = [];
  for (const [first, last] of intervals) {
    if (first >= last) invalid();
    const previous = generationFrameRanges.at(-1);
    if (previous && first <= previous[1]) previous[1] = Math.max(previous[1], last);
    else generationFrameRanges.push([first, last]);
  }
  const generationFrames = generationFrameRanges.reduce((sum, [first, last]) => sum + last - first, 0);
  return { schemaVersion: 1, method: 'ace-generic-masked-raw-context', officialNativeRepaint: false,
    sampleRate: 44100, latentRate: 25, targetSeconds: input.videoDuration, rendered44100Frames,
    sourceFrames, targetFrames, paddedFrames, sourceNativeSeconds: sourceFrames / 25,
    processingSeconds: targetFrames / 25, maskShape: [1, 1, targetFrames], requestedRanges,
    generationFrameRanges, generationFrames, preservedLatentFrames: targetFrames - generationFrames,
    paddingMethod: paddedFrames ? 'repeat-last-source-latent' : 'none', paddingMaskedForGeneration: true,
    paddingIsCompletedAudio: false, samplingCompleted: false, waveformPreservationVerified: false };
}

/** The audit producer and both raw-context consumers must feed the saved audio. */
function validateAceRevisionGraph(bundle, input) {
  const revision = revisionForInput(input);
  if (!revision) return;
  const graph = bundle?.workflow, metadata = bundle?.metadata, expected = expectedRevisionAudit(input);
  const uploadedBgm = revision.sourceKind === 'uploaded-bgm';
  // Old receipts recover their frozen prompt; new revisions use ACE's compiler.
  const expectedCaption = metadata?.promptFormat === 'ace-native-v1'
    ? require('./ace-score-caption.cjs').aceScoreCaption(input).caption
    : `Pure instrumental film score. No vocals, singing, humming, choir, spoken words or vocal samples.\n${input.prompt.trim()}`;
  const bad = () => invalid('ACE 新版补写的掩码、原曲上下文或输出图链无法核对。', 'COMPANY_MUSIC_INVALID');
  if (!graph || bundle.outputNodeId !== '9' || bundle.referenceKind !== 'audio-cover'
    || Object.values(graph).filter(node => node.class_type === 'MupuAceRevisionMask').length !== 1
    || Object.values(graph).filter(node => node.class_type === 'MupuAceRevisionText').length !== 1
    || graph['31']?.class_type !== 'MupuAceRevisionMask' || !link(graph['31'].inputs?.samples, '21')
    || graph['31'].inputs?.seconds !== input.videoDuration
    || graph['31'].inputs?.ranges_json !== JSON.stringify(revision.repairRanges)
    || !isDeepStrictEqual(Object.keys(graph['31'].inputs).sort(), ['ranges_json', 'samples', 'seconds'])
    || graph['20']?.class_type !== 'LoadAudio'
    || graph['20'].inputs?.audio !== `mupu_cover_${input.id}_${input.draftSha256}.wav`
    || graph['21']?.class_type !== 'VAEEncodeAudio' || !link(graph['21'].inputs?.audio, '20') || !link(graph['21'].inputs?.vae, '3')
    || graph['3']?.class_type !== 'VAELoader' || graph['3'].inputs?.vae_name !== 'ace_1.5_vae.safetensors'
    || graph['4']?.class_type !== 'MupuAceRevisionText' || !link(graph['4'].inputs?.clip, '2')
    || graph['4'].inputs?.lyrics !== '[Instrumental]' || graph['4'].inputs?.language !== 'unknown'
    || graph['4'].inputs?.generate_audio_codes !== false || graph['4'].inputs?.keyscale !== ''
    || (uploadedBgm ? graph['4'].inputs?.preserve_source_pulse !== true || metadata?.preserveSourcePulse !== true
      : graph['4'].inputs?.preserve_source_pulse !== undefined && graph['4'].inputs.preserve_source_pulse !== false
        || metadata?.preserveSourcePulse !== undefined && metadata.preserveSourcePulse !== false)
    || graph['4'].inputs?.duration !== input.videoDuration || graph['4'].inputs?.seed !== input.seed || graph['4'].inputs?.bpm !== input.plan.bpm
    || metadata?.promptFormat !== undefined && metadata.promptFormat !== 'ace-native-v1'
    || graph['4'].inputs?.tags !== expectedCaption
    || graph['2']?.class_type !== 'DualCLIPLoader' || graph['2'].inputs?.clip_name1 !== 'qwen_0.6b_ace15.safetensors'
    || graph['2'].inputs?.clip_name2 !== 'qwen_4b_ace15.safetensors' || graph['2'].inputs?.type !== 'ace'
    || graph['22']?.class_type !== 'ReferenceTimbreAudio' || !link(graph['22'].inputs?.conditioning, '4') || !link(graph['22'].inputs?.latent, '31')
    || graph['5']?.class_type !== 'ConditioningZeroOut' || !link(graph['5'].inputs?.conditioning, '22')
    || graph['30']?.class_type !== 'MupuAcePictureControl' || !link(graph['30'].inputs?.model, '12')
    || graph['12']?.class_type !== 'ModelSamplingAuraFlow' || !link(graph['12'].inputs?.model, '1')
    || graph['1']?.class_type !== 'UNETLoader' || graph['1'].inputs?.unet_name !== 'acestep_v1.5_xl_sft_bf16.safetensors'
    || graph['7']?.class_type !== 'KSampler' || !link(graph['7'].inputs?.model, '30') || !link(graph['7'].inputs?.positive, '22')
    || !link(graph['7'].inputs?.negative, '5') || !link(graph['7'].inputs?.latent_image, '31')
    || graph['7'].inputs?.denoise !== 1 || graph['7'].inputs?.seed !== input.seed
    || graph['8']?.class_type !== 'VAEDecodeAudio' || !link(graph['8'].inputs?.samples, '7') || !link(graph['8'].inputs?.vae, '3')
    || graph['9']?.class_type !== 'SaveAudio' || !link(graph['9'].inputs?.audio, '8')
    || !isDeepStrictEqual(metadata?.revision, revision) || metadata?.denoise !== 1 || metadata?.keyscale !== '' || metadata?.keyscaleDefaulted !== false
    || metadata?.draftSha256 !== input.draftSha256 || metadata?.durationSeconds !== input.videoDuration || metadata?.seed !== input.seed
    || metadata?.coverMethod !== 'source-context-masked-revision' || metadata?.nativeFullCover !== false
    || metadata?.rawSourceContext !== true || metadata?.sourceInitialized !== true
    || metadata?.nativeDurationSeconds !== expected.processingSeconds
    || metadata?.outsidePcmPreservedByModel !== false || metadata?.finalOutsidePcmMustBeCopiedFromOriginal !== true
    || metadata?.officialNativeRepaint !== false) bad();
}

/** Caller must verify the history prompt identity and exact frozen graph hash first. */
function validateAceRevisionAudit({ item, bundle, input, rendered44100Frames } = {}) {
  const expected = expectedRevisionAudit(input, rendered44100Frames);
  if (!expected) return undefined;
  validateAceRevisionGraph(bundle, input);
  const text = item?.outputs?.['31']?.text;
  if (!Array.isArray(text) || text.length !== 1 || typeof text[0] !== 'string' || Buffer.byteLength(text[0]) > 1024 * 1024) invalid();
  let audit;
  try { audit = JSON.parse(text[0]); } catch { invalid(); }
  if (!isDeepStrictEqual(audit, expected)) invalid();
  return expected;
}

function validateAceRevisionCoverage(audit, measurements) {
  if (!audit) return undefined;
  // The ACE decoder emits exactly 1920 stereo 48 kHz frames per 25 Hz latent.
  // A shorter file cannot cover tail repairs; a longer file disagrees with the audited latent.
  const expectedFrames = audit.targetFrames * 1920;
  if (measurements?.sampleRate !== 48000 || measurements?.channels !== 2 || measurements?.frames !== expectedFrames
    || measurements.duration !== expectedFrames / 48000 || measurements.frames < Math.ceil(audit.targetSeconds * 48000)) invalid();
  return { ...audit, sampleRate: 44100, outputSampleRate: 48000, outputChannels: 2,
    outputFrames: expectedFrames, outputDurationSeconds: expectedFrames / 48000,
    targetAudioCovered: true, modelPreservesOutsidePcm: false, finalOutsidePcmMustBeCopiedFromOriginal: true };
}

module.exports = { revisionForInput, expectedRevisionAudit, validateAceRevisionGraph, validateAceRevisionAudit, validateAceRevisionCoverage };
