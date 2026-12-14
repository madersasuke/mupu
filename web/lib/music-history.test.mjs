import assert from 'node:assert/strict';
import test from 'node:test';
import { generationRouteFromMode, isModelGeneratedMusic, revisionGenerationRoute, revisionMethodLabel, selectVisibleRevision } from './music-history.ts';
import { validateAudioRevision, validateRevisionHistory } from './audio-revisions.ts';
import { validateProject } from './projects.ts';
import { suggestLibraryQuery } from './music-library.ts';

const meta = n => ({ id:`${String(n).padStart(8,'0')}-1111-4111-8111-111111111111`, title:`版本 ${n}`, kind:'纯音乐',
  created:'2026-10-28T00:00:00.000Z', fingerprint:'{"duration":60}', audioSha256:'a'.repeat(64),
  generationSource:{provider:'suno',jobId:'11111111-1111-4111-8111-111111111111',candidateIndex:0} });

test('completed native modes distinguish all direct and guided providers', () => {
  assert.equal(generationRouteFromMode('text'),'structure-original');
  for(const mode of ['score','reference','arrange-draft','prompt-only'])assert.equal(generationRouteFromMode(mode),'guided-draft');
  assert.equal(generationRouteFromMode(undefined),undefined);
  assert.equal(generationRouteFromMode('unknown'),undefined);
});

test('each saved version keeps its own route across mixed histories and changed project settings', () => {
  const direct={...meta(1),generationRoute:'structure-original'};
  const guided={...meta(2),generationRoute:'guided-draft'};
  assert.deepEqual(validateRevisionHistory([direct,guided]),[direct,guided]);
  assert.equal(revisionMethodLabel(direct),'基于画面结构生成');
  assert.equal(revisionMethodLabel(guided),'根据音乐预演生成');
  assert.equal(validateAudioRevision({...direct,generationRoute:'cover'}),undefined);
  assert.equal(revisionGenerationRoute({...meta(3),fingerprint:'{"duration":60,"generationRoute":"structure-original"}'}),'structure-original');
  assert.equal(revisionGenerationRoute(meta(4)),'guided-draft');
  assert.equal(revisionMethodLabel({...meta(5),fingerprint:'legacy-unrecorded'}),'生成方式未记录');
  const imported={...meta(6),kind:'导入音轨',generationSource:undefined,fingerprint:direct.fingerprint};
  assert.equal(revisionMethodLabel(imported),'导入音轨');
  assert.equal(revisionMethodLabel({...imported,fingerprint:'{"duration":60,"generationRoute":"structure-original"}'}),'导入音轨');
  assert.equal(isModelGeneratedMusic(direct),true);
  assert.equal(isModelGeneratedMusic(guided),true);
  assert.equal(isModelGeneratedMusic(imported),false);
  assert.equal(isModelGeneratedMusic({...direct,kind:'已有 BGM · 画面适配'}),false);
  assert.equal(isModelGeneratedMusic({...direct,librarySource:{}}),false);
  assert.equal(isModelGeneratedMusic(undefined),false);
});

test('removing the active song falls back to usable music, preserves source ancestry, and supports undo', () => {
  const raw={...meta(1),generationSource:{...meta(1).generationSource,unprocessed:true},deletedAt:'2026-10-28T01:00:00.000Z'};
  const first=meta(2),last={...meta(3),deletedAt:raw.deletedAt};
  const history=[raw,first,last];
  assert.ok(validateRevisionHistory(history));
  assert.equal(selectVisibleRevision(history,last.id)?.id,first.id);
  assert.equal(selectVisibleRevision([raw,last],last.id),undefined);
  assert.equal(selectVisibleRevision([raw,{...last,deletedAt:undefined}],last.id)?.id,last.id);
  assert.equal(selectVisibleRevision([first,meta(4)],first.id)?.id,first.id,'deleting an inactive song does not change the current song');
  assert.equal(validateAudioRevision({...first,deletedAt:'yesterday'}),undefined);
  assert.equal(selectVisibleRevision([]),undefined);
});

test('both scoring modes retain either workflow while library searches receive musical moods only', () => {
  const base={version:1,name:'private title',duration:60,style:'epic',cues:[{start:0,end:60,energy:50,emotion:'private plot'}],hitPoints:[]};
  for(const scoringMode of ['standard','narrative'])for(const musicWorkflow of ['model-generation','library-edit']){
    assert.equal(validateProject({...base,scoringMode,musicWorkflow}).musicWorkflow,musicWorkflow);
  }
  const query=suggestLibraryQuery({...base,scoringMode:'narrative',summary:'private summary',cues:[
    {narrative:{mood:'joyful'}},{narrative:{mood:'suspenseful'}},{narrative:{mood:'heroic'}},{narrative:{mood:'resolved'}}]});
  assert.match(query,/hopeful.*suspense.*heroic.*resolved/);
  assert.doesNotMatch(query,/private/);
  assert.throws(()=>validateProject({...base,musicWorkflow:'cover'}),/制作方式/);
});
