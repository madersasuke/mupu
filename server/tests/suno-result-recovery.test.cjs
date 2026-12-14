const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {randomUUID,createHash}=require('node:crypto');
const {configureSuno,handleSunoRequest}=require('../src/suno-jobs.cjs');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
test('checking an interrupted Suno job adopts only its verified existing results and never runs the browser',async()=>{
  const dataRoot=await fs.mkdtemp(path.join(os.tmpdir(),'mupu-result-recover-'));
  const id=randomUUID(),dir=path.join(dataRoot,id),prompt='instrumental';
  await fs.mkdir(dir);
  const job={id,mode:'arrange-draft',projectId:'project',projectName:'Project',prompt,videoDuration:58,verifiedDuration:58,status:'unknown',stage:'unknown',attempted:true,inputSha256:'a'.repeat(64),draftSha256:'a'.repeat(64)};
  const write=(name,value)=>fs.writeFile(path.join(dir,name),JSON.stringify(value));
  await write('job.json',job);
  let runs=0;
  await configureSuno({dataRoot,supportedModes:['arrange-draft'],runJob:async()=>{runs++;throw Error('Never generate during recovery');}});
  const get=async()=>{const response=await handleSunoRequest(new Request(`http://127.0.0.1/api/suno/jobs/${id}`),`/api/suno/jobs/${id}`);assert.equal(response.status,200);return response.json();};
  try{
    assert.equal((await get()).status,'unknown');
    const receipt={id,attemptId:'original-generation',clickIssued:true,stage:'result_ready',sourceSha256:job.draftSha256,promptSha256:hash(prompt)};
    await write('generation-attempt.json',receipt);
    const candidates=[];
    for(let i=0;i<2;i++) {const bytes=Buffer.from('ID3verified original audio '+i),file=path.join(dir,`download-${i}.mp3`);await fs.writeFile(file,bytes);candidates.push({path:file,filename:`song-${i}.mp3`,sha256:hash(bytes)});}
    const result={receipt,draftSha256:job.draftSha256,promptSha256:hash(prompt),candidates};
    await write('result.json',{...result,receipt:{...receipt,id:randomUUID()}});
    assert.equal((await get()).status,'unknown');
    const outside=path.join(dataRoot,'outside.mp3');await fs.copyFile(candidates[0].path,outside);
    await write('result.json',{...result,candidates:[{...candidates[0],path:outside},candidates[1]]});
    assert.equal((await get()).status,'unknown');
    await write('result.json',{...result,candidates:[{...candidates[0],sha256:'b'.repeat(64)},candidates[1]]});
    assert.equal((await get()).status,'unknown');
    await write('result.json',result);
    const recovered=await get();assert.equal(recovered.status,'completed');assert.equal(recovered.candidateCount,2);
    assert.equal((await get()).status,'completed');assert.equal(runs,0);
    const stored=JSON.parse(await fs.readFile(path.join(dir,'job.json'),'utf8'));assert.equal(stored.audioCandidates.length,2);
    for(let i=0;i<2;i++)assert.equal(hash(await fs.readFile(path.join(dir,stored.audioCandidates[i].file))),candidates[i].sha256);
  }finally{await fs.rm(dataRoot,{recursive:true,force:true});}
});

