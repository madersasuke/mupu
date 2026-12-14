import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasCompleteYueAudit, hasConfirmedDurationFailure, matchesYueReceipt, persistYueJob, readYueJob, verifiedYueAbcSha256, verifiedMinimaxCompletion } from './yue-jobs.ts';

const sourceAbc = 'a'.repeat(64), score = 'b'.repeat(64), draft = 'c'.repeat(64), transcribed = 'd'.repeat(64);
const saved = { id: 'job-a', requestId: 'request-a', projectId: 'project-a', status: 'running',
  abcSha256: sourceAbc, scoreSha256: score, draftSha256: draft };
const coverJob = () => ({ id: 'job-a', provider: 'yue2', mode: 'score', status: 'completed',
  abcSha256: sourceAbc, scoreSha256: score, draftSha256: draft,
  coverAudit: { jobId: 'job-a', draftSha256: draft, scoreSha256: score, sourceAbcSha256: sourceAbc,
    abcSha256: transcribed, sourceDurationSeconds: 24, instrumentalOnlyVerified: true, melodyPreserved: true },
  generationAudit: { truncated: false, abcSha256: transcribed, frames: 1200, durationSeconds: 24 },
});

test('MiniMax completion distinguishes native EOS from a frame-limit candidate and binds the reference receipt', () => {
  const referenceAudit = { jobId: 'job-a', provider: 'minimax-music3', referenceKind: 'text-timeline',
    draftSha256: draft, scoreSha256: score, sourceAbcSha256: sourceAbc, graphSha256: 'e'.repeat(64),
    promptId: '60d29106-ee67-408a-a08c-d19bdd03c5ef', sourceDurationSeconds: 4, audioReferenceConsumed: false };
  const make = stopReason => {
    const actualFrames = stopReason === 'limit' ? 150 : 100, audioFrames = Math.floor(actualFrames * 1764 / 512) * 512;
    const completionAudit = { ...referenceAudit, type: 'mupu-minimax-picture-control', version: 1, seed: 42,
      captionSHA: '1'.repeat(64), lyricsSHA: '2'.repeat(64), nativeGenerateSHA: '3'.repeat(64), minFrames: 50, maxFrames: 150,
      actualFrames, stopReason, seconds: actualFrames / 25, sampleRate: 44100, channels: 2, audioFrames,
      audioDurationSeconds: audioFrames / 44100, naturalEosVerified: stopReason === 'eos', musicalEndingVerified: false,
      requiresEndingReview: stopReason === 'limit' };
    return { id: 'job-a', provider: 'minimax-music3', mode: 'reference', status: 'completed',
      abcSha256: sourceAbc, scoreSha256: score, draftSha256: draft, completionAudit,
      referenceAudit: { ...referenceAudit, outputDurationSeconds: completionAudit.audioDurationSeconds } };
  };
  for (const reason of ['eos', 'limit']) {
    const job = make(reason);
    assert.equal(verifiedMinimaxCompletion(job, 4)?.naturalEosVerified, reason === 'eos');
    assert.equal(verifiedMinimaxCompletion(job, 4)?.requiresEndingReview, reason === 'limit');
  }
  const legacyEos = make('eos'); delete legacyEos.completionAudit.requiresEndingReview;
  assert.ok(verifiedMinimaxCompletion(legacyEos, 4));
  const naturalWindow = make('eos');
  naturalWindow.completionAudit.minFrames = 1;
  naturalWindow.completionAudit.maxFrames = Math.floor(Math.min(180, 4 * 1.2) * 25);
  assert.equal(verifiedMinimaxCompletion(naturalWindow, 4)?.naturalEosVerified, true);
  assert.equal(verifiedMinimaxCompletion({ ...naturalWindow, scoreSha256: 'f'.repeat(64) }, 4), undefined);
  const job = make('limit');
  for (const patch of [
    { jobId: 'other' }, { provider: 'stable-audio3' }, { promptId: 'other' }, { graphSha256: 'f'.repeat(64) },
    { draftSha256: 'f'.repeat(64) }, { scoreSha256: 'f'.repeat(64) }, { sourceAbcSha256: 'f'.repeat(64) },
    { actualFrames: 149 }, { naturalEosVerified: true }, { requiresEndingReview: undefined }, { requiresEndingReview: false },
    { stopReason: 'eos' }, { audioFrames: 100 }, { audioDurationSeconds: 4 }, { channels: 1 }, { sampleRate: 48000 },
    { captionSHA: '' }, { musicalEndingVerified: true },
  ]) assert.equal(verifiedMinimaxCompletion({ ...job, completionAudit: { ...job.completionAudit, ...patch } }, 4), undefined, JSON.stringify(patch));
  assert.equal(verifiedMinimaxCompletion({ ...legacyEos, completionAudit: { ...legacyEos.completionAudit, requiresEndingReview: null } }, 4), undefined);
  assert.equal(verifiedMinimaxCompletion({ ...job, completionAudit: undefined }, 4), undefined, 'legacy candidate has no invented EOS proof');
  assert.equal(verifiedMinimaxCompletion(job, 5), undefined);
});

