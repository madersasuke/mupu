// Agent entry point: re-export the production algorithms, without the workbench.
export { validateProject, hasNarrativeAnalysis } from '../web/lib/projects.ts';
export { makeStructureGenerationRequest } from '../web/lib/structure-generation.ts';
export { buildMusicPrompts } from '../web/lib/music-prompts.ts';
export { serializeMusicPlan, supportsPreviewAudio } from '../web/lib/company-music.ts';
export { scoreInputSnapshot, scoreSnapshotSha256 } from '../web/lib/score-input.ts';
export { sunoPromptContext } from '../web/lib/suno-style-prompt.ts';
export { prepareYueCoverDraft } from '../web/lib/yue-cover-draft.ts';
export { audioBufferToWav } from '../web/lib/score-engine.ts';
export { floatWav } from '../web/lib/audio-pcm.ts';
export { motionLuminance, measureMotionFrame, detectMotionHits } from '../web/lib/motion-features.ts';
export { renderSoundSource } from '../web/lib/sound-source.ts';
export { extractMotionMusicGuide } from '../web/lib/motion-music-guide.ts';
export { fitStructureMusic } from '../web/lib/structure-fit.ts';
export { compareMusicCandidates } from '../web/lib/climax-infill.ts';
export { autoEditLibraryMusic, editLibraryMusic, libraryReference } from '../web/lib/library-edit.ts';
export { replaceMusicRegion } from '../web/lib/music-region.ts';
export { fitRegionRendition } from '../web/lib/music-fit.ts';
export { planAudioPictureMap } from '../web/lib/audio-picture-map.ts';
export { extractRevisionFrameFeature, matchVideoRevision } from '../web/lib/video-revision-map.ts';
export { reconformAudio, finalizeReconform } from '../web/lib/audio-reconform.ts';
export { makeVideoRevisionRequest } from '../web/lib/video-revision.ts';
export { measureSoundAsset, placeSoundCue, renderSoundMix, combineSoundAndMusic } from '../web/lib/sound-effects.ts';
export {
  SUNO_INFILL_MIN_SECONDS,
  SUNO_INFILL_MAX_SECONDS,
  SUNO_INSTRUMENTAL_BREAK_PRESETS,
  chooseSunoInstrumentalBreakPreset,
  normalizeSunoInfillWindow,
  buildSunoInfillPlan,
  analyzeClimaxAlignment,
  reconformPreClimaxShift,
  fitSunoRegionInfill,
  conformSectionsToPicture,
} from '../web/lib/climax-infill.ts';
