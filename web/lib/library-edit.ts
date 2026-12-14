import { MAX_VIDEO_SECONDS } from './media-limits.ts';
import { analyzeReferencePcm, buildReferencePrompt, validateMusicReference, type MusicReferenceProfile } from './music-reference.ts';
import { audioBufferToWav } from './score-engine.ts';
import { correctLibraryEditDuration, MUSIC_DURATION_TOLERANCE_SECONDS } from './music-fit.ts';
import { checkMusicTail } from './music-tail.ts';
import { motionMusicEnergyAt, validateMotionMusicGuide, type MotionMusicGuide } from './motion-music-guide.ts';
import type { LibraryEditPlan } from './library-edit-plan.ts';

export type LibraryEditReport = {
  method: LibraryEditPlan['method']; sourceDurationSeconds: number; outputDurationSeconds: number;
  startSeconds: number; endSeconds: number; fadeInSeconds: number; fadeOutSeconds: number;
  sampleRate: number; outputFrames: number; originalUnchanged: true; internalSpliceCount: number;
  sourceEndingIncluded: boolean;
  plan?: LibraryEditPlan;
};
function check(buffer: AudioBuffer) {
  if (!buffer || !Number.isSafeInteger(buffer.length) || buffer.length < 1 || !Number.isSafeInteger(buffer.sampleRate)
    || buffer.sampleRate < 8000 || buffer.sampleRate > 192000 || ![1, 2].includes(buffer.numberOfChannels)
    || typeof buffer.getChannelData !== 'function') throw new Error('请选择有效的单声道或双声道音乐。');
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const samples = buffer.getChannelData(c);
    if (samples.length !== buffer.length || samples.some(x => !Number.isFinite(x))) throw new Error('音乐采样无效，请重新下载。');
  }
}
function create(source: AudioBuffer, length: number) {
  return new AudioBuffer({ length, numberOfChannels: source.numberOfChannels, sampleRate: source.sampleRate });
}

/** Explicit library editing: one continuous excerpt, no internal cuts, loops or speed change. */
export function editLibraryMusic(source: AudioBuffer, duration: number, start?: number): { buffer: AudioBuffer; report: LibraryEditReport } {
  check(source);
  if (!Number.isFinite(duration) || duration < 1 || duration > MAX_VIDEO_SECONDS) throw new Error('请先打开具有有效时长的视频项目。');
  const frames = Math.round(duration * source.sampleRate);
  if (frames > source.length) throw new Error('这首音乐短于视频，请选择更长的曲目，或使用“原曲适配”补写。');
  const maximum = source.length - frames;
  const first = start === undefined ? maximum : Math.round(start * source.sampleRate);
  if (!Number.isSafeInteger(first) || first < 0 || first > maximum) throw new Error('音乐选段超出原曲范围。');
  const last = first + frames, ending = last === source.length;
  const fadeIn = Math.min(Math.round(source.sampleRate * (first ? .12 : .025)), Math.floor(frames / 8));
  const fadeOut = ending ? 0 : Math.min(Math.round(source.sampleRate * .8), Math.floor(frames / 4));
  const buffer = create(source, frames);
  for (let c = 0; c < source.numberOfChannels; c++) {
    const output = buffer.getChannelData(c); output.set(source.getChannelData(c).subarray(first, last));
    for (let n = 0; n < fadeIn; n++) output[n] *= Math.sin(n / fadeIn * Math.PI / 2) ** 2;
    for (let n = 0; n < fadeOut; n++) output[frames - 1 - n] *= Math.sin(n / fadeOut * Math.PI / 2) ** 2;
  }
  return { buffer, report: { method: 'continuous-excerpt', sourceDurationSeconds: source.length / source.sampleRate,
    outputDurationSeconds: frames / source.sampleRate, startSeconds: first / source.sampleRate, endSeconds: last / source.sampleRate,
    fadeInSeconds: fadeIn / source.sampleRate, fadeOutSeconds: fadeOut / source.sampleRate, sampleRate: source.sampleRate,
    outputFrames: frames, originalUnchanged: true, internalSpliceCount: 0, sourceEndingIncluded: ending } };
}

