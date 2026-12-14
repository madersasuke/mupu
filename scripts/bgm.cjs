'use strict';

const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const SHA = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const LOCAL = Symbol('local BGM error');
const STYLES = ['epic', 'ambient', 'tension', 'guofeng', 'emotional', 'electronic'];
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

function fail(message, code = 'BGM_INPUT_INVALID') {
  const error = new Error(message);
  error.code = code;
  error[LOCAL] = true;
  return error;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function absolute(value, name) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0')) throw fail(`${name}须为绝对路径。`);
  return path.resolve(value);
}

function samePath(a, b) {
  return process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
}

function inside(file, directory) {
  const relative = path.relative(directory, file);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }

function number(value, min, max, name, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) throw fail(`${name}超出允许范围。`);
  return value;
}

function text(value, name, limit, empty = false) {
  if (typeof value !== 'string' || value.length > limit || (!empty && !value.trim()) || value.includes('\0')) throw fail(`${name}无效。`);
  return value;
}

function validateOptions(raw, duration) {
  if (!object(raw)) throw fail('请提供有效的 scoreOptions。');
  const fields = ['duration', 'bpm', 'style', 'seed', 'intensity', 'fadeIn', 'fadeOut', 'hitPoints', 'cues', 'motionGuide'];
  if (Object.keys(raw).some(key => !fields.includes(key))) throw fail('scoreOptions 包含不支持的字段。');
  if (raw.duration !== undefined) number(raw.duration, 1, 180, '输入片长');
  number(duration, 1, 180, '实际视频片长');
  const options = {
    duration,
    bpm: number(raw.bpm ?? 96, 40, 180, 'BPM', true),
    style: raw.style ?? 'epic',
    seed: number(raw.seed ?? 20261021, 0, 0xffffffff, '种子', true),
    intensity: number(raw.intensity ?? 65, 0, 100, '音乐强度'),
    fadeIn: number(raw.fadeIn ?? Math.min(0.4, duration), 0, duration, '开头包络'),
    fadeOut: number(raw.fadeOut ?? Math.min(1.5, duration), 0, duration, '结尾包络'),
    hitPoints: [], cues: [],
  };
  if (!STYLES.includes(options.style)) throw fail('配乐风格无效。');
  const hits = raw.hitPoints ?? [];
  if (!Array.isArray(hits) || hits.length > 1000) throw fail('画面重音列表无效。');
  for (const hit of hits) {
    number(hit, 0, duration, '画面重音时间');
    if (hit === duration || options.hitPoints.includes(hit)) throw fail('画面重音须在片内且不能重复。');
    options.hitPoints.push(hit);
  }
  options.hitPoints.sort((a, b) => a - b);
  const cues = raw.cues ?? [];
  if (!Array.isArray(cues) || cues.length > 1000) throw fail('画面情绪段落无效。');
  options.cues = cues.map((cue, index) => {
    if (!object(cue) || Object.keys(cue).some(key => !['id', 'start', 'end', 'label', 'emotion', 'energy', 'description'].includes(key))) throw fail('画面情绪段落字段无效。');
    const start = number(cue.start, 0, duration, '段落开始');
    const end = number(cue.end, 0, duration, '段落结束');
    if (end <= start) throw fail('画面情绪段落结束须晚于开始。');
    return { id: text(cue.id ?? `cue-${index + 1}`, '段落编号', 128), start, end,
      label: text(cue.label ?? '', '段落标签', 1000, true),
      emotion: text(cue.emotion ?? '', '段落情绪', 1000, true),
      energy: number(cue.energy, 0, 100, '段落能量'),
      description: text(cue.description ?? '', '段落描述', 4000, true) };
  }).sort((a, b) => a.start - b.start);
  for (let i = 1; i < options.cues.length; i++) {
    if (options.cues[i].start < options.cues[i - 1].end) throw fail('画面情绪段落不能重叠。');
  }
  if (raw.motionGuide !== undefined) {
    try {
      const { validateMotionMusicGuide } = require('../web/lib/motion-music-guide.ts');
      options.motionGuide = validateMotionMusicGuide(raw.motionGuide, duration);
    } catch {
      throw fail('声音源码动态数据无效或与实际视频时长不符。');
    }
  }
  return options;
}

