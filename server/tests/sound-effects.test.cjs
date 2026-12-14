const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {configureSoundEffects,scan,search,handleLibrary,musicFile,status}=require('../src/sound-library.cjs');
const {inputOf,checkedPlan,prompt}=require('../src/sound-plan.cjs');
const root=path.resolve(require('node:os').tmpdir());
test('sound library indexes real assets, excludes songs, supports Range and refuses changed or escaped files',async t=>{
  const folder=await fs.mkdtemp(path.join(root,'sfx-library-'));assert.ok(path.relative(root,folder).startsWith('sfx-library-'));t.after(()=>fs.rm(folder,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
  const source=path.join(folder,'source'),state=path.join(folder,'index');await fs.mkdir(path.join(source,'动作'),{recursive:true});await fs.mkdir(path.join(source,'音乐库_01'),{recursive:true});
  const sound=path.join(source,'动作','Sword Metal Hit.wav');await fs.writeFile(sound,Buffer.from('0123456789'));await fs.writeFile(path.join(source,'音乐库_01/song.mp3'),'song');
  await configureSoundEffects({root:source,dataRoot:state});const result=await scan();assert.equal(result.count,1);
  const candidates=search({eventId:'sword',limit:4});assert.equal(candidates.length,1);assert.equal(candidates[0].listeningVerified,false);assert.equal(candidates[0].name,'Sword Metal Hit.wav');assert.equal(search({eventId:'horse'}).length,0);
  const url='http://127.0.0.1:1'+candidates[0].url,response=await handleLibrary(new Request(url,{headers:{Range:'bytes=3-5'}}),new URL(url).pathname);assert.equal(response.status,206);assert.equal(await response.text(),'345');
  assert.equal((await handleLibrary(new Request(url,{headers:{Range:'bytes=99-105'}}),new URL(url).pathname)).status,416);
  await fs.writeFile(sound,'different content');assert.equal((await handleLibrary(new Request(url),new URL(url).pathname)).status,409);
  assert.ok(musicFile('Adldrlrq/音乐库_01/song.mp3'));assert.equal(musicFile('Adldrlrq/Brandon Li旅拍音乐 JR转场音效包/whoosh.wav'),false);
});
test('sound search rejects musical running and non-contact metal effects; linked directories stay outside the index',async t=>{
  const folder=await fs.mkdtemp(path.join(root,'sfx-library-'));assert.ok(path.relative(root,folder).startsWith('sfx-library-'));t.after(()=>fs.rm(folder,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
  const source=path.join(folder,'source'),outside=path.join(folder,'outside');await fs.mkdir(source);await fs.mkdir(outside);
  for(const name of ['Running Bass.wav','Running (Percussion).wav','Metal Swish.wav','SWORD01.WAV','Footsteps Stone.wav'])await fs.writeFile(path.join(source,name),'test');
  await fs.writeFile(path.join(outside,'Horse.wav'),'outside');await fs.symlink(outside,path.join(source,'linked'),process.platform==='win32'?'junction':'dir');
  await configureSoundEffects({root:source,dataRoot:path.join(folder,'index')});assert.equal((await scan()).count,5);
  assert.deepEqual(search({eventId:'footstep'}).map(item=>item.name),['Footsteps Stone.wav']);assert.equal(search({eventId:'metal'}).length,0);assert.equal(search({eventId:'sword'})[0].name,'SWORD01.WAV');assert.equal(search({eventId:'horse'}).length,0);
});
test('specific sound intent excludes neighs, engine rooms, furniture impacts and orchestral risers',async t=>{
  const folder=await fs.mkdtemp(path.join(root,'sfx-library-'));assert.ok(path.relative(root,folder).startsWith('sfx-library-'));t.after(()=>fs.rm(folder,{recursive:true,force:true,maxRetries:3,retryDelay:100}));const source=path.join(folder,'source');await fs.mkdir(source);
  for(const name of ['马叫.mp3','马跑马鸣声.wav','Hoof Dirt.wav','Engine room.wav','Wooden Roomtone.wav','LeatherCouchCusionImpact.wav','PorcelainPlatesInClothBag.wav','翻衣服抖床单之类声.wav','Future World Music Orchestra Rise.mp3','Noise Riser.wav','Sword Clash.wav','Blade Swish.wav'])await fs.writeFile(path.join(source,name),'test');
  await configureSoundEffects({root:source,dataRoot:path.join(folder,'index')});await scan();
  for(const [eventId,query,expected] of [['horse','horse gallop dirt hoofbeats','Hoof Dirt.wav'],['room','wooden hall quiet room tone','Wooden Roomtone.wav'],['cloth','heavy cape flutter','翻衣服抖床单之类声.wav'],['riser','filtered noise rise','Noise Riser.wav'],['sword','sword swing air swish','Blade Swish.wav']])assert.deepEqual(search({eventId,query,context:'古代三国战场'}).map(item=>item.name),[expected]);
});
const input=()=>inputOf({duration:300,videoSha256:'a'.repeat(64),frameTimes:[0,1,2,299.9],character:'balanced',imageDataUrl:'data:image/jpeg;base64,'+Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(100)]).toString('base64')});
const plan=()=>({brief:'城墙上蓄势，随后刀剑碰撞，留出对白空间。',visualStyle:'古代战场',uncertainties:[],omittedLayers:[{layer:'environment',reason:'缺少空间声源证据。'}],cues:[{eventId:'sword',start:.5,end:2,anchorTime:1,frameIndices:[1],query:'sword metal clash',description:'可见兵器接触，建议使用短金属碰撞。',confidence:.8,distance:'near',placement:'attack',priority:3}]});
test('sound plan binds actual frame times and video fingerprint without claiming listening or precise synchronization',()=>{
  const request=input();assert.ok(request);const result=checkedPlan(plan(),request);assert.equal(result.videoSha256,'a'.repeat(64));assert.equal(result.duration,300);assert.equal(result.cues[0].layer,'action');assert.equal(result.cues[0].timingUncertaintySeconds,.5);assert.equal(result.listeningVerified,false);assert.equal(result.synchronizationVerified,false);assert.match(prompt(request),/不重剪视频/);
  const weak=plan();weak.cues[0].confidence=.4;assert.equal(checkedPlan(weak,request).cues[0].enabled,false);
  const forged=plan();forged.cues[0].anchorTime=100;forged.cues[0].end=101;assert.throws(()=>checkedPlan(forged,request));
  const wrong=plan();wrong.cues[0].frameIndices=[35];assert.throws(()=>checkedPlan(wrong,request));
  assert.equal(inputOf({duration:Infinity}),null);
});


test('public sound-library default is unconfigured and never probes a filesystem or share',async t=>{
  const folder=await fs.mkdtemp(path.join(root,'sfx-unconfigured-'));t.after(()=>fs.rm(folder,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
  await configureSoundEffects({dataRoot:folder,chooseFolder:async()=>null});
  const originalStat=fs.stat,probes=[];fs.stat=async value=>{probes.push(value);throw Error('Unexpected directory probe');};
  try{const current=await status();assert.equal(current.root,'');assert.equal(current.configured,false);assert.equal(current.available,false);assert.equal(current.folderPickerAvailable,true);assert.deepEqual(probes,[]);await assert.rejects(scan(),/先选择/);}finally{fs.stat=originalStat;}
});
