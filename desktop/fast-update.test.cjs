'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { spawn } = require('node:child_process');
const { prepareCompanyProfile } = require('./company-profile.cjs');
const { YUE_ORIGIN } = require('./yue-auth.cjs');
const { COMPANY_BOOTSTRAP } = require('../scripts/prepare-fast-update.cjs');

const script = path.resolve(__dirname, '../build/fast-update.ps1');
const qa = path.resolve(__dirname, '../qa-output');
const resourceComponents = ['resources/app.asar', 'resources/web', 'resources/suno-browser.py', 'resources/suno-browser-arrange.py',
  'resources/yue-worker.py', 'resources/yue-launch.ps1', 'resources/yue-audit-node.py', 'resources/sheetsage-cover-node.py', 'resources/update-config.json'];
const executable = '幕谱.exe';
const components = [...resourceComponents, executable];
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const psQuote = (value) => `'${value.replace(/'/g, "''")}'`;

test('builder, PowerShell updater and fixtures agree on every mutable component', () => {
  const { COMPONENTS } = require('../scripts/prepare-fast-update.cjs');
  const declared = /\$resourceComponents\s*=\s*@\(([\s\S]*?)\)/.exec(fs.readFileSync(script, 'utf8'));
  assert.ok(declared, 'PowerShell updater must declare its resource allowlist');
  const updaterResources = [...declared[1].matchAll(/'([^']+)'/g)].map(match => match[1]);
  assert.deepEqual([...updaterResources, executable], COMPONENTS, 'A manifest component mismatch silently forces a full install');
  assert.deepEqual(components, COMPONENTS, 'The fixture must exercise the actual release component list');
  assert.match(fs.readFileSync(script, 'utf8'), new RegExp(`\\$companyBootstrap = '${COMPANY_BOOTSTRAP.replaceAll('.', '\\.')}';?`));
});

test('in-app installer executes its own bundled updater and payload before the old uninstaller', () => {
  const installer = fs.readFileSync(path.resolve(__dirname, '../build/installer.nsh'), 'utf8');
  const customInit = installer.slice(installer.indexOf('!macro customInit'), installer.indexOf('!macroend'));
  assert.match(customInit, /File \/oname=fast-update\.ps1 "\$\{BUILD_RESOURCES_DIR\}\\fast-update\.ps1"/);
  assert.match(customInit, /File \/oname=fast-update\.7z "\$\{BUILD_RESOURCES_DIR\}\\fast-update\.7z"/);
  assert.match(customInit, /-File "\$PLUGINSDIR\\mupu-fast\\fast-update\.ps1"/);
  assert.match(customInit, /\$0 != "10"/);
});

function write(root, relative, data) {
  const target = path.join(root, relative); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, data);
}
function record(root, relative) { const data = fs.readFileSync(path.join(root, relative)); return { path: relative, size: data.length, sha256: sha(data) }; }
function fixture(t) {
  fs.mkdirSync(qa, { recursive: true });
  const base = fs.mkdtempSync(path.join(qa, 'fu-'));
  assert.ok(base.startsWith(qa + path.sep));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const install = path.join(base, 'install'), pkg = path.join(base, 'package'), payload = path.join(pkg, 'payload');
  const files = resourceComponents.map((item) => item === 'resources/web' ? item + '/index.html' : item);
  for (const relative of files) { write(install, relative, 'old:' + relative); write(payload, relative, 'new:' + relative); }
  write(install, 'resources/web/obsolete.js', 'old asset');
  write(install, 'resources/runtime/python.exe', 'immutable runtime');
  write(install, 'resources/codex/codex.exe', 'immutable codex');
  const oldExe = Buffer.from('old executable bytes'), newExe = Buffer.from('new executable bytes');
  write(install, executable, oldExe);
  const immutable = ['resources/runtime/python.exe', 'resources/codex/codex.exe'];
  const manifest = { formatVersion: 1, version: '1.8.2', components: [...components], immutable: immutable.map((x) => record(install, x)), payloadFiles: files.map((x) => record(payload, x)), executable: { path: executable, size: oldExe.length, baseSha256: sha(oldExe), sha256: sha(newExe), patches: [{ offset: 0, data: newExe.toString('base64') }] } };
  const save = () => write(pkg, 'manifest.json', JSON.stringify(manifest)); save();
  const originals = new Map([...files, 'resources/web/obsolete.js', ...immutable, executable].map((x) => [x, fs.readFileSync(path.join(install, x))]));
  const unchanged = () => { for (const [relative, data] of originals) assert.deepEqual(fs.readFileSync(path.join(install, relative)), data, relative); };
  return { base, install, pkg, payload, files, immutable, manifest, save, unchanged };
}
function run(f, command) {
  const args = command ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command] : ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-InstallDir', f.install, '-PackageDir', f.pkg];
  const result = spawnSync('powershell.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.match(result.stdout, /MUPU_FAST_UPDATE_RESULT=(0|10|20)/, result.stderr + result.stdout);
  assert.equal(result.stderr.trim(), '', result.stderr);
  return result;
}

