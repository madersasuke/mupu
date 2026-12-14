'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { httpSupport } = require('./yue-http-runner.cjs');
const { buildMusicModelGraph } = require('./music-model-graphs.cjs');
const { validateMinimaxCompletion, validatedMinimaxDurationFailure } = require('./minimax-completion.cjs');
const { revisionForInput, validateAceRevisionGraph, validateAceRevisionAudit, validateAceRevisionCoverage } = require('./ace-revision-audit.cjs');
const { parsePcm16Wav } = require('../server/src/wav-duration.cjs');

const MEDIA_LIMITS = require('../shared/media-limits.cjs');
const MODELS = Object.freeze({ 'ace-step15xl': 'ACE-Step 1.5 XL-SFT', 'stable-audio3': 'Stable Audio 3 Medium', 'minimax-music3': 'MiniMax Music 3' });
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const graphHash = graph => hash(canonical(graph));

function fail(message, code = 'COMPANY_MUSIC_INVALID', receipt) {
  const error = new Error(message);
  error.code = code;
  if (code === 'COMPANY_INFERENCE_FAILED' || code === 'COMPANY_DURATION_LIMIT') error.confirmedFailure = true;
  if (receipt) error.receipt = receipt;
  return error;
}
const unknown = (message, receipt) => fail(message, 'UNKNOWN_SUBMISSION', receipt);

function validateInput(job) {
  if (!job || !UUID.test(job.id || '') || !Object.hasOwn(MODELS, job.provider) || !['reference', 'text'].includes(job.mode)) throw fail('公司音乐任务或模型无效。');
  const text = job.mode === 'text';
  if (typeof job.workDir !== 'string' || !path.isAbsolute(job.workDir) || /^[\\/]{2}/.test(job.workDir)) throw fail('音乐任务必须使用本机独立目录。');
  if (text) {
    if (['draftSong', 'draftSongPath', 'draftSha256', 'draftSeed', 'scoreAbc', 'scoreAbcPath', 'abcSha256', 'sourceAbcSha256', 'reference', 'referencePath'].some(key => Object.hasOwn(job, key))) throw fail('画面结构原创不能消费草稿、乐谱或参考音频。');
    if (![job.planSha256, job.scoreSha256].every(value => SHA.test(value || ''))
      || !job.plan || typeof job.plan !== 'object' || Array.isArray(job.plan)
      || job.planSha256 !== graphHash(job.plan) || job.inputKind !== undefined && job.inputKind !== 'picture-structure'
      || job.plan?.revision !== undefined) throw fail('画面结构原创方案或指纹不匹配。');
  } else {
    if (path.resolve(job.draftSongPath || '') !== path.join(path.resolve(job.workDir), 'draft-song.wav')) throw fail('完整草稿必须位于本次任务目录。');
    if (![job.abcSha256, job.scoreSha256, job.draftSha256].every(value => SHA.test(value || ''))
      || typeof job.scoreAbc !== 'string' || hash(job.scoreAbc) !== job.abcSha256) throw fail('原画面音乐方案或完整草稿指纹不匹配。');
  }
  if (!Number.isFinite(job.videoDuration) || job.videoDuration < 1 || job.videoDuration > (text ? MEDIA_LIMITS.maxVideoSeconds : MEDIA_LIMITS.previewDurationLimit(job.provider) || MEDIA_LIMITS.nativeDurationLimit(job.provider))
    || !Number.isSafeInteger(job.seed) || job.seed < 0 || job.seed > 2147483647) throw fail('音乐时长或随机种子无效。');
  if (typeof job.prompt !== 'string' || !job.prompt.trim()
    || !job.plan || typeof job.plan !== 'object' || Array.isArray(job.plan)
    || Buffer.byteLength(JSON.stringify(job.plan)) > MEDIA_LIMITS.maxPlanBytes || !Number.isInteger(job.plan.bpm)) throw fail('缺少有效的画面配乐方案。');
  revisionForInput(job);
  return { id: job.id, provider: job.provider, mode: job.mode, videoDuration: job.videoDuration,
    seed: job.seed, prompt: job.prompt, plan: job.plan,
    ...(text ? { inputKind: 'picture-structure', planSha256: job.planSha256, scoreSha256: job.scoreSha256 }
      : { abcSha256: job.abcSha256, scoreSha256: job.scoreSha256, draftSha256: job.draftSha256 }) };
}

