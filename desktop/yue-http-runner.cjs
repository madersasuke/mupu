'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const MEDIA_LIMITS = require('../shared/media-limits.cjs');

const { normalizeYueOrigin } = require('./yue-auth.cjs');
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{64}$/i;
const JSON_LIMIT = 10_000_000;
const AUDIO_LIMIT = MEDIA_LIMITS.maxGeneratedAudioBytes;
const LOCAL_ERROR = Symbol('sanitized YuE2 error');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);

function failure(message, code = 'YUE_PREFLIGHT_ERROR', receipt) {
  const error = new Error(message);
  error.code = code;
  error[LOCAL_ERROR] = true;
  if (receipt) error.receipt = receipt;
  return error;
}

function unknown(message, receipt) {
  return failure(message, 'UNKNOWN_SUBMISSION', receipt);
}

function validateCredentials(credentials) {
  let url;
  try { url = new URL(normalizeYueOrigin(credentials?.url)); } catch { throw failure('YuE2 服务地址无效。'); }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw failure('YuE2 HTTP 连接仅支持已配置的公司内网服务。');
  }
  const key = credentials?.apiKey;
  if (typeof key !== 'string' || key.length < 1 || key.length > 8192 || /[\s\x00-\x1f\x7f]/.test(key)) {
    throw failure('YuE2 API 凭据缺失或无效，请检查本机配置。');
  }
  return { origin: url.origin, apiKey: key };
}

async function atomicJson(destination, value) {
  const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(value, null, 2), 'utf8'); await handle.sync(); }
    finally { await handle.close(); }
    await fs.rename(temporary, destination);
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
}

