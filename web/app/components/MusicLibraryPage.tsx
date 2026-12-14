import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, CheckCheck, Copy, Download, ExternalLink, Headphones, LoaderCircle, Music2, Search, Scissors, Sparkles, Upload, X } from 'lucide-react';
import type { ProjectData } from '@/lib/projects';
import type { MusicReferenceProfile } from '@/lib/music-reference';
import { decodeAudio, downloadBlob } from '@/lib/export-media';
import { audioBufferToWav, waveformPeaks } from '@/lib/score-engine';
import { libraryAttribution, readLibraryAudio, suggestLibraryQuery, validateLibrarySearch, type LibraryAudioSource, type LibrarySearch, type LibraryTrack } from '@/lib/music-library';
import { AUTO_LIBRARY_SOURCES, LIBRARY_WEBSITES, librarySourceName, libraryCanDownload, type LibrarySourceId } from '@/lib/music-library-sites';
import { autoEditLibraryMusic, editLibraryMusic, libraryReference, type LibraryEditReport } from '@/lib/library-edit';
import LibraryEditSummary from './LibraryEditSummary';
import MusicLibraryDirectory from './MusicLibraryDirectory';
import '../music-library.css';

type Props = {
  project?: ProjectData; disabled: boolean; editingReady: boolean;
  onBusyChange: (value: boolean) => void;
  onApply: (profile: MusicReferenceProfile, blob: Blob, track: LibraryTrack, owner: string) => Promise<void>;
  onAdopt: (buffer: AudioBuffer, source: LibraryAudioSource, owner: string) => Promise<void>;
  onOpenScore: () => void; onOpenVersions: () => void;
  onUploadMusic: () => void; uploadDisabledReason?: string;
};
type Loaded = { track: LibraryTrack; blob: Blob; sha256: string; buffer: AudioBuffer; url: string; peaks: number[] };
const clock = (s: number) => `${Math.floor(s / 60).toString().padStart(2, '0')}:${Math.floor(s % 60).toString().padStart(2, '0')}`;
const key = (track: LibraryTrack) => `${track.source}:${track.id}`;
const name = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 90);

async function metadata(blob: Blob, signal: AbortSignal) {
  const url = URL.createObjectURL(blob), audio = new Audio();
  try {
    return await new Promise<number>((resolve, reject) => {
      const finish = (error?: Error) => { clearTimeout(timer); signal.removeEventListener('abort', abort); audio.onloadedmetadata = null; audio.onerror = null; error ? reject(error) : resolve(audio.duration); };
      const abort = () => finish(new DOMException('已取消', 'AbortError'));
      const timer = setTimeout(() => finish(new Error('读取音频时长超时，请重试。')), 20000);
      audio.onloadedmetadata = () => finish(!Number.isFinite(audio.duration) || audio.duration < 1 || audio.duration > 600 ? new Error('请选择 10 分钟内的有声器乐曲目。') : undefined);
      audio.onerror = () => finish(new Error('这首音乐暂时无法解码，请换一首。'));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort(); else { audio.preload = 'metadata'; audio.src = url; }
    });
  } finally { audio.removeAttribute('src'); audio.load(); URL.revokeObjectURL(url); }
}

