'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Activity, ArrowDownToLine, ArrowLeft, ArrowRight, AudioLines, Check, ChevronDown, ChevronRight, CircleHelp, Clapperboard, Copy, Download, Film, FolderOpen, Headphones, Info, KeyRound, Layers3, LoaderCircle, Maximize2, MoreHorizontal, Music2, Pause, Play, Plus, Save, Settings2, ShieldCheck, SkipBack, SlidersHorizontal, Sparkles, Target, Upload, Volume2, VolumeX, WandSparkles, Waves, X } from 'lucide-react';
import { analyzeVideo, makeRhythmCues, VIDEO_LIMITS, type VideoInfo, type VideoFrame } from '@/lib/video-analysis';
import { renderScore, audioBufferToWav, waveformPeaks, type ScoreCue } from '@/lib/score-engine';
import { decodeAudio, downloadBlob, exportMixedVideo, exportWav } from '@/lib/export-media';
import { listProjects, saveProject, deleteProject, getAsset, putAsset, validateProject, hasNarrativeAnalysis, type MusicStyle, type ProjectData } from '@/lib/projects';
import SoundSourcePanel from './components/SoundSourcePanel';
import SunoWorkflow, { type SunoJobView, type SunoMode } from './components/SunoWorkflow';
import YueWorkflow from './components/YueWorkflow';
import MusicRegionEditor from './components/MusicRegionEditor';
import MusicResultsPanel from './components/MusicResultsPanel';
import BgmVersions from './components/BgmVersions';
import WorkspaceNavigation, { WORKSPACE_PAGES, useWorkspacePage, type WorkspacePage } from './components/WorkspaceNavigation';
import SoundDesignPage from './components/SoundDesignPage';
import ScoreSceneMap from './components/ScoreSceneMap';
import NarrativeModePanel, { NarrativeTimeline } from './components/NarrativeModePanel';
import ProjectLibrary from './components/ProjectLibrary';
import MusicReference from './components/MusicReference';
import MusicLibraryPage from './components/MusicLibraryPage';
import LibraryEditSummary from './components/LibraryEditSummary';
import StructureEditSummary from './components/StructureEditSummary';
import MusicDirectionPicker from './components/MusicDirectionPicker';
import DesktopUpdates from './components/DesktopUpdates';
import CompanyConnection from './components/CompanyConnection';
import CodexAccount from './components/CodexAccount';
import { useCompanyConnection } from '@/lib/use-company-connection';
import { useCodexAccount } from '@/lib/use-codex-account';
import { getMusicDirection, recommendDirection } from '@/lib/music-styles';
import { buildMusicPrompts } from '@/lib/music-prompts';
import { prepareSunoStylePrompt, readPreparedSunoPrompt } from '@/lib/suno-style-prompt';
import { extractMotionMusicGuide, validateMotionMusicGuide } from '@/lib/motion-music-guide';
import { prepareAutomaticSource, attachAutomaticSource, shouldAutoRetryYue } from '@/lib/auto-scoring';
import type { MusicReferenceProfile } from '@/lib/music-reference';
import { libraryAttribution, libraryStyleNote, validateLibraryAudioSource, type LibraryAudioSource, type LibraryTrack } from '@/lib/music-library';
import { analyzeMotionSource, buildSourcePrompt, renderSoundSource, type MotionAnalysis, type SoundSourceMode } from '@/lib/sound-source';
import { newId } from '@/lib/id';
import { inferVisualStyle } from '@/lib/visual-style';
import { fitMusicToVideo, fitYueMusicToVideo, fitMiniMaxMusicToVideo, fitRegionRendition, MUSIC_FIT_POLICY_VERSION, MUSIC_DURATION_TOLERANCE_SECONDS } from '@/lib/music-fit';
import { checkMusicTail } from '@/lib/music-tail';
import { analyzeCodexVision } from '@/lib/codex-vision';
import { applyCodexVision } from '@/lib/apply-codex-vision';
import { activeMusicProfile } from '@/lib/music-profile';
import { matchesProjectVideo } from '@/lib/video-identity';
import { scoreInputSnapshot, scoreSnapshotSha256, scoreStillMatches } from '@/lib/score-input';
import { reuseOrPrepareGenerationDraft } from '@/lib/generation-draft';
import { makeStructureGenerationRequest, matchesSunoStructureReceipt, hasCompleteSunoStructureAudit } from '@/lib/structure-generation';
import { previewDurationLimit } from '@/lib/media-limits';
import { fitStructureMusic } from '@/lib/structure-fit';
import { analyzeClimaxAlignment, compareMusicCandidates, buildSunoInfillPlan, conformSectionsToPicture, fitSunoRegionInfill, SUNO_INFILL_MIN_SECONDS, SUNO_INFILL_MAX_SECONDS } from '@/lib/climax-infill';
import { applyPreviewDynamics, type PreviewDynamicsReport } from '@/lib/preview-dynamics';
import { getCompanyCapabilities, hasCompleteReferenceAudit, hasCompleteYueAudit, hasConfirmedDurationFailure, isYueJobStatus, matchesYueReceipt, persistYueJob, readYueJob, seedFromRequestId, sha256Text, verifiedYueAbcSha256, verifiedMinimaxCompletion, yueAudioUrl, yueJobUrl, type YueCapability, type YueJobView, type YuePublicJob } from '@/lib/yue-jobs';
import { COMPANY_MUSIC_PROVIDERS, STRUCTURE_MUSIC_PROVIDERS, supportsStructureOriginal, supportsPreviewAudio, PREVIEW_TEXT_FALLBACK, MUSIC_PROVIDER_LABELS, MUSIC_PROVIDER_ROUTES, companyMusicMode, isCompanyMusicProvider, serializeMusicPlan, type CompanyMusicProvider, type MusicProvider } from '@/lib/company-music';
import { listAudioRevisions, putAudioRevision, setAudioRevisionDeleted, retainAudioRevisionHistory, reviewAfterRegionReplacement, seamReviewForRevision, type AudioRevisionMeta, type AudioScoreSource, type AudioSeamIssue } from '@/lib/audio-revisions';
import { generationRouteFromMode, isModelGeneratedMusic, revisionGenerationRoute, revisionMethodLabel, selectVisibleRevision } from '@/lib/music-history';
import { floatWav } from '@/lib/audio-pcm';
import { replaceMusicRegion, frameAtOrAfter } from '@/lib/music-region';
import { getAudioScoreSource, getSunoRegionSource, readRegionEdit, saveRegionEdit, submitRegionEdit, waitRegionEdit, type RegionEditTask, type RegionSelection } from '@/lib/region-edit-jobs';
import VideoRevisionPanel from './components/VideoRevisionPanel';
import { prepareVideoRevision, makeVideoRevisionRequest, hashRevisionBlob, type VideoRevisionData } from '@/lib/video-revision';
import { finalizeReconform } from '@/lib/audio-reconform';
import { readVideoRevisionTask, saveVideoRevisionTask, submitVideoRevision, waitVideoRevision, type VideoRevisionTask } from '@/lib/video-revision-jobs';
import { prepareUploadedBgm, UPLOADED_BGM_LIMITS } from '@/lib/uploaded-bgm';

