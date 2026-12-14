import {test} from 'node:test';
import assert from 'node:assert/strict';
import {VIDEO_LIMITS} from './video-analysis.ts';
import {validateProject} from './projects.ts';
import {wavMix} from './audio-pcm.ts';
import {extractMotionMusicGuide,validateMotionMusicGuide} from './motion-music-guide.ts';
import {fitStructureMusic} from './structure-fit.ts';
import {validateAudioRevision,validateRevisionHistory} from './audio-revisions.ts';
class BufferData {
  constructor({length,numberOfChannels,sampleRate}) {Object.assign(this,{length,numberOfChannels,sampleRate,duration:length/sampleRate});this.channels=Array.from({length:numberOfChannels},()=>new Float32Array(length));}
  getChannelData(channel){return this.channels[channel];}
}
globalThis.AudioBuffer=BufferData;
const project=duration=>({version:1,id:'long-video',name:'Five minute film',duration,style:'epic',width:1280,height:720,
  bpm:96,intensity:65,fadeIn:.6,fadeOut:2,musicVolume:75,originalVolume:25,
  cues:[{id:'a',start:0,end:duration,label:'Full picture',emotion:'solemn',energy:60,description:'Continuous score'}],hitPoints:[],generationRoute:'structure-original'});
const audio=duration=>{
  const result=new AudioBuffer({length:Math.round(duration*8000),numberOfChannels:2,sampleRate:8000});
  for(let i=0;i<result.length;i++) {const t=i/result.sampleRate,fade=Math.min(1,t/2,(duration-t)/3);result.channels[0][i]=.2*Math.max(0,fade)*Math.sin(2*Math.PI*220*t);result.channels[1][i]=result.channels[0][i];}
  return result;
};
test('213 second and five minute pictures are valid inputs and retain the complete timeline',()=>{
  assert.ok(VIDEO_LIMITS.maxDuration>=300);
  for(const duration of [213,300,1800])assert.equal(validateProject(project(duration)).duration,duration);
  assert.throws(()=>validateProject(project(Infinity)));
});
test('five minute motion guide, score fitting, history and export keep the real audio length',async()=>{
  const source=audio(300),guide=extractMotionMusicGuide(source,'a'.repeat(64));
  assert.equal(validateMotionMusicGuide(guide,300)?.videoDuration,300);
  const p={...project(300),motionGuide:guide};
  const result=await fitStructureMusic(source,p,{pictureSha256:'b'.repeat(64),originalAudioSha256:'c'.repeat(64),bpm:96});
  assert.ok(result.buffer,result.reason);assert.equal(result.buffer.duration,300);
  const meta={id:'11111111-1111-4111-8111-111111111111',title:'Original',kind:'Generated',created:'2026-11-09T00:00:00.000Z',fingerprint:'{}',audioSha256:'c'.repeat(64)};
  const fitted={...meta,id:'22222222-2222-4222-8222-222222222222',parentId:meta.id,structureEdit:result.report};
  assert.ok(validateAudioRevision(fitted));assert.ok(validateRevisionHistory([meta,fitted]));
  assert.equal(wavMix(result.buffer,.75,300,.6,2).length,source.length);
  assert.equal(source.duration,300);
});
