'use strict';

const https = require('node:https');
const dns = require('node:dns').promises;
const { createHash, randomBytes } = require('node:crypto');
const { validatePublicUrl, sniffAudio, AUDIO_LIMIT } = require('./music-reference.cjs');
const { EXTRA_SOURCES, AUDIONAUTIX_GENRES, extraId, extraPathAllowed, createExtraParsers } = require('./music-library-sources.cjs');

const JSON_LIMIT = 3 * 1024 * 1024;
const BODY_LIMIT = 8192;
const TIMEOUT_MS = 30000;
const AUDIO_TIMEOUT_MS = 60000;
const AUDIO_CHUNK = 512 * 1024;
const CACHE_MS = 10 * 60 * 1000;
const LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';
const SOURCES = Object.freeze({
  incompetech: { id: 'incompetech', name: 'Incompetech · Kevin MacLeod', url: 'https://incompetech.com/agent-section/', host: 'incompetech.com' },
  'scott-buckley': { id: 'scott-buckley', name: 'Scott Buckley', url: 'https://www.scottbuckley.com.au/library/', host: 'www.scottbuckley.com.au' },
  ...EXTRA_SOURCES,
});
const CATALOG = 'https://incompetech.com/music/royalty-free/';
const SCOTT_API = 'https://www.scottbuckley.com.au/library/wp-json/wp/v2/posts';
const SCOTT_FIELDS = 'id,link,title,content,excerpt,class_list';
const sha = value => createHash('sha256').update(value).digest('hex');
class LibraryError extends Error {
  constructor(code, status = 422, message = '暂时无法读取官方曲库，请稍后重试。') { super(message); this.code = code; this.status = status; }
}
const fail = (code, status, message) => new LibraryError(code, status, message);
function stopped(signal) { if (signal?.aborted) throw fail('LIBRARY_ABORTED', 499, '曲库请求已取消或超时。'); }
async function abortable(promise, signal) {
  stopped(signal);
  let cancel;
  const aborted = new Promise((resolve, reject) => { cancel = () => reject(fail('LIBRARY_ABORTED', 499, '曲库请求已取消或超时。')); signal?.addEventListener('abort', cancel, { once: true }); });
  try { return await Promise.race([promise, aborted]); }
  finally { signal?.removeEventListener('abort', cancel); }
}
async function deadline(signal, timeoutMs, run) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; cancel(); }, Math.max(1, Math.min(AUDIO_TIMEOUT_MS, timeoutMs || TIMEOUT_MS)));
  timer.unref?.();
  try { stopped(controller.signal); return await abortable(run(controller.signal), controller.signal); }
  catch (error) {
    if (timedOut) throw fail('LIBRARY_TIMEOUT', 504, '读取官方曲库超时，请重试。');
    if (signal?.aborted) throw fail('LIBRARY_ABORTED', 499, '曲库请求已取消。');
    throw error;
  } finally { cancel(); clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
}

