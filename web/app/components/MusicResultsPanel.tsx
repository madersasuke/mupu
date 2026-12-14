import { useEffect, useRef, useState } from 'react';
import { AudioLines, Check, Download, Film, Info, LoaderCircle, Pause, Play, RefreshCw, Trash2, Volume2 } from 'lucide-react';
import { decodeAudio } from '@/lib/export-media';
import { waveformPeaks } from '@/lib/score-engine';
import { yueAudioUrl } from '@/lib/yue-jobs';
import { MUSIC_PROVIDER_LABELS, type MusicProvider } from '@/lib/company-music';
import type { SunoJobView } from './SunoWorkflow';
import { canAdaptYueDuration, MUSIC_DURATION_TOLERANCE_SECONDS } from '@/lib/music-fit';
import { GENERATION_ROUTE_LABELS, generationRouteFromMode } from '@/lib/music-history';

const clock = (n: number) => `${Math.floor(n / 60).toString().padStart(2, '0')}:${(n % 60).toFixed(1).padStart(4, '0')}`;
type Playback = {
  auditionId: string;
  onBeforePlay: () => void;
  onAudition: (audio: HTMLAudioElement, id: string) => void;
  onRelease: (audio: HTMLAudioElement) => void;
  onToggle: () => void;
  onSeek: (time: number) => void;
};

