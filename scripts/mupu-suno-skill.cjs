'use strict';
// Suno business and authorization calls use the unmodified vendor helper.
// This adapter owns only project bindings, durable receipts and local MP3 conversion.
const fs = require('node:fs/promises'), sync = require('node:fs'), path = require('node:path'), os = require('node:os');
const m = require('./mupu-agent.cjs');
const TRANSPORT = 'suno-cn-music';
const CLIENT = path.join(os.homedir(), '.codex', 'skills', TRANSPORT, 'scripts', 'suno-client.mjs');
const BUNDLED_CLIENT = path.join(m.ROOT, 'skills', TRANSPORT, 'scripts', 'suno-client.mjs');
const {nativeRequest,client:officialClient}=require('../desktop/suno-skill.cjs');
const {downloadGeneratedAudio}=require('../server/src/music-reference.cjs');
async function client(args) {
  const file = sync.existsSync(CLIENT) ? CLIENT : sync.existsSync(BUNDLED_CLIENT) ? BUNDLED_CLIENT : '';
  if (!file) throw Error('尚未安装 suno-cn-music；请先完成本机 Skill 安装。');
  return officialClient(args,{file});
}
const ids = value => Array.isArray(value?.serial_nos) && value.serial_nos.length && value.serial_nos.every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)) ? value.serial_nos : undefined;
const successful = status => status === 'success' || status === 2 || status === '2';
const failed = status => status === 'failed' || status === 3 || status === '3';
function taskRows(value) { return Array.isArray(value?.tasks) ? value.tasks : []; }
function publicTasks(value) { return taskRows(value).map(t => ({ serial_no: t.serial_no, status: t.status, title: t.title, duration: t.duration, fail_msg_show: t.fail_msg_show })); }
async function locked(file, run) {
  let handle;
  try { handle = await fs.open(file, 'wx'); await handle.writeFile(JSON.stringify({ pid: process.pid })); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const previous = await m.json(file); let dead = false;
    if (!Number.isInteger(previous.pid) || previous.pid <= 0) throw Error('原苏诺锁身份不明，请保留回执核对。');
    try { process.kill(previous.pid, 0); } catch (error) { dead = error.code === 'ESRCH'; }
    if (!dead) throw Error('同一项目已有苏诺操作，请等待原进程。');
    // Only the known stale file inside this project is removed; receipts remain.
    await fs.unlink(file); handle = await fs.open(file, 'wx'); await handle.writeFile(JSON.stringify({ pid: process.pid }));
  }
  try { return await run(); } finally { await handle.close(); await fs.unlink(file); }
}
async function execute(command, input, deps = {}) {
  const call = deps.client || client, engine = deps.engine || m;
  if (command === 'suno') {
    // Deliberately small read-only/auth entry; creation always uses frozen submit.
    if (!Array.isArray(input.args) || !([['auth', 'verify'], ['auth', 'status'], ['account'], ['version'], ['purchase', 'status']].some(a => JSON.stringify(a) === JSON.stringify(input.args)))) throw Error('此入口仅支持授权核验、账户、版本和购买状态；生成使用 compile + submit。');
    return call(input.args);
  }
  const frozen = await m.json(input.requestFile);
  if (frozen.transport !== TRANSPORT || frozen.fingerprint !== m.requestFingerprint(frozen) || JSON.stringify(frozen.suno) !== JSON.stringify(nativeRequest(frozen))) throw Error('苏诺 Skill 冻结请求校验失败。');
  const directory = path.join(await m.workspace(input), 'suno-skill'); await fs.mkdir(directory, { recursive: true });
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(frozen.requestId)) throw Error('苏诺 requestId 无效。');
  const recordFile = path.join(directory, frozen.requestId + '.json');
  return locked(path.join(directory, '.lock'), async () => {
    let record = sync.existsSync(recordFile) ? await m.json(recordFile) : { version: 1, transport: TRANSPORT, requestId: frozen.requestId, fingerprint: frozen.fingerprint };
    if (record.fingerprint !== frozen.fingerprint) throw Error('此请求编号已属于不同输入。');
    if (command === 'recover' && !sync.existsSync(recordFile)) throw Error('未找到原苏诺回执；恢复不会创建或上传新任务。');
    const save = () => m.atomic(recordFile, record);
    const auth = await call(['auth', 'verify']);
    if (auth.status !== 'authorized') return { ...auth, transport: TRANSPORT, submitted: false, ...(record.taskIds ? { taskIds: record.taskIds } : {}) };
    const request = async (method, route, body) => call(['request', method, route, ...(body === undefined ? [] : [JSON.stringify(body)])]);
    if (!record.taskIds && record.generationAttempted) return { transport: TRANSPORT, status: 'unknown', message: '原创建回执未知，请核对作品列表；不会自动重新提交。', recovery: await request('GET', '/mcp/api/music?page=1&page_size=20') };
    if (!record.taskIds) {
      if (command !== 'submit') return { transport: TRANSPORT, status: record.uploadAttempted ? 'upload-pending' : 'prepared', requestId: frozen.requestId, message: '未创建新音乐；保留原上传记录。' };
      await m.stopped(input);
      const rebound = await m.bindProject({ project: frozen.project, analysisDirectory: frozen.bindings.analysisDirectory }, await engine.core());
      if (engine.sha(JSON.stringify(rebound.motionGuide)) !== engine.sha(JSON.stringify(frozen.project.motionGuide)) || rebound.videoSha256 !== frozen.project.videoSha256) throw Error('视频或真实声音动态与冻结输入不一致。');
      const body = { ...frozen.suno.body };
      if (body.reference_operation) {
        const reference = frozen.files.draftSong; if (await m.hashFile(reference.path) !== reference.sha256) throw Error('预演音频已变化。');
        if (!record.uploadIds) {
          if (record.uploadAttempted) return { transport: TRANSPORT, status: 'unknown', message: '预演上传回执未知，不能自动重传。' };
          const duration = frozen.project.duration; if (duration < 20 || duration > 480) throw Error('苏诺添加伴奏参考要求 20–480 秒；请按实际音乐段落安排预演。');
          const mp3 = path.join(directory, frozen.requestId + '-preview.mp3');
          if (!sync.existsSync(mp3)) await m.run(await m.binary(input, 'ffmpeg'), ['-v', 'error', '-nostdin', '-n', '-i', reference.path, '-c:a', 'libmp3lame', '-b:a', '256k', mp3]);
          record.uploadAttempted = true; record.uploadedSha256 = await m.hashFile(mp3); await save();
          const upload = await call(['upload-reference', mp3, 'add_instrumental', frozen.project.name]);
          if (!ids(upload)) { record.status = 'unknown'; record.lastError = upload.error || upload.status; await save(); return upload; }
          record.uploadIds = ids(upload); await save();
        }
        const uploaded = await request('GET', `/mcp/api/upload/${record.uploadIds[0]}?wait=45`);
        const uploadRows = Array.isArray(uploaded.tasks) ? uploaded.tasks : [uploaded];
        if (!uploadRows.length || !uploadRows.every(t => successful(t.status))) return { transport: TRANSPORT, status: uploadRows.some(t => failed(t.status)) ? 'failed' : 'upload-pending', result: uploaded, requestId: frozen.requestId, message: '预演尚未准备成功，未提交音乐创作；继续同一 submit 只查询原上传。' };
        body.continue_serial_no = record.uploadIds[0];
      }
      // Persist intent before the only potentially charged creation call.
      await m.stopped(input); record.generationAttempted = true; record.status = 'unknown'; await save();
      const accepted = await request('POST', frozen.suno.path, body);
      if (!ids(accepted)) { record.lastError = accepted.error || accepted.status; await save(); return accepted; }
      record.taskIds = ids(accepted); record.status = 'submitted'; await save();
    }
    const result = await request('GET', `/mcp/api/task/${record.taskIds.join(',')}?wait=${input.wait === false ? 0 : 45}`);
    if (result.status === 'error' || result.error) return { ...result, transport: TRANSPORT, taskIds: record.taskIds, requestId: frozen.requestId };
    const tasks = taskRows(result);
    record.tasks = publicTasks(result); record.status = tasks.length && tasks.every(t => successful(t.status)) ? 'completed' : tasks.length && tasks.every(t => successful(t.status) || failed(t.status)) ? 'finished-with-failures' : 'processing';
    await save();
    const candidates = tasks.filter(t => successful(t.status)).map(t => ({ serial_no: t.serial_no, title: t.title, duration: t.duration, play_url: t.play_url, listeningVerified: false }));
    if (input.downloadDirectory && candidates.length) {
      const saveResult = deps.downloadResult || ((url, base) => downloadGeneratedAudio(url, base));
      const outDir = m.absolute(input.downloadDirectory); await fs.mkdir(outDir, { recursive: true });
      for (let i = 0; i < candidates.length; i++) {
        if (typeof candidates[i].play_url !== 'string') continue;
        const saved = await saveResult(candidates[i].play_url, path.join(outDir, `skill-candidate-${i}`));
        Object.assign(candidates[i], { file: saved.path, sha256: saved.sha256, bytes: saved.size });
      }
    }
    return { transport: TRANSPORT, status: record.status, taskIds: record.taskIds, result, requestId: frozen.requestId,
      candidates,
      message: input.downloadDirectory && candidates.some(c => c.file)
        ? '作品已通过流式下载保存到本地候选目录；可直接进行音乐适配、局部调整或试听。'
        : '作品链接来自苏诺 helper；原任务号已保存。传入 downloadDirectory 可自动流式下载到本地，再进行音乐适配和试听。' };
  });
}
module.exports = { TRANSPORT, CLIENT, nativeRequest, execute };