test('native fast update accepts a skipped verified executable base and replaces only app components', { skip: process.platform !== 'win32' }, (t) => {
  const f = fixture(t), alternate = Buffer.from('alt executable bytes');
  assert.equal(alternate.length, f.manifest.executable.size);
  write(f.install, executable, alternate);
  f.manifest.executable.baseSha256s = [f.manifest.executable.baseSha256, sha(alternate)]; f.save();
  const before = fs.statSync(path.join(f.install, f.immutable[0]), { bigint: true });
  const result = run(f);
  assert.equal(result.status, 0, 'A known older executable must not force full installation');
  assert.equal(sha(fs.readFileSync(path.join(f.install, executable))), f.manifest.executable.sha256);
  const after = fs.statSync(path.join(f.install, f.immutable[0]), { bigint: true });
  assert.equal(after.ino, before.ino); assert.equal(after.mtimeNs, before.mtimeNs);
});

for (const scenario of ['unlisted base', 'invalid base digest', 'duplicate base', 'missing primary base', 'too many bases']) {
  test('native multi-release update safely rejects ' + scenario, { skip: process.platform !== 'win32' }, (t) => {
    const f = fixture(t);
    f.manifest.executable.baseSha256s = [f.manifest.executable.baseSha256];
    if (scenario === 'unlisted base') write(f.install, executable, Buffer.from('alt executable bytes'));
    if (scenario === 'invalid base digest') f.manifest.executable.baseSha256s.push('invalid');
    if (scenario === 'duplicate base') f.manifest.executable.baseSha256s.push(f.manifest.executable.baseSha256);
    if (scenario === 'missing primary base') f.manifest.executable.baseSha256s = ['a'.repeat(64)];
    if (scenario === 'too many bases') f.manifest.executable.baseSha256s.push(...Array.from({ length: 64 }, (_, i) => sha(String(i))));
    f.save();
    const before = fingerprint(f.install);
    assert.equal(run(f).status, 10);
    fs.unlinkSync(path.join(f.install, '.mupu-update-result.json'));
    assert.equal(fingerprint(f.install), before);
  });
}
function fingerprint(target) {
  const rows = [];
  function visit(current) {
    const relative = path.relative(target, current).replaceAll('\\', '/');
    const suffix = relative ? '/' + relative : '';
    if (fs.statSync(current).isDirectory()) { rows.push('D:' + suffix); for (const child of fs.readdirSync(current)) visit(path.join(current, child)); }
    else { const data = fs.readFileSync(current); rows.push('F:' + suffix + ':' + data.length + ':' + sha(data)); }
  }
  if (!fs.existsSync(target)) return 'absent';
  visit(target); return sha(rows.sort().join('\n'));
}
function interrupted(f, recoveringComponents = components) {
  const id = 'a'.repeat(32);
  const journal = { formatVersion: 1, id, version: '1.8.2', state: 'prepared', components: recoveringComponents.map((relative) => ({ path: relative, original: fingerprint(path.join(f.install, relative)) })) };
  const saved = path.join(f.install, '.mupu-update-backup-' + id, 'resources/app.asar');
  fs.mkdirSync(path.dirname(saved), { recursive: true });
  fs.renameSync(path.join(f.install, 'resources/app.asar'), saved);
  write(f.install, '.mupu-update-journal.json', JSON.stringify(journal));
  return saved;
}

function addBootstrap(f) {
  const apiKey = 'synthetic-fast-update-seed-'.repeat(3);
  write(f.payload, COMPANY_BOOTSTRAP, JSON.stringify({ url: YUE_ORIGIN, api_key: apiKey }));
  f.manifest.components.push(COMPANY_BOOTSTRAP);
  f.manifest.payloadFiles.push(record(f.payload, COMPANY_BOOTSTRAP)); f.save();
  return apiKey;
}

