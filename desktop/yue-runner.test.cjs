'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { runYueJob: configuredJob, validateInput, companyPaths, launcherArgs } = require('./yue-runner.cjs');
const TEST_ENV={MUPU_YUE_HOST:'192.168.50.8',MUPU_YUE_ROOT:'D:\\ComfyUI'};
const runYueJob=(job,update,options={})=>configuredJob(job,update,{...options,env:{...TEST_ENV,...(options.env||{})}});
const hash = input => createHash('sha256').update(input).digest('hex');

async function fixture() {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-'));
  const scoreAbc = 'X:1\nT:\nM:4/4\nL:1/4\nQ:1/4=120\nV: Vocal\nV: Ins\nK:C\nV: Vocal\nz4|\nV: Ins\nC D E F|\n';
  const job = { id: randomUUID(), workDir, prompt: 'Instrumental "piano" $x `test`', scoreAbc,
    scoreSha256: 'a'.repeat(64), abcSha256: hash(scoreAbc), videoDuration: 2, seed: 42 };
  const remote = new Map();
  let launches = 0;
  const audio = Buffer.from('fLaC' + 'verified-generated-audio'.repeat(10));
  const statuses = [{ id: job.id, status: 'completed', stage: 'completed', submitted: true, promptId: randomUUID(),
    generationAudit: { truncated: false, frames: 51, durationSeconds: 2.04, abcSha256: job.abcSha256 },
    candidates: [{ filename: 'candidate.flac', sha256: hash(audio), size: audio.length, duration: 2.03 }] }];
  const transport = {
    mkdir: async () => {},
    write: async (file, value) => { if (remote.has(file)) return false; remote.set(file, value); return true; },
    read: async file => file.endsWith('status.json') ? statuses[0] : remote.get(file) || null,
    copy: async (source, destination) => {
      if (source.endsWith('candidate.flac')) await fs.writeFile(destination, audio);
      else remote.set(destination, await fs.readFile(source));
    },
    launch: async args => { launches++; return { stdout: JSON.stringify({ ReturnValue: 0, ProcessId: 12345 }) }; },
  };
  return { job, remote, audio, statuses, transport, launches: () => launches,
    clean: () => fs.rm(workDir, { recursive: true, force: true }) };
}

test('validates private company destinations and never embeds style or ABC in argv', () => {
  const id = randomUUID();
  assert.throws(()=>companyPaths(id,{}),/MUPU_YUE_HOST/);
  assert.throws(()=>companyPaths(id,{MUPU_YUE_HOST:TEST_ENV.MUPU_YUE_HOST}),/MUPU_YUE_ROOT/);
  const locations = companyPaths(id, TEST_ENV);
  assert.equal(locations.shareDir, `\\\\192.168.50.8\\D$\\ComfyUI\\mupu-jobs\\${id}`);
  const args = launcherArgs(locations, id, path.join(__dirname, 'yue-launch.ps1'));
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.match(args[3], /New-CimSessionOption -Protocol Dcom/);
  assert.match(args[3], /-CompanyHost '192\.168\.50\.8' -RemoteRoot 'D:\\ComfyUI' -JobId '[0-9a-f-]+'/);
  assert.equal(/ExecutionPolicy|Bypass/i.test(args.join(' ')), false);
  assert.throws(() => launcherArgs({ ...locations, host: "10.1.1.1';whoami" }, id, path.join(__dirname, 'yue-launch.ps1')));
  for (const host of ['8.8.8.8', '10.1.1.999', '10.0.0.1;whoami', 'localhost', '10.1.1.1\\C$']) {
    assert.throws(() => companyPaths(id, { ...TEST_ENV, MUPU_YUE_HOST: host }));
  }
  for (const root of ['D:\\comfyui\\..\\Windows', 'D:\\x";whoami', '\\\\server\\share', 'D:\\x\\.']) {
    assert.throws(() => companyPaths(id, { ...TEST_ENV, MUPU_YUE_ROOT: root }));
  }
});

