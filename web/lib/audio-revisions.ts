import { MAX_VIDEO_SECONDS } from './media-limits.ts';
import type { MusicRegionReport } from './music-region';
import { isCompanyMusicProvider, type MusicProvider } from './company-music.ts';
import { validateLibraryAudioSource, type LibraryAudioSource } from './music-library.ts';
import { validateStructureEdit, type StructureEditReport } from './structure-fit.ts';
import type { MusicGenerationRoute } from './projects.ts';
import { selectVisibleRevision } from './music-history.ts';
import { validatePreviewDynamics, type PreviewDynamicsReport } from './preview-dynamics.ts';

export type AudioScoreSource = {
  provider: 'yue2';
  jobId: string;
  candidateIndex: 0 | 1;
  scoreAbc: string;
  abcSha256: string;
  stylePrompt: string;
  seed: number;
  scoreDurationSeconds: number;
  audioDurationSeconds: number;
};

export type AudioSeamIssue = {
  id: string;
  startSeconds: number;
  endSeconds: number;
  kind: 'source-splice' | 'placeholder' | 'bridge-entry' | 'bridge-exit';
  status: 'needs-repair' | 'needs-listening';
  reason: string;
};
export type AudioSeamReview = { version: 1; durationSeconds: number; listeningVerified: false; pendingRanges: AudioSeamIssue[] };

/** Closing an old repair requires the adopted audio to cross its entire range.
 * Unchanged PCM and a generation selection alone never resolve an issue. */
export function reviewAfterRegionReplacement(previous: AudioSeamReview | undefined,
  applied: Pick<MusicRegionReport, 'startFrame' | 'endFrameExclusive' | 'sampleRate' | 'outputFrames'>,
  requestId: string): AudioSeamReview {
  const durationSeconds = applied.outputFrames / applied.sampleRate;
  const startSeconds = applied.startFrame / applied.sampleRate, endSeconds = applied.endFrameExclusive / applied.sampleRate;
  if (![applied.startFrame,applied.endFrameExclusive,applied.outputFrames].every(Number.isSafeInteger) || !Number.isFinite(applied.sampleRate) || applied.sampleRate <= 0
    || ![startSeconds, endSeconds, durationSeconds].every(Number.isFinite) || startSeconds < 0 || endSeconds <= startSeconds || endSeconds > durationSeconds
    || previous && Math.abs(previous.durationSeconds-durationSeconds)>1/applied.sampleRate)
    throw new Error('实际采用范围无效，未关闭旧接点。');
  const pendingRanges = (previous?.pendingRanges || []).filter(issue =>
    !(issue.kind === 'placeholder' ? startSeconds <= issue.startSeconds && endSeconds >= issue.endSeconds : startSeconds < issue.startSeconds && endSeconds > issue.endSeconds)).map(issue => ({...issue}));
  const width = Math.min(.25, (endSeconds - startSeconds) / 4);
  for (const [kind, at] of [['bridge-entry', startSeconds], ['bridge-exit', endSeconds]] as const) {
    if (at <= 0 || at >= durationSeconds) continue;
    pendingRanges.push({id: requestId + '-' + kind, startSeconds: Math.max(0, at - width), endSeconds: Math.min(durationSeconds, at + width),
      kind, status: 'needs-listening', reason: kind === 'bridge-entry' ? '本次采用桥入口待同步试听。' : '本次采用桥出口待同步试听。'});
  }
  return {version: 1, durationSeconds, listeningVerified: false, pendingRanges};
}

export type AudioRevisionMeta = {
  id: string;
  parentId?: string;
  /** Original full song of this revision chain, independent of other drafts in the project. */
  rootId?: string;
  title: string;
  kind: string;
  /** ISO UTC timestamp; presentation-specific time labels are not persisted here. */
  created: string;
  fingerprint: string;
  audioSha256: string;
  generationRoute?: MusicGenerationRoute;
  /** Keep source ancestry and allow undo while removing the entry from the UI. */
  deletedAt?: string;
  scoreSource?: AudioScoreSource;
  generationSource?: { provider: MusicProvider; jobId: string; candidateIndex: 0 | 1; unprocessed?: true };
  librarySource?: LibraryAudioSource;
  structureEdit?: StructureEditReport;
  previewDynamics?: PreviewDynamicsReport;
  seamReview?: AudioSeamReview;
  edit?: {
    startSeconds: number;
    endSeconds: number;
    instruction: string;
    requestId: string;
    summary: string;
    report: MusicRegionReport;
  };
};

