'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCompanyConnection } = require('./company-connection.cjs');

const YUE = 'http://127.0.0.1:8189/object_info';
const UPDATES = 'http://127.0.0.1:8190/health';
const TEST_KEY = 'fake-company-key-for-test-only-123456789';
const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers });
const health = { status: 'ok', service: 'mupu-update-server', feed: '/updates/', manifestReady: true };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function objectInfo() {
  const names = ['CheckpointLoaderSimple', 'YuE2GenerateMusic', 'EmptyYuE2LatentAudio', 'ConditioningZeroOut',
    'CFGGuider', 'RandomNoise', 'KSamplerSelect', 'BasicScheduler', 'SamplerCustomAdvanced', 'VAEDecodeAudio', 'SaveAudio', 'MupuYuE2Audit'];
  const info = Object.fromEntries(names.map(name => [name, { input: { required: {} } }]));
  info.CheckpointLoaderSimple.input.required.ckpt_name = [['yue2_3b_bf16.safetensors']];
  for (const [name, fields] of Object.entries({
    YuE2GenerateMusic: ['clip', 'style', 'lyrics', 'abc', 'seed', 'mode', 'max_duration', 'temperature', 'top_p', 'top_k', 'repetition_penalty', 'cfg_scale'],
    EmptyYuE2LatentAudio: ['seconds', 'batch_size'],
    MupuYuE2Audit: ['conditioning', 'seconds', 'job_id', 'abc_sha256'],
  })) info[name].input.required = Object.fromEntries(fields.map(field => [field, ['STRING']]));
  return info;
}

function fixture(t, overrides = {}) {
  const calls = [];
  const manager = createCompanyConnection({
    env:{MUPU_YUE_ORIGIN:'http://127.0.0.1:8189',MUPU_UPDATE_HEALTH_URL:UPDATES},
    getCredentials: async () => ({ url: 'http://127.0.0.1:8189', apiKey: TEST_KEY }),
    fetch: async (url, options) => { calls.push({ url, options }); return json(url === YUE ? objectInfo() : health); },
    ...overrides,
  });
  t.after(() => manager.dispose());
  return { manager, calls };
}

test('successful checks use only configured read-only endpoints; credentials stay on YuE2', async t => {
  const { manager, calls } = fixture(t);
  const states = [];
  manager.subscribe(value => states.push(value));
  const pending = manager.check();
  assert.equal(manager.check(), pending);
  const result = await pending;
  assert.equal(result.status, 'connected');
  assert.equal(result.checking, false);
  assert.ok(Date.parse(result.checkedAt));
  assert.equal(result.nextCheckAt, null);
  assert.deepEqual(calls.map(call => call.url).sort(), [YUE, UPDATES].sort());
  for (const call of calls) {
    assert.equal(call.options.method, 'GET');
    assert.equal(call.options.redirect, 'manual');
    assert.equal(call.options.credentials, 'omit');
    assert.equal(call.options.body, undefined);
    assert.equal(call.options.headers.Authorization, call.url === YUE ? `Bearer ${TEST_KEY}` : undefined);
  }
  assert.equal(JSON.stringify(states).includes(TEST_KEY), false);
  result.yue.status = 'modified';
  assert.equal(manager.getState().yue.status, 'connected');
});

test('missing or wrong-target credentials never send a key while update detection still works', async t => {
  for (const getCredentials of [async () => undefined, async () => { throw new Error(TEST_KEY); },
    async () => ({ url: 'https://example.org', apiKey: TEST_KEY }),
    async () => ({ url: 'http://127.0.0.1:8189', apiKey: 'bad key' })]) {
    const calls = [];
    const { manager } = fixture(t, { getCredentials,
      fetch: async (url, options) => { calls.push({ url, options }); return json(health); } });
    const result = await manager.check();
    assert.equal(result.yue.status, 'not-configured');
    assert.equal(result.status, 'connected');
    assert.deepEqual(calls.map(call => call.url), [UPDATES]);
    assert.equal(JSON.stringify(result).includes(TEST_KEY), false);
  }
});

