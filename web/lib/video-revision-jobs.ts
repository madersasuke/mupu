import { MAX_VIDEO_SECONDS, MAX_PLAN_BYTES, MAX_MOTION_POINTS, MAX_REFERENCE_BYTES, previewDurationLimit } from './media-limits.ts';
import { newId } from './id.ts';
import { hasCompleteReferenceAudit, isYueJobStatus, sha256Text, type YuePublicJob } from './yue-jobs.ts';
import { validateNarrativeCueSpec } from './narrative-arrangement.ts';

type RevisionPlanBase = {
  version: 1; baseRevisionId: string; baseAudioSha256: string;
  newVideoSha256: string; sourceDurationSeconds: number;
  repairRanges: { start: number; end: number }[];
};
export type VideoRevisionPlan = RevisionPlanBase & (
  { sourceKind?: undefined; oldVideoSha256: string } |
  { sourceKind: 'uploaded-bgm'; oldVideoSha256?: never }
);
export type VideoRevisionTask = {
  requestId: string; jobId?: string; projectId: string; baseRevisionId: string; baseAudioSha256: string;
  provider: 'ace-step15xl'; mode: 'reference';
  draftSha256: string; scoreSha256: string; abcSha256: string; musicPlanSha256: string;
  targetDurationSeconds: number; seed: number; revision: VideoRevisionPlan;
  status: 'unknown' | 'queued' | 'running' | 'completed' | 'failed'; message?: string;
};
export type VideoRevisionInput = {
  projectId: string; projectName: string; baseRevisionId: string; baseAudioSha256: string;
  videoDuration: number; seed: number; draftWav: Blob; draftSha256: string;
  scoreAbc: string; abcSha256: string; scoreSha256: string; prompt: string; musicPlan: string;
};
export type VideoRevisionJob = YuePublicJob & { videoDuration?: number; sourceAbcSha256?: string; planSha256?: string };
const STORAGE = 'mupu-video-revision-job-v1';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
let submitting = false;
const badPlan = (): never => { throw new Error('新版视频的补写方案、原音轨或时间范围无法核对。'); };
const number = (n: unknown, min: number, max: number): number => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max ? n : badPlan();
const text = (value: unknown, max: number): string => typeof value === 'string' && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) ? value : badPlan();
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) return badPlan();
  return value as Record<string, unknown>;
}
function list<T>(value: unknown, max: number, map: (v: unknown) => T): T[] {
  return Array.isArray(value) && value.length <= max ? value.map(map) : badPlan();
}
function revisionPlan(raw: unknown, duration: number): VideoRevisionPlan {
  if(!Number.isFinite(duration)||duration<=0||duration>previewDurationLimit('ace-step15xl'))return badPlan();
  const value = object(raw, ['version', 'sourceKind', 'baseAudioSha256', 'baseRevisionId', 'oldVideoSha256', 'newVideoSha256', 'sourceDurationSeconds', 'repairRanges']);
  if (value.version !== 1 || !UUID.test(String(value.baseRevisionId)) ||
    ![value.baseAudioSha256, value.newVideoSha256].every(v => typeof v === 'string' && HASH.test(v))) return badPlan();
  const uploadedBgm = Object.hasOwn(value, 'sourceKind');
  if (uploadedBgm ? value.sourceKind !== 'uploaded-bgm' || Object.hasOwn(value, 'oldVideoSha256')
    : typeof value.oldVideoSha256 !== 'string' || !HASH.test(value.oldVideoSha256)) return badPlan();
  let end = 0;
  const repairRanges = list(value.repairRanges, Infinity, rawRange => {
    const range = object(rawRange, ['start', 'end']);
    const start = number(range.start, end, duration), next = number(range.end, start, duration);
    if (next <= start) return badPlan(); end = next; return { start, end: next };
  });
  if (!repairRanges.length) return badPlan();
  const base = { baseAudioSha256: value.baseAudioSha256 as string, baseRevisionId: value.baseRevisionId as string };
  const rest = { newVideoSha256: value.newVideoSha256 as string,
    sourceDurationSeconds: number(value.sourceDurationSeconds, Number.MIN_VALUE, Infinity), repairRanges };
  return uploadedBgm ? { version: 1, sourceKind: 'uploaded-bgm', ...base, ...rest }
    : { version: 1, ...base, oldVideoSha256: value.oldVideoSha256 as string, ...rest };
}

