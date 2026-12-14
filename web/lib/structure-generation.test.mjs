import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {makeStructureGenerationRequest,matchesSunoStructureReceipt,hasCompleteSunoStructureAudit} from './structure-generation.ts';
import {canonicalMusicPlan} from './company-music.ts';
import {matchesYueReceipt,hasCompleteReferenceAudit,readYueJob} from './yue-jobs.ts';
import {fitStructureMusic,validateStructureEdit} from './structure-fit.ts';
import {retimeMusicPhrases} from './music-fit.ts';
import {validateAudioRevision,validateRevisionHistory} from './audio-revisions.ts';

globalThis.crypto??=webcrypto;
class Pcm{
  constructor({length,numberOfChannels,sampleRate}){Object.assign(this,{length,numberOfChannels,sampleRate,duration:length/sampleRate});this.channels=Array.from({length:numberOfChannels},()=>new Float32Array(length));}
  getChannelData(c){return this.channels[c];}
}
globalThis.AudioBuffer=Pcm;
const sha=v=>createHash('sha256').update(v).digest('hex');
const cues=duration=>[{id:'A01',start:0,end:8,label:'蓄势',emotion:'克制',energy:25,description:'低音长线，打击乐克制。'},
  {id:'A02',start:8,end:duration-5,label:'交战',emotion:'紧张',energy:85,description:'战鼓推进，弦乐短奏。'},
  {id:'A03',start:duration-5,end:duration,label:'收束',emotion:'尘埃落定',energy:30,description:'撤鼓，旋律长音收尾。'}];
const picture=duration=>({duration,cues:cues(duration)});
function music(seconds=24){
  const b=new Pcm({length:Math.round(seconds*8000),numberOfChannels:2,sampleRate:8000});
  for(let n=0;n<b.length;n++){
    const t=n/8000,beat=t%.5,note=[261.6256,329.6276,391.9954,329.6276][Math.floor(t/.5)%4];
    const dynamic=t<9?.25:t<seconds-5?.8:.3,tail=Math.min(1,Math.max(0,(seconds-t-.15)/2));
    const value=dynamic*tail*(.24*Math.sin(2*Math.PI*note*t)+.12*Math.sin(2*Math.PI*130.8128*t)+.25*Math.exp(-beat*35)*Math.sin(2*Math.PI*75*t));
    b.channels[0][n]=value;b.channels[1][n]=-value;
  }return b;
}
const opts={pictureSha256:'a'.repeat(64),originalAudioSha256:'b'.repeat(64),bpm:120};
const project={version:1,id:'picture',name:'三国战场',duration:24,generationRoute:'structure-original',style:'guofeng',musicDirection:'three-kingdoms',
  bpm:100,intensity:70,fadeIn:0,fadeOut:0,brief:'克制蓄势，紧张推进，完整收束。纯音乐。',cues:cues(24),hitPoints:[8,19],videoSha256:'e'.repeat(64),
  motionGuide:{version:1,sourceSha256:'d'.repeat(64),videoDuration:24,intervalSeconds:.25,points:Array.from({length:96},(_,i)=>({time:i*.25,energy:i<32?.25:i<76?.85:.3}))}};

