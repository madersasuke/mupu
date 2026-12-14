const {test}=require('node:test'),assert=require('node:assert/strict');
const {buildMusicModelGraph}=require('./music-model-graphs.cjs');
const {validateFrozenGraph}=require('./company-music-runner.cjs');
const {forNativeDuration}=require('./music-duration.cjs');
const input=duration=>({id:'11111111-1111-4111-8111-111111111111',mode:'text',videoDuration:duration,seed:42,prompt:'Pure instrumental cinematic score',
  inputKind:'picture-structure',scoreSha256:'a'.repeat(64),planSha256:'b'.repeat(64),plan:{bpm:96,cues:[{start:0,end:duration,energy:60,emotion:'solemn'}],hitPoints:[duration/2]}});
test('each native model retains its real generation limit without limiting the picture',()=>{
  for(const [provider,seconds] of [['ace-step15xl',600],['stable-audio3',285],['minimax-music3',300]]){
    for(const duration of [213,300,1800]){
      const job={...input(duration),provider},before=JSON.stringify(job),bundle=buildMusicModelGraph({provider,input:job});
      validateFrozenGraph(bundle,job);
      assert.equal(bundle.metadata.requestedVideoDuration,duration);
      assert.equal(bundle.metadata.nativeDurationLimit,seconds);
      assert.equal(JSON.stringify(job),before);
      assert.equal(bundle.referenceKind,'text-timeline');
      assert.ok(!Object.values(bundle.workflow).some(node=>node.class_type==='LoadAudio'));
    }
  }
});
test('native timeline scaling is bounded, complete and never changes the frozen picture plan',()=>{
  const source=input(300),copy=JSON.stringify(source),native=forNativeDuration(source,285);
  assert.equal(native.videoDuration,285);assert.equal(native.plan.cues[0].end,285);
  assert.equal(native.plan.hitPoints[0],142.5);assert.equal(JSON.stringify(source),copy);
  assert.equal(forNativeDuration({...source,videoDuration:Infinity},285).videoDuration,Infinity);
});

test('preview validators and ACE graphs keep the model-specific 600 and 900 second ranges',()=>{
  const limits=require('../shared/media-limits.cjs');
  const {validateInput:validateYue}=require('./yue-runner.cjs');
  const {validateInput:validateCompany}=require('./company-music-runner.cjs');
  const {createHash}=require('node:crypto'),path=require('node:path');
  assert.equal(limits.previewDurationLimit('suno'),480);
  assert.equal(limits.previewDurationLimit('yue2'),900);
  assert.equal(limits.previewDurationLimit('ace-step15xl'),600);
  for(const provider of ['stable-audio3','minimax-music3','unknown','__proto__'])assert.equal(limits.previewDurationLimit(provider),0);
  assert.ok(limits.maxReferenceBytes>=44+900*44100*2*2);
  assert.ok(limits.maxGeneratedAudioBytes>=900*48000*2*3);
  const scoreAbc='X:1\nK:C\nCDEF|',abcSha256=createHash('sha256').update(scoreAbc).digest('hex');
  const workDir=path.resolve('qa-output','preview-validator-fixture');
  const guided={...input(900),mode:'score',workDir,scoreAbc,abcSha256};
  assert.equal(validateYue(guided).videoDuration,900);
  assert.throws(()=>validateYue({...guided,videoDuration:900.001}));
  const ace={...guided,provider:'ace-step15xl',mode:'reference',videoDuration:600,plan:input(600).plan,
    draftSha256:'c'.repeat(64),draftSongPath:path.join(workDir,'draft-song.wav')};
  assert.equal(validateCompany(ace).videoDuration,600);
  assert.throws(()=>validateCompany({...ace,videoDuration:600.001}));
  const bundle=buildMusicModelGraph({provider:'ace-step15xl',input:ace,uploadedAudio:{name:`mupu_cover_${ace.id}_${ace.draftSha256}.wav`,type:'input',subfolder:''}});
  assert.equal(bundle.workflow['4'].inputs.duration,600);
});
