import type { ProjectData } from './projects';
import { getAsset, putAsset } from './projects.ts';
import { activeMusicProfile } from './music-profile.ts';
import { getMusicDirection, recommendDirection } from './music-styles.ts';
import { musicPlanMetadata } from './company-music.ts';
import { sha256Text } from './yue-jobs.ts';
type Mode='text'|'arrange-draft';
type Cached={input:string;stylePrompt:string;contextSha256:string;promptSha256:string};
const cache=new Map<string,Cached>();
export function sunoPromptContext(project:ProjectData,mode:Mode,options?:{retryReason?:'ending'|'rhythm'|'dynamics'|'duration'}){
  const selected=getMusicDirection(project.musicDirection),direction=selected?.baseStyle===project.style?selected:recommendDirection(project.style);
  const profile=activeMusicProfile(project),metadata=musicPlanMetadata(project);
  return {version:1,mode,duration:project.duration,bpm:metadata.bpm,meter:'4/4',tonality:metadata.keyscale,
    identity:profile?.stylePrompt||direction.englishTags.join(', '),brief:project.brief,userDirection:project.styleNote||'',
    instruments:profile?.instruments||[],moods:profile?.mood||[],avoid:profile?.avoid||[],
    cues:project.cues.map(cue=>({start:cue.start,end:cue.end,energy:cue.energy,emotion:cue.emotion,description:cue.description,
      ...(project.scoringMode==='narrative'&&cue.narrative?{narrative:cue.narrative}:{})})),
    intensity:project.intensity,hitPoints:[...project.hitPoints],
    ...(project.motionGuide?{sourceDynamics:{intervalSeconds:project.motionGuide.intervalSeconds,
      points:project.motionGuide.points.map(({time,energy})=>({time,energy}))}}:{}),
    ...(project.musicReference?{referenceTexture:{brightness:project.musicReference.brightness,rhythmicDensity:project.musicReference.rhythmicDensity,dynamicRangeDb:project.musicReference.dynamicRangeDb}}:{}),
    ...(options?.retryReason?{retryReason:options.retryReason}:{})};
}
function key(project:ProjectData){return project.id;}
export function readPreparedSunoPrompt(project:ProjectData,mode:Mode):string|undefined{
  const input=JSON.stringify(sunoPromptContext(project,mode));
  const saved=cache.get(key(project));
  return saved?.input===input&&typeof saved.stylePrompt==='string'&&saved.stylePrompt.trim()?saved.stylePrompt:undefined;
}
export async function prepareSunoStylePrompt(project:ProjectData,mode:Mode,signal?:AbortSignal):Promise<string>{
  const context=sunoPromptContext(project,mode),input=JSON.stringify(context),contextSha256=await sha256Text(input);
  let saved=cache.get(key(project));
  if(!saved){try{const blob=await getAsset(project.id,'suno-style-prompt');if(blob)saved=JSON.parse(await blob.text()) as Cached;}catch{}}
  if(saved?.input===input&&saved.contextSha256===contextSha256&&typeof saved.stylePrompt==='string'&&saved.stylePrompt.trim()&&saved.promptSha256===await sha256Text(saved.stylePrompt)){
    cache.set(key(project),saved);return saved.stylePrompt;
  }
  const response=await fetch('/api/music/suno-style',{method:'POST',headers:{'Content-Type':'application/json'},body:input,signal});
  const value=await response.json() as {message?:string;version?:number;contextSha256?:string;promptSha256?:string;stylePrompt?:string};
  if(!response.ok)throw Error(value.message||'完整风格提示词尚未写成，未提交音乐生成。');
  if(value.version!==1||value.contextSha256!==contextSha256||typeof value.stylePrompt!=='string'||!value.stylePrompt.trim()
    ||value.promptSha256!==await sha256Text(value.stylePrompt))throw Error('完整风格提示词与当前配乐思路无法核对，未提交音乐生成。');
  const record={input,stylePrompt:value.stylePrompt,contextSha256,promptSha256:value.promptSha256};cache.set(key(project),record);
  try{await putAsset(project.id,'suno-style-prompt',new Blob([JSON.stringify(record)],{type:'application/json'}));}catch{/* The verified current prompt remains available in memory. */}
  return value.stylePrompt;
}