function CandidatePlayer({ url, id, index, provider, videoDuration, rejected, playback, busy, selected, methodLabel, onAdopt, onDelete }: {
  url: string; id: string; index: 0 | 1; provider: string; videoDuration: number; rejected: boolean; playback: Playback;
  busy: boolean; selected: boolean; methodLabel: string; onAdopt: (index: 0 | 1) => Promise<void>; onDelete: (index: 0 | 1) => void;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const callbacks = useRef(playback); callbacks.current = playback;
  const [track, setTrack] = useState<{ url: string; duration: number; peaks: number[] }>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [volume, setVolume] = useState(.75);
  const sync = playback.auditionId === id;

  useEffect(() => {
    const controller = new AbortController(); let objectUrl = '';
    const audio = audioRef.current;
    setTrack(undefined); setError(''); setPosition(0);
    void (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error('音轨暂时无法读取，可重新加载或下载原文件。');
        const blob = await response.blob(), buffer = await decodeAudio(blob);
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setTrack({ url: objectUrl, duration: buffer.duration, peaks: waveformPeaks(buffer, 280) });
      } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '音轨读取失败。'); }
    })();
    return () => { controller.abort(); if (audio) { callbacks.current.onRelease(audio); audio.pause(); } if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [url, retry]);
  useEffect(() => { if (audioRef.current) audioRef.current.volume = volume; }, [volume, track]);
  const duration = track?.duration || 0, span = Math.max(duration, videoDuration, 1);
  const target = videoDuration / span * 100, difference = duration - videoDuration;
  const canAdapt = provider === 'YuE2' && canAdaptYueDuration(duration, videoDuration);
  async function toggle() {
    const audio = audioRef.current; if (!audio || !track) return;
    if (sync) { playback.onToggle(); return; }
    if (!audio.paused) { audio.pause(); return; }
    playback.onBeforePlay();
    if (audio.ended) audio.currentTime = 0;
    try { await audio.play(); } catch { setError('无法开始试听，请重试或下载音轨。'); }
  }
  return <article className={'candidate-player' + (selected ? ' is-adopted' : '')} aria-label={`${provider} 候选 ${index + 1}`}>
    <div className="candidate-heading"><div className="candidate-icon"><AudioLines size={22}/></div><div><h3>{provider} · 候选 {String(index + 1).padStart(2, '0')}</h3><span className="generation-method">{methodLabel}</span><p>{rejected ? '未通过检查 · 仅供试听' : '生成原曲 · 未经导出混音'}</p></div><a className="button secondary candidate-download" href={url} download><Download size={16}/>下载{rejected ? '候选' : '原曲'} {index + 1}</a><button type="button" className="music-delete" disabled={busy} aria-label={`删除候选 ${index + 1}`} onClick={() => onDelete(index)}><Trash2 size={14}/>删除</button></div>
    <div className="duration-comparison"><span>视频 <b>{videoDuration.toFixed(2)}s</b></span><span>音轨 <b>{track ? `${duration.toFixed(2)}s` : '读取中'}</b></span>{track && <strong className={Math.abs(difference) >= MUSIC_DURATION_TOLERANCE_SECONDS ? 'duration-warning' : ''}>{Math.abs(difference) <= .1 ? '时长一致' : Math.abs(difference) < MUSIC_DURATION_TOLERANCE_SECONDS ? `相差 ${Math.abs(difference).toFixed(2)}s · 时长可用` : `${difference > 0 ? '超出' : '少了'} ${Math.abs(difference).toFixed(2)}s`}</strong>}</div>
    <div className="candidate-wave" aria-busy={!track && !error}>
      {track ? <>
        <svg viewBox="0 0 1000 90" preserveAspectRatio="none" aria-label="实际音频波形"><line x1="0" x2="1000" y1="45" y2="45" stroke="currentColor" opacity=".15"/>{track.peaks.map((peak, i) => <rect key={i} x={i / track.peaks.length * 1000 * duration / span} y={45 - peak * 40} width={Math.max(.7, 1000 / track.peaks.length * duration / span - 1.5)} height={Math.max(1, peak * 80)} rx="1" fill={i / track.peaks.length * duration <= position ? 'var(--lime)' : '#667567'}/>)}</svg>
        {duration > videoDuration + .1 && <div className="wave-overrun" style={{ left: `${target}%` }}><span>超出画面</span></div>}
        <div className="wave-target" style={{ left: `${Math.min(99.8, target)}%` }}><span>画面结束</span></div>
        <div className="candidate-playhead" style={{ left: `${position / span * 100}%` }}/>
        <input type="range" min="0" max={span} step=".05" value={position} aria-label={`候选 ${index + 1} 播放位置`} aria-valuetext={clock(position)} onChange={e => { const at = Math.min(Number(e.target.value), sync ? Math.min(duration, videoDuration) : duration); if (sync) playback.onSeek(at); else if (audioRef.current) audioRef.current.currentTime = at; setPosition(at); }}/>
      </> : <div className="wave-loading">{error ? <><Info size={17}/>{error}<button className="button small secondary" onClick={() => setRetry(n => n + 1)}><RefreshCw size={13}/>重新加载</button></> : <><LoaderCircle className="spin" size={18}/>正在读取真实音频波形</>}</div>}
    </div>
    <div className="wave-ruler">{[0, .25, .5, .75, 1].map(t => <span key={t}>{clock(span * t)}</span>)}</div>
    <div className="candidate-transport"><button className="candidate-play" aria-label={`${playing ? '暂停' : '播放'}候选 ${index + 1}`} disabled={!track} onClick={() => void toggle()}>{playing ? <Pause size={18} fill="currentColor"/> : <Play size={18} fill="currentColor"/>}</button><span className="candidate-clock">{clock(position)}<small> / {clock(duration)}</small></span><button className={'button small secondary audition-button' + (sync ? ' active' : '')} disabled={!track} aria-pressed={sync} onClick={() => { if (audioRef.current) { if(sync) playback.onRelease(audioRef.current); else playback.onAudition(audioRef.current, id); } }}><Film size={14}/>{sync ? '退出画面对照' : '与画面试听'}</button><label className="candidate-volume"><Volume2 size={15}/><input type="range" min="0" max="1" step=".05" value={volume} aria-label={`候选 ${index + 1} 音量`} onChange={e => setVolume(Number(e.target.value))}/></label></div>
    {error && track && <p className="library-error" role="alert">{error}</p>}
    <div className="candidate-adoption"><span>{selected ? '当前 BGM · 主试听与下载已使用这首' : canAdapt && Math.abs(difference) >= MUSIC_DURATION_TOLERANCE_SECONDS ? '采用时整曲保音高适配片长，并重新检查节奏' : '试听后选择，采用后即可下载 BGM'}</span><button className="button primary" aria-label={`${selected ? '已采用' : '采用这首'} · 候选 ${index + 1}`} aria-pressed={selected} disabled={!track || busy || selected || (Math.abs(difference) >= MUSIC_DURATION_TOLERANCE_SECONDS && !canAdapt)} onClick={() => { audioRef.current?.pause(); void onAdopt(index); }}><Check size={17}/>{selected ? '已采用' : '采用这首'}</button></div>
    <audio ref={audioRef} data-candidate-audio src={track?.url} preload="metadata" onTimeUpdate={e => setPosition(e.currentTarget.currentTime)} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onError={() => { if (track) setError('当前音轨无法播放，请下载原文件试听。'); }}/>
  </article>;
}

