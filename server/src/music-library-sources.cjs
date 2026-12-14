'use strict';

const { createHash } = require('node:crypto');

const EXTRA_SOURCES = Object.freeze({
  ccmixter: { id: 'ccmixter', name: 'ccMixter', url: 'https://dig.ccmixter.org/instrumental', host: 'ccmixter.org' },
  audionautix: { id: 'audionautix', name: 'Audionautix · Jason Shaw', url: 'https://audionautix.com/', host: 'audionautix.com' },
  soundimage: { id: 'soundimage', name: 'Soundimage · Eric Matyas', url: 'https://soundimage.org/', host: 'soundimage.org' },
});
const digest = value => createHash('sha256').update(value).digest('hex');
const ccLicense = version => `https://creativecommons.org/licenses/by/${version}/`;
const AUDIO_ID = /^[a-f0-9]{24}$/;
const AUDIONAUTIX_GENRES = Object.freeze({ soundtrack: 'soundtrack', symphony: 'symphony', ethnic: 'ethnic', rock: 'rock', 'hard-rock': 'hard rock', acoustic: 'acoustic', jazz: 'jazz', electronic: 'electronic', meditative: 'meditative', 'easy-listening': 'easy listening' });
function extraId(source, value) {
  return source === 'ccmixter' ? /^[1-9]\d{0,8}$/.test(value)
    : source === 'audionautix' ? Object.keys(AUDIONAUTIX_GENRES).some(genre => value.startsWith(genre + '-') && AUDIO_ID.test(value.slice(genre.length + 1)))
      : source === 'soundimage' && /^[1-9]\d{0,8}-[a-f0-9]{16}$/.test(value);
}
function extraPathAllowed(url, source, kind, pathname) {
  if (kind === 'catalog') {
    if (source === 'ccmixter') return pathname === '/api/query' && url.searchParams.get('f') === 'json';
    if (source === 'audionautix') return !url.search && ['/', '/creative-commons-music'].includes(pathname);
    if (source === 'soundimage') return pathname === '/sample-page/' && !url.search
      || /^\/wp-json\/wp\/v2\/pages(?:\/[1-9]\d{0,8})?$/.test(pathname);
  }
  if (url.search) return false;
  if (source === 'ccmixter') return /^\/content\/[A-Za-z0-9_-]+\/[^/]{1,220}\.mp3$/i.test(pathname);
  if (source === 'audionautix') return /^\/Music\/{1,2}[^/]{1,200}\.mp3$/i.test(pathname);
  return source === 'soundimage' && /^\/wp-content\/uploads\/\d{4}\/\d{2}\/[^/]{1,220}\.(?:mp3|ogg)$/i.test(pathname);
}