test('each structure request binds the exact picture plan and contains no draft, score or audio',async()=>{
  for(const provider of ['suno','yue2','stable-audio3','ace-step15xl','minimax-music3']){
    const {form,scoreSha256,planSha256}=await makeStructureGenerationRequest(project,provider,'3ce52ebe-80ee-4827-a0f4-d8ac2fc76cf4',1234);
    assert.equal(form.get('mode'),'text');
    assert.equal(planSha256,sha(canonicalMusicPlan(JSON.parse(form.get('musicPlan')))));
    for(const key of ['draftSong','draftSha256','draftSeed','scoreAbc','abcSha256','reference'])assert.equal(form.has(key),false,key);
    assert.ok([...form.values()].every(v=>typeof v==='string'));
    const plan=JSON.parse(form.get('musicPlan'));assert.deepEqual(plan.cues.map(c=>[c.start,c.end,c.emotion]),project.cues.map(c=>[c.start,c.end,c.emotion]));
    assert.equal(plan.motionGuide.sourceSha256,project.motionGuide.sourceSha256);
    const saved={provider,mode:'text',status:'unknown',requestId:'r',projectId:'picture',scoreSha256,planSha256};
    const receipt={provider,mode:'text',status:'completed',id:'j',scoreSha256,planSha256};
    if(provider==='suno'){
      const audit={jobId:'j',provider,inputKind:'picture-structure',planSha256,scoreSha256,promptSha256:sha(form.get('prompt')),
        generationAttemptId:'9ea19406-876c-45a2-9384-d92e8063ee69',instrumentalEnabled:true,audioReferenceConsumed:false};
      const data={...receipt,inputKind:'picture-structure',structureAudit:audit};
      assert.ok(matchesSunoStructureReceipt(saved,data,'picture'));assert.ok(hasCompleteSunoStructureAudit(data));
      for(const patch of [{planSha256:'f'.repeat(64)},{draftSha256:'f'.repeat(64)},{mode:'arrange-draft'}])assert.equal(matchesSunoStructureReceipt(saved,{...data,...patch},'picture'),false);
      for(const patch of [{audioReferenceConsumed:true},{instrumentalEnabled:false},{planSha256:'f'.repeat(64)}])assert.equal(hasCompleteSunoStructureAudit({...data,structureAudit:{...audit,...patch}}),false);
      assert.doesNotMatch(form.get('prompt'),/retain the reference melody|cover|draft/i);
      continue;
    }
    assert.equal(matchesYueReceipt(saved,receipt,'picture'),true);
    for(const patch of [{mode:'reference'},{planSha256:'f'.repeat(64)},{draftSha256:'f'.repeat(64)},{abcSha256:'f'.repeat(64)}])assert.equal(matchesYueReceipt(saved,{...receipt,...patch},'picture'),false);
    const audit={jobId:'j',provider,inputKind:'picture-structure',referenceKind:'text-timeline',audioReferenceConsumed:false,scoreSha256,planSha256,
      graphSha256:'c'.repeat(64),promptId:'9ea19406-876c-45a2-9384-d92e8063ee69',sourceDurationSeconds:24,outputDurationSeconds:24.1};
    assert.ok(hasCompleteReferenceAudit({...receipt,referenceAudit:audit},provider,24));
    for(const patch of [{inputKind:undefined},{audioReferenceConsumed:true},{planSha256:'f'.repeat(64)},{referenceKind:'audio-cover'},{sourceAbcSha256:'f'.repeat(64)}])assert.equal(hasCompleteReferenceAudit({...receipt,referenceAudit:{...audit,...patch}},provider,24),false);
  }
  await assert.rejects(makeStructureGenerationRequest({...project,generationRoute:'guided-draft'},'stable-audio3','r',1),/工程/);
});

test('a recovered text request keeps its plan identity without recreating a draft',()=>{
  const raw={provider:'ace-step15xl',mode:'text',projectId:'picture',status:'running',requestId:'r',planSha256:'c'.repeat(64),scoreSha256:'a'.repeat(64)};
  globalThis.localStorage={getItem:()=>JSON.stringify(raw)};
  const saved=readYueJob();assert.equal(saved.status,'unknown');assert.equal(saved.planSha256,raw.planSha256);assert.equal(saved.draftSha256,undefined);
  delete globalThis.localStorage;
});

test('bounded phrase retiming preserves every source section, stereo phase and original boundary samples',()=>{
  const source=music(),original=source.channels.map(v=>v.slice()),anchors=[{sourceSeconds:9,outputSeconds:8.2},{sourceSeconds:19,outputSeconds:19}];
  const output=retimeMusicPhrases(source,24,anchors);
  assert.equal(output.length,source.length);
  for(let c=0;c<2;c++){
    assert.deepEqual(source.channels[c],original[c]);assert.deepEqual(output.channels[c].subarray(0,4000),original[c].subarray(0,4000));
    assert.deepEqual(output.channels[c].subarray(-4000),original[c].subarray(-4000));
    for(const a of anchors){const n=Math.round(a.outputSeconds*8000),from=Math.round(a.sourceSeconds*8000);assert.deepEqual(output.channels[c].subarray(n-800,n+800),original[c].subarray(from-800,from+800));}
  }
  for(let n=0;n<output.length;n++)assert.equal(output.channels[0][n],-output.channels[1][n]);
  assert.throws(()=>retimeMusicPhrases(source,24,[{sourceSeconds:15,outputSeconds:8}]),/范围/);
});

