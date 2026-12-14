'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildMusicModelGraph } = require('./music-model-graphs.cjs');
const input = { id: '52d562b9-b547-4627-81dc-c22e427cd923', mode: 'reference', draftSha256: 'a'.repeat(64),
  videoDuration: 24, seed: 42, prompt: 'Grave Chinese historical instrumental, bowed strings and restrained battle drums.',
  plan: { bpm: 80, keyscale: 'D minor', timesignature: '4' } };
const uploadedAudio = { name: `mupu_cover_${input.id}_${input.draftSha256}.wav`, subfolder: '', type: 'input' };
for (const provider of ['ace-step15xl','stable-audio3']) {
  test(`${provider}: guided generation connects the exact uploaded preview to the saved audio`, () => {
    const bundle = buildMusicModelGraph({ provider, input, uploadedAudio }), graph = bundle.workflow;
    assert.equal(bundle.referenceKind, 'audio-cover');
    assert.equal(bundle.metadata.audioReferenceConsumed, true);
    const byType = type => Object.entries(graph).filter(([,node])=>node.class_type===type);
    assert.equal(byType('LoadAudio').length, 1);
    const [sourceId,source] = byType('LoadAudio')[0];
    assert.equal(source.inputs.audio, uploadedAudio.name);
    const [encodeId,encode] = byType('VAEEncodeAudio')[0];
    assert.deepEqual(encode.inputs.audio, [sourceId,0]);
    const visited = new Set();
    const walk = id => { if(visited.has(id))return; visited.add(id); for(const value of Object.values(graph[id]?.inputs||{})) {
      if(Array.isArray(value)&&value.length===2&&typeof value[0]==='string'&&Number.isInteger(value[1]))walk(value[0]);
    }};
    walk(bundle.outputNodeId);
    assert.ok(visited.has(encodeId), 'the audio reference must reach SaveAudio');
    assert.equal(bundle.metadata.draftSha256, input.draftSha256);
    const sampler=graph[provider==='ace-step15xl'?'7':'10'];
    if(provider==='ace-step15xl') {
      assert.deepEqual(sampler.inputs.source_latent,[encodeId,0]);
      assert.notDeepEqual(sampler.inputs.latent_image,[encodeId,0]);
      assert.equal(bundle.metadata.sourceInitialized,false);
      assert.equal(bundle.metadata.timbreReferenceConsumed,false);
      assert.equal(graph['4'].inputs.generate_audio_codes,false);
      assert.equal(graph['4'].inputs.lyrics,'[Instrumental]');
    } else {
      assert.ok(sampler.inputs.denoise>0&&sampler.inputs.denoise<1);
      assert.deepEqual(sampler.inputs.latent_image,[encodeId,0]);
      assert.match(graph['3'].inputs.text,/Instrumental only; no voices/);
    }
  });
  test(`${provider}: missing or changed preview cannot silently become text generation`, () => {
    for(const receipt of [undefined,{...uploadedAudio,name:'another.wav'}]) assert.throws(()=>buildMusicModelGraph({provider,input,uploadedAudio:receipt}));
  });
  test(`${provider}: picture-structure generation does not consume any preview`, () => {
    const bundle=buildMusicModelGraph({provider,input:{...input,mode:'text'},uploadedAudio});
    assert.equal(bundle.referenceKind,'text-timeline');
    assert.equal(bundle.metadata.audioReferenceConsumed,false);
    assert.ok(Object.values(bundle.workflow).every(n=>n.class_type!=='LoadAudio'));
  });
}
