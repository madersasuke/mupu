'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {randomUUID,createHash}=require('node:crypto');
const {nativeRequest,client,login,runSunoSkillJob,encodePreview}=require('./suno-skill.cjs');
const sha=b=>createHash('sha256').update(b).digest('hex');
async function fixture(){const root=await fs.mkdtemp(path.join(os.tmpdir(),'mupu-suno-skill-')),prompt='Solemn orchestral instrumental. '+ 'Develop the connected theme with low strings and measured brass. '.repeat(600);
 const job={id:randomUUID(),mode:'text',workDir:root,promptPath:path.join(root,'prompt.txt'),prompt,scoreSha256:'a'.repeat(64),planSha256:'b'.repeat(64),videoDuration:60,projectName:'Pure music'};
 await fs.writeFile(job.promptPath,prompt);return job;}
const results=ids=>({tasks:ids.map(serial_no=>({serial_no,status:2,title:serial_no,duration:62,play_url:'https://cdn.suno.cn/'+serial_no+'.mp3'}))});
const saved=async(url,filename)=>({path:filename+'.mp3',filename:path.basename(filename)+'.mp3'});
function wave(){const frames=44100*20,bytes=Buffer.alloc(44+frames*2);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(44100,24);bytes.writeUInt32LE(88200,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(frames*2,40);for(let i=0;i<frames;i++)bytes.writeInt16LE(Math.round(5000*Math.sin(2*Math.PI*220*i/44100)),44+i*2);return bytes;}
test('custom structure and preview requests satisfy nonempty prompt without changing style placement or text-only routing',()=>{
 const style='Dark symphonic war-epic. 0-8s restrained; 8-20s full orchestra, no early fadeout. '.repeat(100);
 const base={fields:{provider:'suno',mode:'text',prompt:style},project:{name:'Pure score'},files:{}};
 const custom=nativeRequest(base).body;
 const preview=nativeRequest({...base,fields:{...base.fields,mode:'arrange-draft'},files:{draftSong:true}}).body;
 for(const body of [custom,preview]){
  assert.ok(body.prompt.trim().length>0&&body.prompt.length<200);
  assert.match(body.prompt,/^[\x20-\x7e]+$/);
  assert.match(body.prompt,/instrumental/i);
  assert.equal(body.custom_mode,true);assert.equal(body.instrumental,true);assert.equal(body.tags,style);
  assert.equal(Object.hasOwn(body,'lyrics'),false);
 }
 assert.equal(Object.hasOwn(custom,'reference_operation'),false);
 assert.equal(Object.hasOwn(custom,'audio_weight'),false);
 assert.equal(preview.reference_operation,'add_instrumental');assert.equal(preview.audio_weight,.3);
 const text=nativeRequest({...base,sunoOptions:{custom_mode:false}}).body;
 assert.equal(text.prompt,style);assert.equal(text.custom_mode,false);assert.equal(text.instrumental,true);
 for(const key of ['tags','reference_operation','audio_weight'])assert.equal(Object.hasOwn(text,key),false);
 assert.throws(()=>nativeRequest({...base,sunoOptions:{custom_mode:false},files:{draftSong:true}}),/不上传预演/);
});
test('new structure creation uses full text without uploading audio and preserves both candidates',async()=>{
 const job=await fixture(),calls=[],patches=[];
 const run=async args=>{calls.push(args);if(args[0]==='auth')return {status:'authorized'};if(args[1]==='POST'){const ledger=JSON.parse(await fs.readFile(path.join(job.workDir,'skill-receipt.json'),'utf8'));assert.equal(ledger.generationAttempted,true);assert.equal(patches.at(-1).attempted,true);const body=JSON.parse(args[3]);assert.equal(body.prompt,job.prompt);assert.equal(Object.hasOwn(body,'tags'),false);assert.equal(body.instrumental,true);assert.equal(body.custom_mode,false);assert.equal(ledger.customMode,false);for(const key of ['duration','reference_operation','continue_serial_no','audio_weight'])assert.equal(Object.hasOwn(body,key),false);return {serial_nos:['a','b']};}return results(['a','b']);};
 const output=await runSunoSkillJob(job,p=>{patches.push(p);},{client:run,saveResult:saved});assert.equal(output.candidates.length,2);assert.equal(output.structureAudit.audioReferenceConsumed,false);assert.equal(output.structureAudit.instrumentalEnabled,true);
 await runSunoSkillJob({...job,recoverOnly:true},()=>{},{client:run,saveResult:saved});assert.equal(calls.filter(args=>args[1]==='POST').length,1);
 assert.equal((await fs.readFile(path.join(job.workDir,'skill-receipt.json'),'utf8')).includes('https://'),false);
});
test('unknown generation never repeats a paid request',async()=>{const job=await fixture(),calls=[];
 const run=async args=>{calls.push(args);return args[0]==='auth'?{status:'authorized'}:{status:'error',error:'result_unknown',message:'Result unknown'};};
 await assert.rejects(runSunoSkillJob(job,()=>{},{client:run,saveResult:saved}),/Result unknown/);
 await assert.rejects(runSunoSkillJob({...job,recoverOnly:true},()=>{},{client:run,saveResult:saved}),/回执未知/);assert.equal(calls.filter(args=>args[1]==='POST').length,1);});
test('pending authorization exposes the original action and never creates music',async()=>{const job=await fixture(),calls=[],actions=[];
 const url='https://www.suno.cn/home/#/mcp/authorize?code=offline_fixture&source=skill';
 await assert.rejects(runSunoSkillJob(job,()=>{},{authorizationTimeoutMs:0,onAuthorization:value=>actions.push(value),client:async args=>{calls.push(args);return {status:'pending',action:{type:'open_url',url}};}}),/授权尚未完成/);
 assert.deepEqual(actions,[url]);assert.deepEqual(calls,[['auth','verify']]);assert.deepEqual(await fs.readdir(job.workDir),['prompt.txt']);});
test('login returns the unchanged official URL and rejects foreign authorization hosts',async()=>{const url='https://www.suno.cn/home/#/mcp/authorize?code=fixture&source=skill',opened=[];
 const result=await login(u=>opened.push(u),async()=>({status:'pending',action:{type:'open_url',url}}));assert.equal(result.authorizationUrl,url);assert.deepEqual(opened,[url]);
 await assert.rejects(login(()=>assert.fail(),async()=>({status:'pending',action:{type:'open_url',url:'https://unrelated.invalid/home/#/mcp/authorize?code=x'}})),/无法核验/);});
test('reference preparation uploads the real MP3 once, waits, and uses add_instrumental',async()=>{const job=await fixture(),wav=wave();delete job.planSha256;Object.assign(job,{mode:'arrange-draft',videoDuration:20,draftSongPath:path.join(job.workDir,'draft-song.wav'),draftSha256:sha(wav)});await fs.writeFile(job.draftSongPath,wav);const calls=[];let polls=0;
 const run=async args=>{calls.push(args);if(args[0]==='auth')return {status:'authorized'};if(args[0]==='upload-reference'){assert.equal(args[2],'add_instrumental');assert.equal((await fs.readFile(args[1])).toString(),'fixture MP3');return {serial_nos:['uploadA']};}
 if(args[2].startsWith('/mcp/api/upload/'))return {tasks:[{serial_no:'uploadA',status:++polls===1?'processing':'success'}]};
 if(args[1]==='POST'){const b=JSON.parse(args[3]);assert.ok(b.prompt.trim());assert.match(b.prompt,/instrumental/);assert.equal(b.tags,job.prompt);assert.equal(b.instrumental,true);assert.equal(b.custom_mode,true);assert.equal(b.reference_operation,'add_instrumental');assert.equal(b.continue_serial_no,'uploadA');assert.equal(b.audio_weight,.3);assert.equal(b.style_weight,1);assert.equal(b.weirdness_constraint,.6);assert.equal(b.variety,0);assert.equal(b.max_mode,false);return {serial_nos:['songA','songB']};}return results(['songA','songB']);};
 const output=await runSunoSkillJob(job,()=>{},{client:run,wait:async()=>{},encodePreview:async(src,out)=>fs.writeFile(out,'fixture MP3'),saveResult:saved});assert.equal(output.candidates.length,2);assert.equal(polls,2);
 await runSunoSkillJob({...job,recoverOnly:true},()=>{},{client:run,saveResult:saved});assert.equal(calls.filter(a=>a[0]==='upload-reference').length,1);assert.equal(calls.filter(a=>a[1]==='POST').length,1);});
test('unknown upload receipt never uploads again or generates',async()=>{const job=await fixture(),wav=wave();Object.assign(job,{mode:'arrange-draft',videoDuration:20,draftSongPath:path.join(job.workDir,'draft-song.wav'),draftSha256:sha(wav)});await fs.writeFile(job.draftSongPath,wav);const calls=[];
 const run=async args=>{calls.push(args);return args[0]==='auth'?{status:'authorized'}:{status:'error',error:'result_unknown',message:'Upload unknown'};};
 const options={client:run,encodePreview:async(src,out)=>fs.writeFile(out,'fixture MP3'),saveResult:saved};
 await assert.rejects(runSunoSkillJob(job,()=>{},options),/Upload unknown/);await assert.rejects(runSunoSkillJob({...job,recoverOnly:true},()=>{},options),/上传回执未知/);
 assert.equal(calls.filter(a=>a[0]==='upload-reference').length,1);assert.equal(calls.filter(a=>a[1]==='POST').length,0);});
test('original task recovery rejects unrelated or duplicate task rows',async()=>{for(const ids of [['other','b'],['a','a']]){const job=await fixture();await assert.rejects(runSunoSkillJob(job,()=>{},{client:async args=>args[0]==='auth'?{status:'authorized'}:args[1]==='POST'?{serial_nos:['a','b']}:results(ids),saveResult:()=>assert.fail('Must not download an unrelated result')}),/无法归属/);}});
test('server-confirmed failure is terminal, while completed sibling remains usable',async()=>{for(const allFailed of [true,false]){const job=await fixture();const options={client:async args=>args[0]==='auth'?{status:'authorized'}:args[1]==='POST'?{serial_nos:['a','b']}:{tasks:results(['a','b']).tasks.map((t,i)=>({...t,status:allFailed||i===0?'failed':'success',fail_msg_show:'Vendor failure'}))},saveResult:saved};
 if(allFailed)await assert.rejects(runSunoSkillJob(job,()=>{},options),e=>e.code==='SUNO_SKILL_INFERENCE_FAILED'&&e.confirmedFailure===true);else assert.equal((await runSunoSkillJob(job,()=>{},options)).candidates.length,1);}});
test('original source and full prompt changes are rejected before any business request',async()=>{const job=await fixture();await fs.appendFile(job.promptPath,'changed');let calls=0;await assert.rejects(runSunoSkillJob(job,()=>{},{client:async()=>{calls++;return {status:'authorized'};}}),/提示词/);assert.equal(calls,0);});
test('helper wrapper preserves very long UTF8 arguments without putting prompts on command line',async()=>{const job=await fixture(),file=path.join(job.workDir,'fixture.mjs');await fs.writeFile(file,"import{createHash}from'node:crypto';console.log(JSON.stringify({length:process.argv[2].length,sha:createHash('sha256').update(process.argv[2]).digest('hex')}));");
 const text='Full music description. 中文 input data; '.repeat(3000),result=await client([text],{file});assert.equal(result.length,text.length);assert.equal(result.sha,sha(text));});
test('bundled existing encoder creates actual MP3 from PCM without an external ffmpeg dependency',async()=>{const job=await fixture(),source=path.join(job.workDir,'preview.wav'),output=path.join(job.workDir,'preview.mp3');await fs.writeFile(source,wave());await encodePreview(source,output);const bytes=await fs.readFile(output);assert.ok(bytes.length>100000);assert.equal(bytes[0],255);assert.equal(bytes[1]&224,224);});


test('legacy frozen task recovery keeps original IDs and never changes mode or creates a new task',async()=>{
 const job=await fixture(),binding=sha(JSON.stringify({id:job.id,mode:job.mode,promptSha256:sha(job.prompt),score:job.scoreSha256,plan:job.planSha256,draft:job.draftSha256}));
 await fs.writeFile(path.join(job.workDir,'skill-receipt.json'),JSON.stringify({id:job.id,transport:'suno-cn-music',binding,generationAttemptId:randomUUID(),taskIds:['legacyA','legacyB'],generationAttempted:true}));
 const calls=[];const output=await runSunoSkillJob({...job,recoverOnly:true},()=>{},{client:async args=>{calls.push(args);return args[0]==='auth'?{status:'authorized'}:results(['legacyA','legacyB']);},saveResult:saved});
 assert.equal(output.candidates.length,2);assert.ok(calls.every(a=>a[0]==='auth'||a[1]==='GET'));assert.ok(calls.some(a=>String(a[2]).includes('legacyA,legacyB')));
});
