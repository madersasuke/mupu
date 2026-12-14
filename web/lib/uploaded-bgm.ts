import { MAX_VIDEO_SECONDS } from './media-limits.ts';
import type { ProjectData } from './projects';
import { hasNarrativeAnalysis } from './projects';
import { newId } from './id';
import { hashRevisionBlob, type VideoRevisionData, type VideoRevisionMeta } from './video-revision';
import { planAudioPictureMap } from './audio-picture-map';
import { reconformAudio } from './audio-reconform';
import { floatWav } from './audio-pcm';
import { audioBufferToWav } from './score-engine';
import { prepareAutomaticSource, attachAutomaticSource } from './auto-scoring';
import { extractMotionMusicGuide, validateMotionMusicGuide } from './motion-music-guide';
import { getMusicDirection, recommendDirection } from './music-styles';
import { analyzeReferencePcm } from './music-reference';

export const UPLOADED_BGM_LIMITS = { bytes: 60 * 1024 * 1024, seconds: Infinity } as const;
function stop(signal:AbortSignal) { if(signal.aborted)throw new DOMException('已取消','AbortError'); }

/** The uploaded recording is kept intact. Only a target-length rearranged guide goes to ACE. */
export async function prepareUploadedBgm(input:{
  original:ProjectData; video:File; music:File; buffer:AudioBuffer;
  source?:{blob:Blob;buffer:AudioBuffer;mode:'ambient'|'granular'|'mixed'};
},signal:AbortSignal,progress:(label:string,value:number|null)=>void) {
  const {original,video,music,buffer}=input;
  if(original.scoringMode==='narrative'&&!hasNarrativeAnalysis(original))throw new Error('请先完成当前视频的复杂叙事情绪解析，再适配已有 BGM。');
  if(!music.size||music.size>UPLOADED_BGM_LIMITS.bytes)throw new Error('请上传 60 MB 以内的纯音乐 BGM。');
  if(!Number.isFinite(buffer.duration)||buffer.duration<3||buffer.duration>UPLOADED_BGM_LIMITS.seconds||buffer.numberOfChannels>2)
    throw new Error('请提供至少 3 秒、时长有效的单声道或立体声音频。');
  if(!Number.isFinite(original.duration)||original.duration<1||original.duration>MAX_VIDEO_SECONDS||!original.cues.length)
    throw new Error('请先上传视频并完成画面分析。');
  progress('保留上传的原曲，核对当前画面',null);
  const [baseAudioSha256,newVideoSha256]=await Promise.all([hashRevisionBlob(music),hashRevisionBlob(video)]);
  stop(signal);
  if(original.videoSha256&&original.videoSha256!==newVideoSha256)throw new Error('视频与当前配乐方案不一致，请重新关联原视频。');
  let source=input.source;
  let preparedProject=original;
  if(!source||Math.abs(source.buffer.duration-original.duration)>.001){
    const automatic=await prepareAutomaticSource(video,{signal,onProgress:n=>progress('分析画面运动并生成声音源码',n)});
    source=automatic;preparedProject=attachAutomaticSource(original,automatic);
  }
  stop(signal);
  const sourceHash=await hashRevisionBlob(source.blob);
  const savedGuide=validateMotionMusicGuide(preparedProject.motionGuide,original.duration);
  const motionGuide=savedGuide?.sourceSha256===sourceHash?savedGuide:extractMotionMusicGuide(source.buffer,sourceHash);
  progress('分析原曲起伏，安排与画面对应的音乐段落',null);
  // This bounded spectral pass estimates pulse only; it never invents genre or instruments.
  let sourceTempo:VideoRevisionData['sourceTempo']={bpm:null,confidence:0,measuredSeconds:0};
  try {
    const rate=11025,count=Math.floor(Math.min(90,buffer.duration)*rate),mono=new Float32Array(count);
    const channels=Array.from({length:buffer.numberOfChannels},(_,c)=>buffer.getChannelData(c));
    for(let n=0;n<count;n++)for(const channel of channels)mono[n]+=channel[Math.min(buffer.length-1,Math.floor(n*buffer.sampleRate/rate))]/channels.length;
    const measured=analyzeReferencePcm({samples:mono,sampleRate:rate,durationSeconds:count/rate});
    sourceTempo={bpm:measured.tempoBpm,confidence:measured.tempoConfidence,measuredSeconds:measured.measuredSeconds};
  }catch{/* No reliable pulse estimate: retain a bounded planning tempo and rely on source audio context. */}
  const bpm=sourceTempo.bpm!==null&&sourceTempo.confidence>=.35?sourceTempo.bpm:original.bpm;
  const mapped=planAudioPictureMap({source:buffer,targetDuration:original.duration,motionGuide,cues:original.cues});
  stop(signal);
  const conform=reconformAudio({source:buffer,revisionMap:mapped.map,bpm});
  const direction=getMusicDirection(original.musicDirection)||recommendDirection(original.style);
  const project:ProjectData={...preparedProject,id:newId(),name:original.name+' · 自有 BGM 适配',
    videoSha256:newVideoSha256,updatedAt:new Date().toISOString(),sourceKind:'file',sourceMode:source.mode,motionGuide,bpm,
    musicStyleSource:'user',musicDirection:direction.id,style:direction.baseStyle,
    musicProfile:{baseStyle:direction.baseStyle,directionId:direction.id,
      stylePrompt:'Continue the supplied instrumental recording with the same melodic theme, harmonic language, instrumental ensemble and performance style.',
      instruments:[],mood:[],avoid:['Vocals','Singing','Choir','Spoken words']},
    brief:'沿用上传原曲的主题与配器，参考画面情绪和声音源码调整段落、补写缺口与衔接。保持完整开头和收尾。纯音乐。',
    styleNote:undefined,musicReference:undefined,audioKind:undefined,audioName:undefined,audioFingerprint:undefined,audioRevisionId:undefined,videoRevision:undefined};
  const draft=floatWav(conform.draft);
  progress('准备音乐衔接与补写参考',null);
  const context=new OfflineAudioContext(2,Math.ceil(project.duration*44100),44100);
  const node=context.createBufferSource();node.buffer=conform.draft;node.connect(context.destination);node.start();
  const upload=audioBufferToWav(await context.startRendering());stop(signal);
  const data:VideoRevisionData={version:1,projectId:project.id,baseAudioSha256,newVideoSha256,map:mapped.map,report:conform.report,
    audioPicturePlan:mapped.report,sourceTempo};
  const dataBlob=new Blob([JSON.stringify(data)],{type:'application/json'});
  const [draftSha256,uploadSha256,dataSha256]=await Promise.all([hashRevisionBlob(draft),hashRevisionBlob(upload),hashRevisionBlob(dataBlob)]);
  const meta:VideoRevisionMeta={version:1,sourceKind:'uploaded-bgm',parentProjectId:original.id,parentProjectName:original.name,
    baseRevisionId:newId(),baseTitle:music.name,baseAudioSha256,newVideoSha256,oldDuration:buffer.duration,newDuration:project.duration,
    draftSha256,uploadSha256,dataSha256,status:'ready',preservedSeconds:conform.report.preservedFrames/conform.report.sampleRate,
    repairSeconds:conform.repairRanges.reduce((sum,r)=>sum+r.endSeconds-r.startSeconds,0),repairCount:conform.repairRanges.length};
  project.videoRevision=meta;stop(signal);
  return {project,source,data,dataBlob,draft,upload,base:music,completeBuffer:conform.buffer};
}
