import type { LibraryEditPlan } from '@/lib/library-edit-plan';

const clock = (seconds: number) => `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
const roles = { opening: '开场', ending: '原曲收尾', loop: '延长段', excerpt: '连续选段' };
/** This same stored plan is shown after adoption and project reload. */
export default function LibraryEditSummary({ plan }: { plan: LibraryEditPlan }) {
  return <div className="library-edit-summary" aria-label="配乐剪辑方案">
    <div className="library-edit-facts"><span>{plan.preservedOpening ? '开头保留' : '连续选段'}</span><span>{plan.sourceEndingIncluded ? '原曲收尾保留' : '选段收尾'}</span><span>{plan.joins.length ? `${plan.joins.length} 处衔接` : '无内部切点'}</span></div>
    <details><summary>查看画面与音乐对应</summary>
      {plan.pictureCues.length > 0 && <ol className="library-picture-cues">{plan.pictureCues.map((c, i) => <li key={i}><time>{clock(c.start)} — {clock(c.end)}</time><span>{c.emotion || '画面段落'}<small>配乐强度 {Math.round(c.energy)}%</small></span></li>)}</ol>}
      <div className="library-source-map"><strong>使用的原曲段落</strong>{plan.segments.map((s, i) => <div key={i}><span>{roles[s.role]}</span><time>{clock(s.sourceStartSeconds)} — {clock(s.sourceEndSeconds)}</time></div>)}</div>
      {plan.warnings.map((warning, i) => <p key={i}>{warning}</p>)}
      <p>已核对音频时长；请随画面试听旋律、情绪与接点。</p>
    </details>
  </div>;
}
