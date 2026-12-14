import { Check, Music2, Trash2 } from 'lucide-react';
import type { AudioRevisionMeta } from '@/lib/audio-revisions';
import { MUSIC_PROVIDER_LABELS } from '@/lib/company-music';
import { revisionMethodLabel } from '@/lib/music-history';
import './bgm-versions.css';

export default function BgmVersions({ versions, activeId, disabled, onChoose, onDelete }: {
  versions: AudioRevisionMeta[]; activeId: string; disabled: boolean; onChoose: (id: string) => void; onDelete: (id: string) => void;
}) {
  if (!versions.length) return null;
  return <section className="bgm-versions" aria-label="已保存的 BGM 版本">
    <div className="bgm-versions-heading"><strong>BGM 版本 <span>{versions.length}</span></strong><small>可换模型生成新版本，原版本保留</small></div>
    <div className="bgm-version-list">
      {[...versions].reverse().map(version => {
        const selected = version.id === activeId;
        const provider = version.generationSource?.provider;
        return <article key={version.id} className={'bgm-version'+(selected?' selected':'')}>
          <button type="button" className="bgm-version-choose" aria-pressed={selected} disabled={disabled} onClick={() => onChoose(version.id)}>
          <Music2 size={17}/><span><strong>{version.title} · {provider ? MUSIC_PROVIDER_LABELS[provider] : version.kind}</strong>
            <span className="generation-method">{revisionMethodLabel(version)}</span>
            {version.seamReview&&<span className="generation-method">{version.seamReview.pendingRanges.some(issue=>issue.status==='needs-repair')?'剪辑草稿 · 接点待修':'接点待试听'} · {version.seamReview.pendingRanges.length} 处待核对</span>}
            <small>{new Date(version.created).toLocaleString('zh-CN', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' })}</small></span>
          <b>{selected ? <><Check size={14}/>当前采用</> : '采用这版'}</b>
          </button>
          <button type="button" className="music-delete" disabled={disabled} aria-label={`删除 ${version.title}`} onClick={() => onDelete(version.id)}><Trash2 size={14}/>删除</button>
        </article>;
      })}
    </div>
  </section>;
}
