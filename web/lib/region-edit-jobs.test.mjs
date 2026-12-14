import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { readFile } from 'node:fs/promises';

// Resolve the module's two normal Vite imports in memory without changing the
// browser source or writing build artifacts.
const asModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const idModule = asModule(stripTypeScriptTypes(await readFile(new URL('./id.ts', import.meta.url), 'utf8')));
const yueModule = new URL('./yue-jobs.ts', import.meta.url).href;
const sourceModule = stripTypeScriptTypes(await readFile(new URL('./region-edit-jobs.ts', import.meta.url), 'utf8'))
  .replace("from './id'", `from '${idModule}'`).replace("from './yue-jobs'", `from '${yueModule}'`)
  .replace("from '../../shared/media-limits.json'", `from '${new URL('../../shared/media-limits.json', import.meta.url).href}'`);
const { readRegionEdit, saveRegionEdit, getAudioScoreSource, getSunoRegionSource, submitRegionEdit, verifyRegionJob, waitRegionEdit } =
  await import(asModule(sourceModule));

const id = number => `${number.toString(16).padStart(8, '0')}-1111-4111-8111-111111111111`;
const hash = text => createHash('sha256').update(text).digest('hex');
const ABC = 'X:1\nT:\nM:4/4\nL:1/32\nQ:1/4=96\nK:C\nV:Ins\nC8E8G8c8|\n';
const EDITED = ABC.replace('E8', 'F8');
const STORAGE = 'mupu-region-edit-v1';
function input(overrides = {}) {
  return { projectId: 'project-a', projectName: 'Test A', baseRevisionId: id(1), baseAudioSha256: 'a'.repeat(64),
    audioDurationSeconds: 24, startSeconds: 6, endSeconds: 10, instruction: '这段鼓弱一点', source: {
      provider: 'yue2', jobId: id(2), candidateIndex: 0, scoreAbc: ABC, abcSha256: hash(ABC),
      stylePrompt: 'Instrumental guqin and strings', seed: 42, scoreDurationSeconds: 24, audioDurationSeconds: 24,
    }, ...overrides };
}
function planned(value = input(), overrides = {}) {
  return { baseAudioSha256: value.baseAudioSha256, sourceAbcSha256: value.source.abcSha256,
    startSeconds: value.startSeconds, endSeconds: value.endSeconds, editedScoreAbc: EDITED,
    editedAbcSha256: hash(EDITED), stylePrompt: 'Instrumental guqin and strings, softer drums', summary: '选区减轻鼓点', ...overrides };
}
function job(task, overrides = {}) {
  return { id: id(10), provider: 'yue2', mode: 'score', status: 'queued', abcSha256: task.source.abcSha256,
    scoreSha256: task.scoreSha256, ...overrides };
}
function saved(overrides = {}) {
  return { requestId: id(8), projectId: 'project-a', baseRevisionId: id(1), baseAudioSha256: 'a'.repeat(64),
    startSeconds: 6, endSeconds: 10, audioDurationSeconds: 24, instruction: '修改鼓点', summary: '减轻鼓点',
    source: input().source, scoreSha256: 'c'.repeat(64), status: 'unknown', ...overrides };
}
function mock(t, fetcher) {
  const store = new Map();
  const originalFetch = globalThis.fetch, originalStorage = globalThis.localStorage;
  globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key) };
  globalThis.fetch = fetcher;
  t.after(() => { globalThis.fetch = originalFetch; if (originalStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = originalStorage; });
  return store;
}
const signal = () => new AbortController().signal;

test('generation POST only happens after durable reservation with exact edited source and original seed', async t => {
  const calls = [];
  mock(t, async (url, options) => {
    calls.push([url, options]);
    if (url.endsWith('region-plan')) return Response.json(planned());
    const task = readRegionEdit();
    assert.ok(task, 'task is saved before inference POST');
    assert.equal(task.status, 'unknown');
    assert.equal(options.body.get('requestId'), task.requestId);
    assert.equal(options.body.get('scoreAbc'), EDITED);
    assert.equal(options.body.get('seed'), '42');
    assert.equal(options.body.get('projectId'), 'project-a');
    assert.equal(options.body.get('provider'), 'yue2');
    return Response.json(job(task), { status: 202 });
  });
  const result = await submitRegionEdit(input(), signal(), () => {});
  assert.equal(result.jobId, id(10));
  assert.equal(readRegionEdit().status, 'unknown', 'queued work is recovered rather than re-posted after reload');
  assert.equal(calls.length, 2);
});

