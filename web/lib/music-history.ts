import type { AudioRevisionMeta } from './audio-revisions.ts';
import type { MusicGenerationRoute } from './projects.ts';

export const GENERATION_ROUTE_LABELS: Record<MusicGenerationRoute, string> = {
  'structure-original': '基于画面结构生成',
  'guided-draft': '根据音乐预演生成',
};

/** Read the completed job's mode, never the user's current route selection. */
export function generationRouteFromMode(mode?: string): MusicGenerationRoute | undefined {
  if (mode === 'text') return 'structure-original';
  if (['score', 'reference', 'arrange-draft', 'prompt-only'].includes(mode || '')) return 'guided-draft';
}

export function revisionGenerationRoute(revision: AudioRevisionMeta): MusicGenerationRoute | undefined {
  if (revision.generationRoute) return revision.generationRoute;
  if (!revision.generationSource && !revision.scoreSource) return undefined;
  try {
    const snapshot = JSON.parse(revision.fingerprint);
    if (snapshot.generationRoute === 'structure-original' || snapshot.generationRoute === 'guided-draft') return snapshot.generationRoute;
    // Before the direct route existed, a generated song's frozen score omitted
    // generationRoute. Imported/unknown audio must not acquire that assumption.
    if ((revision.generationSource || revision.scoreSource) && Number.isFinite(snapshot.duration)) return 'guided-draft';
  } catch { /* Unrecorded legacy audio keeps an honest unknown label. */ }
}

export function revisionMethodLabel(revision: AudioRevisionMeta): string {
  if (/已有 BGM/.test(revision.kind)) return '已有 BGM 适配';
  if (/沿用原曲/.test(revision.kind)) return '原曲适配新版';
  const route = revisionGenerationRoute(revision);
  if (route) return GENERATION_ROUTE_LABELS[route];
  if (revision.librarySource) return '曲库配乐';
  if (/导入|上传|已有 BGM/.test(revision.kind + revision.title)) return '导入音轨';
  return '生成方式未记录';
}

export function isModelGeneratedMusic(revision?: AudioRevisionMeta): boolean {
  return Boolean(revision && !revision.librarySource && !/已有 BGM|沿用原曲/.test(revision.kind)
    && (revision.generationSource || revision.scoreSource));
}

/** A removed original can still be needed by an intact edited descendant. */
export function selectVisibleRevision(revisions: readonly AudioRevisionMeta[], preferredId?: string): AudioRevisionMeta | undefined {
  const visible = revisions.filter(item => !item.deletedAt);
  return visible.find(item => item.id === preferredId) || visible.filter(item => !item.generationSource?.unprocessed).at(-1);
}
