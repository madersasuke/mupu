'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}

function parseRange(value, size) {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return false;
  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix < 1) return false;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return false;
    end = Math.min(end, size - 1);
  }
  if (start < 0 || start >= size || end < start) return false;
  return { start, end };
}

async function createLocalServer(staticRoot, handleApi = async () => false, { port = 0 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('本地服务端口无效。');
  const root = fs.realpathSync(staticRoot);
  const server = http.createServer(async (req, res) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url || '/', origin).pathname); }
    catch { send(res, 400, 'Invalid URL'); return; }

    if (pathname.startsWith('/api/')) {
      try {
        if (await handleApi(req, res, origin)) return;
      } catch {
        if (!res.headersSent) send(res, 500, 'Request failed');
        else res.destroy();
        return;
      }
      send(res, 404, 'API not found');
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, 'Method not allowed'); return; }
    if (pathname.includes('\0') || pathname.includes('\\')) { send(res, 400, 'Invalid path'); return; }
    const resolved = path.resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
    const relative = path.relative(root, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) { send(res, 403, 'Forbidden'); return; }
    let stat;
    try { stat = await fs.promises.stat(resolved); }
    catch { send(res, 404, 'Not found'); return; }
    if (!stat.isFile()) { send(res, 404, 'Not found'); return; }

    const range = parseRange(req.headers.range, stat.size);
    if (range === false) {
      send(res, 416, 'Range not satisfiable', { 'Content-Range': `bytes */${stat.size}` });
      return;
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : stat.size - 1;
    res.writeHead(range ? 206 : 200, {
      'Content-Type': MIME[path.extname(resolved).toLowerCase()] || 'application/octet-stream',
      'Content-Length': range ? end - start + 1 : stat.size,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${stat.size}` } : {}),
    });
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(resolved, range ? { start, end } : undefined);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

module.exports = { createLocalServer, parseRange };
