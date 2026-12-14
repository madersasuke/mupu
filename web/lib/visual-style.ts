import type { MusicStyle } from './projects';
import type { VideoFrame, VideoInfo } from './video-analysis';

/** A music texture suggestion from pixels and edit rhythm only, not story recognition. */
export type VisualStyleSuggestion = {
  source: 'local_visual';
  label: string;
  suggestedMusicStyle: MusicStyle;
  /** Strength of the measured visual evidence for this coarse suggestion, not a model probability. */
  confidence: number;
  evidence: string[];
  features: {
    meanBrightness: number;
    meanSaturation: number | null;
    meanWarmth: number | null;
    meanMotion: number;
    cutRatePerMinute: number;
    sampledFrames: number;
  };
  /** Motion-based arrangement energy hints for opening, development, ending. */
  energyByThirds: [number, number, number];
  semanticStatus: 'not_inferred';
};

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
const round = (value: number, places = 2) => Number(value.toFixed(places));

function usableFrames(info: VideoInfo): VideoFrame[] {
  return info.frames.filter(frame =>
    Number.isFinite(frame.time) && frame.time >= 0 && frame.time <= info.duration &&
    Number.isFinite(frame.brightness) && Number.isFinite(frame.motion),
  ).sort((a, b) => a.time - b.time);
}

function sectionEnergy(frames: VideoFrame[], cuts: number[], duration: number, index: number): number {
  const start = duration * index / 3;
  const end = duration * (index + 1) / 3;
  const section = frames.filter(frame => frame.time >= start && (index === 2 ? frame.time <= end : frame.time < end));
  const motion = clamp(mean(section.map(frame => clamp(frame.motion))) / 0.12);
  const cutCount = cuts.filter(time => time >= start && (index === 2 ? time <= end : time < end)).length;
  // A cut is an accent candidate; it cannot reveal the event or its emotional meaning.
  return Math.round(clamp(20 + 57 * motion + 18 * clamp(cutCount / 3), 15, 90));
}

/**
 * Infer a coarse visual profile from local keyframe measurements. Color, brightness,
 * frame difference, and candidate cuts can suggest music density. They cannot identify
 * characters, setting, plot, narrative genre, or the intended emotion of a scene.
 */
export function inferVisualStyle(info: VideoInfo): VisualStyleSuggestion {
  if (!Number.isFinite(info.duration) || info.duration <= 0) throw new Error('视频时长无效，无法估计视觉风格。');
  const frames = usableFrames(info);
  const cuts = [...new Set(info.cutPoints.filter(time => Number.isFinite(time) && time > 0 && time < info.duration))];
  const brightness = clamp(mean(frames.map(frame => clamp(frame.brightness))));
  const motion = clamp(mean(frames.map(frame => clamp(frame.motion))));
  const saturationValues = frames.filter(frame => Number.isFinite(frame.saturation)).map(frame => clamp(frame.saturation!));
  const warmthValues = frames.filter(frame => Number.isFinite(frame.warmth)).map(frame => clamp(frame.warmth!, -1, 1));
  const saturation = saturationValues.length ? clamp(mean(saturationValues)) : null;
  const warmth = warmthValues.length ? clamp(mean(warmthValues), -1, 1) : null;
  const cutRate = cuts.length * 60 / info.duration;
  const energyByThirds = [0, 1, 2].map(index => sectionEnergy(frames, cuts, info.duration, index)) as [number, number, number];

  if (!frames.length) {
    return {
      source: 'local_visual', label: '视觉采样不足', suggestedMusicStyle: 'ambient', confidence: 0.1,
      evidence: ['没有可用的亮度、色彩或运动抽帧；请重新分析视频。'],
      features: { meanBrightness: 0, meanSaturation: null, meanWarmth: null, meanMotion: 0, cutRatePerMinute: round(cutRate), sampledFrames: 0 },
      energyByThirds: [20, 20, 20], semanticStatus: 'not_inferred',
    };
  }

  const lightLabel = brightness < 0.34 ? '低照度' : brightness > 0.67 ? '高亮度' : '中等亮度';
  const colorLabel = saturation === null ? '色彩未知' : saturation < 0.22 ? '低饱和' : saturation > 0.52 ? '高饱和' : '中等饱和';
  const temperatureLabel = warmth === null ? '' : warmth > 0.1 ? '偏暖' : warmth < -0.1 ? '偏冷' : '冷暖混合';
  const rhythmLabel = cutRate >= 12 ? '快切' : motion >= 0.07 ? '高画面变化' : motion < 0.018 ? '低画面变化' : '中等画面变化';

  const movement = clamp(motion / 0.12);
  const editing = clamp(cutRate / 18);
  const vivid = saturation === null ? 0.35 : clamp((saturation - 0.18) / 0.55);
  const dark = clamp((0.57 - brightness) / 0.43);
  const activity = 0.6 * movement + 0.4 * editing;
  const scores = ([
    { style: 'ambient', value: 0.65 * (1 - activity) + 0.2 * (1 - vivid) + 0.15 * (1 - dark) },
    { style: 'electronic', value: 0.65 * activity + 0.25 * vivid + 0.1 * (1 - dark) },
    { style: 'tension', value: 0.8 * dark * activity + 0.2 * dark },
  ] as Array<{ style: MusicStyle; value: number }>).sort((a, b) => b.value - a.value);
  const sampleCoverage = clamp(frames.length / Math.min(24, Math.max(6, info.duration / 2)));
  const colorCoverage = (saturationValues.length + warmthValues.length) / Math.max(1, frames.length * 2);
  const separation = clamp(scores[0].value - scores[1].value);
  const confidence = round(clamp(0.12 + 0.25 * sampleCoverage + 0.15 * colorCoverage + 0.35 * separation, 0.1, 0.82));

  return {
    source: 'local_visual',
    label: [lightLabel, colorLabel, temperatureLabel, rhythmLabel].filter(Boolean).join(' · '),
    suggestedMusicStyle: scores[0].style,
    confidence,
    evidence: [
      `关键帧平均亮度 ${Math.round(brightness * 100)}%。`,
      saturation === null ? '抽帧没有色彩指标，色彩建议降低置信度。' : `平均饱和度 ${Math.round(saturation * 100)}%，红蓝色彩平衡 ${warmth === null ? '未知' : `${warmth >= 0 ? '+' : ''}${round(warmth)}`}。`,
      `平均帧差 ${Math.round(motion * 100)}%，${cuts.length} 个候选切点（约 ${round(cutRate, 1)} 个/分钟）。`,
      `开头、发展、结尾的运动能量建议为 ${energyByThirds.join(' / ')}；按画面变化编排，不代表剧情或真实情绪。`,
    ],
    features: {
      meanBrightness: round(brightness), meanSaturation: saturation === null ? null : round(saturation),
      meanWarmth: warmth === null ? null : round(warmth), meanMotion: round(motion, 3),
      cutRatePerMinute: round(cutRate, 1), sampledFrames: frames.length,
    },
    energyByThirds,
    semanticStatus: 'not_inferred',
  };
}