async function regularFile(file) {
  const info = await fs.lstat(file).catch(() => { throw fail('找不到所需本机文件。', 'BGM_FILE_INVALID'); });
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1) throw fail('输入须为非空普通文件。', 'BGM_FILE_INVALID');
  return info;
}

async function hashFile(file) {
  await regularFile(file);
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function readJson(file, limit = 2_000_000) {
  const info = await regularFile(file);
  if (info.size > limit) throw fail('本机任务文件过大。', 'BGM_FILE_INVALID');
  try { return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')); }
  catch { throw fail('本机 JSON 文件无效。', 'BGM_FILE_INVALID'); }
}

async function atomicJson(file, value) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(value, null, 2), 'utf8'); await handle.sync(); }
    finally { await handle.close(); }
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
}

async function scoreBuilder(options) {
  const { buildYueScore } = await import('../web/lib/yue-score.ts');
  return buildYueScore(options);
}

function fingerprint(job) {
  return sha256(canonical({ schemaVersion: 1, id: job.id, workDir: job.workDir,
    video: job.video, scoreOptions: job.scoreOptions, prompt: job.prompt,
    abcSha256: job.abcSha256, videoDuration: job.videoDuration, seed: job.seed,
    analysis: job.analysis ?? null }));
}

async function planBgm(input, deps = {}) {
  if (!object(input)) throw fail('配乐计划输入无效。');
  const requestedDirectory = absolute(input.jobDirectory, '任务目录');
  const parent = await fs.realpath(path.dirname(requestedDirectory)).catch(() => { throw fail('请先创建任务目录的父目录。'); });
  const workDir = path.join(parent, path.basename(requestedDirectory));
  const videoPath = await fs.realpath(absolute(input.videoPath, '视频文件')).catch(() => { throw fail('视频文件不存在。'); });
  await regularFile(videoPath);
  if (inside(videoPath, workDir)) throw fail('原视频不能位于新配乐任务目录内。');
  const prompt = text(input.prompt, '纯音乐配乐提示词', 16000);
  const probe = deps.probeVideo || require('./bgm-media.cjs').probeVideo;
  const video = await probe({ videoPath, ffmpeg: input.ffmpeg, ffprobe: input.ffprobe });
  if (!object(video) || !SHA.test(video.sha256 || '')) throw fail('视频身份校验失败。');
  const duration = number(video.duration, 1, 180, '实际视频片长');
  const scoreOptions = validateOptions(input.scoreOptions, duration);
  const generated = await (deps.buildScore || scoreBuilder)(scoreOptions);
  if (!object(generated) || typeof generated.abc !== 'string' || !object(generated.report)) throw fail('器乐谱生成失败。');
  const job = { schemaVersion: 1, id: crypto.randomUUID(), workDir,
    video: { path: videoPath, sha256: video.sha256, duration }, scoreOptions,
    prompt, scoreAbc: generated.abc, abcSha256: sha256(generated.abc),
    videoDuration: duration, seed: scoreOptions.seed, createdAt: new Date().toISOString() };
  if (input.analysisPath !== undefined) {
    const analysisPath = await fs.realpath(absolute(input.analysisPath, '画面分析文件')).catch(() => { throw fail('画面分析文件不存在。'); });
    if (inside(analysisPath, workDir)) throw fail('画面分析文件不能位于新任务目录内。');
    job.analysis = { path: analysisPath, sha256: await (deps.hashFile || hashFile)(analysisPath) };
    if (!SHA.test(job.analysis.sha256)) throw fail('画面分析文件身份校验失败。');
  }
  job.scoreSha256 = fingerprint(job);
  try { await fs.mkdir(workDir); }
  catch { throw fail('任务目录须为不存在的新目录；原任务未覆盖。', 'BGM_DIRECTORY_EXISTS'); }
  // job.json is the commit marker. An interrupted plan cannot become a runnable job.
  await fs.writeFile(path.join(workDir, 'score.abc'), generated.abc, { flag: 'wx', mode: 0o600 });
  await fs.writeFile(path.join(workDir, 'prompt.txt'), prompt, { flag: 'wx', mode: 0o600 });
  await fs.writeFile(path.join(workDir, 'score-report.json'), JSON.stringify(generated.report, null, 2), { flag: 'wx', mode: 0o600 });
  await fs.writeFile(path.join(workDir, 'job.json'), JSON.stringify(job, null, 2), { flag: 'wx', mode: 0o600 });
  return { schemaVersion: 1, command: 'plan', id: job.id, jobDirectory: workDir,
    jobPath: path.join(workDir, 'job.json'), scorePath: path.join(workDir, 'score.abc'),
    scoreReportPath: path.join(workDir, 'score-report.json'), scoreSha256: job.scoreSha256,
    videoDuration: duration, generated: false };
}

