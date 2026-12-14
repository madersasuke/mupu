'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { browserUseCommand, sunoRuntimeEnvironment, embeddedSunoScript } = require('./runtime-paths.cjs');

function browserUseExecutable() {
  return browserUseCommand().executable;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
}

async function runSunoJob(job, update, scriptPath, options = {}) {
  const mode = job.mode || 'prompt-only';
  if (!['prompt-only', 'arrange-draft', 'text', 'infill'].includes(mode)) throw new Error('不支持的 Suno 网页任务模式。');
  const text = mode === 'text';
  const infill = mode === 'infill';
  const musicPlan = text ? JSON.stringify(job.plan, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value) : undefined;
  if (text && (!musicPlan || !/^[a-f0-9]{64}$/.test(job.scoreSha256 || '') || !/^[a-f0-9]{64}$/.test(job.planSha256 || '')
    || createHash('sha256').update(musicPlan).digest('hex') !== job.planSha256
    || ['referencePath', 'draftSongPath', 'draftSha256', 'scoreAbc', 'abcSha256'].some(key => Object.hasOwn(job, key)))) {
    throw new Error('Suno 画面结构任务不能混入音乐预演、参考音频或输入乐谱。');
  }
  if (infill && (!/^[a-f0-9]{64}$/.test(job.baseAudioSha256 || '') || !/^[a-f0-9]{64}$/.test(job.scoreSha256 || '')
    || !Number.isFinite(job.startSeconds) || !Number.isFinite(job.endSeconds)
    || job.startSeconds < 0 || job.endSeconds - job.startSeconds < 10 || job.endSeconds - job.startSeconds > 60
    || typeof job.infillLyrics !== 'string' || !job.infillLyrics.trim()
    || (!job.continueSerialNo && !job.sourceTitle)
    || ['referencePath', 'draftSongPath', 'draftSha256', 'scoreAbc', 'abcSha256'].some(key => Object.hasOwn(job, key)))) {
    throw new Error('Suno 局部调整任务参数无效，或混入了外部音频/乐谱输入。');
  }
  const selectedScript = mode === 'arrange-draft'
    ? path.join(path.dirname(scriptPath), 'suno-browser-arrange.py') : scriptPath;
  if (!fs.existsSync(selectedScript)) throw new Error('Suno 浏览器脚本缺失。');
  const cli = browserUseCommand(options);
  const workDir = path.resolve(job.workDir || job.dir);
  const inputPath = path.join(workDir, 'job-input.json');
  const progressPath = path.join(workDir, 'progress.json');
  const attemptAckPath = path.join(workDir, 'attempt-ack.json');
  const uploadAckPath = path.join(workDir, 'upload-ack.json');
  const generationAckPath = path.join(workDir, 'generation-ack.json');
  const resultPath = path.join(workDir, 'result.json');
  const logPath = path.join(workDir, 'browser-use-output.log');
  fs.writeFileSync(inputPath, JSON.stringify({
    id: job.id,
    workDir,
    mode,
    ...(text ? { inputKind: 'picture-structure', musicPlan, planSha256: job.planSha256 }
      : infill ? {
          continueSerialNo: job.continueSerialNo || '',
          sourceJobId: job.sourceJobId || '',
          candidateIndex: job.candidateIndex ?? 0,
          baseAudioSha256: job.baseAudioSha256,
          startSeconds: job.startSeconds,
          endSeconds: job.endSeconds,
          infillLyrics: job.infillLyrics,
          sourceTitle: job.sourceTitle || '',
        }
      : mode === 'prompt-only' ? { referencePath: job.referencePath, referenceMode: 'local-guidance' }
      : { draftSongPath: job.draftSongPath, draftSha256: job.draftSha256 }),
    videoDuration: job.videoDuration,
    verifiedDuration: job.verifiedDuration,
    promptPath: job.promptPath,
    prompt: job.prompt,
    requestId: job.requestId,
    scoreSha256: job.scoreSha256,
    projectId: job.projectId,
    projectName: job.projectName,
  }, null, 2), 'utf8');
  const script = embeddedSunoScript(fs.readFileSync(selectedScript, 'utf8'), Boolean(options.browserEndpoint));
  const childEnv = sunoRuntimeEnvironment(options);
  const log = fs.createWriteStream(logPath, { flags: 'w' });
  let written = 0;
  let diagnostic = '';
  const capture = (data) => {
    if (written >= 2_000_000) return;
    const chunk = Buffer.from(data).subarray(0, 2_000_000 - written);
    written += chunk.length;
    log.write(chunk);
    diagnostic = (diagnostic + chunk.toString('utf8')).slice(-16384);
  };
  const child = spawn(cli.executable, cli.args, {
    cwd: workDir,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...childEnv,
      MUPU_SUNO_JOB: inputPath,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
    },
  });
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  child.stdin.end(script);
  let lastProgress = '';
  let interactionShown = false;
  const acknowledge = (destination, value) => {
    if (fs.existsSync(destination)) return;
    const temporary = `${destination}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(value), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporary, destination);
  };
  const readProgress = async () => {
    const progress = readJson(progressPath);
    if (!progress || progress.id !== job.id) return;
    const serialized = JSON.stringify(progress);
    if (serialized === lastProgress) return;
    lastProgress = serialized;
    if (progress.interactionRequired === true && !interactionShown) {
      await options.onInteractionRequired?.();
      interactionShown = true;
    } else if (progress.interactionRequired === false && interactionShown) {
      await options.onInteractionResolved?.();
      interactionShown = false;
    }
    await update({
      stage: progress.stage,
      message: progress.message,
      progress: progress.progress,
      attempted: progress.attempted,
      receipt: progress.receipt,
    });
    if ((mode === 'prompt-only' || text || infill) && progress.attempted === true) {
      acknowledge(attemptAckPath, { id: job.id, attempted: true });
    } else if (mode === 'arrange-draft') {
      if (progress.attempted === true && progress.stage === 'compatibility_upload_reserved' && progress.compatibilityUploadAttempted === true
          && typeof progress.uploadAttemptId === 'string' && /^[a-z0-9-]{8,100}$/i.test(progress.uploadAttemptId)) {
        acknowledge(uploadAckPath, { id: job.id, attemptId: progress.uploadAttemptId,
          stage: 'compatibility_upload', attempted: true });
      }
      if (progress.attempted === true && progress.stage === 'generation_reserved' && progress.generationAttempted === true
          && typeof progress.generationAttemptId === 'string' && /^[a-z0-9-]{8,100}$/i.test(progress.generationAttemptId)) {
        acknowledge(generationAckPath, { id: job.id, attemptId: progress.generationAttemptId,
          stage: 'generation', attempted: true });
      }
    }
  };
  // Window creation may take longer than a poll. Serialize show/hide with
  // progress persistence so a resolved login cannot overtake its pending show.
  let syncing = Promise.resolve();
  const syncProgress = () => {
    syncing = syncing.catch(() => {}).then(readProgress);
    return syncing;
  };
  const interval = setInterval(() => { void syncProgress().catch(() => {}); }, 1000);
  const timeout = setTimeout(() => child.kill(), (mode === 'arrange-draft' ? 35 : 20) * 60_000);
  let exitCode;
  try {
    exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => resolve(code ?? 1));
    });
    await syncProgress();
  } finally {
    clearInterval(interval);
    clearTimeout(timeout);
    log.end();
  }

  const progress = readJson(progressPath);
  const result = readJson(resultPath);
  if (exitCode === 0 && Array.isArray(result?.candidates) && result.candidates.length >= 1 && result.candidates.length <= 2
      && result.candidates.every(item => typeof item?.path === 'string' && fs.existsSync(item.path))) {
    return { ...(text ? { structureAudit: result.structureAudit } : {}), candidates: result.candidates.map(item => {
      let whole = {};
      if (infill && item.nativeWholeSong === true) {
        const action = result.receipt?.wholeActions?.[item.sourceSerialNo];
        if (!/^[a-zA-Z0-9_-]{1,200}$/.test(item.sourceSerialNo || '')
            || !/^[a-zA-Z0-9_-]{1,200}$/.test(item.serialNo || '')
            || !['concat', 'concat_infilling'].includes(item.providerType)
            || item.sourceSerialNo === item.serialNo || action?.status !== 'completed'
            || action.sourceSerialNo !== item.sourceSerialNo || action.acceptedSerialNo !== item.serialNo
            || action.wholeType !== item.providerType) {
          throw Object.assign(new Error('Suno 原生整曲来源记录未核对，保留原任务供恢复。'), { code: 'UNKNOWN_SUBMISSION' });
        }
        whole = { nativeWholeSong: true, sourceSerialNo: item.sourceSerialNo, providerType: item.providerType };
      }
      return { path: item.path, filename: item.filename, title: item.title, duration: item.duration,
        ...(typeof item.serialNo === 'string' && item.serialNo ? { serialNo: item.serialNo } : {}), ...whole };
    }) };
  }
  if (exitCode === 0 && result && typeof result.path === 'string' && fs.existsSync(result.path)) {
    return { path: result.path, filename: result.filename };
  }
  const validationRejected = infill && progress?.confirmedValidationRejection === true
    && progress?.status === 'failed' && progress?.receipt?.status === 'validation_rejected'
    && progress?.receipt?.pageError === '风格流派长度不能超过1000个字符';
  const uncertain = !validationRejected && (progress?.attempted === true || progress?.status === 'unknown');
  const error = new Error(uncertain
    ? 'Suno 生成操作可能已提交，结果需要在原网页核对。幕谱不会自动重复生成。'
    : progress?.message || 'Browser Use 未能完成 Suno 网页操作。');
  if (validationRejected) { error.code = 'SUNO_INFILL_STYLE_LIMIT'; error.confirmedFailure = true; }
  else if (uncertain) error.code = 'UNKNOWN_SUBMISSION';
  else if (progress?.interactionRequired === true) error.code = 'SUNO_INTERACTION_REQUIRED';
  else if (/Unicode(?:Encode|Decode)Error/.test(diagnostic) && /surrogates not allowed|codec can't (?:encode|decode)/.test(diagnostic)) error.code = 'SUNO_SCRIPT_ENCODING';
  if (uncertain && mode === 'arrange-draft' && progress?.compatibilityUploadAttempted === true && !progress?.generationAttempted) {
    const preflightFailure = /生成前的源音频|生成按钮费用或状态/.test(progress?.message || '');
    error.publicMessage = preflightFailure
      ? '预演音频已上传，但生成前网页校验未通过，尚未提交 BGM 生成。请检查更新并保留原任务，不要重复上传。'
      : '参考草稿已提交上传，但尚未提交 BGM 生成。上传后的网页处理未完成；请核对原任务，勿重复上传。';
  }
  throw error;
}

module.exports = { runSunoJob, browserUseExecutable };
