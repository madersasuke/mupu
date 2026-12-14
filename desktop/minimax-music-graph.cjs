'use strict';

const { createHash } = require('node:crypto');
const { musicalPerformance, harmonicIntent, cueAccentInstruction } = require('./scoring-performance.cjs');

const MODELS = Object.freeze({
  diffusion: 'minimax_music3_dit_fp16.safetensors',
  textEncoder: 'minimax_music3_text_encoder_pruned_int8_convrot.safetensors',
  vae: 'minimax_music3_dav.safetensors',
});
const hash = value => createHash('sha256').update(value).digest('hex');
const seconds = value => Number(value.toFixed(3));
const clean = value => typeof value === 'string' ? value.trim() : '';

const leadName = value => ({bowed:'the bowed-string ensemble', ensemble:'the instrumental ensemble', brass:'the brass section',
  plucked:'the plucked-string section', piano:'the piano'}[clean(value)] || clean(value));

function captionFor(input) {
  const plan = input.plan || {};
  const prompt = clean(input.prompt);
  const timelineIndex = prompt.search(/\bTimeline\s*:/i);
  const suppliedTimeline = timelineIndex >= 0 ? prompt.slice(timelineIndex) : '';
  const styleText = timelineIndex >= 0 ? prompt.slice(0, timelineIndex).trim() : prompt;
  const structured = /(?:^|\n)\s*(?:#{1,3}\s*)?Global Metadata\s*:?/i.test(styleText);
  const section = name => {
    const match = styleText.match(new RegExp(`(?:^|\\n)\\s*(?:#{1,3}\\s*)?${name}\\s*:?\\s*([\\s\\S]*?)(?=\\n\\s*(?:#{1,3}\\s*)?(?:Global Metadata|Vocal Details|Arrangement)\\s*:?|$)`, 'i'));
    return clean(match?.[1]);
  };
  const profile = plan.musicProfile || {};
  // MiniMax's official caption-rewriter contract has three named sections.
  // Compile from musical data, never reuse another provider's rendered caption.
  // Legacy prompt-only projects retain their supplied MiniMax arrangement.
  const canonical = Array.isArray(plan.cues) && plan.cues.length > 0;
  const style = clean(profile.stylePrompt) || (structured ? section('Global Metadata') : styleText) || clean(plan.style);
  if (!style) throw new Error('MiniMax Music 3 缺少当前画面的音乐风格。');
  const instruments = Array.isArray(profile.instruments) ? profile.instruments.map(clean).filter(Boolean).join(', ') : '';
  const exclusions = Array.isArray(profile.avoid) ? profile.avoid.map(clean).filter(Boolean).join(', ') : '';
  const bpm = Number.isFinite(plan.bpm) && plan.bpm > 0 ? `${plan.bpm} BPM. ` : '';
  const sectionTags = [];
  let timeline = canonical ? '' : suppliedTimeline;
  if (canonical) {
    const points = Array.isArray(plan.motionGuide?.points) ? plan.motionGuide.points : [];
    timeline = [...plan.cues].sort((a, b) => a.start - b.start).map((cue, index, cues) => {
      if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 0 || cue.end <= cue.start || cue.end > input.videoDuration + 0.05) {
        throw new Error('MiniMax Music 3 画面段落时间无效。');
      }
      const samples = points.filter(point => point.time >= cue.start && point.time < cue.end && Number.isFinite(point.energy));
      const cueEnergy = Math.min(1, Math.max(0, Number.isFinite(cue.energy) ? cue.energy / 100 : 0.5));
      const motion = samples.length ? samples.reduce((sum, point) => sum + Math.min(1, Math.max(0, point.energy)), 0) / samples.length : undefined;
      const previous = cues[index - 1], arrangement = cue.narrative?.arrangement || {};
      const final = index === cues.length - 1;
      const sectionName = index === 0 ? 'Intro' : final ? 'Outro'
        : previous && previous.energy - cue.energy >= 12 ? 'Bridge' : 'Instrumental';
      sectionTags.push(`[${sectionName}]`);
      // Narrative energy sets ensemble weight; motion alters articulation only.
      const gesture = cueEnergy >= .7 ? 'Build the ensemble climax: lead melody, independent counterline, moving bass and forceful rhythmic accompaniment.'
        : previous && previous.energy - cue.energy >= 12 ? 'Withdraw fast percussion and thin the accompaniment; retain the theme in longer phrases.'
        : previous && cue.energy - previous.energy >= 10 ? 'Add an answering instrument and rhythmic detail; build toward the main ensemble.'
        : 'Develop the lead theme over restrained sustained harmony and bass; leave breathing space between phrases.';
      let mood = clean(cue.narrative?.mood) || clean(cue.emotion);
      if (/[\u3400-\u9fff]/.test(mood)) mood = /愉悦|欢乐|轻快/.test(mood) ? 'playful' : /释然|平静|余韵|收束/.test(mood) ? 'reflective' : /战意|雄壮|热血|激昂/.test(mood) ? 'determined' : /悲|苍凉/.test(mood) ? 'solemn' : 'tense';
      const performance = musicalPerformance(cue.description);
      const parts = [mood, performance || gesture];
      if (!performance && motion > .65 && arrangement.groove !== 'suspended') parts.push('Interlock short rhythmic figures, fills and rests.');
      if (clean(arrangement.lead)) parts.push(`${leadName(arrangement.lead)} carries the lead.`);
      if (arrangement.groove === 'suspended') parts.push('Remove regular drum attacks; suspend the pulse.');
      else if (clean(arrangement.groove)) parts.push(`${clean(arrangement.groove)} groove.`);
      if (clean(arrangement.style)) parts.push(`${clean(arrangement.style)} instrumentation.`);
      if (clean(arrangement.articulation)) parts.push(clean(arrangement.articulation));
      if (!final && clean(cue.narrative?.transition)) parts.push(`${clean(cue.narrative.transition)} transition into the following phrase.`);
      parts.push(harmonicIntent(cue), cueAccentInstruction(plan, cue));
      if (final) parts.push('Resolve the theme, release percussion and let the final harmony resonate naturally.');
      return `[${sectionName}] approximately ${seconds(cue.start)}-${seconds(Math.min(cue.end, input.videoDuration))}s: ${parts.filter(Boolean).join(' ')}`;
    }).join('\n');
  }
  const arrangement = !canonical && structured ? section('Arrangement') : '';
  const moods = Array.isArray(profile.mood) ? profile.mood.map(clean).filter(Boolean).join(', ') : '';
  const lead = leadName(plan.cues?.find(cue => clean(cue.narrative?.arrangement?.lead))?.narrative?.arrangement?.lead)
    || clean(profile.instruments?.[0]);
  const ending = plan.endingRetry === true
    ? `Compact film cue, one pass through the listed sections. Prepare the final harmonic cadence before the Outro, resolve by ${seconds(Math.max(.04, input.videoDuration - 1.5))} seconds, and finish its brief natural resonance at ${seconds(input.videoDuration)} seconds. Do not repeat sections or append another theme after the Outro.`
    : 'One pass through the listed sections, ending in a complete final cadence and short natural resonance. Do not repeat the full song structure.';
  const caption = [
    `Global Metadata:\n${style}\n${bpm}${clean(plan.keyscale) ? `Key: ${clean(plan.keyscale)}. ` : ''}One continuous instrumental film score for an already edited picture, intended duration ${seconds(input.videoDuration)} seconds. ${moods ? `Emotional palette: ${moods}. ` : ''}Expressive dynamics, complementary registers and clear acoustic depth. ${clean(plan.styleNote) ? `Requested direction: ${clean(plan.styleNote)}` : ''}`,
    `Vocal Details:\nInstrumental only throughout. No singing, speech, humming, chanting, choir or vocal samples. ${lead ? `The melodic role is carried by ${lead}. Supporting instruments answer its phrases and carry the theme forward without a singer.` : 'The melodic lead is played by instruments appropriate to the specified musical style.'}`,
    `Arrangement:\n${[arrangement, instruments ? `Instrumentation: ${instruments}.` : '', timeline, ending, 'Keep one recognizable motif while instruments enter, withdraw and exchange the lead. Connect sections through harmonic movement, natural fills and overlapping instrumental resonance; avoid abrupt musical edits. Resolve the complete theme near the final picture frame.', exclusions ? `Exclude: ${exclusions}.` : ''].filter(Boolean).join('\n')}`,
  ].join('\n\n');
  if (sectionTags.length && sectionTags.at(-1) !== '[Outro]') sectionTags.push('[Outro]');
  return { caption, lyrics: sectionTags.length ? sectionTags.join('\n\n') : '[Intro]\n\n[Instrumental]\n\n[Outro]' };
}

