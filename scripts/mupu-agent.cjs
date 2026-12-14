'use strict';
// Thin, local automation adapter. Composition, model graphs and music editing
// remain owned by the current MUPU modules imported by mupu-agent-core.ts.
const fs = require('node:fs/promises'), sync = require('node:fs'), path = require('node:path');
const os = require('node:os'), crypto = require('node:crypto'), { spawn } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..'), sha = b => crypto.createHash('sha256').update(b).digest('hex');
const requestFingerprint = r => sha(JSON.stringify({ fields: r.fields, files: r.files, project: r.project, bindings: r.bindings, requestedRoute: r.requestedRoute, actualRoute: r.actualRoute, ...(r.transport ? { transport: r.transport, suno: r.suno } : {}) }));
const fail = message => { throw Error(message); };
const absolute = p => typeof p === 'string' && path.isAbsolute(p) && !p.includes('\0') ? path.resolve(p) : fail('需要绝对文件路径。');
const json = async file => JSON.parse((await fs.readFile(absolute(file), 'utf8')).replace(/^\uFEFF/, ''));
async function hashFile(file) { const digest = crypto.createHash('sha256'); for await (const part of sync.createReadStream(absolute(file))) digest.update(part); return digest.digest('hex'); }
async function fresh(file, bytes) { file = absolute(file); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, bytes, { flag: 'wx' }); return file; }
async function writeJson(file, value) { return fresh(file, JSON.stringify(value, null, 2) + '\n'); }
async function atomic(file, value) { const tmp = file + '.' + crypto.randomUUID() + '.tmp'; await writeJson(tmp, value); await fs.rename(tmp, file); }
async function run(exe, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { shell: false, windowsHide: true, cwd: ROOT, ...options });
    const chunks = []; let stderr = '';
    child.stdout?.on('data', data => chunks.push(data)); child.stderr?.on('data', data => { stderr += data.toString(); if (options.progress) process.stderr.write(data); });
    child.on('error', reject); child.on('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(Error(`${path.basename(exe)} 退出 ${code}: ${stderr.slice(-3000)}`)));
  });
}
async function binary(input, name) {
  if (input[name] || process.env[`VIDEO_AGENT_${name.toUpperCase()}`]) return absolute(input[name] || process.env[`VIDEO_AGENT_${name.toUpperCase()}`]);
  const bundled = path.join(ROOT, 'build', 'agent-runtime', `${name}.exe`);
  if (sync.existsSync(bundled)) return bundled;
  try { await run(name, ['-version']); return name; } catch {}
  const packages = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
  for (const entry of await fs.readdir(packages).catch(() => [])) if (/ffmpeg/i.test(entry)) {
    for (const folder of await fs.readdir(path.join(packages, entry)).catch(() => [])) {
      const candidate = path.join(packages, entry, folder, 'bin', `${name}.exe`);
      if (sync.existsSync(candidate)) return candidate;
    }
  }
  fail(`找不到 ${name}；设置 VIDEO_AGENT_${name.toUpperCase()} 为实际程序绝对路径。`);
}
class Pcm {
  constructor({ length, numberOfChannels, sampleRate }) { Object.assign(this, { length, numberOfChannels, sampleRate, duration: length / sampleRate }); this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length)); }
  getChannelData(c) { return this.channels[c]; }
  copyToChannel(values, c, start = 0) { this.channels[c].set(values, start); }
  copyFromChannel(values, c, start = 0) { values.set(this.channels[c].subarray(start, start + values.length)); }
}
async function buildCore(browser = false) {
  const cache = path.join(ROOT, '.agent-cache'); await fs.mkdir(cache, { recursive: true });
  const destination = path.join(cache, browser ? 'core-browser.js' : 'core.cjs');
  const entryPoint = path.join(__dirname, 'mupu-agent-core.ts');
  if (!sync.existsSync(entryPoint) || !sync.existsSync(path.join(ROOT, 'web', 'lib', 'structure-generation.ts'))) {
    if (sync.existsSync(destination)) return destination;
    fail('独立运行时缺少预编译核心包 .agent-cache/' + path.basename(destination));
  }
  let esbuild;
  try { esbuild = require(require.resolve('esbuild', { paths: [path.join(ROOT, 'server'), ROOT] })); }
  catch { if (sync.existsSync(destination)) return destination; fail('缺少 esbuild 且无预编译核心包。'); }
  const built = await esbuild.build({ entryPoints: [entryPoint], bundle: true, write: false, platform: browser ? 'browser' : 'node',
    format: browser ? 'iife' : 'cjs', ...(browser ? { globalName: 'MupuEngine' } : {}), target: browser ? 'chrome140' : 'node24', logLevel: 'silent' });
  // Avoid replacing an identical bundle; current source is the authority.
  const bytes = built.outputFiles[0].contents;
  if (!sync.existsSync(destination) || sha(await fs.readFile(destination)) !== sha(bytes)) await fs.writeFile(destination, bytes);
  return destination;
}
async function core() { globalThis.AudioBuffer ||= Pcm; return require(await buildCore()); }
async function probe(input, file) {
  const result = JSON.parse((await run(await binary(input, 'ffprobe'), ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', absolute(file)])).toString());
  return result;
}
async function decode(input, file) {
  const metadata = await probe(input, file), audio = metadata.streams.find(s => s.codec_type === 'audio'); if (!audio) fail('文件没有可解码音轨。');
  const sampleRate = Number(audio.sample_rate), channels = audio.channels;
  const bytes = await run(await binary(input, 'ffmpeg'), ['-v', 'error', '-nostdin', '-i', absolute(file), '-map', '0:a:0', '-f', 'f32le', '-c:a', 'pcm_f32le', 'pipe:1']);
  if (!bytes.length || bytes.length % (channels * 4)) fail('PCM 帧不完整。');
  const buffer = new Pcm({ length: bytes.length / channels / 4, sampleRate, numberOfChannels: channels });
  for (let n = 0; n < buffer.length; n++) for (let c = 0; c < channels; c++) { const v = bytes.readFloatLE((n * channels + c) * 4); if (!Number.isFinite(v)) fail('PCM 含无效采样。'); buffer.channels[c][n] = v; }
  return buffer;
}
async function saveAudio(engine, buffer, file, pcm16 = false) {
  const bytes = Buffer.from(await (pcm16 ? engine.audioBufferToWav(buffer) : engine.floatWav(buffer)).arrayBuffer());
  await fresh(file, bytes); return { file: absolute(file), sha256: sha(bytes), duration: buffer.duration, sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels };
}
function checkedProject(engine, value) {
  const p = engine.validateProject(value);
  if (typeof value.id !== 'string' || !value.id.trim()) fail('工程需保留稳定的 id。');
  p.id = value.id; p.analysisKind = value.analysisKind || p.analysisKind;
  if (value.narrativeAnalysis) p.narrativeAnalysis = value.narrativeAnalysis;
  if (value.videoRevision) p.videoRevision = value.videoRevision;
  if (p.scoringMode === 'narrative' && !engine.hasNarrativeAnalysis(p)) fail('复杂叙事方案缺少绑定当前视频的真实分析和可执行编排。');
  return p;
}
async function analyze(input) {
  const video = absolute(input.video), out = absolute(input.outputDirectory), metadata = await probe(input, video), stream = metadata.streams.find(s => s.codec_type === 'video');
  if (!stream) fail('输入没有视频轨。');
  const duration = Number(stream.duration || metadata.format.duration); if (!Number.isFinite(duration) || duration < 3) fail('视频时长无效。');
  await fs.mkdir(out, { recursive: true });
  if (sync.existsSync(path.join(out, 'metadata.json'))) fail('此分析目录已存在；复用已有分析或使用新目录。');
  const mode = input.analysisMode ?? (input.filmstrip === true ? 'motion' : 'native-av');
  if (mode === 'native-av') {
    // Perception belongs to the current model. Only bind the file here.
    const proof = { version: 2, analysisMode: mode, video, videoSha256: await hashFile(video),
      duration, width: stream.width, height: stream.height, fps: stream.avg_frame_rate,
      hasAudio: metadata.streams.some(s => s.codec_type === 'audio'), semanticAnalysisCompleted: false };
    await writeJson(path.join(out, 'metadata.json'), proof);
    return proof;
  }
  if (mode !== 'motion') fail('analysisMode 仅支持 native-av 或 motion。');
  const engine = await core();
  const fps = 12, w = 96, h = 60, ffmpeg = await binary(input, 'ffmpeg');
  const frames = await run(ffmpeg, ['-v', 'error', '-nostdin', '-i', video, '-an', '-vf', `fps=${fps}:start_time=0,scale=${w}:${h}`, '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1']);
  const size = w * h * 4, count = frames.length / size; if (!Number.isInteger(count) || count < 2) fail('未解码足够的真实帧。');
  const samples = [], features = []; let previous;
  for (let n = 0; n < count; n++) {
    const pixels = new Uint8ClampedArray(frames.buffer, frames.byteOffset + n * size, size), luma = engine.motionLuminance(pixels), time = n / fps;
    if (time >= duration) break;
    const measured = previous ? engine.measureMotionFrame(previous, luma, w, h, fps) : { upper: 0, lower: 0, speed: 0, vertical: 0 };
    samples.push({ time, ...measured }); previous = luma;
    if (n % 6 === 0) features.push({ time, feature: engine.extractRevisionFrameFeature({ width: w, height: h, data: pixels }) });
  }
  const motion = { duration, width: stream.width, height: stream.height, fps, sampledFrames: samples.length, samples, hitPoints: engine.detectMotionHits(samples, duration) };
  const source = await engine.renderSoundSource(motion, { mode: 'mixed', intensity: 70, seed: 20261021 });
  const audio = await saveAudio(engine, source, path.join(out, 'sound-source.wav'), true);
  const guide = engine.extractMotionMusicGuide(source, audio.sha256);
  // Legacy technical pass for revision matching or an explicit fallback sheet.
  const sheet = input.filmstrip === false ? null : path.join(out, 'filmstrip.jpg');
  const frameTimes = sheet ? Array.from({ length: 12 }, (_, i) => i * duration / 12) : [];
  if (sheet) await run(ffmpeg, ['-v', 'error', '-nostdin', '-n', '-i', video, '-vf', `fps=12/${duration}:start_time=0,scale=384:-2,tile=4x3`, '-frames:v', '1', sheet]);
  const proof = { version: 1, video, videoSha256: await hashFile(video), duration, width: stream.width, height: stream.height, fps: stream.avg_frame_rate,
    hasAudio: metadata.streams.some(s => s.codec_type === 'audio'),
    source: audio, motionGuide: guide, hitPoints: motion.hitPoints, frameTimes, filmstrip: sheet,
    sampling: { fps, featureIntervalSeconds: .5, method: 'FFmpeg fps samples and MUPU motion-features; timecodes are sample positions' },
    semanticAnalysisCompleted: false };
  await writeJson(path.join(out, 'motion.json'), motion); await writeJson(path.join(out, 'revision-features.json'), { duration, cutPoints: [], frames: features });
  await writeJson(path.join(out, 'metadata.json'), proof); return proof;
}
// The v1 transport requires a guide. Its source here is the authored music
// plan, not optical motion or measured sound. Keep that provenance in the project.
function bindCuePlan(engine, value) {
  if (!Array.isArray(value.cues) || !value.cues.length || value.cues.some(c =>
      !c || !Number.isFinite(c.energy) || c.energy < 0 || c.energy > 100 ||
      typeof c.emotion !== 'string' || !c.emotion.trim() || c.emotion.trim() === '待确认')) {
    fail('请先看听原片，填写各段的情绪和目标演奏强度（0–100）。');
  }
  const p = checkedProject(engine, { ...value, motionGuide: undefined, sourceSummary: undefined, hitPoints: value.hitPoints ?? [] });
  p.dynamicsSource = 'cue-plan-v1';
  const intervalSeconds = Math.max(.25, p.duration / 3000);
  const count = Math.min(3000, Math.ceil(p.duration / intervalSeconds));
  const sourceSha256 = sha(JSON.stringify([p.dynamicsSource, p.videoSha256, p.duration, p.cues, p.hitPoints]));
  let i = 0;
  const points = Array.from({ length: count }, (_, n) => {
    const time = n * intervalSeconds;
    while (i + 1 < p.cues.length && time >= p.cues[i + 1].start) i++;
    return { time, energy: p.cues[i].energy / 100 };
  });
  p.motionGuide = { version: 1, sourceSha256, videoDuration: p.duration, intervalSeconds, points };
  return p;
}
function musicalIntent(p) {
  return p.dynamicsSource === 'cue-plan-v1' ? { ...p, motionGuide: undefined } : p;
}
async function bindProject(input, engine) {
  const value = typeof input.project === 'string' ? await json(input.project) : input.project;
  if (!value) fail('缺少已分析的 project。');
  if (!input.analysisDirectory && value.motionGuide && value.videoSha256) {
    return value.dynamicsSource === 'cue-plan-v1' ? bindCuePlan(engine, value) : checkedProject(engine, value);
  }
  const analysis = await json(path.join(absolute(input.analysisDirectory), 'metadata.json'));
  if (await hashFile(analysis.video) !== analysis.videoSha256) fail('原视频已变化，请重新分析。');
  if (analysis.analysisMode === 'native-av') {
    if (value.videoSha256 && value.videoSha256 !== analysis.videoSha256) fail('配乐方案与当前视频版本不符。');
    return bindCuePlan(engine, { ...value, duration: analysis.duration, width: analysis.width,
      height: analysis.height, videoSha256: analysis.videoSha256, videoName: path.basename(analysis.video) });
  }
  if (await hashFile(analysis.source.file) !== analysis.source.sha256) fail('声音源码已变化，请重新分析。');
  return checkedProject(engine, { ...value, duration: analysis.duration, width: analysis.width, height: analysis.height, videoSha256: analysis.videoSha256,
    videoName: path.basename(analysis.video), motionGuide: analysis.motionGuide, hitPoints: value.hitPoints || analysis.hitPoints });
}
async function compile(input, engine) {
  let p = await bindProject(input, engine);
  const provider = input.provider, seed = input.seed ?? crypto.randomInt(0, 2147483647), requestId = input.requestId || crypto.randomUUID();
  if (!['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3'].includes(provider) || !Number.isSafeInteger(seed) || seed < 0 || seed > 2147483647) fail('模型或种子无效。');
  const requestedRoute = p.generationRoute || 'structure-original';
  // New compilations use text conditions only. Frozen historical requests are
  // recovered directly and retain their original reference bindings.
  p = { ...p, generationRoute: 'structure-original' };
  let fields, files = {}, infillPlan;
  if (input.operation === 'suno-infill') {
    if (provider !== 'suno') fail('苏诺局部调整仅适用于 provider="suno"。');
    const baseFile = absolute(input.baseAudio), baseHash = await hashFile(baseFile), baseDecoded = await decode(input, baseFile);
    const baseDuration = Math.round(baseDecoded.duration * 10) / 10;
    if (input.baseAudioSha256 && input.baseAudioSha256 !== baseHash) fail('局部调整原曲 SHA-256 与声明值不一致。');
    if (!input.continueSerialNo && !input.sourceJobId && !input.sourceTitle) fail('苏诺局部调整需要提供 continueSerialNo、sourceJobId 或 sourceTitle。');
    // An edited film and its Suno source can have different time origins.
    const sourceHits = input.sourceHitPoints === undefined ? p.hitPoints : input.sourceHitPoints;
    if (input.sourceHitPoints !== undefined && (!Array.isArray(sourceHits) ||
        sourceHits.some(t => !Number.isFinite(t) || t < 0 || t > baseDecoded.duration))) {
      fail('sourceHitPoints 必须是局部调整底稿范围内的绝对秒数数组。');
    }
    infillPlan = engine.buildSunoInfillPlan({
      durationSeconds: baseDuration, startSeconds: Number(input.startSeconds), endSeconds: Number(input.endSeconds),
      instruction: input.instruction, style: input.style || p.style,
      stylePrompt: input.stylePrompt || p.musicProfile?.stylePrompt || p.brief,
      mood: input.mood, bpm: input.bpm || p.bpm, targetKind: input.targetKind, hitPointsInWindow: sourceHits,
    });
    if (input.sourceHitPoints !== undefined && sourceHits.length !== infillPlan.hitPointsInWindow.length) {
      fail('源曲落点未全部进入实际局部选区，请核对底稿、拍点归整和落点数量。');
    }
    const infillLyrics = String(input.infillLyrics || infillPlan.infillLyrics).trim();
    const prompt = String(input.prompt || infillPlan.musicStyle).trim();
    infillPlan = { ...infillPlan, infillLyrics, musicStyle: prompt,
      ...(input.infillLyrics ? { presetTag: infillLyrics, presetLabel: '自定义器乐选区' } : {}) };
    const scoreSha256 = sha(JSON.stringify({ purpose: 'suno-infill-v1', projectId: p.id, baseAudioSha256: baseHash,
      start: infillPlan.startSeconds, end: infillPlan.endSeconds, infillLyrics, prompt,
      continueSerialNo: input.continueSerialNo || '', sourceJobId: input.sourceJobId || '', sourceTitle: input.sourceTitle || '' }));
    fields = { provider: 'suno', mode: 'infill', requestId, projectId: p.id, projectName: p.name, videoDuration: String(baseDuration),
      scoreSha256, baseAudioSha256: baseHash, startSeconds: String(infillPlan.startSeconds), endSeconds: String(infillPlan.endSeconds),
      infillLyrics, prompt,
      ...(input.continueSerialNo ? { continueSerialNo: String(input.continueSerialNo) } : {}),
      ...(input.sourceJobId ? { sourceJobId: String(input.sourceJobId) } : {}),
      ...(input.sourceTitle ? { sourceTitle: String(input.sourceTitle) } : {}),
      ...(input.candidateIndex !== undefined ? { candidateIndex: String(input.candidateIndex) } : {}) };
  } else if (input.operation === 'region') {
    const plan = await json(input.regionPlan), source = input.regionSource;
    const baseHash = await hashFile(input.baseAudio);
    if (provider !== 'yue2' || plan.baseAudioSha256 !== baseHash || plan.sourceAbcSha256 !== source.abcSha256 || sha(plan.editedScoreAbc) !== plan.editedAbcSha256
      || !Number.isFinite(plan.startSeconds) || !Number.isFinite(plan.endSeconds) || plan.endSeconds <= plan.startSeconds) fail('局部改谱记录与真实原曲不一致。');
    const scoreSha256 = sha(JSON.stringify({ purpose: 'region-v1', projectId: p.id, baseRevisionId: input.baseRevisionId, baseAudioSha256: baseHash,
      start: plan.startSeconds, end: plan.endSeconds, instruction: input.instruction, abcSha256: plan.editedAbcSha256, stylePrompt: plan.stylePrompt, seed: source.seed }));
    fields = { provider, mode: 'score', requestId, projectId: p.id, projectName: p.name, videoDuration: String(p.duration), scoreAbc: plan.editedScoreAbc,
      abcSha256: plan.editedAbcSha256, scoreSha256, seed: String(source.seed), prompt: plan.stylePrompt };
  } else if (input.operation === 'revision') {
    const data = await json(input.revisionData), bytes = await fs.readFile(absolute(input.draftFile));
    if (provider !== 'ace-step15xl' || await hashFile(input.baseAudio) !== data.baseAudioSha256 || sha(bytes) !== p.videoRevision?.uploadSha256) fail('改版适配输入与真实原曲或上传音频不一致。');
    const built = await engine.makeVideoRevisionRequest(p, data, new Blob([bytes], { type: 'audio/wav' }));
    fields = Object.fromEntries(Object.entries({ provider, mode: 'reference', requestId, projectId: p.id, projectName: p.name,
      videoDuration: built.videoDuration, seed: built.seed, draftSha256: built.draftSha256, scoreAbc: built.scoreAbc, abcSha256: built.abcSha256,
      scoreSha256: built.scoreSha256, prompt: built.prompt, musicPlan: built.musicPlan }).map(([k, v]) => [k, String(v)]));
    files.draftSong = { path: absolute(input.draftFile), sha256: sha(bytes), type: 'audio/wav' };
  } else {
    const built = await engine.makeStructureGenerationRequest(p, provider, requestId, seed, { feedback: input.feedback, endingRetry: input.endingRetry });
    fields = Object.fromEntries(built.form.entries());
    if (p.dynamicsSource === 'cue-plan-v1' && provider !== 'suno') {
      fields.prompt = engine.buildMusicPrompts(musicalIntent(p), provider, { feedback: input.feedback }).stylePrompt;
    }
  }
  let promptContext;
  if (provider === 'suno' && input.operation !== 'suno-infill') {
    const composer = require('../server/src/suno-style-prompt.cjs');
    promptContext = engine.sunoPromptContext(musicalIntent(p), 'text');
    if (!input.composition) return { needsComposition: true, context: promptContext, schema: composer.schema, instructions: composer.prompt(promptContext), next: 'Supply the complete English composition object and compile again; nothing has been submitted.' };
    fields.prompt = composer.render(input.composition, composer.inputOf(promptContext));
  }
  const request = { version: 1, requestId, requestedRoute, actualRoute: input.operation || p.generationRoute, project: p, fields, files,
    bindings: { ...(input.analysisDirectory ? { analysisDirectory: absolute(input.analysisDirectory) } : {}), ...(promptContext ? { promptContext } : {}), ...(infillPlan ? { infillPlan } : {}) }, createdAt: new Date().toISOString() };
  if (provider === 'suno' && input.operation !== 'suno-infill') {
    const adapter = require('./mupu-suno-skill.cjs'); request.transport = adapter.TRANSPORT;
    request.sunoOptions = { ...input.sunoOptions, custom_mode: false };
    request.suno = adapter.nativeRequest(request);
  }
  request.fingerprint = requestFingerprint(request);
  await writeJson(input.output, request); return { file: absolute(input.output), requestId, provider, ...(request.transport ? { transport: request.transport } : {}), requestedRoute, actualRoute: input.operation || p.generationRoute, mode: fields.mode, promptCharacters: fields.prompt.length, ...(infillPlan ? { infillPlan } : {}), fingerprint: request.fingerprint };
}
async function processAudio(input, engine) {
  const op = input.operation; let result;
  const source = input.source ? await decode(input, input.source) : undefined;
  const project = typeof input.project === 'string' ? await json(input.project) : input.project;
  const picture = project ? checkedProject(engine, musicalIntent(project)) : undefined;
  if (op === 'compare-candidates') {
    if (!picture || !Array.isArray(input.candidates) || !input.candidates.length) fail('候选对比需要 project 与候选文件路径。');
    const candidates = await Promise.all(input.candidates.map(file => decode(input, file)));
    const comparison = engine.compareMusicCandidates(candidates, picture);
    const record = { ...comparison, candidates: await Promise.all(input.candidates.map(async file => ({ file: absolute(file), sha256: await hashFile(file) }))) };
    if (input.output) await writeJson(input.output, record);
    return record;
  }
  if (op === 'fit') result = await engine.fitStructureMusic(source, picture, { pictureSha256: picture.videoSha256, originalAudioSha256: await hashFile(input.source), bpm: picture.bpm });
  else if (op === 'library-edit') result = await engine.autoEditLibraryMusic(source, picture, { bpm: picture.bpm });
  else if (op === 'climax-check') {
    const climaxAlignment = engine.analyzeClimaxAlignment(source, picture, {
      bpm: input.bpm || picture?.bpm, style: input.style || picture?.style,
      stylePrompt: input.stylePrompt || picture?.musicProfile?.stylePrompt || picture?.brief,
    });
    const record = { accepted: !climaxAlignment.needsLocalAdjustment, analyzed: true, acceptanceScope: 'structure-only', climaxAlignment, audio: { file: absolute(input.source), duration: source.duration, sampleRate: source.sampleRate, channels: source.numberOfChannels }, listeningVerified: false };
    if (input.output) await writeJson(input.output, record);
    return record;
  } else if (op === 'section-conform') {
    if (!picture) fail('段落对位剪辑（section-conform）需要提供完整的 project。');
    result = engine.conformSectionsToPicture(source, picture, {
      bpm: input.bpm || picture.bpm, style: input.style || picture.style,
      stylePrompt: input.stylePrompt || picture.musicProfile?.stylePrompt || picture.brief,
      fadeSeconds: input.fadeSeconds, fillMode: input.fillMode,
    });
    result.report = {
      draftOnly: result.draftOnly, accepted: result.accepted, musicalContinuityVerified: false,
      placements: result.placements,
      seams: result.seams,
      repairRanges: result.repairRanges,
      ...(result.sunoInfillPlan ? { sunoInfillPlan: result.sunoInfillPlan } : {}),
    };
  } else if (op === 'suno-infill-fit') {
    const rawCandidates = Array.isArray(input.candidates) && input.candidates.length ? input.candidates : input.replacement ? [input.replacement] : [];
    if (!rawCandidates.length) fail('苏诺局部调整融合需要提供 candidates 或 replacement 音频路径。');
    const candidates = await Promise.all(rawCandidates.map(file => decode(input, file)));
    result = engine.fitSunoRegionInfill({
      original: source, candidates, start: Number(input.start), end: Number(input.end),
      picture, targetKind: input.targetKind, fadeSeconds: input.fadeSeconds, preClimaxShift: input.preClimaxShift,
    });
    result.report = result.regionReport;
  } else if (op === 'region') {
    let replacement = await decode(input, input.replacement), rendition;
    if (input.replacementIsWholeSong) { rendition = engine.fitRegionRendition({ candidate: replacement, referenceDuration: source.duration, start: input.start, end: input.end }); replacement = rendition.buffer; }
    result = engine.replaceMusicRegion({ original: source, replacement, start: input.start, end: input.end, fadeSeconds: input.fadeSeconds });
    if (rendition) result.report.rendition = rendition.report;
  } else if (op === 'convert') result = { buffer: source, report: { converted: true, originalUnchanged: true } };
  else if (op === 'audio-picture-map') {
    const plan = engine.planAudioPictureMap({ source, targetDuration: picture.duration, motionGuide: picture.motionGuide, cues: picture.cues });
    result = engine.reconformAudio({ source, revisionMap: plan.map, bpm: picture.bpm }); result.audioPicturePlan = plan.report; result.map = plan.map;
  } else if (op === 'revision') {
    const map = engine.matchVideoRevision(await json(input.oldFeatures), await json(input.newFeatures));
    result = engine.reconformAudio({ source, revisionMap: map, bpm: input.bpm || picture?.bpm || 96 }); result.map = map;
  } else if (op === 'finalize-revision') result = engine.finalizeReconform(source, await decode(input, input.replacement), await json(input.reconformReport));
  else if (op === 'sfx') {
    const buffers = new Map(), cues = [];
    for (const item of input.cues) { const b = await decode(input, item.file); buffers.set(item.asset.id, b); cues.push(engine.placeSoundCue(item.cue, item.asset, engine.measureSoundAsset(b), input.duration)); }
    result = await engine.renderSoundMix(cues, buffers, input.duration, input.mix, { onlyLayer: input.onlyLayer });
    if (input.music) { const music = await decode(input, input.music); let peak = 0; for (const c of music.channels) for (const x of c) peak = Math.max(peak, Math.abs(x)); const mix = engine.combineSoundAndMusic(result.buffer, music, input.mix, result.report.peak, peak); result.buffer = mix.buffer; result.report.originalVolume = mix.originalVolume; }
  } else fail('未知音频操作。');
  const buffer = result.buffer || result.draft;
  if (!buffer) return { ...result, buffer: undefined, draft: undefined, accepted: false, originalUnchanged: true, listeningVerified: false };
  if (result.buffer && picture && (op === 'fit' || op === 'library-edit')) {
    result.climaxAlignment = engine.analyzeClimaxAlignment(result.buffer, picture, {
      bpm: picture.bpm, style: picture.style, stylePrompt: picture.musicProfile?.stylePrompt || picture.brief,
    });
  }
  const audio = await saveAudio(engine, buffer, input.output, input.pcm16 === true);
  if (input.uploadOutput) result.upload = await saveAudio(engine, buffer, input.uploadOutput, true);
  const draftOnly = result.buffer === null || result.draftOnly === true || result.report?.draftOnly === true
    || Boolean(result.repairRanges?.length);
  const record = { ...result, buffer: undefined, draft: undefined, audio, listeningVerified: false, musicalContinuityVerified: false,
    acceptanceScope: 'technical-only', draftOnly, accepted: !draftOnly && result.accepted !== false };
  await writeJson(input.output + '.json', record); return record;
}
async function exportMedia(input) {
  const video = absolute(input.video), music = absolute(input.audio), output = absolute(input.output), ffmpeg = await binary(input, 'ffmpeg');
  const v = await probe(input, video), videoStream = v.streams.find(s => s.codec_type === 'video'), a = await probe(input, music);
  const duration = Number(videoStream?.duration || v.format.duration), audioDuration = Number(a.format.duration);
  if (!videoStream || Math.abs(audioDuration - duration) >= 2) fail('请先适配音乐长度；导出不负责硬切或补静音。');
  const musicVolume = input.musicVolume ?? .75, originalVolume = input.originalVolume ?? 1;
  if (![musicVolume, originalVolume].every(x => Number.isFinite(x) && x >= 0 && x <= 2)) fail('混音音量无效。');
  if (sync.existsSync(output)) fail('输出已存在，请保存为新版本。');
  await fs.mkdir(path.dirname(output), { recursive: true });
  const filter = v.streams.some(s => s.codec_type === 'audio') && originalVolume > 0
    ? `[0:a:0]volume=${originalVolume}[original];[1:a:0]volume=${musicVolume}[music];[original][music]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95:level=false:latency=true[mix]`
    : `[1:a:0]volume=${musicVolume},alimiter=limit=0.95:level=false:latency=true[mix]`;
  const temporary = path.join(path.dirname(output), '.' + crypto.randomUUID() + '.mp4');
  const hashVideo = async file => (await run(ffmpeg, ['-v', 'error', '-i', file, '-map', '0:v:0', '-c:v', 'copy', '-f', 'hash', '-hash', 'sha256', '-'])).toString().trim();
  try {
    await run(ffmpeg, ['-v', 'error', '-nostdin', '-n', '-copyts', '-i', video, '-itsoffset', String(Number(videoStream.start_time || 0)), '-i', music,
      '-filter_complex', filter, '-map', '0:v:0', '-map', '[mix]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-avoid_negative_ts', 'disabled', '-movflags', '+faststart', temporary]);
    await run(ffmpeg, ['-v', 'error', '-nostdin', '-i', temporary, '-f', 'null', '-']);
    const out = await probe(input, temporary), sameVideoBytes = await hashVideo(video) === await hashVideo(temporary);
    const stream = out.streams.find(s => s.codec_type === 'video');
    if (!sameVideoBytes || stream.width !== videoStream.width || stream.height !== videoStream.height || Math.abs(Number(stream.duration || out.format.duration) - duration) > .1) fail('导出画面身份或时长检查未通过。');
    await fs.copyFile(temporary, output, sync.constants.COPYFILE_EXCL);
    const report = { output, sha256: await hashFile(output), sourceVideoSha256: await hashFile(video), audioSha256: await hashFile(music), duration, musicVolume, originalVolume,
      videoStreamCopied: sameVideoBytes, fullDecodeVerified: true, listeningVerified: false, originalFilesUnchanged: true };
    await writeJson(output + '.json', report); return report;
  } finally { await fs.rm(temporary, { force: true }); }
}
async function workspace(input) {
  const root = absolute(input.projectDirectory); const stat = await fs.stat(root); if (!stat.isDirectory()) fail('项目目录不存在。');
  const dir = path.join(root, 'references', 'bgm', 'mupu'); await fs.mkdir(dir, { recursive: true }); return dir;
}
async function stopped(input) {
  const manifest = path.join(absolute(input.projectDirectory), 'production-manifest.json');
  if (!sync.existsSync(manifest)) return;
  const value = await json(manifest);
  if (value.mode === 'paused' || value.status === 'paused' || value.stop?.active === true || value.stop?.requested === true || value.stopRequested === true) fail('项目已暂停；保留原任务，不提交新生成或合成。');
}
async function host(command, input, inputFile) {
  const directory = await workspace(input), temporary = path.join(directory, '.host-' + crypto.randomUUID() + '.json');
  const executable = require('electron'), env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  try {
    await run(executable, [path.join(__dirname, 'mupu-agent-host.cjs'), command, absolute(inputFile), temporary], { env, progress: true });
    const result = await json(temporary); if (result.error) fail(result.error); return result;
  } finally { await fs.rm(temporary, { force: true }); }
}
async function history(input) {
  const dir = await workspace(input), file = path.join(dir, 'versions.json'); let values = sync.existsSync(file) ? await json(file) : [];
  if (input.action === 'add') {
    const artifact = { id: crypto.randomUUID(), file: absolute(input.file), sha256: await hashFile(input.file), route: input.route, provider: input.provider, createdAt: new Date().toISOString(), deleted: false };
    values.push(artifact);
  } else if (['adopt', 'delete', 'restore'].includes(input.action)) {
    const item = values.find(x => x.id === input.id); if (!item) fail('找不到此版本。');
    if (input.action === 'adopt') { if (item.deleted || await hashFile(item.file) !== item.sha256) fail('此版本不可采用。'); values = values.map(x => ({ ...x, adopted: x.id === input.id })); }
    else { item.deleted = input.action === 'delete'; if (item.deleted) item.adopted = false; }
  } else if (input.action && input.action !== 'list') fail('未知版本操作。');
  if (input.action && input.action !== 'list') await atomic(file, values);
  return { versions: values, deletion: 'soft-delete; source files and remote receipts are preserved' };
}
const HELP = { name: 'mupu-bgm', usage: 'node scripts/mupu-agent.cjs COMMAND --input ABSOLUTE.json', commands: {
  suno: 'Official suno-cn-music helper authorization/account/version status; no website automation.',
  doctor: 'Check local engine and binaries without submitting or opening the workbench.', analyze: 'Bind video metadata for native review (default). Use analysisMode:motion only for revision features or fallback.',
  compile: 'Freeze provider-native request from project + bound analysis; no submission.', preview: 'Render/reuse the real existing MUPU musical preview with OfflineAudioContext.',
  submit: 'Submit the frozen request once and wait; keep every receipt and candidate.', recover: 'Inspect only the original job/request; never create a replacement.', api: 'Current MUPU library, sound-effects and planning APIs; jobs POST must use submit.',
  process: 'Existing fit/library-edit/region/audio-picture-map/revision/finalize-revision/sfx algorithms.', export: 'Mix independent original/music volumes, copy picture stream, decode/hash check.', history: 'Preserve, adopt, soft-delete and restore versions.' } };
async function main(argv = process.argv.slice(2)) {
  const command = argv[0] || 'help'; if (['help', '--help', '-h'].includes(command)) return HELP;
  const at = argv.indexOf('--input'), file = at >= 0 ? absolute(argv[at + 1]) : undefined, input = file ? await json(file) : {};
  if (command === 'doctor') {
    const engine = await buildCore();
    let electron = null; try { electron = require('electron'); } catch {}
    return { version: require('../package.json').version, engine, ffmpeg: await binary(input, 'ffmpeg'), ffprobe: await binary(input, 'ffprobe'),
      electron, modelProviders: ['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3'], submitted: false };
  }
  if (!file) fail('此命令需要 --input ABSOLUTE.json。');
  if (command === 'analyze') return analyze(input);
  if (command === 'compile') return compile(input, await core());
  if (command === 'process') return processAudio(input, await core());
  if (command === 'export') { await stopped(input); return exportMedia(input); }
  if (command === 'history') return history(input);
  if (command === 'suno') return require('./mupu-suno-skill.cjs').execute(command, input);
  if (['submit', 'recover'].includes(command) && input.requestFile) {
    const saved = await json(input.requestFile);
    if (saved.transport === 'suno-cn-music') { if (command === 'submit') await stopped(input); return require('./mupu-suno-skill.cjs').execute(command, input); }
  }
  if (['preview', 'submit', 'recover', 'api'].includes(command)) { if (command === 'submit') await stopped(input); return host(command, input, file); }
  fail('未知命令；运行 help 查看实际入口。');
}
module.exports = { ROOT, Pcm, absolute, json, hashFile, sha, requestFingerprint, fresh, writeJson, atomic, run, binary, buildCore, core, decode, saveAudio, checkedProject, bindProject, workspace, stopped, main };
if (require.main === module) main().then(value => process.stdout.write(JSON.stringify(value, null, 2) + '\n')).catch(error => { process.stderr.write(JSON.stringify({ error: error.message }) + '\n'); process.exitCode = 1; });
