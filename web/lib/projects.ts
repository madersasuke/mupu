import { MAX_VIDEO_SECONDS } from './media-limits.ts';
import type { ScoreCue } from './score-engine';
import { newId } from './id.ts';
import { validateMusicReference, type MusicReferenceProfile } from './music-reference.ts';
import { getMusicDirection } from './music-styles.ts';
import { validateMotionMusicGuide, type MotionMusicGuide } from './motion-music-guide.ts';
import { resolveNarrativeLead, validateSavedMusicProfile, type SavedMusicProfile } from './music-profile.ts';
import type { VideoRevisionMeta } from './video-revision';
import { validateNarrativeCueSpec, type ScoringMode } from './narrative-arrangement.ts';

export type MusicStyle = 'epic' | 'ambient' | 'tension' | 'guofeng' | 'emotional' | 'electronic';
export type MusicGenerationRoute = 'structure-original' | 'guided-draft';
export type ProjectData = {
  version: 1; id: string; name: string; updatedAt: string; videoName: string;
  videoSha256?: string;
  generationRoute?: MusicGenerationRoute;
  musicWorkflow?: 'model-generation' | 'library-edit';
  duration: number; width: number; height: number; style: MusicStyle; brief: string;
  bpm: number; intensity: number; fadeIn: number; fadeOut: number;
  musicVolume: number; originalVolume: number; cues: ScoreCue[]; hitPoints: number[];
  analysisKind: 'demo' | 'rhythm' | 'ai' | 'codex' | 'manual'; summary: string;
  audioKind?: string; audioName?: string; audioFingerprint?: string; sourceKind: 'demo' | 'file';
  audioRevisionId?: string;
  sourceMode?: 'ambient' | 'granular' | 'mixed'; sourceSummary?: string;
  referenceMode?: 'none' | 'original' | 'source';
  musicReference?: MusicReferenceProfile;
  styleNote?: string;
  musicDirection?: string;
  musicProfile?: SavedMusicProfile;
  musicStyleSource?: 'auto' | 'user';
  motionGuide?: MotionMusicGuide;
  videoRevision?: VideoRevisionMeta;
  scoringMode?: ScoringMode;
  narrativeAnalysis?: { videoSha256: string; frameTimes: number[]; confidence: number; uncertainty: string[] };
};
/** The semantic arc must belong to these exact video bytes and cover the film. */
export function hasNarrativeAnalysis(project: ProjectData): boolean {
  const proof = project.narrativeAnalysis;
  if (project.scoringMode !== 'narrative' || !proof || !/^[a-f0-9]{64}$/.test(project.videoSha256 || '') || proof.videoSha256 !== project.videoSha256
    || !Number.isFinite(proof.confidence) || proof.confidence < 0 || proof.confidence > 1
    || !Array.isArray(proof.uncertainty) || !proof.uncertainty.every(v => typeof v === 'string')
    || !Array.isArray(proof.frameTimes) || proof.frameTimes.length < 4 || proof.frameTimes.length > 32
    || proof.frameTimes.some((v, i) => !Number.isFinite(v) || v < 0 || v > project.duration || i > 0 && v <= proof.frameTimes[i - 1])
    || !project.cues.length) return false;
  let end = 0;
  try {
    for (const cue of project.cues) {
      // Legacy emotion-only projects remain readable, but need a fresh executable arrangement.
      const arrangement = validateNarrativeCueSpec(cue.narrative)?.arrangement;
      if (!arrangement || resolveNarrativeLead(project, arrangement).lead !== arrangement.lead || !Number.isFinite(cue.start) || !Number.isFinite(cue.end)
        || Math.abs(cue.start - end) > .02 || cue.end <= cue.start || cue.end > project.duration + .02) return false;
      end = cue.end;
    }
  } catch { return false; }
  return Math.abs(end - project.duration) <= .02;
}
const INDEX = 'mupu-projects-v1';

