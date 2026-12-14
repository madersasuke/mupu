import type { ProjectData } from './projects';
import { hasNarrativeAnalysis } from './projects';
import type { AudioRevisionMeta } from './audio-revisions';
import { analyzeVideo, makeRhythmCues, type VideoInfo } from './video-analysis';
import { analyzeVideoRevision, type VideoRevisionMap } from './video-revision-map';
import { reconformAudio, type AudioReconformReport } from './audio-reconform';
import { analyzeCodexVision } from './codex-vision';
import { applyCodexVision } from './apply-codex-vision';
import { prepareAutomaticSource, attachAutomaticSource } from './auto-scoring';
import { extractMotionMusicGuide } from './motion-music-guide';
import { floatWav } from './audio-pcm';
import { audioBufferToWav } from './score-engine';
import { buildYueScore } from './yue-score';
import { buildMusicPrompts } from './music-prompts';
import { serializeMusicPlan } from './company-music';
import { seedFromRequestId, sha256Text } from './yue-jobs';
import { newId } from './id';
import { narrativeCueTimeline } from './narrative-arrangement';

export type VideoRevisionMeta = {
  version: 1; parentProjectId: string; parentProjectName: string;
  /** Absent in existing video-to-video revisions. */
  sourceKind?: 'uploaded-bgm';
  baseRevisionId: string; baseTitle: string; baseAudioSha256: string;
  oldVideoSha256?: string; newVideoSha256: string; oldDuration: number; newDuration: number;
  draftSha256: string; uploadSha256: string; dataSha256: string;
  status: 'ready' | 'completed'; completedJobId?: string;
  /** Frozen score inputs for the submitted task; later style edits must remain visibly stale. */
  submittedFingerprint?: string;
  preservedSeconds: number; repairSeconds: number; repairCount: number;
};
export type VideoRevisionData = {
  version: 1; projectId: string; baseAudioSha256: string; newVideoSha256: string;
  map: VideoRevisionMap; report: AudioReconformReport;
  audioPicturePlan?: import('./audio-picture-map').AudioPicturePlanReport;
  sourceTempo?: { bpm: number | null; confidence: number; measuredSeconds: number };
};
export async function hashRevisionBlob(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
}
function stop(signal: AbortSignal) { if (signal.aborted) throw new DOMException('已取消', 'AbortError'); }

