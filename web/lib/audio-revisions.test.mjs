import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validateAudioRevision, validateRevisionHistory, retainAudioRevisionHistory,
  putAudioRevision, listAudioRevisions, reviewAfterRegionReplacement, seamReviewForRevision,
} from './audio-revisions.ts';

const id = number => `${number.toString(16).padStart(8, '0')}-1111-4111-8111-111111111111`;
const hash = character => character.repeat(64);

function source() {
  return {
    provider: 'yue2', jobId: id(123), candidateIndex: 1, scoreAbc: 'X:1\nT:Original\nM:4/4\nL:1/8\nK:C\nCDEF GABc|',
    abcSha256: hash('a'), stylePrompt: 'Instrumental piano, restrained dynamics, continuous melody.',
    seed: 2_147_483_647, scoreDurationSeconds: 24, audioDurationSeconds: 24,
  };
}

function regionReport() {
  return {
    requestedStartSeconds: 6, requestedEndSeconds: 10,
    startFrame: 48_000, endFrameExclusive: 80_000, regionFrames: 32_000,
    sampleRate: 8_000, outputFrames: 192_000, outputChannels: 2, fadeFrames: 320,
    replacementSampleRate: 44_100, replacementDurationSeconds: 4,
    durationDeltaSeconds: 0, channelMapping: 'identity', outsideSelectionPreserved: true,
    originalUnchanged: true, limitations: ['请试听修改段落的旋律衔接。'],
  };
}

function revision(number = 1, parentId) {
  return {
    id: id(number), ...(parentId ? { parentId } : {}), title: number === 1 ? '原版' : `修改 ${number - 1}`,
    kind: 'yue2', created: '2026-10-21T08:00:00.000Z', fingerprint: '{"duration":24,"style":"epic"}',
    audioSha256: hash('b'), scoreSource: source(),
    ...(parentId ? { edit: {
      startSeconds: 6, endSeconds: 10, instruction: '减轻鼓点，保留钢琴旋律。', requestId: id(number + 10_000),
      summary: '选区减少鼓点密度，保持速度。', report: regionReport(),
    } } : {}),
  };
}

function chain(count) {
  return Array.from({ length: count }, (_, index) => revision(index + 1, index ? id(index) : undefined));
}
test('history keeps every valid version beyond 1024 and preserves complete long style and edit text',()=>{
  const revisions=chain(1030);
  revisions[0].scoreSource.stylePrompt='Complete musical style and coherent ensemble. '.repeat(300);
  revisions[1].edit.instruction='保留旋律，只改变选区的和声与配器层次。'.repeat(300);
  const retained=retainAudioRevisionHistory(revisions,id(1));
  assert.equal(retained.length,1030);assert.equal(validateRevisionHistory(revisions).length,1030);
  assert.equal(retained[0].scoreSource.stylePrompt,revisions[0].scoreSource.stylePrompt);
  assert.equal(retained[1].edit.instruction,revisions[1].edit.instruction);
});

test('round-trips supported provenance and edit metadata using independent sanitized objects', () => {
  const input = revision(2, id(1));
  const parsed = validateAudioRevision(input);
  assert.deepEqual(parsed, input);
  assert.notEqual(parsed, input);
  assert.notEqual(parsed.scoreSource, input.scoreSource);
  assert.notEqual(parsed.edit.report, input.edit.report);
  assert.notEqual(parsed.edit.report.limitations, input.edit.report.limitations);
  parsed.edit.report.limitations.push('new');
  assert.equal(input.edit.report.limitations.length, 1);
  const uppercase = revision();
  uppercase.id = 'ABCDEFAB-1111-4111-8111-ABCDEFABCDEF';
  uppercase.audioSha256 = hash('A');
  uppercase.rootId = uppercase.id;
  uppercase.scoreSource.jobId = uppercase.id;
  uppercase.created = '2026-10-21T08:00:00Z';
  const normalized = validateAudioRevision(uppercase);
  assert.equal(normalized.id, uppercase.id.toLowerCase());
  assert.equal(normalized.audioSha256, hash('a'));
  assert.equal(normalized.rootId, uppercase.id.toLowerCase());
  assert.equal(normalized.scoreSource.jobId, uppercase.id.toLowerCase());
  assert.equal(normalized.created, '2026-10-21T08:00:00.000Z');
});

