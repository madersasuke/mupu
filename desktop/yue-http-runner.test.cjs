'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { runYueHttpJob, httpSupport } = require('./yue-http-runner.cjs');
const { makePcm16Wav } = require('../server/tests/fixtures/wav.cjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const ORIGIN = 'http://127.0.0.1:8189';
const TEST_KEY = 'test-local-api-key-do-not-persist';

function objectInfo() {
  const names = ['CheckpointLoaderSimple', 'YuE2GenerateMusic', 'EmptyYuE2LatentAudio', 'ConditioningZeroOut', 'CFGGuider', 'RandomNoise', 'KSamplerSelect', 'BasicScheduler', 'SamplerCustomAdvanced', 'VAEDecodeAudio', 'SaveAudio', 'MupuYuE2Audit'];
  const result = Object.fromEntries(names.map(name => [name, { input: { required: {} } }]));
  result.CheckpointLoaderSimple.input.required.ckpt_name = [['yue2_3b_bf16.safetensors']];
  for (const [name, fields] of Object.entries({
    YuE2GenerateMusic: ['clip', 'style', 'lyrics', 'abc', 'seed', 'mode', 'max_duration', 'temperature', 'top_p', 'top_k', 'repetition_penalty', 'cfg_scale'],
    EmptyYuE2LatentAudio: ['seconds', 'batch_size'],
    MupuYuE2Audit: ['conditioning', 'seconds', 'job_id'],
  })) result[name].input.required = Object.fromEntries(fields.map(field => [field, ['STRING']]));
  result.MupuYuE2Audit.input.optional = { abc_sha256: ['STRING'] };
  return result;
}

async function textFixture() {
  const f = await fixture(), scoreAbc = f.job.scoreAbc, generatedScoreAbc = scoreAbc.replace('z4|', 'G A B c|');
  delete f.job.scoreAbc; delete f.job.abcSha256;
  Object.assign(f.job, { mode: 'text', inputKind: 'picture-structure', plan: { bpm: 100, cues: [{ start: 0, end: 2, energy: .5 }] } });
  f.job.planSha256 = hash(canonical(f.job.plan));
  Object.assign(f.audit, { inputKind: 'picture-structure', planSha256: f.job.planSha256, scoreSha256: f.job.scoreSha256,
    generatedScoreAbc, generatedAbcSha256: hash(generatedScoreAbc), scoreAbc, abcSha256: hash(scoreAbc),
    instrumentalOnlyVerified: true, audioReferenceConsumed: false });
  f.state.history[f.promptId].outputs['13'].text = [JSON.stringify(f.audit)];
  f.state.info.YuE2GenerateABC = { input: { required: Object.fromEntries(
    ['clip', 'style', 'lyrics', 'seed', 'mode', 'max_abc_tokens', 'temperature', 'top_p', 'top_k', 'repetition_penalty', 'penalty_window'].map(field => [field, ['STRING']])) } };
  f.state.info.YuE2InstrumentalScore = { input: { required: { abc: ['STRING'] } } };
  for (const field of ['input_kind', 'plan_json', 'plan_sha256', 'score_sha256', 'generated_abc', 'actual_abc', 'instrumental_receipt']) f.state.info.MupuYuE2Audit.input.optional[field] = ['STRING'];
  f.options.timeoutMs = 100;
  return f;
}

test('text route uses native model planning and instrumental transfer, no input score/audio, with bound history and recovery', async () => {
  const f = await textFixture(), read = fs.readFile, forbidden = [];
  fs.readFile = async (file, ...args) => {
    if (['score.abc', 'draft-song.wav', 'reference.wav'].includes(path.basename(String(file)))) { forbidden.push(file); throw Error('Input media read'); }
    return read(file, ...args);
  };
  try {
    const result = await runYueHttpJob(f.job, f.update, f.options), graph = f.state.graph;
    assert.equal(f.posts().length, 1); assert.deepEqual(forbidden, []);
    assert.equal(graph['2'].class_type, 'YuE2GenerateABC'); assert.equal(graph['2'].inputs.lyrics, '');
    assert.equal(graph['14'].class_type, 'YuE2InstrumentalScore'); assert.deepEqual(graph['14'].inputs.abc, ['2', 0]);
    assert.deepEqual(graph['3'].inputs.abc, ['14', 0]); assert.deepEqual(graph['3'].inputs.lyrics, ['14', 1]);
    assert.equal(graph['3'].inputs.mode, 'full'); assert.equal(graph['3'].inputs.style, graph['2'].inputs.style);
    assert.equal(graph['3'].inputs.max_duration, 360, 'Text output may need the native full-song budget to reach its real outro');
    assert.match(graph['3'].inputs.style, /approximately 2 seconds total/); assert.match(graph['3'].inputs.style, /resolved final outro/);
    for (const term of ['Instrumental', 'no vocals', 'no singing', 'no choir', 'no spoken words']) assert.ok(graph['3'].inputs.style.includes(term));
    assert.equal(Object.values(graph).some(node => /Cover|SheetSage|LoadAudio/.test(node.class_type)), false);
    assert.equal(Object.hasOwn(graph['13'].inputs, 'abc_sha256'), false);
    assert.equal(hash(graph['13'].inputs.plan_json), f.job.planSha256);
    assert.deepEqual(result.referenceAudit, { jobId: f.job.id, provider: 'yue2', inputKind: 'picture-structure', referenceKind: 'text-timeline',
      audioReferenceConsumed: false, planSha256: f.job.planSha256, scoreSha256: f.job.scoreSha256,
      graphSha256: hash(canonical(graph)), promptId: f.promptId, sourceDurationSeconds: 2, outputDurationSeconds: 2.04 });
    assert.equal(result.receipt.provider, 'yue2'); assert.equal(result.receipt.graphSha256, result.referenceAudit.graphSha256);
    assert.equal(result.generationAudit.generatedAbcSha256, hash(result.generatedScoreAbc));
    assert.equal(result.generationAudit.abcSha256, hash(result.scoreAbc));
    assert.equal(result.generationAudit.musicalCompletionVerified, false);
    assert.equal(await fs.readFile(path.join(f.job.workDir, 'yue-generated.abc'), 'utf8'), result.generatedScoreAbc);
    assert.equal(await fs.readFile(path.join(f.job.workDir, 'yue-instrumental.abc'), 'utf8'), result.scoreAbc);
    const before = f.state.calls.length;
    const recovered = await runYueHttpJob({ ...f.job, plan: { cues: f.job.plan.cues, bpm: 100 }, recoverOnly: true }, f.update, f.options);
    assert.deepEqual(recovered.referenceAudit, result.referenceAudit); assert.equal(f.posts().length, 1);
    assert.deepEqual(f.state.calls.slice(before).map(call => new URL(call.url).pathname), [`/history/${f.promptId}`, '/view']);
    const files = await fs.readdir(f.job.workDir);
    assert.ok(files.includes('yue-history.json')); assert.ok(files.includes('yue-submitted-graph.json'));
    assert.equal(files.some(file => ['score.abc', 'draft-song.wav', 'reference.wav'].includes(file)), false);
  } finally { fs.readFile = read; await f.clean(); }
});

test('recovery stops promptly when the original prompt is absent from both history and queue', async () => {
  const f = await textFixture();
  try {
    await runYueHttpJob(f.job, f.update, f.options);
    const receiptPath = path.join(f.job.workDir, 'yue-remote-attempt.json');
    const originalReceipt = await fs.readFile(receiptPath, 'utf8');
    f.state.history = {};
    const before = f.state.calls.length;
    let elapsed = 0;
    Object.assign(f.options, { timeoutMs: 60_000, pollMs: 2000, now: () => elapsed, sleep: async ms => { elapsed += ms; } });
    await assert.rejects(runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options), error => {
      assert.equal(error.code, 'YUE_REMOTE_TASK_MISSING');
      assert.equal(error.receipt.promptId, f.promptId);
      assert.match(error.message, /队列.*历史/);
      return true;
    });
    assert.ok(elapsed < 15_000, 'missing tasks must not show as generating for the full timeout');
    const reads = f.state.calls.slice(before);
    assert.ok(reads.filter(call => new URL(call.url).pathname === '/queue').length >= 3);
    assert.equal(reads.some(call => call.request.method !== 'GET'), false);
    assert.equal(await fs.readFile(receiptPath, 'utf8'), originalReceipt);
    assert.equal(f.posts().length, 1);
  } finally { await f.clean(); }
});

