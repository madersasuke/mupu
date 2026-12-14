import { MAX_VIDEO_SECONDS } from './media-limits.ts';
import { companyMusicMode, companyReferenceKind, isCompanyMusicProvider, supportsStructureOriginal, type CompanyMusicProvider } from './company-music.ts';

export type YueJobStatus = 'idle' | 'preparing' | 'queued' | 'running' | 'completed' | 'failed' | 'unknown';

export type CompanyDurationFailure = {
  jobId: string;
  provider: 'minimax-music3';
  promptId: string;
  graphSha256: string;
  draftSha256?: string;
  inputKind?: 'picture-structure';
  planSha256?: string;
  scoreSha256: string;
  sourceAbcSha256?: string;
  targetDurationSeconds: number;
  actualDurationSeconds: number;
  reason: 'duration-limit-without-eos';
};

export type MiniMaxCompletionAudit = {
  type: 'mupu-minimax-picture-control';
  version: 1;
  jobId: string;
  provider: 'minimax-music3';
  seed: number;
  captionSHA: string;
  lyricsSHA: string;
  nativeGenerateSHA: string;
  minFrames: number;
  maxFrames: number;
  actualFrames: number;
  stopReason: 'eos' | 'limit';
  seconds: number;
  sampleRate: 44100;
  channels: 2;
  audioFrames: number;
  audioDurationSeconds: number;
  naturalEosVerified: boolean;
  musicalEndingVerified: false;
  requiresEndingReview?: boolean;
  promptId: string;
  graphSha256: string;
  draftSha256?: string;
  inputKind?: 'picture-structure';
  planSha256?: string;
  scoreSha256: string;
  sourceAbcSha256?: string;
};

export type YueJobView = {
  id?: string;
  requestId?: string;
  projectId?: string;
  projectName?: string;
  provider?: CompanyMusicProvider;
  mode?: 'score' | 'reference' | 'text';
  status: YueJobStatus;
  stage?: string;
  message?: string;
  progress?: number;
  candidateCount?: number;
  dismissedCandidateIndices?: (0 | 1)[];
  scoreSha256?: string;
  planSha256?: string;
  abcSha256?: string;
  draftSha256?: string;
  scoreSeed?: number;
  scoreLimitations?: string[];
  imported?: boolean;
  qualityRejected?: boolean;
  endingRetryRequired?: boolean;
  failureCode?: string;
  confirmedFailure?: boolean;
  durationFailure?: CompanyDurationFailure;
  fitPolicyVersion?: number;
};

export type YuePublicJob = {
  id?: string;
  provider?: string;
  mode?: string;
  status?: string;
  stage?: string;
  message?: string;
  progress?: number;
  candidateCount?: number;
  scoreSha256?: string;
  planSha256?: string;
  inputKind?: 'picture-structure';
  structureAudit?: {
    jobId: string; provider: 'suno'; inputKind: 'picture-structure'; planSha256: string; scoreSha256: string;
    promptSha256: string; generationAttemptId: string; instrumentalEnabled: true; audioReferenceConsumed: false;
  };
  abcSha256?: string;
  draftSha256?: string;
  videoDuration?: number;
  failureCode?: string;
  confirmedFailure?: boolean;
  durationFailure?: CompanyDurationFailure;
  completionAudit?: MiniMaxCompletionAudit;
  referenceAudit?: {
    jobId: string;
    provider: CompanyMusicProvider;
    referenceKind: 'audio-cover' | 'text-timeline';
    draftSha256?: string;
    inputKind?: 'picture-structure';
    planSha256?: string;
    scoreSha256: string;
    sourceAbcSha256?: string;
    graphSha256: string;
    promptId: string;
    sourceDurationSeconds: number;
    outputDurationSeconds: number;
    audioReferenceConsumed: boolean;
    previewControl?: 'semantic-codes-without-timbre';
  };
  coverAudit?: {
    jobId: string;
    draftSha256: string;
    scoreSha256: string;
    sourceAbcSha256: string;
    abcSha256: string;
    sourceDurationSeconds: number;
    instrumentalOnlyVerified: true;
    melodyPreserved: true;
  };
  generationAudit?: {
    truncated: boolean;
    frames: number;
    durationSeconds: number;
    abcSha256: string;
    generatedAbcSha256?: string;
  };
};

export type YueCapability = {
  id: string;
  name?: string;
  configured: boolean;
  available?: boolean;
  modes?: string[];
  input?: string;
  maxVideoSeconds?: number;
};