function inputBinding(input) {
  return input.mode === 'text' ? { inputKind: 'picture-structure', planSha256: input.planSha256, scoreSha256: input.scoreSha256 }
    : { draftSha256: input.draftSha256, scoreSha256: input.scoreSha256, sourceAbcSha256: input.abcSha256 };
}

async function readDraft(job, input) {
  const info = await fs.lstat(job.draftSongPath);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 44 || info.size > MEDIA_LIMITS.maxReferenceBytes) throw fail('本次完整音乐草稿无法读取。');
  const bytes = await fs.readFile(job.draftSongPath);
  if (hash(bytes) !== input.draftSha256) throw fail('本次完整音乐草稿已变化，已停止提交。');
  let wav;
  try { wav = parsePcm16Wav(bytes); } catch { throw fail('完整草稿必须是有效的 PCM16 WAV。'); }
  if (wav.sampleRate !== 44100 || wav.channels !== 2 || wav.frames !== Math.ceil(input.videoDuration * 44100)) throw fail('完整草稿的采样格式或实际长度与本片不一致。');
  return { bytes, wav };
}

function validateGraphSchema(workflow, info) {
  for (const node of Object.values(workflow)) {
    const schema = info?.[node.class_type]?.input;
    if (!schema) throw fail(`公司主机缺少所需节点：${node.class_type}。`);
    for (const key of Object.keys(schema.required || {})) {
      if (!Object.hasOwn(node.inputs, key)) throw fail(`公司节点接口变化：${node.class_type}.${key}。`);
    }
    for (const [key, value] of Object.entries(node.inputs)) {
      const field = schema.required?.[key] || schema.optional?.[key];
      if (!field) throw fail(`公司节点接口变化：${node.class_type}.${key}。`);
      // LoadAudio is uploaded after this snapshot; the server validates its file when accepting the graph.
      const choices = Array.isArray(field[0]) ? field[0] : field[0] === 'COMBO' ? field[1]?.options : undefined;
      if (!Array.isArray(value) && Array.isArray(choices) && node.class_type !== 'LoadAudio' && !choices.includes(value)) throw fail(`公司模型或参数尚未就绪：${node.class_type}.${key}。`);
    }
  }
}

