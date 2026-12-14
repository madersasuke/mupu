import type { MusicStyle } from './projects';

export const MAX_REFERENCE_BYTES = 25 * 1024 * 1024;
export const MAX_REFERENCE_SECONDS = Infinity;
export const REFERENCE_ANALYSIS_SECONDS = 90;

export type MusicReferenceProfile = {
  version: 1;
  id: string;
  name: string;
  source: 'file' | 'link';
  sha256: string;
  durationSeconds: number;
  measuredSeconds: number;
  tempoBpm: number | null;
  tempoConfidence: number;
  brightness: 'warm' | 'balanced' | 'bright';
  rhythmicDensity: 'sparse' | 'moderate' | 'dense';
  dynamicRangeDb: number;
  suggestedStyle: MusicStyle;
  prompt: string;
};

export type ReferencePcmAnalysis = Pick<MusicReferenceProfile,
  'durationSeconds' | 'measuredSeconds' | 'tempoBpm' | 'tempoConfidence' | 'brightness' |
  'rhythmicDensity' | 'dynamicRangeDb' | 'suggestedStyle'>;

export type MusicReferenceLinkIntent = { ownerKey: string; url: string; status: 'waiting' | 'started' | 'cancelled' };

/** A UI re-render or disabled toggle never grants another read of an existing intent. */
export function canStartReferenceLink(intent: MusicReferenceLinkIntent | undefined, ownerKey: string, value: string, disabled: boolean) {
  const url = value.trim();
  if (disabled || !intent || intent.status !== 'waiting' || intent.ownerKey !== ownerKey || intent.url !== url || !url || url.length > 2000) return false;
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch { return false; }
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
function quantile(values: number[], fraction: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))] || 0;
}

/** In-place radix-2 FFT. Only magnitudes are used; no model or semantic labels are inferred. */
function fft(real: Float64Array, imaginary: Float64Array) {
  const length = real.length;
  for (let index = 1, reversed = 0; index < length; index++) {
    let bit = length >> 1;
    for (; reversed & bit; bit >>= 1) reversed ^= bit;
    reversed ^= bit;
    if (index < reversed) {
      [real[index], real[reversed]] = [real[reversed], real[index]];
      [imaginary[index], imaginary[reversed]] = [imaginary[reversed], imaginary[index]];
    }
  }
  for (let size = 2; size <= length; size <<= 1) {
    const angle = -2 * Math.PI / size;
    const stepReal = Math.cos(angle), stepImaginary = Math.sin(angle);
    for (let start = 0; start < length; start += size) {
      let phaseReal = 1, phaseImaginary = 0;
      for (let offset = 0; offset < size / 2; offset++) {
        const even = start + offset, odd = even + size / 2;
        const oddReal = real[odd] * phaseReal - imaginary[odd] * phaseImaginary;
        const oddImaginary = real[odd] * phaseImaginary + imaginary[odd] * phaseReal;
        real[odd] = real[even] - oddReal;
        imaginary[odd] = imaginary[even] - oddImaginary;
        real[even] += oddReal;
        imaginary[even] += oddImaginary;
        const nextReal = phaseReal * stepReal - phaseImaginary * stepImaginary;
        phaseImaginary = phaseReal * stepImaginary + phaseImaginary * stepReal;
        phaseReal = nextReal;
      }
    }
  }
}

function inferTempo(onsets: number[], rate: number, measuredSeconds: number) {
  if (measuredSeconds < 6 || onsets.length < 32) return { tempoBpm: null, tempoConfidence: 0 };
  const floor = quantile(onsets, 0.55);
  const sequence = onsets.map(value => Math.max(0, value - floor));
  const energy = sequence.reduce((sum, value) => sum + value * value, 0);
  if (energy < 1e-8) return { tempoBpm: null, tempoConfidence: 0 };
  const minimumLag = Math.floor(rate * 60 / 190), maximumLag = Math.ceil(rate * 60 / 60);
  const scores = new Map<number, number>();
  let bestLag = 0, bestScore = 0;
  for (let lag = minimumLag; lag <= maximumLag; lag++) {
    let product = 0, leftEnergy = 0, rightEnergy = 0;
    for (let index = lag; index < sequence.length; index++) {
      product += sequence[index] * sequence[index - lag];
      leftEnergy += sequence[index] ** 2;
      rightEnergy += sequence[index - lag] ** 2;
    }
    const correlation = product / Math.max(1e-12, Math.sqrt(leftEnergy * rightEnergy));
    scores.set(lag, correlation);
    // Mild preference resolves octave ambiguity without overriding stronger measured periodicity.
    const bpm = rate * 60 / lag;
    const preference = bpm >= 80 && bpm <= 160 ? 1 : 0.82;
    if (correlation * preference > bestScore) { bestScore = correlation * preference; bestLag = lag; }
  }
  const peak = scores.get(bestLag) || 0;
  const confidence = clamp((peak - 0.12) * 1.3, 0, 1) * Math.min(1, measuredSeconds / 12);
  if (confidence < 0.25) return { tempoBpm: null, tempoConfidence: Math.round(confidence * 100) / 100 };
  const left = scores.get(bestLag - 1) ?? peak, right = scores.get(bestLag + 1) ?? peak;
  const denominator = left - 2 * peak + right;
  const correction = Math.abs(denominator) > 1e-9 ? clamp(0.5 * (left - right) / denominator, -0.5, 0.5) : 0;
  return {
    tempoBpm: Math.round(rate * 60 / (bestLag + correction)),
    tempoConfidence: Math.round(confidence * 100) / 100,
  };
}

