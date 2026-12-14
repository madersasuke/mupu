/** Replace a decoded music region while copying every unselected PCM sample unchanged. */
export interface MusicRegionOptions {
  original: AudioBuffer;
  replacement: AudioBuffer;
  /** Half-open interval in seconds, on the original song's timeline. */
  start: number;
  end: number;
  /** Fades are confined to the selected samples. Zero explicitly requests a hard replacement. */
  fadeSeconds?: number;
}

export interface MusicRegionReport {
  requestedStartSeconds: number;
  requestedEndSeconds: number;
  startFrame: number;
  endFrameExclusive: number;
  regionFrames: number;
  sampleRate: number;
  outputFrames: number;
  outputChannels: number;
  fadeFrames: number;
  replacementSampleRate: number;
  replacementDurationSeconds: number;
  /** Replacement duration minus the duration of the selected output samples. */
  durationDeltaSeconds: number;
  channelMapping: 'identity' | 'mono-expanded' | 'mixed-to-mono';
  outsideSelectionPreserved: true;
  originalUnchanged: true;
  limitations: string[];
}

export interface MusicRegionResult {
  buffer: AudioBuffer;
  report: MusicRegionReport;
}

function channelsOf(buffer: AudioBuffer): Float32Array[] {
  if (!buffer || !Number.isSafeInteger(buffer.length) || buffer.length <= 0 ||
      !Number.isFinite(buffer.sampleRate) || buffer.sampleRate < 3_000 || buffer.sampleRate > 384_000 ||
      !Number.isInteger(buffer.numberOfChannels) || buffer.numberOfChannels < 1 ||
      buffer.numberOfChannels > 8 || typeof buffer.getChannelData !== 'function') {
    throw new TypeError('需要已成功解码的原曲与替换音频。');
  }
  return Array.from({ length: buffer.numberOfChannels }, (_, index) => {
    const samples = buffer.getChannelData(index);
    if (!(samples instanceof Float32Array) || samples.length !== buffer.length) {
      throw new TypeError('音频声道长度或采样数据无效。');
    }
    for (const sample of samples) {
      if (!Number.isFinite(sample)) throw new TypeError('音频包含无效采样。');
    }
    return samples;
  });
}

function createBuffer(source: AudioBuffer): AudioBuffer {
  if (typeof globalThis.AudioBuffer === 'function') {
    return new AudioBuffer({
      length: source.length, numberOfChannels: source.numberOfChannels, sampleRate: source.sampleRate,
    });
  }
  if (typeof globalThis.OfflineAudioContext === 'function') {
    return new OfflineAudioContext(source.numberOfChannels, source.length, source.sampleRate)
      .createBuffer(source.numberOfChannels, source.length, source.sampleRate);
  }
  throw new Error('当前浏览器不支持本地音频处理。');
}

/** Snap floating point roundoff at exact sample boundaries, then round inward at the start. */
export function frameAtOrAfter(time: number, sampleRate: number): number {
  const position = time * sampleRate;
  const nearest = Math.round(position);
  return Math.abs(position - nearest) <= Number.EPSILON * Math.max(1, Math.abs(position)) * 4
    ? nearest : Math.ceil(position);
}

function sampleAt(samples: Float32Array, position: number): number {
  const first = Math.min(Math.floor(position), samples.length - 1);
  const last = Math.min(first + 1, samples.length - 1);
  const fraction = position - first;
  return samples[first] + (samples[last] - samples[first]) * fraction;
}

/**
 * This only assembles an already generated, duration-matched replacement. It does not generate
 * music, time-stretch a phrase, detect vocals, or prove that two melodies match musically.
 */