test('recovery keeps waiting for the original queued/running prompt and handles the queue-to-history race', async () => {
  for (const state of ['queued', 'running', 'finishing']) {
    const f = await textFixture();
    try {
      await runYueHttpJob(f.job, f.update, f.options);
      const history = f.state.history;
      let elapsed = 0, historyReads = 0;
      Object.assign(f.options, { timeoutMs: 60_000, pollMs: 2000, now: () => elapsed, sleep: async ms => { elapsed += ms; } });
      f.state.handler = async url => {
        if (url.pathname.startsWith('/history/')) return json(++historyReads >= 5 ? history : {});
        if (url.pathname === '/queue') return json({
          queue_running: state === 'running' ? [[1, f.promptId]] : [],
          queue_pending: state === 'queued' ? [[1, f.promptId]] : [],
        });
      };
      const result = await runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options);
      assert.equal(result.candidates.length, 1);
      assert.equal(f.posts().length, 1);
      if (state !== 'finishing') assert.ok(f.state.updates.some(update => update.stage === (state === 'queued' ? 'remote_queued' : 'remote_generating')));
    } finally { await f.clean(); }
  }
});

test('an unreadable or malformed queue cannot declare the original task missing or resubmit it', async () => {
  for (const mode of ['offline', 'malformed']) {
    const f = await textFixture();
    try {
      await runYueHttpJob(f.job, f.update, f.options);
      f.state.history = {};
      f.state.handler = async url => {
        if (url.pathname === '/queue') {
          if (mode === 'offline') throw Error('Unavailable');
          return json({ queue_running: 'invalid', queue_pending: [] });
        }
      };
      await assert.rejects(runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options), { code: 'UNKNOWN_SUBMISSION' });
      assert.equal(f.posts().length, 1);
    } finally { await f.clean(); }
  }
});

