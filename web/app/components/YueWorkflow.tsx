import { ArrowRight, Info, LoaderCircle, Music2, RefreshCw } from 'lucide-react';
import { type YueCapability, type YueJobView } from '@/lib/yue-jobs';
import { companyServiceLabel, type CompanyServiceConnection } from '@/lib/company-connection';
import { MUSIC_PROVIDER_LABELS, type CompanyMusicProvider } from '@/lib/company-music';
import '../suno-workflow.css';

type YueWorkflowProps = {
  provider?: CompanyMusicProvider;
  job: YueJobView;
  capability?: YueCapability;
  capabilityLoading: boolean;
  capabilityError?: string;
  companyConnection?: CompanyServiceConnection;
  companyConnectionEnabled?: boolean;
  videoDuration: number;
  busy: boolean;
  hasVersions?: boolean;
  ready?: boolean;
  structureOriginal?: boolean;
  preparingMessage?: string;
  attempt?: number;
  onAction: () => void;
  onRefreshCapability: () => void;
};

export default function YueWorkflow({ provider = 'yue2', job, capability, capabilityLoading, capabilityError, companyConnection, companyConnectionEnabled = false, videoDuration, busy, hasVersions = false, ready = true, structureOriginal = false, preparingMessage, attempt, onAction, onRefreshCapability }: YueWorkflowProps) {
  const brand = MUSIC_PROVIDER_LABELS[provider];
  const active = job.status === 'preparing' || job.status === 'queued' || job.status === 'running';
  const retrieving = job.status === 'completed' && !job.imported && !job.qualityRejected && Boolean(job.id);
  const checkingExisting = job.status === 'unknown' || retrieving;
  const canRecover = Boolean(job.id || job.requestId);
  const connectionReady = !companyConnectionEnabled || companyConnection?.status === 'connected';
  const blocked = busy || active || (job.status === 'unknown' && !canRecover) || (!checkingExisting && (!ready || capability?.available !== true || !connectionReady || structureOriginal && !capability.modes?.includes('text')));
  const actionLabel = job.status === 'unknown' && canRecover ? '检查原任务'
    : retrieving ? '获取已生成 BGM'
      : hasVersions ? '生成新版本 BGM' : job.status === 'completed' || job.status === 'failed' ? '重新生成 BGM'
        : '生成 BGM';
  const statusLabel = {
    idle: ready ? '风格就绪，即可生成' : '正在准备画面节奏',
    preparing: '正在准备配乐', queued: '等待开始生成', running: attempt && attempt > 1 ? `正在自动优化（${Math.min(3, attempt)}/3）` : '正在生成配乐',
    completed: job.imported ? 'BGM 已加入试听区' : job.qualityRejected ? '音画匹配未通过' : '生成完成，正在自动检查',
    failed: '本次生成未完成', unknown: '等待找回原任务',
  }[job.status];
  const capabilityLabel = companyConnectionEnabled ? companyConnection ? companyServiceLabel(companyConnection) : '正在连接'
    : capabilityLoading ? '正在读取服务端配置'
    : capabilityError ? '配置状态暂不可查询'
      : capability?.configured && capability.available ? '已读取配置，网络连接尚未检测'
        : capability?.configured ? '公司主机已配置，生成暂未启用'
        : `公司 ${brand} 推理节点尚未配置`;

  return (
    <section className="suno-workflow" aria-labelledby="yue-heading">
      <h2 id="yue-heading" className="sr-only">生成完整配乐</h2>
      <p className="suno-job-message"><Info size={14} />{!ready ? preparingMessage || '正在读取画面并准备声音源码，完成后即可生成。' : `目标片长 ${videoDuration.toFixed(2)} 秒 · 连贯纯音乐 · 自动适配画面节奏`}</p>
      {ready && !checkingExisting && (!connectionReady || (capability?.available !== true && !capabilityLoading)) && <p className="suno-job-message">{companyConnectionEnabled && !connectionReady ? companyConnection?.message || '正在自动连接公司音乐生成服务…' : '生成程序暂不可用，可在下方任务详情中重新检测。'}</p>}
      <div className="suno-workflow-main" style={{ marginTop: 14 }}>
        <button className={`button ${job.status === 'completed' ? 'secondary' : 'suno-generate'}`} onClick={onAction} disabled={blocked}>
          {active ? <LoaderCircle className="spin" size={16} /> : <Music2 size={16} />}{active ? statusLabel : actionLabel}<ArrowRight size={15} />
        </button>
        {job.status!=='idle'&&<div className={`suno-job-status suno-${job.status}`} role="status" aria-live="polite">
          <span className="status-dot" />
          <span><strong>{statusLabel}</strong></span>
          {job.progress !== undefined && <b>{Math.round(Math.max(0, Math.min(100, job.progress)))}%</b>}
        </div>}
      </div>
      {job.progress !== undefined && active && <div className="suno-progress"><span style={{ width: `${Math.max(0, Math.min(100, job.progress))}%` }} /></div>}
      {active && job.message && <p className="suno-job-message" role="status">{job.message}</p>}
      {job.status === "completed" && job.id && <a className="result-jump" href="#music-results">查看波形与生成结果 <ArrowRight size={14}/></a>}

      {job.status === 'unknown' && <p className="suno-job-message"><Info size={14} />连接中断，原任务可能仍在生成。点击“检查原任务”即可找回进度。</p>}
      {job.status === 'failed' && <p className="suno-job-message"><Info size={14} />{job.message || '生成暂未完成，请查看任务详情了解原因。'}</p>}
      <details className="suno-workflow-note"><summary>任务详情与连接状态</summary>
        <p className="suno-job-message">{brand} 公司主机 · {capabilityLabel}{capabilityError && <>：{capabilityError}</>}</p>
        {(!connectionReady || capability?.available !== true || capabilityError) && <button className="button small secondary" onClick={onRefreshCapability} disabled={busy || capabilityLoading || companyConnection?.status === 'checking'}><RefreshCw size={13} />重新检测</button>}
        {job.projectName && <p className="suno-job-id">工程：{job.projectName}</p>}
        {job.stage && <p className="suno-job-message">当前步骤：{job.stage}</p>}
        {job.message && <p className="suno-job-message">{job.message}</p>}
        {job.id && <p className="suno-job-id">任务编号：{job.id}</p>}
        {job.requestId && <p className="suno-job-id">请求编号：{job.requestId}</p>}
        {job.abcSha256 && <p className="suno-job-id">乐谱 SHA-256：{job.abcSha256}</p>}
        {job.scoreSha256 && <p className="suno-job-id">方案 SHA-256：{job.scoreSha256}</p>}
        {job.planSha256 && <p className="suno-job-id">画面结构 SHA-256：{job.planSha256}</p>}
        {job.scoreLimitations?.length ? <p className="suno-job-message">{job.scoreLimitations.join('；')}</p> : null}
      </details>
      <p className="suno-workflow-note">{structureOriginal?'直接原创，自动核对时长与衔接；模型原曲和历史版本保留。必要时优化，最多 3 版。':'自动检查并导入，必要时优化，最多 3 版。'}</p>
    </section>
  );
}