/** Match the server's validatedMusicPlan property order before hashing its public planSha256. */
export function canonicalVideoRevisionMusicPlan(raw: string, duration: number): { text: string; revision: VideoRevisionPlan } {
  if (typeof raw !== 'string' || encoder.encode(raw).length > MAX_PLAN_BYTES) return badPlan();
  let parsed: unknown; try { parsed = JSON.parse(raw); } catch { return badPlan(); }
  const v = object(parsed, ['version', 'bpm', 'style', 'musicProfile', 'cues', 'hitPoints', 'motionGuide', 'keyscale', 'timesignature', 'styleNote', 'revision', 'scoringMode']);
  if (v.scoringMode !== undefined && v.scoringMode !== 'narrative') return badPlan();
  const narrativeMode = v.scoringMode === 'narrative';
  if (v.version !== 1 || !Number.isInteger(v.bpm)) return badPlan();
  const profile = object(v.musicProfile, ['stylePrompt', 'instruments', 'mood', 'avoid']);
  const guide = object(v.motionGuide, ['sourceSha256', 'videoDuration', 'intervalSeconds', 'points']);
  if (typeof guide.sourceSha256 !== 'string' || !HASH.test(guide.sourceSha256) || Math.abs(number(guide.videoDuration, 1, MAX_VIDEO_SECONDS) - duration) > .05) return badPlan();
  const when = (value: unknown) => number(value, 0, duration + .05);
  const strings = (value: unknown) => list(value, Infinity, v => text(v, Infinity));
  let previousEnd = 0, previousPoint = -1;
  const plan = { version: 1, bpm: number(v.bpm, 30, 300), style: text(v.style, 300),
    musicProfile: { stylePrompt: text(profile.stylePrompt, Infinity), instruments: strings(profile.instruments), mood: strings(profile.mood), avoid: strings(profile.avoid) },
    cues: list(v.cues, Infinity, rawCue => {
      const cue = object(rawCue, ['start', 'end', 'label', 'emotion', 'energy', 'description', ...(narrativeMode ? ['narrative'] : [])]);
      const start = when(cue.start), end = when(cue.end);
      if (end <= start || start < previousEnd - .001 || narrativeMode && Math.abs(start - previousEnd) > .02) return badPlan(); previousEnd = end;
      const narrative = narrativeMode ? validateNarrativeCueSpec(cue.narrative) : undefined;
      if (narrativeMode && !narrative) return badPlan();
      return { start, end, label: text(cue.label, Infinity), emotion: text(cue.emotion, Infinity), energy: number(cue.energy, 0, 100),
        ...(cue.description !== undefined ? { description: text(cue.description, Infinity) } : {}), ...(narrative ? { narrative } : {}) };
    }), hitPoints: list(v.hitPoints, Infinity, when),
    motionGuide: { sourceSha256: guide.sourceSha256, videoDuration: guide.videoDuration, intervalSeconds: number(guide.intervalSeconds, .01, 180),
      points: list(guide.points, MAX_MOTION_POINTS, rawPoint => {
        const p = object(rawPoint, ['time', 'energy']), time = when(p.time);
        if (time <= previousPoint) return badPlan(); previousPoint = time;
        return { time, energy: number(p.energy, 0, 1) };
      }) },
    ...(v.keyscale !== undefined ? { keyscale: text(v.keyscale, 80) } : {}),
    ...(v.timesignature !== undefined ? { timesignature: text(v.timesignature, 20) } : {}),
    ...(v.styleNote !== undefined ? { styleNote: text(v.styleNote, Infinity) } : {}),
    ...(narrativeMode ? { scoringMode: 'narrative' } : {}), revision: revisionPlan(v.revision, duration) };
  if (narrativeMode && Math.abs(previousEnd - duration) > .02) return badPlan();
  const result = JSON.stringify(plan);
  if (!plan.cues.length || !plan.motionGuide.points.length || encoder.encode(result).length > MAX_PLAN_BYTES) return badPlan();
  return { text: result, revision: plan.revision };
}

