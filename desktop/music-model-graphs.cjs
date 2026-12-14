'use strict';

// Pure graph builders. They do not upload, submit, poll, or mutate job state.
const MEDIA_LIMITS = require('../shared/media-limits.cjs');
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ROOTS = ['C', 'C#', 'Db', 'D', 'D#', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'G#', 'Ab', 'A', 'A#', 'Bb', 'B'];
const ACE_KEYS = new Set(['major', 'minor'].flatMap(quality => ROOTS.map(root => `${root} ${quality}`)));
const ACE_MODELS = Object.freeze({
  diffusion: 'acestep_v1.5_xl_sft_bf16.safetensors',
  textEncoder: 'qwen_0.6b_ace15.safetensors',
  musicLm: 'qwen_4b_ace15.safetensors',
  vae: 'ace_1.5_vae.safetensors',
});
const node = (class_type, inputs) => ({ class_type, inputs });

function graphError(message) {
  const error = new Error(message);
  error.code = 'MUSIC_MODEL_GRAPH_INVALID';
  return error;
}

function validateInput(input) {
  if (!input || !UUID.test(input.id || '')) throw graphError('音乐任务标识无效。');
  if (!Number.isFinite(input.videoDuration) || input.videoDuration < 1 || input.videoDuration > (input.mode === 'text' ? MEDIA_LIMITS.maxVideoSeconds : MEDIA_LIMITS.previewDurationLimit('ace-step15xl'))) {
    throw graphError('画面片长需为有效正数；ACE 预演参考最长 600 秒。');
  }
  if (!Number.isSafeInteger(input.seed) || input.seed < 0) throw graphError('音乐任务随机种子无效。');
  if (typeof input.prompt !== 'string' || !input.prompt.trim()) {
    throw graphError('音乐风格提示词为空。');
  }
  if (!input.plan || !Number.isInteger(input.plan.bpm) || input.plan.bpm < 30 || input.plan.bpm > 300) {
    throw graphError('缺少有效的画面配乐速度方案。');
  }
}

function uploadedDraftName(input, uploadedAudio) {
  if (!SHA256.test(input.draftSha256 || '')) throw graphError('缺少完整音乐草稿的 SHA256。');
  const expected = `mupu_cover_${input.id}_${input.draftSha256}.wav`;
  if (!uploadedAudio || uploadedAudio.name !== expected ||
      (uploadedAudio.subfolder !== undefined && uploadedAudio.subfolder !== '') ||
      (uploadedAudio.type !== undefined && uploadedAudio.type !== 'input')) {
    throw graphError('公司音频上传回执与本次完整音乐草稿不一致。');
  }
  return expected;
}

