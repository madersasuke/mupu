const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { GET: config } = require('../site-api/config/route.ts');
const { POST: analyze } = require('../site-api/analyze/route.ts');
const { POST: music } = require('../site-api/music/route.ts');
const { POST: vision } = require('./codex-vision.cjs');
const { POST: musicReference } = require('./music-reference.cjs');
const { SEARCH: musicLibrarySearch, AUDIO: musicLibraryAudio } = require('./music-library.cjs');
const { POST: musicRegionPlan } = require('./music-region-plan.cjs');
const { configureSoundEffects, handleLibrary } = require('./sound-library.cjs');
const { POST: soundPlan } = require('./sound-plan.cjs');
const { POST: sunoStyle } = require('./suno-style-prompt.cjs');
const { configureSuno, reconcileSunoJob, handleSunoRequest, SunoUnknownError, hasActiveMusicJobs } = require('./suno-jobs.cjs');

const routes = new Map([
  ['/api/config', { method: 'GET', run: config }],
  ['/api/analyze', { method: 'POST', run: analyze }],
  ['/api/music', { method: 'POST', run: music }],
  ['/api/vision/analyze', { method: 'POST', run: vision }],
  ['/api/music/reference', { method: 'POST', run: musicReference }],
  ['/api/music/library/search', { method: 'POST', run: musicLibrarySearch }],
  ['/api/music/library/audio', { method: 'POST', run: musicLibraryAudio }],
  ['/api/music/region-plan', { method: 'POST', run: musicRegionPlan }],
  ['/api/sound-effects/plan', { method: 'POST', run: soundPlan }],
  ['/api/music/suno-style', { method: 'POST', run: sunoStyle }],
]);

function json(res, status, code, message) {
  if (res.headersSent) return res.destroy();
  const body = JSON.stringify({ error: message, code });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store, private',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

/**
 * Bridge the original Site route contracts to Electron's loopback HTTP server.
 * The bundled artifact contains the original route implementations and zod.
 * Return false only for paths outside this optional API.
 */
async function handleApi(req, res, origin) {
  let url;
  try {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) {
      throw new Error('invalid request target');
    }
    url = new URL(req.url, origin);
    if (url.origin !== origin) throw new Error('invalid origin');
  } catch {
    json(res, 400, 'INVALID_REQUEST', '请求地址无效。');
    return true;
  }
  const musicJobRoute = /^\/api\/(?:suno|music)\/jobs$/.test(url.pathname)
    ? { method: 'POST', run: request => handleSunoRequest(request, url.pathname) }
    : url.pathname === '/api/music/capabilities' || url.pathname === '/api/music/drafts' || /^\/api\/(?:suno|music)\/(?:jobs\/[a-f0-9-]{36}(?:\/audio(?:\/[01])?|\/score|\/draft)?|requests\/[a-f0-9-]{36})$/.test(url.pathname)
      ? { method: 'GET', run: request => handleSunoRequest(request, url.pathname) }
      : undefined;
  const soundRoute = /^\/api\/sound-effects\/(?:library(?:\/(?:scan|folder))?|search|assets\/[a-f0-9]{24})$/.test(url.pathname)
    ? { method: /(?:library|assets\/[a-f0-9]{24})$/.test(url.pathname) ? 'GET' : 'POST', run: request => handleLibrary(request, url.pathname) } : undefined;
  const route = routes.get(url.pathname) || musicJobRoute || soundRoute;
  if (!route) return false;
  if (req.headers.host !== new URL(origin).host) {
    json(res, 403, 'ORIGIN_REJECTED', '仅允许从当前工具页面发起请求。');
    return true;
  }
  if ((musicJobRoute || url.pathname.startsWith('/api/sound-effects/') || url.pathname==='/api/music/suno-style') && (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) || req.headers.origin && req.headers.origin !== origin
    || (url.pathname.startsWith('/api/sound-effects/') || url.pathname==='/api/music/suno-style') && req.method === 'POST' && req.headers.origin !== origin)) {
    json(res, 403, 'ORIGIN_REJECTED', '仅允许从当前工具页面发起请求。');
    return true;
  }
  if (req.method !== route.method) {
    res.setHeader('Allow', route.method);
    json(res, 405, 'METHOD_NOT_ALLOWED', '此接口不支持该请求方法。');
    return true;
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  const onResponseClose = () => { if (!res.writableEnded) abort(); };
  req.once('aborted', abort);
  res.once('close', onResponseClose);
  try {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    const input = new Request(url, {
      method: req.method,
      headers,
      ...(req.method === 'POST' ? { body: Readable.toWeb(req), duplex: 'half' } : {}),
      signal: controller.signal,
    });
    const result = await route.run(input);
    if (res.destroyed) return true;
    res.statusCode = result.status;
    for (const [name, value] of result.headers) res.setHeader(name, value);
    if (result.body) await pipeline(Readable.fromWeb(result.body), res);
    else res.end();
  } catch {
    if (!res.destroyed) json(res, 500, 'INTERNAL_ERROR', '请求未能完成，请稍后重试。');
  } finally {
    req.off('aborted', abort);
    res.off('close', onResponseClose);
  }
  return true;
}

module.exports = { handleApi, configureSuno, configureSoundEffects, reconcileSunoJob, SunoUnknownError, hasActiveMusicJobs };
