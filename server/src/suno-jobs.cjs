const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { createHash, randomUUID } = require('node:crypto');
const { parsePcm16Wav } = require('./wav-duration.cjs');
const { checkedArrangement } = require('./narrative-arrangement.cjs');
const { validateRevisionPlan } = require('../../desktop/ace-revision-graph.cjs');
const { NATIVE_GENERATE_SHA256: MINIMAX_NATIVE_GENERATE_SHA256 } = require('../../desktop/minimax-completion.cjs');

const MEDIA_LIMITS = require('../../shared/media-limits.cjs');
const MAX_REFERENCE = MEDIA_LIMITS.maxReferenceBytes;
const MAX_AUDIO = MEDIA_LIMITS.maxGeneratedAudioBytes;
const MAX_SCORE = 256 * 1024;
const MAX_PLAN = MEDIA_LIMITS.maxPlanBytes;
const MAX_FORM = MAX_REFERENCE + MAX_SCORE + MAX_PLAN + 64 * 1024;
const ID = /^[a-f0-9-]{36}$/;
const MODES = new Set(['prompt-only', 'arrange-draft', 'text', 'infill']);
const SUNO_SERIAL_NO = /^[a-zA-Z0-9_-]{1,200}$/;
const INFILL_VOCAL_RE = /人声|唱歌|歌词|主唱|合唱|男声|女声|饶舌|说唱|\b(?:vocal|vocals|sing|singer|singing|lyrics|rap|choir)\b/i;
const INFILL_VOCAL_NEGATION_RE = /\b(?:no|without|zero|non)[-\s]+(?:vocal|vocals|sing|singer|singing|lyrics|rap|choir)\b(?:\s*(?:,|or|and|\/)\s*(?:(?:no|without)\s+)?(?:vocal|vocals|sing|singer|singing|lyrics|rap|choir)\b)*|不(?:含|要|带|加|用)(?:人声|唱歌|歌词|主唱|合唱|男声|女声|饶舌|说唱)|无(?:人声|唱歌|歌词|主唱|合唱|男声|女声|饶舌|说唱)/gi;
function hasInfillVocalRequest(text) {
  return INFILL_VOCAL_RE.test(String(text || '').replace(INFILL_VOCAL_NEGATION_RE, ' '));
}
const COMPANY_MODELS = { 'ace-step15xl': { name: 'ACE-Step 1.5 XL', referenceKind: 'audio-cover' },
  'stable-audio3': { name: 'Stable Audio 3', referenceKind: 'text-timeline' },
  'minimax-music3': { name: 'MiniMax Music 3', referenceKind: 'text-timeline' } };
const PROVIDERS = new Set(['suno', 'yue2', ...Object.keys(COMPANY_MODELS)]);
const REQUEST_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
let state;
const pendingSaves = new Map();

class SunoUnknownError extends Error {
  constructor(message = 'Suno 提交结果尚未确认，请在网页核对原任务。') {
    super(message);
    this.name = 'SunoUnknownError';
    this.code = 'UNKNOWN_SUBMISSION';
  }
}

class SunoApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function response(value, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff' } });
}

function safeText(value, limit) {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, limit) : '';
}

function isLocalAbsolutePath(value) {
  return typeof value === 'string' && path.isAbsolute(value) && !/^[\\/]{2}/.test(value);
}

function providerOf(job) { return job.provider || 'suno'; }
// Old reference-mode Stable/MiniMax jobs used a text fallback; keep their
// receipts recoverable without advertising audio conditioning to new clients.
const referenceDurationLimit = provider => MEDIA_LIMITS.previewDurationLimit(provider) || MEDIA_LIMITS.nativeDurationLimit(provider);
function isCompany(job) { return Object.hasOwn(COMPANY_MODELS, providerOf(job)); }
function isStructureText(job) { return PROVIDERS.has(providerOf(job)) && job.mode === 'text'; }
function isSunoInfill(job) { return providerOf(job) === 'suno' && job.mode === 'infill'; }