export function replaceMusicRegion(options: MusicRegionOptions): MusicRegionResult {
  if (!options || typeof options !== 'object') throw new TypeError('请提供局部替换参数。');
  const { original, replacement, start, end, fadeSeconds = 0.04 } = options;
  const originalChannels = channelsOf(original);
  const replacementChannels = channelsOf(replacement);
  const duration = original.length / original.sampleRate;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > duration || end <= start) {
    throw new RangeError('修改时间段必须在原曲范围内，且结束时间晚于开始时间。');
  }
  if (!Number.isFinite(fadeSeconds) || fadeSeconds < 0) {
    throw new RangeError('衔接时长必须是非负的有限秒数。');
  }
  const startFrame = frameAtOrAfter(start, original.sampleRate);
  const endFrameExclusive = Math.min(original.length, frameAtOrAfter(end, original.sampleRate));
  const regionFrames = endFrameExclusive - startFrame;
  if (regionFrames <= 0) throw new RangeError('修改时间段未包含任何音频采样。');
  const replacementDurationSeconds = replacement.length / replacement.sampleRate;
  const replacementFrames = replacementDurationSeconds * original.sampleRate;
  // Permit only unavoidable sample-grid rounding. Never shorten a phrase or stretch the region.
  if (Math.abs(replacementFrames - regionFrames) > 1 + Number.EPSILON * regionFrames * 4) {
    throw new RangeError('替换音频与选区时长不一致；请先生成或适配为等长片段，再进行局部替换。');
  }
  let channelMapping: MusicRegionReport['channelMapping'];
  if (original.numberOfChannels === replacement.numberOfChannels) channelMapping = 'identity';
  else if (replacement.numberOfChannels === 1) channelMapping = 'mono-expanded';
  else if (original.numberOfChannels === 1) channelMapping = 'mixed-to-mono';
  else throw new RangeError('替换音频的多声道布局与原曲不一致，请先转换为相同声道。');

  const fadeFrames = Math.min(Math.round(fadeSeconds * original.sampleRate), Math.floor(regionFrames / 2));
  const output = createBuffer(original);
  for (let channel = 0; channel < originalChannels.length; channel++) {
    const before = originalChannels[channel];
    const after = output.getChannelData(channel);
    after.set(before);
    for (let index = 0; index < regionFrames; index++) {
      const position = index * replacement.sampleRate / original.sampleRate;
      let value = 0;
      if (channelMapping === 'mixed-to-mono') {
        for (const source of replacementChannels) value += sampleAt(source, position);
        value /= replacementChannels.length;
      } else {
        value = sampleAt(replacementChannels[channelMapping === 'mono-expanded' ? 0 : channel], position);
      }
      let mix = 1;
      if (fadeFrames > 0) {
        const edgeDistance = Math.min(index, regionFrames - index - 1);
        if (edgeDistance < fadeFrames) {
          mix = fadeFrames === 1 ? 0 : 0.5 - 0.5 * Math.cos(Math.PI * edgeDistance / (fadeFrames - 1));
        }
      }
      const target = startFrame + index;
      // Exact assignment at anchors also avoids introducing a rounding difference into equal PCM.
      if (mix === 0 || before[target] === value) after[target] = before[target];
      else if (mix === 1) after[target] = value;
      else after[target] = before[target] + (value - before[target]) * mix;
    }
  }
  const limitations = ['仅验证采样与时长；旋律衔接及纯音乐属性仍取决于生成结果，请试听修改段落。'];
  if (replacement.sampleRate !== original.sampleRate) {
    limitations.push('仅替换片段进行了线性采样率转换，原曲的采样率与未选中采样保持不变。');
  }
  if (channelMapping !== 'identity') limitations.push('仅替换片段进行了声道转换。');
  if (fadeFrames === 0) limitations.push('当前未应用衔接淡化，选区边界可能出现突变。');
  return {
    buffer: output,
    report: {
      requestedStartSeconds: start, requestedEndSeconds: end, startFrame, endFrameExclusive,
      regionFrames, sampleRate: original.sampleRate, outputFrames: output.length,
      outputChannels: output.numberOfChannels, fadeFrames, replacementSampleRate: replacement.sampleRate,
      replacementDurationSeconds, durationDeltaSeconds: replacementDurationSeconds - regionFrames / original.sampleRate,
      channelMapping, outsideSelectionPreserved: true, originalUnchanged: true, limitations,
    },
  };
}
