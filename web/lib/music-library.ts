import { getMusicDirection } from './music-styles.ts';
import type { ProjectData } from './projects.ts';
import { validateLibraryEditPlan, type LibraryEditPlan } from './library-edit-plan.ts';
import { AUTO_LIBRARY_SOURCES, type LibrarySourceId } from './music-library-sites.ts';

export type LibraryTrack = {
  id: string; source: LibrarySourceId; title: string; artist: string;
  description: string; tags: string[]; durationSeconds: number | null; bpm: number | null;
  pageUrl: string; audioUrl: string;
  license: { name: string; url: string; attribution: string; requiresAttribution: boolean; notice?: string };
  score: number; matchReasons: string[];
};
export type LibrarySearch = {
  tracks: LibraryTrack[];
  sources: { id: string; name: string; url: string; status: 'ok' | 'partial' | 'unavailable'; trackCount: number }[];
  status: 'ok' | 'partial' | 'unavailable'; warnings: string[];
  totalMatches?: number; offset?: number; nextOffset?: number | null; cursor?: string;
};
export type LibraryAudioSource = {
  version: 1; track: LibraryTrack; originalAudioSha256: string;
  edit: { startSeconds: number; endSeconds: number; fadeInSeconds: number; fadeOutSeconds: number; plan?: LibraryEditPlan };
};
const clean = (s: string, n: number) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const text = (x: unknown, n: number): x is string => typeof x === 'string' && x.length <= n && !/[\u0000-\u001f\u007f]/.test(x);
function url(value: unknown, hosts: string[]) {
  if (!text(value, 2000)) return false;
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && !u.port && hosts.includes(u.hostname); }
  catch { return false; }
}

