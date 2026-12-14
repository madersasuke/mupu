'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createHash } = require('node:crypto');
const { createHandlers, createMusicLibrary, requestCatalogPinned, requestAudioPinned, officialUrl, parseIncompetech, parseScott, queryProfile, rank, JSON_LIMIT, AUDIO_CHUNK } = require('../src/music-library.cjs');
const { validatePublicUrl, AUDIO_LIMIT } = require('../src/music-reference.cjs');

const publicLookup = async () => [{ address: '93.184.215.14', family: 4 }];
const pieces = [
  { title: 'Iron Field', filename: 'Iron Field.mp3', length: '00:02:31', instruments: 'Brass, Drums, Low Strings', genre: '1', collection: '1', bpm: '92', feel: 'Dark, Militaristic, Solemn', description: 'An orchestral battle march with tense brass.', isrc: 'USUAN2600004' },
  { title: 'The Light', filename: 'The Light.mp3', length: '00:04:00', instruments: 'Piano', genre: '2', feel: 'Happy, Playful', description: 'Bright cheerful comedy.' },
  { title: 'Vocal Battle', filename: 'Vocal Battle.mp3', length: '00:03:00', instruments: 'Choir, Brass', genre: '1', feel: 'Epic', description: 'Militaristic battle song.' },
  { title: 'No Vocals', filename: 'No Vocals.mp3', length: '00:03:00', instruments: 'Piano', genre: '2', feel: 'Gentle', description: 'Peaceful acoustic piano, no vocals.' },
];
const genres = [{ id: 1, genre: 'Orchestral' }, { id: 2, genre: 'Acoustic' }];
const collections = [{ id: 1, collection_name: 'Cinematic', collection_category: 'Film' }];
const post = {
  id: 136, link: 'https://www.scottbuckley.com.au/library/legionnaire/', title: { rendered: 'Legionnaire &amp; Brass' },
  excerpt: { rendered: '<p>A broad, burly orchestral track featuring bold brass and epic drums.</p>' },
  content: { rendered: '<p>Orchestral music.</p><a href="http://www.scottbuckley.com.au/wp-content/audio/sb_legionnaire.mp3">MP3</a><a href="http://creativecommons.org/licenses/by/4.0/">License</a><pre>Legionnaire by Scott Buckley — CC BY 4.0. www.scottbuckley.com.au</pre>' },
  class_list: ['post-136', 'genre-orchestral', 'mood-militaristic', 'mood-epic', 'instrumentation-brass', 'instrumentation-drums-epic'],
};
const mp3 = Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00verified-mp3-fixture');
const jsonResponse = (data, headers = {}) => ({ status: 200, headers: { 'content-type': 'application/json; charset=UTF-8', ...headers }, body: Buffer.from(JSON.stringify(data)) });
const audioResponse = () => ({ status: 200, headers: { 'content-type': 'audio/mpeg' }, body: mp3 });
function transport({ catalogPieces = pieces, scottPost = post, onRequest = () => {}, failSource } = {}) {
  return async target => {
    onRequest(target);
    if (target.hostname === failSource) throw new Error('unavailable');
    const path = target.url.pathname;
    if (path.endsWith('/pieces.json')) return jsonResponse(catalogPieces);
    if (path.endsWith('/genre.json')) return jsonResponse(genres);
    if (path.endsWith('/collections.json')) return jsonResponse(collections);
    if (/\/posts\/\d+$/.test(path)) return jsonResponse(scottPost);
    return jsonResponse([scottPost], { 'x-wp-totalpages': '1' });
  };
}
const origin = 'http://127.0.0.1:9911';
function request(kind, body, headers = {}, signal) {
  return new Request(origin + '/api/music/library/' + kind, { method: 'POST', signal,
    headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body) });
}

test('real catalog shapes decode genre/collection IDs, duration and vocal exclusions', () => {
  const tracks = parseIncompetech(pieces, genres, collections);
  assert.equal(tracks.length, 3);
  assert.equal(tracks[0].durationSeconds, 151);
  assert.equal(tracks[0].bpm, 92);
  assert.ok(tracks[0].tags.includes('Orchestral'));
  assert.ok(tracks[0].tags.includes('Cinematic'));
  assert.equal(tracks[0].audioUrl, 'https://incompetech.com/music/royalty-free/mp3-royaltyfree/Iron%20Field.mp3');
  assert.equal(tracks[0].license.requiresAttribution, true);
  assert.equal(tracks[0].license.url, 'https://creativecommons.org/licenses/by/4.0/');
  assert.ok(tracks.some(t => t.title === 'No Vocals'));
  for (const instruments of ['Voices', 'Chanting', 'Chants', 'Vox', 'Choral', 'Singer']) assert.equal(parseIncompetech([{ ...pieces[0], instruments }], genres, collections).length, 0);
  for (const filename of ['../evil.mp3', 'sub/song.mp3', 'song%2fsecret.mp3', 'x\\y.mp3', 'song.mp3\r\n']) assert.equal(parseIncompetech([{ ...pieces[0], filename }], genres, collections).length, 0);
});

