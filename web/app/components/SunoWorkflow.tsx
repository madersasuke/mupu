import { ArrowRight, AudioLines, Copy, Download, ExternalLink, Info, LoaderCircle, Music2, Upload } from "lucide-react";
import "../suno-workflow.css";
import { useEffect, useState } from "react";
import { desktopUpdateBridge } from "../../lib/desktop-updates";

export type SunoMode = "prompt-only" | "arrange-draft" | "text";

export type SunoJobView = {
  id?: string;
  requestId?: string;
  projectName?: string;
  mode?: SunoMode;
  status: "idle" | "preparing" | "queued" | "running" | "completed" | "failed" | "unknown";
  stage?: string;
  message?: string;
  progress?: number;
  imported?: boolean;
  candidateCount?: number;
  dismissedCandidateIndices?: (0 | 1)[];
  qualityRejected?: boolean;
  fitPolicyVersion?: number;
  draftSha256?: string;
  scoreSha256?: string;
  planSha256?: string;
};

type SunoWorkflowProps = {
  job: SunoJobView;
  mode: SunoMode;
  videoDuration: number;
  onModeChange: (mode: SunoMode) => void;
  sourceReady: boolean;
  busy: boolean;
  hasVersions?: boolean;
  ready?: boolean;
  advanced?: boolean;
  onAction: () => void;
  onCopyPrompt: () => void;
  onExportPrompt: () => void;
  onExportSource: () => void;
  onOpenSource: () => void;
  onImportMusic: () => void;
};

const SUNO_URL = "https://www.suno.cn/home/#/?from=AI";

