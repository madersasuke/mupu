import type { AudioScoreSource } from './audio-revisions';
import { newId } from './id';
import { hasCompleteYueAudit, sha256Text, type YuePublicJob } from './yue-jobs';
import limits from '../../shared/media-limits.json' with {type:'json'};

export type SunoRegionSource = {
  provider: 'suno';
  jobId: string;
  candidateIndex: 0 | 1;
  serialNo?: string | null;
  title?: string;
  stylePrompt: string;
  infillLyrics: string;
  audioDurationSeconds: number;
};

export type RegionEditSource = AudioScoreSource | SunoRegionSource;

export type RegionEditTask = {
  requestId: string; jobId?: string; projectId: string; baseRevisionId: string;
  baseAudioSha256: string; startSeconds: number; endSeconds: number;
  audioDurationSeconds: number; instruction: string; summary: string;
  source: RegionEditSource; scoreSha256: string;
  status: 'unknown' | 'queued' | 'running' | 'completed' | 'failed'; message?: string;
};
export type RegionSelection = { startSeconds: number; endSeconds: number; instruction: string };
const STORAGE = 'mupu-region-edit-v1';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const HASH = /^[a-f0-9]{64}$/i;
const SERIAL = /^[a-zA-Z0-9_-]{1,200}$/;
let submitting = false;

export function readRegionEdit(): RegionEditTask | null {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE) || 'null') as RegionEditTask | null;
    if (!value || !UUID.test(value.requestId) || !UUID.test(value.baseRevisionId) || !HASH.test(value.baseAudioSha256)
      || !HASH.test(value.scoreSha256) || typeof value.projectId !== 'string'
      || value.jobId !== undefined && !UUID.test(value.jobId)
      || typeof value.instruction !== 'string' || !value.instruction.trim()
      || typeof value.summary !== 'string'
      || !Number.isFinite(value.startSeconds) || !Number.isFinite(value.endSeconds)
      || value.startSeconds < 0 || value.endSeconds <= value.startSeconds
      || !['unknown', 'queued', 'running', 'completed', 'failed'].includes(value.status)) return null;
    if (value.source?.provider === 'suno') {
      const span = value.endSeconds - value.startSeconds;
      const maxSunoSeconds = limits.previewSecondsByProvider?.suno || 900;
      if (!UUID.test(value.source.jobId)
        || (value.source.candidateIndex !== 0 && value.source.candidateIndex !== 1)
        || (value.source.serialNo !== undefined && value.source.serialNo !== null && !SERIAL.test(value.source.serialNo))
        || typeof value.source.stylePrompt !== 'string' || !value.source.stylePrompt.trim()
        || typeof value.source.infillLyrics !== 'string' || !value.source.infillLyrics.trim()
        || !Number.isFinite(value.audioDurationSeconds) || value.audioDurationSeconds < 10 || value.audioDurationSeconds > maxSunoSeconds
        || value.endSeconds > value.audioDurationSeconds + 0.05
        || span < 10 - 0.05 || span > Math.min(60, value.audioDurationSeconds) + 0.05) return null;
      return { ...value, status: ['queued', 'running'].includes(value.status) ? 'unknown' : value.status };
    }
    if (!HASH.test((value.source as AudioScoreSource)?.abcSha256)
      || !Number.isFinite(value.audioDurationSeconds) || value.audioDurationSeconds < 1 || value.audioDurationSeconds > limits.yueNativeSeconds
      || value.source?.provider !== 'yue2' || !UUID.test(value.source.jobId)
      || !Number.isSafeInteger(value.source.seed) || value.source.seed < 0 || value.source.seed > 2147483647
      || typeof value.source.stylePrompt !== 'string' || !value.source.stylePrompt.trim()
      || !Number.isFinite(value.source.scoreDurationSeconds) || value.source.scoreDurationSeconds < 1 || value.source.scoreDurationSeconds > limits.yueNativeSeconds
      || typeof value.source.scoreAbc !== 'string' || value.source.scoreAbc.length > 256 * 1024
      || value.endSeconds > value.audioDurationSeconds) return null;
    return { ...value, status: ['queued', 'running'].includes(value.status) ? 'unknown' : value.status };
  } catch { return null; }
}
export function saveRegionEdit(task: RegionEditTask | null): void {
  if (task) localStorage.setItem(STORAGE, JSON.stringify(task));
  else localStorage.removeItem(STORAGE);
}
async function responseJson(response: Response): Promise<Record<string, unknown>> {
  const data = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) throw new Error(typeof data?.message === 'string' ? data.message : typeof data?.error === 'string' ? data.error : '局部修改请求未能完成，请找回原任务。');
  if (!data) throw new Error('局部修改返回的数据无法核对。');
  return data;
}
export async function getAudioScoreSource(jobId: string, candidateIndex: 0 | 1, duration: number, signal?: AbortSignal): Promise<AudioScoreSource> {
  if (!UUID.test(jobId)) throw new Error('原配乐任务编号无效。');
  const data = await responseJson(await fetch(`/api/music/jobs/${jobId}/score`, { signal }));
  if (data.provider !== 'yue2' || data.jobId !== jobId || typeof data.scoreAbc !== 'string'
    || typeof data.abcSha256 !== 'string' || await sha256Text(data.scoreAbc) !== data.abcSha256
    || typeof data.stylePrompt !== 'string' || typeof data.seed !== 'number'
    || typeof data.scoreDurationSeconds !== 'number') throw new Error('原曲乐谱来源无法核对。');
  return { provider: 'yue2', jobId, candidateIndex, scoreAbc: data.scoreAbc, abcSha256: data.abcSha256,
    stylePrompt: data.stylePrompt, seed: data.seed, scoreDurationSeconds: data.scoreDurationSeconds, audioDurationSeconds: duration };
}

