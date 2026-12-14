import type { ProjectData } from './projects';
import { validAnalysis, type CodexVisionAnalysis } from './codex-vision.ts';
import { getMusicDirection, recommendDirection } from './music-styles.ts';
import { validateMusicProfile, resolveNarrativeLead } from './music-profile.ts';
import { narrativeArrangementTreatment, validateNarrativeArrangementSpec } from './narrative-arrangement.ts';

export function applyCodexVision(p: ProjectData, vision: CodexVisionAnalysis): ProjectData {
  const narrative = vision.scoringMode === 'narrative';
  if (narrative !== (p.scoringMode === 'narrative')) throw new Error('视觉分析模式已改变，请重新分析画面。');
  if (narrative && (!validAnalysis(vision) || vision.duration !== p.duration)) throw new Error('复杂叙事分段与当前视频不一致。');
  const direction = getMusicDirection(vision.musicDirectionId) ?? recommendDirection(vision.suggestedMusicStyle);
  const profile = validateMusicProfile(vision.musicProfile);
  const keepUserDirection = p.musicStyleSource === 'user';
  const identity = { style: keepUserDirection ? p.style : direction.baseStyle,
    musicDirection: keepUserDirection ? p.musicDirection : direction.id,
    musicProfile: profile ? { ...profile, directionId: direction.id, baseStyle: direction.baseStyle } : undefined,
    styleNote: p.styleNote };
  const cues = vision.scoringMode === 'narrative' ? vision.narrativeArc.map((segment, index) => {
    const supplied = validateNarrativeArrangementSpec(segment.arrangement);
    const arrangement = supplied ? { ...supplied, lead: resolveNarrativeLead(identity, supplied).lead } : undefined;
    return {
    id: `N${String(index + 1).padStart(2, '0')}`, start: segment.start, end: segment.end,
    label: segment.label, emotion: segment.emotion, energy: segment.energy,
    description: `${arrangement ? `本段编配：${narrativeArrangementTreatment(arrangement)}。` : ''}画面证据：${segment.reason}。${segment.uncertainty.length ? `不确定：${segment.uncertainty.join('；')}。` : ''}保持同一主题与配器身份，情绪通过和声、音域、奏法和织体发展，不只改变音量；全程纯音乐。`,
    narrative: { mood: segment.mood, tension: segment.tension, transition: segment.transition,
      ...(arrangement ? { arrangement } : {}) },
    };
  }) : p.cues.map(cue => {
    const third = Math.min(2, Math.floor((cue.start + cue.end) * .5 / p.duration * 3));
    const scene = vision.emotionByThirds[third];
    return { ...cue, emotion: scene.mood, energy: Math.round(cue.energy * .55 + scene.energy * .45),
      description: `${cue.description}\n画面情绪建议：${scene.reason}。延续同一个旋律动机，只调整编配、和声与力度。` };
  });
  const uncertainty = vision.scoringMode === 'narrative'
    ? [...new Set([...vision.uncertainty, ...vision.narrativeArc.flatMap(segment => segment.uncertainty)])]
    : vision.uncertainty;
  return { ...p, style: identity.style,
    musicDirection: identity.musicDirection,
    musicStyleSource: keepUserDirection ? 'user' : 'auto',
    musicProfile: identity.musicProfile,
    analysisKind: 'codex', cues,
    ...(vision.scoringMode === 'narrative' ? { narrativeAnalysis: /^[a-f0-9]{64}$/i.test(p.videoSha256 || '') ? {
      videoSha256: p.videoSha256!, frameTimes: [...vision.frameTimes], confidence: vision.confidence, uncertainty,
    } : undefined } : {}),
    brief: `${vision.musicDirection}\n全片只用一首连贯纯器乐，旋律随画面发展，开头和结尾是完整乐句。`,
    summary: (vision.scoringMode === 'narrative'
      ? `Codex 根据 ${vision.frameTimes.length} 张带时间码的实际关键帧识别可见情绪转折（证据强度 ${Math.round(vision.confidence * 100)}%，不等于剧情确定性）。\n未知：${uncertainty.join('；') || '抽帧之间的动作、对白与人物意图不能确定。'}\n可见内容：${vision.sceneDescription}\n视觉质感：${vision.visualStyle}；叙事气质：${vision.narrativeTone}\n${vision.narrativeArc.map(segment => `${segment.start}–${segment.end} 秒 ${segment.label}：${segment.emotion}；${segment.reason}`).join('\n')}`
      : `Codex 根据 9 张带时间码的关键帧给出的画面建议（证据强度 ${Math.round(vision.confidence * 100)}%，不等于剧情确定性）。\n可见内容：${vision.sceneDescription}\n视觉质感：${vision.visualStyle}；叙事气质：${vision.narrativeTone}\n开头：${vision.emotionByThirds[0].mood}，${vision.emotionByThirds[0].reason}\n发展：${vision.emotionByThirds[1].mood}，${vision.emotionByThirds[1].reason}\n结尾：${vision.emotionByThirds[2].mood}，${vision.emotionByThirds[2].reason}\n未知：${vision.uncertainty.join('；') || '九帧之间的动作和对白仍需人工核对。'}`),
  };
}
