'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { runSunoJob } = require('./suno-runner.cjs');
const { createHash } = require('node:crypto');

test('picture structure uses the text browser and acknowledges one generation without any upload or draft', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'mupu-suno-text-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const scriptPath=path.join(root,'suno-browser.py'), id=randomUUID(), plan={version:1,cues:[{start:0,end:24,energy:50}]};
  const planSha256=createHash('sha256').update(JSON.stringify(plan,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex');
  await fs.writeFile(scriptPath,String.raw`
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const job=JSON.parse(fs.readFileSync(process.env.MUPU_SUNO_JOB,'utf8')),work=job.workDir;
if(job.mode!=='text'||!job.musicPlan||!job.planSha256||job.inputKind!=='picture-structure')process.exit(8);
if(['referencePath','draftSongPath','draftSha256','scoreAbc'].some(k=>Object.hasOwn(job,k)))process.exit(9);
const audit={jobId:job.id,provider:'suno',inputKind:job.inputKind,planSha256:job.planSha256,scoreSha256:job.scoreSha256,
 promptSha256:crypto.createHash('sha256').update(job.prompt).digest('hex'),generationAttemptId:crypto.randomUUID(),instrumentalEnabled:true,audioReferenceConsumed:false};
fs.writeFileSync(path.join(work,'progress.json'),JSON.stringify({id:job.id,attempted:true,receipt:{...audit,id:job.id}}));
const timer=setInterval(()=>{if(!fs.existsSync(path.join(work,'attempt-ack.json')))return;
clearInterval(timer);if(fs.existsSync(path.join(work,'upload-ack.json')))process.exit(7);
const file=path.join(work,'candidate.wav');fs.writeFileSync(file,'synthetic runner output');
fs.writeFileSync(path.join(work,'result.json'),JSON.stringify({structureAudit:audit,candidates:[{path:file,filename:'candidate.wav'}]}));process.exit(0);},20);
setTimeout(()=>process.exit(6),5000);
`);
  const previous=process.env.MUPU_BROWSER_USE_EXE;process.env.MUPU_BROWSER_USE_EXE=process.execPath;
  try {
    const updates=[];
    const result=await runSunoJob({id,mode:'text',workDir:root,prompt:'Instrumental, restrained intro and resolved ending.',videoDuration:24,
      inputKind:'picture-structure',plan,planSha256,scoreSha256:'a'.repeat(64)},async update=>updates.push(update),scriptPath);
    assert.equal(result.candidates.length,1);assert.equal(result.structureAudit.planSha256,planSha256);
    assert.equal(result.structureAudit.audioReferenceConsumed,false);assert.equal(updates.filter(v=>v.attempted===true).length,1);
    for(const name of ['draft-song.wav','score.abc','reference.wav','upload-ack.json','generation-ack.json'])await assert.rejects(fs.access(path.join(root,name)));
  }finally{if(previous===undefined)delete process.env.MUPU_BROWSER_USE_EXE;else process.env.MUPU_BROWSER_USE_EXE=previous;}
});

test('script encoding failure is classified without a paid attempt or leaking process output',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'mupu-encoding-'));
  const scriptPath=path.join(root,'suno-browser.py');
  await fs.writeFile(scriptPath,`process.stderr.write("UnicodeEncodeError: 'utf-8' codec can't encode character: surrogates not allowed\\nprivate-log-value");process.exit(1);`);
  const updates=[];
  try {
    await assert.rejects(runSunoJob({id:randomUUID(),mode:'prompt-only',workDir:root,prompt:'纯音乐',videoDuration:24},async p=>updates.push(p),scriptPath,{env:{...process.env,MUPU_BROWSER_USE_EXE:process.execPath}}),error=>error.code==='SUNO_SCRIPT_ENCODING'&&!error.message.includes('private-log-value'));
    assert.equal(updates.length,0);
    for(const file of ['attempt-ack.json','generation-ack.json','upload-ack.json'])await assert.rejects(fs.access(path.join(root,file)));
  }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('only the exact confirmed infill style validation rejection is terminal after a click',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'mupu-infill-rejected-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const script=path.join(root,'suno-browser.py');
  await fs.writeFile(script,String.raw`
const fs=require('node:fs'),path=require('node:path');const job=JSON.parse(fs.readFileSync(process.env.MUPU_SUNO_JOB,'utf8'));
const pageError=job.prompt==='Known rejected'?'风格流派长度不能超过1000个字符':'Other transient page error';
fs.writeFileSync(path.join(job.workDir,'progress.json'),JSON.stringify({id:job.id,attempted:true,status:'failed',stage:'validation_rejected',confirmedValidationRejection:true,message:pageError,receipt:{status:'validation_rejected',pageError}}));process.exit(1);
`);
  for(const known of [true,false]){
    const workDir=path.join(root,known?'known':'other');await fs.mkdir(workDir);
    await assert.rejects(runSunoJob({id:randomUUID(),mode:'infill',workDir,prompt:known?'Known rejected':'Other error',videoDuration:65,
      continueSerialNo:'123456',baseAudioSha256:'a'.repeat(64),scoreSha256:'b'.repeat(64),startSeconds:46.5,endSeconds:58.5,
      infillLyrics:'[Instrumental Break: Orchestra]'},async()=>{},script,{env:{...process.env,MUPU_BROWSER_USE_EXE:process.execPath}}),
      error=>error.code===(known?'SUNO_INFILL_STYLE_LIMIT':'UNKNOWN_SUBMISSION')&&Boolean(error.confirmedFailure)===known);
  }
});

