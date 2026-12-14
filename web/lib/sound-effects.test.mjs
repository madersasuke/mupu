import {test} from 'node:test';import assert from 'node:assert/strict';
import {measureSoundAsset,placeSoundCue,renderSoundMix,combineSoundAndMusic,DEFAULT_SOUND_MIX} from './sound-effects.ts';
class Pcm{constructor({length,sampleRate,numberOfChannels}){Object.assign(this,{length,sampleRate,numberOfChannels,duration:length/sampleRate});this.channels=Array.from({length:numberOfChannels},()=>new Float32Array(length));}getChannelData(c){return this.channels[c];}}
globalThis.AudioBuffer=Pcm;
function sound(){const b=new Pcm({length:48000,sampleRate:48000,numberOfChannels:2});for(let n=9600;n<24000;n++)for(let c=0;c<2;c++)b.channels[c][n]=.4*Math.sin(2*Math.PI*440*n/48000)*(1-(n-9600)/14400);return b;}
const cue={id:'cue-1',eventId:'sword',layer:'action',start:1,end:3,anchorTime:2,evidenceTimes:[2],query:'sword',description:'刀剑接触',confidence:.8,distance:'near',placement:'attack',priority:3,timingUncertaintySeconds:.1,gainDb:0,pan:0,enabled:true};
test('measured acoustic onset aligns with the target while source samples remain unchanged',async()=>{
 const source=sound(),before=source.channels.map(c=>c.slice()),measure=measureSoundAsset(source),asset={id:'a'.repeat(24),name:'Sword.wav',folder:'动作',bytes:1,url:'/api/sound-effects/assets/'+ 'a'.repeat(24),listeningVerified:false};
 const placement=placeSoundCue(cue,asset,measure,5);assert.ok(Math.abs(placement.targetStart+measure.onsetSeconds-cue.anchorTime)<1/48000);
 const result=await renderSoundMix([placement],new Map([[asset.id,source]]),5,structuredClone(DEFAULT_SOUND_MIX));assert.equal(result.buffer.duration,5);assert.equal(result.report.usedCues,1);assert.ok(result.report.peak<=.94001);assert.equal(result.report.listeningVerified,false);
 assert.ok(result.buffer.channels[0].subarray(0,48000).every(v=>v===0));assert.ok(result.buffer.channels[0].subarray(96000,108000).some(v=>v!==0));for(let c=0;c<2;c++)assert.deepEqual(source.channels[c],before[c]);
 const muted=structuredClone(DEFAULT_SOUND_MIX);muted.muted=['action'];assert.equal((await renderSoundMix([placement],new Map([[asset.id,source]]),5,muted)).report.usedCues,0);
});
test('missing effects and cancellation are explicit; mix controls keep music, original and effects separate',async()=>{
 const missing=await renderSoundMix([{...cue,targetStart:1,sourceIn:0,length:1}],new Map(),3,structuredClone(DEFAULT_SOUND_MIX));assert.deepEqual(missing.report.missingCueIds,['cue-1']);
 const controller=new AbortController();controller.abort();await assert.rejects(renderSoundMix([{...cue,targetStart:1,sourceIn:0,length:1}],new Map(),3,structuredClone(DEFAULT_SOUND_MIX),{signal:controller.signal}),{name:'AbortError'});
 const effects=sound(),music=sound(),mix=structuredClone(DEFAULT_SOUND_MIX),combined=combineSoundAndMusic(effects,music,mix,.4,.4);assert.equal(combined.buffer.duration,1);assert.ok(combined.headroom<1);assert.equal(combined.originalVolume,mix.original*combined.headroom);
 const noEffects=combineSoundAndMusic(effects,undefined,{...mix,effects:0,original:0},.4,0);assert.ok(noEffects.buffer.channels[0].every(v=>v===0));
});
test('restored cues tolerate only cross-rate sample rounding and never extend the source PCM',async()=>{
 const source=sound(),asset={id:'a'.repeat(24),name:'source.wav',folder:'',bytes:1,url:'/api/sound-effects/assets/'+'a'.repeat(24),listeningVerified:false},measurements={...measureSoundAsset(source),sampleRate:44100,duration:source.duration+1/44100};
 const restored={...cue,asset,measurements,targetStart:1,sourceIn:0,length:measurements.duration},result=await renderSoundMix([restored],new Map([[asset.id,source]]),5,structuredClone(DEFAULT_SOUND_MIX));assert.equal(result.report.usedCues,1);assert.ok(result.buffer.channels[0].subarray(96000).every(n=>n===0));
 await assert.rejects(renderSoundMix([{...restored,length:source.duration+.01}],new Map([[asset.id,source]]),5,structuredClone(DEFAULT_SOUND_MIX)),/超出范围/);
});