test('text route preserves a complete native song longer than the picture before downstream fitting', async () => {
  const f = await textFixture();
  try {
    f.audit.frames = 6250; f.audit.durationSeconds = 250;
    f.state.audio = flac({ frames: 48000 * 250 });
    f.state.history[f.promptId].outputs['13'].text = [JSON.stringify(f.audit)];
    const result = await runYueHttpJob(f.job, f.update, f.options);
    assert.equal(result.generationAudit.truncated, false);
    assert.equal(result.generationAudit.durationSeconds, 250);
    assert.equal(result.referenceAudit.outputDurationSeconds, 250);
    assert.equal(f.posts().length, 1);
  } finally { await f.clean(); }
});

test('text route rejects every legacy source field and bad plan before credentials or network', async () => {
  const f = await textFixture();
  try {
    for (const field of ['draftSong', 'draftSongPath', 'draftSha256', 'draftSeed', 'scoreAbc', 'scoreAbcPath', 'abcSha256', 'sourceAbcSha256', 'reference', 'referencePath'])
      await assert.rejects(runYueHttpJob({ ...f.job, [field]: undefined }, f.update, f.options), /不能接收/);
    for (const changed of [{ planSha256: '0'.repeat(64) }, { inputKind: 'audio' }, { plan: { ...f.job.plan, revision: {} } }, { seed: undefined }])
      await assert.rejects(runYueHttpJob({ ...f.job, ...changed }, f.update, f.options));
    assert.equal(f.state.calls.length, 0); assert.deepEqual(await fs.readdir(f.job.workDir), []);
  } finally { await f.clean(); }
});

test('text route requires upgraded audit schema and never falls back to cover or off mode', async () => {
  const f = await textFixture();
  try {
    delete f.state.info.MupuYuE2Audit.input.optional.generated_abc;
    await assert.rejects(runYueHttpJob(f.job, f.update, f.options), /接口需要更新/);
    assert.equal(f.posts().length, 0); assert.deepEqual(await fs.readdir(f.job.workDir), []);
  } finally { await f.clean(); }
});

test('text audit, executed graph and decoded duration must all match before adopting an output', async () => {
  for (const mutation of ['plan', 'score', 'generated', 'actual', 'instrumental', 'audio-reference', 'history-id', 'history-graph', 'duration']) {
    const f = await textFixture();
    try {
      if (mutation === 'plan') f.audit.planSha256 = '0'.repeat(64);
      if (mutation === 'score') f.audit.scoreSha256 = '0'.repeat(64);
      if (mutation === 'generated') f.audit.generatedScoreAbc += 'D';
      if (mutation === 'actual') f.audit.scoreAbc += 'D';
      if (mutation === 'instrumental') f.audit.instrumentalOnlyVerified = false;
      if (mutation === 'audio-reference') f.audit.audioReferenceConsumed = true;
      if (mutation === 'duration') f.state.audio = flac({ frames: 48000 * 3 });
      f.state.history[f.promptId].outputs['13'].text = [JSON.stringify(f.audit)];
      f.state.handler = async url => {
        if (url.pathname.startsWith('/history/')) {
          if (mutation === 'history-id') f.state.history[f.promptId].prompt[1] = randomUUID();
          if (mutation === 'history-graph') f.state.history[f.promptId].prompt[2]['3'].inputs.style = 'changed';
        }
      };
      await assert.rejects(runYueHttpJob(f.job, f.update, f.options), { code: 'YUE_RESULT_ERROR' });
      assert.equal(f.posts().length, 1); assert.equal((await fs.readdir(f.job.workDir)).includes('yue-candidate.flac'), false);
    } finally { await f.clean(); }
  }
});

test('text lost submission or changed saved graph can only recover the original task and never submit again', async () => {
  const f = await textFixture();
  try {
    f.state.handler = async url => { if (url.pathname === '/prompt') throw Error('lost response'); };
    await assert.rejects(runYueHttpJob(f.job, f.update, f.options), { code: 'UNKNOWN_SUBMISSION' });
    await assert.rejects(runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options), { code: 'UNKNOWN_SUBMISSION' });
    assert.equal(f.posts().length, 1);
    await fs.writeFile(path.join(f.job.workDir, 'yue-submitted-graph.json'), '{}');
    await assert.rejects(runYueHttpJob(f.job, f.update, f.options), { code: 'UNKNOWN_SUBMISSION' });
    assert.equal(f.posts().length, 1);
  } finally { await f.clean(); }
});

function flac({ sampleRate = 48000, channels = 2, frames = 97920 } = {}) {
  const buffer = Buffer.alloc(128, 0);
  buffer.write('fLaC', 0, 'ascii');
  buffer[4] = 0x80;
  buffer.writeUIntBE(34, 5, 3);
  buffer.writeUInt16BE(4096, 8);
  buffer.writeUInt16BE(4096, 10);
  const packed = (BigInt(sampleRate) << 44n) | (BigInt(channels - 1) << 41n) | (15n << 36n) | BigInt(frames);
  buffer.writeBigUInt64BE(packed, 18);
  buffer[42] = 0xff;
  buffer[43] = 0xf8;
  return buffer;
}

