'use strict';
// All Suno authorization and business requests execute the unmodified vendor helper.
const fs=require('node:fs/promises'),sync=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process'),{createHash,randomUUID}=require('node:crypto');
const {parsePcm16Wav}=require('../server/src/wav-duration.cjs');
const TRANSPORT='suno-cn-music',ID=/^[a-zA-Z0-9_-]{1,200}$/,SHA=/^[a-f0-9]{64}$/;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const helperPath=path.join(__dirname,'../skills/suno-cn-music/scripts/suno-client.mjs');
function nativeRequest(request){
  if(request.fields.provider!=='suno'||!['text','arrange-draft'].includes(request.fields.mode))throw Error('苏诺 Skill 仅接受画面结构或真实预演请求。');
  // The official generate endpoint rejects an empty prompt even for custom
  // instrumental reference creation. Keep the full style in tags, not lyrics.
  const body={prompt:'Create a complete instrumental score with a natural ending. No vocals or lyrics.',tags:request.fields.prompt,title:request.project.name,mv:'chirp-hawk',custom_mode:true,instrumental:true,
    style_weight:1,weirdness_constraint:.6,variety:0,max_mode:false};
  const options=request.sunoOptions||{};
  if(options.custom_mode===false){
    if(request.fields.mode!=='text'||Object.keys(request.files).length)throw Error('文生音乐路线不上传预演。');
    if(typeof request.fields.prompt!=='string'||!request.fields.prompt.trim())throw Error('缺少完整音乐创作提示词。');
    return {method:'POST',path:'/mcp/api/generate',body:{prompt:request.fields.prompt,title:request.project.name,mv:'chirp-hawk',custom_mode:false,instrumental:true}};
  }
  for(const [key,max]of [['style_weight',1],['audio_weight',1],['weirdness_constraint',.85],['variety',4]])if(options[key]!==undefined){
    if(!Number.isFinite(options[key])||options[key]<0||options[key]>max||key==='variety'&&!Number.isInteger(options[key]))throw Error('苏诺参数超出官方范围：'+key);body[key]=options[key];}
  if(options.max_mode!==undefined){if(typeof options.max_mode!=='boolean')throw Error('max_mode 必须为布尔值。');body.max_mode=options.max_mode;}
  if(options.negative_tags!==undefined){if(typeof options.negative_tags!=='string')throw Error('negative_tags 必须为英文逗号分隔的字符串。');body.negative_tags=options.negative_tags;}
  if(typeof body.tags!=='string'||!body.tags.trim())throw Error('缺少完整英文音乐风格。');
  if(request.fields.mode==='arrange-draft'){if(!request.files.draftSong)throw Error('预演路线需要真实音频。');body.audio_weight=options.audio_weight??.3;body.reference_operation='add_instrumental';}
  else if(Object.keys(request.files).length)throw Error('画面结构路线不得携带预演。');
  else delete body.audio_weight;
  // The vendor explicitly restricts duration to custom NON-instrumental music.
  return {method:'POST',path:'/mcp/api/generate',body};
}
function childEnvironment(){
  const env={...process.env,ELECTRON_RUN_AS_NODE:'1'};
  for(const key of ['SUNO_CN_API_KEY','SUNO_CN_MCP_URL','SUNO_CN_CONFIG_DIR','OPENAI_API_KEY','GEMINI_API_KEY','ELEVENLABS_API_KEY','MUPU_YUE_API_KEY'])delete env[key];
  return env;
}
function client(args,{file=helperPath,timeout=150000}={}){
  if(!sync.existsSync(file))return Promise.reject(Error('缺少苏诺原版客户端，请检查更新。'));
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[__filename,'--official-client',file],{windowsHide:true,shell:false,env:childEnvironment(),stdio:['pipe','pipe','pipe']});
    const chunks=[];let length=0,settled=false;
    const fail=()=>{if(!settled){settled=true;reject(Error('苏诺客户端未返回可核对结果；请找回原任务，勿重复提交。'));}};
    const timer=setTimeout(()=>{child.kill();fail();},timeout);
    child.stdout.on('data',bytes=>{length+=bytes.length;if(length>8*1024*1024){child.kill();fail();}else chunks.push(bytes);});
    child.stderr.on('data',()=>{});child.stdin.on('error',()=>{});child.once('error',fail);
    child.once('close',()=>{clearTimeout(timer);if(settled)return;settled=true;try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{reject(Error('苏诺客户端未返回可核对 JSON；请找回原任务，勿重复提交。'));}});
    // Preserve full prompts without Windows command-line length limits.
    child.stdin.end(JSON.stringify(args));
  });
}
function authorizationUrl(value){
  const raw=value?.action?.type==='open_url'?value.action.url:undefined;
  if(typeof raw!=='string')return undefined;
  const url=new URL(raw);
  if(url.protocol!=='https:'||url.hostname!=='www.suno.cn'||url.username||url.password||url.port||!url.hash.startsWith('#/mcp/authorize?'))throw Error('苏诺返回的授权地址无法核验。');
  return raw;
}
async function login(openExternal,call=client){
  const value=await call(['auth','verify']);
  if(value.status==='authorized')return {opened:false,status:'authorized',message:'苏诺授权已连接'};
  const url=authorizationUrl(value);if(url)await openExternal(url);
  return {opened:Boolean(url),status:value.status||'error',message:value.message||'苏诺授权尚未完成',...(url?{authorizationUrl:url}:{})};
}
async function atomic(file,value){const temporary=file+'.'+randomUUID()+'.tmp';try{await fs.writeFile(temporary,JSON.stringify(value,null,2),{flag:'wx',mode:0o600});await fs.rename(temporary,file);}finally{await fs.unlink(temporary).catch(()=>{});}}
async function read(file){try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}}
function error(message,code='UNKNOWN_SUBMISSION'){const result=Error(message);result.code=code;result.publicMessage=message;if(code==='SUNO_SKILL_INFERENCE_FAILED')result.confirmedFailure=true;return result;}
const taskIds=value=>Array.isArray(value?.serial_nos)&&value.serial_nos.length>0&&value.serial_nos.length<=2&&value.serial_nos.every(id=>typeof id==='string'&&ID.test(id))&&new Set(value.serial_nos).size===value.serial_nos.length?value.serial_nos:undefined;
const success=status=>['success',2,'2'].includes(status),failed=status=>['failed',3,'3'].includes(status);
async function runSunoSkillJob(job,update,options={}){
  const call=options.client||client,wait=options.wait||((ms)=>new Promise(resolve=>setTimeout(resolve,ms)));
  const root=path.resolve(job.workDir),file=path.join(root,'skill-receipt.json');
  if(!['text','arrange-draft'].includes(job.mode)||!SHA.test(job.scoreSha256||''))throw error('苏诺任务模式或配乐方案身份无法核验。','SUNO_SKILL_INPUT');
  const promptBytes=await fs.readFile(job.promptPath);if(promptBytes.toString('utf8')!==job.prompt)throw error('完整风格提示词与保存文件不一致。','SUNO_SKILL_INPUT');
  const promptSha256=sha(promptBytes);
  if(job.mode==='text'&&(!SHA.test(job.planSha256||'')||['draftSha256','draftSongPath','referencePath'].some(key=>Object.hasOwn(job,key))))throw error('结构作曲混入了音频或缺少画面结构。','SUNO_SKILL_INPUT');
  const binding=sha(JSON.stringify({id:job.id,mode:job.mode,promptSha256,score:job.scoreSha256,plan:job.planSha256,draft:job.draftSha256}));
  let ledger=await read(file);
  if(ledger&&(ledger.id!==job.id||ledger.binding!==binding||ledger.transport!==TRANSPORT))throw error('原苏诺任务回执与当前输入不一致。');
  if(ledger&&((ledger.taskIds&&!taskIds({serial_nos:ledger.taskIds}))||(ledger.uploadIds&&!taskIds({serial_nos:ledger.uploadIds}))))throw error('原苏诺任务编号无法核验。');
  if(job.recoverOnly&&!ledger)throw error('未找到苏诺原任务回执；不会创建新任务。');
  ledger||={id:job.id,transport:TRANSPORT,binding,generationAttemptId:randomUUID(),...(job.mode==='text'?{customMode:false}:{})};
  const receipt=()=>({id:job.id,provider:'suno',transport:TRANSPORT,promptSha256,scoreSha256:job.scoreSha256,
    ...(job.mode==='text'?{inputKind:'picture-structure',planSha256:job.planSha256}: {draftSha256:job.draftSha256}),generationAttemptId:ledger.generationAttemptId,
    ...(ledger.taskIds?{taskId:ledger.taskIds[0]}:{})});
  const progress=async(stage,message,n)=>update({stage,message,progress:n,attempted:Boolean(ledger.uploadAttempted||ledger.generationAttempted),receipt:receipt()});
  const save=()=>atomic(file,ledger);
  const check=async(value)=>{if(value?.status==='error'||value?.error){
    const url=authorizationUrl(value);if(url)await options.onAuthorization?.(url);
    if(value?.error==='insufficient_credits'){const purchase=value.action?.type==='open_url'?value.action.url:undefined;
      if(typeof purchase==='string'){const target=new URL(purchase);if(target.protocol==='https:'&&target.hostname==='www.suno.cn')await options.onPurchase?.(purchase);}}
    throw error('苏诺客户端：'+String(value.message||value.error||'操作尚未完成').replace(/sks_[a-f0-9]{64}/gi,'[凭证已隐藏]'),ledger.generationAttempted||ledger.uploadAttempted?'UNKNOWN_SUBMISSION':'SUNO_SKILL_ERROR');
  }return value;};
  let auth=await call(['auth','verify']);
  if(auth.status!=='authorized'){
    const url=authorizationUrl(auth);if(!url)await check(auth);
    if(url&&options.onAuthorization){await options.onAuthorization(url);await progress('authorization','请在打开的苏诺页面完成本人授权，完成后自动继续。',5);
      const until=Date.now()+(options.authorizationTimeoutMs??10*60*1000);
      while(auth.status!=='authorized'&&Date.now()<until){auth=await call(['auth','complete','45']);if(auth.status==='authorized')break;if(auth.error||['denied','expired'].includes(auth.status))break;await wait(1000);}
    }
    if(auth.status!=='authorized')throw error('苏诺网页授权尚未完成；请点击“连接苏诺账号”继续。','SUNO_INTERACTION_REQUIRED');
  }
  await options.onAuthorized?.();
  const request=async(method,route,body)=>check(await call(['request',method,route,...(body===undefined?[]:[JSON.stringify(body)])]));
  const frozen=nativeRequest({fields:{provider:'suno',mode:job.mode,prompt:job.prompt},project:{name:job.projectName},files:job.mode==='arrange-draft'?{draftSong:true}:{},
    ...(ledger.customMode===false?{sunoOptions:{custom_mode:false}}:{})});
  if(!ledger.taskIds){
    if(ledger.generationAttempted)throw error('原创建回执未知，请在苏诺作品列表核对；不会自动重提。');
    if(job.recoverOnly&&!ledger.uploadIds)throw error('原上传回执未知；不会重新上传。');
    if(job.mode==='arrange-draft'){
      if(job.draftSongPath!==path.join(root,'draft-song.wav')||!SHA.test(job.draftSha256||''))throw error('音乐预演来源无法核验。','SUNO_SKILL_INPUT');
      const wav=await fs.readFile(job.draftSongPath),info=parsePcm16Wav(wav);
      if(sha(wav)!==job.draftSha256||info.durationSeconds<20||info.durationSeconds>480||Math.abs(info.durationSeconds-job.videoDuration)>.05)throw error('预演哈希或实际时长不符合苏诺添加伴奏要求。','SUNO_SKILL_INPUT');
      if(!ledger.uploadIds){
        if(ledger.uploadAttempted)throw error('原上传回执未知；不会自动重新上传。');
        const mp3=path.join(root,'skill-preview.mp3');await progress('encode_preview','正在准备苏诺要求的 MP3 预演。',15);
        await (options.encodePreview||encodePreview)(job.draftSongPath,mp3,options.encoderPath);
        const mp3Bytes=await fs.readFile(mp3);if(!mp3Bytes.length||mp3Bytes.length>50*1024*1024)throw error('预演 MP3 大小不符合官方输入要求。','SUNO_SKILL_INPUT');
        ledger.uploadedSha256=sha(mp3Bytes);ledger.uploadAttempted=true;await save();await progress('upload','通过苏诺客户端上传真实预演。',25);
        const result=await check(await call(['upload-reference',mp3,'add_instrumental',job.projectName]));
        const ids=taskIds(result);if(!ids)throw error('苏诺上传未返回明确任务编号，请核对原上传，勿重传。');
        ledger.uploadIds=ids;await save();
      }
      const until=Date.now()+(options.uploadTimeoutMs??12*60*1000);let uploaded=false;
      while(Date.now()<until){const value=await request('GET',`/mcp/api/upload/${ledger.uploadIds[0]}?wait=45`),rows=Array.isArray(value.tasks)?value.tasks:[value];
        if(rows.some(row=>failed(row.status)))throw error('苏诺预演准备失败，请核对原上传；没有提交音乐创作。');
        if(rows.length&&rows.every(row=>success(row.status))){uploaded=true;break;}await wait(1500);}
      if(!uploaded)throw error('苏诺预演仍在准备，稍后检查原任务；不会重传。');
      frozen.body.continue_serial_no=ledger.uploadIds[0];
    }
    // Persist intent in both ledgers before the sole creation call.
    ledger.generationAttempted=true;await save();await progress('generate',frozen.body.custom_mode?'通过苏诺客户端提交纯音乐自定义创作。':'通过苏诺客户端提交文生纯音乐。',40);
    const value=await request('POST',frozen.path,frozen.body),ids=taskIds(value);
    if(!ids)throw error('苏诺创建结果未返回明确任务编号，请核对作品列表，勿重提。');
    ledger.taskIds=ids;await save();await progress('waiting_result','已保存苏诺任务编号，正在查询原任务。',50);
  }
  if(!taskIds({serial_nos:ledger.taskIds}))throw error('苏诺原任务编号无效。');
  const until=Date.now()+(options.resultTimeoutMs??20*60*1000);let completed;
  while(Date.now()<until){const value=await request('GET',`/mcp/api/task/${ledger.taskIds.join(',')}?wait=45`),rows=value.tasks;
    if(!Array.isArray(rows)||rows.some(row=>!ledger.taskIds.includes(String(row.serial_no)))||new Set(rows.map(row=>String(row.serial_no))).size!==rows.length)throw error('苏诺返回了无法归属原任务的作品。');
    if(rows.length===ledger.taskIds.length&&rows.every(row=>success(row.status)||failed(row.status))){completed=rows.filter(row=>success(row.status));if(!completed.length)throw error('苏诺原任务已明确失败：'+String(rows[0]?.fail_msg_show||'未生成音频'),'SUNO_SKILL_INFERENCE_FAILED');break;}
    await progress('waiting_result','苏诺正在处理原任务，幕谱不会重复生成。',65);await wait(1500);
  }
  if(!completed)throw error('苏诺原任务仍在处理，请稍后检查原任务。');
  await progress('downloading','正在取回苏诺返回的成品音频。',85);
  const candidates=[];
  for(const row of completed){if(typeof row.play_url!=='string')throw error('苏诺完成任务尚未返回音频链接。');
    const index=candidates.length,output=await options.saveResult(row.play_url,path.join(root,'skill-candidate-'+index));
    candidates.push({...output,serialNo:String(row.serial_no),title:String(row.title||job.projectName),duration:row.duration});}
  ledger.completed=true;await save();
  return {candidates,...(job.mode==='text'?{structureAudit:{jobId:job.id,provider:'suno',inputKind:'picture-structure',planSha256:job.planSha256,scoreSha256:job.scoreSha256,promptSha256,generationAttemptId:ledger.generationAttemptId,instrumentalEnabled:true,audioReferenceConsumed:false}}:{})};
}
function encodePreview(source,destination,library=path.join(__dirname,'../web/public/vendor/lame.min.js')){
  return new Promise((resolve,reject)=>{const child=spawn(process.execPath,[__filename,'--encode-preview',source,destination,library],{windowsHide:true,env:childEnvironment(),stdio:'ignore'});
    const timer=setTimeout(()=>child.kill(),180000);child.once('error',reject);child.once('close',code=>{clearTimeout(timer);code===0?resolve():reject(Error('本地 MP3 预演转换失败，尚未上传。'));});});
}
if(require.main===module){(async()=>{
  if(process.argv[2]==='--official-client'){const file=process.argv[3],parts=[];for await(const bytes of process.stdin)parts.push(bytes);const args=JSON.parse(Buffer.concat(parts).toString('utf8'));if(!Array.isArray(args)||args.some(value=>typeof value!=='string'))throw Error('Invalid helper arguments');
    process.argv=[process.execPath,file,...args];
    // Loading the identical source also works when the five original files are inside ASAR.
    await import('data:text/javascript;base64,'+(await fs.readFile(file)).toString('base64'));
  }else if(process.argv[2]==='--encode-preview'){const [, , , source,destination,library]=process.argv,bytes=await fs.readFile(source),info=parsePcm16Wav(bytes);
    const vm=require('node:vm'),context={};vm.runInNewContext(await fs.readFile(library,'utf8'),context);
    let offset=12;while(bytes.toString('ascii',offset,offset+4)!=='data')offset+=8+bytes.readUInt32LE(offset+4)+(bytes.readUInt32LE(offset+4)&1);offset+=8;
    const encoder=new context.lamejs.Mp3Encoder(info.channels,info.sampleRate,320),chunks=[];
    for(let frame=0;frame<info.frames;frame+=1152){const n=Math.min(1152,info.frames-frame),left=new Int16Array(n),right=info.channels===2?new Int16Array(n):undefined;
      for(let i=0;i<n;i++){const at=offset+(frame+i)*info.channels*2;left[i]=bytes.readInt16LE(at);if(right)right[i]=bytes.readInt16LE(at+2);}const result=encoder.encodeBuffer(left,right);if(result.length)chunks.push(Buffer.from(result));}
    chunks.push(Buffer.from(encoder.flush()));await fs.writeFile(destination,Buffer.concat(chunks),{flag:'wx'});
  }else throw Error('Unsupported helper mode');
})().catch(()=>{process.stderr.write('Suno local helper failed.\n');process.exitCode=1;});}
module.exports={TRANSPORT,nativeRequest,client,login,authorizationUrl,runSunoSkillJob,encodePreview};
