import { MAX_VIDEO_SECONDS } from './media-limits.ts';
export type MotionMusicGuide = {
  version: 1;
  sourceSha256: string;
  videoDuration: number;
  intervalSeconds: number;
  points: { time: number; energy: number }[];
};

const INTERVAL_SECONDS = 0.25;
const MAX_DURATION = MAX_VIDEO_SECONDS;
const MAX_POINTS = 3000;
const SILENCE_RMS = 0.00001;
const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));

/**
 * Measures the actual reference PCM. The caller supplies the hash of the WAV
 * encoded from this buffer. RMS is a sound-energy measure, not an emotion label.
 */
export function extractMotionMusicGuide(buffer: AudioBuffer, sourceSha256: string): MotionMusicGuide {
  if (!/^[a-fA-F0-9]{64}$/.test(sourceSha256)) throw new Error('声音源码缺少有效的 WAV 校验值。');
  const { sampleRate, length, numberOfChannels } = buffer;
  const duration = length / sampleRate;
  if (!Number.isFinite(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000
      || !Number.isInteger(length) || length <= 0 || !Number.isFinite(duration) || duration > MAX_DURATION
      || !Number.isInteger(numberOfChannels) || numberOfChannels < 1 || numberOfChannels > 8) {
    throw new Error('声音源码 PCM 采样数据无效。');
  }
  const channels = Array.from({ length: numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
  if (channels.some(channel => channel.length !== length)) throw new Error('声音源码 PCM 声道长度不一致。');
  const intervalSeconds = Math.max(INTERVAL_SECONDS, duration / MAX_POINTS);
  const count = Math.min(MAX_POINTS, Math.ceil(duration / intervalSeconds));
  if (count > MAX_POINTS) throw new Error('声音源码动态点数超过限制。');
  const rms: number[] = [];
  for (let window = 0; window < count; window++) {
    const start = Math.round(window * intervalSeconds * sampleRate);
    const end = Math.min(length, Math.round((window + 1) * intervalSeconds * sampleRate));
    let sumSquares = 0;
    for (const channel of channels) {
      for (let frame = start; frame < end; frame++) {
        const value = channel[frame];
        if (!Number.isFinite(value)) throw new Error('声音源码 PCM 含有无效采样。');
        sumSquares += value * value;
      }
    }
    rms.push(Math.sqrt(sumSquares / Math.max(1, (end - start) * numberOfChannels)));
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const peak = sorted.at(-1) ?? 0;
  // A 95th-percentile reference prevents one exceptional attack from flattening
  // the rest of the film. A fraction of the true peak bounds that correction.
  // No minimum subtraction: steady low noise stays steady, rather than becoming
  // an invented 0-to-1 dramatic arc through min/max normalization.
  const referenceRms = Math.max(sorted[Math.floor((sorted.length - 1) * 0.95)] ?? 0, peak * 0.3);
  return {
    version: 1,
    sourceSha256: sourceSha256.toLowerCase(),
    videoDuration: duration,
    intervalSeconds,
    points: rms.map((value, index) => ({
      time: index * intervalSeconds,
      energy: peak <= SILENCE_RMS || value <= SILENCE_RMS ? 0 : clamp(value / referenceRms),
    })),
  };
}

/** Only absence is optional. Malformed or differently timed guides are rejected. */
export function validateMotionMusicGuide(input: unknown, duration: number): MotionMusicGuide | undefined {
  if (input === undefined) return undefined;
  const fail = (): never => { throw new Error('声音源码动态数据无效或与当前视频时长不符，请重新分析视频。'); };
  if (!input || typeof input !== 'object' || !Number.isFinite(duration) || duration <= 0 || duration > MAX_DURATION) return fail();
  const guide = input as Partial<MotionMusicGuide>;
  const intervalSeconds = guide.intervalSeconds;
  if (guide.version !== 1 || typeof guide.sourceSha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(guide.sourceSha256)
      || typeof guide.videoDuration !== 'number' || !Number.isFinite(guide.videoDuration) || guide.videoDuration <= 0 || guide.videoDuration > MAX_DURATION
      || Math.abs(guide.videoDuration - duration) > 0.001 || typeof intervalSeconds !== 'number' || !Number.isFinite(intervalSeconds) || intervalSeconds < INTERVAL_SECONDS
      || !Array.isArray(guide.points) || guide.points.length < 1 || guide.points.length > MAX_POINTS
      || guide.points.length !== Math.min(MAX_POINTS, Math.ceil(guide.videoDuration / intervalSeconds))) return fail();
  const points = Array.from(guide.points).map((point, index) => {
    if (!point || typeof point !== 'object' || typeof point.time !== 'number' || !Number.isFinite(point.time)
        || Math.abs(point.time - index * intervalSeconds) > 1e-7
        || typeof point.energy !== 'number' || !Number.isFinite(point.energy) || point.energy < 0 || point.energy > 1) return fail();
    return { time: point.time, energy: point.energy };
  });
  return { version: 1, sourceSha256: guide.sourceSha256.toLowerCase(), videoDuration: guide.videoDuration, intervalSeconds, points };
}

/** Linear interpolation keeps adjacent reference windows continuous. */
export function motionMusicEnergyAt(guide: MotionMusicGuide, time: number): number {
  const position = clamp(Number.isFinite(time) ? time / guide.intervalSeconds : 0, 0, guide.points.length - 1);
  const index = Math.floor(position);
  const first = guide.points[index].energy;
  const next = guide.points[Math.min(index + 1, guide.points.length - 1)].energy;
  return first + (next - first) * (position - index);
}

/** Cue emotion controls the musical level; reference energy controls its rise and fall. */
export function combineMotionAndCueEnergy(cueEnergy: number, motionEnergy: number): number {
  return (0.3 + clamp(cueEnergy) * 0.7) * (0.12 + clamp(motionEnergy) * 0.88);
}

/** A rhythm schedule rule shared by the local sketch and native instrument score. */
export function motionMusicStepCount(baseCount: number, motionEnergy: number, ending = false): number {
  const count = Math.round(baseCount * (0.5 + clamp(motionEnergy) * 1.05));
  return clamp(count, 1, ending ? 4 : 12);
}
