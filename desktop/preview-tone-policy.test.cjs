'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildMusicModelGraph}=require('./music-model-graphs.cjs');
const input={id:'52d562b9-b547-4627-81dc-c22e427cd923',mode:'reference',draftSha256:'a'.repeat(64),videoDuration:24,seed:42,
  prompt:'Dark instrumental battlefield score, low strings, erhu ensemble and battle drums.',plan:{bpm:80,keyscale:'D minor',timesignature:'4'}};
test('preview composition must not be used as raw timbre conditioning or initial audio',()=>{
  const uploadedAudio={name:`mupu_cover_${input.id}_${input.draftSha256}.wav`,type:'input',subfolder:''};
  const bundle=buildMusicModelGraph({provider:'ace-step15xl',input,uploadedAudio});
  assert.equal(bundle.metadata.audioReferenceConsumed,true);
  assert.equal(bundle.metadata.sourceInitialized,false,'raw preview initialization retains synthetic timbre');
  assert.equal(bundle.metadata.timbreReferenceConsumed,false,'preview must not set global acoustic style');
  assert.ok(!Object.values(bundle.workflow).some(n=>['ReferenceTimbreAudio','MupuAcePictureControl'].includes(n.class_type)));
  const sampler=bundle.workflow['7'];
  assert.notDeepEqual(sampler.inputs.latent_image,sampler.inputs.source_latent);
  assert.deepEqual(sampler.inputs.source_latent,['21',0]);
  assert.equal(bundle.workflow['21'].class_type,'VAEEncodeAudio');
  assert.equal(bundle.workflow['4'].inputs.generate_audio_codes,false);
});
