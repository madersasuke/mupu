'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
test('Skill recovery reuses the original runner with recoverOnly while legacy pages never create a new task',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mupu-skill-recover-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const modulePath=require.resolve('../src/suno-jobs.cjs');delete require.cache[modulePath];const api=require(modulePath);
 const ids=[randomUUID(),randomUUID()];
 for(let i=0;i<2;i++){const dir=path.join(root,ids[i]);await fs.mkdir(dir);await fs.writeFile(path.join(dir,'job.json'),JSON.stringify({
  id:ids[i],provider:'suno',mode:'arrange-draft',projectId:'test',projectName:'Test',prompt:'Full instrumental style',videoDuration:20,verifiedDuration:20,
  scoreSha256:'a'.repeat(64),draftSha256:'b'.repeat(64),inputSha256:'b'.repeat(64),attempted:true,status:'unknown',
  receipt:{id:ids[i],provider:'suno',...(i===0?{transport:'suno-cn-music',taskId:'original'}:{tabId:'legacy-tab'})}}));}
 let calls=0;await api.configureSuno({dataRoot:root,supportedModes:['text','arrange-draft'],runJob:async job=>{calls++;assert.equal(job.id,ids[0]);assert.equal(job.recoverOnly,true);
  const file=path.join(job.workDir,'verified.mp3');await fs.writeFile(file,'ID3original completed result');return {candidates:[{path:file,filename:'original.mp3'}]};}});
 const get=async id=>{const route='/api/suno/jobs/'+id;return (await api.handleSunoRequest(new Request('http://127.0.0.1'+route),route)).json();};
 assert.equal((await get(ids[1])).status,'unknown');assert.equal(calls,0);
 let status;for(let i=0;i<100;i++){status=await get(ids[0]);if(status.status==='completed')break;await new Promise(r=>setTimeout(r,10));}
 assert.equal(status.status,'completed');assert.equal(status.candidateCount,1);assert.equal(calls,1);await get(ids[0]);assert.equal(calls,1);
});