export async function getSunoRegionSource(
  jobId: string,
  candidateIndex: 0 | 1,
  duration: number,
  infillLyrics = '[Instrumental Break: Drum Solo]',
  overrideStylePrompt?: string,
  signal?: AbortSignal,
): Promise<SunoRegionSource> {
  if (!UUID.test(jobId)) throw new Error('原苏诺配乐任务编号无效。');
  const data = await responseJson(await fetch(`/api/music/jobs/${jobId}/suno-source?candidate=${candidateIndex}`, { signal }));
  if (data.provider !== 'suno' || data.jobId !== jobId || typeof data.stylePrompt !== 'string') {
    throw new Error('原苏诺音轨来源无法核对。');
  }
  const stylePrompt = (overrideStylePrompt && overrideStylePrompt.trim()) || data.stylePrompt;
  return {
    provider: 'suno',
    jobId,
    candidateIndex,
    serialNo: typeof data.serialNo === 'string' && SERIAL.test(data.serialNo) ? data.serialNo : null,
    ...(typeof data.title === 'string' && data.title.trim() ? { title: data.title.trim() } : {}),
    stylePrompt,
    infillLyrics,
    audioDurationSeconds: duration,
  };
}

export async function submitRegionEdit(input: RegionSelection & {
  projectId: string; projectName: string; baseRevisionId: string; baseAudioSha256: string;
  audioDurationSeconds: number; source: RegionEditSource; summary?: string;
}, signal: AbortSignal, onTask: (task: RegionEditTask | null) => void): Promise<RegionEditTask> {
  if (submitting) throw new Error('局部修改正在准备，请勿重复提交。');
  submitting = true;
  try { return await submitRegionEditOnce(input, signal, onTask); }
  finally { submitting = false; }
}
async function submitRegionEditOnce(input: RegionSelection & {
  projectId: string; projectName: string; baseRevisionId: string; baseAudioSha256: string;
  audioDurationSeconds: number; source: RegionEditSource; summary?: string;
}, signal: AbortSignal, onTask: (task: RegionEditTask | null) => void): Promise<RegionEditTask> {
  const existing = readRegionEdit();
  if (existing && existing.status !== 'failed') throw new Error('请先找回上次局部修改任务，避免重复生成。');
  if (!HASH.test(input.baseAudioSha256) || !UUID.test(input.baseRevisionId)) throw new Error('原音轨版本无法核对。');

  if (input.source.provider === 'suno') {
    const startSeconds = Math.round(input.startSeconds * 10) / 10;
    const endSeconds = Math.round(input.endSeconds * 10) / 10;
    const span = Math.round((endSeconds - startSeconds) * 10) / 10;
    if (span < 10 || span > Math.min(60, input.audioDurationSeconds + 0.05)) {
      throw new Error('苏诺局部调整选区需在 10–60 秒之间。');
    }
    const requestId = newId();
    const scoreSha256 = await sha256Text(JSON.stringify({
      purpose: 'suno-infill-v1',
      projectId: input.projectId,
      baseRevisionId: input.baseRevisionId,
      baseAudioSha256: input.baseAudioSha256,
      sourceJobId: input.source.jobId,
      candidateIndex: input.source.candidateIndex,
      start: startSeconds,
      end: endSeconds,
      infillLyrics: input.source.infillLyrics,
      stylePrompt: input.source.stylePrompt,
    }));
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    const pending = readRegionEdit();
    if (pending && pending.status !== 'failed') throw new Error('另一个局部修改任务已保存，请先找回原任务。');
    const summary = input.summary?.trim() || `苏诺局部调整 ${startSeconds.toFixed(1)}s–${endSeconds.toFixed(1)}s（${input.source.infillLyrics}）`;
    let task: RegionEditTask = {
      requestId,
      projectId: input.projectId,
      baseRevisionId: input.baseRevisionId,
      baseAudioSha256: input.baseAudioSha256,
      startSeconds,
      endSeconds,
      audioDurationSeconds: input.audioDurationSeconds,
      instruction: input.instruction,
      summary,
      source: { ...input.source, audioDurationSeconds: input.audioDurationSeconds },
      scoreSha256,
      status: 'unknown',
      message: '苏诺局部调整请求正在提交；连接中断后只找回此任务。',
    };
    saveRegionEdit(task); onTask(task);
    const form = new FormData();
    form.append('provider', 'suno');
    form.append('mode', 'infill');
    form.append('requestId', requestId);
    form.append('projectId', input.projectId);
    form.append('projectName', input.projectName);
    form.append('videoDuration', String(input.audioDurationSeconds));
    form.append('sourceJobId', input.source.jobId);
    form.append('candidateIndex', String(input.source.candidateIndex));
    if (input.source.serialNo) form.append('continueSerialNo', input.source.serialNo);
    if (input.source.title) form.append('sourceTitle', input.source.title);
    form.append('baseAudioSha256', input.baseAudioSha256);
    form.append('scoreSha256', scoreSha256);
    form.append('startSeconds', String(startSeconds));
    form.append('endSeconds', String(endSeconds));
    form.append('infillLyrics', input.source.infillLyrics);
    form.append('prompt', input.source.stylePrompt);
    const response = await fetch('/api/music/jobs', { method: 'POST', body: form, signal });
    if ([400, 403, 404, 413, 415, 422, 503].includes(response.status)) {
      saveRegionEdit(null); onTask(null);
      await responseJson(response);
    }
    const job = await responseJson(response) as unknown as YuePublicJob;
    verifyRegionJob(task, job);
    task = { ...task, jobId: job.id, status: job.status as RegionEditTask['status'], message: job.message };
    saveRegionEdit(task); onTask(task); return task;
  }

  const plan = await responseJson(await fetch('/api/music/region-plan', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ scoreAbc: input.source.scoreAbc, sourceAbcSha256: input.source.abcSha256,
      stylePrompt: input.source.stylePrompt, instruction: input.instruction,
      startSeconds: input.startSeconds, endSeconds: input.endSeconds,
      audioDurationSeconds: input.audioDurationSeconds, baseAudioSha256: input.baseAudioSha256 }),
  }));
  if (signal.aborted) throw new DOMException('已取消', 'AbortError');
  if (plan.baseAudioSha256 !== input.baseAudioSha256 || plan.sourceAbcSha256 !== input.source.abcSha256
    || plan.startSeconds !== input.startSeconds || plan.endSeconds !== input.endSeconds
    || typeof plan.editedScoreAbc !== 'string' || typeof plan.editedAbcSha256 !== 'string'
    || typeof plan.stylePrompt !== 'string' || typeof plan.summary !== 'string'
    || await sha256Text(plan.editedScoreAbc) !== plan.editedAbcSha256) throw new Error('局部改谱结果与原音轨或选区不一致，已停止生成。');
  const requestId = newId();
  const scoreSha256 = await sha256Text(JSON.stringify({ purpose: 'region-v1', projectId: input.projectId,
    baseRevisionId: input.baseRevisionId, baseAudioSha256: input.baseAudioSha256,
    start: input.startSeconds, end: input.endSeconds, instruction: input.instruction,
    abcSha256: plan.editedAbcSha256, stylePrompt: plan.stylePrompt, seed: input.source.seed }));
  if (signal.aborted) throw new DOMException('已取消', 'AbortError');
  const pending = readRegionEdit();
  if (pending && pending.status !== 'failed') throw new Error('另一个局部修改任务已保存，请先找回原任务。');
  let task: RegionEditTask = { requestId, projectId: input.projectId, baseRevisionId: input.baseRevisionId,
    baseAudioSha256: input.baseAudioSha256, startSeconds: input.startSeconds, endSeconds: input.endSeconds,
    audioDurationSeconds: input.audioDurationSeconds, instruction: input.instruction, summary: plan.summary,
    source: { ...input.source, scoreAbc: plan.editedScoreAbc, abcSha256: plan.editedAbcSha256,
      stylePrompt: plan.stylePrompt, scoreDurationSeconds: input.audioDurationSeconds }, scoreSha256,
    status: 'unknown', message: '局部修改请求正在提交；连接中断后只找回此任务。' };
  // This durable reservation precedes the only inference POST. Recovery is GET only.
  saveRegionEdit(task); onTask(task);
  const form = new FormData();
  form.append('provider', 'yue2'); form.append('mode', 'score'); form.append('requestId', requestId);
  form.append('projectId', input.projectId); form.append('projectName', input.projectName);
  form.append('videoDuration', String(input.audioDurationSeconds)); form.append('scoreAbc', plan.editedScoreAbc);
  form.append('abcSha256', plan.editedAbcSha256); form.append('scoreSha256', scoreSha256);
  form.append('seed', String(input.source.seed)); form.append('prompt', plan.stylePrompt);
  const response = await fetch('/api/music/jobs', { method: 'POST', body: form, signal });
  if ([400, 403, 413, 415, 422, 503].includes(response.status)) {
    saveRegionEdit(null); onTask(null);
    await responseJson(response);
  }
  const job = await responseJson(response) as unknown as YuePublicJob;
  verifyRegionJob(task, job);
  task = { ...task, jobId: job.id, status: job.status as RegionEditTask['status'], message: job.message };
  saveRegionEdit(task); onTask(task); return task;
}

