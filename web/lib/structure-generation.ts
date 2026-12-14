import type { ProjectData } from './projects.ts';
import { serializeMusicPlan, supportsStructureOriginal, type MusicProvider } from './company-music.ts';
import { scoreInputSnapshot, scoreSnapshotSha256 } from './score-input.ts';
import { buildMusicPrompts } from './music-prompts.ts';
import { sha256Text } from './yue-jobs.ts';
import type { YuePublicJob } from './yue-jobs.ts';

type SunoStructureIdentity={id?:string;requestId?:string;projectId?:string;mode?:string;planSha256?:string;scoreSha256?:string};
const isSha=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export function matchesSunoStructureReceipt(saved:SunoStructureIdentity,data:YuePublicJob,owner:string):boolean {
  return Boolean(saved.requestId&&saved.projectId===owner&&saved.mode==='text'&&data.provider==='suno'&&data.mode==='text'
    &&(!saved.id||saved.id===data.id)&&isSha(saved.scoreSha256)&&data.scoreSha256===saved.scoreSha256
    &&isSha(saved.planSha256)&&data.planSha256===saved.planSha256&&data.inputKind==='picture-structure'
    &&data.draftSha256===undefined&&data.abcSha256===undefined);
}
export function hasCompleteSunoStructureAudit(job:YuePublicJob):boolean {
  const audit=job.structureAudit;
  return Boolean(job.provider==='suno'&&job.mode==='text'&&job.inputKind==='picture-structure'&&job.id
    &&audit?.jobId===job.id&&audit.provider==='suno'&&audit.inputKind==='picture-structure'
    &&isSha(job.planSha256)&&audit.planSha256===job.planSha256&&isSha(job.scoreSha256)&&audit.scoreSha256===job.scoreSha256
    &&isSha(audit.promptSha256)&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(audit.generationAttemptId)
    &&audit.instrumentalEnabled===true&&audit.audioReferenceConsumed===false&&job.draftSha256===undefined&&job.abcSha256===undefined);
}

/** No audio or score renderer is imported on this route. The request carries
 * only the picture's structure, provider-specific style and a recoverable ID. */
export async function makeStructureGenerationRequest(project:ProjectData,provider:MusicProvider,requestId:string,seed:number,
  options:{feedback?:string;endingRetry?:boolean}={}) {
  if(!supportsStructureOriginal(provider)||project.generationRoute!=='structure-original')throw new Error('当前模型或工程未选择基于画面结构生成。');
  const musicPlan=serializeMusicPlan(project,{canonical:true,endingRetry:provider==='minimax-music3'&&options.endingRetry});
  const planSha256=await sha256Text(musicPlan),scoreSha256=await scoreSnapshotSha256(scoreInputSnapshot(project));
  const prompt=buildMusicPrompts(project,provider,{feedback:options.feedback}).stylePrompt;
  const form=new FormData();
  for(const [key,value] of Object.entries({provider,mode:'text',requestId,scoreSha256,musicPlan,planSha256,seed:String(seed),prompt,
    projectId:project.id,projectName:project.name,videoDuration:String(project.duration)}))form.append(key,value);
  return {form,scoreSha256,planSha256};
}
