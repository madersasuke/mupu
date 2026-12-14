'use strict';

// Builds an isolated, relocatable Python runtime. User profiles, credentials,
// virtualenv launchers and global site-packages are never copied.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..');
const runtimeRoot = path.join(projectRoot, 'build', 'runtime');
const pythonRoot = path.join(runtimeRoot, 'python');
const REQUIRED_PACKAGES = ['browser_use', 'browser_harness', 'cdp_use', 'pydantic', 'websockets', 'psutil'];
const BUILD_REVISION = 2;
const REQUIRED_FILES = ['python.exe', 'python312.dll', 'python312._pth', 'Lib/site-packages/browser_use/__main__.py',
  'Lib/site-packages/browser_harness/daemon.py', 'Lib/encodings/__init__.py', 'DLLs/_ssl.pyd'];

function within(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function walkFiles(directory, relative = '') {
  return fs.readdirSync(path.join(directory, relative), { withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink()) throw new Error('运行时源目录包含链接，拒绝复制。');
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc') || entry.name.endsWith('.pyo')
      || /^\.env(?:\.|$)/.test(entry.name) || /^_virtualenv(?:\.|$)/.test(entry.name)) return [];
    const name = path.join(relative, entry.name);
    return entry.isDirectory() ? walkFiles(directory, name) : [name];
  });
}

function copyTree(source, destination, filter = () => true) {
  for (const name of walkFiles(source)) {
    if (!filter(name)) continue;
    const target = path.join(destination, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(source, name), target);
  }
}

function removeGeneratedCaches(directory) {
  if (!within(runtimeRoot, directory)) throw new Error('运行时缓存清理目录越界。');
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('运行时缓存目录包含链接。');
    const target = path.join(directory, entry.name);
    if (entry.isDirectory() && entry.name === '__pycache__') fs.rmSync(target, { recursive: true, force: true });
    else if (entry.isDirectory()) removeGeneratedCaches(target);
  }
}

function findSources(env = process.env) {
  const baseCandidates = [env.MUPU_BUILD_PYTHON_ROOT,
    path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'Python', 'Python312')].filter(Boolean);
  const base = baseCandidates.find(directory => fs.existsSync(path.join(directory, 'python312.dll')));
  const packageCandidates = [env.MUPU_BUILD_BROWSER_USE_SITE].filter(Boolean);
  const packages = packageCandidates.find(directory => REQUIRED_PACKAGES.every(name => fs.existsSync(path.join(directory, name))));
  if (!base || !packages) throw new Error('缺少构建用 Python 3.12 / Browser Use。设置 MUPU_BUILD_PYTHON_ROOT 与 MUPU_BUILD_BROWSER_USE_SITE；同事运行软件无需安装它们。');
  return { base: path.resolve(base), packages: path.resolve(packages) };
}

function versions(packages) {
  return fs.readdirSync(packages).filter(name => name.endsWith('.dist-info')).sort().map(name => {
    const raw = fs.readFileSync(path.join(packages, name, 'METADATA'), 'utf8');
    return { name: /^Name: (.+)$/m.exec(raw)?.[1], version: /^Version: (.+)$/m.exec(raw)?.[1] };
  });
}

