import definitions from '../../shared/sound-effects.json' with {type:'json'};
export type SoundLayer='environment'|'action'|'human'|'atmosphere'|'rhythm';
export const SOUND_LAYERS=definitions.layers as {id:SoundLayer;label:string;description:string}[];
export const SOUND_EVENTS=definitions.events;
export type SoundAsset={id:string;name:string;folder:string;bytes:number;url:string;listeningVerified:false};
export type SoundCue={id:string;eventId:string;layer:SoundLayer;start:number;end:number;anchorTime:number;evidenceTimes:number[];query:string;description:string;confidence:number;distance:'near'|'mid'|'far';placement:'sustain'|'attack'|'peak'|'end';priority:number;timingUncertaintySeconds:number;gainDb:number;pan:number;enabled:boolean};
export type SoundPlan={version:1;source:string;videoSha256:string;duration:number;frameTimes:number[];character:'balanced'|'restrained'|'cinematic';brief:string;visualStyle:string;cues:SoundCue[];omittedLayers:{layer:SoundLayer;reason:string}[];uncertainties:string[];method:string;listeningVerified:false;synchronizationVerified:false};
export type AssetMeasurements={duration:number;onsetSeconds:number;peakSeconds:number;audibleEnd:number;peak:number;rms:number;sampleRate:number;channels:number};
export type ArrangedSoundCue=SoundCue&{asset?:SoundAsset;sourceSha256?:string;measurements?:AssetMeasurements;sourceIn:number;targetStart:number;length:number;warning?:string};
export type SoundMix={layers:Record<SoundLayer,number>;muted:SoundLayer[];effects:number;original:number;bgm:number};
export const DEFAULT_SOUND_MIX:SoundMix={layers:{environment:50,action:80,human:65,atmosphere:35,rhythm:60},muted:[],effects:80,original:85,bgm:55};
export const finite=(n:unknown,min:number,max:number):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=min&&n<=max;
export function validateSoundPlan(value:unknown,videoSha256:string,duration:number):value is SoundPlan{
  const p=value as SoundPlan;if(!p||p.version!==1||p.videoSha256!==videoSha256||p.duration!==duration||!finite(duration,.001,Number.MAX_VALUE)||!Array.isArray(p.cues)||p.cues.length>128||!Array.isArray(p.frameTimes)||p.frameTimes.length<4||p.frameTimes.length>32||!p.frameTimes.every((t,i)=>finite(t,0,duration)&&(!i||t>p.frameTimes[i-1]))||!Array.isArray(p.omittedLayers)||!Array.isArray(p.uncertainties)||typeof p.brief!=='string'||typeof p.visualStyle!=='string'||p.listeningVerified!==false||p.synchronizationVerified!==false)return false;
  if(!['balanced','restrained','cinematic'].includes(p.character)||p.omittedLayers.length>5||p.omittedLayers.some(item=>!item||!SOUND_LAYERS.some(layer=>layer.id===item.layer)||typeof item.reason!=='string')||p.uncertainties.length>12||p.uncertainties.some(item=>typeof item!=='string')||new Set(p.cues.map(c=>c?.id)).size!==p.cues.length)return false;
  return p.cues.every(c=>c&&SOUND_EVENTS.some(e=>e.id===c.eventId&&e.layer===c.layer)&&typeof c.id==='string'&&typeof c.description==='string'&&c.description.length<=700&&typeof c.query==='string'&&c.query.length<=200&&finite(c.start,0,duration)&&finite(c.end,c.start+.00001,duration)&&finite(c.anchorTime,c.start,c.end)&&finite(c.confidence,0,1)&&finite(c.timingUncertaintySeconds,0,duration)&&Array.isArray(c.evidenceTimes)&&c.evidenceTimes.length>0&&c.evidenceTimes.every(t=>p.frameTimes.includes(t))&&finite(c.gainDb,-36,12)&&finite(c.pan,-1,1)&&typeof c.enabled==='boolean'&&['near','mid','far'].includes(c.distance)&&['sustain','attack','peak','end'].includes(c.placement));
}
/** Acoustic onset and RMS peak nominate a source anchor; they do not identify the audible event. */
export function measureSoundAsset(buffer:AudioBuffer):AssetMeasurements{
  if(!buffer||!finite(buffer.duration,.001,3600)||![1,2].includes(buffer.numberOfChannels)||!finite(buffer.sampleRate,8000,192000))throw Error('音效格式或长度无法读取。');
  const hop=Math.max(1,Math.round(buffer.sampleRate*.01)),envelope:number[]=[];let peak=0,total=0,maxRms=0,peakIndex=0;
  for(let first=0;first<buffer.length;first+=hop){let energy=0,count=0;for(let c=0;c<buffer.numberOfChannels;c++){const channel=buffer.getChannelData(c);for(let n=first;n<Math.min(buffer.length,first+hop);n++){const sample=channel[n];if(!Number.isFinite(sample))throw Error('音效含无效采样。');peak=Math.max(peak,Math.abs(sample));energy+=sample*sample;count++;}}const rms=Math.sqrt(energy/Math.max(1,count));total+=energy;envelope.push(rms);if(rms>maxRms){maxRms=rms;peakIndex=envelope.length-1;}}
  if(peak<.00001)throw Error('这条音效接近静音，未自动采用。');
  const threshold=maxRms*.1,first=envelope.findIndex(value=>value>=threshold);let last=envelope.length-1;while(last>first&&envelope[last]<threshold)last--;
  return {duration:buffer.duration,onsetSeconds:first*hop/buffer.sampleRate,peakSeconds:peakIndex*hop/buffer.sampleRate,audibleEnd:Math.min(buffer.duration,(last+1)*hop/buffer.sampleRate),peak,rms:Math.sqrt(total/(buffer.length*buffer.numberOfChannels)),sampleRate:buffer.sampleRate,channels:buffer.numberOfChannels};
}
export function placeSoundCue(cue:SoundCue,asset:SoundAsset,measurements:AssetMeasurements,videoDuration:number):ArrangedSoundCue{
  const anchor=cue.placement==='attack'?measurements.onsetSeconds:cue.placement==='end'?measurements.audibleEnd:measurements.peakSeconds;
  let targetStart=cue.placement==='sustain'?cue.start:cue.anchorTime-anchor,sourceIn=0;
  if(targetStart<0){sourceIn=-targetStart;targetStart=0;}
  const maximum=cue.placement==='sustain'?cue.end-targetStart:videoDuration-targetStart;
  const length=Math.max(0,Math.min(measurements.duration-sourceIn,maximum,videoDuration-targetStart));
  let warning=cue.placement==='sustain'&&length+.05<cue.end-cue.start?'素材短于场景，保留实际长度，未强行循环。':undefined;
  if(sourceIn>0||targetStart+measurements.duration-sourceIn>videoDuration+.001)warning='片头或片尾容纳不下完整音效，已保留实际可用范围并处理边缘。';
  return {...cue,asset,measurements,sourceIn,targetStart,length,warning};
}
export async function renderSoundMix(cues:ArrangedSoundCue[],buffers:Map<string,AudioBuffer>,duration:number,mix:SoundMix,options:{signal?:AbortSignal;onlyLayer?:SoundLayer}={}){
  if(!finite(duration,.001,Number.MAX_VALUE))throw Error('音效时间线时长无效。');
  let buffer:AudioBuffer;try{buffer=new AudioBuffer({length:Math.ceil(duration*48000),sampleRate:48000,numberOfChannels:2});}catch{throw Error('当前内存不足以渲染完整音效轨，请关闭其他大型媒体工程后重试。');}
  const output=[buffer.getChannelData(0),buffer.getChannelData(1)],missing:string[]=[];let used=0;
  for(const cue of cues){
    if(options.signal?.aborted)throw new DOMException('已取消','AbortError');
    if(!cue.enabled||mix.muted.includes(cue.layer)||options.onlyLayer&&cue.layer!==options.onlyLayer)continue;
    const source=cue.asset&&buffers.get(cue.asset.id);if(!source||!cue.measurements){missing.push(cue.id);continue;}
    // Browser decoding may use a different output rate after restart. Accept only
    // the original/decoded sample-grid rounding, and clamp rendering to real PCM.
    const sampleTolerance=1/source.sampleRate+1/cue.measurements.sampleRate;
    if(!finite(cue.targetStart,0,duration)||!finite(cue.sourceIn,0,source.duration)||!finite(cue.length,.00001,source.duration+sampleTolerance)||cue.sourceIn+cue.length>source.duration+sampleTolerance||cue.targetStart+cue.length>duration+.0001||!finite(cue.gainDb,-36,12)||!finite(cue.pan,-1,1))throw Error('音效片段的源入点或落位超出范围。');
    const layerGain=mix.layers[cue.layer];if(!finite(layerGain,0,150))throw Error('音效层音量无效。');
    const distance=cue.distance==='far'?.45:cue.distance==='mid'?.75:1;
    // Bound automatic gain changes; do not amplify quiet source noise without limit.
    const calibration=Math.min(2,Math.max(.2,.17/Math.max(.01,cue.measurements.rms)));
    const gain=layerGain/100*10**(cue.gainDb/20)*distance*calibration;
    const pan=[Math.cos((cue.pan+1)*Math.PI/4)*Math.SQRT2,Math.sin((cue.pan+1)*Math.PI/4)*Math.SQRT2];
    const start=Math.round(cue.targetStart*48000),count=Math.min(buffer.length-start,Math.round(Math.min(cue.length,source.duration-cue.sourceIn)*48000));if(count<=0)continue;
    const fadeIn=Math.min(count/4,48000*(cue.placement==='sustain'?.08:.004)),fadeOut=Math.min(count/4,48000*(cue.placement==='sustain'?.2:.008));
    for(let c=0;c<2;c++){const channel=source.getChannelData(Math.min(c,source.numberOfChannels-1));for(let n=0;n<count;n++){
      const position=(cue.sourceIn+n/48000)*source.sampleRate,index=Math.min(channel.length-1,Math.floor(position)),fraction=position-index;
      const sample=channel[index]*(1-fraction)+channel[Math.min(channel.length-1,index+1)]*fraction;
      output[c][start+n]+=sample*gain*pan[c]*Math.min(1,n/Math.max(1,fadeIn),(count-1-n)/Math.max(1,fadeOut));
    }}used++;if(used%4===0)await new Promise(resolve=>setTimeout(resolve,0));
  }
  let peak=0;for(const channel of output)for(const sample of channel)peak=Math.max(peak,Math.abs(sample));
  const gain=peak>.94?.94/peak:1;if(gain<1)for(const channel of output)for(let n=0;n<channel.length;n++)channel[n]*=gain;
  return {buffer,report:{durationSeconds:buffer.duration,usedCues:used,missingCueIds:missing,peak:peak*gain,headroomGain:gain,originalFilesUnchanged:true,listeningVerified:false,synchronizationVerified:false}};
}
export function combineSoundAndMusic(effects:AudioBuffer,music:AudioBuffer|undefined,mix:SoundMix,effectPeak:number,musicPeak:number){
  for(const value of [mix.effects,mix.bgm,mix.original])if(!finite(value,0,100))throw Error('混音音量无效。');
  const headroom=Math.min(1,.94/Math.max(.00001,effectPeak*mix.effects/100+(music?musicPeak*mix.bgm/100:0)+mix.original/100));
  const result=new AudioBuffer({length:effects.length,sampleRate:effects.sampleRate,numberOfChannels:2});
  for(let c=0;c<2;c++){const output=result.getChannelData(c),sound=effects.getChannelData(c),background=music?.getChannelData(Math.min(c,music.numberOfChannels-1));for(let n=0;n<output.length;n++){
    const position=music?n/effects.sampleRate*music.sampleRate:0,index=Math.floor(position),fraction=position-index;
    const sample=background&&index<background.length?(background[index]*(1-fraction)+(background[Math.min(index+1,background.length-1)]||0)*fraction):0;
    output[n]=(sound[n]*mix.effects/100+sample*mix.bgm/100)*headroom;
  }}return {buffer:result,headroom,originalVolume:mix.original*headroom};
}
export async function soundRequest<T>(path:string,body?:unknown,signal?:AbortSignal):Promise<T>{
  const response=await fetch('/api/sound-effects/'+path,{method:body===undefined?'GET':'POST',headers:body===undefined?undefined:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal});
  const result=await response.json();if(!response.ok)throw Error(result.message||'音效任务未完成。');return result;
}
