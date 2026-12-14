import type { ProjectData } from './projects';

// Fixed field order makes a saved draft comparable with the current score after reload.
// Include every project input that affects the rendered score or its Suno direction.
export function scoreInputSnapshot(project: ProjectData): string {
  return JSON.stringify({
    promptFormatVersion: 'official-v2',
    videoSha256: project.videoSha256 ?? null,
    duration: project.duration,
    style: project.style,
    styleNote: project.styleNote ?? null,
    musicDirection: project.musicDirection ?? null,
    musicProfile: project.musicProfile ?? null,
    motionGuide: project.motionGuide ?? null,
    bpm: project.bpm,
    intensity: project.intensity,
    fadeIn: project.fadeIn,
    fadeOut: project.fadeOut,
    brief: project.brief,
    sourceSummary: project.sourceSummary ?? null,
    musicReference: project.musicReference ?? null,
    cues: project.cues.map(cue => ({
      id: cue.id, start: cue.start, end: cue.end, label: cue.label,
      emotion: cue.emotion, energy: cue.energy, description: cue.description,
      ...(project.scoringMode === 'narrative' ? { narrative: cue.narrative ?? null } : {}),
    })),
    hitPoints: [...project.hitPoints],
    ...(project.scoringMode === 'narrative' ? { scoringMode: 'narrative' } : {}),
    ...(project.generationRoute === 'structure-original' ? { generationRoute: 'structure-original' } : {}),
  });
}

export async function scoreSnapshotSha256(snapshot: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('当前页面无法计算配乐参数指纹，已停止上传。');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function scoreStillMatches(expectedSha256: string | undefined, readProject: () => ProjectData): Promise<boolean> {
  if (!expectedSha256) return false;
  const snapshot = scoreInputSnapshot(readProject());
  const actualSha256 = await scoreSnapshotSha256(snapshot);
  return actualSha256 === expectedSha256 && snapshot === scoreInputSnapshot(readProject());
}