export default function MusicLibraryPage(props: Props) {
  const owner = props.project?.id || 'browse';
  const current = useRef(props); current.current = props;
  const serial = useRef(0), controller = useRef<AbortController | null>(null);
  const loadedRef = useRef<Loaded | null>(null), previewRef = useRef<HTMLAudioElement>(null);
  const urls = useRef<string[]>([]);
  const initialSearch = useRef(false);
  const [query, setQuery] = useState(() => suggestLibraryQuery(props.project));
  const [searching, setSearching] = useState(false), [phase, setPhase] = useState('');
  const [result, setResult] = useState<LibrarySearch | null>(null), [selected, setSelected] = useState<LibraryTrack | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null), [error, setError] = useState('');
  const [preserveEnding, setPreserveEnding] = useState(true), [start, setStart] = useState(0);
  const [editMode, setEditMode] = useState<'auto' | 'continuous'>('auto');
  const [edited, setEdited] = useState<{ url: string; blob: Blob; report: LibraryEditReport } | null>(null);
  const [applied, setApplied] = useState(''), [copied, setCopied] = useState(false);
  const [adopted, setAdopted] = useState(false);
  const [tab, setTab] = useState<'automatic' | 'websites'>('automatic');
  const [sourceFilter, setSourceFilter] = useState<LibrarySourceId | 'all'>('all');
  const [completedSearch, setCompletedSearch] = useState('');
  const searchKey = (source = sourceFilter) => JSON.stringify([query.trim(), source, props.project?.style, props.project?.duration]);
  const busy = searching || Boolean(phase);

  function stop() { serial.current++; controller.current?.abort(); controller.current = null; setSearching(false); setPhase(''); current.current.onBusyChange(false); }
  function operation(label: string) {
    stop(); setPhase(label); setError(''); const abort = new AbortController(); controller.current = abort;
    const token = serial.current;
    return { signal: abort.signal, active: () => !abort.signal.aborted && token === serial.current && (current.current.project?.id || 'browse') === owner,
      done: () => { if (token === serial.current) { setPhase(''); setSearching(false); current.current.onBusyChange(false); controller.current = null; } } };
  }
  function ownUrl(blob: Blob) { const url = URL.createObjectURL(blob); urls.current.push(url); return url; }
  function clearEdited() { setEdited(old => { if (old) URL.revokeObjectURL(old.url); return null; }); }
  useEffect(() => {
    return () => { serial.current++; controller.current?.abort(); urls.current.forEach(url => URL.revokeObjectURL(url)); current.current.onBusyChange(false); };
    // One search on entering the page. Changing an applied reference does not search again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (props.disabled) stop(); }, [props.disabled]);
  useEffect(() => { if (!props.disabled && !initialSearch.current) { initialSearch.current = true; void search(); } }, [props.disabled]);

  async function search(action: 'browse' | 'reference' | 'edit' = 'browse', options: { source?: LibrarySourceId | 'all'; offset?: number } = {}) {
    if (current.current.disabled || !query.trim()) return;
    if (action==='edit'&&!current.current.editingReady) return;
    const source = options.source || sourceFilter, append = Boolean(options.offset), requestKey = searchKey(source);
    if (append && requestKey !== completedSearch) return;
    const op = operation(''); setSearching(true); setError('');
    if (!append) { setResult(null); setCopied(false); clearEdited(); setTab('automatic'); }
    if(action!=='browse')current.current.onBusyChange(true);
    if (!append) { setStart(0); setPreserveEnding(true); previewRef.current?.pause(); }
    try {
      const response = await fetch('/api/music/library/search', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: query.trim(), style: current.current.project?.style, duration: current.current.project?.duration,
          ...(source !== 'all' ? { sources: [source] } : {}), offset: options.offset || 0, ...(append ? { cursor: result?.cursor } : {}) }), signal: op.signal });
      if (!response.ok) {
        if (response.status === 409) { setCompletedSearch(''); throw new Error('这次搜索结果已过期，请点击“找配乐”重新搜索。'); }
        throw new Error('曲库搜索暂时不可用，请稍后再试。');
      }
      const data = validateLibrarySearch(await response.json());
      if (!op.active()) return;
      setResult(previous => append && previous ? { ...data, tracks: [...new Map([...previous.tracks, ...data.tracks].map(track => [key(track), track])).values()] } : data);
      setCompletedSearch(requestKey);
      if (!append) { setSelected(data.tracks[0] || null); setAdopted(false); }
      setSearching(false);
      if (action!=='browse' && data.tracks[0]) {
        const automatic = data.tracks.filter(track => libraryCanDownload(track.source));
        const first = automatic[0];
        if (!first) throw new Error('此来源目前需先到官网下载完整音频，再点“导入下载的 BGM”继续剪辑。');
        const alternative = automatic.find(track => track.source !== first.source);
        const attempts = [first, ...(alternative ? [alternative] : []), ...automatic.filter(track => key(track) !== key(first) && (!alternative || key(track) !== key(alternative)))].slice(0, 3);
        let lastError: unknown;
        for (let i = 0; i < attempts.length && op.active(); i++) {
          const track = attempts[i]; setSelected(track);
          try {
            const audio = await load(track, op);
            if (!audio || !op.active()) return;
            if(action==='edit')await editLoaded(audio,op,true,true);
            else await apply(audio, op);
            return;
          } catch (e) {
            if (!op.active()) return;
            lastError = e;
            if (i + 1 < attempts.length) setPhase('这首暂时无法读取，正在尝试下一首匹配曲目');
          }
        }
        if (op.active()) throw lastError || new Error('匹配的曲目暂时无法下载，请稍后再试。');
      }
    } catch (e) { if (op.active()) setError(e instanceof Error ? e.message : '搜索未完成。'); }
    finally { op.done(); }
  }
  async function load(track: LibraryTrack, op: ReturnType<typeof operation>) {
    if (loadedRef.current && key(loadedRef.current.track) === key(track)) return loadedRef.current;
    setPhase('正在下载原曲'); previewRef.current?.pause(); clearEdited(); setAdopted(false);
    const response = await fetch('/api/music/library/audio', { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: track.id, source: track.source }), signal: op.signal });
    const audio = await readLibraryAudio(response, op.signal);
    if (key(audio.track) !== key(track)) throw new Error('下载结果与选中的曲目不一致。');
    if (!op.active()) return null;
    setPhase('正在读取音乐'); await metadata(audio.blob, op.signal);
    const buffer = await decodeAudio(audio.blob);
    if (!op.active()) return null;
    if (![1, 2].includes(buffer.numberOfChannels) || buffer.duration > 600) throw new Error('请选择 10 分钟内的单声道或双声道音乐。');
    if (loadedRef.current) URL.revokeObjectURL(loadedRef.current.url);
    const next = { ...audio, buffer, url: ownUrl(audio.blob), peaks: waveformPeaks(buffer, 180) };
    loadedRef.current = next; setLoaded(next); setStart(0); setPreserveEnding(true); return next;
  }
  async function choose(track: LibraryTrack) {
    if (busy || props.disabled) return;
    if (!libraryCanDownload(track.source)) { setSelected(track); setError(''); setCopied(false); clearEdited(); setAdopted(false); previewRef.current?.pause(); return; }
    setSelected(track); setCopied(false); const op = operation('正在读取音乐');
    try { await load(track, op); }
    catch (e) { if (op.active()) setError(e instanceof Error ? e.message : '读取未完成。'); }
    finally { op.done(); }
  }
  async function apply(audio: Loaded, op: ReturnType<typeof operation>) {
    if (!current.current.project) throw new Error('请先上传视频，再将这首音乐作为生成参考。');
    setPhase('正在分析曲风参考'); current.current.onBusyChange(true);
    const excerptStart = Math.max(0, audio.buffer.duration - Math.max(60, current.current.project.duration));
    const reference = await libraryReference(audio.buffer, audio.track.title, excerptStart);
    if (!op.active()) return;
    await current.current.onApply(reference.profile, reference.blob, audio.track, owner);
    if (op.active()) { setApplied(key(audio.track)); setError(''); }
  }
  async function useReference() {
    if (!selected || busy || props.disabled) return;
    const op = operation('正在准备参考');
    try { const audio = await load(selected, op); if (audio && op.active()) await apply(audio, op); }
    catch (e) { if (op.active()) setError(e instanceof Error ? e.message : '应用参考未完成。'); }
    finally { op.done(); }
  }
  async function makeEdit(adopt: boolean) {
    if (!selected || busy || props.disabled || !props.project || !props.editingReady) return;
    const op = operation('正在准备原曲剪辑'); current.current.onBusyChange(true);
    try {
      const audio = await load(selected, op); if (!audio || !op.active()) return;
      await editLoaded(audio,op,adopt);
    } catch (e) { if (op.active()) setError(e instanceof Error ? e.message : '原曲剪辑未完成。'); }
    finally { op.done(); }
  }
  async function editLoaded(audio: Loaded,op: ReturnType<typeof operation>,adopt: boolean,forceAuto=false) {
      const picture = current.current.project!;
      if(!current.current.editingReady)throw new Error('请先完成当前模式的画面与情绪分析。');
      const pictureKey = JSON.stringify([picture.duration, picture.cues, picture.motionGuide]);
      const edit = forceAuto||editMode === 'auto' ? await autoEditLibraryMusic(audio.buffer, picture,
        { bpm: audio.track.bpm, signal: op.signal, onProgress: label => { if (op.active()) setPhase(label); } })
        : editLibraryMusic(audio.buffer, picture.duration, preserveEnding ? undefined : start);
      if (!op.active()) return;
      if (JSON.stringify([current.current.project?.duration, current.current.project?.cues, current.current.project?.motionGuide]) !== pictureKey) throw new Error('画面方案已变化，请重新剪辑；原版本已保留。');
      const blob = audioBufferToWav(edit.buffer); clearEdited(); setEdited({ url: ownUrl(blob), blob, report: edit.report });
      if (adopt) {
        setPhase('正在保存剪辑版');
        await current.current.onAdopt(edit.buffer, { version: 1, track: audio.track, originalAudioSha256: audio.sha256,
          edit: { startSeconds: edit.report.startSeconds, endSeconds: edit.report.endSeconds, fadeInSeconds: edit.report.fadeInSeconds, fadeOutSeconds: edit.report.fadeOutSeconds,
            ...(edit.report.plan ? { plan: edit.report.plan } : {}) } }, owner);
        if (op.active()) setAdopted(true);
      }
  }
  async function copyCredit() {
    if (!selected) return;
    const track = loaded?.track && key(loaded.track) === key(selected) ? loaded.track : selected;
    try { await navigator.clipboard.writeText(libraryAttribution(track, edited?.report)); setCopied(true); }
    catch { downloadBlob(new Blob([libraryAttribution(track, edited?.report)], { type: 'text/plain;charset=utf-8' }), `${name(selected.title)}-署名.txt`); }
  }
  const visibleAudio = loaded && selected && key(loaded.track) === key(selected) ? loaded : null;
  const target = props.project?.duration;
  const canEdit = props.editingReady && visibleAudio && target !== undefined && (editMode === 'auto' || visibleAudio.buffer.duration >= target);
  const from = visibleAudio && target !== undefined && preserveEnding ? Math.max(0, visibleAudio.buffer.duration - target) : start;
  const total = result?.sources.reduce((sum, s) => sum + (s.status !== 'unavailable' ? s.trackCount : 0), 0) || 0;
  const audioExtension = visibleAudio?.blob.type === 'audio/ogg' ? 'ogg' : 'mp3';
  const ranges = edited?.report.plan?.segments.map(s => [s.sourceStartSeconds, s.sourceEndSeconds])
    || (editMode === 'continuous' ? [[from, from + (target || visibleAudio?.buffer.duration || 0)]] : []);
  return <section className="music-library-page" aria-label="网上找 BGM 并剪辑">
    <div className="library-brief panel">
      <span className="library-symbol"><Headphones size={24}/></span><div><div className="eyebrow">FIND & EDIT</div><h2>找到合适的音乐，直接剪进片子</h2><p>{props.project ? `当前${props.project.scoringMode==='narrative'?'复杂叙事':'标准配乐'} · ${clock(props.project.duration)} · ${props.project.scoringMode==='narrative'?'沿用已解析的情绪转折、段落与画面节奏':'依据画面风格、配器和运动节奏'}。` : '先找曲试听；上传视频后，自动按画面结构与片长剪辑。'}</p></div>
      <div className="library-header-actions"><button className="button primary" disabled={busy || props.disabled || !props.project || !props.editingReady} onClick={() => void search('edit')}><Scissors size={16}/>自动找曲并剪辑</button><button className="button secondary" disabled={busy || props.disabled || !props.project || Boolean(props.uploadDisabledReason)} title={props.uploadDisabledReason||'用自己的纯音乐适配当前画面'} onClick={props.onUploadMusic}><Upload size={15}/>上传已有 BGM</button>{(!props.project||props.uploadDisabledReason)&&<small>{props.uploadDisabledReason||'上传视频后，可使用已有 BGM。'}</small>}</div>
    </div>
    <div className="library-tabs" role="tablist" aria-label="查找音乐的方式"><button type="button" role="tab" id="library-auto-tab" aria-selected={tab === 'automatic'} aria-controls="library-auto-panel" disabled={busy} onClick={() => { setTab('automatic'); previewRef.current?.pause(); }}>自动搜曲 <span>{Object.keys(AUTO_LIBRARY_SOURCES).length}</span></button><button type="button" role="tab" id="library-websites-tab" aria-selected={tab === 'websites'} aria-controls="library-websites-panel" disabled={busy} onClick={() => { setTab('websites'); previewRef.current?.pause(); }}>更多网站 <span>{LIBRARY_WEBSITES.length}</span></button></div>
    {tab === 'websites' ? <div role="tabpanel" id="library-websites-panel" aria-labelledby="library-websites-tab"><MusicLibraryDirectory query={query} disabled={busy || props.disabled} canUpload={Boolean(props.project) && !props.uploadDisabledReason} uploadReason={props.uploadDisabledReason} onUpload={props.onUploadMusic}/></div> : <div role="tabpanel" id="library-auto-panel" aria-labelledby="library-auto-tab" className="library-auto-panel">
    <form className="library-search" onSubmit={e => { e.preventDefault(); void search(); }}>
      <Search size={19}/><label className="sr-only" htmlFor="library-query">搜索曲风、乐器或情绪</label>
      <input id="library-query" value={query} onChange={e => setQuery(e.target.value)} maxLength={1000} placeholder="三国战场、庄重铜管、紧张弦乐、武侠……" disabled={busy}/>
      <button className="button secondary" disabled={busy || props.disabled || !query.trim()}>{searching ? <LoaderCircle className="spin" size={15}/> : <Search size={15}/>}找配乐</button>
    </form>
    <div className="library-source-filter"><label htmlFor="library-source-select">搜索来源</label><select id="library-source-select" value={sourceFilter} disabled={busy || props.disabled} onChange={e => { const source = e.target.value as LibrarySourceId | 'all'; setSourceFilter(source); void search('browse', { source }); }}><option value="all">全部搜曲来源 · 5 个</option>{Object.entries(AUTO_LIBRARY_SOURCES).map(([id, source]) => <option key={id} value={id}>{source.name}{!libraryCanDownload(id as LibrarySourceId) ? ' · 官网获取音频' : ''}</option>)}</select><span>保留来源与署名 · ccMixter 需官网取音频</span></div>
    <div className="library-presets">{['三国战场 庄重 战鼓 铜管 弦乐', '国风武侠 竹笛 古琴 空灵', '西方幻想 宏大 管弦 神秘', '日式热血 摇滚 electric guitar rock energetic', '悬疑 紧张 低弦 暗色', '温暖治愈 钢琴 弦乐'].map(q => <button key={q} disabled={busy || props.disabled} onClick={() => setQuery(q)}>{q.split(' ').slice(0, 2).join(' · ')}</button>)}</div>
    {(busy || error) && <div className={'library-status ' + (error ? 'error' : '')} role={error ? 'alert' : 'status'}>{busy && <LoaderCircle className="spin" size={15}/>}<span>{error || (searching ? '正在读取作者曲库并匹配音乐风格' : phase)}</span>{busy && <button type="button" onClick={stop}><X size={14}/>取消</button>}</div>}
    <div className="library-layout">
      <section className="panel library-results" aria-label="曲库搜索结果">
        <div className="panel-heading"><h2><Music2 size={16}/>推荐曲目 <span>{result?.tracks.length || 0}{result?.totalMatches ? ` / ${result.totalMatches}` : ''}</span></h2><small>{total ? `本次读取 ${total.toLocaleString()} 首曲目信息` : '官方公开曲库'}</small></div>
        {result?.tracks.map((track, index) => <button key={key(track)} type="button" className={'library-track ' + (selected && key(track) === key(selected) ? 'selected' : '')} onClick={() => void choose(track)} disabled={busy || props.disabled} aria-pressed={Boolean(selected && key(track) === key(selected))}>
          <span className="library-track-number">{String(index + 1).padStart(2, '0')}</span><span className="library-track-info"><strong>{track.title}</strong><small><b className="library-track-source">{librarySourceName(track.source)}</b> {track.artist} · {track.durationSeconds ? clock(track.durationSeconds) : '时长待读取'}{track.bpm ? ` · ${track.bpm} BPM` : ''}</small><span className="library-tags">{track.matchReasons.slice(0, 3).map(reason => <i key={reason}>{reason}</i>)}</span></span><Headphones size={17}/>
        </button>)}
        {!searching && !result?.tracks.length && <div className="library-empty"><Search size={30}/><h3>{result ? '暂时没有找到匹配曲目' : '为画面找一个音乐方向'}</h3><p>{result?.warnings[0] || '试试乐器、情绪或曲风关键词，搜索作者公开发布的音乐。'}</p></div>}
        {result && result.tracks.length > 0 && result.warnings.length > 0 && <p className="library-source-note">{result.warnings.join(' ')}</p>}
        {result?.nextOffset != null && completedSearch === searchKey() && <button type="button" className="button secondary library-more" disabled={busy || props.disabled} onClick={() => void search('browse', { offset: result.nextOffset! })}>{searching ? <LoaderCircle size={15} className="spin"/> : <Search size={15}/>}加载更多曲目</button>}
        <div className="library-sources">{result?.sources.map(source => <a key={source.id} href={source.url} target="_blank" rel="noreferrer">{source.name}<span>{source.status !== 'unavailable' ? `${source.trackCount} 首已读取${source.status === 'partial' ? ' · 部分可用' : ''}` : '本次不可用'}</span><ExternalLink size={11}/></a>)}</div>
        <button type="button" className="library-more-sites" disabled={busy} onClick={() => { setTab('websites'); previewRef.current?.pause(); }}>还想找更多？浏览 {LIBRARY_WEBSITES.length} 个配乐网站<ArrowRight size={14}/></button>
      </section>
      <aside className="panel library-detail" aria-label="选中音乐试听和使用">
        {selected ? <>
          <div className="library-cover"><span className="eyebrow">{librarySourceName(selected.source)}</span><div className="library-cover-lines">{Array.from({ length: 31 }, (_, i) => <i key={i} style={{ height: `${14 + (Math.sin(i * 1.7) + 1) * 25 + (Math.cos(i * .31) + 1) * 14}%` }}/>)}</div><span>INSTRUMENTAL REFERENCE</span></div>
          <div className="library-detail-body"><h2>{selected.title}</h2><p className="library-artist">{selected.artist}<a href={selected.pageUrl} target="_blank" rel="noreferrer">查看作者页<ExternalLink size={12}/></a></p>
            <p className="library-description">{selected.description}</p>
            {visibleAudio ? <>
              <div className="library-wave" aria-label="原曲波形与使用段落"><svg viewBox="0 0 540 84" preserveAspectRatio="none" aria-hidden="true">{ranges.map(([a, b], i) => <rect key={i} x={a / visibleAudio.buffer.duration * 540} y="0" width={(b - a) / visibleAudio.buffer.duration * 540} height="84" fill="#c4e98816"/>)}{visibleAudio.peaks.map((peak, i) => <line key={i} x1={i * 3 + 1} x2={i * 3 + 1} y1={42 - peak * 38} y2={42 + peak * 38} stroke={ranges.some(([a,b]) => i / 180 * visibleAudio.buffer.duration >= a && i / 180 * visibleAudio.buffer.duration < b) ? '#c4e988' : '#61704e'} strokeWidth="1.8"/>)}</svg></div>
              <audio ref={previewRef} controls preload="metadata" src={visibleAudio.url} aria-label="试听原曲"/>
              <div className="library-original-actions"><span>原曲 {clock(visibleAudio.buffer.duration)}</span><button type="button" onClick={() => downloadBlob(visibleAudio.blob, `${name(visibleAudio.track.title)}.${audioExtension}`)}><Download size={13}/>下载原曲</button></div>
            </> : libraryCanDownload(selected.source) ? <button className="button secondary library-load" disabled={busy || props.disabled} onClick={() => void choose(selected)}><Headphones size={16}/>加载原曲试听</button> : <div className="library-website-audio"><p>此来源的音频服务器目前拒绝应用直接下载。可到曲目官网试听并获取完整音频，再导入幕谱剪辑。</p><a className="button secondary" href={selected.pageUrl} target="_blank" rel="noreferrer"><ExternalLink size={15}/>到官网试听与下载</a><button className="button primary" disabled={busy || props.disabled || !props.project || Boolean(props.uploadDisabledReason)} onClick={props.onUploadMusic}><Upload size={15}/>导入下载的 BGM</button></div>}
            {libraryCanDownload(selected.source) && <div className="library-use-actions"><button className="button primary" disabled={busy || props.disabled || !props.project} onClick={() => void useReference()}>{applied === key(selected) ? <Check size={16}/> : <Sparkles size={16}/>} {applied === key(selected) ? '已设为曲风参考' : '用作生成的曲风参考'}</button><small>参考配器、音色与演奏气质，画面节奏仍沿用当前方案。</small>
              {applied === key(selected) && <button className="library-inline-link" onClick={props.onOpenScore}>返回影视配乐，生成新版本<ArrowRight size={13}/></button>}
              <button className="button secondary" disabled={busy || props.disabled || !props.project || !props.editingReady || Boolean(visibleAudio && !canEdit)} onClick={() => void makeEdit(true)}><Scissors size={16}/>{target ? `${editMode === 'auto' ? '自动剪辑' : '剪成'} ${target.toFixed(2)} 秒并加入 BGM` : '剪成当前片长'}</button><small>{editMode === 'auto' ? '按画面起伏选段，优先保留开场与原曲收尾；原曲和已有版本保留。' : '连续截取所选区间，保留原曲和已有版本。'}</small>
              {visibleAudio && target && !canEdit && <small>这首原曲短于片长，请换一首，或到“原曲适配”补写。</small>}
              {!props.project && <button className="library-inline-link" onClick={props.onOpenScore}>上传视频后使用<ArrowRight size={13}/></button>}
            </div>}
            {visibleAudio && props.project && <details className="library-edit-options"><summary>剪辑方式<span>{editMode === 'auto' ? '智能剪辑' : `${clock(from)} — ${clock(Math.min(visibleAudio.buffer.duration, from + props.project.duration))}`}</span></summary>
              <div className="library-edit-modes" role="group" aria-label="剪辑方式">{(['auto', 'continuous'] as const).map(mode => <button type="button" key={mode} aria-pressed={editMode === mode} disabled={busy} onClick={() => { setEditMode(mode); clearEdited(); setAdopted(false); }}>{mode === 'auto' ? '智能剪辑（推荐）' : '连续选段'}</button>)}</div>
              {editMode === 'continuous' && <><label><input type="checkbox" checked={preserveEnding} onChange={e => { setPreserveEnding(e.target.checked); clearEdited(); setAdopted(false); }} disabled={busy}/>保留原曲结尾</label>
              {!preserveEnding && <label className="library-start">从<input type="number" min="0" max={Math.max(0, visibleAudio.buffer.duration - props.project.duration)} step="0.1" value={start} onChange={e => { setStart(Number(e.target.value)); clearEdited(); setAdopted(false); }} disabled={busy}/>秒开始</label>}</>}
              <p>{editMode === 'auto' ? '分析原曲的节奏与相似段落，根据画面强弱安排剪辑。可用时压缩重复段、保留首尾；短曲只复用兼容的重复段。' : '连续截取，不循环、不变速；选段开头短淡入，未选到原曲结尾时加入尾部淡出。'}</p><button className="button small secondary" disabled={busy || !canEdit} onClick={() => void makeEdit(false)}><Headphones size={14}/>试听剪辑版</button>
            </details>}
            {edited && <div className="library-edited"><strong><CheckCheck size={15}/>{adopted ? '剪辑版已加入 BGM' : '剪辑版试听'} · {edited.report.outputDurationSeconds.toFixed(3)} 秒</strong><audio controls src={edited.url} aria-label="试听剪辑版"/>{edited.report.plan && <LibraryEditSummary plan={edited.report.plan}/>}<button className="button primary" onClick={() => downloadBlob(edited.blob, `${name(selected.title)}-片长剪辑.wav`)}><Download size={15}/>下载剪辑 BGM（WAV）</button>{adopted && <button className="library-inline-link" onClick={props.onOpenVersions}>与画面同步试听<ArrowRight size={13}/></button>}</div>}
            <div className="library-license"><div><span>{selected.license.name}</span><a href={selected.license.url} target="_blank" rel="noreferrer">许可说明<ExternalLink size={11}/></a></div><p>{selected.license.notice || '可按许可用于项目，发布时请附上作者署名。'}</p><button type="button" onClick={() => void copyCredit()}>{copied ? <Check size={13}/> : <Copy size={13}/>} {copied ? '署名已复制' : '复制署名文案'}</button></div>
          </div>
        </> : <div className="library-empty library-detail-empty"><Headphones size={38}/><h3>听到合适的，再决定怎么用</h3><p>选中曲目后，可试听原曲、设置曲风参考，或直接剪辑到视频长度。</p></div>}
      </aside>
    </div>
    </div>}
  </section>;
}
