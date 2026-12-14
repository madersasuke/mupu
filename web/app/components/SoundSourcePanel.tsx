"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpDown,
  AudioLines,
  Check,
  Film,
  Headphones,
  Info,
  Layers3,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  ScanLine,
  ShieldCheck,
  SlidersHorizontal,
  Target,
  Volume2,
  VolumeX,
  Waves,
  X,
} from "lucide-react";
import {
  analyzeMotionSource,
  renderSoundSource,
  type MotionAnalysis,
  type SoundSourceMode,
} from "@/lib/sound-source";
import { audioBufferToWav, waveformPeaks } from "@/lib/score-engine";
import { downloadBlob } from "@/lib/export-media";
import { exportMp3 } from "@/lib/mp3-export";
import "../source-panel.css";

export type SoundSourceResult = {
  analysis: MotionAnalysis;
  mode: SoundSourceMode;
  buffer: AudioBuffer;
  blob: Blob;
};

export type SoundSourcePanelProps = {
  videoUrl: string;
  videoName: string;
  getFile: () => Promise<File>;
  onUse: (result: SoundSourceResult) => Promise<void>;
  onClose: () => void;
  initialResult?: SoundSourceResult;
};

type Job = "analyze" | "render" | "mp3" | "transfer";
type RenderedSource = SoundSourceResult & {
  intensity: number | null;
  peaks: number[];
};

const MODES = [
  { id: "ambient" as const, title: "氛围源码", description: "滤波噪声随画面起伏", icon: Waves },
  { id: "granular" as const, title: "颗粒源码", description: "短促颗粒跟随动作爆发", icon: Activity },
  { id: "mixed" as const, title: "混合源码", description: "颗粒 60% · 氛围 40%", icon: Layers3 },
];

const JOB_LABELS: Record<Job, string> = {
  analyze: "正在采样分析画面",
  render: "正在渲染声音源码",
  mp3: "正在编码 MP3",
  transfer: "正在带回配乐工作台",
};

const PLOT_WIDTH = 640;
const PLOT_HEIGHT = 184;
const PLOT_PAD = 12;

function clamp(value: number, low: number, high: number) {
  return Math.min(high, Math.max(low, value));
}

function timeLabel(value: number, precise = false) {
  const time = Math.max(0, Number.isFinite(value) ? value : 0);
  const minutes = String(Math.floor(time / 60)).padStart(2, "0");
  const seconds = precise
    ? (time % 60).toFixed(1).padStart(4, "0")
    : String(Math.floor(time % 60)).padStart(2, "0");
  return minutes + ":" + seconds;
}

