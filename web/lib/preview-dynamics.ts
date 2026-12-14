/** Transfer only a slow loudness envelope. No preview samples enter the output. */
export type PreviewDynamicsReport = {
  method: 'preview-rms-gain-v1';
  previewSha256: string;
  originalAudioSha256: string;
  gainLimitDb: 6;
  minGainDb: number;
  maxGainDb: number;
  peakScale: number;
  smoothingSeconds: number;
  sourceSamplesMixed: false;
  listeningVerified: false;
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);

export function validatePreviewDynamics(value: unknown): PreviewDynamicsReport | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null
    || Object.values(Object.getOwnPropertyDescriptors(value)).some(item => !('value' in item))) return undefined;
  const item = value as Record<string, unknown>;
  const bounded = (key: string, min: number, max: number) => typeof item[key] === 'number'
    && Number.isFinite(item[key]) && (item[key] as number) >= min && (item[key] as number) <= max;
  if (item.method !== 'preview-rms-gain-v1' || !hash(item.previewSha256) || !hash(item.originalAudioSha256)
    || item.gainLimitDb !== 6 || !bounded('minGainDb', -6, 6) || !bounded('maxGainDb', -6, 6)
    || (item.minGainDb as number) > (item.maxGainDb as number) || !bounded('peakScale', Number.MIN_VALUE, 1)
    || !bounded('smoothingSeconds', .5, 1.2) || item.sourceSamplesMixed !== false || item.listeningVerified !== false) return undefined;
  return { method: 'preview-rms-gain-v1', previewSha256: item.previewSha256.toLowerCase(),
    originalAudioSha256: item.originalAudioSha256.toLowerCase(), gainLimitDb: 6,
    minGainDb: item.minGainDb as number, maxGainDb: item.maxGainDb as number,
    peakScale: item.peakScale as number, smoothingSeconds: item.smoothingSeconds as number,
    sourceSamplesMixed: false, listeningVerified: false };
}

export function applyPreviewDynamics(music: AudioBuffer, preview: AudioBuffer,
  binding: { previewSha256: string; originalAudioSha256: string; bpm: number }): { buffer: AudioBuffer; report: PreviewDynamicsReport } {
  if (!hash(binding.previewSha256) || !hash(binding.originalAudioSha256)
    || !Number.isFinite(binding.bpm) || binding.bpm < 30 || binding.bpm > 300
    || music.duration < 1 || music.duration > 180 || Math.abs(music.duration - preview.duration) > .12
    || !Number.isFinite(music.duration) || !Number.isFinite(preview.duration)
    || music.numberOfChannels < 1 || music.numberOfChannels > 8 || preview.numberOfChannels < 1 || preview.numberOfChannels > 8) {
    throw new Error('预演动态与实际生成音轨无法对应，已保留原曲。');
  }
  const hopSeconds = .25;
  const count = Math.ceil(music.duration / hopSeconds);
  const envelope = (buffer: AudioBuffer) => Array.from({ length: count }, (_, bin) => {
    const start = Math.floor(bin * hopSeconds * buffer.sampleRate);
    const end = Math.min(buffer.length, Math.floor((bin + 1) * hopSeconds * buffer.sampleRate));
    let sum = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let frame = start; frame < end; frame++) {
        if (!Number.isFinite(samples[frame])) throw new Error('音轨含有无效采样，已停止动态混音。');
        sum += samples[frame] ** 2;
      }
    }
    return Math.sqrt(sum / Math.max(1, (end - start) * buffer.numberOfChannels));
  });
  const source = envelope(preview), target = envelope(music);
  const scale = (values: number[]) => Math.max(1e-6, [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * .95)]);
  const sourceScale = scale(source), targetScale = scale(target);
  const smoothingSeconds = clamp(60 / binding.bpm, .5, 1.2);
  const radius = Math.max(1, Math.round(smoothingSeconds / hopSeconds));
  const rawDb = target.map((rms, index) => {
    // Do not amplify silence to imitate a missing instrument or event.
    if (rms < targetScale * .01) return 0;
    const ratio = Math.max(.01, source[index] / sourceScale) / Math.max(.01, rms / targetScale);
    return clamp(20 * Math.log10(ratio) * .85, -6, 6);
  });
  const gainDb = rawDb.map((_, index) => {
    let sum = 0, weight = 0;
    for (let offset = -radius; offset <= radius; offset++) {
      const position = clamp(index + offset, 0, count - 1), w = radius + 1 - Math.abs(offset);
      sum += rawDb[position] * w; weight += w;
    }
    return sum / weight;
  });
  const output = new AudioBuffer({ length: music.length, numberOfChannels: music.numberOfChannels, sampleRate: music.sampleRate });
  let peak = 0, minGainDb = 0, maxGainDb = 0;
  const gains = new Float32Array(music.length);
  for (let frame = 0; frame < music.length; frame++) {
    const time = frame / music.sampleRate, bin = clamp(time / hopSeconds - .5, 0, count - 1), first = Math.floor(bin);
    // Ease back to unity at both edges, keeping the original attack and tail shape.
    const edge = Math.sin(clamp(Math.min(time, (music.length - 1 - frame) / music.sampleRate) / smoothingSeconds, 0, 1) * Math.PI / 2) ** 2;
    const db = (gainDb[first] + (gainDb[Math.min(count - 1, first + 1)] - gainDb[first]) * (bin - first)) * edge;
    minGainDb = Math.min(minGainDb, db); maxGainDb = Math.max(maxGainDb, db);
    gains[frame] = 10 ** (db / 20);
  }
  for (let channel = 0; channel < music.numberOfChannels; channel++) {
    const input = music.getChannelData(channel), samples = output.getChannelData(channel);
    for (let frame = 0; frame < music.length; frame++) { samples[frame] = input[frame] * gains[frame]; peak = Math.max(peak, Math.abs(samples[frame])); }
  }
  const peakScale = peak > .98 ? .98 / peak : 1;
  if (peakScale < 1) for (let channel = 0; channel < output.numberOfChannels; channel++) {
    const samples = output.getChannelData(channel);
    for (let frame = 0; frame < output.length; frame++) samples[frame] *= peakScale;
  }
  return { buffer: output, report: { method: 'preview-rms-gain-v1', previewSha256: binding.previewSha256,
    originalAudioSha256: binding.originalAudioSha256, gainLimitDb: 6, minGainDb, maxGainDb, peakScale,
    smoothingSeconds, sourceSamplesMixed: false, listeningVerified: false } };
}