test('preview dynamics retain original-song ancestry and cannot claim listening approval', () => {
  const original={...revision(),generationRoute:'guided-draft',generationSource:{provider:'ace-step15xl',jobId:id(123),candidateIndex:0,unprocessed:true}};
  const mixed={...revision(2),parentId:original.id,generationRoute:'guided-draft',generationSource:{provider:'ace-step15xl',jobId:id(123),candidateIndex:0},
    previewDynamics:{method:'preview-rms-gain-v1',previewSha256:hash('a'),originalAudioSha256:original.audioSha256,
      gainLimitDb:6,minGainDb:-6,maxGainDb:3,peakScale:1,smoothingSeconds:.8,sourceSamplesMixed:false,listeningVerified:false}};
  assert.deepEqual(validateAudioRevision(mixed),mixed);
  assert.ok(validateRevisionHistory([original,mixed]));
  assert.equal(validateAudioRevision({...mixed,previewDynamics:{...mixed.previewDynamics,listeningVerified:true}}),undefined);
  assert.equal(validateAudioRevision({...mixed,generationSource:{...mixed.generationSource,provider:'stable-audio3'}}),undefined);
  assert.equal(validateAudioRevision({...mixed,generationRoute:'structure-original'}),undefined);
  assert.equal(validateRevisionHistory([original,{...mixed,previewDynamics:{...mixed.previewDynamics,originalAudioSha256:hash('c')}}]),undefined);
});

test('strips unknown nested fields and never invokes imported accessors', () => {
  const input = revision(2, id(1));
  input.authorization = 'do not persist';
  input.scoreSource.apiKey = 'do not persist';
  input.edit.rawResponse = 'do not persist';
  input.edit.report.extraBytes = new Uint8Array(10);
  const parsed = validateAudioRevision(input);
  assert.equal('authorization' in parsed, false);
  assert.equal('apiKey' in parsed.scoreSource, false);
  assert.equal('rawResponse' in parsed.edit, false);
  assert.equal('extraBytes' in parsed.edit.report, false);
  const accessor = revision();
  Object.defineProperty(accessor, 'title', { get() { throw new Error('getter must not execute'); } });
  assert.equal(validateAudioRevision(accessor), undefined);
  const poisoned = JSON.parse(JSON.stringify({ ...revision(), __proto__: undefined }));
  Object.defineProperty(poisoned, '__proto__', { enumerable: true, value: { leaked: true } });
  const safe = validateAudioRevision(poisoned);
  assert.equal('leaked' in safe, false);
  assert.equal(Object.hasOwn(safe, '__proto__'), false);
});

test('rejects unsafe identifiers, dates, hashes, durations and malformed optional provenance', () => {
  for (const change of [
    { id: '../project' }, { parentId: id(1) }, { rootId: '../song' }, { audioSha256: 'not-a-hash' },
    { created: '08:00' }, { created: '2026-02-30T08:00:00.000Z' },
    { title: '' }, { kind: 'x'.repeat(81) }, { fingerprint: 'bad\u0000snapshot' },
    { scoreSource: null }, { edit: null },
  ]) assert.equal(validateAudioRevision({ ...revision(), ...change }), undefined, JSON.stringify(change));
  for (const change of [
    { provider: 'suno' }, { candidateIndex: 2 }, { jobId: 'not-a-job' }, { seed: -1 }, { seed: 2_147_483_648 },
    { seed: 0.5 }, { abcSha256: 'bad' }, { scoreDurationSeconds: 0 }, { scoreDurationSeconds: Infinity },
    { audioDurationSeconds: Infinity }, { stylePrompt: '' }, { scoreAbc: 'X:1\u0000bad' },
  ]) assert.equal(validateAudioRevision({ ...revision(), scoreSource: { ...source(), ...change } }), undefined, JSON.stringify(change));
  const manual = revision();
  delete manual.scoreSource;
  assert.ok(validateAudioRevision(manual), 'an imported root may have no generation provenance');
  assert.equal(validateAudioRevision(Object.create({ ...revision() })), undefined);
  assert.equal(validateAudioRevision(null), undefined);
});