function validTask(value: unknown): value is VideoRevisionTask {
  if (!value || typeof value !== 'object') return false;
  const v = value as VideoRevisionTask;
  if (!UUID.test(v.requestId) || v.jobId !== undefined && !UUID.test(v.jobId) || !UUID.test(v.baseRevisionId)
    || typeof v.projectId !== 'string' || !/^[\w-]{1,200}$/.test(v.projectId)
    || v.provider !== 'ace-step15xl' || v.mode !== 'reference' || !isYueJobStatus(v.status)
    || ![v.baseAudioSha256, v.draftSha256, v.scoreSha256, v.abcSha256, v.musicPlanSha256].every(h => typeof h === 'string' && HASH.test(h))
    || !Number.isFinite(v.targetDurationSeconds) || v.targetDurationSeconds < 1 || v.targetDurationSeconds > MAX_VIDEO_SECONDS
    || !Number.isSafeInteger(v.seed) || v.seed < 0 || v.seed > 2147483647
    || v.message !== undefined && (typeof v.message !== 'string' || v.message.length > 8000)) return false;
  try { const revision = revisionPlan(v.revision, v.targetDurationSeconds); return revision.baseAudioSha256 === v.baseAudioSha256 && revision.baseRevisionId === v.baseRevisionId; }
  catch { return false; }
}
export function readVideoRevisionTask(): VideoRevisionTask | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE) || 'null');
    if (!validTask(value)) return null;
    return ['queued', 'running'].includes(value.status) ? { ...value, status: 'unknown', message: '上次新版配乐任务需要按原编号恢复，不会重新提交。' } : value;
  } catch { return null; }
}
export function saveVideoRevisionTask(task: VideoRevisionTask | null): void {
  if (!task) { localStorage.removeItem(STORAGE); return; }
  if (!validTask(task)) throw new Error('新版配乐任务记录无效，已停止保存。');
  const raw = localStorage.getItem(STORAGE);
  if (raw) {
    const previous = readVideoRevisionTask();
    if (!previous) throw new Error('上次新版配乐记录损坏，请核对原任务后再清除记录。');
    if (previous.requestId !== task.requestId && previous.status !== 'failed') throw new Error('请先找回上次新版配乐任务，避免重复生成。');
    if (previous.requestId === task.requestId) {
      const immutable = ['projectId', 'baseRevisionId', 'baseAudioSha256', 'draftSha256', 'scoreSha256', 'abcSha256', 'musicPlanSha256', 'targetDurationSeconds', 'seed'] as const;
      if (immutable.some(k => previous[k] !== task[k]) || JSON.stringify(previous.revision) !== JSON.stringify(task.revision)
        || previous.jobId && previous.jobId !== task.jobId) throw new Error('新版配乐身份已变化，不能覆盖原任务。');
    }
  }
  const serialized = JSON.stringify(task);
  localStorage.setItem(STORAGE, serialized);
  if (localStorage.getItem(STORAGE) !== serialized) throw new Error('新版配乐任务未能持久保存，已停止提交。');
}
const abort = (signal: AbortSignal) => { if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('已取消', 'AbortError'); };
async function digest(bytes: ArrayBuffer): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('当前页面无法计算音乐草稿校验值。');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
}
function verifyDraft(bytes: ArrayBuffer, duration: number) {
  const view = new DataView(bytes), label = (i: number) => String.fromCharCode(...new Uint8Array(bytes, i, 4));
  const bad = () => { throw new Error('新版草稿必须是完整目标时长的 44.1 kHz 双声道 16-bit PCM WAV。'); };
  if (bytes.byteLength < 44 || label(0) !== 'RIFF' || label(8) !== 'WAVE' || view.getUint32(4, true) + 8 !== bytes.byteLength) return bad();
  let format = false, frames: number | undefined;
  for (let offset = 12; offset < bytes.byteLength;) {
    if (offset + 8 > bytes.byteLength) return bad();
    const name = label(offset), size = view.getUint32(offset + 4, true), start = offset + 8, end = start + size;
    if (end + (size & 1) > bytes.byteLength) return bad();
    if (name === 'fmt ') {
      if (format || size < 16 || view.getUint16(start, true) !== 1 || view.getUint16(start + 2, true) !== 2 ||
        view.getUint32(start + 4, true) !== 44100 || view.getUint32(start + 8, true) !== 176400 ||
        view.getUint16(start + 12, true) !== 4 || view.getUint16(start + 14, true) !== 16) return bad();
      format = true;
    } else if (name === 'data') { if (frames !== undefined || size % 4) return bad(); frames = size / 4; }
    offset = end + (size & 1);
  }
  if (!format || frames !== Math.ceil(duration * 44100)) return bad();
}
async function responseJson(response: Response): Promise<VideoRevisionJob> {
  const value = await response.json().catch(() => null) as (VideoRevisionJob & { error?: string }) | null;
  if (!response.ok) throw new Error(value?.message || value?.error || '新版配乐请求未完成，请按原请求编号恢复。');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('新版配乐返回的数据无法核对。');
  return value;
}
export function verifyVideoRevisionJob(task: VideoRevisionTask, job: VideoRevisionJob): void {
  if (!validTask(task) || !job || !UUID.test(job.id || '') || task.jobId && job.id !== task.jobId ||
    job.provider !== 'ace-step15xl' || job.mode !== 'reference' || !isYueJobStatus(job.status) ||
    job.draftSha256 !== task.draftSha256 || job.scoreSha256 !== task.scoreSha256 || job.abcSha256 !== task.abcSha256 ||
    job.sourceAbcSha256 !== task.abcSha256 || job.planSha256 !== task.musicPlanSha256 || job.videoDuration !== task.targetDurationSeconds) {
    throw new Error('新版配乐任务来源与原音轨、草稿或补写方案不一致，已停止采用。');
  }
  if (job.status === 'completed' && (job.candidateCount !== 1 || !hasCompleteReferenceAudit(job, 'ace-step15xl', task.targetDurationSeconds))) {
    throw new Error('新版配乐候选未通过参考输入完整性检查，原曲已保留。');
  }
}

