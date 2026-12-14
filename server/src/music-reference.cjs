'use strict';

const dns = require('node:dns').promises;
const https = require('node:https');
const net = require('node:net');

const AUDIO_LIMIT = 25 * 1024 * 1024;
const HTML_LIMIT = 1024 * 1024;
const BODY_LIMIT = 8192;
const TIMEOUT_MS = 20000;
const FALLBACK = '未能读取公开音频，请下载参考音频后上传文件。';
const AUDIO_TYPES = new Map([
  ['audio/mpeg', 'audio/mpeg'], ['audio/mp3', 'audio/mpeg'],
  ['audio/wav', 'audio/wav'], ['audio/x-wav', 'audio/wav'], ['audio/wave', 'audio/wav'],
  ['audio/flac', 'audio/flac'], ['audio/x-flac', 'audio/flac'],
  ['audio/ogg', 'audio/ogg'], ['application/ogg', 'audio/ogg'],
  ['audio/mp4', 'audio/mp4'], ['audio/x-m4a', 'audio/mp4'], ['audio/webm', 'audio/webm'],
]);

class ReferenceError extends Error {
  constructor(code, status = 422, message = FALLBACK) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
const failure = (code, status, message) => new ReferenceError(code, status, message);
function abortError() { return failure('REFERENCE_TIMEOUT', 504, '读取参考音频超时或已取消，请上传音频文件。'); }
function throwIfAborted(signal) { if (signal?.aborted) throw abortError(); }

function ipv4Bytes(address) {
  if (net.isIP(address) !== 4) return null;
  return address.split('.').map(Number);
}
function isPublicV4(address) {
  const b = ipv4Bytes(address);
  if (!b) return false;
  const [a, c, d] = b;
  return !(a === 0 || a === 10 || a === 127 || a >= 224
    || a === 100 && c >= 64 && c <= 127
    || a === 169 && c === 254
    || a === 172 && c >= 16 && c <= 31
    || a === 192 && (c === 168 || c === 0 && (d === 0 || d === 2) || c === 88 && d === 99)
    || a === 198 && (c === 18 || c === 19 || c === 51 && d === 100)
    || a === 203 && c === 0 && d === 113);
}
function ipv6Words(address) {
  if (net.isIP(address) !== 6 || address.includes('%') || address.includes('.')) return null;
  const halves = address.toLowerCase().split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
  const words = halves.length > 1 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return words.length === 8 ? words.map(s => parseInt(s, 16)) : null;
}
function isPublicAddress(address) {
  if (net.isIP(address) === 4) return isPublicV4(address);
  const w = ipv6Words(address);
  // Only global unicast; reject mapped IPv4, transition services and documentation ranges.
  return !!w && w[0] >= 0x2000 && w[0] <= 0x3fff
    && !(w[0] === 0x2001 && (w[1] <= 0x01ff || w[1] === 0x0db8))
    && w[0] !== 0x2002 && w[0] !== 0x3ffe && !(w[0] === 0x3fff && w[1] < 0x1000);
}

async function withAbort(promise, signal) {
  throwIfAborted(signal);
  if (!signal) return promise;
  let abort;
  const stopped = new Promise((resolve, reject) => { abort = () => reject(abortError()); signal.addEventListener('abort', abort, { once: true }); });
  try { return await Promise.race([promise, stopped]); }
  finally { signal.removeEventListener('abort', abort); }
}

async function validatePublicUrl(value, { lookup = dns.lookup, signal } = {}) {
  throwIfAborted(signal);
  if (typeof value !== 'string' || !value || value.length > 2000) throw failure('INVALID_REFERENCE_URL', 400, '请输入公开的 HTTPS 音频或分享链接。');
  let url;
  try { url = new URL(value); } catch { throw failure('INVALID_REFERENCE_URL', 400, '请输入公开的 HTTPS 音频或分享链接。'); }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (url.protocol !== 'https:' || url.port && url.port !== '443' || url.username || url.password
    || !hostname || hostname.length > 253 || hostname.endsWith('.') || url.hash
    || /[\s\\\u0000-\u001f\u007f]/.test(value)
    || !net.isIP(hostname) && (!hostname.includes('.') || !/^[a-z0-9.-]+$/.test(hostname)
      || /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|invalid|test|example|onion|arpa)$/.test(hostname))) {
    throw failure('INVALID_REFERENCE_URL', 400, '仅支持公开的 HTTPS 音频或分享链接。');
  }
  let records;
  if (net.isIP(hostname)) records = [{ address: hostname, family: net.isIP(hostname) }];
  else {
    try { records = await withAbort(lookup(hostname, { all: true, verbatim: true }), signal); }
    catch (error) { if (signal?.aborted) throw abortError(); throw failure('REFERENCE_UNAVAILABLE'); }
  }
  if (!Array.isArray(records) || !records.length || records.length > 64
    || records.some(record => !isPublicAddress(record.address) || net.isIP(record.address) !== record.family)) {
    throw failure('REFERENCE_ADDRESS_BLOCKED', 400, '参考链接必须指向公网，不能访问本机或内网地址。');
  }
  return { url, hostname, addresses: records.map(({ address, family }) => ({ address, family })) };
}