export default function SunoWorkflow({ job, mode, videoDuration, onModeChange, sourceReady, busy, hasVersions = false, ready = true, advanced = false, onAction, onCopyPrompt, onExportPrompt, onExportSource, onOpenSource, onImportMusic }: SunoWorkflowProps) {
  const [loginMessage, setLoginMessage] = useState("");
  const [authorizationUrl, setAuthorizationUrl] = useState("");
  useEffect(() => desktopUpdateBridge()?.onSunoAuthorization?.(state => {
    setAuthorizationUrl(state.url);
    setLoginMessage(state.url ? '请在原始苏诺授权页登录并确认，完成后自动继续。' : '苏诺授权已连接');
  }), []);
  async function openLogin() {
    const desktop = desktopUpdateBridge();
    if (!desktop?.openSunoLogin) { window.open(SUNO_URL, "_blank", "noopener,noreferrer"); return; }
    setLoginMessage("正在核验苏诺账号授权…"); setAuthorizationUrl("");
    try { const result=await desktop.openSunoLogin(); setLoginMessage(result.message||"请在打开的苏诺页面完成登录和授权。");setAuthorizationUrl(result.authorizationUrl||""); }
    catch { setLoginMessage("苏诺授权暂未连接，请稍后重试。"); }
  }
  const active = job.status === "preparing" || job.status === "queued" || job.status === "running";
  const shortDraft = videoDuration < 20;
  const prepared = ready && sourceReady;
  const canRecover = Boolean(job.id || job.requestId);
  const retrieving = job.status === "completed" && !job.imported && !job.qualityRejected && Boolean(job.id);
  const checkingExisting = job.status === "unknown" || retrieving;
  const blocked = busy || active || (job.status === "unknown" && !canRecover)
    || (!checkingExisting && (!prepared || (mode === "arrange-draft" && shortDraft)));
  const actionLabel = job.status === "unknown" && canRecover ? "检查原任务"
    : retrieving ? "取回已生成 BGM"
      : hasVersions ? "生成新版本 BGM" : job.status === "completed" || job.status === "failed" ? "重新生成 BGM"
        : "生成 BGM";
  const statusLabel = {
    idle: prepared ? "风格就绪，即可生成" : "正在准备画面节奏",
    preparing: "正在准备配乐",
    queued: "等待开始生成",
    running: "正在生成配乐",
    completed: job.imported ? "BGM 已加入试听区" : job.qualityRejected ? "本次候选未采用" : "生成完成，正在自动检查",
    failed: "本次生成未完成",
    unknown: "等待找回原任务",
  }[job.status];

  return (
    <section className="suno-workflow" aria-labelledby="suno-heading">
      <h2 id="suno-heading" className="sr-only">使用 Suno 生成完整配乐</h2>
      <span className="tiny-badge">纯音乐 · 已锁定</span>
      <button className="text-button" type="button" onClick={()=>void openLogin()}><ExternalLink size={13}/>连接苏诺账号</button>
      {loginMessage && <p className="suno-job-message" role="status">{loginMessage}</p>}
      {authorizationUrl && <div className="suno-workflow-note"><a href={authorizationUrl} target="_blank" rel="noopener noreferrer">打开原始授权页</a><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{authorizationUrl}</pre></div>}
      <p className="suno-job-message"><Info size={14} />{!prepared && !checkingExisting ? "正在读取画面并准备声音源码，完成后即可生成。" : `目标片长 ${videoDuration.toFixed(2)} 秒 · 连贯纯音乐 · 自动适配画面节奏`}</p>
      <p className="suno-workflow-intro">{mode === "text" ? "画面结构与音乐风格 → Suno 文生音乐 → 剪辑与试听" : mode === "arrange-draft" ? "画面节奏 → 音乐预演 → Suno 自定义模式" : "当前为文字约束模式：仅发送音乐描述，不上传音频参考。"}</p>
      {mode === "arrange-draft" && shortDraft && !checkingExisting && <p className="suno-job-message"><Info size={14} />Suno 已验证的音频参考路线要求完整音乐草稿至少 20 秒。当前视频 {videoDuration.toFixed(1)} 秒，请选用 YuE2。</p>}
      <div className="suno-workflow-main" style={{ marginTop: 14 }}>
        <button className={`button ${job.status === "completed" ? "secondary" : "suno-generate"}`} onClick={onAction} disabled={blocked}>
          {active ? <LoaderCircle className="spin" size={16} /> : <Music2 size={16} />}{active ? statusLabel : actionLabel}<ArrowRight size={15} />
        </button>
        {job.status !== "idle" && <div className={`suno-job-status suno-${job.status}`} role="status" aria-live="polite">
          <span className="status-dot" />
          <span><strong>{statusLabel}</strong></span>
          {job.progress !== undefined && <b>{Math.round(Math.max(0, Math.min(100, job.progress)))}%</b>}
        </div>}
      </div>
      {job.progress !== undefined && active && <div className="suno-progress"><span style={{ width: `${Math.max(0, Math.min(100, job.progress))}%` }} /></div>}
      {job.status === "completed" && job.id && <a className="result-jump" href="#music-results">查看波形与生成结果 <ArrowRight size={14}/></a>}

      {job.status === "unknown" && <p className="suno-job-message"><Info size={14} />{job.message || "原任务状态尚未确认。请检查原任务，避免重复提交。"}</p>}
      {job.status === "failed" && <p className="suno-job-message"><Info size={14} />生成暂未完成，请在任务详情中查看原因。</p>}
      <details className="suno-workflow-note"><summary>任务详情与高级选项</summary>
        <p className="suno-job-message">使用苏诺官方 Skill 客户端 · 首次在网页授权本人账号，后续直接生成，使用该账号积分。</p>
        <p className="suno-workflow-note">{mode === "text" ? "按画面情绪、节奏与风格编写 Suno 提示词，直接生成纯音乐。生成后自动核对时长与衔接，保留模型原曲和所有历史版本。" : mode === "arrange-draft" ? "本机根据画面节奏与重音制作含旋律、和声、开头和结尾的音乐预演，再上传生成。候选曲通过时长与音画节奏检查后自动导入，纯音乐开关保持开启。" : "声音源码 WAV 保存在本机，网页只接收音乐描述；文字约束不等于音频参考。"}</p>
        {job.projectName && <p className="suno-job-id">工程：{job.projectName}</p>}
        {job.mode && <p className="suno-job-message">本任务模式：{job.mode === "arrange-draft" ? "根据音乐预演生成 · 自定义模式 / 添加伴奏" : "基于画面结构生成 · 无音频输入"}</p>}
        {job.stage && <p className="suno-job-message">当前步骤：{job.stage}</p>}
        {job.message && <p className="suno-job-message">{job.message}</p>}
        {job.id && <p className="suno-job-id">任务编号：{job.id}</p>}
        {job.requestId && <p className="suno-job-id">请求编号：{job.requestId}</p>}
        {job.status === "unknown" && <p className="suno-job-message">只查询原任务，不会重新上传或重复点击生成。</p>}
        {job.draftSha256 && <p className="suno-job-id">本机上传草稿 SHA-256：{job.draftSha256}</p>}
        {job.scoreSha256 && <p className="suno-job-id">配乐方案 SHA-256：{job.scoreSha256}</p>}
        <div className="suno-workflow-fallback">
          <strong>手动接续</strong>
          <button onClick={onCopyPrompt} disabled={busy}><Copy size={14} />复制音乐描述</button>
          <button onClick={onExportPrompt} disabled={busy}><Download size={14} />导出配乐方案 TXT</button>
          <button onClick={sourceReady ? onExportSource : onOpenSource} disabled={busy}><AudioLines size={14} />{sourceReady ? "下载声音源码 WAV" : "查看声音源码"}</button>
          <a href={SUNO_URL} target="_blank" rel="noopener noreferrer">打开 Suno 网页 <ExternalLink size={14} /></a>
          <button onClick={onImportMusic} disabled={busy}><Upload size={14} />导入下载的音轨</button>
        </div>
      </details>
      <p className="suno-workflow-note">生成后自动检查，技术检查通过的候选加入试听区；音乐效果请同步试听。</p>
    </section>
  );
}
