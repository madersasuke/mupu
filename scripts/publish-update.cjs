'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { validateUpdateInfo, isNewerVersion } = require('../desktop/update-manager.cjs');
const { verifySignature } = require('./verify-signature.cjs');

async function hashFile(filename) {
  const sha256 = crypto.createHash('sha256');
  const sha512 = crypto.createHash('sha512');
  for await (const chunk of fs.createReadStream(filename)) { sha256.update(chunk); sha512.update(chunk); }
  return { sha256: sha256.digest('hex'), sha512: sha512.digest('base64') };
}

function checkVersion(version) {
  // The update client currently distributes only the stable Windows x64 channel.
  isNewerVersion(version, '0.0.0');
  return version;
}

function readManifest(directory) {
  const filename = path.join(directory, 'latest.yml');
  if (!fs.existsSync(filename)) return undefined;
  if (fs.statSync(filename).size > 64 * 1024) throw new Error('更新清单过大。');
  // JSON is also valid YAML; our publisher uses this unambiguous YAML subset.
  return JSON.parse(fs.readFileSync(filename, 'utf8'));
}

function readBlockmap(filename, installerSize) {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > 16 * 1024 * 1024) {
    throw new Error('差异更新 blockmap 文件无效。');
  }
  const bytes = fs.readFileSync(filename);
  let map;
  try { map = JSON.parse(gunzipSync(bytes, { maxOutputLength: 32 * 1024 * 1024 }).toString('utf8')); }
  catch { throw new Error('差异更新 blockmap 无法读取。'); }
  let end = 0;
  if (map.version !== '2' || !Array.isArray(map.files) || !map.files.length) throw new Error('差异更新 blockmap 格式无效。');
  for (const file of map.files) {
    if (file.offset !== end || !Array.isArray(file.sizes) || !file.sizes.length
      || !Array.isArray(file.checksums) || file.sizes.length !== file.checksums.length
      || file.sizes.some(size => !Number.isSafeInteger(size) || size <= 0)
      || file.checksums.some(checksum => typeof checksum !== 'string' || !checksum)) {
      throw new Error('差异更新 blockmap 数据无效。');
    }
    end += file.sizes.reduce((sum, size) => sum + size, 0);
  }
  if (end !== installerSize) throw new Error('差异更新 blockmap 与安装包大小不匹配。');
  return { bytes, filename: path.basename(filename), size: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

async function verifyUpdateDirectory(directory, { signatureVerifier = verifySignature, signingPolicy } = {}) {
  const info = readManifest(directory);
  if (!info) throw new Error('发布目录缺少 latest.yml。');
  const manifest = validateUpdateInfo(info, 'https://updates.invalid/', '0.0.0', { requireNewer: false });
  const filename = path.join(directory, manifest.filename);
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== manifest.size) throw new Error('发布安装包大小不匹配或文件类型无效。');
  const digest = await hashFile(filename);
  if (digest.sha512 !== manifest.sha512) throw new Error('发布安装包 SHA512 不匹配。');
  const { bytes, ...blockmap } = readBlockmap(`${filename}.blockmap`, manifest.size);
  const sums = JSON.parse(fs.readFileSync(path.join(directory, 'SHA256SUMS.json'), 'utf8'));
  if (sums.files?.[blockmap.filename] !== blockmap.sha256) throw new Error('发布 blockmap SHA256 不匹配。');
  const signature = await signatureVerifier(filename, { policy: signingPolicy });
  if (signature?.verified !== true) throw new Error('发布安装包代码签名验证未通过。');
  if ((await hashFile(filename)).sha512 !== digest.sha512) throw new Error('签名验证期间发布安装包发生变化。');
  return { ...manifest, ...digest, signature, blockmap };
}