export type LibraryPicture = {
  duration: number;
  cues: readonly { start: number; end: number; energy: number; emotion: string }[];
  motionGuide?: MotionMusicGuide;
  /** Picture accents (seconds). Structure fitting rewards musical accents near them. */
  hitPoints?: readonly number[];
};
type Segment = { from: number; until: number; overlap: number; role: LibraryEditPlan['segments'][number]['role'] };
const clamp = (n: number, a = 0, b = 1) => Math.max(a, Math.min(b, n));
const percentile = (a: number[], q: number) => [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) * q)] || 0;

/** Read both channels independently: an antiphase stereo file must not look silent. */
function envelope(source: AudioBuffer) {
  const hop = Math.round(source.sampleRate * .05), levels: number[] = [];
  const stride = Math.max(1, Math.floor(source.sampleRate / 8000));
  const channels = Array.from({ length: source.numberOfChannels }, (_, c) => source.getChannelData(c));
  const channelEnergy = channels.map(() => 0);
  for (let first = 0; first < source.length; first += hop) {
    let sum = 0, count = 0;
    for (let c = 0; c < channels.length; c++) for (let n = first; n < Math.min(first + hop, source.length); n += stride) {
      const square = channels[c][n] ** 2; sum += square; channelEnergy[c] += square; count++;
    }
    levels.push(Math.sqrt(sum / Math.max(1, count)));
  }
  const low = percentile(levels.filter(x => x > .00001), .1), high = percentile(levels, .95);
  if (high < .00001) throw new Error('原曲没有可分析的声音，请换一首配乐。');
  // A nearly steady recording stays steady instead of acquiring an invented arc.
  const energy = levels.map(x => high - low < high * .08 ? clamp(x / high) : clamp((x - low * .5) / Math.max(.00001, high - low * .5)));
  const attack = levels.map((x, i) => Math.max(0, x - (levels[Math.max(0, i - 1)] + levels[Math.max(0, i - 2)]) / 2));
  return { hop, levels, energy, attack, channel: channelEnergy.indexOf(Math.max(...channelEnergy)) };
}

function cosine(a: number[], b: number[]) {
  let product = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { product += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; }
  return aa < 1e-12 || bb < 1e-12 ? 0 : clamp(product / Math.sqrt(aa * bb));
}

/** Measured pitch-class context, not a claim of a known key or a confirmed phrase. */
function chroma(source: AudioBuffer, channel: number, seconds: number, span: number) {
  const data = source.getChannelData(channel), rate = 4000, size = 1024, pitch = Array<number>(12).fill(0);
  for (let window = 0; window < 2; window++) {
    const samples = new Float64Array(size);
    const start = clamp(seconds + span * (window ? .6 : .1), 0, Math.max(0, source.duration - size / rate));
    for (let n = 0; n < size; n++) samples[n] = data[Math.min(data.length - 1, Math.floor((start + n / rate) * source.sampleRate))] * (.5 - .5 * Math.cos(2 * Math.PI * n / (size - 1)));
    for (let midi = 36; midi < 84; midi++) {
      const coefficient = 2 * Math.cos(2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) / rate);
      let one = 0, two = 0;
      for (const sample of samples) { const current = sample + coefficient * one - two; two = one; one = current; }
      pitch[midi % 12] += Math.sqrt(Math.max(0, one * one + two * two - coefficient * one * two));
    }
  }
  return pitch;
}

function timeline(segments: Segment[], rate: number) {
  let end = 0;
  return segments.map(s => {
    const at = end - s.overlap; end = at + s.until - s.from;
    return { sourceStartSeconds: s.from / rate, sourceEndSeconds: s.until / rate, outputStartSeconds: at / rate, overlapSeconds: s.overlap / rate, role: s.role };
  });
}
function frameLength(segments: Segment[]) { return segments.reduce((n, s) => n + s.until - s.from - s.overlap, 0); }

/** Skills supply the decisions; PCM/tempo/chroma checks below are Mupu's implementation.
 * A compatible join is a candidate for listening, never an automatic aesthetic verdict.
 */