export type StoredAudioRevision = { meta: AudioRevisionMeta; blob: Blob };

/** Recover still-effective joins from older saved edit plans before a local edit.
 * A retimed legacy plan lacks an exact sample map, so its whole edited range stays under review. */
export function seamReviewForRevision(meta: AudioRevisionMeta, durationSeconds: number): AudioSeamReview | undefined {
  if (meta.seamReview) return meta.seamReview;
  const plan = meta.structureEdit?.editPlan || meta.librarySource?.edit.plan;
  const pendingRanges: AudioSeamIssue[] = [];
  if (plan?.joins.length) {
    if (Math.abs(plan.durationCorrectionSeconds) > 1e-6 || meta.structureEdit?.retiming) {
      pendingRanges.push({id:'legacy-retimed-joins',startSeconds:0,endSeconds:durationSeconds,kind:'source-splice',status:'needs-listening',
        reason:'历史剪辑含变速，准确接点需重新核对；不能因沿用旧音频自动销项。'});
    } else for (const [index, join] of plan.joins.entries()) {
      const at = join.outputSeconds;
      if (at <= 0 || at >= durationSeconds) continue;
      pendingRanges.push({id:'saved-join-'+index,startSeconds:Math.max(0,at-.25),endSeconds:Math.min(durationSeconds,at+.25),
        kind:'source-splice',status:'needs-listening',reason:'已保存剪辑计划中的接点，音乐连续性待同步试听。'});
    }
  }
  if (meta.edit) {
    for (const [kind, at] of [['bridge-entry',meta.edit.report.startFrame/meta.edit.report.sampleRate],['bridge-exit',meta.edit.report.endFrameExclusive/meta.edit.report.sampleRate]] as const) {
      if (at <= 0 || at >= durationSeconds) continue;
      pendingRanges.push({id:'saved-'+kind,startSeconds:Math.max(0,at-.25),endSeconds:Math.min(durationSeconds,at+.25),
        kind,status:'needs-listening',reason:'历史局部采用的桥两端仍需试听，PCM 保留不代表接点通过。'});
    }
  }
  return pendingRanges.length ? {version:1,durationSeconds,listeningVerified:false,pendingRanges} : undefined;
}


const MAX_REVISIONS = Infinity;
const MAX_TEXT_BYTES = 256 * 1024;
const MAX_BLOB_BYTES = 256 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const textEncoder = new TextEncoder();

function object(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  // Imported metadata never needs getters. Do not invoke an accessor during validation.
  if (Object.values(Object.getOwnPropertyDescriptors(value)).some(item => !('value' in item))) return undefined;
  return value as Record<string, unknown>;
}

function text(value: unknown, maxLength: number, allowEmpty = false): value is string {
  return typeof value === 'string' && value.length <= maxLength && (allowEmpty || value.trim().length > 0)
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}

function boundedText(value: unknown): value is string {
  return text(value, MAX_TEXT_BYTES) && textEncoder.encode(value).byteLength <= MAX_TEXT_BYTES;
}

function numberIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function integerIn(value: unknown, min: number, max: number): value is number {
  return numberIn(value, min, max) && Number.isSafeInteger(value);
}

function uuid(value: unknown): value is string { return typeof value === 'string' && UUID.test(value); }
function hash(value: unknown): value is string { return typeof value === 'string' && SHA256.test(value); }

function isoDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return undefined;
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return undefined;
  const normalized = new Date(milliseconds).toISOString();
  return normalized === (value.includes('.') ? value : value.replace(/Z$/, '.000Z')) ? normalized : undefined;
}

