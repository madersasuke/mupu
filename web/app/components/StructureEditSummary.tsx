import type { StructureEditReport } from '@/lib/structure-fit';
import LibraryEditSummary from './LibraryEditSummary';

const clock=(n:number)=>`${Math.floor(n/60).toString().padStart(2,'0')}:${(n%60).toFixed(1).padStart(4,'0')}`;
export default function StructureEditSummary({report}:{report:StructureEditReport}){
  return <div className="library-edit-summary" aria-label="原创配乐调整记录">
    <div className="library-edit-facts"><span>基于画面结构生成</span><span>开头与收尾保留</span><span>{report.editPlan?`${report.editPlan.joins.length} 处乐句衔接`:'无内部删接'}</span><span>模型原曲可切回</span></div>
    <details><summary>查看起伏调整与时长</summary>
      <p>原曲 {report.sourceDurationSeconds.toFixed(2)} 秒 → 当前 {report.outputDurationSeconds.toFixed(2)} 秒 · 视频 {report.videoDurationSeconds.toFixed(2)} 秒</p>
      {report.retiming&&<div className="library-source-map"><strong>音乐起伏的保音高微调（原曲位置 → 画面位置）</strong>{report.retiming.anchors.map((a,i)=><div key={i}><time>{clock(a.sourceSeconds)} → {clock(a.outputSeconds)}</time></div>)}</div>}
      {report.warnings.map((warning,i)=><p key={i}>{warning}</p>)}
    </details>
    {report.editPlan&&<LibraryEditSummary plan={report.editPlan}/>}
  </div>;
}