const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } });

async function fixture() {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-http-'));
  const scoreAbc = 'X:1\nT:\nM:4/4\nL:1/4\nQ:1/4=120\nV: Vocal\nV: Ins\nK:C\n% intro\nV: Vocal\nz4|\nV: Ins\nC D E F|\n% pre-chorus\n% outro\n';
  const job = { id: randomUUID(), workDir, prompt: 'Instrumental piano', scoreAbc,
    scoreSha256: 'a'.repeat(64), abcSha256: hash(scoreAbc), videoDuration: 2, seed: 42 };
  const promptId = randomUUID();
  const audit = { id: job.id, abcSha256: job.abcSha256, truncated: false, frames: 51, durationSeconds: 2.04 };
  const state = { info: objectInfo(), queue: { queue_running: [], queue_pending: [] }, audio: flac(),
    history: { [promptId]: { status: { completed: true, status_str: 'success' }, outputs: {
      '13': { text: [JSON.stringify(audit)] },
      '12': { audio: [{ filename: `mupu_${job.id}_00001_.flac`, subfolder: 'audio/YuE2', type: 'output' }] },
    } } }, calls: [] };
  const options = {
    getCredentials: async () => ({ url: ORIGIN, apiKey: TEST_KEY }),
    fetch: async (url, request) => {
      const parsed = new URL(url);
      state.calls.push({ url, request });
      assert.equal(parsed.origin, ORIGIN);
      assert.equal(request.headers.Authorization, `Bearer ${TEST_KEY}`);
      assert.equal(request.redirect, 'manual');
      if (state.handler) {
        const response = await state.handler(parsed, request);
        if (response) return response;
      }
      if (parsed.pathname === '/object_info') return json(state.info);
      if (parsed.pathname === '/queue') return json(state.queue);
      if (parsed.pathname === '/prompt') {
        const receipt = JSON.parse(await fs.readFile(path.join(workDir, 'yue-remote-attempt.json'), 'utf8'));
        assert.equal(receipt.attempted, true);
        assert.equal(receipt.transport, 'authenticated-http');
        assert.equal(state.updates.at(-1).stage, 'prompt_reserved');
        state.graph = JSON.parse(request.body).prompt;
        if (job.mode === 'text') state.history[promptId].prompt = [0, promptId, structuredClone(state.graph), {}, ['12', '13']];
        return json({ prompt_id: promptId });
      }
      if (parsed.pathname === `/history/${promptId}`) {
        const receipt = JSON.parse(await fs.readFile(path.join(workDir, 'yue-remote-attempt.json'), 'utf8'));
        assert.equal(receipt.promptId, promptId);
        return json(state.history);
      }
      if (parsed.pathname === '/view') return new Response(state.audio, { headers: { 'Content-Type': 'audio/flac' } });
      throw new Error('Unexpected route');
    },
    timeoutMs: 10,
    pollMs: 1,
    sleep: async () => {},
  };
  state.updates = [];
  const update = async patch => state.updates.push(patch);
  return { job, promptId, audit, state, options, update,
    posts: () => state.calls.filter(call => call.request.method === 'POST'),
    clean: () => fs.rm(workDir, { recursive: true, force: true }) };
}

async function coverFixture() {
  const f = await fixture();
  const draft = makePcm16Wav({ duration: 2 });
  f.job.draftSongPath = path.join(f.job.workDir, 'draft-song.wav');
  f.job.draftSha256 = hash(draft);
  await fs.writeFile(f.job.draftSongPath, draft);
  const actualScore = f.job.scoreAbc.replace('z4|', 'z8|').replace('C D E F|', 'C2 D2 E2 F2|');
  f.cover = { jobId: f.job.id, draftSha256: f.job.draftSha256, scoreSha256: f.job.scoreSha256, sourceAbcSha256: f.job.abcSha256,
    abcSha256: hash(actualScore), scoreAbc: actualScore, sourceDurationSeconds: 2, scoreDurationSeconds: 4,
    instrumentalOnlyVerified: true, melodyPreserved: true };
  f.audit.abcSha256 = f.cover.abcSha256;
  f.state.history[f.promptId].outputs['2'] = { text: [JSON.stringify(f.cover)] };
  f.state.history[f.promptId].outputs['13'].text = [JSON.stringify(f.audit)];
  f.state.info.MupuSheetSage2Cover = { input: { required: Object.fromEntries(
    ['audio_file', 'draft_sha256', 'job_id', 'score_sha256', 'source_abc'].map(field => [field, ['STRING']])) } };
  Object.assign(f.state.info.MupuYuE2Audit.input.optional, { actual_abc: ['STRING'], cover_receipt: ['STRING'] });
  const filename = `mupu_cover_${f.job.id}_${f.job.draftSha256}.wav`;
  f.state.uploadResponse = { name: filename, subfolder: '', type: 'input' };
  f.state.handler = async (url, request) => {
    if (url.pathname !== '/upload/image') return undefined;
    assert.equal(request.method, 'POST');
    assert.equal(request.headers['Content-Type'], undefined, 'fetch must supply the multipart boundary');
    assert.ok(request.body instanceof FormData);
    assert.deepEqual([...request.body.keys()], ['image', 'type', 'overwrite']);
    const file = request.body.get('image');
    assert.equal(file.name, filename);
    assert.equal(file.type, 'audio/wav');
    assert.equal(hash(Buffer.from(await file.arrayBuffer())), f.job.draftSha256);
    assert.equal(request.body.get('type'), 'input');
    assert.equal(request.body.get('overwrite'), 'true');
    return json(f.state.uploadResponse);
  };
  return Object.assign(f, { draft, actualScore });
}