export function matchesYueReceipt(saved: YueJobView, data: YuePublicJob, ownerProjectId: string): boolean {
  const provider = saved.provider || 'yue2';
  const mode = saved.mode || companyMusicMode(provider);
  const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const inputsMatch = mode === 'text' ? supportsStructureOriginal(provider) && hash(saved.planSha256)
    && data.planSha256 === saved.planSha256 && saved.abcSha256 === undefined && data.abcSha256 === undefined
    && saved.draftSha256 === undefined && data.draftSha256 === undefined
    : Boolean(saved.abcSha256 && data.abcSha256 === saved.abcSha256 && data.draftSha256 === saved.draftSha256);
  return Boolean(data.provider === provider && data.mode === mode
    && saved.requestId && saved.projectId === ownerProjectId
    && hash(saved.scoreSha256) && data.scoreSha256 === saved.scoreSha256 && inputsMatch
    && (!saved.id || data.id === saved.id));
}

/** A terminal code alone cannot authorize another model submission. */
export function hasConfirmedDurationFailure(saved: YueJobView, data: YuePublicJob, ownerProjectId: string): boolean {
  const failure = data.durationFailure;
  const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  return Boolean(data.status === 'failed' && data.provider === 'minimax-music3'
    && data.failureCode === 'COMPANY_DURATION_LIMIT' && data.confirmedFailure === true
    && matchesYueReceipt(saved, data, ownerProjectId) && failure && data.id && failure.jobId === data.id
    && failure.provider === data.provider && failure.reason === 'duration-limit-without-eos'
    && (data.mode === 'text' ? failure.inputKind === 'picture-structure' && hash(data.planSha256) && failure.planSha256 === data.planSha256
      && failure.draftSha256 === undefined && failure.sourceAbcSha256 === undefined
      : hash(data.draftSha256) && failure.draftSha256 === data.draftSha256 && hash(data.abcSha256) && failure.sourceAbcSha256 === data.abcSha256)
    && hash(data.scoreSha256) && failure.scoreSha256 === data.scoreSha256
    && hash(failure.graphSha256)
    && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(failure.promptId)
    && Number.isFinite(data.videoDuration) && data.videoDuration! > 0 && data.videoDuration! <= MAX_VIDEO_SECONDS
    && Number.isFinite(failure.targetDurationSeconds) && Math.abs(failure.targetDurationSeconds - data.videoDuration!) <= .05
    && Number.isFinite(failure.actualDurationSeconds) && failure.actualDurationSeconds > 0 && failure.actualDurationSeconds <= 600);
}

export function hasCompleteReferenceAudit(job: YuePublicJob, provider: CompanyMusicProvider, sourceDuration: number): boolean {
  if (provider === 'yue2' && job.mode !== 'text' || job.provider !== provider || !['reference','text'].includes(job.mode || '')) return false;
  const audit = job.referenceAudit;
  const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
  // Older frozen ACE/Stable text-only reference jobs stay recoverable. New
  // guided graphs require audio; their source hashes and consumption are bound.
  const referenceKinds = job.mode === 'text' || provider === 'yue2' ? ['text-timeline']
    : ['ace-step15xl','stable-audio3'].includes(provider) ? ['text-timeline','audio-cover'] : [companyReferenceKind(provider)];
  return Boolean(audit && job.id && audit.jobId === job.id && audit.provider === provider
    && referenceKinds.includes(audit.referenceKind)
    && audit.audioReferenceConsumed === (audit.referenceKind === 'audio-cover')
    && (audit.previewControl === undefined || audit.previewControl === 'semantic-codes-without-timbre'
      && provider === 'ace-step15xl' && job.mode === 'reference' && audit.audioReferenceConsumed === true)
    && (job.mode === 'text' ? audit.inputKind === 'picture-structure' && audit.referenceKind === 'text-timeline' && audit.audioReferenceConsumed === false
      && hash(job.planSha256) && audit.planSha256 === job.planSha256 && audit.draftSha256 === undefined && audit.sourceAbcSha256 === undefined
      && job.draftSha256 === undefined && job.abcSha256 === undefined
      : hash(job.draftSha256) && audit.draftSha256 === job.draftSha256 && hash(job.abcSha256) && audit.sourceAbcSha256 === job.abcSha256)
    && hash(job.scoreSha256) && audit.scoreSha256 === job.scoreSha256
    && hash(audit.graphSha256) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(audit.promptId)
    && Number.isFinite(sourceDuration) && sourceDuration > 0
    && Number.isFinite(audit.sourceDurationSeconds) && Math.abs(audit.sourceDurationSeconds - sourceDuration) <= 0.05
    && Number.isFinite(audit.outputDurationSeconds) && audit.outputDurationSeconds > 0 && audit.outputDurationSeconds <= MAX_VIDEO_SECONDS + 2);
}