test('Scott uses author taxonomy, published audio and explicit CC BY license without guessing duration', () => {
  const track = parseScott(post);
  assert.equal(track.title, 'Legionnaire & Brass');
  assert.equal(track.audioUrl, 'https://www.scottbuckley.com.au/wp-content/audio/sb_legionnaire.mp3');
  assert.equal(track.durationSeconds, null); assert.equal(track.bpm, null);
  assert.ok(track.tags.includes('militaristic'));
  assert.equal(track.license.attribution, 'Legionnaire by Scott Buckley — CC BY 4.0. www.scottbuckley.com.au');
  assert.equal(parseScott({ ...post, class_list: [...post.class_list, 'instrumentation-choir'] }), null);
  assert.equal(parseScott({ ...post, content: { rendered: post.content.rendered.replace('creativecommons.org/licenses/by/4.0/', 'creativecommons.org/licenses/by-nc/4.0/') } }), null);
  assert.equal(parseScott({ ...post, content: { protected: true, rendered: post.content.rendered } }), null);
  assert.equal(parseScott({ ...post, content: { rendered: post.content.rendered.replace('www.scottbuckley.com.au/wp-content/audio', 'evil.example/audio') } }), null);
  assert.equal(parseScott({ ...post, link: 'https://evil.example/legionnaire/' }), null);
});

test('Chinese requests match musical metadata and solemn style penalizes cheerful tracks', () => {
  const tracks = parseIncompetech(pieces, genres, collections);
  const profile = queryProfile({ query: '三国肃杀战场，纯音乐', style: '庄严的管弦乐' });
  const match = rank(tracks[0], profile, 60);
  assert.ok(match.score > rank(tracks[1], profile, 60).score);
  assert.ok(match.matchReasons.some(reason => reason.includes('战场')));
  assert.ok(!tracks[0].title.includes('三国'));
  for (const query of ['武侠古风', '魔法幻想', '日式热血', '治愈温暖', '科技未来']) assert.ok(queryProfile({ query }).concepts.length > 0, query);
  assert.equal(rank(tracks[1], queryProfile({ query: '完全未知风格' }), 60).score, 0, 'duration alone cannot fabricate a semantic match');
});

test('search combines dynamic official results, limits output and reports failed source honestly', async () => {
  const seen = [];
  const library = createMusicLibrary({ lookup: publicLookup, catalogRequest: transport({ onRequest: target => seen.push(target.url.href) }) });
  const result = await library.search({ query: '三国肃杀战场', duration: 60, sources: ['incompetech', 'scott-buckley'] });
  assert.equal(result.status, 'ok');
  assert.equal(result.sources.length, 2);
  assert.ok(result.tracks.some(track => track.source === 'scott-buckley'));
  assert.ok(result.tracks.some(track => track.source === 'incompetech'));
  assert.ok(result.tracks.length <= 24);
  assert.ok(result.tracks.every(track => track.license.name === 'CC BY 4.0'));
  assert.ok(seen.some(url => url.includes('search=militaristic')));
  const count = seen.length;
  await library.search({ query: '三国肃杀战场', duration: 60, sources: ['incompetech', 'scott-buckley'] });
  assert.equal(seen.length, count, 'search cache avoids repeated full catalog reads');
  const partial = await createMusicLibrary({ lookup: publicLookup, catalogRequest: transport({ failSource: 'www.scottbuckley.com.au' }) }).search({ query: '三国战场', sources: ['incompetech', 'scott-buckley'] });
  assert.equal(partial.status, 'partial');
  assert.equal(partial.sources[1].status, 'unavailable');
  assert.ok(partial.warnings.some(w => w.includes('Scott Buckley')));
});