function responseType(headers) { return String(headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase(); }
function isHtml(type) { return type === 'text/html' || type === 'application/xhtml+xml'; }
function limitForHeaders(headers) {
  const type = responseType(headers);
  if (headers['content-encoding'] && String(headers['content-encoding']).toLowerCase() !== 'identity') throw failure('UNSUPPORTED_REFERENCE');
  if (!isHtml(type) && !AUDIO_TYPES.has(type) && type !== 'application/octet-stream' && type !== 'binary/octet-stream') throw failure('UNSUPPORTED_REFERENCE');
  const limit = isHtml(type) ? HTML_LIMIT : AUDIO_LIMIT;
  const length = headers['content-length'];
  if (length !== undefined && (!/^\d+$/.test(String(length)) || Number(length) > limit)) throw failure('REFERENCE_TOO_LARGE', 413, '参考音频最大 25 MiB；分享页面最大 1 MiB，请上传较短的音频文件。');
  return limit;
}

/** DNS has already been checked. Pin the socket lookup so a second DNS lookup cannot rebind it. */
function requestPinned(target, { signal } = {}) {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal);
    const pinned = target.addresses[0];
    const request = https.request({
      protocol: 'https:', hostname: target.hostname, port: 443,
      path: `${target.url.pathname}${target.url.search}`, method: 'GET', agent: false,
      ...(net.isIP(target.hostname) ? {} : { servername: target.hostname }),
      lookup: (hostname, options, callback) => {
        if (typeof options === 'function') { callback = options; options = {}; }
        if (hostname !== target.hostname) return callback(new Error('hostname mismatch'));
        if (options?.all) callback(null, [pinned]);
        else callback(null, pinned.address, pinned.family);
      },
      headers: { Accept: 'audio/*, text/html;q=0.8, application/octet-stream;q=0.5', 'Accept-Encoding': 'identity', 'User-Agent': 'Mupu-Music-Reference/1.0' },
      signal,
    }, response => {
      const status = response.statusCode || 0;
      const headers = response.headers;
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.destroy(); resolve({ status, headers, body: Buffer.alloc(0) }); return;
      }
      if (status !== 200) { response.destroy(); reject(failure('REFERENCE_UNAVAILABLE')); return; }
      let limit;
      try { limit = limitForHeaders(headers); }
      catch (error) { response.destroy(); reject(error); return; }
      let size = 0;
      const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > limit) { response.destroy(); reject(failure('REFERENCE_TOO_LARGE', 413, '参考音频最大 25 MiB，请上传较短的音频文件。')); }
        else chunks.push(chunk);
      });
      response.once('end', () => resolve({ status, headers, body: Buffer.concat(chunks, size) }));
      response.once('error', () => reject(signal?.aborted ? abortError() : failure('REFERENCE_UNAVAILABLE')));
    });
    request.once('error', () => reject(signal?.aborted ? abortError() : failure('REFERENCE_UNAVAILABLE')));
    request.end();
  });
}

async function readResource(url, options) {
  let current = url;
  for (let redirect = 0; redirect <= 3; redirect++) {
    const target = await validatePublicUrl(current, options);
    throwIfAborted(options.signal);
    const result = await withAbort(options.request(target, { signal: options.signal }), options.signal);
    if ([301, 302, 303, 307, 308].includes(result.status)) {
      if (redirect === 3 || typeof result.headers.location !== 'string' || result.headers.location.length > 2000) throw failure('REFERENCE_UNAVAILABLE');
      try { current = new URL(result.headers.location, target.url).href; } catch { throw failure('REFERENCE_UNAVAILABLE'); }
      continue;
    }
    if (result.status !== 200) throw failure('REFERENCE_UNAVAILABLE');
    const limit = limitForHeaders(result.headers);
    if (!Buffer.isBuffer(result.body) || result.body.length > limit) throw failure('REFERENCE_TOO_LARGE', 413, '参考文件过大，请上传较短的音频文件。');
    return { ...result, url: target.url };
  }
  throw failure('REFERENCE_UNAVAILABLE');
}

