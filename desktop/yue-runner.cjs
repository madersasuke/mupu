'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);

const MEDIA_LIMITS = require('../shared/media-limits.cjs');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{64}$/i;
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);

function validateInput(job) {
  if (!job || !UUID.test(job.id) || typeof job.workDir !== 'string' || !path.isAbsolute(job.workDir)) throw new Error('YuE2 任务目录或 ID 无效。');
  if (typeof job.prompt !== 'string' || !job.prompt.trim()) throw new Error('YuE2 配乐提示词无效。');
  if (job.mode === 'text') {
    if (['draftSong', 'draftSongPath', 'draftSha256', 'draftSeed', 'scoreAbc', 'scoreAbcPath', 'abcSha256', 'sourceAbcSha256', 'reference', 'referencePath']
      .some(key => Object.hasOwn(job, key))) throw new Error('基于画面结构生成不能接收预演、输入乐谱或参考音频。');
    if (job.inputKind !== 'picture-structure' || !SHA.test(job.scoreSha256 || '') || !SHA.test(job.planSha256 || '')
      || !job.plan || typeof job.plan !== 'object' || Array.isArray(job.plan) || job.plan.revision !== undefined
      || Buffer.byteLength(canonical(job.plan)) > MEDIA_LIMITS.maxPlanBytes || sha256(canonical(job.plan)) !== job.planSha256.toLowerCase()) throw new Error('YuE2 画面结构方案或指纹校验失败。');
    if (!Number.isFinite(job.videoDuration) || job.videoDuration < 1 || job.videoDuration > MEDIA_LIMITS.maxVideoSeconds
      || !Number.isSafeInteger(job.seed) || job.seed < 0 || job.seed > 2147483647) throw new Error('YuE2 文本任务时长或种子无效。');
    return { id: job.id, provider: 'yue2', mode: 'text', inputKind: 'picture-structure', prompt: job.prompt,
      plan: JSON.parse(canonical(job.plan)), planSha256: job.planSha256.toLowerCase(), scoreSha256: job.scoreSha256.toLowerCase(),
      videoDuration: job.videoDuration, seed: job.seed };
  }
  if (typeof job.scoreAbc !== 'string' || !job.scoreAbc.trim() || job.scoreAbc.length > 500000 || !/^X:/m.test(job.scoreAbc)) throw new Error('YuE2 需要完整的器乐 ABC 乐谱。');
  if (!SHA.test(job.scoreSha256 || '') || !SHA.test(job.abcSha256 || '') || sha256(Buffer.from(job.scoreAbc, 'utf8')) !== job.abcSha256.toLowerCase()) throw new Error('YuE2 乐谱校验失败。');
  if (!Number.isFinite(job.videoDuration) || job.videoDuration < 1 || job.videoDuration > MEDIA_LIMITS.previewDurationLimit('yue2')) throw new Error('YuE2 预演参考支持 1–900 秒。');
  if (job.seed !== undefined && (!Number.isSafeInteger(job.seed) || job.seed < 0)) throw new Error('YuE2 种子无效。');
  const cover = job.draftSha256 !== undefined || job.draftSongPath !== undefined;
  if (cover && (!SHA.test(job.draftSha256 || '') || job.draftSongPath !== path.join(job.workDir, 'draft-song.wav'))) throw new Error('YuE2 转谱草稿路径或校验值无效。');
  return { id: job.id, prompt: job.prompt, scoreAbc: job.scoreAbc, scoreSha256: job.scoreSha256.toLowerCase(),
    abcSha256: job.abcSha256.toLowerCase(), videoDuration: job.videoDuration, seed: job.seed ?? 20261021,
    ...(cover ? { draftSha256: job.draftSha256.toLowerCase() } : {}) };
}

function companyPaths(id, env = process.env) {
  if (!UUID.test(id)) throw new Error('Invalid YuE2 job ID.');
  const host = env.MUPU_YUE_HOST;
  if (typeof host !== 'string' || !host) throw new Error('Windows 直连需要显式配置 MUPU_YUE_HOST。');
  const octets = host.split('.').map(Number);
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || octets.some(value => value > 255) || !(
    octets[0] === 10 || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) || (octets[0] === 192 && octets[1] === 168))) throw new Error('YuE2 公司主机须为内网 IPv4 地址。');
  const root = env.MUPU_YUE_ROOT;
  if (typeof root !== 'string' || !root) throw new Error('Windows 直连需要显式配置 MUPU_YUE_ROOT。');
  if (!/^[A-Za-z]:\\[A-Za-z0-9 _.-]+(?:\\[A-Za-z0-9 _.-]+)*$/.test(root) || root.split('\\').some(part => part === '.' || part === '..')) throw new Error('YuE2 公司安装目录无效。');
  const shareRoot = `\\\\${host}\\${root[0].toUpperCase()}$\\${root.slice(3)}`;
  return { host, root, remoteDir: path.win32.join(root, 'mupu-jobs', id), shareDir: path.win32.join(shareRoot, 'mupu-jobs', id) };
}