/** Freeze a new branch; this function never writes the original project or submits inference. */
export async function prepareVideoRevision(input: {
  original: ProjectData; originalFile: File; originalInfo?: VideoInfo | null;
  revision: AudioRevisionMeta; baseBlob: Blob; baseBuffer: AudioBuffer; newFile: File;
}, signal: AbortSignal, reportProgress: (label: string, progress: number | null) => void) {
  const { original, originalFile, revision, baseBlob, baseBuffer, newFile } = input;
  reportProgress('保存原曲并核对视频版本', null);
  const [baseAudioSha256, oldVideoSha256, newVideoSha256] = await Promise.all([
    hashRevisionBlob(baseBlob), hashRevisionBlob(originalFile), hashRevisionBlob(newFile),
  ]);
  stop(signal);
  if (baseAudioSha256 !== revision.audioSha256 || original.videoSha256 && original.videoSha256 !== oldVideoSha256)
    throw new Error('原视频或选中 BGM 与项目记录不一致，请重新关联原文件。');
  const oldInfo = input.originalInfo || await analyzeVideo(originalFile, n => reportProgress('读取原片剪辑', n * 100), signal);
  if (Math.abs(oldInfo.duration - original.duration) > .02) throw new Error('原视频时长与项目不一致。');
  const info = await analyzeVideo(newFile, n => reportProgress('读取新版画面与节奏', n * 100), signal);
  const map: VideoRevisionMap = oldVideoSha256 === newVideoSha256 ? {
    version: 1, oldDuration: oldInfo.duration, newDuration: info.duration, samplingLimited: true,
    resolution: { oldSeconds: 0, newSeconds: 0 }, oldUnmatched: [], newUnmatched: [],
    matches: [{ oldStart: 0, oldEnd: oldInfo.duration, newStart: 0, newEnd: info.duration,
      confidence: 1, kind: 'retained', boundaryUncertaintySeconds: 0,
      evidence: [{ oldTime: 0, newTime: 0, similarity: 1 }] }],
    warnings: ['前后视频文件 SHA-256 完全一致，沿用原片对应关系。'],
  } : await analyzeVideoRevision(oldInfo, info, { signal, onProgress: n => reportProgress('比较前后镜头', n * 100) });
  stop(signal);
  const rhythm = makeRhythmCues(info, original.style);
  let project: ProjectData = { ...original, id: newId(), name: newFile.name.replace(/\.[^.]+$/, '') + ' · 沿用原曲',
    updatedAt: new Date().toISOString(), videoName: newFile.name, videoSha256: newVideoSha256,
    duration: info.duration, width: info.width, height: info.height, sourceKind: 'file',
    cues: rhythm.cues, hitPoints: rhythm.hitPoints, summary: rhythm.summary, analysisKind: 'rhythm',
    musicStyleSource: 'user', audioKind: undefined, audioName: undefined, audioFingerprint: undefined,
    audioRevisionId: undefined, motionGuide: undefined, sourceSummary: undefined, videoRevision: undefined, narrativeAnalysis: undefined,
  };
  reportProgress('理解新版情绪，保留原曲的风格与配器', null);
  const vision = await analyzeCodexVision(info, signal, project.scoringMode || 'standard');
  stop(signal);
  if (vision.kind === 'codex') {
    const analyzed = applyCodexVision(project, vision.analysis);
    project = { ...analyzed, style: original.style, musicDirection: original.musicDirection,
      musicProfile: original.musicProfile, musicStyleSource: 'user', bpm: original.bpm,
      brief: original.brief, styleNote: original.styleNote, musicReference: original.musicReference };
  }
  if (project.scoringMode === 'narrative' && !hasNarrativeAnalysis(project)) throw new Error('新版视频的情绪转折尚未解析完成，原项目和原曲已保留。请连接 Codex 后重新导入新版。');
  const source = await prepareAutomaticSource(newFile, { signal, seed: seedFromRequestId(newVideoSha256),
    onProgress: n => reportProgress('自动生成新版的声音源码', n) });
  stop(signal);
  project = { ...attachAutomaticSource(project, source), motionGuide: extractMotionMusicGuide(source.buffer, await hashRevisionBlob(source.blob)) };
  reportProgress('保留原曲片段，整理需要补写的范围', null);
  const conform = reconformAudio({ source: baseBuffer, revisionMap: map, bpm: original.bpm });
  const draft = floatWav(conform.draft);
  // Resample only the model guide. Protected final PCM always comes from the original-rate draft.
  const context = new OfflineAudioContext(2, Math.ceil(project.duration * 44100), 44100);
  const node = context.createBufferSource(); node.buffer = conform.draft; node.connect(context.destination); node.start();
  const upload = audioBufferToWav(await context.startRendering());
  stop(signal);
  const data: VideoRevisionData = { version: 1, projectId: project.id, baseAudioSha256, newVideoSha256, map, report: conform.report };
  const dataBlob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const [draftSha256, uploadSha256, dataSha256] = await Promise.all([hashRevisionBlob(draft), hashRevisionBlob(upload), hashRevisionBlob(dataBlob)]);
  const meta: VideoRevisionMeta = { version: 1, parentProjectId: original.id, parentProjectName: original.name,
    baseRevisionId: revision.id, baseTitle: revision.title, baseAudioSha256, oldVideoSha256, newVideoSha256,
    oldDuration: original.duration, newDuration: project.duration, draftSha256, uploadSha256, dataSha256,
    status: 'ready', preservedSeconds: conform.report.preservedFrames / conform.report.sampleRate,
    repairSeconds: conform.repairRanges.reduce((sum, range) => sum + range.endSeconds - range.startSeconds, 0),
    repairCount: conform.repairRanges.length };
  project.videoRevision = meta;
  stop(signal);
  return { project, info, source, data, dataBlob, draft, upload, completeBuffer: conform.buffer };
}