test('extracted 1.8.20 updater safely declines the optional seed; the new installer updater applies it', {
  skip: process.platform !== 'win32' || !process.env.MUPU_LEGACY_FAST_UPDATE_SCRIPT,
}, (t) => {
  const f = fixture(t); addBootstrap(f);
  const legacyScript = path.resolve(process.env.MUPU_LEGACY_FAST_UPDATE_SCRIPT);
  assert.match(fs.readFileSync(legacyScript, 'utf8'), /@\(\$manifest\.components\)\.Count -ne \$allowed\.Count/);
  const command = `& ${psQuote(legacyScript)} -InstallDir ${psQuote(f.install)} -PackageDir ${psQuote(f.pkg)}; exit $LASTEXITCODE`;
  assert.equal(run(f, command).status, 10); f.unchanged();
  assert.equal(fs.existsSync(path.join(f.install, COMPANY_BOOTSTRAP)), false);
  assert.equal(run(f).status, 0);
  assert.equal(fs.existsSync(path.join(f.install, COMPANY_BOOTSTRAP)), true);
});

// An encrypted-storage test adapter; this does not claim to exercise Windows DPAPI.
function testSafeStorage() {
  const key = crypto.randomBytes(32);
  return { isEncryptionAvailable: () => true,
    encryptString(value) { const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]); },
    decryptString(value) { const cipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0, 12)); cipher.setAuthTag(value.subarray(-16));
      return Buffer.concat([cipher.update(value.subarray(12, -16)), cipher.final()]).toString('utf8'); },
  };
}

for (const existing of [false, true]) {
  test(`team fast update ${existing ? 'preserves existing encrypted settings' : 'bootstraps an unconfigured installation'} and leaves projects unchanged`, { skip: process.platform !== 'win32' }, async (t) => {
    const f = fixture(t), apiKey = addBootstrap(f), userDataDir = path.join(f.base, 'user-data'), safeStorage = testSafeStorage();
    write(userDataDir, 'projects/keep.json', 'unchanged project with audio revisions');
    const options = { userDataDir, exeDir: f.install, safeStorage };
    const storedPath = path.join(userDataDir, 'company-profile.bin');
    const existingKey = 'synthetic-existing-company-key-'.repeat(3);
    let before;
    if (existing) {
      write(f.install, COMPANY_BOOTSTRAP, JSON.stringify({ url: YUE_ORIGIN, api_key: existingKey }));
      await prepareCompanyProfile(options); before = fs.readFileSync(storedPath);
    }
    const result = run(f);
    assert.equal(result.status, 0);
    assert.equal(result.stdout.includes(apiKey), false);
    assert.equal(fs.existsSync(path.join(f.install, COMPANY_BOOTSTRAP)), true);
    const imported = await prepareCompanyProfile(options);
    assert.deepEqual(imported, { url: YUE_ORIGIN, apiKey: existing ? existingKey : apiKey });
    const encrypted = fs.readFileSync(storedPath);
    assert.equal(encrypted.includes(Buffer.from(apiKey)), false);
    assert.equal(encrypted.includes(Buffer.from(existingKey)), false);
    assert.equal(JSON.parse(safeStorage.decryptString(encrypted)).api_key, imported.apiKey);
    if (existing) assert.deepEqual(encrypted, before);
    assert.equal(fs.existsSync(path.join(f.install, COMPANY_BOOTSTRAP)), false);
    assert.equal(fs.readFileSync(path.join(userDataDir, 'projects/keep.json'), 'utf8'), 'unchanged project with audio revisions');
    assert.equal(fs.readFileSync(path.join(f.install, '.mupu-update-result.json'), 'utf8').includes(apiKey), false);
    assert.equal(fs.readdirSync(f.install).some(name => name.startsWith('.mupu-update-stage-') || name.startsWith('.mupu-update-backup-')), false);
  });
}