export async function autoEditLibraryMusic(source: AudioBuffer, picture: LibraryPicture,
  options: { bpm?: number | null; allowRetime?: boolean; signal?: AbortSignal; onProgress?: (phase: string) => void } = {}): Promise<{ buffer: AudioBuffer; report: LibraryEditReport }> {
  check(source);
  if (!Number.isFinite(picture.duration) || picture.duration < 1 || picture.duration > MAX_VIDEO_SECONDS || !Array.isArray(picture.cues)
    || picture.cues.some(c => ![c.start, c.end, c.energy].every(Number.isFinite) || c.start < 0 || c.end <= c.start || c.end > picture.duration + .02 || c.energy < 0 || c.energy > 100 || typeof c.emotion !== 'string')) {
    throw new Error('画面段落数据无效，请先完成视频分析。');
  }
  const guide = validateMotionMusicGuide(picture.motionGuide, picture.duration);
  const step = async (phase: string) => {
    if (options.signal?.aborted) throw new DOMException('剪辑已取消', 'AbortError');
    options.onProgress?.(phase); await new Promise(resolve => setTimeout(resolve, 0));
    if (options.signal?.aborted) throw new DOMException('剪辑已取消', 'AbortError');
  };
  await step('正在分析原曲的节奏、重复段和收尾');
  const features = envelope(source), rate = source.sampleRate, target = Math.round(picture.duration * rate);
  const sourceDuration = source.length / rate, duration = target / rate;
  const allowRetime = options.allowRetime === true;
  const correctionLimit = Math.floor(Math.min(.45, duration * .015) * rate);
  const keepWholeSong = allowRetime ? Math.abs(source.length - target) <= correctionLimit
    : Math.abs(source.length - target) / rate < MUSIC_DURATION_TOLERANCE_SECONDS;
  const measured = source.getChannelData(features.channel).subarray(0, Math.min(source.length, rate * 90));
  const reference = analyzeReferencePcm({ samples: measured, sampleRate: rate });
  let tempo = reference.tempoBpm;
  if (tempo && options.bpm && options.bpm >= 40 && options.bpm <= 220 && Math.abs(options.bpm - tempo) / tempo < .04) tempo = options.bpm;
  const beat = tempo ? 60 / tempo : 0;
  const overlap = Math.round(Math.min(.045, beat * .08) * rate);
  const warnings: string[] = [];
  const wanted = (time: number) => {
    const cue = picture.cues.find(c => time >= c.start && time < c.end) || picture.cues.at(-1);
    const emotionEnergy = (cue?.energy ?? 50) / 100;
    return guide ? emotionEnergy * .65 + motionMusicEnergyAt(guide, time) * .35 : emotionEnergy;
  };
  const energyAt = (frame: number) => features.energy[Math.min(features.energy.length - 1, Math.max(0, Math.floor(frame / features.hop)))];
  const agreement = (segments: Segment[]) => {
    const map = timeline(segments, rate), length = frameLength(segments) / rate;
    let squared = 0, count = 0;
    for (let t = .25; t < duration; t += .5) {
      const position = t * length / duration;
      const s = [...map].reverse().find(s => position >= s.outputStartSeconds) || map[0];
      const observed = energyAt((s.sourceStartSeconds + position - s.outputStartSeconds) * rate);
      squared += (observed - wanted(t)) ** 2; count++;
    }
    return clamp(1 - Math.sqrt(squared / Math.max(1, count)));
  };
  const tail: Segment[] | null = source.length >= target ? [{ from: source.length - target, until: source.length, overlap: 0, role: 'excerpt' }] : null;
  const baseline = tail ? agreement(tail) : 0;
  let chosen = tail, method: LibraryEditPlan['method'] = 'continuous-excerpt', best = baseline;
  let joins: LibraryEditPlan['joins'] = [];
  // Keep a complete song at its original speed when the small difference is
  // acceptable. Only the explicit compatibility option may correct its length.
  if (keepWholeSong) chosen = [{ from: 0, until: source.length, overlap: 0, role: 'excerpt' }];
  await step('正在把原曲段落与画面起伏对应');
  if (beat && reference.tempoConfidence >= .35 && sourceDuration >= 8 && !keepWholeSong) {
    const attacks = features.attack.map((a, i) => a / Math.max(.00001, features.levels[i]));
    const events = attacks.flatMap((a, i) =>
      i > 0 && i < attacks.length - 1 && features.levels[i] > .0001 && a > .035 && a >= attacks[i - 1] && a > attacks[i + 1]
        ? [{ time: i * features.hop / rate, strength: a }] : []);
    let phase = 0, phaseScore = -1;
    for (const trial of events.slice(0, 80)) {
      const score = events.reduce((sum, e) => {
        const distance = Math.abs((e.time - trial.time) / beat - Math.round((e.time - trial.time) / beat)) * beat;
        return sum + e.strength * Math.exp(-((distance / .045) ** 2));
      }, 0);
      if (score > phaseScore) { phaseScore = score; phase = trial.time % beat; }
    }
    const anchors: number[] = [];
    // The grid nominates points; repeated rhythmic AND pitch contexts decide whether a join is usable.
    for (let t = phase; t < sourceDuration - Math.max(2, beat * 4); t += beat) {
      if (t < Math.max(2, beat * 4)) continue;
      if (!events.some(e => Math.abs(e.time - t) < .09)) continue;
      anchors.push(Math.round(t * rate));
    }
    const contexts = new Map<number, number[]>();
    const signature = (at: number) => {
      if (!contexts.has(at)) contexts.set(at, chroma(source, features.channel, at / rate, beat * 2));
      return contexts.get(at)!;
    };
    const compatibility = (a: number, b: number) => {
      const pitch = cosine(signature(a), signature(b));
      const before = cosine(signature(Math.max(0, a - Math.round(beat * 2 * rate))), signature(Math.max(0, b - Math.round(beat * 2 * rate))));
      const rhythmA = Array.from({ length: 16 }, (_, i) => energyAt(a + (i - 8) * beat * rate / 4));
      const rhythmB = Array.from({ length: 16 }, (_, i) => energyAt(b + (i - 8) * beat * rate / 4));
      const rhythm = cosine(rhythmA, rhythmB);
      return Math.min(pitch, before) * .8 + rhythm * .2;
    };
    let evaluated = 0;
    for (const a of anchors) for (const b of anchors) {
      if (b <= a || b - a < beat * 4 * rate) continue;
      const beatError = Math.abs((b - a) / rate / beat - Math.round((b - a) / rate / beat)) * beat;
      if (beatError > .035) continue;
      if (source.length > target) {
        const segments: Segment[] = [{ from: 0, until: a, overlap: 0, role: 'opening' }, { from: b, until: source.length, overlap, role: 'ending' }];
        const frames = frameLength(segments);
        if (Math.abs(frames - target) > correctionLimit || a < rate * 2 || source.length - b < rate * 2) continue;
        if (++evaluated % 64 === 0) await step('正在核对乐句接点与音色衔接');
        const similarity = compatibility(a, b);
        if (similarity < .9) continue;
        const score = agreement(segments);
        if (score < baseline - .04) continue;
        const value = score + .06 + (similarity - .9) * .1 - Math.abs(frames - target) / Math.max(1, correctionLimit) * .02;
        if (value > best) {
          best = value; chosen = segments; method = 'phrase-restructure';
          joins = [{ outputSeconds: (a - overlap) / rate, sourceFromSeconds: a / rate, sourceToSeconds: b / rate, similarity, beatErrorSeconds: beatError }];
        }
      } else {
        const unit = b - a - overlap;
        if (unit < rate * 2 || unit > rate * 32 || b > source.length - rate * 2) continue;
        const repetitions = Math.round((target - source.length) / unit);
        if (repetitions < 1 || repetitions > 8 || Math.abs(source.length + repetitions * unit - target) > correctionLimit) continue;
        if (++evaluated % 64 === 0) await step('正在核对乐句接点与音色衔接');
        const similarity = compatibility(a, b);
        if (similarity < .95) continue;
        const segments: Segment[] = [{ from: 0, until: b, overlap: 0, role: 'opening' },
          ...Array.from({ length: repetitions }, (): Segment => ({ from: a, until: b, overlap, role: 'loop' })),
          { from: b, until: source.length, overlap: 0, role: 'ending' }];
        const score = agreement(segments), value = score + similarity * .04 - repetitions * .002;
        if (value > best || !chosen) {
          best = value; chosen = segments; method = 'loop-extension';
          joins = timeline(segments, rate).slice(1, -1).map(s => ({ outputSeconds: s.outputStartSeconds,
            sourceFromSeconds: b / rate, sourceToSeconds: a / rate, similarity, beatErrorSeconds: beatError }));
        }
      }
    }
    // A long song may need two omissions to retain its opening, development
    // and original ending. Keep the same rhythm/pitch gate as a single cut.
    if (source.length > target && method === 'continuous-excerpt' && duration >= 12) {
      type Cut = { from: number; to: number; similarity: number; beatError: number };
      const groups = new Map<number, Cut[]>(), minimum = Math.round(Math.max(3, beat * 4) * rate);
      const totalBeats = Math.round((source.length - target - overlap * 2) / rate / beat);
      let checked = 0;
      for (const a of anchors) for (const b of anchors) {
        if (a < minimum || source.length - b < minimum || b - a < beat * 4 * rate) continue;
        const beats = Math.round((b - a) / rate / beat);
        if (beats < 4 || beats > totalBeats - 4) continue;
        const beatError = Math.abs((b - a) / rate - beats * beat);
        if (beatError > .035) continue;
        if (++checked % 1024 === 0) await step('正在核对发展段与原曲结尾的衔接');
        const similarity = compatibility(a, b);
        if (similarity < .9) continue;
        const cuts = groups.get(beats) || [];
        cuts.push({ from: a, to: b, similarity, beatError }); groups.set(beats, cuts);
      }
      let paired = 0;
      for (const [beats, firstCuts] of groups) for (const first of firstCuts) {
        const secondCuts = groups.get(totalBeats - beats) || [];
        for (const second of secondCuts) {
          if (second.from - first.to < minimum) continue;
          const segments: Segment[] = [{ from: 0, until: first.from, overlap: 0, role: 'opening' },
            { from: first.to, until: second.from, overlap, role: 'excerpt' },
            { from: second.to, until: source.length, overlap, role: 'ending' }];
          const frames = frameLength(segments);
          if (Math.abs(frames - target) > correctionLimit) continue;
          if (++paired % 256 === 0) await step('正在对应开场、发展与收束');
          const score = agreement(segments);
          if (score < baseline - .04) continue;
          const similarity = Math.min(first.similarity, second.similarity);
          const value = score + .06 + (similarity - .9) * .1 - Math.abs(frames - target) / Math.max(1, correctionLimit) * .02;
          if (value <= best) continue;
          best = value; chosen = segments; method = 'phrase-restructure';
          const map = timeline(segments, rate);
          joins = [first, second].map((cut, i) => ({ outputSeconds: map[i + 1].outputStartSeconds,
            sourceFromSeconds: cut.from / rate, sourceToSeconds: cut.to / rate,
            similarity: cut.similarity, beatErrorSeconds: cut.beatError }));
        }
      }
    }
  }
  if (!chosen) throw new Error('原曲短于视频，尚未找到节奏与音高上下文均兼容的重复段。请换一首较长曲目，或使用“原曲适配”补写；原有 BGM 已保留。');
  if (method === 'continuous-excerpt' && chosen[0].from > 0) warnings.push('未找到更可靠的乐句接点，保留含原曲结尾的连续选段，避免强行拼接。');
  if (joins.length) warnings.push('接点根据实际节奏、音高上下文与画面起伏选择，旋律衔接仍需试听。');
  const map = timeline(chosen, rate), renderFrames = frameLength(chosen);
  await step('正在剪辑并保留原曲收尾');
  const rendered = create(source, renderFrames);
  let end = 0;
  for (const s of chosen) {
    const at = end - s.overlap, count = s.until - s.from;
    for (let c = 0; c < source.numberOfChannels; c++) {
      const output = rendered.getChannelData(c), input = source.getChannelData(c);
      for (let n = 0; n < s.overlap; n++) {
        const mix = .5 - .5 * Math.cos(Math.PI * (n + .5) / s.overlap);
        output[at + n] = output[at + n] * (1 - mix) + input[s.from + n] * mix;
      }
      output.set(input.subarray(s.from + s.overlap, s.until), at + s.overlap);
    }
    end = at + count;
  }
  const fadeIn = chosen[0].from ? Math.min(Math.round(rate * .04), Math.floor(renderFrames / 8)) : 0;
  for (let c = 0; c < rendered.numberOfChannels; c++) for (let n = 0; n < fadeIn; n++) rendered.getChannelData(c)[n] *= Math.sin(n / fadeIn * Math.PI / 2) ** 2;
  await step('正在核对片长与导出音频');
  const buffer = allowRetime ? correctLibraryEditDuration(rendered, duration) : rendered;
  const tailCheck = checkMusicTail(source);
  if (!tailCheck.accepted) warnings.push('原曲文件尾部未通过能量衰减检查，已完整保留，收束效果请试听确认。');
  const correction = (buffer.length - renderFrames) / rate;
  if (Math.abs(correction) > 1 / rate) warnings.push(`完整乐句剪辑后，使用保音高微调修正 ${Math.abs(correction).toFixed(3)} 秒片长差额，原曲首尾保留。`);
  const difference = buffer.duration - duration;
  if (Math.abs(difference) >= MUSIC_DURATION_TOLERANCE_SECONDS) throw new Error('完整乐句与当前片长无法兼顾，请换一首曲目；原曲已保留。');
  if (Math.abs(difference) > 1 / rate) warnings.push(`原速保留完整乐句与原曲尾音，与视频相差 ${Math.abs(difference).toFixed(3)} 秒；未补静音或变速。`);
  const plan: LibraryEditPlan = { ruleSet: 'music-skills-collection-0.1.0', method,
    sourceDurationSeconds: sourceDuration, renderDurationSeconds: renderFrames / rate, outputDurationSeconds: buffer.duration, videoDurationSeconds: duration,
    tempoBpm: tempo, tempoConfidence: reference.tempoConfidence, segments: map, joins,
    pictureCues: picture.cues.map(c => ({ start: c.start, end: c.end, energy: c.energy, emotion: c.emotion.slice(0, 80) })),
    ...(guide ? { motionSourceSha256: guide.sourceSha256 } : {}), energyScore: agreement(chosen), baselineEnergyScore: baseline,
    durationCorrectionSeconds: correction, preservedOpening: chosen[0].from === 0,
    sourceEndingIncluded: chosen.at(-1)!.until === source.length, sourceTailDecayed: tailCheck.accepted,
    listeningVerified: false, warnings };
  return { buffer, report: { method, sourceDurationSeconds: sourceDuration, outputDurationSeconds: buffer.duration,
    startSeconds: chosen[0].from / rate, endSeconds: chosen.at(-1)!.until / rate,
    fadeInSeconds: fadeIn / rate, fadeOutSeconds: 0, sampleRate: rate, outputFrames: buffer.length,
    originalUnchanged: true, internalSpliceCount: joins.length, sourceEndingIncluded: plan.sourceEndingIncluded, plan } };
}