test('official URL whitelist rejects foreign hosts, credentials, path traversal and downgrade', () => {
  for (const value of ['http://incompetech.com/music/royalty-free/pieces.json', 'https://incompetech.com.evil.example/music/royalty-free/pieces.json', 'https://u:p@incompetech.com/music/royalty-free/pieces.json', 'https://incompetech.com:444/music/royalty-free/pieces.json', 'https://incompetech.com/secret', 'https://incompetech.com/music/royalty-free/pieces.json#x']) assert.throws(() => officialUrl(value, 'incompetech', 'catalog'));
  for (const value of ['https://incompetech.com/music/royalty-free/mp3-royaltyfree/%2Fsecret.mp3', 'https://incompetech.com/music/royalty-free/mp3-royaltyfree/%252fsecret.mp3', 'https://incompetech.com/music/royalty-free/mp3-royaltyfree/a.mp3?url=https://internal']) assert.throws(() => officialUrl(value, 'incompetech', 'audio'));
});

test('catalog redirect never reaches other origins, downgrade or a private rebound socket', async () => {
  for (const location of ['https://127.0.0.1/secret', 'https://evil.example/music/royalty-free/pieces.json', 'http://incompetech.com/music/royalty-free/pieces.json']) {
    let called = 0;
    const library = createMusicLibrary({ lookup: publicLookup, catalogRequest: async () => { called++; return { status: 302, headers: { location }, body: Buffer.alloc(0) }; } });
    await assert.rejects(library.audio({ source: 'scott-buckley', id: '136' }), { code: 'LIBRARY_URL_BLOCKED' });
    assert.equal(called, 1);
  }
  let lookups = 0, sockets = 0;
  const library = createMusicLibrary({ lookup: async () => ++lookups === 1 ? publicLookup() : [{ address: '127.0.0.1', family: 4 }],
    catalogRequest: async () => { sockets++; return { status: 302, headers: { location: '/library/wp-json/wp/v2/posts/136?next=1' }, body: Buffer.alloc(0) }; } });
  await assert.rejects(library.audio({ source: 'scott-buckley', id: '136' }), { code: 'REFERENCE_ADDRESS_BLOCKED' });
  assert.equal(sockets, 1);
});

test('catalog HTTPS pins verified IP, uses TLS hostname and does not forward secrets', async () => {
  const original = https.request;
  let passed;
  https.request = (options, callback) => {
    passed = options;
    const req = new EventEmitter();
    req.end = () => { const response = new PassThrough(); response.statusCode = 200; response.headers = { 'content-type': 'application/json' }; callback(response); response.end('[]'); };
    return req;
  };
  try {
    const target = await validatePublicUrl('https://incompetech.com/music/royalty-free/pieces.json', { lookup: publicLookup });
    assert.equal((await requestCatalogPinned(target)).status, 200);
    assert.equal(passed.servername, 'incompetech.com'); assert.equal(passed.agent, false);
    assert.deepEqual(Object.keys(passed.headers).sort(), ['Accept', 'Accept-Encoding', 'User-Agent'].sort());
    await new Promise((resolve, reject) => passed.lookup('incompetech.com', { all: true }, (error, records) => { if (error) return reject(error); assert.deepEqual(records, target.addresses); resolve(); }));
  } finally { https.request = original; }
});

test('catalog type, size and redirect-count limits are enforced before parsing', async () => {
  const cases = [
    { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('[]') },
    { status: 200, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }, body: Buffer.from('[]') },
    { status: 200, headers: { 'content-type': 'application/json', 'content-length': String(JSON_LIMIT + 1) }, body: Buffer.from('[]') },
    { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.alloc(JSON_LIMIT + 1) },
    { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from('{') },
  ];
  for (const response of cases) await assert.rejects(createMusicLibrary({ lookup: publicLookup, catalogRequest: async () => response }).audio({ id: '136', source: 'scott-buckley' }));
  let count = 0;
  await assert.rejects(createMusicLibrary({ lookup: publicLookup, catalogRequest: async () => { count++; return { status: 302, headers: { location: '/library/wp-json/wp/v2/posts/136' } }; } }).audio({ id: '136', source: 'scott-buckley' }));
  assert.equal(count, 4);
});

