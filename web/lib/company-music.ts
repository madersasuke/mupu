import type { ProjectData, MusicGenerationRoute } from './projects.ts';
import { activeMusicProfile } from './music-profile.ts';
import { validateMotionMusicGuide } from './motion-music-guide.ts';
import { SCORE_PRESETS } from './score-engine.ts';
import { getMusicDirection, recommendDirection } from './music-styles.ts';
import { validateNarrativeCueSpec } from './narrative-arrangement.ts';
import { MAX_PLAN_BYTES } from './media-limits.ts';

export const COMPANY_MUSIC_PROVIDERS = ['yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3'] as const;
export type CompanyMusicProvider = typeof COMPANY_MUSIC_PROVIDERS[number];
export type MusicProvider = 'suno' | CompanyMusicProvider;
export const MUSIC_PROVIDER_LABELS: Record<MusicProvider, string> = {
  suno: 'Suno', yue2: 'YuE2', 'ace-step15xl': 'ACE-Step 1.5 XL', 'stable-audio3': 'Stable Audio 3', 'minimax-music3': 'MiniMax Music 3',
};
export const MUSIC_PROVIDER_ROUTES: Record<MusicProvider, string> = {
  suno: '依据声音源码起伏编排完整草稿，再上传 Suno 添加伴奏。',
  yue2: '音乐预演音频 → 自动转谱 → YuE2 按乐谱演奏。',
  'ace-step15xl': '音乐预演 → 提取旋律与乐句结构 → 按画面风格重新配器，再整理强弱；仍可能保留部分预演音色，需试听。',
  'stable-audio3': '当前音频转换会参考预演音色，改用画面结构与风格文字生成。',
  'minimax-music3': '当前接入不支持预演音频，自动使用画面结构与风格文字生成。',
};
export function isCompanyMusicProvider(value: unknown): value is CompanyMusicProvider {
  return COMPANY_MUSIC_PROVIDERS.includes(value as CompanyMusicProvider);
}
export const STRUCTURE_MUSIC_PROVIDERS = ['suno', 'yue2', 'stable-audio3', 'ace-step15xl', 'minimax-music3'] as const;
export const supportsStructureOriginal = (provider: MusicProvider): provider is typeof STRUCTURE_MUSIC_PROVIDERS[number] =>
  (STRUCTURE_MUSIC_PROVIDERS as readonly string[]).includes(provider);
export const PREVIEW_TEXT_FALLBACK: Partial<Record<MusicProvider,string>> = {
  'stable-audio3': 'Stable 当前音频转换会同时参考预演音色，已切换为基于画面结构的文字生成。',
  'minimax-music3': 'MiniMax 当前接入不支持预演音频，已切换为基于画面结构的文字生成。',
};
export const supportsPreviewAudio = (provider: MusicProvider): boolean => !PREVIEW_TEXT_FALLBACK[provider];
export const companyMusicMode = (provider: CompanyMusicProvider, route?: MusicGenerationRoute) => route === 'structure-original' || !supportsPreviewAudio(provider)
  ? 'text' as const : provider === 'yue2' ? 'score' as const : 'reference' as const;
export const canonicalMusicPlan = (value: unknown): string => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
export const companyReferenceKind = (provider: Exclude<CompanyMusicProvider, 'yue2'>): 'audio-cover' | 'text-timeline' =>
  supportsPreviewAudio(provider) ? 'audio-cover' : 'text-timeline';

/** Composition settings shared with the preview, not a key inferred from images. */
export function musicPlanMetadata(project: Pick<ProjectData, 'style' | 'bpm'>) {
  const preset = SCORE_PRESETS[project.style] || SCORE_PRESETS.epic;
  const key = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][preset.melodyRoot % 12];
  return { bpm: Math.round(Math.min(180, Math.max(40, Number.isFinite(project.bpm) ? project.bpm : 96))),
    keyscale: `${key} ${preset.scale.includes(3) ? 'minor' : 'major'}`, timesignature: '4' };
}

/** Preserve the source time axis without sending frame images or the full project. */
export function serializeMusicPlan(project: ProjectData, options: { endingRetry?: boolean; canonical?: boolean } = {}): string {
  const narrativeMode = project.scoringMode === 'narrative';
  let previousEnd = 0;
  if (narrativeMode) {
    for (const cue of project.cues) {
      if (!validateNarrativeCueSpec(cue.narrative) || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || Math.abs(cue.start - previousEnd) > .02 || cue.end <= cue.start) throw new Error('复杂叙事情绪段落未完成，请先分析情绪转折。');
      previousEnd = cue.end;
    }
    if (!project.cues.length || Math.abs(previousEnd - project.duration) > .02) throw new Error('情绪段落需要覆盖完整视频。');
  }
  const guide = validateMotionMusicGuide(project.motionGuide, project.duration);
  if (!guide) throw new Error('缺少声音源码节奏，已停止提交。');
  const round = (value: number) => Number(value.toFixed(3));
  const selected = getMusicDirection(project.musicDirection);
  const direction = selected?.baseStyle === project.style ? selected : recommendDirection(project.style);
  const tags = direction.englishTags;
  const profile = activeMusicProfile(project) || {
    stylePrompt: [project.styleNote?.trim(), ...tags.filter(tag => tag !== 'instrumental')].filter(Boolean).join(', '),
    instruments: tags.slice(2, -1),
    mood: tags.slice(-1),
    avoid: ['Vocals', 'Singing', 'Choir', 'Spoken words'],
  };
  const metadata = musicPlanMetadata(project);
  const plan = {
    version: 1, bpm: metadata.bpm, style: project.style,
    keyscale: metadata.keyscale, timesignature: metadata.timesignature,
    musicProfile: { stylePrompt: profile.stylePrompt, instruments: profile.instruments, mood: profile.mood, avoid: profile.avoid },
    cues: project.cues.map(({ start, end, label, emotion, energy, description, narrative }) => ({ start, end, label, emotion, energy,
      ...(description !== undefined ? { description } : {}), ...(narrativeMode ? { narrative: validateNarrativeCueSpec(narrative) } : {}) })),
    hitPoints: [...project.hitPoints],
    motionGuide: { sourceSha256: guide.sourceSha256, videoDuration: guide.videoDuration, intervalSeconds: guide.intervalSeconds,
      points: guide.points.map(point => ({ time: round(point.time), energy: round(point.energy) })) },
    ...(project.styleNote !== undefined ? { styleNote: project.styleNote } : {}),
    ...(narrativeMode ? { scoringMode: 'narrative' } : {}),
    ...(options.endingRetry === true ? { endingRetry: true } : {}),
  };
  const text = options.canonical ? canonicalMusicPlan(plan) : JSON.stringify(plan);
  if (new TextEncoder().encode(text).byteLength > MAX_PLAN_BYTES) throw new Error('完整画面方案超过当前服务的请求容量，尚未提交；方案已保留。');
  return text;
}
