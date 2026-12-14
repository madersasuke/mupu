'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createPostHandler, validatePublicUrl, isPublicAddress, parseHtmlAudio, requestPinned, downloadPublicReference, downloadGeneratedAudio, AUDIO_LIMIT, HTML_LIMIT } = require('../src/music-reference.cjs');

const publicLookup = async () => [{ address: '93.184.215.14', family: 4 }];
const wav = Buffer.from('524946462400000057415645666d7420100000000100010044ac000088580100020010006461746100000000', 'hex');
const audioResponse = (body = wav, type = 'audio/wav') => ({ status: 200, headers: { 'content-type': type }, body });
const htmlResponse = html => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(html) });
const origin = 'http://127.0.0.1:9911';
function request(body = { url: 'https://music.example.com/sample.wav' }, headers = {}) {
  return new Request(`${origin}/api/music/reference`, { method: 'POST', headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
}

test('rejects private, loopback, mapped, documentation, multicast and transition addresses', () => {
  for (const ip of ['0.0.0.0', '127.0.0.1', '127.0.0.1', '100.64.1.2', '169.254.3.4', '172.16.0.2', '192.168.1.2', '192.0.0.9', '192.0.2.3', '192.88.99.1', '198.18.0.1', '198.51.100.5', '203.0.113.1', '224.1.1.1', '255.255.255.255', '::', '::1', 'fc00::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:808:808', '2001:db8::1', '2001::1', '2002:0808:0808::1', '3fff::1']) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ['8.8.8.8', '93.184.215.14', '1.1.1.1', '2001:4860:4860::8888', '2606:4700:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
});

test('blocks malformed and internal URLs before DNS or sockets', async () => {
  let calls = 0;
  const lookup = async () => { calls++; return publicLookup(); };
  for (const url of ['http://music.example.com/a.wav', 'https://music.example.com:444/a.wav', 'https://user:secret@music.example.com/a', 'https://localhost/a', 'https://workstation/a', 'https://host.local/a', 'https://host.internal/a', 'https://host.lan/a', 'https://host.localhost/a', 'https://host.example/a', 'https://host.onion/a', 'https://music.example.com./a', 'https://music.example.com/a\n']) await assert.rejects(validatePublicUrl(url, { lookup }));
  assert.equal(calls, 0);
  for (const url of ['https://127.1/a', 'https://2130706433/a', 'https://0x7f000001/a', 'https://[::1]/a', 'https://[::ffff:7f00:1]/a']) await assert.rejects(validatePublicUrl(url, { lookup }), { code: 'REFERENCE_ADDRESS_BLOCKED' });
  assert.equal(calls, 0);
});

test('rejects DNS answers containing even one non-public record', async () => {
  for (const records of [[], [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }], [{ address: '8.8.8.8', family: 4 }, { address: '::1', family: 6 }], [{ address: '8.8.8.8', family: 6 }]]) await assert.rejects(validatePublicUrl('https://music.example.com/a', { lookup: async () => records }), { code: 'REFERENCE_ADDRESS_BLOCKED' });
  const checked = await validatePublicUrl('https://music.example.com/a', { lookup: publicLookup });
  assert.deepEqual(checked.addresses, [{ address: '93.184.215.14', family: 4 }]);
});

test('pinned HTTPS uses checked address, TLS hostname and static credential-free headers', async () => {
  const original = https.request;
  let options;
  https.request = (passed, callback) => {
    options = passed;
    const req = new EventEmitter();
    req.end = () => {
      const response = new PassThrough();
      response.statusCode = 200;
      response.headers = { 'content-type': 'audio/wav' };
      callback(response);
      response.end(wav);
    };
    return req;
  };
  try {
    const target = await validatePublicUrl('https://music.example.com/sample.wav?signature=secret', { lookup: publicLookup });
    const response = await requestPinned(target);
    assert.equal(response.status, 200);
    assert.equal(options.hostname, 'music.example.com');
    assert.equal(options.servername, 'music.example.com');
    assert.equal(options.agent, false);
    assert.equal(options.port, 443);
    assert.deepEqual(Object.keys(options.headers).sort(), ['Accept', 'Accept-Encoding', 'User-Agent'].sort());
    assert.equal(options.headers.Authorization, undefined);
    await new Promise((resolve, reject) => options.lookup('music.example.com', {}, (error, address, family) => { if (error) return reject(error); assert.equal(address, '93.184.215.14'); assert.equal(family, 4); resolve(); }));
    await new Promise((resolve, reject) => options.lookup('music.example.com', { all: true }, (error, addresses) => { if (error) return reject(error); assert.deepEqual(addresses, target.addresses); resolve(); }));
  } finally { https.request = original; }
});

test('direct audio is returned with canonical type and filename without query', async () => {
  const result = await downloadPublicReference('https://music.example.com/%E5%8F%82%E8%80%83.wav?token=never-return', { lookup: publicLookup, request: async () => audioResponse(wav, 'audio/x-wav') });
  assert.equal(result.contentType, 'audio/wav');
  assert.equal(result.name, '参考.wav');
  assert.deepEqual(result.bytes, wav);
});

test('every redirect is checked, and a private redirected host is never requested', async () => {
  const called = [];
  await assert.rejects(downloadPublicReference('https://music.example.com/song', {
    lookup: publicLookup,
    request: async target => { called.push(target.url.href); return { status: 302, headers: { location: 'https://127.0.0.1/secret' }, body: Buffer.alloc(0) }; },
  }), { code: 'REFERENCE_ADDRESS_BLOCKED' });
  assert.deepEqual(called, ['https://music.example.com/song']);
  let dnsCalls = 0;
  await assert.rejects(downloadPublicReference('https://music.example.com/song', {
    lookup: async () => ++dnsCalls === 1 ? publicLookup() : [{ address: '127.0.0.1', family: 4 }],
    request: async () => ({ status: 302, headers: { location: '/redirected' }, body: Buffer.alloc(0) }),
  }), { code: 'REFERENCE_ADDRESS_BLOCKED' });
  assert.equal(dnsCalls, 2);
});

test('supports at most three HTTPS redirects and refuses HTTP downgrade', async () => {
  let calls = 0;
  await assert.rejects(downloadPublicReference('https://music.example.com/song', { lookup: publicLookup, request: async () => { calls++; return { status: 302, headers: { location: '/again' }, body: Buffer.alloc(0) }; } }), { code: 'REFERENCE_UNAVAILABLE' });
  assert.equal(calls, 4);
  await assert.rejects(downloadPublicReference('https://music.example.com/song', { lookup: publicLookup, request: async () => ({ status: 302, headers: { location: 'http://music.example.com/a' }, body: Buffer.alloc(0) }) }), { code: 'INVALID_REFERENCE_URL' });
});

test('extracts limited OG, Twitter and AudioObject links without executing scripts', () => {
  const parsed = parseHtmlAudio(`<meta content="Song &amp; Theme" property="og:title"><meta content='/first.mp3?a=1&amp;b=2' property='og:audio'><meta name="twitter:player:stream" content="https://cdn.example.com/second.flac"><script type="application/ld+json">{"@graph":[{"@type":"AudioObject","contentUrl":"/third.ogg"},{"@type":"VideoObject","contentUrl":"/not-audio.mp4"}]}</script><meta property="og:audio:url" content="/fourth.wav"><script>throw new Error('must never execute')</script>`, 'https://music.example.com/share');
  assert.equal(parsed.title, 'Song & Theme');
  assert.equal(parsed.candidates.length, 3);
  assert.deepEqual(parsed.candidates, ['https://music.example.com/first.mp3?a=1&b=2', 'https://cdn.example.com/second.flac', 'https://music.example.com/fourth.wav']);
  const ld = parseHtmlAudio('<script type="application/ld+json">{"@type":"https://schema.org/AudioObject","contentUrl":"/song.wav","name":"Theme"}</script>', 'https://music.example.com/');
  assert.deepEqual(ld.candidates, ['https://music.example.com/song.wav']);
  assert.equal(ld.title, 'Theme');
});

test('public HTML resolves actual audio and falls back across a bounded set of links', async () => {
  const calls = [];
  const result = await downloadPublicReference('https://music.example.com/share', {
    lookup: publicLookup,
    request: async target => {
      calls.push(target.url.pathname);
      if (target.url.pathname === '/share') return htmlResponse('<meta property="og:title" content="配乐参考"><meta property="og:audio" content="/bad"><meta property="og:audio:url" content="/song.wav">');
      return target.url.pathname === '/bad' ? htmlResponse('<p>not audio</p>') : audioResponse();
    },
  });
  assert.equal(result.name, '配乐参考');
  assert.equal(result.contentType, 'audio/wav');
  assert.deepEqual(calls, ['/share', '/bad', '/song.wav']);
});

test('private HTML metadata never causes a private download', async () => {
  let calls = 0;
  await assert.rejects(downloadPublicReference('https://music.example.com/share', { lookup: publicLookup, request: async () => { calls++; return htmlResponse('<meta property="og:audio" content="https://127.0.0.1/private">'); } }), { code: 'REFERENCE_AUDIO_NOT_FOUND' });
  assert.equal(calls, 1);
});

test('dynamic or login pages and arbitrary JSON do not become effective references', async () => {
  for (const response of [htmlResponse('<html><title>Login</title><script>window.audio="https://music.example.com/private.wav"</script></html>'), { status: 200, headers: { 'content-type': 'application/json' }, body: wav }, audioResponse(Buffer.from('<html>sign in</html>'))]) await assert.rejects(downloadPublicReference('https://music.example.com/share', { lookup: publicLookup, request: async () => response }));
});

test('checks audio signatures and content type compatibility', async () => {
  for (const [bytes, type, expected] of [[Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00'), 'audio/mpeg', 'audio/mpeg'], [Buffer.from('fLaCdata'), 'audio/flac', 'audio/flac'], [Buffer.from('OggSdata'), 'audio/ogg', 'audio/ogg'], [Buffer.from([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70]), 'audio/mp4', 'audio/mp4'], [Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1]), 'audio/webm', 'audio/webm'], [wav, 'application/octet-stream', 'audio/wav']]) {
    const result = await downloadPublicReference('https://music.example.com/file', { lookup: publicLookup, request: async () => audioResponse(bytes, type) });
    assert.equal(result.contentType, expected);
  }
  await assert.rejects(downloadPublicReference('https://music.example.com/file', { lookup: publicLookup, request: async () => audioResponse(wav, 'audio/mpeg') }), { code: 'UNSUPPORTED_REFERENCE' });
});

test('rejects declared and actual oversized responses and compressed bodies', async () => {
  for (const response of [audioResponse(Buffer.alloc(AUDIO_LIMIT + 1)), htmlResponse('x'.repeat(HTML_LIMIT + 1)), { ...audioResponse(), headers: { 'content-type': 'audio/wav', 'content-length': String(AUDIO_LIMIT + 1) } }]) await assert.rejects(downloadPublicReference('https://music.example.com/song', { lookup: publicLookup, request: async () => response }), { code: 'REFERENCE_TOO_LARGE' });
  await assert.rejects(downloadPublicReference('https://music.example.com/song', { lookup: publicLookup, request: async () => ({ ...audioResponse(), headers: { 'content-type': 'audio/wav', 'content-encoding': 'gzip' } }) }), { code: 'UNSUPPORTED_REFERENCE' });
});

test('overall deadline covers stalled DNS and client abort', async () => {
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(downloadPublicReference('https://music.example.com/song', { timeoutMs: 10, lookup: () => new Promise(() => {}), request: async () => audioResponse() }), { code: 'REFERENCE_TIMEOUT' });
    const controller = new AbortController(); controller.abort();
    await assert.rejects(downloadPublicReference('https://music.example.com/song', { signal: controller.signal, lookup: publicLookup, request: async () => audioResponse() }), { code: 'REFERENCE_TIMEOUT' });
  } finally { clearTimeout(keepAlive); }
});

test('route enforces exact Origin and Sec-Fetch-Site before network access', async () => {
  let calls = 0;
  const POST = createPostHandler({ lookup: publicLookup, request: async () => { calls++; return audioResponse(); } });
  for (const headers of [{ Origin: 'https://evil.example.com' }, { Origin: '' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': '' }]) {
    const response = await POST(request(undefined, headers));
    assert.equal(response.status, 403);
  }
  assert.equal(calls, 0);
});

test('route rejects oversized, malformed and extra JSON fields before network', async () => {
  let calls = 0;
  const POST = createPostHandler({ lookup: publicLookup, request: async () => { calls++; return audioResponse(); } });
  for (const body of ['x'.repeat(8193), '{', { url: 'https://music.example.com/song', headers: { Authorization: 'do-not-forward' } }, { url: 'x'.repeat(2001) }, ['https://music.example.com/song']]) assert.ok((await POST(request(body))).status >= 400);
  assert.equal((await POST(request(undefined, { 'Content-Type': 'text/plain' }))).status, 400);
  assert.equal(calls, 0);
});

test('route returns actual audio bytes with safe headers and sanitized failures', async () => {
  const POST = createPostHandler({ lookup: publicLookup, request: async () => audioResponse() });
  const success = await POST(request());
  assert.equal(success.status, 200);
  assert.equal(success.headers.get('content-type'), 'audio/wav');
  assert.equal(success.headers.get('content-length'), String(wav.length));
  assert.equal(success.headers.get('cache-control'), 'no-store');
  assert.equal(success.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(decodeURIComponent(success.headers.get('x-reference-name')), 'sample.wav');
  assert.deepEqual(Buffer.from(await success.arrayBuffer()), wav);
  const failed = createPostHandler({ lookup: publicLookup, request: async () => { throw new Error('secret https://music.example.com/song?token=private upstream message'); } });
  const response = await failed(request());
  assert.equal(response.status, 422);
  const text = await response.text();
  assert.match(text, /上传文件/);
  assert.doesNotMatch(text, /secret|token|private|upstream|music\.example/);
});

test('downloadGeneratedAudio streams large finished tracks (>25 MiB) to disk while keeping DNS/URL checks and cleaning partial files', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mupu-gen-dl-'));
  try {
    const base = path.join(dir, 'candidate-0');
    await assert.rejects(downloadGeneratedAudio('https://127.0.0.1/a.wav', base, { lookup: publicLookup }), { code: 'REFERENCE_ADDRESS_BLOCKED' });
    const size = AUDIO_LIMIT + 2 * 1024 * 1024;
    const saved = await downloadGeneratedAudio('https://cdn.example.com/result?token=1', base, {
      lookup: publicLookup,
      open: async () => {
        const res = new PassThrough();
        res.statusCode = 200;
        res.headers = { 'content-type': 'audio/wav', 'content-length': String(size) };
        setImmediate(() => {
          res.write(wav);
          const chunk = Buffer.alloc(1024 * 1024);
          for (let rest = size - wav.length; rest > 0; rest -= chunk.length) res.write(chunk.subarray(0, Math.min(rest, chunk.length)));
          res.end();
        });
        return res;
      },
    });
    assert.equal(saved.path, `${base}.wav`);
    assert.equal(saved.size, size);
    assert.equal((await fs.promises.stat(saved.path)).size, size);

    await assert.rejects(downloadGeneratedAudio('https://cdn.example.com/truncated', path.join(dir, 'bad'), {
      lookup: publicLookup,
      open: async () => {
        const res = new PassThrough();
        res.statusCode = 200;
        res.headers = { 'content-type': 'audio/wav', 'content-length': '999999' };
        setImmediate(() => { res.write(wav); res.end(Buffer.alloc(2048)); });
        return res;
      },
    }), { code: 'REFERENCE_UNAVAILABLE' });
    assert.deepEqual(await fs.promises.readdir(dir), ['candidate-0.wav']);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});
