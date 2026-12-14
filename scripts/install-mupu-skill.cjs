'use strict';
// Prepare reviewable changes first, then install only against the exact files
// observed at preparation. This script never reads or packages account data.
const fs = require('node:fs/promises'), sync = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), os = require('node:os');
const ROOT = path.resolve(__dirname, '..'), STAGE = path.join(ROOT, 'qa-output', 'mupu-skill-20261111', 'installation');
const SKILLS = path.join(os.homedir(), '.codex', 'skills'), TARGET = path.join(SKILLS, 'mupu-bgm'), PRODUCTION = path.join(SKILLS, 'video-production-agent');
const AGY_SKILLS = path.join(os.homedir(), '.gemini', 'config', 'skills');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const read = file => fs.readFile(file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
async function copySkillTree(srcDir, destDir) {
  await fs.mkdir(destDir, { recursive: true });
  for (const entry of await fs.readdir(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, entry.name), d = path.join(destDir, entry.name);
    if (entry.isDirectory()) await copySkillTree(s, d);
    else await fs.copyFile(s, d);
  }
}
async function syncAllTargets(extraWorkspaces = []) {
  const engineLocation = JSON.stringify({ root: ROOT }, null, 2) + '\n';
  const skillRoots = [
    SKILLS,
    AGY_SKILLS,
    path.join(ROOT, '.agents', 'skills'),
    ...extraWorkspaces.map(w => path.join(path.resolve(w), '.agents', 'skills')),
  ];
  const installed = [];
  for (const skillRoot of skillRoots) {
    const mupuTarget = path.join(skillRoot, 'mupu-bgm');
    const sunoTarget = path.join(skillRoot, 'suno-cn-music');
    await copySkillTree(path.join(ROOT, 'skills', 'mupu-bgm'), mupuTarget);
    await fs.writeFile(path.join(mupuTarget, 'engine-location.json'), engineLocation, 'utf8');
    await copySkillTree(path.join(ROOT, 'skills', 'suno-cn-music'), sunoTarget);
    installed.push({ skillRoot, mupuBgm: mupuTarget, sunoCnMusic: sunoTarget });
  }
  return { syncedAt: new Date().toISOString(), engineRoot: ROOT, targets: installed };
}
async function main() {
  const mode = process.argv[2] || 'prepare', planFile = path.join(STAGE, 'plan.json');
  if (mode === 'sync') {
    const result = await syncAllTargets(process.argv.slice(3));
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (mode === 'prepare') {
    await fs.mkdir(STAGE, { recursive: true }); const files = [];
    async function stage(target, content) {
      const before = await read(target), source = path.join(STAGE, String(files.length) + '.staged');
      await fs.writeFile(source, content); files.push({ target, source, expectedSha256: before ? hash(before) : null, sha256: hash(Buffer.from(content)) });
    }
    async function skillFiles(directory, relative = '') {
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        const r = path.join(relative, entry.name); if (entry.isDirectory()) await skillFiles(path.join(directory, entry.name), r);
        else await stage(path.join(TARGET, r), await fs.readFile(path.join(directory, entry.name)));
      }
    }
    await skillFiles(path.join(ROOT, 'skills', 'mupu-bgm'));
    await stage(path.join(TARGET, 'engine-location.json'), JSON.stringify({ root: ROOT }, null, 2) + '\n');
    const entryFile = path.join(PRODUCTION, 'SKILL.md'), entry = (await fs.readFile(entryFile, 'utf8'));
    const oldRow = entry.split(/\r?\n/).find(line => line.startsWith('| 为成片准备配乐、生成/恢复、适配及合成 |'));
    const oldRoute = entry.split(/\r?\n/).find(line => line.startsWith('- 为成片生成 BGM、'));
    if (!oldRow || !oldRoute) throw Error('原视频流程入口已变化；请重新核对相关段落，不覆盖其他内容。');
    const patched = entry.replace(oldRow, '| 为成片配乐、模型生成/恢复、找曲剪辑、局部修改、改版、音效及合成 | 优先读取同级 [幕谱对话配乐](../mupu-bgm/SKILL.md)，直接调用当前幕谱引擎；旧 bgm-* 仅恢复历史任务 |')
      .replace(oldRoute, '- 为成片生成、修改或剪辑 BGM，优先读取同级 [mupu-bgm](../mupu-bgm/SKILL.md)。用户直接发视频和可选曲风参考，当前 Codex 完成画面理解、模型原生提示词、幕谱后台生成或找曲剪辑、音画适配、版本管理与导出；用户无需打开工作台。默认交付适配后的纯音乐 WAV 和配乐 MP4，沿用已授权的飞书本人交付；仅试听、先不合视频、停止等最新范围优先。模型与试听真实性分别记录，未知提交只恢复原任务。旧 [成片配乐](references/bgm-scoring.md) 仅用于历史任务兼容。');
    await stage(entryFile, patched);
    const oldBgm = await fs.readFile(path.join(PRODUCTION, 'references', 'bgm-scoring.md'));
    await stage(path.join(PRODUCTION, 'references', 'bgm-scoring-legacy.md'), oldBgm);
    await stage(path.join(PRODUCTION, 'references', 'bgm-scoring.md'), `# 成片配乐入口\n\n2026-11-11 起，默认读取同级 [mupu-bgm](../../mupu-bgm/SKILL.md)，调用当前幕谱引擎。用户在聊天中发成片和可选风格参考即可进入制作；不要求打开工作台。新流程支持五模型、标准/复杂叙事、画面结构/真实预演、找曲剪辑、上传曲、局部修改、视频改版、音效、版本及导出。\n\n## 历史任务恢复\n\n已有旧 bgm-plan/generate 所建冻结任务时，保留原格式和原回执，使用原 bgm-recover；需要细节再读 [历史执行协议](bgm-scoring-legacy.md)。不拿旧版只支持 YuE2、180 秒上限和固定合成门槛约束新任务，不换 UUID 规避未知回执。历史脚本继续保留兼容。\n\n## 交付与验收\n\n默认连续纯音乐；风格服务实际画面、情绪和节奏，多乐器互补。只要独立音频或暂不合成等本轮范围优先。原曲、候选及版本保留，误差小于2秒可适配，检查接缝和自然收束。技术检测、实际试听、采用和飞书发送分别记录。发送方法见 [飞书交付](feishu-delivery.md)。\n`);
    const deliveryFile = path.join(PRODUCTION, 'references', 'feishu-delivery.md'), delivery = await fs.readFile(deliveryFile, 'utf8');
    const sentence = '用户明确要求飞书发给自己或指定对象时读取。使用当前可用的飞书连接或本机 UI 工具，不依赖旧任务的窗口句柄、坐标、姓名或固定时长。';
    if (!delivery.includes(sentence)) throw Error('飞书交付入口已变化，需局部重新核对。');
    let updated = delivery.replace(sentence, '用户明确要求飞书交付时读取。优先使用当前已安装且已登录的飞书 CLI 及其真实支持的音频、视频和文件能力，先核对实际命令帮助；CLI 缺少所需能力时才用连接器或 UI。不依赖旧任务窗口句柄、坐标、姓名或固定时长。\n\n用户已将对话自动配乐设为默认工作方式，后续 BGM 的“发我”沿用已授权的本人交付方式；核对当前账号与目标身份，不能扩展到其他人或群。优先发适配后 WAV 与配乐 MP4，需要可播放试听时附同版 Opus，不用本机路径代替附件。仅试听或先不合成等最新范围优先。');
    updated = updated.replace('## 原生附件与一次发送', '## CLI 原生交付\n\n用当前 CLI 的实际能力核对本人/机器人会话和同版已发记录，上传已核对的 WAV、可选 Opus、MP4，保存平台真实返回的文件与消息标识；按实际能力读回消息并核对类型、时长和文件身份。收到文件上传回执不等于已发送消息。发送回执不明时先查原消息，不能重复发送或重新生成。只向用户授权的本人会话或指定对象发送。\n\n## UI 回退：原生附件与一次发送');
    await stage(deliveryFile, updated);
    const plan = { preparedAt: new Date().toISOString(), target: TARGET, integration: PRODUCTION, files };
    await fs.writeFile(planFile, JSON.stringify(plan, null, 2)); console.log(JSON.stringify({ plan: planFile, files: files.length, target: TARGET })); return;
  }
  if (mode !== 'install') throw Error('Use prepare or install.');
  const plan = JSON.parse(await fs.readFile(planFile, 'utf8'));
  for (const file of plan.files) {
    const relative = path.relative(SKILLS, file.target); if (relative.startsWith('..') || path.isAbsolute(relative) || !['mupu-bgm', 'video-production-agent'].includes(relative.split(path.sep)[0])) throw Error('安装目标不在已授权的两个 Skill 内。');
    const before = await read(file.target); if ((before ? hash(before) : null) !== file.expectedSha256 || hash(await fs.readFile(file.source)) !== file.sha256) throw Error('源文件或目标在准备后变化，未安装：' + file.target);
  }
  const backup = path.join(STAGE, 'backup-' + Date.now()); await fs.mkdir(backup);
  for (let i = 0; i < plan.files.length; i++) {
    const file = plan.files[i], old = await read(file.target); if (old) await fs.writeFile(path.join(backup, i + '.original'), old);
    await fs.mkdir(path.dirname(file.target), { recursive: true }); await fs.copyFile(file.source, file.target);
  }
  for (const file of plan.files) if (hash(await fs.readFile(file.target)) !== file.sha256) throw Error('安装后核对失败：' + file.target);
  const result = { installedAt: new Date().toISOString(), target: TARGET, files: plan.files.length, backup, verified: true };
  await fs.writeFile(path.join(STAGE, 'installed.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