function validateScoreSource(value: unknown): AudioScoreSource | undefined {
  const source = object(value);
  if (!source || source.provider !== 'yue2' || !uuid(source.jobId) ||
      (source.candidateIndex !== 0 && source.candidateIndex !== 1) || !boundedText(source.scoreAbc) ||
      !hash(source.abcSha256) || !text(source.stylePrompt, Infinity) || !integerIn(source.seed, 0, 2_147_483_647) ||
      !numberIn(source.scoreDurationSeconds, Number.MIN_VALUE, MAX_VIDEO_SECONDS) ||
      !numberIn(source.audioDurationSeconds, Number.MIN_VALUE, MAX_VIDEO_SECONDS)) return undefined;
  return {
    provider: 'yue2', jobId: source.jobId.toLowerCase(), candidateIndex: source.candidateIndex,
    scoreAbc: source.scoreAbc, abcSha256: source.abcSha256.toLowerCase(), stylePrompt: source.stylePrompt,
    seed: source.seed, scoreDurationSeconds: source.scoreDurationSeconds, audioDurationSeconds: source.audioDurationSeconds,
  };
}

function validateRegionReport(value: unknown): MusicRegionReport | undefined {
  const report = object(value);
  if (!report || !numberIn(report.sampleRate, 3_000, 384_000) ||
      !integerIn(report.outputFrames, 1, Math.floor(report.sampleRate * MAX_VIDEO_SECONDS)) ||
      !integerIn(report.startFrame, 0, report.outputFrames - 1) ||
      !integerIn(report.endFrameExclusive, report.startFrame + 1, report.outputFrames) ||
      report.regionFrames !== report.endFrameExclusive - report.startFrame ||
      !integerIn(report.fadeFrames, 0, Math.floor((report.regionFrames as number) / 2)) ||
      !integerIn(report.outputChannels, 1, 8) || !numberIn(report.replacementSampleRate, 3_000, 384_000) ||
      !numberIn(report.requestedStartSeconds, 0, MAX_VIDEO_SECONDS) ||
      !numberIn(report.requestedEndSeconds, Number.MIN_VALUE, report.outputFrames / report.sampleRate) ||
      report.requestedEndSeconds <= report.requestedStartSeconds ||
      Math.abs(report.startFrame / report.sampleRate - report.requestedStartSeconds) > 1 / report.sampleRate + 1e-9 ||
      Math.abs(report.endFrameExclusive / report.sampleRate - report.requestedEndSeconds) > 1 / report.sampleRate + 1e-9 ||
      !numberIn(report.replacementDurationSeconds, Number.MIN_VALUE, MAX_VIDEO_SECONDS) ||
      !numberIn(report.durationDeltaSeconds, -1 / report.sampleRate - 1e-9, 1 / report.sampleRate + 1e-9) ||
      Math.abs(report.durationDeltaSeconds - (report.replacementDurationSeconds - (report.regionFrames as number) / report.sampleRate)) > 1e-9 ||
      !['identity', 'mono-expanded', 'mixed-to-mono'].includes(String(report.channelMapping)) ||
      report.outsideSelectionPreserved !== true || report.originalUnchanged !== true ||
      !Array.isArray(report.limitations) || report.limitations.length > 12 ||
      report.limitations.some(item => !text(item, 500))) return undefined;
  return {
    requestedStartSeconds: report.requestedStartSeconds, requestedEndSeconds: report.requestedEndSeconds,
    startFrame: report.startFrame, endFrameExclusive: report.endFrameExclusive,
    regionFrames: report.regionFrames as number, sampleRate: report.sampleRate,
    outputFrames: report.outputFrames, outputChannels: report.outputChannels, fadeFrames: report.fadeFrames,
    replacementSampleRate: report.replacementSampleRate, replacementDurationSeconds: report.replacementDurationSeconds,
    durationDeltaSeconds: report.durationDeltaSeconds,
    channelMapping: report.channelMapping as MusicRegionReport['channelMapping'],
    outsideSelectionPreserved: true, originalUnchanged: true, limitations: [...report.limitations] as string[],
  };
}

