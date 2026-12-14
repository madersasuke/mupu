'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {makePcm16Wav}=require('./fixtures/wav.cjs');
const limits=require('../../shared/media-limits.cjs');
const sha=value=>createHash('sha256').update(value).digest('hex');
const origin='http://127.0.0.1:19849';
const abc='X:1\nK:C\nCDEF|';

test('preview API accepts each provider maximum, preserves complete WAV bytes and rejects out-of-range inputs before runners',async()=>{
  delete require.cache[require.resolve('../src/suno-jobs.cjs')];
  const api=require('../src/suno-jobs.cjs'),root=await fs.mkdtemp(path.join(os.tmpdir(),'mupu-preview-limits-')),seen=[];
  const runner=async job=>{seen.push({provider:job.provider,seconds:job.videoDuration,revision:job.plan?.revision});throw Error('synthetic test stops before inference');};
  await api.configureSuno({dataRoot:root,runJob:runner,supportedModes:['prompt-only','arrange-draft'],runYueJob:runner,
    yueMetadata:{transport:'authenticated-http'},runCompanyMusicJob:runner});
  const send=async(form,headers={})=>api.handleSunoRequest(new Request(origin+'/api/music/jobs',{method:'POST',headers:{Origin:origin,...headers},body:form}),'/api/music/jobs');
  try{
    const capabilities=await(await api.handleSunoRequest(new Request(origin+'/api/music/capabilities'),'/api/music/capabilities')).json();
    for(const item of capabilities.providers)assert.equal(item.maxPreviewSeconds,limits.previewDurationLimit(item.id));
    for(const [provider,seconds] of [['suno',480],['yue2',900],['ace-step15xl',600]]){
      const wav=makePcm16Wav({duration:seconds,channels:2});
      const fields={provider,mode:provider==='suno'?'arrange-draft':provider==='yue2'?'score':'reference',requestId:randomUUID(),
        projectId:`maximum-${provider}`,projectName:'完整预演',videoDuration:String(seconds),prompt:'保持完整主题与收尾',
        draftSha256:sha(wav),scoreSha256:'a'.repeat(64)};
      if(provider!=='suno')Object.assign(fields,{scoreAbc:abc,abcSha256:sha(abc),seed:'42'});
      if(provider==='ace-step15xl')fields.musicPlan=JSON.stringify({version:1,bpm:100,style:'epic',musicProfile:{stylePrompt:'Instrumental theme',instruments:[],mood:[],avoid:[]},
        cues:[{start:0,end:seconds,label:'完整画面',emotion:'庄重',energy:50}],hitPoints:[],motionGuide:{sourceSha256:'b'.repeat(64),videoDuration:seconds,intervalSeconds:seconds,points:[{time:0,energy:.5}]},
        revision:{version:1,sourceKind:'uploaded-bgm',baseAudioSha256:'c'.repeat(64),baseRevisionId:randomUUID(),newVideoSha256:'d'.repeat(64),sourceDurationSeconds:3600,
          repairRanges:Array.from({length:100},(_,i)=>({start:i*5,end:i*5+1}))}});
      const form=changes=>{const result=new FormData();for(const[key,value]of Object.entries({...fields,...changes}))result.append(key,value);
        result.append('draftSong',new File([wav],'complete-preview.wav',{type:'audio/wav'}));return result;};
      const accepted=await send(form());assert.equal(accepted.status,202,provider);const created=await accepted.json();
      assert.equal(created.verifiedDuration,seconds);
      assert.equal((await fs.stat(path.join(root,created.id,'draft-song.wav'))).size,wav.length);
      for(let i=0;i<100;i++){
        const record=JSON.parse(await fs.readFile(path.join(root,created.id,'job.json'),'utf8'));
        if(record.status==='failed')break;
        await new Promise(resolve=>setTimeout(resolve,5));
      }
      const before=seen.length;
      assert.equal((await send(form({requestId:randomUUID(),videoDuration:String(seconds+.01)}))).status,400);
      assert.equal((await send(form({requestId:randomUUID(),draftSha256:'0'.repeat(64)}))).status,422);
      if(provider==='suno')assert.equal((await send(form({requestId:randomUUID(),videoDuration:'19.99'}))).status,422);
      assert.equal(seen.length,before);
    }
    assert.deepEqual(seen.map(item=>[item.provider,item.seconds]),[['suno',480],['yue2',900],['ace-step15xl',600]]);
    assert.equal(seen[2].revision.sourceDurationSeconds,3600);
    assert.equal(seen[2].revision.repairRanges.length,100);
    const oversized=await send(new FormData(),{'Content-Length':String(limits.maxReferenceBytes+256*1024+limits.maxPlanBytes+64*1024+1)});
    assert.equal(oversized.status,413);
  }finally{
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('mupu-preview-limits-'));
    await fs.rm(root,{recursive:true,force:true});
  }
});
