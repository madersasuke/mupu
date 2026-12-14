import type { ProjectData } from './projects.ts';
import { prepareYueCoverDraft } from './yue-cover-draft.ts';
import { buildYueScore } from './yue-score.ts';
import { scoreInputSnapshot, scoreSnapshotSha256 } from './score-input.ts';

type Dependencies = { fetcher?: typeof fetch; prepare?: typeof prepareYueCoverDraft; signal?: AbortSignal };

/** The provider and the new generation seed never change the identity of a saved draft. */
export async function reuseOrPrepareGenerationDraft(
  project: ProjectData, seed: number, onProgress?: (value: number) => void,
  { fetcher = fetch, prepare = prepareYueCoverDraft, signal }: Dependencies = {},
) {
  const scoreSha256 = await scoreSnapshotSha256(scoreInputSnapshot(project));
  const query = new URLSearchParams({ projectId: project.id, scoreSha256 });
  const response = await fetcher(`/api/music/drafts?${query}`, { signal });
  if (response.status === 404) {
    const draft = await prepare(project, seed, onProgress);
    return { ...draft, draftSeed: seed, reused: false };
  }
  if (!response.ok) throw new Error('无法核对原草稿，请稍后重试；已有 BGM 已保留。');
  const saved = await response.json();
  if (!saved || !/^[a-f0-9-]{36}$/.test(saved.jobId || '') || saved.projectId !== project.id
    || saved.scoreSha256 !== scoreSha256 || !/^[a-f0-9]{64}$/.test(saved.draftSha256 || '')
    || !Number.isInteger(saved.draftSeed) || saved.draftSeed < 0 || saved.draftSeed > 2147483647
    || !Number.isFinite(saved.videoDuration) || Math.abs(saved.videoDuration - project.duration) > .000001) {
    throw new Error('原草稿与当前视频或配乐方案不匹配，已停止提交。');
  }
  const audio = await fetcher(`/api/music/jobs/${saved.jobId}/draft`, { signal });
  if (!audio.ok) throw new Error('已找到原草稿，但音频读取失败；请重试。');
  const blob = await audio.blob();
  if (!blob.size || blob.size > 64 * 1024 * 1024) throw new Error('已保存草稿的音频大小无效。');
  const bytes = await blob.arrayBuffer();
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
  if (hash !== saved.draftSha256) throw new Error('原草稿音频校验失败，未重新生成或覆盖原文件。');
  const score = buildYueScore({ duration: project.duration, bpm: project.bpm, style: project.style,
    seed: saved.draftSeed, intensity: project.intensity, motionGuide: project.motionGuide,
    fadeIn: project.fadeIn, fadeOut: project.fadeOut, hitPoints: project.hitPoints, cues: project.cues,
    scoringMode: project.scoringMode, styleReference: project.musicReference });
  if (saved.scoreAbc !== undefined) {
    if (typeof saved.scoreAbc !== 'string' || !saved.scoreAbc.trim() || new TextEncoder().encode(saved.scoreAbc).length > 256 * 1024
      || await scoreSnapshotSha256(saved.scoreAbc) !== saved.abcSha256) throw new Error('原草稿的来源乐谱校验失败。');
    score.abc = saved.scoreAbc;
  }
  onProgress?.(100);
  return { score, blob, draftSha256: hash, draftSeed: saved.draftSeed as number, reused: true };
}