test('network loss after inference POST keeps reservation and recovery performs GET only', async t => {
  const methods = [];
  let stage = 'submit';
  mock(t, async (url, options = {}) => {
    methods.push(options.method || 'GET');
    if (url.endsWith('region-plan')) return Response.json(planned());
    if (stage === 'submit') throw new TypeError('network disconnected after request reached server');
    const task = readRegionEdit();
    if (url.endsWith('/audio')) return new Response(new Blob(['audio']));
    assert.equal(url, `/api/music/requests/${task.requestId}`);
    return Response.json(job(task, { status: 'completed', candidateCount: 1,
      generationAudit: { truncated: false, frames: 600, durationSeconds: 24, abcSha256: task.source.abcSha256 } }));
  });
  await assert.rejects(submitRegionEdit(input(), signal(), () => {}), /network disconnected/);
  const task = readRegionEdit();
  assert.equal(task.status, 'unknown');
  stage = 'recover';
  const result = await waitRegionEdit(task, signal(), () => {});
  assert.equal(result.blob.size, 5);
  assert.deepEqual(methods, ['POST', 'POST', 'GET', 'GET']);
  await assert.rejects(submitRegionEdit(input(), signal(), () => {}), /找回/);
  assert.equal(methods.length, 4, 'a second submit never emits an extra request');
});

test('plan source, edited score hash, audio identity and interval must match before inference POST', async t => {
  const store = mock(t, async () => { throw new Error('replaced per case'); });
  for (const overrides of [{ baseAudioSha256: 'b'.repeat(64) }, { sourceAbcSha256: 'b'.repeat(64) },
    { editedAbcSha256: 'b'.repeat(64) }, { startSeconds: 7 }, { endSeconds: 11 }]) {
    let requests = 0;
    globalThis.fetch = async () => { requests++; return Response.json(planned(input(), overrides)); };
    await assert.rejects(submitRegionEdit(input(), signal(), () => {}), /不一致/);
    assert.equal(requests, 1);
    assert.equal(store.size, 0);
  }
});

test('wrong returned job fingerprint or ID is refused while original reservation remains recoverable', async t => {
  const store = mock(t, async () => { throw new Error('replaced per case'); });
  for (const overrides of [{ abcSha256: 'd'.repeat(64) }, { scoreSha256: 'd'.repeat(64) }, { id: 'not-a-job' }, { provider: 'suno' }, { mode: 'cover' }]) {
    store.clear();
    globalThis.fetch = async url => url.endsWith('region-plan') ? Response.json(planned()) : Response.json(job(readRegionEdit(), overrides), { status: 202 });
    await assert.rejects(submitRegionEdit(input(), signal(), () => {}), /不一致/);
    assert.equal(readRegionEdit().status, 'unknown');
    assert.equal(readRegionEdit().jobId, undefined);
  }
});

test('known job recovery rejects a different job even if score fingerprints match', () => {
  const task = saved({ jobId: id(10) });
  assert.throws(() => verifyRegionJob(task, job(task, { id: id(11) })), /不一致/);
});

test('an unresolved task in another project cannot be overwritten by a new project submission', async t => {
  let requests = 0;
  mock(t, async () => { requests++; throw new Error('must not fetch'); });
  saveRegionEdit(saved({ projectId: 'project-a' }));
  await assert.rejects(submitRegionEdit(input({ projectId: 'project-b' }), signal(), () => {}), /找回/);
  assert.equal(requests, 0);
  assert.equal(readRegionEdit().projectId, 'project-a');
});

test('local storage failure prevents all inference POSTs', async t => {
  let requests = 0;
  mock(t, async url => { requests++; assert.ok(url.endsWith('region-plan')); return Response.json(planned()); });
  globalThis.localStorage.setItem = () => { throw new Error('quota denied'); };
  await assert.rejects(submitRegionEdit(input(), signal(), () => {}), /quota denied/);
  assert.equal(requests, 1);
});

test('cancelling during the final async fingerprint leaves no reservation and never submits YuE2', async t => {
  const controller = new AbortController();
  const methods = [], notifications = [];
  const store = mock(t, async (url, options) => {
    methods.push([url, options.method]);
    if (url.endsWith('region-plan')) return Response.json(planned());
    throw new Error('YuE2 inference must not be submitted after cancellation');
  });
  const digest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  let digestCount = 0;
  t.mock.method(globalThis.crypto.subtle, 'digest', async (...args) => {
    const current = ++digestCount;
    const result = await digest(...args);
    // The first digest checks the edited ABC. The second creates the final
    // task fingerprint; cancel before its awaiting caller can reserve a job.
    if (current === 2) controller.abort();
    return result;
  });
  await assert.rejects(submitRegionEdit(input(), controller.signal, task => notifications.push(task)),
    error => error.name === 'AbortError');
  assert.equal(digestCount, 2);
  assert.deepEqual(methods, [['/api/music/region-plan', 'POST']]);
  assert.equal(readRegionEdit(), null);
  assert.equal(store.size, 0, 'a cancelled unsubmitted task must not become an unrecoverable unknown reservation');
  assert.deepEqual(notifications, []);
});

test('read recovery refuses corrupt duration, job ID and source metadata', t => {
  mock(t, async () => { throw new Error('no request'); });
  for (const change of [{ audioDurationSeconds: null }, { audioDurationSeconds: -1 }, { audioDurationSeconds: 901 },
    { jobId: 'not-a-job' }, { source: { ...input().source, provider: 'suno' } },
    { source: { ...input().source, seed: -1 } }, { source: { ...input().source, stylePrompt: '' } }]) {
    saveRegionEdit(saved(change));
    assert.equal(readRegionEdit(), null, JSON.stringify(change));
  }
});