async function resolveSunoCandidateSerialNo(job, candidateIndex = 0) {
  if (!job || providerOf(job) !== 'suno') return undefined;
  const direct = job.audioCandidates?.[candidateIndex]?.serialNo;
  if (typeof direct === 'string' && SUNO_SERIAL_NO.test(direct)) return direct;
  try {
    const raw = await fs.readFile(path.join(job.workDir, 'skill-receipt.json'), 'utf8');
    const receipt = JSON.parse(raw);
    const fromTaskIds = receipt?.taskIds?.[candidateIndex] ?? receipt?.taskIds?.[0];
    if (typeof fromTaskIds === 'string' && SUNO_SERIAL_NO.test(fromTaskIds)) return fromTaskIds;
  } catch { /* Browser-mode jobs may not have skill-receipt.json */ }
  if (typeof job.receipt?.taskId === 'string' && SUNO_SERIAL_NO.test(job.receipt.taskId)) return job.receipt.taskId;
  return undefined;
}
const canonicalPlan = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
function companyInputBinding(job) {
  return isStructureText(job) ? { inputKind: 'picture-structure', planSha256: job.planSha256, scoreSha256: job.scoreSha256 }
    : { draftSha256: job.draftSha256, scoreSha256: job.scoreSha256, sourceAbcSha256: job.inputSha256 };
}
function matchesCompanyInput(value, job) {
  if (isStructureText(job) && ['draftSha256', 'sourceAbcSha256', 'abcSha256'].some(key => Object.hasOwn(value, key))) return false;
  return Object.entries(companyInputBinding(job)).every(([key, expected]) => key === 'inputKind'
    ? value[key] === expected : /^[a-f0-9]{64}$/.test(expected || '') && value[key] === expected);
}
function providerName(job) { return COMPANY_MODELS[providerOf(job)]?.name || (providerOf(job) === 'yue2' ? 'YuE2' : 'Suno'); }
function yueFailureReason(error) {
  const reason = typeof error?.publicMessage === 'string' ? error.publicMessage : error?.message;
  return safeText(reason, 1000)
    .replace(/https?:\/\/[^\s<>"']+/gi, '[服务地址]')
    .replace(/\b[A-Za-z]:[\\/][^\s<>"']*/g, '[本机路径]')
    .replace(/\\\\[^\s<>"']+/g, '[共享路径]')
    .replace(/\b(?:Bearer\s+)[A-Za-z0-9_.-]+/gi, 'Bearer [已隐藏]')
    .replace(/((?:api[_-]?key|token|password|secret)["']?\s*[:=]\s*["']?)[^\s,"';]+/gi, '$1[已隐藏]')
    .slice(0, 220);
}
function providerEnabled(provider, mode) {
  if (Object.hasOwn(COMPANY_MODELS, provider)) return typeof state.runCompanyMusicJob === 'function' && ['reference', 'text'].includes(mode);
  return provider === 'yue2'
    ? state.yueAvailable && (mode === 'score' || mode === 'text' && state.yueMetadata.transport === 'authenticated-http')
    : provider === 'suno' && state.supportedModes.has(mode || 'prompt-only');
}

function musicCapabilities() {
  return {
    providers: [
      { id: 'suno', name: 'Suno 网页', configured: Boolean(state?.runJob), available: Boolean(state?.runJob), modes: state ? [...state.supportedModes] : [], maxPreviewSeconds: MEDIA_LIMITS.previewDurationLimit('suno') },
      { id: 'yue2', name: 'YuE2 公司主机', configured: typeof state?.runYueJob === 'function', available: Boolean(state?.yueAvailable), modes: state?.yueMetadata.transport === 'authenticated-http' ? ['score', 'text'] : ['score'],
        model: state?.yueMetadata.model || 'YuE2', network: state?.yueMetadata.network || 'company-host', transport: state?.yueMetadata.transport || 'windows-direct', input: 'native-abc', maxVideoSeconds: MEDIA_LIMITS.maxVideoSeconds, maxPreviewSeconds: MEDIA_LIMITS.previewDurationLimit('yue2') },
      ...Object.entries(COMPANY_MODELS).map(([id, model]) => ({ id, name: model.name, model: model.name,
        configured: typeof state?.runCompanyMusicJob === 'function', available: typeof state?.runCompanyMusicJob === 'function',
        modes: ['minimax-music3','stable-audio3'].includes(id) ? ['text'] : ['reference', 'text'], network: 'company-host', transport: 'authenticated-http', input: model.referenceKind, maxVideoSeconds: MEDIA_LIMITS.maxVideoSeconds, maxPreviewSeconds: MEDIA_LIMITS.previewDurationLimit(id) })),
    ],
  };
}

function inputFingerprint({ provider = 'suno', mode = 'prompt-only', projectId, videoDuration, prompt, inputSha256, scoreSha256, seed, draftSha256, planSha256 }) {
  return createHash('sha256').update(provider).update('\0').update(mode).update('\0').update(projectId).update('\0')
    .update(String(videoDuration)).update('\0').update(prompt.trim()).update('\0').update(inputSha256).update('\0')
    .update(mode === 'prompt-only' ? '' : scoreSha256 || '')
    .update(provider === 'yue2' ? `\0${seed ?? ''}` : '')
    .update(provider === 'yue2' && draftSha256 ? `\0cover\0${draftSha256}` : '')
    .update(mode === 'text' ? `\0picture-structure\0${seed}\0${planSha256}`
      : mode === 'infill' ? `\0suno-infill\0${inputSha256}`
      : Object.hasOwn(COMPANY_MODELS, provider) ? `\0reference\0${seed}\0${draftSha256}\0${planSha256}` : '').digest('hex');
}

function validatedMusicPlan(raw, videoDuration) {
  const bad = () => { throw new SunoApiError(400, 'INVALID_MUSIC_PLAN', '画面配乐方案格式、时间范围或大小无效，请重新分析视频。'); };
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_PLAN) bad();
  let value;
  try { value = JSON.parse(raw); } catch { bad(); }
  const object = (item, keys) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.getPrototypeOf(item) !== Object.prototype
      || Object.keys(item).some(key => !keys.includes(key))) bad();
  };
  const text = (item, max) => { if (typeof item !== 'string' || item.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(item)) bad(); return item; };
  const number = (item, min, max) => { if (!Number.isFinite(item) || item < min || item > max) bad(); return item; };
  const list = (item, max, map) => { if (!Array.isArray(item) || item.length > max) bad(); return item.map(map); };
  const when = item => number(item, 0, videoDuration + 0.05);
  object(value, ['version', 'bpm', 'style', 'musicProfile', 'cues', 'hitPoints', 'motionGuide', 'keyscale', 'timesignature', 'styleNote', 'revision', 'scoringMode', 'endingRetry']);
  if (value.endingRetry !== undefined && value.endingRetry !== true) bad();
  if (value.scoringMode !== undefined && value.scoringMode !== 'narrative') bad();
  const narrativeMode = value.scoringMode === 'narrative';
  const narrative = item => {
    object(item, ['mood', 'tension', 'transition', 'arrangement']);
    if (!['joyful', 'suspenseful', 'heroic', 'sad', 'calm', 'ominous', 'resolved', 'neutral'].includes(item.mood)
      || !['gradual', 'sudden'].includes(item.transition)) bad();
    const arrangement = item.arrangement === undefined ? undefined : checkedArrangement(item.arrangement);
    if (arrangement === null) bad();
    return { mood: item.mood, tension: number(item.tension, 0, 100), transition: item.transition, ...(arrangement ? { arrangement } : {}) };
  };
  if (value.version !== 1 || !Number.isInteger(value.bpm)) bad();
  object(value.musicProfile, ['stylePrompt', 'instruments', 'mood', 'avoid']);
  object(value.motionGuide, ['sourceSha256', 'videoDuration', 'intervalSeconds', 'points']);
  if (!/^[a-f0-9]{64}$/.test(value.motionGuide.sourceSha256 || '')
    || Math.abs(number(value.motionGuide.videoDuration, 1, MEDIA_LIMITS.maxVideoSeconds) - videoDuration) > 0.05) bad();
  const strings = items => list(items, Infinity, item => text(item, Infinity));
  let previousEnd = 0, previousPoint = -1;
  const plan = { version: 1, bpm: number(value.bpm, 30, 300), style: text(value.style, 300),
    musicProfile: { stylePrompt: text(value.musicProfile.stylePrompt, Infinity), instruments: strings(value.musicProfile.instruments),
      mood: strings(value.musicProfile.mood), avoid: strings(value.musicProfile.avoid) },
    cues: list(value.cues, Infinity, cue => {
      object(cue, ['start', 'end', 'label', 'emotion', 'energy', 'description', ...(narrativeMode ? ['narrative'] : [])]);
      const start = when(cue.start), end = when(cue.end);
      if (end <= start || start < previousEnd - 0.001) bad();
      if (narrativeMode && Math.abs(start - previousEnd) > .02) bad();
      previousEnd = end;
      return { start, end, label: text(cue.label, Infinity), emotion: text(cue.emotion, Infinity), energy: number(cue.energy, 0, 100),
        ...(cue.description !== undefined ? { description: text(cue.description, Infinity) } : {}), ...(narrativeMode ? { narrative: narrative(cue.narrative) } : {}) };
    }),
    hitPoints: list(value.hitPoints, Infinity, when),
    motionGuide: { sourceSha256: value.motionGuide.sourceSha256, videoDuration: value.motionGuide.videoDuration,
      intervalSeconds: number(value.motionGuide.intervalSeconds, 0.01, MEDIA_LIMITS.maxVideoSeconds), points: list(value.motionGuide.points, MEDIA_LIMITS.maxMotionPoints, point => {
        object(point, ['time', 'energy']); const time = when(point.time);
        if (time <= previousPoint) bad(); previousPoint = time;
        return { time, energy: number(point.energy, 0, 1) };
      }) },
    ...(value.keyscale !== undefined ? { keyscale: text(value.keyscale, 80) } : {}),
    ...(value.timesignature !== undefined ? { timesignature: text(value.timesignature, 20) } : {}),
    ...(value.styleNote !== undefined ? { styleNote: text(value.styleNote, Infinity) } : {}),
    ...(narrativeMode ? { scoringMode: 'narrative' } : {}),
    ...(value.endingRetry === true ? { endingRetry: true } : {}) };
  if (narrativeMode && Math.abs(previousEnd - videoDuration) > .02) bad();
  if (value.revision !== undefined) {
    try { plan.revision = validateRevisionPlan(value.revision, videoDuration); } catch { bad(); }
  }
  if (!plan.cues.length || !plan.motionGuide.points.length || Buffer.byteLength(JSON.stringify(plan), 'utf8') > MAX_PLAN) bad();
  return plan;
}

function validatedReferenceAudit(value, job) {
  const bad = () => { throw new SunoUnknownError(`${providerName(job)} 的参考输入回执与本任务不匹配，已停止保存结果。`); };
  const model = COMPANY_MODELS[providerOf(job)] || (providerOf(job) === 'yue2' && isStructureText(job) ? { referenceKind: 'text-timeline' } : undefined);
  const text = isStructureText(job);
  const kinds = text ? ['text-timeline'] : ['ace-step15xl', 'stable-audio3'].includes(providerOf(job)) ? ['text-timeline', 'audio-cover'] : [model?.referenceKind];
  if (!model || !value || typeof value !== 'object' || Array.isArray(value) || value.jobId !== job.id
    || value.provider !== job.provider || !kinds.includes(value.referenceKind)
    || value.audioReferenceConsumed !== (value.referenceKind === 'audio-cover')
    || typeof value.promptId !== 'string' || !REQUEST_ID.test(value.promptId)
    || !Number.isFinite(value.sourceDurationSeconds) || value.sourceDurationSeconds < 1 || value.sourceDurationSeconds > MEDIA_LIMITS.maxVideoSeconds
    || !text && (!Number.isFinite(job.verifiedDuration) || Math.abs(value.sourceDurationSeconds - job.verifiedDuration) > 0.05)
    || Math.abs(value.sourceDurationSeconds - job.videoDuration) > 0.05
    || !Number.isFinite(value.outputDurationSeconds) || value.outputDurationSeconds <= 0 || value.outputDurationSeconds > MEDIA_LIMITS.nativeDurationLimit(providerOf(job)) + 2) bad();
  const expected = companyInputBinding(job);
  if (!matchesCompanyInput(value, job)) bad();
  if (text && (job.attempted !== true || job.receipt?.id !== job.id || job.receipt?.provider !== job.provider
    || value.promptId !== job.receipt.promptId || value.graphSha256 !== job.receipt.graphSha256)) bad();
  if (typeof value.graphSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.graphSha256)) bad();
  if (value.previewControl !== undefined && (value.previewControl !== 'semantic-codes-without-timbre'
    || job.provider !== 'ace-step15xl' || job.mode !== 'reference' || job.plan?.revision
    || value.referenceKind !== 'audio-cover' || value.audioReferenceConsumed !== true)) bad();
  return { jobId: job.id, provider: job.provider, referenceKind: value.referenceKind, ...expected,
    graphSha256: value.graphSha256, promptId: value.promptId, sourceDurationSeconds: value.sourceDurationSeconds,
    outputDurationSeconds: value.outputDurationSeconds, audioReferenceConsumed: value.audioReferenceConsumed,
    ...(value.previewControl ? { previewControl: value.previewControl } : {}) };
}

function isYueCover(job) { return providerOf(job) === 'yue2' && job.draftSha256 !== undefined; }

function validatedSunoStructureAudit(value, job) {
  const expected = { jobId: job.id, provider: 'suno', inputKind: 'picture-structure', planSha256: job.planSha256,
    scoreSha256: job.scoreSha256, promptSha256: createHash('sha256').update(job.prompt).digest('hex') };
  const receipt = job.receipt;
  if (!isStructureText(job) || providerOf(job) !== 'suno' || !value || typeof value !== 'object'
    || job.attempted !== true || receipt?.id !== job.id || receipt?.provider !== 'suno'
    || !REQUEST_ID.test(value.generationAttemptId || '') || value.generationAttemptId !== receipt.generationAttemptId
    || value.promptSha256 !== receipt.promptSha256 || value.planSha256 !== receipt.planSha256
    || value.scoreSha256 !== receipt.scoreSha256 || value.instrumentalEnabled !== true || value.audioReferenceConsumed !== false
    || ['draftSha256', 'sourceAbcSha256', 'abcSha256'].some(key => Object.hasOwn(value, key))
    || Object.entries(expected).some(([key, field]) => value[key] !== field)) {
    throw new SunoUnknownError('Suno 画面结构、纯音乐开关或唯一生成回执无法核对，已停止保存结果。');
  }
  return { ...expected, generationAttemptId: value.generationAttemptId, instrumentalEnabled: true, audioReferenceConsumed: false };
}

function validatedTextYueAudit(value) {
  if (!value || typeof value.truncated !== 'boolean' || !Number.isSafeInteger(value.frames) || value.frames <= 0
    || !Number.isFinite(value.durationSeconds) || value.durationSeconds <= 0 || value.durationSeconds > MEDIA_LIMITS.yueNativeSeconds
    || !/^[a-f0-9]{64}$/.test(value.abcSha256 || '') || !/^[a-f0-9]{64}$/.test(value.generatedAbcSha256 || '')) {
    throw new SunoUnknownError('YuE2 自生成器乐乐谱或生成完整性回执无法核对。');
  }
  return { truncated: value.truncated, frames: value.frames, durationSeconds: value.durationSeconds,
    abcSha256: value.abcSha256, generatedAbcSha256: value.generatedAbcSha256 };
}

function validatedCoverAudit(value, job, scoreAbc) {
  const bad = () => { throw new SunoUnknownError('YuE2 Cover 转谱回执与本次草稿、乐谱或时长不匹配，已停止保存结果。'); };
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.jobId !== job.id
    || value.instrumentalOnlyVerified !== true || value.melodyPreserved !== true
    || typeof scoreAbc !== 'string' || !scoreAbc.trim() || Buffer.byteLength(scoreAbc, 'utf8') > MAX_SCORE
    || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(scoreAbc)
    || !Number.isFinite(value.sourceDurationSeconds) || value.sourceDurationSeconds < 1 || value.sourceDurationSeconds > MEDIA_LIMITS.maxVideoSeconds
    || !Number.isFinite(job.verifiedDuration) || Math.abs(value.sourceDurationSeconds - job.verifiedDuration) > 0.05
    || Math.abs(value.sourceDurationSeconds - job.videoDuration) > 0.05
    || !Number.isFinite(value.scoreDurationSeconds) || value.scoreDurationSeconds <= 0 || value.scoreDurationSeconds > MEDIA_LIMITS.yueNativeSeconds + 10) bad();
  const expected = { draftSha256: job.draftSha256, scoreSha256: job.scoreSha256, sourceAbcSha256: job.inputSha256,
    abcSha256: createHash('sha256').update(scoreAbc).digest('hex') };
  for (const [key, hash] of Object.entries(expected)) {
    if (typeof value[key] !== 'string' || !/^[a-f0-9]{64}$/i.test(value[key]) || value[key].toLowerCase() !== hash) bad();
  }
  return { jobId: job.id, ...expected, sourceDurationSeconds: value.sourceDurationSeconds,
    scoreDurationSeconds: value.scoreDurationSeconds, instrumentalOnlyVerified: true, melodyPreserved: true };
}

async function readJobFile(job, filename, maximum) {
  const file = path.join(job.workDir, filename);
  const info = await fs.lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || !info.size || info.size > maximum) throw new Error(`${providerName(job)} 已保存输入文件无法核对。`);
  return fs.readFile(file);
}

function validateCoverDraft(bytes, videoDuration, provider = 'yue2') {
  let wav;
  try { wav = parsePcm16Wav(bytes); }
  catch { throw new SunoApiError(415, 'WAV_REQUIRED', '上传音频必须是可读取的 16-bit PCM WAV。'); }
  const maximum = referenceDurationLimit(provider);
  if (wav.durationSeconds < 1 || wav.durationSeconds > maximum) throw new SunoApiError(422, 'DRAFT_DURATION_OUT_OF_RANGE', `完整音乐草稿必须在 1 到 ${maximum} 秒之间。`);
  if (Math.abs(wav.durationSeconds - videoDuration) > Math.max(0.05, 2 / wav.sampleRate)) throw new SunoApiError(422, 'DRAFT_DURATION_MISMATCH', '上传音频时长与目标视频不一致，请重新生成 WAV。');
  return wav.durationSeconds;
}

async function readYueInputs(job) {
  const source = await readJobFile(job, 'score.abc', MAX_SCORE);
  if (createHash('sha256').update(source).digest('hex') !== job.inputSha256) throw new Error(`${providerName(job)} 已保存来源乐谱校验失败。`);
  if (isYueCover(job) || isCompany(job)) {
    const draft = await readJobFile(job, 'draft-song.wav', MAX_REFERENCE);
    if (createHash('sha256').update(draft).digest('hex') !== job.draftSha256) throw new Error(`${providerName(job)} 已保存音乐草稿校验失败。`);
    const duration = validateCoverDraft(draft, job.videoDuration, providerOf(job));
    if (!Number.isFinite(job.verifiedDuration) || Math.abs(duration - job.verifiedDuration) > 0.05) throw new Error(`${providerName(job)} 已保存音乐草稿时长校验失败。`);
  }
  return source.toString('utf8');
}

async function readCompanyPlan(job) {
  const bytes = await readJobFile(job, 'music-plan.json', MAX_PLAN);
  const plan = validatedMusicPlan(bytes.toString('utf8'), job.videoDuration);
  if (createHash('sha256').update(isStructureText(job) ? canonicalPlan(plan) : JSON.stringify(plan)).digest('hex') !== job.planSha256
    || isStructureText(job) && (job.inputKind !== 'picture-structure' || job.inputSha256 !== job.planSha256 || plan.revision !== undefined
      || ['draftSha256', 'draftSeed', 'abcSha256', 'sourceAbcSha256'].some(key => Object.hasOwn(job, key)))) throw new Error('已保存画面配乐方案校验失败。');
  return plan;
}

async function storePerformedScore(job, scoreAbc) {
  const temporary = path.join(job.workDir, `.performed-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, scoreAbc, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, path.join(job.workDir, 'performed-score.abc'));
  } finally {
    await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

function validatedGenerationAudit(value, job, coverAudit) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || typeof value.truncated !== 'boolean' || !Number.isSafeInteger(value.frames) || value.frames <= 0
    || !Number.isFinite(value.durationSeconds) || value.durationSeconds <= 0 || value.durationSeconds > MEDIA_LIMITS.yueNativeSeconds
    || typeof value.abcSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(value.abcSha256)
    || value.abcSha256.toLowerCase() !== (isYueCover(job) ? coverAudit?.abcSha256 : job.inputSha256)) {
    throw new SunoUnknownError('YuE2 缺少与本次乐谱匹配的原生生成审计，无法确认是否触发生成时长上限。');
  }
  return { truncated: value.truncated, frames: value.frames, durationSeconds: value.durationSeconds, abcSha256: value.abcSha256.toLowerCase() };
}

function validatedDurationFailure(value, job) {
  if (providerOf(job) !== 'minimax-music3' || !['reference', 'text'].includes(job.mode) || job.attempted !== true
    || !value || typeof value !== 'object' || Array.isArray(value)
    || value.jobId !== job.id || value.provider !== job.provider || value.reason !== 'duration-limit-without-eos'
    || !REQUEST_ID.test(value.promptId || '') || job.receipt?.id !== job.id || job.receipt?.provider !== job.provider
    || value.promptId !== job.receipt.promptId || value.graphSha256 !== job.receipt.graphSha256
    || !Number.isFinite(job.videoDuration) || job.videoDuration < 1 || job.videoDuration > (isStructureText(job) ? MEDIA_LIMITS.maxVideoSeconds : referenceDurationLimit(providerOf(job)))
    || !Number.isFinite(value.targetDurationSeconds) || Math.abs(value.targetDurationSeconds - job.videoDuration) > 0.05
    || !Number.isFinite(value.actualDurationSeconds) || value.actualDurationSeconds <= 0 || value.actualDurationSeconds > 600) return undefined;
  const expected = companyInputBinding(job);
  if (!matchesCompanyInput(value, job)) return undefined;
  if (!/^[a-f0-9]{64}$/.test(value.graphSha256 || '')) return undefined;
  return { jobId: job.id, provider: job.provider, ...expected, promptId: value.promptId, graphSha256: value.graphSha256,
    targetDurationSeconds: value.targetDurationSeconds, actualDurationSeconds: value.actualDurationSeconds, reason: value.reason };
}

function validatedCompletionAudit(value, job) {
  const bad = () => { throw new SunoUnknownError('MiniMax 结束回执与本次任务、参考来源或音频长度不一致，已停止保存候选。'); };
  const reference = job.referenceAudit;
  if (providerOf(job) !== 'minimax-music3' || !value || typeof value !== 'object' || Array.isArray(value)
    || !reference || value.type !== 'mupu-minimax-picture-control' || value.version !== 1
    || value.provider !== job.provider || value.jobId !== job.id || value.seed !== job.seed
    || !Number.isSafeInteger(value.seed) || value.seed < 0 || value.seed > 2147483647
    || value.promptId !== reference.promptId || value.graphSha256 !== reference.graphSha256
    || !matchesCompanyInput(value, job)
    || !/^[a-f0-9]{64}$/.test(value.captionSHA || '') || !/^[a-f0-9]{64}$/.test(value.lyricsSHA || '')
    || value.nativeGenerateSHA !== MINIMAX_NATIVE_GENERATE_SHA256
    || !Number.isSafeInteger(value.minFrames) || !Number.isSafeInteger(value.maxFrames)
    || value.minFrames < 1 || value.minFrames >= value.maxFrames || value.maxFrames > MEDIA_LIMITS.minimaxNativeSeconds * 25
    || !Number.isSafeInteger(value.actualFrames) || value.actualFrames < value.minFrames || value.actualFrames > value.maxFrames
    || value.seconds !== value.actualFrames / 25 || value.sampleRate !== 44100 || value.channels !== 2
    || value.musicalEndingVerified !== false) bad();
  const limit = value.stopReason === 'limit';
  if (!['eos', 'limit'].includes(value.stopReason) || value.naturalEosVerified !== !limit
    || (value.requiresEndingReview === undefined ? false : value.requiresEndingReview) !== limit
    || (limit ? value.actualFrames !== value.maxFrames : value.actualFrames >= value.maxFrames)) bad();
  const audioFrames = Math.floor(value.actualFrames * 1764 / 512) * 512;
  if (value.audioFrames !== audioFrames || value.audioDurationSeconds !== audioFrames / 44100
    || Math.abs(value.audioDurationSeconds - reference.outputDurationSeconds) > .000001) bad();
  return { type: value.type, version: 1, jobId: job.id, provider: job.provider, seed: value.seed,
    captionSHA: value.captionSHA, lyricsSHA: value.lyricsSHA, nativeGenerateSHA: value.nativeGenerateSHA,
    minFrames: value.minFrames, maxFrames: value.maxFrames, actualFrames: value.actualFrames,
    stopReason: value.stopReason, seconds: value.seconds, sampleRate: 44100, channels: 2, audioFrames,
    audioDurationSeconds: value.audioDurationSeconds, naturalEosVerified: !limit, musicalEndingVerified: false, requiresEndingReview: limit,
    promptId: reference.promptId, graphSha256: reference.graphSha256, ...companyInputBinding(job) };
}

function nativeWholeMetadata(value) {
  if (value?.nativeWholeSong !== true || !['concat', 'concat_infilling'].includes(value.providerType)
      || typeof value.sourceSerialNo !== 'string' || !SUNO_SERIAL_NO.test(value.sourceSerialNo)
      || typeof value.serialNo !== 'string' || !SUNO_SERIAL_NO.test(value.serialNo)
      || value.sourceSerialNo === value.serialNo) return undefined;
  return { nativeWholeSong: true, sourceSerialNo: value.sourceSerialNo, providerType: value.providerType };
}

function publicJob(job) {
  const candidateMetadata = isSunoInfill(job) && job.status === 'completed'
    ? job.audioCandidates?.map(candidate => nativeWholeMetadata(candidate) || {}) : undefined;
  return {
    id: job.id,
    provider: providerOf(job),
    status: job.status,
    mode: job.mode || 'prompt-only',
    ...(Number.isFinite(job.videoDuration) ? { videoDuration: job.videoDuration } : {}),
    ...(Number.isFinite(job.verifiedDuration) ? { verifiedDuration: job.verifiedDuration } : {}),
    ...((job.mode === 'arrange-draft' || isYueCover(job) || isCompany(job)) && job.draftSha256 ? { draftSha256: job.draftSha256 } : {}),
    ...(['arrange-draft', 'score', 'reference', 'text', 'infill'].includes(job.mode) && job.scoreSha256 ? { scoreSha256: job.scoreSha256 } : {}),
    ...(isSunoInfill(job) ? {
      ...(job.sourceJobId ? { sourceJobId: job.sourceJobId } : {}),
      candidateIndex: job.candidateIndex ?? 0,
      ...(job.continueSerialNo ? { continueSerialNo: job.continueSerialNo } : {}),
      baseAudioSha256: job.baseAudioSha256,
      startSeconds: job.startSeconds,
      endSeconds: job.endSeconds,
      infillLyrics: job.infillLyrics,
    } : {}),
    ...(['score', 'reference'].includes(job.mode) && job.inputSha256 ? { abcSha256: job.inputSha256 } : {}),
    ...((isCompany(job) || isStructureText(job)) ? { ...(isStructureText(job) ? { inputKind: 'picture-structure' } : { sourceAbcSha256: job.inputSha256 }), planSha256: job.planSha256 } : {}),
    ...((isCompany(job) || isStructureText(job)) && job.status === 'completed' && job.referenceAudit ? { referenceAudit: job.referenceAudit } : {}),
    ...(isStructureText(job) && job.status === 'completed' && job.structureAudit ? { structureAudit: job.structureAudit } : {}),
    ...(providerOf(job) === 'minimax-music3' && job.status === 'completed' && job.completionAudit ? { completionAudit: job.completionAudit } : {}),
    ...(providerOf(job) === 'yue2' && job.generationAudit ? { generationAudit: job.generationAudit } : {}),
    ...(isYueCover(job) && job.status === 'completed' && job.coverAudit ? { coverAudit: job.coverAudit } : {}),
    ...(job.status === 'completed' ? { candidateCount: job.audioCandidates?.length || 1 } : {}),
    ...(candidateMetadata?.some(candidate => candidate.nativeWholeSong) ? { candidateMetadata } : {}),
    ...(job.status === 'failed' && job.failureCode === 'COMPANY_DURATION_LIMIT' && job.confirmedFailure === true && validatedDurationFailure(job.durationFailure, job)
      ? { failureCode: job.failureCode, confirmedFailure: true, durationFailure: job.durationFailure } : {}),
    ...(job.stage ? { stage: job.stage } : {}),
    ...(job.message ? { message: job.message } : {}),
    ...(typeof job.progress === 'number' ? { progress: job.progress } : {}),
  };
}

function receiptMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const picked = {};
  for (const [key, field] of Object.entries(value)) {
    if (!/^(?:id|provider|transport|promptId|graphSha256|taskId|generationId|submittedAt|status|accountId|conversationId|tabId|promptSha256|attemptId|uploadAttemptId|generationAttemptId|draftSha256|abcSha256|planSha256|scoreSha256|inputKind|requestId|stage)$/.test(key)) continue;
    const text = safeText(field, 200);
    if (text) picked[key] = text;
  }
  return Object.keys(picked).length ? picked : undefined;
}

async function save(job, patch) {
  const file = path.join(job.workDir, 'job.json');
  // Runner updates and request-alias creation can save the same job together.
  // Preserve their order so an older snapshot cannot replace a newer record.
  const queued = (pendingSaves.get(file) || Promise.resolve()).catch(() => undefined).then(async () => {
    const temporary = path.join(job.workDir, `.job-${randomUUID()}.tmp`);
    const { workDir, ...record } = patch ? { ...job, ...patch } : job;
    try {
      await fs.writeFile(temporary, JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 });
      // Windows can briefly refuse replacement of an existing record. Retry
      // only that atomic rename, with the same written snapshot; never remove
      // the previous ledger or repeat any model operation.
      const retryDelays = [25, 75, 150];
      for (let attempt = 0; ; attempt++) {
        try { await fs.rename(temporary, file); break; }
        catch (error) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code) || attempt >= retryDelays.length) throw error;
          await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
        }
      }
      if (patch) Object.assign(job, patch);
    } finally {
      await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  });
  pendingSaves.set(file, queued);
  try {
    await queued;
  } finally {
    if (pendingSaves.get(file) === queued) pendingSaves.delete(file);
  }
}

async function markUnknown(job, message) {
  job.status = 'unknown';
  job.stage = 'verify';
  job.message = message;
  delete job.progress;
  job.updatedAt = new Date().toISOString();
  await save(job);
}

function audioFormat(bytes) {
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') return { extension: 'wav', mime: 'audio/wav' };
  if ((bytes.length >= 3 && bytes.toString('ascii', 0, 3) === 'ID3') || (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return { extension: 'mp3', mime: 'audio/mpeg' };
  if (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp') return { extension: 'm4a', mime: 'audio/mp4' };
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'fLaC') return { extension: 'flac', mime: 'audio/flac' };
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'OggS') return { extension: 'ogg', mime: 'audio/ogg' };
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return { extension: 'webm', mime: 'audio/webm' };
  throw new SunoApiError(422, 'INVALID_AUDIO', '下载结果不是可识别的音频文件。');
}

async function storeAudio(job, output, index = 0) {
  const source = typeof output === 'string' ? output : output?.path || output?.audioPath;
  if (typeof source !== 'string' || !path.isAbsolute(source)) throw new SunoApiError(422, 'AUDIO_MISSING', `${providerName(job)} 未返回可保存的音频文件。`);
  const info = await fs.lstat(source);
  if (!info.isFile() || info.isSymbolicLink() || !info.size || info.size > MAX_AUDIO) throw new SunoApiError(422, 'INVALID_AUDIO', `${providerName(job)} 下载结果不是有效音频文件。`);
  const handle = await fs.open(source, 'r');
  let header;
  try { header = Buffer.alloc(16); await handle.read(header, 0, 16, 0); }
  finally { await handle.close(); }
  const format = audioFormat(header);
  const destination = path.join(job.workDir, `${index === 0 ? 'audio' : `candidate-${index}`}.${format.extension}`);
  if (path.resolve(source) !== path.resolve(destination)) await fs.copyFile(source, destination);
  const copied = await fs.lstat(destination);
  if (!copied.isFile() || copied.size !== info.size) throw new SunoApiError(422, 'AUDIO_COPY_FAILED', `${providerName(job)} 音频保存未完成。`);
  const providedName = typeof output === 'object' ? output?.filename : undefined;
  const base = safeText(providedName, 120).replace(/[<>:"/\\|?*]/g, '_').replace(/\.[^.]*$/, '').replace(/[. ]+$/, '');
  const audioName = `${base || `${providerName(job)}-${job.id}-${index + 1}`}.${format.extension}`;
  job.audioCandidates ||= [];
  job.audioCandidates[index] = {
    file: path.basename(destination), mime: format.mime, size: copied.size, name: audioName,
    ...(typeof output === 'object' && safeText(output?.title, 120) ? { title: safeText(output.title, 120) } : {}),
    ...(typeof output === 'object' && typeof output?.serialNo === 'string' && SUNO_SERIAL_NO.test(output.serialNo) ? { serialNo: output.serialNo } : {}),
    ...(isSunoInfill(job) ? nativeWholeMetadata(output) : {}),
  };
  if (index === 0) {
    job.audioFile = path.basename(destination);
    job.audioMime = format.mime;
    job.audioSize = copied.size;
    job.audioName = audioName;
  }
}

async function storeCandidates(job, output) {
  const candidates = Array.isArray(output?.candidates) ? output.candidates : [output];
  if (!candidates.length || candidates.length > 2) throw new SunoApiError(422, 'INVALID_CANDIDATES', `${providerName(job)} 返回的候选音轨数量无效。`);
  for (let index = 0; index < candidates.length; index++) await storeAudio(job, candidates[index], index);
}

async function execute(job, recoverOnly = false) {
  if (!state || job.status !== 'queued' || job.attempted && !recoverOnly) return;
  if (recoverOnly && providerOf(job) !== 'yue2' && !isCompany(job) && !(providerOf(job) === 'suno' && job.receipt?.transport === 'suno-cn-music')) return;
  job.status = 'running';
  job.stage = recoverOnly ? 'recover' : 'prepare';
  job.message = recoverOnly ? `正在查询公司 ${providerName(job)} 原任务并取回结果；不会重新生成。`
    : isCompany(job) ? `正在准备 ${providerName(job)} 画面配乐任务。` : providerOf(job) === 'yue2' ? '正在准备 YuE2 乐谱生成任务。' : '正在准备苏诺客户端任务。';
  job.updatedAt = new Date().toISOString();
  await save(job);
  let updates = Promise.resolve();
  const update = patch => {
    updates = updates.then(async () => {
      if (!patch || typeof patch !== 'object' || job.status !== 'running') return;
      if (patch.attempted === true) {
        job.attempted = true;
        job.attemptedAt ||= new Date().toISOString();
      }
      if (patch.receipt !== undefined) job.receipt = receiptMetadata(patch.receipt) || job.receipt;
      if (patch.stage !== undefined) job.stage = safeText(patch.stage, 80);
      if (patch.message !== undefined) job.message = safeText(patch.message, 300);
      if (typeof patch.progress === 'number' && Number.isFinite(patch.progress)) job.progress = Math.max(0, Math.min(100, patch.progress));
      job.updatedAt = new Date().toISOString();
      await save(job);
    });
    return updates;
  };
  try {
    const yue = providerOf(job) === 'yue2';
    const company = isCompany(job);
    let scoreAbc;
    if ((yue || company) && !isStructureText(job)) {
      scoreAbc = await readYueInputs(job);
    }
    const plan = company || isStructureText(job) ? await readCompanyPlan(job) : undefined;
    const output = await (company ? state.runCompanyMusicJob : yue ? state.runYueJob : state.runJob)({
      id: job.id,
      provider: providerOf(job),
      ...(recoverOnly ? { recoverOnly: true } : {}),
      requestId: job.requestIds?.[0],
      workDir: job.workDir,
      dir: job.workDir,
      mode: job.mode || 'prompt-only',
      ...(isStructureText(job) ? { inputKind: 'picture-structure', plan, planSha256: job.planSha256, scoreSha256: job.scoreSha256, seed: job.seed }
        : yue || company ? { scoreAbc, scoreAbcPath: path.join(job.workDir, 'score.abc'), abcSha256: job.inputSha256, scoreSha256: job.scoreSha256,
        ...(company ? { plan, planSha256: job.planSha256, sourceAbcSha256: job.inputSha256 } : {}),
        ...(isYueCover(job) || company ? { draftSongPath: path.join(job.workDir, 'draft-song.wav'), draftSha256: job.draftSha256 } : {}),
        ...(job.seed !== undefined ? { seed: job.seed } : {}) }
        : job.mode === 'arrange-draft'
        ? { draftSongPath: path.join(job.workDir, 'draft-song.wav'), draftSha256: job.draftSha256, scoreSha256: job.scoreSha256 }
        : isSunoInfill(job)
        ? {
            continueSerialNo: job.continueSerialNo,
            sourceJobId: job.sourceJobId,
            candidateIndex: job.candidateIndex ?? 0,
            baseAudioSha256: job.baseAudioSha256,
            startSeconds: job.startSeconds,
            endSeconds: job.endSeconds,
            infillLyrics: job.infillLyrics,
            sourceTitle: job.sourceTitle,
            scoreSha256: job.scoreSha256,
          }
        : { referencePath: path.join(job.workDir, 'reference.wav') }),
      promptPath: path.join(job.workDir, 'prompt.txt'),
      prompt: job.prompt,
      projectId: job.projectId,
      projectName: job.projectName,
      videoDuration: job.videoDuration,
      verifiedDuration: job.verifiedDuration,
    }, update);
    await updates;
    if (yue && !isStructureText(job)) {
      const coverAudit = isYueCover(job) ? validatedCoverAudit(output?.coverAudit, job, output?.scoreAbc) : undefined;
      const generationAudit = validatedGenerationAudit(output?.generationAudit, job, coverAudit);
      // Validate every receipt before writing either a performed score or a final audio copy.
      if (coverAudit) {
        await storePerformedScore(job, output.scoreAbc);
        job.coverAudit = coverAudit;
      }
      job.generationAudit = generationAudit;
    }
    if (company || yue && isStructureText(job)) job.referenceAudit = validatedReferenceAudit(output?.referenceAudit, job);
    if (yue && isStructureText(job)) job.generationAudit = validatedTextYueAudit(output?.generationAudit);
    if (providerOf(job) === 'suno' && isStructureText(job)) job.structureAudit = validatedSunoStructureAudit(output?.structureAudit, job);
    if (output?.completionAudit !== undefined) job.completionAudit = validatedCompletionAudit(output.completionAudit, job);
    else delete job.completionAudit;
    await storeCandidates(job, output);
    const completedAt = new Date().toISOString();
    await save(job, {
      status: 'completed',
      stage: 'complete',
      message: `${providerName(job)} 音频已保存，可核对后导入工作台。`,
      progress: 100,
      updatedAt: completedAt,
      ...(recoverOnly ? { recoveryFinishedAt: completedAt } : {}),
    });
  } catch (error) {
    await updates.catch(() => undefined);
    if (recoverOnly) job.recoveryFinishedAt = new Date().toISOString();
    const localModel = providerOf(job) === 'yue2' || isCompany(job);
    const yueReason = localModel ? yueFailureReason(error) : '';
    const durationFailure = error?.code === 'COMPANY_DURATION_LIMIT' && error.confirmedFailure === true
      ? validatedDurationFailure(error.durationFailure, job) : undefined;
    const remoteMissing = providerOf(job) === 'yue2' && error?.code === 'YUE_REMOTE_TASK_MISSING'
      && error.receipt?.id === job.id && error.receipt?.promptId === job.receipt?.promptId;
    const confirmedFailure = Boolean(durationFailure) || isCompany(job) && error?.code === 'COMPANY_INFERENCE_FAILED' && error.confirmedFailure === true
      || providerOf(job) === 'suno' && error?.code === 'SUNO_SKILL_INFERENCE_FAILED' && error.confirmedFailure === true;
    if (!remoteMissing && !confirmedFailure && (job.attempted || error instanceof SunoUnknownError || error?.code === 'UNKNOWN_SUBMISSION')) {
      await markUnknown(job, localModel ? `${providerName(job)}：${yueReason || '生成或取回结果尚未确认'}。请检查原任务；不会自动重复计算。` : error.publicMessage || 'Suno 提交或下载结果尚未确认，请在网页核对原任务。');
    } else {
      job.status = 'failed';
      job.stage = remoteMissing ? 'remote_missing' : durationFailure ? 'ending_incomplete' : 'failed';
      if (durationFailure) Object.assign(job, { failureCode: 'COMPANY_DURATION_LIMIT', confirmedFailure: true, durationFailure });
      job.message = remoteMissing ? 'YuE2：原任务已不在服务器队列和历史记录中，未取回音频。原始回执已保留，可以选择模型重新生成。'
        : durationFailure ? 'MiniMax Music 3：收尾未完成，达到生成时长上限但未生成结束标记；本次没有音频候选。'
        : isCompany(job) ? `${providerName(job)}：${yueReason || '操作未完成'}。${confirmedFailure ? '原任务已明确失败，不会自动重试。' : '尚未提交生成，请检查公司主机连接或参考输入。'}`
        : providerOf(job) === 'yue2' ? `YuE2：${yueReason || '操作未完成'}。尚未提交生成，请检查公司主机连接或乐谱格式。`
        : error?.code === 'SUNO_SCRIPT_ENCODING' ? 'Suno 网页脚本启动时发生字符编码错误，尚未提交生成。请检查更新后重试。'
          : error?.code === 'SUNO_INTERACTION_REQUIRED' ? '请在打开的苏诺页面完成本人授权，再点击生成 BGM。尚未提交生成。'
            : error?.publicMessage ? safeText(error.publicMessage, 300)
            : 'Suno 后台操作未完成，尚未提交生成。请查看任务详情或检查更新后重试。';
      delete job.progress;
      job.updatedAt = new Date().toISOString();
      await save(job);
    }
  }
}

function enqueue(job, recoverOnly = false) {
  state.queue = state.queue.catch(() => undefined).then(() => execute(job, recoverOnly));
}

async function recoverYueOnRead(job) {
  const company = isCompany(job);
  if ((!company && providerOf(job) !== 'yue2') || job.status !== 'unknown' || !providerEnabled(providerOf(job), job.mode)) return;
  const recover = async () => {
    if (job.status !== 'unknown') return;
    // Let the UI observe a failed recovery as terminal unknown before another
    // explicit check starts polling again. This never authorizes inference.
    if (Date.now() - Date.parse(job.recoveryFinishedAt || '') < 5000) return;
    const receiptPath = path.join(job.workDir, company ? 'company-remote-attempt.json' : 'yue-remote-attempt.json');
    let receipt;
    try {
      const info = await fs.lstat(receiptPath);
      if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > 64 * 1024) return;
      receipt = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return;
      throw error;
    }
    // The adapter additionally verifies the composite input hash against the
    // exact original score, seed and configured company installation.
    if (!receipt || receipt.id !== job.id || receipt.attempted !== true || typeof receipt.inputSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(receipt.inputSha256)
      || company && receipt.provider !== job.provider) return;
    job.status = 'queued';
    job.stage = 'recover';
    job.message = `已排队查询公司 ${providerName(job)} 原任务；不会创建或重新提交生成。`;
    job.recoveryRequestedAt = new Date().toISOString();
    job.updatedAt = job.recoveryRequestedAt;
    await save(job);
    enqueue(job, true);
  };
  state.recoveryQueue = state.recoveryQueue.catch(() => undefined).then(recover);
  await state.recoveryQueue;
}

async function recoverSunoOnRead(job) {
  if (providerOf(job) !== 'suno' || job.status !== 'unknown' || !['arrange-draft', 'text', 'infill'].includes(job.mode)) return;
  const recover = async () => {
    if (job.status !== 'unknown') return;
    if (job.receipt?.transport === 'suno-cn-music') {
      const now = Date.now();
      if (now - Date.parse(job.recoveryRequestedAt || 0) < 10000) return;
      job.status = 'queued'; job.stage = 'recover';
      job.message = '正在通过苏诺客户端查询原任务，不会重新上传或重复创作。';
      job.recoveryRequestedAt = new Date(now).toISOString();
      await save(job); enqueue(job, true); return;
    }
    const readRecord = async name => {
      const file = path.join(job.workDir, name);
      const info = await fs.lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 128 * 1024) throw Error('Invalid saved result');
      return JSON.parse(await fs.readFile(file, 'utf8'));
    };
    let result;
    try {
      result = await readRecord('result.json');
      if (isStructureText(job)) {
        await readCompanyPlan(job);
        validatedSunoStructureAudit(result.structureAudit, job);
        if (result.receipt?.id !== job.id || result.receipt?.generationAttemptId !== job.receipt?.generationAttemptId
          || result.promptSha256 !== createHash('sha256').update(job.prompt).digest('hex')
          || !Array.isArray(result.candidates) || result.candidates.length !== 2) return;
      } else if (isSunoInfill(job)) {
        const promptHash = createHash('sha256').update(job.prompt).digest('hex');
        if (result.promptSha256 !== promptHash
          || !Array.isArray(result.candidates) || result.candidates.length < 1 || result.candidates.length > 2) return;
      } else {
      const receipt = await readRecord('generation-attempt.json');
      const promptHash = createHash('sha256').update(job.prompt).digest('hex');
      if (receipt.id !== job.id || receipt.clickIssued !== true || receipt.stage !== 'result_ready'
        || receipt.sourceSha256 !== job.draftSha256 || receipt.promptSha256 !== promptHash
        || result.receipt?.id !== job.id || result.receipt?.attemptId !== receipt.attemptId
        || result.draftSha256 !== job.draftSha256 || result.promptSha256 !== promptHash
        || !Array.isArray(result.candidates) || result.candidates.length !== 2) return;
      }
      const root = await fs.realpath(job.workDir);
      for (const candidate of result.candidates) {
        if (!isLocalAbsolutePath(candidate.path) || !/^[a-f0-9]{64}$/.test(candidate.sha256 || '')) return;
        const actual = await fs.realpath(candidate.path);
        const relative = path.relative(root, actual);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return;
        const info = await fs.stat(actual);
        if (!info.isFile() || info.size < 16 || info.size > MAX_AUDIO
          || createHash('sha256').update(await fs.readFile(actual)).digest('hex') !== candidate.sha256) return;
      }
    } catch { return; }
    const restored = { ...job };
    if (isStructureText(job)) restored.structureAudit = validatedSunoStructureAudit(result.structureAudit, job);
    await storeCandidates(restored, result);
    restored.status = 'completed';
    restored.stage = 'complete';
    restored.progress = 100;
    restored.message = '已找回原任务下载的两首候选音轨，将继续检查并导入。没有重复上传或生成。';
    restored.updatedAt = restored.reconciledAt = new Date().toISOString();
    await save(restored);
    Object.assign(job, restored);
  };
  state.recoveryQueue = state.recoveryQueue.catch(() => undefined).then(recover);
  await state.recoveryQueue;
}

async function configureSuno({ dataRoot, runJob, supportedModes = ['prompt-only'], runYueJob, yueAvailable = typeof runYueJob === 'function', yueMetadata = {}, runCompanyMusicJob }) {
  if (state) throw new Error('Suno job manager is already configured.');
  if (typeof dataRoot !== 'string' || !path.isAbsolute(dataRoot) || typeof runJob !== 'function') throw new TypeError('configureSuno requires an absolute dataRoot and runJob callback.');
  if (!Array.isArray(supportedModes) || !supportedModes.length || supportedModes.some(mode => !MODES.has(mode))) {
    throw new TypeError('configureSuno requires supported Suno modes.');
  }
  if (runYueJob !== undefined && typeof runYueJob !== 'function' || typeof yueAvailable !== 'boolean') throw new TypeError('Invalid YuE2 runner configuration.');
  if (runCompanyMusicJob !== undefined && typeof runCompanyMusicJob !== 'function') throw new TypeError('Invalid company music runner configuration.');
  await fs.mkdir(dataRoot, { recursive: true });
  const root = await fs.realpath(dataRoot);
  state = { root, runJob, runYueJob, runCompanyMusicJob, yueAvailable: typeof runYueJob === 'function' && yueAvailable,
    yueMetadata: { model: safeText(yueMetadata?.model, 120), network: ['company-host', 'local', 'remote'].includes(yueMetadata?.network) ? yueMetadata.network : 'company-host',
      transport: ['windows-direct', 'authenticated-http'].includes(yueMetadata?.transport) ? yueMetadata.transport : 'windows-direct' },
    supportedModes: new Set(supportedModes), jobs: new Map(), queue: Promise.resolve(), createQueue: Promise.resolve(), recoveryQueue: Promise.resolve() };
  const queued = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !ID.test(entry.name)) continue;
    const workDir = path.join(root, entry.name);
    try {
      const info = await fs.lstat(workDir);
      if (!info.isDirectory() || info.isSymbolicLink()) continue;
      const record = JSON.parse(await fs.readFile(path.join(workDir, 'job.json'), 'utf8'));
      if (record.id !== entry.name || !['queued', 'running', 'completed', 'failed', 'unknown'].includes(record.status)) continue;
      const job = { ...record, workDir };
      if (!PROVIDERS.has(providerOf(job))) continue;
      if (providerOf(job) === 'yue2' && !isStructureText(job) && job.status === 'completed') {
        try {
          if (isYueCover(job)) {
            await readYueInputs(job);
            const performed = await readJobFile(job, 'performed-score.abc', MAX_SCORE);
            job.coverAudit = validatedCoverAudit(job.coverAudit, job, performed.toString('utf8'));
          }
          job.generationAudit = validatedGenerationAudit(job.generationAudit, job, job.coverAudit);
        } catch {
          delete job.coverAudit;
          delete job.generationAudit;
          await markUnknown(job, 'YuE2 已保存音轨缺少有效的乐谱生成审计，请核对原任务；不会自动重提。');
        }
      }
      if ((isCompany(job) || isStructureText(job)) && job.status === 'completed') {
        try {
          if (!isStructureText(job)) await readYueInputs(job);
          await readCompanyPlan(job);
          if (providerOf(job) === 'suno') job.structureAudit = validatedSunoStructureAudit(job.structureAudit, job);
          else job.referenceAudit = validatedReferenceAudit(job.referenceAudit, job);
          if (providerOf(job) === 'yue2' && isStructureText(job)) job.generationAudit = validatedTextYueAudit(job.generationAudit);
          if (job.completionAudit !== undefined) job.completionAudit = validatedCompletionAudit(job.completionAudit, job);
        } catch {
          delete job.referenceAudit;
          delete job.completionAudit;
          await markUnknown(job, `${providerName(job)} 已保存音轨缺少有效的参考生成回执，请核对原任务；不会自动重提。`);
        }
      }
      if (job.status === 'failed' && job.failureCode === 'COMPANY_DURATION_LIMIT') {
        try {
          if (!isStructureText(job)) await readYueInputs(job);
          await readCompanyPlan(job);
          if (job.confirmedFailure !== true || !validatedDurationFailure(job.durationFailure, job)) throw new Error('Duration failure identity mismatch');
        } catch {
          delete job.failureCode; delete job.confirmedFailure; delete job.durationFailure;
          await markUnknown(job, 'MiniMax 收尾失败记录无法核对原任务或来源；请检查原任务，不会自动重提。');
        }
      }
      // Upgrade legacy Suno fingerprints so queued records still deduplicate after an app update.
      if (typeof job.inputSha256 === 'string' && typeof job.projectId === 'string' && typeof job.prompt === 'string') job.fingerprint = inputFingerprint(job);
      if (job.status === 'running' || job.status === 'queued' && job.attempted) await markUnknown(job, `上次 ${providerName(job)} 任务在运行中中断，请核对原任务，避免重复提交。`);
      if (job.status === 'queued' && !providerEnabled(providerOf(job), job.mode)) {
        job.status = 'failed';
        job.stage = 'unavailable';
        job.message = `当前版本未启用此 ${providerName(job)} 模式；生成尚未提交。`;
        job.updatedAt = new Date().toISOString();
        await save(job);
      }
      state.jobs.set(job.id, job);
      if (job.status === 'queued') queued.push(job);
    } catch { /* Ignore an incomplete or damaged folder; never auto-submit it. */ }
  }
  queued.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  for (const job of queued) enqueue(job);
  return { jobs: state.jobs.size };
}

/**
 * Attach audio downloaded from the original Suno task after a person has
 * confirmed that an attempted, uncertain submission actually completed.
 * This never calls runJob or opens the website.
 */
async function reconcileSunoJob({ id, audioPath } = {}) {
  if (!state) throw new SunoApiError(503, 'SUNO_UNAVAILABLE', 'Suno 桌面任务尚未准备好。');
  if (typeof id !== 'string' || !ID.test(id)) throw new SunoApiError(400, 'INVALID_JOB_ID', 'Suno 任务编号无效。');
  if (!isLocalAbsolutePath(audioPath)) {
    throw new SunoApiError(400, 'LOCAL_AUDIO_REQUIRED', '请选择本机上的绝对音频文件路径。');
  }
  const recover = async () => {
    const job = state.jobs.get(id);
    if (!job) throw new SunoApiError(404, 'JOB_NOT_FOUND', '未找到 Suno 任务。');
    if (providerOf(job) !== 'suno') throw new SunoApiError(409, 'RECOVERY_NOT_ALLOWED', '公司模型必须通过原任务生成回执恢复，不能手动替换结果。');
    if (job.status !== 'unknown' || job.attempted !== true) {
      throw new SunoApiError(409, 'RECOVERY_NOT_ALLOWED', '只能恢复已提交且结果待核对的 Suno 任务。');
    }
    const realAudioPath = await fs.realpath(audioPath);
    if (!isLocalAbsolutePath(realAudioPath)) {
      throw new SunoApiError(400, 'LOCAL_AUDIO_REQUIRED', '请选择本机上的绝对音频文件路径。');
    }
    const restored = { ...job };
    await storeAudio(restored, { path: realAudioPath, filename: path.basename(audioPath) });
    restored.status = 'completed';
    restored.stage = 'complete';
    restored.message = `已从原 ${providerName(job)} 任务恢复音频，可核对后导入工作台。`;
    restored.progress = 100;
    restored.reconciledAt = new Date().toISOString();
    restored.updatedAt = restored.reconciledAt;
    await save(restored);
    Object.assign(job, restored);
    return publicJob(job);
  };
  state.recoveryQueue = state.recoveryQueue.catch(() => undefined).then(recover);
  return state.recoveryQueue;
}

function assertSameOrigin(request) {
  const origin = request.headers.get('Origin');
  const site = request.headers.get('Sec-Fetch-Site');
  let matches = false;
  try { matches = new URL(origin).origin === new URL(request.url).origin; } catch { /* Invalid origins are rejected below. */ }
  if (!origin || origin === 'null' || site === 'cross-site' || site === 'same-site' || !matches) {
    throw new SunoApiError(403, 'ORIGIN_REJECTED', '仅允许从当前工具页面发起请求。');
  }
}

async function boundedForm(request) {
  const type = request.headers.get('Content-Type') || '';
  if (!/^multipart\/form-data\s*;/i.test(type) || !/boundary=/i.test(type)) throw new SunoApiError(415, 'UNSUPPORTED_CONTENT_TYPE', '音乐任务需要 multipart 表单。');
  const length = request.headers.get('Content-Length');
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_FORM)) throw new SunoApiError(413, 'BODY_TOO_LARGE', '参考音频超过大小上限。');
  if (!request.body) throw new SunoApiError(400, 'EMPTY_BODY', '请求内容为空。');
  const reader = request.body.getReader();
  let total = 0;
  let oversized = false;
  const limited = new ReadableStream({
    async pull(controller) {
      try {
        const item = await reader.read();
        if (item.done) return controller.close();
        total += item.value.byteLength;
        if (total > MAX_FORM) {
          oversized = true;
          await reader.cancel();
          return controller.error(new SunoApiError(413, 'BODY_TOO_LARGE', '参考音频超过大小上限。'));
        }
        controller.enqueue(item.value);
      } catch (error) { controller.error(error); }
    },
    cancel() { return reader.cancel(); },
  });
  try { return await new Response(limited, { headers: { 'Content-Type': type } }).formData(); }
  catch (error) {
    if (oversized) throw new SunoApiError(413, 'BODY_TOO_LARGE', '参考音频超过大小上限。');
    if (error instanceof SunoApiError) throw error;
    throw new SunoApiError(400, 'INVALID_MULTIPART', '无法解析音乐任务表单。');
  }
}

async function createJob(request, legacySuno = false) {
  assertSameOrigin(request);
  if (!state) throw new SunoApiError(503, 'SUNO_UNAVAILABLE', 'Suno 桌面任务尚未准备好。');
  const form = await boundedForm(request);
  const infillFields = ['sourceJobId', 'candidateIndex', 'continueSerialNo', 'baseAudioSha256', 'startSeconds', 'endSeconds', 'infillLyrics', 'sourceTitle'];
  const allowed = new Set(['provider', 'mode', 'requestId', 'reference', 'draftSong', 'draftSha256', 'draftSeed', 'scoreAbc', 'abcSha256', 'scoreSha256', 'seed', 'prompt', 'projectId', 'projectName', 'videoDuration', 'musicPlan', 'planSha256', ...infillFields]);
  for (const key of form.keys()) if (!allowed.has(key) || form.getAll(key).length !== 1) throw new SunoApiError(400, 'INVALID_FORM', '音乐任务含有未知或重复字段。');
  const requestId = form.get('requestId');
  if (requestId !== null && (typeof requestId !== 'string' || !REQUEST_ID.test(requestId))) throw new SunoApiError(400, 'INVALID_REQUEST_ID', '音乐请求编号无效。');
  const provider = form.get('provider') ?? 'suno';
  if (typeof provider !== 'string' || !PROVIDERS.has(provider) || legacySuno && provider !== 'suno') throw new SunoApiError(400, 'INVALID_PROVIDER', '音乐生成来源无效。');
  const yue = provider === 'yue2';
  const company = Object.hasOwn(COMPANY_MODELS, provider);
  const sourceScore = yue || company;
  if (sourceScore && !requestId) throw new SunoApiError(400, 'INVALID_REQUEST_ID', '公司音乐任务需要用于恢复的请求编号。');
  const requestedMode = form.get('mode');
  const mode = requestedMode === null ? (company ? 'reference' : yue ? 'score' : 'prompt-only') : requestedMode;
  if (typeof mode !== 'string' || (company ? !['reference', 'text'].includes(mode) : yue ? !['score', 'text'].includes(mode) : !MODES.has(mode))) throw new SunoApiError(400, 'INVALID_MODE', '音乐生成模式无效。');
  const infill = provider === 'suno' && mode === 'infill';
  if (!infill && infillFields.some(key => form.has(key))) throw new SunoApiError(400, 'INVALID_FORM', '音乐任务含有未知或重复字段。');
  if (!providerEnabled(provider, mode)) throw new SunoApiError(503, company ? 'COMPANY_MUSIC_UNAVAILABLE' : yue ? 'YUE_UNAVAILABLE' : 'SUNO_MODE_UNAVAILABLE', sourceScore ? '尚未配置此公司音乐模型执行器。' : infill ? '当前版本尚未启用苏诺局部调整。' : '当前版本尚未启用完整草稿上传的网页流程。');
  const promptOnly = mode === 'prompt-only';
  const text = mode === 'text';
  if ((text || infill) && !requestId) throw new SunoApiError(400, 'INVALID_REQUEST_ID', infill ? '苏诺局部调整任务需要用于恢复的请求编号。' : '画面结构任务需要用于恢复的请求编号。');
  const cover = sourceScore && form.has('draftSong') && form.has('draftSha256');
  const invalidInput = infill
    ? (['draftSong', 'draftSha256', 'draftSeed', 'scoreAbc', 'abcSha256', 'reference', 'musicPlan', 'planSha256', 'seed'].some(key => form.has(key))
      || ['scoreSha256', 'baseAudioSha256', 'startSeconds', 'endSeconds', 'infillLyrics'].some(key => !form.has(key)))
    : text ? (['draftSong', 'draftSha256', 'draftSeed', 'scoreAbc', 'abcSha256', 'reference'].some(key => form.has(key))
    || ['scoreSha256', 'musicPlan', 'planSha256', 'seed'].some(key => !form.has(key)))
    : form.has('planSha256') || (company ? (form.has('reference') || ['scoreAbc', 'abcSha256', 'scoreSha256', 'draftSong', 'draftSha256', 'seed', 'musicPlan'].some(key => !form.has(key)))
    : form.has('musicPlan') || (yue ? (form.has('reference') || form.has('draftSong') !== form.has('draftSha256') || !form.has('scoreAbc') || !form.has('scoreSha256'))
    : form.has('scoreAbc') || form.has('abcSha256') || form.has('seed') || (promptOnly ? (!form.has('reference') || form.has('draftSong') || form.has('draftSha256') || form.has('scoreSha256'))
    : (!form.has('draftSong') || !form.has('draftSha256') || !form.has('scoreSha256') || form.has('reference')))));
  if (invalidInput) {
    throw new SunoApiError(400, 'INVALID_INPUT_MODE', '原生乐谱、完整音乐草稿与无旋律动作参考不能混用。');
  }
  const audio = form.get(promptOnly ? 'reference' : 'draftSong');
  const declaredDraftSha256 = form.get('draftSha256');
  const draftSeedText = form.get('draftSeed');
  if (draftSeedText !== null && (typeof draftSeedText !== 'string' || !/^\d{1,10}$/.test(draftSeedText) || Number(draftSeedText) > 2147483647 || promptOnly)) throw new SunoApiError(400, 'INVALID_DRAFT_SEED', '草稿种子无效。');
  const draftSeed = draftSeedText === null ? undefined : Number(draftSeedText);
  const scoreSha256 = form.get('scoreSha256');
  const prompt = form.get('prompt');
  const projectId = form.get('projectId');
  const projectName = form.get('projectName');
  const videoDurationText = form.get('videoDuration');
  if ((!text && !infill && (!sourceScore || cover) && (!(audio instanceof File) || !audio.size || audio.size > MAX_REFERENCE)) || typeof prompt !== 'string' || typeof projectId !== 'string' || typeof projectName !== 'string' || typeof videoDurationText !== 'string') throw new SunoApiError(400, 'INVALID_FORM', '请提供有效的音乐输入、视频时长、配乐提示词和项目信息。');
  if (!text && !infill && (cover || !sourceScore && !promptOnly) && (typeof declaredDraftSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(declaredDraftSha256))) throw new SunoApiError(400, 'INVALID_DRAFT_HASH', '完整音乐草稿需要有效的 SHA-256 校验值。');
  if (!promptOnly && (typeof scoreSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(scoreSha256))) throw new SunoApiError(400, 'INVALID_SCORE_HASH', '音乐输入需要有效的配乐参数指纹。');
  if (!/^[\w-]{1,200}$/.test(projectId) || !projectName.trim() || projectName.length > 200 || !prompt.trim()) throw new SunoApiError(400, 'INVALID_FORM', '项目信息或提示词无效。');
  if (!/^\d+(?:\.\d+)?$/.test(videoDurationText) || videoDurationText.length > 20) throw new SunoApiError(400, 'INVALID_DURATION', '目标视频时长无效。');
  const videoDuration = Number(videoDurationText);
  if (!Number.isFinite(videoDuration) || videoDuration <= 0 || videoDuration > ((text || infill) ? MEDIA_LIMITS.maxVideoSeconds : referenceDurationLimit(provider))) throw new SunoApiError(400, 'INVALID_DURATION', `目标视频时长超出范围：当前参考输入最长 ${referenceDurationLimit(provider)} 秒。`);
  if ((sourceScore || text) && videoDuration < 1) throw new SunoApiError(400, 'INVALID_DURATION', '目标视频时长必须大于等于 1 秒。');
  if (infill && videoDuration < 10) throw new SunoApiError(422, 'INFILL_DURATION_TOO_SHORT', '苏诺局部调整需要原曲总长至少 10 秒。');
  const plan = company || text ? validatedMusicPlan(form.get('musicPlan'), videoDuration) : undefined;
  if (text && plan.revision !== undefined) throw new SunoApiError(400, 'INVALID_MUSIC_PLAN', '基于画面结构生成不能混入原曲补写或 Cover。');
  if (plan?.revision && provider !== 'ace-step15xl') throw new SunoApiError(400, 'INVALID_MUSIC_PLAN', '新版适配当前需要 ACE 局部补写。');
  if (plan?.endingRetry && provider !== 'minimax-music3') throw new SunoApiError(400, 'INVALID_MUSIC_PLAN', '收尾优化当前仅适用于 MiniMax。');
  const planText = plan && (text ? canonicalPlan(plan) : JSON.stringify(plan));
  const planSha256 = company || text ? createHash('sha256').update(planText).digest('hex') : undefined;
  if (text) {
    const declaredPlanSha256 = form.get('planSha256');
    if (typeof declaredPlanSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(declaredPlanSha256)) throw new SunoApiError(400, 'INVALID_PLAN_HASH', '画面结构需要有效的 SHA-256 校验值。');
    if (declaredPlanSha256 !== planSha256) throw new SunoApiError(422, 'PLAN_HASH_MISMATCH', '画面结构校验失败，请重新提交当前方案。');
  }
  let bytes, draftBytes, scoreAbc, verifiedDuration, seed;
  let infillPayload;
  if (infill) {
    const baseAudioSha256 = form.get('baseAudioSha256');
    const startText = form.get('startSeconds');
    const endText = form.get('endSeconds');
    const infillLyrics = form.get('infillLyrics');
    const sourceJobIdRaw = form.get('sourceJobId');
    const candidateIndexText = form.get('candidateIndex');
    const continueSerialNoRaw = form.get('continueSerialNo');
    const sourceTitleRaw = form.get('sourceTitle');
    if (typeof baseAudioSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(baseAudioSha256)) {
      throw new SunoApiError(400, 'INVALID_BASE_AUDIO_HASH', '局部调整需要有效的原曲音频 SHA-256 校验值。');
    }
    if (typeof startText !== 'string' || typeof endText !== 'string'
      || !/^\d+(?:\.\d+)?$/.test(startText) || !/^\d+(?:\.\d+)?$/.test(endText)) {
      throw new SunoApiError(400, 'INVALID_INFILL_RANGE', '局部调整起止时间格式无效。');
    }
    const startSeconds = Math.round(Number(startText) * 10) / 10;
    const endSeconds = Math.round(Number(endText) * 10) / 10;
    const spanSeconds = Math.round((endSeconds - startSeconds) * 10) / 10;
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)
      || startSeconds < 0 || endSeconds > videoDuration + 0.05
      || spanSeconds < 10 || spanSeconds > Math.min(60, videoDuration + 0.05)) {
      throw new SunoApiError(422, 'INFILL_RANGE_OUT_OF_BOUNDS', '苏诺局部调整选区需在 10–60 秒之间且不超过原曲总长。');
    }
    if (typeof infillLyrics !== 'string' || !infillLyrics.trim() || infillLyrics.length > 500 || hasInfillVocalRequest(infillLyrics)) {
      throw new SunoApiError(400, 'INVALID_INFILL_LYRICS', '幕谱局部调整仅支持纯器乐间奏标签，不能包含人声或歌词请求。');
    }
    if (hasInfillVocalRequest(prompt)) {
      throw new SunoApiError(400, 'INVALID_INFILL_PROMPT', '幕谱局部调整风格描述仅支持纯音乐，不能包含人声或歌词。');
    }
    const candidateIndex = candidateIndexText === null ? 0 : (candidateIndexText === '1' ? 1 : candidateIndexText === '0' ? 0 : -1);
    if (candidateIndex < 0) throw new SunoApiError(400, 'INVALID_CANDIDATE_INDEX', '苏诺原曲候选序号无效。');
    let sourceJobId;
    let resolvedSerialNo;
    let sourceTitle = typeof sourceTitleRaw === 'string' ? safeText(sourceTitleRaw, 120) : '';
    if (sourceJobIdRaw !== null) {
      if (typeof sourceJobIdRaw !== 'string' || !ID.test(sourceJobIdRaw)) {
        throw new SunoApiError(400, 'INVALID_SOURCE_JOB_ID', '苏诺原任务编号格式无效。');
      }
      const sourceJob = state.jobs.get(sourceJobIdRaw);
      if (!sourceJob || providerOf(sourceJob) !== 'suno' || sourceJob.status !== 'completed') {
        throw new SunoApiError(404, 'SOURCE_JOB_NOT_FOUND', '未找到已完成的目标苏诺原任务。');
      }
      sourceJobId = sourceJob.id;
      resolvedSerialNo = await resolveSunoCandidateSerialNo(sourceJob, candidateIndex);
      if (!sourceTitle) {
        sourceTitle = safeText(sourceJob.audioCandidates?.[candidateIndex]?.title || sourceJob.projectName, 120);
      }
    }
    if (continueSerialNoRaw !== null) {
      if (typeof continueSerialNoRaw !== 'string' || !SUNO_SERIAL_NO.test(continueSerialNoRaw)) {
        throw new SunoApiError(400, 'INVALID_SERIAL_NO', '苏诺作品编号无效。');
      }
      if (resolvedSerialNo && resolvedSerialNo !== continueSerialNoRaw) {
        throw new SunoApiError(422, 'SERIAL_NO_MISMATCH', '苏诺作品编号与原任务候选记录不一致。');
      }
      resolvedSerialNo = continueSerialNoRaw;
    }
    if (!resolvedSerialNo && !sourceJobId && !sourceTitle) {
      throw new SunoApiError(400, 'MISSING_SUNO_SOURCE', '局部调整需要关联苏诺原任务或作品编号。');
    }
    infillPayload = {
      ...(sourceJobId ? { sourceJobId } : {}),
      candidateIndex,
      ...(resolvedSerialNo ? { continueSerialNo: resolvedSerialNo } : {}),
      ...(sourceTitle ? { sourceTitle } : {}),
      baseAudioSha256,
      startSeconds,
      endSeconds,
      infillLyrics: infillLyrics.trim(),
    };
    bytes = Buffer.from(JSON.stringify(infillPayload), 'utf8');
  } else if (sourceScore && !text) {
    scoreAbc = form.get('scoreAbc');
    // Multipart text serialization changes LF to CRLF. Use canonical LF for
    // both the persisted native score and its client-verifiable source hash.
    if (typeof scoreAbc === 'string') scoreAbc = scoreAbc.replace(/\r\n?/g, '\n');
    if (typeof scoreAbc !== 'string' || !scoreAbc.trim() || Buffer.byteLength(scoreAbc, 'utf8') > MAX_SCORE || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(scoreAbc)) throw new SunoApiError(400, 'INVALID_SCORE_ABC', '请提供不超过 256 KiB 的原生 ABC 乐谱文本。');
    bytes = Buffer.from(scoreAbc, 'utf8');
    if (cover) {
      if (!/\.wav$/i.test(audio.name) || !['audio/wav', 'audio/wave', 'audio/x-wav', 'application/octet-stream', ''].includes(audio.type)) throw new SunoApiError(415, 'WAV_REQUIRED', '请上传 WAV 格式的音频。');
      draftBytes = Buffer.from(await audio.arrayBuffer());
      verifiedDuration = validateCoverDraft(draftBytes, videoDuration, provider);
      if (createHash('sha256').update(draftBytes).digest('hex') !== declaredDraftSha256) throw new SunoApiError(422, 'DRAFT_HASH_MISMATCH', '完整音乐草稿校验失败，请重新生成并上传。');
    }
  } else if (!text) {
    if (!promptOnly && videoDuration < 20) throw new SunoApiError(422, 'DRAFT_DURATION_OUT_OF_RANGE', 'Suno 添加伴奏要求完整歌曲至少 20 秒；短片请使用文字方案或本地草稿。');
    if (!/\.wav$/i.test(audio.name) || !['audio/wav', 'audio/wave', 'audio/x-wav', 'application/octet-stream', ''].includes(audio.type)) throw new SunoApiError(415, 'WAV_REQUIRED', '请上传 WAV 格式的音频。');
    bytes = Buffer.from(await audio.arrayBuffer());
    let wav;
    try { wav = parsePcm16Wav(bytes); }
    catch { throw new SunoApiError(415, 'WAV_REQUIRED', '上传音频必须是可读取的 16-bit PCM WAV。'); }
    verifiedDuration = wav.durationSeconds;
    if (verifiedDuration > MEDIA_LIMITS.previewDurationLimit('suno') + 2 / wav.sampleRate) throw new SunoApiError(422, 'DRAFT_DURATION_OUT_OF_RANGE', 'Suno 上传音频最长 480 秒。');
    if (!promptOnly && verifiedDuration < 20 - 2 / wav.sampleRate) throw new SunoApiError(422, 'DRAFT_DURATION_OUT_OF_RANGE', '完整音乐草稿 WAV 不足 20 秒，Suno 添加伴奏无法接收；请使用文字方案或本地草稿。');
    if (Math.abs(verifiedDuration - videoDuration) > Math.max(0.05, 2 / wav.sampleRate)) throw new SunoApiError(422, promptOnly ? 'REFERENCE_DURATION_MISMATCH' : 'DRAFT_DURATION_MISMATCH', '上传音频时长与目标视频不一致，请重新生成 WAV。');
  }
  if ((sourceScore || text) && form.has('seed')) {
    const seedText = form.get('seed');
    if (typeof seedText !== 'string' || !/^\d{1,10}$/.test(seedText) || Number(seedText) > 2147483647) throw new SunoApiError(400, 'INVALID_SEED', '音乐生成种子必须是 0 到 2147483647 的整数。');
    seed = Number(seedText);
  }
  const inputSha256 = text ? planSha256 : createHash('sha256').update(bytes).digest('hex');
  if (!text && !infill && !sourceScore && !promptOnly && declaredDraftSha256 !== inputSha256) throw new SunoApiError(422, 'DRAFT_HASH_MISMATCH', '完整音乐草稿校验失败，请重新生成并上传。');
  const abcSha256 = form.get('abcSha256');
  if (sourceScore && abcSha256 !== null && (typeof abcSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(abcSha256))) throw new SunoApiError(400, 'INVALID_ABC_HASH', '来源乐谱需要有效的 SHA-256 校验值。');
  if (sourceScore && abcSha256 !== null && abcSha256 !== inputSha256) throw new SunoApiError(422, 'ABC_HASH_MISMATCH', '来源乐谱校验失败，请重新导出并提交。');
  const fingerprint = inputFingerprint({ provider, mode, projectId, videoDuration, prompt, inputSha256, scoreSha256, seed, planSha256,
    ...(cover ? { draftSha256: declaredDraftSha256 } : {}) });
  const create = async () => {
    if (requestId) {
      for (const existing of state.jobs.values()) if (existing.requestIds?.includes(requestId)) {
        if (existing.fingerprint !== fingerprint) throw new SunoApiError(409, 'REQUEST_ID_CONFLICT', '该请求编号已经关联另一份音频任务；请先核对原任务。');
        return response(publicJob(existing), 202);
      }
    }
    for (const existing of state.jobs.values()) if (existing.fingerprint === fingerprint && ['queued', 'running', 'unknown'].includes(existing.status)) {
      if (requestId) {
        existing.requestIds ||= [];
        if (existing.requestIds.length >= 100) throw new SunoApiError(409, 'TOO_MANY_REQUEST_IDS', '该音频任务已有过多请求编号，请使用原任务编号核对。');
        existing.requestIds.push(requestId);
        await save(existing);
      }
      return response(publicJob(existing), 202);
    }
    const id = randomUUID();
    const workDir = path.join(state.root, id);
    await fs.mkdir(workDir);
    if (!text) await fs.writeFile(path.join(workDir, infill ? 'infill-plan.json' : sourceScore ? 'score.abc' : promptOnly ? 'reference.wav' : 'draft-song.wav'), bytes, { flag: 'wx', mode: 0o600 });
    if (cover) await fs.writeFile(path.join(workDir, 'draft-song.wav'), draftBytes, { flag: 'wx', mode: 0o600 });
    if (company || text) await fs.writeFile(path.join(workDir, 'music-plan.json'), planText, { flag: 'wx', mode: 0o600 });
    await fs.writeFile(path.join(workDir, 'prompt.txt'), prompt.trim(), { flag: 'wx', mode: 0o600 });
    const now = new Date().toISOString();
    const job = { id, provider, mode, projectId, projectName: projectName.trim(), prompt: prompt.trim(), videoDuration, ...(Number.isFinite(verifiedDuration) ? { verifiedDuration } : {}), inputSha256,
      ...(text ? { inputKind: 'picture-structure' } : {}),
      ...(infill && infillPayload ? { ...infillPayload, scoreSha256 } : {}),
      ...(requestId ? { requestIds: [requestId] } : {}), ...(draftSeed !== undefined ? { draftSeed } : {}),
      ...((sourceScore || text) ? { scoreSha256, ...(cover ? { draftSha256: declaredDraftSha256 } : {}), ...(seed !== undefined ? { seed } : {}), ...((company || text) ? { planSha256 } : {}) }
        : promptOnly || infill ? {} : { draftSha256: inputSha256, scoreSha256 }), fingerprint, status: 'queued', stage: 'queued', message: `${providerName({ provider })} 任务已排队。`, attempted: false, createdAt: now, updatedAt: now, workDir };
    await save(job);
    state.jobs.set(id, job);
    enqueue(job);
    return response(publicJob(job), 202);
  };
  state.createQueue = state.createQueue.catch(() => undefined).then(create);
  return state.createQueue;
}

async function getAudio(job, index = 0) {
  if (job.status !== 'completed') throw new SunoApiError(409, 'AUDIO_NOT_READY', `${providerName(job)} 音频尚未完成。`);
  const entry = job.audioCandidates?.[index] || (index === 0 && job.audioFile ? {
    file: job.audioFile, mime: job.audioMime, size: job.audioSize, name: job.audioName,
  } : null);
  if (!entry || !/^(?:audio|candidate-1)\.(?:mp3|wav|m4a|flac|ogg|webm)$/.test(entry.file)) throw new SunoApiError(404, 'AUDIO_MISSING', '候选音频文件缺失。');
  const file = path.join(job.workDir, entry.file);
  let info;
  try { info = await fs.lstat(file); }
  catch (error) {
    if (error.code === 'ENOENT') throw new SunoApiError(404, 'AUDIO_MISSING', '已完成音频文件缺失。');
    throw error;
  }
  if (!info.isFile() || info.isSymbolicLink() || !info.size || info.size !== entry.size) throw new SunoApiError(404, 'AUDIO_MISSING', '已完成音频文件缺失。');
  return new Response(Readable.toWeb(createReadStream(file)), {
    headers: {
      'Content-Type': entry.mime,
      'Content-Length': String(info.size),
      'Content-Disposition': `attachment; filename="${providerOf(job)}-audio.${path.extname(file).slice(1)}"; filename*=UTF-8''${encodeURIComponent(entry.name || path.basename(file))}`,
      'Cache-Control': 'no-store, private',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function handleSunoRequest(request, pathname) {
  try {
    if (pathname === '/api/music/capabilities') return response(musicCapabilities());
    const legacySuno = pathname.startsWith('/api/suno/');
    if (pathname === '/api/suno/jobs' || pathname === '/api/music/jobs') return await createJob(request, legacySuno);
    if (!state) throw new SunoApiError(503, 'SUNO_UNAVAILABLE', 'Suno 桌面任务尚未准备好。');
    // Reuse exact local draft bytes across providers, including jobs made before draft caching.
    // This is read-only: it neither recovers a remote task nor submits another generation.
    if (pathname === '/api/music/drafts') {
      const query = new URL(request.url).searchParams;
      const projectId = query.get('projectId'), scoreSha256 = query.get('scoreSha256');
      if (!/^[\w-]{1,200}$/.test(projectId || '') || !/^[a-f0-9]{64}$/.test(scoreSha256 || '')) throw new SunoApiError(400, 'INVALID_DRAFT_QUERY', '草稿来源查询无效。');
      const job = [...state.jobs.values()].filter(item => item.projectId === projectId && item.scoreSha256 === scoreSha256 && item.draftSha256)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      if (!job) throw new SunoApiError(404, 'DRAFT_NOT_FOUND', '当前方案尚无已保存草稿。');
      const draft = await readJobFile(job, 'draft-song.wav', MAX_REFERENCE);
      if (createHash('sha256').update(draft).digest('hex') !== job.draftSha256) throw new SunoApiError(422, 'DRAFT_HASH_MISMATCH', '已保存草稿校验失败，未重新生成或覆盖原文件。');
      validateCoverDraft(draft, job.videoDuration, providerOf(job));
      const scoreAbc = providerOf(job) === 'suno' ? undefined : await readYueInputs(job);
      return response({ jobId: job.id, projectId, scoreSha256, draftSha256: job.draftSha256,
        draftSeed: job.draftSeed ?? job.seed ?? 1, videoDuration: job.videoDuration,
        ...(scoreAbc ? { scoreAbc, abcSha256: job.inputSha256 } : {}) });
    }
    const draftMatch = /^\/api\/music\/jobs\/([a-f0-9-]{36})\/draft$/.exec(pathname);
    if (draftMatch) {
      const job = state.jobs.get(draftMatch[1]);
      if (!job?.draftSha256) throw new SunoApiError(404, 'DRAFT_NOT_FOUND', '未找到已保存的音乐草稿。');
      const bytes = await readJobFile(job, 'draft-song.wav', MAX_REFERENCE);
      if (createHash('sha256').update(bytes).digest('hex') !== job.draftSha256) throw new SunoApiError(422, 'DRAFT_HASH_MISMATCH', '已保存草稿校验失败。');
      return new Response(bytes, { headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'X-Draft-Sha256': job.draftSha256 } });
    }
    const sunoSourceMatch = /^\/api\/music\/jobs\/([a-f0-9-]{36})\/suno-source$/.exec(pathname);
    if (sunoSourceMatch) {
      const job = state.jobs.get(sunoSourceMatch[1]);
      if (!job || providerOf(job) !== 'suno' || job.status !== 'completed') {
        throw new SunoApiError(404, 'SUNO_SOURCE_NOT_FOUND', '未找到可用于局部调整的已完成苏诺任务。');
      }
      const query = new URL(request.url).searchParams;
      const candidateParam = query.get('candidate');
      const candidateIndex = candidateParam === '1' ? 1 : 0;
      const serialNo = await resolveSunoCandidateSerialNo(job, candidateIndex);
      const candidateEntry = job.audioCandidates?.[candidateIndex] || job.audioCandidates?.[0];
      return response({
        provider: 'suno',
        jobId: job.id,
        candidateIndex,
        serialNo: serialNo || null,
        title: candidateEntry?.title || job.projectName,
        stylePrompt: job.prompt,
        videoDuration: job.videoDuration,
        scoreSha256: job.scoreSha256 || null,
      });
    }
    const scoreMatch = /^\/api\/music\/jobs\/([a-f0-9-]{36})\/score$/.exec(pathname);
    if (scoreMatch) {
      const job = state.jobs.get(scoreMatch[1]);
      if (!job || providerOf(job) !== 'yue2' || job.mode !== 'score') throw new SunoApiError(404, 'SCORE_NOT_FOUND', '此音轨没有可用于局部修改的原生乐谱。');
      if (isYueCover(job)) {
        if (job.status !== 'completed') throw new SunoApiError(409, 'SCORE_NOT_READY', 'Cover 实际演奏乐谱尚未完成核对。');
        await readYueInputs(job);
        const performed = await readJobFile(job, 'performed-score.abc', MAX_SCORE);
        const coverAudit = validatedCoverAudit(job.coverAudit, job, performed.toString('utf8'));
        validatedGenerationAudit(job.generationAudit, job, coverAudit);
        return response({ provider: 'yue2', jobId: job.id, scoreAbc: performed.toString('utf8'), abcSha256: coverAudit.abcSha256,
          stylePrompt: job.prompt, seed: job.seed ?? 1, scoreDurationSeconds: coverAudit.scoreDurationSeconds });
      }
      const file = path.join(job.workDir, 'score.abc');
      const info = await fs.lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > MAX_SCORE) throw new SunoApiError(422, 'INVALID_SCORE', '原始乐谱无法核对。');
      const bytes = await fs.readFile(file);
      if (createHash('sha256').update(bytes).digest('hex') !== job.inputSha256) throw new SunoApiError(422, 'SCORE_HASH_MISMATCH', '原始乐谱已变化，已停止局部修改。');
      return response({ provider: 'yue2', jobId: job.id, scoreAbc: bytes.toString('utf8'), abcSha256: job.inputSha256,
        stylePrompt: job.prompt, seed: job.seed ?? 1, scoreDurationSeconds: job.videoDuration });
    }
    const requestMatch = /^\/api\/(?:suno|music)\/requests\/([a-f0-9-]{36})$/.exec(pathname);
    if (requestMatch) {
      if (!REQUEST_ID.test(requestMatch[1])) throw new SunoApiError(400, 'INVALID_REQUEST_ID', '音乐请求编号无效。');
      const job = [...state.jobs.values()].find(item => item.requestIds?.includes(requestMatch[1]) && (!legacySuno || providerOf(item) === 'suno'));
      if (!job) throw new SunoApiError(404, 'REQUEST_NOT_FOUND', '本机尚未找到这个音乐任务；请稍后查询或人工核对，勿重新提交。');
      if (!legacySuno) await recoverYueOnRead(job);
      await recoverSunoOnRead(job);
      return response(publicJob(job));
    }
    const match = /^\/api\/(?:suno|music)\/jobs\/([a-f0-9-]{36})(?:\/audio(?:\/(0|1))?)?$/.exec(pathname);
    if (!match) throw new SunoApiError(404, 'JOB_NOT_FOUND', '未找到音乐任务。');
    const job = state.jobs.get(match[1]);
    if (!job || legacySuno && providerOf(job) !== 'suno') throw new SunoApiError(404, 'JOB_NOT_FOUND', '未找到音乐任务。');
    if (!legacySuno && !pathname.includes('/audio')) await recoverYueOnRead(job);
    if (!pathname.includes('/audio')) await recoverSunoOnRead(job);
    return pathname.includes('/audio') ? await getAudio(job, Number(match[2] || 0)) : response(publicJob(job));
  } catch (error) {
    if (error instanceof SunoApiError) return response({ error: error.message, code: error.code }, error.status);
    return response({ error: '音乐任务未能完成，请稍后检查原任务。', code: 'INTERNAL_ERROR' }, 500);
  }
}

function hasActiveMusicJobs() {
  return Boolean(state && [...state.jobs.values()].some(job => ['queued', 'running'].includes(job.status)));
}
module.exports = { configureSuno, reconcileSunoJob, handleSunoRequest, SunoUnknownError, hasActiveMusicJobs };