function smokeRuntime(directory) {
  const executable = path.join(directory, 'python.exe');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'mupu-runtime-smoke-'));
  const source = `import sys, json, ssl, sqlite3, hashlib, wave, subprocess\nfrom pathlib import Path\nimport browser_use, browser_harness, cdp_use, pydantic, websockets, psutil\nroot = Path(sys.executable).resolve().parent\nassert sys.prefix == str(root), (sys.prefix, root)\nassert all(Path(p).resolve().is_relative_to(root) for p in sys.path if p), sys.path\nfrom browser_harness import admin, helpers\nprint(json.dumps({'python':sys.version.split()[0], 'isolated':sys.flags.isolated, 'prefixLocal':True, 'dependenciesImported':True}))`;
  try {
    const environment = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      TEMP: temporary, TMP: temporary, USERPROFILE: temporary, LOCALAPPDATA: temporary,
      PATH: '', PYTHONHOME: 'Z:\\nonexistent', PYTHONPATH: 'Z:\\nonexistent',
      PYTHONIOENCODING: 'utf-8', BH_HOME: temporary, BH_TELEMETRY: '0', BH_UPDATE_CHECK: '0' };
    const result = spawnSync(executable, ['-I', '-B', '-c', source], {
      cwd: temporary, windowsHide: true, encoding: 'utf8', timeout: 60000, env: environment,
    });
    if (result.error || result.status !== 0) throw new Error('内置运行时隔离验证失败：' + (result.error?.message || result.stderr));
    return JSON.parse(result.stdout.trim());
  } finally {
    if (within(os.tmpdir(), temporary) && path.basename(temporary).startsWith('mupu-runtime-smoke-')) fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function verifyRuntime({ relocated = false } = {}) {
  for (const name of REQUIRED_FILES) if (!fs.existsSync(path.join(pythonRoot, name))) throw new Error('内置运行时文件缺失：' + name);
  const manifest = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'manifest.json'), 'utf8'));
  if (manifest.formatVersion !== 1 || !Array.isArray(manifest.files) || manifest.files.length < 100) throw new Error('内置运行时清单无效。');
  for (const item of manifest.files) {
    const file = path.resolve(pythonRoot, item.path);
    if (!within(pythonRoot, file)) throw new Error('运行时清单路径无效。');
    const buffer = fs.readFileSync(file);
    if (buffer.length !== item.size || crypto.createHash('sha256').update(buffer).digest('hex') !== item.sha256) throw new Error('运行时文件校验失败：' + item.path);
  }
  let result;
  if (relocated) {
    const renamed = path.join(runtimeRoot, 'runtime-relocated-中文');
    if (fs.existsSync(renamed)) throw new Error('运行时重定位验证目录已存在。');
    fs.renameSync(pythonRoot, renamed);
    try { result = smokeRuntime(renamed); }
    finally { fs.renameSync(renamed, pythonRoot); }
  } else result = smokeRuntime(pythonRoot);
  removeGeneratedCaches(pythonRoot);
  return { ...result, files: manifest.files.length, relocated };
}

function prepareRuntime() {
  const priorManifest = path.join(runtimeRoot, 'manifest.json');
  if (fs.existsSync(priorManifest) && JSON.parse(fs.readFileSync(priorManifest, 'utf8')).buildRevision === BUILD_REVISION) return verifyRuntime();
  const { base, packages } = findSources();
  if (!within(path.join(projectRoot, 'build'), runtimeRoot)) throw new Error('运行时构建目录越界。');
  // A partial build can only be removed after the fixed workspace path check.
  fs.rmSync(runtimeRoot, { recursive: true, force: true });
  fs.mkdirSync(pythonRoot, { recursive: true });
  for (const name of ['python.exe', 'pythonw.exe', 'python3.dll', 'python312.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'LICENSE.txt']) {
    fs.copyFileSync(path.join(base, name), path.join(pythonRoot, name));
  }
  copyTree(path.join(base, 'Lib'), path.join(pythonRoot, 'Lib'), name => !['site-packages', 'test', 'idlelib', 'turtledemo'].includes(name.split(path.sep)[0]));
  copyTree(path.join(base, 'DLLs'), path.join(pythonRoot, 'DLLs'));
  copyTree(packages, path.join(pythonRoot, 'Lib', 'site-packages'));
  fs.writeFileSync(path.join(pythonRoot, 'python312._pth'), '.\nLib\nDLLs\nLib/site-packages\nLib/site-packages/win32\nLib/site-packages/win32/lib\nLib/site-packages/Pythonwin\nimport site\n');
  const files = walkFiles(pythonRoot).map(name => {
    const buffer = fs.readFileSync(path.join(pythonRoot, name));
    return { path: name.split(path.sep).join('/'), size: buffer.length, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
  });
  fs.writeFileSync(path.join(runtimeRoot, 'manifest.json'), JSON.stringify({ formatVersion: 1, buildRevision: BUILD_REVISION,
    platform: 'win32-x64', python: '3.12.10', packages: versions(packages), files }, null, 2));
  return verifyRuntime({ relocated: true });
}

if (require.main === module) {
  try { console.log(JSON.stringify(process.argv.includes('--verify') ? verifyRuntime({ relocated: true }) : prepareRuntime())); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { prepareRuntime, verifyRuntime, smokeRuntime, runtimeRoot };