/** Real PCM analysis, bounded to the first 90 seconds. Suggested style is a coarse texture preset. */
export function analyzeReferencePcm(input: { samples: Float32Array; sampleRate: number; durationSeconds?: number }): ReferencePcmAnalysis {
  const { samples, sampleRate } = input;
  if (!(samples instanceof Float32Array) || !Number.isFinite(sampleRate) || sampleRate < 4000 || sampleRate > 192000 || samples.length < sampleRate / 4) {
    throw new Error('参考音频过短或采样数据无效。');
  }
  const durationSeconds = input.durationSeconds ?? samples.length / sampleRate;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || samples.length / sampleRate > durationSeconds + 0.01) {
    throw new Error('参考音频时长或采样数据无效。');
  }
  const measuredLength = Math.min(samples.length, Math.floor(sampleRate * REFERENCE_ANALYSIS_SECONDS));
  const measuredSeconds = measuredLength / sampleRate;
  const targetRate = Math.min(sampleRate, 11025);
  const ratio = sampleRate / targetRate;
  const pcm = new Float32Array(Math.floor(measuredLength / ratio));
  let totalEnergy = 0, sampleSum = 0;
  for (let index = 0; index < pcm.length; index++) {
    const from = Math.floor(index * ratio), until = Math.min(measuredLength, Math.floor((index + 1) * ratio));
    let sum = 0;
    for (let source = from; source < until; source++) {
      if (!Number.isFinite(samples[source])) throw new Error('参考音频包含无效采样，换一个文件试试。');
      sum += samples[source];
    }
    pcm[index] = sum / Math.max(1, until - from);
    sampleSum += pcm[index];
  }
  const mean = sampleSum / pcm.length;
  for (let index = 0; index < pcm.length; index++) { pcm[index] -= mean; totalEnergy += pcm[index] ** 2; }
  if (Math.sqrt(totalEnergy / pcm.length) < 0.00001) throw new Error('参考音频没有可分析的声音，请换一段有声音乐。');

  const size = 1024, hop = 256, bins = size / 2;
  const window = Float64Array.from({ length: size }, (_, index) => 0.5 - 0.5 * Math.cos(2 * Math.PI * index / (size - 1)));
  const real = new Float64Array(size), imaginary = new Float64Array(size), previous = new Float64Array(bins);
  const onsets: number[] = [], levels: number[] = [];
  let centroidSum = 0, spectralWeight = 0;
  for (let start = 0; start + size <= pcm.length; start += hop) {
    let frameEnergy = 0;
    for (let index = 0; index < size; index++) {
      const value = pcm[start + index];
      frameEnergy += value * value;
      real[index] = value * window[index];
      imaginary[index] = 0;
    }
    const rms = Math.sqrt(frameEnergy / size);
    levels.push(rms);
    fft(real, imaginary);
    let magnitudeSum = 0, weightedFrequency = 0, positiveFlux = 0;
    for (let bin = 1; bin < bins; bin++) {
      const magnitude = Math.hypot(real[bin], imaginary[bin]);
      magnitudeSum += magnitude;
      weightedFrequency += magnitude * bin * targetRate / size;
      positiveFlux += Math.max(0, magnitude - previous[bin]);
      previous[bin] = magnitude;
    }
    if (rms > 0.0001 && magnitudeSum > 1e-8) {
      centroidSum += weightedFrequency / magnitudeSum * rms;
      spectralWeight += rms;
    }
    onsets.push(positiveFlux / Math.max(magnitudeSum, 1e-8) * Math.sqrt(rms));
  }
  const centroid = centroidSum / Math.max(spectralWeight, 1e-8);
  const brightness: ReferencePcmAnalysis['brightness'] = centroid < 1300 ? 'warm' : centroid > 3000 ? 'bright' : 'balanced';
  const highLevel = quantile(levels, 0.95), lowLevel = quantile(levels, 0.1);
  const dynamicRangeDb = Math.round(clamp(20 * Math.log10((highLevel + 1e-6) / (lowLevel + 1e-6)), 0, 60) * 10) / 10;
  const onsetThreshold = quantile(onsets, 0.5) + (Math.max(...onsets) - quantile(onsets, 0.5)) * 0.2;
  let eventCount = 0, lastEvent = -Infinity;
  for (let index = 1; index < onsets.length - 1; index++) {
    if (onsets[index] > onsetThreshold && onsets[index] >= onsets[index - 1] && onsets[index] > onsets[index + 1] && (index - lastEvent) * hop / targetRate > 0.12) {
      eventCount++; lastEvent = index;
    }
  }
  const eventsPerSecond = eventCount / measuredSeconds;
  const rhythmicDensity: ReferencePcmAnalysis['rhythmicDensity'] = eventsPerSecond < 0.65 ? 'sparse' : eventsPerSecond > 2.8 ? 'dense' : 'moderate';
  const tempo = inferTempo(onsets, targetRate / hop, measuredSeconds);
  let suggestedStyle: MusicStyle = 'emotional';
  if (rhythmicDensity === 'sparse') suggestedStyle = 'ambient';
  else if (brightness === 'warm' && rhythmicDensity === 'dense') suggestedStyle = 'tension';
  else if ((tempo.tempoBpm ?? 0) >= 115 || rhythmicDensity === 'dense') suggestedStyle = 'electronic';
  else if (dynamicRangeDb > 16 && brightness !== 'warm') suggestedStyle = 'epic';
  return { durationSeconds, measuredSeconds, ...tempo, brightness, rhythmicDensity, dynamicRangeDb, suggestedStyle };
}