async function reserve(destination, value) {
  let handle;
  try { handle = await fs.open(destination, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
  try { await handle.writeFile(JSON.stringify(value, null, 2), 'utf8'); await handle.sync(); }
  finally { await handle.close(); }
  return true;
}

async function readReceipt(destination) {
  try { return JSON.parse(await fs.readFile(destination, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw unknown('YuE2 已保存的提交凭据无法读取；请核对原任务，未重新提交。');
  }
}

async function limitedBody(response, limit) {
  const declared = response.headers?.get?.('content-length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > limit)) throw failure('YuE2 服务返回的数据超出限制。');
  const chunks = [];
  let size = 0;
  if (response.body && typeof response.body[Symbol.asyncIterator] === 'function') {
    for await (const chunk of response.body) {
      const buffer = Buffer.from(chunk);
      size += buffer.length;
      if (size > limit) throw failure('YuE2 服务返回的数据超出限制。');
      chunks.push(buffer);
    }
  } else {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > limit) throw failure('YuE2 服务返回的数据超出限制。');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function createRequest(credentials, fetchImpl) {
  return async (route, { payload, form, audio = false } = {}) => {
    const url = new URL(route, credentials.origin);
    if (url.origin !== credentials.origin || url.username || url.password) throw failure('YuE2 请求目标无效。');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), audio || form ? 90_000 : 30_000);
    try {
      const response = await fetchImpl(url.href, {
        method: payload === undefined && !form ? 'GET' : 'POST', redirect: 'manual', credentials: 'omit',
        cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal,
        headers: { Authorization: `Bearer ${credentials.apiKey}`, ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(form ? { body: form } : payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      if (!response || response.status < 200 || response.status >= 300 || response.redirected || (response.url && new URL(response.url).origin !== credentials.origin)) {
        if (response?.body?.cancel) await response.body.cancel().catch(() => {});
        const code = response?.status === 401 || response?.status === 403 ? 'YUE_AUTH_ERROR' : 'YUE_HTTP_ERROR';
        throw failure(code === 'YUE_AUTH_ERROR' ? 'YuE2 API 认证失败，请检查本机凭据。' : 'YuE2 服务请求失败或返回了重定向。', code);
      }
      const raw = await limitedBody(response, audio ? AUDIO_LIMIT : JSON_LIMIT);
      if (audio) return raw;
      try { return JSON.parse(raw.toString('utf8')); }
      catch { throw failure('YuE2 服务返回了无效 JSON。', 'YUE_HTTP_ERROR'); }
    } catch (error) {
      // Never propagate transport or server text: either may include request headers.
      if (error?.[LOCAL_ERROR]) throw error;
      throw failure('YuE2 公司服务连接失败或超时。', 'YUE_HTTP_ERROR');
    } finally { clearTimeout(timer); }
  };
}

function buildGraph(input, info) {
  const required = ['CheckpointLoaderSimple', 'YuE2GenerateMusic', 'EmptyYuE2LatentAudio', 'ConditioningZeroOut', 'CFGGuider', 'RandomNoise', 'KSamplerSelect', 'BasicScheduler', 'SamplerCustomAdvanced', 'VAEDecodeAudio', 'SaveAudio', 'MupuYuE2Audit'];
  if (!info || typeof info !== 'object' || required.some(kind => !info[kind])) throw failure('公司 YuE2 所需节点尚未就绪。');
  const checkpoints = info.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
  if (!Array.isArray(checkpoints) || !checkpoints.includes('yue2_3b_bf16.safetensors')) throw failure('公司 YuE2 模型尚未就绪。');
  const expected = {
    YuE2GenerateMusic: ['clip', 'style', 'lyrics', 'abc', 'seed', 'mode', 'max_duration', 'temperature', 'top_p', 'top_k', 'repetition_penalty', 'cfg_scale'],
    EmptyYuE2LatentAudio: ['seconds', 'batch_size'],
    MupuYuE2Audit: ['conditioning', 'seconds', 'job_id', 'abc_sha256'],
  };
  if (input.draftSha256) {
    expected.MupuSheetSage2Cover = ['audio_file', 'draft_sha256', 'job_id', 'score_sha256', 'source_abc'];
    expected.MupuYuE2Audit.push('actual_abc', 'cover_receipt');
  }
  if (input.mode === 'text') {
    expected.YuE2GenerateABC = ['clip', 'style', 'lyrics', 'seed', 'mode', 'max_abc_tokens', 'temperature', 'top_p', 'top_k', 'repetition_penalty', 'penalty_window'];
    expected.YuE2InstrumentalScore = ['abc'];
    expected.MupuYuE2Audit.push('input_kind', 'plan_json', 'plan_sha256', 'score_sha256', 'generated_abc', 'actual_abc', 'instrumental_receipt');
  }
  for (const [kind, fields] of Object.entries(expected)) {
    const schema = info[kind]?.input;
    if (fields.some(field => !Object.hasOwn(schema?.required || {}, field) && !Object.hasOwn(schema?.optional || {}, field))) {
      throw failure('公司 YuE2 节点接口需要更新，请核对部署。');
    }
  }
  return createGraph(input);
}

function createGraph(input) {
  const text = input.mode === 'text';
  let style = input.prompt;
  if (text) {
    if (!/^instrumental\b/i.test(style.trim())) style = 'Instrumental, ' + style;
    style += `. Compose one complete instrumental score of approximately ${Number(input.videoDuration.toFixed(2))} seconds total, with a concise opening, continuous development and a resolved final outro within that duration. Perform the form once and end; keep all development within the requested total length.`;
    for (const condition of ['no vocals', 'no singing', 'no choir', 'no spoken words']) if (!style.toLowerCase().includes(condition)) style += ', ' + condition;
  }
  const node = (class_type, inputs) => ({ class_type, inputs });
  const sections = text ? '' : [...input.scoreAbc.matchAll(/^% (intro|verse|pre-chorus|chorus|bridge|interlude|outro|instrumental)\s*$/gm)]
    .map(match => `[${match[1].split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join('-')}]`).join('\n\n');
  return {
    '1': node('CheckpointLoaderSimple', { ckpt_name: 'yue2_3b_bf16.safetensors' }),
    ...(input.draftSha256 ? { '2': node('MupuSheetSage2Cover', { audio_file: coverFilename(input), draft_sha256: input.draftSha256, job_id: input.id, score_sha256: input.scoreSha256, source_abc: input.scoreAbc }) } : {}),
    ...(text ? { '2': node('YuE2GenerateABC', { clip: ['1', 1], style, lyrics: '', seed: input.seed, mode: 'full',
      max_abc_tokens: 8192, temperature: 0.7, top_p: 0.9, top_k: 30, repetition_penalty: 1.005, penalty_window: 100 }),
      '14': node('YuE2InstrumentalScore', { abc: ['2', 0] }) } : {}),
    '3': node('YuE2GenerateMusic', { clip: ['1', 1], style, lyrics: text ? ['14', 1] : sections, abc: text ? ['14', 0] : input.draftSha256 ? ['2', 0] : input.scoreAbc, seed: input.seed,
      // Text duration is a request, not a native stop time. Let the complete
      // model-written song reach EOS; the picture fitter retains its real outro.
      mode: input.draftSha256 ? 'melody' : 'full', max_duration: text ? Math.min(MEDIA_LIMITS.yueNativeSeconds, Math.max(360, input.videoDuration * 1.2)) : Math.min(MEDIA_LIMITS.previewDurationLimit('yue2'), Math.max(input.videoDuration + 8, input.videoDuration * 1.75)), temperature: 1, top_p: 0.95, top_k: 100, repetition_penalty: 1.2, cfg_scale: 1 }),
    '4': node('EmptyYuE2LatentAudio', { seconds: ['3', 1], batch_size: 1 }),
    '5': node('ConditioningZeroOut', { conditioning: ['3', 0] }),
    '6': node('CFGGuider', { model: ['1', 0], positive: ['3', 0], negative: ['5', 0], cfg: 1 }),
    '7': node('RandomNoise', { noise_seed: input.seed }),
    '8': node('KSamplerSelect', { sampler_name: 'dpm_2' }),
    '9': node('BasicScheduler', { model: ['1', 0], scheduler: 'sgm_uniform', steps: 32, denoise: 1 }),
    '10': node('SamplerCustomAdvanced', { noise: ['7', 0], guider: ['6', 0], sampler: ['8', 0], sigmas: ['9', 0], latent_image: ['4', 0] }),
    '11': node('VAEDecodeAudio', { samples: ['10', 0], vae: ['1', 2] }),
    '12': node('SaveAudio', { audio: ['11', 0], filename_prefix: `audio/YuE2/mupu_${input.id}` }),
    '13': node('MupuYuE2Audit', { conditioning: ['3', 0], seconds: ['3', 1], job_id: input.id,
      ...(text ? { input_kind: 'picture-structure', plan_json: canonical(input.plan), plan_sha256: input.planSha256, score_sha256: input.scoreSha256,
        generated_abc: ['2', 0], actual_abc: ['14', 0], instrumental_receipt: ['14', 2] } : { abc_sha256: input.abcSha256 }),
      ...(input.draftSha256 ? { actual_abc: ['2', 0], cover_receipt: ['2', 1] } : {}) }),
  };
}

const coverFilename = input => `mupu_cover_${input.id}_${input.draftSha256}.wav`;

function validateCover(item, input) {
  let value;
  try {
    const texts = item?.outputs?.['2']?.text;
    if (!Array.isArray(texts) || texts.length !== 1 || typeof texts[0] !== 'string' || Buffer.byteLength(texts[0]) > 512 * 1024) throw new Error();
    value = JSON.parse(texts[0]);
  } catch { throw failure('YuE2 缺少本次音频的转谱回执。', 'YUE_RESULT_ERROR'); }
  if (!value || value.jobId !== input.id || value.draftSha256 !== input.draftSha256 || value.scoreSha256 !== input.scoreSha256 ||
      value.sourceAbcSha256 !== input.abcSha256 || !SHA.test(value.abcSha256 || '') || typeof value.scoreAbc !== 'string' ||
      Buffer.byteLength(value.scoreAbc) > 256 * 1024 || !/^X:/m.test(value.scoreAbc) || /^w:/im.test(value.scoreAbc) || hash(value.scoreAbc) !== value.abcSha256 ||
      value.instrumentalOnlyVerified !== true || value.melodyPreserved !== true || !Number.isFinite(value.sourceDurationSeconds) ||
      Math.abs(value.sourceDurationSeconds - input.videoDuration) > 0.05 || !Number.isFinite(value.scoreDurationSeconds) || value.scoreDurationSeconds <= 0 || value.scoreDurationSeconds > MEDIA_LIMITS.yueNativeSeconds + 10) {
    throw failure('YuE2 转谱结果与当前草稿、画面方案或纯音乐条件不一致。', 'YUE_RESULT_ERROR');
  }
  const { jobId, draftSha256, scoreSha256, sourceAbcSha256, abcSha256, sourceDurationSeconds, scoreDurationSeconds, instrumentalOnlyVerified, melodyPreserved } = value;
  return { scoreAbc: value.scoreAbc, coverAudit: { jobId, draftSha256, scoreSha256, sourceAbcSha256, abcSha256, sourceDurationSeconds, scoreDurationSeconds, instrumentalOnlyVerified, melodyPreserved } };
}

async function uploadCover(job, input, request) {
  const stat = await fs.lstat(job.draftSongPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 44 || stat.size > MEDIA_LIMITS.maxReferenceBytes) throw failure('YuE2 音乐草稿文件无效。');
  const bytes = await fs.readFile(job.draftSongPath);
  if (hash(bytes) !== input.draftSha256) throw failure('YuE2 音乐草稿已变化，已停止提交。');
  // The API and remote node independently decode and verify the same PCM WAV.
  const filename = coverFilename(input), form = new FormData();
  form.append('image', new Blob([bytes], { type: 'audio/wav' }), filename);
  form.append('type', 'input'); form.append('overwrite', 'true');
  const uploaded = await request('/upload/image', { form });
  if (uploaded?.name !== filename || uploaded?.subfolder !== '' || uploaded?.type !== 'input') throw failure('YuE2 草稿上传回执不匹配，未提交生成。');
}

function validateAudit(item, input) {
  const texts = item?.outputs?.['13']?.text;
  let audit;
  try {
    if (!Array.isArray(texts) || texts.length !== 1 || typeof texts[0] !== 'string' || texts[0].length > 4096) throw new Error();
    audit = JSON.parse(texts[0]);
  } catch { throw failure('YuE2 缺少此任务的原生生成检查信息。', 'YUE_RESULT_ERROR'); }
  if (audit.id !== input.id || audit.abcSha256 !== input.abcSha256 || typeof audit.truncated !== 'boolean' ||
      !Number.isSafeInteger(audit.frames) || audit.frames < 1 || !Number.isFinite(audit.durationSeconds) ||
      audit.durationSeconds <= 0 || audit.durationSeconds > MEDIA_LIMITS.yueNativeSeconds || Math.abs(audit.durationSeconds - audit.frames / 25) > 1e-7) {
    throw failure('YuE2 原生生成信息与此任务乐谱不一致。', 'YUE_RESULT_ERROR');
  }
  return { id: audit.id, abcSha256: audit.abcSha256, truncated: audit.truncated, frames: audit.frames, durationSeconds: audit.durationSeconds };
}

function validateTextAudit(item, input) {
  let value;
  try {
    const texts = item?.outputs?.['13']?.text;
    if (!Array.isArray(texts) || texts.length !== 1 || typeof texts[0] !== 'string' || Buffer.byteLength(texts[0]) > 768 * 1024) throw new Error();
    value = JSON.parse(texts[0]);
  } catch { throw failure('YuE2 缺少模型自生成谱的原生审计回执。', 'YUE_RESULT_ERROR'); }
  if (value.id !== input.id || value.inputKind !== 'picture-structure' || value.planSha256 !== input.planSha256 || value.scoreSha256 !== input.scoreSha256
    || value.instrumentalOnlyVerified !== true || value.audioReferenceConsumed !== false || typeof value.truncated !== 'boolean'
    || !Number.isSafeInteger(value.frames) || value.frames < 1 || !Number.isFinite(value.durationSeconds) || value.durationSeconds <= 0 || value.durationSeconds > MEDIA_LIMITS.yueNativeSeconds
    || Math.abs(value.durationSeconds - value.frames / 25) > 1e-7
    || ![['generatedScoreAbc', 'generatedAbcSha256'], ['scoreAbc', 'abcSha256']].every(([score, digest]) => typeof value[score] === 'string'
      && Buffer.byteLength(value[score]) <= 256 * 1024 && /^X:/m.test(value[score]) && SHA.test(value[digest] || '') && hash(value[score]) === value[digest])
    || /^w:/im.test(value.scoreAbc)) throw failure('YuE2 自生成谱、器乐转换或原生时长与本任务不一致。', 'YUE_RESULT_ERROR');
  const { id, inputKind, planSha256, scoreSha256, abcSha256, generatedAbcSha256, truncated, frames, durationSeconds } = value;
  return { generatedScoreAbc: value.generatedScoreAbc, scoreAbc: value.scoreAbc,
    generationAudit: { id, inputKind, planSha256, scoreSha256, abcSha256, generatedAbcSha256, truncated, frames, durationSeconds,
      instrumentalOnlyVerified: true, audioReferenceConsumed: false } };
}

function ownAudio(item, id) {
  const outputs = item?.outputs?.['12']?.audio;
  if (!Array.isArray(outputs) || outputs.length !== 1) throw failure('YuE2 此任务没有唯一音轨输出。', 'YUE_RESULT_ERROR');
  const output = outputs[0];
  if (!output || typeof output.filename !== 'string' || !output.filename.startsWith(`mupu_${id}_`) ||
      !/^mupu_[0-9a-f-]+_[A-Za-z0-9_.-]+\.flac$/i.test(output.filename) || output.filename.includes('..') ||
      !['audio/YuE2', 'audio\\YuE2'].includes(output.subfolder) || output.type !== 'output') {
    throw failure('YuE2 输出文件不属于此任务。', 'YUE_RESULT_ERROR');
  }
  return { filename: output.filename, subfolder: 'audio/YuE2', type: 'output' };
}

function validateFlac(buffer, maximumDurationSeconds = MEDIA_LIMITS.yueNativeSeconds + 2) {
  if (buffer.length <= 42 || buffer.length > AUDIO_LIMIT || buffer.toString('ascii', 0, 4) !== 'fLaC' ||
      (buffer[4] & 0x7f) !== 0 || buffer.readUIntBE(5, 3) !== 34) throw failure('YuE2 返回的 FLAC 文件头无效。', 'YUE_RESULT_ERROR');
  let offset = 4;
  let last = false;
  while (!last) {
    if (offset + 4 > buffer.length) throw failure('YuE2 FLAC 元数据不完整。', 'YUE_RESULT_ERROR');
    last = (buffer[offset] & 0x80) !== 0;
    const length = buffer.readUIntBE(offset + 1, 3);
    offset += 4 + length;
    if (offset >= buffer.length) throw failure('YuE2 FLAC 音频数据不完整。', 'YUE_RESULT_ERROR');
  }
  const packed = buffer.readBigUInt64BE(18);
  const minBlockSize = buffer.readUInt16BE(8);
  const maxBlockSize = buffer.readUInt16BE(10);
  const sampleRate = Number(packed >> 44n);
  const channels = Number((packed >> 41n) & 7n) + 1;
  const bitsPerSample = Number((packed >> 36n) & 31n) + 1;
  const frames = Number(packed & ((1n << 36n) - 1n));
  const duration = frames / sampleRate;
  if (minBlockSize < 16 || maxBlockSize < minBlockSize || offset + 1 >= buffer.length || buffer[offset] !== 0xff ||
      (buffer[offset + 1] & 0xfc) !== 0xf8 || sampleRate < 8000 || sampleRate > 192000 || ![1, 2].includes(channels) || bitsPerSample < 8 || bitsPerSample > 32 ||
      frames < 1 || !Number.isFinite(duration) || duration <= 0 || duration > maximumDurationSeconds) throw failure('YuE2 FLAC 采样信息无效。', 'YUE_RESULT_ERROR');
  return { sampleRate, channels, bitsPerSample, frames, duration };
}

async function runYueHttpJob(job, update, options = {}) {
  const input = require('./yue-runner.cjs').validateInput(job);
  const text = input.mode === 'text', textGraph = text ? createGraph(input) : undefined;
  const graphSha256 = text ? hash(canonical(textGraph)) : undefined;
  if (/^w:/im.test(input.scoreAbc)) throw failure('YuE2 纯音乐乐谱不能包含演唱歌词。');
  if (typeof options.getCredentials !== 'function') throw failure('YuE2 API 本机配置不可用。');
  let credentials;
  try { credentials = validateCredentials(await options.getCredentials()); }
  catch { throw failure('YuE2 API 本机配置缺失或无效，请检查服务地址与凭据。'); }
  const request = createRequest(credentials, options.fetch || globalThis.fetch);
  const now = options.now || Date.now;
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const receiptPath = path.join(job.workDir, 'yue-remote-attempt.json');
  const inputSha256 = hash(text ? canonical({ origin: credentials.origin, input }) : JSON.stringify({ origin: credentials.origin, input }));
  const validReceipt = value => value && value.id === input.id && value.transport === 'authenticated-http' &&
    value.origin === credentials.origin && value.attempted === true && SHA.test(value.inputSha256 || '') &&
    value.inputSha256 === inputSha256 && (!Object.hasOwn(value, 'promptId') || UUID.test(value.promptId))
    && (!text || value.provider === 'yue2' && value.graphSha256 === graphSha256);
  await fs.mkdir(job.workDir, { recursive: true });
  let receipt = await readReceipt(receiptPath);
  if (receipt && !validReceipt(receipt)) throw unknown('YuE2 已保留的任务凭据与本次输入不一致；未重新提交。');
  if (receipt && text) {
    const savedGraph = await readReceipt(path.join(job.workDir, 'yue-submitted-graph.json'));
    if (!savedGraph || hash(canonical(savedGraph)) !== graphSha256) throw unknown('YuE2 原文本任务执行图缺失或已变化；未重新提交。', receipt);
  }
  if (!receipt && job.recoverOnly === true) throw unknown('YuE2 找不到原始提交凭据，无法恢复；未创建新任务。');
  if (!receipt) {
    await update({ stage: 'http_preflight', progress: 5, message: '正在核对公司 YuE2 API 节点与空闲队列。' });
    const graph = buildGraph(input, await request('/object_info'));
    const queue = await request('/queue');
    if (!Array.isArray(queue?.queue_running) || !Array.isArray(queue?.queue_pending)) throw failure('无法确认公司 YuE2 队列状态。');
    if (queue.queue_running.length || queue.queue_pending.length) throw failure('公司 YuE2 正在执行其他任务，请稍后再试。', 'YUE_QUEUE_BUSY');
    if (input.draftSha256) {
      await update({ stage: 'uploading_reference', progress: 8, message: '正在上传按画面节奏编排的完整音乐草稿。' });
      await uploadCover(job, input, request);
    }
    receipt = { id: input.id, transport: 'authenticated-http', origin: credentials.origin, inputSha256,
      ...(text ? { provider: 'yue2', graphSha256, inputKind: 'picture-structure', planSha256: input.planSha256, scoreSha256: input.scoreSha256 } : {}),
      attempted: true, stage: 'prompt_reserved', reservedAt: new Date().toISOString() };
    if (await reserve(receiptPath, receipt)) {
      if (text) await atomicJson(path.join(job.workDir, 'yue-submitted-graph.json'), graph);
      await update({ attempted: true, stage: 'prompt_reserved', progress: 10, message: '已保留唯一 YuE2 API 提交。', receipt });
      let response;
      try { response = await request('/prompt', { payload: { prompt: graph, client_id: input.id } }); }
      catch { throw unknown('YuE2 API 提交结果未确认；已保留任务且不会自动重提。', receipt); }
      if (!UUID.test(response?.prompt_id || '')) throw unknown('YuE2 API 未返回有效任务编号；不会自动重提。', receipt);
      receipt = { ...receipt, stage: 'remote_generating', promptId: response.prompt_id };
      try { await atomicJson(receiptPath, receipt); }
      catch { throw unknown('YuE2 已返回任务编号，但本机凭据保存失败；请核对原任务，未重新提交。', receipt); }
    } else {
      receipt = await readReceipt(receiptPath);
      if (!validReceipt(receipt)) throw unknown('YuE2 任务已被保留，凭据无法核对；未重新提交。');
    }
  }
  if (!receipt.promptId) throw unknown('YuE2 原提交结果未知，尚无任务编号；不会重新提交。', receipt);
  await update({ attempted: true, stage: 'remote_generating', progress: 15, message: text ? '公司 YuE2 正在按画面结构自行作曲，再进行纯音乐演奏。' : input.draftSha256 ? '公司主机正在自动转谱，再由 YuE2 演奏完整纯音乐。' : '公司 YuE2 正在根据整首器乐谱生成音乐。', receipt });
  const deadline = now() + (options.timeoutMs ?? 31 * 60_000);
  let missingSince, missingReads = 0;
  while (now() < deadline) {
    let history;
    try { history = await request(`/history/${receipt.promptId}`); }
    catch { throw unknown('YuE2 任务状态暂时无法读取；已保留原任务，不会重提。', receipt); }
    const item = history?.[receipt.promptId];
    if (!item) {
      let queue;
      try { queue = await request('/queue'); }
      catch { throw unknown('YuE2 原任务队列暂时无法核对；已保留回执，不会重提。', receipt); }
      const lists = [queue?.queue_running, queue?.queue_pending];
      if (lists.some(list => !Array.isArray(list) || list.some(entry => !Array.isArray(entry) || !UUID.test(entry[1] || '')))) {
        throw unknown('YuE2 返回的原任务队列无效；已保留回执，不会重提。', receipt);
      }
      const running = lists[0].some(entry => entry[1] === receipt.promptId);
      const queued = lists[1].some(entry => entry[1] === receipt.promptId);
      if (running || queued) {
        missingSince = undefined; missingReads = 0;
        await update({ stage: running ? 'remote_generating' : 'remote_queued',
          message: running ? '已确认公司 YuE2 正在执行原任务。' : '原任务正在公司主机排队，轮到后会自动生成。' });
      } else {
        missingSince ??= now(); missingReads++;
        if (missingReads >= 3 && now() - missingSince >= 6000) {
          // Execution can leave the queue immediately before history appears.
          // Recheck history after the queue, never infer absence from one read.
          const finalHistory = await request(`/history/${receipt.promptId}`);
          if (finalHistory?.[receipt.promptId]) { missingSince = undefined; missingReads = 0; continue; }
          throw failure('原任务已不在服务器队列和历史记录中，未取回音频。原始回执已保留，可选择模型重新生成。', 'YUE_REMOTE_TASK_MISSING', receipt);
        }
        await update({ stage: 'remote_checking', message: '正在核对原任务的队列与结果记录。' });
      }
    } else { missingSince = undefined; missingReads = 0; }
    if (item) {
      if (text && (item.status?.completed === true || item.status?.status_str === 'error')) {
        if (item.prompt?.[1] !== receipt.promptId || !item.prompt?.[2] || hash(canonical(item.prompt[2])) !== graphSha256) throw failure('YuE2 实际执行图与原文本任务不一致。', 'YUE_RESULT_ERROR', receipt);
      }
      if (item.status?.status_str === 'error') throw failure('公司 YuE2 生成失败，请核对原任务。', 'YUE_INFERENCE_ERROR', receipt);
      if (item.status?.completed === true) {
        if (text && item.status.status_str !== 'success') throw failure('YuE2 原文本任务尚未确认成功。', 'YUE_RESULT_ERROR', receipt);
        const cover = input.draftSha256 ? validateCover(item, input) : undefined;
        const generated = text ? validateTextAudit(item, input) : undefined;
        const generationAudit = generated?.generationAudit || validateAudit(item, cover ? { ...input, abcSha256: cover.coverAudit.abcSha256 } : input);
        if (text) await atomicJson(path.join(job.workDir, 'yue-history.json'), item);
        const audio = ownAudio(item, input.id);
        await update({ attempted: true, stage: 'remote_verifying', progress: 90, message: '正在取回并校验此任务的器乐候选。', receipt });
        let buffer;
        try { buffer = await request(`/view?${new URLSearchParams(audio)}`, { audio: true }); }
        catch { throw unknown('YuE2 候选下载未完成；保留原任务以便恢复。', receipt); }
        const measurements = validateFlac(buffer, MEDIA_LIMITS.yueNativeSeconds + 2);
        if (text && Math.abs(measurements.duration - generationAudit.durationSeconds) >= .05) throw failure('YuE2 原生帧数与实际音轨时长不一致。', 'YUE_RESULT_ERROR', receipt);
        const filename = 'yue-candidate.flac';
        const destination = path.join(job.workDir, filename);
        const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
        try { await fs.writeFile(temporary, buffer, { flag: 'wx', mode: 0o600 }); await fs.rename(temporary, destination); }
        finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
        const output = { filename, sha256: hash(buffer), size: buffer.length, duration: measurements.duration };
        const audit = { ...generationAudit, musicalCompletionVerified: false };
        const textResult = text ? { generatedScoreAbc: generated.generatedScoreAbc, scoreAbc: generated.scoreAbc,
          referenceAudit: { jobId: input.id, provider: 'yue2', inputKind: 'picture-structure', referenceKind: 'text-timeline',
            audioReferenceConsumed: false, planSha256: input.planSha256, scoreSha256: input.scoreSha256, graphSha256,
            promptId: receipt.promptId, sourceDurationSeconds: input.videoDuration, outputDurationSeconds: measurements.duration } } : {};
        if (text) {
          await fs.writeFile(path.join(job.workDir, 'yue-generated.abc'), generated.generatedScoreAbc, 'utf8');
          await fs.writeFile(path.join(job.workDir, 'yue-instrumental.abc'), generated.scoreAbc, 'utf8');
        }
        await atomicJson(path.join(job.workDir, 'yue-http-result.json'), { id: input.id, promptId: receipt.promptId, output, generationAudit: audit, measurements, ...cover, ...textResult });
        return { candidates: [{ path: destination, filename, title: 'YuE2 器乐候选', duration: measurements.duration }], generationAudit: audit, ...cover, ...textResult,
          measurements: { ...measurements, semanticTruncated: audit.truncated, semanticFrames: audit.frames, semanticSeconds: audit.durationSeconds, musicalCompletionVerified: false },
          receipt: { ...receipt, stage: 'completed', generationAudit: audit, output } };
      }
    }
    await sleep(options.pollMs ?? 2000);
  }
  throw unknown('YuE2 等待超时；已有任务可能仍在运行，不会自动重提。', receipt);
}

module.exports = { runYueHttpJob, httpSupport: {
  validateCredentials, createRequest, atomicJson, reserve, readReceipt, validateFlac,
} };
