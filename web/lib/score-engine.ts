import { MAX_VIDEO_SECONDS } from './media-limits.ts';
/**
 * A deterministic, browser-only scoring sketch engine.
 *
 * This is procedural synthesis, not a remote music model: notes, envelopes,
 * percussion and a stereo convolution reverb are rendered to real PCM by the
 * browser's OfflineAudioContext. No media or credentials leave the browser.
 */

import { combineMotionAndCueEnergy, motionMusicEnergyAt, motionMusicStepCount, validateMotionMusicGuide, type MotionMusicGuide } from './motion-music-guide.ts';
import { buildNarrativeArrangement, type NarrativeCueSpec, type NarrativeLead, type NarrativeNote, type ScoringMode } from './narrative-arrangement.ts';

export type ScoreCue = {
  id: string;
  start: number;
  end: number;
  label: string;
  emotion: string;
  energy: number;
  description: string;
  narrative?: NarrativeCueSpec;
};

export type ScoreOptions = {
  duration: number;
  bpm: number;
  style: string;
  seed: number;
  intensity: number;
  fadeIn: number;
  fadeOut: number;
  hitPoints: number[];
  cues: ScoreCue[];
  motionGuide?: MotionMusicGuide;
  scoringMode?: ScoringMode;
};

type StyleId = "epic" | "ambient" | "tension" | "guofeng" | "emotional" | "electronic";
type PluckKind = "string" | "piano" | "bell" | "guitar";
type Random = () => number;

type Preset = {
  chords: number[][];
  bass: number[];
  scale: number[];
  melodyRoot: number;
  barsPerChord: number;
  pad: number;
  pluck: number;
  bassLevel: number;
  reverb: number;
  reverbTime: number;
  brightness: number;
};

const SAMPLE_RATE = 44_100;
const MAX_DURATION = MAX_VIDEO_SECONDS;
const EPSILON = 0.00001;

// Close voicings keep the transitions smooth while the bass carries the roots.
const PRESETS: Record<StyleId, Preset> = {
  epic: {
    chords: [[50, 57, 62, 65], [46, 53, 58, 62], [48, 53, 57, 60], [48, 55, 60, 64]],
    bass: [38, 34, 41, 36],
    scale: [0, 2, 3, 5, 7, 8, 10, 12],
    melodyRoot: 62, barsPerChord: 2,
    pad: 0.17, pluck: 0.15, bassLevel: 0.16,
    reverb: 0.24, reverbTime: 2.5, brightness: 2_000,
  },
  ambient: {
    chords: [[50, 57, 60, 65], [53, 57, 60, 64], [48, 55, 62, 65], [46, 53, 57, 62]],
    bass: [38, 41, 36, 34],
    scale: [0, 3, 5, 7, 10, 12],
    melodyRoot: 62, barsPerChord: 2,
    pad: 0.19, pluck: 0.12, bassLevel: 0.085,
    reverb: 0.37, reverbTime: 3.6, brightness: 1_050,
  },
  tension: {
    chords: [[50, 57, 62, 65], [50, 58, 62, 67], [50, 57, 60, 64], [49, 56, 61, 65]],
    bass: [38, 38, 38, 37],
    scale: [0, 1, 3, 5, 7, 8, 10, 12],
    melodyRoot: 62, barsPerChord: 2,
    pad: 0.13, pluck: 0.095, bassLevel: 0.15,
    reverb: 0.23, reverbTime: 2.1, brightness: 950,
  },
  guofeng: {
    chords: [[50, 57, 62, 65], [48, 55, 60, 62], [43, 50, 55, 62], [50, 57, 62, 65]],
    bass: [38, 36, 31, 38],
    scale: [0, 3, 5, 7, 10, 12, 15, 17],
    melodyRoot: 62, barsPerChord: 2,
    pad: 0.095, pluck: 0.29, bassLevel: 0.095,
    reverb: 0.3, reverbTime: 2.8, brightness: 1_600,
  },
  emotional: {
    chords: [[53, 60, 65, 69], [50, 57, 62, 65], [46, 53, 58, 62], [48, 55, 60, 64]],
    bass: [41, 38, 34, 36],
    scale: [0, 2, 4, 5, 7, 9, 11, 12],
    melodyRoot: 65, barsPerChord: 2,
    pad: 0.105, pluck: 0.3, bassLevel: 0.085,
    reverb: 0.29, reverbTime: 2.9, brightness: 1_100,
  },
  electronic: {
    chords: [[50, 57, 62, 65], [46, 53, 58, 62], [48, 53, 57, 60], [48, 55, 60, 64]],
    bass: [38, 34, 41, 36],
    scale: [0, 2, 3, 5, 7, 8, 10, 12],
    melodyRoot: 62, barsPerChord: 1,
    pad: 0.1, pluck: 0.2, bassLevel: 0.17,
    reverb: 0.15, reverbTime: 1.6, brightness: 3_300,
  },
};

