import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyPreviewDynamics, validatePreviewDynamics } from './preview-dynamics.ts';

class AudioData {
  constructor({length, numberOfChannels, sampleRate}) {
    Object.assign(this,{length,numberOfChannels,sampleRate,duration:length/sampleRate});
    this.channels=Array.from({length:numberOfChannels},()=>new Float32Array(length));
  }
  getChannelData(channel) { return this.channels[channel]; }
}
globalThis.AudioBuffer=AudioData;
const make=(frequency,amplitude)=>{
  const buffer=new AudioData({length:48000*8,numberOfChannels:2,sampleRate:48000});
  for(let frame=0;frame<buffer.length;frame++) {
    const t=frame/buffer.sampleRate;
    buffer.channels[0][frame]=amplitude(t)*Math.sin(2*Math.PI*frequency*t);
    buffer.channels[1][frame]=-.5*buffer.channels[0][frame];
  }
  return buffer;
};
const binding={previewSha256:'a'.repeat(64),originalAudioSha256:'b'.repeat(64),bpm:75};
test('dynamic mixing preserves native pitches, stereo and original audio without adding preview samples',()=>{
  const native=make(440,()=>.25), preview=make(1760,t=>t<4?.1:.5), before=native.channels[0].slice();
  const {buffer,report}=applyPreviewDynamics(native,preview,binding);
  assert.deepEqual(native.channels[0],before);
  assert.equal(buffer.length,native.length);assert.equal(buffer.sampleRate,native.sampleRate);
  let crossings=0,peak=0;
  for(let i=1;i<buffer.length;i++) {
    if(buffer.channels[0][i]>=0&&buffer.channels[0][i-1]<0)crossings++;
    assert.ok(Math.abs(buffer.channels[1][i]+.5*buffer.channels[0][i])<1e-7);
    peak=Math.max(peak,Math.abs(buffer.channels[0][i]));
  }
  assert.ok(Math.abs(crossings/8-440)<.2);assert.ok(peak<=.98);
  assert.ok(Math.abs(buffer.channels[0][6*48000+27])>Math.abs(buffer.channels[0][2*48000+27])*1.8);
  assert.equal(report.sourceSamplesMixed,false);assert.deepEqual(validatePreviewDynamics(report),report);
  assert.equal(validatePreviewDynamics({...report,listeningVerified:true}),undefined);
  const imported={...report};Object.defineProperty(imported,'method',{get(){throw Error('must not execute');}});
  assert.equal(validatePreviewDynamics(imported),undefined);
});
test('preview cannot fill absent music and invalid bindings or samples stop processing',()=>{
  const silent=make(440,()=>0),preview=make(1760,()=>.5);
  assert.ok(applyPreviewDynamics(silent,preview,binding).buffer.channels.every(channel=>channel.every(value=>value===0)));
  assert.throws(()=>applyPreviewDynamics(silent,preview,{...binding,previewSha256:'wrong'}));
  preview.channels[0][100]=NaN;
  assert.throws(()=>applyPreviewDynamics(silent,preview,binding),/无效采样/);
});