test('audio accepts only source/id, rechecks fresh catalog, and returns bytes with canonical attribution', async () => {
  let available = true, catalogCalls = 0, audioCalls = 0;
  const handlers = createHandlers({ lookup: publicLookup,
    catalogRequest: async target => { catalogCalls++; return transport({ catalogPieces: available ? pieces : [] })(target); },
    audioRequest: async target => { audioCalls++; assert.equal(target.hostname, 'incompetech.com'); return audioResponse(); },
  });
  const search = await (await handlers.SEARCH(request('search', { query: '三国战场' }))).json();
  const track = search.tracks.find(t => t.source === 'incompetech');
  const before = catalogCalls;
  const response = await handlers.AUDIO(request('audio', { id: track.id, source: track.source }));
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'audio/mpeg');
  assert.equal(response.headers.get('x-music-library-sha256'), createHash('sha256').update(mp3).digest('hex'));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), mp3);
  assert.equal(JSON.parse(decodeURIComponent(response.headers.get('x-music-library-track'))).license.requiresAttribution, true);
  assert.equal(catalogCalls, before + 3, 'download rechecks full authoritative directory rather than trusting search cache');
  available = false;
  const removed = await handlers.AUDIO(request('audio', { id: track.id, source: track.source }));
  assert.equal(removed.status, 404); assert.equal(audioCalls, 1);
});

test('audio revalidates author ID, license and instrumental metadata before fetching', async () => {
  for (const replacement of [{ ...post, id: 137 }, { ...post, content: { rendered: '' } }, { ...post, class_list: ['instrumentation-choir'] }]) {
    let calls = 0;
    const library = createMusicLibrary({ lookup: publicLookup, catalogRequest: transport({ scottPost: replacement }), audioRequest: async () => { calls++; return audioResponse(); } });
    await assert.rejects(library.audio({ id: '136', source: 'scott-buckley' }), { code: 'LIBRARY_TRACK_UNAVAILABLE' });
    assert.equal(calls, 0);
  }
});