export async function makeVideoRevisionRequest(project: ProjectData, data: VideoRevisionData, draftWav: Blob) {
  const meta = project.videoRevision;
  if (!meta || meta.newVideoSha256 !== project.videoSha256 || data.projectId !== project.id
    || data.baseAudioSha256 !== meta.baseAudioSha256 || data.newVideoSha256 !== meta.newVideoSha256
    || data.map.sourceKind !== meta.sourceKind || data.report.sourceKind !== meta.sourceKind
    || !data.report.repairRanges.length) throw new Error('新版适配记录不完整，请重新上传新版。');
  const seed = seedFromRequestId(newId());
  const score = buildYueScore({ ...project, seed, styleReference: project.musicReference });
  const abcSha256 = await sha256Text(score.abc);
  const plan = JSON.parse(serializeMusicPlan(project));
  plan.revision = { version: 1, baseAudioSha256: meta.baseAudioSha256, baseRevisionId: meta.baseRevisionId,
    ...(meta.sourceKind==='uploaded-bgm'?{sourceKind:'uploaded-bgm'}:{oldVideoSha256:meta.oldVideoSha256}), newVideoSha256: meta.newVideoSha256,
    sourceDurationSeconds: data.report.sourceDurationSeconds,
    repairRanges: data.report.repairRanges.map(range => ({ start: range.startSeconds, end: Math.min(project.duration, range.endSeconds) })) };
  const musicPlan = JSON.stringify(plan);
  const uploaded = meta.sourceKind==='uploaded-bgm';
  const musicalPlan = uploaded ? undefined : buildMusicPrompts(project, 'ace-step15xl');
  const ranges = data.report.repairRanges.map(range => `${range.startSeconds.toFixed(2)}-${range.endSeconds.toFixed(2)}s`).join(', ');
  const pictureTimeline = project.scoringMode === 'narrative' ? narrativeCueTimeline(project) : project.cues.map(c=>`${c.start.toFixed(2)}-${c.end.toFixed(2)}s: ${c.emotion}; intensity ${c.energy}/100.`).join('\n');
  const prompt = [
    'Continue the same instrumental composition in the supplied audio. Retain its recognizable melodic theme, harmonic language, instrumental ensemble, performance style and pulse.',
    'Write cohesive musical development only for the masked passages, resolving into the supplied surrounding phrases. Preserve the opening and complete ending. Pure instrumental, no voice, humming, choir or singing.',
    uploaded ? 'The source recording defines the musical style and instrumentation. Keep its recognizable motif, tonal center and natural pulse. Develop that same piece for the picture; do not substitute an unrelated genre or ensemble.' : musicalPlan!.stylePrompt,
    `Passages requiring musical development or seamless joins: ${ranges}.`,
    uploaded ? `Picture timing and energy guide (seconds from the start of the finished film):\n${pictureTimeline}\n${project.styleNote||''}` : project.scoringMode === 'narrative' ? '' : musicalPlan!.arrangementNotes,
  ].join('\n');
  const scoreSha256 = await sha256Text(JSON.stringify({ purpose: 'video-revision-v1', projectId: project.id,
    base: meta.baseAudioSha256, draft: meta.uploadSha256, abcSha256, musicPlan, prompt, seed }));
  return { projectId: project.id, projectName: project.name, baseRevisionId: meta.baseRevisionId,
    baseAudioSha256: meta.baseAudioSha256, videoDuration: project.duration, seed, draftWav,
    draftSha256: meta.uploadSha256, scoreAbc: score.abc, abcSha256, scoreSha256, prompt, musicPlan };
}