test('uploaded draft with a rejected generation preflight reports not submitted instead of implying inference is running', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-preflight-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'suno-browser-arrange.py'), String.raw`
const fs=require('node:fs'),path=require('node:path');
const job=JSON.parse(fs.readFileSync(process.env.MUPU_SUNO_JOB,'utf8'));
fs.writeFileSync(path.join(job.workDir,'progress.json'),JSON.stringify({id:job.id,attempted:true,
 stage:'needs_review',status:'unknown',compatibilityUploadAttempted:true,
 message:'Suno 生成按钮费用或状态与预期不一致；没有点击生成。'}));
process.exit(1);
`);
  await assert.rejects(runSunoJob({ id: randomUUID(), mode: 'arrange-draft', workDir: root,
    draftSongPath: path.join(root, 'draft.wav'), draftSha256: 'a'.repeat(64), prompt: 'Instrumental', videoDuration: 24 },
    async () => {}, path.join(root, 'suno-browser.py'), { env: { ...process.env, MUPU_BROWSER_USE_EXE: process.execPath } }), error => {
    assert.equal(error.code, 'UNKNOWN_SUBMISSION');
    assert.match(error.publicMessage, /生成前网页校验未通过，尚未提交 BGM 生成/);
    assert.match(error.publicMessage, /不要重复上传/);
    return true;
  });
  for (const file of ['generation-attempt.json', 'generation-ack.json', 'upload-ack.json']) await assert.rejects(fs.access(path.join(root, file)));
});