export function buildReferencePrompt(features: ReferencePcmAnalysis) {
  const brightness = { warm: '温暖偏暗', balanced: '明暗均衡', bright: '清亮偏明' }[features.brightness];
  const density = { sparse: '疏朗', moderate: '适中', dense: '密集' }[features.rhythmicDensity];
  const tempo = features.tempoBpm !== null && features.tempoConfidence >= 0.35
    ? `参考音乐的主要周期约 ${features.tempoBpm} BPM（粗测，存在半拍或倍拍歧义）` : '参考音乐的稳定拍速不明确，不强制指定 BPM';
  return `音频参考约束：${tempo}；音色频谱${brightness}，起音密度${density}，短时响度动态约 ${features.dynamicRangeDb.toFixed(1)} dB。仅借鉴这些实际测量的声音特征，不照搬旋律；未识别乐器、曲风语义或是否有人声。生成无人声、无吟唱的完整连续纯器乐。参考节奏只约束律动性格，实际节拍、情绪起伏、结构和重音必须跟随目标画面；总长匹配目标视频，并有自然开头与完整收束，禁止拼接或循环凑时长。`;
}

/** Restore only the measured fields. External project files cannot inject prompts or URLs. */
export function validateMusicReference(input: unknown): MusicReferenceProfile {
  const invalid = () => { throw new Error('参考音乐信息无效，请重新上传参考音频。'); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const value = input as Record<string, unknown>;
  const styles: MusicStyle[] = ['epic', 'ambient', 'tension', 'guofeng', 'emotional', 'electronic'];
  const finite = (field: string, minimum: number, maximum: number) => typeof value[field] === 'number' && Number.isFinite(value[field]) && value[field] >= minimum && value[field] <= maximum;
  if (value.version !== 1 || typeof value.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.id) ||
      typeof value.name !== 'string' || !value.name.trim() || value.name.length > 120 || /[\u0000-\u001f\u007f]/.test(value.name) ||
      !['file', 'link'].includes(String(value.source)) || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(value.sha256) ||
      !finite('durationSeconds', 0.25, MAX_REFERENCE_SECONDS) || !finite('measuredSeconds', 0.25, REFERENCE_ANALYSIS_SECONDS) ||
      Number(value.measuredSeconds) > Number(value.durationSeconds) + 0.01 || !finite('tempoConfidence', 0, 1) ||
      !(value.tempoBpm === null || finite('tempoBpm', 40, 240)) || !finite('dynamicRangeDb', 0, 60) ||
      !['warm', 'balanced', 'bright'].includes(String(value.brightness)) || !['sparse', 'moderate', 'dense'].includes(String(value.rhythmicDensity)) ||
      !styles.includes(value.suggestedStyle as MusicStyle)) return invalid();
  const features: ReferencePcmAnalysis = {
    durationSeconds: value.durationSeconds as number, measuredSeconds: value.measuredSeconds as number,
    tempoBpm: value.tempoBpm as number | null, tempoConfidence: value.tempoConfidence as number,
    brightness: value.brightness as ReferencePcmAnalysis['brightness'], rhythmicDensity: value.rhythmicDensity as ReferencePcmAnalysis['rhythmicDensity'],
    dynamicRangeDb: value.dynamicRangeDb as number, suggestedStyle: value.suggestedStyle as MusicStyle,
  };
  // A display name should not preserve a pasted link or credential-bearing query string.
  const name = /(?:https?:\/\/|bearer\s|api[_-]?key\s*[:=]|password\s*[:=])/i.test(value.name) ? '参考音乐' : value.name.trim();
  return {
    version: 1, id: value.id, source: value.source as 'file' | 'link', sha256: value.sha256.toLowerCase(), name,
    ...features, prompt: buildReferencePrompt(features),
  };
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
}