test('authentication, model readiness, and generic service errors remain distinct and sanitized', async t => {
  for (const scenario of [
    { response: () => json({ message: TEST_KEY }, 401), status: 'auth-failed' },
    { response: () => json({ message: TEST_KEY }, 403), status: 'auth-failed' },
    { response: () => json({ error: TEST_KEY }, 500), status: 'service-error' },
    { response: () => json({}), status: 'model-not-ready' },
    { response: () => { const info = objectInfo(); delete info.MupuYuE2Audit.input.required.abc_sha256; return json(info); }, status: 'model-not-ready' },
    { response: () => { const info = objectInfo(); info.CheckpointLoaderSimple.input.required.ckpt_name = [['other-model']]; return json(info); }, status: 'model-not-ready' },
  ]) {
    const { manager } = fixture(t, { fetch: async url => url === YUE ? scenario.response() : json(health) });
    const result = await manager.check();
    assert.equal(result.yue.status, scenario.status);
    assert.equal(result.updates.status, 'connected');
    assert.equal(JSON.stringify(result).includes(TEST_KEY), false);
  }
});

test('unreachable does not claim the computer is outside the company network', async t => {
  const { manager } = fixture(t, { fetch: async () => { throw new Error(`transport includes ${TEST_KEY}`); } });
  const result = await manager.check();
  assert.equal(result.status, 'unavailable');
  assert.equal(result.yue.status, 'unreachable');
  assert.equal(result.updates.status, 'unreachable');
  assert.match(result.message, /服务地址.*网络连接.*服务已启动/);
  assert.doesNotMatch(JSON.stringify(result), /不在内网|TEST_KEY|transport includes/);
  assert.equal(JSON.stringify(result).includes(TEST_KEY), false);
});

test('request and credential deadlines finish even when the injected operation ignores AbortSignal', async t => {
  const { manager } = fixture(t, { timeoutMs: 15, fetch: () => new Promise(() => {}) });
  const result = await manager.check();
  assert.equal(result.yue.status, 'timeout');
  assert.equal(result.updates.status, 'timeout');
  const credentialCase = fixture(t, { timeoutMs: 15, getCredentials: () => new Promise(() => {}) });
  assert.equal((await credentialCase.manager.check()).yue.status, 'timeout');
  assert.deepEqual(credentialCase.calls.map(call => call.url), [UPDATES]);
});

test('redirects, invalid and oversized responses fail closed without following or exposing content', async t => {
  const badResponses = [
    () => new Response(TEST_KEY, { status: 302, headers: { location: 'https://example.org' } }),
    () => ({ status: 200, redirected: true, url: 'https://example.org', body: { cancel: async () => {} } }),
    () => ({ status: 200, url: 'http://127.0.0.1:8189/other', body: { cancel: async () => {} } }),
    () => new Response(`invalid-json-${TEST_KEY}`, { status: 200 }),
    () => json({}, 200, { 'Content-Length': '10000001' }),
    () => json({}, 200, { 'Content-Length': 'bad' }),
    () => ({ status: 200, headers: new Headers(), body: (async function* () { yield Buffer.alloc(10_000_001); })() }),
    () => ({ status: 200, headers: new Headers(), arrayBuffer: async () => { throw new Error('must not read an unbounded fallback'); } }),
  ];
  for (const createResponse of badResponses) {
    const { manager } = fixture(t, { fetch: async url => url === YUE ? createResponse() : json(health) });
    const result = await manager.check();
    assert.equal(result.yue.status, 'service-error');
    assert.equal(JSON.stringify(result).includes(TEST_KEY), false);
  }
});

test('an unrelated or unready update health response is not connected', async t => {
  for (const updateResponse of [{ ok: true }, { ...health, service: 'other' }, { ...health, manifestReady: false }]) {
    const { manager } = fixture(t, { fetch: async url => json(url === YUE ? objectInfo() : updateResponse) });
    assert.equal((await manager.check()).updates.status, 'service-error');
  }
});