/** Limits are verified candidate boundaries, never evidence of a natural EOS. */
export function verifiedMinimaxCompletion(job: YuePublicJob, sourceDuration: number): MiniMaxCompletionAudit | undefined {
  if (job.status !== 'completed' || !hasCompleteReferenceAudit(job, 'minimax-music3', sourceDuration)) return undefined;
  const audit = job.completionAudit, reference = job.referenceAudit!;
  const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!audit || audit.type !== 'mupu-minimax-picture-control' || audit.version !== 1
    || audit.provider !== 'minimax-music3' || audit.jobId !== job.id
    || !Number.isSafeInteger(audit.seed) || audit.seed < 0 || audit.seed > 2147483647
    || audit.promptId !== reference.promptId || audit.graphSha256 !== reference.graphSha256
    || audit.draftSha256 !== reference.draftSha256 || audit.scoreSha256 !== reference.scoreSha256 || audit.sourceAbcSha256 !== reference.sourceAbcSha256
    || audit.inputKind !== reference.inputKind || audit.planSha256 !== reference.planSha256
    || !hash(audit.captionSHA) || !hash(audit.lyricsSHA) || !hash(audit.nativeGenerateSHA)
    || !Number.isSafeInteger(audit.minFrames) || !Number.isSafeInteger(audit.maxFrames)
    || audit.minFrames < 1 || audit.minFrames >= audit.maxFrames || audit.maxFrames > 7500
    || !Number.isSafeInteger(audit.actualFrames) || audit.actualFrames < audit.minFrames || audit.actualFrames > audit.maxFrames
    || audit.seconds !== audit.actualFrames / 25 || audit.sampleRate !== 44100 || audit.channels !== 2
    || audit.musicalEndingVerified !== false) return undefined;
  const limit = audit.stopReason === 'limit';
  if (!['eos', 'limit'].includes(audit.stopReason) || audit.naturalEosVerified !== !limit
    || (audit.requiresEndingReview === undefined ? false : audit.requiresEndingReview) !== limit
    || (limit ? audit.actualFrames !== audit.maxFrames : audit.actualFrames >= audit.maxFrames)) return undefined;
  const audioFrames = Math.floor(audit.actualFrames * 1764 / 512) * 512;
  if (audit.audioFrames !== audioFrames || audit.audioDurationSeconds !== audioFrames / 44100
    || Math.abs(audit.audioDurationSeconds - reference.outputDurationSeconds) > .000001) return undefined;
  return audit;
}

/** Resolve only a proven submitted score or its verified instrumental transcription. */
export function verifiedYueAbcSha256(job: YuePublicJob): string | undefined {
  if(job.mode==='text')return job.videoDuration&&hasCompleteReferenceAudit(job,'yue2',job.videoDuration)
    &&/^[a-f0-9]{64}$/.test(job.generationAudit?.abcSha256||'')&&/^[a-f0-9]{64}$/.test(job.generationAudit?.generatedAbcSha256||'')
    ?job.generationAudit!.abcSha256:undefined;
  const cover = job.coverAudit;
  if (job.draftSha256 === undefined && cover === undefined) return job.abcSha256;
  const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
  return cover && Boolean(job.id) && cover.jobId === job.id
    && hash(job.draftSha256) && cover.draftSha256 === job.draftSha256
    && hash(job.scoreSha256) && cover.scoreSha256 === job.scoreSha256
    && hash(job.abcSha256) && cover.sourceAbcSha256 === job.abcSha256
    && hash(cover.abcSha256) && Number.isFinite(cover.sourceDurationSeconds) && cover.sourceDurationSeconds > 0
    && cover.instrumentalOnlyVerified === true && cover.melodyPreserved === true
    ? cover.abcSha256 : undefined;
}

