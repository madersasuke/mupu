'use strict';
// User-run installation when the host's approval service is unavailable.
// The vendor package is copied byte for byte; authorization is owned by its helper.
const fs = require('node:fs/promises'), sync = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawn } = require('node:child_process'), { createHash } = require('node:crypto');
const ROOT = path.resolve(__dirname, '..'), STAGE = path.join(ROOT, 'qa-output', 'suno-skill-mcp-20261111');
const SKILLS = path.join(os.homedir(), '.codex', 'skills'), planFile = path.join(STAGE, 'install-plan.json');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function bytes(file) { try { return await fs.readFile(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
async function prepare() {
  const files = [], official = ['SKILL.md', 'INSTALL.md', 'references/api.md', 'scripts/suno-client.mjs', 'install.sh'];
  async function add(source, target) {
    const content = await fs.readFile(source), previous = await bytes(target);
    files.push({ source, target, sha256: hash(content), expectedSha256: previous ? hash(previous) : null });
  }
  for (const file of official) {
    const source = path.join(ROOT, 'skills', 'suno-cn-music', file), original = path.join(STAGE, 'package', 'suno-cn-music', file);
    if (hash(await fs.readFile(source)) !== hash(await fs.readFile(original))) throw Error('苏诺原包已变化，停止安装。');
    await add(source, path.join(SKILLS, 'suno-cn-music', file));
  }
  for (const file of ['SKILL.md', 'references/commands.md']) await add(path.join(ROOT, 'skills', 'mupu-bgm', file), path.join(SKILLS, 'mupu-bgm', file));
  await fs.writeFile(planFile, JSON.stringify({ preparedAt: new Date().toISOString(), packageVersion: '2.5.0', files }, null, 2));
  return { prepared: true, files: files.length, planFile };
}
async function install() {
  const plan = JSON.parse(await fs.readFile(planFile, 'utf8'));
  for (const file of plan.files) {
    const relative = path.relative(SKILLS, file.target);
    if (path.isAbsolute(relative) || relative.startsWith('..') || !['mupu-bgm', 'suno-cn-music'].includes(relative.split(path.sep)[0])) throw Error('安装路径超出两个已授权 Skill。');
    const previous = await bytes(file.target);
    if (hash(await fs.readFile(file.source)) !== file.sha256 || (previous ? hash(previous) : null) !== file.expectedSha256) throw Error('准备后文件已变化，请重新核对：' + file.target);
  }
  const backup = path.join(STAGE, 'backup-' + Date.now()); await fs.mkdir(backup);
  for (let index = 0; index < plan.files.length; index++) {
    const file = plan.files[index], previous = await bytes(file.target);
    if (previous) await fs.writeFile(path.join(backup, index + '.original'), previous);
    await fs.mkdir(path.dirname(file.target), { recursive: true }); await fs.copyFile(file.source, file.target);
    if (hash(await fs.readFile(file.target)) !== file.sha256) throw Error('安装校验失败：' + file.target);
  }
  const result = { installed: true, verifiedFiles: plan.files.length, skill: path.join(SKILLS, 'suno-cn-music'), version: plan.packageVersion, backup };
  await fs.writeFile(path.join(STAGE, 'installed.json'), JSON.stringify(result, null, 2));
  return result;
}
async function helper(args) {
  const file = path.join(SKILLS, 'suno-cn-music', 'scripts', 'suno-client.mjs');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { cwd: path.dirname(path.dirname(file)), shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', () => {});
    child.once('error', reject); child.once('close', () => { try { resolve(JSON.parse(output)); } catch { reject(Error('苏诺 helper 未返回有效 JSON。')); } });
  });
}
async function authorize() {
  console.log(JSON.stringify(await helper(['version']), null, 2));
  let result = await helper(['auth', 'verify']);
  if (result.action?.type === 'open_url') {
    // Deliver the original URL only to the user's console, never to a log/config.
    const url = result.action.url; console.log('请在打开的苏诺网页完成登录和授权。');
    console.log('[打开苏诺授权页面](' + url + ')\n\n```text\n' + url + '\n```');
    const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, stdio: 'ignore' }); browser.on('error', () => {}); browser.unref();
    for (let n = 0; n < 4 && result.status !== 'authorized'; n++) {
      result = await helper(['auth', 'complete', '45']);
      if (['denied', 'expired'].includes(result.status) || result.status === 'error' && result.error !== 'authorization_timeout') break;
    }
  }
  if (result.status !== 'authorized') { console.log(JSON.stringify(result, null, 2)); console.log('授权尚未核验成功；完成网页操作后可运行同一命令，将只继续授权核验。'); return; }
  console.log('苏诺授权已由服务端核验通过。'); console.log(JSON.stringify(await helper(['account']), null, 2));
}
async function main() {
  const command = process.argv[2] || 'install';
  if (command === 'prepare') return console.log(JSON.stringify(await prepare(), null, 2));
  if (!['install', 'auth'].includes(command)) throw Error('使用 prepare / install / auth。');
  if (command === 'install') {
    const existing = await bytes(path.join(STAGE, 'installed.json'));
    if (!existing) console.log(JSON.stringify(await install(), null, 2));
    else { const plan = JSON.parse(await fs.readFile(planFile, 'utf8')); for (const file of plan.files) if (hash(await fs.readFile(file.target)) !== file.sha256) throw Error('现有安装与原计划不同，请先核对。'); }
  }
  await authorize();
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { prepare, install };
