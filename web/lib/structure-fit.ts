import { MAX_VIDEO_SECONDS } from './media-limits.ts';
import { autoEditLibraryMusic, type LibraryPicture } from './library-edit.ts';
import { validateLibraryEditPlan, type LibraryEditPlan } from './library-edit-plan.ts';
import { correctLibraryEditDuration, retimeMusicPhrases, MUSIC_DURATION_TOLERANCE_SECONDS } from './music-fit.ts';
import { motionMusicEnergyAt } from './motion-music-guide.ts';
import { checkMusicTail } from './music-tail.ts';
export {
  SUNO_INFILL_MIN_SECONDS,
  SUNO_INFILL_MAX_SECONDS,
  SUNO_INSTRUMENTAL_BREAK_PRESETS,
  chooseSunoInstrumentalBreakPreset,
  normalizeSunoInfillWindow,
  buildSunoInfillPlan,
  analyzeClimaxAlignment,
  compareMusicCandidates,
  reconformPreClimaxShift,
  fitSunoRegionInfill,
  conformSectionsToPicture,
  type SunoInstrumentalBreakPreset,
  type ClimaxTargetKind,
  type SunoInfillPlanInput,
  type SunoInfillPlan,
  type PreClimaxShiftPlan,
  type ClimaxAlignmentRecommendation,
  type ClimaxAlignmentReport,
  type FitSunoRegionInfillOptions,
  type FitSunoRegionInfillResult,
  type SectionConformPlacement,
  type SectionConformSeam,
  type SectionConformRepairRange,
  type SectionConformResult,
} from './climax-infill.ts';

export type StructureEditReport = {
  version: 1; route: 'structure-original'; pictureSha256: string; originalAudioSha256: string;
  sourceDurationSeconds: number; outputDurationSeconds: number; videoDurationSeconds: number;
  method: 'whole-song' | 'phrase-edit' | 'phrase-retime' | 'phrase-edit-and-retime';
  sourceEnergyScore: number; outputEnergyScore: number;
  retainedOpening: true; retainedEnding: true; originalUnchanged: true;
  /** Acoustic checks cannot certify harmony, musical cadence, genre or emotion. */
  sourceTailDecayed: boolean; outputTailDecayed: boolean; listeningVerified: false;
  editPlan?: LibraryEditPlan;
  retiming?: { sourceDurationSeconds: number; outputDurationSeconds: number;
    anchors: { sourceSeconds: number; outputSeconds: number }[] };
  warnings: string[];
};

