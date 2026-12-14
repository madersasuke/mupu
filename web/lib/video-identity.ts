/** Preserve a project's cues only when the relinked media is the same file. */
export function matchesProjectVideo(
  saved: { duration: number; videoSha256?: string },
  incoming: { duration: number; sha256: string },
): boolean {
  return typeof saved.videoSha256 === 'string'
    && /^[a-f0-9]{64}$/.test(saved.videoSha256)
    && saved.videoSha256 === incoming.sha256
    && Number.isFinite(saved.duration)
    && Number.isFinite(incoming.duration)
    && Math.abs(saved.duration - incoming.duration) < 0.1;
}