test('enforces the 256 KiB UTF-8 score and fingerprint limits rather than just character count', () => {
  const input = revision();
  input.scoreSource.scoreAbc = 'a'.repeat(256 * 1024);
  assert.ok(validateAudioRevision(input));
  input.scoreSource.scoreAbc += 'a';
  assert.equal(validateAudioRevision(input), undefined);
  input.scoreSource.scoreAbc = '乐'.repeat(90_000);
  assert.ok(input.scoreSource.scoreAbc.length < 256 * 1024);
  assert.equal(validateAudioRevision(input), undefined);
  input.scoreSource = source();
  input.fingerprint = '乐'.repeat(90_000);
  assert.equal(validateAudioRevision(input), undefined);
});

test('requires edit intervals and sample reports to agree and rejects false preservation claims', () => {
  for (const change of [
    { startSeconds: -1 }, { endSeconds: 181 }, { startSeconds: 10 },
    { startSeconds: 6.1 }, { requestId: 'not-a-request' }, { instruction: '' },
  ]) {
    const input = revision(2, id(1));
    Object.assign(input.edit, change);
    assert.equal(validateAudioRevision(input), undefined, JSON.stringify(change));
  }
  for (const change of [
    { outsideSelectionPreserved: false }, { originalUnchanged: false }, { regionFrames: 1 },
    { endFrameExclusive: 200_000 }, { outputFrames: Number.MAX_SAFE_INTEGER + 1 },
    { fadeFrames: 16_001 }, { durationDeltaSeconds: 0.01 }, { replacementDurationSeconds: 4.2 },
    { outputChannels: 9 }, { sampleRate: NaN }, { limitations: ['x'.repeat(501)] },
  ]) {
    const input = revision(2, id(1));
    Object.assign(input.edit.report, change);
    assert.equal(validateAudioRevision(input), undefined, JSON.stringify(change));
  }
  const noParent = revision(2, id(1));
  delete noParent.parentId;
  assert.equal(validateAudioRevision(noParent), undefined);
});

test('validates bounded histories and rejects duplicate IDs, absent roots and cycles', () => {
  assert.deepEqual(validateRevisionHistory([]), []);
  assert.deepEqual(validateRevisionHistory(chain(6)), chain(6));
  assert.deepEqual(validateRevisionHistory(chain(20)), chain(20));
  assert.equal(validateRevisionHistory([revision(), revision()]), undefined);
  assert.equal(validateRevisionHistory([revision(2, id(1))]), undefined);
  const cycle = [revision(), revision(2, id(3)), revision(3, id(2))];
  assert.equal(validateRevisionHistory(cycle), undefined);
  assert.equal(validateRevisionHistory([revision(), { ...revision(2), title: '' }]), undefined);
  // Older intermediate parents may have been intentionally pruned; the original remains available.
  assert.ok(validateRevisionHistory([revision(), revision(9, id(8))]));
});

test('repeated edits retain all versions, including those older than six', () => {
  let history = [revision()];
  for (let number = 2; number <= 20; number++) {
    history = retainAudioRevisionHistory([...history, revision(number, id(number - 1))], id(number));
    assert.equal(history.length, number);
    assert.equal(history[0].id, id(1));
    assert.equal(history.at(-1).id, id(number));
    assert.ok(history.some(meta => meta.id === id(number - 1)));
    assert.ok(validateRevisionHistory(history));
  }
  assert.deepEqual(history.map(meta => meta.id), Array.from({ length: 20 }, (_, i) => id(i + 1)));
});

