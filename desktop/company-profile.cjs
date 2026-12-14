'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { validateCredentials } = require('./yue-auth.cjs');
const imports = new Map();

async function readBoundedFile(filename, maximum) {
  let original;
  try { original = await fs.lstat(filename); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  if (!original.isFile() || original.isSymbolicLink() || original.size < 1 || original.size > maximum) throw new Error('配置文件无效。');
  let handle;
  try {
    handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const actual = await handle.stat();
    if (!actual.isFile() || actual.size !== original.size || actual.ino !== original.ino) throw new Error('配置文件已变化。');
    const value = await handle.readFile();
    if (value.length > maximum) throw new Error('配置文件过大。');
    return value;
  } finally { await handle?.close(); }
}

async function removeSeed(seedPath) {
  try { await fs.unlink(seedPath); }
  catch (error) {
    if (error.code !== 'ENOENT') throw new Error('无法移除公司初始配置，请检查幕谱安装目录的当前用户写入权限。');
  }
}

async function importCompanyProfile({ userDataDir, exeDir, safeStorage }) {
  const seedPath = path.join(exeDir, 'mupu-company-profile.json');
  const storedPath = path.join(userDataDir, 'company-profile.bin');
  const decode = buffer => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 用户凭据存储不可用。');
    const value = JSON.parse(safeStorage.decryptString(buffer));
    return validateCredentials(value);
  };
  let credentials;
  try {
    const stored = await readBoundedFile(storedPath, 65536);
    if (stored) credentials = decode(stored);
  } catch { throw new Error('公司连接配置无法解密，请使用原 Windows 用户启动幕谱。'); }
  if (credentials) {
    // Updates can include a new bootstrap file. Preserve the current user's
    // encrypted configuration and remove the redundant plaintext bootstrap.
    try {
      const stat = await fs.lstat(seedPath);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('公司初始配置无效。');
      await removeSeed(seedPath);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return credentials;
  }
  let seed;
  try {
    const raw = await readBoundedFile(seedPath, 16384);
    if (raw) seed = validateCredentials(JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')));
  } catch { throw new Error('公司初始配置无效。'); }
  if (seed) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 用户凭据存储不可用。');
    await fs.mkdir(userDataDir, { recursive: true });
    let value;
    try { value = safeStorage.encryptString(JSON.stringify({ url: seed.url, api_key: seed.apiKey })); }
    catch { throw new Error('无法安全保存公司连接配置，请稍后重新启动幕谱。'); }
    const temporary = `${storedPath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      await fs.writeFile(temporary, value, { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, storedPath);
    } catch { throw new Error('无法保存公司连接配置，请检查当前 Windows 用户的数据目录权限。'); }
    finally { await fs.unlink(temporary).catch(() => {}); }
    credentials = seed;
    await removeSeed(seedPath);
  }
  return credentials;
}

function prepareCompanyProfile(options) {
  if (!options || !path.isAbsolute(options.userDataDir || '') || !path.isAbsolute(options.exeDir || '') || !options.safeStorage) {
    return Promise.reject(new Error('公司连接配置目录无效。'));
  }
  const key = `${path.resolve(options.userDataDir)}\0${path.resolve(options.exeDir)}`;
  if (imports.has(key)) return imports.get(key);
  const pending = importCompanyProfile(options).finally(() => imports.delete(key));
  imports.set(key, pending);
  return pending;
}
module.exports = { prepareCompanyProfile };
