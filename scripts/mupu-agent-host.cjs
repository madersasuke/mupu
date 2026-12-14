'use strict';
// Electron is used only for Windows credential decryption, the existing Suno
// member browser, and real OfflineAudioContext preview rendering. No workbench.
const { app, BrowserWindow, safeStorage } = require('electron');
const fs = require('node:fs/promises'), sync = require('node:fs'), path = require('node:path'), os = require('node:os');
const m = require('./mupu-agent.cjs');
const [command, inputFile, resultFile] = process.argv.slice(2);
const runtime = path.join(os.tmpdir(), 'mupu-agent-host-' + process.pid);
app.setPath('userData', runtime);
app.on('window-all-closed', () => {});
let local, sunoBrowser, unlock;
async function lock(file) {
  try { await m.writeJson(file, { pid: process.pid, command, createdAt: new Date().toISOString() }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const old = await m.json(file); let dead = false;
    try { process.kill(old.pid, 0); } catch (error) { dead = error.code === 'ESRCH'; }
    if (!dead) throw Error('此项目已有运行中的幕谱技能任务；等待原进程，或查询已有回执。');
    await fs.unlink(file); await m.writeJson(file, { pid: process.pid, command, recoveredStaleLock: true });
  }
  return async () => { const record = await m.json(file).catch(() => null); if (record?.pid === process.pid) await fs.unlink(file); };
}
async function preview(input) {
  const engine = await m.core(), project = await m.bindProject(input, engine);
  const seed = input.seed ?? 20261021, scoreSha256 = await engine.scoreSnapshotSha256(engine.scoreInputSnapshot(project));
  if (sync.existsSync(input.output + '.json')) {
    const old = await m.json(input.output + '.json');
    if (old.scoreSha256 === scoreSha256 && old.projectId === project.id && await m.hashFile(old.audio.file) === old.audio.sha256) return { ...old, reused: true };
    throw Error('预演缓存与当前结构不同；请保留旧文件并选择新输出路径。');
  }
  const bundle = await fs.readFile(await m.buildCore(true), 'utf8');
  const window = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  try {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // file: is a trustworthy local context for WebCrypto. An opaque data: URL
    // has no crypto.subtle and cannot bind the rendered WAV to its hash.
    await fs.mkdir(runtime, { recursive: true }); const page = path.join(runtime, 'offline.html');
    await fs.writeFile(page, '<!doctype html><title>MUPU offline audio</title>'); await window.loadFile(page);
    await window.webContents.executeJavaScript(bundle);
    const result = await window.webContents.executeJavaScript(`(async()=>{const d=await MupuEngine.prepareYueCoverDraft(${JSON.stringify(project)},${JSON.stringify(seed)});return {bytes:await d.blob.arrayBuffer(),score:d.score,draftSha256:d.draftSha256};})()`);
    const bytes = Buffer.from(result.bytes); if (m.sha(bytes) !== result.draftSha256) throw Error('预演音频传递校验失败。');
    await m.fresh(input.output, bytes);
    const record = { version: 1, projectId: project.id, scoreSha256, seed, score: result.score, audio: { file: m.absolute(input.output), sha256: m.sha(bytes), duration: project.duration, sampleRate: 44100, channels: 2 }, reused: false };
    await m.writeJson(input.output + '.json', record); return record;
  } finally { window.destroy(); }
}
async function credentials(userDataDir) {
  const { validateCredentials, loadYueCredentials } = require('../desktop/yue-auth.cjs');
  if (process.env.MUPU_YUE_API_KEY || process.env.MUPU_YUE_AUTH_FILE) return loadYueCredentials({ userDataDir });
  const encrypted = path.join(userDataDir, 'company-profile.bin');
  if (sync.existsSync(encrypted)) return validateCredentials(JSON.parse(safeStorage.decryptString(await fs.readFile(encrypted))));
  return loadYueCredentials({ userDataDir, exeDir: m.ROOT });
}
async function sunoEndpoint(userDataDir) {
  // An existing desktop browser is reusable only when its recorded jobs are idle.
  const jobs = path.join(userDataDir, 'suno-jobs');
  for (const id of await fs.readdir(jobs).catch(() => [])) if (/^[a-f0-9-]{36}$/.test(id)) {
    const job = await m.json(path.join(jobs, id, 'job.json')).catch(() => null);
    if ((!job?.provider || job.provider === 'suno') && ['queued', 'running'].includes(job?.status)) throw Error('桌面端 Suno 原任务仍在执行；请先恢复或等待该任务。');
  }
  const activeFile = path.join(userDataDir, 'suno-browser-profile', 'DevToolsActivePort');
  try {
    const port = Number((await fs.readFile(activeFile, 'utf8')).split(/\r?\n/)[0]);
    if (Number.isInteger(port) && port > 0 && port <= 65535) {
      const endpoint = `http://127.0.0.1:${port}`, targets = await (await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(1500) })).json();
      if (targets.some(t => t.type === 'page' && /^https:\/\/www\.suno\.cn\//.test(t.url || ''))) return endpoint;
    }
  } catch (error) { if (error.message.includes('桌面端')) throw error; }
  const { createSunoBrowser } = require('../desktop/suno-browser-window.cjs');
  const adapter = { isPackaged: false, getPath: name => name === 'userData' ? userDataDir : app.getPath(name), getAppPath: () => m.ROOT };
  sunoBrowser ||= createSunoBrowser({ app: adapter }); return sunoBrowser.start();
}
async function configure(input, directory, allowedRequestId) {
  const dist = path.join(m.ROOT, 'server', 'dist', 'api.cjs');
  // Build with the existing API build script if its inputs have changed.
  const treeMtime = async dir => { let latest = 0; for (const e of await fs.readdir(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); latest = Math.max(latest, e.isDirectory() ? await treeMtime(f) : (await fs.stat(f)).mtimeMs); } return latest; };
  const builtTime = sync.existsSync(dist) ? (await fs.stat(dist)).mtimeMs : 0;
  const sourceTime = Math.max(await treeMtime(path.join(m.ROOT, 'server', 'src')), await treeMtime(path.join(m.ROOT, 'server', 'site-api')), await treeMtime(path.join(m.ROOT, 'shared')),
    ...await Promise.all(['company-music-runner.cjs', 'music-model-graphs.cjs', 'ace-revision-graph.cjs', 'minimax-completion.cjs'].map(f => fs.stat(path.join(m.ROOT, 'desktop', f)).then(s => s.mtimeMs))));
  if (builtTime < sourceTime) await m.run(process.execPath, [path.join(m.ROOT, 'server', 'build.cjs')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, progress: true });
  const api = require(dist), userDataDir = m.absolute(input.mupuUserData || path.join(process.env.APPDATA, '幕谱'));
  const managedCli = path.join(m.ROOT, 'build', 'codex-runtime', 'bin', 'codex.exe'), managedHome = path.join(userDataDir, 'codex-account');
  if (sync.existsSync(managedCli) && sync.existsSync(path.join(managedHome, 'auth.json'))) { process.env.MUPU_MANAGED_CODEX_CLI = managedCli; process.env.MUPU_MANAGED_CODEX_HOME = managedHome; }
  const getCredentials = () => credentials(userDataDir);
  const guard = job => { if (!job.recoverOnly && (command !== 'submit' || job.requestId !== allowedRequestId)) throw new api.SunoUnknownError('原队列未获本次提交许可；保留回执，未重新生成。'); };
  await api.configureSuno({ dataRoot: path.join(directory, 'jobs'), supportedModes: ['text', 'infill'],
    runJob: async (job, update) => { guard(job); const release = await lock(path.join(m.ROOT, '.agent-cache', 'suno-profile.lock')); try { return await require('../desktop/suno-runner.cjs').runSunoJob(job, update, path.join(m.ROOT, 'desktop', 'suno-browser.py'), {
      resourcesPath: path.join(m.ROOT, 'build'), userDataDir, browserEndpoint: await sunoEndpoint(userDataDir),
      onInteractionRequired: () => sunoBrowser ? sunoBrowser.show() : process.stderr.write('Suno 需要本人登录；当前复用的会员浏览器中完成登录后继续原任务。\n'),
      onInteractionResolved: () => sunoBrowser?.hide() }); } finally { await release(); } },
    runYueJob: (job, update) => { guard(job); return require('../desktop/yue-runner.cjs').runYueJob(job, update, { workerPath: path.join(m.ROOT, 'desktop', 'yue-worker.py'), launcherPath: path.join(m.ROOT, 'desktop', 'yue-launch.ps1'), getCredentials }); },
    yueMetadata: { model: 'yue2_3b_bf16.safetensors', network: 'company-host', transport: 'authenticated-http' },
    runCompanyMusicJob: (job, update) => { guard(job); return require('../desktop/company-music-runner.cjs').runCompanyMusicJob(job, update, { getCredentials }); } });
  await api.configureSoundEffects({ dataRoot: path.join(directory, 'sound-effects'), ...(input.soundRoot ? { root: m.absolute(input.soundRoot) } : {}) });
  local = await require('../desktop/local-server.cjs').createLocalServer(path.join(m.ROOT, 'server'), api.handleApi);
  return async (route, { method = 'GET', body, output } = {}) => {
    if (!/^\/api\/(?:music|sound-effects)\//.test(route) || route.includes('..') || route.startsWith('//')) throw Error('仅支持当前幕谱配乐 API。');
    const response = await fetch(local.origin + route, { method, headers: { Origin: local.origin, 'Sec-Fetch-Site': 'same-origin', ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}) });
    if (!response.ok) { const value = await response.json().catch(() => ({})); const e = Error(value.message || value.error || `API ${response.status}`); e.status = response.status; throw e; }
    if (output) { const bytes = Buffer.from(await response.arrayBuffer()); await m.fresh(output, bytes); const track = response.headers.get('x-music-library-track'); return { file: m.absolute(output), sha256: m.sha(bytes), bytes: bytes.length, contentType: response.headers.get('content-type'), ...(track ? { track: JSON.parse(decodeURIComponent(track)) } : {}) }; }
    return response.json();
  };
}
async function perform(command, input, directory) {
  const permitted = command === 'submit' && input.requestFile ? await m.json(input.requestFile) : undefined;
  if (permitted && (m.requestFingerprint(permitted) !== permitted.fingerprint || permitted.fields.requestId !== permitted.requestId)) throw Error('冻结请求校验失败。');
  const request = await configure(input, directory, permitted?.requestId);
  if (command === 'api') {
    if (input.method === 'POST' && /^\/api\/(?:music|suno)\/jobs(?:$|[/?])/.test(input.route)) throw Error('模型生成必须使用 compile + submit，以保存绑定及唯一回执。');
    return request(input.route, input);
  }
  let frozen, receipt, receiptFile;
  if (input.requestFile) {
    frozen = await m.json(input.requestFile); receiptFile = path.join(directory, 'requests', frozen.requestId + '.json');
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(frozen.requestId) || frozen.fields.requestId !== frozen.requestId || m.requestFingerprint(frozen) !== frozen.fingerprint) throw Error('冻结请求校验失败，未提交。');
    receipt = sync.existsSync(receiptFile) ? await m.json(receiptFile) : undefined;
    if (receipt && receipt.fingerprint !== frozen.fingerprint) throw Error('此 requestId 已属于另一份请求，不可重用。');
  }
  let job, submittedNow = false;
  if (input.jobId) {
    if (!/^[a-f0-9-]{36}$/.test(input.jobId)) throw Error('原 jobId 无效。');
    job = await request('/api/music/jobs/' + input.jobId);
  } else if (frozen) {
    try { job = await request('/api/music/requests/' + frozen.requestId); }
    catch (error) {
      if (error.status !== 404) throw error;
      if (command !== 'submit' || receipt?.attempted) throw Error('原请求暂未找回；保持未知状态，不会重新提交。');
      if (frozen.fields.provider === 'suno' && frozen.fields.mode !== 'infill') throw Error('新的 Suno 创作使用 suno-cn-music Skill。旧网页请求仅恢复原任务，不再新增网页提交。');
      await m.stopped(input);
      const engine = await m.core(), rebound = await m.bindProject({ project: frozen.project, analysisDirectory: frozen.bindings.analysisDirectory }, engine);
      if (rebound.videoSha256 !== frozen.project.videoSha256 || rebound.motionGuide.sourceSha256 !== frozen.project.motionGuide.sourceSha256
        || JSON.stringify(engine.scoreInputSnapshot(rebound)) !== JSON.stringify(engine.scoreInputSnapshot(frozen.project))) throw Error('冻结方案与当前视频分析不一致。');
      const form = new FormData(); for (const [key, value] of Object.entries(frozen.fields)) form.append(key, value);
      for (const [key, value] of Object.entries(frozen.files)) { const bytes = await fs.readFile(m.absolute(value.path)); if (m.sha(bytes) !== value.sha256) throw Error('音频参考文件已变化。'); form.append(key, new Blob([bytes], { type: value.type }), path.basename(value.path)); }
      await m.atomic(receiptFile, { requestId: frozen.requestId, fingerprint: frozen.fingerprint, attempted: true, attemptedAt: new Date().toISOString() });
      try { job = await request('/api/music/jobs', { method: 'POST', body: form }); submittedNow = true; }
      catch (error) {
        // These local API validation responses occur before a job is queued.
        // They are not an uncertain paid website click; retain that distinction
        // so the Skill can safely correct the prompt rather than wait forever.
        if ([400, 413, 415, 422].includes(error.status)) {
          await m.atomic(receiptFile, { requestId: frozen.requestId, fingerprint: frozen.fingerprint,
            attempted: false, status: 'rejected-before-queue', rejectedAt: new Date().toISOString(), statusCode: error.status });
          throw Error('提交前校验拒绝，尚未创建模型任务：' + error.message);
        }
        throw Error('生成提交回执未确认；保留 requestId=' + frozen.requestId + '，只使用 recover 找回。原因：' + error.message);
      }
    }
  } else throw Error('需要原 requestFile 或 jobId。');
  let last = '';
  while (['queued', 'running'].includes(job.status) && input.wait !== false) {
    const view = [job.status, job.stage, job.progress].join(':'); if (view !== last) { process.stderr.write(JSON.stringify({ jobId: job.id, status: job.status, stage: job.stage, progress: job.progress }) + '\n'); last = view; }
    if (receiptFile) await m.atomic(receiptFile, { requestId: frozen.requestId, fingerprint: frozen.fingerprint, attempted: true, job });
    await new Promise(resolve => setTimeout(resolve, 5000)); job = await request('/api/music/jobs/' + job.id);
  }
  const candidates = [];
  if (job.status === 'completed') {
    const out = m.absolute(input.downloadDirectory || path.join(directory, 'candidates', job.id)); await fs.mkdir(out, { recursive: true });
    for (let n = 0; n < (job.candidateCount || 1); n++) {
      const file = path.join(out, `candidate-${n + 1}.audio`);
      if (sync.existsSync(file)) {
        const manifest = await m.json(file + '.json'); if (manifest.jobId !== job.id || manifest.index !== n || manifest.sha256 !== await m.hashFile(file)) throw Error('本地候选记录无法核对。'); candidates.push(manifest); continue;
      }
      const audio = await request(`/api/music/jobs/${job.id}/audio/${n}`, { output: file });
      const record = { ...audio, jobId: job.id, index: n, provider: job.provider, mode: job.mode, route: frozen?.actualRoute || (job.mode === 'text' ? 'structure-original' : 'guided-draft'), accepted: false, listeningVerified: false };
      await m.writeJson(file + '.json', record); candidates.push(record);
    }
  }
  const value = { job, candidates, newSubmission: submittedNow, creativeAcceptance: 'not inferred from generation or download' };
  if (receiptFile) await m.atomic(receiptFile, { requestId: frozen.requestId, fingerprint: frozen.fingerprint, attempted: true, ...value });
  await m.writeJson(path.join(directory, 'receipt-' + job.id + '-' + Date.now() + '.json'), value); return value;
}
app.whenReady().then(async () => {
  try {
    const input = await m.json(inputFile), directory = await m.workspace(input);
    unlock = await lock(path.join(directory, '.host.lock'));
    const value = command === 'preview' ? await preview(input) : await perform(command, input, directory);
    await m.writeJson(resultFile, value);
  } catch (error) { await m.writeJson(resultFile, { error: error.message }).catch(() => {}); }
  finally { await sunoBrowser?.dispose().catch(() => {}); local?.server.closeAllConnections(); await new Promise(resolve => local ? local.server.close(resolve) : resolve()); await unlock?.().catch(() => {}); app.exit(0); }
});