/** Parsers only accept the author's published full-audio URLs, never preview widgets or external files. */
function createExtraParsers({ text, noVocals, officialUrl }) {
  function parseCcmixter(row) {
    if (!row || !Number.isInteger(row.upload_id) || row.upload_id < 1 || row.upload_id > 999999999 || row.upload_extra?.nsfw) return null;
    const id = String(row.upload_id), username = String(row.user_name || '');
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(username)) return null;
    const title = text(row.upload_name, 160), artist = text(row.user_real_name || username, 120);
    const tags = String(row.upload_tags || row.upload_extra?.usertags || '').split(',').map(v => text(v.replace(/_/g, ' '), 100)).filter(Boolean).slice(0, 55);
    if (!title || !artist || !tags.includes('instrumental') || tags.some(tag => /^(?:preview|stem|stems|a cappella|acappella|vocals|female vocals|male vocals)$/.test(tag))) return null;
    let pageUrl, version;
    try {
      const page = new URL(row.file_page_url), license = new URL(row.license_url);
      if (page.protocol !== 'https:' || page.hostname !== 'ccmixter.org' || page.username || page.password || page.port || page.search || page.hash
        || page.pathname !== `/files/${username}/${id}`) return null;
      if (!['http:', 'https:'].includes(license.protocol) || license.hostname !== 'creativecommons.org' || license.username || license.password || license.port || license.search || license.hash) return null;
      version = /^\/licenses\/by\/(2\.0|2\.5|3\.0|4\.0)\/$/.exec(license.pathname)?.[1];
      if (!version) return null;
      pageUrl = page.href;
    } catch { return null; }
    let file, audioUrl;
    for (const candidate of Array.isArray(row.files) ? row.files.slice(0, 30) : []) {
      if (candidate?.file_is_remote !== 0 || candidate.file_format_info?.mime_type !== 'audio/mpeg'
        || candidate.file_upload !== row.upload_id || /\b(?:stem|preview|sample)\b/i.test(String(candidate.file_nicname || ''))
        || candidate.file_rawsize > 25 * 1024 * 1024) continue;
      try {
        const url = officialUrl(candidate.download_url, 'ccmixter', 'audio');
        if (!url.pathname.startsWith(`/content/${username}/`)) continue;
        audioUrl = url.href; file = candidate; break;
      } catch { /* Published local MP3 only. */ }
    }
    if (!audioUrl) return null;
    const time = /^(\d{1,2}):(\d{2})$/.exec(String(file.file_format_info.ps || ''));
    const seconds = time && Number(time[1]) * 60 + Number(time[2]);
    const bpm = Number(row.upload_extra?.bpm);
    const parents = (Array.isArray(row.remix_parents) ? row.remix_parents : []).slice(0, 8).flatMap(parent => {
      try {
        const u = new URL(parent.file_page_url);
        if (u.protocol !== 'https:' || u.hostname !== 'ccmixter.org' || u.port || u.username || u.password || !/^\/files\/[A-Za-z0-9_-]+\/[1-9]\d{0,8}$/.test(u.pathname) || u.search || u.hash) return [];
        return [`${text(parent.upload_name, 80)} by ${text(parent.user_real_name, 80)} (${u.href})`];
      } catch { return []; }
    });
    const featuring = text(row.upload_extra?.featuring, 220);
    const attribution = text(`${title} — ${artist}${featuring ? `; featuring ${featuring}` : ''}. ${pageUrl}. CC BY ${version}: ${ccLicense(version)}${parents.length ? '. Samples / prior works: ' + parents.join('; ') : ''}`, 2300);
    const track = { id, source: 'ccmixter', title, artist, tags, description: text(row.upload_description_plain),
      durationSeconds: seconds > 0 && seconds <= 600 && Number(time[2]) < 60 ? seconds : null,
      bpm: bpm > 0 && bpm <= 400 ? bpm : null, pageUrl, audioUrl,
      license: { name: `CC BY ${version}`, url: ccLicense(version), attribution, requiresAttribution: true }, score: 0, matchReasons: [] };
    return noVocals(track) ? track : null;
  }
  function parseAudionautix(html, genre = 'soundtrack') {
    if (!Object.hasOwn(AUDIONAUTIX_GENRES, genre)) return [];
    if (typeof html !== 'string' || !/single-song/.test(html)) return [];
    const tracks = new Map();
    for (const block of html.split(/<div\b[^>]*class=["']single-song["'][^>]*>/i).slice(1, 1501)) {
      const header = text(block.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1], 180);
      if (!header) continue;
      const tags = [...block.matchAll(/<tr\b[^>]*>\s*<td\b[^>]*>\s*(Genre|Tempo|Mood):\s*<\/td>\s*<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
        .flatMap(match => text(match[2], 200).split(',')).map(v => v.trim()).filter(Boolean);
      let audioUrl;
      for (const link of block.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+\.mp3)["']/gi)) {
        try { audioUrl = officialUrl(new URL(link[1], 'https://audionautix.com/').href, 'audionautix', 'audio').href; break; } catch { /* No external files. */ }
      }
      if (!audioUrl) continue;
      const title = header.replace(/\s*\(\d{1,2}:\d{2}\)\s*$/, '');
      const time = /\((\d{1,2}):(\d{2})\)\s*$/.exec(header);
      const seconds = time && Number(time[1]) * 60 + Number(time[2]);
      const track = { id: `${genre}-${digest(audioUrl).slice(0, 24)}`, source: 'audionautix', title, artist: 'Jason Shaw',
        tags, description: text(`${tags.join(', ')}. Instrumental production music by Jason Shaw.`, 1500),
        durationSeconds: seconds > 0 && seconds <= 600 && Number(time[2]) < 60 ? seconds : null, bpm: null,
        pageUrl: `https://audionautix.com/free-music/${genre}`, audioUrl,
        license: { name: 'CC BY 4.0', url: ccLicense('4.0'), attribution: `${title} by Jason Shaw / Audionautix.com. Licensed under CC BY 4.0: ${ccLicense('4.0')}`, requiresAttribution: true }, score: 0, matchReasons: [] };
      if (noVocals(track)) tracks.set(track.id, track);
    }
    return [...tracks.values()];
  }
  function parseSoundimage(page) {
    if (!Number.isInteger(page?.id) || page.id < 1 || page.id > 999999999 || page.content?.protected) return [];
    const content = page.content?.rendered;
    if (typeof content !== 'string' || content.length > 1500000) return [];
    let pageUrl;
    try {
      const url = new URL(page.link);
      if (url.protocol !== 'https:' || url.hostname !== 'soundimage.org' || url.port || url.username || url.password || url.search || url.hash || !/^\/[a-z0-9-]+\/$/.test(url.pathname)) return [];
      pageUrl = url.href;
    } catch { return []; }
    const tracks = new Map(); let previousEnd = 0;
    for (const audio of content.matchAll(/<audio\b[^>]*>[\s\S]*?<\/audio>/gi)) {
      const before = content.slice(Math.max(previousEnd, audio.index - 5000), audio.index);
      previousEnd = audio.index + audio[0].length;
      const paragraphs = [...before.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)];
      const paragraph = paragraphs.at(-1)?.[1] || '';
      const title = text(paragraph.match(/<strong\b[^>]*>([\s\S]*?)<\/strong>/i)?.[1], 160);
      const description = text(paragraph);
      if (!title || !description || /please read|music pack|donation|need some/i.test(title)) continue;
      let audioUrl;
      for (const link of audio[0].matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
        try {
          const url = new URL(link[1]);
          if (/^\?_=\d{1,4}$/.test(url.search)) url.search = '';
          audioUrl = officialUrl(url.href, 'soundimage', 'audio').href; break;
        } catch { /* Public MP3 / Ogg only, no purchased packs. */ }
      }
      if (!audioUrl) continue;
      const tags = [text(page.title?.rendered, 100), ...description.match(/\b(?:fantasy|battle|action|epic|dark|suspense|mysterious|ambient|orchestral|piano|strings|peaceful|sci-fi|looping|cinematic|adventure|dramatic)\b/gi) || []];
      const time = /\((\d{1,2}):(\d{2})\)/.exec(description), seconds = time && Number(time[1]) * 60 + Number(time[2]);
      const track = { id: `${page.id}-${digest(audioUrl).slice(0, 16)}`, source: 'soundimage', title, artist: 'Eric Matyas', description, tags: [...new Set(tags)].slice(0, 32),
        durationSeconds: seconds > 0 && seconds <= 600 && Number(time[2]) < 60 ? seconds : null, bpm: null, pageUrl, audioUrl,
        license: { name: 'Soundimage International Public License', url: 'https://soundimage.org/sample-page/',
          attribution: `"${title}" — Music by Eric Matyas. www.soundimage.org. ${pageUrl}. Soundimage International Public License: https://soundimage.org/sample-page/. Credit must appear in the actual video / game credits; a description-only credit is insufficient.`,
          requiresAttribution: true, notice: '须在视频画面或片尾署名 Eric Matyas / soundimage.org；仅写简介不够。' }, score: 0, matchReasons: [] };
      if (noVocals(track)) tracks.set(track.id, track);
    }
    return [...tracks.values()];
  }
  return { parseCcmixter, parseAudionautix, parseSoundimage };
}

module.exports = { EXTRA_SOURCES, AUDIONAUTIX_GENRES, extraId, extraPathAllowed, createExtraParsers };