export async function submitVideoRevision(input: VideoRevisionInput, signal: AbortSignal,
  onTask: (task: VideoRevisionTask | null) => void): Promise<VideoRevisionTask> {
  if (submitting) throw new Error('新版配乐正在准备，请勿重复提交。');
  submitting = true;
  try {
    input = { ...input };
    abort(signal);
    const existing = readVideoRevisionTask();
    if (localStorage.getItem(STORAGE) && (!existing || existing.status !== 'failed')) throw new Error('请先找回上次新版配乐任务，避免重复生成。');
    if (!/^[\w-]{1,200}$/.test(input.projectId) || !input.projectName?.trim() || input.projectName.length > 200 ||
      !UUID.test(input.baseRevisionId) || ![input.baseAudioSha256, input.draftSha256, input.abcSha256, input.scoreSha256].every(h => HASH.test(h)) ||
      !Number.isSafeInteger(input.seed) || input.seed < 0 || input.seed > 2147483647 || !Number.isFinite(input.videoDuration) || input.videoDuration < 1 || input.videoDuration > MAX_VIDEO_SECONDS ||
      typeof input.prompt !== 'string' || !input.prompt.trim() || typeof input.scoreAbc !== 'string' || !input.scoreAbc.trim() ||
      encoder.encode(input.scoreAbc).length > 256 * 1024 || !(input.draftWav instanceof Blob) || input.draftWav.size < 44 || input.draftWav.size > MAX_REFERENCE_BYTES) {
      throw new Error('新版配乐输入、草稿或原音轨版本无效。');
    }
    const plan = canonicalVideoRevisionMusicPlan(input.musicPlan, input.videoDuration);
    if (plan.revision.baseRevisionId !== input.baseRevisionId || plan.revision.baseAudioSha256 !== input.baseAudioSha256) return badPlan();
    const scoreAbc = input.scoreAbc.replace(/\r\n?/g, '\n'), bytes = await input.draftWav.arrayBuffer();
    abort(signal); verifyDraft(bytes, input.videoDuration);
    const [draftHash, abcHash, musicPlanSha256] = await Promise.all([digest(bytes), sha256Text(scoreAbc), sha256Text(plan.text)]);
    abort(signal);
    if (draftHash !== input.draftSha256 || abcHash !== input.abcSha256) throw new Error('新版草稿或 ABC 校验值与提交内容不一致，已停止生成。');
    let task: VideoRevisionTask = { requestId: newId(), projectId: input.projectId, baseRevisionId: input.baseRevisionId, baseAudioSha256: input.baseAudioSha256,
      provider: 'ace-step15xl', mode: 'reference', draftSha256: draftHash, scoreSha256: input.scoreSha256, abcSha256: abcHash, musicPlanSha256,
      targetDurationSeconds: input.videoDuration, seed: input.seed, revision: plan.revision, status: 'unknown', message: '新版配乐请求正在提交；连接中断后只找回此任务。' };
    saveVideoRevisionTask(task); onTask(task);
    if (signal.aborted) { saveVideoRevisionTask(null); onTask(null); abort(signal); }
    const form = new FormData();
    for (const [name, value] of Object.entries({ provider: 'ace-step15xl', mode: 'reference', requestId: task.requestId,
      projectId: input.projectId, projectName: input.projectName, videoDuration: String(input.videoDuration), seed: String(input.seed), prompt: input.prompt,
      draftSha256: draftHash, scoreAbc, abcSha256: abcHash, scoreSha256: input.scoreSha256, musicPlan: plan.text })) form.append(name, value);
    form.append('draftSong', new Blob([bytes], { type: 'audio/wav' }), 'video-revision-draft.wav');
    // The only inference POST. Clear only definite pre-acceptance rejections;
    // network errors, 503 and unknown receipts remain reserved for GET recovery.
    const response = await fetch('/api/music/jobs', { method: 'POST', body: form, signal });
    if ([400, 403, 413, 415, 422].includes(response.status)) {
      saveVideoRevisionTask(null); onTask(null);
    }
    const job = await responseJson(response);
    verifyVideoRevisionJob(task, job);
    task = { ...task, jobId: job.id, status: job.status as VideoRevisionTask['status'], message: job.message };
    saveVideoRevisionTask(task); onTask(task); return task;
  } finally { submitting = false; }
}

