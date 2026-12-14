import { MAX_VIDEO_SECONDS } from './media-limits.ts';
/** Lossless revision storage. Repeated edits must not quantize unchanged PCM. */
export function floatWav(buffer: AudioBuffer): Blob {
  const channels = buffer.numberOfChannels, frames = buffer.length;
  const bytes = new ArrayBuffer(44 + frames * channels * 4), view = new DataView(bytes);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 3, true); view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * channels * 4, true);
  view.setUint16(32, channels * 4, true); view.setUint16(34, 32, true); text(36, 'data'); view.setUint32(40, frames * channels * 4, true);
  const data = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel));
  for (let frame = 0, offset = 44; frame < frames; frame++) for (let channel = 0; channel < channels; channel++, offset += 4) {
    view.setFloat32(offset, data[channel][frame], true);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}

/** Only our canonical IEEE Float32 WAV is handled here; other media use WebAudio. */
export function decodeFloatWav(bytes: ArrayBuffer): AudioBuffer | null {
  if (bytes.byteLength < 44) return null;
  const view = new DataView(bytes);
  const word = (at: number) => String.fromCharCode(...new Uint8Array(bytes, at, 4));
  if (word(0) !== 'RIFF' || word(8) !== 'WAVE' || word(12) !== 'fmt ' || word(36) !== 'data'
    || view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 3 || view.getUint16(34, true) !== 32) return null;
  const channels = view.getUint16(22, true), sampleRate = view.getUint32(24, true), size = view.getUint32(40, true);
  if (channels < 1 || channels > 8 || sampleRate < 8000 || sampleRate > 192000 || !size || size !== bytes.byteLength - 44
    || size % (channels * 4) || view.getUint16(32, true) !== channels * 4) throw new Error('已保存音轨的无损 WAV 格式无效。');
  const buffer = new AudioBuffer({ numberOfChannels: channels, sampleRate, length: size / channels / 4 });
  const data = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel));
  for (let frame = 0, offset = 44; frame < buffer.length; frame++) for (let channel = 0; channel < channels; channel++, offset += 4) {
    const sample = view.getFloat32(offset, true);
    if (!Number.isFinite(sample)) throw new Error('已保存音轨包含无效采样。');
    data[channel][frame] = sample;
  }
  return buffer;
}

/** Pointwise gain/fades: WAV export cannot spread an edit outside its selection. */
export function wavMix(buffer: AudioBuffer, gain: number, duration: number, fadeIn: number, fadeOut: number): AudioBuffer {
  // A 600-second picture can accept a complete song less than 2 seconds longer.
  if (![gain, duration, fadeIn, fadeOut].every(Number.isFinite) || duration <= 0 || duration >= MAX_VIDEO_SECONDS + 2 || gain < 0 || gain > 2
    || fadeIn < 0 || fadeOut < 0) throw new Error('音频导出参数无效。');
  const rate = buffer.sampleRate, frames = Math.max(1, Math.round(duration * rate));
  const output = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, length: frames, sampleRate: rate });
  const inSeconds = Math.min(fadeIn, duration / 3), outSeconds = Math.min(fadeOut, duration / 3);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const input = buffer.getChannelData(channel), data = output.getChannelData(channel);
    for (let frame = 0; frame < Math.min(frames, input.length); frame++) {
      const second = frame / rate;
      const envelope = Math.min(inSeconds > 0 ? Math.min(1, second / inSeconds) : 1,
        outSeconds > 0 ? Math.max(0, Math.min(1, (duration - second) / outSeconds)) : 1);
      data[frame] = input[frame] * gain * envelope;
    }
  }
  return output;
}