function officialUrl(value, source, kind) {
  let url;
  try { url = new URL(value); } catch { throw fail('LIBRARY_URL_BLOCKED', 400); }
  if (!Object.hasOwn(SOURCES, source) || url.protocol !== 'https:' || url.hostname !== SOURCES[source].host
    || url.port && url.port !== '443' || url.username || url.password || url.hash) throw fail('LIBRARY_URL_BLOCKED', 400);
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { throw fail('LIBRARY_URL_BLOCKED', 400); }
  if (/[\\%\u0000-\u001f\u007f]/.test(pathname) || pathname.split('/').includes('..')) throw fail('LIBRARY_URL_BLOCKED', 400);
  const allowed = Object.hasOwn(EXTRA_SOURCES, source) ? extraPathAllowed(url, source, kind, pathname) : kind === 'catalog'
    ? source === 'incompetech' ? /^\/music\/royalty-free\/(?:pieces|genre|collections)\.json$/.test(pathname) && !url.search
      : /^\/library\/wp-json\/wp\/v2\/posts(?:\/[1-9]\d{0,8})?$/.test(pathname)
    : source === 'incompetech' ? /^\/music\/royalty-free\/mp3-royaltyfree\/[^/]+\.mp3$/i.test(pathname) && !url.search
      : /^\/(?:wp-content\/audio|library\/wp-content\/uploads\/\d{4}\/\d{2})\/[^/]+\.mp3$/i.test(pathname) && !url.search;
  if (!allowed) throw fail('LIBRARY_URL_BLOCKED', 400);
  return url;
}
function catalogHeaders(headers, source, format = 'json') {
  const type = String(headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  const types = format === 'html' ? ['text/html'] : source === 'ccmixter' ? ['application/json', 'text/plain'] : ['application/json'];
  if (!types.includes(type) || headers['content-encoding'] && headers['content-encoding'].toLowerCase() !== 'identity') throw fail('LIBRARY_INVALID_CATALOG');
  const length = headers['content-length'];
  if (length !== undefined && (!/^\d+$/.test(String(length)) || Number(length) > JSON_LIMIT)) throw fail('LIBRARY_TOO_LARGE', 413);
}
/** Reuse validated public DNS records and pin the socket; never forward client headers. */
let audionautixNextRequest = 0;
async function requestOfficialPinned(target, { signal, range, ifRange, audio = false, format = 'json', form } = {}) {
  if (target.hostname === 'audionautix.com') {
    // Respect the public site's Crawl-delay: 3, including downloads.
    stopped(signal);
    const wait = Math.max(0, audionautixNextRequest - Date.now());
    audionautixNextRequest = Date.now() + wait + 3000;
    if (wait) await new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(fail('LIBRARY_ABORTED', 499)); };
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, wait);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
  const isAudio = audio || Boolean(range);
  return new Promise((resolve, reject) => {
    stopped(signal);
    const pinned = target.addresses[0];
    const req = https.request({ hostname: target.hostname, protocol: 'https:', port: 443, servername: target.hostname, ALPNProtocols: ['http/1.1'],
      path: target.url.pathname + target.url.search, method: form ? 'POST' : 'GET', agent: false, signal, maxHeaderSize: 65536,
      lookup(host, options, callback) {
        if (typeof options === 'function') { callback = options; options = {}; }
        if (host !== target.hostname) return callback(new Error('hostname mismatch'));
        if (options?.all) callback(null, [pinned]); else callback(null, pinned.address, pinned.family);
      },
      headers: { Accept: isAudio ? 'audio/*, application/octet-stream' : format === 'html' ? 'text/html, */*;q=0.8' : 'application/json, text/plain;q=0.8', 'Accept-Encoding': 'identity', 'User-Agent': 'Mupu-Music-Library/1.0',
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(Buffer.byteLength(form)) } : {}),
        ...(range ? { Range: `bytes=${range.start}-${range.end}`, ...(ifRange ? { 'If-Range': ifRange } : {}) } : {}) },
    }, response => {
      const status = response.statusCode || 0;
      const headers = response.headers;
      if ([301, 302, 303, 307, 308].includes(status)) { response.destroy(); resolve({ status, headers, body: Buffer.alloc(0) }); return; }
      const limit = isAudio ? range && status === 206 ? AUDIO_CHUNK : AUDIO_LIMIT : JSON_LIMIT;
      try {
        if (status !== 200 && !(range && status === 206)) throw fail('LIBRARY_UNAVAILABLE');
        if (!isAudio) catalogHeaders(headers, target.hostname === 'ccmixter.org' ? 'ccmixter' : undefined, format);
        else {
          const type = String(headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
          if (!['audio/mpeg', 'audio/mp3', 'audio/ogg', 'application/ogg', 'application/octet-stream', 'binary/octet-stream'].includes(type)
            || headers['content-encoding'] && String(headers['content-encoding']).toLowerCase() !== 'identity') throw fail('LIBRARY_UNAVAILABLE');
          if (headers['content-length'] !== undefined && (!/^\d+$/.test(String(headers['content-length'])) || Number(headers['content-length']) > limit)) throw fail('LIBRARY_TOO_LARGE', 413);
        }
      }
      catch (error) { response.destroy(); reject(error); return; }
      let size = 0;
      const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > limit) { response.destroy(); reject(fail('LIBRARY_TOO_LARGE', 413)); }
        else chunks.push(chunk);
      });
      response.once('end', () => resolve({ status, headers, body: Buffer.concat(chunks, size) }));
      response.once('error', () => reject(fail('LIBRARY_UNAVAILABLE')));
    });
    req.once('error', () => reject(fail('LIBRARY_UNAVAILABLE')));
    req.end(form);
  });
}
const requestCatalogPinned = (target, options) => requestOfficialPinned(target, options);

