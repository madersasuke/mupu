'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');

const YUE_ORIGIN = 'http://127.0.0.1:8189';
const MAX_CONFIG_BYTES = 16 * 1024;
function configurationError(message = 'YuE2 认证配置无效。请保存用户配置文件，或设置 MUPU_YUE_AUTH_FILE。') {
  const error = new Error(message); error.code = 'YUE_AUTH_CONFIG'; return error;
}
function normalizeYueOrigin(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || /[\s\x00-\x1f\x7f]/.test(value)) throw configurationError();
  let url; try { url = new URL(value); } catch { throw configurationError(); }
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw configurationError();
  return url.origin;
}
function resolveYueOrigin(env = process.env) {
  return normalizeYueOrigin(env.MUPU_YUE_ORIGIN === undefined ? YUE_ORIGIN : env.MUPU_YUE_ORIGIN);
}
function validateCredentials(value, env = process.env) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw configurationError();
  const apiKey = value.api_key;
  if (typeof apiKey !== 'string' || apiKey.length < 32 || apiKey.length > 4096 || /[^\x21-\x7e]/.test(apiKey)) throw configurationError();
  const expected = resolveYueOrigin(env);
  const url = value.url === undefined ? expected : normalizeYueOrigin(value.url);
  // An explicit environment target must never silently reuse credentials bound to another file target.
  if (env.MUPU_YUE_ORIGIN !== undefined && url !== expected) throw configurationError();
  return { url, apiKey };
}
async function readCredentials(file, env) {
  let info; try { info = await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw configurationError(); }
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_CONFIG_BYTES || info.size === 0) throw configurationError();
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size !== info.size || opened.ino !== info.ino || opened.size > MAX_CONFIG_BYTES) throw configurationError();
    const raw = await handle.readFile({ encoding: 'utf8' });
    if (Buffer.byteLength(raw, 'utf8') > MAX_CONFIG_BYTES) throw configurationError();
    return validateCredentials(JSON.parse(raw.replace(/^\uFEFF/, '')), env);
  } catch { throw configurationError(); } finally { await handle?.close().catch(() => undefined); }
}
async function loadYueCredentials({ env = process.env, userDataDir, exeDir, authFiles } = {}) {
  if (env.MUPU_YUE_API_KEY !== undefined) return validateCredentials({ api_key: env.MUPU_YUE_API_KEY }, env);
  if (env.MUPU_YUE_AUTH_FILE !== undefined) {
    if (typeof env.MUPU_YUE_AUTH_FILE !== 'string' || !path.isAbsolute(env.MUPU_YUE_AUTH_FILE) || /^[\\/]{2}/.test(env.MUPU_YUE_AUTH_FILE)) throw configurationError();
    const credentials = await readCredentials(env.MUPU_YUE_AUTH_FILE, env);
    if (!credentials) throw configurationError('找不到 YuE2 认证配置。请检查 MUPU_YUE_AUTH_FILE 指定的本机文件。');
    return credentials;
  }
  const candidates = authFiles ?? [userDataDir && path.join(userDataDir, 'yue2-lan-auth.json'), exeDir && path.join(exeDir, 'yue2-lan-auth.json')];
  for (const file of candidates) {
    if (!file) continue;
    if (typeof file !== 'string' || !path.isAbsolute(file) || /^[\\/]{2}/.test(file)) throw configurationError();
    const credentials = await readCredentials(file, env); if (credentials) return credentials;
  }
  throw configurationError('尚未配置 YuE2 API 密钥。请在用户数据目录或程序旁保存 yue2-lan-auth.json，或设置 MUPU_YUE_AUTH_FILE。');
}
module.exports = { loadYueCredentials, validateCredentials, normalizeYueOrigin, resolveYueOrigin, YUE_ORIGIN };