function decodeHtml(value) {
  return value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[\da-f]+);/gi, entity => {
    const named = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>' };
    const lower = entity.toLowerCase();
    if (named[lower]) return named[lower];
    const n = lower.startsWith('&#x') ? parseInt(lower.slice(3, -1), 16) : parseInt(lower.slice(2, -1), 10);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
  });
}
function attrs(tag) {
  const result = {};
  const pattern = /([a-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let match;
  while ((match = pattern.exec(tag))) result[match[1].toLowerCase()] = decodeHtml(match[2] ?? match[3] ?? match[4] ?? '');
  return result;
}
function parseHtmlAudio(html, baseUrl) {
  const candidates = [];
  let title = '';
  const add = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 2000) return;
    try {
      const url = new URL(value.trim(), baseUrl);
      // Full DNS and address validation happens independently before every download.
      if (url.protocol === 'https:' && !candidates.includes(url.href) && candidates.length < 3) candidates.push(url.href);
    } catch { /* Unusable metadata is not a usable reference. */ }
  };
  for (const tag of html.match(/<meta\b[^>]{0,8192}>/gi) || []) {
    const a = attrs(tag);
    const key = (a.property || a.name || '').toLowerCase();
    if (['og:audio', 'og:audio:url', 'og:audio:secure_url', 'twitter:player:stream'].includes(key)) add(a.content);
    if (key === 'og:title' && !title) title = a.content || '';
  }
  const scripts = /<script\b([^>]{0,8192})>([\s\S]*?)<\/script\s*>/gi;
  let script;
  let visited = 0;
  const inspect = (node, depth = 0) => {
    if (++visited > 10000 || depth > 20 || !node || typeof node !== 'object') return;
    if (!Array.isArray(node)) {
      const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
      if (types.some(type => typeof type === 'string' && /(?:^|[\/#])AudioObject$/.test(type))) {
        add(node.contentUrl);
        if (!title && typeof node.name === 'string') title = node.name;
      }
    }
    for (const child of Object.values(node)) if (child && typeof child === 'object') inspect(child, depth + 1);
  };
  while ((script = scripts.exec(html))) {
    if (attrs(script[1]).type?.toLowerCase() !== 'application/ld+json') continue;
    try { inspect(JSON.parse(script[2])); } catch { /* Do not execute scripts or guess dynamic URLs. */ }
  }
  if (!title) title = decodeHtml(html.match(/<title\b[^>]*>([^<]{0,512})<\/title\s*>/i)?.[1] || '');
  return { candidates, title: safeName(title) };
}

function sniffAudio(bytes, declared) {
  let kind;
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') kind = 'audio/wav';
  else if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'fLaC') kind = 'audio/flac';
  else if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'OggS') kind = 'audio/ogg';
  else if (bytes.length >= 8 && bytes.toString('ascii', 4, 8) === 'ftyp') kind = 'audio/mp4';
  else if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) kind = 'audio/webm';
  else if (bytes.length >= 10 && bytes.toString('ascii', 0, 3) === 'ID3'
    || bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x18) !== 0x08 && (bytes[1] & 0x06) !== 0 && (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 0x0c) !== 0x0c) kind = 'audio/mpeg';
  if (!kind || AUDIO_TYPES.has(declared) && AUDIO_TYPES.get(declared) !== kind
    || !AUDIO_TYPES.has(declared) && declared !== 'application/octet-stream' && declared !== 'binary/octet-stream') throw failure('UNSUPPORTED_REFERENCE');
  return kind;
}
function safeName(name) { return String(name).replace(/[\u0000-\u001f\u007f<>"\\/]/g, '').trim().slice(0, 100); }
function urlName(url) {
  try { return safeName(decodeURIComponent(url.pathname.split('/').pop() || '参考音频')); }
  catch { return '参考音频'; }
}

async function downloadPublicReference(value, { lookup = dns.lookup, request = requestPinned, signal, timeoutMs = TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, Math.min(TIMEOUT_MS, Math.max(1, timeoutMs)));
  timer.unref?.();
  const options = { lookup, request, signal: controller.signal };
  try {
    const first = await readResource(value, options);
    if (!isHtml(responseType(first.headers))) return { bytes: first.body, contentType: sniffAudio(first.body, responseType(first.headers)), name: urlName(first.url) };
    const { candidates, title } = parseHtmlAudio(first.body.toString('utf8'), first.url);
    for (const url of candidates) {
      try {
        const audio = await readResource(url, options);
        return { bytes: audio.body, contentType: sniffAudio(audio.body, responseType(audio.headers)), name: title || urlName(audio.url) };
      } catch { throwIfAborted(controller.signal); }
    }
    throw failure('REFERENCE_AUDIO_NOT_FOUND');
  } catch (error) {
    if (controller.signal.aborted) throw abortError();
    if (error instanceof ReferenceError) throw error;
    throw failure('REFERENCE_UNAVAILABLE');
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
}

// ---------------------------------------------------------------------------
// Generated results (e.g. a finished Suno track). These are the user's own
// paid outputs, not web references, so the 25 MiB / 20 s reference policy does
// not apply: a long WAV or a slow CDN must not lose a completed generation.
// The same public-address validation and pinned connection are kept; the body
// is streamed to disk (no whole-file buffering) with total and idle timeouts.
const GENERATED_AUDIO_LIMIT = 512 * 1024 * 1024;
const GENERATED_TOTAL_MS = 15 * 60 * 1000;
const GENERATED_IDLE_MS = 60 * 1000;
const EXTENSIONS = { 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/flac': 'flac', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/webm': 'webm' };

function openPinned(target, { signal } = {}) {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal);
    const pinned = target.addresses[0];
    const request = https.request({
      protocol: 'https:', hostname: target.hostname, port: 443,
      path: `${target.url.pathname}${target.url.search}`, method: 'GET', agent: false,
      ...(net.isIP(target.hostname) ? {} : { servername: target.hostname }),
      lookup: (hostname, options, callback) => {
        if (typeof options === 'function') { callback = options; options = {}; }
        if (hostname !== target.hostname) return callback(new Error('hostname mismatch'));
        if (options?.all) callback(null, [pinned]);
        else callback(null, pinned.address, pinned.family);
      },
      headers: { Accept: 'audio/*, application/octet-stream;q=0.5', 'Accept-Encoding': 'identity', 'User-Agent': 'Mupu-Generated-Audio/1.0' },
      signal,
    }, resolve);
    request.once('error', () => reject(signal?.aborted ? abortError() : failure('REFERENCE_UNAVAILABLE', 502, '成品音频下载中断，请稍后从原任务重新取回。')));
    request.end();
  });
}

async function downloadGeneratedAudio(value, destinationBase, {
  lookup = dns.lookup, open = openPinned, signal, maxBytes = GENERATED_AUDIO_LIMIT,
  timeoutMs = GENERATED_TOTAL_MS, idleMs = GENERATED_IDLE_MS, fs = require('node:fs'),
} = {}) {
  if (typeof destinationBase !== 'string' || !destinationBase) throw failure('INVALID_INPUT', 400, '缺少成品保存位置。');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) controller.abort(); else signal?.addEventListener('abort', cancel, { once: true });
  const total = setTimeout(cancel, Math.max(1, timeoutMs)); total.unref?.();
  const temporary = `${destinationBase}.${process.pid}.${Date.now()}.part`;
  let idle;
  try {
    let current = value;
    for (let redirect = 0; redirect <= 5; redirect++) {
      const target = await validatePublicUrl(current, { lookup, signal: controller.signal });
      const response = await withAbort(open(target, { signal: controller.signal }), controller.signal);
      const status = response.statusCode || 0, headers = response.headers || {};
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.destroy?.();
        if (redirect === 5 || typeof headers.location !== 'string' || headers.location.length > 2000) throw failure('REFERENCE_UNAVAILABLE', 502, '成品音频链接跳转无效。');
        current = new URL(headers.location, target.url).href;
        continue;
      }
      if (status !== 200) { response.destroy?.(); throw failure('REFERENCE_UNAVAILABLE', 502, `成品音频暂时无法下载（HTTP ${status}），请稍后从原任务重新取回。`); }
      const type = responseType(headers);
      if (headers['content-encoding'] && String(headers['content-encoding']).toLowerCase() !== 'identity'
        || !AUDIO_TYPES.has(type) && type !== 'application/octet-stream' && type !== 'binary/octet-stream') {
        response.destroy?.(); throw failure('UNSUPPORTED_REFERENCE', 422, '成品链接返回的不是音频文件。');
      }
      const length = headers['content-length'];
      if (length !== undefined && (!/^\d+$/.test(String(length)) || Number(length) > maxBytes)) { response.destroy?.(); throw failure('REFERENCE_TOO_LARGE', 413, '成品音频超过本机下载上限。'); }
      const hash = require('node:crypto').createHash('sha256');
      const out = fs.createWriteStream(temporary, { flags: 'wx' });
      let size = 0, head = Buffer.alloc(0);
      await new Promise((resolve, reject) => {
        let done = false;
        const finish = error => { if (done) return; done = true; clearTimeout(idle); controller.signal.removeEventListener('abort', onAbort);
          if (error) { response.destroy?.(); out.destroy(); reject(error); } else out.end(resolve); };
        const onAbort = () => finish(abortError());
        const arm = () => { clearTimeout(idle); idle = setTimeout(() => finish(failure('REFERENCE_TIMEOUT', 504, '成品音频下载长时间无数据，请稍后从原任务重新取回。')), Math.max(1, idleMs)); idle.unref?.(); };
        controller.signal.addEventListener('abort', onAbort, { once: true });
        arm();
        response.on('data', chunk => {
          size += chunk.length;
          if (size > maxBytes) { finish(failure('REFERENCE_TOO_LARGE', 413, '成品音频超过本机下载上限。')); return; }
          if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
          hash.update(chunk);
          if (!out.write(chunk)) { response.pause?.(); out.once('drain', () => response.resume?.()); }
          arm();
        });
        response.once('end', () => finish());
        response.once('error', () => finish(controller.signal.aborted ? abortError() : failure('REFERENCE_UNAVAILABLE', 502, '成品音频下载中断，请稍后从原任务重新取回。')));
        out.once('error', () => finish(failure('REFERENCE_UNAVAILABLE', 500, '成品音频无法写入本机。')));
      });
      if (length !== undefined && Number(length) !== size) throw failure('REFERENCE_UNAVAILABLE', 502, '成品音频下载不完整，请稍后从原任务重新取回。');
      if (size < 1024) throw failure('UNSUPPORTED_REFERENCE', 422, '成品音频为空或不完整。');
      const contentType = sniffAudio(head, type);
      const file = `${destinationBase}.${EXTENSIONS[contentType]}`;
      // Rename replaces only this result's own earlier partial attempt.
      await fs.promises.rename(temporary, file);
      return { path: file, contentType, size, sha256: hash.digest('hex') };
    }
    throw failure('REFERENCE_UNAVAILABLE', 502, '成品音频链接跳转过多。');
  } catch (error) {
    await fs.promises.unlink(temporary).catch(() => {});
    if (error?.code === 'REFERENCE_TIMEOUT' && error.message.includes('长时间无数据')) throw error;
    if (controller.signal.aborted || error?.code === 'REFERENCE_TIMEOUT') throw failure('REFERENCE_TIMEOUT', 504, '成品音频下载超时或已取消，请稍后从原任务重新取回。');
    if (error instanceof ReferenceError) throw error;
    throw failure('REFERENCE_UNAVAILABLE', 502, '成品音频下载失败，请稍后从原任务重新取回。');
  } finally { clearTimeout(total); clearTimeout(idle); signal?.removeEventListener('abort', cancel); }
}

