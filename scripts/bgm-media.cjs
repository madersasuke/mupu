'use strict';

const fs = require('node:fs/promises');
const { createReadStream, constants } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const SHA = /^[a-f0-9]{64}$/i;
const MAX_AUDIO_BYTES = 120 * 1024 * 1024;
const MAX_PCM_BYTES = 256 * 1024 * 1024;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const fail = message => { throw new Error(message); };
const number = value => Number.isFinite(Number(value)) ? Number(value) : null;
const rational = value => {
  if (typeof value !== 'string') return null;
  const [a, b = '1'] = value.split('/').map(Number);
  return Number.isFinite(a / b) && a / b > 0 ? a / b : null;
};

async function regularFile(filename, limit = Infinity) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename)) fail('需要绝对文件路径。');
  const info = await fs.lstat(filename);
  if (!info.isFile() || info.size > limit) fail('输入必须是大小符合限制的普通文件。');
  return info;
}

async function fileHash(filename) {
  await regularFile(filename);
  const digest = crypto.createHash('sha256');
  for await (const part of createReadStream(filename)) digest.update(part);
  return digest.digest('hex');
}

async function readJson(filename) {
  await regularFile(filename, 8 * 1024 * 1024);
  return JSON.parse(await fs.readFile(filename, 'utf8'));
}