function validateFrozenGraph(bundle, input) {
  // Old text-only reference receipts stay recoverable without rebuilding them.
  // Fresh guided graphs are checked separately before any upload/submission.
  const referenceKinds = input.mode === 'text' ? ['text-timeline'] : ['stable-audio3', 'ace-step15xl'].includes(input.provider) ? ['text-timeline', 'audio-cover']
    : [input.provider === 'minimax-music3' ? 'text-timeline' : 'audio-cover'];
  if (!bundle?.workflow || !bundle.outputNodeId || bundle.metadata?.provider !== input.provider
    || !referenceKinds.includes(bundle.referenceKind)) throw fail('音乐工作流与所选模型不一致。');
  const output = bundle.workflow[bundle.outputNodeId];
  const prefix = output?.inputs?.filename_prefix;
  if (output?.class_type !== 'SaveAudio' || typeof prefix !== 'string' || !prefix.startsWith('audio/')
    || !prefix.endsWith(`/mupu_${input.id}`) || prefix.includes('..') || /[\\:]/.test(prefix)) throw fail('音乐输出目录不属于本任务。');
  const sources = Object.values(bundle.workflow).filter(node => node.class_type === 'LoadAudio');
  const filename = `mupu_cover_${input.id}_${input.draftSha256}.wav`;
  if (bundle.referenceKind === 'audio-cover' ? sources.length !== 1 || sources[0].inputs.audio !== filename : sources.length !== 0) throw fail('模型音频参考路径与本次草稿不一致。');
  if (bundle.referenceKind === 'audio-cover') {
    const reachable = new Set();
    const visit = id => {
      if (reachable.has(id)) return;
      reachable.add(id);
      for (const value of Object.values(bundle.workflow[id]?.inputs || {})) {
        if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && Number.isInteger(value[1])) visit(value[0]);
      }
    };
    visit(bundle.outputNodeId);
    if (![...reachable].some(id => bundle.workflow[id]?.class_type === 'LoadAudio')
      || ![...reachable].some(id => bundle.workflow[id]?.class_type === 'VAEEncodeAudio')) throw fail('预演音频没有连接到实际输出，已停止生成。');
    const graph = bundle.workflow;
    if (bundle.metadata.structureControl === 'source-audio-fsq-codes') {
      const link = (value,id) => Array.isArray(value) && value.length===2 && value[0]===id && value[1]===0;
      if (input.provider !== 'ace-step15xl' || graph['7']?.class_type !== 'MupuAceStructuralCover'
        || !link(graph['7'].inputs.source_latent,'21') || !link(graph['7'].inputs.latent_image,'6')
        || !link(graph['7'].inputs.positive,'4') || !link(graph['7'].inputs.negative,'5')
        || graph['6']?.class_type !== 'EmptyAceStep1.5LatentAudio' || graph['6'].inputs.seconds !== input.videoDuration
        || graph['4']?.inputs.generate_audio_codes !== false || !link(graph['5']?.inputs.conditioning,'4')
        || graph['21']?.class_type !== 'VAEEncodeAudio' || !link(graph['21'].inputs.audio,'20') || !link(graph['21'].inputs.vae,'3')
        || !link(graph['8']?.inputs.samples,'7') || !link(output.inputs.audio,'8')
        || Object.values(graph).some(n=>['ReferenceTimbreAudio','MupuAcePictureControl'].includes(n.class_type))) throw fail('ACE 预演结构不得作为全局音色或采样初始音频。');
    }
    if (bundle.metadata.structureControl === 'source-audio-25hz-context'
      && (graph['4']?.inputs.generate_audio_codes !== false
        || !(graph['7']?.inputs.denoise > 0 && graph['7'].inputs.denoise < 1)
        || JSON.stringify(graph['7'].inputs.positive) !== '["22",0]' || JSON.stringify(graph['7'].inputs.negative) !== '["5",0]'
        || JSON.stringify(graph['7'].inputs.latent_image) !== '["21",0]'
        || graph['30']?.class_type !== 'MupuAcePictureControl' || JSON.stringify(graph['7'].inputs.model) !== '["30",0]'
        || graph['22']?.class_type !== 'ReferenceTimbreAudio' || JSON.stringify(graph['22'].inputs.latent) !== '["21",0]'
        || JSON.stringify(graph['5']?.inputs.conditioning) !== '["22",0]'
        || graph['21']?.class_type !== 'VAEEncodeAudio' || JSON.stringify(graph['21'].inputs.audio) !== '["20",0]'
        || graph['20']?.class_type !== 'LoadAudio')) throw fail('ACE Cover 没有使用完整预演音频结构。');
    if (bundle.metadata.structureControl === 'source-audio-initial-latent'
      && (!(graph['10']?.inputs.denoise > 0 && graph['10'].inputs.denoise < 1)
        || JSON.stringify(graph['10'].inputs.latent_image) !== '["21",0]'
        || graph['21']?.class_type !== 'VAEEncodeAudio' || JSON.stringify(graph['21'].inputs.audio) !== '["20",0]')) throw fail('Stable 音频引导输入或强度无效。');
  }
  if (input.mode === 'text' && (input.plan.revision !== undefined || Object.values(bundle.workflow)
    .some(node => ['VAEEncodeAudio', 'ReferenceTimbreAudio', 'MupuAcePictureControl', 'MupuAceRevisionMask'].includes(node.class_type)))) throw fail('画面结构原创工作流不能包含音频参考或补写节点。');
  validateAceRevisionGraph(bundle, input);
  if (input.provider === 'ace-step15xl' && bundle.referenceKind === 'text-timeline') {
    const graph = bundle.workflow, link = (v, id) => Array.isArray(v) && v.length === 2 && v[0] === id && v[1] === 0;
    if (input.plan.revision || graph['4']?.inputs?.generate_audio_codes !== true
      || graph['6']?.class_type !== 'EmptyAceStep1.5LatentAudio' || graph['6'].inputs.seconds !== Math.min(input.videoDuration, MEDIA_LIMITS.aceNativeSeconds)
      || graph['7']?.class_type !== 'MupuAcePromptSampler' || !link(graph['7'].inputs.positive, '4')
      || !link(graph['7'].inputs.negative, '5') || !link(graph['7'].inputs.latent_image, '6')
      || graph['5']?.class_type !== 'ConditioningZeroOut' || !link(graph['5'].inputs.conditioning, '4')
      || !link(graph['8']?.inputs?.samples, '7') || !link(output.inputs.audio, '8')
      || Object.values(graph).some(n => ['VAEEncodeAudio', 'ReferenceTimbreAudio', 'MupuAcePictureControl'].includes(n.class_type))) {
      throw fail('ACE 原创工作流必须使用音乐规划与空音频，不能引用草稿音色。');
    }
  }
  if (input.provider === 'minimax-music3' && bundle.workflow['4']?.class_type === 'MupuMiniMaxMusic3PictureEncode') {
    // The EOS UI output must describe the conditioning and duration that
    // actually reach this saved audio, not an unrelated branch of the graph.
    const graph = bundle.workflow;
    const link = (value, id, slot) => Array.isArray(value) && value.length === 2 && value[0] === id && value[1] === slot;
    if (bundle.outputNodeId !== '9'
      || graph['6']?.class_type !== 'EmptyMiniMaxMusic3LatentAudio' || graph['6'].inputs?.batch_size !== 1
      || !link(graph['6'].inputs?.seconds, '4', 1)
      || graph['7']?.class_type !== 'KSampler' || !link(graph['7'].inputs?.positive, '4', 0)
      || !link(graph['7'].inputs?.latent_image, '6', 0)
      || graph['8']?.class_type !== 'VAEDecodeAudio' || !link(graph['8'].inputs?.samples, '7', 0)
      || !link(output.inputs.audio, '8', 0)) throw fail('MiniMax 结束检查节点没有完整连接到本次输出音轨。');
  }
  return prefix;
}

