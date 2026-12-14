'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
const m = require('./mupu-agent.cjs'), suno = require('./mupu-suno-skill.cjs');
function request(guided = false, options) {
  const r = { version: 1, requestId: crypto.randomUUID(), transport: suno.TRANSPORT,
    project: { name: 'Offline fixture', motionGuide: { sourceSha256: 'a'.repeat(64) } }, requestedRoute: guided ? 'guided-draft' : 'structure-original', actualRoute: guided ? 'guided-draft' : 'structure-original',
    fields: { provider: 'suno', mode: guided ? 'arrange-draft' : 'text', prompt: 'Solemn minor-key orchestral underscore. ' + 'Develop the connected theme through restrained strings, low brass and varied drums. '.repeat(18) },
    files: guided ? { draftSong: { path: 'not-used.wav', sha256: 'a'.repeat(64) } } : {}, bindings: {}, ...(options ? { sunoOptions: options } : {}) };
  r.suno = suno.nativeRequest(r); r.fingerprint = m.requestFingerprint(r); return r;
}
test('native structure uses complete tags, instrumental Custom and no audio or unsupported duration', () => {
  const r = request(), b = r.suno.body; assert.equal(b.tags, r.fields.prompt); assert.ok(b.tags.length > 950); assert.ok(b.prompt.trim()); assert.match(b.prompt, /instrumental/); assert.notEqual(b.prompt, b.tags);
  assert.equal(b.instrumental, true); assert.equal(b.custom_mode, true); assert.equal(b.variety, 0); assert.equal(b.max_mode, false);
  for (const key of ['duration', 'audio_weight', 'continue_serial_no', 'reference_operation']) assert.equal(Object.hasOwn(b, key), false);
});
test('real preview maps to add_instrumental; explicit zero and false survive', () => {
  const b = request(true).suno.body; assert.equal(b.reference_operation, 'add_instrumental'); assert.equal(b.audio_weight, .3); assert.equal(b.style_weight, 1); assert.equal(b.weirdness_constraint, .6);
  const explicit = request(true, { audio_weight: 0, style_weight: 0, weirdness_constraint: 0, variety: 0, max_mode: false }).suno.body;
  for (const key of ['audio_weight', 'style_weight', 'weirdness_constraint', 'variety']) assert.equal(explicit[key], 0); assert.equal(explicit.max_mode, false);
  assert.throws(() => request(true, { weirdness_constraint: .9 }), /官方范围/);
});
test('official request fields are bound to the frozen fingerprint', () => {
  const r = request(), before = r.fingerprint; r.suno.body.tags += 'mutated'; assert.notEqual(m.requestFingerprint(r), before);
});
test('unapproved auth remains pending with original action URL and never reaches business calls', async () => {
  const root = await fs.mkdtemp(path.join(m.ROOT, 'qa-output', 'suno-skill-mcp-20261111', 'auth-fixture-'));
  const r = request(), file = path.join(root, 'request.json'); await m.writeJson(file, r); const calls = [];
  const action = { type: 'open_url', url: 'https://example.invalid/authorization-test' };
  const result = await suno.execute('submit', { requestFile: file, projectDirectory: root }, { client: async args => { calls.push(args); return { status: 'pending', action }; } });
  assert.deepEqual(calls, [['auth', 'verify']]); assert.deepEqual(result.action, action); assert.equal(result.submitted, false);
  assert.deepEqual(await fs.readdir(path.join(root, 'references', 'bgm', 'mupu', 'suno-skill')), []);
});
test('recovery queries original task IDs only, retains every successful candidate and does not persist media URLs', async () => {
  const root = await fs.mkdtemp(path.join(m.ROOT, 'qa-output', 'suno-skill-mcp-20261111', 'recovery-fixture-'));
  const r = request(), file = path.join(root, 'request.json'); await m.writeJson(file, r);
  const dir = path.join(await m.workspace({ projectDirectory: root }), 'suno-skill'); await fs.mkdir(dir);
  const ledger = path.join(dir, r.requestId + '.json'); await m.writeJson(ledger, { fingerprint: r.fingerprint, taskIds: ['task_A', 'task_B'], generationAttempted: true });
  const calls = [], result = await suno.execute('recover', { requestFile: file, projectDirectory: root, wait: false }, { client: async args => {
    calls.push(args); if (args[0] === 'auth') return { status: 'authorized' };
    return { tasks: ['task_A', 'task_B'].map(serial_no => ({ serial_no, status: 2, title: serial_no, duration: 60, play_url: 'https://example.invalid/' + serial_no })) };
  } });
  assert.equal(result.status, 'completed'); assert.equal(result.candidates.length, 2);
  assert.ok(calls.every(args => args[0] === 'auth' || args[1] === 'GET')); assert.ok(calls[1][2].includes('task_A,task_B'));
  assert.equal((await fs.readFile(ledger, 'utf8')).includes('https://'), false);
});
test('unknown creation inspects recent works and never creates another task', async () => {
  const root = await fs.mkdtemp(path.join(m.ROOT, 'qa-output', 'suno-skill-mcp-20261111', 'unknown-fixture-'));
  const r = request(), file = path.join(root, 'request.json'); await m.writeJson(file, r);
  const dir = path.join(await m.workspace({ projectDirectory: root }), 'suno-skill'); await fs.mkdir(dir);
  await m.writeJson(path.join(dir, r.requestId + '.json'), { fingerprint: r.fingerprint, generationAttempted: true });
  const calls = [], result = await suno.execute('submit', { requestFile: file, projectDirectory: root }, { client: async args => { calls.push(args); return args[0] === 'auth' ? { status: 'authorized' } : { list: [] }; } });
  assert.equal(result.status, 'unknown'); assert.ok(calls.every(args => args[0] === 'auth' || args[1] === 'GET'));
});
