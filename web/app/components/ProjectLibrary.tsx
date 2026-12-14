import { useState } from 'react';
import { ArrowRight, Check, Clapperboard, Pencil, Search, Trash2, Upload, X } from 'lucide-react';
import type { ProjectData } from '@/lib/projects';
import { getMusicDirection } from '@/lib/music-styles';

type Props = {
  projects: ProjectData[]; busy: boolean; currentId: string;
  blockedReason: (id: string) => string;
  onOpen: (project: ProjectData) => void;
  onDelete: (id: string) => Promise<void>;
  onRename: (id: string, name: string) => void;
  onDemo: () => void; onImport: () => void; demoAvailable?: boolean;
};
export default function ProjectLibrary({ projects, busy, currentId, blockedReason, onOpen, onDelete, onRename, onDemo, onImport, demoAvailable = false }: Props) {
  const [query, setQuery] = useState(''), [deleting, setDeleting] = useState(''), [renaming, setRenaming] = useState('');
  const [name, setName] = useState(''), [error, setError] = useState(''), [pending, setPending] = useState(false);
  const disabled = busy || pending;
  const filtered = projects.filter(p => p.name.toLowerCase().includes(query.trim().toLowerCase()));
  async function remove(id: string) { setPending(true); setError(''); try { await onDelete(id); setDeleting(''); } catch (e) { setError(e instanceof Error ? e.message : '删除失败，请重试。'); } finally { setPending(false); } }
  function rename(id: string) { if (!name.trim()) { setError('项目名称不能为空。'); return; } try { onRename(id, name.trim()); setRenaming(''); setError(''); } catch (e) { setError(e instanceof Error ? e.message : '重命名失败。'); } }
  return <div className="project-library">
    <div className="projects-toolbar"><p>{projects.length} 个项目 · 保存在这台电脑</p><button className="button small secondary" disabled={disabled} onClick={onImport}><Upload size={13}/>导入工程 JSON</button></div>
    <label className="project-search"><Search size={16}/><input aria-label="搜索项目" placeholder="搜索项目名称" value={query} onChange={e => setQuery(e.target.value)}/>{query && <button aria-label="清空搜索" onClick={() => setQuery('')}><X size={14}/></button>}</label>
    {error && <p className="library-error" role="alert">{error}</p>}
    <div className="project-list">{filtered.map(p => <div className="project-library-row" key={p.id}>
      {renaming === p.id ? <form className="project-rename" onSubmit={e => { e.preventDefault(); rename(p.id); }}><input autoFocus aria-label="新的项目名称" maxLength={100} value={name} onChange={e => setName(e.target.value)}/><button className="button small primary" disabled={disabled || !name.trim()} type="submit"><Check size={14}/>保存名称</button><button className="button small secondary" type="button" onClick={() => setRenaming('')}>取消</button></form>
        : <div className="project-row-main"><button className="saved-project" disabled={disabled} onClick={() => onOpen(p)}><div className="project-thumbnail"><Clapperboard size={24}/></div><div><strong>{p.name}</strong><small>{p.duration.toFixed(1)}s · {getMusicDirection(p.musicDirection)?.label || '纯音乐'} · {p.updatedAt ? new Date(p.updatedAt).toLocaleString('zh-CN', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }) : '刚刚'}</small></div>{p.id === currentId && <span className="tiny-badge">当前</span>}{p.audioKind && <span className="tiny-badge">有配乐</span>}<ArrowRight size={15}/></button><div className="project-row-actions"><button aria-label={`重命名 ${p.name}`} title="重命名" disabled={disabled || !!blockedReason(p.id)} onClick={() => { setRenaming(p.id); setName(p.name); setDeleting(''); setError(''); }}><Pencil size={15}/></button><button aria-label={`删除 ${p.name}`} title={blockedReason(p.id) || '删除项目'} disabled={disabled || !!blockedReason(p.id)} onClick={() => { setDeleting(p.id); setError(''); }}><Trash2 size={15}/></button></div></div>}
      {deleting === p.id && <div className="project-delete-confirm" role="alertdialog" aria-label={`删除项目 ${p.name}`}><strong>删除「{p.name}」？</strong><p>删除本机保存的工程、视频副本及音轨版本。磁盘上的原文件和已下载文件不受影响。此操作无法撤销。</p><div><button className="button secondary" disabled={pending} onClick={() => setDeleting('')}>保留项目</button><button className="button danger" disabled={disabled} onClick={() => void remove(p.id)}><Trash2 size={14}/>{pending ? '正在删除…' : '确认删除'}</button></div></div>}
    </div>)}</div>
    {!filtered.length && <p className="project-empty">{query ? '没有找到匹配的项目，试试其他关键词。' : '还没有保存的项目，上传视频后会自动保存。'}</p>}
    {demoAvailable && <details className="library-demo"><summary>体验演示项目</summary><button className="saved-project sample" disabled={disabled} onClick={onDemo}><div className="project-thumbnail"><img src="/demo-poster.jpg" alt="原创演示样片"/></div><div><strong>星野之间</strong><small>内置示例 · 24 秒 · 点击后载入</small></div><ArrowRight size={15}/></button></details>}
  </div>;
}