function buildAceSourceGraph({ input, uploadedAudio }) {
  validateInput(input);
  const audioName = uploadedDraftName(input, uploadedAudio);
  // Matches the actual local sketch engine: F-major emotional preset; the
  // remaining presets use D-root minor/modal vocabulary. ABC K:C is notation
  // encoding with explicit accidentals, not the performed sketch's tonality.
  const narrativeMode = input.plan.scoringMode === 'narrative';
  // The source carries one tonic with per-scene modal colour. A global major/
  // minor token would fight that arc; keep the actual source and shared pulse.
  const keyscale = narrativeMode ? '' : input.plan.keyscale ?? (input.plan.style === 'emotional' ? 'F major' : 'D minor');
  const timesignature = String(input.plan.timesignature ?? '4').replace(/\/(?:4|8)$/, '');
  if (!narrativeMode && !ACE_KEYS.has(keyscale)) throw graphError('ACE-Step 调性字段不受当前原生节点支持。');
  if (!['2', '3', '4', '6'].includes(timesignature)) throw graphError('ACE-Step 拍号字段不受当前原生节点支持。');
  const seconds = input.videoDuration;
  // The runner verifies a complete 44.1 kHz draft with this exact frame count.
  // Its encoded source length is floored to the VAE's 25 Hz latent grid.
  const sourceFrames = Math.ceil(seconds * 44100);
  const { caption } = require('./ace-score-caption.cjs').aceScoreCaption(input);
  const workflow = {
    '1': node('UNETLoader', { unet_name: ACE_MODELS.diffusion, weight_dtype: 'default' }),
    '2': node('DualCLIPLoader', { clip_name1: ACE_MODELS.textEncoder, clip_name2: ACE_MODELS.musicLm, type: 'ace', device: 'default' }),
    '3': node('VAELoader', { vae_name: ACE_MODELS.vae }),
    '4': node(narrativeMode ? 'MupuAceRevisionText' : 'TextEncodeAceStepAudio1.5', {
      clip: ['2', 0], tags: caption,
      lyrics: '[Instrumental]', seed: input.seed, bpm: input.plan.bpm, duration: seconds,
      timesignature, language: 'unknown', keyscale, generate_audio_codes: false,
      cfg_scale: 2, temperature: 0.85, top_p: 1, top_k: 0, min_p: 0,
    }),
    '20': node('LoadAudio', { audio: audioName }),
    '21': node('VAEEncodeAudio', { audio: ['20', 0], vae: ['3', 0] }),
    // The task-local control node keeps this full source as raw VAE context.
    // A second reference would replace this source; do not append style audio.
    '22': node('ReferenceTimbreAudio', { conditioning: ['4', 0], latent: ['21', 0] }),
    '5': node('ConditioningZeroOut', { conditioning: ['22', 0] }),
    '12': node('ModelSamplingAuraFlow', { model: ['1', 0], shift: 3, sampling: 'flow' }),
    '30': node('MupuAcePictureControl', { model: ['12', 0] }),
    '7': node('KSampler', {
      model: ['30', 0], seed: input.seed, steps: 50, cfg: 7, sampler_name: 'euler', scheduler: 'simple',
      positive: ['22', 0], negative: ['5', 0], latent_image: ['21', 0], denoise: 0.35,
    }),
    '8': node('VAEDecodeAudio', { samples: ['7', 0], vae: ['3', 0] }),
    '9': node('SaveAudio', { audio: ['8', 0], filename_prefix: `audio/ACEStep15XL/mupu_${input.id}` }),
  };
  return {
    workflow, outputNodeId: '9', referenceKind: 'audio-cover',
    metadata: {
      provider: 'ace-step15xl', model: 'ACE-Step 1.5 XL-SFT', models: { ...ACE_MODELS },
      nativeFullCover: true, coverStrength: 1, coverStrengthAdjustable: false,
      coverStrengthMeaning: 'fraction-of-sampling-steps-with-source-context',
      coverMethod: 'cover-nofsq-source-initialized', rawSourceContext: true, sourceInitialized: true,
      notOfficialCoverNoiseStrength: true,
      sourceAudio: audioName, draftSha256: input.draftSha256, durationSeconds: seconds,
      nativeDurationSeconds: Math.floor(sourceFrames * 25 / 44100) / 25,
      bpm: input.plan.bpm, keyscale, keyscaleDefaulted: !narrativeMode && input.plan.keyscale === undefined, timesignature,
      ...(narrativeMode ? { scoringMode: 'narrative', tonalityFromSource: true } : {}),
      instrumentalConditioning: true, lyrics: '[Instrumental]', generateAudioCodes: false,
      promptFormat: 'ace-native-v1',
      steps: 50, cfg: 7, sampler: 'euler', scheduler: 'simple', shift: 3, denoise: 0.35,
      seed: input.seed, outputSampleRate: 48000,
      timedTextIsSoftGuidance: true, listeningVerified: false,
    },
  };
}

function buildAceStep15XLGraph({ input }) {
  validateInput(input);
  const requestedDuration = input.videoDuration;
  input = require('./music-duration.cjs').forNativeDuration(input, MEDIA_LIMITS.aceNativeSeconds);
  const seconds = input.videoDuration;
  const keyscale = input.plan.keyscale ?? (input.plan.style === 'emotional' ? 'F major' : 'D minor');
  const timesignature = String(input.plan.timesignature ?? '4').replace(/\/(?:4|8)$/, '');
  if (!ACE_KEYS.has(keyscale) || !['2', '3', '4', '6'].includes(timesignature)) throw graphError('ACE-Step 调性或拍号字段不受支持。');
  const { caption, lyrics, structure, policy } = require('./ace-score-caption.cjs').aceScoreCaption(input);
  const workflow = {
    '1': node('UNETLoader', { unet_name: ACE_MODELS.diffusion, weight_dtype: 'default' }),
    '2': node('DualCLIPLoader', { clip_name1: ACE_MODELS.textEncoder, clip_name2: ACE_MODELS.musicLm, type: 'ace', device: 'default' }),
    '3': node('VAELoader', { vae_name: ACE_MODELS.vae }),
    '4': node('TextEncodeAceStepAudio1.5', {
      clip: ['2', 0], tags: caption, lyrics, seed: input.seed,
      bpm: input.plan.bpm, duration: seconds, timesignature, language: 'unknown', keyscale,
      generate_audio_codes: true, cfg_scale: 2, temperature: .85, top_p: .9, top_k: 0, min_p: 0,
    }),
    '5': node('ConditioningZeroOut', { conditioning: ['4', 0] }),
    '6': node('EmptyAceStep1.5LatentAudio', { seconds, batch_size: 1 }),
    '12': node('ModelSamplingAuraFlow', { model: ['1', 0], shift: 3, sampling: 'flow' }),
    '7': node('MupuAcePromptSampler', { model: ['12', 0], positive: ['4', 0], negative: ['5', 0],
      latent_image: ['6', 0], seed: input.seed, steps: 50, cfg: 7, shift: 3 }),
    '8': node('VAEDecodeAudio', { samples: ['7', 0], vae: ['3', 0] }),
    '9': node('SaveAudio', { audio: ['8', 0], filename_prefix: `audio/ACEStep15XL/mupu_${input.id}` }),
  };
  return { workflow, outputNodeId: '9', referenceKind: 'text-timeline', metadata: {
    provider: 'ace-step15xl', model: 'ACE-Step 1.5 XL-SFT', models: { ...ACE_MODELS },
    referenceKind: 'text-timeline', mode: 'text-to-music', audioReferenceConsumed: false,
    structureControl: input.mode === 'text' ? 'picture-plan-text' : 'text-derived-from-existing-score', timbreControl: 'text-prompt',
    durationSeconds: seconds, bpm: input.plan.bpm, keyscale, timesignature,
    requestedVideoDuration: requestedDuration, nativeDurationLimit: MEDIA_LIMITS.aceNativeSeconds,
    instrumentalConditioning: true, lyrics, pictureStructure: structure, generateAudioCodes: true,
    steps: 50, cfg: 7, sampler: 'euler', scheduler: 'shifted-linear', shift: 3,
    guidance: 'velocity-APG', fullNoise: true, sourceInitialized: false,
    promptStylePolicy: policy,
    promptFormat: 'ace-native-v1',
    seed: input.seed, outputSampleRate: 48000, hardTimingControl: false,
    timedTextIsSoftGuidance: true, officialPipelineReplica: false, listeningVerified: false,
  } };
}