test('authenticates every own route, builds native full graph, verifies FLAC and resumes with no second POST', async () => {
  const f = await fixture();
  try {
    const result = await runYueHttpJob(f.job, f.update, f.options);
    assert.equal(f.posts().length, 1);
    assert.deepEqual(f.state.calls.map(call => new URL(call.url).pathname), ['/object_info', '/queue', '/prompt', `/history/${f.promptId}`, '/view']);
    assert.equal(f.state.graph['3'].inputs.mode, 'full');
    assert.equal(f.state.graph['3'].inputs.max_duration, 10);
    assert.equal(f.state.graph['3'].inputs.lyrics, '[Intro]\n\n[Pre-Chorus]\n\n[Outro]');
    assert.equal(f.state.graph['3'].inputs.abc, f.job.scoreAbc);
    assert.equal(f.state.graph['13'].inputs.abc_sha256, f.job.abcSha256);
    assert.deepEqual(f.state.graph['13'].inputs.conditioning, ['3', 0]);
    assert.deepEqual(f.state.graph['13'].inputs.seconds, ['3', 1]);
    assert.equal(result.candidates[0].duration, 2.04);
    assert.equal(result.generationAudit.musicalCompletionVerified, false);
    assert.deepEqual(await fs.readFile(result.candidates[0].path), f.state.audio);
    await runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options);
    assert.equal(f.posts().length, 1);
    const persisted = await Promise.all((await fs.readdir(f.job.workDir)).map(file => fs.readFile(path.join(f.job.workDir, file))));
    assert.equal(persisted.some(buffer => buffer.includes(TEST_KEY)), false);
    assert.equal(JSON.stringify(f.state.updates).includes(TEST_KEY), false);
    await assert.rejects(runYueHttpJob({ ...f.job, prompt: 'different' }, f.update, f.options), { code: 'UNKNOWN_SUBMISSION' });
    assert.equal(f.posts().length, 1);
  } finally { await f.clean(); }
});

test('rejects credentials, 401 and redirects before reserving or posting without leaking response text', async () => {
  for (const mode of ['missing', 'userinfo', 'bad-path', '401', 'redirect']) {
    const f = await fixture();
    try {
      if (mode === 'missing') f.options.getCredentials = async () => ({ url: ORIGIN });
      if (mode === 'userinfo') f.options.getCredentials = async () => ({ url: 'http://yue2:secret@127.0.0.1:8189/', apiKey: TEST_KEY });
      if (mode === 'bad-path') f.options.getCredentials = async () => ({ url: 'http://127.0.0.1:8189/prompt', apiKey: TEST_KEY });
      if (mode === '401') f.state.handler = async () => json({ echo: TEST_KEY }, 401);
      if (mode === 'redirect') f.state.handler = async () => new Response(TEST_KEY, { status: 302, headers: { Location: 'https://example.com/' } });
      await assert.rejects(runYueHttpJob(f.job, f.update, f.options), error => !error.message.includes(TEST_KEY));
      assert.equal(f.posts().length, 0);
      assert.equal((await fs.readdir(f.job.workDir)).length, 0);
      assert.equal(f.state.calls.length, mode === '401' || mode === 'redirect' ? 1 : 0);
    } finally { await f.clean(); }
  }
});

test('accepts the exact Windows output subfolder and requests canonical forward-slash view path', async () => {
  const f = await fixture();
  try {
    f.state.history[f.promptId].outputs['12'].audio[0] = {
      filename: `mupu_${f.job.id}_00001.flac`, subfolder: 'audio\\YuE2', type: 'output',
    };
    const result = await runYueHttpJob(f.job, f.update, f.options);
    assert.equal(result.candidates.length, 1);
    const view = new URL(f.state.calls.find(call => new URL(call.url).pathname === '/view').url);
    assert.equal(view.searchParams.get('subfolder'), 'audio/YuE2');
    assert.equal(view.searchParams.get('filename'), `mupu_${f.job.id}_00001.flac`);
    assert.equal(f.posts().length, 1);
  } finally { await f.clean(); }
});

test('requires audit hash node version, checkpoint and idle queue before POST', async () => {
  for (const mutate of [
    f => { delete f.state.info.MupuYuE2Audit.input.optional.abc_sha256; },
    f => { f.state.info.CheckpointLoaderSimple.input.required.ckpt_name = [['wrong.safetensors']]; },
    f => { f.state.queue.queue_running = [[1, 'other']]; },
  ]) {
    const f = await fixture();
    try { mutate(f); await assert.rejects(runYueHttpJob(f.job, f.update, f.options)); assert.equal(f.posts().length, 0); }
    finally { await f.clean(); }
  }
});