test('text plan validates independently and unsupported Windows transport fails before any remote side effect', async () => {
  const f = await fixture();
  try {
    const { scoreAbc, abcSha256, ...base } = f.job;
    const plan = { bpm: 100, cues: [] };
    const text = { ...base, mode: 'text', inputKind: 'picture-structure', plan, planSha256: hash(JSON.stringify(plan)) };
    const input = validateInput(text);
    assert.equal(input.mode, 'text'); assert.equal(input.provider, 'yue2'); assert.equal(Object.hasOwn(input, 'scoreAbc'), false);
    await assert.rejects(runYueJob(text, async () => {}, { transport: f.transport }), /旧 Windows 直连不支持/);
    assert.equal(f.launches(), 0); assert.equal(f.remote.size, 0); assert.deepEqual(await fs.readdir(f.job.workDir), []);
  } finally { await f.clean(); }
});

test('rejects modified ABC/hash or invalid task before any transport action', async () => {
  const f = await fixture();
  try {
    assert.throws(() => validateInput({ ...f.job, scoreAbc: f.job.scoreAbc + 'C' }), /校验/);
    assert.throws(() => validateInput({ ...f.job, id: '../elsewhere' }));
    assert.throws(() => validateInput({ ...f.job, videoDuration: NaN }));
    await assert.rejects(runYueJob({ ...f.job, abcSha256: '0'.repeat(64) }, async () => {}, { transport: f.transport }), /校验/);
    assert.equal(f.remote.size, 0);
  } finally { await f.clean(); }
});

test('persists reservation before process create, verifies returned audio, and resumes without launch', async () => {
  const f = await fixture();
  const updates = [];
  const originalLaunch = f.transport.launch;
  f.transport.launch = async args => {
    assert.equal(updates[0].stage, 'remote_reserved');
    const persisted = JSON.parse(await fs.readFile(path.join(f.job.workDir, 'yue-remote-attempt.json'), 'utf8'));
    assert.equal(persisted.attempted, true);
    assert.equal(args.includes(f.job.prompt), false);
    return originalLaunch(args);
  };
  try {
    const result = await runYueJob(f.job, async patch => updates.push(patch), { transport: f.transport });
    assert.equal(result.candidates[0].duration, 2.03); // Preserve actual duration; never trim to target.
    assert.deepEqual(await fs.readFile(result.candidates[0].path), f.audio);
    await runYueJob(f.job, async () => {}, { transport: f.transport });
    assert.equal(f.launches(), 1);
    await assert.rejects(runYueJob({ ...f.job, prompt: 'different style' }, async () => {}, { transport: f.transport }), /不一致/);
    assert.equal(f.launches(), 1);
  } finally { await f.clean(); }
});

test('lost launch response remains unknown and cannot launch twice', async () => {
  const f = await fixture();
  let launchCount = 0;
  f.transport.launch = async () => { launchCount++; throw new Error('DCOM timeout'); };
  try {
    await assert.rejects(runYueJob(f.job, async () => {}, { transport: f.transport }), { code: 'UNKNOWN_SUBMISSION' });
    await runYueJob(f.job, async () => {}, { transport: f.transport });
    assert.equal(launchCount, 1);
  } finally { await f.clean(); }
});

test('clear remote failures retain code and submission state; malformed audio is rejected', async () => {
  const f = await fixture();
  try {
    f.statuses[0] = { id: f.job.id, status: 'error', stage: 'remote_failed', code: 'YUE_PREFLIGHT_ERROR', submitted: false, message: 'Queue busy' };
    await assert.rejects(runYueJob(f.job, async () => {}, { transport: f.transport }), error => error.code === 'YUE_PREFLIGHT_ERROR' && error.submitted === false && error.message === 'Queue busy');
    f.statuses[0] = { id: f.job.id, status: 'completed', stage: 'completed', generationAudit: { truncated: false, frames: 50, durationSeconds: 2, abcSha256: f.job.abcSha256 }, candidates: [{ filename: '..\\other.flac', sha256: hash(f.audio), size: f.audio.length, duration: 2 }] };
    await assert.rejects(runYueJob(f.job, async () => {}, { transport: f.transport }), { code: 'UNKNOWN_SUBMISSION' });
    f.statuses[0].candidates[0].filename = 'candidate.flac';
    f.statuses[0].candidates[0].sha256 = 'f'.repeat(64);
    await assert.rejects(runYueJob(f.job, async () => {}, { transport: f.transport }), /完整性校验/);
    assert.equal(f.launches(), 1);
  } finally { await f.clean(); }
});