const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const finite = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
export function validateStructureEdit(value: unknown): StructureEditReport | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const p = value as StructureEditReport;
  if (p.version !== 1 || p.route !== 'structure-original' || !hash(p.pictureSha256) || !hash(p.originalAudioSha256)
    || !finite(p.sourceDurationSeconds, 1, MAX_VIDEO_SECONDS) || !finite(p.outputDurationSeconds, 1, MAX_VIDEO_SECONDS + 2) || !finite(p.videoDurationSeconds, 1, MAX_VIDEO_SECONDS)
    || Math.abs(p.outputDurationSeconds - p.videoDurationSeconds) >= MUSIC_DURATION_TOLERANCE_SECONDS
    || !['whole-song','phrase-edit','phrase-retime','phrase-edit-and-retime'].includes(p.method)
    || !finite(p.sourceEnergyScore, 0, 1) || !finite(p.outputEnergyScore, 0, 1)
    || p.retainedOpening !== true || p.retainedEnding !== true || p.originalUnchanged !== true || p.listeningVerified !== false
    || typeof p.sourceTailDecayed !== 'boolean' || typeof p.outputTailDecayed !== 'boolean'
    || !Array.isArray(p.warnings) || p.warnings.length > 16 || p.warnings.some(s => typeof s !== 'string' || s.length > 300)) return undefined;
  const editPlan = p.editPlan === undefined ? undefined : validateLibraryEditPlan(p.editPlan);
  if (p.editPlan !== undefined && (!editPlan || !editPlan.preservedOpening || !editPlan.sourceEndingIncluded
    || Math.abs(editPlan.sourceDurationSeconds - p.sourceDurationSeconds) > .001
    || editPlan.videoDurationSeconds !== undefined && Math.abs(editPlan.videoDurationSeconds - p.videoDurationSeconds) > .001)) return undefined;
  if (p.retiming !== undefined) {
    const r = p.retiming;
    if (!r || !finite(r.sourceDurationSeconds, 3, MAX_VIDEO_SECONDS + 2) || !finite(r.outputDurationSeconds, 3, MAX_VIDEO_SECONDS)
      || Math.abs(r.outputDurationSeconds - p.outputDurationSeconds) > .001 || !Array.isArray(r.anchors) || r.anchors.length > 3
      || Math.abs(r.sourceDurationSeconds - (editPlan?.outputDurationSeconds ?? p.sourceDurationSeconds)) > .001) return undefined;
    const pts = [{sourceSeconds:0,outputSeconds:0}, ...r.anchors, {sourceSeconds:r.sourceDurationSeconds,outputSeconds:r.outputDurationSeconds}];
    for (let i=1;i<pts.length;i++) {
      const a=pts[i-1],b=pts[i],ds=b.sourceSeconds-a.sourceSeconds,dt=b.outputSeconds-a.outputSeconds;
      if (![a.sourceSeconds,a.outputSeconds,b.sourceSeconds,b.outputSeconds].every(Number.isFinite)
        || ds < 2.999 || dt < 2.999 || ds/dt < .87999 || ds/dt > 1.12001 || Math.abs(ds-dt) > 1.5001) return undefined;
    }
  }
  if ((p.method.includes('phrase-edit')) !== Boolean(editPlan) || (p.method.includes('retime')) !== Boolean(p.retiming)) return undefined;
  return {...p, ...(editPlan?{editPlan}:{}), ...(p.retiming?{retiming:{...p.retiming,anchors:p.retiming.anchors.map(a=>({...a}))}}:{}),warnings:[...p.warnings]};
}