test('unknown POST response is never resubmitted and transport errors cannot expose headers', async () => {
  const f = await fixture();
  try {
    f.state.handler = async (url) => {
      if (url.pathname === '/prompt') { const error = new Error(`Authorization: Bearer ${TEST_KEY}`); error.code = 'YUE_HTTP_ERROR'; throw error; }
    };
    await assert.rejects(runYueHttpJob(f.job, f.update, f.options), error => error.code === 'UNKNOWN_SUBMISSION' && !error.message.includes(TEST_KEY));
    await assert.rejects(runYueHttpJob(f.job, f.update, f.options), { code: 'UNKNOWN_SUBMISSION' });
    await assert.rejects(runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options), { code: 'UNKNOWN_SUBMISSION' });
    assert.equal(f.posts().length, 1);
    assert.equal((await fs.readFile(path.join(f.job.workDir, 'yue-remote-attempt.json'), 'utf8')).includes(TEST_KEY), false);
  } finally { await f.clean(); }
});

test('concurrent duplicate execution reserves exactly one POST and a history failure recovers the original prompt', async () => {
  const f = await fixture();
  try {
    const outcomes = await Promise.allSettled([
      runYueHttpJob(f.job, f.update, f.options),
      runYueHttpJob(f.job, f.update, f.options),
    ]);
    assert.equal(outcomes.some(result => result.status === 'fulfilled'), true);
    assert.equal(f.posts().length, 1);
    f.state.handler = async url => {
      if (url.pathname.startsWith('/history/')) return json({ echoedHeaders: TEST_KEY }, 401);
    };
    await assert.rejects(runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options), error => error.code === 'UNKNOWN_SUBMISSION' && !error.message.includes(TEST_KEY));
    f.state.handler = undefined;
    await runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options);
    assert.equal(f.posts().length, 1);
    assert.equal(f.state.calls.some(call => ['/history', '/interrupt', '/queue/delete'].includes(new URL(call.url).pathname)), false);
  } finally { await f.clean(); }
});

test('recovery without receipt makes no request; failed durable progress update prevents POST', async () => {
  const f = await fixture();
  try {
    await assert.rejects(runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options), { code: 'UNKNOWN_SUBMISSION' });
    assert.equal(f.state.calls.length, 0);
    await assert.rejects(runYueHttpJob(f.job, async patch => { if (patch.attempted) throw new Error('local storage unavailable'); }, f.options), /local storage/);
    assert.equal(f.posts().length, 0);
    await assert.rejects(runYueHttpJob(f.job, f.update, f.options), { code: 'UNKNOWN_SUBMISSION' });
    assert.equal(f.posts().length, 0);
  } finally { await f.clean(); }
});

test('rejects mismatched native audit, non-native timing, foreign and multiple output tracks before download', async () => {
  for (const mutate of [
    f => { f.audit.abcSha256 = '0'.repeat(64); },
    f => { f.audit.id = randomUUID(); },
    f => { f.audit.durationSeconds = 2; },
    f => { f.audit.frames = 0; },
    f => { f.state.history[f.promptId].outputs['12'].audio[0].filename = `mupu_${randomUUID()}_00001_.flac`; },
    f => { f.state.history[f.promptId].outputs['12'].audio[0].subfolder = '../audio/YuE2'; },
    f => { f.state.history[f.promptId].outputs['12'].audio[0].subfolder = 'audio\\..\\YuE2'; },
    f => { f.state.history[f.promptId].outputs['12'].audio[0].subfolder = 'audio\\YuE2/'; },
    f => { f.state.history[f.promptId].outputs['12'].audio[0].subfolder = 'audio//YuE2'; },
    f => { f.state.history[f.promptId].outputs['12'].audio.push(f.state.history[f.promptId].outputs['12'].audio[0]); },
  ]) {
    const f = await fixture();
    try {
      mutate(f);
      f.state.history[f.promptId].outputs['13'].text = [JSON.stringify(f.audit)];
      await assert.rejects(runYueHttpJob(f.job, f.update, f.options), { code: 'YUE_RESULT_ERROR' });
      assert.equal(f.state.calls.some(call => new URL(call.url).pathname === '/view'), false);
      assert.equal(f.posts().length, 1);
    } finally { await f.clean(); }
  }
});

test('limits JSON/audio responses and rejects malformed or zero-length FLAC STREAMINFO', async () => {
  for (const mode of ['json-large', 'audio-large', 'not-flac', 'zero-frames', 'channels', 'sample-rate', 'metadata-overrun']) {
    const f = await fixture();
    try {
      if (mode === 'json-large') f.state.handler = async () => json({}, 200, { 'Content-Length': '10000001' });
      if (mode === 'audio-large') f.state.handler = async url => url.pathname === '/view' ? new Response('', { headers: { 'Content-Length': String(256 * 1024 * 1024 + 1) } }) : null;
      if (mode === 'not-flac') f.state.audio = Buffer.from('not a flac');
      if (mode === 'zero-frames') f.state.audio = flac({ frames: 0 });
      if (mode === 'channels') f.state.audio = flac({ channels: 4 });
      if (mode === 'sample-rate') f.state.audio = flac({ sampleRate: 100 });
      if (mode === 'metadata-overrun') f.state.audio[4] = 0;
      await assert.rejects(runYueHttpJob(f.job, f.update, f.options));
      assert.equal((await fs.readdir(f.job.workDir)).includes('yue-candidate.flac'), false);
    } finally { await f.clean(); }
  }
});

