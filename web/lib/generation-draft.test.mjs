import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { reuseOrPrepareGenerationDraft } from './generation-draft.ts';
import { prepareYueCoverDraft } from './yue-cover-draft.ts';
import { scoreInputSnapshot, scoreSnapshotSha256 } from './score-input.ts';

const project = { id:'same-film', videoSha256:'b'.repeat(64), duration:4, bpm:96, style:'guofeng', intensity:65,
  fadeIn:.6, fadeOut:1, brief:'Instrumental battle', cues:[{id:'A01',start:0,end:4,label:'Battle',emotion:'urgent',energy:70,description:''}],
  hitPoints:[2], motionGuide:{version:1,sourceSha256:'a'.repeat(64),videoDuration:4,intervalSeconds:.25,
    points:Array.from({length:16},(_,i)=>({time:i/4,energy:.5}))} };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function render(options) {
  const sampleRate=44100, length=Math.ceil(options.duration*sampleRate), data=new Float32Array(length).fill(.1);
  return {sampleRate,numberOfChannels:2,length,duration:length/sampleRate,getChannelData:()=>data};
}

test('new songs render once; another model or generation seed reuses exact draft and source score', async () => {
  let renders=0, saved;
  const prepare=(p,seed,progress)=>prepareYueCoverDraft(p,seed,progress,async options=>{renders++;return render(options);});
  const fetcher=async url=>{
    if(url.includes('/draft?'))throw Error('wrong route');
    if(url.startsWith('/api/music/drafts?'))return saved ? Response.json(saved) : new Response(null,{status:404});
    return new Response(first.blob);
  };
  const first=await reuseOrPrepareGenerationDraft(project,42,undefined,{prepare,fetcher});
  saved={jobId:'11111111-1111-4111-8111-111111111111',projectId:project.id,videoDuration:4,
    scoreSha256:await scoreSnapshotSha256(scoreInputSnapshot(project)),draftSha256:first.draftSha256,
    draftSeed:42,scoreAbc:first.score.abc,abcSha256:sha(first.score.abc)};
  for(const seed of [100,200,300]) {
    const next=await reuseOrPrepareGenerationDraft(project,seed,undefined,{prepare,fetcher});
    assert.equal(next.reused,true);assert.equal(next.draftSeed,42);
    assert.equal(next.draftSha256,first.draftSha256);assert.equal(next.score.abc,first.score.abc);
    assert.deepEqual(await next.blob.arrayBuffer(),await first.blob.arrayBuffer());
  }
  assert.equal(renders,1);
});

test('video, timing and style changes require a distinct draft identity; mix volume does not', async () => {
  const base=await scoreSnapshotSha256(scoreInputSnapshot(project));
  for(const patch of [{videoSha256:'c'.repeat(64)},{bpm:120},{style:'epic'},{hitPoints:[1,3]},{duration:5}])
    assert.notEqual(await scoreSnapshotSha256(scoreInputSnapshot({...project,...patch})),base);
  assert.equal(await scoreSnapshotSha256(scoreInputSnapshot({...project,musicVolume:30,originalVolume:15})),base);
});

test('failed lookup and corrupt or mismatched cached bytes never silently regenerate or submit', async () => {
  let renders=0;
  const prepare=async()=>{renders++;throw Error('must not render');};
  await assert.rejects(reuseOrPrepareGenerationDraft(project,42,undefined,{prepare,fetcher:async()=>new Response(null,{status:500})}),/核对原草稿/);
  const meta={jobId:'11111111-1111-4111-8111-111111111111',projectId:project.id,videoDuration:4,draftSeed:42,
    scoreSha256:await scoreSnapshotSha256(scoreInputSnapshot(project)),draftSha256:'a'.repeat(64)};
  await assert.rejects(reuseOrPrepareGenerationDraft(project,43,undefined,{prepare,fetcher:async url=>url.includes('?')?Response.json(meta):new Response('corrupt')}),/校验失败/);
  await assert.rejects(reuseOrPrepareGenerationDraft(project,43,undefined,{prepare,fetcher:async()=>Response.json({...meta,projectId:'another-film'})}),/不匹配/);
  assert.equal(renders,0);
});