/** Style reference is a real bounded excerpt, independently hashed and measured. */
export async function libraryReference(source: AudioBuffer, name: string, start = 0): Promise<{ blob: Blob; profile: MusicReferenceProfile }> {
  check(source);
  const seconds = Math.min(60, source.length / source.sampleRate);
  const first = Math.max(0, Math.min(source.length - Math.floor(seconds * source.sampleRate), Math.round(start * source.sampleRate)));
  const excerpt = create(source, Math.min(Math.floor(seconds * source.sampleRate), Math.floor(24 * 1024 * 1024 / source.numberOfChannels / 2)));
  for (let c = 0; c < source.numberOfChannels; c++) excerpt.getChannelData(c).set(source.getChannelData(c).subarray(first, first + excerpt.length));
  const mono = new Float32Array(excerpt.length);
  for (let c = 0; c < excerpt.numberOfChannels; c++) for (let n = 0; n < mono.length; n++) mono[n] += excerpt.getChannelData(c)[n] / excerpt.numberOfChannels;
  const features = analyzeReferencePcm({ samples: mono, sampleRate: excerpt.sampleRate, durationSeconds: excerpt.length / excerpt.sampleRate });
  const blob = audioBufferToWav(excerpt);
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), b => b.toString(16).padStart(2, '0')).join('');
  return { blob, profile: validateMusicReference({ version: 1, id: crypto.randomUUID(), name: name.slice(0, 120), source: 'link', sha256,
    ...features, prompt: buildReferencePrompt(features) }) };
}