test('Cover uploads its exact PCM draft, connects SheetSage2 to melody generation, and recovers the actual-score receipt without another POST', async () => {
  const f = await coverFixture();
  try {
    const result = await runYueHttpJob(f.job, f.update, f.options);
    assert.equal(f.posts().length, 2);
    assert.deepEqual(f.state.calls.map(call => new URL(call.url).pathname), ['/object_info', '/queue', '/upload/image', '/prompt', `/history/${f.promptId}`, '/view']);
    assert.deepEqual(f.state.graph['2'], { class_type: 'MupuSheetSage2Cover', inputs: {
      audio_file: f.state.uploadResponse.name, draft_sha256: f.job.draftSha256, job_id: f.job.id,
      score_sha256: f.job.scoreSha256, source_abc: f.job.scoreAbc,
    } });
    assert.equal(f.state.graph['3'].inputs.mode, 'melody');
    assert.deepEqual(f.state.graph['3'].inputs.abc, ['2', 0]);
    assert.equal(f.state.graph['3'].inputs.style, f.job.prompt);
    assert.equal(f.state.graph['3'].inputs.lyrics, '[Intro]\n\n[Pre-Chorus]\n\n[Outro]');
    assert.equal(f.state.graph['13'].inputs.abc_sha256, f.job.abcSha256);
    assert.deepEqual(f.state.graph['13'].inputs.actual_abc, ['2', 0]);
    assert.deepEqual(f.state.graph['13'].inputs.cover_receipt, ['2', 1]);
    const { scoreAbc, ...audit } = f.cover;
    assert.equal(result.scoreAbc, f.actualScore);
    assert.deepEqual(result.coverAudit, audit);
    assert.equal(result.generationAudit.abcSha256, hash(f.actualScore));
    assert.notEqual(result.generationAudit.abcSha256, f.job.abcSha256);
    assert.equal(result.coverAudit.scoreDurationSeconds, 4, 'actual score length is distinct from the 2-second picture length');
    const saved = JSON.parse(await fs.readFile(path.join(f.job.workDir, 'yue-http-result.json'), 'utf8'));
    assert.equal(saved.scoreAbc, f.actualScore);
    assert.deepEqual(saved.coverAudit, audit);
    assert.equal(saved.generationAudit.abcSha256, hash(f.actualScore));

    const initialCalls = f.state.calls.length;
    const recovered = await runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options);
    assert.equal(f.posts().length, 2, 'recovery neither reuploads the draft nor resubmits inference');
    assert.deepEqual(f.state.calls.slice(initialCalls).map(call => new URL(call.url).pathname), [`/history/${f.promptId}`, '/view']);
    assert.deepEqual(recovered.coverAudit, result.coverAudit);
    assert.equal(recovered.scoreAbc, f.actualScore);
    await assert.rejects(runYueHttpJob({ ...f.job, draftSha256: 'b'.repeat(64), recoverOnly: true }, f.update, f.options), { code: 'UNKNOWN_SUBMISSION' });
    assert.equal(f.posts().length, 2, 'another draft cannot reuse this receipt');
    const persisted = await Promise.all((await fs.readdir(f.job.workDir)).map(file => fs.readFile(path.join(f.job.workDir, file))));
    assert.equal(persisted.some(buffer => buffer.includes(TEST_KEY)), false);
  } finally { await f.clean(); }
});

test('Cover refuses old node schemas and a changed local draft before uploading or reserving generation', async () => {
  for (const mutate of [
    f => { delete f.state.info.MupuSheetSage2Cover; },
    f => { delete f.state.info.MupuSheetSage2Cover.input.required.source_abc; },
    f => { delete f.state.info.MupuYuE2Audit.input.optional.actual_abc; },
    f => { delete f.state.info.MupuYuE2Audit.input.optional.cover_receipt; },
    async f => { const bytes = Buffer.from(f.draft); bytes.writeInt16LE(1000, 44); await fs.writeFile(f.job.draftSongPath, bytes); },
  ]) {
    const f = await coverFixture();
    try {
      await mutate(f);
      await assert.rejects(runYueHttpJob(f.job, f.update, f.options), { code: 'YUE_PREFLIGHT_ERROR' });
      assert.equal(f.posts().length, 0);
      assert.deepEqual(await fs.readdir(f.job.workDir), ['draft-song.wav']);
    } finally { await f.clean(); }
  }
});