function ownAudio(item, bundle, input) {
  const prefix = validateFrozenGraph(bundle, input);
  const outputs = item?.outputs?.[bundle.outputNodeId]?.audio;
  if (!Array.isArray(outputs) || outputs.length !== 1) throw fail('本次任务未返回唯一音轨。', 'COMPANY_MUSIC_RESULT');
  const audio = outputs[0];
  const subfolder = prefix.slice(0, prefix.lastIndexOf('/'));
  if (!audio || audio.type !== 'output' || String(audio.subfolder).replaceAll('\\', '/') !== subfolder
    || typeof audio.filename !== 'string' || !audio.filename.startsWith(`mupu_${input.id}_`)
    || !/^mupu_[0-9a-f-]+_[A-Za-z0-9_.-]+\.flac$/.test(audio.filename) || audio.filename.includes('..')) throw fail('返回音轨不属于本次任务。', 'COMPANY_MUSIC_RESULT');
  return { filename: audio.filename, subfolder, type: 'output' };
}

async function runCompanyMusicJob(job, update, options = {}) {
  const input = validateInput(job);
  const { bytes, wav } = input.mode === 'text' ? {} : await readDraft(job, input);
  let credentials;
  try { credentials = httpSupport.validateCredentials(await options.getCredentials()); }
  catch { throw fail('公司音乐服务凭据缺失或无效，请检查本机配置。'); }
  const request = httpSupport.createRequest(credentials, options.fetch || globalThis.fetch);
  const now = options.now || Date.now, sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const receiptPath = path.join(job.workDir, 'company-remote-attempt.json');
  const graphPath = path.join(job.workDir, 'company-submitted-graph.json');
  const inputSha256 = graphHash({ origin: credentials.origin, input });
  let receipt = await httpSupport.readReceipt(receiptPath);
  const validReceipt = value => value && value.id === input.id && value.provider === input.provider
    && value.transport === 'authenticated-http' && value.origin === credentials.origin
    && value.attempted === true && value.inputSha256 === inputSha256 && SHA.test(value.graphSha256 || '')
    && (!Object.hasOwn(value, 'promptId') || UUID.test(value.promptId));
  if (receipt && !validReceipt(receipt)) throw unknown('本次输入与已保存的原任务不一致，未重新提交。');
  if (!receipt && job.recoverOnly) throw unknown('找不到原任务提交凭据，未创建新任务。');
  let bundle;
  if (!receipt) {
    await update({ stage: 'model_preflight', progress: 4, message: `正在核对 ${MODELS[input.provider]} 的节点与队列。` });
    const info = await request('/object_info');
    const queue = await request('/queue');
    if (!Array.isArray(queue?.queue_running) || !Array.isArray(queue?.queue_pending)) throw fail('无法确认公司音乐任务队列。');
    if (queue.queue_running.length || queue.queue_pending.length) throw fail('公司主机正在生成其他任务，请稍后再试。', 'COMPANY_QUEUE_BUSY');
    const uploadedAudio = input.mode === 'text' ? undefined : { name: `mupu_cover_${input.id}_${input.draftSha256}.wav`, subfolder: '', type: 'input' };
    bundle = buildMusicModelGraph({ provider: input.provider, input, uploadedAudio });
    if (input.mode === 'reference' && ['ace-step15xl','stable-audio3'].includes(input.provider)
      && bundle.referenceKind !== 'audio-cover') throw fail('所选预演生成必须使用实际音频，未提交文字任务。');
    validateFrozenGraph(bundle, input);
    validateGraphSchema(bundle.workflow, info);
    if (bundle.referenceKind === 'audio-cover') {
      await update({ stage: 'uploading_reference', progress: 8, message: '正在上传与画面同长、按原节奏编排的完整草稿。' });
      const form = new FormData();
      form.append('image', new Blob([bytes], { type: 'audio/wav' }), uploadedAudio.name);
      form.append('type', 'input'); form.append('overwrite', 'true');
      const uploaded = await request('/upload/image', { form });
      if (uploaded?.name !== uploadedAudio.name || uploaded?.type !== 'input' || uploaded?.subfolder !== '') throw fail('音频上传回执与本次草稿不一致，未提交生成。');
    }
    const graphSha256 = graphHash(bundle.workflow);
    // Store the exact graph before the submission reservation; recovery never rebuilds it with newer code.
    await httpSupport.atomicJson(graphPath, bundle);
    receipt = { id: input.id, provider: input.provider, transport: 'authenticated-http', origin: credentials.origin,
      inputSha256, graphSha256, attempted: true, stage: 'prompt_reserved', reservedAt: new Date().toISOString() };
    if (await httpSupport.reserve(receiptPath, receipt)) {
      await update({ attempted: true, stage: 'prompt_reserved', progress: 10, message: '已保留唯一生成请求。', receipt });
      let answer;
      try { answer = await request('/prompt', { payload: { prompt: bundle.workflow, client_id: input.id } }); }
      catch { throw unknown('公司音乐任务提交回执未确认；保留原任务，不会重复生成。', receipt); }
      if (!UUID.test(answer?.prompt_id || '')) throw unknown('公司服务没有返回有效任务编号；不会重复提交。', receipt);
      receipt = { ...receipt, promptId: answer.prompt_id, stage: 'remote_generating' };
      try { await httpSupport.atomicJson(receiptPath, receipt); }
      catch { throw unknown('任务已受理，但本机回执保存未完成；未重复提交。', receipt); }
    } else {
      receipt = await httpSupport.readReceipt(receiptPath);
      if (!validReceipt(receipt)) throw unknown('生成请求已被保留，凭据无法核对；未重新提交。');
    }
  }
  if (!receipt.promptId) throw unknown('原提交结果仍未确认，尚无任务编号；未重新生成。', receipt);
  try {
    const stat = await fs.lstat(graphPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) throw new Error();
    bundle = JSON.parse(await fs.readFile(graphPath, 'utf8'));
    validateFrozenGraph(bundle, input);
    if (graphHash(bundle.workflow) !== receipt.graphSha256) throw new Error();
  } catch { throw unknown('原始生成工作流无法核对；未重新提交。', receipt); }
  await update({ attempted: true, stage: 'remote_generating', progress: 15, message: bundle.referenceKind === 'audio-cover'
    ? `${MODELS[input.provider]} 正在参考完整草稿生成纯音乐。`
    : `${MODELS[input.provider]} 正在按画面段落、强弱与节奏提示词生成纯音乐。`, receipt });
  const deadline = now() + (options.timeoutMs ?? 40 * 60_000);
  while (now() < deadline) {
    let history;
    try { history = await request(`/history/${receipt.promptId}`); }
    catch { throw unknown('原任务状态暂时无法读取，稍后可继续取回；未重新生成。', receipt); }
    const item = history?.[receipt.promptId];
    if (item && (item.status?.status_str === 'error' || item.status?.completed === true)) {
      if (item.prompt?.[1] !== receipt.promptId || !item.prompt?.[2] || graphHash(item.prompt[2]) !== receipt.graphSha256) throw unknown('服务端返回的工作流与本次提交不一致，停止导入。', receipt);
    }
    if (item?.status?.status_str === 'error') {
      const duration = validatedMinimaxDurationFailure({ item, bundle, input });
      if (duration) {
        const durationFailure = { jobId: input.id, provider: input.provider, promptId: receipt.promptId,
          graphSha256: receipt.graphSha256, ...inputBinding(input), ...duration };
        await httpSupport.atomicJson(path.join(job.workDir, 'company-failure.json'), { code: 'COMPANY_DURATION_LIMIT', ...durationFailure });
        const error = fail(`音乐到 ${duration.actualDurationSeconds} 秒仍未收尾，本次没有导出音频，需要优化结束段落。`, 'COMPANY_DURATION_LIMIT', receipt);
        error.durationFailure = durationFailure;
        throw error;
      }
      throw fail('公司主机已明确报告本次模型推理失败，请检查任务详情。', 'COMPANY_INFERENCE_FAILED', receipt);
    }
    if (item?.status?.completed === true) {
      const audio = ownAudio(item, bundle, input);
      let plannerAudit;
      if (input.provider === 'ace-step15xl' && (bundle.referenceKind === 'text-timeline' || bundle.metadata.structureControl === 'source-audio-fsq-codes')) {
        try { plannerAudit = JSON.parse(item.outputs['7'].text[0]); } catch { throw fail('缺少 ACE 音乐规划与采样回执。'); }
        const sampling = bundle.workflow['7'].inputs;
        const structuralCover = bundle.metadata.structureControl === 'source-audio-fsq-codes';
        if (plannerAudit.audioReferenceConsumed !== structuralCover || plannerAudit.fullNoise !== true
          || plannerAudit.negativePreservesSameCodes !== true || plannerAudit.nativeForwardUnchanged !== true
          || plannerAudit.apgCalls !== sampling.steps || plannerAudit.steps !== sampling.steps
          || plannerAudit.seed !== input.seed || plannerAudit.cfg !== sampling.cfg || plannerAudit.shift !== sampling.shift
          || !SHA.test(plannerAudit.audioCodesSha256 || '') || !Number.isInteger(plannerAudit.codeCount)
          || plannerAudit.codeCount * 5 < Math.round(Math.min(input.videoDuration, MEDIA_LIMITS.aceNativeSeconds) * 25)) throw fail('ACE 音乐规划回执与实际采样不一致。');
        if (structuralCover && (plannerAudit.audioCodesSource !== 'source-audio-fsq'
          || plannerAudit.sourceInitialized !== false || plannerAudit.timbreReferenceConsumed !== false
          || !SHA.test(plannerAudit.sourceLatentSha256 || '') || !Number.isInteger(plannerAudit.sourceFrames)
          || Math.abs(plannerAudit.sourceFrames / 25 - input.videoDuration) > .08)) throw fail('ACE 预演结构引导路径回执不匹配。');
      }
      let revisionAudit;
      try { revisionAudit = validateAceRevisionAudit({ item, bundle, input, rendered44100Frames: wav?.frames }); }
      catch (error) { throw fail(error.message, error.code || 'COMPANY_MUSIC_AUDIT_INVALID', receipt); }
      await update({ attempted: true, stage: 'remote_verifying', progress: 90, message: '生成已完成，正在下载并核对实际音轨。', receipt });
      let buffer;
      try { buffer = await request(`/view?${new URLSearchParams(audio)}`, { audio: true }); }
      catch { throw unknown('原任务音轨下载未完成，可继续取回；未重新生成。', receipt); }
      const flac = httpSupport.validateFlac(buffer);
      let completion, revision;
      try {
        completion = validateMinimaxCompletion({ item, bundle, input, measurements: flac });
        revision = validateAceRevisionCoverage(revisionAudit, flac);
      }
      catch (error) { throw fail(error.message, error.code || 'COMPANY_MUSIC_AUDIT_INVALID', receipt); }
      const measurements = { ...flac, ...(completion ? { completion } : {}), ...(revision ? { revision } : {}), ...(plannerAudit ? { plannerAudit } : {}),
        musicalCompletionVerified: false, vocalAbsenceVerified: false };
      const destination = path.join(job.workDir, 'company-candidate.flac');
      const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
      try { await fs.writeFile(temporary, buffer, { flag: 'wx', mode: 0o600 }); await fs.rename(temporary, destination); }
      finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
      const referenceAudit = { jobId: input.id, provider: input.provider, referenceKind: bundle.referenceKind,
        ...inputBinding(input),
        graphSha256: receipt.graphSha256, promptId: receipt.promptId, sourceDurationSeconds: input.mode === 'text' ? input.videoDuration : wav.durationSeconds,
        outputDurationSeconds: measurements.duration, audioReferenceConsumed: bundle.referenceKind === 'audio-cover',
        ...(plannerAudit?.audioCodesSource === 'source-audio-fsq' ? { previewControl: 'semantic-codes-without-timbre' } : {}),
        ...(revision ? { revision: { ...input.plan.revision, generationFrameRanges: revision.generationFrameRanges,
          targetAudioCovered: true, finalOutsidePcmMustBeCopiedFromOriginal: true, outsidePcmPreservedByModel: false } } : {}) };
      const output = { filename: 'company-candidate.flac', sha256: hash(buffer), size: buffer.length, duration: measurements.duration };
      await httpSupport.atomicJson(path.join(job.workDir, 'company-result.json'), { referenceAudit, output, measurements, metadata: bundle.metadata });
      await httpSupport.atomicJson(path.join(job.workDir, 'company-history.json'), item);
      const completionAudit = completion ? { ...completion, provider: input.provider, promptId: receipt.promptId, graphSha256: receipt.graphSha256,
        ...inputBinding(input) } : undefined;
      return { candidates: [{ path: destination, filename: `${input.provider}-${input.id}.flac`, title: `${MODELS[input.provider]} 器乐候选`, duration: measurements.duration }], referenceAudit,
        ...(completionAudit ? { completionAudit } : {}),
        measurements, receipt: { ...receipt, stage: 'completed', output } };
    }
    await sleep(options.pollMs ?? 2500);
  }
  throw unknown('等待原任务超时；它可能仍在生成，请检查原任务继续取回。', receipt);
}

module.exports = { runCompanyMusicJob, validateInput, validateGraphSchema, validateFrozenGraph, graphHash, ownAudio, MODELS };
