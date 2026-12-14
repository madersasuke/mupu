'use strict';

const { createHash } = require('node:crypto');
const NATIVE_GENERATE_SHA256 = 'cd85e79620c60e6d7f7b81a6487614de2c48f44a3f9a02980fc1e11ec5b2ac1c';
const hash = text => createHash('sha256').update(text, 'utf8').digest('hex');
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function invalid() {
  const error = new Error('MiniMax 自然结束回执与本次工作流或实际音轨不一致，停止导入。');
  error.code = 'COMPANY_MUSIC_AUDIT_INVALID';
  throw error;
}

/** Caller must first verify the history prompt ID and exact submitted graph hash. */
function validateMinimaxCompletion({ item, bundle, input, measurements } = {}) {
  const node = bundle?.workflow?.['4'];
  // Previously submitted native jobs have no EOS audit. Keep recovery available
  // without promoting their completion status to a verified natural stop.
  if (node?.class_type !== 'MupuMiniMaxMusic3PictureEncode') return undefined;
  const controls = node.inputs;
  const limitPolicy = controls?.limit_policy ?? 'error';
  if (!controls || !input || !UUID.test(input.id || '') || controls.job_id !== input.id
    || !Number.isSafeInteger(input.seed) || input.seed < 0 || controls.seed !== input.seed
    || typeof controls.caption !== 'string' || !controls.caption.trim() || typeof controls.lyrics !== 'string'
    || typeof controls.min_duration !== 'number' || typeof controls.max_duration !== 'number'
    || !Number.isFinite(controls.min_duration) || !Number.isFinite(controls.max_duration)
    || controls.min_duration <= 0 || controls.min_duration > controls.max_duration || controls.max_duration > 300
    || !['error', 'candidate'].includes(limitPolicy)) invalid();
  const minimum = Math.max(1, Math.ceil(controls.min_duration * 25 - 1e-8));
  const maximum = Math.floor(controls.max_duration * 25 + 1e-8);
  if (minimum >= maximum) invalid();
  const text = item?.outputs?.['4']?.text;
  if (!Array.isArray(text) || text.length !== 1 || typeof text[0] !== 'string' || text[0].length > 16_384) invalid();
  let audit;
  try { audit = JSON.parse(text[0]); } catch { invalid(); }
  if (!audit || typeof audit !== 'object' || Array.isArray(audit)
    || audit.type !== 'mupu-minimax-picture-control' || audit.version !== 1
    || audit.jobId !== input.id || audit.seed !== input.seed
    || audit.captionSHA !== hash(controls.caption) || audit.lyricsSHA !== hash(controls.lyrics)
    || audit.nativeGenerateSHA !== NATIVE_GENERATE_SHA256
    || audit.minFrames !== minimum || audit.maxFrames !== maximum
    || !Number.isSafeInteger(audit.actualFrames) || audit.actualFrames < minimum || audit.actualFrames > maximum
    || audit.seconds !== audit.actualFrames / 25
    || controls.limit_policy !== undefined && audit.limitPolicy !== limitPolicy) invalid();
  const naturalEos = audit.stopReason === 'eos';
  if (naturalEos ? audit.actualFrames >= maximum
    : audit.stopReason !== 'limit' || limitPolicy !== 'candidate' || audit.actualFrames !== maximum
      || audit.requiresEndingReview !== true || audit.samplingDiagnostics?.lastToken === audit.samplingDiagnostics?.stopToken
      || !Number.isSafeInteger(audit.samplingDiagnostics?.lastToken) || audit.samplingDiagnostics.stopToken !== 0) invalid();
  // Native DiT latent_length floors AR duration to DAV's 512-sample grid.
  // At 25 AR frames/s and 44100 samples/s, each AR frame represents 1764 samples.
  const audioFrames = Math.floor(audit.actualFrames * 1764 / 512) * 512;
  if (measurements?.sampleRate !== 44100 || measurements?.channels !== 2
    || measurements?.frames !== audioFrames) invalid();
  // Copy only independently checked fields. EOS proves AR termination; it does
  // not establish musical cadence, absence of singing, or a style match.
  return {
    type: 'mupu-minimax-picture-control', version: 1, jobId: input.id, seed: input.seed,
    captionSHA: hash(controls.caption), lyricsSHA: hash(controls.lyrics), nativeGenerateSHA: NATIVE_GENERATE_SHA256,
    minFrames: minimum, maxFrames: maximum, actualFrames: audit.actualFrames,
    stopReason: audit.stopReason, seconds: audit.actualFrames / 25,
    sampleRate: 44100, channels: 2, audioFrames, audioDurationSeconds: audioFrames / 44100,
    naturalEosVerified: naturalEos, musicalEndingVerified: false, requiresEndingReview: !naturalEos,
  };
}

/** Only a graph-bound, explicit native limit is safe to retry as an ending issue. */
function validatedMinimaxDurationFailure({ item, bundle, input } = {}) {
  const node = bundle?.workflow?.['4'], controls = node?.inputs;
  if (input?.provider !== 'minimax-music3' || !UUID.test(input.id || '')
    || node?.class_type !== 'MupuMiniMaxMusic3PictureEncode' || controls?.job_id !== input.id
    || controls.seed !== input.seed || !Number.isSafeInteger(input.seed)
    || typeof controls.caption !== 'string' || typeof controls.lyrics !== 'string'
    || !Number.isFinite(controls.min_duration) || !Number.isFinite(controls.max_duration)
    || controls.min_duration <= 0 || controls.max_duration > 300 || controls.min_duration >= controls.max_duration
    || !Number.isFinite(input.videoDuration) || input.videoDuration <= 0
    || item?.status?.status_str !== 'error' || item.status.completed !== false) return undefined;
  const errors = (item.status.messages || []).filter(entry => Array.isArray(entry) && entry[0] === 'execution_error');
  if (errors.length !== 1) return undefined;
  const error = errors[0][1], prefix = 'MINIMAX_DURATION_LIMIT_WITHOUT_EOS ';
  if (error?.node_id !== '4' || error.node_type !== node.class_type || error.exception_type !== 'RuntimeError'
    || typeof error.exception_message !== 'string' || error.exception_message.length > 16384
    || !error.exception_message.startsWith(prefix)) return undefined;
  let audit;
  try { audit = JSON.parse(error.exception_message.slice(prefix.length)); } catch { return undefined; }
  const minimum = Math.max(1, Math.ceil(controls.min_duration * 25 - 1e-8));
  const maximum = Math.floor(controls.max_duration * 25 + 1e-8);
  if (!audit || audit.type !== 'mupu-minimax-picture-control' || audit.version !== 1
    || audit.jobId !== input.id || audit.seed !== input.seed
    || audit.captionSHA !== hash(controls.caption) || audit.lyricsSHA !== hash(controls.lyrics)
    || audit.nativeGenerateSHA !== NATIVE_GENERATE_SHA256
    || audit.minFrames !== minimum || audit.maxFrames !== maximum || minimum >= maximum
    || audit.actualFrames !== maximum || audit.stopReason !== 'limit' || audit.seconds !== maximum / 25) return undefined;
  return { reason: 'duration-limit-without-eos', targetDurationSeconds: input.videoDuration,
    actualDurationSeconds: audit.seconds, audioAvailable: false };
}

module.exports = { validateMinimaxCompletion, validatedMinimaxDurationFailure, NATIVE_GENERATE_SHA256 };