// Loudness is compared on a perceptual (dB) scale. Linear RMS made quiet intros
// and full tutti sections look far more alike than listeners hear them.
const ENERGY_HOP_SECONDS = .1, ENERGY_FLOOR_DB = -36, CONTOUR_SECONDS = .8, ACCENT_WINDOW_SECONDS = .15;
function energy(source: AudioBuffer) {
  const hop = Math.max(1,Math.round(source.sampleRate * ENERGY_HOP_SECONDS)), raw:number[]=[];
  let peak=0;
  for(let first=0;first<source.length;first+=hop){
    let sum=0,count=0;
    for(let c=0;c<source.numberOfChannels;c++){
      const channel=source.getChannelData(c);
      for(let n=first;n<Math.min(first+hop,source.length);n+=4){
        if(!Number.isFinite(channel[n]))throw new Error('音轨含无效采样，已保留原文件。');
        sum+=channel[n]**2;count++;
      }
    }
    const v=Math.sqrt(sum/Math.max(1,count));raw.push(v);peak=Math.max(peak,v);
  }
  const level=raw.map(v=>Math.max(0,Math.min(1,1-20*Math.log10(Math.max(v,1e-9)/Math.max(peak,1e-9))/ENERGY_FLOOR_DB)));
  // Section-level contour: a centred moving average removes beat ripple so
  // the comparison follows phrase dynamics instead of individual drum hits.
  const radius=Math.max(1,Math.round(CONTOUR_SECONDS/2/ENERGY_HOP_SECONDS)),prefix=[0];
  for(const v of level)prefix.push(prefix[prefix.length-1]+v);
  const contour=level.map((_,i)=>{const a=Math.max(0,i-radius),b=Math.min(level.length,i+radius+1);return (prefix[b]-prefix[a])/(b-a);});
  // Accent strength: positive loudness change against the preceding 0.3 s.
  const flux=level.map((v,i)=>i<1?0:Math.max(0,v-Math.max(...level.slice(Math.max(0,i-3),i))));
  const sorted=[...flux].filter(v=>v>0).sort((a,b)=>a-b),typicalAccent=Math.max(.02,sorted[Math.floor(sorted.length*.9)]??0);
  const index=(t:number)=>Math.max(0,Math.min(level.length-1,Math.floor(t/ENERGY_HOP_SECONDS)));
  return {peak, at:(t:number)=>contour[index(t)],
    accent:(t:number)=>{let best=0;for(let i=index(t-ACCENT_WINDOW_SECONDS);i<=index(t+ACCENT_WINDOW_SECONDS);i++)best=Math.max(best,flux[i]);return Math.min(1,best/typicalAccent);}};
}
function targetEnergy(picture:LibraryPicture,t:number) {
  const cue=picture.cues.find(c=>t>=c.start&&t<c.end)||picture.cues.at(-1);
  const value=(cue?.energy??50)/100;
  return picture.motionGuide ? value*.65+motionMusicEnergyAt(picture.motionGuide,t)*.35:value;
}
function mapping(sourceDuration:number,outputDuration:number,anchors:{sourceSeconds:number;outputSeconds:number}[],time:number) {
  const pts=[{sourceSeconds:0,outputSeconds:0},...anchors,{sourceSeconds:sourceDuration,outputSeconds:outputDuration}];
  const i=pts.findIndex((a,index)=>index>0&&time<=a.outputSeconds),b=pts[i<0?pts.length-1:i],a=pts[Math.max(0,(i<0?pts.length-1:i)-1)];
  return a.sourceSeconds+(time-a.outputSeconds)/(b.outputSeconds-a.outputSeconds)*(b.sourceSeconds-a.sourceSeconds);
}
function pictureHits(picture:LibraryPicture) {
  return [...new Set((picture.hitPoints||[]).filter(t=>Number.isFinite(t)&&t>.5&&t<picture.duration-.5))].sort((a,b)=>a-b).slice(0,80);
}
/** Picture fit in 0..1: level agreement, contour shape (correlation) and, when
 * the picture has accents, whether the music actually accents near them. */
function agreement(features:ReturnType<typeof energy>,sourceDuration:number,picture:LibraryPicture,anchors:{sourceSeconds:number;outputSeconds:number}[]=[]) {
  const music:number[]=[],target:number[]=[];
  for(let t=.125;t<picture.duration;t+=.25){music.push(features.at(mapping(sourceDuration,picture.duration,anchors,t)));target.push(targetEnergy(picture,t));}
  const n=Math.max(1,music.length),mean=(v:number[])=>v.reduce((s,x)=>s+x,0)/n,mm=mean(music),mt=mean(target);
  let squared=0,cov=0,vm=0,vt=0;
  for(let i=0;i<music.length;i++){squared+=(music[i]-target[i])**2;cov+=(music[i]-mm)*(target[i]-mt);vm+=(music[i]-mm)**2;vt+=(target[i]-mt)**2;}
  const level=1-Math.sqrt(squared/n);
  // A flat picture plan has no shape to follow; then only the level is meaningful.
  const contour=vt/n<1e-4||vm/n<1e-6?level:.45*level+.55*(1+cov/Math.sqrt(vm*vt))/2;
  const hits=pictureHits(picture);
  const accent=hits.length?hits.reduce((s,h)=>s+features.accent(mapping(sourceDuration,picture.duration,anchors,h)),0)/hits.length:undefined;
  return Math.max(0,Math.min(1,accent===undefined?contour:contour*.75+accent*.25));
}
function unchangedEdges(source:AudioBuffer,output:AudioBuffer) {
  const count=Math.min(Math.round(source.sampleRate*.3),source.length,output.length);
  if(source.numberOfChannels!==output.numberOfChannels||source.sampleRate!==output.sampleRate)return false;
  for(let c=0;c<source.numberOfChannels;c++)for(let n=0;n<count;n++){
    if(source.getChannelData(c)[n]!==output.getChannelData(c)[n]
      ||source.getChannelData(c)[source.length-count+n]!==output.getChannelData(c)[output.length-count+n])return false;
  }
  return true;
}