function atomicWrite(filename, value) {
  const temporary = `${filename}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try { fs.writeFileSync(temporary, value, { flag: 'wx' }); fs.renameSync(temporary, filename); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}

async function publishUpdate({ releaseDir, destination, version, signatureVerifier = verifySignature, signingPolicy }) {
  checkVersion(version);
  if (!releaseDir || !destination) throw new Error('必须指定构建目录和发布目录。');
  const filename = `Mupu-Setup-${version}-x64.exe`;
  const source = path.join(path.resolve(releaseDir), filename);
  const output = path.resolve(destination);
  const target = path.join(output, filename);
  if (path.resolve(source) === path.resolve(target)) throw new Error('发布目录必须与构建文件目录不同。');
  const sourceStat = fs.lstatSync(source);
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.size < 2) throw new Error('缺少完整的幕谱 Windows 安装包。');
  const fd = fs.openSync(source, 'r');
  const header = Buffer.alloc(2);
  try { fs.readSync(fd, header, 0, 2, 0); } finally { fs.closeSync(fd); }
  if (header.toString('ascii') !== 'MZ') throw new Error('源文件不是 Windows 可执行文件。');
  const sourceBlockmap = readBlockmap(`${source}.blockmap`, sourceStat.size);
  const { bytes: blockmapBytes, ...blockmap } = sourceBlockmap;
  const digest = await hashFile(source);
  // The CLI always uses the real Windows trust verifier. Tests can inject a
  // verifier without weakening or adding an unsigned switch to the release CLI.
  const signature = await signatureVerifier(source, { policy: signingPolicy });
  if (signature?.verified !== true) throw new Error('发布安装包代码签名验证未通过。');
  if ((await hashFile(source)).sha512 !== digest.sha512) throw new Error('签名验证期间源安装包发生变化。');
  const metadata = { version, files: [{ url: filename, sha512: digest.sha512, size: sourceStat.size }],
    path: filename, sha512: digest.sha512, releaseDate: new Date().toISOString() };
  validateUpdateInfo(metadata, 'https://updates.invalid/', '0.0.0', { requireNewer: false });
  fs.mkdirSync(output, { recursive: true });
  const previous = readManifest(output);
  if (previous && isNewerVersion(previous.version, version)) throw new Error('不能用较旧版本覆盖更新目录。');
  if (previous && previous.version === version) {
    const previousInfo = validateUpdateInfo(previous, 'https://updates.invalid/', '0.0.0', { requireNewer: false });
    if (previousInfo.sha512 !== digest.sha512) throw new Error('同版本安装包已发布且内容不同，请提升版本号再发布。');
  }
  const targetBlockmap = `${target}.blockmap`;
  if (fs.existsSync(targetBlockmap)) {
    const existing = fs.lstatSync(targetBlockmap);
    if (!existing.isFile() || existing.isSymbolicLink() || !fs.readFileSync(targetBlockmap).equals(blockmapBytes)) {
      throw new Error('同版本 blockmap 已发布且内容不同，请提升版本号再发布。');
    }
  }
  if (fs.existsSync(target)) {
    const existing = fs.lstatSync(target);
    if (!existing.isFile() || existing.isSymbolicLink() || (await hashFile(target)).sha512 !== digest.sha512) {
      throw new Error('同版本安装包已发布且内容不同，请提升版本号再发布。');
    }
  } else {
    const temporary = path.join(output, `.${filename}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      fs.copyFileSync(source, temporary, fs.constants.COPYFILE_EXCL);
      if ((await hashFile(temporary)).sha512 !== digest.sha512) throw new Error('复制到发布目录后的安装包校验失败。');
      fs.renameSync(temporary, target);
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }
  // The published bytes must equal the signature-verified source. Verify again
  // before replacing feed metadata, including when reusing an existing payload.
  if ((await hashFile(target)).sha512 !== digest.sha512) throw new Error('发布安装包在写入清单前发生变化。');
  if (!fs.existsSync(targetBlockmap)) atomicWrite(targetBlockmap, blockmapBytes);
  if (!fs.readFileSync(targetBlockmap).equals(blockmapBytes)) throw new Error('发布 blockmap 在写入清单前发生变化。');
  // Keep earlier installers and blockmaps: clients may update from any older version.
  atomicWrite(path.join(output, 'SHA256SUMS.json'), `${JSON.stringify({ version, files: { [filename]: digest.sha256,
    [blockmap.filename]: blockmap.sha256 } }, null, 2)}\n`);
  // Publish the manifest LAST: clients never observe metadata for an incomplete copy.
  atomicWrite(path.join(output, 'latest.yml'), `${JSON.stringify(metadata, null, 2)}\n`);
  return { ...validateUpdateInfo(metadata, 'https://updates.invalid/', '0.0.0', { requireNewer: false }), ...digest, signature, blockmap };
}

function parseArguments(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    if (name === '--verify') { options.verify = true; continue; }
    const key = { '--release-dir': 'releaseDir', '--destination': 'destination', '--version': 'version' }[name];
    if (!key || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`无法识别参数：${name}`);
    options[key] = argv[++i];
  }
  return options;
}

if (require.main === module) {
  (async () => {
    const options = parseArguments(process.argv.slice(2));
    if (!options.destination) throw new Error('请用 --destination 指定更新站点对应的目录（本地路径或公司共享目录）。');
    const result = options.verify ? await verifyUpdateDirectory(path.resolve(options.destination))
      : await publishUpdate({ releaseDir: options.releaseDir || path.resolve(__dirname, '..', 'release'),
        destination: options.destination, version: options.version || require('../package.json').version });
    console.log(JSON.stringify({ ...result, verified: true }, null, 2));
  })().catch((error) => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { publishUpdate, verifyUpdateDirectory, hashFile, readBlockmap };
