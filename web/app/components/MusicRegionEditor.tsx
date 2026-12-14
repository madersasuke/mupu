import { useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { GripVertical, Info, LoaderCircle, Music2, Play, RotateCcw, Scissors, Sparkles, WandSparkles } from 'lucide-react';
import {
  SUNO_INSTRUMENTAL_BREAK_PRESETS,
  type ClimaxAlignmentReport,
} from '../../lib/climax-infill';
import '../music-region.css';

export type MusicRegionEditValue = {
  startSeconds: number;
  endSeconds: number;
  instruction: string;
};

export type MusicRegionEditorProps = {
  audioId: string;
  buffer: AudioBuffer;
  peaks: number[];
  currentTime: number;
  busy: boolean;
  provider?: 'yue2' | 'suno';
  minSelectionSeconds?: number;
  maxSelectionSeconds?: number;
  climaxReport?: ClimaxAlignmentReport;
  disabledReason?: string;
  status?: string;
  progress?: number;
  onSeek: (seconds: number) => void;
  onPreview: (start: number, end: number) => void;
  onSubmit: (value: MusicRegionEditValue) => void;
  onConformSections?: (andRegenerate?: boolean) => void;
  onRecover?: () => void;
  recoveryAvailable?: boolean;
};

type Selection = { start: number; end: number };
type Edge = 'start' | 'end';
type Drag = {
  pointerId: number;
  mode: Edge | 'new';
  anchor: number;
  clientX: number;
  selection: Selection;
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function around(at: number, duration: number, minWidth = 0.5, maxWidth = duration): Selection {
  const width = clamp(Math.max(10, minWidth), Math.min(minWidth, duration), Math.min(maxWidth, duration));
  const start = clamp(at - width / 2, 0, Math.max(0, duration - width));
  return { start, end: Math.min(duration, start + width) };
}

function clock(seconds: number): string {
  const hundredths = Math.max(0, Math.round(seconds * 100));
  const minutes = Math.floor(hundredths / 6000);
  const rest = hundredths % 6000;
  return `${String(minutes).padStart(2, '0')}:${String(Math.floor(rest / 100)).padStart(2, '0')}.${String(rest % 100).padStart(2, '0')}`;
}

// A new audio owner receives fresh selection and instructions, including when a
// completed request switches the active track before an old pointer event ends.
export default function MusicRegionEditor(props: MusicRegionEditorProps) {
  return <RegionEditor key={props.audioId} {...props} />;
}

function RegionEditor({
  buffer,
  peaks,
  currentTime,
  busy,
  provider = 'yue2',
  minSelectionSeconds,
  maxSelectionSeconds,
  climaxReport,
  disabledReason,
  status,
  progress,
  onSeek,
  onPreview,
  onSubmit,
  onConformSections,
  onRecover,
  recoveryAvailable = false,
}: MusicRegionEditorProps) {
  const duration = Number.isFinite(buffer.duration) ? Math.max(0, buffer.duration) : 0;
  const isSuno = provider === 'suno';
  const rawMin = minSelectionSeconds ?? (isSuno ? 10 : 0.5);
  const rawMax = maxSelectionSeconds ?? (isSuno ? 60 : duration);
  const minimum = Math.min(rawMin, duration);
  const maximum = Math.max(minimum, Math.min(rawMax, duration));
  const rec = climaxReport?.recommendation;

  const [selection, setSelection] = useState<Selection>(() => {
    if (rec && climaxReport?.needsLocalAdjustment) {
      return {
        start: clamp(rec.startSeconds, 0, Math.max(0, duration - minimum)),
        end: clamp(rec.endSeconds, minimum, duration),
      };
    }
    return around(Number.isFinite(currentTime) ? currentTime : 0, duration, minimum, maximum);
  });
  const [instruction, setInstruction] = useState(() =>
    rec && climaxReport?.needsLocalAdjustment ? rec.instruction : '',
  );
  const waveform = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const componentId = useId();
  const clipId = `${componentId}-selection`;
  const unavailable = disabledReason || (
    duration < rawMin
      ? isSuno
        ? '苏诺局部调整需要原曲总长至少 10 秒。'
        : '音轨太短，暂时无法局部修改。'
      : ''
  );
  const left = duration > 0 ? selection.start / duration * 100 : 0;
  const width = duration > 0 ? (selection.end - selection.start) / duration * 100 : 0;
  const playhead = duration > 0 ? clamp(currentTime / duration * 100, 0, 100) : 0;
  const normalizedProgress = typeof progress === 'number' && Number.isFinite(progress) ? clamp(progress, 0, 100) : undefined;
  const selectedSpan = selection.end - selection.start;
  const submitDisabled =
    busy ||
    Boolean(unavailable) ||
    recoveryAvailable ||
    !instruction.trim() ||
    selectedSpan + 1e-6 < minimum ||
    selectedSpan - 1e-6 > maximum;

  function edgeSelection(edge: Edge, at: number, base: Selection): Selection {
    if (edge === 'start') {
      const minStart = Math.max(0, base.end - maximum);
      const maxStart = Math.max(0, base.end - minimum);
      return { start: clamp(at, minStart, maxStart), end: base.end };
    }
    const minEnd = Math.min(duration, base.start + minimum);
    const maxEnd = Math.min(duration, base.start + maximum);
    return { start: base.start, end: clamp(at, minEnd, maxEnd) };
  }

  function newSelection(anchor: number, at: number): Selection {
    const start = clamp(Math.min(anchor, at), 0, Math.max(0, duration - minimum));
    const end = clamp(Math.max(anchor, at), start + minimum, Math.min(duration, start + maximum));
    return { start, end };
  }

  function timeAt(clientX: number): number {
    const bounds = waveform.current?.getBoundingClientRect();
    return bounds && bounds.width > 0 ? clamp((clientX - bounds.left) / bounds.width * duration, 0, duration) : 0;
  }

  function startDrag(event: PointerEvent<HTMLElement>, mode: Drag['mode']) {
    if (busy || duration <= 0 || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (mode !== 'new') event.currentTarget.focus();
    drag.current = { pointerId: event.pointerId, mode, anchor: timeAt(event.clientX), clientX: event.clientX, selection };
    waveform.current?.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || busy) return;
    if (current.mode === 'new' && Math.abs(event.clientX - current.clientX) < 3) return;
    const at = timeAt(event.clientX);
    setSelection(current.mode === 'new' ? newSelection(current.anchor, at) : edgeSelection(current.mode, at, current.selection));
  }

  function finishDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (waveform.current?.hasPointerCapture(event.pointerId)) waveform.current.releasePointerCapture(event.pointerId);
    if (busy) return;
    const at = timeAt(event.clientX);
    const next = current.mode === 'new'
      ? Math.abs(event.clientX - current.clientX) < 3 ? around(at, duration, minimum, maximum) : newSelection(current.anchor, at)
      : edgeSelection(current.mode, at, current.selection);
    setSelection(next);
    onSeek(current.mode === 'end' ? next.end : next.start);
  }

  function adjustEdge(edge: Edge, value: number) {
    if (busy || !Number.isFinite(value)) return;
    setSelection(current => edgeSelection(edge, value, current));
  }

  function edgeKey(event: KeyboardEvent<HTMLButtonElement>, edge: Edge) {
    if (busy) return;
    const current = selection[edge];
    const step = event.altKey ? 0.01 : event.shiftKey ? 1 : 0.1;
    let value: number;
    switch (event.key) {
      case 'ArrowLeft': case 'ArrowDown': value = current - step; break;
      case 'ArrowRight': case 'ArrowUp': value = current + step; break;
      case 'PageDown': value = current - 1; break;
      case 'PageUp': value = current + 1; break;
      case 'Home': value = edge === 'start' ? Math.max(0, selection.end - maximum) : selection.start + minimum; break;
      case 'End': value = edge === 'start' ? selection.end - minimum : Math.min(duration, selection.start + maximum); break;
      default: return;
    }
    event.preventDefault();
    const next = edgeSelection(edge, value, selection);
    setSelection(next);
    onSeek(next[edge]);
  }

  function applyRecommendation(autoSubmit = false) {
    if (!rec || busy) return;
    const next = {
      start: clamp(rec.startSeconds, 0, Math.max(0, duration - minimum)),
      end: clamp(rec.endSeconds, minimum, duration),
    };
    setSelection(next);
    setInstruction(rec.instruction);
    onSeek(next.start);
    if (autoSubmit && !unavailable && !recoveryAvailable) {
      onSubmit({ startSeconds: next.start, endSeconds: next.end, instruction: rec.instruction });
    }
  }

  return <section className="music-region-editor" aria-labelledby={`${componentId}-heading`} aria-busy={busy}>
    <div className="music-region-heading">
      <div><Scissors size={18} /><h3 id={`${componentId}-heading`}>{isSuno ? '苏诺局部调整' : '局部修改'} <span>· 纯音乐</span></h3></div>
      <span className="music-region-duration">
        已选 {selectedSpan.toFixed(1)} 秒{isSuno ? '（需 10–60 秒）' : ''}
      </span>
    </div>
    <p className="music-region-intro">
      {isSuno
        ? '框选 10–60 秒需要重塑高潮或过渡的片段，选择器乐间奏并调整风格；未选部分保持原样。'
        : '选一段，写下想怎么改。其他部分保留，衔接在选区内完成。'}
    </p>

    {climaxReport && rec && (
      <div className="notice" style={{ marginBottom: 12 }}>
        <Sparkles size={16} />
        <div style={{ flex: 1 }}>
          <strong>
            {climaxReport.needsLocalAdjustment
              ? `检测到高潮/起伏偏差（匹配度 ${Math.round(climaxReport.overallAgreement * 100)}%）`
              : `画面高潮契合度 ${Math.round(climaxReport.overallAgreement * 100)}%`}
          </strong>
          <p style={{ margin: '4px 0 8px' }}>{climaxReport.reason}</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="button small secondary"
              disabled={busy}
              onClick={() => applyRecommendation(false)}
            >
              定位建议区间（{rec.startSeconds.toFixed(1)}s–{rec.endSeconds.toFixed(1)}s · {rec.presetLabel}）
            </button>
            {climaxReport.needsLocalAdjustment && onConformSections && (
              <button
                type="button"
                className="button small secondary"
                disabled={busy}
                onClick={() => onConformSections(false)}
              >
                <Scissors size={14} />
                生成段落对位剪辑草稿（待核对）
              </button>
            )}
            {climaxReport.needsLocalAdjustment && !unavailable && !recoveryAvailable && (
              <button
                type="button"
                className="button small primary"
                disabled={busy}
                onClick={() => applyRecommendation(true)}
              >
                <WandSparkles size={14} />一键按画面高潮局部调整
              </button>
            )}
          </div>
        </div>
      </div>
    )}

    <div className="music-region-ruler" aria-hidden="true">{Array.from({ length: 5 }, (_, index) => <span key={index}>{clock(duration * index / 4)}</span>)}</div>
    <div ref={waveform} className={`music-region-waveform${busy ? ' is-busy' : ''}`}
      aria-label="拖动波形选择修改片段，或用下方时间字段精确选择"
      onPointerDown={event => startDrag(event, 'new')} onPointerMove={moveDrag} onPointerUp={finishDrag}
      onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}>
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
        <defs><clipPath id={clipId}><rect x={left * 10} y="0" width={width * 10} height="100" /></clipPath></defs>
        <line x1="0" x2="1000" y1="50" y2="50" className="music-region-baseline" />
        <g className="music-region-peaks">{peaks.map((peak, index) => {
          const height = Math.max(2, clamp(Number.isFinite(peak) ? peak : 0, 0, 1) * 76);
          return <rect key={index} x={index / peaks.length * 1000} y={50 - height / 2} width={Math.max(1, 1000 / peaks.length - 1.5)} height={height} rx="1" />;
        })}</g>
        <g className="music-region-selected-peaks" clipPath={`url(#${clipId})`}>{peaks.map((peak, index) => {
          const height = Math.max(2, clamp(Number.isFinite(peak) ? peak : 0, 0, 1) * 76);
          return <rect key={index} x={index / peaks.length * 1000} y={50 - height / 2} width={Math.max(1, 1000 / peaks.length - 1.5)} height={height} rx="1" />;
        })}</g>
      </svg>
      <div className="music-region-selection" style={{ left: `${left}%`, width: `${width}%` }} aria-hidden="true" />
      <div className="music-region-playhead" style={{ left: `${playhead}%` }} aria-hidden="true" />
      {(['start', 'end'] as const).map(edge => <button key={edge} type="button" className={`music-region-handle music-region-handle-${edge}`}
        style={{ left: `${duration > 0 ? selection[edge] / duration * 100 : 0}%` }}
        role="slider" aria-label={edge === 'start' ? '修改选区开始时间' : '修改选区结束时间'}
        aria-orientation="horizontal" aria-valuemin={edge === 'start' ? Math.max(0, selection.end - maximum) : selection.start + minimum}
        aria-valuemax={edge === 'start' ? selection.end - minimum : Math.min(duration, selection.start + maximum)} aria-valuenow={selection[edge]}
        aria-valuetext={`${selection[edge].toFixed(2)} 秒`} disabled={busy || duration <= 0}
        title={`${edge === 'start' ? '开始' : '结束'} ${clock(selection[edge])}，可拖动或用方向键调整`}
        onPointerDown={event => startDrag(event, edge)} onKeyDown={event => edgeKey(event, edge)}>
        <GripVertical size={12} />
      </button>)}
    </div>

    <form noValidate onSubmit={event => {
      event.preventDefault();
      if (!submitDisabled) onSubmit({ startSeconds: selection.start, endSeconds: selection.end, instruction: instruction.trim() });
    }}>
      <div className="music-region-controls">
        <div className="music-region-times">
          <label htmlFor={`${componentId}-start`}>开始 <span><input id={`${componentId}-start`} type="number" min={Math.max(0, selection.end - maximum)} max={Math.max(0, selection.end - minimum)} step="0.1"
            value={Number(selection.start.toFixed(2))} onChange={event => adjustEdge('start', Number(event.target.value))} disabled={busy || duration <= 0} />秒</span></label>
          <span className="music-region-range-dash" aria-hidden="true">—</span>
          <label htmlFor={`${componentId}-end`}>结束 <span><input id={`${componentId}-end`} type="number" min={selection.start + minimum} max={Math.min(duration, selection.start + maximum)} step="0.1"
            value={Number(selection.end.toFixed(2))} onChange={event => adjustEdge('end', Number(event.target.value))} disabled={busy || duration <= 0} />秒</span></label>
        </div>
        <div className="music-region-preview-actions">
          <button type="button" className="button small ghost" onClick={() => {
            const next = around(Number.isFinite(currentTime) ? currentTime : 0, duration, minimum, maximum); setSelection(next); onSeek(next.start);
          }} disabled={busy || duration <= 0}>选当前位置附近</button>
          <button type="button" className="button small secondary" onClick={() => onPreview(selection.start, selection.end)} disabled={busy || duration <= 0}><Play size={14} />试听选区</button>
        </div>
      </div>

      {isSuno && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {SUNO_INSTRUMENTAL_BREAK_PRESETS.slice(0, 10).map(preset => (
            <button
              key={preset.tag}
              type="button"
              className="button small ghost"
              disabled={busy}
              onClick={() => {
                setInstruction(prev => {
                  const base = prev.trim();
                  return base
                    ? `${base.replace(/\[Instrumental Break:[^\]]+\]/g, '').trim()} ${preset.tag}`.trim()
                    : `将 ${selection.start.toFixed(1)}s–${selection.end.toFixed(1)}s 调整为高能量纯器乐段落（${preset.label}） ${preset.tag}`;
                });
              }}
            >
              【{preset.label}】
            </button>
          ))}
        </div>
      )}

      <label className="music-region-instruction" htmlFor={`${componentId}-instruction`}>这一段想怎么改？
        <textarea id={`${componentId}-instruction`} value={instruction} rows={3} disabled={busy}
          placeholder={isSuno
            ? '例如：这段是画面决战高潮，加强战鼓与管弦铜管爆发力，契合画面踩点。'
            : '例如：鼓点收一点，旋律更温柔，结尾自然接回原曲。'}
          onChange={event => setInstruction(event.target.value)} />
      </label>
      {unavailable && <p className="music-region-message"><Info size={14} /><span>{unavailable}</span></p>}
      {(busy || status) && <div className="music-region-status" role="status" aria-live="polite">
        {busy ? <LoaderCircle size={15} className="spin" /> : <Music2 size={15} />}<span>{status || '正在重新生成选区…'}</span>
        {normalizedProgress !== undefined && <b>{Math.round(normalizedProgress)}%</b>}
      </div>}
      {busy && normalizedProgress !== undefined && <div className="music-region-progress" role="progressbar" aria-label="局部修改进度" aria-valuenow={Math.round(normalizedProgress)} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${normalizedProgress}%` }} />
      </div>}
      <div className="music-region-footer">
        <span>原版会保留，可随时切回。</span>
        <div>{recoveryAvailable && onRecover && <button type="button" className="button secondary" onClick={onRecover} disabled={busy}><RotateCcw size={15} />找回局部修改任务</button>}
          <button type="submit" className="button primary music-region-submit" disabled={submitDisabled}>{busy ? <LoaderCircle size={17} className="spin" /> : <WandSparkles size={17} />}{busy ? '正在修改选区' : '重新生成选区'}</button></div>
      </div>
    </form>
  </section>;
}