function launcherArgs(paths, id, scriptPath) {
  // Invoke the bundled fixed CIM script inline. -File may be denied by the
  // user's execution policy; no policy settings or bypass flags are changed.
  const validated = companyPaths(id, { MUPU_YUE_HOST: paths.host, MUPU_YUE_ROOT: paths.root });
  const source = require('node:fs').readFileSync(scriptPath, 'utf8').replace(/^\uFEFF/, '');
  const command = `& {\n${source}\n} -CompanyHost '${validated.host}' -RemoteRoot '${validated.root}' -JobId '${id}'`;
  return ['-NoProfile', '-NonInteractive', '-Command', command];
}

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
}

async function writeExclusive(file, value) {
  try { await fs.writeFile(file, JSON.stringify(value, null, 2), { encoding: 'utf8', flag: 'wx' }); return true; }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
}

function unknown(message, receipt) {
  const error = new Error(message);
  error.code = 'UNKNOWN_SUBMISSION';
  error.receipt = receipt;
  return error;
}

async function runYueWindowsJob(job, update, options = {}) {
  const input = validateInput(job);
  if (input.mode === 'text') throw new Error('YuE2 基于画面结构生成需要已更新的公司 HTTP 服务，旧 Windows 直连不支持此路线。');
  if (input.draftSha256) throw new Error('自动转谱需要已配置的公司 HTTP 服务。');
  const locations = companyPaths(input.id, options.env);
  const workerPath = options.workerPath || path.join(__dirname, 'yue-worker.py');
  const launcherPath = options.launcherPath || path.join(__dirname, 'yue-launch.ps1');
  const transport = options.transport || {
    mkdir: directory => fs.mkdir(directory, { recursive: true }),
    read: readJson,
    copy: (source, destination) => fs.copyFile(source, destination),
    write: writeExclusive,
    launch: args => execFile('powershell.exe', args, { windowsHide: true, timeout: 60000, maxBuffer: 100000 }),
  };
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const timeoutMs = options.timeoutMs ?? 31 * 60_000;
  const now = options.now || Date.now;
  const localReceiptPath = path.join(job.workDir, 'yue-remote-attempt.json');
  const remoteInput = { ...input, comfyRoot: locations.root };
  const inputHash = sha256(JSON.stringify(remoteInput));
  await fs.mkdir(job.workDir, { recursive: true });
  let receipt = await readJson(localReceiptPath);
  if (receipt && (receipt.id !== input.id || receipt.inputSha256 !== inputHash)) throw new Error('YuE2 已保留的任务与本次乐谱不一致。');
  if (!receipt && job.recoverOnly === true) throw unknown('YuE2 恢复操作找不到原始任务凭据，无法安全恢复；未创建或重新提交远程任务。', { id: input.id });

  if (!receipt) {
    await transport.mkdir(locations.shareDir);
    const remoteInputPath = path.win32.join(locations.shareDir, 'input.json');
    const remoteWorkerPath = path.win32.join(locations.shareDir, 'yue-worker.py');
    const created = await transport.write(remoteInputPath, remoteInput);
    if (!created) {
      const existing = await transport.read(remoteInputPath);
      if (sha256(JSON.stringify(existing)) !== inputHash) throw new Error('公司主机上的同名 YuE2 任务输入不一致。');
    }
    await transport.copy(workerPath, remoteWorkerPath);
    receipt = { id: input.id, inputSha256: inputHash, host: locations.host, remoteDir: locations.remoteDir, attempted: true, stage: 'remote_reserved', reservedAt: new Date().toISOString() };
    const reserved = await writeExclusive(localReceiptPath, receipt);
    if (reserved) {
      await update({ attempted: true, stage: 'remote_reserved', message: '已保留公司 YuE2 任务，正在启动。', receipt });
      try {
        const launched = await transport.launch(launcherArgs(locations, input.id, launcherPath));
        const outcome = JSON.parse(launched.stdout.replace(/^\uFEFF/, '').trim());
        if (outcome.ReturnValue !== 0 || !Number.isInteger(outcome.ProcessId) || outcome.ProcessId < 1) throw new Error('公司主机未确认 YuE2 进程启动。');
        receipt = { ...receipt, processId: outcome.ProcessId, launchedAt: new Date().toISOString() };
        await fs.writeFile(path.join(job.workDir, 'yue-launch-result.json'), JSON.stringify(receipt, null, 2), 'utf8');
      } catch (error) {
        throw unknown(`YuE2 远程启动结果未确认；保留任务记录并避免重复提交。${error.message}`, receipt);
      }
    }
  }

  const deadline = now() + timeoutMs;
  let lastStatus = '';
  while (now() < deadline) {
    let status;
    try { status = await transport.read(path.win32.join(locations.shareDir, 'status.json')); }
    catch (error) { throw unknown(`YuE2 任务状态暂时无法读取：${error.message}`, receipt); }
    if (status && status.id !== input.id) throw unknown('YuE2 返回的任务标识不一致。', receipt);
    if (status) {
      const serialized = JSON.stringify(status);
      if (serialized !== lastStatus) {
        lastStatus = serialized;
        await fs.writeFile(path.join(job.workDir, 'yue-remote-status.json'), serialized, 'utf8');
        await update({ attempted: true, stage: status.stage, progress: status.progress, message: status.message,
          receipt: { ...receipt, promptId: status.promptId, remoteStatus: status.status } });
      }
      if (status.status === 'completed') {
        const audit = status.generationAudit;
        if (!audit || typeof audit.truncated !== 'boolean' || !Number.isSafeInteger(audit.frames) || audit.frames < 1 || !Number.isFinite(audit.durationSeconds) || audit.durationSeconds <= 0 || audit.abcSha256 !== input.abcSha256) throw unknown('YuE2 原生生成截断检查信息缺失或乐谱不一致。', receipt);
        const candidates = status.candidates;
        if (!Array.isArray(candidates) || candidates.length !== 1) throw unknown('YuE2 返回的音频结果无效。', receipt);
        const output = candidates[0];
        if (!/^candidate\.(wav|flac|mp3|ogg)$/.test(output.filename || '') || !SHA.test(output.sha256 || '') || !Number.isSafeInteger(output.size) || output.size <= 44 || output.size > MEDIA_LIMITS.maxGeneratedAudioBytes || !Number.isFinite(output.duration) || output.duration <= 0 || output.duration > MEDIA_LIMITS.yueNativeSeconds + 2) throw unknown('YuE2 音频验收信息无效。', receipt);
        const localPath = path.join(job.workDir, `yue-${output.filename}`);
        await transport.copy(path.win32.join(locations.shareDir, output.filename), localPath);
        const buffer = await fs.readFile(localPath);
        if (buffer.length !== output.size || sha256(buffer) !== output.sha256.toLowerCase()) throw unknown('YuE2 下载音频完整性校验失败。', receipt);
        return { candidates: [{ path: localPath, filename: `yue-${output.filename}`, title: 'YuE2 器乐候选', duration: output.duration }],
          generationAudit: audit, measurements: status.measurements,
          receipt: { ...receipt, promptId: status.promptId, measurements: status.measurements, generationAudit: audit } };
      }
      if (status.status === 'error') {
        const error = new Error(status.message || '公司 YuE2 任务失败。');
        error.code = status.code || 'YUE_REMOTE_ERROR';
        error.remoteStatus = status.status;
        error.submitted = status.submitted === true;
        error.receipt = { ...receipt, promptId: status.promptId, remoteStatus: status.status, submitted: status.submitted === true };
        throw error;
      }
      if (status.status === 'unknown') throw unknown(status.message || 'YuE2 提交结果未知，请核对已有任务。', { ...receipt, promptId: status.promptId });
    }
    await sleep(options.pollMs ?? 2000);
  }
  throw unknown('YuE2 等待超时，任务可能仍在公司主机运行。幕谱保留任务且不会自动重提。', receipt);
}