async function readJson(request) {
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw failure('INVALID_INPUT', 400, '请提交参考链接。');
  const contentLength = request.headers.get('content-length');
  if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > BODY_LIMIT)) throw failure('BODY_TOO_LARGE', 413, '参考链接请求过大。');
  const reader = request.body?.getReader();
  if (!reader) throw failure('INVALID_INPUT', 400, '请提交参考链接。');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BODY_LIMIT) { await reader.cancel(); throw failure('BODY_TOO_LARGE', 413, '参考链接请求过大。'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw failure('INVALID_INPUT', 400, '参考链接格式无效。'); }
  if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).length !== 1 || typeof body.url !== 'string'
    || !body.url.trim() || body.url.length > 2000) throw failure('INVALID_INPUT', 400, '请填写一个公开的 HTTPS 参考链接。');
  return body.url.trim();
}
function createPostHandler(options = {}) {
  return async function POST(request) {
    try {
      const origin = new URL(request.url).origin;
      if (request.headers.get('origin') !== origin || request.headers.get('sec-fetch-site') !== 'same-origin') throw failure('ORIGIN_REJECTED', 403, '仅允许从当前工具页面读取参考音频。');
      const url = await readJson(request);
      const result = await downloadPublicReference(url, { ...options, signal: request.signal });
      return new Response(result.bytes, { headers: {
        'Content-Type': result.contentType, 'Content-Length': String(result.bytes.length),
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'X-Reference-Name': encodeURIComponent(result.name || '参考音频'),
      } });
    } catch (error) {
      const safe = error instanceof ReferenceError ? error : failure('REFERENCE_UNAVAILABLE');
      return Response.json({ error: safe.message, code: safe.code }, { status: safe.status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
  };
}

module.exports = { POST: createPostHandler(), createPostHandler, validatePublicUrl, isPublicAddress, parseHtmlAudio, sniffAudio, requestPinned, downloadPublicReference, downloadGeneratedAudio, AUDIO_LIMIT, HTML_LIMIT, GENERATED_AUDIO_LIMIT };