test('Cover rejects an upload acknowledgement for another file or directory without posting a generation', async () => {
  for (const field of [{ name: 'other.wav' }, { name: '../draft.wav' }, { subfolder: 'other-folder' }, { type: 'output' }]) {
    const f = await coverFixture();
    try {
      Object.assign(f.state.uploadResponse, field);
      await assert.rejects(runYueHttpJob(f.job, f.update, f.options), { code: 'YUE_PREFLIGHT_ERROR' });
      assert.equal(f.posts().length, 1);
      assert.equal(new URL(f.posts()[0].url).pathname, '/upload/image');
      assert.deepEqual(await fs.readdir(f.job.workDir), ['draft-song.wav']);
    } finally { await f.clean(); }
  }
});

test('Cover rejects unrelated, altered, vocal or incomplete transcription receipts before audio download', async () => {
  for (const mutate of [
    f => { f.cover.jobId = randomUUID(); },
    ...['draftSha256', 'scoreSha256', 'sourceAbcSha256', 'abcSha256'].map(field => f => { f.cover[field] = '0'.repeat(64); }),
    f => { f.cover.scoreAbc += '\nchanged'; },
    f => { f.cover.scoreAbc += '\nw: sung words'; f.cover.abcSha256 = hash(f.cover.scoreAbc); },
    f => { f.cover.instrumentalOnlyVerified = false; },
    f => { f.cover.melodyPreserved = false; },
    f => { f.cover.sourceDurationSeconds = 2.2; },
    f => { delete f.cover.scoreDurationSeconds; },
    f => { f.cover.scoreDurationSeconds = 0; },
    f => { f.cover.scoreDurationSeconds = 911; },
    f => { f.audit.abcSha256 = f.job.abcSha256; },
  ]) {
    const f = await coverFixture();
    try {
      mutate(f);
      f.state.history[f.promptId].outputs['2'].text = [JSON.stringify(f.cover)];
      f.state.history[f.promptId].outputs['13'].text = [JSON.stringify(f.audit)];
      await assert.rejects(runYueHttpJob(f.job, f.update, f.options), { code: 'YUE_RESULT_ERROR' });
      assert.equal(f.state.calls.some(call => new URL(call.url).pathname === '/view'), false);
      assert.equal(f.posts().length, 2);
      const files = await fs.readdir(f.job.workDir);
      assert.equal(files.includes('yue-candidate.flac'), false);
      assert.equal(files.includes('yue-http-result.json'), false);
    } finally { await f.clean(); }
  }
});

test('Cover missing transcription receipt and a failed history read recover only the original prompt', async () => {
  const f = await coverFixture();
  try {
    delete f.state.history[f.promptId].outputs['2'];
    await assert.rejects(runYueHttpJob(f.job, f.update, f.options), { code: 'YUE_RESULT_ERROR' });
    assert.equal(f.posts().length, 2);
    const uploadHandler = f.state.handler;
    f.state.handler = async (url, request) => url.pathname.startsWith('/history/') ? json({ unsafeEcho: TEST_KEY }, 401) : uploadHandler(url, request);
    await assert.rejects(runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options), error => error.code === 'UNKNOWN_SUBMISSION' && !error.message.includes(TEST_KEY));
    assert.equal(f.posts().length, 2);
    f.state.handler = uploadHandler;
    f.state.history[f.promptId].outputs['2'] = { text: [JSON.stringify(f.cover)] };
    const result = await runYueHttpJob({ ...f.job, recoverOnly: true }, f.update, f.options);
    assert.equal(result.scoreAbc, f.actualScore);
    assert.equal(f.posts().length, 2);
  } finally { await f.clean(); }
});

test('900 second preview scores preserve the complete native duration and audit without a legacy 180 second cap', async () => {
  const f=await fixture();
  try {
    f.job.videoDuration=900;
    Object.assign(f.audit,{frames:22500,durationSeconds:900});
    f.state.history[f.promptId].outputs['13'].text=[JSON.stringify(f.audit)];
    f.state.audio=flac({frames:900*48000});
    const result=await runYueHttpJob(f.job,f.update,{...f.options,timeoutMs:1000});
    assert.equal(f.state.graph['3'].inputs.max_duration,900);
    assert.equal(result.generationAudit.durationSeconds,900);
    assert.equal(result.candidates[0].duration,900);
    await runYueHttpJob({...f.job,recoverOnly:true},f.update,f.options);
    assert.equal(f.posts().length,1,'recovery cannot resubmit');
  } finally {await f.clean();}
});


test('configured origins keep authenticated requests and redirects bound to exactly one target', async () => {
  const origin='https://music.example.test',calls=[];
  const credentials=httpSupport.validateCredentials({url:origin,apiKey:TEST_KEY});
  const request=httpSupport.createRequest(credentials,async(url,options)=>{calls.push({url,options});return json({ok:true});});
  assert.deepEqual(await request('/object_info'),{ok:true});assert.equal(calls[0].url,origin+'/object_info');assert.equal(calls[0].options.headers.Authorization,'Bearer '+TEST_KEY);
  await assert.rejects(request('https://other.example.test/object_info'));assert.equal(calls.length,1);
  const redirected=httpSupport.createRequest(credentials,async()=>({status:200,url:'https://other.example.test/object_info',body:{cancel:async()=>{}}}));
  await assert.rejects(redirected('/object_info'),error=>!error.message.includes(TEST_KEY));
});
