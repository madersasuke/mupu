'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { createLocalServer } = require('./local-server.cjs');

function validPort(port) { return Number.isInteger(port) && port > 0 && port <= 65535; }
function configError() { return Object.assign(new Error('幕谱本地地址配置无效，请联系维护者恢复配置；原工程数据已保留。'), { code: 'MUPU_ORIGIN_CONFIG' }); }

async function readSavedPort(filename) {
  let stat;
  try { stat = await fs.lstat(filename); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw configError(); }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > 4096) throw configError();
  let handle;
  try {
    handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const current = await handle.stat();
    if (!current.isFile() || current.size !== stat.size || current.ino !== stat.ino) throw configError();
    const raw = await handle.readFile('utf8');
    if (Buffer.byteLength(raw) > 4096) throw configError();
    const value = JSON.parse(raw);
    if (!value || value.version !== 1 || !validPort(value.port)) throw configError();
    return value.port;
  } catch { throw configError(); }
  finally { await handle?.close(); }
}

async function discoverPreviousPort(userDataDir) {
  const directory = path.join(userDataDir, 'IndexedDB');
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw configError(); }
  const candidates = [];
  for (const entry of entries) {
    const match = /^http_127\.0\.0\.1_([1-9]\d{0,4})\.indexeddb\.leveldb$/.exec(entry.name);
    if (!match || !entry.isDirectory() || entry.isSymbolicLink() || !validPort(Number(match[1]))) continue;
    const storage = path.join(directory, entry.name);
    const stat = await fs.lstat(storage);
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
    let modified = stat.mtimeMs;
    // LevelDB's log can change without the parent directory timestamp changing.
    for (const child of await fs.readdir(storage, { withFileTypes: true })) {
      if (!child.isFile() || child.isSymbolicLink()) continue;
      const childStat = await fs.lstat(path.join(storage, child.name));
      if (childStat.isFile() && !childStat.isSymbolicLink()) modified = Math.max(modified, childStat.mtimeMs);
    }
    candidates.push({ port: Number(match[1]), modified });
  }
  candidates.sort((a, b) => b.modified - a.modified || a.port - b.port);
  return candidates[0]?.port;
}

async function savePort(filename, port) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify({ version: 1, port }, null, 2)}\n`, { flag: 'wx' });
    await fs.rename(temporary, filename);
  } finally { await fs.unlink(temporary).catch(() => {}); }
}

async function createPersistentLocalServer({ staticRoot, handleApi, userDataDir } = {}) {
  if (!path.isAbsolute(userDataDir || '')) throw configError();
  const configPath = path.join(userDataDir, 'local-origin.json');
  const saved = await readSavedPort(configPath);
  const port = saved ?? await discoverPreviousPort(userDataDir);
  let result;
  try { result = await createLocalServer(staticRoot, handleApi, { port: port ?? 0 }); }
  catch (error) {
    if (port && error.code === 'EADDRINUSE') {
      throw Object.assign(new Error(`幕谱本地端口 ${port} 已被其他程序占用，请关闭占用程序后重试。原工程地址和数据已保留。`), { code: 'MUPU_ORIGIN_IN_USE' });
    }
    throw error;
  }
  if (saved === undefined) {
    try { await savePort(configPath, result.server.address().port); }
    catch {
      await new Promise(resolve => result.server.close(resolve));
      throw Object.assign(new Error('无法保存幕谱本地地址，请检查当前用户应用数据目录的写入权限。'), { code: 'MUPU_ORIGIN_CONFIG' });
    }
  }
  return result;
}

module.exports = { createPersistentLocalServer };