test('retains an older active branch and its parent while still preserving root and newest', () => {
  const input = chain(12);
  const before = structuredClone(input);
  const output = retainAudioRevisionHistory(input, id(4));
  assert.equal(output.length, 12);
  for (const number of [1, 3, 4, 12]) assert.ok(output.some(meta => meta.id === id(number)));
  assert.deepEqual(input, before);
  output[0].title = 'only the returned copy changes';
  assert.equal(input[0].title, '原版');
  assert.throws(() => retainAudioRevisionHistory(input, id(99)), /当前配乐版本不存在/);
  assert.throws(() => retainAudioRevisionHistory([revision(2, id(1))]), /版本记录无效/);
  assert.deepEqual(retainAudioRevisionHistory([]), []);
});

test('keeps the active BGM original through ten edits after a draft and two independent generated songs', () => {
  const draft = { ...revision(1), rootId: id(1), kind: 'source-audio', title: '声音源码' };
  const previousSong = { ...revision(2), rootId: id(2), title: '第一首 BGM 原版' };
  const original = { ...revision(3), rootId: id(3), title: '当前 BGM 原版' };
  let history = [draft, previousSong, original];
  for (let number = 4; number <= 13; number++) {
    const child = { ...revision(number, id(number - 1)), rootId: original.id };
    history = retainAudioRevisionHistory([...history, child], child.id);
    assert.equal(history.length, number);
    assert.ok(history.some(meta => meta.id === original.id && meta.parentId === undefined));
    assert.ok(history.some(meta => meta.id === child.parentId));
    assert.equal(history.at(-1).id, child.id);
    assert.ok(history.filter(meta => meta.parentId).every(meta => meta.rootId === original.id));
    assert.ok(validateRevisionHistory(history));
  }
  assert.deepEqual(history.map(meta => meta.id), Array.from({ length: 13 }, (_, i) => id(i + 1)));
  assert.ok(history.some(meta => meta.id === previousSong.id), 'previous independent BGM stays selectable');
  assert.deepEqual(history.find(meta => meta.id === original.id), original);
});

test('switching the active song uses that chain root and refuses a missing or non-root original', () => {
  const firstSong = { ...revision(1), rootId: id(1) };
  const firstEdit = { ...revision(2, id(1)), rootId: id(1) };
  const secondSong = { ...revision(3), rootId: id(3) };
  const laterEdits = Array.from({ length: 7 }, (_, index) => ({
    ...revision(index + 4, id(index + 3)), rootId: id(3),
  }));
  const history = [firstSong, firstEdit, secondSong, ...laterEdits];
  const retained = retainAudioRevisionHistory(history, firstEdit.id);
  assert.ok(retained.some(meta => meta.id === firstSong.id));
  assert.ok(retained.some(meta => meta.id === firstEdit.id));
  assert.ok(retained.some(meta => meta.id === laterEdits.at(-1).id));
  assert.throws(() => retainAudioRevisionHistory([
    firstSong, { ...revision(11, firstSong.id), rootId: id(99) },
  ]), /原版记录不存在/);
  assert.throws(() => retainAudioRevisionHistory([
    firstSong, firstEdit, { ...revision(11, firstEdit.id), rootId: firstEdit.id },
  ]), /原版记录不存在/);
});

test('storage APIs reject invalid inputs and unavailable storage without swallowing failures', async () => {
  await assert.rejects(putAudioRevision('../bad-project', revision(), new Blob(['wav'])), /工程编号无效/);
  await assert.rejects(listAudioRevisions('another-project:audio'), /工程编号无效/);
  await assert.rejects(putAudioRevision(id(100), { ...revision(), title: '' }, new Blob(['wav'])), /版本或音频数据无效/);
  await assert.rejects(putAudioRevision(id(100), revision(), new Blob()), /版本或音频数据无效/);
  await assert.rejects(listAudioRevisions(id(100)), /当前环境无法保存/);
  await assert.rejects(listAudioRevisions('demo-starfield'), /当前环境无法保存/);
});


