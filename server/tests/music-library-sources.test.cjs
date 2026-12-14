'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMusicLibrary, parseCcmixter, parseAudionautix, parseSoundimage, officialUrl } = require('../src/music-library.cjs');
const lookup = async () => [{ address: '93.184.215.14', family: 4 }];
const cc = { upload_id: 70001, upload_name: 'Battle at Dawn', user_name: 'composer', user_real_name: 'Composer',
  upload_tags: ',instrumental,orchestral,battle,epic,', upload_extra: { bpm: 92, featuring: 'Drummer' },
  file_page_url: 'https://ccmixter.org/files/composer/70001', license_url: 'http://creativecommons.org/licenses/by/3.0/',
  upload_description_plain: 'An orchestral battle cue with low strings and brass.',
  files: [{ file_upload: 70001, file_is_remote: 0, file_format_info: { mime_type: 'audio/mpeg', ps: '3:24' }, file_nicname: 'mp3',
    download_url: 'https://ccmixter.org/content/composer/Battle.mp3', file_rawsize: 12345 }],
  remix_parents: [{ upload_name: 'Drums', user_real_name: 'Drummer', file_page_url: 'https://ccmixter.org/files/drummer/45000' }] };
const authorHtml = '<div class="single-song"><div class="feat-left"><h3>Battle at Dawn (3:22)</h3><table><tr><td>Genre:</td><td><a>Soundtrack</a></td></tr><tr><td>Tempo:</td><td>Medium</td></tr><tr><td>Mood:</td><td>Epic, Suspenseful, Driving</td></tr></table><a class="sm2_button" href="/Music/Battle.mp3">Listen</a><a href="/Music/Battle.mp3" download>Download Mp3</a></div></div>';
const soundPage = { id: 18755, link: 'https://soundimage.org/fantasy-13/', title: { rendered: 'Fantasy 13' }, content: { rendered:
  '<p><strong>BATTLE AT DAWN</strong> – Epic orchestral battle with brass. (3:21)</p><audio><source src="https://soundimage.org/wp-content/uploads/2025/09/Battle.mp3?_=1" type="audio/mpeg"/><a href="https://soundimage.org/wp-content/uploads/2025/09/Battle.mp3">MP3</a></audio>' } };
const json = data => ({ status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(data)) });
const html = data => ({ status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(data) });
const audio = type => ({ status: 200, headers: { 'content-type': type || 'audio/mpeg' }, body: Buffer.from(type === 'audio/ogg' ? 'OggSvalid-fixture' : 'ID3\x04\0\0\0\0\0\0valid-fixture') });
function transport({ row = cc, page = soundPage, author = authorHtml, onRequest = () => {} } = {}) {
  return async (target, options) => {
    onRequest(target, options);
    if (target.hostname === 'ccmixter.org') return { ...json([row]), headers: { 'content-type': 'text/plain' } };
    if (target.hostname === 'audionautix.com') return html(target.url.pathname === '/' ? author : '<a href="https://creativecommons.org/licenses/by/4.0/legalcode">CC BY 4.0</a>');
    if (target.url.pathname === '/sample-page/') return html('Soundimage International Public License: produce, reproduce, and Share Adapted Material.');
    return json(/\/pages\/\d+$/.test(target.url.pathname) ? page : [page]);
  };
}