for (const scenario of ['undeclared seed', 'tampered seed', 'oversized seed', 'missing seed', 'nested seed', 'other credential', 'credential immutable', 'unknown optional component']) {
  test('fast update safely rejects ' + scenario, { skip: process.platform !== 'win32' }, (t) => {
    const f = fixture(t);
    addBootstrap(f);
    if (scenario === 'undeclared seed') f.manifest.components.pop();
    if (scenario === 'tampered seed') write(f.payload, COMPANY_BOOTSTRAP, 'modified');
    if (scenario === 'oversized seed') {
      write(f.payload, COMPANY_BOOTSTRAP, 'x'.repeat(16385));
      f.manifest.payloadFiles[f.manifest.payloadFiles.length - 1] = record(f.payload, COMPANY_BOOTSTRAP);
    }
    if (scenario === 'missing seed') { fs.unlinkSync(path.join(f.payload, COMPANY_BOOTSTRAP)); f.manifest.payloadFiles.pop(); }
    if (scenario === 'nested seed' || scenario === 'other credential') {
      const name = scenario === 'nested seed' ? `resources/web/${COMPANY_BOOTSTRAP}` : 'resources/web/auth.json';
      write(f.payload, name, 'synthetic credential'); f.manifest.payloadFiles.push(record(f.payload, name));
    }
    if (scenario === 'credential immutable') { write(f.install, 'auth.json', 'synthetic credential'); f.manifest.immutable.push(record(f.install, 'auth.json')); }
    if (scenario === 'unknown optional component') f.manifest.components.push('company-profile.bin');
    f.save();
    assert.equal(run(f).status, 10); f.unchanged();
    assert.equal(fs.existsSync(path.join(f.install, COMPANY_BOOTSTRAP)), false);
  });
}

test('ordinary next update recovers an interrupted bootstrap transaction and removes its introduced seed', { skip: process.platform !== 'win32' }, (t) => {
  const f = fixture(t);
  interrupted(f, [...components, COMPANY_BOOTSTRAP]);
  write(f.install, COMPANY_BOOTSTRAP, 'synthetic interrupted plaintext seed');
  write(f.payload, f.files[0], 'tampered');
  assert.equal(run(f).status, 10); f.unchanged();
  assert.equal(fs.existsSync(path.join(f.install, COMPANY_BOOTSTRAP)), false);
  assert.equal(fs.existsSync(path.join(f.install, '.mupu-update-journal.json')), false);
});

test('fast update uses verified component files and leaves dependencies untouched', { skip: process.platform !== 'win32' }, (t) => {
  const f = fixture(t);
  const times = f.immutable.map((x) => fs.statSync(path.join(f.install, x)).mtimeMs);
  assert.equal(run(f).status, 0, fs.existsSync(path.join(f.install, '.mupu-update-result.json')) ? fs.readFileSync(path.join(f.install, '.mupu-update-result.json'), 'utf8') : 'no report');
  for (const relative of f.files) assert.equal(fs.readFileSync(path.join(f.install, relative), 'utf8'), 'new:' + relative);
  assert.equal(fs.existsSync(path.join(f.install, 'resources/web/obsolete.js')), false);
  assert.deepEqual(f.immutable.map((x) => fs.statSync(path.join(f.install, x)).mtimeMs), times);
  const report = JSON.parse(fs.readFileSync(path.join(f.install, '.mupu-update-result.json'), 'utf8'));
  assert.equal(report.result, 0); assert.equal(report.immutableFiles, 2);
  assert.equal(fs.readFileSync(path.join(f.install, executable), 'utf8'), 'new executable bytes');
  assert.equal(fs.existsSync(path.join(f.install, '.mupu-update-journal.json')), false);
  assert.equal(JSON.stringify(report).includes(f.base), false);
});

