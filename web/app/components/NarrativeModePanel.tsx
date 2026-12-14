import { ArrowRight, Check, Clapperboard, Film, Layers3, LoaderCircle, Music2, RefreshCw, Search, Sparkles } from 'lucide-react';
import type { ProjectData } from '@/lib/projects';
import { narrativeTreatment, narrativeArrangementTreatment } from '@/lib/narrative-arrangement';

type Mode = 'standard' | 'narrative';
type Props = {
  project: ProjectData; hasVideo: boolean; ready: boolean; busy: boolean; locked: boolean;
  reason: string; needsLogin: boolean; signingIn: boolean;
  onMode: (mode: Mode) => void; onContinue: () => void;
  path: 'score' | 'library'; onPath: (path: 'score' | 'library') => void;
};

export default function NarrativeModePanel({ project, hasVideo, ready, busy, locked, reason, needsLogin, signingIn, onMode, onContinue, path, onPath }: Props) {
  const mode = project.scoringMode || 'standard';
  return <section className="scoring-modes" aria-label="配乐模式">
    <div className="scoring-mode-cards" role="group" aria-label="选择配乐模式">
      <button className={'scoring-mode-card ' + (mode === 'standard' ? 'selected' : '')} aria-pressed={mode === 'standard'}
        disabled={locked || busy} onClick={() => onMode('standard')}>
        <Clapperboard size={20}/><span><strong>标准配乐</strong><small>根据画面风格与运动节奏，自动编排整首音乐</small></span>{mode === 'standard' && <Check size={17}/>}
      </button>
      <button className={'scoring-mode-card ' + (mode === 'narrative' ? 'selected' : '')} aria-pressed={mode === 'narrative'}
        disabled={locked || busy} onClick={() => onMode('narrative')}>
        <Layers3 size={20}/><span><strong>复杂叙事</strong><small>识别实际情绪转折，让同一主题随故事发展</small></span>{mode === 'narrative' && <Check size={17}/>}
      </button>
    </div>
    <div className="scoring-path-cards" role="group" aria-label={`${mode==='narrative'?'复杂叙事':'标准配乐'}的制作方式`}>
      <button type="button" className={'scoring-path-card'+(path==='score'?' selected':'')} aria-pressed={path==='score'} disabled={busy||locked} onClick={()=>onPath('score')}><Sparkles size={18}/><span><strong>模型生成</strong><small>按画面结构、情绪与风格，生成原创纯音乐</small></span>{path==='score'&&<Check size={16}/>}</button>
      <button type="button" className={'scoring-path-card'+(path==='library'?' selected':'')} aria-pressed={path==='library'} disabled={busy||locked} onClick={()=>onPath('library')}><Search size={18}/><span><strong>网上找 BGM 并剪辑</strong><small>{mode==='narrative'?'按情绪转折找曲，调整段落与衔接':'按画面风格找曲，自动匹配片长与起伏'}</small></span>{path==='library'&&<Check size={16}/>}</button>
    </div>
    {project.videoRevision ? <p className="scoring-mode-note">当前为沿用原曲的适配项目，配乐模式已固定；如需调整，请在原项目中设置。</p>
      : mode === 'narrative' && <div className={'narrative-mode-status ' + (ready ? 'ready' : '')} role="status">
        <div><strong>{ready ? '情绪转折已识别' : hasVideo ? '完成情绪解析后即可配乐' : '上传视频后自动分析情绪转折'}</strong>
          <p>{ready ? '画面节奏与故事情绪共同控制音乐。全片保持一个主题、统一的乐器家族和连贯的纯音乐。'
            : hasVideo ? reason || '需要 Codex 理解当前视频的情绪转折；画面与声音源码会保留。'
              : '按真实画面决定段落数量与转折位置。完成后可直接生成，也可以调整曲风。'}</p></div>
        {hasVideo && <button className={'button small ' + (ready ? 'ghost' : 'secondary')} disabled={busy || locked || signingIn} onClick={onContinue}>
          {signingIn ? <LoaderCircle className="spin" size={14}/> : ready ? <RefreshCw size={14}/> : <ArrowRight size={14}/>}
          {signingIn ? '登录后自动继续' : ready ? '重新分析情绪' : needsLogin ? '登录 Codex 并继续' : '分析情绪转折'}
        </button>}
      </div>}
  </section>;
}

const stamp = (value: number) => `${Math.floor(value / 60).toString().padStart(2, '0')}:${(value % 60).toFixed(1).padStart(4, '0')}`;

export function NarrativeTimeline({ project, time, onSeek }: { project: ProjectData; time: number; onSeek: (time: number, index: number) => void }) {
  return <section className="panel narrative-timeline" id="scene-score-map" aria-label="复杂叙事情绪与音乐变化">
    <div className="panel-heading"><h2><Layers3 size={16}/>画面情绪 → 音乐变化</h2><span className="result-provider">{project.cues.length} 个叙事段落</span></div>
    <div className="scene-map-intro"><p>点击时间段，与画面同步查看。转折来自可见关键帧，未包含对白听辨。</p><span>同一主题 · 统一配器 · 全程纯音乐</span></div>
    <div className="scene-map-table"><table><thead><tr><th>时间段</th><th><Film size={12}/>画面情绪</th><th><Music2 size={12}/>编配安排</th></tr></thead>
      <tbody>{project.cues.map((cue, index) => <tr key={cue.id} className={time >= cue.start && time < cue.end ? 'current-scene' : ''}>
        <td><button className="scene-seek" onClick={() => onSeek(cue.start, index)}><small>{cue.label}</small><b>{stamp(cue.start)}<span>— {stamp(cue.end)}</span></b></button></td>
        <td><strong>{cue.emotion}</strong><p>{cue.narrative?.transition === 'sudden' ? '明确转折，保持音乐连贯' : '情绪逐渐发展'}</p></td>
        <td><strong>{cue.narrative?.arrangement ? narrativeArrangementTreatment(cue.narrative.arrangement) : cue.narrative ? narrativeTreatment(cue.narrative.mood) : '保持主题，随画面发展编配'}</strong><p>用于声音参考和生成提示词；成片效果请同步试听确认。</p></td>
      </tr>)}</tbody></table></div>
    {project.narrativeAnalysis?.uncertainty.length ? <details className="scene-summary"><summary>画面解读的待确认之处</summary><p>{project.narrativeAnalysis.uncertainty.join('；')}</p></details> : null}
  </section>;
}