/** Source FSQ codes carry composition, without raw audio initialization or a
 * global timbre reference. Codes may retain some source acoustic information;
 * only the explicit timbre paths are removed, not a promise of perfect style.
 */
function buildAcePreviewGraph({ input, uploadedAudio }) {
  validateInput(input);
  const audioName = uploadedDraftName(input, uploadedAudio);
  const bundle = buildAceStep15XLGraph({ input });
  const graph = bundle.workflow;
  graph['4'].inputs.generate_audio_codes = false;
  graph['4'].inputs.lyrics = '[Instrumental]';
  if (input.plan.scoringMode === 'narrative') {
    graph['4'].class_type = 'MupuAceRevisionText';
    graph['4'].inputs.keyscale = '';
  }
  graph['20'] = node('LoadAudio', { audio: audioName });
  graph['21'] = node('VAEEncodeAudio', { audio: ['20', 0], vae: ['3', 0] });
  graph['7'] = node('MupuAceStructuralCover', { model: ['12', 0], positive: ['4', 0], negative: ['5', 0],
    latent_image: ['6', 0], source_latent: ['21', 0], seed: input.seed, steps: 50, cfg: 7, shift: 3 });
  bundle.referenceKind = 'audio-cover';
  Object.assign(bundle.metadata, {
    referenceKind: 'audio-cover', mode: 'audio-cover', audioReferenceConsumed: true,
    sourceAudio: audioName, draftSha256: input.draftSha256,
    structureControl: 'source-audio-fsq-codes', coverMethod: 'semantic-codes-no-timbre-reference',
    timbreControl: 'text-prompt-no-global-audio-timbre', timbreReferenceConsumed: false,
    sourceInitialized: false, fullNoise: true, generateAudioCodes: false,
    audioCodesSource: 'source-audio-fsq', partialSourceTimbreMayRemain: true,
    lyrics: '[Instrumental]', keyscale: graph['4'].inputs.keyscale,
  });
  return bundle;
}

function buildMusicModelGraph({ provider, input, uploadedAudio }) {
  if (provider === 'ace-step15xl') return input?.plan?.revision
    ? require('./ace-revision-graph.cjs').addAceRevisionMask(buildAceSourceGraph({ input, uploadedAudio }), input)
    : input?.mode === 'reference' ? buildAcePreviewGraph({ input, uploadedAudio }) : buildAceStep15XLGraph({ input });
  if (input?.plan?.revision !== undefined) throw graphError('保留原曲适配新版当前使用 ACE 局部补写。');
  if (provider === 'minimax-music3') return require('./minimax-music-graph.cjs').buildMinimaxMusicGraph({ input });
  if (provider === 'stable-audio3') return require('./stable-audio-graph.cjs').buildStableAudioGraph({ input, uploadedAudio });
  throw graphError('该公司音乐模型的节点图尚未接入。');
}

module.exports = { buildMusicModelGraph, buildAceStep15XLGraph, buildAceSourceGraph, buildAcePreviewGraph, ACE_MODELS };