test('fast update waits for an owned application worker to exit instead of falling back to full installation', { skip: process.platform !== 'win32' }, async (t) => {
  const f = fixture(t), worker = path.join(f.install, 'closing-worker.exe');
  fs.copyFileSync(path.join(process.env.SystemRoot, 'System32/ping.exe'), worker);
  const child = spawn(worker, ['-n', '5', '127.0.0.1'], { windowsHide: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  try {
    const result = run(f);
    assert.equal(result.status, 0, 'A worker that is already exiting must not force a complete reinstall');
    const report = JSON.parse(fs.readFileSync(path.join(f.install, '.mupu-update-result.json')));
    assert.ok(report.phases.some(p => p.phase === 'waiting-for-exit'));
  } finally {
    if (child.exitCode === null) await new Promise(resolve => { child.once('exit', resolve); });
  }
});

test('fast update adds the Cover node missing from an older installation', { skip: process.platform !== 'win32' }, (t) => {
  const f = fixture(t);
  const added = 'resources/sheetsage-cover-node.py';
  fs.unlinkSync(path.join(f.install, added));
  assert.equal(run(f).status, 0);
  assert.equal(fs.readFileSync(path.join(f.install, added), 'utf8'), 'new:' + added);
  assert.equal(fs.existsSync(path.join(f.install, '.mupu-update-journal.json')), false);
});

for (const scenario of ['changed dependency', 'missing dependency', 'tampered payload', 'unlisted payload', 'path traversal', 'duplicate immutable', 'exe patch overflow', 'bad exe base', 'bad exe target hash']) {
  test('fast update safely rejects ' + scenario, { skip: process.platform !== 'win32' }, (t) => {
    const f = fixture(t);
    if (scenario === 'changed dependency') write(f.install, f.immutable[0], 'changed');
    if (scenario === 'missing dependency') fs.unlinkSync(path.join(f.install, f.immutable[0]));
    if (scenario === 'tampered payload') write(f.payload, f.files[0], 'tampered');
    if (scenario === 'unlisted payload') write(f.payload, 'resources/web/extra.js', 'extra');
    if (scenario === 'path traversal') { f.manifest.payloadFiles[0].path = '../escape'; f.save(); }
    if (scenario === 'duplicate immutable') { f.manifest.immutable.push(f.manifest.immutable[0]); f.save(); }
    if (scenario === 'exe patch overflow') { f.manifest.executable.patches[0].offset = f.manifest.executable.size; f.save(); }
    if (scenario === 'bad exe base') { f.manifest.executable.baseSha256 = '0'.repeat(64); f.save(); }
    if (scenario === 'bad exe target hash') { f.manifest.executable.sha256 = '0'.repeat(64); f.save(); }
    assert.equal(run(f).status, 10);
    for (const relative of f.files) assert.equal(fs.readFileSync(path.join(f.install, relative), 'utf8'), 'old:' + relative);
    assert.equal(fs.existsSync(path.join(f.install, '.mupu-update-journal.json')), false);
  });
}

test('fast update rejects junction ancestors without touching their contents', { skip: process.platform !== 'win32' }, (t) => {
  const f = fixture(t);
  const linked = path.join(f.base, 'linked');
  fs.symlinkSync(f.install, linked, 'junction');
  assert.equal(run({ ...f, install: linked }).status, 10);
  f.unchanged();
});

test('fast update rejects reparse points inside payload', { skip: process.platform !== 'win32' }, (t) => {
  const f = fixture(t);
  fs.symlinkSync(f.install, path.join(f.payload, 'resources/web/linked'), 'junction');
  assert.equal(run(f).status, 10);
  f.unchanged();
});

test('replacement failure restores the earlier component and original directory', { skip: process.platform !== 'win32' }, (t) => {
  const f = fixture(t);
  // Hold the final component with read-only sharing. Hashing is permitted, renaming is not.
  const locked = path.join(f.install, 'resources/update-config.json');
  const command = `$ErrorActionPreference='Stop'; $held=[IO.File]::Open(${psQuote(locked)},[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read); try { & ${psQuote(script)} -InstallDir ${psQuote(f.install)} -PackageDir ${psQuote(f.pkg)}; $result=$LASTEXITCODE } finally { $held.Dispose() }; exit $result`;
  assert.equal(run(f, command).status, 10);
  f.unchanged();
  const report = JSON.parse(fs.readFileSync(path.join(f.install, '.mupu-update-result.json'), 'utf8'));
  assert.equal(report.phase, 'rolled-back');
  assert.equal(fs.existsSync(path.join(f.install, '.mupu-update-journal.json')), false);
});

test('interrupted upgrade restores the old application before rejecting a bad new payload', { skip: process.platform !== 'win32' }, (t) => {
  const f = fixture(t);
  interrupted(f);
  write(f.payload, f.files[0], 'tampered');
  assert.equal(run(f).status, 10);
  f.unchanged();
  assert.equal(fs.existsSync(path.join(f.install, '.mupu-update-journal.json')), false);
});

test('unrecoverable journal stops full installation and retains backup evidence', { skip: process.platform !== 'win32' }, (t) => {
  const f = fixture(t);
  const saved = interrupted(f);
  fs.writeFileSync(saved, 'damaged backup');
  assert.equal(run(f).status, 20);
  assert.equal(fs.readFileSync(saved, 'utf8'), 'damaged backup');
  assert.equal(fs.existsSync(path.join(f.install, '.mupu-update-journal.json')), true);
});