/** Official MP3 servers support ranges. Bounded parallel ranges avoid very slow full-file responses. */
async function requestAudioPinned(target, { signal } = {}, request = requestOfficialPinned) {
  if (target.hostname === 'audionautix.com') return request(target, { signal, audio: true });
  const chunkSize = target.hostname === 'soundimage.org' ? 128 * 1024 : AUDIO_CHUNK;
  const first = await abortable(request(target, { signal, range: { start: 0, end: chunkSize - 1 } }), signal);
  if (first.status !== 206) return first;
  const readRange = (response, start, end, total) => {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(response.headers['content-range'] || ''));
    if (response.status !== 206 || !match || Number(match[1]) !== start || Number(match[2]) !== end
      || Number(match[3]) !== total || !Buffer.isBuffer(response.body) || response.body.length !== end - start + 1) throw fail('LIBRARY_INVALID_AUDIO', 422, '官方音频传输不完整，请重试。');
  };
  const firstRange = /^bytes 0-(\d+)\/(\d+)$/.exec(String(first.headers['content-range'] || ''));
  if (!firstRange) throw fail('LIBRARY_INVALID_AUDIO');
  const total = Number(firstRange[2]);
  if (!Number.isSafeInteger(total) || total <= 0 || total > AUDIO_LIMIT) throw fail('LIBRARY_TOO_LARGE', 413);
  readRange(first, 0, Math.min(chunkSize, total) - 1, total);
  if (total <= chunkSize) return { status: 200, headers: { ...first.headers, 'content-length': String(total) }, body: first.body };
  const etag = first.headers.etag;
  const modified = first.headers['last-modified'];
  const validator = typeof etag === 'string' && !etag.startsWith('W/') ? etag : modified;
  if (typeof validator !== 'string' || !validator || validator.length > 200 || /[\r\n]/.test(validator)) throw fail('LIBRARY_INVALID_AUDIO');
  const count = Math.ceil(total / chunkSize);
  const chunks = new Array(count); chunks[0] = first.body;
  let next = 1;
  await Promise.all(Array.from({ length: Math.min(3, count - 1) }, async () => {
    while (next < count) {
      const index = next++;
      const start = index * chunkSize, end = Math.min(total, start + chunkSize) - 1;
      const part = await abortable(request(target, { signal, range: { start, end }, ifRange: validator }), signal);
      readRange(part, start, end, total);
      if (part.headers.etag !== etag || part.headers['last-modified'] !== modified || part.headers['content-type'] !== first.headers['content-type']) throw fail('LIBRARY_INVALID_AUDIO', 422, '官方音频在下载中发生变化，请重新下载。');
      chunks[index] = part.body;
    }
  }));
  return { status: 200, headers: { ...first.headers, 'content-length': String(total) }, body: Buffer.concat(chunks, total) };
}
async function readCatalog(value, source, options) {
  let current = value;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const url = officialUrl(current, source, 'catalog');
    const target = await validatePublicUrl(url.href, { lookup: options.lookup, signal: options.signal });
    const response = await abortable(options.catalogRequest(target, { signal: options.signal, format: options.format || 'json', ...(options.form ? { form: options.form } : {}) }), options.signal);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirects === 3 || typeof response.headers.location !== 'string' || response.headers.location.length > 2000) throw fail('LIBRARY_UNAVAILABLE');
      try { current = new URL(response.headers.location, url).href; } catch { throw fail('LIBRARY_URL_BLOCKED', 400); }
      continue;
    }
    if (response.status !== 200) throw fail('LIBRARY_UNAVAILABLE');
    catalogHeaders(response.headers, source, options.format);
    if (!Buffer.isBuffer(response.body) || response.body.length > JSON_LIMIT) throw fail('LIBRARY_TOO_LARGE', 413);
    let data;
    try { data = options.format === 'html' ? response.body.toString('utf8') : JSON.parse(response.body.toString('utf8')); } catch { throw fail('LIBRARY_INVALID_CATALOG'); }
    return { data, headers: response.headers };
  }
  throw fail('LIBRARY_UNAVAILABLE');
}

async function readAudio(value, source, { lookup, audioRequest, signal }) {
  let current = value;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const url = officialUrl(current, source, 'audio');
    const target = await validatePublicUrl(url.href, { lookup, signal });
    const response = await abortable(audioRequest(target, { signal }), signal);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirects === 3 || typeof response.headers.location !== 'string' || response.headers.location.length > 2000) throw fail('LIBRARY_UNAVAILABLE');
      try { current = new URL(response.headers.location, url).href; } catch { throw fail('LIBRARY_URL_BLOCKED', 400); }
      continue;
    }
    if (response.status !== 200) throw fail('LIBRARY_UNAVAILABLE');
    const length = response.headers['content-length'];
    if (!Buffer.isBuffer(response.body) || response.body.length > AUDIO_LIMIT
      || length !== undefined && (!/^\d+$/.test(String(length)) || Number(length) > AUDIO_LIMIT)) throw fail('LIBRARY_TOO_LARGE', 413, '曲库音频最大 25 MiB，请选择较短曲目。');
    if (response.headers['content-encoding'] && String(response.headers['content-encoding']).toLowerCase() !== 'identity') throw fail('LIBRARY_UNAVAILABLE');
    const type = String(response.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
    return { bytes: response.body, contentType: sniffAudio(response.body, type) };
  }
  throw fail('LIBRARY_UNAVAILABLE');
}