async function loadFrozenJob(jobDirectory, deps = {}) {
  const requested = absolute(jobDirectory, '任务目录');
  const real = await fs.realpath(requested).catch(() => { throw fail('配乐任务目录不存在。'); });
  const job = await readJson(path.join(real, 'job.json'));
  if (!object(job) || job.schemaVersion !== 1 || !UUID.test(job.id || '') || typeof job.workDir !== 'string' ||
      !samePath(job.workDir, real) || !object(job.video) || typeof job.video.path !== 'string' ||
      !path.isAbsolute(job.video.path) || !SHA.test(job.video.sha256 || '') ||
      !SHA.test(job.abcSha256 || '') || !SHA.test(job.scoreSha256 || '')) throw fail('冻结任务结构无效。', 'BGM_JOB_CHANGED');
  const duration = number(job.video.duration, 1, 180, '冻结视频片长');
  const normalized = validateOptions(job.scoreOptions, duration);
  if (canonical(normalized) !== canonical(job.scoreOptions) || job.videoDuration !== duration || job.seed !== normalized.seed) throw fail('冻结任务参数已变化。', 'BGM_JOB_CHANGED');
  text(job.prompt, '冻结配乐提示词', 16000);
  text(job.scoreAbc, '冻结器乐谱', 500000);
  if (sha256(job.scoreAbc) !== job.abcSha256 || fingerprint(job) !== job.scoreSha256) throw fail('冻结任务指纹不一致。', 'BGM_JOB_CHANGED');
  const [abc, prompt, report, rebuilt] = await Promise.all([
    fs.readFile(path.join(real, 'score.abc'), 'utf8'), fs.readFile(path.join(real, 'prompt.txt'), 'utf8'),
    readJson(path.join(real, 'score-report.json')), (deps.buildScore || scoreBuilder)(normalized),
  ]).catch(error => { if (error[LOCAL]) throw error; throw fail('冻结谱面文件无法核对。', 'BGM_JOB_CHANGED'); });
  if (abc !== job.scoreAbc || prompt !== job.prompt || rebuilt.abc !== job.scoreAbc || canonical(report) !== canonical(rebuilt.report)) throw fail('冻结谱面、提示词或报告已变化。', 'BGM_JOB_CHANGED');
  if (inside(job.video.path, real) || await (deps.hashFile || hashFile)(job.video.path) !== job.video.sha256) throw fail('原视频已变化，请重新建立配乐计划。', 'BGM_SOURCE_CHANGED');
  if (job.analysis !== undefined) {
    if (!object(job.analysis) || typeof job.analysis.path !== 'string' || !path.isAbsolute(job.analysis.path) ||
        !SHA.test(job.analysis.sha256 || '') || inside(job.analysis.path, real) ||
        await (deps.hashFile || hashFile)(job.analysis.path) !== job.analysis.sha256) throw fail('原画面分析文件已变化。', 'BGM_SOURCE_CHANGED');
  }
  return job;
}

