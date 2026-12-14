import { ArrowLeft, ArrowRight, Check, GitBranch, Music2 } from 'lucide-react';
import type { VideoRevisionMeta, VideoRevisionData } from '@/lib/video-revision';
import type { VideoRevisionTask } from '@/lib/video-revision-jobs';

export default function VideoRevisionPanel({ meta, data, baseUrl, task, busy, onRun, onParent, onDiscard, onSeek }: {
  meta: VideoRevisionMeta; data: VideoRevisionData | null; baseUrl: string;
  task: VideoRevisionTask | null; busy: boolean; onRun: () => void; onParent: () => void;
  onDiscard: () => void; onSeek: (time: number) => void;
}) {
  const recover = task && task.status !== 'failed';
  const uploaded = meta.sourceKind==='uploaded-bgm';
  return <section className="panel video-revision-panel" aria-label={uploaded?'已有 BGM 适配画面':'保留原曲适配新版'}>
    <div className="panel-heading"><h2><GitBranch size={17}/>{uploaded?'已有 BGM · 适配画面':'沿用原曲 · 适配新版'}</h2>
      <button className="button small ghost" disabled={busy} onClick={onParent}><ArrowLeft size={14}/>查看原版</button></div>
    <div className="revision-body">
      <div className="revision-summary"><div><strong>{meta.parentProjectName} · {meta.baseTitle}</strong>
        <p>{uploaded?'原曲 ':''}{meta.oldDuration.toFixed(2)} 秒 → {uploaded?'视频 ':''}{meta.newDuration.toFixed(2)} 秒 · 沿用原曲主题、风格与配器</p></div>
        <span className="tiny-badge">{meta.status === 'completed' ? '已生成新版' : '原版已保留'}</span></div>
      <div className="revision-timeline" aria-label="沿用与补写范围">
        {data?.report.copySpans.map((span, i) => <button key={'copy'+i} type="button" className="retained"
          style={{ left: `${span.startSeconds/meta.newDuration*100}%`, width: `${(span.endSeconds-span.startSeconds)/meta.newDuration*100}%` }}
          title={`沿用原音频 ${span.startSeconds.toFixed(2)}–${span.endSeconds.toFixed(2)} 秒`} onClick={() => onSeek(span.startSeconds)}/>) }
        {data?.report.repairRanges.map((range, i) => <button key={'repair'+i} type="button" className="repair"
          style={{ left: `${range.startSeconds/meta.newDuration*100}%`, width: `${(range.endSeconds-range.startSeconds)/meta.newDuration*100}%` }}
          title={`补写与衔接 ${range.startSeconds.toFixed(2)}–${range.endSeconds.toFixed(2)} 秒`} onClick={() => onSeek(range.startSeconds)}/>) }
      </div>
      <div className="revision-legend"><span><i/>沿用原音频 {meta.preservedSeconds.toFixed(1)} 秒</span><span><i/>补写与衔接 {meta.repairSeconds.toFixed(1)} 秒</span></div>
      <div className="revision-actions">{(meta.status !== 'completed' || uploaded) && <button className="button primary" disabled={busy || !data} onClick={onRun}>
        <Music2 size={17}/>{recover ? '找回适配任务' : uploaded?(meta.status==='completed'?'重新适配这首 BGM':'按画面适配这首 BGM'):'保留这首，适配新版'}<ArrowRight size={16}/></button>}
        {meta.status==='completed'&&<span className="revision-finished"><Check size={17}/>新版 BGM 已可与画面同步试听</span>}
        <span role="status">{task?.message || (meta.repairCount ? '自动补写变化范围，保留原曲开头与收尾。' : uploaded?'本次无需补写，可保存后与画面同步试听。':'画面对应完整，直接沿用原音轨。')}</span></div>
      {task?.status === 'completed' && meta.status !== 'completed' && <div className="revision-actions">
        {task.jobId && <a href={`/api/music/jobs/${task.jobId}/audio`} download>下载待检查候选</a>}
        <button className="button small ghost" disabled={busy} onClick={onDiscard}>不采用这版，允许重新适配</button></div>}
      <details className="prompt-preview"><summary>原曲对照与变化说明</summary>
        {baseUrl && <audio controls preload="metadata" src={baseUrl} aria-label="适配前原曲"/>}
        <p>{uploaded?'原曲按上传时的完整长度保留。绿色为沿用的原音频，金色为补写与衔接范围；请同步试听高潮和收尾。':'原曲对照保持原片时长。新版只在标出的范围补写；请同步试听新增镜头、衔接和收尾。'}</p>
        {uploaded&&baseUrl&&<a className="button small secondary" href={baseUrl} download={meta.baseTitle}>下载上传的原曲</a>}
        {uploaded&&data?.audioPicturePlan&&<><p>按音乐起伏与画面段落自动匹配。衔接是否自然、情绪是否合适，请以同步试听为准。</p>
          {data.audioPicturePlan.placements.map((placement,i)=><p key={'placement'+i}><button className="button small ghost" onClick={()=>onSeek(placement.targetStart)}>
            画面 {placement.targetStart.toFixed(1)}–{placement.targetEnd.toFixed(1)} 秒 ← 原曲 {placement.sourceStart.toFixed(1)}–{placement.sourceEnd.toFixed(1)} 秒</button></p>)}</>}
        {!uploaded&&data?.map.warnings.map((warning, i) => <p key={i}>{warning}</p>)}
        {data?.report.warnings.filter(warning=>!uploaded||!/(RMS|confidence|置信)/i.test(warning)).map((warning, i) => <p key={'a'+i}>{warning}</p>)}
      </details>
    </div>
  </section>;
}