export function validateLibraryTrack(value: unknown): LibraryTrack {
  const bad = (): never => { throw new Error('曲库曲目或来源信息无效，请重新搜索。'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return bad();
  const t = value as LibraryTrack;
  const hosts = t.source === 'incompetech' ? ['incompetech.com', 'static.incompetech.com']
    : t.source === 'scott-buckley' ? ['www.scottbuckley.com.au', 'scottbuckley.com.au']
      : t.source === 'ccmixter' ? ['ccmixter.org'] : t.source === 'audionautix' ? ['audionautix.com'] : t.source === 'soundimage' ? ['soundimage.org'] : [];
  const validLicense = t.source === 'soundimage'
    ? t.license?.name === 'Soundimage International Public License' && t.license.url === 'https://soundimage.org/sample-page/'
    : /^CC BY (?:2\.0|2\.5|3\.0|4\.0)$/.test(t.license?.name || '') && url(t.license?.url, ['creativecommons.org'])
      && new URL(t.license.url).pathname === `/licenses/by/${t.license.name.slice(6)}/`
      && (t.source === 'ccmixter' || t.license.name === 'CC BY 4.0');
  const validId = t.source === 'ccmixter' ? /^[1-9]\d{0,8}$/.test(t.id)
    : t.source === 'audionautix' ? /^(?:soundtrack|symphony|ethnic|rock|hard-rock|acoustic|jazz|electronic|meditative|easy-listening)-[a-f0-9]{24}$/.test(t.id)
      : t.source === 'soundimage' ? /^[1-9]\d{0,8}-[a-f0-9]{16}$/.test(t.id) : true;
  if (!hosts.length || !text(t.id, 200) || !t.id || !text(t.title, 240) || !t.title || !text(t.artist, 120) || !t.artist
    || !text(t.description, 4000) || !Array.isArray(t.tags) || t.tags.length > 60 || t.tags.some(x => !text(x, 120))
    || !(t.durationSeconds === null || Number.isFinite(t.durationSeconds) && t.durationSeconds > 0 && t.durationSeconds <= 10800)
    || !(t.bpm === null || Number.isFinite(t.bpm) && t.bpm > 0 && t.bpm <= 1000)
    || !validId || !url(t.pageUrl, hosts) || !url(t.audioUrl, hosts) || !validLicense
    || !text(t.license.attribution, 2400) || !t.license.attribution || t.license.requiresAttribution !== true
    || t.license.notice !== undefined && !text(t.license.notice, 600)
    || !Number.isFinite(t.score) || !Array.isArray(t.matchReasons) || t.matchReasons.length > 20 || t.matchReasons.some(x => !text(x, 240))) return bad();
  return { id: t.id, source: t.source, title: t.title, artist: t.artist, description: t.description, tags: [...t.tags],
    durationSeconds: t.durationSeconds, bpm: t.bpm, pageUrl: t.pageUrl, audioUrl: t.audioUrl,
    license: { ...t.license }, score: t.score, matchReasons: [...t.matchReasons] };
}

export function validateLibrarySearch(value: unknown): LibrarySearch {
  const bad = (): never => { throw new Error('曲库返回的数据无效，请重新搜索。'); };
  if (!value || typeof value !== 'object') return bad();
  const data = value as LibrarySearch;
  if (!Array.isArray(data.tracks) || data.tracks.length > 60 || !Array.isArray(data.sources) || data.sources.length > 5
    || !['ok', 'partial', 'unavailable'].includes(data.status) || !Array.isArray(data.warnings) || data.warnings.length > 12 || data.warnings.some(w => !text(w, 600))
    || data.totalMatches !== undefined && (!Number.isInteger(data.totalMatches) || data.totalMatches < data.tracks.length || data.totalMatches > 10000)
    || data.offset !== undefined && (!Number.isInteger(data.offset) || data.offset < 0 || data.offset > 10000)
    || data.nextOffset !== undefined && data.nextOffset !== null && (!Number.isInteger(data.nextOffset) || data.nextOffset <= (data.offset || 0) || data.nextOffset > 10000)
    || data.cursor !== undefined && !/^[a-f0-9]{32}$/.test(data.cursor)) return bad();
  const seen = new Set();
  const sources = data.sources.map(source => {
    if (!source || typeof source.id !== 'string' || !Object.hasOwn(AUTO_LIBRARY_SOURCES, source.id) || seen.has(source.id)
      || !['ok', 'partial', 'unavailable'].includes(source.status) || !Number.isInteger(source.trackCount) || source.trackCount < 0 || source.trackCount > 10000) return bad();
    seen.add(source.id);
    const official = AUTO_LIBRARY_SOURCES[source.id as LibrarySourceId];
    return { ...source, name: official.name, url: official.url };
  });
  return { ...data, tracks: data.tracks.map(validateLibraryTrack), sources, warnings: [...data.warnings] };
}

export function validateLibraryAudioSource(value: unknown): LibraryAudioSource | undefined {
  try {
    const s = value as LibraryAudioSource, edit = s?.edit;
    if (s?.version !== 1 || !/^[a-f0-9]{64}$/.test(s.originalAudioSha256) || !edit
      || ![edit.startSeconds, edit.endSeconds, edit.fadeInSeconds, edit.fadeOutSeconds].every(Number.isFinite)
      || edit.startSeconds < 0 || edit.endSeconds <= edit.startSeconds || edit.endSeconds > 10800
      || edit.fadeInSeconds < 0 || edit.fadeOutSeconds < 0 || edit.fadeInSeconds + edit.fadeOutSeconds > edit.endSeconds - edit.startSeconds) return undefined;
    const plan = edit.plan === undefined ? undefined : validateLibraryEditPlan(edit.plan);
    if (edit.plan !== undefined && !plan) return undefined;
    if (plan && (Math.abs(plan.segments[0].sourceStartSeconds - edit.startSeconds) > .0003
      || Math.abs(plan.segments.at(-1)!.sourceEndSeconds - edit.endSeconds) > .0003)) return undefined;
    return { version: 1, track: validateLibraryTrack(s.track), originalAudioSha256: s.originalAudioSha256,
      edit: { startSeconds: edit.startSeconds, endSeconds: edit.endSeconds, fadeInSeconds: edit.fadeInSeconds, fadeOutSeconds: edit.fadeOutSeconds, ...(plan ? { plan } : {}) } };
  } catch { return undefined; }
}

/** Only musical descriptions leave the app; never send the film name, frames or plot. */
export function suggestLibraryQuery(project?: ProjectData): string {
  if (!project) return 'cinematic orchestral instrumental';
  const direction = getMusicDirection(project.musicDirection);
  const moodTags: Record<string,string> = { joyful:'warm hopeful', suspenseful:'suspense dark tension', heroic:'heroic epic', sad:'melancholic', calm:'calm atmospheric', ominous:'ominous low strings', resolved:'resolved uplifting', neutral:'cinematic' };
  const narrative = project.scoringMode==='narrative' ? [...new Set(project.cues?.map(cue=>moodTags[cue.narrative?.mood||'']).filter(Boolean))].join(' · ') : '';
  return clean([direction?.label, project.musicProfile?.stylePrompt || direction?.englishTags.join(', '),
    project.styleNote?.split('[曲库曲风参考]')[0],narrative].filter(Boolean).join(' · ') || project.style, 600);
}

/** Keep the picture timing and the user's own wording; catalogue data supplies musical vocabulary. */
export function libraryStyleNote(track: LibraryTrack, previous = ''): string {
  const own = previous.split('[曲库曲风参考]')[0].trim();
  const description = track.description.replace(/\b(?:at|after|before|around|until|from|by)\s+\d{1,2}:\d{2}(?:\.\d+)?\b[,.]?\s*/gi, '')
    .replace(/\b\d{1,2}:\d{2}(?:\.\d+)?\b/g, '');
  const musical = clean([...track.tags, description].join('; '), Infinity)
    .replace(/https?:\/\/\S+/gi, '').replace(/<[^>]*>/g, '');
  return [own, `[曲库曲风参考] Reference musical character: ${musical}. Borrow its instrumental texture and performance character; keep the picture's own timing and dynamics. No vocals.`].filter(Boolean).join('\n');
}

export function libraryAttribution(track: LibraryTrack, edit?: LibraryAudioSource['edit']): string {
  const plan = edit?.plan;
  const editText = plan ? `Edited for picture: ${plan.method}; output ${plan.outputDurationSeconds.toFixed(3)} s.\nSource segments (s): ${plan.segments.map(s => `${s.sourceStartSeconds.toFixed(3)}–${s.sourceEndSeconds.toFixed(3)}`).join('; ')}.\nDuration correction: ${plan.durationCorrectionSeconds.toFixed(6)} s (pitch-preserving).\n`
    : edit ? `Edited for picture: ${edit.startSeconds.toFixed(3)}–${edit.endSeconds.toFixed(3)} s; fades ${edit.fadeInSeconds.toFixed(3)} / ${edit.fadeOutSeconds.toFixed(3)} s.\n` : '';
  return `${track.license.attribution}\n\nSource: ${track.pageUrl}\nLicense: ${track.license.url}\n${track.license.notice ? `Usage requirement: ${track.license.notice}\n` : ''}${editText}`;
}

export async function readLibraryAudio(response: Response, signal: AbortSignal) {
  if (!response.ok) {
    let message = '曲库音频暂时无法下载，请稍后再试。';
    try { const body = await response.json(); if (typeof body.error === 'string') message = clean(body.error, 200); } catch { /* Keep safe error. */ }
    throw new Error(message);
  }
  if (!response.headers.get('Content-Type')?.startsWith('audio/')) throw new Error('曲库未返回有效音频。');
  let track: LibraryTrack;
  try { track = validateLibraryTrack(JSON.parse(decodeURIComponent(response.headers.get('X-Music-Library-Track') || ''))); }
  catch { throw new Error('下载音频的曲目来源无法核对。'); }
  const sha256 = response.headers.get('X-Music-Library-Sha256');
  if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('下载音频缺少校验值。');
  const maxBytes = 25 * 1024 * 1024;
  if (Number(response.headers.get('Content-Length')) > maxBytes || !response.body) throw new Error('曲库音频超过 25 MB。');
  const reader = response.body.getReader(), chunks: Uint8Array<ArrayBuffer>[] = []; let size = 0;
  try {
    while (true) {
      if (signal.aborted) throw new DOMException('已取消', 'AbortError');
      const item = await reader.read(); if (item.done) break;
      size += item.value.byteLength; if (size > maxBytes) throw new Error('曲库音频超过 25 MB。');
      const copy = new Uint8Array(item.value.byteLength); copy.set(item.value); chunks.push(copy);
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  if (!size || signal.aborted) throw new DOMException('音频读取已取消', 'AbortError');
  const blob = new Blob(chunks, { type: response.headers.get('Content-Type')! });
  const measured = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), b => b.toString(16).padStart(2, '0')).join('');
  if (signal.aborted) throw new DOMException('已取消', 'AbortError');
  if (measured !== sha256) throw new Error('曲库音频下载不完整，请重新下载。');
  return { track, blob, sha256 };
}