function validateSeamReview(value: unknown): AudioSeamReview | undefined {
  const review = object(value);
  if (!review || review.version !== 1 || review.listeningVerified !== false
    || !numberIn(review.durationSeconds, 1, MAX_VIDEO_SECONDS + 2) || !Array.isArray(review.pendingRanges) || review.pendingRanges.length > 512) return undefined;
  const pendingRanges: AudioSeamIssue[] = [], ids = new Set<string>();
  for (const value of review.pendingRanges) {
    const issue = object(value);
    if (!issue || !text(issue.id, 160) || ids.has(issue.id) || !numberIn(issue.startSeconds, 0, review.durationSeconds)
      || !numberIn(issue.endSeconds, Number.MIN_VALUE, review.durationSeconds) || issue.endSeconds <= issue.startSeconds
      || !['source-splice','placeholder','bridge-entry','bridge-exit'].includes(String(issue.kind))
      || !['needs-repair','needs-listening'].includes(String(issue.status)) || !text(issue.reason, 1000)) return undefined;
    ids.add(issue.id);
    pendingRanges.push({id: issue.id, startSeconds: issue.startSeconds, endSeconds: issue.endSeconds,
      kind: issue.kind as AudioSeamIssue['kind'], status: issue.status as AudioSeamIssue['status'], reason: issue.reason});
  }
  return {version: 1, durationSeconds: review.durationSeconds, listeningVerified: false, pendingRanges};
}

/** Return only validated, explicitly supported fields; malformed optional provenance is not discarded. */
export function validateAudioRevision(value: unknown): AudioRevisionMeta | undefined {
  const meta = object(value);
  if (!meta || !uuid(meta.id) || (meta.parentId !== undefined && !uuid(meta.parentId)) ||
      (meta.rootId !== undefined && !uuid(meta.rootId)) ||
      (typeof meta.parentId === 'string' && meta.parentId.toLowerCase() === meta.id.toLowerCase()) ||
      !text(meta.title, 160) || !text(meta.kind, 80) || !boundedText(meta.fingerprint) || !hash(meta.audioSha256)) return undefined;
  const created = isoDate(meta.created);
  if (!created) return undefined;
  if (meta.generationRoute !== undefined && meta.generationRoute !== 'structure-original' && meta.generationRoute !== 'guided-draft') return undefined;
  const deletedAt = meta.deletedAt === undefined ? undefined : isoDate(meta.deletedAt);
  if (meta.deletedAt !== undefined && !deletedAt) return undefined;
  const source = meta.scoreSource === undefined ? undefined : validateScoreSource(meta.scoreSource);
  if (meta.scoreSource !== undefined && !source) return undefined;
  const librarySource = meta.librarySource === undefined ? undefined : validateLibraryAudioSource(meta.librarySource);
  if (meta.librarySource !== undefined && !librarySource) return undefined;
  const structureEdit = meta.structureEdit === undefined ? undefined : validateStructureEdit(meta.structureEdit);
  if (meta.structureEdit !== undefined && (!structureEdit || !uuid(meta.parentId))) return undefined;
  const generation = meta.generationSource === undefined ? undefined : object(meta.generationSource);
  if (meta.generationSource !== undefined && (!generation || generation.provider !== 'suno' && !isCompanyMusicProvider(generation.provider) ||
      !uuid(generation.jobId) || (generation.candidateIndex !== 0 && generation.candidateIndex !== 1)
      || generation.unprocessed !== undefined && generation.unprocessed !== true)) return undefined;
  const previewDynamics = meta.previewDynamics === undefined ? undefined : validatePreviewDynamics(meta.previewDynamics);
  if (meta.previewDynamics !== undefined && (!previewDynamics || !uuid(meta.parentId)
    || meta.generationRoute !== 'guided-draft' || generation?.provider !== 'ace-step15xl' || generation.unprocessed)) return undefined;
  const seamReview = meta.seamReview === undefined ? undefined : validateSeamReview(meta.seamReview);
  if (meta.seamReview !== undefined && !seamReview) return undefined;
  let edit: AudioRevisionMeta['edit'];
  if (meta.edit !== undefined) {
    const input = object(meta.edit);
    if (!input || !uuid(meta.parentId) || !numberIn(input.startSeconds, 0, MAX_VIDEO_SECONDS) ||
        !numberIn(input.endSeconds, Number.MIN_VALUE, MAX_VIDEO_SECONDS) || input.endSeconds <= input.startSeconds ||
        !text(input.instruction, Infinity) || !text(input.summary, Infinity) || !uuid(input.requestId)) return undefined;
    const report = validateRegionReport(input.report);
    if (!report || input.startSeconds !== report.requestedStartSeconds || input.endSeconds !== report.requestedEndSeconds) return undefined;
    if (seamReview && Math.abs(seamReview.durationSeconds-report.outputFrames/report.sampleRate)>1/report.sampleRate) return undefined;
    edit = {
      startSeconds: input.startSeconds, endSeconds: input.endSeconds, instruction: input.instruction,
      requestId: input.requestId.toLowerCase(), summary: input.summary, report,
    };
  }
  return {
    id: meta.id.toLowerCase(), ...(meta.parentId !== undefined ? { parentId: (meta.parentId as string).toLowerCase() } : {}),
    ...(meta.rootId !== undefined ? { rootId: (meta.rootId as string).toLowerCase() } : {}),
    title: meta.title, kind: meta.kind, created, fingerprint: meta.fingerprint, audioSha256: meta.audioSha256.toLowerCase(),
    ...(meta.generationRoute ? { generationRoute: meta.generationRoute as MusicGenerationRoute } : {}),
    ...(deletedAt ? { deletedAt } : {}),
    ...(source ? { scoreSource: source } : {}), ...(edit ? { edit } : {}),
    ...(librarySource ? { librarySource } : {}),
    ...(structureEdit ? { structureEdit } : {}),
    ...(previewDynamics ? { previewDynamics } : {}),
    ...(seamReview ? { seamReview } : {}),
    ...(generation ? { generationSource: { provider: generation.provider as MusicProvider, jobId: (generation.jobId as string).toLowerCase(), candidateIndex: generation.candidateIndex as 0 | 1,
      ...(generation.unprocessed === true ? {unprocessed:true as const}: {}) } } : {}),
  };
}