const STYLES: { id: MusicStyle; label: string; sub: string; icon: typeof Waves; color: string }[] = [
  { id:'epic', label:'史诗电影', sub:'弦乐 · 力量感', icon:Clapperboard, color:'#c4e988' },
  { id:'ambient', label:'氛围空灵', sub:'空间 · 慢铺陈', icon:Waves, color:'#94bfe9' },
  { id:'tension', label:'悬疑紧张', sub:'低频 · 悬念', icon:Activity, color:'#d4a0dc' },
  { id:'guofeng', label:'国风武侠', sub:'拨弦 · 五声调式', icon:Music2, color:'#e8bd86' },
  { id:'emotional', label:'情绪叙事', sub:'钢琴 · 细腻', icon:Headphones, color:'#e8a6af' },
  { id:'electronic', label:'电子律动', sub:'合成器 · 脉冲', icon:AudioLines, color:'#96d9c7' },
];
const COLORS=['#a8c7f1','#bba8e6','#d7b36d','#abd083','#df9b9a','#89c8bf','#afa5dc','#c7c29c'];
const DEMO_CUES: ScoreCue[] = [
  {id:'A01',start:0,end:6,label:'远方初现',emotion:'空灵 · 铺陈',energy:26,description:'演示预设：轻柔的持续音铺开空间，低音缓慢进入，给画面留白。'},
  {id:'A02',start:6,end:12,label:'向未知行进',emotion:'期待 · 推进',energy:52,description:'演示预设：加入有节制的节奏脉冲与上行琶音，逐步建立期待。'},
  {id:'A03',start:12,end:18,label:'穿越群山',emotion:'壮阔 · 释放',energy:87,description:'演示预设：低鼓与宽阔和弦在转场处进入，音乐能量集中释放。'},
  {id:'A04',start:18,end:24,label:'抵达之后',emotion:'释然 · 余韵',energy:34,description:'演示预设：逐步抽掉打击乐，保留旋律和空间尾音，柔和收束。'},
];
function initialProject(): ProjectData { return {
  version:1,id:'demo-starfield',name:'星野之间',videoName:'星野之间 · 原创演示样片.mp4',updatedAt:'',duration:24,width:960,height:540,
  style:'epic',brief:'从克制的探索感开始，随画面行进逐渐推进；在 12 秒左右打开情绪，结尾留出余韵。纯音乐，不要人声。',
  bpm:96,intensity:65,fadeIn:.6,fadeOut:2,musicVolume:75,originalVolume:25,cues:DEMO_CUES,hitPoints:[6,12,18],
  analysisKind:'demo',summary:'这是一组为演示样片预设的音乐段落。导入你的画面后，幕谱会分析真实运动节奏，并优先调用本机 Codex 理解关键帧。',sourceKind:'demo',referenceMode:'none',
  generationRoute:'structure-original',
}; }
const time=(v:number)=>`${String(Math.floor(Math.max(0,v)/60)).padStart(2,'0')}:${String(Math.floor(Math.max(0,v)%60)).padStart(2,'0')}`;
const precise=(v:number)=>`${time(v)}.${Math.floor((Math.max(0,v)%1)*10)}`;
const fingerprint=(p:ProjectData)=>scoreInputSnapshot(p);
const sourceModeLabel=(mode:SoundSourceMode)=>mode==='ambient'?'氛围':mode==='granular'?'颗粒':'混合 6:4';
const combinedBrief=(p:ProjectData)=>[p.sourceSummary,p.styleNote,p.musicReference?.prompt,p.brief].filter(Boolean).join('\n\n');
const filename=(s:string)=>s.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)||'幕谱配乐';
const msg=(e:unknown)=>e instanceof Error ? e.message : '操作没有完成，请重试。';
async function blobSha256(blob:Blob):Promise<string> {
  if(!globalThis.crypto?.subtle)throw new Error('当前页面无法计算草稿 SHA-256，已停止上传。');
  const digest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

type Variant = {id:string;title:string;kind:string;blob:Blob;buffer:AudioBuffer;url:string;peaks:number[];fingerprint:string;created:string;revision:AudioRevisionMeta};
type Config = {geminiConfigured:boolean;elevenConfigured:boolean;geminiModel?:string;musicModel?:string};
type Modal = 'settings'|'export'|'projects'|'help'|'source'|null;
type SourceResult = {analysis:MotionAnalysis;mode:SoundSourceMode;buffer:AudioBuffer;blob:Blob};
type SourceReference = {projectId:string;mode:SoundSourceMode;buffer:AudioBuffer;blob:Blob;analysis?:MotionAnalysis};
type SunoJobState = SunoJobView & {projectId?:string};
type SunoServerJob = YuePublicJob & {mode?:SunoMode};
type CandidateProvider = MusicProvider;
type CandidateJobPatch = Partial<Pick<YueJobView,'status'|'stage'|'message'|'candidateCount'|'imported'|'qualityRejected'|'endingRetryRequired'|'fitPolicyVersion'>>;
type CandidateServerJob = YuePublicJob;
type ImportOutcome = 'accepted'|'quality-failed'|'duration-failed'|'stopped';
const SUNO_JOB_STORAGE = 'mupu-suno-job-v1';
const MUSIC_PROVIDER_STORAGE = 'mupu-music-provider-v2';
const EMPTY_SUNO_JOB: SunoJobState = {status:'idle'};
function savedSunoJob():SunoJobState {
  try {
    const raw=JSON.parse(localStorage.getItem(SUNO_JOB_STORAGE)||'null') as SunoJobState|null;
    if(!raw||!['preparing','queued','running','completed','failed','unknown'].includes(raw.status))return EMPTY_SUNO_JOB;
    if(['preparing','queued','running'].includes(raw.status))return {...raw,status:'unknown',message:raw.id?'上次网页任务仍需核对。点击“检查原任务”查询，不会再次提交。':'上次提交结果未知。请先核对网页和手动接续，避免重复生成。'};
    return raw;
  } catch {return EMPTY_SUNO_JOB;}
}
function isSunoStatus(value:unknown):value is 'queued'|'running'|'completed'|'failed'|'unknown' {
  return value==='queued'||value==='running'||value==='completed'||value==='failed'||value==='unknown';
}
function savedMusicProvider():CandidateProvider {
  try {
    const job=readYueJob();
    if(['preparing','queued','running','unknown'].includes(job.status))return job.provider||'yue2';
    const saved=localStorage.getItem(MUSIC_PROVIDER_STORAGE);
    return saved==='suno'||isCompanyMusicProvider(saved)?saved:'yue2';
  }
  catch {return 'yue2';}
}
async function waitForSunoPoll(signal:AbortSignal):Promise<void> {
  if(signal.aborted)return;
  await new Promise<void>(resolve=>{
    const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',finish);resolve();};
    const timer=setTimeout(finish,2500);
    signal.addEventListener('abort',finish,{once:true});
  });
}

export default function Home() {
  const { page:workspacePage, navigate:navigateWorkspace }=useWorkspacePage();
  const pageInfo=WORKSPACE_PAGES[workspacePage];
  const pageHeadingRef=useRef<HTMLHeadingElement>(null);
  const previousPageRef=useRef(workspacePage);
  const [project,setProject]=useState<ProjectData>(()=>({...initialProject(),id:'new-project',name:'未命名项目',videoName:'',
    duration:0,width:0,height:0,sourceKind:'file',analysisKind:'rhythm',brief:'',summary:'',cues:[],hitPoints:[]}));
  const [videoUrl,setVideoUrl]=useState('');
  const [videoFile,setVideoFile]=useState<File|null>(null);
  const [frames,setFrames]=useState<VideoFrame[]>([]);
  const [videoInfo,setVideoInfo]=useState<VideoInfo|null>(null);
  const [selectedCue,setSelectedCue]=useState(0);
  const [timeNow,setTimeNow]=useState(0);
  const [playing,setPlaying]=useState(false);
  const [originalMuted,setOriginalMuted]=useState(false);
  const [auditionId,setAuditionId]=useState('');
  const auditionRef=useRef<HTMLAudioElement|null>(null);
  const [variants,setVariants]=useState<Variant[]>([]);
  const [activeVariant,setActiveVariant]=useState('');
  const [musicDeletion,setMusicDeletion]=useState<{projectId:string;title:string}&({kind:'version';id:string;previousActiveId:string}|{kind:'candidate';provider:MusicProvider;jobId:string;index:0|1})>();
  const adoptingCandidateRef=useRef(false);
  const [engine,setEngine]=useState<'draft'|'video'|'plan'>('draft');
  const [busy,setBusy]=useState('');
  const [progress,setProgress]=useState<number|null>(null);
  const [exportError,setExportError]=useState('');
  const [modal,setModal]=useState<Modal>(null);
  const [savedProjects,setSavedProjects]=useState<ProjectData[]>([]);
  const [toast,setToast]=useState<{text:string;error?:boolean}|null>(null);
  const [dragging,setDragging]=useState(false);
  const [config,setConfig]=useState<Config>({geminiConfigured:false,elevenConfigured:false});
  const [geminiKey,setGeminiKey]=useState('');
  const [elevenKey,setElevenKey]=useState('');
  const [draftGemini,setDraftGemini]=useState('');
  const [draftEleven,setDraftEleven]=useState('');
  const [addSfx,setAddSfx]=useState(false);
  const [referenceAudio,setReferenceAudio]=useState(false);
  const [sourceReference,setSourceReference]=useState<SourceReference|null>(null);
  const [useSourceReference,setUseSourceReference]=useState(false);
  const [dirty,setDirty]=useState(false);
  const [missingMedia,setMissingMedia]=useState(false);
  const [analysisTab,setAnalysisTab]=useState<'cues'|'summary'>('cues');
  const [advanced,setAdvanced]=useState(false);
  const [preparationError,setPreparationError]=useState('');
  const [narrativeIssue,setNarrativeIssue]=useState<{projectId:string;message:string}|null>(null);
  const narrativeLoginRef=useRef<{projectId:string;videoSha256?:string}|null>(null);
  const codexAccount=useCodexAccount();
  const [referencePending,setReferencePending]=useState(false);
  const [autoAttempt,setAutoAttempt]=useState(0);
  const [sunoJob,setSunoJob]=useState<SunoJobState>(savedSunoJob);
  const [sunoMode,setSunoMode]=useState<SunoMode>('text');
  const [musicProvider,setMusicProvider]=useState<CandidateProvider>(savedMusicProvider);
  const [sunoPromptVersion,setSunoPromptVersion]=useState(0);
  const [yueJob,setYueJob]=useState<YueJobView>(readYueJob);
  const [companyCapabilities,setCompanyCapabilities]=useState<YueCapability[]>([]);
  const yueCapability=companyCapabilities.find(capability=>capability.id===musicProvider);
  const yueEditCapability=companyCapabilities.find(capability=>capability.id==='yue2');
  const [yueCapabilityLoading,setYueCapabilityLoading]=useState(true);
  const [yueCapabilityError,setYueCapabilityError]=useState('');
  const [regionTask,setRegionTask]=useState<RegionEditTask|null>(readRegionEdit);
  const [regionMessage,setRegionMessage]=useState('');
  const [revisionTask,setRevisionTask]=useState<VideoRevisionTask|null>(readVideoRevisionTask);
  const [revisionData,setRevisionData]=useState<VideoRevisionData|null>(null);
  const [revisionBaseUrl,setRevisionBaseUrl]=useState('');
  const revisionActionRef=useRef(false);
  const revisionUploadRef=useRef<HTMLInputElement>(null);
  const companyConnection=useCompanyConnection();
  const previousCompanyYueStatus=useRef<string|undefined>(undefined);
  const capabilityRequestRef=useRef<AbortController|null>(null);
  const videoRef=useRef<HTMLVideoElement>(null);
  const audioRef=useRef<HTMLAudioElement>(null);
  const uploadRef=useRef<HTMLInputElement>(null);
  const fileDragDepth=useRef(0);
  const jsonRef=useRef<HTMLInputElement>(null);
  const musicRef=useRef<HTMLInputElement>(null);
  const uploadedBgmRef=useRef<HTMLInputElement>(null);
  const jobRef=useRef<AbortController|null>(null);
  const toastTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const objectUrls=useRef<string[]>([]);
  const sunoPollRef=useRef<AbortController|null>(null);
  const yuePollRef=useRef<AbortController|null>(null);
  const yueActionRef=useRef(false);
  const preparationRequestedRef=useRef(new Set<string>());
  const cycleRef=useRef<AbortController|null>(null);
  const previewEndRef=useRef<number|null>(null);
  const previewContextRef=useRef<AudioContext|null>(null);
  const activeVariantRef=useRef(activeVariant);
  const regionActionRef=useRef(false);
  const sourceRef=useRef<SourceReference|null>(null);
  const yueStateRef=useRef(yueJob);
  const projectIdRef=useRef(project.id);
  const projectRef=useRef(project);
  projectIdRef.current=project.id;
  projectRef.current=project;
  sourceRef.current=sourceReference;
  yueStateRef.current=yueJob;
  activeVariantRef.current=activeVariant;
  const visibleVariants=variants.filter(v=>!v.revision.deletedAt);
  const variant=visibleVariants.find(v=>v.id===activeVariant);
  const regionAvailable=isModelGeneratedMusic(variant?.revision);
  const baseStyle=STYLES.find(s=>s.id===project.style)!;
  const selectedDirection=getMusicDirection(project.musicDirection);
  const style={...baseStyle,...(selectedDirection?.baseStyle===project.style?{label:selectedDirection.label}:{})};
  const stale=Boolean(variant && variant.fingerprint!==fingerprint(project));
  const canAI=Boolean(config.elevenConfigured||elevenKey);
  const canAnalyze=Boolean(config.geminiConfigured||geminiKey);
  const currentCue=project.cues[selectedCue]||project.cues[0];
  const sourceReady=sourceReference?.projectId===project.id;
  const sourceGuideReady=sourceReady&&Boolean(project.motionGuide);
  const structureOriginal=project.generationRoute==='structure-original';
  const previewLimit=previewDurationLimit(musicProvider)||previewDurationLimit('ace-step15xl');
  const hasProject=Boolean(videoUrl)||missingMedia;
  const regionRecovery=Boolean(regionTask&&regionTask.status!=='failed');
  const normalTaskPending=[sunoJob.status,yueJob.status].some(status=>['preparing','queued','running','unknown'].includes(status));
  const revisionRecovery=Boolean(revisionTask&&revisionTask.status!=='failed');
  const musicTaskPending=normalTaskPending||regionRecovery||revisionRecovery;
  const generationChoicesLocked=!!busy||referencePending||regionRecovery||revisionRecovery||[sunoJob.status,yueJob.status].some(status=>['preparing','queued','running'].includes(status));
  useEffect(()=>{
    const saved=readYueJob();
    if(saved.status!=='unknown'||!saved.projectId)return;
    if(saved.id)void pollYueJob(saved.id,saved.projectId,saved.provider||'yue2');
    else if(saved.requestId)void recoverYueRequest(saved.requestId,saved.projectId,saved.provider||'yue2');
    return ()=>yuePollRef.current?.abort();
  },[]);
  const scoringNavigationLocked=!!busy||referencePending||hasProject&&(musicTaskPending||Boolean(project.videoRevision));
  const recoveryProjectId=revisionRecovery?revisionTask?.projectId:regionRecovery?regionTask?.projectId:
    [yueJob,sunoJob].find(task=>['preparing','queued','running','unknown'].includes(task.status))?.projectId;
  const recoveryProject=savedProjects.find(item=>item.id===recoveryProjectId);
  useEffect(()=>{
    if(structureOriginal&&!project.videoRevision&&!musicTaskPending&&!busy&&!supportsStructureOriginal(musicProvider))setMusicProvider('stable-audio3');
  },[structureOriginal,project.videoRevision,musicTaskPending,busy,musicProvider]);
  const narrativeMode=project.scoringMode==='narrative';
  const narrativeReady=!narrativeMode||hasNarrativeAnalysis(project);
  const narrativeReason=narrativeIssue?.projectId===project.id?narrativeIssue.message:'';
  const narrativeNeedsLogin=codexAccount.available&&Boolean(codexAccount.state?.needsLogin);
  const modelPromptPreview=useMemo(()=>{
    if(!narrativeReady)return {prompt:null,prepared:false,error:'请先完成复杂叙事情绪解析，再查看本次提示词。'};
    try{const mode='text' as const;
      const prompt=buildMusicPrompts(project,musicProvider,{mode});
      const prepared=musicProvider==='suno'?readPreparedSunoPrompt(project,mode==='text'?'text':'arrange-draft'):undefined;
      return {prompt:prepared?{...prompt,stylePrompt:prepared}:prompt,prepared:musicProvider!=='suno'||Boolean(prepared),error:''};}
    catch(error){return {prompt:null,prepared:false,error:msg(error)};}
  },[project,musicProvider,sunoMode,narrativeReady,sunoJob.status,sunoPromptVersion]);
  const currentModelPrompt=modelPromptPreview.prompt;
  const isSunoVariant=Boolean(variant&&!variant.revision.scoreSource&&(variant.revision.generationSource?.provider==='suno'||variant.kind.includes('Suno')||variant.title.includes('Suno')));
  const climaxAlignment=useMemo(()=>{
    if(!variant?.buffer||!project.cues.length||project.duration<=0)return undefined;
    return analyzeClimaxAlignment(variant.buffer,project,{bpm:project.bpm,style:project.style,stylePrompt:currentModelPrompt?.stylePrompt});
  },[variant?.id,variant?.buffer,project,currentModelPrompt?.stylePrompt]);
  const currentYueJob=(yueJob.provider||'yue2')!==musicProvider||yueJob.projectId&&yueJob.projectId!==project.id&&['completed','failed'].includes(yueJob.status)?{status:'idle' as const}:yueJob;
  const currentSunoJob=sunoJob.projectId&&sunoJob.projectId!==project.id&&['completed','failed'].includes(sunoJob.status)?{status:'idle' as const}:sunoJob;
  const resultJob=musicProvider==='suno'?currentSunoJob:currentYueJob;
  const notify=useCallback((text:string,error=false)=>{
    setToast({text,error}); if(toastTimer.current)clearTimeout(toastTimer.current);
    toastTimer.current=setTimeout(()=>setToast(null),6500);
  },[]);
  const update=useCallback((patch:Partial<ProjectData>)=>{
    projectRef.current={...projectRef.current,...patch};
    setProject(p=>({...p,...patch}));setDirty(true);
  },[]);
  useEffect(()=>{
    if(!structureOriginal&&!project.videoRevision&&!generationChoicesLocked&&!musicTaskPending){
      update({generationRoute:'structure-original'});
      notify('新配乐统一使用画面结构文生音乐；已有音轨和原任务保留。');
    }
  },[structureOriginal,musicProvider,previewLimit,project.duration,project.videoRevision,generationChoicesLocked,musicTaskPending,update,notify]);
  useEffect(()=>{
    const waiting=narrativeLoginRef.current;
    if(!waiting)return;
    if(waiting.projectId!==project.id||waiting.videoSha256!==project.videoSha256||!narrativeMode||project.videoRevision){narrativeLoginRef.current=null;return;}
    if(codexAccount.state?.status==='signed-in'&&!busy&&!musicTaskPending){
      narrativeLoginRef.current=null;
      void analyze(true);
    }
  },[codexAccount.state?.status,project.id,project.videoSha256,narrativeMode,project.videoRevision,busy,musicTaskPending]);
  const originalAudioOn=!originalMuted&&project.originalVolume>0;
  function toggleOriginalAudio(){
    if(originalAudioOn)setOriginalMuted(true);
    else {setOriginalMuted(false);if(project.originalVolume===0)update({originalVolume:25});}
  }
  const trackedUrl=(blob:Blob)=>{const url=URL.createObjectURL(blob);objectUrls.current.push(url);return url;};
  const refreshYueCapability=useCallback(async()=>{
    capabilityRequestRef.current?.abort();
    const controller=new AbortController();capabilityRequestRef.current=controller;
    setYueCapabilityLoading(true);setYueCapabilityError('');setCompanyCapabilities([]);
    try {const capabilities=await getCompanyCapabilities(controller.signal);if(!controller.signal.aborted)setCompanyCapabilities(capabilities);}
    catch(error){if(!controller.signal.aborted){setCompanyCapabilities([]);setYueCapabilityError(msg(error));}}
    finally{if(!controller.signal.aborted)setYueCapabilityLoading(false);}
  },[musicProvider]);

  useEffect(()=>{
    fetch('/api/config').then(r=>r.ok?r.json():null).then(raw=>{const data=raw as Config|null;if(data&&typeof data.geminiConfigured==='boolean'&&typeof data.elevenConfigured==='boolean')setConfig(data);}).catch(()=>{});
    setSavedProjects(listProjects());
    return ()=>{capabilityRequestRef.current?.abort();objectUrls.current.forEach(u=>URL.revokeObjectURL(u));if(toastTimer.current)clearTimeout(toastTimer.current);jobRef.current?.abort();sunoPollRef.current?.abort();yuePollRef.current?.abort();cycleRef.current?.abort();};
  },[]);
  useEffect(()=>{void refreshYueCapability();},[refreshYueCapability]);
  useEffect(()=>{
    const status=companyConnection.state?.yue.status;
    if(status==='connected'&&previousCompanyYueStatus.current!=='connected')void refreshYueCapability();
    previousCompanyYueStatus.current=status;
  },[companyConnection.state?.yue.status,refreshYueCapability]);
  useEffect(()=>{
    try {if(sunoJob.status==='idle')localStorage.removeItem(SUNO_JOB_STORAGE);else localStorage.setItem(SUNO_JOB_STORAGE,JSON.stringify(sunoJob));}
    catch { /* The visible job stays available in this session when browser storage is full. */ }
  },[sunoJob]);
  useEffect(()=>{
    try {persistYueJob(yueJob);} catch { /* The visible job remains available in this session. */ }
  },[yueJob]);
  useEffect(()=>{
    try {localStorage.setItem(MUSIC_PROVIDER_STORAGE,musicProvider);} catch { /* Keep the current selection in memory. */ }
  },[musicProvider]);
  useEffect(()=>{
    if(!modal)return;
    const close=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!busy&&modal!=='source')setModal(null);};
    document.addEventListener('keydown',close);
    const old=document.body.style.overflow;document.body.style.overflow='hidden';
    return ()=>{document.removeEventListener('keydown',close);document.body.style.overflow=old;};
  },[modal,busy]);
  useEffect(()=>{
    if(!hasProject || !dirty || busy)return;
    const t=setTimeout(()=>{
      try {const p={...project,updatedAt:new Date().toISOString()};saveProject(p);setSavedProjects(listProjects());setDirty(false);}
      catch {notify('自动保存暂时不可用。你仍可导出工程 JSON。',true);}
    },900);
    return ()=>clearTimeout(t);
  },[project,dirty,busy,notify,hasProject]);
  useEffect(()=>{if(videoRef.current){videoRef.current.volume=project.originalVolume/100;videoRef.current.muted=originalMuted;}},[project.originalVolume,originalMuted,videoUrl]);
  useEffect(()=>{
    const a=audioRef.current; if(!a)return;
    const t=timeNow;
    const inFactor=project.fadeIn>0?Math.min(1,t/project.fadeIn):1;
    const outFactor=project.fadeOut>0?Math.min(1,Math.max(0,(project.duration-t)/project.fadeOut)):1;
    a.volume=Math.max(0,Math.min(1,project.musicVolume/100*inFactor*outFactor));
  },[project.musicVolume,project.fadeIn,project.fadeOut,project.duration,timeNow,activeVariant]);
  useEffect(()=>{
    const v=videoRef.current;const a=audioRef.current;
    if(!v||!a||!variant||auditionRef.current)return;
    a.currentTime=Math.min(v.currentTime,variant.buffer.duration-.01);
    if(!v.paused)a.play().catch(()=>{});
  },[activeVariant,variant]);


  const pause=()=>{previewEndRef.current=null;const preview=previewContextRef.current;previewContextRef.current=null;if(preview)void preview.close().catch(()=>{});videoRef.current?.pause();audioRef.current?.pause();document.querySelectorAll<HTMLAudioElement>("audio[data-candidate-audio]").forEach(a=>a.pause());setPlaying(false);};
  function openWorkspace(page:WorkspacePage) {
    if(page==='score'||page==='region'||page==='library'||page==='library-adapt')update({musicWorkflow:page==='library'||page==='library-adapt'?'library-edit':'model-generation'});
    setModal(null); navigateWorkspace(page);
  }
  function openScoringWorkflow(mode:'standard'|'narrative',path:'score'|'library') {
    if(scoringNavigationLocked||jobRef.current)return;
    changeScoringMode(mode);openWorkspace(path);
  }
  function returnToCreation() {
    if(workspacePage==='library-adapt'){void openRevisionParent();return;}
    openWorkspace(workspacePage==='region'?'score':project.videoRevision?.sourceKind==='uploaded-bgm'?'library-adapt':project.musicWorkflow==='library-edit'?'library':'score');
  }
  useEffect(()=>{
    if(previousPageRef.current===workspacePage)return;
    previousPageRef.current=workspacePage;
    pause();document.querySelectorAll<HTMLAudioElement>('audio').forEach(audio=>audio.pause());
    window.scrollTo({top:0,behavior:'instant'});
    pageHeadingRef.current?.focus({preventScroll:true});
  },[workspacePage]);
  const seek=(t:number)=>{
    const at=Math.max(0,Math.min(project.duration-.01,t));
    if(videoRef.current)videoRef.current.currentTime=at;
    if(auditionRef.current)auditionRef.current.currentTime=Math.min(at,Math.max(0,auditionRef.current.duration-.01));
    if(audioRef.current&&variant)audioRef.current.currentTime=Math.min(at,Math.max(0,variant.buffer.duration-.01));
    setTimeNow(at);
  };
  const togglePlay=async()=>{
    if(!videoUrl||missingMedia){notify('请先关联视频文件。');return;}
    const v=videoRef.current;if(!v)return;
    if(!v.paused){pause();return;}
    document.querySelectorAll<HTMLAudioElement>("audio[data-candidate-audio]").forEach(a=>{if(a!==auditionRef.current)a.pause();});
    if(v.ended||v.currentTime>=project.duration-.1)seek(0);
    try {
      if(auditionRef.current){const a=auditionRef.current;if(v.currentTime>=a.duration-.05)seek(0);a.currentTime=v.currentTime;audioRef.current?.pause();await Promise.all([v.play(),a.play()]);}
      else if(audioRef.current&&variant){audioRef.current.currentTime=Math.min(v.currentTime,variant.buffer.duration-.01);const up=project.fadeIn>0?Math.min(1,v.currentTime/project.fadeIn):1;const down=project.fadeOut>0?Math.min(1,Math.max(0,(project.duration-v.currentTime)/project.fadeOut)):1;audioRef.current.volume=Math.max(0,Math.min(1,project.musicVolume/100*up*down));await Promise.all([v.play(),audioRef.current.play()]);}
      else await v.play();
      setPlaying(true);
    } catch {pause();notify('无法播放这个视频编码，请换成 H.264 MP4 或 WebM。',true);}
  };
  const addHit=()=>{
    const t=Math.round(timeNow*10)/10;
    if(project.hitPoints.some(h=>Math.abs(h-t)<.2)){notify('这个位置已经有重音标记。');return;}
    update({hitPoints:[...project.hitPoints,t].sort((a,b)=>a-b)});notify(`已在 ${precise(t)} 添加重音点`);
  };
  useEffect(()=>{
    const handler=(e:KeyboardEvent)=>{
      const target=e.target as HTMLElement;
      if(['INPUT','TEXTAREA','SELECT','BUTTON'].includes(target.tagName)||target.closest('.music-region-editor,.candidate-player')||target.isContentEditable||modal||busy)return;
      if(e.code==='Space'){e.preventDefault();void togglePlay();}
      if(e.key.toLowerCase()==='m'){e.preventDefault();addHit();}
      if(e.key==='ArrowLeft'){e.preventDefault();seek(timeNow-1);}
      if(e.key==='ArrowRight'){e.preventDefault();seek(timeNow+1);}
    };
    window.addEventListener('keydown',handler);return ()=>window.removeEventListener('keydown',handler);
  });
  const tick=()=>{
    const v=videoRef.current;if(!v)return;
    if(previewEndRef.current!==null&&v.currentTime>=previewEndRef.current){pause();return;}
    setTimeNow(v.currentTime);
    if(previewContextRef.current)return;
    const candidate=auditionRef.current;
    if(candidate){if(!v.paused){if(v.currentTime>=candidate.duration-.05){pause();return;}if(Math.abs(candidate.currentTime-v.currentTime)>.18)candidate.currentTime=v.currentTime;}return;}
    const a=audioRef.current;
    if(a&&variant&&!v.paused){
      if(Math.abs(a.currentTime-v.currentTime)>.18&&v.currentTime<variant.buffer.duration)a.currentTime=v.currentTime;
      if(a.paused&&v.currentTime<variant.buffer.duration-.05)a.play().catch(()=>{});
    }
  };
  const beginJob=(label:string)=>{jobRef.current?.abort();pause();const controller=new AbortController();jobRef.current=controller;setBusy(label);setProgress(null);return controller;};
  const endJob=(controller:AbortController)=>{if(jobRef.current===controller){jobRef.current=null;setBusy('');setProgress(null);}};
  const cancelJob=()=>{cycleRef.current?.abort();sunoPollRef.current?.abort();yuePollRef.current?.abort();jobRef.current?.abort();jobRef.current=null;setBusy('');setProgress(null);if(sourceRef.current?.projectId!==projectIdRef.current)setPreparationError('已停止画面准备，点击重新读取继续。');if(['queued','running','unknown'].includes(yueStateRef.current.status))patchYue({status:'unknown',stage:'已停止自动处理',message:'任务已保留。可检查原任务取回结果。'});notify('已停止后续处理；已提交的任务仍按原编号保留。');};

  function commitProject(next:ProjectData) {projectRef.current=next;projectIdRef.current=next.id;setProject(next);setDirty(true);}
  function commitSource(next:SourceReference|null) {sourceRef.current=next;setSourceReference(next);}
  function commitYue(next:YueJobView) {persistYueJob(next);yueStateRef.current=next;setYueJob(next);}
  function patchYue(patch:Partial<YueJobView>) {commitYue({...yueStateRef.current,...patch});}

  async function prepareSource(file:File,ownerId:string,controller:AbortController) {
    if(controller.signal.aborted||jobRef.current!==controller||projectIdRef.current!==ownerId)return false;
    setBusy('自动生成画面运动的声音源码');setProgress(0);setPreparationError('');
    const result=await prepareAutomaticSource(file,{seed:seedFromRequestId(projectRef.current.videoSha256||ownerId),signal:controller.signal,onProgress:n=>{if(jobRef.current===controller)setProgress(n);}});
    if(controller.signal.aborted||jobRef.current!==controller||projectIdRef.current!==ownerId)return false;
    const sourceSha256=await blobSha256(result.blob);
    if(controller.signal.aborted||jobRef.current!==controller||projectIdRef.current!==ownerId)return false;
    const next={...attachAutomaticSource(projectRef.current,result),motionGuide:extractMotionMusicGuide(result.buffer,sourceSha256)};
    commitProject(next);commitSource({...result,projectId:ownerId});setUseSourceReference(true);setReferenceAudio(false);
    try {await putAsset(ownerId,'source-audio',result.blob);}catch {notify('声音源码已准备，当前浏览器暂时无法保存媒体。');}
    return !controller.signal.aborted&&projectIdRef.current===ownerId;
  }
  async function retryPreparation() {
    if(busy||missingMedia)return;
    const controller=beginJob('自动准备配乐');
    try {await prepareSource(await actualVideoFile(controller.signal),projectRef.current.id,controller);}
    catch(error){if(!controller.signal.aborted)setPreparationError(msg(error));}
    finally{endJob(controller);}
  }
  async function applyMusicReference(profile:MusicReferenceProfile,blob:Blob) {
    const ownerId=projectRef.current.id;
    // A reference changes musical texture; measured picture timing stays authoritative.
    // Brightness and onset density cannot identify musical culture or genre.
    // Keep the picture/user direction instead of replacing it with a spectral guess.
    update({musicReference:profile});
    try {await putAsset(ownerId,'style-reference',blob);}catch {notify('参考风格已应用，本机暂时无法保存参考音频。');}
  }
  async function applyLibraryReference(profile:MusicReferenceProfile,blob:Blob,track:LibraryTrack,owner:string) {
    if(projectRef.current.id!==owner)throw new Error('项目已切换，未应用到其他项目。');
    update({musicReference:profile,styleNote:libraryStyleNote(track,projectRef.current.styleNote),musicStyleSource:'user'});
    try{await putAsset(owner,'style-reference',blob);}catch{notify('曲风参考已应用，本机暂时无法保存参考片段。');}
    if(projectRef.current.id===owner)notify(`已用 ${track.title} 约束曲风，画面节奏方案保留。`);
  }
  async function adoptLibraryMusic(buffer:AudioBuffer,source:LibraryAudioSource,owner:string) {
    const librarySource=validateLibraryAudioSource(source);
    if(!librarySource||projectRef.current.id!==owner)throw new Error('曲目来源或当前项目无法核对，已保留原 BGM。');
    if(Math.abs(buffer.duration-projectRef.current.duration)>1/buffer.sampleRate)throw new Error('剪辑音轨与当前片长不一致。');
    pause();auditionRef.current=null;setAuditionId('');
    const next={...projectRef.current,fadeIn:0,fadeOut:0};update({fadeIn:0,fadeOut:0});
    const guard=()=>{if(projectRef.current.id!==owner)throw new Error('项目已切换，已停止采用。');};
    await addVariant(audioBufferToWav(buffer),buffer,librarySource.edit.plan?'曲库原曲 · 画面适配剪辑':'曲库原曲 · 连续选段',next,undefined,
      {title:librarySource.track.title.slice(0,140)+' · 剪辑版',librarySource},guard);
    guard();seek(0);notify('剪辑版已加入 BGM，可同步试听或下载；原有版本已保留。');
  }

  async function actualVideoFile(signal?:AbortSignal):Promise<File> {
    if(videoFile)return videoFile;
    if(project.sourceKind==='demo'){const response=await fetch('/demo.mp4',{signal});if(!response.ok)throw new Error('演示样片暂时不可用，请导入你的画面。');return new File([await response.blob()],'星野之间.mp4',{type:'video/mp4'});}
    throw new Error('请重新关联这个工程的视频文件。');
  }
  async function prepareMusicIdentity(controller:AbortController):Promise<boolean> {
    const ownerId=projectRef.current.id;
    if(projectRef.current.scoringMode==='narrative')return hasNarrativeAnalysis(projectRef.current)||await prepareNarrativeIdentity(controller);
    if(activeMusicProfile(projectRef.current)||projectRef.current.musicStyleSource==='user')return true;
    setBusy('结合画面美术选择音乐风格');setProgress(null);
    let info=videoInfo;
    if(!info){
      info=await analyzeVideo(await actualVideoFile(controller.signal),undefined,controller.signal);
      if(controller.signal.aborted||jobRef.current!==controller||projectRef.current.id!==ownerId)return false;
      setVideoInfo(info);setFrames(info.frames);
    }
    const result=await analyzeCodexVision(info,controller.signal);
    if(controller.signal.aborted||jobRef.current!==controller||projectRef.current.id!==ownerId)return false;
    if(result.kind==='codex')commitProject(applyCodexVision(projectRef.current,result.analysis));
    else notify('画面美术识别暂不可用，本次按当前音乐方向生成；可登录 Codex 后重新识别。');
    return true;
  }
  async function prepareNarrativeIdentity(controller:AbortController,knownInfo?:VideoInfo):Promise<boolean> {
    const ownerId=projectRef.current.id;
    setBusy('Codex 正在识别画面情绪转折');setProgress(null);setNarrativeIssue(null);
    try {
    let sourceFile:File|undefined;
    if(!/^[a-f0-9]{64}$/.test(projectRef.current.videoSha256||'')){
      sourceFile=await actualVideoFile(controller.signal);
      const videoSha256=await blobSha256(sourceFile);
      if(controller.signal.aborted||jobRef.current!==controller||projectRef.current.id!==ownerId||projectRef.current.scoringMode!=='narrative')return false;
      update({videoSha256});
    }
    let info=knownInfo||videoInfo;
    if(!info){
      info=await analyzeVideo(sourceFile||await actualVideoFile(controller.signal),undefined,controller.signal);
      if(controller.signal.aborted||jobRef.current!==controller||projectRef.current.id!==ownerId)return false;
      setVideoInfo(info);setFrames(info.frames);
    }
    const result=await analyzeCodexVision(info,controller.signal,'narrative');
    if(controller.signal.aborted||jobRef.current!==controller||projectRef.current.id!==ownerId||projectRef.current.scoringMode!=='narrative')return false;
    if(result.kind==='fallback'){
      setNarrativeIssue({projectId:ownerId,message:result.reason});
      return false;
    }
    const next=applyCodexVision(projectRef.current,result.analysis);
    if(!hasNarrativeAnalysis(next)){
      setNarrativeIssue({projectId:ownerId,message:'这次情绪解析未完整对应当前视频，请重新分析后生成。'});
      return false;
    }
    commitProject(next);setSelectedCue(0);
    return true;
    }catch(error){
      if(controller.signal.aborted)throw error;
      if(jobRef.current===controller&&projectRef.current.id===ownerId)setNarrativeIssue({projectId:ownerId,message:`情绪解析未完成：${msg(error)}`});
      return false;
    }
  }
  function changeScoringMode(mode:'standard'|'narrative') {
    if(scoringNavigationLocked||jobRef.current||mode===(projectRef.current.scoringMode||'standard'))return;
    narrativeLoginRef.current=null;setNarrativeIssue(null);
    update({scoringMode:mode,narrativeAnalysis:undefined,...(mode==='standard'?{cues:projectRef.current.cues.map(({narrative,...cue})=>cue)}:{})});
    if(hasProject&&mode==='narrative'&&!missingMedia)void analyze(true);
  }
  function continueNarrative() {
    if(busy||musicTaskPending||projectRef.current.videoRevision)return;
    if(missingMedia){uploadRef.current?.click();return;}
    if(narrativeNeedsLogin){
      narrativeLoginRef.current={projectId:projectRef.current.id,videoSha256:projectRef.current.videoSha256};
      void codexAccount.login();
    }else void analyze(true);
  }
  function dragHasFiles(event:DragEvent) {
    return Array.from(event.dataTransfer.types).includes('Files')||event.dataTransfer.files.length>0;
  }
  function dropVideo(event:DragEvent) {
    fileDragDepth.current=0;setDragging(false);
    if(!dragHasFiles(event))return;
    event.preventDefault();
    const files=Array.from(event.dataTransfer.files);
    if(files.length!==1){notify(files.length?'一次请拖入一个视频。':'未读取到视频文件，请从文件夹拖入或点击上传。',true);return;}
    void importVideo(files[0]);
  }
  async function importVideo(file:File) {
    if(revisionRecovery){notify('请先找回正在处理的新版适配任务。',true);return;}
    if(busy||Boolean(jobRef.current)){notify('当前任务正在处理，请等待完成或取消后再导入视频。',true);return;}
    if(!file.type.startsWith('video/')&&!/\.(mp4|m4v|mov|webm|ogv|avi|mkv)$/i.test(file.name)){notify('请拖入视频文件（MP4、MOV 或 WebM）。',true);return;}
    if(file.size>VIDEO_LIMITS.maxBytes){notify('本地视频请控制在 512 MB 内；可压缩码率，保留完整片长。直接 AI 视频配乐上限为 30 MB。',true);return;}
    openWorkspace(projectRef.current.musicWorkflow==='library-edit'?'library':'score');
    cycleRef.current?.abort();yuePollRef.current?.abort();sunoPollRef.current?.abort();
    setPreparationError('');setNarrativeIssue(null);narrativeLoginRef.current=null;setAutoAttempt(0);
    const controller=beginJob('读取画面与运动节奏');
    try {
      const info=await analyzeVideo(file,n=>setProgress(n*100),controller.signal);
      if(controller.signal.aborted)return;
      const videoSha256=await blobSha256(file);
      if(controller.signal.aborted||jobRef.current!==controller)return;
      const visual=inferVisualStyle(info);
      const rhythm=makeRhythmCues(info,visual.suggestedMusicStyle);
      const relink=missingMedia&&matchesProjectVideo(project,{duration:info.duration,sha256:videoSha256});
      const reanalyzedRelink=missingMedia&&!relink;
      const next:ProjectData=relink?{...project,videoName:file.name,videoSha256,width:info.width,height:info.height,sourceKind:'file'}:{
        ...initialProject(),scoringMode:projectRef.current.scoringMode||'standard',musicWorkflow:projectRef.current.musicWorkflow,id:newId(),name:file.name.replace(/\.[^.]+$/,''),videoName:file.name,
        duration:info.duration,width:info.width,height:info.height,videoSha256,sourceKind:'file',style:visual.suggestedMusicStyle,musicDirection:recommendDirection(visual.suggestedMusicStyle).id,
        brief:`视觉质感：${visual.label}。依据画面节奏编排一首旋律连贯的纯器乐，随场景能量自然发展，并以完整乐句收尾。`,
        cues:rhythm.cues,bpm:rhythm.bpm,hitPoints:rhythm.hitPoints,
        summary:`${rhythm.summary}\n\n本地视觉建议：${visual.label}；建议风格 ${visual.suggestedMusicStyle}（画面特征置信度 ${Math.round(visual.confidence*100)}%，尚未识别人物、剧情或真实情绪）。`,
        analysisKind:'rhythm',updatedAt:new Date().toISOString(),
      };
      commitProject(next);setVideoInfo(info);setFrames(info.frames);setVideoFile(file);setVideoUrl(trackedUrl(file));setMissingMedia(false);
      setSelectedCue(0);setTimeNow(0);if(!relink){setVariants([]);setActiveVariant('');commitSource(null);setUseSourceReference(false);setReferenceAudio(false);}setDirty(true);
      try {await putAsset(next.id,'video',file);}catch(e){notify(msg(e),true);}
      if(next.scoringMode==='narrative'&&!next.videoRevision&&!hasNarrativeAnalysis(next)){
        await prepareNarrativeIdentity(controller,info);
      }else if(!relink){
        setBusy('自动识别美术风格与情绪');setProgress(null);
        const vision=await analyzeCodexVision(info,controller.signal);
        if(controller.signal.aborted||jobRef.current!==controller)return;
        if(vision.kind==='codex')commitProject(applyCodexVision(projectRef.current,vision.analysis));
      }
      if(await prepareSource(file,next.id,controller))notify(projectRef.current.scoringMode==='narrative'&&!hasNarrativeAnalysis(projectRef.current)
        ?'画面与声音源码已保留。完成复杂叙事情绪解析后即可生成。':'配乐准备完成。已推荐音乐风格，可直接生成 BGM，也可以调整风格。');
    } catch(e){if(!controller.signal.aborted){setPreparationError(msg(e));notify(msg(e),true);}}
    finally{endJob(controller);}
  }
  async function importVideoRevision(file:File) {
    if(busy||Boolean(jobRef.current)||musicTaskPending||!variant){notify('请先选中满意的 BGM，并完成当前任务。',true);return;}
    if(missingMedia){notify('请先重新关联原视频。',true);return;}
    const original={...projectRef.current,audioRevisionId:variant.id,audioFingerprint:variant.fingerprint,updatedAt:new Date().toISOString()};
    const selected=variant;
    const controller=beginJob('准备新版适配');
    try {
      const originalFile=await actualVideoFile(controller.signal);
      saveProject(original);await putAsset(original.id,'video',originalFile);await putAsset(original.id,'audio',selected.blob);
      const prepared=await prepareVideoRevision({original,originalFile,originalInfo:videoInfo,
        revision:selected.revision,baseBlob:selected.blob,baseBuffer:selected.buffer,newFile:file},controller.signal,
        (label,n)=>{if(jobRef.current===controller){setBusy(label);setProgress(n);}});
      if(controller.signal.aborted||jobRef.current!==controller)return;
      const next=prepared.project;
      // A fully saved child branch precedes changing the current editor; originals remain untouched.
      await Promise.all([putAsset(next.id,'video',file),putAsset(next.id,'source-audio',prepared.source.blob),
        putAsset(next.id,'revision-base',selected.blob),putAsset(next.id,'revision-draft',prepared.draft),
        putAsset(next.id,'revision-upload',prepared.upload),putAsset(next.id,'revision-data',prepared.dataBlob)]);
      if(controller.signal.aborted||jobRef.current!==controller)return;
      saveProject(next);commitProject(next);setSavedProjects(listProjects());setRevisionData(prepared.data);
      setRevisionBaseUrl(trackedUrl(selected.blob));setVideoFile(file);setVideoUrl(trackedUrl(file));
      setVideoInfo(prepared.info);setFrames(prepared.info.frames);setMissingMedia(false);setTimeNow(0);setSelectedCue(0);
      setVariants([]);setActiveVariant('');commitSource({...prepared.source,projectId:next.id});
      setUseSourceReference(true);setReferenceAudio(false);setPreparationError('');setAutoAttempt(0);setModal(null);
      openWorkspace('adapt');
      notify('新版已准备。原曲风格已沿用，点击“保留这首，适配新版”。');
    }catch(error){if(!controller.signal.aborted)notify(msg(error),true);}
    finally{endJob(controller);}
  }
  async function importUploadedBgm(file:File) {
    if(busy||jobRef.current||musicTaskPending||referencePending||!hasProject||missingMedia){notify('请先上传视频并完成当前任务。',true);return;}
    if(!file.size||file.size>UPLOADED_BGM_LIMITS.bytes){notify('请上传 60 MB 以内的纯音乐 BGM。',true);return;}
    if(projectRef.current.scoringMode==='narrative'&&!hasNarrativeAnalysis(projectRef.current)&&projectRef.current.videoRevision){notify('请先在原项目中完成情绪解析，再上传原曲适配。',true);return;}
    let original=projectRef.current;
    const controller=beginJob('分析已有 BGM');
    const guard=()=>{if(controller.signal.aborted||jobRef.current!==controller||projectIdRef.current!==original.id)throw new DOMException('已取消','AbortError');};
    try{
      if(original.scoringMode==='narrative'&&!hasNarrativeAnalysis(original)){
        if(!await prepareMusicIdentity(controller)){if(!controller.signal.aborted)notify('请先完成当前视频的情绪解析，再上传 BGM 适配。',true);return;}
        original=projectRef.current;guard();
      }
      const video=await actualVideoFile(controller.signal);guard();
      const buffer=await decodeAudio(file);guard();
      const prepared=await prepareUploadedBgm({original,video,music:file,buffer,
        source:sourceRef.current?.projectId===original.id?sourceRef.current:undefined},controller.signal,
        (label,n)=>{if(jobRef.current===controller){setBusy(label);setProgress(n);}});guard();
      saveProject(original);await putAsset(original.id,'video',video);guard();
      const next=prepared.project;
      await Promise.all([putAsset(next.id,'video',video),putAsset(next.id,'source-audio',prepared.source.blob),
        putAsset(next.id,'revision-base',prepared.base),putAsset(next.id,'revision-draft',prepared.draft),
        putAsset(next.id,'revision-upload',prepared.upload),putAsset(next.id,'revision-data',prepared.dataBlob)]);guard();
      saveProject(next);commitProject(next);setSavedProjects(listProjects());setRevisionData(prepared.data);
      setRevisionBaseUrl(trackedUrl(prepared.base));setVariants([]);setActiveVariant('');setTimeNow(0);setSelectedCue(0);
      setVideoFile(video);commitSource({...prepared.source,projectId:next.id});setUseSourceReference(true);setReferenceAudio(false);
      setPreparationError('');setAutoAttempt(0);setModal(null);setDirty(false);
      openWorkspace('library-adapt');
      notify('原曲已保留，已按画面安排音乐段落。点击“按画面适配这首 BGM”完成补写与衔接。');
    }catch(error){if(!controller.signal.aborted)notify(msg(error),true);}
    finally{endJob(controller);}
  }
  async function loadRevisionAssets(p:ProjectData) {
    const meta=p.videoRevision;
    if(!meta){setRevisionData(null);setRevisionBaseUrl('');return null;}
    const [dataBlob,base,draft,upload]=await Promise.all(['revision-data','revision-base','revision-draft','revision-upload'].map(
      kind=>getAsset(p.id,kind as 'revision-data'|'revision-base'|'revision-draft'|'revision-upload')));
    if(!dataBlob||!base||!draft||!upload)throw new Error('新版适配媒体不完整，请从保留的原项目重新上传新版。');
    const hashes=await Promise.all([dataBlob,base,draft,upload].map(hashRevisionBlob));
    if(hashes[0]!==meta.dataSha256||hashes[1]!==meta.baseAudioSha256||hashes[2]!==meta.draftSha256||hashes[3]!==meta.uploadSha256)
      throw new Error('新版适配媒体校验失败，已停止提交和替换。');
    const data=JSON.parse(await dataBlob.text()) as VideoRevisionData;
    if(data.version!==1||data.projectId!==p.id||data.baseAudioSha256!==meta.baseAudioSha256||data.newVideoSha256!==p.videoSha256
      ||data.map.sourceKind!==meta.sourceKind||data.report.sourceKind!==meta.sourceKind)
      throw new Error('新版适配记录与当前项目不一致。');
    if(projectIdRef.current===p.id){setRevisionData(data);setRevisionBaseUrl(trackedUrl(base));}
    return {data,base,draft,upload};
  }
  async function runVideoRevision() {
    if(busy||jobRef.current||revisionActionRef.current||normalTaskPending||regionRecovery||missingMedia)return;
    const owner=projectRef.current,meta=owner.videoRevision;
    if(!meta)return;
    const pending=readVideoRevisionTask();
    if(pending&&pending.status!=='failed'&&pending.projectId!==owner.id){notify('请先打开上次适配的项目并找回任务。',true);return;}
    revisionActionRef.current=true;
    const controller=beginJob('适配新版 BGM');
    const guard=()=>{if(controller.signal.aborted||jobRef.current!==controller||projectIdRef.current!==owner.id)throw new DOMException('已停止等待','AbortError');};
    const onTask=(task:VideoRevisionTask|null)=>{setRevisionTask(task);if(task&&jobRef.current===controller)setBusy(task.message||'正在补写新版变化范围');};
    try {
      const assets=await loadRevisionAssets(owner);guard();
      if(!assets)throw new Error('缺少原曲适配记录。');
      const requiresGeneration=assets.data.report.repairRanges.length>0;
      let task=pending&&pending.status!=='failed'?pending:undefined;
      if(task&&(task.baseAudioSha256!==meta.baseAudioSha256||task.draftSha256!==meta.uploadSha256||task.baseRevisionId!==meta.baseRevisionId))
          throw new Error('找回的任务不是这首原曲的新版适配。');
      // A deterministic UUID also covers a local adaptation with no inference task.
      const hash=meta.dataSha256;
      const localId=`${hash.slice(0,8)}-${hash.slice(8,12)}-8${hash.slice(13,16)}-${((parseInt(hash[16],16)&3)|8).toString(16)}${hash.slice(17,20)}-${hash.slice(20,32)}`;
      let revisionId=task?.requestId||(!requiresGeneration?localId:undefined);
      let submittedFingerprint=meta.submittedFingerprint||'legacy-unrecorded';
      const complete=(adopted:AudioRevisionMeta,jobId?:string)=>{
        guard();
        const completed={...projectRef.current,audioRevisionId:adopted.id,audioFingerprint:adopted.fingerprint,audioKind:adopted.kind,
          videoRevision:{...meta,submittedFingerprint,status:'completed' as const,completedJobId:jobId},updatedAt:new Date().toISOString()};
        saveProject(completed);commitProject(completed);setSavedProjects(listProjects());
        const currentTask=readVideoRevisionTask();
        if(!currentTask||currentTask.projectId===owner.id&&(!task||currentTask.requestId===task.requestId)){
          saveVideoRevisionTask(null);setRevisionTask(null);
        }
        notify('新版 BGM 已保存。请同步试听变化处与收尾，原版也可随时打开对照。');
      };
      // Recover the durable local result before making any remote query/download.
      // The job-id fallback also recovers versions saved before stable revision IDs.
      const previous=revisionId?(await listAudioRevisions(owner.id)).find(item=>item.meta.id===revisionId||
        task?.jobId&&item.meta.generationSource?.provider==='ace-step15xl'&&item.meta.generationSource.jobId===task.jobId):undefined;
      guard();
      if(previous){
        if(await blobSha256(previous.blob)!==previous.meta.audioSha256)throw new Error('已保存的适配版本校验失败。');
        guard();
        const restored=await decodeAudio(previous.blob);guard();
        const adopted={...previous.meta,fingerprint:submittedFingerprint};
        if(adopted.fingerprint!==previous.meta.fingerprint){await putAudioRevision(owner.id,adopted,previous.blob);guard();}
        await putAsset(owner.id,'audio',previous.blob);guard();
        const v:Variant={id:adopted.id,title:adopted.title,kind:adopted.kind,blob:previous.blob,buffer:restored,
          url:trackedUrl(previous.blob),peaks:waveformPeaks(restored,190),fingerprint:adopted.fingerprint,created:adopted.created,revision:adopted};
        setVariants(current=>[...current.filter(item=>item.id!==v.id),v]);setActiveVariant(v.id);
        complete(adopted,task?.jobId||adopted.generationSource?.jobId);return;
      }
      const draft=await decodeAudio(assets.draft);guard();
      let buffer=draft;
      if(!task){
        // Commit the exact submitted input snapshot before the single generation POST
        // (or before saving the deterministic local-only result).
        submittedFingerprint=fingerprint(owner);
        const reserved={...projectRef.current,videoRevision:{...meta,submittedFingerprint,status:'ready' as const,completedJobId:undefined},updatedAt:new Date().toISOString()};
        saveProject(reserved);commitProject(reserved);
        if(requiresGeneration){
          const request=await makeVideoRevisionRequest(owner,assets.data,assets.upload);guard();
          task=await submitVideoRevision(request,controller.signal,onTask);guard();
          revisionId=task.requestId;
        }
      }
      if(requiresGeneration){
        if(!task)throw new Error('新版适配任务尚未保存。');
        const result=await waitVideoRevision(task,controller.signal,onTask);guard();
        task=result.task;
        const candidate=await decodeAudio(result.blob);guard();
        buffer=finalizeReconform(draft,candidate,assets.data.report).buffer;
      }
      if(!revisionId)throw new Error('新版适配版本编号无效。');
      const adopted=await addVariant(floatWav(buffer),buffer,meta.sourceKind==='uploaded-bgm'?'已有 BGM · 画面适配':'沿用原曲 · 新版适配',owner,submittedFingerprint,
        {id:revisionId,title:meta.sourceKind==='uploaded-bgm'?'已有 BGM 适配':'原曲适配新版',...(task?.jobId?{generationSource:{provider:'ace-step15xl',jobId:task.jobId,candidateIndex:0}}:{})},guard);
      guard();
      if(!adopted)throw new Error('新版音轨尚未保存，请找回原任务。');
      complete(adopted,task?.jobId);
    }catch(error){if(!controller.signal.aborted)notify(error instanceof TypeError&&readVideoRevisionTask()?.status==='unknown'
      ?'连接中断，已保存这次适配任务。点击“找回适配任务”即可继续。':msg(error),true);}
    finally{revisionActionRef.current=false;endJob(controller);}
  }
  function openRevisionParent() {
    const parent=listProjects().find(p=>p.id===project.videoRevision?.parentProjectId);
    if(parent)void loadProject(parent);else notify('原项目已不在项目库中；本工程仍保存原曲对照。',true);
  }
  async function analyze(ai:boolean) {
    if(busy||musicTaskPending||projectRef.current.videoRevision)return;
    const controller=beginJob(ai?'分析画面动作与叙事情绪':'分析画面运动节奏');
    try {
      if(projectRef.current.scoringMode==='narrative'){
        if(await prepareNarrativeIdentity(controller))notify('情绪转折已识别，可以直接生成连贯的纯音乐。');
        return;
      }
      let info=videoInfo;
      if(!info){const file=await actualVideoFile();info=await analyzeVideo(file,n=>setProgress(n*100),controller.signal);if(controller.signal.aborted||jobRef.current!==controller)return;setVideoInfo(info);setFrames(info.frames);}
      if(controller.signal.aborted)return;
      if(ai){
        setProgress(null);setBusy('Codex 正在理解关键帧与情绪走向');
        const vision=await analyzeCodexVision(info,controller.signal);
        if(controller.signal.aborted||jobRef.current!==controller)return;
        if(vision.kind==='codex'){
          commitProject(applyCodexVision(projectRef.current,vision.analysis));
          notify('Codex 画面理解已完成。请检查画面之间的动作、情绪和重音。');
        }else if(canAnalyze){
          setBusy('Codex 不可用，Gemini 正在理解画面');
          const response=await fetch('/api/analyze',{method:'POST',headers:{'Content-Type':'application/json',...(geminiKey?{'x-gemini-key':geminiKey}:{})},
            body:JSON.stringify({frames:info.frames.map(f=>({time:f.time,dataUrl:f.dataUrl})),duration:project.duration,style:project.style,brief:project.brief}),signal:controller.signal});
          const data=await response.json() as {error?:string;message?:string;cues:ScoreCue[];summary:string;bpm:number;hitPoints:number[]};if(controller.signal.aborted||jobRef.current!==controller)return;if(!response.ok)throw new Error(data.error||data.message||'画面分析失败。');
          update({cues:data.cues,summary:data.summary,bpm:Math.min(180,Math.max(50,data.bpm)),hitPoints:data.hitPoints,analysisKind:'ai'});
          notify('Gemini 动作与情绪分析已完成。请核对快速动作与重音。');
        }else{
          const local=inferVisualStyle(info);
          const rhythm=makeRhythmCues(info,local.suggestedMusicStyle);
          update({cues:rhythm.cues,bpm:rhythm.bpm,hitPoints:rhythm.hitPoints,
            summary:`${rhythm.summary}\n\n本地视觉建议：${local.label}；尚未识别剧情或人物情绪。Codex 不可用：${vision.reason}`,analysisKind:'rhythm'});
          notify('Codex 暂不可用，已使用本地画面特征和节奏分析。');
        }
      } else {
        const rhythm=makeRhythmCues(info,project.style);
        update({cues:rhythm.cues,summary:rhythm.summary,bpm:rhythm.bpm,hitPoints:rhythm.hitPoints,analysisKind:'rhythm'});
        notify('节奏分析完成。情绪为音乐方向建议，可手动修改。');
      }
      setSelectedCue(0);
    } catch(e){if(!controller.signal.aborted){if(projectRef.current.scoringMode==='narrative')setNarrativeIssue({projectId:projectRef.current.id,message:msg(e)});notify(msg(e),true);}}
    finally{endJob(controller);}
  }
  async function addVariant(_blob:Blob,buffer:AudioBuffer,kind:string,p=project,savedFingerprint?:string,
    options:Partial<Pick<AudioRevisionMeta,'id'|'title'|'parentId'|'rootId'|'scoreSource'|'generationSource'|'generationRoute'|'librarySource'|'structureEdit'|'previewDynamics'|'seamReview'|'edit'>> & {adopt?:boolean}={},guard:()=>void=()=>{}) {
    const {adopt=true,...metadata}=options;
    const id=metadata.id||newId(),title=metadata.title||`版本 ${variants.length+1}`;
    const blob=floatWav(buffer),audioSha256=await blobSha256(blob);
    guard();
    const librarySource=options.librarySource||(options.parentId?variants.find(v=>v.id===options.parentId)?.revision.librarySource:undefined);
    const parent=options.parentId?variants.find(v=>v.id===options.parentId)?.revision:undefined;
    const generationRoute=options.generationRoute||(parent?revisionGenerationRoute(parent):undefined);
    const revision:AudioRevisionMeta={id,rootId:id,title,kind,created:new Date().toISOString(),fingerprint:savedFingerprint===undefined?fingerprint(p):savedFingerprint||'legacy-unrecorded',audioSha256,...metadata,...(generationRoute?{generationRoute}:{}),...(librarySource?{librarySource}:{})};
    if(!revision.seamReview){const review=seamReviewForRevision(revision,buffer.duration);if(review)revision.seamReview=review;}
    await putAudioRevision(p.id,revision,blob);
    guard();
    if(projectIdRef.current!==p.id)return;
    if(adopt)await putAsset(p.id,'audio',blob);
    guard();
    const v:Variant={id,title,kind,blob,buffer,url:trackedUrl(blob),peaks:waveformPeaks(buffer,190),fingerprint:revision.fingerprint,created:revision.created,revision};
    setVariants(previous=>{const all=[...previous.filter(item=>item.id!==id),v],ids=new Set(retainAudioRevisionHistory(all.map(item=>item.revision),id).map(item=>item.id));return all.filter(item=>ids.has(item.id));});
    if(!adopt)return revision;
    setActiveVariant(id);
    setProject(current=>current.id===p.id?{...current,audioKind:kind,audioName:`${current.name}-${title}`,audioFingerprint:v.fingerprint,audioRevisionId:id,updatedAt:new Date().toISOString()}:current);setDirty(true);
    return revision;
  }
  async function previewRegion(start:number,end:number) {
    if(!variant||busy)return;
    pause();auditionRef.current=null;setAuditionId('');seek(start);
    const context=new AudioContext();previewContextRef.current=context;
    try {
      await context.resume();
      if(previewContextRef.current!==context)return;
      const source=context.createBufferSource(),volume=context.createGain();
      source.buffer=variant.buffer;volume.gain.value=project.musicVolume/100;
      source.connect(volume).connect(context.destination);
      source.onended=()=>{if(previewContextRef.current===context)pause();};
      previewEndRef.current=end;
      source.start(0,start,end-start);
      if(videoRef.current&&!missingMedia){await videoRef.current.play();setPlaying(true);}
    }catch(error){pause();notify(msg(error),true);}
  }
  async function runSectionConform(_andRegenerate=false) {
    if(busy||regionActionRef.current||!variant||revisionRecovery||musicTaskPending)return;
    const base=variant,owner=projectRef.current;
    const controller=beginJob('生成段落对位剪辑草稿');
    const guard=()=>{if(controller.signal.aborted||projectIdRef.current!==owner.id||activeVariantRef.current!==base.id)throw new Error('工程或音轨已切换，已停止段落对位剪辑。');};
    try {
      await new Promise(resolve=>setTimeout(resolve,30));guard();
      const conformed=conformSectionsToPicture(base.buffer,owner,{bpm:owner.bpm,style:owner.style,stylePrompt:currentModelPrompt?.stylePrompt});
      guard();
      const pendingRanges:AudioSeamIssue[]=conformed.repairRanges.map((range,index)=>({id:'conform-'+index,
        startSeconds:range.startSeconds,endSeconds:range.endSeconds,reason:range.reason,
        kind:range.kind.includes('placeholder')?'placeholder':'source-splice',status:'needs-repair'}));
      // Recheck old issues wherever the actual source audio survives this arrangement.
      for(const issue of seamReviewForRevision(base.revision,base.buffer.duration)?.pendingRanges||[]){
        for(const placement of conformed.placements){
          const from=Math.max(issue.startSeconds,placement.sourceUsedStartSeconds),until=Math.min(issue.endSeconds,placement.sourceUsedEndSeconds);
          if(until<=from)continue;
          pendingRanges.push({...issue,id:'conform-retained-'+placement.cueIndex+'-'+pendingRanges.length,
            startSeconds:placement.targetStartSeconds+from-placement.sourceUsedStartSeconds,
            endSeconds:Math.min(placement.targetEndSeconds,placement.targetStartSeconds+until-placement.sourceUsedStartSeconds)});
        }
      }
      const before=Math.round(conformed.alignmentBefore.overallAgreement*100),after=Math.round(conformed.alignmentAfterConform.overallAgreement*100);
      const saved=await addVariant(floatWav(conformed.buffer),conformed.buffer,'段落对位剪辑草稿 · 待核对',owner,base.fingerprint,{
        adopt:false,parentId:base.id,rootId:base.revision.rootId||base.id,title:'段落对位剪辑草稿（待试听）',
        seamReview:{version:1,durationSeconds:conformed.buffer.duration,listeningVerified:false,pendingRanges},
        ...(base.revision.generationSource?{generationSource:base.revision.generationSource}:{}),
        ...(base.revision.scoreSource?{scoreSource:{...base.revision.scoreSource,audioDurationSeconds:conformed.buffer.duration}}:{}),
        ...(base.revision.generationRoute?{generationRoute:base.revision.generationRoute}:{})},guard);
      if(!saved)throw new Error('段落对位草稿尚未保存。');
      const summary='已另存段落对位草稿，指标匹配度 '+before+'% → '+after+'%。'+(pendingRanges.length
        ?'仍有 '+pendingRanges.length+' 处占位或接点待处理；未自动采用或提交局部重绘。'
        :'未检测到待修范围；音乐连续性仍待同步试听。');
      setRegionMessage(summary);notify(summary+' 当前原曲保持采用，可到版本区对照草稿。');
    }catch(error){if(!controller.signal.aborted)notify(msg(error),true);}
    finally{endJob(controller);}
  }
  async function runRegionEdit(selection?:RegionSelection) {
    if(busy||regionActionRef.current||!variant||revisionRecovery)return;
    regionActionRef.current=true;
    const base=variant,owner=projectRef.current;
    const frozen=fingerprint(owner);
    const controller=beginJob(selection?'正在根据修改意见调整选区':'正在找回局部修改任务');
    const ensureBase=()=>{
      if(controller.signal.aborted||projectIdRef.current!==owner.id||activeVariantRef.current!==base.id||fingerprint(projectRef.current)!==frozen)throw new Error('原工程或音轨已切换。局部修改任务已保留，请回到原音轨找回。');
    };
    let task=readRegionEdit();
    let applying=false,candidateRejected=false;
    try {
      if(task){
        const saved=(await listAudioRevisions(owner.id)).find(item=>item.meta.edit?.requestId===task!.requestId);
        ensureBase();
        if(saved){
          if(await blobSha256(saved.blob)!==saved.meta.audioSha256)throw new Error('已保存修改版的音频无法核对。');
          const buffer=await decodeAudio(saved.blob);ensureBase();
          await putAsset(owner.id,'audio',saved.blob);ensureBase();
          const v:Variant={id:saved.meta.id,title:saved.meta.title,kind:saved.meta.kind,created:saved.meta.created,
            fingerprint:saved.meta.fingerprint,blob:saved.blob,buffer,url:trackedUrl(saved.blob),peaks:waveformPeaks(buffer,190),revision:saved.meta};
          setVariants(previous=>{const all=[...previous.filter(item=>item.id!==v.id),v],ids=new Set(retainAudioRevisionHistory(all.map(item=>item.revision),v.id).map(item=>item.id));return all.filter(item=>ids.has(item.id));});
          setActiveVariant(v.id);update({audioRevisionId:v.id,audioFingerprint:v.fingerprint,audioKind:v.kind});
          saveRegionEdit(null);setRegionTask(null);setRegionMessage('已找回并采用保存的修改版，没有再次生成。');return;
        }
      }
      const baseHash=await blobSha256(base.blob);ensureBase();
      if(baseHash!==base.revision.audioSha256)throw new Error('原音轨内容与版本记录不一致，已停止局部修改。');
      const changed=(value:RegionEditTask|null)=>{setRegionTask(value);if(value)setRegionMessage(value.message||'正在处理局部修改');};
      if(selection){
        const startFrame=Math.max(0,frameAtOrAfter(selection.startSeconds,base.buffer.sampleRate));
        const endFrame=Math.min(base.buffer.length,frameAtOrAfter(selection.endSeconds,base.buffer.sampleRate));
        const startSec=startFrame/base.buffer.sampleRate,endSec=endFrame/base.buffer.sampleRate;
        if(base.revision.scoreSource){
          if(endFrame-startFrame<base.buffer.sampleRate*.5)throw new Error('请选择至少 0.5 秒的音乐。');
          task=await submitRegionEdit({...selection,startSeconds:startSec,endSeconds:endSec,
            projectId:owner.id,projectName:owner.name,baseRevisionId:base.id,baseAudioSha256:baseHash,
            audioDurationSeconds:base.buffer.duration,source:base.revision.scoreSource},controller.signal,changed);
        }else if(base.revision.generationSource?.provider==='suno'){
          const spanSec=endSec-startSec;
          if(spanSec<SUNO_INFILL_MIN_SECONDS-.05||spanSec>SUNO_INFILL_MAX_SECONDS+.05){
            throw new Error(`Suno 局部调整选区需在 ${SUNO_INFILL_MIN_SECONDS}–${SUNO_INFILL_MAX_SECONDS} 秒之间。`);
          }
          setBusy('核对 Suno 原曲编号与局部调整参数');
          const sunoSource=await getSunoRegionSource(base.revision.generationSource.jobId,base.revision.generationSource.candidateIndex,base.buffer.duration,undefined,currentModelPrompt?.stylePrompt,controller.signal);
          ensureBase();
          const plan=buildSunoInfillPlan({durationSeconds:base.buffer.duration,startSeconds:startSec,endSeconds:endSec,instruction:selection.instruction,
            stylePrompt:sunoSource.stylePrompt||currentModelPrompt?.stylePrompt,bpm:owner.bpm,style:owner.style,hitPointsInWindow:owner.hitPoints});
          task=await submitRegionEdit({...selection,startSeconds:startSec,endSeconds:endSec,
            projectId:owner.id,projectName:owner.name,baseRevisionId:base.id,baseAudioSha256:baseHash,
            audioDurationSeconds:base.buffer.duration,source:{...sunoSource,stylePrompt:plan.musicStyle,infillLyrics:plan.infillLyrics}},controller.signal,changed);
        }else{
          throw new Error('这首音轨未保留局部调整来源，请先生成一首 Suno 或 YuE2 配乐。');
        }
      }
      if(!task)throw new Error('没有可找回的局部修改任务。');
      if(task.projectId!==owner.id||task.baseRevisionId!==base.id||task.baseAudioSha256!==baseHash)throw new Error('请打开提交时的工程，并选择原音轨后找回局部修改。');
      setBusy('正在生成选区音乐，原曲已保留');
      const completed=await waitRegionEdit(task,controller.signal,value=>{task=value;changed(value);});
      ensureBase();setBusy('核对新音乐并替换选区');
      const rate=base.buffer.sampleRate,start=frameAtOrAfter(task.startSeconds,rate),end=Math.min(base.buffer.length,frameAtOrAfter(task.endSeconds,rate));
      if(task.source.provider==='suno'){
        const candidateBlobs=completed.blobs?.length?completed.blobs:[completed.blob];
        const decodedCandidates=await Promise.all(candidateBlobs.map(blob=>decodeAudio(blob)));ensureBase();
        let sunoFit:ReturnType<typeof fitSunoRegionInfill>;
        try{sunoFit=fitSunoRegionInfill({original:base.buffer,candidates:decodedCandidates.length===1?[decodedCandidates[0]]:[decodedCandidates[0],decodedCandidates[1]],start:task.startSeconds,end:task.endSeconds,picture:owner,fadeSeconds:.12});}
        catch(error){candidateRejected=true;throw new Error(`${msg(error)} 原曲已保留，可调整选区或意见后重新生成。`);}
        ensureBase();applying=true;
        await addVariant(floatWav(sunoFit.buffer),sunoFit.buffer,'Suno 局部调整 · 纯音乐',owner,base.fingerprint,{
          parentId:base.id,rootId:base.revision.rootId||base.id,title:`Suno 局部调整 ${precise(start/rate)}–${precise(end/rate)}`,
          generationSource:base.revision.generationSource,
          seamReview:reviewAfterRegionReplacement(seamReviewForRevision(base.revision,base.buffer.duration),sunoFit.regionReport,task.requestId),
          edit:{startSeconds:sunoFit.regionReport.requestedStartSeconds,endSeconds:sunoFit.regionReport.requestedEndSeconds,instruction:task.instruction,requestId:task.requestId,summary:task.summary,report:sunoFit.regionReport}},ensureBase);
        if(controller.signal.aborted||projectIdRef.current!==owner.id||fingerprint(projectRef.current)!==frozen)throw new Error('修改版已保存，可稍后找回；没有继续处理。');
        saveRegionEdit(null);setRegionTask(null);setRegionMessage(`${task.summary} 选区外音频已逐采样保留；本次采用范围已保存；未覆盖的旧问题继续保留，新桥入口与出口待同步试听。`);
        seek(Math.max(0,start/rate-.5));notify('Suno 局部候选已保存，接点待试听。原版和修改版均保留。');
      }else{
        const candidate=await decodeAudio(completed.blob);ensureBase();
        // Only the new selected phrase is fitted; the original song never enters
        // a time stretch or resampler. Whole-song generation keeps its strict gate.
        let fit:ReturnType<typeof fitRegionRendition>;
        try{fit=fitRegionRendition({candidate,referenceDuration:base.buffer.duration,start:task.startSeconds,end:task.endSeconds});}
        catch(error){candidateRejected=true;throw new Error(`${msg(error)} 原曲已保留，可调整意见后重新生成。`);}
        const replacement=new AudioBuffer({numberOfChannels:fit.buffer.numberOfChannels,length:end-start,sampleRate:rate});
        for(let channel=0;channel<replacement.numberOfChannels;channel++){
          const input=fit.buffer.getChannelData(channel),output=replacement.getChannelData(channel);
          for(let i=0;i<output.length;i++){
            const at=i/rate*fit.buffer.sampleRate,left=Math.min(input.length-1,Math.floor(at)),right=Math.min(input.length-1,left+1);
            output[i]=input[left]+(input[right]-input[left])*(at-left);
          }
        }
        const edited=replaceMusicRegion({original:base.buffer,replacement,start:start/rate,end:end/rate,fadeSeconds:.12});
        edited.report.limitations.push(...fit.report.limitations);
        ensureBase();applying=true;
        const source:AudioScoreSource={...task.source,jobId:completed.task.jobId!,candidateIndex:0,audioDurationSeconds:edited.buffer.duration};
        await addVariant(floatWav(edited.buffer),edited.buffer,'局部修改 · 纯音乐',owner,base.fingerprint,{
          parentId:base.id,rootId:base.revision.rootId||base.id,title:`局部修改 ${precise(start/rate)}–${precise(end/rate)}`,scoreSource:source,
          seamReview:reviewAfterRegionReplacement(seamReviewForRevision(base.revision,base.buffer.duration),edited.report,task.requestId),
          edit:{startSeconds:edited.report.requestedStartSeconds,endSeconds:edited.report.requestedEndSeconds,instruction:task.instruction,requestId:task.requestId,summary:task.summary,report:edited.report}},ensureBase);
        if(controller.signal.aborted||projectIdRef.current!==owner.id||fingerprint(projectRef.current)!==frozen)throw new Error('修改版已保存，可稍后找回；没有继续处理。');
        saveRegionEdit(null);setRegionTask(null);setRegionMessage(`${task.summary} 选区外音频已逐采样保留；本次采用范围已保存；未覆盖的旧问题继续保留，新桥入口与出口待同步试听。`);
        seek(Math.max(0,start/rate-.5));notify('局部修改已生成，接点待试听。原版和修改版均保留。');
      }
    }catch(error){
      const saved=readRegionEdit();
      if(saved?.status==='completed'&&candidateRejected&&!applying&&!controller.signal.aborted){
        const failed={...saved,status:'failed' as const,message:msg(error)};saveRegionEdit(failed);setRegionTask(failed);
      }else setRegionTask(saved);
      if(!controller.signal.aborted){setRegionMessage(msg(error));notify(msg(error),true);}
    }finally{endJob(controller);regionActionRef.current=false;}
  }
  function openSource() {
    if(busy)return;
    if(missingMedia||!videoUrl){notify('请先导入画面，再提取声音源码。');return;}
    pause();setModal('source');
  }
  async function useSoundSource(result:SourceResult) {
    const ownerId=projectRef.current.id;
    const sourceSha256=await blobSha256(result.blob);
    if(projectRef.current.id!==ownerId)return;
    const motionGuide=extractMotionMusicGuide(result.buffer,sourceSha256);
    const hits=[...project.hitPoints];
    for(const point of result.analysis.hitPoints){if(hits.length<40&&hits.every(h=>Math.abs(h-point)>.18))hits.push(point);}
    const next:ProjectData={...project,sourceMode:result.mode,sourceSummary:buildSourcePrompt(result.analysis,result.mode),motionGuide,hitPoints:hits.sort((a,b)=>a-b),referenceMode:'source'};
    commitProject(next);
    commitSource({...result,projectId:ownerId});
    setUseSourceReference(true);setReferenceAudio(false);
    await addVariant(result.blob,result.buffer,`声音源码 · ${sourceModeLabel(result.mode)}`,next);
    try{await putAsset(project.id,'source-audio',result.blob);}catch(e){notify(msg(e),true);}
    setModal(null);seek(0);
    notify('声音源码与候选重音点已带回。可先同步试听，再按音乐方向生成最终配乐。');
  }
  async function generate() {
    if(busy||revisionRecovery||project.videoRevision?.status==='ready'||project.videoRevision?.sourceKind==='uploaded-bgm'){notify('请先完成当前新版适配。',true);return;}
    if(!videoUrl||missingMedia){notify('请先导入画面或关联工程视频。');return;}
    if(projectRef.current.scoringMode==='narrative'&&!hasNarrativeAnalysis(projectRef.current)){continueNarrative();return;}
    if(engine!=='draft'&&!canAI){openSettings();notify('AI 配乐需要连接 ElevenLabs。快速草稿可以直接使用。');return;}
    const controller=beginJob(engine==='draft'?'编排并渲染配乐草稿':'正在生成 AI 配乐');
    try {
      let blob:Blob, buffer:AudioBuffer;
      if(engine==='draft'){
        buffer=await renderScore({duration:project.duration,bpm:project.bpm,style:project.style,scoringMode:project.scoringMode,seed:Date.now()%2147483647,intensity:project.intensity,motionGuide:project.motionGuide,fadeIn:0,fadeOut:0,hitPoints:project.hitPoints,cues:project.cues},n=>{if(!controller.signal.aborted)setProgress(n);});
        if(controller.signal.aborted)return;
        blob=audioBufferToWav(buffer);
      } else {
        const headers:Record<string,string>=elevenKey?{'x-eleven-key':elevenKey}:{};
        let body:FormData|string;
        if(engine==='video'){
          let file=await actualVideoFile();
          const sourceGuide=useSourceReference&&sourceReady?sourceReference:null;
          if(sourceGuide){
            setBusy('合成声音源码参考视频，请保持工作台在前台');
            const reference=await exportMixedVideo({videoUrl,audioBuffer:sourceGuide.buffer,duration:project.duration,width:project.width,height:project.height,musicVolume:100,originalVolume:0,fadeIn:0,fadeOut:0,maxWidth:640,maxHeight:360,videoBitsPerSecond:850000,onProgress:n=>{if(!controller.signal.aborted)setProgress(n);},signal:controller.signal});
            if(controller.signal.aborted)return;
            file=new File([reference.blob],`motion-reference.${reference.extension}`,{type:reference.blob.type});
          }
          if(file.size>30*1024*1024)throw new Error('直接 AI 视频配乐上限为 30 MB。请压缩视频，或改用“AI 段落配乐”（仅发送配乐方案）。');
          const description=[sourceGuide?'The audio is a non-melodic motion timing guide. Follow its pauses, dynamics and accent timings, but compose the requested musical instrumentation.':null,`Music direction: ${project.bpm} BPM, intensity ${project.intensity}/100. Fade in over ${project.fadeIn} seconds; resolve and fade out over the final ${project.fadeOut} seconds.`,combinedBrief(project)].filter(Boolean).join('\n');
          const form=new FormData();form.append('file',file);form.append('duration',String(project.duration));form.append('description',description);
          form.append('style',project.style);form.append('model','music_v2_5');form.append('sfx',String(addSfx));form.append('useAudioReference',String(!!sourceGuide||referenceAudio));
          body=form;setProgress(null);setBusy(sourceGuide?'ElevenLabs 正在参考动作源码生成音乐':'ElevenLabs 正在根据画面生成音乐');
        } else {
          headers['Content-Type']='application/json';
          body=JSON.stringify({duration:project.duration,bpm:project.bpm,style:project.style,brief:combinedBrief(project),cues:project.cues,hitPoints:project.hitPoints,intensity:project.intensity,motionGuide:project.motionGuide,fadeIn:project.fadeIn,fadeOut:project.fadeOut,model:'music_v2_5'});
          setBusy('ElevenLabs 正在编排并生成分段音乐');
        }
        const response=await fetch('/api/music',{method:'POST',headers,body,signal:controller.signal});
        if(!response.ok){const data=await response.json().catch(()=>({error:'配乐生成失败。'})) as {error?:string;message?:string};throw new Error(data.error||data.message||'配乐生成失败。');}
        blob=await response.blob();if(controller.signal.aborted)return;
        setBusy('读取生成的音轨');buffer=await decodeAudio(blob);
      }
      if(controller.signal.aborted)return;
      await addVariant(blob,buffer,engine==='draft'?'本地合成草稿':engine==='video'?'AI 视频配乐':'AI 段落配乐');
      seek(0);notify((engine==='draft'?'配乐草稿已生成。按空格键同步试听，可换一版比较。':'AI 配乐已生成，可与画面同步试听。')+(project.scoringMode==='narrative'?'情绪变化与音乐衔接请同步试听。':''));
    }catch(e){if(!controller.signal.aborted)notify(msg(e),true);}
    finally{endJob(controller);}
  }
  async function importMusic(file:File,kind='导入音轨',currentProject=projectRef.current):Promise<boolean> {
    if(file.size>60*1024*1024){notify('音频文件请控制在 60 MB 内。',true);return false;}
    const controller=beginJob('读取你的音轨');
    try {const buffer=await decodeAudio(file);if(controller.signal.aborted)return false;await addVariant(file,buffer,kind,currentProject);notify('音轨已导入，从视频起点同步播放。');return true;}
    catch(e){if(!controller.signal.aborted)notify(msg(e),true);return false;}
    finally{endJob(controller);}
  }
  async function importGeneratedAudio(provider:CandidateProvider,jobId:string,ownerProjectId:string,candidateCount?:number,requestedIndex?:0|1):Promise<ImportOutcome> {
    const manual=requestedIndex!==undefined;
    if(manual&&jobRef.current)return 'stopped';
    const brand=MUSIC_PROVIDER_LABELS[provider];
    const jobUrl=provider!=='suno'?yueJobUrl(jobId):`/api/suno/jobs/${encodeURIComponent(jobId)}`;
    const audioUrl=(index:0|1)=>provider!=='suno'?yueAudioUrl(jobId,index):`${jobUrl}/audio${index?'/1':''}`;
    const updateJob=(patch:CandidateJobPatch)=>{
      // A failed manual choice must not invalidate the current usable song or its siblings.
      if(manual&&patch.imported!==true){if(patch.message)notify(patch.message,true);return;}
      if(provider!=='suno')patchYue(patch);
      else setSunoJob(previous=>({...previous,...patch}));
    };
    if(projectIdRef.current!==ownerProjectId){
      updateJob({status:'completed',imported:false,message:'音轨已经生成。请先打开提交任务时的工程，再点击“获取已生成音轨”。'});
      return 'stopped';
    }
    const controller=beginJob(`核对 ${brand} 音轨与画面`);
    try {
      updateJob({status:'completed',stage:'取回并核对候选音轨',message:undefined,qualityRejected:false,endingRetryRequired:false,fitPolicyVersion:MUSIC_FIT_POLICY_VERSION});
      const statusResponse=await fetch(jobUrl,{signal:controller.signal});
      if(!statusResponse.ok)throw new Error(`无法核对 ${brand} 原任务。`);
      const status=await statusResponse.json() as CandidateServerJob;
      if(controller.signal.aborted||projectIdRef.current!==ownerProjectId)return 'stopped';
      if(status.id!==jobId||status.status!=='completed'||provider!=='suno'&&(status.provider!==provider||status.mode!==(readYueJob().mode||companyMusicMode(provider))))throw new Error(`${brand} 原任务身份或完成状态无法核对。`);
      candidateCount=status.candidateCount;
      if(provider!=='suno'){
        if(!matchesYueReceipt(readYueJob(),status,ownerProjectId)){
          updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,stage:'乐谱来源无法核对',message:'原任务的乐谱校验值与本机保存的请求不一致；已停止自动导入，候选可下载核对。'});
          return 'stopped';
        }
      }
      if(provider!=='suno'&&(provider!=='yue2'||status.mode==='text')&&!hasCompleteReferenceAudit(status,provider,projectRef.current.duration)){
        updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,stage:'参考来源无法核对',message:'模型、草稿、画面方案或原任务回执不一致，已停止自动导入；候选仍可下载核对。'});
        return 'stopped';
      }
      const minimaxCompletion=provider==='minimax-music3'?verifiedMinimaxCompletion(status,projectRef.current.duration):undefined;
      if(provider==='suno'&&status.mode==='text'&&(!matchesSunoStructureReceipt(savedSunoJob(),status,ownerProjectId)||!hasCompleteSunoStructureAudit(status))) {
        updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,stage:'画面结构回执无法核对',message:'Suno 画面结构、纯音乐设置或原任务回执不一致；原候选保留，未自动采用。'});
        return 'stopped';
      }
      if(provider==='minimax-music3'&&!minimaxCompletion){
        updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,stage:'结束回执无法核对',message:'此任务缺少可信的结束回执；候选可下载试听，暂不自动采用。'});
        return 'stopped';
      }
      if(provider==='yue2'){
        const audit=status.generationAudit;
        const expectedAbcSha256=verifiedYueAbcSha256(status);
        if(!hasCompleteYueAudit(status)){
          const message=!expectedAbcSha256
            ? '音乐草稿与转谱来源无法核对，已停止自动导入；候选仍可下载核对。'
            : audit?.truncated===true
            ? '生成达到时长上限，无法确认完整收束；请下载试听，或调整乐谱后重新生成。'
            : audit&&audit.abcSha256!==expectedAbcSha256
              ? '生成完整性记录与原生乐谱不匹配；已停止自动导入，候选仍可下载核对。'
              : '缺少可信的原生生成完整性记录，无法确认完整收束；候选仍可下载试听。';
          updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,stage:'生成完整性未通过',message});
          return expectedAbcSha256&&audit?.truncated===true&&audit.abcSha256===expectedAbcSha256&&Number.isFinite(audit.frames)&&audit.frames>0 ? 'quality-failed' : 'stopped';
        }
      }
      const currentScoreMatches=async()=>{
        if(controller.signal.aborted||projectIdRef.current!==ownerProjectId)return false;
        if(provider==='suno'&&status.mode==='prompt-only')return true;
        const matched=await scoreStillMatches(status.scoreSha256,()=>projectRef.current);
        return !controller.signal.aborted&&projectIdRef.current===ownerProjectId&&matched;
      };
      const rejectChangedScore=()=>updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,stage:'工程方案已变化',message:'提交后当前视频或配乐参数已变化，不能把旧候选按新方案评分或自动导入。请还原原方案，或明确重新生成；原候选仍可下载手动试听。'});
      if(!await currentScoreMatches()){rejectChangedScore();return 'stopped';}
      if(candidateCount!==1&&candidateCount!==2){
        updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,stage:'候选数量无效',message:'当前任务没有可核对的候选音轨。请检查原任务。'});
        return 'stopped';
      }
      if(requestedIndex!==undefined&&requestedIndex>=candidateCount)throw new Error('这首音轨不在当前任务中。');
      const indices: (0|1)[]=requestedIndex!==undefined?[requestedIndex]:candidateCount===1?[0]:[0,1];
      const responses=await Promise.all(indices.map(index=>fetch(audioUrl(index),{signal:controller.signal})));
      if(responses.some(response=>!response.ok))throw new Error('任务已完成，但候选音轨未全部取回。请检查原任务。');
      const blobs=await Promise.all(responses.map(response=>response.blob()));
      if(blobs.some(blob=>!blob.size))throw new Error(`${brand} 返回了空音轨，请检查原任务。`);
      const buffers=await Promise.all(blobs.map(blob=>decodeAudio(blob)));
      if(controller.signal.aborted||projectIdRef.current!==ownerProjectId)return 'stopped';
      if(provider!=='suno'&&provider!=='yue2'&&buffers.some(buffer=>Math.abs(buffer.duration-(status.referenceAudit?.outputDurationSeconds??0))>0.05)){
        updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,stage:'音频回执无法核对',message:'实际音频时长与此任务生成回执不一致，已停止自动导入。'});
        return 'stopped';
      }
      if(!await currentScoreMatches()){rejectChangedScore();return 'stopped';}
      if(status.mode!=='text'&&minimaxCompletion&&buffers.some(buffer=>!checkMusicTail(buffer).accepted)){
        updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,endingRetryRequired:true,stage:'尾音检查未通过',
          message:`${minimaxCompletion.stopReason==='limit'?'音轨达到生成时长上限':'音轨已自然停止'}，原始尾音检查未通过；候选已保留可下载试听，暂不自动采用。`});
        return 'quality-failed';
      }
      const current=projectRef.current;
      const comparison=compareMusicCandidates(buffers,current);
      if(status.mode==='text'&&supportsStructureOriginal(provider)){
        const guard=()=>{if(controller.signal.aborted||projectIdRef.current!==ownerProjectId||scoreInputSnapshot(projectRef.current)!==scoreInputSnapshot(current))throw new Error('画面或配乐方案已变化，停止采用；原曲和已有版本保留。');};
        const outcomes:(Awaited<ReturnType<typeof fitStructureMusic>>&{original:AudioRevisionMeta;index:0|1})[]=[];
        for(let n=0;n<buffers.length;n++){
          guard();
          const index=indices[n],blob=floatWav(buffers[n]),audioSha256=await blobSha256(blob);
          guard();
          const saved=(await listAudioRevisions(ownerProjectId)).find(item=>item.meta.generationSource?.provider===provider
            &&item.meta.generationSource.jobId===jobId&&item.meta.generationSource.candidateIndex===index&&!item.meta.structureEdit);
          guard();
          const original:AudioRevisionMeta=saved?.meta||{id:newId(),title:`${brand} · 模型原曲`,kind:'文字原创 · 未经剪辑',created:new Date().toISOString(),fingerprint:fingerprint(current),audioSha256,generationRoute:'structure-original',
            generationSource:{provider,jobId,candidateIndex:index,unprocessed:true}};
          if(original.audioSha256!==audioSha256)throw new Error('已保存的模型原曲发生变化，停止采用。');
          if(!saved){await putAudioRevision(ownerProjectId,original,blob);guard();
            const raw:Variant={id:original.id,title:original.title,kind:original.kind,blob,buffer:buffers[n],url:trackedUrl(blob),peaks:waveformPeaks(buffers[n],190),fingerprint:original.fingerprint,created:original.created,revision:original};
            setVariants(previous=>previous.some(v=>v.id===raw.id)?previous:[...previous,raw]);
          }
          const eligible=comparison.selectedCandidateIndex!==null&&comparison.ranked.some(item=>item.candidateIndex===n&&item.structurallyEligible);
          const fitted=eligible?await fitStructureMusic(buffers[n],current,{pictureSha256:status.scoreSha256!,originalAudioSha256:audioSha256,bpm:current.bpm,signal:controller.signal,
            onProgress:label=>{if(!controller.signal.aborted){setBusy(label);updateJob({stage:label});}}}):{buffer:null,report:null,reason:'原曲尚未通过完整结构检查，保留候选待试听或剪辑；未自动采用。'};
          guard();outcomes.push({...fitted,original,index});
        }
        const best=comparison.selectedCandidateIndex===null?undefined:comparison.ranked.filter(item=>item.structurallyEligible).map(item=>outcomes[item.candidateIndex]).find(item=>item.buffer&&item.report);
        if(!best?.buffer||!best.report){updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,stage:'原曲已保留，调整未通过',
          endingRetryRequired:Boolean(minimaxCompletion),message:outcomes.map(item=>item.reason).filter(Boolean).join('；')+' 可在版本区试听模型原曲，已有 BGM 保留。'});return 'quality-failed';}
        if(!await currentScoreMatches()){rejectChangedScore();return 'stopped';}
        guard();pause();auditionRef.current=null;setAuditionId('');
        await addVariant(audioBufferToWav(best.buffer),best.buffer,`${brand} · 基于画面结构生成`,current,undefined,
          {title:`${brand} · 画面适配版`,parentId:best.original.id,rootId:best.original.id,structureEdit:best.report,generationRoute:generationRouteFromMode(status.mode),generationSource:{provider,jobId,candidateIndex:best.index}},guard);
        guard();seek(0);
        updateJob({status:'completed',candidateCount,imported:true,qualityRejected:false,endingRetryRequired:false,stage:'原创 BGM 已加入试听区',
          message:`基于画面结构生成，未制作或上传音乐预演。原曲 ${best.report.sourceDurationSeconds.toFixed(2)} 秒，当前 ${best.report.outputDurationSeconds.toFixed(2)} 秒；开头与结尾保留，模型原曲和之前版本可随时切回。请同步试听曲风、情绪与旋律。`});
        return 'accepted';
      }
      if(comparison.selectedCandidateIndex===null){
        updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,stage:'原曲结构待调整',message:'全部原曲候选均未通过结构检查；候选保留可试听，未将最高分当作通过。'});
        return 'quality-failed';
      }
      let fitBuffers=buffers;
      let previewDynamics:PreviewDynamicsReport[]|undefined;
      if(provider==='ace-step15xl'&&status.mode==='reference'&&status.referenceAudit?.previewControl==='semantic-codes-without-timbre'){
        updateJob({stage:'按预演整理音乐强弱',message:'预演用于结构与动态；新曲按画面风格重新配器，不混入预演的乐器声。'});
        const response=await fetch(`${yueJobUrl(jobId)}/draft`,{signal:controller.signal});
        if(!response.ok)throw new Error('原任务预演未能取回；生成原曲已保留，停止动态混音。');
        const previewBlob=await response.blob();
        if(await blobSha256(previewBlob)!==status.draftSha256)throw new Error('原任务预演校验不一致，停止动态混音。');
        const preview=await decodeAudio(previewBlob),mixed=[];
        for(const buffer of buffers){
          if(!await currentScoreMatches()){rejectChangedScore();return 'stopped';}
          mixed.push(applyPreviewDynamics(buffer,preview,{previewSha256:status.draftSha256!,originalAudioSha256:await blobSha256(floatWav(buffer)),bpm:current.bpm}));
        }
        fitBuffers=mixed.map(item=>item.buffer);previewDynamics=mixed.map(item=>item.report);
      }
      const comparedIndex=comparison.selectedCandidateIndex;
      const candidates:readonly [AudioBuffer]=[fitBuffers[comparedIndex]];
      if(!current.motionGuide){
        updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,stage:'缺少声音源码核对数据',message:'当前工程缺少声音源码动态，无法确认成曲是否跟随画面。请重新分析视频；原候选已保留。'});
        return 'stopped';
      }
      const fitOptions={candidates,videoDuration:current.duration,hitPoints:current.hitPoints,cues:current.cues,motionGuide:current.motionGuide,scoringMode:current.scoringMode};
      const fit=provider==='yue2'?fitYueMusicToVideo(fitOptions,hasCompleteYueAudit(status))
        :minimaxCompletion?.stopReason==='eos'?fitMiniMaxMusicToVideo(fitOptions,minimaxCompletion):fitMusicToVideo(fitOptions);
      if(!fit.report.accepted||!fit.buffer){
        const reason=fit.report.candidates.map(candidate=>`第 ${indices[comparedIndex]+1} 首：${candidate.issues.join('；')||'未通过质量核对'}`).join(' ');
        updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,
          endingRetryRequired:Boolean(minimaxCompletion&&(minimaxCompletion.stopReason==='limit'||fit.report.minimaxEnding?.outputTail?.accepted===false)),
          stage:'未达到自动导入标准',message:`候选音轨未满足整曲长度与画面节奏要求。${reason}`});
        return 'quality-failed';
      }
      if(minimaxCompletion&&!checkMusicTail(fit.buffer).accepted){
        updateJob({status:'completed',candidateCount,imported:false,qualityRejected:true,endingRetryRequired:true,stage:'适配后尾音检查未通过',
          message:'整曲适配后的尾音检查未通过；原始候选已保留可下载试听，暂不自动采用。'});
        return 'quality-failed';
      }
      const selectedIndex=indices[comparedIndex],selected=selectedIndex+1;
      const dynamics=previewDynamics?.[comparedIndex];
      let original:AudioRevisionMeta|undefined;
      if(dynamics){
        const blob=floatWav(buffers[comparedIndex]);
        original=(await listAudioRevisions(ownerProjectId)).find(item=>item.meta.generationSource?.provider===provider
          &&item.meta.generationSource.jobId===jobId&&item.meta.generationSource.candidateIndex===selectedIndex&&item.meta.generationSource.unprocessed)?.meta;
        if(original&&original.audioSha256!==dynamics.originalAudioSha256)throw new Error('已保存的生成原曲与当前音频不一致。');
        if(!original){
          original={id:newId(),title:`${brand} · 重配器原曲`,kind:'预演结构引导 · 未经动态混音',created:new Date().toISOString(),fingerprint:fingerprint(current),
            audioSha256:dynamics.originalAudioSha256,generationRoute:'guided-draft',generationSource:{provider,jobId,candidateIndex:selectedIndex,unprocessed:true}};
          await putAudioRevision(ownerProjectId,original,blob);
          if(!await currentScoreMatches()){rejectChangedScore();return 'stopped';}
          const raw:Variant={id:original.id,title:original.title,kind:original.kind,blob,buffer:buffers[comparedIndex],url:trackedUrl(blob),
            peaks:waveformPeaks(buffers[comparedIndex],190),fingerprint:original.fingerprint,created:original.created,revision:original};
          setVariants(previous=>previous.some(item=>item.id===raw.id)?previous:[...previous,raw]);
        }
      }
      const wav=audioBufferToWav(fit.buffer);
      const scoreSource=provider==='yue2'?await getAudioScoreSource(jobId,selectedIndex,fit.buffer.duration,controller.signal):undefined;
      if(scoreSource&&scoreSource.abcSha256!==verifiedYueAbcSha256(status))throw new Error('取回的乐谱与实际生成记录不一致，已保留原配乐。');
      if(controller.signal.aborted||projectIdRef.current!==ownerProjectId)return 'stopped';
      pause();auditionRef.current=null;setAuditionId('');
      if(!await currentScoreMatches()){rejectChangedScore();return 'stopped';}
      await addVariant(wav,fit.buffer,`${brand} 纯器乐 · 第 ${selected} 首 · 整曲适配`,current,undefined,{scoreSource,generationRoute:generationRouteFromMode(status.mode),generationSource:{provider,jobId,candidateIndex:selectedIndex},
        ...(dynamics&&original?{parentId:original.id,rootId:original.id,previewDynamics:dynamics}:{})},()=>{if(controller.signal.aborted||projectIdRef.current!==ownerProjectId)throw new Error('采用已取消。');});
      if(controller.signal.aborted||projectIdRef.current!==ownerProjectId)return 'stopped';
      seek(0);
      const exactLength=fit.report.outputSamples===fit.report.targetSamples;
      updateJob({status:'completed',candidateCount,qualityRejected:false,endingRetryRequired:false,fitPolicyVersion:MUSIC_FIT_POLICY_VERSION,stage:'整曲已加入试听区',imported:true,
        message:`已选第 ${selected} 首；${fit.report.candidates[fit.report.selectedIndex].performanceAdaptation?`原曲 ${fit.report.sourceDurationSeconds.toFixed(3)} 秒，已整曲保音高变速；`:''}全曲 ${fit.report.outputDurationSeconds?.toFixed(3)} 秒，${exactLength?'与画面按采样精确对齐':`与画面相差 ${Math.abs((fit.report.outputDurationSeconds??0)-current.duration).toFixed(2)} 秒，小于 2 秒，保留完整原曲`}。无剪接、循环或补静音。${dynamics?'已按原任务预演做平滑动态混音，未混入预演采样；重配器原曲另存保留，音色和情绪请同步试听。':'重音强弱仅供参考。'}可直接同步试听或导出。${minimaxCompletion?.stopReason==='eos'?'MiniMax 自然 EOS 已核对，原始与适配后尾音检查均通过。':minimaxCompletion?.stopReason==='limit'?'此曲达到生成时长上限，已通过尾音衰减检查；完整收尾仍需试听。':''}${current.scoringMode==='narrative'?'情绪变化与音乐衔接请同步试听。':''}`});
      return 'accepted';
    } catch(error) {
      if(!controller.signal.aborted)updateJob({status:'completed',candidateCount,imported:false,stage:undefined,message:msg(error)});
    } finally {endJob(controller);}
    return 'stopped';
  }
  const importSunoAudio=(jobId:string,ownerProjectId:string,candidateCount?:number)=>importGeneratedAudio('suno',jobId,ownerProjectId,candidateCount);
  async function adoptCandidate(index:0|1) {
    if(busy||jobRef.current||adoptingCandidateRef.current||resultJob.status!=='completed'||!resultJob.id||resultJob.dismissedCandidateIndices?.includes(index))return;
    adoptingCandidateRef.current=true;
    try {
    pause();auditionRef.current=null;setAuditionId('');
    const cached=visibleVariants.find(v=>v.fingerprint===fingerprint(projectRef.current)&&!v.revision.edit&&
      v.revision.generationSource?.provider===musicProvider&&v.revision.generationSource.jobId===resultJob.id&&v.revision.generationSource.candidateIndex===index
      &&(resultJob.mode!=='text'||Boolean(v.revision.structureEdit)));
    if(cached){await chooseVariant(cached);seek(0);const patch={message:`已选第 ${index+1} 首；已切换主试听与下载 BGM，保留完整曲目。${projectRef.current.scoringMode==='narrative'?'情绪变化与音乐衔接请同步试听。':''}`};if(musicProvider!=='suno')patchYue(patch);else setSunoJob(previous=>({...previous,...patch}));return;}
    await importGeneratedAudio(musicProvider,resultJob.id,project.id,resultJob.candidateCount,index);
    } finally {adoptingCandidateRef.current=false;}
  }
  async function pollSunoJob(jobId:string,ownerProjectId:string) {
    sunoPollRef.current?.abort();
    const controller=new AbortController();
    sunoPollRef.current=controller;
    try {
      while(!controller.signal.aborted){
        let response:Response;
        try {response=await fetch(`/api/suno/jobs/${encodeURIComponent(jobId)}`,{signal:controller.signal});}
        catch(error){if(controller.signal.aborted)return;throw error;}
        if(!response.ok)throw new Error('无法确认网页任务状态。请点击“检查原任务”，不要重复提交。');
        const data=await response.json() as SunoServerJob;
        if(data.id&&data.id!==jobId)throw new Error('返回的任务编号不匹配，请人工核对原任务。');
        if(!isSunoStatus(data.status))throw new Error('网页任务状态无法识别，请人工核对原任务。');
        setSunoJob(previous=>({...previous,id:jobId,projectId:ownerProjectId,mode:data.mode||previous.mode,status:data.status as SunoJobState['status'],stage:data.stage,message:data.message,progress:Number.isFinite(data.progress)?data.progress:undefined,candidateCount:data.candidateCount,draftSha256:data.draftSha256||previous.draftSha256,scoreSha256:data.scoreSha256||previous.scoreSha256}));
        if(data.status==='completed'){await importSunoAudio(jobId,ownerProjectId,data.candidateCount);return;}
        if(data.status==='failed'||data.status==='unknown')return;
        await waitForSunoPoll(controller.signal);
      }
    } catch(error) {
      if(!controller.signal.aborted)setSunoJob(previous=>({...previous,id:jobId,projectId:ownerProjectId,status:'unknown',stage:undefined,message:msg(error)}));
    } finally {if(sunoPollRef.current===controller)sunoPollRef.current=null;}
  }
  async function recoverSunoRequest(requestId:string,ownerProjectId:string) {
    try {
      const response=await fetch(`/api/suno/requests/${encodeURIComponent(requestId)}`);
      if(response.status===404){
        setSunoJob(previous=>({...previous,requestId,status:'unknown',message:'本机暂未找到此请求。可稍后再点“检查原任务”；请勿重新提交或再次付费，必要时到原 Suno 页面核对。'}));
        return;
      }
      if(!response.ok)throw new Error('本机暂时无法查询该请求，请稍后再检查原任务。');
      const data=await response.json() as SunoServerJob;
      if(!data.id||!isSunoStatus(data.status))throw new Error('请求查询结果无法核对任务编号，请人工检查原任务。');
      setSunoJob(previous=>({...previous,id:data.id,requestId,projectId:ownerProjectId,mode:data.mode||previous.mode,status:data.status as SunoJobState['status'],stage:data.stage,message:data.message,progress:data.progress,candidateCount:data.candidateCount,draftSha256:data.draftSha256||previous.draftSha256,scoreSha256:data.scoreSha256||previous.scoreSha256}));
      if(data.status==='completed')await importSunoAudio(data.id,ownerProjectId,data.candidateCount);
      else if(data.status==='queued'||data.status==='running')await pollSunoJob(data.id,ownerProjectId);
    }catch(error){setSunoJob(previous=>({...previous,requestId,status:'unknown',message:msg(error)}));}
  }
  async function runSuno() {
    if(regionRecovery||revisionRecovery){notify('请先找回或处理上次修改任务，再开始新的生成。',true);return;}
    let project=projectRef.current;
    if(sunoJob.status==='unknown'){
      if(sunoJob.id){setSunoJob(previous=>({...previous,status:'running',message:'正在查询原任务，不会再次提交。'}));await pollSunoJob(sunoJob.id,sunoJob.projectId||project.id);}
      else if(sunoJob.requestId)await recoverSunoRequest(sunoJob.requestId,sunoJob.projectId||project.id);
      return;
    }
    if(sunoJob.status==='completed'&&!sunoJob.imported&&!sunoJob.qualityRejected&&sunoJob.id){await importSunoAudio(sunoJob.id,sunoJob.projectId||project.id,sunoJob.candidateCount);return;}
    if(busy||referencePending||['preparing','queued','running'].includes(sunoJob.status))return;
    if(!sourceGuideReady){notify('声音源码还在自动准备，请稍候。');return;}
    if(!videoUrl||missingMedia){notify('请先导入画面或重新关联工程视频。',true);return;}
    const ownerProjectId=project.id;
    if(project.generationRoute!=='structure-original'){update({generationRoute:'structure-original'});project=projectRef.current;}
    const mode='text' as const;
    setSunoMode(mode);
    const identityController=beginJob('结合画面美术选择音乐风格');
    try {if(!await prepareMusicIdentity(identityController))return;}
    catch(error){if(!identityController.signal.aborted)notify(msg(error),true);return;}
    finally{endJob(identityController);}
    project=projectRef.current;
    const scoreSnapshot=scoreInputSnapshot(project);
    const requestId=newId();
    const preparation='整理画面结构与 Suno 提示词';
    const controller=beginJob(preparation);
    setSunoJob({projectId:ownerProjectId,projectName:project.name,mode,requestId,status:'preparing',stage:preparation,progress:0});
    let submitStarted=false;
    let explicitRejection=false;
    let draftSha256:string|undefined;
    let scoreSha256:string|undefined;
    let planSha256:string|undefined;
    const ensureCurrent=()=>{
      if(controller.signal.aborted||jobRef.current!==controller||projectIdRef.current!==ownerProjectId)throw new Error('当前工程或准备过程已切换，网页任务尚未提交。');
      if(scoreSnapshot&&scoreInputSnapshot(projectRef.current)!==scoreSnapshot)throw new Error('完整音乐草稿制作期间，视频或配乐参数已修改，已停止网页提交。请按当前方案重新制作。');
    };
    try {
      let form=new FormData();
      setBusy('根据配乐思路撰写完整 Suno 风格提示词');
      const completeStyle=await prepareSunoStylePrompt(project,mode,controller.signal);
      ensureCurrent();
      setSunoPromptVersion(value=>value+1);
      const prepared=await makeStructureGenerationRequest(project,'suno',requestId,seedFromRequestId(requestId));
      form=prepared.form;form.set('prompt',completeStyle);scoreSha256=prepared.scoreSha256;planSha256=prepared.planSha256;ensureCurrent();
      try {
        localStorage.setItem(SUNO_JOB_STORAGE,JSON.stringify({projectId:ownerProjectId,projectName:project.name,mode,requestId,status:'unknown',scoreSha256,planSha256,message:'请求已准备提交；恢复时只按请求编号查询，不会自动再次提交。'}));
      } catch {throw new Error('无法在本机保存任务恢复编号，已停止网页提交。请检查本地存储。');}
      setBusy('正在提交 Suno 网页任务');setProgress(null);
      setSunoJob(previous=>({...previous,requestId,stage:'提交本机网页任务',progress:undefined}));
      submitStarted=true;
      const response=await fetch('/api/suno/jobs',{method:'POST',body:form,signal:controller.signal});
      if(!response.ok){const error=await response.json().catch(()=>null) as {error?:string;message?:string;code?:string}|null;
        explicitRejection=[400,403,413,415,422].includes(response.status)||response.status===503&&['SUNO_MODE_UNAVAILABLE','SUNO_UNAVAILABLE'].includes(error?.code||'');
        throw new Error(error?.message||error?.error||`网页任务未被接受（HTTP ${response.status}）。`);}
      const data=await response.json() as SunoServerJob;
      if(!data.id||!isSunoStatus(data.status))throw new Error('提交结果没有可核对的任务编号，请人工检查网页任务，勿重复提交。');
      setSunoJob({id:data.id,requestId,projectId:ownerProjectId,projectName:project.name,mode:data.mode||mode,status:data.status,stage:data.stage,message:data.message,progress:data.progress,draftSha256:data.draftSha256||draftSha256,scoreSha256:data.scoreSha256||scoreSha256,planSha256:data.planSha256||planSha256});
      endJob(controller);
      if(data.status==='completed')await importSunoAudio(data.id,ownerProjectId,data.candidateCount);
      else if(data.status==='queued'||data.status==='running')await pollSunoJob(data.id,ownerProjectId);
    } catch(error) {
      const unknown=submitStarted&&!explicitRejection;
      setSunoJob({projectId:ownerProjectId,projectName:project.name,mode,requestId,status:unknown?'unknown':'failed',draftSha256,scoreSha256,planSha256,message:unknown?'提交响应未确认。点击“检查原任务”按请求编号找回，勿再次点击生成；仍可手动导入音轨。':msg(error)});
      if(unknown&&!controller.signal.aborted){endJob(controller);await recoverSunoRequest(requestId,ownerProjectId);}
    } finally {endJob(controller);}
  }
  async function pollYueJob(jobId:string,ownerProjectId:string,provider:CompanyMusicProvider=yueStateRef.current.provider||'yue2'):Promise<ImportOutcome> {
    yuePollRef.current?.abort();
    const controller=new AbortController();
    yuePollRef.current=controller;
    try {
      while(!controller.signal.aborted){
        const response=await fetch(yueJobUrl(jobId),{signal:controller.signal});
        if(!response.ok)throw new Error('无法确认公司模型原任务；请检查原任务，不要重复提交。');
        const data=await response.json() as YuePublicJob;
        if(controller.signal.aborted)return 'stopped';
        if(data.id!==jobId||data.provider!==provider||data.mode!==(readYueJob().mode||companyMusicMode(provider))||!isYueJobStatus(data.status))throw new Error('原任务模型、身份或状态不匹配。');
        if(!matchesYueReceipt(readYueJob(),data,ownerProjectId)){
          patchYue({id:jobId,projectId:ownerProjectId,status:data.status==='completed'?'completed':'unknown',
            candidateCount:data.candidateCount,imported:false,qualityRejected:data.status==='completed',stage:'乐谱来源无法核对',
            message:'模型返回的来源校验值与本机保存请求不一致；已停止自动导入。'});
          return 'stopped';
        }
        const durationFailed=hasConfirmedDurationFailure(readYueJob(),data,ownerProjectId);
        patchYue({id:jobId,projectId:ownerProjectId,status:data.status as YueJobView['status'],stage:durationFailed?'收尾未完成':data.stage,message:data.message,
          progress:Number.isFinite(data.progress)?data.progress:undefined,candidateCount:data.candidateCount,
          failureCode:data.failureCode,confirmedFailure:data.confirmedFailure,durationFailure:data.durationFailure,
          scoreSha256:data.scoreSha256||yueStateRef.current.scoreSha256,abcSha256:data.abcSha256||yueStateRef.current.abcSha256,draftSha256:data.draftSha256||yueStateRef.current.draftSha256});
        if(data.status==='completed'){
          if(projectIdRef.current!==ownerProjectId){patchYue({message:'原项目的配乐已生成并保留，请打开原项目试听；当前项目未导入这条音轨。'});return 'stopped';}
          return await importGeneratedAudio(provider,jobId,ownerProjectId,data.candidateCount);
        }
        if(durationFailed)return 'duration-failed';
        if(data.status==='failed'||data.status==='unknown')return 'stopped';
        await waitForSunoPoll(controller.signal);
      }
    }catch(error){
      if(!controller.signal.aborted)patchYue({id:jobId,projectId:ownerProjectId,status:'unknown',stage:undefined,message:msg(error)});
    }finally{if(yuePollRef.current===controller)yuePollRef.current=null;}
    return 'stopped';
  }
  async function recoverYueRequest(requestId:string,ownerProjectId:string,provider:CompanyMusicProvider=yueStateRef.current.provider||'yue2') {
    const controller=new AbortController();
    yuePollRef.current?.abort();yuePollRef.current=controller;
    try {
      const saved=readYueJob();
      if(saved.requestId!==requestId||(saved.provider||'yue2')!==provider)throw new Error('本机保存的模型或请求编号已变化，禁止按旧编号导入。');
      const response=await fetch(`/api/music/requests/${encodeURIComponent(requestId)}`,{signal:controller.signal});
      if(controller.signal.aborted)return 'stopped';
      if(response.status===404){
        patchYue({requestId,status:'unknown',message:'本机暂未找到此请求。可稍后再次检查；不会自动提交第二次任务。'});
        return 'stopped';
      }
      if(!response.ok)throw new Error('本机暂时无法查询原请求，请稍后再检查。');
      const data=await response.json() as YuePublicJob;
      if(controller.signal.aborted)return 'stopped';
      if(!data.id||data.provider!==provider||data.mode!==(readYueJob().mode||companyMusicMode(provider))||!isYueJobStatus(data.status))throw new Error('请求查询结果无法核对模型或任务身份。');
      if(!matchesYueReceipt(readYueJob(),data,ownerProjectId)){
        patchYue({id:data.id,requestId,projectId:ownerProjectId,status:data.status==='completed'?'completed':'unknown',
          candidateCount:data.candidateCount,imported:false,qualityRejected:data.status==='completed',stage:'乐谱来源无法核对',
          message:'模型返回的来源校验值与本机保存请求不一致；已停止自动导入。'});
        return 'stopped';
      }
      const durationFailed=hasConfirmedDurationFailure(readYueJob(),data,ownerProjectId);
      patchYue({id:data.id,requestId,projectId:ownerProjectId,status:data.status as YueJobView['status'],stage:durationFailed?'收尾未完成':data.stage,message:data.message,
        failureCode:data.failureCode,confirmedFailure:data.confirmedFailure,durationFailure:data.durationFailure,
        progress:data.progress,candidateCount:data.candidateCount,scoreSha256:data.scoreSha256||yueStateRef.current.scoreSha256,abcSha256:data.abcSha256||yueStateRef.current.abcSha256,draftSha256:data.draftSha256||yueStateRef.current.draftSha256});
      if(data.status==='completed'){
        if(projectIdRef.current!==ownerProjectId){patchYue({message:'原项目的配乐已生成并保留，请打开原项目试听；当前项目未导入这条音轨。'});return 'stopped';}
        await importGeneratedAudio(provider,data.id,ownerProjectId,data.candidateCount);
      }
      else if(data.status==='queued'||data.status==='running')await pollYueJob(data.id,ownerProjectId,provider);
    }catch(error){if(!controller.signal.aborted)patchYue({requestId,status:'unknown',message:msg(error)});}
    finally{if(yuePollRef.current===controller)yuePollRef.current=null;}
  }
  async function runYue() {
    if(!isCompanyMusicProvider(musicProvider))return;
    const provider=musicProvider;
    if(regionRecovery||revisionRecovery){notify('请先找回或处理上次修改任务，再开始新的生成。',true);return;}
    if(yueActionRef.current)return;
    yueActionRef.current=true;
    const cycle=new AbortController();cycleRef.current=cycle;
    try {
      const existing=yueStateRef.current;
      if(existing.status==='unknown'){
        if(existing.id)await pollYueJob(existing.id,existing.projectId||'');
        else if(existing.requestId)await recoverYueRequest(existing.requestId,existing.projectId||'');
        return;
      }
      if((existing.provider||'yue2')===provider&&existing.projectId===projectRef.current.id&&existing.status==='completed'&&!existing.imported&&!existing.qualityRejected&&existing.id){
        await importGeneratedAudio(provider,existing.id,existing.projectId||'',existing.candidateCount);return;
      }
      if(busy||referencePending||['preparing','queued','running'].includes(existing.status))return;
      const saved=readYueJob();
      if(saved.status==='unknown'&&saved.requestId){commitYue(saved);setMusicProvider(saved.provider||'yue2');await recoverYueRequest(saved.requestId,saved.projectId||'',saved.provider||'yue2');return;}
      if(!videoUrl||missingMedia){notify('请先上传视频。',true);return;}
      if(companyConnection.available&&companyConnection.state?.yue.status!=='connected'){notify(companyConnection.state?.yue.message||'正在自动连接公司音乐生成服务，请稍候。',true);return;}
      if(yueCapability?.id!==provider||yueCapability?.available!==true){notify('所选公司音乐模型尚未就绪，请重新检测。',true);return;}
      if(projectRef.current.generationRoute!=='structure-original')update({generationRoute:'structure-original'});
      if(projectRef.current.generationRoute==='structure-original'&&(!supportsStructureOriginal(provider)||!yueCapability.modes?.includes('text'))){notify('当前模型尚未提供基于画面结构生成，请选择支持的模型或更新服务。',true);return;}
      // Older projects and the demo also enter the same fixed preparation path.
      if(sourceRef.current?.projectId!==projectRef.current.id||!projectRef.current.motionGuide){
        const controller=beginJob('自动准备配乐');
        try {if(!await prepareSource(await actualVideoFile(controller.signal),projectRef.current.id,controller))return;}
        catch(error){if(!controller.signal.aborted)setPreparationError(msg(error));return;}
        finally{endJob(controller);}
      }
      const identityController=beginJob('结合画面美术选择音乐风格');
      try {if(!await prepareMusicIdentity(identityController)||cycle.signal.aborted)return;}
      catch(error){if(!identityController.signal.aborted)setPreparationError(msg(error));return;}
      finally{endJob(identityController);}
      const frozen=scoreInputSnapshot(projectRef.current),ownerId=projectRef.current.id,source=sourceRef.current;
      const batchSeed=seedFromRequestId(newId());let feedback='',endingRetry=false;
      for(let attempt=1;attempt<=3;attempt++){
        if(cycle.signal.aborted||projectRef.current.id!==ownerId||scoreInputSnapshot(projectRef.current)!==frozen||sourceRef.current!==source)return;
        setAutoAttempt(attempt);
        const outcome=await runYueAttempt(cycle,(batchSeed+attempt-1)%2147483646+1,feedback,provider,endingRetry);
        feedback=yueStateRef.current.message||'';
        if(outcome==='duration-failed'||provider==='minimax-music3'&&outcome==='quality-failed'&&yueStateRef.current.endingRetryRequired===true)endingRetry=true;
        if(!shouldAutoRetryYue({status:yueStateRef.current.status,qualityRejected:outcome==='quality-failed',attempt,
          provider,failureCode:yueStateRef.current.failureCode,durationFailureConfirmed:outcome==='duration-failed',
          projectUnchanged:projectRef.current.id===ownerId&&scoreInputSnapshot(projectRef.current)===frozen,
          sourceUnchanged:sourceRef.current===source,stopped:cycle.signal.aborted})){
          if(outcome==='quality-failed'&&!cycle.signal.aborted)patchYue({message:`${feedback} 自动尝试已结束，仍未通过技术检查；候选已保留，未加入成品。`});
          if(outcome==='duration-failed'&&!cycle.signal.aborted)patchYue({stage:'收尾未完成',message:'自动尝试已结束；本次收尾未完成，没有音频候选，未加入成品。'});
          return;
        }
        patchYue({stage:'自动优化下一版',message:outcome==='duration-failed'
          ?`第 ${attempt} 次收尾未完成，正在优化最后段落并重新生成；本次没有音频候选。`
          :`第 ${attempt} 版未通过音画检查，正在自动优化。`});
      }
    }finally{yueActionRef.current=false;if(cycleRef.current===cycle)cycleRef.current=null;}
  }
  async function runStructureAttempt(cycle:AbortController,seed:number,feedback:string,provider:CompanyMusicProvider,endingRetry:boolean):Promise<ImportOutcome> {
    const project=projectRef.current,owner=project.id,snapshot=scoreInputSnapshot(project),requestId=newId();
    const controller=beginJob('整理画面结构与模型提示词');
    const identity={provider,mode:'text' as const,projectId:owner,projectName:project.name,requestId,scoreSeed:seed};
    commitYue({...identity,status:'preparing',stage:'整理画面结构与模型提示词'});
    let submitted=false,rejected=false,scoreSha256:string|undefined,planSha256:string|undefined;
    const ensure=()=>{if(cycle.signal.aborted||controller.signal.aborted||jobRef.current!==controller||projectRef.current.id!==owner||scoreInputSnapshot(projectRef.current)!==snapshot)throw new Error('画面或风格已变化，未提交新的生成任务。');};
    try{
      const prepared=await makeStructureGenerationRequest(project,provider,requestId,seed,{feedback,endingRetry});
      scoreSha256=prepared.scoreSha256;planSha256=prepared.planSha256;ensure();
      const saved={...identity,status:'unknown' as const,scoreSha256,planSha256,stage:'已保存请求编号，等待提交回执',message:'按画面结构直接原创；请求中不包含音乐草稿、ABC 乐谱或参考音频。'};
      persistYueJob(saved);patchYue(saved);
      if(readYueJob().requestId!==requestId)throw new Error('原任务尚未确认，已停止新提交。');
      setBusy(`正在提交 ${MUSIC_PROVIDER_LABELS[provider]} 原创任务`);setProgress(null);ensure();submitted=true;
      const response=await fetch('/api/music/jobs',{method:'POST',body:prepared.form,signal:controller.signal});
      if(!response.ok){const detail=await response.json().catch(()=>null) as {message?:string;error?:string;code?:string}|null;rejected=[400,403,413,415,422].includes(response.status)||response.status===503&&detail?.code==='COMPANY_MUSIC_UNAVAILABLE';throw new Error(detail?.message||detail?.error||`原创任务未被接受（HTTP ${response.status}）。`);}
      const data=await response.json() as YuePublicJob;
      if(!data.id||!isYueJobStatus(data.status)||!matchesYueReceipt(readYueJob(),data,owner))throw new Error('原创任务回执与本次画面方案不匹配，请按原请求编号找回。');
      commitYue({...saved,id:data.id,status:data.status,stage:data.stage,message:data.message,progress:data.progress,candidateCount:data.candidateCount,
        failureCode:data.failureCode,confirmedFailure:data.confirmedFailure,durationFailure:data.durationFailure});
      endJob(controller);
      if(data.status==='completed')return await importGeneratedAudio(provider,data.id,owner,data.candidateCount);
      if(data.status==='queued'||data.status==='running')return await pollYueJob(data.id,owner,provider);
      if(hasConfirmedDurationFailure(readYueJob(),data,owner))return 'duration-failed';
    }catch(error){
      const unknown=submitted&&!rejected;
      commitYue({...identity,status:unknown?'unknown':'failed',scoreSha256,planSha256,message:unknown?'提交结果尚未确认，将按原请求编号找回，不会重复生成。':msg(error)});
      if(unknown&&!controller.signal.aborted){endJob(controller);await recoverYueRequest(requestId,owner,provider);}
    }finally{endJob(controller);}
    return 'stopped';
  }
  async function runYueAttempt(cycle:AbortController,scoreSeed:number,feedback:string,provider:CompanyMusicProvider,endingRetry=false):Promise<ImportOutcome> {
    return runStructureAttempt(cycle,scoreSeed,feedback,provider,endingRetry);
  }
  function editCue(patch:Partial<ScoreCue>) {
    update({cues:project.cues.map((c,i)=>i===selectedCue?{...c,...patch}:c)});
  }
  function editBoundary(value:number) {
    if(!Number.isFinite(value))return;
    const next=project.cues[selectedCue+1];if(!next)return;
    const min=currentCue.start+.5,max=next.end-.5;
    if(value<min||value>max){notify(`此分界点应在 ${min.toFixed(1)}–${max.toFixed(1)} 秒之间。`,true);return;}
    update({cues:project.cues.map((c,i)=>i===selectedCue?{...c,end:value}:i===selectedCue+1?{...c,start:value}:c)});
  }
  function splitCue() {
    if(currentCue.end-currentCue.start<2){notify('这个段落太短，暂不能继续拆分。');return;}
    const at=Math.round((timeNow>currentCue.start+.5&&timeNow<currentCue.end-.5?timeNow:(currentCue.start+currentCue.end)/2)*10)/10;
    const cues=project.cues.flatMap((c,i)=>i===selectedCue?[{...c,end:at},{...c,start:at,label:c.label+' · 后段'}]:[c]).map((c,i)=>({...c,id:`A${String(i+1).padStart(2,'0')}`}));
    update({cues});notify(`已在 ${precise(at)} 拆分，音乐衔接可继续调整。`);
  }
  function mergeCue() {
    if(selectedCue===project.cues.length-1)return;
    const cues=project.cues.filter((_,i)=>i!==selectedCue+1).map((c,i)=>i===selectedCue?{...c,end:project.cues[selectedCue+1].end}:c).map((c,i)=>({...c,id:`A${String(i+1).padStart(2,'0')}`}));
    update({cues});notify('已与后一段合并。');
  }
  async function saveNow() {
    if(!hasProject)return;
    try {
      const p={...project,...(variant?{audioKind:variant.kind,audioName:`${project.name}-${variant.title}`,audioFingerprint:variant.fingerprint}:{ }),updatedAt:new Date().toISOString()};saveProject(p);setSavedProjects(listProjects());setDirty(false);
      if(videoFile)await putAsset(p.id,'video',videoFile);
      if(variant)await putAsset(p.id,'audio',variant.blob);
      if(sourceReady&&sourceReference)await putAsset(p.id,'source-audio',sourceReference.blob);
      notify('工程与媒体已保存在当前浏览器，可从项目库继续编辑。');
    }catch(e){notify(msg(e),true);}
  }
  async function chooseVariant(v:Variant) {
    if(busy||v.revision.deletedAt)return;
    const owner=projectRef.current;
    try{
      await putAsset(owner.id,'audio',v.blob);
      if(projectIdRef.current!==owner.id)return;
      pause();auditionRef.current=null;setAuditionId('');setActiveVariant(v.id);
      update({audioKind:v.kind,audioName:`${owner.name}-${v.title}`,audioFingerprint:v.fingerprint,audioRevisionId:v.id});
    }catch(e){notify(msg(e),true);}
  }
  async function changeVersionVisibility(id:string,deleted:boolean,preferredId=activeVariant) {
    if(busy||jobRef.current||musicTaskPending)return;
    const owner=projectRef.current,chosen=variants.find(v=>v.id===id);
    if(!chosen)return;
    const controller=beginJob(deleted?'删除配乐版本':'恢复配乐版本');
    try {
      const result=await setAudioRevisionDeleted(owner.id,id,deleted,preferredId);
      if(projectIdRef.current!==owner.id)return;
      pause();auditionRef.current=null;setAuditionId('');
      const byId=new Map(result.revisions.map(item=>[item.id,item]));
      const nextVariants=variants.map(v=>({...v,revision:byId.get(v.id)||v.revision}));
      const selected=nextVariants.find(v=>v.id===result.activeId);
      setVariants(nextVariants);setActiveVariant(selected?.id||'');
      const next={...projectRef.current,audioRevisionId:selected?.id,audioKind:selected?.kind,audioName:selected?`${owner.name}-${selected.title}`:undefined,audioFingerprint:selected?.fingerprint,updatedAt:new Date().toISOString()};
      commitProject(next);
      if(deleted)setMusicDeletion({kind:'version',projectId:owner.id,id,title:chosen.title,previousActiveId:activeVariant});
      else setMusicDeletion(undefined);
      saveProject(next);setSavedProjects(listProjects());setDirty(false);
    }catch(error){notify(msg(error),true);}finally{endJob(controller);}
  }
  function changeCandidateVisibility(index:0|1,deleted:boolean) {
    if(busy||jobRef.current||musicTaskPending||resultJob.status!=='completed'||!resultJob.id)return;
    const indices=(resultJob.dismissedCandidateIndices||[]).filter(value=>value!==index);
    const patch={dismissedCandidateIndices:deleted?[...indices,index]:indices};
    try {
      if(musicProvider==='suno'){
        const next={...sunoJob,...patch};localStorage.setItem(SUNO_JOB_STORAGE,JSON.stringify(next));setSunoJob(next);
      }else commitYue({...yueStateRef.current,...patch});
      if(auditionId===`${musicProvider}-${resultJob.id}-${index}`){pause();auditionRef.current=null;setAuditionId('');}
      if(deleted)setMusicDeletion({kind:'candidate',projectId:project.id,provider:musicProvider,jobId:resultJob.id,index,title:`候选 ${index+1}`});
      else setMusicDeletion(undefined);
    }catch(error){notify(msg(error),true);}
  }
  function undoMusicDeletion() {
    if(!musicDeletion||musicDeletion.projectId!==project.id)return;
    if(musicDeletion.kind==='version')void changeVersionVisibility(musicDeletion.id,false,musicDeletion.previousActiveId);
    else if(musicDeletion.provider===musicProvider&&musicDeletion.jobId===resultJob.id)changeCandidateVisibility(musicDeletion.index,false);
  }
  async function loadProject(p:ProjectData) {
    if(busy)return;cycleRef.current?.abort();yuePollRef.current?.abort();sunoPollRef.current?.abort();pause();setModal(null);const controller=beginJob('打开工程');
    setRevisionData(null);setRevisionBaseUrl('');setNarrativeIssue(null);narrativeLoginRef.current=null;
    let restored=false;
    try {
      const [video,audio,sourceAudio,history]=await Promise.all([getAsset(p.id,'video'),getAsset(p.id,'audio'),getAsset(p.id,'source-audio'),listAudioRevisions(p.id)]);
      if(controller.signal.aborted||jobRef.current!==controller)return;
      const videoMatches=!video||!p.videoSha256||await blobSha256(video)===p.videoSha256;
      if(controller.signal.aborted||jobRef.current!==controller)return;
      openWorkspace(p.videoRevision?.sourceKind==='uploaded-bgm'?'library-adapt':p.videoRevision?'adapt':p.musicWorkflow==='library-edit'?'library':'score');
      preparationRequestedRef.current.delete(p.id);commitProject(p);setPreparationError('');setAutoAttempt(0);setFrames([]);setVideoInfo(null);setTimeNow(0);setSelectedCue(0);setVariants([]);setActiveVariant('');commitSource(null);setUseSourceReference(false);setReferenceAudio(p.referenceMode==='original');
      if(p.sourceKind==='demo'){setVideoUrl('/demo.mp4');setVideoFile(null);setMissingMedia(false);}
      else if(video&&videoMatches){const f=new File([video],p.videoName,{type:video.type});setVideoFile(f);setVideoUrl(trackedUrl(f));setMissingMedia(false);}
      else{setVideoUrl('');setVideoFile(null);setMissingMedia(true);}
      if(history.length){
        const restored:Variant[]=[];
        for(const item of history){
          if(await blobSha256(item.blob)!==item.meta.audioSha256)throw new Error('已保存音轨与版本记录不一致，请检查原文件。');
          const buffer=await decodeAudio(item.blob);
          if(controller.signal.aborted||jobRef.current!==controller)return;
          restored.push({id:item.meta.id,title:item.meta.title,kind:item.meta.kind,created:item.meta.created,fingerprint:item.meta.fingerprint,
            blob:item.blob,buffer,url:trackedUrl(item.blob),peaks:waveformPeaks(buffer,190),revision:item.meta});
        }
        const selectedId=selectVisibleRevision(restored.map(item=>item.revision),p.audioRevisionId)?.id;
        const selected=restored.find(item=>item.id===selectedId);
        setVariants(restored);setActiveVariant(selected?.id||'');
        if(selected)update({audioRevisionId:selected.id,audioFingerprint:selected.fingerprint,audioKind:selected.kind});
      }else if(audio){const buffer=await decodeAudio(audio);if(controller.signal.aborted||jobRef.current!==controller)return;await addVariant(audio,buffer,p.audioKind||'已保存音轨',p,p.audioFingerprint??'');}
      if(sourceAudio&&videoMatches){
        const buffer=await decodeAudio(sourceAudio);if(controller.signal.aborted||jobRef.current!==controller)return;
        if(Math.abs(buffer.duration-p.duration)<1/44100){
          const sourceSha256=await blobSha256(sourceAudio);if(controller.signal.aborted||jobRef.current!==controller||projectIdRef.current!==p.id)return;
          // The original guide was measured before PCM16 encoding. Re-measuring
          // that same persisted source changes tiny energy values and falsely
          // marks a recovered result stale. Keep its validated frozen snapshot.
          const savedGuide=validateMotionMusicGuide(p.motionGuide,p.duration);
          const motionGuide=savedGuide?.sourceSha256===sourceSha256?savedGuide:extractMotionMusicGuide(buffer,sourceSha256);
          commitProject({...projectRef.current,motionGuide});commitSource({projectId:p.id,mode:p.sourceMode||'mixed',buffer,blob:sourceAudio});setUseSourceReference(true);
        }
      }
      await loadRevisionAssets(p);
      if(p.videoRevision?.status==='completed'&&revisionTask?.projectId===p.id&&revisionTask.jobId===p.videoRevision.completedJobId){saveVideoRevisionTask(null);setRevisionTask(null);}
      if(controller.signal.aborted||jobRef.current!==controller)return;
      notify(!videoMatches?'已保存的视频与工程 SHA-256 不符。请重新关联原视频，不能沿用当前画面生成草稿。':video||p.sourceKind==='demo'?'工程已打开。':'配乐方案已打开，请重新关联原视频。');
      restored=videoMatches&&Boolean(video||p.sourceKind==='demo')&&Boolean(projectRef.current.motionGuide);
    }catch(e){if(!controller.signal.aborted)notify(msg(e),true);}finally{endJob(controller);}
    // Re-evaluate saved pre-update rejections using existing audio only. This
    // never enters runSuno/runYue or creates another generation request.
    const previous:YueJobView|SunoJobState=musicProvider==='suno'?sunoJob:(yueStateRef.current.provider||'yue2')===musicProvider?yueStateRef.current:{status:'idle'};
    if(restored&&!controller.signal.aborted&&!regionRecovery&&previous.projectId===p.id&&previous.id&&previous.status==='completed'
      &&previous.qualityRejected&&!previous.imported&&previous.stage==='未达到自动导入标准'
      &&previous.fitPolicyVersion!==MUSIC_FIT_POLICY_VERSION){
      await importGeneratedAudio(musicProvider,previous.id,p.id,previous.candidateCount);
    }
  }
  function projectTaskReason(id:string) {
    if(revisionTask?.projectId===id&&revisionTask.status!=='failed')return '该项目还有新版适配任务，请先完成或找回任务。';
    if([sunoJob,yueJob].some(job=>job.projectId===id&&['preparing','queued','running','unknown'].includes(job.status)) || regionTask?.projectId===id&&regionTask.status!=='failed')return '该项目还有生成任务，请先完成或找回任务。';
    return '';
  }
  async function removeSavedProject(id:string) {
    if(busy||projectTaskReason(id))throw new Error(projectTaskReason(id)||'请等待当前操作完成。');
    const controller=beginJob('正在删除项目');
    try {
      await deleteProject(id);
      if(project.id===id){
        const empty={...initialProject(),id:'new-project',name:'未命名项目',videoName:'',duration:0,width:0,height:0,sourceKind:'file' as const,analysisKind:'rhythm' as const,brief:'',summary:'',cues:[],hitPoints:[]};
        projectRef.current=empty;projectIdRef.current=empty.id;setProject(empty);setDirty(false);
        setVideoUrl('');setVideoFile(null);setVideoInfo(null);setFrames([]);setMissingMedia(false);setTimeNow(0);setVariants([]);setActiveVariant('');commitSource(null);setPreparationError('');setSelectedCue(0);
        auditionRef.current=null;setAuditionId('');
        objectUrls.current.forEach(url=>URL.revokeObjectURL(url));objectUrls.current=[];
      }
      if(sunoJob.projectId===id){setSunoJob({status:'idle'});localStorage.removeItem(SUNO_JOB_STORAGE);}
      if(yueJob.projectId===id)commitYue({status:'idle'});
      if(regionTask?.projectId===id){saveRegionEdit(null);setRegionTask(null);setRegionMessage('');}
      setSavedProjects(listProjects());notify('已删除项目及本机保存的媒体副本。');
    } finally {endJob(controller);}
  }
  function renameSavedProject(id:string,name:string) {
    if(busy||projectTaskReason(id))throw new Error(projectTaskReason(id)||'请等待当前操作完成。');
    const existing=id===project.id?projectRef.current:listProjects().find(p=>p.id===id);
    if(!existing||!name.trim())throw new Error('请输入有效的项目名称。');
    const next={...existing,name:name.trim().slice(0,100),updatedAt:new Date().toISOString()};saveProject(next);
    if(id===project.id){projectRef.current=next;setProject(next);setDirty(false);}
    setSavedProjects(listProjects());notify('项目已重命名。');
  }
  async function importJSON(file:File) {
    const controller=beginJob('导入工程方案');
    try {
      if(file.size>2*1024*1024)throw new Error('工程 JSON 不应超过 2 MB。');
      const p=validateProject(JSON.parse(await file.text()));if(controller.signal.aborted||jobRef.current!==controller)return;cycleRef.current?.abort();yuePollRef.current?.abort();sunoPollRef.current?.abort();preparationRequestedRef.current.delete(p.id);commitProject(p);setPreparationError('');setAutoAttempt(0);setVariants([]);setActiveVariant('');setVideoInfo(null);setFrames([]);setTimeNow(0);setSelectedCue(0);commitSource(null);setUseSourceReference(false);setReferenceAudio(p.referenceMode==='original');
      setVideoFile(null);setVideoUrl(p.sourceKind==='demo'?'/demo.mp4':'');setMissingMedia(p.sourceKind!=='demo');setDirty(true);setModal(null);
      openWorkspace(p.videoRevision?.sourceKind==='uploaded-bgm'?'library-adapt':p.videoRevision?'adapt':p.musicWorkflow==='library-edit'?'library':'score');
      notify(p.sourceKind==='demo'?'工程方案已导入。':'工程方案已导入，请重新关联同一条视频。JSON 不含媒体。');
    } catch(e){if(!controller.signal.aborted)notify(msg(e),true);}finally{endJob(controller);}
  }
  function exportJSON() {downloadBlob(new Blob([JSON.stringify({...project,updatedAt:new Date().toISOString()},null,2)],{type:'application/json'}),`${filename(project.name)}.mupu.json`);notify('工程 JSON 已导出，包含完整配乐方案与时间标记。');}
  function promptText(p=project) {return buildMusicPrompts(p,'suno',{mode:'prompt-only'}).stylePrompt;}
  function draftPromptText(p=project) {return buildMusicPrompts(p,'suno',{mode:'arrange-draft'}).stylePrompt;}
  async function completePromptForExport() {
    if(!currentModelPrompt)throw new Error(modelPromptPreview.error);
    if(musicProvider!=='suno')return currentModelPrompt;
    const owner=projectRef.current,controller=beginJob('撰写完整英文 Suno 提示词');
    try{
      const stylePrompt=await prepareSunoStylePrompt(owner,'text',controller.signal);
      if(controller.signal.aborted||projectIdRef.current!==owner.id)throw new DOMException('已取消','AbortError');
      setSunoPromptVersion(value=>value+1);
      return {...currentModelPrompt,stylePrompt};
    }finally{endJob(controller);}
  }
  async function copyPrompt() {
    if(!currentModelPrompt){notify(modelPromptPreview.error,true);return;}
    let prompt:string;try{prompt=(await completePromptForExport()).stylePrompt;}catch(error){notify(msg(error),true);return;}
    try{await navigator.clipboard.writeText(prompt);notify('完整配乐方案已复制。');}
    catch{downloadBlob(new Blob([prompt],{type:'text/plain;charset=utf-8'}),`${filename(project.name)}-配乐方案.txt`);notify('浏览器限制了复制，已改为导出 TXT。');}
  }
  async function exportPromptText() {
    if(!currentModelPrompt){notify(modelPromptPreview.error,true);return;}
    try{const full=await completePromptForExport();
      downloadBlob(new Blob([`Music style (${musicProvider} / ${full.formatVersion})\n${full.stylePrompt}\n\nLocal arrangement plan (not the model style field)\n${full.arrangementNotes}`],{type:'text/plain;charset=utf-8'}),`${filename(project.name)}-配乐方案.txt`);
      notify('配乐方案 TXT 已导出。');
    }catch(error){notify(msg(error),true);}
  }
  function exportSoundSource() {
    if(!sourceReady||!sourceReference){openSource();return;}
    downloadBlob(sourceReference.blob,`${filename(project.name)}-声音源码-${sourceModeLabel(sourceReference.mode)}.wav`);
    notify('声音源码 WAV 已导出。');
  }
  async function exportLibraryCredit(copy=false) {
    const source=variant?.revision.librarySource;if(!source)return;
    const text=libraryAttribution(source.track,source.edit);
    if(copy){try{await navigator.clipboard.writeText(text);notify('作者署名已复制。');return;}catch{/* Download remains available. */}}
    downloadBlob(new Blob([text],{type:'text/plain;charset=utf-8'}),`${filename(source.track.title)}-作者署名.txt`);
  }
  async function doExport(kind:'wav'|'original'|'video') {
    if(!variant)return;
    setExportError('');
    if(kind==='original'){const ext=variant.blob.type.includes('wav')?'wav':variant.blob.type.includes('mpeg')?'mp3':variant.blob.type.includes('mp4')?'m4a':'audio';downloadBlob(variant.blob,`${filename(project.name)}-${variant.title}-原音轨.${ext}`);return;}
    const controller=beginJob(kind==='wav'?'渲染 WAV 配乐':'合成视频，请保持此页面在前台');
    try {
      if(kind==='wav'){
        const duration=Math.abs(variant.buffer.duration-project.duration)<MUSIC_DURATION_TOLERANCE_SECONDS?variant.buffer.duration:project.duration;
        const blob=await exportWav(variant.buffer,project.musicVolume/100,duration,project.fadeIn,project.fadeOut);
        if(controller.signal.aborted)return;downloadBlob(blob,`${filename(project.name)}-${variant.title}.wav`);
      }else{
        if(missingMedia||!videoUrl)throw new Error('请先重新关联原视频。');
        const result=await exportMixedVideo({videoUrl,audioBuffer:variant.buffer,duration:project.duration,width:project.width,height:project.height,musicVolume:project.musicVolume,originalVolume:project.originalVolume,fadeIn:project.fadeIn,fadeOut:project.fadeOut,onProgress:setProgress,signal:controller.signal});
        if(controller.signal.aborted)return;downloadBlob(result.blob,`${filename(project.name)}-配乐预览.${result.extension}`);
      }
      notify(kind==='wav'?'WAV 已导出，可拖入 AE、PR 或达芬奇。':'配乐视频已导出。');
    }catch(e){if(!controller.signal.aborted){setExportError(msg(e));notify(msg(e),true);}}finally{endJob(controller);}
  }
  function openSettings(){setDraftGemini(geminiKey);setDraftEleven(elevenKey);setModal('settings');}
  function chooseDemo(){openWorkspace('score');cycleRef.current?.abort();yuePollRef.current?.abort();sunoPollRef.current?.abort();setPreparationError('');setAutoAttempt(0);preparationRequestedRef.current.delete('demo-starfield');jobRef.current?.abort();jobRef.current=null;setBusy('');setProgress(null);pause();commitProject(initialProject());setVideoUrl('/demo.mp4');setVideoFile(null);setVideoInfo(null);setFrames([]);setVariants([]);setActiveVariant('');setTimeNow(0);setSelectedCue(0);setMissingMedia(false);setModal(null);setDirty(false);commitSource(null);setUseSourceReference(false);setReferenceAudio(false);}
  function chooseReference(mode:'none'|'original'|'source'){setReferenceAudio(mode==='original');setUseSourceReference(mode==='source');update({referenceMode:mode});}
  useEffect(()=>{
    if(workspacePage==='sound-effects'||busy||missingMedia||sourceReady||!videoUrl||preparationError||preparationRequestedRef.current.has(project.id))return;
    preparationRequestedRef.current.add(project.id);
    void retryPreparation();
  },[project.id,busy,missingMedia,sourceReady,videoUrl,preparationError,workspacePage]);
  const curvePath=useMemo(()=>{
    const points=project.cues.flatMap(c=>[{x:c.start/project.duration*1000,y:94-c.energy*.7},{x:c.end/project.duration*1000,y:94-c.energy*.7}]);
    return points.map((p,i)=>`${i?'L':'M'} ${p.x} ${p.y}`).join(' ');
  },[project.cues,project.duration]);
  const visibleFrames=frames.length?Array.from({length:8},(_,i)=>frames[Math.min(frames.length-1,Math.round(i*(frames.length-1)/7))]):[];
  const uploadedBgmDisabledReason=missingMedia?'请先重新关联当前项目的视频。':busy?`正在${busy}，完成后即可上传。`:musicTaskPending?'有配乐任务尚未结束，请先完成或找回原任务。':referencePending?'正在读取参考音频，完成后即可上传。':'';
  const libraryPage=workspacePage==='library'?<MusicLibraryPage key={(hasProject?project.id:'browse')+'-'+(project.scoringMode||'standard')} project={hasProject?project:undefined} disabled={!!busy||musicTaskPending} editingReady={narrativeReady&&!missingMedia&&sourceGuideReady}
    onBusyChange={setReferencePending} onApply={applyLibraryReference} onAdopt={adoptLibraryMusic} onOpenScore={()=>openWorkspace('score')} onOpenVersions={()=>openWorkspace('versions')}
    onUploadMusic={()=>uploadedBgmRef.current?.click()} uploadDisabledReason={uploadedBgmDisabledReason}/>:null;

  return <div className="app-shell studio-workspace"
    onDragEnter={event=>{if(dragHasFiles(event)){event.preventDefault();fileDragDepth.current++;setDragging(true);}}}
    onDragOver={event=>{if(dragHasFiles(event)){event.preventDefault();event.dataTransfer.dropEffect='copy';}}}
    onDragLeave={()=>{fileDragDepth.current=Math.max(0,fileDragDepth.current-1);if(!fileDragDepth.current)setDragging(false);}}
    onDrop={dropVideo}>
    {dragging&&<div className="window-drop-overlay" role="status"><Upload size={40}/><strong>松开，导入视频</strong><span>{busy?'当前任务完成或取消后，即可导入新视频。':'MP4 / MOV / WebM · 自动分析画面与节奏'}</span></div>}
    <input ref={uploadRef} type="file" className="sr-only" accept="video/*,.mp4,.mov,.webm" onChange={e=>{const f=e.target.files?.[0];if(f)void importVideo(f);e.currentTarget.value='';}} />
    <input ref={revisionUploadRef} type="file" className="sr-only" aria-label="上传新版视频沿用原曲" accept="video/*,.mp4,.mov,.webm" onChange={e=>{const f=e.target.files?.[0];if(f)void importVideoRevision(f);e.currentTarget.value='';}} />
    <input ref={jsonRef} type="file" className="sr-only" accept=".json,application/json" onChange={e=>{const f=e.target.files?.[0];if(f)void importJSON(f);e.currentTarget.value='';}} />
    <input ref={musicRef} type="file" className="sr-only" accept="audio/*,.wav,.mp3,.m4a" onChange={e=>{const f=e.target.files?.[0];if(f)void importMusic(f);e.currentTarget.value='';}} />
    <input ref={uploadedBgmRef} type="file" className="sr-only" aria-label="上传已有 BGM 适配画面" accept="audio/*,.wav,.mp3,.m4a,.flac" onChange={e=>{const f=e.target.files?.[0];if(f)void importUploadedBgm(f);e.currentTarget.value='';}} />
    <header className="topbar">
      <a href="#/score" onClick={()=>setModal(null)} className="brand" aria-label="幕谱首页"><span className="brand-symbol"><AudioLines size={24}/></span><strong>幕谱</strong><span className="brand-en">MUPU</span></a>
      <div className="top-nav"><button className={modal!=='source'?'nav-active':''} onClick={()=>openWorkspace('score')}>配乐工作台</button>{advanced&&<button className={modal==='source'?'nav-active':''} onClick={openSource} disabled={!!busy}>声音源码</button>}<button onClick={()=>{setSavedProjects(listProjects());setModal('projects');}}>我的项目</button></div>
      <div className="top-actions"><span className="private-label"><ShieldCheck size={13}/>个人工作空间</span><CompanyConnection state={companyConnection.state} available={companyConnection.available} checking={companyConnection.checking} error={companyConnection.error} onRecheck={()=>void companyConnection.recheck()}/><CodexAccount/><DesktopUpdates/><button className="connection-button" aria-expanded={advanced} onClick={()=>setAdvanced(v=>!v)}><Settings2 size={14}/>{advanced?'收起高级设置':'高级设置'}</button><span className="avatar">L</span></div>
    </header>
    <aside className="sidebar">
      <div className="sidebar-label">创作空间 <span>01</span></div>
      <WorkspaceNavigation page={workspacePage} onNavigate={openWorkspace} versionCount={visibleVariants.length} scoringMode={project.scoringMode||'standard'} onScoringNavigate={openScoringWorkflow} locked={scoringNavigationLocked} regionAvailable={regionAvailable} projectCount={savedProjects.length} onOpenProjects={()=>{setSavedProjects(listProjects());setModal('projects');}}/>
      <div className="sidebar-bottom"><div className="sidebar-note"><Waves size={23}/><p>每个画面，<br/>都有自己的声音。</p><small>PICTURE FIRST. MUSIC FOLLOWS.</small></div><button className="side-link" onClick={()=>setModal('help')}><CircleHelp size={16}/>使用指南<ArrowRight size={14}/></button><div className="version-line">MUPU STUDIO <span>v1.8</span></div></div>
    </aside>
    <main className="main-content" data-workspace-page={workspacePage} aria-labelledby="workspace-page-title">
      <div className="workspace-mobile-nav"><WorkspaceNavigation page={workspacePage} onNavigate={openWorkspace} versionCount={visibleVariants.length} scoringMode={project.scoringMode||'standard'} onScoringNavigate={openScoringWorkflow} locked={scoringNavigationLocked} regionAvailable={regionAvailable} projectCount={savedProjects.length} onOpenProjects={()=>{setSavedProjects(listProjects());setModal('projects');}}/></div>
      <div className="workspace-heading"><div><div className="eyebrow"><span/>PICTURE TO SOUND</div><h1 id="workspace-page-title" ref={pageHeadingRef} tabIndex={-1}>{workspacePage==='score'||workspacePage==='library'?`${project.scoringMode==='narrative'?'复杂叙事':'标准配乐'} · ${workspacePage==='library'?'网上找 BGM 并剪辑':'模型生成'}`:pageInfo.title}<span>。</span></h1><p>{pageInfo.description}</p></div><div className="revision-heading-actions">{workspacePage==='score'||workspacePage==='library'?<button className="button secondary import-main" onClick={()=>uploadRef.current?.click()} disabled={!!busy||revisionRecovery}><Upload size={15}/>导入新画面</button>:<button className="button secondary" onClick={returnToCreation}><ArrowLeft size={15}/>{workspacePage==='region'?'返回模型生成':workspacePage==='library-adapt'?'返回找曲与剪辑':'返回配乐工作台'}</button>}</div></div>
      {musicDeletion?.projectId===project.id&&(musicDeletion.kind==='version'||musicDeletion.provider===musicProvider&&musicDeletion.jobId===resultJob.id)&&<div className="music-delete-undo" role="status"><span>已删除 {musicDeletion.title}</span><button className="button small secondary" disabled={!!busy||musicTaskPending} onClick={undoMusicDeletion}>撤销删除</button></div>}
      <SoundDesignPage active={workspacePage==='sound-effects'} current={hasProject&&!missingMedia?{id:project.id,name:project.name,getFile:actualVideoFile,bgm:variant?.buffer}:undefined}/>
      <div className="music-workspace-body" hidden={workspacePage==='sound-effects'}>
      <div hidden={workspacePage!=='score'&&workspacePage!=='library'}><NarrativeModePanel project={project} hasVideo={hasProject} ready={narrativeReady} busy={!!busy||referencePending||codexAccount.pending}
        locked={hasProject&&(musicTaskPending||Boolean(project.videoRevision))} reason={missingMedia?'请重新关联项目视频，之后继续情绪分析。':narrativeReason||codexAccount.error||(narrativeNeedsLogin?'请登录自己的 Codex，完成后会自动继续情绪分析。':'')}
        needsLogin={narrativeNeedsLogin} signingIn={codexAccount.state?.status==='signing-in'} onMode={changeScoringMode} onContinue={continueNarrative} path={workspacePage==='library'?'library':'score'} onPath={openWorkspace}/></div>
      {!hasProject&&musicTaskPending&&<section className="workspace-recovery" role="status" aria-label="上次配乐任务待找回"><Info size={18}/><div><strong>上次的配乐任务待核对</strong><p>可以先选择配乐模式、找曲试听。原任务已保留，开始新的生成前请先回原项目核对结果，避免重复生成。</p></div><button className="button secondary" disabled={!!busy} onClick={()=>{if(recoveryProject)void loadProject(recoveryProject);else{setSavedProjects(listProjects());setModal('projects');}}}><FolderOpen size={15}/>{recoveryProject?'继续原项目':'打开项目库'}</button></section>}
      {!hasProject&&libraryPage}
      {revisionRecovery&&revisionTask?.projectId!==project.id&&<div className="automatic-status"><Info size={18}/><span>有一个新版配乐任务需要找回</span><button className="button secondary" disabled={!!busy} onClick={()=>{const p=listProjects().find(item=>item.id===revisionTask?.projectId);if(p)void loadProject(p);else notify('任务所属工程不在当前项目库中，请恢复工程媒体后继续。',true);}}>打开适配项目</button></div>}
      {hasProject?<><div className="project-strip"><div className="project-title"><Film size={16}/><input value={project.name} maxLength={100} aria-label="项目名称" onChange={e=>update({name:e.target.value})}/><span className="tiny-badge">{project.sourceKind==='demo'?'演示项目':'我的项目'}</span></div><div className="save-actions"><span><span className="save-dot"/>{dirty?'待保存':'方案自动保存'}</span><button title="保存工程与媒体" onClick={()=>void saveNow()} disabled={!!busy}><Save size={14}/><span>保存工程</span></button></div></div>
      {libraryPage}
      <div hidden={workspacePage!=='score'} className={'automatic-status '+(preparationError?'error':'')} role="status">{busy?<LoaderCircle className="spin" size={18}/>:sourceReady?<Check size={18}/>:<Waves size={18}/>}<div><strong>{preparationError?'画面准备未完成':sourceReady?(narrativeReady||project.videoRevision?(structureOriginal?'画面配乐结构已准备':'画面与声音源码已准备'):'画面节奏已保留 · 等待情绪解析'):'正在自动准备配乐'}</strong><span>{preparationError|| (sourceReady?`已整理画面节奏${narrativeReady?'与情绪段落':''} · ${project.videoRevision?.sourceKind==='uploaded-bgm'?'沿用上传原曲':`当前风格${style.label}`} · 纯音乐`:'自动分析画面节奏与情绪，识别美术风格')}</span></div>{preparationError&&!busy&&<button className="button small secondary" onClick={()=>void retryPreparation()}>重新读取</button>}</div>
      {(busy||['preparing','queued','running'].includes(yueJob.status))&&<div className="job-banner" role="status"><LoaderCircle className="spin" size={17}/><span>{busy||'正在生成 BGM'}<small>{progress===null?'请稍候，完成后会显示实际结果。':`${Math.round(progress)}%`}</small></span>{progress!==null&&<div className="job-track"><i style={{width:`${progress}%`}}/></div>}<button onClick={cancelJob}><X size={15}/>取消</button></div>}
      <div hidden={workspacePage!=='adapt'} className="workspace-adapt-options">
        <section className="panel workspace-adapt-option"><Film size={23}/><h2>视频改了，沿用这首 BGM</h2><p>保留原曲的主题与风格，根据新版镜头补写和衔接。原项目与音乐会保留。</p><button className="button primary" onClick={()=>revisionUploadRef.current?.click()} disabled={!variant||missingMedia||!!busy||musicTaskPending}><Upload size={15}/>上传新版视频</button>{!variant&&<small>请先到「版本与试听」选择一首满意的配乐。</small>}</section>

      </div>
      <div className="editor-grid">
        <section className="picture-column">
          <div className="panel video-panel">
            <div className="panel-heading"><h2><Film size={15}/>画面预览</h2><span className="video-meta">{project.width} × {project.height}<i/> {time(project.duration)}</span></div>
            <div className="video-stage">
              {videoUrl&&!missingMedia?<><video ref={videoRef} muted={originalMuted} src={videoUrl} poster={project.sourceKind==='demo'?'/demo-poster.jpg':undefined} playsInline preload="metadata" onTimeUpdate={tick} onEnded={()=>{pause();setTimeNow(project.duration);}} onPlay={()=>setPlaying(true)} onPause={()=>{setPlaying(false);audioRef.current?.pause();auditionRef.current?.pause();}} onSeeked={tick} onError={()=>notify('视频暂时无法读取，可导入 H.264 MP4 或 WebM。',true)} onClick={()=>void togglePlay()}/><div className="video-corner"><span className="rec-dot"/>{project.sourceKind==='demo'?'ORIGINAL DEMO':'YOUR PICTURE'}</div>{!playing&&<button className="big-play" aria-label="播放画面" onClick={()=>void togglePlay()}><Play size={24} fill="currentColor"/></button>}<div className="video-bottom-overlay"><span>{project.videoName}</span><button title="更换画面" onClick={()=>uploadRef.current?.click()} disabled={!!busy}><Upload size={13}/>更换</button></div></>:<button className="upload-empty" onClick={()=>uploadRef.current?.click()}><Upload size={32}/><strong>{missingMedia?'重新关联原视频':'拖入你的画面'}</strong><span>MP4 / MOV / WebM · 完整视频</span><small>本地最大 512 MB；AI 直接配乐最大 30 MB</small></button>}
            </div>
            <div className="transport"><div className="transport-left"><button aria-label="回到开头" onClick={()=>seek(0)}><SkipBack size={17}/></button><button className="play-small" aria-label={playing?'暂停同步试听':'播放同步试听'} onClick={()=>void togglePlay()}>{playing?<Pause size={17} fill="currentColor"/>:<Play size={17} fill="currentColor"/>}</button><span className="timecode">{precise(timeNow)}<em>/ {time(project.duration)}</em></span></div><div className="transport-right"><button className="original-audio-toggle" type="button" role="switch" aria-checked={originalAudioOn} aria-label="视频原声" title="切换视频原声，仅影响试听" onClick={toggleOriginalAudio}>{!originalAudioOn?<VolumeX size={15}/>:<Volume2 size={15}/>}<span>原声{originalAudioOn?'开启':'关闭'}</span><i/></button><label className="video-original-level" title="视频原声音量"><input type="range" min="0" max="100" value={project.originalVolume} disabled={originalMuted} aria-label="视频原声音量" onChange={e=>update({originalVolume:Number(e.target.value)})}/></label><span className="sync-label"><span/>{auditionId?'候选 + 画面':variant?'BGM + 画面':'仅画面'}</span><button title="添加重音点 M" aria-label="添加重音点" onClick={addHit}><Target size={16}/></button><button title="画面全屏" aria-label="画面全屏" onClick={()=>videoRef.current?.requestFullscreen?.().catch(()=>notify('当前环境不支持全屏。'))}><Maximize2 size={15}/></button></div></div>
            <input className="scrub-slider" type="range" aria-label="视频播放位置" min="0" max={project.duration} step=".05" value={timeNow} onChange={e=>seek(Number(e.target.value))}/>
          </div>
      {(variant||advanced)&&<section className="panel sound-panel" id="finished-bgm">
        <div className="panel-heading"><h2><Headphones size={16}/>{variant?.revision.seamReview?.pendingRanges.some(issue=>issue.status==='needs-repair')?'剪辑草稿 · 接点待修':'BGM · 待同步试听'}</h2><div className="sound-header-actions">{stale&&<span className="stale-badge">{variant?.fingerprint?'方案已修改，建议重新生成':'旧音轨的生成方案未记录，请试听核对'}</span>}{variant&&<button className="button primary download-bgm-primary" onClick={()=>void doExport('wav')} disabled={!!busy}><Download size={18}/>下载 BGM（WAV）</button>}<button className="button small secondary" onClick={()=>setModal('export')}>更多导出<ArrowDownToLine size={13}/></button>{workspacePage==='versions'&&<button className="button small ghost" onClick={()=>musicRef.current?.click()} disabled={!!busy}><Upload size={13}/>导入成品音轨</button>}</div></div>
        {variant&&<div className="final-audition-bar"><button className="button primary" onClick={()=>{if(auditionRef.current){pause();auditionRef.current=null;setAuditionId('');}void togglePlay();}}>{playing&&!auditionId?<Pause size={16}/>:<Play size={16}/>}音画同步试听</button><span>{precise(timeNow)} / {precise(project.duration)}</span><button className="original-audio-toggle" type="button" role="switch" aria-checked={originalAudioOn} aria-label="视频原声" onClick={toggleOriginalAudio}>{!originalAudioOn?<VolumeX size={15}/>:<Volume2 size={15}/>}视频原声{originalAudioOn?'开启':'关闭'}<i/></button></div>}
        {variant?.revision.seamReview&&<div className="library-saved-plan" role="status"><strong>{variant.revision.seamReview.pendingRanges.some(issue=>issue.status==='needs-repair')?'当前为剪辑草稿，仍有接点待修':'技术处理已保存，音乐连续性待试听'}</strong><p>按实际采用范围记录，未覆盖的旧问题继续保留。</p>{variant.revision.seamReview.pendingRanges.map(issue=><p key={issue.id}><button className="button small ghost" onClick={()=>seek(issue.startSeconds)}>{precise(issue.startSeconds)}–{precise(issue.endSeconds)} · {issue.status==='needs-repair'?'待修':'待试听'}</button>{issue.reason}</p>)}</div>}
        {variant?.revision.librarySource&&<div className="library-credit-strip"><span>{variant.revision.librarySource.track.artist} · {variant.revision.librarySource.track.license.name} · 发布时保留署名</span><button onClick={()=>void exportLibraryCredit(true)}><Copy size={12}/>复制署名</button><button onClick={()=>void exportLibraryCredit()}><Download size={12}/>署名文件</button></div>}
        {variant?.revision.librarySource?.edit.plan&&<div className="library-saved-plan"><LibraryEditSummary plan={variant.revision.librarySource.edit.plan}/></div>}
        {variant?.revision.structureEdit&&<div className="library-saved-plan"><StructureEditSummary report={variant.revision.structureEdit}/></div>}
        {variant&&climaxAlignment?.needsLocalAdjustment&&regionAvailable&&<div className="music-region-climax-alert" role="status">
          <div>
            <strong>检测到音乐高潮与画面高潮不契合（匹配度 {Math.round(climaxAlignment.overallAgreement*100)}%）</strong>
            <p>{climaxAlignment.reason}</p>
          </div>
          {climaxAlignment.recommendation&&<div className="music-region-climax-actions">
            <button type="button" className="button small primary" disabled={!!busy||musicTaskPending} title="另存对位草稿并标记占位与接点，保留当前原曲；试听后可手动选择最小修复范围" onClick={()=>{openWorkspace('region');void runSectionConform(true);}}>生成段落对位剪辑草稿</button>
            <button type="button" className="button small secondary" disabled={!!busy||musicTaskPending} onClick={()=>{seek(climaxAlignment.recommendation!.startSeconds);openWorkspace('region');}}>查看建议选区（{precise(climaxAlignment.recommendation.startSeconds)}–{precise(climaxAlignment.recommendation.endSeconds)}）</button>
            <button type="button" className="button small primary" disabled={!!busy||musicTaskPending} onClick={()=>{openWorkspace('region');void runRegionEdit({startSeconds:climaxAlignment.recommendation!.startSeconds,endSeconds:climaxAlignment.recommendation!.endSeconds,instruction:climaxAlignment.recommendation!.instruction});}}>一键局部调整契合画面</button>
          </div>}
        </div>}
        <div className="sound-content"><div className="track-info"><div className={'track-art '+(variant?'ready':'')}><AudioLines size={28}/></div><div><strong>{variant?`${project.name} · ${variant.title}`:'你的配乐，即将在这里响起'}</strong><p>{variant?<>{revisionMethodLabel(variant.revision)}<span>·</span>{variant.kind}<span>·</span>{time(variant.buffer.duration)}<span>·</span>{Math.round(variant.buffer.sampleRate/100)/10} kHz</>:'生成一段音乐，或导入已有音轨与画面对照。'}</p></div></div><div className="mix-controls"><label><span><Music2 size={13}/>BGM 音量 <b>{project.musicVolume}%</b></span><input type="range" min="0" max="100" value={project.musicVolume} aria-label="BGM 音量" onChange={e=>update({musicVolume:Number(e.target.value)})}/></label><label><span><Volume2 size={13}/>原声音量 <b>{project.originalVolume}%</b></span><input type="range" min="0" max="100" value={project.originalVolume} aria-label="原声音量" onChange={e=>{const volume=Number(e.target.value);update({originalVolume:volume});if(volume>0)setOriginalMuted(false);}}/></label><div className="fade-fields"><label>淡入<input type="number" min="0" max="10" step=".1" value={project.fadeIn} onChange={e=>update({fadeIn:Math.min(10,Math.max(0,Number(e.target.value)))})}/><span>s</span></label><label>淡出<input type="number" min="0" max="10" step=".1" value={project.fadeOut} onChange={e=>update({fadeOut:Math.min(10,Math.max(0,Number(e.target.value)))})}/><span>s</span></label></div></div></div>
        <div className="workspace-section-actions" hidden={workspacePage!=='score'}><button className="button small secondary" onClick={()=>openWorkspace('versions')}><Layers3 size={14}/>查看全部版本（{visibleVariants.length}）</button>{regionAvailable&&<button className="button small ghost" onClick={()=>openWorkspace('region')}>局部调整<ArrowRight size={14}/></button>}</div>
        {variant&&<audio ref={audioRef} src={variant.url} preload="auto"/>}
      </section>}
      <section hidden={workspacePage!=='versions'} className="panel workspace-version-panel">
<BgmVersions versions={visibleVariants.map(v=>v.revision)} activeId={activeVariant} disabled={!!busy||musicTaskPending} onDelete={id=>void changeVersionVisibility(id,true)} onChoose={id=>{const selected=variants.find(v=>v.id===id);if(selected)void chooseVariant(selected);}}/>
        {!visibleVariants.length&&<div className="workspace-page-empty"><Layers3 size={26}/><h2>还没有保存的 BGM</h2><p>生成或导入音轨后，所有版本会保存在这里。</p><button className="button primary" onClick={()=>openWorkspace('score')}>去生成 BGM<ArrowRight size={15}/></button></div>}
      </section>
      <section hidden={workspacePage!=='region'} className="workspace-tool-page" aria-label="局部修改工作区">
        {!regionAvailable&&<div className="panel workspace-page-empty"><Music2 size={26}/><h2>先采用一首模型生成的 BGM</h2><p>局部调整用于重新生成选中的片段。曲库音乐和已有 BGM 在「找曲与剪辑」中处理。</p><button className="button primary" onClick={()=>openWorkspace('score')}>去生成 BGM<ArrowRight size={15}/></button><button className="button secondary" onClick={()=>openWorkspace('versions')}>查看 BGM 版本</button></div>}
        {variant&&regionAvailable&&<>
          <MusicRegionEditor audioId={variant.id} buffer={variant.buffer} peaks={variant.peaks} currentTime={timeNow}
            provider={isSunoVariant?'suno':'yue2'} climaxReport={climaxAlignment}
            busy={!!busy||normalTaskPending||revisionRecovery} status={regionMessage||(regionTask?.projectId===project.id?regionTask.message:undefined)}
            disabledReason={isSunoVariant
              ? (!variant.revision.generationSource?.jobId
                  ? '这首 Suno 音轨缺少原任务编号，无法发起网页局部调整。新生成的 Suno 配乐可直接局部调整。'
                  : normalTaskPending
                    ? '请先完成或找回当前生成任务。'
                    : undefined)
              : (!variant.revision.scoreSource
                  ? '这首音轨未保留原始乐谱。新生成的 Suno 或 YuE2 配乐可直接局部调整。'
                  : normalTaskPending
                    ? '请先完成或找回当前生成任务。'
                    : yueEditCapability?.available!==true||companyConnection.available&&companyConnection.state?.yue.status!=='connected'
                      ? '连接公司 YuE2 后即可修改。'
                      : undefined)}
            recoveryAvailable={regionRecovery} onSeek={seek} onPreview={(start,end)=>void previewRegion(start,end)}
            onSubmit={selection=>void runRegionEdit(selection)} onRecover={()=>void runRegionEdit()}
            onConformSections={andRegenerate=>void runSectionConform(andRegenerate)}/>
          {variant.revision.parentId&&visibleVariants.some(item=>item.id===variant.revision.parentId)&&<div className="music-region-controls">
            <button className="button secondary" disabled={!!busy} onClick={()=>{const parent=variants.find(item=>item.id===variant.revision.parentId);if(parent)void chooseVariant(parent);}}><ArrowLeft size={14}/>切回修改前</button>
          </div>}
          {regionTask?.jobId&&regionTask.projectId===project.id&&['failed','completed'].includes(regionTask.status)&&<p className="suno-workflow-note"><a href={yueAudioUrl(regionTask.jobId,0)} download>下载本次生成候选</a>{regionTask.status==='completed'&&<button className="button small ghost" disabled={!!busy} onClick={()=>{const failed={...regionTask,status:'failed' as const,message:'已保留原曲，未采用这次候选。'};saveRegionEdit(failed);setRegionTask(failed);setRegionMessage(failed.message);}}>保留原曲，不采用这版</button>}</p>}
        </>}
      </section>
      <div hidden={!((workspacePage==='adapt'&&project.videoRevision?.sourceKind!=='uploaded-bgm')||(workspacePage==='library-adapt'&&project.videoRevision?.sourceKind==='uploaded-bgm'))} className="workspace-tool-page">{project.videoRevision&&<VideoRevisionPanel meta={project.videoRevision} data={revisionData?.projectId===project.id?revisionData:null} baseUrl={revisionBaseUrl}
        task={revisionTask?.projectId===project.id?revisionTask:null} busy={!!busy||normalTaskPending||regionRecovery}
        onRun={()=>void runVideoRevision()} onParent={openRevisionParent} onSeek={seek}
        onDiscard={()=>{if(revisionTask){const task={...revisionTask,status:'failed' as const,message:'已保留原曲与新版方案，可以重新适配。'};saveVideoRevisionTask(task);setRevisionTask(task);}}}/>}</div>
      <div hidden={workspacePage!=='score'&&workspacePage!=='versions'}>
          <MusicResultsPanel key={project.id+'-'+musicProvider} job={resultJob} provider={musicProvider} videoDuration={project.duration} hasFinal={!!variant} ready={sourceReady} busy={!!busy||musicTaskPending} onAdopt={adoptCandidate} onDelete={index=>changeCandidateVisibility(index,true)} selectedIndex={!variant?.revision.edit&&variant?.revision.generationSource?.provider===musicProvider&&variant.revision.generationSource.jobId===resultJob.id?variant.revision.generationSource.candidateIndex:undefined} playback={{auditionId,
            onBeforePlay:()=>{pause();auditionRef.current=null;setAuditionId('');},
            onAudition:(audio,id)=>{pause();auditionRef.current=audio;setAuditionId(id);seek(0);void togglePlay();},
            onRelease:audio=>{if(auditionRef.current===audio){audio.pause();videoRef.current?.pause();auditionRef.current=null;setAuditionId('');}},
            onToggle:()=>void togglePlay(),onSeek:seek}}/></div>
          <div hidden={workspacePage!=='score'}>
          {narrativeMode&&!project.videoRevision
            ? narrativeReady&&<NarrativeTimeline project={project} time={timeNow} onSeek={(time,index)=>{setSelectedCue(index);seek(time);}}/>
            : <ScoreSceneMap project={project} time={timeNow} onSeek={(time,index)=>{setSelectedCue(index);seek(time);}}/>}
          {advanced&&<section className="panel timeline-panel">
            <div className="panel-heading"><h2><Layers3 size={15}/>配乐时间线</h2><div className="timeline-legend"><span><i className="blue"/>画面</span><span><i className="lime"/>音乐</span><span><i className="gold"/>重音</span></div></div>
            <div className="timeline-scroll">
              <div className="timeline-inner">
                <div className="ruler"><span className="track-name">时间</span><div className="ruler-marks">{Array.from({length:7},(_,i)=><span key={i}>{time(project.duration*i/6)}</span>)}</div></div>
                <div className="timeline-tracks">
                  <div className="track-labels"><span><Film size={14}/><small>画面</small></span><span><Music2 size={14}/><small>配乐</small></span></div>
                  <div className="tracks-content" role="slider" aria-label="时间线定位" tabIndex={0} aria-valuenow={timeNow} aria-valuemin={0} aria-valuemax={project.duration} onKeyDown={e=>{if(e.key==='ArrowRight')seek(timeNow+.25);if(e.key==='ArrowLeft')seek(timeNow-.25);}} onPointerDown={e=>{if((e.target as HTMLElement).closest('button'))return;const bounds=e.currentTarget.getBoundingClientRect();seek((e.clientX-bounds.left)/bounds.width*project.duration);}}>
                    <div className="filmstrip">{visibleFrames.length?visibleFrames.map((f,i)=><img key={i} src={f.dataUrl} alt={`画面 ${time(f.time)}`} draggable={false}/>):Array.from({length:8},(_,i)=><div className={'filmstrip-placeholder frame-'+i} key={i}>{project.sourceKind==='demo'?<img src="/demo-poster.jpg" alt="演示画面" draggable={false}/>:<Film size={17}/>}</div>)}</div>
                    <div className={'waveform-track '+(variant?'has-audio':'')}>
                      {variant?<svg viewBox="0 0 1000 48" preserveAspectRatio="none" aria-label="实际音轨波形">{variant.peaks.map((p,i)=><rect key={i} x={i/variant.peaks.length*1000} y={24-Math.max(1,p*20)} width={Math.max(1,1000/variant.peaks.length-2)} height={Math.max(2,p*40)} rx="1"/>)}</svg>:<span><AudioLines size={17}/>生成配乐后，在这里看见声音</span>}
                    </div>
                    {project.hitPoints.map((t,i)=><button key={i} className="hit-pin" style={{left:`${t/project.duration*100}%`}} title={`重音 ${precise(t)}，点击定位`} aria-label={`重音点 ${precise(t)}`} onPointerDown={e=>e.stopPropagation()} onClick={()=>seek(t)}><span/></button>)}
                    <div className="playhead" style={{left:`${Math.min(100,timeNow/project.duration*100)}%`}}><i/><span/></div>
                  </div>
                </div>
                <div className="emotion-row"><span className="track-name">情绪<br/><small>强度</small></span><div className="emotion-curve"><svg viewBox="0 0 1000 110" preserveAspectRatio="none"><defs><linearGradient id="curve-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#b8df7a" stopOpacity=".22"/><stop offset="100%" stopColor="#b8df7a" stopOpacity="0"/></linearGradient></defs><path d={`${curvePath} L 1000 110 L 0 110 Z`} fill="url(#curve-fill)"/><path d={curvePath} stroke="#b5d980" strokeWidth="2" fill="none" vectorEffect="non-scaling-stroke"/>{project.cues.map((c,i)=><circle key={c.id} cx={(c.start+c.end)/2/project.duration*1000} cy={94-c.energy*.7} r="4" fill={COLORS[i%COLORS.length]}/>)}</svg><div className="curve-labels">{project.cues.map((c,i)=><button key={c.id} onClick={()=>{setSelectedCue(i);seek(c.start);}} style={{width:`${(c.end-c.start)/project.duration*100}%`}}>{c.emotion.split(' · ')[0]}</button>)}</div></div></div>
              </div>
            </div>
            <div className="timeline-footer"><span><Info size={12}/>曲线代表配乐强度，可在段落中编辑</span><button onClick={addHit}><Plus size={13}/>添加重音 <kbd>M</kbd></button></div>
          </section>}
          </div>
        </section>
        <aside hidden={workspacePage!=='score'} className="panel direction-panel" id="direction-panel">
          <div className="panel-heading"><h2><SlidersHorizontal size={15}/>配乐方向</h2><span className="tiny-badge">纯音乐</span></div>
          <div className="direction-body">
            {!project.videoRevision&&<fieldset className="provider-choices generation-route-choices" disabled={generationChoicesLocked}><legend>配乐方式</legend><div className="provider-buttons">
              <button type="button" aria-pressed={structureOriginal} onClick={()=>update({generationRoute:'structure-original'})}><Sparkles size={15}/>基于画面结构生成<small>推荐 · 按画面情绪与风格作曲</small></button>
            </div><p className="music-reference-route">{structureOriginal?(musicProvider==='suno'?'按画面情绪、节奏与风格编写完整英文音乐描述，使用 Suno 文生音乐生成纯音乐。生成后按乐句适配片长与段落，原曲与历史版本保留。':'将画面的情绪、段落、节奏与风格写入各模型的原生提示词，不上传音乐预演。生成后按乐句适配片长与段落，保留开头、发展和收尾，模型原曲与之前版本均保留。'):'实验功能：使用音乐预演音频或转谱引导旋律与起伏，成曲可能继承预演音色，当前音质不稳定。建议优先使用“基于画面结构生成”；已有预演和历史版本保留。'}</p></fieldset>}
            {(project.videoRevision?.status==='ready'||project.videoRevision?.sourceKind==='uploaded-bgm')?<div className="music-reference-route"><strong>原曲适配 · ACE-Step 1.5 XL-SFT</strong><p>使用公司服务，参考选中的原曲补写变化范围。</p></div>:<fieldset className="provider-choices" disabled={generationChoicesLocked}><legend>生成模型</legend><div className="provider-buttons">{(structureOriginal?STRUCTURE_MUSIC_PROVIDERS:['suno',...COMPANY_MUSIC_PROVIDERS] as CandidateProvider[]).map(provider=><button key={provider} type="button" aria-pressed={musicProvider===provider} onClick={()=>setMusicProvider(provider)}>{MUSIC_PROVIDER_LABELS[provider]}<small>{structureOriginal?{suno:'网页会员 · 按画面结构创作',yue2:'结构与风格 · 原生创作','ace-step15xl':'音乐规划 · 原创编曲','stable-audio3':'风格与结构 · 原创配乐','minimax-music3':'分段编排 · 原创纯音乐'}[provider]:{suno:'预演音频 · 添加伴奏',yue2:'预演音频 · 转谱演奏','ace-step15xl':'预演旋律 · 重新配器','stable-audio3':'音色无法分离 · 自动文字生成','minimax-music3':'不支持音频 · 自动切换文字生成'}[provider]}</small></button>)}</div>{PREVIEW_TEXT_FALLBACK[musicProvider]&&<p className="music-reference-route">{PREVIEW_TEXT_FALLBACK[musicProvider]}不上传预演音色。</p>}</fieldset>}
            {project.videoRevision?.sourceKind==='uploaded-bgm'?<div className="uploaded-bgm-direction"><div className="field-heading" role="status"><span>音乐依据</span><strong>沿用上传原曲</strong></div><p className="music-reference-route">{project.videoRevision.baseTitle}</p><p className="music-reference-route">保留这首曲子的主题和配器，按画面起伏安排段落、补写与衔接。请上传纯音乐；原曲中的人声不会自动移除。</p></div>:<>
            <div className="field-heading" role="status"><span>{project.musicStyleSource==='user'?'你选择的风格':activeMusicProfile(project)?'已自动匹配':'当前音乐方向'}</span><strong>{selectedDirection?.label||style.label}</strong></div>
            <p className="music-reference-route">{activeMusicProfile(project)?.instruments.join(' · ')||selectedDirection?.subtitle||style.sub}</p>
            <details className="prompt-preview"><summary>调整音乐风格（可选）</summary><MusicDirectionPicker directionId={project.musicDirection} baseStyle={project.style} disabled={!!busy||referencePending} onChange={direction=>update({style:direction.baseStyle,musicDirection:direction.id,musicStyleSource:'user'})}/></details>
            <p className="music-reference-route">{project.musicStyleSource==='user'?'当前音乐风格由你指定。':activeMusicProfile(project)?'已结合画面美术、时代和情绪选择配器。':project.sourceKind==='file'?'当前使用基础节奏建议，尚未识别画面美术风格；可登录 Codex 后重新识别。':'导入画面后自动推荐音乐风格。'}{project.sourceKind==='file'&&<button type="button" className="button small ghost" disabled={!!busy||referencePending||musicTaskPending} onClick={()=>{update({musicStyleSource:'auto'});void analyze(true);}}>重新识别画面风格</button>}</p>
            </>}
            <p className="music-reference-route">纯音乐已锁定 · {(project.videoRevision?.status==='ready'||project.videoRevision?.sourceKind==='uploaded-bgm')?'原曲段落 → 画面节奏匹配 → 补写与衔接':structureOriginal?'画面结构 → 原创音乐 → 连贯剪辑与试听':MUSIC_PROVIDER_ROUTES[musicProvider]}</p>
            {(project.videoRevision?.status==='ready'||project.videoRevision?.sourceKind==='uploaded-bgm')?<div className="music-reference-route"><p>继续处理这首原曲的段落与衔接。风格补充只影响需要补写的范围。</p><button className="button secondary" onClick={()=>openWorkspace(project.videoRevision?.sourceKind==='uploaded-bgm'?'library-adapt':'adapt')}>{project.videoRevision?.sourceKind==='uploaded-bgm'?'继续适配已有 BGM':'打开视频改版配乐'}<ArrowRight size={14}/></button></div>:musicProvider==='suno'
        ? <SunoWorkflow hasVersions={visibleVariants.length>0} job={currentSunoJob} mode="text" videoDuration={project.duration} onModeChange={setSunoMode} sourceReady={sourceReady} ready={sourceGuideReady&&!missingMedia&&narrativeReady&&Boolean(currentModelPrompt)} advanced={advanced} busy={!!busy||referencePending} onAction={()=>void runSuno()} onCopyPrompt={()=>void copyPrompt()} onExportPrompt={exportPromptText} onExportSource={exportSoundSource} onOpenSource={openSource} onImportMusic={()=>musicRef.current?.click()}/>
        : <YueWorkflow structureOriginal={structureOriginal} hasVersions={visibleVariants.length>0} provider={musicProvider} job={currentYueJob} capability={yueCapability?.id===musicProvider?yueCapability:undefined} capabilityLoading={yueCapabilityLoading} capabilityError={yueCapabilityError} companyConnection={companyConnection.state?.yue} companyConnectionEnabled={companyConnection.available} videoDuration={project.duration} busy={!!busy||referencePending} ready={sourceGuideReady&&!missingMedia&&narrativeReady&&Boolean(currentModelPrompt)} preparingMessage={preparationError||modelPromptPreview.error||(!narrativeReady?'请在上方完成复杂叙事情绪解析，再生成配乐。':'正在自动分析画面情绪与运动起伏…')} attempt={autoAttempt} onAction={()=>void runYue()} onRefreshCapability={()=>{void companyConnection.recheck();void refreshYueCapability();}}/>}
            {narrativeReady&&modelPromptPreview.error&&!project.videoRevision&&<p className="library-error" role="alert">配乐方案暂不可提交：{modelPromptPreview.error}</p>}
            {project.videoRevision?.sourceKind!=='uploaded-bgm'&&<details className="prompt-preview"><summary>查看本次模型提示词</summary><pre>{musicProvider==='suno'&&!modelPromptPreview.prepared&&!modelPromptPreview.error?'生成时会依据当前配乐思路，自动撰写完整英文风格提示词。生成后这里显示实际提交的全文。':currentModelPrompt?.stylePrompt||modelPromptPreview.error}</pre><p>{structureOriginal?'按所选模型的格式填写风格与结构，具体落点由生成后的音频分析与剪辑核对；纯音乐始终开启。':'风格描述按模型填写；起伏由声音参考或乐谱控制，纯音乐始终开启。'}</p></details>}
            <label className="style-note-label" htmlFor="style-note">风格补充 <small>可选</small></label><textarea id="style-note" className="style-note-input" value={project.styleNote||''} disabled={!!busy} onChange={e=>update({styleNote:e.target.value})} rows={2} placeholder="例如：更温暖一些，钢琴为主，少一点厚重鼓声。"/>
            {project.videoRevision?.sourceKind!=='uploaded-bgm'&&<MusicReference onBusyChange={setReferencePending} profile={project.musicReference} ownerKey={project.id} disabled={!!busy} onApply={applyMusicReference} onRemove={()=>update({musicReference:undefined})}/>}
            <button className="button small secondary library-open-link" onClick={()=>openWorkspace('library')} disabled={!!busy||musicTaskPending}><Headphones size={14}/>去曲库找风格参考<ArrowRight size={13}/></button>
            {advanced&&<div className="advanced-direction"><button className="button small secondary" onClick={openSettings}>可选模型连接</button><button className="button small ghost" onClick={openSource}>查看声音源码</button>
            <label className="field-heading prompt-label" htmlFor="creative-brief"><span>自动配乐方案</span><small>可选微调</small></label>
            <textarea id="creative-brief" className="brief-input" value={project.brief} onChange={e=>update({brief:e.target.value})} rows={3} placeholder="例如：先压住情绪，角色出场时重鼓进入，最后留 3 秒余韵。"/>
            {project.sourceSummary&&<div className="source-brief-note"><Waves size={15}/><span>已加入动作声音参考与候选重音点。<button onClick={openSource}>打开源码面板</button></span></div>}
            <div className="prompt-chips"><button onClick={()=>update({brief:project.brief+' 关键转场处加入重音，提前半拍蓄势。'})}>＋ 强化转场</button><button onClick={()=>update({brief:project.brief+' 为对白留白，避免过密的中频与连续强鼓。'})}>＋ 为对白留白</button></div>
            <div className="parameter-grid"><div><label htmlFor="bpm">节奏速度 <span>BPM</span></label><div className="number-with-controls"><button aria-label="降低 BPM" onClick={()=>update({bpm:Math.max(50,project.bpm-2)})}>−</button><input id="bpm" type="number" min="50" max="180" value={project.bpm} onChange={e=>{const n=Number(e.target.value);if(n>=50&&n<=180)update({bpm:n});}}/><button aria-label="提高 BPM" onClick={()=>update({bpm:Math.min(180,project.bpm+2)})}>＋</button></div></div><div><label htmlFor="intensity">音乐强度 <span>{project.intensity}%</span></label><input id="intensity" type="range" min="0" max="100" value={project.intensity} onChange={e=>update({intensity:Number(e.target.value)})}/><div className="range-labels"><span>克制</span><span>饱满</span></div></div></div>
            <div className="engine-section"><label htmlFor="music-engine">生成方式</label><div className="engine-select"><WandSparkles size={16}/><select id="music-engine" value={engine} onChange={e=>setEngine(e.target.value as typeof engine)}><option value="draft">快速配乐草稿 · 本地合成</option><option value="video">AI 视频配乐 · ElevenLabs</option><option value="plan">AI 段落配乐 · ElevenLabs</option></select><ChevronDown size={14}/></div><p className="engine-description">{engine==='draft'?'根据段落、节奏与重音合成可试听草稿。无需账号，适合先试音乐结构。':engine==='video'?'将视频发给 ElevenLabs，由模型理解画面并配乐。此模式以原画面和音乐叙事为主。':'按编辑后的段落与音乐叙事生成整首配乐。只发送方案，无需上传原视频。'}</p>{engine==='video'&&<div className="ai-options"><label><input type="checkbox" checked={addSfx} onChange={e=>setAddSfx(e.target.checked)}/>加入画面音效</label><label><input type="checkbox" checked={referenceAudio} onChange={e=>chooseReference(e.target.checked?'original':'none')}/>参考原片音乐特征</label>{sourceReady&&<label><input type="checkbox" checked={useSourceReference} onChange={e=>chooseReference(e.target.checked?'source':'none')}/>用声音源码引导节奏与动态</label>}</div>}</div>
            {engine==='video'&&sourceReady&&useSourceReference&&<p className="source-generation-note">会先按片长合成带源码音轨的参考视频，再交给模型作曲。保持页面在前台；最终音乐仍需核对动作落点。</p>}
            <button className="button primary generate-button" onClick={()=>void generate()} disabled={!!busy||missingMedia}>{busy?<LoaderCircle className="spin" size={17}/>:<Sparkles size={17}/>}<span>{engine==='draft'?(variant?'再生成一个草稿':'生成配乐草稿'):'生成 AI 配乐'}</span><ArrowRight size={16}/></button>
            <div className="generation-footnote">{engine==='draft'?<><span className="status-dot connected"/>浏览器本地完成 · 可导出 WAV</>:<><KeyRound size={11}/>{canAI?'使用已配置的模型账号额度':'需要 ElevenLabs API Key 与额度'}</>}</div>
            </div>}
          </div>
        </aside>
      </div>
      {advanced&&<section hidden={workspacePage!=='score'} className="panel cue-section" id="cue-section">
        <div className="panel-heading"><div className="section-tabs"><button className={analysisTab==='cues'?'active':''} onClick={()=>setAnalysisTab('cues')}>配乐段落<span>{project.cues.length}</span></button><button className={analysisTab==='summary'?'active':''} onClick={()=>setAnalysisTab('summary')}>画面分析</button></div><div className="analysis-actions"><span className="analysis-kind">{project.analysisKind==='demo'?'演示预设':project.analysisKind==='codex'?'Codex 关键帧分析':project.analysisKind==='ai'?'Gemini 画面分析':project.analysisKind==='rhythm'?'本地节奏分析':'手动方案'}</span><button className="button small ghost" onClick={()=>void analyze(false)} disabled={!!busy}><Activity size={13}/>分析节奏</button><button className="button small secondary" onClick={()=>void analyze(true)} disabled={!!busy}><Sparkles size={13}/>AI 理解画面</button></div></div>
        {analysisTab==='summary'?<div className="analysis-summary"><div className="summary-icon"><Activity size={24}/></div><div><h3>{project.analysisKind==='ai'||project.analysisKind==='codex'?'画面内容与情绪建议':project.analysisKind==='rhythm'?'画面运动与节奏':'关于当前配乐方案'}</h3><p>{project.summary}</p><div className="analysis-note"><Info size={13}/>{project.analysisKind==='ai'||project.analysisKind==='codex'?'语义分析来自带时间标签的抽帧，不含对白听辨；快速动作和音乐落点需要人工核对。':'本地帧差只能衡量运动和画面变化，不能判断剧情或人物情绪。可用 Codex 或 Gemini 做语义分析。'}</div></div></div>:<>
          <div className="cue-cards">{project.cues.map((c,i)=><button key={c.id} className={'cue-card '+(i===selectedCue?'selected':'')} onClick={()=>{setSelectedCue(i);seek(c.start);}} style={{'--cue-color':COLORS[i%COLORS.length]} as React.CSSProperties}><div className="cue-card-top"><span>{c.id}</span><small>{time(c.start)} — {time(c.end)}</small><span className="cue-energy">{c.energy}<Activity size={11}/></span></div><h3>{c.label}</h3><div className="cue-card-bottom"><span><i/>{c.emotion}</span><ChevronRight size={13}/></div><div className="cue-energy-bar"><i style={{width:`${c.energy}%`}}/></div></button>)}</div>
          {currentCue&&<div className="cue-editor"><div className="cue-editor-heading"><span className="cue-id" style={{color:COLORS[selectedCue%COLORS.length]}}>{currentCue.id}</span><span>编辑这一段的音乐</span><div><button onClick={splitCue}><Plus size={12}/>拆分</button><button disabled={selectedCue===project.cues.length-1} onClick={mergeCue}>合并后段</button></div></div><div className="cue-fields"><label>段落名称<input value={currentCue.label} onChange={e=>editCue({label:e.target.value})}/></label><label>情绪方向<input value={currentCue.emotion} readOnly={narrativeMode} onChange={e=>editCue({emotion:e.target.value})}/></label><label>段落强度 <b>{currentCue.energy}%</b><input type="range" min="0" max="100" value={currentCue.energy} onChange={e=>editCue({energy:Number(e.target.value)})}/></label><label>结束时间 <small>秒</small><input key={currentCue.id+currentCue.end} type="number" defaultValue={Number(currentCue.end.toFixed(2))} min={currentCue.start+.5} max={project.cues[selectedCue+1]?.end||project.duration} step=".1" disabled={selectedCue===project.cues.length-1} onBlur={e=>editBoundary(Number(e.target.value))}/></label></div><label className="cue-instruction">编配与动作提示<textarea value={currentCue.description} readOnly={narrativeMode} onChange={e=>editCue({description:e.target.value})} rows={2}/></label>{narrativeMode&&<p className="music-reference-route">情绪方向与编配随已识别的情绪生成，可通过“重新分析情绪”更新；段落强度仍可调整。</p>}</div>}
        </>}
        <div className="hitpoint-row"><div><Target size={14}/><strong>重音点</strong><small>用于音乐落点参考</small></div><div className="hit-chips">{project.hitPoints.map((t,i)=><span key={i}><button onClick={()=>seek(t)}>{precise(t)}</button><button aria-label={`删除 ${precise(t)} 重音点`} title="删除此重音点" onClick={()=>update({hitPoints:project.hitPoints.filter((_,j)=>j!==i)})}><X size={11}/></button></span>)}<button className="add-hit" onClick={addHit}><Plus size={12}/>当前帧</button></div></div>
      </section>}
      <footer className="workspace-footer"><span><ShieldCheck size={12}/>本地草稿与工程留在此浏览器。使用 AI 时，所需画面或方案会发送至对应模型。</span>{advanced&&<button onClick={copyPrompt}><Copy size={13}/>复制完整配乐方案</button>}<span className="shortcut-hint"><kbd>Space</kbd>播放 / 暂停</span></footer>
      </>:workspacePage==='library'?null:workspacePage!=='score'?<section className="panel workspace-page-empty"><FolderOpen size={30}/><h2>先打开一个视频项目</h2><p>上传视频或从项目库打开工程，再使用{pageInfo.label}。</p><button className="button primary" onClick={()=>openWorkspace('score')}>去上传视频<ArrowRight size={15}/></button><button className="button secondary" onClick={()=>{setSavedProjects(listProjects());setModal('projects');}}>打开项目库</button></section>:<section className={'panel welcome-upload '+(dragging?'dragging':'')} aria-label="上传视频开始配乐">
        <button className="upload-empty" disabled={!!busy} onClick={()=>uploadRef.current?.click()}>
          {busy?<LoaderCircle className="spin" size={36}/>:<Upload size={36}/>}<strong>{busy||'上传视频，开始配乐'}</strong>
          <span>点击选择或将视频拖到这里</span><small>MP4 / MOV / WebM · 完整视频 · 最大 512 MB</small>
        </button>
        <p className="music-reference-route">上传后自动分析画面、生成声音源码，并匹配音乐风格与配器。</p>
        {savedProjects.length>0&&<button className="button secondary" onClick={()=>{setSavedProjects(listProjects());setModal('projects');}}><FolderOpen size={16}/>继续已有项目</button>}
      </section>}
      </div>
    </main>
    {toast&&<div className={'toast '+(toast.error?'error':'')} role="status">{toast.error?<Info size={18}/>:<Check size={18}/>}<span>{toast.text}</span><button onClick={()=>setToast(null)} aria-label="关闭提示"><X size={14}/></button></div>}
    {modal==='source'&&<div className="modal-backdrop source-backdrop"><SoundSourcePanel videoUrl={videoUrl} videoName={project.videoName} getFile={actualVideoFile} initialResult={sourceReady&&sourceReference?.analysis?{analysis:sourceReference.analysis,mode:sourceReference.mode,buffer:sourceReference.buffer,blob:sourceReference.blob}:undefined} onUse={useSoundSource} onClose={()=>setModal(null)}/></div>}
    {modal&&modal!=='source'&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy)setModal(null);}}><section className={'modal '+(modal==='projects'?'wide':'')} role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><div><div className="eyebrow">MUPU STUDIO</div><h2 id="modal-title">{modal==='settings'?'连接创作模型':modal==='export'?'把声音带入你的作品':modal==='projects'?'我的项目':'从画面到配乐'}</h2></div><button aria-label="关闭窗口" onClick={()=>setModal(null)}><X size={21}/></button></div>
      {modal==='settings'&&<><p className="modal-intro">Suno 网页配乐使用现有会员登录，不需要 Suno API。画面理解优先调用已登录的本机 Codex；下列密钥只供原有的可选生成方式和 Codex 不可用时的 Gemini 画面分析。</p><div className="model-connection"><div><span className="provider-icon">e</span><strong>ElevenLabs Music<small>AI 视频配乐 / AI 段落配乐</small></strong><span className="tiny-badge">{config.elevenConfigured?'服务端已配置':elevenKey?'当前页已填入':'待连接'}</span></div><label htmlFor="eleven-key">API Key</label><input id="eleven-key" type="password" autoComplete="off" value={draftEleven} onChange={e=>setDraftEleven(e.target.value)} placeholder={config.elevenConfigured?'留空即可使用服务端配置':'在此输入你的 ElevenLabs API Key'}/><a href="https://elevenlabs.io/app/settings/api-keys" target="_blank" rel="noreferrer">前往 ElevenLabs 管理密钥 <ArrowRight size={12}/></a></div><div className="model-connection"><div><span className="provider-icon gemini"><Sparkles size={18}/></span><strong>Google Gemini<small>画面动作 / 叙事情绪 / 配乐段落</small></strong><span className="tiny-badge">{config.geminiConfigured?'服务端已配置':geminiKey?'当前页已填入':'可选'}</span></div><label htmlFor="gemini-key">API Key</label><input id="gemini-key" type="password" autoComplete="off" value={draftGemini} onChange={e=>setDraftGemini(e.target.value)} placeholder={config.geminiConfigured?'留空即可使用服务端配置':'在此输入你的 Gemini API Key'}/><a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">前往 Google AI Studio 管理密钥 <ArrowRight size={12}/></a></div><div className="inline-note"><ShieldCheck size={17}/><p>这里输入的密钥只在当前页面会话中使用，不随工程保存。模型请求会消耗对应账号的额度。无需将密钥发到聊天里。</p></div><button className="button primary modal-primary" onClick={()=>{setElevenKey(draftEleven.trim());setGeminiKey(draftGemini.trim());setModal(null);notify('连接信息已应用。实际生成时会验证模型权限与额度。');}}>应用连接设置<Check size={16}/></button><button className="text-button centered" onClick={()=>{setElevenKey('');setGeminiKey('');setDraftEleven('');setDraftGemini('');notify('已清除当前页面输入的密钥。');}}>清除本页密钥</button></>}
      {modal==='export'&&<><p className="modal-intro">把音乐带回剪辑软件，或直接导出带配乐的画面。</p>{!variant&&<div className="export-warning"><Music2 size={18}/>先生成配乐或导入一条音轨，即可导出音频与合成视频。</div>}<div className="export-options"><button onClick={()=>void doExport('wav')} disabled={!variant||!!busy}><span className="export-icon"><AudioLines size={22}/></span><span><strong>WAV 配乐</strong><small>保持原采样率 / 16-bit，应用配乐音量与淡入淡出</small></span><ArrowDownToLine size={18}/></button><button onClick={()=>void doExport('original')} disabled={!variant||!!busy}><span className="export-icon"><Music2 size={22}/></span><span><strong>原始音轨</strong><small>保留生成或导入文件的原格式，不应用混音参数</small></span><ArrowDownToLine size={18}/></button><button onClick={()=>void doExport('video')} disabled={!variant||!!busy||missingMedia}><span className="export-icon"><Film size={22}/></span><span><strong>带配乐的视频</strong><small>浏览器实时合成，最高 720p；格式随浏览器为 WebM 或 MP4</small></span><ArrowDownToLine size={18}/></button><button onClick={exportJSON}><span className="export-icon"><Layers3 size={22}/></span><span><strong>工程 JSON</strong><small>完整段落、参数与重音标记，不包含视频和音频文件</small></span><ArrowDownToLine size={18}/></button><button onClick={copyPrompt}><span className="export-icon"><Copy size={22}/></span><span><strong>复制配乐方案</strong><small>可交给作曲师，或用于其他音乐生成工具</small></span><ChevronRight size={18}/></button></div>{exportError&&<div className="export-warning" role="alert"><Info size={18}/><span>{exportError}</span></div>}{busy&&<div className="export-progress"><LoaderCircle className="spin" size={16}/>{busy} {progress!==null?`${Math.round(progress)}%`:''}<button onClick={cancelJob}>取消</button></div>}<div className="inline-note"><Info size={16}/><p>合成视频按实际时长录制，请保持工作台在前台。需要原画质或工程交付时，导出 WAV 后在剪辑软件中合成。</p></div></>}
      {modal==='projects'&&<ProjectLibrary projects={savedProjects} currentId={project.id} busy={!!busy} blockedReason={projectTaskReason} onOpen={p=>void loadProject(p)} onDelete={removeSavedProject} onRename={renameSavedProject} onDemo={chooseDemo} onImport={()=>jsonRef.current?.click()}/>}
      {modal==='help'&&<div className="guide-steps"><div><span>01</span><article><h3>上传视频</h3><p>选择 512 MB 以内的完整视频，无统一片长上限。幕谱自动分析美术风格、运动节奏和情绪，生成声音源码与配乐方案。</p></article></div><div><span>02</span><article><h3>把控音乐风格</h3><p>可直接采用推荐，也可以换风格、上传参考音频或粘贴公开参考链接。参考用于音乐质感，节奏与起伏继续跟随你的画面。</p></article></div><div><span>03</span><article><h3>生成 BGM</h3><p>点击一次生成。幕谱自动作曲、检查片长与重音，必要时最多尝试 3 版。技术检查通过的候选加入试听区，音乐效果请同步试听，点击“下载 BGM（WAV）”即可保存。未通过技术检查的候选也可在生成结果中试听、下载。YuE2 成曲还可在试听区拖选一段、填写意见后局部修改，并随时切回原版。</p></article></div></div>}

    </section></div>}
  </div>;
}

