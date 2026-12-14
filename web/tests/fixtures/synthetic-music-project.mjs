/** Original synthetic project data for public tests. No video, user project,
 * customer prompt, task receipt, or measured audio was used to make it. */
export function makeSyntheticMusicProject({ duration = 24, style = 'epic', bpm = 100, ...overrides } = {}) {
  const profiles = {
    epic: { directionId: 'cinematic-epic', stylePrompt: 'Instrumental cinematic Guqin theme with Pipa, low bowed strings and restrained percussion.', instruments: ['Guqin', 'Pipa', 'Low bowed strings', 'Chinese war drums'], mood: ['solemn', 'determined'] },
    emotional: { directionId: 'cinematic-emotional', stylePrompt: 'Instrumental intimate piano theme with lyrical strings and a gentle resolution.', instruments: ['Piano', 'Lyrical strings'], mood: ['tender', 'reflective'] },
    electronic: { directionId: 'electronic-pulse', stylePrompt: 'Instrumental electronic pulse with contrasting synth layers and a short final cadence.', instruments: ['Analog synthesizer', 'Electronic percussion'], mood: ['focused', 'kinetic'] },
    guofeng: { directionId: 'chinese-historical', stylePrompt: 'Instrumental historical Guqin and Pipa theme with low strings.', instruments: ['Guqin', 'Pipa', 'Low strings'], mood: ['solemn', 'restrained'] },
    tension: { directionId: 'cinematic-suspense', stylePrompt: 'Instrumental suspended low-string theme with sparse piano accents.', instruments: ['Low strings', 'Piano'], mood: ['suspenseful', 'uncertain'] },
    ambient: { directionId: 'electronic-chill', stylePrompt: 'Instrumental ambient pads with a quiet repeating piano figure.', instruments: ['Soft synth pads', 'Piano'], mood: ['calm', 'spacious'] },
  };
  const profile = profiles[style];
  if (!profile || !Number.isFinite(duration) || duration <= 0) throw new Error('Synthetic fixture requires a supported style and positive duration.');
  const boundaries = [0, .2, .4, .55, .8, .9, 1].map(fraction => Number((duration * fraction).toFixed(6)));
  const energies = [28, 72, 20, 92, 48, 12];
  const emotions = ['restrained opening', 'focused motion', 'suspended pause', 'strong launch', 'release', 'resolved ending'];
  const cues = energies.map((energy, index) => ({
    start: boundaries[index], end: boundaries[index + 1], label: `Synthetic cue ${index + 1}`,
    emotion: emotions[index], energy,
    description: ['No drums; sustained notes.', 'Dotted pulse and interlocking short notes.', 'Percussion rests and suspended harmony.', 'Full ensemble launch with clear accents.', 'Longer notes and lighter percussion.', 'Complete cadence with a natural short tail.'][index],
  }));
  const intervalSeconds = Math.max(.25, duration / 3000);
  const motionLevels = [.4, .65, .22, .9, .5, .12];
  const points = Array.from({ length: Math.min(3000, Math.ceil(duration / intervalSeconds)) }, (_, index) => {
    const time = index * intervalSeconds;
    const cueIndex = Math.max(0, cues.findIndex(cue => time >= cue.start && time < cue.end));
    return { time, energy: Number(Math.max(0, Math.min(1, motionLevels[cueIndex] + Math.sin(index * .7) * .025)).toFixed(6)) };
  });
  return structuredClone({
    version: 1, id: `synthetic-music-${style}-${duration}`, name: 'Synthetic public test project',
    updatedAt: '2026-01-01T00:00:00.000Z', videoName: 'synthetic-shapes.mp4', videoSha256: '1'.repeat(64),
    duration, width: 1280, height: 720, style, bpm, intensity: 72, fadeIn: 0, fadeOut: 0,
    musicVolume: 75, originalVolume: 40, sourceKind: 'file', analysisKind: 'manual',
    brief: 'Original synthetic music plan for serialization and compiler tests.',
    summary: 'Synthetic scene labels and dynamics, without any real source media.',
    sourceSummary: 'Synthetic source summary used to exercise privacy boundaries.',
    generationRoute: 'structure-original', referenceMode: 'source', musicStyleSource: 'auto',
    musicDirection: profile.directionId,
    musicProfile: { ...profile, baseStyle: style, avoid: ['Vocals', 'Singing', 'Choir', 'Spoken words'] },
    cues, hitPoints: [boundaries[1], boundaries[3], boundaries[4], boundaries[5]],
    motionGuide: { version: 1, sourceSha256: '2'.repeat(64), videoDuration: duration, intervalSeconds, points },
    musicReference: { version: 1, id: 'synthetic-reference', name: 'synthetic-reference.wav', source: 'file',
      sha256: '3'.repeat(64), durationSeconds: duration, measuredSeconds: duration, tempoBpm: bpm,
      tempoConfidence: .75, brightness: 'balanced', rhythmicDensity: 'moderate', dynamicRangeDb: 10,
      suggestedStyle: style, prompt: 'Synthetic reference texture for tests only.' },
    ...overrides,
  });
}