/** Bound decoded memory before reading compressed files; duration itself is not a musical restriction. */
async function metadataDuration(blob: Blob, signal?: AbortSignal): Promise<number> {
  checkAbort(signal);
  const audio = document.createElement('audio');
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<number>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timeout); signal?.removeEventListener('abort', abort);
        audio.onloadedmetadata = null; audio.onerror = null;
        if (error) reject(error); else resolve(audio.duration);
      };
      const abort = () => finish(new DOMException('已取消', 'AbortError'));
      const timeout = setTimeout(() => finish(new Error('参考音频读取超时，请上传本地音频文件。')), 20000);
      audio.onloadedmetadata = () => {
        if (!Number.isFinite(audio.duration) || audio.duration <= 0) finish(new Error('无法读取参考音频时长，请换一个音频文件。'));
        else if (audio.duration * 22050 * 2 * 4 > 128 * 1024 * 1024) finish(new Error('参考音频解码所需内存超过 128 MB，请提供代表风格的片段。'));
        else finish();
      };
      audio.onerror = () => finish(new Error('无法解码参考音频，请上传 MP3、WAV、M4A 或 FLAC 文件。'));
      signal?.addEventListener('abort', abort, { once: true });
      audio.preload = 'metadata'; audio.src = url;
    });
  } finally { audio.removeAttribute('src'); audio.load(); URL.revokeObjectURL(url); }
}

export async function analyzeReferenceBlob(blob: Blob, options: { name: string; source: 'file' | 'link'; signal?: AbortSignal }): Promise<MusicReferenceProfile> {
  if (!blob.size || blob.size > MAX_REFERENCE_BYTES) throw new Error('请选择 25 MB 以内的有声音乐文件。');
  checkAbort(options.signal);
  await metadataDuration(blob, options.signal);
  checkAbort(options.signal);
  const bytes = await blob.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, '0')).join('');
  checkAbort(options.signal);
  // Request a bounded decode sample rate rather than retaining high-rate multichannel PCM.
  const context = new AudioContext({ sampleRate: 22050 });
  try {
    let decoded: AudioBuffer;
    try { decoded = await context.decodeAudioData(bytes); }
    catch { checkAbort(options.signal); throw new Error('无法解码参考音频，请换一个音频文件。'); }
    checkAbort(options.signal);
    if (decoded.numberOfChannels > 8 || decoded.length * decoded.numberOfChannels * 4 > 128 * 1024 * 1024) {
      throw new Error('参考音频的解码内存或声道数超过本地处理范围，请提供单声道或双声道片段。');
    }
    const length = Math.min(decoded.length, Math.floor(decoded.sampleRate * REFERENCE_ANALYSIS_SECONDS));
    const samples = new Float32Array(length);
    // Select the most energetic channel: averaging opposite-phase stereo could falsely appear silent.
    let channelIndex = 0, bestEnergy = -1;
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const values = decoded.getChannelData(channel); let energy = 0;
      for (let index = 0; index < length; index += 4) energy += values[index] ** 2;
      if (energy > bestEnergy) { bestEnergy = energy; channelIndex = channel; }
    }
    samples.set(decoded.getChannelData(channelIndex).subarray(0, length));
    const features = analyzeReferencePcm({ samples, sampleRate: decoded.sampleRate, durationSeconds: decoded.duration });
    checkAbort(options.signal);
    return validateMusicReference({
      version: 1, id: crypto.randomUUID(), name: options.name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) || '参考音乐',
      source: options.source, sha256, ...features, prompt: buildReferencePrompt(features),
    });
  } finally { await context.close(); }
}
