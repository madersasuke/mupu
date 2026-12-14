'use strict';

// The full installer remains self-contained. This small second payload lets an
// in-app upgrade keep byte-identical runtimes in place instead of uninstalling them.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { findTool, projectRoot } = require('./toolchain.cjs');

const COMPONENTS = Object.freeze([
  'resources/app.asar', 'resources/web', 'resources/suno-browser.py',
  'resources/suno-browser-arrange.py', 'resources/yue-worker.py',
  'resources/yue-launch.ps1', 'resources/yue-audit-node.py', 'resources/sheetsage-cover-node.py', 'resources/update-config.json',
  '幕谱.exe',
]);
const COMPANY_BOOTSTRAP = 'mupu-company-profile.json';
const sha = data => createHash('sha256').update(data).digest('hex');
function executablePatch(before, after, alternatives = []) {
  let ranges = [];
  const bases = [];
  const targetSha256 = sha(after);
  function differences(source) {
    if (source.length !== after.length) return undefined;
    const changed = []; let bytes = 0;
    for (let i = 0; i < after.length; i++) {
      // Electron itself is unchanged; skip equal blocks using native comparison.
      if (i % 65536 === 0 && source.subarray(i, i + 65536).equals(after.subarray(i, i + 65536))) { i += 65535; continue; }
      if (source[i] === after[i]) continue;
      const start = i;
      let last = i;
      for (i++; i < after.length && i - last < 32; i++) if (source[i] !== after[i]) last = i;
      changed.push({ start, end: last + 1 }); bytes += last + 1 - start;
      if (bytes > 1048576 || changed.length > 4096) return undefined;
      i = last;
    }
    return changed;
  }
  function* sources() { yield before; yield* alternatives; }
  for (const source of sources()) {
    if (bases.length === 64) break;
    const delta = differences(source);
    if (!delta) continue; // A runtime/signing layout change requires a full install.
    const digest = sha(source);
    if (bases.includes(digest)) continue;
    const merged = [];
    for (const range of [...ranges, ...delta].sort((a, b) => a.start - b.start)) {
      const last = merged.at(-1);
      if (last && range.start <= last.end + 31) last.end = Math.max(last.end, range.end);
      else merged.push({ ...range });
    }
    if (merged.length > 4096 || merged.reduce((sum, r) => sum + r.end - r.start, 0) > 1048576) continue;
    ranges = merged; bases.push(digest);
  }
  return { path: '幕谱.exe', size: after.length, sha256: targetSha256, baseSha256: bases[0] || targetSha256,
    baseSha256s: bases.length ? bases : [targetSha256],
    patches: ranges.map(range => ({ offset: range.start, data: after.subarray(range.start, range.end).toString('base64') })) };
}
function* priorExecutables(version) {
  const release = path.join(projectRoot, 'release');
  const semver = require('semver');
  const versions = fs.readdirSync(release).map(name => /^Mupu-Setup-(\d+\.\d+\.\d+)-x64\.exe\.verification\.json$/.exec(name)?.[1])
    .filter(v => v && semver.lt(v, version)).sort(semver.rcompare);
  // Stream baselines instead of holding dozens of Electron executables in memory.
  for (const previous of versions.slice(0, 64)) {
    const installer = path.join(release, `Mupu-Setup-${previous}-x64.exe`);
    const checked = JSON.parse(fs.readFileSync(`${installer}.verification.json`, 'utf8'));
    // Legacy receipts do not describe a reusable executable baseline.
    if (checked.version === undefined || checked.sha256 === undefined) continue;
    if (checked.version !== previous || sha(fs.readFileSync(installer)) !== checked.sha256) throw new Error('Previous installer does not match its verification');
    const base = path.join(projectRoot, 'build', 'fast-update-base', `${previous}-${checked.sha256}`);
    const exe = path.join(base, '幕谱.exe');
    if (!fs.existsSync(exe)) {
      fs.mkdirSync(base, { recursive: true });
      const seven = findTool('electron-winstaller/vendor/7z-x64.exe');
      for (const [archive, entry] of [[installer, '$PLUGINSDIR/app-64.7z'], [path.join(base, '$PLUGINSDIR/app-64.7z'), '幕谱.exe']]) {
        const extracted = spawnSync(seven, ['x', archive, `-o${base}`, '-y', entry], { windowsHide: true, encoding: 'utf8', timeout: 60000 });
        if (extracted.error || extracted.status !== 0) throw new Error('Cannot extract verified executable baseline');
      }
      const temporaryArchive = path.join(base, '$PLUGINSDIR/app-64.7z');
      fs.unlinkSync(temporaryArchive);
    }
    yield fs.readFileSync(exe);
  }
}
const forbidden = /^(?:auth\.json|company-profile\.bin|mupu-company-profile\.json|yue2-lan-auth\.json|codex_auth\.age|\.env(?:\..*)?)$/i;
function filesUnder(root, allowCompanyBootstrap, relative = '') {
  return fs.readdirSync(path.join(root, relative), { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name, 'en')).flatMap(entry => {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    const bootstrap = allowCompanyBootstrap && name === COMPANY_BOOTSTRAP && entry.isFile();
    if (entry.isSymbolicLink() || (forbidden.test(entry.name) && !bootstrap)) throw new Error('Fast update source contains a link or credential file');
    return entry.isDirectory() ? filesUnder(root, allowCompanyBootstrap, name) : [name];
  });
}
function stagePayload(appRoot, payloadRoot, { allowCompanyBootstrap = false } = {}) {
  const names = filesUnder(appRoot, allowCompanyBootstrap);
  const components = names.includes(COMPANY_BOOTSTRAP) ? [...COMPONENTS, COMPANY_BOOTSTRAP] : [...COMPONENTS];
  const isComponent = name => components.some(component => name === component || (component === 'resources/web' && name.startsWith(`${component}/`)));
  const immutable = [], payloadFiles = [];
  for (const name of names) {
    // electron-builder writes this optional updater file after afterPack.
    if (name === 'resources/app-update.yml' || name === '幕谱.exe') continue;
    if (name === COMPANY_BOOTSTRAP && (fs.statSync(path.join(appRoot, name)).size < 1 || fs.statSync(path.join(appRoot, name)).size > 16384)) throw new Error('Invalid company bootstrap file');
    const data = fs.readFileSync(path.join(appRoot, name));
    if (name === COMPANY_BOOTSTRAP) {
      try { require('../desktop/yue-auth.cjs').validateCredentials(JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''))); }
      catch { throw new Error('Invalid company bootstrap file'); }
    }
    const record = { path: name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
    if (isComponent(name)) {
      payloadFiles.push(record);
      const target = path.join(payloadRoot, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    } else immutable.push(record);
  }
  for (const component of components.filter(c => c !== '幕谱.exe')) if (!payloadFiles.some(file => file.path === component || (component === 'resources/web' && file.path.startsWith(`${component}/`)))) throw new Error(`Missing fast update component: ${component}`);
  return { components, immutable, payloadFiles };
}
function prepareFastUpdate(appDirectory) {
  const appRoot = path.resolve(appDirectory);
  const releaseRoot = path.join(projectRoot, 'release');
  if (path.dirname(appRoot) !== releaseRoot || !path.basename(appRoot).startsWith('win-')) throw new Error('Fast update source must be the packaged app');
  const output = path.join(projectRoot, 'build', 'fast-update');
  // A fixed generated directory, never an installed application or user profile.
  if (path.dirname(output) !== path.join(projectRoot, 'build')) throw new Error('Invalid generated payload path');
  fs.rmSync(output, { recursive: true, force: true });
  fs.mkdirSync(path.join(output, 'payload'), { recursive: true });
  // pack.cjs validates and explicitly adds this file only for an authorized team package.
  const { components, immutable, payloadFiles } = stagePayload(appRoot, path.join(output, 'payload'), {
    allowCompanyBootstrap: false,
  });
  const version = require('../package.json').version;
  const finalExe = fs.readFileSync(path.join(appRoot, '幕谱.exe'));
  const baselines = priorExecutables(version);
  const executable = executablePatch(baselines.next().value || finalExe, finalExe, baselines);
  const manifest = { formatVersion: 1, version, components, immutable, payloadFiles, executable };
  fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify(manifest));
  const archive = path.join(projectRoot, 'build', 'fast-update.7z');
  if (fs.existsSync(archive)) fs.unlinkSync(archive);
  const zipped = spawnSync(findTool('electron-winstaller/vendor/7z-x64.exe'), ['a', '-t7z', '-mx=7', '-ms=off', archive, 'manifest.json', 'payload'], {
    cwd: output, encoding: 'utf8', windowsHide: true, timeout: 60000,
  });
  if (zipped.error || zipped.status !== 0) throw new Error('Fast update payload compression failed');
  return { version: manifest.version, immutableFiles: immutable.length, reusedBytes: immutable.reduce((sum,f) => sum + f.size, 0),
    changedFiles: payloadFiles.length, changedBytes: payloadFiles.reduce((sum,f) => sum + f.size, 0),
    executableBases: executable.baseSha256s.length,
    executablePatchBytes: executable.patches.reduce((sum,p) => sum + Buffer.from(p.data,'base64').length, 0), archiveBytes: fs.statSync(archive).size };
}
module.exports = { prepareFastUpdate, COMPONENTS, COMPANY_BOOTSTRAP, executablePatch, stagePayload };