/** Pure-text generations have no hard time control. Prefer a complete song;
 * only make bounded, measured edits that retain both ends and the original.
 */
export async function fitStructureMusic(source:AudioBuffer,picture:LibraryPicture,options:{pictureSha256:string;originalAudioSha256:string;bpm?:number;allowRetime?:boolean;signal?:AbortSignal;onProgress?:(label:string)=>void})
  :Promise<{buffer:AudioBuffer|null;report:StructureEditReport|null;reason?:string}> {
  if(!hash(options.pictureSha256)||!hash(options.originalAudioSha256))throw new Error('缺少原曲与画面方案指纹。');
  const step=async(label:string)=>{
    if(options.signal?.aborted)throw new DOMException('已取消','AbortError');
    options.onProgress?.(label);await new Promise(resolve=>setTimeout(resolve,0));
    if(options.signal?.aborted)throw new DOMException('已取消','AbortError');
  };
  await step('正在核对完整原曲、起伏与收尾');
  const sourceFeatures=energy(source),sourceTail=checkMusicTail(source);
  if(sourceFeatures.peak<.0001)return {buffer:null,report:null,reason:'模型返回音轨几乎静音，原始文件已保留。'};
  let output=source,editPlan:LibraryEditPlan|undefined,retiming:StructureEditReport['retiming'];
  const warnings:string[]=[];
  if(Math.abs(source.duration-picture.duration)>=MUSIC_DURATION_TOLERANCE_SECONDS){
    try{
      const edited=await autoEditLibraryMusic(source,picture,{bpm:options.bpm,allowRetime:options.allowRetime===true,signal:options.signal,onProgress:options.onProgress});
      if(edited.report.plan?.preservedOpening&&edited.report.plan.sourceEndingIncluded&&unchangedEdges(source,edited.buffer)){
        output=edited.buffer;editPlan=edited.report.plan;
      }else return {buffer:null,report:null,reason:'未找到同时保留开场、旋律发展与原曲结尾的可靠接点，已保留模型原曲。'};
    }catch(error){
      if(options.signal?.aborted)throw error;
      return {buffer:null,report:null,reason:error instanceof Error?error.message:'没有找到可靠的完整乐句剪辑方案。'};
    }
  }
  await step('正在核对画面转折与音乐起伏位置');
  const features=output===source?sourceFeatures:energy(output),baseline=agreement(features,output.duration,picture);
  const anchors:{sourceSeconds:number;outputSeconds:number}[]=[];
  let score=baseline;
  // Select at most three landmarks: strong picture changes first, then picture
  // accents. They are dynamic landmarks, never a claim that a waveform peak
  // identifies a musical phrase or emotion.
  const changes=[...picture.cues.slice(1).map((cue,i)=>({time:cue.start,change:Math.abs(cue.energy-picture.cues[i].energy)}))
      .filter(c=>c.change>=18).sort((a,b)=>b.change-a.change),
    ...pictureHits(picture).map(time=>({time,change:0}))]
    .filter(c=>c.time>=4&&c.time<=picture.duration-4).slice(0,8);
  const valid=(candidate:typeof anchors)=>{
    const pts=[{sourceSeconds:0,outputSeconds:0},...candidate,{sourceSeconds:output.duration,outputSeconds:picture.duration}];
    return pts.slice(1).every((b,i)=>{const a=pts[i],ds=b.sourceSeconds-a.sourceSeconds,dt=b.outputSeconds-a.outputSeconds;return ds>=3.01&&dt>=3.01&&ds/dt>=.881&&ds/dt<=1.119&&Math.abs(ds-dt)<=1.49;});
  };
  if(options.allowRetime===true){
    for(const change of changes){
      if(anchors.length>=3)break;
      if(anchors.some(a=>Math.abs(a.outputSeconds-change.time)<3.01))continue;
      let chosen:typeof anchors|undefined,best=score;
      const position=mapping(output.duration,picture.duration,anchors,change.time);
      for(let shift=-1.4;shift<=1.401;shift+=.1){
        const candidate=[...anchors,{sourceSeconds:position+shift,outputSeconds:change.time}].sort((a,b)=>a.outputSeconds-b.outputSeconds);
        if(!valid(candidate))continue;
        const match=agreement(features,output.duration,picture,candidate);
        if(match>best+.001){best=match;chosen=candidate;}
      }
      if(chosen){anchors.splice(0,anchors.length,...chosen);score=best;}
    }
    // Gains are measured on the perceptual contour; ~0.006 equals moving a large
    // picture change by roughly one second, which is clearly audible.
    if(anchors.length&&score>=baseline+.006){
      await step('正在保音高微调乐句时长，保留全部音符与首尾');
      const adjusted=retimeMusicPhrases(output,picture.duration,anchors);
      if(unchangedEdges(output,adjusted)&&agreement(energy(adjusted),adjusted.duration,picture)>=baseline+.003){
        retiming={sourceDurationSeconds:output.duration,outputDurationSeconds:adjusted.duration,anchors};output=adjusted;
        warnings.push('根据实际动态能量微调了音乐转折位置，完整音符顺序与首尾采样保留；情绪与旋律仍请同步试听。');
      }
    }
  }
  // This correction also uses WSOLA. Keep *all* default whole-song samples
  // untouched; sub-two-second differences do not justify phase damage.
  if(options.allowRetime===true&&output===source&&Math.abs(output.duration-picture.duration)<=Math.min(.45,picture.duration*.015)){
    const adjusted=correctLibraryEditDuration(output,picture.duration);
    if(adjusted.length!==output.length){
      retiming={sourceDurationSeconds:output.duration,outputDurationSeconds:adjusted.duration,anchors:[]};output=adjusted;
    }
  }
  const outputTail=checkMusicTail(output);
  if(Math.abs(output.duration-picture.duration)>=MUSIC_DURATION_TOLERANCE_SECONDS||!unchangedEdges(source,output))return {buffer:null,report:null,reason:'完整乐句与当前片长无法兼顾，原始生成音轨已保留。'};
  if(!sourceTail.accepted||!outputTail.accepted)return {buffer:null,report:null,reason:'原曲或调整后的尾音尚未通过衰减检查，未通过硬切或淡出来伪造完整结尾；原曲已保留。'};
  if(Math.abs(output.duration-picture.duration)>.001)warnings.push(`与视频相差 ${Math.abs(output.duration-picture.duration).toFixed(2)} 秒，小于 2 秒，保留完整乐句。`);
  if(!retiming)warnings.push('本次保留原曲的起伏顺序；动态能量仅作参考，不代表已验证和声、曲风或画面情绪。');
  const report:StructureEditReport={version:1,route:'structure-original',pictureSha256:options.pictureSha256,originalAudioSha256:options.originalAudioSha256,
    sourceDurationSeconds:source.duration,outputDurationSeconds:output.duration,videoDurationSeconds:picture.duration,
    method:editPlan?retiming?'phrase-edit-and-retime':'phrase-edit':retiming?'phrase-retime':'whole-song',
    sourceEnergyScore:agreement(sourceFeatures,source.duration,picture),outputEnergyScore:agreement(energy(output),output.duration,picture),
    retainedOpening:true,retainedEnding:true,originalUnchanged:true,sourceTailDecayed:sourceTail.accepted,outputTailDecayed:outputTail.accepted,listeningVerified:false,
    ...(editPlan?{editPlan}:{}),...(retiming?{retiming}:{}),warnings:[...(editPlan?.warnings||[]),...warnings]};
  if(!validateStructureEdit(report))throw new Error('音乐调整记录无法核对，已保留模型原曲。');
  return {buffer:output,report};
}