test('ccMixter requires local full MP3, explicit instrumental metadata and a commercial-adaptable BY license', () => {
  const track = parseCcmixter(cc);
  assert.equal(track.license.name, 'CC BY 3.0'); assert.equal(track.durationSeconds, 204); assert.equal(track.bpm, 92);
  assert.match(track.license.attribution, /Drummer/); assert.match(track.license.attribution, /45000/);
  for (const license of ['by-nc/4.0', 'by-nd/4.0', 'by-sa/4.0']) assert.equal(parseCcmixter({ ...cc, license_url: `https://creativecommons.org/licenses/${license}/` }), null);
  for (const tags of [',orchestral,', ',instrumental,vocals,', ',instrumental,preview,', ',instrumental,stem,']) assert.equal(parseCcmixter({ ...cc, upload_tags: tags }), null);
  for (const patch of [{ file_is_remote: 1 }, { download_url: 'https://evil.example/Battle.mp3' }, { download_url: 'https://ccmixter.org/content/another/Battle.mp3' }, { file_format_info: { mime_type: 'application/zip' } }]) assert.equal(parseCcmixter({ ...cc, files: [{ ...cc.files[0], ...patch }] }), null);
  assert.equal(parseCcmixter({ ...cc, upload_extra: { nsfw: true } }), null);
});

test('author HTML isolates each track and distinguishes Soundimage custom in-video credit from CC BY', () => {
  const a = parseAudionautix(authorHtml)[0];
  assert.equal(a.title, 'Battle at Dawn'); assert.equal(a.durationSeconds, 202); assert.match(a.id, /^soundtrack-[a-f0-9]{24}$/);
  assert.equal(parseAudionautix(authorHtml.replace('Epic,', 'Vocal,' )).length, 0);
  assert.equal(parseAudionautix(authorHtml.replaceAll('/Music/Battle.mp3', 'https://evil.example/Battle.mp3')).length, 0);
  assert.equal(parseAudionautix('<h3>Login</h3>').length, 0);
  const s = parseSoundimage(soundPage)[0];
  assert.equal(s.durationSeconds, 201); assert.equal(s.license.name, 'Soundimage International Public License');
  assert.match(s.license.notice, /视频画面/); assert.match(s.license.attribution, /description-only/);
  assert.equal(new URL(s.audioUrl).search, '');
  assert.equal(parseSoundimage({ ...soundPage, content: { protected: true, rendered: soundPage.content.rendered } }).length, 0);
  assert.equal(parseSoundimage({ ...soundPage, content: { rendered: soundPage.content.rendered.replaceAll('soundimage.org/wp-content', 'evil.example/wp-content') } }).length, 0);
});

test('new sources search live-shaped metadata, preserve source diversity, and revalidate every downloaded track', async () => {
  const seen = [], downloaded = [];
  const library = createMusicLibrary({ lookup, catalogRequest: transport({ onRequest: (target, options) => seen.push([target.url.href, options]) }), audioRequest: async target => { downloaded.push(target.url.href); return audio(); } });
  const result = await library.search({ query: '三国战场', sources: ['ccmixter', 'audionautix', 'soundimage'], duration: 60 });
  assert.equal(result.status, 'ok'); assert.equal(result.sources.length, 3); assert.equal(new Set(result.tracks.map(t => t.source)).size, 3);
  assert.ok(seen.some(([url, options]) => new URL(url).hostname === 'audionautix.com' && options.form?.includes('genre=soundtrack')));
  const before = seen.length;
  for (const track of result.tracks) {
    const output = await library.audio({ source: track.source, id: track.id });
    assert.equal(output.track.id, track.id); assert.ok(output.bytes.length); assert.match(output.sha256, /^[a-f0-9]{64}$/);
  }
  assert.equal(downloaded.length, 3); assert.ok(seen.length > before);
  assert.ok(seen.some(([url]) => url.includes('dataview=info')));
});

test('download license changes, removed files, and protected pages fail before any audio fetch', async () => {
  for (const [source, track, changes] of [
    ['ccmixter', parseCcmixter(cc), { row: { ...cc, license_url: 'https://creativecommons.org/licenses/by-nc/4.0/' } }],
    ['audionautix', parseAudionautix(authorHtml)[0], { author: authorHtml.replaceAll('Battle.mp3', 'Other.mp3') }],
    ['soundimage', parseSoundimage(soundPage)[0], { page: { ...soundPage, content: { protected: true, rendered: soundPage.content.rendered } } }],
  ]) {
    let calls = 0;
    const library = createMusicLibrary({ lookup, catalogRequest: transport(changes), audioRequest: async () => { calls++; return audio(); } });
    await assert.rejects(library.audio({ source, id: track.id }), { code: 'LIBRARY_TRACK_UNAVAILABLE' }); assert.equal(calls, 0);
  }
});

