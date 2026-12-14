import test from 'node:test';
import assert from 'node:assert/strict';
import {makeSyntheticMusicProject} from '../tests/fixtures/synthetic-music-project.mjs';
import {createHash} from 'node:crypto';
import {sunoPromptContext,prepareSunoStylePrompt,readPreparedSunoPrompt} from './suno-style-prompt.ts';
const project=makeSyntheticMusicProject();
const hash=value=>createHash('sha256').update(value).digest('hex');
test('full existing musical plan crosses the compiler boundary and unchanged regenerations reuse exact verified text',async()=>{
  const oldFetch=globalThis.fetch,oldStorage=globalThis.localStorage,storage=new Map();let requests=0;
  const p={...project,id:'full-style-test',name:'PRIVATE_PROJECT_NAME',videoName:'PRIVATE_VIDEO',sourceSummary:'PRIVATE_VISUAL_REPORT',brief:'中文完整编配思路与收尾。'.repeat(500),styleNote:'最终风格补充。'.repeat(200)};
  let expected=p;
  globalThis.localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)};
  globalThis.fetch=async(url,options)=>{assert.equal(url,'/api/music/suno-style');requests++;
    const value=JSON.parse(options.body);assert.equal(value.brief,expected.brief);assert.equal(value.userDirection,expected.styleNote);assert.deepEqual(value.cues.map(c=>c.description),p.cues.map(c=>c.description));
    for(const privateText of [p.name,p.videoName,p.sourceSummary])assert.ok(!options.body.includes(privateText));
    const stylePrompt='Complete final musical instructions. '.repeat(400)+requests;
    return Response.json({version:1,contextSha256:hash(options.body),stylePrompt,promptSha256:hash(stylePrompt)});
  };
  try{
    const full=await prepareSunoStylePrompt(p,'arrange-draft');assert.ok(full.length>8000);
    assert.equal(await prepareSunoStylePrompt(p,'arrange-draft'),full);assert.equal(readPreparedSunoPrompt(p,'arrange-draft'),full);assert.equal(requests,1);
    expected={...p,styleNote:p.styleNote+'改用低音弦乐'};
    assert.notEqual(await prepareSunoStylePrompt(expected,'arrange-draft'),full);assert.equal(requests,2);
    const referenced={...expected,musicReference:{...project.musicReference,brightness:'warm',rhythmicDensity:'sparse',dynamicRangeDb:14}};
    assert.notDeepEqual(sunoPromptContext(expected,'arrange-draft'),sunoPromptContext(referenced,'arrange-draft'));
    await prepareSunoStylePrompt(referenced,'arrange-draft');assert.equal(requests,3);
    await prepareSunoStylePrompt({...referenced,musicReference:{...referenced.musicReference,brightness:'bright'}},'arrange-draft');assert.equal(requests,4);
    await prepareSunoStylePrompt(expected,'arrange-draft');assert.equal(requests,5);
    const dynamics=sunoPromptContext(expected,'arrange-draft');
    assert.deepEqual(dynamics.hitPoints,expected.hitPoints);assert.equal(dynamics.intensity,expected.intensity);
    assert.deepEqual(dynamics.sourceDynamics.points,expected.motionGuide.points);
    await prepareSunoStylePrompt({...expected,hitPoints:[...expected.hitPoints,expected.duration-.2]},'arrange-draft');assert.equal(requests,6);
    const changed=structuredClone(expected);changed.motionGuide.points[0].energy=changed.motionGuide.points[0].energy===.4?.6:.4;
    await prepareSunoStylePrompt(changed,'arrange-draft');assert.equal(requests,7);
    assert.equal(readPreparedSunoPrompt(p,'text'),undefined);
    assert.equal(sunoPromptContext(p,'text').mode,'text');
  }finally{globalThis.fetch=oldFetch;globalThis.localStorage=oldStorage;}
});
test('compiler refuses mismatched response text before any generation submission',async()=>{
  const oldFetch=globalThis.fetch;globalThis.fetch=async()=>Response.json({version:1,contextSha256:'a'.repeat(64),stylePrompt:'wrong text',promptSha256:'b'.repeat(64)});
  try{await assert.rejects(()=>prepareSunoStylePrompt({...project,id:'bad-full-style'},'text'),/无法核对/);}finally{globalThis.fetch=oldFetch;}
});