test('native fitting retains a whole song within tolerance and saves an independently validated adjustment chain',async()=>{
  const source=music(24.7),original=source.channels.map(v=>v.slice());
  const defaultResult=await fitStructureMusic(source,picture(24),opts);
  assert.ok(defaultResult.buffer&&defaultResult.report);
  assert.equal(defaultResult.report.method,'whole-song');
  assert.equal(defaultResult.buffer,source,'default route leaves every decoded stereo sample untouched');
  const result=await fitStructureMusic(source,picture(24),{...opts,allowRetime:true});
  assert.ok(result.buffer);assert.ok(result.report);assert.ok(validateStructureEdit(result.report));
  assert.equal(result.report.method,'phrase-retime');assert.ok(result.report.outputEnergyScore>result.report.sourceEnergyScore+.01);
  assert.ok(Math.abs(result.buffer.duration-24)<2);assert.equal(result.report.listeningVerified,false);
  for(let c=0;c<2;c++){assert.deepEqual(source.channels[c],original[c]);assert.deepEqual(result.buffer.channels[c].subarray(-2400),original[c].subarray(-2400));}
  const base={id:'a7fa985e-595e-4fd9-b2da-38c70a55bffa',title:'模型原曲',kind:'文字原创',created:'2026-10-28T00:00:00.000Z',fingerprint:'picture',audioSha256:opts.originalAudioSha256};
  const child={...base,id:'b7fa985e-595e-4fd9-b2da-38c70a55bffa',parentId:base.id,rootId:base.id,structureEdit:result.report,audioSha256:'c'.repeat(64)};
  assert.deepEqual(validateAudioRevision(child).structureEdit,result.report);assert.ok(validateRevisionHistory([base,child]));
  assert.equal(validateRevisionHistory([{...base,audioSha256:'d'.repeat(64)},child]),undefined);
  for(const patch of [{retainedOpening:false},{originalAudioSha256:'invalid'},{outputDurationSeconds:26.1},{method:'phrase-edit'}])assert.equal(validateStructureEdit({...result.report,...patch}),undefined);
});

test('sub-half-second duration drift never invokes hidden WSOLA by default',async()=>{
  const source=music(24.3),result=await fitStructureMusic(source,picture(24),opts);
  assert.equal(result.buffer,source);
  assert.equal(result.report.method,'whole-song');
  assert.equal(result.report.retiming,undefined);
  assert.equal(result.report.outputDurationSeconds,24.3);
});

test('large duration errors use compatible phrases and preserve both ends; no reliable join never becomes a chopped final',async()=>{
  const source=music(48),original=source.channels.map(v=>v.slice()),result=await fitStructureMusic(source,picture(24.123),opts);
  if(result.buffer){assert.ok(result.report.editPlan);assert.equal(result.report.editPlan.preservedOpening,true);assert.equal(result.report.editPlan.sourceEndingIncluded,true);}
  else assert.match(result.reason,/接点|乐句/);
  for(let c=0;c<2;c++)assert.deepEqual(source.channels[c],original[c]);
  const loud=music(24);for(let c=0;c<2;c++)loud.channels[c].fill(.2,loud.length-8000);
  const rejected=await fitStructureMusic(loud,picture(24),opts);assert.equal(rejected.buffer,null);assert.match(rejected.reason,/尾音/);
  const controller=new AbortController();controller.abort();await assert.rejects(fitStructureMusic(source,picture(24),{...opts,signal:controller.signal}),/取消/);
});