test('new source URL guards reject private paths, arbitrary queries, foreign redirects and forged IDs', async () => {
  for (const [source, url, kind] of [
    ['ccmixter', 'https://ccmixter.org/admin/', 'catalog'], ['ccmixter', 'https://ccmixter.org/api/query?f=html', 'catalog'],
    ['audionautix', 'https://audionautix.com/Insiders/private.mp3', 'audio'], ['audionautix', 'https://audionautix.com/?url=https://127.0.0.1', 'catalog'],
    ['soundimage', 'https://soundimage.org/wp-admin/', 'catalog'], ['soundimage', 'https://soundimage.org/wp-content/uploads/2026/10/Pack.zip', 'audio'],
    ['soundimage', 'https://soundimage.org/wp-content/uploads/2026/10/a.mp3?token=secret', 'audio'],
  ]) assert.throws(() => officialUrl(url, source, kind), { code: 'LIBRARY_URL_BLOCKED' });
  let network = 0;
  const library = createMusicLibrary({ lookup, catalogRequest: async () => { network++; return json([]); } });
  for (const body of [{ source: 'audionautix', id: 'unknown-' + 'a'.repeat(24) }, { source: 'soundimage', id: '../../hidden' }, { source: 'ccmixter', id: '70001', url: 'https://evil.example' }]) await assert.rejects(library.audio(body), { code: 'INVALID_INPUT' });
  for (const extra of [{ sources: ['unknown'] }, { sources: ['ccmixter', 'ccmixter'] }, { offset: -1 }, { limit: 100000 }]) await assert.rejects(library.search({ query: 'battle', ...extra }), { code: 'INVALID_INPUT' });
  assert.equal(network, 0);
});

test('one failed keyword retains successful source results and marks partial; pages are stable and disjoint', async () => {
  const catalogRequest = async target => {
    const term = target.url.searchParams.get('search');
    if (term === 'militaristic') throw new Error('temporary unavailable');
    const offset = Number(target.url.searchParams.get('offset') || 0);
    return { ...json(Array.from({ length: 5 }, (_, i) => {
      const id = 70100 + offset + i;
      return { ...cc, upload_id: id, upload_name: `Battle ${id}`, file_page_url: `https://ccmixter.org/files/composer/${id}`, files: [{ ...cc.files[0], file_upload: id, download_url: `https://ccmixter.org/content/composer/Battle${id}.mp3` }] };
    })), headers: { 'content-type': 'text/plain' } };
  };
  const library = createMusicLibrary({ lookup, catalogRequest });
  const first = await library.search({ query: '三国战场', sources: ['ccmixter'], limit: 7 });
  assert.equal(first.status, 'partial'); assert.equal(first.sources[0].status, 'partial'); assert.equal(first.totalMatches, 15); assert.equal(first.nextOffset, 7);
  const second = await library.search({ query: '三国战场', sources: ['ccmixter'], limit: 7, offset: first.nextOffset, cursor: first.cursor });
  assert.equal(second.tracks.length, 7); assert.ok(second.tracks.every(t => !first.tracks.some(a => a.id === t.id)));
  await assert.rejects(library.search({ query: 'other', sources: ['ccmixter'], offset: 7, cursor: first.cursor }), { code: 'LIBRARY_PAGE_EXPIRED' });
  await assert.rejects(library.search({ query: '三国战场', sources: ['ccmixter'], offset: 7, cursor: 'a'.repeat(32) }), { code: 'LIBRARY_PAGE_EXPIRED' });
});