async function optionalJson(filename) {
  try { return await readJson(filename); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function atomicJson(filename, value) {
  const temporary = `${filename}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, filename);
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
}

function binary(input, name) {
  const value = input[name] || process.env[`VIDEO_AGENT_${name.toUpperCase()}`] || name;
  if (typeof value !== 'string' || !value || /[\0\r\n]/.test(value)) fail('媒体程序路径无效。');
  return value;
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let size = 0;
    let stderr = '';
    let settled = false;
    const finish = (error, output) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolve(output);
    };
    const timer = setTimeout(() => { child.kill(); finish(new Error('媒体处理超时。')); }, options.timeoutMs || 180_000);
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > (options.maxBytes || 24 * 1024 * 1024)) {
        child.kill(); finish(new Error('媒体解码或探测结果超出大小限制。'));
      } else chunks.push(chunk);
    });
    child.stderr.on('data', chunk => { if (stderr.length < 4000) stderr += chunk.toString('utf8'); });
    child.on('error', () => finish(new Error(`无法启动 ${path.basename(command)}；请配置 VIDEO_AGENT_FFMPEG / VIDEO_AGENT_FFPROBE。`)));
    child.on('close', code => finish(code === 0 ? null : new Error(`媒体程序失败 (${code})：${stderr.slice(0, 1500)}`), Buffer.concat(chunks)));
  });
}

async function probe(filename, input, dependencies) {
  await regularFile(filename);
  const execute = dependencies.runProcess || runProcess;
  const metadata = JSON.parse((await execute(binary(input, 'ffprobe'), [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', filename,
  ])).toString('utf8'));
  if (!Array.isArray(metadata.streams)) fail('媒体缺少流信息。');
  return metadata;
}

async function pictureTimeline(filename, input, dependencies) {
  const execute = dependencies.runProcess || runProcess;
  const result = JSON.parse((await execute(binary(input, 'ffprobe'), [
    '-v', 'error', '-select_streams', 'v:0', '-show_packets',
    '-show_entries', 'packet=pts_time,dts_time,duration_time', '-of', 'json', filename,
  ])).toString('utf8'));
  if (!Array.isArray(result.packets) || !result.packets.length || result.packets.length > 150_000) fail('无法取得画面时间戳。');
  const packets = result.packets.map(packet => ({
    pts: number(packet.pts_time), dts: number(packet.dts_time), duration: number(packet.duration_time),
  }));
  if (packets.some(packet => packet.pts === null)) fail('画面缺少显示时间戳。');
  return packets;
}

async function probeVideo(input, dependencies = {}) {
  const filename = input?.videoPath;
  const metadata = await probe(filename, input, dependencies);
  const stream = metadata.streams.find(item => item.codec_type === 'video' && item.disposition?.attached_pic !== 1);
  if (!stream || metadata.streams.find(item => item.codec_type === 'video') !== stream) fail('需要第一条视频流为实际画面。');
  const frameRate = rational(stream.avg_frame_rate) || rational(stream.r_frame_rate);
  if (!frameRate || !Number.isInteger(stream.width) || stream.width <= 0 || !Number.isInteger(stream.height) || stream.height <= 0) fail('画面尺寸或帧率无效。');
  const packets = await pictureTimeline(filename, input, dependencies);
  const startTime = packets.reduce((first, packet) => Math.min(first, packet.pts), Infinity);
  const endTime = packets.reduce((last, packet) => Math.max(last, packet.pts + (packet.duration > 0 ? packet.duration : 1 / frameRate)), -Infinity);
  const duration = endTime - startTime;
  if (!Number.isFinite(duration) || duration <= 0 || duration > 180.5) fail('配乐视频的实际画面长度必须在 0–180 秒内。');
  const audioStreams = metadata.streams.filter(item => item.codec_type === 'audio');
  return {
    path: path.resolve(filename), sha256: await fileHash(filename), duration, width: stream.width, height: stream.height,
    frameRate, videoStreamIndex: stream.index, hasAudio: audioStreams.length > 0,
    audioStreamCount: audioStreams.length, audioDuration: audioStreams.length ? number(audioStreams[0].duration) : null,
    frameCount: number(stream.nb_frames) || packets.length, frameCountSource: number(stream.nb_frames) ? 'stream' : 'packets',
    packetCount: packets.length, startTime, endTime, timeBase: stream.time_base,
    packetTimelineSha256: hash(JSON.stringify(packets)),
    containerDuration: number(metadata.format?.duration),
  };
}

async function loadJob(jobDirectory, dependencies) {
  if (typeof jobDirectory !== 'string' || !path.isAbsolute(jobDirectory)) fail('需要绝对任务目录。');
  const job = dependencies.loadFrozenJob
    ? await dependencies.loadFrozenJob(jobDirectory)
    : await require('./bgm.cjs').loadFrozenJob(jobDirectory);
  if (!job?.video || !SHA.test(job.video.sha256) || !SHA.test(job.scoreSha256) || !SHA.test(job.abcSha256) ||
      !Number.isFinite(job.videoDuration) || job.videoDuration <= 0 || job.videoDuration > 180 ||
      job.scoreOptions?.duration !== job.videoDuration || job.video.duration !== job.videoDuration) fail('冻结配乐任务不完整。');
  if (await fileHash(job.video.path) !== job.video.sha256) fail('视频已改变，请重新分析并创建配乐任务。');
  return job;
}

function validateResult(result, job) {
  if (!result || result.schemaVersion !== 1 || result.provider !== 'yue2' || result.jobId !== job.id || result.scoreSha256 !== job.scoreSha256 ||
      !Array.isArray(result.candidates) || result.candidates.length < 1 || result.candidates.length > 2) fail('候选结果与冻结任务不一致。');
}

function validateYueAudit(result, job) {
  const audit = result?.generationAudit;
  if (audit?.id !== job.id || audit.abcSha256 !== job.abcSha256 || audit.truncated !== false ||
      !Number.isSafeInteger(audit.frames) || audit.frames <= 0 || !Number.isFinite(audit.durationSeconds) ||
      Math.abs(audit.durationSeconds - audit.frames / 25) > 0.001) {
    fail('YuE2 候选缺少完整的原生审计，或已被截断；保留原曲，不生成适配音轨。');
  }
}

class PcmAudioBuffer {
  constructor({ length, sampleRate, numberOfChannels }) {
    this.length = length; this.sampleRate = sampleRate; this.numberOfChannels = numberOfChannels;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(channel) { return this.channels[channel]; }
}

async function decodeAudio(filename, input, dependencies) {
  await regularFile(filename, MAX_AUDIO_BYTES);
  const metadata = await probe(filename, input, dependencies);
  const stream = metadata.streams.find(item => item.codec_type === 'audio');
  const sampleRate = number(stream?.sample_rate);
  const channels = stream?.channels;
  const duration = number(stream?.duration) || number(metadata.format?.duration);
  if (!sampleRate || !Number.isInteger(sampleRate) || sampleRate < 3000 || sampleRate > 192000 ||
      !Number.isInteger(channels) || channels < 1 || channels > 8 || !duration || duration <= 0 || duration > 190 ||
      duration * sampleRate * channels * 4 > MAX_PCM_BYTES) fail('音频采样率、声道、时长或解码大小不符合限制。');
  const execute = dependencies.runProcess || runProcess;
  const pcm = await execute(binary(input, 'ffmpeg'), [
    '-v', 'error', '-nostdin', '-i', filename, '-map', '0:a:0', '-vn', '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1',
  ], { maxBytes: MAX_PCM_BYTES });
  if (!pcm.length || pcm.length % (channels * 4)) fail('音频 PCM 采样数据不完整。');
  const length = pcm.length / (channels * 4);
  if (Math.abs(length / sampleRate - duration) > Math.max(0.25, duration * 0.005)) fail('音频实际采样长度与元数据不一致。');
  const buffer = new PcmAudioBuffer({ length, sampleRate, numberOfChannels: channels });
  for (let frame = 0; frame < length; frame++) {
    for (let channel = 0; channel < channels; channel++) buffer.channels[channel][frame] = pcm.readFloatLE((frame * channels + channel) * 4);
  }
  return buffer;
}

function wavPcm16(buffer) {
  const dataSize = buffer.length * buffer.numberOfChannels * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF'); wav.writeUInt32LE(36 + dataSize, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(buffer.numberOfChannels, 22);
  wav.writeUInt32LE(buffer.sampleRate, 24); wav.writeUInt32LE(buffer.sampleRate * buffer.numberOfChannels * 2, 28);
  wav.writeUInt16LE(buffer.numberOfChannels * 2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(dataSize, 40);
  for (let frame = 0; frame < buffer.length; frame++) {
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const sample = buffer.getChannelData(channel)[frame];
      if (!Number.isFinite(sample)) fail('适配音轨包含无效采样。');
      const value = Math.max(-1, Math.min(1, sample));
      wav.writeInt16LE(Math.round(value * (value < 0 ? 32768 : 32767)), 44 + (frame * buffer.numberOfChannels + channel) * 2);
    }
  }
  return wav;
}

async function fitBgm(input, dependencies = {}) {
  const jobDirectory = input?.jobDirectory;
  if (typeof jobDirectory !== 'string' || !path.isAbsolute(jobDirectory)) fail('需要绝对任务目录。');
  const lockPath = path.join(jobDirectory, '.bgm-fit.lock');
  const lock = await fs.open(lockPath, 'wx', 0o600).catch(() => fail('此任务正在适配音乐；请等待当前操作完成。'));
  const reportPath = path.join(jobDirectory, 'fit-report.json');
  let report = { schemaVersion: 1, operationId: crypto.randomUUID(), accepted: false, creativeReviewed: false,
    createdAt: new Date().toISOString(), stage: 'checking' };
  try {
    await atomicJson(reportPath, report);
    const job = await loadJob(jobDirectory, dependencies);
    Object.assign(report, { jobId: job.id, scoreSha256: job.scoreSha256, abcSha256: job.abcSha256,
      video: { path: job.video.path, sha256: job.video.sha256, duration: job.videoDuration } });
    const result = await optionalJson(path.join(jobDirectory, 'result.json'));
    if (result) validateResult(result, job);
    const overrides = input.candidates;
    if (overrides !== undefined && (!Array.isArray(overrides) || overrides.length < 1 || overrides.length > 2 || !['manual', 'suno'].includes(input.provider))) {
      fail('外部候选需要明确标注 manual 或 suno，并提供一至两条绝对路径。');
    }
    if (!overrides && (!result || input.provider && input.provider !== result.provider)) fail('未找到与任务匹配的生成候选。');
    const filenames = overrides || result.candidates.map(candidate => candidate.path);
    const candidates = [];
    for (const filename of filenames) {
      await regularFile(filename, MAX_AUDIO_BYTES);
      const sha256 = await fileHash(filename);
      const original = result?.candidates.find(candidate => candidate.path === filename || candidate.sha256 === sha256);
      if (!overrides && (!original || !SHA.test(original.sha256) || original.sha256 !== sha256)) fail('生成候选内容已改变。');
      const provider = original && result.provider === 'yue2' ? 'yue2' : (input.provider || result.provider);
      if (!['yue2', 'manual', 'suno'].includes(provider)) fail('音轨来源无效。');
      if (provider === 'yue2') validateYueAudit(result, job);
      candidates.push({ path: path.resolve(filename), sha256, provider });
    }
    report.candidates = candidates;
    const decoded = [];
    for (const candidate of candidates) decoded.push(await decodeAudio(candidate.path, input, dependencies));
    if (typeof globalThis.AudioBuffer !== 'function') globalThis.AudioBuffer = PcmAudioBuffer;
    const fit = dependencies.fitMusicToVideo || (await import('../web/lib/music-fit.ts')).fitMusicToVideo;
    const fitted = fit({ candidates: decoded, videoDuration: job.videoDuration,
      hitPoints: job.scoreOptions.hitPoints || [], cues: job.scoreOptions.cues || [] });
    report.musicFit = fitted.report;
    report.limitations = [
      ...(fitted.report.limitations || []), '技术验收不等于创意验收；仍需试听纯音乐、旋律连续性和自然结尾。',
      ...(candidates.some(candidate => candidate.provider !== 'yue2') ? ['外部音轨的无人声与自然结尾尚未经自动证明。'] : []),
    ];
    if (!fitted.report.accepted || !fitted.buffer) {
      report.stage = 'rejected';
      await atomicJson(reportPath, report);
      return { ...report, reportPath };
    }
    const buffer = fitted.buffer;
    const targetSamples = Math.round(job.videoDuration * buffer.sampleRate);
    if (buffer.length !== fitted.report.outputSamples || Math.abs(buffer.length - targetSamples) / buffer.sampleRate >= 2 ||
        fitted.report.spliceCount !== 0 || fitted.report.sourceOrderPreserved !== true ||
        !['identity', 'wsola'].includes(fitted.report.method)) fail('适配结果未满足整曲及时长误差小于 2 秒要求。');
    const selected = candidates[fitted.report.selectedIndex];
    if (!selected) fail('适配候选索引无效。');
    const runDirectory = path.join(jobDirectory, 'fit-runs', report.operationId);
    await fs.mkdir(runDirectory, { recursive: true });
    const fittedPath = path.join(runDirectory, 'fitted.wav');
    const wav = wavPcm16(buffer);
    await fs.writeFile(fittedPath, wav, { flag: 'wx' });
    // Bind to the still-current input bytes immediately before publishing acceptance.
    if (await fileHash(job.video.path) !== job.video.sha256 || await fileHash(selected.path) !== selected.sha256) fail('适配过程中输入内容发生改变。');
    Object.assign(report, { accepted: true, stage: 'accepted', selectedCandidate: selected,
      fittedPath, fittedSha256: hash(wav), sampleCount: buffer.length, sampleRate: buffer.sampleRate,
      channels: buffer.numberOfChannels, outputDuration: buffer.length / buffer.sampleRate });
    await atomicJson(reportPath, report);
    return { ...report, reportPath };
  } catch (error) {
    report = { ...report, accepted: false, stage: 'rejected', error: error.message };
    await atomicJson(reportPath, report).catch(() => {});
    throw error;
  } finally { await lock.close(); await fs.rm(lockPath, { force: true }); }
}

async function videoContentHash(filename, input, dependencies) {
  const execute = dependencies.runProcess || runProcess;
  const result = (await execute(binary(input, 'ffmpeg'), [
    '-v', 'error', '-nostdin', '-i', filename, '-map', '0:v:0', '-c:v', 'copy', '-f', 'hash', '-hash', 'sha256', 'pipe:1',
  ], { maxBytes: 4096 })).toString('utf8').trim();
  const digest = /^SHA256=([a-f0-9]{64})$/i.exec(result)?.[1];
  if (!digest) fail('无法核对画面压缩流内容。');
  return digest.toLowerCase();
}

async function muxBgm(input, dependencies = {}) {
  const jobDirectory = input?.jobDirectory;
  if (typeof jobDirectory !== 'string' || !path.isAbsolute(jobDirectory)) fail('需要绝对任务目录。');
  const lockPath = path.join(jobDirectory, '.bgm-fit.lock');
  const lock = await fs.open(lockPath, 'wx', 0o600).catch(() => fail('此任务正在适配或封装；请等待当前操作完成。'));
  const reportPath = path.join(jobDirectory, 'mux-report.json');
  const report = { schemaVersion: 1, operationId: crypto.randomUUID(),
    accepted: false, creativeReviewed: false, adopted: false, createdAt: new Date().toISOString() };
  let temporary;
  try {
    await atomicJson(reportPath, report);
    const job = await loadJob(jobDirectory, dependencies);
    Object.assign(report, { jobId: job.id, scoreSha256: job.scoreSha256 });
    const fit = await readJson(path.join(jobDirectory, 'fit-report.json'));
    if (fit.accepted !== true || fit.jobId !== job.id || fit.scoreSha256 !== job.scoreSha256 ||
        fit.video?.sha256 !== job.video.sha256 || fit.video?.path !== job.video.path ||
        fit.abcSha256 !== job.abcSha256 || !SHA.test(fit.fittedSha256) || !SHA.test(fit.selectedCandidate?.sha256) ||
        fit.musicFit?.accepted !== true || fit.musicFit.spliceCount !== 0 || fit.musicFit.sourceOrderPreserved !== true ||
        fit.sampleCount !== fit.musicFit.outputSamples ||
        Math.abs(fit.sampleCount - Math.round(job.videoDuration * fit.sampleRate)) / fit.sampleRate >= 2) fail('没有绑定当前任务的合格整曲音轨；未封装视频。');
    if (await fileHash(fit.fittedPath) !== fit.fittedSha256 || await fileHash(fit.selectedCandidate.path) !== fit.selectedCandidate.sha256) fail('已验收的音轨或来源已改变。');
    if (!['replace', 'mix'].includes(input.audioMode)) fail('请明确选择 replace（替换原声）或 mix（保留并混合原声）。');
    const bgmGainDb = input.bgmGainDb === undefined ? (input.audioMode === 'mix' ? -12 : 0) : input.bgmGainDb;
    if (typeof bgmGainDb !== 'number' || !Number.isFinite(bgmGainDb) || bgmGainDb < -60 || bgmGainDb > 12) fail('BGM 音量必须在 -60 至 12 dB 之间。');
    Object.assign(report, { audioMode: input.audioMode, bgmGainDb });
    if (typeof input.outputPath !== 'string' || !path.isAbsolute(input.outputPath)) fail('需要新的绝对输出路径。');
    const outputPath = path.resolve(input.outputPath);
    if (!['.mp4', '.mov', '.mkv'].includes(path.extname(outputPath).toLowerCase())) fail('输出容器仅支持 mp4、mov 或 mkv。');
    const protectedPaths = [job.video.path, fit.fittedPath, fit.selectedCandidate.path,
      path.join(jobDirectory, 'job.json'), path.join(jobDirectory, 'result.json'), path.join(jobDirectory, 'fit-report.json'), reportPath];
    if (protectedPaths.some(filename => path.resolve(filename).toLowerCase() === outputPath.toLowerCase())) fail('输出不能覆盖任何输入或报告。');
    try { await fs.lstat(outputPath); fail('输出文件已存在；请使用新路径。'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const source = await probeVideo({ ...input, videoPath: job.video.path }, dependencies);
    if (source.sha256 !== job.video.sha256 || Math.abs(source.duration - job.videoDuration) > 0.00001) fail('当前画面与冻结任务不同。');
    if (input.audioMode === 'mix' && (!source.hasAudio || source.audioStreamCount !== 1 || source.audioDuration === null ||
        source.audioDuration > job.videoDuration + 0.1)) fail('混音需要一条时长不超过画面的已知原声音轨；多音轨或超长音轨请先明确整理。');
    const pictureHash = await videoContentHash(job.video.path, input, dependencies);
    const sourcePackets = await pictureTimeline(job.video.path, input, dependencies);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    temporary = path.join(path.dirname(outputPath), `.mupu-${report.operationId}${path.extname(outputPath)}`);
    const args = ['-v', 'error', '-nostdin', '-n', '-copyts', '-i', job.video.path,
      '-itsoffset', String(source.startTime), '-i', fit.fittedPath, '-map', '0:v:0'];
    if (input.audioMode === 'mix') args.push('-filter_complex',
      `[1:a:0]volume=${bgmGainDb}dB[bgm_level];[0:a:0][bgm_level]amix=inputs=2:duration=longest:normalize=0[bgm_mix]`, '-map', '[bgm_mix]');
    else args.push('-map', '1:a:0', '-af', `volume=${bgmGainDb}dB`);
    args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-avoid_negative_ts', 'disabled', temporary);
    await (dependencies.runProcess || runProcess)(binary(input, 'ffmpeg'), args, { maxBytes: 4096 });
    const output = await probeVideo({ ...input, videoPath: temporary }, dependencies);
    const outputPictureHash = await videoContentHash(temporary, input, dependencies);
    const outputPackets = await pictureTimeline(temporary, input, dependencies);
    const tolerance = Math.max(0.000002, (rational(source.timeBase) || 0) / 2, (rational(output.timeBase) || 0) / 2);
    const timestampsMatch = sourcePackets.length === outputPackets.length && sourcePackets.every((packet, index) =>
      ['pts', 'dts', 'duration'].every(key => packet[key] === null && outputPackets[index][key] === null ||
        packet[key] !== null && outputPackets[index][key] !== null && Math.abs(packet[key] - outputPackets[index][key]) <= tolerance));
    if (outputPictureHash !== pictureHash || source.width !== output.width || source.height !== output.height ||
        Math.abs(source.frameRate - output.frameRate) > 0.000001 || source.frameCount !== output.frameCount ||
        Math.abs(source.duration - output.duration) > tolerance || Math.abs(source.startTime - output.startTime) > tolerance ||
        Math.abs(source.endTime - output.endTime) > tolerance || !timestampsMatch) fail('封装后的画面内容、帧数或时间戳未通过一致性检查。');
    // Decode the actual AAC output, so level checks include codec overshoot and confirm playability.
    const decodedOutput = await decodeAudio(temporary, input, dependencies);
    let samplePeak = 0;
    for (let channel = 0; channel < decodedOutput.numberOfChannels; channel++) {
      for (const sample of decodedOutput.getChannelData(channel)) {
        if (!Number.isFinite(sample)) fail('导出音轨包含无效采样。');
        samplePeak = Math.max(samplePeak, Math.abs(sample));
      }
    }
    Object.assign(report, { outputAudioDecoded: true, outputSamplePeak: samplePeak,
      outputSamplePeakDbfs: samplePeak ? 20 * Math.log10(samplePeak) : null,
      peakMeasurement: 'decoded-sample-peak', peakLimitDbfs: 0 });
    if (samplePeak > 1) fail('导出音轨峰值超过 0 dBFS；请降低 BGM 音量后重新封装。未发布视频。');
    if (await fileHash(job.video.path) !== job.video.sha256 || await fileHash(fit.fittedPath) !== fit.fittedSha256 ||
        await fileHash(fit.selectedCandidate.path) !== fit.selectedCandidate.sha256) fail('封装过程中输入发生改变。');
    // Exclusive copy publishes the checked output without ever overwriting an existing file.
    await fs.copyFile(temporary, outputPath, constants.COPYFILE_EXCL);
    Object.assign(report, { accepted: true, technicalComplete: true,
      outputPath, outputSha256: await fileHash(outputPath), fittedSha256: fit.fittedSha256,
      videoSha256: job.video.sha256, pictureStreamSha256: pictureHash, pictureStreamUnchanged: true,
      timestampsUnchanged: true, sourcePicture: source, outputPicture: { ...output, path: outputPath },
      limitations: ['纯音乐、自然结尾、旋律连续性和情绪契合仍需人工试听。',
        '峰值检查测量解码采样峰值，未测量插值后的真峰值。',
        ...(input.audioMode === 'mix' ? ['原声中的既有 BGM 也会保留；无法从合并音轨中独立移除。'] : [])] });
    await atomicJson(reportPath, report);
    return { ...report, reportPath };
  } catch (error) {
    await atomicJson(reportPath, { ...report, accepted: false, error: error.message }).catch(() => {});
    throw error;
  } finally {
    if (temporary) await fs.rm(temporary, { force: true }).catch(() => {});
    await lock.close();
    await fs.rm(lockPath, { force: true });
  }
}

module.exports = { probeVideo, fitBgm, muxBgm };
