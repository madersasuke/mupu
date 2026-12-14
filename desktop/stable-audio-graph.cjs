'use strict';

// Picture-structure jobs start at noise. Guided jobs encode the actual preview
// and use partial-noise audio-to-audio. SA3 does not isolate timing from timbre.
const SAMPLE_RATE = 44100;
const LATENT_STRIDE = 4096;
const PROVIDER = 'stable-audio3';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHECKPOINT = 'stable_audio_3_medium.safetensors';
const TEXT_ENCODER = 't5gemma_b_b_ul2.safetensors';
const STEPS = 8;
const DENOISE = 1;
const { stableScoreCaption } = require('./stable-score-caption.cjs');

// Native EmptyLatentAudio rounds to an even 2048-stride length; KSampler then
// adapts its zero latent to SA3's 256 channels / 4096 stride. Match Python's
// nearest-even round, including exact half-grid durations. No audio is padded.
function roundEven(value) {
  const lower = Math.floor(value);
  return value - lower === 0.5 ? lower + lower % 2 : Math.round(value);
}

function buildStableAudioGraph({ input, uploadedAudio } = {}) {
  const requestedDuration = input?.videoDuration;
  input = require('./music-duration.cjs').forNativeDuration(input, require('../shared/media-limits.json').stableNativeSeconds);
  if (!input || !UUID.test(input.id || '')) throw new Error('Stable Audio 3 任务 ID 无效。');
  const duration = input.videoDuration;
  if (!Number.isFinite(duration) || duration < 1 || duration > 380) {
    throw new Error('Stable Audio 3 视频长度须为 1–380 秒。');
  }
  if (typeof input.prompt !== 'string' || !input.prompt.trim()) {
    throw new Error('Stable Audio 3 器乐提示词无效。');
  }
  const seed = input.seed ?? 20261024;
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error('Stable Audio 3 种子无效。');
  const guided = input.mode === 'reference';
  const audioName = `mupu_cover_${input.id}_${input.draftSha256}.wav`;
  if (guided && (!/^[a-f0-9]{64}$/.test(input.draftSha256 || '') || uploadedAudio?.name !== audioName
    || uploadedAudio.subfolder !== undefined && uploadedAudio.subfolder !== ''
    || uploadedAudio.type !== undefined && uploadedAudio.type !== 'input')) throw new Error('Stable Audio 3 预演音频上传回执与本次任务不一致。');
  // Official examples use .4-.6 for timbre/style changes retaining source
  // material. At 1.0 the source is entirely discarded, so never use 1 for A2A.
  const denoise = guided ? .55 : DENOISE;
  const outputSamples = Math.max(1, roundEven(duration * SAMPLE_RATE / LATENT_STRIDE)) * LATENT_STRIDE;
  const prompt = stableScoreCaption(input);
  const node = (class_type, inputs) => ({ class_type, inputs });
  const workflow = {
    '1': node('CheckpointLoaderSimple', { ckpt_name: CHECKPOINT }),
    '2': node('CLIPLoader', { clip_name: TEXT_ENCODER, type: 'stable_audio', device: 'default' }),
    '3': node('CLIPTextEncode', { clip: ['2', 0], text: prompt }),
    '4': node('CLIPTextEncode', { clip: ['2', 0], text: '' }),
    '5': node('ConditioningStableAudio', {
      positive: ['3', 0], negative: ['4', 0], seconds_start: 0, seconds_total: duration,
    }),
    '6': node('EmptyLatentAudio', { seconds: duration, batch_size: 1 }),
  };
  if (guided) {
    workflow['20'] = node('LoadAudio', { audio: audioName });
    workflow['21'] = node('VAEEncodeAudio', { audio: ['20', 0], vae: ['1', 2] });
    delete workflow['6'];
  }
  workflow['10'] = node('KSampler', {
    model: ['1', 0], seed, steps: STEPS, cfg: 1, sampler_name: 'lcm', scheduler: 'simple',
    positive: ['5', 0], negative: ['5', 1], latent_image: [guided ? '21' : '6', 0], denoise,
  });
  workflow['11'] = node('VAEDecodeAudio', { samples: ['10', 0], vae: ['1', 2] });
  workflow['12'] = node('SaveAudio', {
    audio: ['11', 0], filename_prefix: `audio/Mupu/${PROVIDER}/mupu_${input.id}`,
  });
  return {
    workflow,
    outputNodeId: '12',
    referenceKind: guided ? 'audio-cover' : 'text-timeline',
    metadata: {
      provider: PROVIDER, model: CHECKPOINT, textEncoder: TEXT_ENCODER,
      referenceKind: guided ? 'audio-cover' : 'text-timeline', mode: guided ? 'audio-to-audio' : 'text-to-audio', instrumental: true,
      audioReferenceConsumed: guided, structureControl: guided ? 'source-audio-initial-latent' : 'picture-plan-text',
      ...(guided ? { sourceAudio: audioName, draftSha256: input.draftSha256 } : {}),
      hardTimingControl: false, timbreControl: guided ? 'text-prompt-with-partial-source-influence' : 'text-prompt',
      sampleRate: SAMPLE_RATE, channels: 2, targetDuration: duration,
      requestedVideoDuration: requestedDuration, nativeDurationLimit: 285,
      nativeLatentStride: LATENT_STRIDE, expectedRawSamples: outputSamples,
      expectedRawDuration: outputSamples / SAMPLE_RATE,
      nativeDenoise: denoise, steps: STEPS, cfg: 1, sampler: 'lcm', scheduler: 'simple', seed,
      durationPolicy: 'preserve-raw-audio-for-existing-fit-and-ending-audit',
      timingConstraint: guided ? 'audio-to-audio-not-hard-timestamp-control' : 'text-timeline-soft-guidance-not-hard-timestamp-control',
    },
  };
}

module.exports = { buildStableAudioGraph };
