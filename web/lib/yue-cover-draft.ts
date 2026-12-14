import type { ProjectData } from './projects.ts';
import { audioBufferToWav, renderScore } from './score-engine.ts';
import { buildYueScore } from './yue-score.ts';
import { validateMotionMusicGuide } from './motion-music-guide.ts';

/** The source score and uploaded song must come from one picture analysis and seed. */
export async function prepareYueCoverDraft(
  project: ProjectData,
  seed: number,
  onProgress?: (value: number) => void,
  renderer: typeof renderScore = renderScore,
) {
  if (!validateMotionMusicGuide(project.motionGuide, project.duration)) {
    throw new Error('缺少当前视频的声音源码动态，已停止制作配乐草稿。');
  }
  const options = {
    duration: project.duration, bpm: project.bpm, style: project.style, seed, intensity: project.intensity,
    motionGuide: project.motionGuide, fadeIn: project.fadeIn, fadeOut: project.fadeOut,
    hitPoints: project.hitPoints, cues: project.cues, scoringMode: project.scoringMode,
  };
  const score = buildYueScore({ ...options, styleReference: project.musicReference });
  const buffer = await renderer(options, onProgress);
  if (buffer.sampleRate !== 44_100 || buffer.numberOfChannels !== 2
    || buffer.length !== Math.ceil(project.duration * buffer.sampleRate)) {
    throw new Error('音乐草稿的时长或采样格式与当前画面不一致，已停止提交。');
  }
  const blob = audioBufferToWav(buffer);
  if (!globalThis.crypto?.subtle) throw new Error('当前页面无法计算草稿校验值，已停止提交。');
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  const draftSha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return { score, blob, draftSha256 };
}