test('MiniMax ending failure requires a confirmed terminal code and the exact saved request and source', () => {
  const request = { ...saved, provider: 'minimax-music3', mode: 'reference' };
  const failure = { jobId: saved.id, provider: 'minimax-music3', promptId: '60d29106-ee67-408a-a08c-d19bdd03c5ef',
    graphSha256: 'e'.repeat(64), draftSha256: draft, scoreSha256: score, sourceAbcSha256: sourceAbc,
    targetDurationSeconds: 60.8, actualDurationSeconds: 62.8, reason: 'duration-limit-without-eos' };
  const job = { id: saved.id, provider: 'minimax-music3', mode: 'reference', status: 'failed',
    failureCode: 'COMPANY_DURATION_LIMIT', confirmedFailure: true, durationFailure: failure,
    videoDuration: 60.8, abcSha256: sourceAbc, scoreSha256: score, draftSha256: draft };
  assert.equal(hasConfirmedDurationFailure(request, job, 'project-a'), true);
  for (const patch of [
    { provider: 'stable-audio3' }, { mode: 'score' }, { id: 'other-job' },
    { status: 'unknown' }, { status: 'running' }, { status: 'completed' },
    { failureCode: 'COMPANY_INFERENCE_FAILED' }, { failureCode: undefined }, { confirmedFailure: false },
    { durationFailure: undefined }, { draftSha256: 'f'.repeat(64) }, { scoreSha256: 'f'.repeat(64) },
    { abcSha256: 'f'.repeat(64) }, { videoDuration: 61 }, { videoDuration: undefined },
  ]) assert.equal(hasConfirmedDurationFailure(request, { ...job, ...patch }, 'project-a'), false, JSON.stringify(patch));
  for (const patch of [
    { jobId: 'other-job' }, { provider: 'ace-step15xl' }, { promptId: '' }, { graphSha256: '' },
    { draftSha256: 'f'.repeat(64) }, { scoreSha256: 'f'.repeat(64) }, { sourceAbcSha256: 'f'.repeat(64) },
    { reason: 'generic-error' }, { targetDurationSeconds: NaN }, { targetDurationSeconds: 30 },
    { actualDurationSeconds: 0 }, { actualDurationSeconds: Infinity },
  ]) assert.equal(hasConfirmedDurationFailure(request, { ...job, durationFailure: { ...failure, ...patch } }, 'project-a'), false, JSON.stringify(patch));
  for (const patch of [{ requestId: undefined }, { projectId: 'other-project' }, { provider: 'yue2' }, { id: 'other-job' }])
    assert.equal(hasConfirmedDurationFailure({ ...request, ...patch }, job, 'project-a'), false, JSON.stringify(patch));
  assert.equal(hasConfirmedDurationFailure(request, job, 'other-project'), false);
});

test('Cover receipt binds the exact uploaded draft while generation uses its verified transcribed score', () => {
  const job = coverJob();
  assert.equal(matchesYueReceipt(saved, job, 'project-a'), true);
  assert.equal(hasCompleteYueAudit(job), true);
  assert.equal(verifiedYueAbcSha256(job), transcribed);
  assert.equal(matchesYueReceipt(saved, { ...job, draftSha256: 'e'.repeat(64) }, 'project-a'), false);
  assert.equal(matchesYueReceipt(saved, { ...job, draftSha256: undefined }, 'project-a'), false);
  assert.equal(matchesYueReceipt(saved, { ...job, abcSha256: transcribed }, 'project-a'), false);
  assert.equal(matchesYueReceipt(saved, job, 'another-project'), false);
});

test('Cover audit rejects every changed identity, absent conversion proof, or truncated inference', () => {
  for (const patch of [
    { jobId: 'other-job' }, { draftSha256: 'e'.repeat(64) }, { scoreSha256: 'e'.repeat(64) },
    { sourceAbcSha256: transcribed }, { abcSha256: sourceAbc }, { abcSha256: '' },
    { sourceDurationSeconds: 0 }, { sourceDurationSeconds: NaN },
    { instrumentalOnlyVerified: false }, { melodyPreserved: false },
  ]) {
    const job = coverJob(); job.coverAudit = { ...job.coverAudit, ...patch };
    assert.equal(hasCompleteYueAudit(job), false, JSON.stringify(patch));
  }
  for (const patch of [{ coverAudit: undefined }, { draftSha256: undefined }, { id: undefined },
    { generationAudit: { ...coverJob().generationAudit, truncated: true } },
    { generationAudit: { ...coverJob().generationAudit, abcSha256: sourceAbc } }]) {
    assert.equal(hasCompleteYueAudit({ ...coverJob(), ...patch }), false, JSON.stringify(patch));
  }
});

test('old score jobs and region edits remain valid but cannot be mistaken for new Cover jobs', () => {
  const job = coverJob(); delete job.coverAudit; delete job.draftSha256;
  job.generationAudit.abcSha256 = sourceAbc;
  const oldSaved = { ...saved }; delete oldSaved.draftSha256;
  assert.equal(matchesYueReceipt(oldSaved, job, 'project-a'), true);
  assert.equal(hasCompleteYueAudit(job), true);
  assert.equal(matchesYueReceipt(oldSaved, coverJob(), 'project-a'), false);
  assert.equal(hasCompleteYueAudit({ ...job, generationAudit: undefined }), false);
});

test('reloading an in-flight Cover request retains its draft identity and does not resubmit', t => {
  const previous = globalThis.localStorage, store = new Map();
  globalThis.localStorage = { getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key) };
  t.after(() => { if (previous === undefined) delete globalThis.localStorage; else globalThis.localStorage = previous; });
  persistYueJob(saved);
  const restored = readYueJob();
  assert.equal(restored.status, 'unknown');
  assert.equal(restored.requestId, saved.requestId);
  assert.equal(restored.draftSha256, draft);
  assert.equal(matchesYueReceipt(restored, coverJob(), 'project-a'), true);
});