const STAGES = {
  http_preflight: '正在核对公司 YuE2 API 与队列。', prompt_reserved: '已保留唯一生成提交。',
  remote_generating: '正在查询原 YuE2 生成任务。', remote_verifying: '正在取回并校验此任务候选。',
  completed: '原始候选已保存，尚需配乐匹配检查。', failed: '生成操作未完成；保留原任务。',
};

function receiptSummary(value) {
  if (!object(value)) return undefined;
  const out = {};
  if (UUID.test(value.id || '')) out.id = value.id;
  if (UUID.test(value.promptId || '')) out.promptId = value.promptId;
  if (SHA.test(value.inputSha256 || '')) out.inputSha256 = value.inputSha256;
  if (value.transport === 'authenticated-http') out.transport = value.transport;
  if (value.attempted === true) out.attempted = true;
  if (['prompt_reserved', 'remote_generating', 'completed'].includes(value.stage)) out.stage = value.stage;
  return out;
}

function safeError(error) {
  if (error?.[LOCAL]) return error;
  if (error?.code === 'YUE_AUTH_CONFIG') return fail('YuE2 本机认证配置缺失或无效。请检查公司提供的 yue2-lan-auth.json 或 MUPU_YUE_AUTH_FILE。', 'YUE_AUTH_CONFIG');
  const errors = {
    PROJECT_STOPPED: '项目已暂停，本次不会提交新的音乐生成任务；保留原任务记录。',
    UNKNOWN_SUBMISSION: 'YuE2 原提交状态尚未确认；保留原任务，使用 recover 查询，不能换编号重提。',
    YUE_QUEUE_BUSY: '公司 YuE2 队列繁忙；本次未创建生成任务。',
    YUE_PREFLIGHT_ERROR: 'YuE2 连接或节点检查未通过，请检查内网连接与本机认证配置。',
    YUE_RESULT_ERROR: 'YuE2 原始候选或生成审计未通过校验。',
    YUE_INFERENCE_ERROR: '公司 YuE2 原生成任务失败，请核对原任务。',
  };
  return fail(errors[error?.code] || '配乐操作失败。已保留本机任务记录，未自动重新提交。', errors[error?.code] ? error.code : 'BGM_OPERATION_FAILED');
}

