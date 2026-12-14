'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const PINNED_VERSION = '0.163.0';
const FILES = ['codex-package.json', 'bin/codex.exe', 'bin/codex-code-mode-host.exe',
  'codex-resources/codex-command-runner.exe', 'codex-resources/codex-windows-sandbox-setup.exe', 'codex-path/rg.exe'];
// Microsoft-signed x64 redistributable runtime 14.51.36247.0, newer than the
// native CLI's 14.44 linker. Pin verified bytes as well as filenames.
const VC_RUNTIME = {
  'vcruntime140.dll': 'd1f4225df2cd877dbf130d5668a021dce3f94118455ff5ec952061c30afc9ce7',
  'vcruntime140_1.dll': 'a7146c08f89fe5b04541ab507cdb59ff7b44534d4ba3c668a426c6450a03434e',
};
const LICENSES = ['LICENSE.txt', 'NOTICE.txt', 'ripgrep-LICENSE-MIT.txt', 'microsoft-vc-runtime-NOTICE.txt'];
const destination = path.join(root, 'build', 'codex-runtime');
const digest = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
function runtimeFiles(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = prefix + entry.name;
    if (entry.isSymbolicLink()) throw new Error('Codex 运行目录不得包含链接。');
    if (entry.isDirectory()) return runtimeFiles(path.join(directory, entry.name), relative + '/');
    if (!entry.isFile()) throw new Error('Codex 运行目录包含不支持的文件。');
    return [relative];
  }).sort();
}
function assertLayout(directory) {
  const layout = JSON.parse(fs.readFileSync(path.join(directory, 'codex-package.json'), 'utf8'));
  if (layout.layoutVersion !== 1 || layout.version !== PINNED_VERSION || layout.target !== 'x86_64-pc-windows-msvc'
    || layout.entrypoint !== 'bin/codex.exe' || layout.resourcesDir !== 'codex-resources' || layout.pathDir !== 'codex-path') {
    throw new Error('Codex 官方运行目录布局不匹配。');
  }
}
function assertCodexRuntime(directory) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  if (manifest.version !== PINNED_VERSION || manifest.platform !== 'win32-x64') throw new Error('幕谱内置 Codex 版本不匹配。');
  const required = [...FILES, ...Object.keys(VC_RUNTIME).map(name => `bin/${name}`), ...LICENSES.map(name => `licenses/${name}`)];
  for (const relative of required) if (!manifest.files?.[relative]) throw new Error('幕谱内置 Codex 运行文件缺失。');
  const actualFiles = runtimeFiles(directory).filter(name => name !== 'manifest.json');
  if (JSON.stringify(actualFiles) !== JSON.stringify(Object.keys(manifest.files).sort())) throw new Error('Codex 运行目录与清单不一致。');
  for (const relative of actualFiles) {
    const stat = fs.lstatSync(path.join(directory, relative));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1) throw new Error('幕谱内置 Codex 运行文件缺失。');
    const actual = digest(fs.readFileSync(path.join(directory, relative)));
    if (actual !== manifest.files?.[relative]) throw new Error('幕谱内置 Codex 运行文件校验失败。');
    if (relative.startsWith('bin/vcruntime') && actual !== VC_RUNTIME[path.basename(relative)]) throw new Error('Codex 微软运行库版本不匹配。');
  }
  assertLayout(directory);
  return manifest;
}
function prepareCodex() {
  const candidates = [process.env.MUPU_BUILD_CODEX_PACKAGE,
    path.join(root, '.private', `codex-build-${PINNED_VERSION}`, 'node_modules', '@openai', 'codex'),
    path.join(root, 'node_modules', '@openai', 'codex'),
    path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@openai', 'codex')].filter(Boolean);
  let source;
  for (const candidate of candidates) {
    const metadataPath = path.join(candidate, 'package.json');
    if (!fs.existsSync(metadataPath)) continue;
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    if (metadata.name !== '@openai/codex' || metadata.version !== PINNED_VERSION || metadata.license !== 'Apache-2.0') continue;
    const nativeRoots = [path.join(candidate, 'node_modules', '@openai', 'codex-win32-x64'), path.resolve(candidate, '..', 'codex-win32-x64')];
    for (const nativeRoot of nativeRoots) {
      const nativeMetadataPath = path.join(nativeRoot, 'package.json');
      if (!fs.existsSync(nativeMetadataPath)) continue;
      const native = JSON.parse(fs.readFileSync(nativeMetadataPath, 'utf8'));
      if (native.version !== `${PINNED_VERSION}-win32-x64` || native.license !== 'Apache-2.0') continue;
      const directory = path.join(nativeRoot, 'vendor', 'x86_64-pc-windows-msvc');
      if (FILES.every(name => fs.existsSync(path.join(directory, name)))) { assertLayout(directory); source = directory; break; }
    }
    if (source) break;
  }
  if (!source) throw new Error('构建机缺少固定版本 Codex CLI，需设置 MUPU_BUILD_CODEX_PACKAGE；同事无需安装。');
  // Preserve the entire official layout, including third-party notices and
  // resource DLLs. The native CLI resolves these relative to codex-package.json.
  const sourceFiles = runtimeFiles(source);
  if (sourceFiles.some(name => /(?:^|\/)(?:auth\.json|config\.toml|codex_auth\.age)$/i.test(name))) throw new Error('Codex 源包不得包含账号配置。');
  const buildRoot = fs.realpathSync(path.join(root, 'build'));
  if (path.resolve(destination) !== path.join(buildRoot, 'codex-runtime') || fs.existsSync(destination) && fs.lstatSync(destination).isSymbolicLink()) {
    throw new Error('Codex 构建目标目录无效。');
  }
  fs.rmSync(destination, { recursive: true, force: true });
  const hashes = {};
  for (const relative of sourceFiles) {
    const from = path.join(source, relative), to = path.join(destination, relative);
    const stat = fs.lstatSync(from);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Codex 源运行文件无效。');
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to);
    hashes[relative] = digest(fs.readFileSync(to));
  }
  const runtimeCandidates = [process.env.MUPU_BUILD_VC_RUNTIME_ROOT, process.env.SystemRoot && path.join(process.env.SystemRoot, 'System32')].filter(Boolean);
  const runtimeRoot = runtimeCandidates.find(directory => Object.entries(VC_RUNTIME).every(([name, expected]) => {
    const file = path.join(directory, name);
    return fs.existsSync(file) && fs.lstatSync(file).isFile() && !fs.lstatSync(file).isSymbolicLink() && digest(fs.readFileSync(file)) === expected;
  }));
  if (!runtimeRoot) throw new Error('缺少固定版本 x64 微软运行库；设置 MUPU_BUILD_VC_RUNTIME_ROOT 指向已验证的重分发 DLL 目录。');
  for (const name of Object.keys(VC_RUNTIME)) {
    const relative = `bin/${name}`;
    fs.copyFileSync(path.join(runtimeRoot, name), path.join(destination, relative));
    hashes[relative] = digest(fs.readFileSync(path.join(destination, relative)));
  }
  const licenseRoot = path.join(destination, 'licenses'); fs.mkdirSync(licenseRoot, { recursive: true });
  for (const name of LICENSES) {
    fs.copyFileSync(path.join(root, 'build', 'codex-licenses', name), path.join(licenseRoot, name));
    hashes[`licenses/${name}`] = digest(fs.readFileSync(path.join(licenseRoot, name)));
  }
  const result = spawnSync(path.join(destination, 'bin', 'codex.exe'), ['--version'], {
    encoding: 'utf8', windowsHide: true, timeout: 15000, env: { ...process.env, PATH: path.join(process.env.SystemRoot, 'System32') },
  });
  if (result.status !== 0 || result.stdout.trim() !== `codex-cli ${PINNED_VERSION}`) throw new Error('内置 Codex CLI 本体无法启动。');
  const manifest = { version: PINNED_VERSION, platform: 'win32-x64', source: '@openai/codex', license: 'Apache-2.0', microsoftRuntime: '14.51.36247.0', files: hashes, credentialsIncluded: false };
  fs.writeFileSync(path.join(destination, 'manifest.json'), JSON.stringify(manifest, null, 2));
  assertCodexRuntime(destination);
  return { version: PINNED_VERSION, files: Object.keys(hashes).length, credentialsIncluded: false, executableStarts: true };
}
if (require.main === module) console.log(prepareCodex());
module.exports = { prepareCodex, assertCodexRuntime, PINNED_VERSION };