async function savedTransport(job) {
  const file = path.join(job.workDir, 'yue-remote-attempt.json');
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) throw new Error('Invalid receipt');
    const receipt = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!receipt || receipt.id !== job.id || receipt.attempted !== true || !SHA.test(receipt.inputSha256 || '')) throw new Error('Invalid receipt');
    if (receipt.transport === undefined || receipt.transport === 'windows-direct') return 'windows-direct';
    if (receipt.transport === 'authenticated-http') return 'authenticated-http';
    throw new Error('Invalid transport');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw unknown('YuE2 已保存的任务凭据无效，无法安全恢复；未重新提交任务。', { id: job.id });
  }
}

async function runYueJob(job, update, options = {}) {
  validateInput(job);
  const saved = await savedTransport(job);
  if (!saved && job.recoverOnly === true) throw unknown('YuE2 恢复操作找不到原始任务凭据，无法安全恢复；未创建或重新提交远程任务。', { id: job.id });
  const env = options.env || process.env;
  const transport = saved || (options.transport || env.MUPU_YUE_TRANSPORT === 'windows-direct' ? 'windows-direct' : 'authenticated-http');
  if (transport === 'windows-direct') return runYueWindowsJob(job, update, options);
  // Lazy loading keeps the HTTP runner free to share validateInput without a module cycle.
  const { runYueHttpJob } = require('./yue-http-runner.cjs');
  const getCredentials = options.getCredentials || (() => require('./yue-auth.cjs').loadYueCredentials({ env }));
  return runYueHttpJob(job, update, { ...options, getCredentials });
}

module.exports = { runYueJob, runYueWindowsJob, validateInput, companyPaths, launcherArgs };
