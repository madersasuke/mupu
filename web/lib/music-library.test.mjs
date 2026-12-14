import test from 'node:test';
import assert from 'node:assert/strict';
import { validateLibraryTrack, validateLibrarySearch, validateLibraryAudioSource, libraryAttribution } from './music-library.ts';
import { AUTO_LIBRARY_SOURCES, LIBRARY_WEBSITES, libraryWebsiteKeywords, libraryWebsiteUrl, libraryCanDownload } from './music-library-sites.ts';
const track = { id: '70001', source: 'ccmixter', title: 'Battle', artist: 'Composer', description: 'Dark orchestral battle cue', tags: ['instrumental', 'orchestral'],
  durationSeconds: 180, bpm: 92, pageUrl: 'https://ccmixter.org/files/composer/70001', audioUrl: 'https://ccmixter.org/content/composer/Battle.mp3',
  license: { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/', attribution: 'Battle — Composer. https://ccmixter.org/files/composer/70001. CC BY 3.0.', requiresAttribution: true }, score: 20, matchReasons: ['元数据匹配：战场'] };
test('new licensed sources round-trip and refuse NC/ND, mismatched versions and unknown origin', () => {
  assert.deepEqual(validateLibraryTrack(track), track);
  for (const license of ['CC BY-NC 4.0', 'CC BY-ND 4.0', 'CC BY-SA 4.0']) assert.throws(() => validateLibraryTrack({ ...track, license: { ...track.license, name: license } }));
  assert.throws(() => validateLibraryTrack({ ...track, license: { ...track.license, url: 'https://creativecommons.org/licenses/by/4.0/' } }));
  assert.throws(() => validateLibraryTrack({ ...track, source: 'pixabay' }));
  assert.throws(() => validateLibraryTrack({ ...track, audioUrl: 'https://evil.example/song.mp3' }));
  assert.throws(() => validateLibraryTrack({ ...track, id: '../../hidden' }));
  const legacy = { ...track, source: 'incompetech', id: 'a'.repeat(24), pageUrl: 'https://incompetech.com/music/', audioUrl: 'https://incompetech.com/music/royalty-free/mp3-royaltyfree/Battle.mp3', license: { ...track.license, name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' } };
  assert.equal(validateLibraryTrack(legacy).license.name, 'CC BY 4.0');
});
test('Soundimage keeps custom license and in-video credit requirements through project restoration and export', () => {
  const s = { ...track, source: 'soundimage', id: '3811-' + 'a'.repeat(16), pageUrl: 'https://soundimage.org/epic-battle/', audioUrl: 'https://soundimage.org/wp-content/uploads/2025/09/Battle.ogg',
    license: { name: 'Soundimage International Public License', url: 'https://soundimage.org/sample-page/', attribution: 'Music by Eric Matyas. www.soundimage.org.', requiresAttribution: true, notice: '须在视频画面或片尾署名' } };
  const saved = validateLibraryAudioSource({ version: 1, track: s, originalAudioSha256: 'b'.repeat(64), edit: { startSeconds: 0, endSeconds: 60, fadeInSeconds: .1, fadeOutSeconds: 1 } });
  assert.equal(saved.track.license.name, 'Soundimage International Public License');
  assert.match(libraryAttribution(saved.track, saved.edit), /须在视频画面/);
  assert.match(libraryAttribution(saved.track, saved.edit), /Edited for picture/);
  assert.throws(() => validateLibraryTrack({ ...s, license: { ...s.license, name: 'CC BY 4.0' } }));
});
test('search validates source identity, bounded pages and partial source results', () => {
  const input = { tracks: [track], sources: [{ id: 'ccmixter', name: 'Injected', url: 'https://evil.example/', status: 'partial', trackCount: 10 }], status: 'partial', warnings: [], totalMatches: 10, offset: 0, nextOffset: 1 };
  const result = validateLibrarySearch(input);
  assert.equal(result.sources[0].url, AUTO_LIBRARY_SOURCES.ccmixter.url);
  assert.equal(result.sources[0].name, 'ccMixter'); assert.equal(result.sources[0].status, 'partial');
  for (const change of [{ nextOffset: 0 }, { totalMatches: -1 }, { tracks: Array(61).fill(track) }, { sources: [{ ...input.sources[0], id: 'unknown' }] }, { sources: [...input.sources, ...input.sources] }]) assert.throws(() => validateLibrarySearch({ ...input, ...change }));
});
test('website directory has real distinct HTTPS entries and bounded musical search terms', () => {
  assert.equal(Object.keys(AUTO_LIBRARY_SOURCES).length, 5);
  assert.equal(libraryCanDownload('ccmixter'), false);
  assert.equal(libraryCanDownload('audionautix'), true); assert.equal(libraryCanDownload('soundimage'), true);
  assert.ok(LIBRARY_WEBSITES.length >= 20); assert.equal(new Set(LIBRARY_WEBSITES.map(s => s.id)).size, LIBRARY_WEBSITES.length);
  for (const site of LIBRARY_WEBSITES) { const u = new URL(site.url); assert.equal(u.protocol, 'https:'); assert.equal(u.username + u.password, ''); }
  assert.ok(LIBRARY_WEBSITES.some(s => /罐头音乐/.test(s.name)));
  assert.ok(!LIBRARY_WEBSITES.some(s => /freepd/.test(s.url)));
  const keywords = libraryWebsiteKeywords('三国战场，庄重铜管弦乐；影片内部标题秘密素材');
  assert.equal(keywords, 'epic orchestral battle');
  const pixabay = LIBRARY_WEBSITES.find(s => s.id === 'pixabay');
  assert.equal(new URL(libraryWebsiteUrl(pixabay, '三国战场')).hostname, 'pixabay.com');
  assert.match(libraryWebsiteUrl(pixabay, '三国战场'), /epic%20orchestral%20battle/);
  assert.ok(!libraryWebsiteUrl(pixabay, '三国战场').includes('秘密素材'));
});