export function listProjects(): ProjectData[] {
  try { return (JSON.parse(localStorage.getItem(INDEX) || '[]') as ProjectData[]).filter(p => p.version === 1).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)); }
  catch { return []; }
}
export function saveProject(project: ProjectData) {
  const projects = listProjects().filter(p => p.id !== project.id);
  localStorage.setItem(INDEX, JSON.stringify([project, ...projects]));
}
/** Remove only this project's local records. Original files and remote jobs remain. */
export async function deleteProject(id: string) {
  const saved = listProjects().find(p => p.id === id);
  if (!saved) return;
  const database = await db();
  const remaining = listProjects().filter(p => p.id !== id);
  try { localStorage.setItem(INDEX, JSON.stringify(remaining)); }
  catch (error) { database.close(); throw error; }
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction('assets', 'readwrite'), store = tx.objectStore('assets');
      const request = store.openKeyCursor(IDBKeyRange.bound(`${id}:`, `${id}:\uffff`));
      request.onsuccess = () => { const cursor = request.result; if (cursor) { store.delete(cursor.primaryKey); cursor.continue(); } };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(new Error('项目媒体删除失败，已保留项目。请重试。'));
      tx.onabort = tx.onerror;
    });
  } catch (error) {
    if (!listProjects().some(p => p.id === id)) localStorage.setItem(INDEX, JSON.stringify([saved, ...listProjects()]));
    throw error;
  } finally { database.close(); }
}
function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('mupu-media-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('assets');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('浏览器无法保存媒体；你仍可直接导出音频。'));
    request.onblocked = () => reject(new Error('媒体存储被其他窗口占用，请关闭重复的工作台后重试。'));
  });
}
export type ProjectAssetKind = 'video' | 'audio' | 'source-audio' | 'style-reference' | 'revision-base' | 'revision-draft' | 'revision-upload' | 'revision-data' | 'sfx-project' | 'sfx-bgm' | 'suno-style-prompt';
export async function putAsset(id: string, kind: ProjectAssetKind, blob: Blob) {
  const database = await db();
  return new Promise<void>((resolve, reject) => {
    const tx = database.transaction('assets', 'readwrite');
    tx.objectStore('assets').put(blob, `${id}:${kind}`);
    tx.oncomplete = () => { database.close(); resolve(); };
    tx.onerror = () => { database.close(); reject(new Error('媒体保存失败，可能是浏览器存储空间不足。请先导出音频或工程。')); };
    tx.onabort = tx.onerror;
  });
}
export async function getAsset(id: string, kind: ProjectAssetKind): Promise<Blob | undefined> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction('assets', 'readonly');
    const request = tx.objectStore('assets').get(`${id}:${kind}`);
    request.onsuccess = () => { database.close(); resolve(request.result); };
    request.onerror = () => { database.close(); reject(new Error('无法读取已保存的媒体。')); };
  });
}
export function validateProject(input: unknown): ProjectData {
  if (!input || typeof input !== 'object') throw new Error('工程文件格式错误。');
  const p = input as Record<string, unknown>;
  if (p.version !== 1 || typeof p.name !== 'string' || !Array.isArray(p.cues) || !Array.isArray(p.hitPoints)) throw new Error('请选择幕谱导出的 v1 工程 JSON。');
  if (typeof p.duration !== 'number' || !Number.isFinite(p.duration) || p.duration < 3 || p.duration > MAX_VIDEO_SECONDS) throw new Error('工程需包含时长至少 3 秒的有效视频。');
  if (p.cues.length < 1) throw new Error('工程需包含至少一个配乐段落。');
  if (p.scoringMode !== undefined && p.scoringMode !== 'standard' && p.scoringMode !== 'narrative') throw new Error('配乐模式无效。');
  if (p.generationRoute !== undefined && !['structure-original', 'guided-draft'].includes(String(p.generationRoute))) throw new Error('配乐生成路线无效。');
  if (p.musicWorkflow !== undefined && !['model-generation', 'library-edit'].includes(String(p.musicWorkflow))) throw new Error('配乐制作方式无效。');
  const narrativeMode = p.scoringMode === 'narrative';
  let last = 0;
  const cues = p.cues.map((value, index) => {
    if (!value || typeof value !== 'object') throw new Error('配乐段落格式错误。');
    const c = value as Record<string, unknown>;
    if (typeof c.start !== 'number' || typeof c.end !== 'number' || !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.start < 0 || Math.abs(c.start-last) > 0.02 || c.end <= c.start || c.end > (p.duration as number)+0.02) throw new Error('配乐段落需要连续、无重叠，并且在视频时长内。');
    last = c.end;
    if (c.narrative !== undefined && !narrativeMode) throw new Error('情绪编排需要复杂叙事模式。');
    const narrative = narrativeMode ? validateNarrativeCueSpec(c.narrative) : undefined;
    return { id: `A${String(index+1).padStart(2,'0')}`, start: c.start, end: c.end, label: String(c.label || '段落'), emotion: String(c.emotion || '待确认'), energy: clamp(c.energy,0,100,50), description: String(c.description || ''), ...(narrative ? { narrative } : {}) };
  });
  if (Math.abs(last-(p.duration as number)) > 0.02) throw new Error('最后一个段落需要覆盖到视频结尾。');
  const styles = ['epic','ambient','tension','guofeng','emotional','electronic'];
  return {
    version: 1, id: newId(), name: p.name, updatedAt: new Date().toISOString(),
    videoName: String(p.videoName || '重新关联视频'), duration: p.duration,
    videoSha256: typeof p.videoSha256 === 'string' && /^[a-f0-9]{64}$/.test(p.videoSha256) ? p.videoSha256 : undefined,
    width: clamp(p.width,1,16384,1920), height: clamp(p.height,1,16384,1080),
    style: (styles.includes(String(p.style)) ? p.style : 'epic') as MusicStyle,
    brief: String(p.brief || ''), bpm: clamp(p.bpm,50,180,96),
    intensity: clamp(p.intensity,0,100,65), fadeIn: clamp(p.fadeIn,0,10,0.6), fadeOut: clamp(p.fadeOut,0,10,2),
    musicVolume: clamp(p.musicVolume,0,100,75), originalVolume: clamp(p.originalVolume,0,100,25),
    cues, hitPoints: p.hitPoints.filter((t): t is number=>typeof t==='number' && Number.isFinite(t) && t>=0 && t<(p.duration as number)).sort((a,b)=>a-b),
    analysisKind: 'manual', summary: String(p.summary || '导入的配乐方案'),
    sourceKind: p.sourceKind === 'demo' ? 'demo' : 'file',
    ...(p.generationRoute !== undefined ? { generationRoute: p.generationRoute as MusicGenerationRoute } : {}),
    ...(p.musicWorkflow !== undefined ? { musicWorkflow: p.musicWorkflow as ProjectData['musicWorkflow'] } : {}),
    sourceMode: ['ambient','granular','mixed'].includes(String(p.sourceMode)) ? p.sourceMode as ProjectData['sourceMode'] : undefined,
    sourceSummary: typeof p.sourceSummary === 'string' ? p.sourceSummary : undefined,
    referenceMode: p.referenceMode === 'source' ? 'source' : p.referenceMode === 'original' ? 'original' : 'none',
    musicReference: p.musicReference === undefined ? undefined : validateMusicReference(p.musicReference),
    styleNote: typeof p.styleNote === 'string' ? p.styleNote : undefined,
    musicDirection: getMusicDirection(p.musicDirection)?.id,
    musicProfile: validateSavedMusicProfile(p.musicProfile),
    musicStyleSource: p.musicStyleSource === 'user' ? 'user' : 'auto',
    motionGuide: validateMotionMusicGuide(p.motionGuide, p.duration as number),
    ...(narrativeMode ? { scoringMode: 'narrative' as const } : {}),
    // JSON imports need their video re-associated before semantic proof is trusted.
  };
}
function clamp(value: unknown, min: number, max: number, fallback: number) { return typeof value==='number' && Number.isFinite(value) ? Math.min(max,Math.max(min,value)) : fallback; }