test('failed durable update prevents launch and existing reservation prevents later resubmission', async () => {
  const f = await fixture();
  try {
    await assert.rejects(runYueJob(f.job, async () => { throw new Error('Cannot save receipt'); }, { transport: f.transport }), /Cannot save receipt/);
    assert.equal(f.launches(), 0);
    await runYueJob(f.job, async () => {}, { transport: f.transport });
    assert.equal(f.launches(), 0);
  } finally { await f.clean(); }
});

test('recovery requires an existing receipt and never creates a new remote job', async () => {
  const f = await fixture();
  try {
    await assert.rejects(runYueJob({ ...f.job, recoverOnly: true }, async () => {}, { transport: f.transport }), { code: 'UNKNOWN_SUBMISSION' });
    assert.equal(f.remote.size, 0);
    assert.equal(f.launches(), 0);
    await runYueJob(f.job, async () => {}, { transport: f.transport });
    await runYueJob({ ...f.job, recoverOnly: true }, async () => {}, { transport: f.transport });
    assert.equal(f.launches(), 1);
  } finally { await f.clean(); }
});

test('new jobs default to authenticated HTTP and saved transport overrides current settings', async t => {
  const f = await fixture();
  const Module = require('node:module');
  const originalLoad = Module._load;
  const httpCalls = [];
  const getCredentials = async () => { throw new Error('dispatcher must not read credentials'); };
  t.mock.method(Module, '_load', function(request, parent, isMain) {
    if (request === './yue-http-runner.cjs' && parent?.filename === require.resolve('./yue-runner.cjs')) {
      return { runYueHttpJob: async (...args) => { httpCalls.push(args); return { http: true }; } };
    }
    return originalLoad.call(this, request, parent, isMain);
  });
  try {
    assert.deepEqual(await runYueJob(f.job, async () => {}, { env: {}, getCredentials }), { http: true });
    assert.equal(httpCalls.length, 1);
    assert.equal(httpCalls[0][2].getCredentials, getCredentials);
    assert.equal(f.launches(), 0);
    await fs.writeFile(path.join(f.job.workDir, 'yue-remote-attempt.json'), JSON.stringify({
      id: f.job.id, attempted: true, inputSha256: 'b'.repeat(64), transport: 'authenticated-http',
    }));
    await runYueJob({ ...f.job, recoverOnly: true }, async () => {}, { env: { MUPU_YUE_TRANSPORT: 'windows-direct' }, transport: f.transport, getCredentials });
    assert.equal(httpCalls.length, 2);
    assert.equal(f.launches(), 0);
  } finally { await f.clean(); }
});

test('existing Windows receipt stays on its original transport and malformed receipts never submit', async () => {
  const f = await fixture();
  try {
    await runYueJob(f.job, async () => {}, { env: { MUPU_YUE_TRANSPORT: 'windows-direct' }, transport: f.transport });
    await runYueJob({ ...f.job, recoverOnly: true }, async () => {}, { env: {}, transport: f.transport, getCredentials: async () => { throw new Error('no HTTP credentials expected'); } });
    assert.equal(f.launches(), 1);
    const file = path.join(f.job.workDir, 'yue-remote-attempt.json');
    for (const value of ['{not json', JSON.stringify({ id: f.job.id, attempted: true, inputSha256: 'a'.repeat(64), transport: 'other' })]) {
      await fs.writeFile(file, value);
      await assert.rejects(runYueJob(f.job, async () => {}, { transport: f.transport }), { code: 'UNKNOWN_SUBMISSION' });
      assert.equal(f.launches(), 1);
    }
  } finally { await f.clean(); }
});
