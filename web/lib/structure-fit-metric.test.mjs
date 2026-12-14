import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fitStructureMusic,validateStructureEdit} from './structure-fit.ts';

class Pcm{
  constructor({length,numberOfChannels,sampleRate}){Object.assign(this,{length,numberOfChannels,sampleRate,duration:length/sampleRate});this.channels=Array.from({length:numberOfChannels},()=>new Float32Array(length));}
  getChannelData(c){return this.channels[c];}
}
globalThis.AudioBuffer=Pcm;
// Repeating pitched/percussive music with an authored original ending.
function phrasedMusic(seconds=48){
  const rate=8000,b=new Pcm({length:Math.round(seconds*rate),numberOfChannels:2,sampleRate:rate});
  for(let n=0;n<b.length;n++){
    const t=n/rate,beat=t%.5,note=[261.6256,329.6276,391.9954,329.6276,261.6256,391.9954,329.6276,261.6256][Math.floor((t%4)/.5)];
    const dynamic=t<8?.3:t<seconds*.6?.8:.45,tail=Math.min(1,Math.max(0,(seconds-t-.15)/2));
    const value=dynamic*tail*(.24*Math.sin(2*Math.PI*note*t)+.12*Math.sin(2*Math.PI*130.8128*t)+.25*Math.exp(-beat*35)*Math.sin(2*Math.PI*75*t));
    b.channels[0][n]=value;b.channels[1][n]=-value;
  }
  return b;
}
const opts={pictureSha256:'a'.repeat(64),originalAudioSha256:'b'.repeat(64),bpm:120};
const cues=[{start:0,end:8,energy:25,emotion:'克制'},{start:8,end:19,energy:85,emotion:'紧张'},{start:19,end:24,energy:30,emotion:'收束'}];
// Same section dynamics; only the placement of strong hits differs.
function music(accents,{seconds=24,flat=false}={}){
  const rate=8000,b=new Pcm({length:seconds*rate,numberOfChannels:1,sampleRate:rate});
  for(let n=0;n<b.length;n++){
    const t=n/rate,dynamic=flat?.5:t<8?.12:t<19?.7:.16,tail=Math.min(1,Math.max(0,(seconds-t-.15)/2));
    let hit=0;for(const a of accents){const d=t-a;if(d>=0&&d<.4)hit+=Math.exp(-d*14)*.9;}
    b.channels[0][n]=tail*(dynamic*.3*Math.sin(2*Math.PI*220*t)+hit*Math.sin(2*Math.PI*90*t));
  }
  return b;
}

test('perceptual contour prefers music whose dynamics follow the picture over flat music',async()=>{
  const picture={duration:24,cues};
  const shaped=await fitStructureMusic(music([]),picture,opts),flat=await fitStructureMusic(music([],{flat:true}),picture,opts);
  assert.ok(shaped.report&&flat.report);
  assert.ok(shaped.report.outputEnergyScore>flat.report.outputEnergyScore+.1,`${shaped.report.outputEnergyScore} vs ${flat.report.outputEnergyScore}`);
});

test('picture accents reward music that actually accents near the hit points',async()=>{
  const picture={duration:24,cues,hitPoints:[10,14,17]};
  const aligned=await fitStructureMusic(music([10,14,17]),picture,opts),offbeat=await fitStructureMusic(music([11.5,15.6,12.4]),{...picture},opts);
  assert.ok(aligned.report&&offbeat.report);
  assert.ok(aligned.report.sourceEnergyScore>offbeat.report.sourceEnergyScore+.05,`${aligned.report.sourceEnergyScore} vs ${offbeat.report.sourceEnergyScore}`);
});