export async function waitVideoRevision(task: VideoRevisionTask, signal: AbortSignal,
  onTask: (task: VideoRevisionTask) => void): Promise<{ task: VideoRevisionTask; blob: Blob; job: VideoRevisionJob }> {
  if (!validTask(task)) throw new Error('新版配乐任务记录无效。');
  const deadline = Date.now() + 20 * 60 * 1000;
  while (Date.now() < deadline) {
    abort(signal);
    const url = task.jobId ? `/api/music/jobs/${task.jobId}` : `/api/music/requests/${task.requestId}`;
    const job = await responseJson(await fetch(url, { signal }));
    verifyVideoRevisionJob(task, job);
    task = { ...task, jobId: job.id, status: job.status as VideoRevisionTask['status'], message: job.message };
    saveVideoRevisionTask(task); onTask(task); abort(signal);
    if (job.status === 'failed') throw new Error(job.message || '新版配乐生成未完成，原曲已保留。');
    if (job.status === 'unknown') throw new Error(job.message || '连接中断，请按原请求编号找回新版配乐任务。');
    if (job.status === 'completed') {
      const response = await fetch(`/api/music/jobs/${job.id}/audio`, { signal });
      if (!response.ok) throw new Error('新版配乐已生成，但音轨尚未取回，请找回原任务。');
      const blob = await response.blob(); abort(signal);
      if (!blob.size || blob.size > 120 * 1024 * 1024) throw new Error('新版配乐返回的音轨无效。');
      return { task, blob, job };
    }
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, 2500); signal.addEventListener('abort', done, { once: true });
      if (signal.aborted) done();
    });
  }
  throw new Error('新版配乐等待较久，稍后可找回原任务。');
}