// The model score uses the same harmonic vocabulary as the local audition.
export { PRESETS as SCORE_PRESETS };

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function randomFromSeed(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function frequency(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function isStyle(style: string): style is StyleId {
  return Object.prototype.hasOwnProperty.call(PRESETS, style);
}

function yieldToBrowser(): Promise<void> {
  // Yield after completed work; this timer never advances the progress value.
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Render a stereo, 44.1 kHz score. Progress is a percentage from 0 to 100.
 * Render the complete requested timeline; the audio engine enforces its actual resource limits.
 */
export async function renderScore(
  options: ScoreOptions,
  onProgress?: (value: number) => void,
): Promise<AudioBuffer> {
  if (!Number.isFinite(options.duration) || options.duration <= 0) {
    throw new Error("请先载入具有有效时长的视频。");
  }
  if (options.duration > MAX_DURATION) {
    throw new Error("本地配乐草稿音频时长无效，无法制作预演。");
  }
  const OfflineContext = globalThis.OfflineAudioContext;
  if (typeof OfflineContext !== "function") {
    throw new Error("当前浏览器不支持离线音频渲染，请使用新版 Chrome、Edge 或 Safari。");
  }

  const duration = options.duration;
  const motionGuide = validateMotionMusicGuide(options.motionGuide, duration);
  const frameCount = Math.max(1, Math.ceil(duration * SAMPLE_RATE));
  const context = new OfflineContext(2, frameCount, SAMPLE_RATE);
  const style: StyleId = isStyle(options.style) ? options.style : "epic";
  const preset = PRESETS[style];
  const seed = finite(options.seed, 1) | 0;
  const random = randomFromSeed(seed);
  const bpm = clamp(finite(options.bpm, 96), 40, 180);
  const beat = 60 / bpm;
  const barLength = beat * 4;
  const intensity = clamp(finite(options.intensity, 70), 0, 100) / 100;
  const cues = (options.cues ?? [])
    .filter((cue) => Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start)
    .map((cue) => ({
      ...cue,
      start: clamp(cue.start, 0, duration),
      end: clamp(cue.end, 0, duration),
      energy: clamp(finite(cue.energy, 55), 0, 100) / 100,
    }))
    .filter((cue) => cue.end > cue.start)
    .sort((a, b) => a.start - b.start);
  const hitPoints = [...new Set((options.hitPoints ?? [])
    .filter((time) => Number.isFinite(time) && time >= 0 && time < duration))]
    .sort((a, b) => a - b);

  let lastProgress = -1;
  const report = (value: number) => {
    const next = clamp(value, 0, 100);
    if (next !== 100 && next - lastProgress < 0.7) return;
    lastProgress = Math.max(lastProgress, next);
    // A view callback must not leave an offline context stuck at a checkpoint.
    try { onProgress?.(lastProgress); } catch { /* Rendering is independent of UI state. */ }
  };
  report(0);

  const dry = context.createGain();
  const reverbInput = context.createGain();
  const reverb = context.createConvolver();
  const wet = context.createGain();
  const highPass = context.createBiquadFilter();
  const compressor = context.createDynamicsCompressor();
  highPass.type = "highpass";
  highPass.frequency.value = 25;
  highPass.Q.value = 0.6;
  compressor.threshold.value = -15;
  compressor.knee.value = 18;
  compressor.ratio.value = 2.5;
  compressor.attack.value = 0.006;
  compressor.release.value = 0.2;
  dry.gain.value = 0.87;
  wet.gain.value = preset.reverb;
  dry.connect(highPass);
  reverbInput.connect(reverb);
  reverb.connect(wet);
  wet.connect(highPass);
  highPass.connect(compressor);
  compressor.connect(context.destination);

  const irRandom = randomFromSeed(seed ^ 0x4f1bbcdc);
  const impulseLength = Math.ceil(preset.reverbTime * SAMPLE_RATE);
  const impulse = context.createBuffer(2, impulseLength, SAMPLE_RATE);
  for (let channel = 0; channel < 2; channel++) {
    const samples = impulse.getChannelData(channel);
    let low = 0;
    for (let i = 0; i < samples.length; i++) {
      const t = i / samples.length;
      low = low * 0.53 + (irRandom() * 2 - 1) * 0.47;
      const onset = Math.min(1, i / (SAMPLE_RATE * 0.025));
      samples[i] = low * Math.pow(1 - t, 3.2) * onset;
    }
    // A small pair of early reflections gives the synthesized room a front edge.
    for (const [seconds, gain] of [[0.041 + channel * 0.007, 0.42], [0.083 - channel * 0.011, 0.26]]) {
      const index = Math.round(seconds * SAMPLE_RATE);
      if (index < samples.length) samples[index] += gain;
    }
  }
  reverb.buffer = impulse;

  const noiseRandom = randomFromSeed(seed ^ 0x2c9277b5);
  const noise = context.createBuffer(1, SAMPLE_RATE * 2, SAMPLE_RATE);
  const noiseSamples = noise.getChannelData(0);
  for (let i = 0; i < noiseSamples.length; i++) noiseSamples[i] = noiseRandom() * 2 - 1;

  const real = new Float32Array(17);
  const harmonics = new Float32Array(17);
  for (let harmonic = 1; harmonic < harmonics.length; harmonic++) {
    harmonics[harmonic] = 1 / Math.pow(harmonic, 1.8);
  }
  const warmWave = context.createPeriodicWave(real, harmonics);
  const toneCache = new Map<string, AudioBuffer>();
  report(5);

  const energyAt = (time: number): number => {
    let energy = 0.55;
    let previousEnergy = 0.55;
    for (const cue of cues) {
      if (cue.start > time) break;
      if (time < cue.end) {
        const blend = clamp((time - cue.start) / Math.min(0.65, (cue.end - cue.start) / 2), 0, 1);
        energy = previousEnergy * (1 - blend) + cue.energy * blend;
      }
      previousEnergy = cue.energy;
    }
    let hitLift = 0;
    for (const hit of hitPoints) {
      const distance = time - hit;
      if (distance < -0.7) break;
      if (distance < 1.2) hitLift = Math.max(hitLift, 0.14 * Math.exp(-distance * distance * 3));
    }
    const guidedEnergy = motionGuide ? combineMotionAndCueEnergy(energy, motionMusicEnergyAt(motionGuide, time)) : energy;
    return clamp(guidedEnergy * (0.58 + intensity * 0.42) + hitLift, 0, 1);
  };

  const connectVoice = (node: AudioNode, pan: number, send = 0.5) => {
    const panner = context.createStereoPanner();
    panner.pan.value = clamp(pan, -1, 1);
    node.connect(panner);
    panner.connect(dry);
    if (send > 0) {
      const sendGain = context.createGain();
      sendGain.gain.value = send;
      panner.connect(sendGain);
      sendGain.connect(reverbInput);
    }
  };

  const envelope = (
    gain: GainNode,
    at: number,
    length: number,
    peak: number,
    attack: number,
    release: number,
    sustain = 0.75,
  ): number => {
    const end = Math.min(duration, at + Math.max(0.004, length));
    const span = Math.max(0.0001, end - at);
    const attackEnd = at + Math.min(attack, span * 0.28);
    const releaseAt = Math.max(attackEnd, end - Math.min(release, span * 0.55));
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(Math.max(EPSILON, peak), attackEnd);
    gain.gain.linearRampToValueAtTime(Math.max(EPSILON, peak * sustain), releaseAt);
    gain.gain.exponentialRampToValueAtTime(EPSILON, end);
    return end;
  };

  const pad = (at: number, length: number, notes: number[], energy: number, multiplier = 1, brightness = 1) => {
    if (at >= duration - 0.008 || length < 0.008) return;
    notes.forEach((note, index) => {
      const filter = context.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = preset.brightness * (0.5 + energy * 0.8) * brightness;
      filter.Q.value = 0.55;
      const gain = context.createGain();
      filter.connect(gain);
      connectVoice(gain, ((index / Math.max(1, notes.length - 1)) * 2 - 1) * 0.58, 0.8);
      const level = preset.pad * (0.35 + energy * 0.65) * multiplier / Math.sqrt(notes.length);
      const end = envelope(gain, at, length, level, Math.min(0.9, length * 0.27), 0.8, 0.82);
      const oscillator = context.createOscillator();
      oscillator.setPeriodicWave(warmWave);
      oscillator.frequency.value = frequency(note);
      oscillator.detune.value = index % 2 === 0 ? -3 : 3;
      oscillator.connect(filter);
      oscillator.start(at);
      oscillator.stop(end);
    });
  };

  const toneBuffer = (midi: number, kind: PluckKind): AudioBuffer => {
    const key = `${kind}:${midi}`;
    const cached = toneCache.get(key);
    if (cached) return cached;
    const seconds = kind === 'guitar' ? 2.8 : kind === "bell" ? 3.8 : kind === "string" ? 3 : 3.5;
    const buffer = context.createBuffer(1, Math.ceil(SAMPLE_RATE * seconds), SAMPLE_RATE);
    const samples = buffer.getChannelData(0);
    const hz = frequency(midi);
    if (kind === "string" || kind === 'guitar') {
      // Karplus–Strong plucked string: seeded excitation circulates in a damped delay.
      const pitchRandom = randomFromSeed(seed ^ Math.imul(midi + 31, 0x45d9f3b));
      const period = Math.max(4, Math.round(SAMPLE_RATE / hz - (kind === 'guitar' ? .35 : .5)));
      const delay = new Float32Array(period);
      let excitation = 0;
      for (let i = 0; i < period; i++) {
        excitation = excitation * (kind === 'guitar' ? .55 : .25) + (pitchRandom() * 2 - 1) * (kind === 'guitar' ? .45 : .75);
        delay[i] = excitation;
      }
      let cursor = 0;
      for (let i = 0; i < samples.length; i++) {
        const current = delay[cursor];
        const next = delay[(cursor + 1) % period];
        delay[cursor] = (current + next) * (kind === 'guitar' ? .495 : .4987);
        cursor = (cursor + 1) % period;
        samples[i] = current * Math.min(1, i / 80) * Math.exp(-i / (SAMPLE_RATE * (kind === 'guitar' ? 1.7 : 2.6)));
      }
    } else {
      for (let i = 0; i < samples.length; i++) {
        const t = i / SAMPLE_RATE;
        const phase = Math.PI * 2 * hz * t;
        const attack = Math.min(1, i / (kind === "piano" ? 100 : 190));
        if (kind === "piano") {
          samples[i] = attack * (
            Math.sin(phase) * Math.exp(-t / 1.55)
            + 0.36 * Math.sin(phase * 2.002) * Math.exp(-t / 0.85)
            + 0.14 * Math.sin(phase * 3.006) * Math.exp(-t / 0.42)
            + 0.055 * Math.sin(phase * 5.018) * Math.exp(-t / 0.2)
          ) * 0.65;
        } else {
          samples[i] = attack * (
            Math.sin(phase) * Math.exp(-t / 1.9)
            + 0.22 * Math.sin(phase * 2) * Math.exp(-t / 0.8)
            + 0.09 * Math.sin(phase * 3.99) * Math.exp(-t / 0.4)
          ) * 0.73;
        }
      }
    }
    toneCache.set(key, buffer);
    return buffer;
  };

  const pluck = (at: number, midi: number, length: number, level: number, pan: number, kind: PluckKind, attackSeconds = 0.004) => {
    if (at < 0 || at >= duration - 0.008) return;
    const source = context.createBufferSource();
    source.buffer = toneBuffer(midi, kind);
    const gain = context.createGain();
    const end = envelope(gain, at, length, level, attackSeconds, Math.min(0.35, length * 0.3), 0.72);
    source.connect(gain);
    connectVoice(gain, pan, kind === "string" ? 0.68 : 0.85);
    source.start(at);
    source.stop(end);
  };

  const bass = (at: number, midi: number, length: number, energy: number) => {
    if (at >= duration - 0.008) return;
    const oscillator = context.createOscillator();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    oscillator.type = style === "electronic" ? "triangle" : "sine";
    oscillator.frequency.value = frequency(midi);
    filter.type = "lowpass";
    filter.frequency.value = style === "electronic" ? 320 + energy * 650 : 240;
    oscillator.connect(filter);
    filter.connect(gain);
    connectVoice(gain, 0, 0.08);
    const end = envelope(gain, at, length, preset.bassLevel * (0.3 + energy * 0.7), 0.018, 0.14, 0.72);
    oscillator.start(at);
    oscillator.stop(end);
  };

  const kick = (at: number, level: number, deep = false) => {
    if (at < 0 || at >= duration - 0.008) return;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(deep ? 95 : 130, at);
    oscillator.frequency.exponentialRampToValueAtTime(deep ? 39 : 49, Math.min(duration, at + 0.13));
    const end = envelope(gain, at, deep ? 0.72 : 0.42, level, 0.003, deep ? 0.62 : 0.34, 0.6);
    oscillator.connect(gain);
    connectVoice(gain, 0, deep ? 0.32 : 0.06);
    oscillator.start(at);
    oscillator.stop(end);
  };

  const noiseNote = (
    at: number,
    length: number,
    level: number,
    hz: number,
    pan: number,
    kind: "tick" | "snare" | "swell" | "impact",
  ) => {
    if (at < 0 || at >= duration - 0.008 || length < 0.008) return;
    const source = context.createBufferSource();
    source.buffer = noise;
    source.loop = true;
    const filter = context.createBiquadFilter();
    filter.type = kind === "tick" ? "highpass" : "bandpass";
    filter.frequency.value = hz;
    filter.Q.value = kind === "snare" ? 0.75 : 0.5;
    const gain = context.createGain();
    source.connect(filter);
    filter.connect(gain);
    connectVoice(gain, pan, kind === "tick" ? 0.15 : 0.65);
    const end = Math.min(duration, at + length);
    if (kind === "swell") {
      gain.gain.setValueAtTime(EPSILON, at);
      gain.gain.exponentialRampToValueAtTime(Math.max(EPSILON, level), Math.max(at, end - 0.035));
      gain.gain.linearRampToValueAtTime(0, end);
    } else {
      envelope(gain, at, length, level, 0.003, length * 0.88, 0.7);
    }
    source.start(at, random() * 0.6);
    source.stop(end);
  };

  const gentleStyles = style === "ambient" || style === "emotional";
  const totalBars = Math.ceil(duration / barLength);
  const motif = [0, 2, 1, 4, 2, 3, 1, 0];

  // Standard deliberately bypasses the planner, including all of its validation
  // and note scheduling, to preserve existing recordings and seeded RNG usage.
  if (options.scoringMode === 'narrative') {
    const arrangement = buildNarrativeArrangement({ ...options, duration, motionGuide }, preset);
    const kind: PluckKind = style === 'guofeng' ? 'string' : style === 'ambient' ? 'bell' : 'piano';
    const sustainedVoice = (at: number, midi: number, length: number, level: number, pan: number, lead: NarrativeLead, attack: number) => {
      if (at < 0 || at >= duration - .008 || length < .008) return;
      // These are deliberately simple control timbres. A bowed/wind role must
      // sustain energy beyond a plucked decay, without claiming sampled erhu,
      // pipa, xiao, or another recorded instrument is being reproduced.
      const imaginary = lead === 'bowed' ? [0, 1, .42, .24, .16, .1, .06]
        : lead === 'wind' ? [0, 1, .18, .055, .018] : [0, 1, 0, .22, 0, .08];
      const wave = context.createPeriodicWave(new Float32Array(imaginary.length), new Float32Array(imaginary));
      const oscillator = context.createOscillator(), filter = context.createBiquadFilter(), gain = context.createGain();
      oscillator.setPeriodicWave(wave); oscillator.frequency.value = frequency(midi);
      filter.type = 'lowpass'; filter.frequency.value = lead === 'wind' ? 1700 : lead === 'bowed' ? 3400 : 2300; filter.Q.value = .55;
      oscillator.connect(filter); filter.connect(gain); connectVoice(gain, pan, .7);
      const end = envelope(gain, at, length, level * .85, Math.max(attack, lead === 'wind' ? .07 : .05), .16, .9);
      oscillator.start(at); oscillator.stop(end);
    };
    const playTheme = (note: NarrativeNote, index: number, levelMultiplier = 1) => {
      const pan = Math.sin(index * 1.8) * .28, level = preset.pluck * note.velocity * levelMultiplier;
      if (note.lead === 'bowed' || note.lead === 'wind' || note.lead === 'synth') sustainedVoice(note.at, note.midi, note.duration, level, pan, note.lead, note.attackSeconds);
      else {
        pluck(note.at, note.midi, note.duration, level, pan, note.lead === 'plucked' ? 'string' : note.lead === 'guitar' ? 'guitar' : note.lead === 'piano' ? 'piano' : kind, note.attackSeconds);
        if (note.lead === 'ensemble') sustainedVoice(note.at, note.midi - 12, note.duration, level * .35, -pan, 'bowed', Math.max(.05, note.attackSeconds));
      }
    };
    for (const role of arrangement.roles) {
      if (role.role === 'harmony') pad(role.at, role.duration + Math.min(.3, beat * .5), role.notes, role.energy, role.level, role.brightness);
      else bass(role.at, role.notes[0], role.duration, role.energy * role.level);
    }
    for (let i = 0; i < arrangement.notes.length; i++) {
      const note = arrangement.notes[i];
      playTheme(note, i);
      if (i % 32 === 31) await yieldToBrowser();
    }
    for (const pulse of arrangement.pulses) {
      if (pulse.kind) {
        if (pulse.kind === 'snare') noiseNote(pulse.at, pulse.accent === 'heavy' ? .24 : .17, .09 * pulse.strength, 1400, 0, 'snare');
        else if (pulse.kind === 'tick') noiseNote(pulse.at, .04, .035 * pulse.strength, 5200, .18, 'tick');
        else kick(pulse.at, .2 * pulse.strength, pulse.accent === 'heavy' || style !== 'electronic');
        continue;
      }
      kick(pulse.at, (pulse.dark ? .08 : .2) * pulse.strength, style !== 'electronic');
      if (!pulse.dark && pulse.strength > .35) noiseNote(pulse.at + beat * .5, .045, .018 * pulse.strength, 4400, -.15, 'tick');
    }
    for (const time of hitPoints) {
      if (time >= arrangement.resolveAt) continue;
      const h = arrangement.harmonies.slice().reverse().find(harmony => harmony.at <= time)!;
      if (h.performance.arrangement?.groove === 'suspended') continue;
      const nearby = arrangement.notes.reduce((best, note) => Math.abs(note.at - time) < Math.abs(best.at - time) ? note : best);
      // Picture accents reinforce the current melody/color. A high-motion dark
      // scene does not trigger the standard epic impact or a new song section.
      if (nearby.lead) playTheme({ ...nearby, at: time, duration: Math.min(beat, duration - time), velocity: .24 * h.performance.lead }, 0);
      else pluck(time, nearby.midi, Math.min(beat, duration - time), preset.pluck * .24 * h.performance.lead, .08, kind, h.performance.attackSeconds);
    }
    report(31);
  } else {
  for (let bar = 0; bar < totalBars; bar++) {
    const at = bar * barLength;
    const span = Math.min(barLength, duration - at);
    const energy = energyAt(at + span * 0.4);
    const phrase = bar % 8;
    const ending = duration - at <= barLength + beat * 0.3;
    const chordIndex = ending ? 0 : Math.floor(bar / preset.barsPerChord) % preset.chords.length;
    const chord = preset.chords[chordIndex];
    const bassNote = preset.bass[chordIndex];

    pad(at, span + Math.min(0.7, beat), chord, energy, ending ? 0.85 : 1);
    if (gentleStyles || style === "guofeng" || energy < 0.4 || ending) {
      bass(at, bassNote, span * 0.91, energy);
    } else {
      const bassSteps = style === "electronic" && energy > 0.65 ? 4 : 2;
      for (let step = 0; step < bassSteps; step++) {
        const offset = step * barLength / bassSteps;
        if (offset >= span - 0.04) break;
        bass(at + offset, bassNote + (style === "electronic" && step === 3 ? 12 : 0), barLength / bassSteps * 0.77, energy);
      }
    }

    // Resting beats are intentional: density follows the scene, not elapsed time.
    let arpSteps = style === "ambient" ? 2 : style === "emotional" ? 4 : energy > 0.66 ? 8 : 4;
    if (style === "tension") arpSteps = energy > 0.62 ? 8 : 4;
    if (style === "guofeng") arpSteps = energy > 0.72 ? 6 : 4;
    if (energy < 0.22) arpSteps = 2;
    if (motionGuide) arpSteps = motionMusicStepCount(arpSteps, motionMusicEnergyAt(motionGuide, at + span * 0.4), ending);
    if (ending) arpSteps = Math.min(arpSteps, 4);
    const arpNotes = [chord[2], chord[3], chord[1] + 12, chord[2] + 12];
    const kind: PluckKind = style === "guofeng" ? "string" : style === "ambient" ? "bell" : "piano";
    for (let step = 0; step < arpSteps; step++) {
      const offset = step * barLength / arpSteps;
      if (offset >= span - 0.04 || (ending && offset > span - Math.min(beat, span * 0.3))) break;
      const stepEnergy = motionGuide ? energyAt(at + offset) : energy;
      if (style === "ambient" && (bar + step) % 3 === 1) continue;
      if (style === "guofeng" && step === arpSteps - 1 && phrase % 2 === 1) continue;
      if (stepEnergy < 0.45 && step % 4 === 3) continue;
      if (motionGuide && stepEnergy < 0.24 && step % 2 === 1) continue;
      const humanOffset = step === 0 ? 0 : (random() - 0.5) * 0.022;
      const note = style === "guofeng"
        ? preset.melodyRoot + preset.scale[motif[(step + phrase) % motif.length] % preset.scale.length]
        : arpNotes[(step + (phrase % 2 === 1 ? 2 : 0)) % arpNotes.length];
      const noteLength = style === "ambient" ? beat * 3.4 : style === "guofeng" ? beat * 1.7 : beat * 1.45;
      const velocity = preset.pluck * (0.36 + stepEnergy * 0.64) * (step % 2 === 0 ? 1 : 0.77) * (0.94 + random() * 0.12);
      pluck(Math.max(at, at + offset + humanOffset), note, noteLength, velocity, Math.sin(step * 1.8 + bar) * 0.36, kind);
    }

    // A sparse upper phrase gives the bed a recognizable theme without a constant solo.
    if (energy > 0.45 && phrase % 4 === 2 && !ending && style !== "tension" && style !== "guofeng") {
      const theme = [chord[3] + 12, chord[2] + 12, chord[1] + 12];
      theme.forEach((note, index) => {
        const offset = [0.5, 2, 3][index] * beat;
        if (offset < span - 0.12) {
          pluck(at + offset, note, beat * 1.6, preset.pluck * 0.4 * energy, 0.16, gentleStyles ? "bell" : "piano");
        }
      });
    }

    if (!gentleStyles && !ending) {
      for (let beatIndex = 0; beatIndex < 4; beatIndex++) {
        const time = at + beatIndex * beat;
        if (time >= duration - 0.05) break;
        const beatEnergy = motionGuide ? energyAt(time) : energy;
        if (style === "electronic") {
          if ((beatEnergy > 0.65) || (beatEnergy > 0.3 && beatIndex % 2 === 0) || beatIndex === 0) {
            kick(time, 0.24 * (0.45 + beatEnergy * 0.55));
          }
          if (beatEnergy > 0.52 && beatIndex % 2 === 1) noiseNote(time, 0.18, 0.1 * beatEnergy, 1_750, 0, "snare");
          if (beatEnergy > 0.4 && (beatIndex % 2 === 0 || beatEnergy > 0.75)) {
            noiseNote(time + beat * 0.5, 0.046, 0.043 * beatEnergy, 6_300, 0.25, "tick");
          }
        } else if (style === "epic") {
          if ((beatIndex === 0 && beatEnergy > 0.28) || (beatIndex === 2 && beatEnergy > 0.59)) kick(time, 0.23 * beatEnergy, true);
          if (beatIndex === 3 && beatEnergy > 0.77 && bar % 2 === 1) {
            noiseNote(time, 0.23, 0.073 * beatEnergy, 1_150, -0.1, "snare");
            kick(time + beat * 0.5, 0.1 * beatEnergy, true);
          }
          if (beatEnergy > 0.73 && bar % 4 === 2 && beatIndex % 2 === 0) {
            noiseNote(time + beat * 0.5, 0.07, 0.025 * beatEnergy, 4_400, -0.28, "tick");
          }
        } else if (style === "tension") {
          if (beatEnergy > 0.26 && beatIndex % 2 === 0) kick(time, 0.145 * beatEnergy, true);
          if (beatEnergy > 0.53 && (beatIndex % 2 === 1 || beatEnergy > 0.8)) {
            noiseNote(time, 0.034, 0.036 * beatEnergy, 2_700, beatIndex % 2 ? -0.25 : 0.25, "tick");
          }
        } else if (style === "guofeng") {
          if ((beatIndex === 0 && beatEnergy > 0.48) || (beatIndex === 2 && beatEnergy > 0.82 && bar % 2 === 1)) {
            kick(time, 0.12 * beatEnergy, true);
          }
        }
      }
    }
    report(5 + ((bar + 1) / totalBars) * 26);
    if (bar % 4 === 3) await yieldToBrowser();
  }

  for (let index = 0; index < hitPoints.length; index++) {
    const time = hitPoints[index];
    const energy = energyAt(time + 0.12);
    const strength = 0.45 + energy * 0.55;
    const hitBarStart = Math.floor(time / barLength) * barLength;
    const inFinalBar = duration - hitBarStart <= barLength + beat * 0.3;
    const chordIndex = inFinalBar ? 0 : Math.floor(time / (barLength * preset.barsPerChord)) % preset.chords.length;
    const chord = preset.chords[chordIndex];
    if (gentleStyles) {
      // A quiet marker becomes a harmonic accent, never a trailer explosion.
      pluck(time, chord[3] + 12, 2.8, 0.12 * strength, 0.08, style === "ambient" ? "bell" : "piano");
      pad(Math.max(0, time - 0.32), Math.min(1.8, duration - Math.max(0, time - 0.32)), chord, energy, 0.3);
    } else if (style === "guofeng") {
      const note = preset.melodyRoot + preset.scale[(index * 2 + 3) % preset.scale.length];
      pluck(time, note, 2.1, 0.26 * strength, -0.12, "string");
      pluck(time + 0.085, note - 12, 1.8, 0.11 * strength, 0.2, "string");
      if (energy > 0.66) kick(time, 0.12 * strength, true);
    } else if (style === "tension") {
      kick(time, 0.25 * strength, true);
      pluck(time, chord[2] + 12, 1.4, 0.09 * strength, 0.2, "bell");
      if (time > 0.35) noiseNote(time - 0.35, 0.35, 0.047 * strength, 950, -0.15, "swell");
    } else {
      kick(time, (style === "epic" ? 0.34 : 0.29) * strength, style === "epic");
      noiseNote(time, style === "epic" ? 0.8 : 0.26, 0.1 * strength, style === "epic" ? 1_550 : 2_800, 0, "impact");
      pad(time, Math.min(1.3, duration - time), chord, energy, 0.5);
      if (time > 0.5 && energy > 0.42) noiseNote(time - 0.48, 0.48, 0.055 * strength, 1_400, -0.12, "swell");
    }
  }
  }
  report(33);
  await yieldToBrowser();

  // Offline suspend points report frames actually rendered, not a time estimate.
  // Browsers without offline suspension still report scheduling and completion.
  const checkpoints: Promise<void>[] = [];
  let previousFrame = 0;
  if (typeof context.suspend === "function" && typeof context.resume === "function") {
    for (const fraction of [0.2, 0.4, 0.6, 0.8]) {
      const frame = Math.floor((frameCount * fraction) / 128) * 128;
      if (frame <= previousFrame || frame >= frameCount) continue;
      previousFrame = frame;
      try {
        const checkpoint = context.suspend(frame / SAMPLE_RATE).then(
          async () => {
            report(33 + (frame / frameCount) * 53);
            await context.resume();
          },
          () => undefined,
        );
        checkpoints.push(checkpoint);
      } catch {
        // Suspension is optional; startRendering itself is the required capability.
        break;
      }
    }
  }

  // Observe rendering and checkpoints together: a failed render or failed resume
  // rejects promptly instead of waiting forever for an unreached checkpoint.
  const [output] = await Promise.all([context.startRendering(), Promise.all(checkpoints)]);
  report(87);

  // Normalize conservatively before applying user intensity, so a quiet setting
  // stays quiet. A final sample envelope also fades the reverb tail to true zero.
  const channels = [output.getChannelData(0), output.getChannelData(1)];
  let peak = 0;
  for (let channel = 0; channel < channels.length; channel++) {
    const samples = channels[channel];
    for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  }
  report(90);
  const ceiling = gentleStyles ? 0.78 : 0.9;
  const normalization = peak > EPSILON ? Math.min(2, ceiling / peak) : 1;
  const volume = normalization * Math.pow(intensity, 0.85);
  let fadeIn = clamp(finite(options.fadeIn, 0.5), 0, duration);
  let fadeOut = clamp(finite(options.fadeOut, 2), 0, duration);
  fadeIn = Math.max(Math.min(0.008, duration * 0.1), fadeIn);
  fadeOut = Math.max(Math.min(0.06, duration * 0.2), fadeOut);
  if (fadeIn + fadeOut > duration) {
    const ratio = duration / (fadeIn + fadeOut);
    fadeIn *= ratio;
    fadeOut *= ratio;
  }
  const lastFrame = Math.max(1, output.length - 1);
  const fadeInFrames = Math.max(1, fadeIn * SAMPLE_RATE);
  const fadeOutFrames = Math.max(1, fadeOut * SAMPLE_RATE);
  const chunkSize = 262_144;
  for (let offset = 0; offset < output.length; offset += chunkSize) {
    const end = Math.min(output.length, offset + chunkSize);
    for (let i = offset; i < end; i++) {
      const fadeUp = Math.sin(clamp(i / fadeInFrames, 0, 1) * Math.PI * 0.5);
      const fadeDown = Math.sin(clamp((lastFrame - i) / fadeOutFrames, 0, 1) * Math.PI * 0.5);
      // The measured reference only controls a smooth music envelope; its noise
      // samples never become a layer of the final instrumental score.
      const motionGain = motionGuide ? 0.35 + 0.65 * motionMusicEnergyAt(motionGuide, i / SAMPLE_RATE) : 1;
      const gain = volume * fadeUp * fadeDown * motionGain;
      for (const samples of channels) samples[i] = finite(samples[i] * gain, 0);
    }
    report(90 + (end / output.length) * 10);
    if (offset % (chunkSize * 4) === 0) await yieldToBrowser();
  }
  report(100);
  return output;
}

/** Encode actual interleaved 16-bit PCM samples in a standard RIFF/WAVE file. */
export function audioBufferToWav(buffer: AudioBuffer): Blob {
  const channelCount = buffer.numberOfChannels;
  const blockAlign = channelCount * 2;
  const dataSize = buffer.length * blockAlign;
  if (dataSize + 36 > 0xffff_ffff) throw new Error("音频过大，无法导出为标准 WAV 文件。");
  const bytes = new ArrayBuffer(44 + dataSize);
  const view = new DataView(bytes);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, dataSize, true);
  const channels = Array.from({ length: channelCount }, (_, channel) => buffer.getChannelData(channel));
  let offset = 44;
  for (let frame = 0; frame < buffer.length; frame++) {
    for (const samples of channels) {
      const sample = clamp(finite(samples[frame], 0), -1, 1);
      view.setInt16(offset, Math.round(sample * (sample < 0 ? 32_768 : 32_767)), true);
      offset += 2;
    }
  }
  return new Blob([bytes], { type: "audio/wav" });
}

/** Absolute peak per bucket, across all channels; values are suitable for a 0–1 waveform. */
export function waveformPeaks(buffer: AudioBuffer, count = 240): number[] {
  const size = Math.min(buffer.length, clamp(Math.round(finite(count, 240)), 1, 10_000));
  if (size === 0) return [];
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
  const peaks = new Array<number>(size).fill(0);
  for (let bucket = 0; bucket < size; bucket++) {
    const start = Math.floor((bucket / size) * buffer.length);
    const end = Math.max(start + 1, Math.floor(((bucket + 1) / size) * buffer.length));
    let peak = 0;
    for (const samples of channels) {
      for (let frame = start; frame < end; frame++) peak = Math.max(peak, Math.abs(finite(samples[frame], 0)));
    }
    peaks[bucket] = clamp(peak, 0, 1);
  }
  return peaks;
}