test('arrange draft persists each paid attempt before issuing its matching acknowledgement', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-runner-'));
  const workDir = path.join(root, randomUUID());
  await fs.mkdir(workDir);
  const scriptPath = path.join(root, 'suno-browser.py');
  const arrangePath = path.join(root, 'suno-browser-arrange.py');
  const sourcePath = path.join(workDir, 'draft-song.wav');
  await fs.writeFile(scriptPath, 'process.exit(7)');
  await fs.writeFile(sourcePath, 'draft');
  await fs.writeFile(arrangePath, String.raw`
const fs = require('node:fs');
const path = require('node:path');
const work = path.dirname(process.env.MUPU_SUNO_JOB);
const job = JSON.parse(fs.readFileSync(process.env.MUPU_SUNO_JOB, 'utf8'));
if (job.mode !== 'arrange-draft' || job.draftSongPath !== path.join(work, 'draft-song.wav') || job.draftSha256 !== 'a'.repeat(64)) process.exit(6);
const progress = path.join(work, 'progress.json');
const write = (value) => fs.writeFileSync(progress, JSON.stringify({id: job.id, attempted: true, ...value}));
fs.writeFileSync(progress, JSON.stringify({id: job.id, attempted: false, stage: 'compatibility_upload_reserved',
  compatibilityUploadAttempted: true, uploadAttemptId: 'upload-attempt-123'}));
let phase = -1;
setTimeout(() => {
  if (fs.existsSync(path.join(work, 'upload-ack.json'))) process.exit(8);
  write({stage: 'compatibility_upload_reserved', compatibilityUploadAttempted: true, uploadAttemptId: 'upload-attempt-123'});
  phase = 0;
}, 1250);
const timer = setInterval(() => {
  if (phase === 0 && fs.existsSync(path.join(work, 'upload-ack.json'))) {
    const ack = JSON.parse(fs.readFileSync(path.join(work, 'upload-ack.json'), 'utf8'));
    if (ack.id !== job.id || ack.attemptId !== 'upload-attempt-123' || ack.stage !== 'compatibility_upload') process.exit(5);
    phase = 1;
    write({stage: 'generation_reserved', generationAttempted: true, generationAttemptId: 'generation-attempt-456'});
  } else if (phase === 1 && fs.existsSync(path.join(work, 'generation-ack.json'))) {
    const ack = JSON.parse(fs.readFileSync(path.join(work, 'generation-ack.json'), 'utf8'));
    if (ack.id !== job.id || ack.attemptId !== 'generation-attempt-456' || ack.stage !== 'generation') process.exit(4);
    clearInterval(timer);
    const audio = path.join(work, 'candidate.mp3');
    fs.writeFileSync(audio, 'candidate');
    fs.writeFileSync(path.join(work, 'result.json'), JSON.stringify({candidates: [{path: audio, filename: 'candidate.mp3'}]}));
    process.exit(0);
  }
}, 50);
setTimeout(() => process.exit(3), 6500);
`);
  const previous = process.env.MUPU_BROWSER_USE_EXE;
  process.env.MUPU_BROWSER_USE_EXE = process.execPath;
  const updates = [];
  try {
    const result = await runSunoJob({ id: path.basename(workDir), mode: 'arrange-draft', workDir,
      draftSongPath: sourcePath, draftSha256: 'a'.repeat(64), prompt: 'Instrumental', videoDuration: 24 },
    async patch => { updates.push(patch); }, scriptPath);
    assert.equal(result.candidates.length, 1);
    assert.equal(updates.filter(item => item.attempted === true).length >= 2, true);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(workDir, 'upload-ack.json'), 'utf8')),
      { id: path.basename(workDir), attemptId: 'upload-attempt-123', stage: 'compatibility_upload', attempted: true });
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(workDir, 'generation-ack.json'), 'utf8')),
      { id: path.basename(workDir), attemptId: 'generation-attempt-456', stage: 'generation', attempted: true });
  } finally {
    if (previous === undefined) delete process.env.MUPU_BROWSER_USE_EXE;
    else process.env.MUPU_BROWSER_USE_EXE = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('infill mode serializes selection window, serialNo and break tag and acknowledges one paid submission', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-suno-infill-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const scriptPath = path.join(root, 'suno-browser.py');
  const id = randomUUID();
  await fs.writeFile(scriptPath, String.raw`
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const job = JSON.parse(fs.readFileSync(process.env.MUPU_SUNO_JOB, 'utf8')), work = job.workDir;
if (job.mode !== 'infill' || job.continueSerialNo !== '987654321' || job.startSeconds !== 10 || job.endSeconds !== 24 || job.infillLyrics !== '[Instrumental Break: Drum Solo]') process.exit(8);
const receipt = { id: job.id, provider: 'suno', mode: 'infill', continueSerialNo: job.continueSerialNo, startSeconds: job.startSeconds, endSeconds: job.endSeconds, generationAttemptId: crypto.randomUUID() };
receipt.wholeActions = {
  '123456781': { sourceSerialNo: '123456781', acceptedSerialNo: '987654322', status: 'completed', wholeType: 'concat' },
  '123456782': { sourceSerialNo: '123456782', acceptedSerialNo: '987654323', status: 'completed', wholeType: 'concat_infilling' },
};
fs.writeFileSync(path.join(work, 'progress.json'), JSON.stringify({ id: job.id, attempted: true, receipt }));
const timer = setInterval(() => {
  if (!fs.existsSync(path.join(work, 'attempt-ack.json'))) return;
  clearInterval(timer);
  const file0 = path.join(work, 'candidate-1.mp3'), file1 = path.join(work, 'candidate-2.mp3');
  fs.writeFileSync(file0, 'infill candidate 1');
  fs.writeFileSync(file1, 'infill candidate 2');
  fs.writeFileSync(path.join(work, 'result.json'), JSON.stringify({
    receipt,
    candidates: [
      { path: file0, filename: 'candidate-1.mp3', serialNo: '987654322', nativeWholeSong: true, sourceSerialNo: '123456781', providerType: 'concat', signedUrl: 'https://example.invalid/private?token=never-return' },
      { path: file1, filename: 'candidate-2.mp3', serialNo: '987654323', nativeWholeSong: true, sourceSerialNo: '123456782', providerType: 'concat_infilling' },
    ],
  }));
  process.exit(0);
}, 20);
setTimeout(() => process.exit(6), 5000);
`);
  const previous = process.env.MUPU_BROWSER_USE_EXE;
  process.env.MUPU_BROWSER_USE_EXE = process.execPath;
  try {
    const updates = [];
    const result = await runSunoJob({
      id,
      mode: 'infill',
      workDir: root,
      prompt: 'Instrumental battle climax with war drums, 128 BPM.',
      videoDuration: 32,
      continueSerialNo: '987654321',
      sourceJobId: '00000000-0000-4000-8000-000000000099',
      candidateIndex: 0,
      baseAudioSha256: 'c'.repeat(64),
      startSeconds: 10,
      endSeconds: 24,
      infillLyrics: '[Instrumental Break: Drum Solo]',
      sourceTitle: '三国混剪',
      scoreSha256: 'b'.repeat(64),
    }, async update => updates.push(update), scriptPath);
    assert.equal(result.candidates.length, 2);
    assert.equal(result.candidates[0].serialNo, '987654322');
    assert.equal(result.candidates[1].serialNo, '987654323');
    assert.deepEqual(result.candidates.map(({nativeWholeSong, sourceSerialNo, providerType}) => ({nativeWholeSong, sourceSerialNo, providerType})), [
      {nativeWholeSong:true, sourceSerialNo:'123456781', providerType:'concat'},
      {nativeWholeSong:true, sourceSerialNo:'123456782', providerType:'concat_infilling'},
    ]);
    assert.equal(JSON.stringify(result).includes('never-return'), false);
    assert.equal(updates.filter(v => v.attempted === true).length, 1);
    const unboundDir = path.join(root, 'unbound');
    await fs.mkdir(unboundDir);
    const unboundJob = {...JSON.parse(await fs.readFile(path.join(root, 'job-input.json'), 'utf8')), id:randomUUID(), workDir:unboundDir};
    await fs.writeFile(scriptPath, (await fs.readFile(scriptPath, 'utf8')).replace("acceptedSerialNo: '987654322'", "acceptedSerialNo: 'wrong-result'"));
    await assert.rejects(runSunoJob(unboundJob, async () => {}, scriptPath), {code:'UNKNOWN_SUBMISSION'});
  } finally {
    if (previous === undefined) delete process.env.MUPU_BROWSER_USE_EXE;
    else process.env.MUPU_BROWSER_USE_EXE = previous;
  }
});