function fileBase(name: string) {
  return name.replace(/\.[a-z0-9]{1,8}$/i, "").replace(/[<>:"/\\|?*]/g, "-").trim().slice(0, 72) || "视频";
}

function motionPath(analysis: MotionAnalysis, field: "upper" | "lower" | "speed") {
  const duration = Math.max(0.001, analysis.duration);
  return analysis.samples.map((sample, index) => {
    const x = PLOT_PAD + clamp(sample.time / duration, 0, 1) * (PLOT_WIDTH - PLOT_PAD * 2);
    const y = PLOT_PAD + (1 - clamp(sample[field], 0, 1)) * (PLOT_HEIGHT - PLOT_PAD * 2);
    return (index ? "L" : "M") + x.toFixed(2) + " " + y.toFixed(2);
  }).join(" ");
}

function sampleAt(analysis: MotionAnalysis | null, time: number) {
  if (!analysis?.samples.length) return undefined;
  let low = 0;
  let high = analysis.samples.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (analysis.samples[middle].time <= time) low = middle;
    else high = middle - 1;
  }
  return analysis.samples[low];
}

/** A different video owns a different set of jobs, playback elements and URLs. */
export default function SoundSourcePanel(props: SoundSourcePanelProps) {
  return <SoundSourcePanelContent key={props.videoUrl} {...props} />;
}

function SoundSourcePanelContent({
  videoUrl,
  videoName,
  getFile,
  onUse,
  onClose,
  initialResult,
}: SoundSourcePanelProps) {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const operationRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(false);
  const onCloseRef = useRef(onClose);

  const [analysis, setAnalysis] = useState<MotionAnalysis | null>(() => initialResult?.analysis ?? null);
  const [mode, setMode] = useState<SoundSourceMode>(() => initialResult?.mode ?? "ambient");
  const [fps, setFps] = useState<12 | 24>(() => initialResult?.analysis.fps === 24 ? 24 : 12);
  const [intensity, setIntensity] = useState(70);
  const [intensityChanged, setIntensityChanged] = useState(false);
  const [bitrate, setBitrate] = useState<128 | 192 | 320>(192);
  const [rendered, setRendered] = useState<RenderedSource | null>(() => initialResult ? {
    ...initialResult,
    intensity: null,
    peaks: waveformPeaks(initialResult.buffer, 180),
  } : null);
  const [job, setJob] = useState<Job | null>(null);
  const [progress, setProgress] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(() =>
    initialResult ? "已恢复本次会话的声音源码，可继续试听或导出。" : null);
  const [metadata, setMetadata] = useState({ duration: 0, width: 0, height: 0 });
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [originalMuted, setOriginalMuted] = useState(true);
  const [previewVolume, setPreviewVolume] = useState(70);

  const busy = job !== null;
  const analysisReady = analysis !== null && analysis.fps === fps;
  const intensityMatches = rendered !== null && (
    rendered.intensity === null ? !intensityChanged : rendered.intensity === intensity
  );
  const currentRender = rendered !== null && analysisReady &&
    rendered.analysis === analysis && rendered.mode === mode && intensityMatches ? rendered : null;
  const staleRender = rendered !== null && currentRender === null;
  const duration = currentRender?.buffer.duration || analysis?.duration || metadata.duration;
  const safeTime = clamp(currentTime, 0, duration || 0);
  const currentSample = sampleAt(analysis, safeTime);
  const activeMode = MODES.find((item) => item.id === mode)!;
  const plot = useMemo(() => analysis ? {
    upper: motionPath(analysis, "upper"),
    lower: motionPath(analysis, "lower"),
    speed: motionPath(analysis, "speed"),
  } : null, [analysis]);
  const cursorX = PLOT_PAD + (duration ? safeTime / duration : 0) * (PLOT_WIDTH - PLOT_PAD * 2);

  const stopPreview = useCallback(() => {
    videoRef.current?.pause();
    audioRef.current?.pause();
    setPlaying(false);
  }, []);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    mountedRef.current = true;
    const panel = panelRef.current;
    const video = videoRef.current;
    const audio = audioRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus({ preventScroll: true });

    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        operationRef.current?.abort();
        video?.pause();
        audio?.pause();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex="0"]',
      )).filter((element) => element.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    panel?.addEventListener("keydown", handleKey);
    return () => {
      mountedRef.current = false;
      operationRef.current?.abort();
      panel?.removeEventListener("keydown", handleKey);
      video?.pause();
      audio?.pause();
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  // Audio URLs are created only for a result that matches the current settings.
  // This effect also restores an initialResult without creating URLs during SSR.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentRender) return;
    const url = URL.createObjectURL(currentRender.blob);
    audio.src = url;
    audio.load();
    return () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
    };
  }, [currentRender]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = previewVolume / 100;
  }, [previewVolume]);

  // The video is the playback clock. Correction uses media time, never wall time.
  useEffect(() => {
    if (!playing) return;
    const video = videoRef.current;
    const audio = audioRef.current;
    let frame = 0;
    let lastPaint = -100;
    const tick = (now: number) => {
      if (!video || video.paused) return;
      if (now - lastPaint >= 65) {
        setCurrentTime(video.currentTime);
        lastPaint = now;
      }
      if (currentRender && audio && audio.readyState >= 2 && !video.seeking) {
        if (video.currentTime >= currentRender.buffer.duration) {
          video.pause();
          audio.pause();
          setCurrentTime(currentRender.buffer.duration);
          return;
        }
        if (!audio.seeking && Math.abs(audio.currentTime - video.currentTime) > 0.18) {
          audio.currentTime = Math.min(video.currentTime, currentRender.buffer.duration);
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, currentRender]);

  function closePanel() {
    operationRef.current?.abort();
    stopPreview();
    onCloseRef.current();
  }

  function startJob(next: Job) {
    if (operationRef.current) return null;
    const controller = new AbortController();
    operationRef.current = controller;
    stopPreview();
    setError(null);
    setNotice(null);
    setCancelling(false);
    setProgress(0);
    setJob(next);
    return controller;
  }

  function isActive(controller: AbortController) {
    return mountedRef.current && operationRef.current === controller && !controller.signal.aborted;
  }

  function reportProgress(controller: AbortController, value: number) {
    if (isActive(controller) && Number.isFinite(value)) setProgress(clamp(value, 0, 100));
  }

  function finishJob(controller: AbortController) {
    if (operationRef.current !== controller) return;
    operationRef.current = null;
    if (mountedRef.current) {
      setJob(null);
      setCancelling(false);
    }
  }

  function reportError(controller: AbortController, caught: unknown) {
    if (!mountedRef.current || operationRef.current !== controller) return;
    if (controller.signal.aborted || (caught instanceof Error && caught.name === "AbortError")) {
      setNotice("已取消本次处理。");
    } else {
      setError(caught instanceof Error && caught.message
        ? caught.message
        : "处理没有完成，请重试，或返回工作台换用其他视频。");
    }
  }

  async function analyze() {
    const controller = startJob("analyze");
    if (!controller) return;
    try {
      const file = await getFile();
      if (!isActive(controller)) return;
      const next = await analyzeMotionSource(
        file,
        (value) => reportProgress(controller, value),
        controller.signal,
        { fps },
      );
      if (!isActive(controller)) return;
      setAnalysis(next);
      setNotice("已分析 " + next.sampledFrames + " 个画面样本。选择源码形态后即可生成音轨。");
    } catch (caught) {
      reportError(controller, caught);
    } finally {
      finishJob(controller);
    }
  }

  async function generate() {
    if (!analysis || !analysisReady) return;
    const controller = startJob("render");
    if (!controller) return;
    try {
      const buffer = await renderSoundSource(
        analysis,
        { mode, intensity, seed: 2304 },
        (value) => reportProgress(controller, value),
        controller.signal,
      );
      if (!isActive(controller)) return;
      const blob = audioBufferToWav(buffer);
      const peaks = waveformPeaks(buffer, 180);
      if (!isActive(controller)) return;
      setRendered({ analysis, mode, intensity, buffer, blob, peaks });
      setNotice("声音源码已生成，可与画面同步试听，或导出到剪辑软件。");
    } catch (caught) {
      reportError(controller, caught);
    } finally {
      finishJob(controller);
    }
  }

  function downloadWav() {
    if (!currentRender || busy) return;
    try {
      downloadBlob(currentRender.blob, fileBase(videoName) + "-" + activeMode.title + ".wav");
      setError(null);
      setNotice("WAV 已开始下载。");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "WAV 下载未能启动，请重试。");
    }
  }

  async function downloadMp3() {
    if (!currentRender) return;
    const controller = startJob("mp3");
    if (!controller) return;
    try {
      const blob = await exportMp3(
        currentRender.buffer,
        bitrate,
        (value) => reportProgress(controller, value),
        controller.signal,
      );
      if (!isActive(controller)) return;
      downloadBlob(blob, fileBase(videoName) + "-" + activeMode.title + "-" + bitrate + "kbps.mp3");
      setNotice("MP3 已开始下载。");
    } catch (caught) {
      reportError(controller, caught);
    } finally {
      finishJob(controller);
    }
  }

  async function sendSourceToWorkspace() {
    if (!currentRender) return;
    const controller = startJob("transfer");
    if (!controller) return;
    try {
      await onUse({
        analysis: currentRender.analysis,
        mode: currentRender.mode,
        buffer: currentRender.buffer,
        blob: currentRender.blob,
      });
      if (isActive(controller)) setNotice("声音源码已带回配乐工作台。");
    } catch (caught) {
      reportError(controller, caught);
    } finally {
      finishJob(controller);
    }
  }

  function cancelJob() {
    if (!operationRef.current || job === "transfer") return;
    setCancelling(true);
    operationRef.current.abort();
  }

  function playbackError(caught: unknown) {
    if (!mountedRef.current || (caught instanceof Error && caught.name === "AbortError")) return;
    stopPreview();
    setError("同步试听未能启动，请再次点击播放；若仍无声音，请重新生成音轨。");
  }

  function syncAudio(shouldPlay: boolean) {
    const video = videoRef.current;
    const audio = audioRef.current;
    if (!video || !audio || !currentRender) return;
    audio.playbackRate = video.playbackRate;
    if (audio.readyState > 0) {
      audio.currentTime = clamp(video.currentTime, 0, currentRender.buffer.duration);
    }
    if (shouldPlay && audio.paused) return audio.play();
    if (!shouldPlay) audio.pause();
  }

  function togglePlayback() {
    const video = videoRef.current;
    if (!video || busy || !duration) return;
    if (!video.paused) {
      stopPreview();
      return;
    }
    setError(null);
    if (video.currentTime >= duration - 0.04) video.currentTime = 0;
    try {
      const videoPlay = video.play();
      const audioPlay = syncAudio(true);
      void Promise.all([videoPlay, audioPlay]).catch(playbackError);
    } catch (caught) {
      playbackError(caught);
    }
  }

  function seekTo(value: number) {
    const video = videoRef.current;
    if (!video || !duration || busy) return;
    const time = clamp(value, 0, duration);
    audioRef.current?.pause();
    try {
      video.currentTime = time;
      setCurrentTime(time);
      if (audioRef.current && currentRender && audioRef.current.readyState > 0) {
        audioRef.current.currentTime = clamp(time, 0, currentRender.buffer.duration);
      }
    } catch {
      setError("视频还未准备好定位，请稍候再试。");
    }
  }

  function resumeAudioWithVideo() {
    if (busy) {
      videoRef.current?.pause();
      return;
    }
    setPlaying(true);
    try {
      void syncAudio(true)?.catch(playbackError);
    } catch (caught) {
      playbackError(caught);
    }
  }

  const exportDisabled = !currentRender || busy;

  return (
    <div
      className="source-panel"
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={id + "-title"}
      aria-describedby={id + "-intro"}
    >
      <header className="source-topbar">
        <div className="source-brand">
          <span className="source-brand-icon"><AudioLines size={22} strokeWidth={1.7} /></span>
          <span><strong>声音源码</strong><small>VIDEO TO SOUND</small></span>
        </div>
        <span className="source-private"><ShieldCheck size={14} /> 本地处理</span>
        <button className="source-icon-button source-close" ref={closeRef} onClick={closePanel} type="button" aria-label="关闭声音源码面板">
          <X size={20} />
        </button>
      </header>

      <div className="source-body">
        <section className="source-hero">
          <span className="source-eyebrow"><span /> 画面动态 · 驱动声音</span>
          <h2 id={id + "-title"}>视频声音源码提取器</h2>
          <p id={id + "-intro"}>把画面的起伏、晃动与冲击，转成随时间变化的噪声参考。<br className="source-desktop-break" />先听见动作，再带回工作台继续配乐。</p>
        </section>

        <div className="source-grid">
          <div className="source-column">
            <section className="source-card source-video-card" aria-labelledby={id + "-video-title"}>
              <div className="source-card-heading">
                <h3 id={id + "-video-title"}><span className="source-step">01</span> 原始画面</h3>
                <span className="source-pill"><Film size={12} /> {timeLabel(metadata.duration || analysis?.duration || 0)}</span>
              </div>
              <div className="source-video-stage">
                <video
                  className="source-video"
                  ref={videoRef}
                  src={videoUrl}
                  playsInline
                  controls={!busy}
                  muted={originalMuted}
                  preload="metadata"
                  aria-label={"原始视频：" + videoName}
                  onLoadedMetadata={(event) => {
                    const video = event.currentTarget;
                    setMetadata({
                      duration: Number.isFinite(video.duration) ? video.duration : 0,
                      width: video.videoWidth,
                      height: video.videoHeight,
                    });
                  }}
                  onPlay={resumeAudioWithVideo}
                  onPlaying={resumeAudioWithVideo}
                  onPause={() => { audioRef.current?.pause(); setPlaying(false); }}
                  onWaiting={() => audioRef.current?.pause()}
                  onSeeking={() => audioRef.current?.pause()}
                  onSeeked={() => {
                    if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
                    try {
                      void syncAudio(!videoRef.current?.paused)?.catch(playbackError);
                    } catch (caught) {
                      playbackError(caught);
                    }
                  }}
                  onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
                  onRateChange={() => {
                    if (videoRef.current && audioRef.current) audioRef.current.playbackRate = videoRef.current.playbackRate;
                  }}
                  onVolumeChange={(event) => setOriginalMuted(event.currentTarget.muted)}
                  onEnded={stopPreview}
                  onError={() => setError("浏览器无法读取这个视频，请返回工作台换用可播放的 MP4 或 WebM 文件。")}
                />
              </div>
              <div className="source-file-row">
                <span className="source-file-name" title={videoName}>{videoName}</span>
                {!!metadata.width && <span>{metadata.width} × {metadata.height}</span>}
              </div>
              <div className="source-transport">
                <button className="source-icon-button" type="button" onClick={() => seekTo(0)} disabled={!duration || busy} aria-label="回到视频开头">
                  <RotateCcw size={16} />
                </button>
                <button className="source-play-button" type="button" onClick={togglePlayback} disabled={!duration || busy}>
                  {playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
                  {playing ? "暂停" : currentRender ? "同步试听" : "预览画面"}
                </button>
                <span className="source-time">{timeLabel(safeTime, true)} <em>/ {timeLabel(duration)}</em></span>
                <button
                  className="source-icon-button source-mute"
                  type="button"
                  disabled={busy}
                  onClick={() => setOriginalMuted((value) => !value)}
                  aria-label={originalMuted ? "打开原片声音" : "静音原片声音"}
                  aria-pressed={!originalMuted}
                  title={originalMuted ? "原片已静音" : "原片声音已打开"}
                >
                  {originalMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                </button>
              </div>
              <input
                className="source-range source-video-range"
                type="range"
                min={0}
                max={duration || 1}
                step={0.01}
                value={safeTime}
                disabled={!duration || busy}
                aria-label="视频播放位置"
                aria-valuetext={timeLabel(safeTime, true) + "，共 " + timeLabel(duration)}
                onChange={(event) => seekTo(Number(event.target.value))}
              />
              <p className="source-small-note"><Headphones size={13} /> {currentRender ? "画面与源码同步播放；原片声音可单独开关。" : "原片默认静音；生成源码后可与画面同步试听。"}</p>
            </section>

            <section className="source-card source-mapping-card" aria-labelledby={id + "-mapping-title"}>
              <div className="source-card-heading">
                <h3 id={id + "-mapping-title"}>声音如何跟随画面</h3>
                <span className="source-subtle-label">运动 → 声音</span>
              </div>
              <div className="source-mapping">
                <span className="source-mapping-icon"><ArrowUpDown size={17} /></span>
                <div><strong>上下运动 <ArrowRight size={12} /> 频率起伏</strong><p>运动方向改变滤波频率，让声音随动作抬升、下沉。</p></div>
              </div>
              <div className="source-mapping">
                <span className="source-mapping-icon"><Layers3 size={17} /></span>
                <div><strong>区域运动 <ArrowRight size={12} /> 声层叠加</strong><p>上半区与下半区分别驱动声音，保留画面的层次。</p></div>
              </div>
              <div className="source-mapping">
                <span className="source-mapping-icon"><Activity size={17} /></span>
                <div><strong>动作强弱 <ArrowRight size={12} /> 音量与颗粒</strong><p>运动越明显，声音越突出；安静画面留下呼吸空间。</p></div>
              </div>
              <div className="source-honesty-note">
                <Info size={15} />
                <p>本地运动分析会受运镜、剪切与光线变化影响。人物情绪仍需 AI 理解或人工确认。</p>
              </div>
            </section>
          </div>

          <div className="source-column">
            <section className="source-card source-analysis-card" aria-labelledby={id + "-analysis-title"}>
              <div className="source-card-heading">
                <h3 id={id + "-analysis-title"}><span className="source-step">02</span> 视频运动声纹</h3>
                {analysis && <span className="source-pill source-pill-success"><Check size={12} /> {analysis.sampledFrames} 个样本</span>}
              </div>
              <div className="source-legend" aria-label="运动强度图例，量程零到百分之百">
                <span><i className="source-dot-upper" /> 上半区 <b>{currentSample ? Math.round(currentSample.upper * 100) + "%" : "—"}</b></span>
                <span><i className="source-dot-lower" /> 下半区 <b>{currentSample ? Math.round(currentSample.lower * 100) + "%" : "—"}</b></span>
                <span><i className="source-dot-speed" /> 速度 <b>{currentSample ? Math.round(currentSample.speed * 100) + "%" : "—"}</b></span>
              </div>
              <div className={"source-chart" + (analysis && !analysisReady ? " source-chart-stale" : "")}>
                <svg className="source-motion-svg" viewBox={"0 0 " + PLOT_WIDTH + " " + PLOT_HEIGHT} aria-hidden="true" focusable="false">
                  <defs>
                    <linearGradient id={id + "-fill"} x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="#9565df" stopOpacity=".2" />
                      <stop offset="100%" stopColor="#9565df" stopOpacity=".01" />
                    </linearGradient>
                  </defs>
                  {[0, 0.25, 0.5, 0.75, 1].map((fraction) => <line
                    key={fraction}
                    x1={PLOT_PAD}
                    x2={PLOT_WIDTH - PLOT_PAD}
                    y1={PLOT_PAD + fraction * (PLOT_HEIGHT - PLOT_PAD * 2)}
                    y2={PLOT_PAD + fraction * (PLOT_HEIGHT - PLOT_PAD * 2)}
                    stroke="#e8e2f0"
                    strokeWidth="1"
                  />)}
                  {plot && analysis && <>
                    {analysis.hitPoints.map((point, index) => {
                      const x = PLOT_PAD + clamp(point / analysis.duration, 0, 1) * (PLOT_WIDTH - PLOT_PAD * 2);
                      return <line key={index} x1={x} x2={x} y1={PLOT_PAD} y2={PLOT_HEIGHT - PLOT_PAD} stroke="#d9cbed" strokeDasharray="3 5" strokeWidth=".8" />;
                    })}
                    {plot.upper && <path d={plot.upper + " L" + (PLOT_WIDTH - PLOT_PAD) + " " + (PLOT_HEIGHT - PLOT_PAD) + " L" + PLOT_PAD + " " + (PLOT_HEIGHT - PLOT_PAD) + " Z"} fill={"url(#" + id + "-fill)"} />}
                    <path d={plot.speed} fill="none" stroke="#67627a" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                    <path d={plot.lower} fill="none" stroke="#b9a3d2" strokeWidth="1.8" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                    <path d={plot.upper} fill="none" stroke="#8050c4" strokeWidth="1.8" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                    <line x1={cursorX} x2={cursorX} y1="3" y2={PLOT_HEIGHT - 3} stroke="#7543bc" strokeWidth="1.3" />
                    <circle cx={cursorX} cy="5" r="3.5" fill="#7543bc" />
                  </>}
                </svg>
                {!analysis && <div className="source-chart-empty"><ScanLine size={28} strokeWidth={1.35} /><strong>等画面开始说话</strong><span>分析后显示真实采样的运动曲线</span></div>}
                <input
                  className="source-chart-scrubber"
                  type="range"
                  min={0}
                  max={duration || 1}
                  step={1 / fps}
                  value={safeTime}
                  disabled={!analysis || !duration || busy}
                  aria-label="在运动声纹图中定位视频时间"
                  aria-valuetext={timeLabel(safeTime, true)}
                  onChange={(event) => seekTo(Number(event.target.value))}
                />
              </div>
              <div className="source-chart-axis"><span>00:00</span><span>{analysis ? "点击图谱定位 · 方向键可微调" : "统一量程 0–100%"}</span><span>{timeLabel(analysis?.duration || metadata.duration)}</span></div>
              {analysis && <div className="source-hit-row">
                <span><Target size={12} /> {analysis.hitPoints.length} 个运动峰候选</span>
                <div className="source-hit-chips">
                  {analysis.hitPoints.slice(0, 5).map((point, index) => <button key={index} type="button" disabled={busy} onClick={() => seekTo(point)} aria-label={"定位运动峰 " + timeLabel(point, true)}>{timeLabel(point, true)}</button>)}
                  {analysis.hitPoints.length > 5 && <small>+{analysis.hitPoints.length - 5}</small>}
                </div>
              </div>}
              <div className="source-analysis-settings">
                <div className="source-setting-heading"><label htmlFor={id + "-fps"}>采样密度</label><span>{fps === 24 ? "更细 · 处理更久" : "较快 · 适合预览"}</span></div>
                <div className="source-analysis-actions">
                  <select id={id + "-fps"} className="source-select" value={fps} disabled={busy} onChange={(event) => { stopPreview(); setFps(Number(event.target.value) as 12 | 24); setNotice(null); }}>
                    <option value={12}>12 帧 / 秒</option>
                    <option value={24}>24 帧 / 秒</option>
                  </select>
                  <button className="source-button source-button-secondary" type="button" disabled={busy || !videoUrl} onClick={() => void analyze()}>
                    {job === "analyze" ? <LoaderCircle size={15} className="source-spin" /> : <ScanLine size={15} />}
                    {job === "analyze" ? "正在分析…" : analysis ? "重新分析画面" : "开始运动分析"}
                  </button>
                </div>
                <p className="source-sampling-note">按固定频率采样，不代表原始视频每一帧，也不包含 AI 情绪判断。</p>
                {analysis && !analysisReady && <p className="source-stale-note">采样密度已改变，请重新分析。上图为上次 {analysis.fps} 帧 / 秒的结果。</p>}
              </div>
            </section>

            <section className="source-card source-output-card" aria-labelledby={id + "-output-title"}>
              <div className="source-card-heading">
                <h3 id={id + "-output-title"}><span className="source-step">03</span> 源码形态与导出</h3>
                <span className="source-subtle-label">无旋律 · 无乐器采样</span>
              </div>
              <fieldset className="source-modes">
                <legend className="source-sr-only">选择声音源码形态</legend>
                {MODES.map((item) => {
                  const Icon = item.icon;
                  return <label className={"source-mode" + (mode === item.id ? " source-mode-active" : "") + (busy ? " source-mode-disabled" : "")} key={item.id}>
                    <input className="source-mode-radio" type="radio" name={id + "-mode"} value={item.id} checked={mode === item.id} disabled={busy} onChange={() => { stopPreview(); setMode(item.id); setNotice(null); }} />
                    <Icon size={19} strokeWidth={1.65} />
                    <strong>{item.title}{item.id === "mixed" && <small>6:4</small>}</strong>
                    <span>{item.description}</span>
                  </label>;
                })}
              </fieldset>
              <div className="source-intensity">
                <label htmlFor={id + "-intensity"}><SlidersHorizontal size={13} /> 源码强度</label>
                <input
                  id={id + "-intensity"}
                  className="source-range"
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={intensity}
                  disabled={busy}
                  onChange={(event) => { stopPreview(); setIntensity(Number(event.target.value)); setIntensityChanged(true); setNotice(null); }}
                />
                <output htmlFor={id + "-intensity"}>{intensity}%</output>
              </div>
              {currentRender?.intensity === null && <p className="source-restore-note">已恢复原音轨；强度滑块用于下一次生成。</p>}
              {intensity === 0 && <p className="source-stale-note">当前强度为 0，重新生成将得到静音音轨。</p>}

              <div className={"source-waveform-box" + (staleRender ? " source-waveform-stale" : "")}>
                {rendered ? <>
                  <div className="source-waveform-heading">
                    <span><AudioLines size={13} /> {staleRender ? "上次生成的音轨" : "声音源码已就绪"}</span>
                    <small>{MODES.find((item) => item.id === rendered.mode)?.title} · {timeLabel(rendered.buffer.duration)}</small>
                  </div>
                  <div className="source-audio-waveform">
                    <svg className="source-audio-svg" viewBox="0 0 720 64" preserveAspectRatio="none" role="img" aria-label="根据已生成音频采样值绘制的真实波形">
                      <line x1="0" x2="720" y1="32" y2="32" stroke="#ddd1ee" strokeWidth="1" />
                      {rendered.peaks.map((peak, index) => {
                        const height = clamp(peak, 0, 1) * 52;
                        return <line key={index} x1={index * 4 + 2} x2={index * 4 + 2} y1={32 - height / 2} y2={32 + height / 2} stroke={staleRender ? "#b5aabb" : "#9870d1"} strokeWidth="2.2" strokeLinecap="round" />;
                      })}
                      {currentRender && <line x1={safeTime / Math.max(0.001, duration) * 720} x2={safeTime / Math.max(0.001, duration) * 720} y1="0" y2="64" stroke="#61359b" strokeWidth="1.5" />}
                    </svg>
                  </div>
                  {staleRender ? <p className="source-stale-note">设置已变更，请重新生成后试听、导出或带回工作台。</p> : <div className="source-audio-controls">
                    <button className="source-text-button" type="button" onClick={togglePlayback} disabled={busy}>
                      {playing ? <Pause size={13} /> : <Play size={13} />} {playing ? "暂停试听" : "与画面同步试听"}
                    </button>
                    <label><Volume2 size={12} /><span className="source-sr-only">源码试听音量</span><input className="source-range" type="range" min={0} max={100} value={previewVolume} disabled={busy} onChange={(event) => setPreviewVolume(Number(event.target.value))} aria-label="源码试听音量" /><span>{previewVolume}%</span></label>
                  </div>}
                </> : <div className="source-waveform-empty"><AudioLines size={28} strokeWidth={1.4} /><strong>生成一条画面的声音参考</strong><span>{analysisReady ? "选择形态，点击下方按钮开始渲染" : "先完成画面分析，再生成可试听音轨"}</span></div>}
              </div>

              <button className="source-button source-button-primary source-generate" type="button" disabled={!analysisReady || busy} onClick={() => void generate()}>
                {job === "render" ? <LoaderCircle size={17} className="source-spin" /> : <Waves size={17} />}
                {job === "render" ? "正在生成声音源码…" : rendered ? "重新生成声音源码" : "生成声音源码"}
              </button>
              <div className="source-export-row">
                <button className="source-button source-button-secondary" type="button" onClick={downloadWav} disabled={exportDisabled}><ArrowDownToLine size={14} /> 导出 WAV</button>
                <div className="source-mp3-control">
                  <select className="source-select" aria-label="MP3 导出码率" value={bitrate} disabled={busy} onChange={(event) => setBitrate(Number(event.target.value) as 128 | 192 | 320)}>
                    <option value={128}>128 kbps</option>
                    <option value={192}>192 kbps</option>
                    <option value={320}>320 kbps</option>
                  </select>
                  <button className="source-button source-button-secondary" type="button" onClick={() => void downloadMp3()} disabled={exportDisabled}>
                    {job === "mp3" ? <LoaderCircle size={14} className="source-spin" /> : <ArrowDownToLine size={14} />}
                    {job === "mp3" ? "编码中…" : "导出 MP3"}
                  </button>
                </div>
              </div>
              <p className="source-export-note">WAV 可直接下载；MP3 需要额外编码，长音轨会耗时更久。</p>
              <button className="source-button source-use-button" type="button" onClick={() => void sendSourceToWorkspace()} disabled={exportDisabled}>
                {job === "transfer" ? <LoaderCircle size={16} className="source-spin" /> : <Layers3 size={16} />}
                {job === "transfer" ? "正在带回工作台…" : "带回配乐工作台"}
                <ArrowRight size={15} />
              </button>
            </section>
          </div>
        </div>

        {job && <div className="source-job" role="status" aria-live="polite">
          <div className="source-job-heading">
            <span><LoaderCircle size={16} className="source-spin" /><strong>{cancelling ? "正在取消…" : JOB_LABELS[job]}</strong></span>
            {job !== "transfer" && <span className="source-job-percent">{Math.round(progress)}%</span>}
            {job !== "transfer" && <button type="button" onClick={cancelJob} disabled={cancelling}>{cancelling ? "正在停止" : "取消"}</button>}
          </div>
          {job !== "transfer" && <progress className="source-progress" value={progress} max={100} aria-label={JOB_LABELS[job]} />}
          <p>{job === "analyze" ? "正在按 " + fps + " 帧 / 秒读取画面，进度来自实际采样；较长视频需要更多时间。" : job === "render" ? "正在渲染真实音频采样，完成后将显示可试听波形。" : job === "mp3" ? "正在把音频编码为 " + bitrate + " kbps MP3，可随时取消。" : "正在将当前源码音轨和运动分析交给工作台。"}</p>
        </div>}
        {error && <div className="source-feedback source-feedback-error" role="alert"><Info size={17} /><p>{error}</p><button className="source-icon-button" type="button" onClick={() => setError(null)} aria-label="收起错误提示"><X size={15} /></button></div>}
        {notice && !job && <div className="source-feedback source-feedback-success" role="status"><Check size={16} /><p>{notice}</p></div>}
        <p className="source-footer-note"><ShieldCheck size={13} /> 画面在当前浏览器中分析。带回工作台后，继续确认情绪、切点与配乐方向。</p>
      </div>
      <audio
        className="source-hidden-audio"
        ref={audioRef}
        hidden
        preload="auto"
        onLoadedMetadata={() => {
          try { void syncAudio(playing && !videoRef.current?.paused)?.catch(playbackError); }
          catch (caught) { playbackError(caught); }
        }}
        onError={() => { if (currentRender) setError("源码音轨加载失败，请重新生成后试听。"); }}
      />
    </div>
  );
}