test('a slightly late accent is pulled onto the picture hit by bounded retiming while both ends stay intact',async()=>{
  const picture={duration:24,cues:[{start:0,end:24,energy:60,emotion:'推进'}],hitPoints:[12]};
  const source=music([12.6],{flat:true}),result=await fitStructureMusic(source,picture,{...opts,allowRetime:true});
  assert.ok(result.report,result.reason);
  assert.equal(result.report.method,'phrase-retime');
  const anchor=result.report.retiming.anchors.find(a=>Math.abs(a.outputSeconds-12)<.001);
  assert.ok(anchor&&Math.abs(anchor.sourceSeconds-12.6)<=.2,JSON.stringify(result.report.retiming));
  assert.deepEqual(result.buffer.channels[0].subarray(0,2400),source.channels[0].subarray(0,2400));
  assert.deepEqual(result.buffer.channels[0].subarray(-2400),source.channels[0].subarray(-2400));
});

test('structure phrase fitting passes retiming permission through and preserves default phrase PCM',async()=>{
  const source=phrasedMusic(),before=source.channels.map(c=>c.slice());
  const duration=24.123,picture={duration,cues:[{start:0,end:duration*.3,energy:25,emotion:'蓄势'},
    {start:duration*.3,end:duration*.75,energy:85,emotion:'交战'},{start:duration*.75,end:duration,energy:35,emotion:'收束'}]};
  const plain=await fitStructureMusic(source,picture,opts);
  assert.ok(plain.buffer,plain.reason);
  assert.equal(plain.report.method,'phrase-edit');
  assert.equal(plain.report.editPlan.durationCorrectionSeconds,0);
  assert.equal(plain.buffer.duration,plain.report.editPlan.renderDurationSeconds);
  assert.equal(plain.report.editPlan.videoDurationSeconds,duration);
  assert.equal(plain.report.outputDurationSeconds,plain.buffer.duration);
  assert.notEqual(plain.buffer.length,Math.round(duration*8000));
  assert.ok(validateStructureEdit(plain.report));
  const first=plain.report.editPlan.segments[0],next=plain.report.editPlan.segments[1];
  const last=Math.round((first.sourceEndSeconds-next.overlapSeconds)*8000);
  assert.ok(last>8000);
  for(let c=0;c<source.numberOfChannels;c++){
    assert.deepEqual(plain.buffer.channels[c].subarray(4000,last),before[c].subarray(4000,last));
    assert.deepEqual(plain.buffer.channels[c].subarray(-4000),before[c].subarray(-4000));
  }
  const compatible=await fitStructureMusic(source,picture,{...opts,allowRetime:true});
  assert.ok(compatible.buffer,compatible.reason);
  assert.equal(compatible.buffer.length,Math.round(duration*8000));
  assert.ok(Math.abs(compatible.report.editPlan.durationCorrectionSeconds)>.01);
  assert.ok(validateStructureEdit(compatible.report));
  assert.equal(validateStructureEdit({...plain.report,editPlan:{...plain.report.editPlan,videoDurationSeconds:duration+.5}}),undefined);
  for(let c=0;c<source.numberOfChannels;c++)assert.deepEqual(source.channels[c],before[c]);
});

test('explicit whole-song duration correction is recorded as retiming',async()=>{
  const source=music([],{seconds:24.3,flat:true}),picture={duration:24,cues:[{start:0,end:24,energy:60,emotion:'推进'}]};
  const plain=await fitStructureMusic(source,picture,opts);
  assert.equal(plain.buffer,source);assert.equal(plain.report.retiming,undefined);
  const compatible=await fitStructureMusic(source,picture,{...opts,allowRetime:true});
  assert.ok(compatible.buffer,compatible.reason);
  assert.equal(compatible.buffer.duration,24);
  assert.equal(compatible.report.method,'phrase-retime');
  assert.deepEqual(compatible.report.retiming,{sourceDurationSeconds:24.3,outputDurationSeconds:24,anchors:[]});
  assert.ok(validateStructureEdit(compatible.report));
});

test('incompatible short music is rejected without a silence pad or invented repeat',async()=>{
  const source=music([],{seconds:12,flat:true}),before=source.channels[0].slice();
  const result=await fitStructureMusic(source,{duration:24,cues},opts);
  assert.equal(result.buffer,null);assert.equal(result.report,null);
  assert.match(result.reason,/短于视频|重复段|乐句/);
  assert.deepEqual(source.channels[0],before);
});