function decodeHtml(value) {
  return String(value || '').replace(/&(?:amp|quot|apos|lt|gt|nbsp|#\d+|#x[\da-f]+);/gi, entity => {
    const named = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' };
    const key = entity.toLowerCase();
    if (named[key]) return named[key];
    const n = key.startsWith('&#x') ? parseInt(key.slice(3, -1), 16) : parseInt(key.slice(2, -1), 10);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
  });
}
function text(value, limit = 1500) {
  return decodeHtml(String(value || '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<[^>]*>/g, ' '))
    .replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}
function noVocals(track) {
  const metadata = `${track.description} ${track.tags.join(' ')}`.toLowerCase()
    .replace(/\b(?:no|without|non)[ -]+(?:vocals?|voices?|choirs?|chanting|singing)\b/g, '');
  return !/\b(?:vocals?|voices?|vox|choirs?|choral|chants?|chanting|singers?|singing|lyrics)\b/.test(metadata);
}
function duration(value) {
  if (typeof value !== 'string' || !/^\d{1,2}:\d{2}:\d{2}$/.test(value)) return null;
  const [h, m, s] = value.split(':').map(Number);
  const total = h * 3600 + m * 60 + s;
  return m < 60 && s < 60 && total > 0 && total <= 10800 ? total : null;
}
function license(title, artist, attribution) {
  return { name: 'CC BY 4.0', url: LICENSE_URL,
    attribution: attribution || `${title} — ${artist} (${artist === 'Kevin MacLeod' ? 'incompetech.com' : 'www.scottbuckley.com.au'}). Licensed under Creative Commons Attribution 4.0: ${LICENSE_URL}`,
    requiresAttribution: true };
}
function parseIncompetech(pieces, genres, collections) {
  if (!Array.isArray(pieces) || pieces.length > 10000 || !Array.isArray(genres) || !Array.isArray(collections)) throw fail('LIBRARY_INVALID_CATALOG');
  const genreNames = new Map(genres.map(item => [String(item.id), text(item.genre, 100)]));
  const collectionNames = new Map(collections.map(item => [String(item.id), text(item.collection_name, 100)]));
  const tracks = new Map();
  for (const piece of pieces) {
    if (!piece || typeof piece.filename !== 'string' || !piece.filename || piece.filename.length > 200
      || /[/\\%\u0000-\u001f\u007f]/.test(piece.filename) || !/\.mp3$/i.test(piece.filename)) continue;
    const title = text(piece.title, 160);
    if (!title) continue;
    const id = sha(piece.filename).slice(0, 24);
    const tags = [...new Set([genreNames.get(String(piece.genre)), collectionNames.get(String(piece.collection)), ...String(piece.instruments || '').split(/[,;]/), ...String(piece.feel || '').split(/[,;]/)].map(v => text(v, 100)).filter(Boolean))].slice(0, 32);
    const isrc = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(piece.isrc) ? piece.isrc : '';
    const bpm = Number(piece.bpm);
    const track = { id, source: 'incompetech', title, artist: 'Kevin MacLeod', description: text(piece.description), tags,
      durationSeconds: duration(piece.length), bpm: Number.isFinite(bpm) && bpm > 0 && bpm <= 400 ? bpm : null,
      pageUrl: CATALOG + 'index.html' + (isrc ? '?isrc=' + isrc : ''), audioUrl: CATALOG + 'mp3-royaltyfree/' + encodeURIComponent(piece.filename),
      license: license(title, 'Kevin MacLeod'), score: 0, matchReasons: [] };
    if (noVocals(track)) tracks.set(id, track);
  }
  return [...tracks.values()];
}
function parseScott(post) {
  if (!post || !Number.isInteger(post.id) || post.id < 1 || post.id > 999999999 || post.content?.protected) return null;
  const title = text(post.title?.rendered, 160);
  const content = String(post.content?.rendered || '');
  if (!title || content.length > 200000 || !/creativecommons\.org\/licenses\/by\/4\.0\//i.test(content)) return null;
  let page;
  try { page = new URL(post.link); } catch { return null; }
  if (page.protocol !== 'https:' || page.hostname !== SOURCES['scott-buckley'].host || page.port || page.username || page.password || page.search || page.hash || !/^\/library\/[^/]+\/$/.test(page.pathname)) return null;
  let audioUrl;
  for (const link of content.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const url = new URL(decodeHtml(link[1]), page);
      // Legacy official download links are HTTP; request only their HTTPS equivalent.
      if (url.hostname === SOURCES['scott-buckley'].host && url.protocol === 'http:') url.protocol = 'https:';
      audioUrl = officialUrl(url.href, 'scott-buckley', 'audio').href;
      break;
    } catch { /* Only the author's published MP3 paths are eligible. */ }
  }
  if (!audioUrl) return null;
  const tags = (Array.isArray(post.class_list) ? post.class_list : []).filter(v => typeof v === 'string' && /^(genre|mood|instrumentation)-/.test(v))
    .map(v => text(v.replace(/^(genre|mood|instrumentation)-/, '').replace(/-/g, ' '), 100)).slice(0, 32);
  const description = text(post.excerpt?.rendered || content.split(/<table\b|<!--more-->/i)[0]);
  const attribution = text(content.match(/<pre\b[^>]*>([\s\S]*?)<\/pre>/i)?.[1], 600);
  const track = { id: String(post.id), source: 'scott-buckley', title, artist: 'Scott Buckley', description, tags,
    durationSeconds: null, bpm: null, pageUrl: page.href, audioUrl,
    license: license(title, 'Scott Buckley', attribution), score: 0, matchReasons: [] };
  return noVocals(track) ? track : null;
}
const { parseCcmixter, parseAudionautix, parseSoundimage } = createExtraParsers({ text, noVocals, officialUrl });

// These are query translations, not claims that a track contains a particular style.
const CONCEPTS = [
  ['战场 / 史诗', /三国|战场|战争|军队|行军|战斗|battle|militar|\bwar\b/i, ['militaristic', 'battle', 'orchestral', 'military', 'march', 'brass', 'epic', 'drums', 'action']],
  ['武侠 / 东方', /武侠|仙侠|古风|国风|中国|江湖|wuxia|chinese|oriental/i, ['asian', 'chinese', 'world', 'erhu', 'pipa', 'guzheng', 'koto', 'flute', 'taiko']],
  ['幻想 / 冒险', /幻想|奇幻|魔法|冒险|fantasy|magical|adventur/i, ['fantasy', 'adventure', 'magical', 'mystical', 'orchestral', 'epic', 'celesta', 'harp']],
  ['日式 / 热血', /日式|日系|动漫|二次元|热血|anime|japanese|j.?rock/i, ['rock', 'action', 'japanese', 'energetic', 'driving', 'electric guitar', 'drums', 'upbeat']],
  ['肃杀 / 庄严', /肃杀|庄严|沉重|严肃|悲壮|solemn|somber|sombre|ominous|grim/i, ['dark', 'dramatic', 'somber', 'solemn', 'tense', 'ominous', 'suspense', 'low strings']],
  ['悬疑 / 紧张', /悬疑|紧张|恐怖|惊悚|suspense|tension|tense|horror/i, ['suspense', 'dark', 'tension', 'tense', 'eerie', 'horror', 'dissonant', 'pulsing']],
  ['温暖 / 治愈', /温暖|治愈|温馨|温柔|warm|gentle|tender|peaceful/i, ['warm', 'peaceful', 'gentle', 'tender', 'piano', 'acoustic', 'calm', 'hopeful']],
  ['悲伤 / 怀念', /悲伤|伤感|怀念|哀伤|忧伤|悲凉|sad|melanchol|nostalgi/i, ['sad', 'melancholic', 'nostalgic', 'bittersweet', 'piano', 'strings', 'mournful']],
  ['欢乐 / 活泼', /欢快|欢乐|快乐|活泼|搞笑|喜剧|happy|cheerful|comedy|playful/i, ['happy', 'upbeat', 'playful', 'cheerful', 'bouncy', 'comedy', 'bright']],
  ['科技 / 科幻', /科技|科幻|赛博|未来|sci.?fi|cyber|futur|technology/i, ['electronic', 'synth', 'space', 'ambient', 'futuristic', 'pulsing', 'driving']],
  ['宁静 / 氛围', /宁静|安静|空灵|冥想|舒缓|ambient|relax|calm|meditat/i, ['ambient', 'calm', 'peaceful', 'relaxed', 'ethereal', 'meditative', 'slow']],
  ['管弦 / 电影', /管弦|交响|电影|史诗|orchestral|orchestra|cinematic|epic/i, ['orchestral', 'cinematic', 'epic', 'strings', 'brass', 'percussion']],
  ['钢琴', /钢琴|piano/i, ['piano', 'keys']],
  ['电子 / 节奏', /电子|舞曲|动感|electronic|\bedm\b|dance/i, ['electronic', 'dance', 'synth', 'driving', 'grooving', 'rhythmic']],
];
function queryProfile(input) {
  const joined = input.query + ' ' + (input.style || '');
  const concepts = CONCEPTS.filter(([, pattern]) => pattern.test(joined));
  const words = [...new Set((joined.toLowerCase().match(/[a-z][a-z'-]{2,25}/g) || []).filter(w => !['the', 'and', 'for', 'with', 'music', 'instrumental', 'video', 'bgm', 'vocals', 'without', 'from', 'this', 'that'].includes(w)))].slice(0, 20);
  const terms = [...new Set([...concepts.map(c => c[2][0]), ...words, ...concepts.flatMap(c => c[2])])].slice(0, 3);
  return { concepts, words, searchTerms: terms.length ? terms : ['cinematic'], solemn: concepts.some(c => c[0] === '肃杀 / 庄严') };
}
function rank(track, profile, target) {
  const tags = track.tags.join(' ').toLowerCase();
  const description = track.description.toLowerCase();
  const title = track.title.toLowerCase();
  const matchReasons = [];
  let score = 0;
  for (const [label, , terms] of profile.concepts) {
    const matched = terms.filter(term => tags.includes(term) || description.includes(term));
    if (matched.length) { score += 8 + Math.min(12, matched.length * 3); matchReasons.push('元数据匹配：' + label + '（' + matched.slice(0, 3).join('、') + '）'); }
  }
  for (const word of profile.words) score += tags.includes(word) ? 5 : description.includes(word) ? 3 : title.includes(word) ? 2 : 0;
  if (profile.solemn && /\b(?:happy|cheerful|comedy|playful|bouncy|jolly)\b/.test(tags + ' ' + description)) score -= 25;
  const semanticMatch = score > 0;
  if (semanticMatch && target && track.durationSeconds !== null) {
    if (track.durationSeconds >= target) { score += 3; matchReasons.push('原曲时长可覆盖视频'); }
    else if (track.durationSeconds < target * 0.8) { score -= 5; matchReasons.push('原曲短于视频，需另行编排'); }
  }
  if (!matchReasons.length && score > 0) matchReasons.push('曲目标题或说明匹配搜索词');
  return { ...track, score: semanticMatch ? score : 0, matchReasons: matchReasons.slice(0, 5) };
}
function searchInput(body) {
  if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).some(k => !['query', 'style', 'duration', 'sources', 'offset', 'limit', 'cursor'].includes(k))
    || typeof body.query !== 'string' || !body.query.trim() || body.query.length > 1000
    || body.style !== undefined && (typeof body.style !== 'string' || body.style.length > 300)
    || body.duration !== undefined && (typeof body.duration !== 'number' || !Number.isFinite(body.duration) || body.duration <= 0 || body.duration > 10800)
    || body.sources !== undefined && (!Array.isArray(body.sources) || !body.sources.length || body.sources.length > Object.keys(SOURCES).length || body.sources.some(s => typeof s !== 'string' || !Object.hasOwn(SOURCES, s)) || new Set(body.sources).size !== body.sources.length)
    || body.offset !== undefined && (!Number.isInteger(body.offset) || body.offset < 0 || body.offset > 10000)
    || body.limit !== undefined && (!Number.isInteger(body.limit) || body.limit < 1 || body.limit > 60)
    || body.cursor !== undefined && (typeof body.cursor !== 'string' || !/^[a-f0-9]{32}$/.test(body.cursor))
    || body.offset > 0 && !body.cursor) throw fail('INVALID_INPUT', 400, '请输入视频风格或音乐需求，视频时长须为有效秒数。');
  return { query: body.query.trim(), ...(body.style !== undefined ? { style: body.style.trim() } : {}), ...(body.duration !== undefined ? { duration: body.duration } : {}),
    sources: body.sources || Object.keys(SOURCES), offset: body.offset || 0, limit: body.limit || 24, cursor: body.cursor };
}
function audioInput(body) {
  if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).sort().join(',') !== 'id,source'
    || typeof body.id !== 'string' || typeof body.source !== 'string' || !Object.hasOwn(SOURCES, body.source)
    || !(body.source === 'incompetech' ? /^[a-f0-9]{24}$/.test(body.id) : body.source === 'scott-buckley' ? /^[1-9]\d{0,8}$/.test(body.id) : extraId(body.source, body.id))) throw fail('INVALID_INPUT', 400, '请选择曲库中返回的曲目。');
  return { id: body.id, source: body.source };
}
async function collectSearches(promises) {
  const results = await Promise.allSettled(promises);
  const successes = results.filter(result => result.status === 'fulfilled');
  if (!successes.length) throw results[0].reason;
  const tracks = [...new Map(successes.flatMap(result => result.value).map(track => [track.id, track])).values()];
  tracks.partial = results.some(result => result.status === 'rejected') || successes.some(result => result.value.partial);
  return tracks;
}

function createMusicLibrary({ lookup = dns.lookup, catalogRequest = requestCatalogPinned, audioRequest = requestAudioPinned, timeoutMs = TIMEOUT_MS, audioTimeoutMs = AUDIO_TIMEOUT_MS, now = Date.now } = {}) {
  const cache = new Map();
  const searches = new Map();
  const options = signal => ({ lookup, catalogRequest, signal });
  async function cached(key, load, fresh) {
    const hit = cache.get(key);
    if (!fresh && hit && hit.until > now()) return hit.value;
    const value = await load();
    if (cache.size >= 32) cache.delete(cache.keys().next().value);
    if (!value?.partial) cache.set(key, { value, until: now() + CACHE_MS });
    return value;
  }
  const incompetech = (signal, fresh = false) => cached('incompetech', async () => {
    const values = await Promise.all(['pieces', 'genre', 'collections'].map(name => readCatalog(CATALOG + name + '.json', 'incompetech', options(signal))));
    return parseIncompetech(...values.map(v => v.data));
  }, fresh);
  async function scottSearch(profile, signal) {
    return collectSearches(profile.searchTerms.map(term => cached('scott:' + term, async () => {
      const url = new URL(SCOTT_API);
      url.search = new URLSearchParams({ per_page: '20', search: term, orderby: 'relevance', _fields: SCOTT_FIELDS }).toString();
      const first = await readCatalog(url.href, 'scott-buckley', options(signal));
      if (!Array.isArray(first.data) || first.data.length > 20) throw fail('LIBRARY_INVALID_CATALOG');
      let posts = first.data;
      if (Number(first.headers['x-wp-totalpages']) > 1) {
        url.searchParams.set('page', '2');
        const second = await readCatalog(url.href, 'scott-buckley', options(signal));
        if (!Array.isArray(second.data) || second.data.length > 20) throw fail('LIBRARY_INVALID_CATALOG');
        posts = posts.concat(second.data);
      }
      return posts.map(parseScott).filter(Boolean);
    })));
  }
  async function ccmixterSearch(profile, signal) {
    return collectSearches(profile.searchTerms.map(term => cached('ccmixter:' + term, async () => {
      const url = new URL('https://ccmixter.org/api/query');
      url.search = new URLSearchParams({ f: 'json', reqtags: 'instrumental', lic: 'by', search: term, limit: '5' }).toString();
      const tracks = [];
      // The legacy API emits oversized response headers on large pages. Read small bounded pages.
      for (let page = 0; page < 3; page++) {
        if (page) url.searchParams.set('offset', String(page * 5));
        try {
          const result = await readCatalog(url.href, 'ccmixter', options(signal));
          if (!Array.isArray(result.data) || result.data.length > 5) throw fail('LIBRARY_INVALID_CATALOG');
          tracks.push(...result.data.map(parseCcmixter).filter(Boolean));
          if (result.data.length < 5) break;
        } catch (e) { if (!page) throw e; tracks.partial = true; break; }
      }
      return tracks;
    })));
  }
  async function authorLicense(source, signal, fresh = false) {
    return cached(source + ':license', async () => {
      const url = source === 'audionautix' ? 'https://audionautix.com/creative-commons-music' : 'https://soundimage.org/sample-page/';
      const result = await readCatalog(url, source, { ...options(signal), format: 'html' });
      const valid = source === 'audionautix' ? /creativecommons\.org\/licenses\/by\/4\.0\//i.test(result.data)
        : /Soundimage International Public License/i.test(result.data) && /Share Adapted Material/i.test(result.data);
      if (!valid) throw fail('LIBRARY_LICENSE_UNAVAILABLE', 422, '官方许可信息已变化，请到曲库官网核对。');
      return true;
    }, fresh);
  }
  async function audionautix(signal, genre = 'soundtrack', fresh = false) {
    await authorLicense('audionautix', signal, fresh);
    return cached('audionautix:' + genre, async () => {
      const result = await readCatalog('https://audionautix.com/', 'audionautix', { ...options(signal), format: 'html',
        form: new URLSearchParams({ action: 'search', hptrack: '', genre: AUDIONAUTIX_GENRES[genre], tsearch: '' }).toString() });
      const tracks = parseAudionautix(result.data, genre);
      if (!tracks.length) throw fail('LIBRARY_INVALID_CATALOG');
      return tracks;
    }, fresh);
  }
  function audionautixGenre(profile) {
    const joined = profile.concepts.map(c => c[0]).join(' ') + ' ' + profile.words.join(' ');
    if (/武侠|东方|chinese|asian|ethnic/i.test(joined)) return 'ethnic';
    if (/日式|热血|rock|guitar/i.test(joined)) return 'hard-rock';
    if (/电子|科技|electronic|dance/i.test(joined)) return 'electronic';
    if (/宁静|ambient|meditat/i.test(joined)) return 'meditative';
    if (/jazz/i.test(joined)) return 'jazz';
    if (/温暖|治愈|acoustic/i.test(joined)) return 'acoustic';
    return 'soundtrack';
  }
  async function soundimageSearch(profile, signal) {
    await authorLicense('soundimage', signal);
    return collectSearches(profile.searchTerms.map(term => cached('soundimage:' + term, async () => {
      const url = new URL('https://soundimage.org/wp-json/wp/v2/pages');
      url.search = new URLSearchParams({ per_page: '8', search: term, orderby: 'relevance', _fields: 'id,link,title,content' }).toString();
      const result = await readCatalog(url.href, 'soundimage', options(signal));
      if (!Array.isArray(result.data) || result.data.length > 8) throw fail('LIBRARY_INVALID_CATALOG');
      return result.data.flatMap(parseSoundimage);
    })));
  }
  async function search(body, { signal } = {}) {
    const input = searchInput(body);
    const searchKey = JSON.stringify([input.query, input.style || '', input.duration || null, input.sources]);
    function page(snapshot, cursor) {
      const tracks = snapshot.ordered.slice(input.offset, input.offset + input.limit);
      return { tracks, sources: snapshot.sources, status: snapshot.status, warnings: snapshot.warnings, cursor,
        totalMatches: snapshot.ordered.length, offset: input.offset,
        nextOffset: input.offset + tracks.length < snapshot.ordered.length ? input.offset + tracks.length : null };
    }
    if (input.offset > 0) {
      stopped(signal);
      const snapshot = searches.get(input.cursor);
      if (!snapshot || snapshot.until <= now() || snapshot.searchKey !== searchKey) throw fail('LIBRARY_PAGE_EXPIRED', 409, '这次搜索结果已过期，请点击“找配乐”重新搜索。');
      return page(snapshot, input.cursor);
    }
    return deadline(signal, Math.min(TIMEOUT_MS, timeoutMs), async innerSignal => {
      const profile = queryProfile(input);
      const loaders = { incompetech: s => incompetech(s), 'scott-buckley': s => scottSearch(profile, s),
        ccmixter: s => ccmixterSearch(profile, s), audionautix: s => audionautix(s, audionautixGenre(profile)), soundimage: s => soundimageSearch(profile, s) };
      const results = await Promise.allSettled(input.sources.map(id => deadline(innerSignal, Math.min(timeoutMs, 19000), loaders[id])));
      stopped(innerSignal);
      const sources = input.sources.map((id, index) => ({ id, name: SOURCES[id].name, url: SOURCES[id].url,
        status: results[index].status === 'fulfilled' ? results[index].value.partial ? 'partial' : 'ok' : 'unavailable', trackCount: results[index].status === 'fulfilled' ? results[index].value.length : 0 }));
      const matched = results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
        .map(track => rank(track, profile, input.duration)).filter(track => track.score > 0)
        .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
      const leads = input.sources.map(id => matched.find(track => track.source === id)).filter(Boolean)
        .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
      const leadKeys = new Set(leads.map(track => `${track.source}:${track.id}`));
      const ordered = leads.concat(matched.filter(track => !leadKeys.has(`${track.source}:${track.id}`)));
      const warnings = sources.filter(source => source.status !== 'ok').map(source => source.name + (source.status === 'partial' ? ' 部分检索未完成，已保留读取成功的曲目。' : ' 暂不可用，本次未包含该来源。'));
      warnings.push('按官方目录的风格、配器和情绪元数据筛选；不含明确标注人声的条目，实际契合程度需试听。');
      if (!matched.length && sources.some(source => source.status === 'ok')) warnings.push('没有找到符合当前关键词的曲目，可调整风格词或浏览更多网站。');
      const successes = sources.filter(source => source.status !== 'unavailable').length;
      const snapshot = { ordered, sources, status: sources.every(s => s.status === 'ok') ? 'ok' : successes ? 'partial' : 'unavailable', warnings, searchKey, until: now() + CACHE_MS };
      const cursor = randomBytes(16).toString('hex');
      if (searches.size >= 8) searches.delete(searches.keys().next().value);
      searches.set(cursor, snapshot);
      return page(snapshot, cursor);
    });
  }
  async function audio(body, { signal } = {}) {
    const input = audioInput(body);
    return deadline(signal, Math.min(AUDIO_TIMEOUT_MS, audioTimeoutMs), async innerSignal => {
      let track;
      if (input.source === 'incompetech') track = (await incompetech(innerSignal, true)).find(item => item.id === input.id);
      else if (input.source === 'scott-buckley') {
        const result = await readCatalog(SCOTT_API + '/' + input.id + '?_fields=' + SCOTT_FIELDS, 'scott-buckley', options(innerSignal));
        if (String(result.data?.id) === input.id) track = parseScott(result.data);
      } else if (input.source === 'ccmixter') {
        const url = 'https://ccmixter.org/api/query?' + new URLSearchParams({ f: 'json', dataview: 'info', ids: input.id, limit: '1' });
        const result = await readCatalog(url, 'ccmixter', options(innerSignal));
        if (Array.isArray(result.data) && result.data.length === 1 && String(result.data[0]?.upload_id) === input.id) track = parseCcmixter(result.data[0]);
      } else if (input.source === 'audionautix') {
        const genre = Object.keys(AUDIONAUTIX_GENRES).find(g => input.id.startsWith(g + '-'));
        track = (await audionautix(innerSignal, genre, true)).find(t => t.id === input.id);
      }
      else if (input.source === 'soundimage') {
        await authorLicense('soundimage', innerSignal, true);
        const pageId = input.id.split('-')[0];
        const result = await readCatalog(`https://soundimage.org/wp-json/wp/v2/pages/${pageId}?_fields=id,link,title,content`, 'soundimage', options(innerSignal));
        if (String(result.data?.id) === pageId) track = parseSoundimage(result.data).find(t => t.id === input.id);
      }
      if (!track) throw fail('LIBRARY_TRACK_UNAVAILABLE', 404, '官方曲库已无此符合筛选条件的下载，请重新搜索。');
      const result = await readAudio(track.audioUrl, input.source, { lookup, audioRequest, signal: innerSignal });
      return { ...result, track, sha256: sha(result.bytes) };
    });
  }
  return { search, audio };
}

async function readBody(request) {
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw fail('INVALID_INPUT', 400);
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > BODY_LIMIT)) throw fail('BODY_TOO_LARGE', 413);
  const reader = request.body?.getReader();
  if (!reader) throw fail('INVALID_INPUT', 400);
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const { value, done } = await abortable(reader.read(), request.signal);
      if (done) break;
      size += value.byteLength;
      if (size > BODY_LIMIT) { await reader.cancel(); throw fail('BODY_TOO_LARGE', 413); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail('INVALID_INPUT', 400); }
}
function createHandlers(options = {}) {
  const library = createMusicLibrary(options);
  const active = { search: 0, audio: 0 };
  const handler = kind => async request => {
    let entered = false;
    try {
      if (request.method !== 'POST') throw fail('METHOD_NOT_ALLOWED', 405);
      if (request.headers.get('origin') !== new URL(request.url).origin || request.headers.get('sec-fetch-site') !== 'same-origin') throw fail('ORIGIN_REJECTED', 403, '仅允许从当前工具页面访问曲库。');
      if (active[kind] >= 2) throw fail('LIBRARY_BUSY', 429, '曲库请求较多，请等待当前请求完成。');
      active[kind]++; entered = true;
      const body = await readBody(request);
      const result = await library[kind](body, { signal: request.signal });
      const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (kind === 'search') return Response.json(result, { headers });
      return new Response(result.bytes, { headers: { ...headers,
        'Content-Type': result.contentType, 'Content-Length': String(result.bytes.length),
        'X-Reference-Name': encodeURIComponent(result.track.title),
        'X-Music-Library-Track': encodeURIComponent(JSON.stringify(result.track)),
        'X-Music-Library-Sha256': result.sha256,
      } });
    } catch (error) {
      const safe = error instanceof LibraryError ? error : fail('LIBRARY_UNAVAILABLE');
      return Response.json({ error: safe.message, code: safe.code }, { status: safe.status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    } finally { if (entered) active[kind]--; }
  };
  return { SEARCH: handler('search'), AUDIO: handler('audio') };
}
module.exports = { ...createHandlers(), createHandlers, createMusicLibrary, requestCatalogPinned, requestAudioPinned, officialUrl,
  parseIncompetech, parseScott, parseCcmixter, parseAudionautix, parseSoundimage, queryProfile, rank, JSON_LIMIT, AUDIO_CHUNK, SOURCES };