function parseHistory(value: unknown, maxCount: number): AudioRevisionMeta[] | undefined {
  if (!Array.isArray(value) || value.length > maxCount) return undefined;
  const parsed: AudioRevisionMeta[] = [];
  const byId = new Map<string, AudioRevisionMeta>();
  for (const item of value) {
    const meta = validateAudioRevision(item);
    if (!meta || byId.has(meta.id)) return undefined;
    parsed.push(meta);
    byId.set(meta.id, meta);
  }
  if (parsed.length && !parsed.some(meta => !meta.parentId || meta.rootId === meta.id)) return undefined;
  for (const meta of parsed) {
    if (meta.structureEdit && (!meta.parentId || byId.get(meta.parentId)?.audioSha256 !== meta.structureEdit.originalAudioSha256)) return undefined;
    if (meta.previewDynamics && (!meta.parentId || byId.get(meta.parentId)?.audioSha256 !== meta.previewDynamics.originalAudioSha256)) return undefined;
    const visited = new Set([meta.id]);
    let parent = meta.parentId;
    while (parent && byId.has(parent)) {
      if (visited.has(parent)) return undefined;
      visited.add(parent);
      parent = byId.get(parent)?.parentId;
    }
  }
  return parsed;
}

/** Histories are ordered from the original to the newest retained version. */
export function validateRevisionHistory(value: unknown): AudioRevisionMeta[] | undefined {
  return parseHistory(value, MAX_REVISIONS);
}