test('concurrent submissions issue at most one generation POST and retain its original request ID', async t => {
  let release, planCalls = 0, generationPosts = 0;
  const gate = new Promise(resolve => { release = resolve; });
  mock(t, async url => {
    if (url.endsWith('region-plan')) { planCalls++; await gate; return Response.json(planned()); }
    generationPosts++;
    return Response.json(job(readRegionEdit(), { id: id(10 + generationPosts) }), { status: 202 });
  });
  const first = submitRegionEdit(input(), signal(), () => {});
  const second = submitRegionEdit(input(), signal(), () => {});
  // Attach handlers immediately; the corrected synchronous guard can reject
  // the second request before the first plan is released.
  const results = Promise.allSettled([first, second]);
  await new Promise(resolve => setImmediate(resolve));
  release();
  const settled = await results;
  assert.equal(generationPosts, 1);
  assert.equal(settled.filter(item => item.status === 'fulfilled').length, 1);
  assert.ok(planCalls <= 2);
});

test('planner login-required message is preserved for actionable feedback', async t => {
  mock(t, async () => Response.json({ code: 'CODEX_LOGIN_REQUIRED', message: '请先在幕谱中登录你自己的 Codex 账号' }, { status: 401 }));
  await assert.rejects(submitRegionEdit(input(), signal(), () => {}), /登录.*Codex/);
  assert.equal(readRegionEdit(), null);
});

test('completed candidate needs matching non-truncated native audit before any audio download', async t => {
  const task = saved({ jobId: id(10) });
  let downloads = 0;
  mock(t, async url => {
    if (url.endsWith('/audio')) downloads++;
    return Response.json(job(task, { status: 'completed', candidateCount: 1,
      generationAudit: { truncated: true, frames: 1, durationSeconds: 24, abcSha256: task.source.abcSha256 } }));
  });
  await assert.rejects(waitRegionEdit(task, signal(), () => {}), /完整性/);
  assert.equal(downloads, 0);
});

test('score source lookup binds provider, original job and exact ABC fingerprint', async t => {
  const source = input().source;
  mock(t, async () => Response.json({ ...source, scoreAbc: ABC, jobId: source.jobId }));
  assert.deepEqual(await getAudioScoreSource(source.jobId, 0, 24), source);
  for (const change of [{ provider: 'suno' }, { jobId: id(3) }, { abcSha256: 'b'.repeat(64) }]) {
    globalThis.fetch = async () => Response.json({ ...source, ...change });
    await assert.rejects(getAudioScoreSource(source.jobId, 0, 24), /无法核对/);
  }
});

test('Suno infill submission reserves task before POST and retrieves both completed candidates', async t => {
  mock(t, async (url, options = {}) => {
    if (url.includes('/suno-source')) {
      return Response.json({ provider: 'suno', jobId: id(2), candidateIndex: 0, serialNo: 'suno_serial_123', title: '三国混剪', stylePrompt: 'Epic orchestral war trailer' });
    }
    if (url === '/api/music/jobs' && options.method === 'POST') {
      const savedTask = readRegionEdit();
      assert.ok(savedTask);
      assert.equal(savedTask.source.provider, 'suno');
      assert.equal(options.body.get('provider'), 'suno');
      assert.equal(options.body.get('mode'), 'infill');
      assert.equal(options.body.get('continueSerialNo'), 'suno_serial_123');
      assert.equal(options.body.get('infillLyrics'), '[Instrumental Break: Drum Solo]');
      return Response.json({
        id: id(12),
        provider: 'suno',
        mode: 'infill',
        status: 'queued',
        scoreSha256: savedTask.scoreSha256,
        baseAudioSha256: savedTask.baseAudioSha256,
      }, { status: 202 });
    }
    if (url.endsWith(`/api/music/jobs/${id(12)}`)) {
      const savedTask = readRegionEdit();
      return Response.json({
        id: id(12),
        provider: 'suno',
        mode: 'infill',
        status: 'completed',
        candidateCount: 2,
        scoreSha256: savedTask.scoreSha256,
        baseAudioSha256: savedTask.baseAudioSha256,
      });
    }
    if (url.endsWith('/audio/0')) return new Response(new Blob(['cand0']));
    if (url.endsWith('/audio/1')) return new Response(new Blob(['cand1']));
    throw new Error('unexpected url: ' + url);
  });
  const sunoSource = await getSunoRegionSource(id(2), 0, 32, '[Instrumental Break: Drum Solo]', 'Epic orchestral climax, instrumental only');
  assert.equal(sunoSource.serialNo, 'suno_serial_123');
  const submitted = await submitRegionEdit({
    projectId: 'project-a',
    projectName: 'Test A',
    baseRevisionId: id(1),
    baseAudioSha256: 'a'.repeat(64),
    audioDurationSeconds: 32,
    startSeconds: 12,
    endSeconds: 24,
    instruction: '高潮加强战鼓冲击',
    source: sunoSource,
  }, signal(), () => {});
  assert.equal(submitted.jobId, id(12));
  const waited = await waitRegionEdit(submitted, signal(), () => {});
  assert.equal(waited.blobs.length, 2);
});