/** Native text-to-music only. The installed DAV is a decoder and cannot encode a draft WAV. */
function buildMinimaxMusicGraph({ input } = {}) {
  const requestedDuration = input?.videoDuration;
  input = require('./music-duration.cjs').forNativeDuration(input, require('../shared/media-limits.json').minimaxNativeSeconds);
  if (!input || typeof input.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.id)
    || !Number.isFinite(input.videoDuration) || input.videoDuration <= 0 || input.videoDuration > 300
    || !Number.isSafeInteger(input.seed) || input.seed < 0 || typeof input.prompt !== 'string') {
    throw new Error('MiniMax Music 3 任务参数无效。');
  }
  const { caption, lyrics } = captionFor(input);
  // MiniMax's duration parameter is a generation ceiling, not a musical stop
  // instruction. The real 60.836 s project ended naturally at 64.84 s: the old
  // target+2 cap discarded that ending. Keep native EOS available and allow a
  // bounded 20% headroom. Only a verified complete song may subsequently use
  // whole-song, pitch-preserving duration fitting; a capped fragment may not.
  const minDurationSeconds = 0.04;
  const maxDurationSeconds = Math.floor(Math.min(300, input.videoDuration * 1.2) * 25) / 25;
  const node = (class_type, inputs) => ({ class_type, inputs });
  const workflow = {
    '1': node('UNETLoader', { unet_name: MODELS.diffusion, weight_dtype: 'default' }),
    '2': node('CLIPLoader', { clip_name: MODELS.textEncoder, type: 'minimax' }),
    '3': node('VAELoader', { vae_name: MODELS.vae }),
    '4': node('MupuMiniMaxMusic3PictureEncode', { clip: ['2', 0], caption, lyrics, seed: input.seed, min_duration: minDurationSeconds, max_duration: maxDurationSeconds, cfg_scale: 1.7, top_k: 50, job_id: input.id, limit_policy: 'candidate' }),
    '5': node('ConditioningZeroOut', { conditioning: ['4', 0] }),
    '6': node('EmptyMiniMaxMusic3LatentAudio', { seconds: ['4', 1], batch_size: 1 }),
    '7': node('KSampler', { model: ['1', 0], seed: input.seed, steps: 30, cfg: 1.7, sampler_name: 'euler', scheduler: 'simple', positive: ['4', 0], negative: ['5', 0], latent_image: ['6', 0], denoise: 1 }),
    '8': node('VAEDecodeAudio', { samples: ['7', 0], vae: ['3', 0] }),
    '9': node('SaveAudio', { audio: ['8', 0], filename_prefix: `audio/MiniMaxMusic3/mupu_${input.id}` }),
  };
  return {
    workflow, outputNodeId: '9', referenceKind: 'text-timeline',
    metadata: {
      provider: 'minimax-music3', referenceKind: 'text-timeline', audioReferenceConsumed: false,
      melodyPreserved: false, instrumentalRequested: true, models: { ...MODELS },
      targetDurationSeconds: input.videoDuration, minDurationSeconds, maxDurationSeconds, maxAudioFrames: Math.round(maxDurationSeconds * 25),
      requestedVideoDuration: requestedDuration, nativeDurationLimit: 300,
      timingControl: 'native-eos-with-bounded-headroom', completeSongFitRatioLimit: .2,
      frameRate: 25, pictureTimingGuaranteed: false,
      nativeEndStatusAvailable: true, musicalEndingVerified: false, expectedSampleRate: 44_100, channels: 2, outputFormat: 'flac',
      frameLimitPolicy: 'export-candidate-and-check-waveform-ending',
      caption, lyrics, captionSha256: hash(caption), lyricsSha256: hash(lyrics), seed: input.seed,
      sampler: { steps: 30, cfg: 1.7, sampler: 'euler', scheduler: 'simple', denoise: 1 },
      textEncoding: { cfgScale: 1.7, topK: 50 },
    },
  };
}

module.exports = { buildMinimaxMusicGraph };
