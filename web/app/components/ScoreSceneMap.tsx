import { Activity, ArrowUpRight, Film, Music2 } from 'lucide-react';
import type { ProjectData } from '@/lib/projects';

const stamp = (n: number) => `${Math.floor(n / 60).toString().padStart(2, '0')}:${(n % 60).toFixed(1).padStart(4, '0')}`;
export default function ScoreSceneMap({ project, time, onSeek }: { project: ProjectData; time: number; onSeek: (time: number, index: number) => void }) {
  const semantic = project.analysisKind === 'codex' || project.analysisKind === 'ai';
  return <section className="panel scene-score-map" id="scene-score-map" aria-label="画面与音乐段落解析">
    <div className="panel-heading"><h2><Film size={16}/>画面 → 音乐段落</h2><span className="result-provider">{project.cues.length} 段 · {semantic ? '关键帧与节奏分析' : '节奏分析建议'}</span></div>
    <div className="scene-map-intro"><p>点击时间段定位画面，查看情绪如何转成音乐的起伏。</p><span>一首连续的旋律 · 段落间不切歌</span></div>
    <div className="scene-energy-strip" aria-label="配乐强度时间线">{project.cues.map((cue, i) => <button key={cue.id} className={time >= cue.start && time < cue.end ? 'active' : ''} style={{ flex: cue.end - cue.start }} onClick={() => onSeek(cue.start, i)} title={`${stamp(cue.start)} — ${stamp(cue.end)} · ${cue.emotion}`} aria-label={`定位段落 ${i + 1}：${cue.label}`}><i style={{ height: `${Math.max(8, cue.energy)}%` }}/><span>{String(i + 1).padStart(2, '0')}</span></button>)}</div>
    <div className="scene-map-table"><table><thead><tr><th>时间段</th><th><Film size={12}/>画面与情绪</th><th><Music2 size={12}/>音乐段落与编排建议</th></tr></thead><tbody>{project.cues.map((cue, i) => {
      const marker = '画面情绪建议：', split = cue.description.indexOf(marker);
      const scene = split >= 0 ? cue.description.slice(split + marker.length).replace(/延续同一个旋律动机，只调整编配、和声与力度。?/, '').replace(/。{2,}/g, '。').trim() : '';
      const music = split >= 0 ? cue.description.slice(0, split).trim() : cue.description;
      return <tr key={cue.id} className={time >= cue.start && time < cue.end ? 'current-scene' : ''}><td><button className="scene-seek" onClick={() => onSeek(cue.start, i)} aria-label={`跳到 ${stamp(cue.start)} ${cue.label}`}><small>段落 {String(i + 1).padStart(2, '0')}</small><b>{stamp(cue.start)}<span>— {stamp(cue.end)}</span></b><ArrowUpRight size={13}/></button></td><td><strong>{cue.emotion}</strong>{scene && <p>{scene}</p>}{!semantic && <small className="scene-inference">依据运动节奏推测</small>}</td><td><div className="scene-music-heading"><strong>{cue.label}</strong><span><Activity size={12}/>{cue.energy}%</span></div><p>{music || '延续同一主题，按该段强度调整编配。'}</p></td></tr>;
    })}</tbody></table></div>
    {project.summary && <details className="scene-summary"><summary>完整画面解析与配乐思路</summary><p>{project.summary}</p><p className="scene-brief"><Music2 size={14}/>{project.brief}</p></details>}
  </section>;
}