export function hasCompleteYueAudit(job: YuePublicJob): boolean {
  if (job.mode === 'text') {
    const audit = job.generationAudit;
    return Boolean(job.provider === 'yue2' && job.videoDuration && hasCompleteReferenceAudit(job, 'yue2', job.videoDuration)
      && audit?.truncated === false && Number.isSafeInteger(audit.frames) && audit.frames > 0
      && Number.isFinite(audit.durationSeconds) && audit.durationSeconds > 0
      && /^[a-f0-9]{64}$/.test(audit.abcSha256 || '') && /^[a-f0-9]{64}$/.test(audit.generatedAbcSha256 || '')
      && Math.abs(audit.durationSeconds - job.referenceAudit!.outputDurationSeconds) < .05);
  }
  if (job.provider !== undefined && job.provider !== 'yue2' || job.mode !== undefined && job.mode !== 'score') return false;
  const audit = job.generationAudit;
  const expectedAbcSha256 = verifiedYueAbcSha256(job);
  return Boolean(expectedAbcSha256 && audit && audit.truncated === false && audit.abcSha256 === expectedAbcSha256
    && Number.isFinite(audit.frames) && audit.frames > 0
    && Number.isFinite(audit.durationSeconds) && audit.durationSeconds > 0);
}

const STORAGE_KEY = 'mupu-yue-job-v1';
const statuses: YueJobStatus[] = ['idle', 'preparing', 'queued', 'running', 'completed', 'failed', 'unknown'];

export function isYueJobStatus(value: unknown): value is Exclude<YueJobStatus, 'idle' | 'preparing'> {
  return value === 'queued' || value === 'running' || value === 'completed' || value === 'failed' || value === 'unknown';
}

export function readYueJob(): YueJobView {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') as YueJobView | null;
    if (!raw || !statuses.includes(raw.status)) return { status: 'idle' };
    if (raw.provider !== undefined && !isCompanyMusicProvider(raw.provider)) return { status: 'idle' };
    // Preserve old MiniMax reference receipts after new jobs switch to text.
    if (raw.mode !== undefined && !((raw.provider || 'yue2') === 'yue2' ? ['score','text'] : ['reference','text']).includes(raw.mode)) return { status: 'idle' };
    if (raw.status === 'preparing' && !raw.id && !raw.requestId) return { status: 'idle' };
    if (raw.status === 'preparing' || raw.status === 'queued' || raw.status === 'running') {
      return { ...raw, status: 'unknown', message: '上次任务需要按原请求编号核对；不会自动重新提交。' };
    }
    return raw;
  } catch {
    return { status: 'idle' };
  }
}

export function persistYueJob(job: YueJobView): void {
  if (job.status === 'idle') localStorage.removeItem(STORAGE_KEY);
  else {
    // A delayed React render must not replace a durably reserved request with
    // its earlier, still-preparing view while POST is in flight.
    let existing: YueJobView | null = null;
    try { existing = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') as YueJobView | null; }
    catch { /* Replace an unreadable previous record with the current task. */ }
    if (existing?.status === 'unknown' && existing.requestId && existing.requestId !== job.requestId) return;
    if (existing?.requestId === job.requestId && existing?.status === 'unknown' && job.status === 'preparing') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(job));
  }
}

export function yueJobUrl(id: string): string {
  return `/api/music/jobs/${encodeURIComponent(id)}`;
}

export function yueAudioUrl(id: string, index: 0 | 1): string {
  return `${yueJobUrl(id)}/audio${index ? '/1' : ''}`;
}

export async function getYueCapability(signal?: AbortSignal, providerId: CompanyMusicProvider = 'yue2'): Promise<YueCapability> {
  const providers = await getCompanyCapabilities(signal);
  const provider = providers.find(item => item.id === providerId);
  if (!provider) throw new Error('服务端未提供此音乐模型的能力状态。');
  return provider;
}

export async function getCompanyCapabilities(signal?: AbortSignal): Promise<YueCapability[]> {
  const response = await fetch('/api/music/capabilities', { signal });
  if (!response.ok) throw new Error('无法读取公司音乐模型配置。');
  const data = await response.json() as { providers?: YueCapability[] };
  if (!Array.isArray(data.providers)) throw new Error('服务端未提供有效的音乐模型能力状态。');
  return data.providers.filter(item => isCompanyMusicProvider(item.id) && typeof item.configured === 'boolean');
}

export async function sha256Text(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('当前页面无法计算 ABC 乐谱校验值，已停止提交。');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function seedFromRequestId(requestId: string): number {
  let hash = 2166136261;
  for (let index = 0; index < requestId.length; index++) {
    hash = Math.imul(hash ^ requestId.charCodeAt(index), 16777619);
  }
  return (hash >>> 0) % 2147483646 + 1;
}