test('start is nonblocking and idempotent, then retries failed services automatically', async t => {
  const calls = [];
  const { manager } = fixture(t, { intervalMs: 15, fetch: async (url, options) => {
    calls.push({ url, options });
    if (calls.length <= 2) throw new Error('First connection is temporarily unavailable.');
    return json(url === YUE ? objectInfo() : health);
  } });
  const states = [];
  manager.subscribe(value => states.push(value));
  assert.equal(manager.start(), undefined);
  manager.start();
  assert.equal((await manager.check()).status, 'unavailable');
  assert.equal(calls.length, 2);
  assert.ok(manager.getState().nextCheckAt);
  const deadline = Date.now() + 1000;
  while (manager.getState().status !== 'connected' && Date.now() < deadline) await sleep(5);
  assert.equal(manager.getState().status, 'connected');
  manager.dispose();
  assert.equal(calls.length, 4);
  assert.ok(states.some(value => value.nextCheckAt));
});

test('dispose cancels active checks and retry timers without later subscriptions or requests', async t => {
  const signals = [];
  const { manager } = fixture(t, { intervalMs: 15, fetch: async (_url, options) => {
    signals.push(options.signal); return new Promise(() => {});
  } });
  let notifications = 0;
  manager.subscribe(() => { notifications += 1; });
  manager.start();
  const pending = manager.check();
  while (signals.length < 2) await sleep(1);
  manager.dispose();
  const lastCount = notifications;
  await pending;
  await sleep(30);
  assert.ok(signals.every(signal => signal.aborted));
  assert.equal(notifications, lastCount);
  assert.equal(manager.getState().checking, false);
  assert.equal(manager.getState().nextCheckAt, null);
  await manager.check(); manager.start();
  assert.equal(signals.length, 2);
});

test('unsubscribing and throwing observers cannot stop a connection check', async t => {
  const { manager } = fixture(t);
  let removedCalls = 0;
  const unsubscribe = manager.subscribe(() => { removedCalls += 1; });
  unsubscribe();
  manager.subscribe(() => { throw new Error('view failed'); });
  assert.equal((await manager.check()).status, 'connected');
  assert.equal(removedCalls, 0);
});

test('disposal from the initial checking observer does not start network requests', async t => {
  const { manager, calls } = fixture(t);
  manager.subscribe(() => manager.dispose());
  await manager.check();
  assert.equal(calls.length, 0);
  assert.equal(manager.getState().checking, false);
});


test('public defaults never request or retry an unconfigured model or update service', async t => {
  const {manager,calls}=fixture(t,{env:{},getCredentials:async()=>undefined,intervalMs:10});
  manager.start();const state=await manager.check();await sleep(35);
  assert.deepEqual(calls,[]);assert.equal(state.yue.status,'not-configured');assert.equal(state.updates.status,'not-configured');
  assert.equal(manager.getState().nextCheckAt,null);
});

test('a configured custom model origin is independent of an absent update health endpoint', async t => {
  const origin='https://music.example.test',calls=[];
  const {manager}=fixture(t,{env:{MUPU_YUE_ORIGIN:origin},getCredentials:async()=>({url:origin,apiKey:TEST_KEY}),fetch:async(url,options)=>{calls.push({url,options});return json(objectInfo());}});
  const state=await manager.check();assert.equal(state.status,'connected');assert.equal(state.updates.status,'not-configured');
  assert.deepEqual(calls.map(call=>call.url),[origin+'/object_info']);assert.equal(calls[0].options.headers.Authorization,'Bearer '+TEST_KEY);
});

test('invalid update health URLs cannot send requests or credentials', async t => {
  for(const value of ['https://user:secret@example.test/health','file:///health','http://example.test/health?token=secret']){
    const {manager,calls}=fixture(t,{env:{MUPU_UPDATE_HEALTH_URL:value},getCredentials:async()=>undefined});
    const state=await manager.check();assert.deepEqual(calls,[]);assert.equal(state.updates.status,'not-configured');assert.equal(JSON.stringify(state).includes('secret'),false);
  }
});