export function verifyRegionJob(task: RegionEditTask, job: YuePublicJob & { baseAudioSha256?: string }): void {
  if (!job.id || !UUID.test(job.id) || task.jobId && task.jobId !== job.id
    || !['queued', 'running', 'completed', 'failed', 'unknown'].includes(job.status || '')) {
    throw new Error('局部修改任务来源与保存的请求不一致，已停止采用。');
  }
  if (task.source.provider === 'suno') {
    if (job.provider !== 'suno' || job.mode !== 'infill'
      || job.scoreSha256 !== task.scoreSha256
      || (job.baseAudioSha256 && job.baseAudioSha256 !== task.baseAudioSha256)) {
      throw new Error('苏诺局部调整任务与保存的请求不一致，已停止采用。');
    }
    return;
  }
  if (job.provider !== 'yue2' || job.mode !== 'score'
    || job.abcSha256 !== task.source.abcSha256 || job.scoreSha256 !== task.scoreSha256) {
    throw new Error('局部修改任务来源与保存的请求不一致，已停止采用。');
  }
}
export async function waitRegionEdit(task: RegionEditTask, signal: AbortSignal,
  onTask: (task: RegionEditTask) => void): Promise<{ task: RegionEditTask; blob: Blob; blobs: Blob[] }> {
  const deadline = Date.now() + 20 * 60 * 1000;
  while (!signal.aborted && Date.now() < deadline) {
    const url = task.jobId ? `/api/music/jobs/${task.jobId}` : `/api/music/requests/${task.requestId}`;
    const job = await responseJson(await fetch(url, { signal })) as unknown as YuePublicJob & { baseAudioSha256?: string };
    verifyRegionJob(task, job);
    task = { ...task, jobId: job.id, status: job.status as RegionEditTask['status'], message: job.message };
    saveRegionEdit(task); onTask(task);
    if (job.status === 'failed') throw new Error(job.message || '局部音乐生成未完成，原曲已保留。');
    if (job.status === 'unknown') throw new Error(job.message || '连接中断，请找回原局部修改任务。');
    if (job.status === 'completed') {
      if (task.source.provider === 'suno') {
        const count = Math.max(1, Math.min(2, Number(job.candidateCount || 1)));
        const blobs: Blob[] = [];
        for (let i = 0; i < count; i++) {
          const response = await fetch(`/api/music/jobs/${job.id}/audio/${i}`, { signal });
          if (!response.ok) throw new Error('苏诺局部调整已生成，但音轨尚未取回，请找回原任务。');
          const blob = await response.blob();
          if (!blob.size || blob.size > 120 * 1024 * 1024) throw new Error('苏诺局部调整返回的音轨无效。');
          blobs.push(blob);
        }
        return { task, blob: blobs[0], blobs };
      }
      if (!hasCompleteYueAudit(job) || job.candidateCount !== 1) throw new Error('局部修改候选未通过原生生成完整性检查，原曲已保留。');
      const response = await fetch(`/api/music/jobs/${job.id}/audio`, { signal });
      if (!response.ok) throw new Error('局部修改已生成，但音轨尚未取回，请找回原任务。');
      const blob = await response.blob();
      if (!blob.size || blob.size > 120 * 1024 * 1024) throw new Error('局部修改返回的音轨无效。');
      return { task, blob, blobs: [blob] };
    }
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, 2500); signal.addEventListener('abort', done, { once: true });
    });
  }
  throw new Error(signal.aborted ? '已停止等待，稍后可找回原局部修改任务。' : '生成等待较久，稍后可找回原任务。');
}
