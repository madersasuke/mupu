/** PCM energy check only. It cannot identify a harmonic cadence or prove musical completion. */
export type TailPcm = Pick<AudioBuffer, 'sampleRate' | 'length' | 'numberOfChannels' | 'getChannelData'>;
export type MusicTailCheck = {
  accepted: boolean;
  reason: 'decayed' | 'invalid-pcm' | 'insufficient-audio' | 'silent-context' | 'tail-not-decayed' | 'end-not-quiet';
  precedingRms?: number;
  tailRms?: number;
  finalRms?: number;
  finalPeak?: number;
  tailRatio?: number;
  musicalEndingVerified: false;
};

// Compare the last 0.3 s with the preceding 3 s, per channel, without downmixing.
// Require at least 12 dB of decay and a final 0.1 s below -50 dBFS RMS.
export function checkMusicTail(buffer: TailPcm): MusicTailCheck {
  const fail = (reason: MusicTailCheck['reason']): MusicTailCheck => ({ accepted: false, reason, musicalEndingVerified: false });
  const rate = buffer?.sampleRate, length = buffer?.length, channels = buffer?.numberOfChannels;
  if (!Number.isSafeInteger(rate) || rate < 8000 || rate > 192000 || !Number.isSafeInteger(length) || length <= 0
    || !Number.isSafeInteger(channels) || channels < 1 || channels > 8 || typeof buffer.getChannelData !== 'function') return fail('invalid-pcm');
  const tailStart = length - Math.round(rate * .3), precedingStart = tailStart - Math.round(rate * 3);
  const finalStart = length - Math.round(rate * .1);
  if (precedingStart < 0) return fail('insufficient-audio');
  let precedingRms = 0, tailRms = 0, finalRms = 0, finalPeak = 0, tailRatio = 0;
  try {
    for (let channel = 0; channel < channels; channel++) {
      const samples = buffer.getChannelData(channel);
      if (samples.length !== length) return fail('invalid-pcm');
      let precedingEnergy = 0, tailEnergy = 0, finalEnergy = 0;
      for (let frame = precedingStart; frame < length; frame++) {
        const sample = samples[frame];
        if (!Number.isFinite(sample)) return fail('invalid-pcm');
        if (frame < tailStart) precedingEnergy += sample * sample;
        else tailEnergy += sample * sample;
        if (frame >= finalStart) { finalEnergy += sample * sample; finalPeak = Math.max(finalPeak, Math.abs(sample)); }
      }
      const preceding = Math.sqrt(precedingEnergy / (tailStart - precedingStart));
      const tail = Math.sqrt(tailEnergy / (length - tailStart));
      precedingRms = Math.max(precedingRms, preceding);
      tailRms = Math.max(tailRms, tail);
      finalRms = Math.max(finalRms, Math.sqrt(finalEnergy / (length - finalStart)));
      tailRatio = Math.max(tailRatio, preceding > 1e-8 ? tail / preceding : tail > 1e-8 ? Infinity : 0);
    }
  } catch { return fail('invalid-pcm'); }
  const reason = precedingRms <= 1e-5 ? 'silent-context' : tailRatio > .25 ? 'tail-not-decayed'
    : finalRms > .0031622776601683794 || finalPeak > .02 ? 'end-not-quiet' : 'decayed';
  return { accepted: reason === 'decayed', reason, precedingRms, tailRms, finalRms, finalPeak, tailRatio, musicalEndingVerified: false };
}