export default function MusicResultsPanel({ job, provider, videoDuration, hasFinal, ready, playback, busy, selectedIndex, onAdopt, onDelete }: {
  job: Omit<SunoJobView, 'mode'> & { mode?: string }; provider: MusicProvider; videoDuration: number; hasFinal: boolean; ready: boolean; playback: Playback;
  busy: boolean; selectedIndex?: 0 | 1; onAdopt: (index: 0 | 1) => Promise<void>; onDelete: (index: 0 | 1) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  useEffect(() => setExpanded(true), [job.id]);
  const completed = job.status === 'completed' && !!job.id;
  const active = ['preparing', 'queued', 'running'].includes(job.status);
  const accepted = completed && job.imported;
  const route = generationRouteFromMode(job.mode), methodLabel = route ? GENERATION_ROUTE_LABELS[route] : '生成方式未记录';
  const visibleIndices = ([0, 1] as const).slice(0, (job.candidateCount || 0) > 1 ? 2 : 1).filter(index => !job.dismissedCandidateIndices?.includes(index));
  const title = completed ? job.qualityRejected ? '候选音乐 · 待调整' : accepted ? '生成原曲' : '生成音乐 · 检查中' : active ? '正在生成配乐' : job.status === 'failed' ? '本次生成未完成' : job.status === 'unknown' ? '等待找回原任务' : '音乐试听';
  if (hasFinal && job.status === 'idle') return null;
  return <section className={'panel music-results ' + (job.qualityRejected ? 'needs-review' : '')} id="music-results" aria-label="音乐生成结果">
    <div className="panel-heading"><h2><AudioLines size={17}/>{title}</h2><span className="result-provider">{MUSIC_PROVIDER_LABELS[provider]} / 纯音乐</span></div>
    {completed ? <>
      <div className="result-notice">{job.qualityRejected ? <Info size={17}/> : accepted ? <Check size={17}/> : <LoaderCircle className="spin" size={17}/>}<div><strong>{job.qualityRejected ? '这版尚未加入成品' : accepted ? '试听后，选择你喜欢的这一首' : '正在核对时长、重音与完整性'}</strong><p>{job.qualityRejected ? job.message || '音画匹配未通过，可试听并下载候选。' : '每首都可试听与画面对照。点击「采用这首」切换当前 BGM，再用上方「下载 BGM」导出。'}</p></div>{accepted && <button className="button small secondary" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>{expanded ? '收起原曲' : '查看原曲'}</button>}</div>
      {(!accepted || expanded) && <div className="candidate-list">{visibleIndices.map(index => <CandidatePlayer key={`${provider}-${job.id}-${index}`} id={`${provider}-${job.id}-${index}`} url={provider !== 'suno' ? yueAudioUrl(job.id!, index) : `/api/suno/jobs/${encodeURIComponent(job.id!)}/audio${index ? '/1' : ''}`} index={index} provider={MUSIC_PROVIDER_LABELS[provider]} videoDuration={videoDuration} rejected={!!job.qualityRejected} playback={playback} busy={busy} selected={selectedIndex===index} methodLabel={methodLabel} onAdopt={onAdopt} onDelete={onDelete}/>)}{!visibleIndices.length && <p className="suno-workflow-note">本次候选已删除。</p>}</div>}
    </> : <div className="results-empty">{active ? <LoaderCircle className="spin" size={25}/> : <AudioLines size={25}/>}<div><strong>{active ? job.stage || '正在创作连贯的纯音乐' : job.status === 'failed' || job.status === 'unknown' ? title : ready ? '画面节奏已准备，选择风格后即可生成' : '正在分析画面与准备声音源码'}</strong><p>{active || job.status === 'failed' || job.status === 'unknown' ? job.message || '进度会在这里更新，可在右侧查看任务详情。' : '生成后在这里查看波形、对照画面试听和下载。'}</p>{active && job.progress !== undefined && <progress max="100" value={Math.max(0, Math.min(100, job.progress))} aria-label="音乐生成进度"/>}</div></div>}
  </section>;
}
