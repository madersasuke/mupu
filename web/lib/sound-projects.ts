import {getAsset,putAsset} from './projects.ts';
import {validateSoundPlan,finite,SOUND_LAYERS,type ArrangedSoundCue,type SoundPlan,type SoundMix} from './sound-effects.ts';
import type {VideoInfo} from './video-analysis.ts';
export type SoundVersion={id:string;createdAt:string;plan:SoundPlan;cues:ArrangedSoundCue[]};
export type SoundProject={version:1;id:string;name:string;videoSha256:string;originProjectId?:string;info:VideoInfo;versions:SoundVersion[];activeVersionId:string;mix:SoundMix};
const INDEX='mupu-sound-projects-v1';
const idValid=(id:unknown)=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
export function listSoundProjects():{id:string;name:string;duration:number;updated:string}[]{try{const values=JSON.parse(localStorage.getItem(INDEX)||'[]');return Array.isArray(values)?values.filter(item=>item&&idValid(item.id)&&typeof item.name==='string'&&finite(item.duration,.001,Number.MAX_VALUE)&&typeof item.updated==='string'):[];}catch{return [];}}
export async function saveSoundProject(project:SoundProject){
  await putAsset(project.id,'sfx-project',new Blob([JSON.stringify(project)],{type:'application/json'}));
  const values=listSoundProjects().filter(item=>item.id!==project.id);localStorage.setItem(INDEX,JSON.stringify([{id:project.id,name:project.name,duration:project.info.duration,updated:new Date().toISOString()},...values]));
}
export async function loadSoundProject(id:string):Promise<SoundProject>{
  if(!idValid(id))throw Error('音效工程编号无效。');
  const blob=await getAsset(id,'sfx-project');if(!blob)throw Error('音效工程媒体未找到。');const project=JSON.parse(await blob.text()) as SoundProject;
  if(project.version!==1||project.id!==id||!/^[a-f0-9]{64}$/.test(project.videoSha256)||!project.info||!Array.isArray(project.versions)||project.versions.some(v=>!validateSoundPlan(v.plan,project.videoSha256,project.info.duration)||!Array.isArray(v.cues)))throw Error('音效工程无法核对，请重新读取视频。');
  const mix=project.mix;if(!mix||!finite(project.info.duration,.001,Number.MAX_VALUE)||!Array.isArray(project.info.frames)||!Array.isArray(mix.muted)||mix.muted.some(id=>!SOUND_LAYERS.some(layer=>layer.id===id))||!SOUND_LAYERS.every(layer=>finite(mix.layers?.[layer.id],0,150))||![mix.effects,mix.original,mix.bgm].every(value=>finite(value,0,100))||project.versions.some(v=>!idValid(v.id)||v.cues.length>128)||project.versions.length>0&&!project.versions.some(v=>v.id===project.activeVersionId))throw Error('音效工程的混音或版本数据无效。');
  return project;
}
export async function removeSoundProject(id:string){
  if(!listSoundProjects().some(item=>item.id===id))return;
  const database=await new Promise<IDBDatabase>((resolve,reject)=>{const request=indexedDB.open('mupu-media-v1',1);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  try{await new Promise<void>((resolve,reject)=>{const tx=database.transaction('assets','readwrite'),store=tx.objectStore('assets'),request=store.openKeyCursor(IDBKeyRange.bound(id+':',id+':\uffff'));request.onsuccess=()=>{const cursor=request.result;if(cursor){store.delete(cursor.primaryKey);cursor.continue();}};tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(tx.error||new Error('音效工程缓存删除未完成，请重试。'));});localStorage.setItem(INDEX,JSON.stringify(listSoundProjects().filter(item=>item.id!==id)));}finally{database.close();}
}
