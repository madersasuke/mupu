import { useMemo, useState } from 'react';
import { Check, Search, Music2 } from 'lucide-react';
import { MUSIC_DIRECTIONS, MUSIC_DIRECTION_GROUPS, filterMusicDirections, getMusicDirection, recommendDirection, type MusicDirection, type MusicDirectionGroup } from '@/lib/music-styles';
import type { MusicStyle } from '@/lib/projects';
import '../music-directions.css';

type Props = { directionId?: string; baseStyle: MusicStyle; disabled?: boolean; onChange: (direction: MusicDirection) => void };

export default function MusicDirectionPicker({ directionId, baseStyle, disabled, onChange }: Props) {
  const [query,setQuery]=useState('');
  const [group,setGroup]=useState<MusicDirectionGroup|'all'>('all');
  const selected=getMusicDirection(directionId);
  const current=selected?.baseStyle===baseStyle?selected:recommendDirection(baseStyle);
  const items=useMemo(()=>filterMusicDirections({group,query}),[group,query]);
  return <section className="direction-picker" aria-label="音乐风格方向">
    <div className="field-heading"><span>音乐风格 · {MUSIC_DIRECTIONS.length} 个方向</span><small>当前：{current.label}</small></div>
    <label className="direction-search"><Search size={14}/><input aria-label="搜索配乐方向" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索爵士、武侠、Lo-fi…"/></label>
    <div className="direction-groups" aria-label="配乐方向分类"><button aria-pressed={group==='all'} onClick={()=>setGroup('all')}>全部</button>{MUSIC_DIRECTION_GROUPS.map(item=><button key={item.id} aria-pressed={group===item.id} onClick={()=>setGroup(item.id)}>{item.label}</button>)}</div>
    <div className="style-grid direction-options" aria-label="可选配乐方向">{items.map(item=><button key={item.id} className={'style-card '+(item.id===current.id?'active':'')} aria-pressed={item.id===current.id} disabled={disabled} onClick={()=>onChange(item)}><Music2 size={17}/><strong>{item.label}</strong><small>{item.subtitle}</small>{item.id===current.id&&<Check className="style-check" size={12}/>}</button>)}</div>
    {!items.length&&<p className="direction-empty">没有匹配方向，可在下方补充风格描述或上传参考音乐。</p>}
  </section>;
}