test('seam review survives version round-trip and rejects false listening approval', () => {
  const input={...revision(),seamReview:{version:1,durationSeconds:24,listeningVerified:false,pendingRanges:[
    {id:'old-seam',startSeconds:7.8,endSeconds:8.2,kind:'source-splice',status:'needs-repair',reason:'用户指出这里有剪接感。'},
    {id:'later',startSeconds:16,endSeconds:17,kind:'placeholder',status:'needs-repair',reason:'后段占位仍未替换。'}]}};
  const restored=validateRevisionHistory(JSON.parse(JSON.stringify([input])))[0];
  assert.deepEqual(restored.seamReview,input.seamReview);
  assert.notEqual(restored.seamReview.pendingRanges,input.seamReview.pendingRanges);
  assert.equal(validateAudioRevision({...input,seamReview:{...input.seamReview,listeningVerified:true}}),undefined);
  assert.equal(validateAudioRevision({...input,seamReview:{...input.seamReview,pendingRanges:[{...input.seamReview.pendingRanges[0],endSeconds:25}]}}),undefined);
});

test('actual adopted bridge closes only crossed issues and leaves both new boundaries awaiting listening', () => {
  const previous={version:1,durationSeconds:24,listeningVerified:false,pendingRanges:[
    {id:'first',startSeconds:7.8,endSeconds:8.2,kind:'source-splice',status:'needs-repair',reason:'第一接点待修。'},
    {id:'later',startSeconds:16,endSeconds:17,kind:'source-splice',status:'needs-repair',reason:'后面的接点待修。'}]};
  const after=reviewAfterRegionReplacement(previous,regionReport(),id(12));
  assert.equal(after.listeningVerified,false);
  assert.deepEqual(after.pendingRanges.filter(issue=>issue.status==='needs-repair'),[previous.pendingRanges[1]]);
  assert.deepEqual(after.pendingRanges.filter(issue=>issue.status==='needs-listening').map(issue=>issue.kind),['bridge-entry','bridge-exit']);
  assert.equal(previous.pendingRanges.length,2,'the previous version remains unchanged');
  assert.ok(validateAudioRevision({...revision(2,id(1)),seamReview:after}));
});

test('a generated selection crossing the seam cannot close it when the adopted bridge ends early', () => {
  const previous={version:1,durationSeconds:24,listeningVerified:false,pendingRanges:[
    {id:'uncovered',startSeconds:7.8,endSeconds:8.2,kind:'source-splice',status:'needs-repair',reason:'真实接点未覆盖。'}]};
  const actual={...regionReport(),endFrameExclusive:7.9*8000};
  const after=reviewAfterRegionReplacement(previous,actual,id(13));
  assert.ok(after.pendingRanges.some(issue=>issue.id==='uncovered'&&issue.status==='needs-repair'));
  assert.equal(after.pendingRanges.filter(issue=>issue.status==='needs-listening').length,2);
});


test('local revisions recover stored phrase joins instead of losing them with the parent edit plan', () => {
  const edited={...revision(),structureEdit:{editPlan:{durationCorrectionSeconds:0,joins:[{outputSeconds:8},{outputSeconds:17}]}}};
  const before=seamReviewForRevision(edited,24);
  assert.equal(before.pendingRanges.length,2);
  const after=reviewAfterRegionReplacement(before,regionReport(),id(14));
  assert.ok(after.pendingRanges.some(issue=>issue.id==='saved-join-1'),'the untouched later join survives');
  assert.ok(!after.pendingRanges.some(issue=>issue.id==='saved-join-0'),'only the crossed join is superseded');
  const legacy=seamReviewForRevision({...edited,structureEdit:{editPlan:{...edited.structureEdit.editPlan,durationCorrectionSeconds:.123}}},24);
  assert.equal(legacy.pendingRanges[0].startSeconds,0);
  assert.equal(legacy.pendingRanges[0].endSeconds,24);
  assert.match(legacy.pendingRanges[0].reason,/准确接点需重新核对/);
});