async function runGeneration(input, recoverOnly, deps = {}) {
  if (!object(input) || Object.keys(input).some(key => key !== 'jobDirectory')) throw fail('生成与恢复只接受冻结任务的 jobDirectory，不能覆盖参数。');
  const job = await loadFrozenJob(input.jobDirectory, deps);
  const progressFile = path.join(job.workDir, 'progress.jsonl');
  const update = async (event = {}) => {
    const stage = Object.hasOwn(STAGES, event.stage) ? event.stage : 'remote_generating';
    const entry = { at: new Date().toISOString(), id: job.id, stage, message: STAGES[stage] };
    if (Number.isFinite(event.progress) && event.progress >= 0 && event.progress <= 100) entry.progress = event.progress;
    if (event.attempted === true) entry.attempted = true;
    const receipt = receiptSummary(event.receipt);
    if (receipt) entry.receipt = receipt;
    const handle = await fs.open(progressFile, 'a', 0o600);
    try { await handle.writeFile(JSON.stringify(entry) + '\n', 'utf8'); await handle.sync(); }
    finally { await handle.close(); }
    // The HTTP runner awaits this update after reserving its receipt and before
    // POST /prompt. Only trusted caller code can supply this final stop check.
    if (stage === 'prompt_reserved' && typeof deps.beforeSubmit === 'function') await deps.beforeSubmit();
  };
  try {
    const runner = deps.generate || require('../desktop/yue-http-runner.cjs').runYueHttpJob;
    const credentials = deps.getCredentials || (() => require('../desktop/yue-auth.cjs').loadYueCredentials({
      userDataDir: process.env.APPDATA ? path.join(process.env.APPDATA, '幕谱') : undefined,
      exeDir: path.dirname(process.execPath), homeDir: os.homedir(),
    }));
    const output = await runner({ ...job, recoverOnly }, update, { getCredentials: credentials });
    if (!object(output) || !Array.isArray(output.candidates) || output.candidates.length !== 1) throw fail('YuE2 没有返回唯一器乐候选。', 'YUE_RESULT_ERROR');
    const candidates = [];
    for (const candidate of output.candidates) {
      const file = absolute(candidate.path, '候选音轨');
      if (!inside(file, job.workDir) || !samePath(await fs.realpath(file), file)) throw fail('候选音轨不属于当前任务目录。', 'YUE_RESULT_ERROR');
      const duration = number(candidate.duration, 0.001, 190, '候选时长');
      candidates.push({ path: file, filename: path.basename(file), sha256: await (deps.hashFile || hashFile)(file), duration, title: 'YuE2 器乐候选' });
    }
    const audit = output.generationAudit;
    if (!object(audit) || audit.id !== job.id || audit.abcSha256 !== job.abcSha256 || typeof audit.truncated !== 'boolean' ||
        !Number.isSafeInteger(audit.frames) || audit.frames < 1 || !Number.isFinite(audit.durationSeconds) ||
        audit.durationSeconds <= 0 || audit.durationSeconds > 180 || Math.abs(audit.durationSeconds - audit.frames / 25) > 1e-7) throw fail('原生生成审计不属于此冻结任务。', 'YUE_RESULT_ERROR');
    const result = { schemaVersion: 1, jobId: job.id, scoreSha256: job.scoreSha256, provider: 'yue2',
      candidates, generationAudit: { id: audit.id, abcSha256: audit.abcSha256, truncated: audit.truncated,
        frames: audit.frames, durationSeconds: audit.durationSeconds, musicalCompletionVerified: false },
      receipt: receiptSummary(output.receipt), createdAt: new Date().toISOString(), accepted: false };
    if (object(output.measurements)) {
      result.measurements = {};
      for (const key of ['sampleRate', 'channels', 'bitsPerSample', 'frames', 'duration', 'semanticFrames', 'semanticSeconds']) {
        if (typeof output.measurements[key] === 'number' && Number.isFinite(output.measurements[key])) result.measurements[key] = output.measurements[key];
      }
      result.measurements.musicalCompletionVerified = false;
    }
    await atomicJson(path.join(job.workDir, 'result.json'), result);
    await update({ stage: 'completed', progress: 100, receipt: output.receipt });
    return result;
  } catch (error) {
    const safe = safeError(error);
    await update({ stage: 'failed', receipt: error?.receipt }).catch(() => {});
    throw safe;
  }
}

async function generateBgm(input, deps) { return runGeneration(input, false, deps); }
async function recoverBgm(input, deps) { return runGeneration(input, true, deps); }

async function runBgmCommand(command, input, deps = {}) {
  try {
    if (command === 'plan') return await planBgm(input, deps);
    if (command === 'generate') return await generateBgm(input, deps);
    if (command === 'recover') return await recoverBgm(input, deps);
    if (command === 'fit') return await (deps.fitBgm || require('./bgm-media.cjs').fitBgm)(input);
    if (command === 'mux') return await (deps.muxBgm || require('./bgm-media.cjs').muxBgm)(input);
    throw fail('支持的命令：plan、generate、recover、fit、mux。');
  } catch (error) { throw safeError(error); }
}

async function main(argv = process.argv.slice(2)) {
  if (argv.length !== 3 || argv[1] !== '--input') throw fail('用法：node bgm-engine.cjs <plan|generate|recover|fit|mux> --input <绝对 JSON 路径>');
  const input = await readJson(absolute(argv[2], '输入 JSON'), 2_000_000);
  return runBgmCommand(argv[0], input);
}

module.exports = { runBgmCommand, planBgm, generateBgm, recoverBgm, loadFrozenJob };

if (require.main === module) main().then(value => process.stdout.write(JSON.stringify(value, null, 2) + '\n')).catch(error => {
  const safe = safeError(error);
  process.stderr.write(JSON.stringify({ error: safe.message, code: safe.code }) + '\n');
  process.exitCode = 1;
});