test('audio redirects remain in same author origin and MP3 paths; HTML cannot initiate extra fetches', async () => {
  for (const response of [
    { status: 302, headers: { location: 'https://evil.example/song.mp3' }, body: Buffer.alloc(0) },
    { status: 302, headers: { location: 'https://www.scottbuckley.com.au/private/secret.mp3' }, body: Buffer.alloc(0) },
    { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<meta property="og:audio" content="https://evil.example/song.mp3">') },
    { status: 200, headers: { 'content-type': 'audio/mpeg' }, body: Buffer.from('<html>not audio</html>') },
  ]) {
    let calls = 0;
    const library = createMusicLibrary({ lookup: publicLookup, catalogRequest: transport(), audioRequest: async () => { calls++; return response; } });
    await assert.rejects(library.audio({ id: '136', source: 'scott-buckley' }));
    assert.equal(calls, 1);
  }
});

test('audio enforces 25 MiB, rejects compressed content and rechecks DNS immediately before socket', async () => {
  for (const response of [
    { ...audioResponse(), headers: { 'content-type': 'audio/mpeg', 'content-length': String(AUDIO_LIMIT + 1) } },
    { ...audioResponse(), body: Buffer.alloc(AUDIO_LIMIT + 1) },
    { ...audioResponse(), headers: { 'content-type': 'audio/mpeg', 'content-encoding': 'gzip' } },
  ]) await assert.rejects(createMusicLibrary({ lookup: publicLookup, catalogRequest: transport(), audioRequest: async () => response }).audio({ id: '136', source: 'scott-buckley' }));
  let lookups = 0, sockets = 0;
  const library = createMusicLibrary({ lookup: async () => ++lookups === 1 ? publicLookup() : [{ address: '127.0.0.1', family: 4 }], catalogRequest: transport(),
    audioRequest: async () => { sockets++; return audioResponse(); } });
  await assert.rejects(library.audio({ id: '136', source: 'scott-buckley' }), { code: 'REFERENCE_ADDRESS_BLOCKED' });
  assert.equal(sockets, 0);
});

test('bounded ranges reconstruct exact ordered audio with at most three concurrent sockets', async () => {
  const bytes = Buffer.alloc(AUDIO_CHUNK * 4 + 91);
  for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
  let active = 0, maximum = 0, calls = 0;
  const result = await requestAudioPinned({}, {}, async (target, options) => {
    calls++; active++; maximum = Math.max(active, maximum);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    const { start, end: requested } = options.range, end = Math.min(requested, bytes.length - 1);
    assert.equal(options.ifRange, start ? '"original-v1"' : undefined);
    return { status: 206, headers: { 'content-type': 'audio/mpeg', 'content-range': `bytes ${start}-${end}/${bytes.length}`, etag: '"original-v1"' }, body: bytes.subarray(start, end + 1) };
  });
  assert.equal(result.status, 200); assert.equal(calls, 5); assert.ok(maximum <= 3);
  assert.deepEqual(result.body, bytes);
  assert.equal(result.headers['content-length'], String(bytes.length));
});

test('ranges reject changed versions, mismatched totals, missing bytes and partial redirects', async () => {
  for (const bad of ['version', 'total', 'bytes', 'redirect', 'missing-validator', 'oversized']) {
    const total = AUDIO_CHUNK + 17;
    await assert.rejects(requestAudioPinned({}, {}, async (target, { range: { start, end: requested } }) => {
      const end = Math.min(requested, total - 1);
      const response = { status: 206, headers: { 'content-type': 'audio/mpeg', 'content-range': `bytes ${start}-${end}/${total}`, etag: '"v1"' }, body: Buffer.alloc(end - start + 1) };
      if (bad === 'missing-validator') delete response.headers.etag;
      if (bad === 'oversized') response.headers['content-range'] = `bytes 0-${end}/${AUDIO_LIMIT + 1}`;
      if (start && bad === 'version') response.headers.etag = '"v2"';
      if (start && bad === 'total') response.headers['content-range'] = `bytes ${start}-${end}/${total + 1}`;
      if (start && bad === 'bytes') response.body = Buffer.alloc(1);
      if (start && bad === 'redirect') { response.status = 302; response.headers.location = 'https://evil.example/file.mp3'; }
      return response;
    }), undefined, bad);
  }
  const complete = audioResponse();
  assert.equal(await requestAudioPinned({}, {}, async () => complete), complete, 'a complete bounded 200 response remains supported');
});

test('route rejects cross-origin, malformed, oversized and arbitrary URL requests before network', async () => {
  let calls = 0;
  const handlers = createHandlers({ lookup: publicLookup, catalogRequest: async () => { calls++; return jsonResponse([]); } });
  for (const headers of [{ Origin: 'https://evil.example' }, { Origin: '' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': '' }]) assert.equal((await handlers.SEARCH(request('search', { query: '三国' }, headers))).status, 403);
  for (const body of ['{', 'x'.repeat(8193), { query: '', url: 'https://127.0.0.1/' }, { query: 'a', duration: -1 }, { query: 'a', headers: {} }]) assert.ok((await handlers.SEARCH(request('search', body))).status >= 400);
  for (const body of [{ id: '136', source: 'scott-buckley', url: 'https://evil.example/a.mp3' }, { id: '136', source: '__proto__' }, { id: '../136', source: 'scott-buckley' }, { id: '136', source: 'unknown' }]) assert.equal((await handlers.AUDIO(request('audio', body))).status, 400);
  assert.equal(calls, 0);
});

test('overall deadline covers stalled DNS; client cancellation stops work', async () => {
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const library = createMusicLibrary({ timeoutMs: 10, lookup: () => new Promise(() => {}), catalogRequest: transport() });
    await assert.rejects(library.search({ query: '三国' }), { code: 'LIBRARY_TIMEOUT' });
    await assert.rejects(createMusicLibrary({ audioTimeoutMs: 10, lookup: () => new Promise(() => {}), catalogRequest: transport() }).audio({ id: '136', source: 'scott-buckley' }), { code: 'LIBRARY_TIMEOUT' });
    const controller = new AbortController(); controller.abort();
    await assert.rejects(library.search({ query: '三国' }, { signal: controller.signal }), { code: 'LIBRARY_ABORTED' });
  } finally { clearTimeout(keepAlive); }
});

test('concurrent network requests are bounded and cancellation releases route slots', async () => {
  const handlers = createHandlers({ lookup: () => new Promise(() => {}), catalogRequest: transport() });
  const a = new AbortController(), b = new AbortController();
  const first = handlers.SEARCH(request('search', { query: '三国' }, {}, a.signal));
  const second = handlers.SEARCH(request('search', { query: '幻想' }, {}, b.signal));
  const third = await handlers.SEARCH(request('search', { query: '日式' }));
  assert.equal(third.status, 429);
  a.abort(); b.abort();
  assert.equal((await first).status, 499); assert.equal((await second).status, 499);
});

test('compiled desktop API exposes only POST library routes and preserves origin/input checks', async () => {
  const { createServer } = require('node:http');
  const { once } = require('node:events');
  const { handleApi } = require('../dist/api.cjs');
  let address;
  const server = createServer(async (req, res) => { if (!await handleApi(req, res, address)) { res.writeHead(404); res.end(); } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  address = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const kind of ['search', 'audio']) {
      const url = address + '/api/music/library/' + kind;
      assert.equal((await fetch(url)).status, 405);
      assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
      const validOrigin = await fetch(url, { method: 'POST', headers: { Origin: address, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(validOrigin.status, 400);
      assert.equal((await validOrigin.json()).code, 'INVALID_INPUT');
    }
  } finally { await new Promise(resolve => server.close(resolve)); }
});