/** Validate the selected chain and retain every version. Never silently evict older music. */
export function retainAudioRevisionHistory(revisions: readonly AudioRevisionMeta[], activeId?: string): AudioRevisionMeta[] {
  const parsed = parseHistory(revisions, MAX_REVISIONS);
  if (!parsed) throw new Error('配乐版本记录无效，已保留原有数据。');
  if (!parsed.length) return [];
  const byId = new Map(parsed.map(meta => [meta.id, meta]));
  const active = activeId === undefined ? parsed[parsed.length - 1] : byId.get(activeId.toLowerCase());
  if (!active) throw new Error('当前配乐版本不存在，已保留原有数据。');
  const root = active.rootId === undefined
    ? parsed.find(meta => !meta.parentId || meta.rootId === meta.id)
    : byId.get(active.rootId);
  if (!root || (root.parentId && root.rootId !== root.id)) {
    throw new Error('当前配乐的原版记录不存在或来源不一致，已保留原有数据。');
  }
  return parsed;
}

function projectKey(projectId: string): string {
  // Existing demo projects predate UUID project IDs. Forbid separators that could name another asset.
  if (typeof projectId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(projectId)) {
    throw new Error('工程编号无效，无法保存配乐版本。');
  }
  return `${projectId}:audio-revisions`;
}

function validBlob(value: unknown): value is Blob {
  return typeof Blob === 'function' && value instanceof Blob && value.size > 0 && value.size <= MAX_BLOB_BYTES;
}

function storedRecord(value: unknown): StoredAudioRevision[] | undefined {
  if (value === undefined) return [];
  const record = object(value);
  if (!record || record.version !== 1 || !Array.isArray(record.revisions)) return undefined;
  const entries = record.revisions.map(item => object(item));
  if (entries.some(entry => !entry || !validBlob(entry.blob))) return undefined;
  const metas = validateRevisionHistory(entries.map(entry => entry?.meta));
  return metas?.map((meta, index) => ({ meta, blob: entries[index]!.blob as Blob }));
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('当前环境无法保存配乐版本，请先下载音频。')); return; }
    let settled = false;
    const request = indexedDB.open('mupu-media-v1', 1);
    request.onupgradeneeded = () => {
      if (settled) { request.transaction?.abort(); return; }
      if (!request.result.objectStoreNames.contains('assets')) request.result.createObjectStore('assets');
    };
    request.onsuccess = () => {
      if (settled) { request.result.close(); return; }
      settled = true;
      resolve(request.result);
    };
    request.onerror = () => {
      if (!settled) { settled = true; reject(new Error('无法打开配乐版本存储，请先下载音频后重试。')); }
    };
    request.onblocked = () => {
      if (!settled) { settled = true; reject(new Error('配乐版本存储被其他窗口占用，请关闭重复的工作台后重试。')); }
    };
  });
}

/** Metadata and blobs commit together in one transaction; the legacy `${projectId}:audio` is untouched. */
export async function putAudioRevision(projectId: string, meta: AudioRevisionMeta, blob: Blob): Promise<void> {
  const key = projectKey(projectId);
  const parsed = validateAudioRevision(meta);
  if (!parsed || !validBlob(blob)) throw new Error('配乐版本或音频数据无效，未覆盖原有版本。');
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    let failure: Error | undefined;
    let tx: IDBTransaction;
    try { tx = database.transaction('assets', 'readwrite'); }
    catch { database.close(); reject(new Error('无法写入配乐版本，原有数据保持不变。')); return; }
    tx.oncomplete = () => { database.close(); resolve(); };
    tx.onerror = () => { failure ??= new Error('配乐版本保存失败，可能是存储空间不足；原有版本保持不变。'); };
    tx.onabort = () => { database.close(); reject(failure ?? new Error('配乐版本保存已取消，原有版本保持不变。')); };
    const fail = (error: Error) => { failure = error; tx.abort(); };
    try {
      const store = tx.objectStore('assets');
      const request = store.get(key);
      request.onsuccess = () => {
        try {
          const previous = storedRecord(request.result);
          if (!previous) { fail(new Error('已有配乐版本记录损坏，已停止保存并保留原有数据。')); return; }
          const duplicate = previous.find(entry => entry.meta.id === parsed.id);
          if (duplicate) {
            if (JSON.stringify(duplicate.meta) !== JSON.stringify(parsed)) fail(new Error('配乐版本编号冲突，未覆盖已有版本。'));
            return;
          }
          if (parsed.parentId && !previous.some(entry => entry.meta.id === parsed.parentId)) {
            fail(new Error('修改所依据的配乐版本不存在，未覆盖已有版本。')); return;
          }
          if (parsed.parentId && parsed.rootId) {
            const parent = previous.find(entry => entry.meta.id === parsed.parentId)!.meta;
            const root = previous.find(entry => entry.meta.id === parsed.rootId)?.meta;
            if (!root || (root.parentId && root.rootId !== root.id) || (parent.rootId && parent.rootId !== parsed.rootId)) {
              fail(new Error('修改版本的原曲来源不一致，未覆盖已有版本。')); return;
            }
          }
          const next = [...previous, { meta: parsed, blob }];
          const retained = retainAudioRevisionHistory(next.map(entry => entry.meta), parsed.id);
          const retainedIds = new Set(retained.map(item => item.id));
          store.put({ version: 1, revisions: next.filter(entry => retainedIds.has(entry.meta.id)) }, key);
        } catch { fail(new Error('配乐版本保存失败，原有版本保持不变。')); }
      };
    } catch { fail(new Error('无法写入配乐版本，原有版本保持不变。')); }
  });
}

/** Return stored blobs for the caller to hash and decode before enabling restoration or further edits. */
export async function listAudioRevisions(projectId: string): Promise<StoredAudioRevision[]> {
  const key = projectKey(projectId);
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    let result: StoredAudioRevision[] = [];
    let failure: Error | undefined;
    let tx: IDBTransaction;
    try { tx = database.transaction('assets', 'readonly'); }
    catch { database.close(); reject(new Error('无法读取配乐版本。')); return; }
    tx.oncomplete = () => { database.close(); resolve(result); };
    tx.onerror = () => { failure ??= new Error('无法读取配乐版本。'); };
    tx.onabort = () => { database.close(); reject(failure ?? new Error('配乐版本读取已取消。')); };
    try {
      const request = tx.objectStore('assets').get(key);
      request.onsuccess = () => {
        const parsed = storedRecord(request.result);
        if (!parsed) { failure = new Error('已保存的配乐版本记录无效，请重新关联原音轨。'); tx.abort(); return; }
        result = parsed;
      };
    } catch { failure = new Error('无法读取配乐版本。'); tx.abort(); }
  });
}

/** Commit visibility and the active legacy audio in the same media transaction. */
export async function setAudioRevisionDeleted(projectId: string, revisionId: string, deleted: boolean, preferredActiveId?: string): Promise<{ revisions: AudioRevisionMeta[]; activeId?: string }> {
  const key = projectKey(projectId);
  if (!uuid(revisionId)) throw new Error('配乐版本编号无效。');
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    let result: { revisions: AudioRevisionMeta[]; activeId?: string };
    let failure: Error | undefined;
    const tx = database.transaction('assets', 'readwrite'), store = tx.objectStore('assets');
    tx.oncomplete = () => { database.close(); resolve(result); };
    tx.onerror = () => { failure ??= new Error('配乐版本删除或恢复失败，请重试。'); };
    tx.onabort = () => { database.close(); reject(failure || new Error('配乐版本修改已取消。')); };
    const request = store.get(key);
    request.onsuccess = () => {
      try {
        const entries = storedRecord(request.result);
        if (!entries || !entries.some(item => item.meta.id === revisionId)) throw new Error('配乐版本不存在或记录损坏。');
        const next = entries.map(item => {
          if (item.meta.id !== revisionId) return item;
          const { deletedAt: _previous, ...meta } = item.meta;
          return { blob: item.blob, meta: { ...meta, ...(deleted ? { deletedAt: new Date().toISOString() } : {}) } };
        });
        const revisions = next.map(item => item.meta), active = selectVisibleRevision(revisions, preferredActiveId);
        store.put({ version: 1, revisions: next }, key);
        if (active) store.put(next.find(item => item.meta.id === active.id)!.blob, `${projectId}:audio`);
        else store.delete(`${projectId}:audio`);
        result = { revisions, activeId: active?.id };
      } catch (error) { failure = error instanceof Error ? error : new Error('配乐版本修改失败。'); tx.abort(); }
    };
  });
}
