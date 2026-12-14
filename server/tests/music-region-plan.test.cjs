'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { POST, planRegion, planWithCli, validateRequestBody, parseScore, readNotes, applyChanges, prompt, managedConfig, runProcess } = require('../src/music-region-plan.cjs');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const SCORE = ['X:1', 'T:', 'M:4/4', 'L:1/32', 'Q:1/4=120',
  'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"',
  'V: Ins clef=treble name="Ins Melody" snm="Inst."', 'K:C', '% intro',
  'V: Vocal', '"Dm"z32|', 'V: Ins', 'C8D8E8F8|',
  'V: Vocal', '"Bb"z32|', 'V: Ins', 'G8A8B8c8|',
  '% outro', 'V: Vocal', 'M:1/4', '"F"z8|', 'V: Ins', 'M:1/4', 'c4z4|', ''].join('\n');
function body(overrides = {}) {
  return { scoreAbc: SCORE, sourceAbcSha256: hash(SCORE), stylePrompt: 'Solemn Chinese historical underscore, guqin and low bowed strings',
    instruction: '第二小节更有力量，保持主题', startSeconds: 2, endSeconds: 4,
    audioDurationSeconds: 4.5, baseAudioSha256: 'b'.repeat(64), ...overrides };
}
function request(value = body(), headers = {}) {
  return new Request('http://127.0.0.1:3210/api/music/region-plan', { method: 'POST',
    headers: { origin: 'http://127.0.0.1:3210', 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) });
}
function plan(overrides = {}) {
  return { changes: [{ barIndex: 1, notes: 'G8G8c8c8|' }], summary: '加强中段的旋律推进，保持原主题与速度。',
    stylePrompt: 'Solemn Chinese historical underscore, guqin, low bowed strings and firmer restrained percussion', ...overrides };
}

test('native score parser maps selected audio time to bars and retains ending meter', () => {
  const parsed = parseScore(SCORE);
  assert.equal(parsed.bpm, 120);
  assert.equal(parsed.totalTicks, 72);
  assert.equal(parsed.nominalDurationSeconds, 4.5);
  assert.deepEqual(parsed.bars.map(bar => bar.ticks), [32, 32, 8]);
  const input = validateRequestBody(body({ audioDurationSeconds: 9, startSeconds: 4, endSeconds: 8 }));
  assert.deepEqual(input.selectedBars, [1]);
  assert.equal(input.scoreTimingScale, 2);
});

test('only selected Ins line changes; all headers, Vocal chords, meter and other bars remain exact', async () => {
  const result = await planRegion(body(), { planner: async () => plan() });
  assert.equal(result.editedScoreAbc, SCORE.replace('G8A8B8c8|', 'G8G8c8c8|'));
  assert.deepEqual(result.changedBars, [1]);
  assert.equal(result.editedAbcSha256, hash(result.editedScoreAbc));
  assert.equal(result.baseAudioSha256, 'b'.repeat(64));
  assert.match(result.stylePrompt, /^Instrumental music only\./);
});

test('instrumentation-only instruction may preserve all notes and change style', async () => {
  const result = await planRegion(body({ instruction: '这段鼓弱一点，钢琴换弦乐' }), { planner: async () => plan({ changes: [] }) });
  assert.equal(result.editedScoreAbc, SCORE);
  assert.deepEqual(result.changedBars, []);
});

test('no effective musical change is rejected', () => {
  assert.throws(() => applyChanges(validateRequestBody(body()), plan({ changes: [], stylePrompt: body().stylePrompt })), { code: 'NO_EFFECTIVE_CHANGE' });
});

test('source fingerprint tampering fails before calling planner', async () => {
  let called = false;
  await assert.rejects(planRegion(body({ scoreAbc: SCORE.replace('C8', 'D8') }), { planner: async () => { called = true; } }), { code: 'SOURCE_SCORE_CHANGED' });
  assert.equal(called, false);
});

test('strict request bounds reject negative, overlong, zero ranges, malformed hashes and fields', () => {
  for (const change of [{ startSeconds: -1 }, { endSeconds: 5 }, { startSeconds: 4, endSeconds: 4 },
    { audioDurationSeconds: 901 }, { baseAudioSha256: 'oops' }, { instruction: '' },
    { extra: true }, { startSeconds: NaN }, { stylePrompt: 'https://example.com/music' }]) {
    assert.throws(() => validateRequestBody(body(change)));
  }
});
test('local edits preserve long musical instructions and a source beyond the former three-minute cap',()=>{
  const instruction='在选区内保持主题，交替弓弦与电吉他的主伴奏，不改变其它小节。'.repeat(100);
  const stylePrompt='Dark cinematic strings and guitar. '.repeat(300).trim();
  const checked=validateRequestBody(body({instruction,stylePrompt,audioDurationSeconds:360,startSeconds:90,endSeconds:180}));
  assert.equal(checked.instruction,instruction);assert.equal(checked.stylePrompt,stylePrompt);
  assert.ok(checked.selectedBars.length>0);
});

test('bar indices outside selected region and duplicates are rejected', () => {
  const input = validateRequestBody(body());
  for (const changes of [[{ barIndex: 0, notes: 'C8D8E8F8|' }],
    [{ barIndex: 1.5, notes: 'G8G8c8c8|' }]]) assert.throws(() => applyChanges(input, plan({ changes })), { code: 'OUTSIDE_REGION' });
  const wider = validateRequestBody(body({ startSeconds: 0 }));
  assert.throws(() => applyChanges(wider, plan({ changes: [{ barIndex: 1, notes: 'G8G8c8c8|' }, { barIndex: 1, notes: 'G8A8B8c8|' }] })), { code: 'OUTSIDE_REGION' });
});

test('changing duration or sounding boundary anchors is rejected', () => {
  const input = validateRequestBody(body());
  assert.throws(() => applyChanges(input, plan({ changes: [{ barIndex: 1, notes: 'G8A8B8c4|' }] })), { code: 'PLAN_DURATION_CHANGED' });
  assert.throws(() => applyChanges(input, plan({ changes: [{ barIndex: 1, notes: '^G8A8B8c8|' }] })), { code: 'BOUNDARY_CHANGED' });
  assert.throws(() => applyChanges(input, plan({ changes: [{ barIndex: 1, notes: 'G8A8B8^c8|' }] })), { code: 'BOUNDARY_CHANGED' });
});

test('headers, lyrics, code, URL, chords and unsupported ABC cannot enter an instrumental line', () => {
  const input = validateRequestBody(body());
  for (const notes of ['G8A8B8c8|\nQ:1/4=99', 'w: singing|', '```js|', 'https://x.test|', '"Dm"G32|', '[GB]32|', 'G0A8B8c8|', 'G8A8B8c8||', 'G8/A8B8c8|']) {
    assert.throws(() => applyChanges(input, plan({ changes: [{ barIndex: 1, notes }] })));
  }
});

test('vocal sounds in original or proposed style fail pure instrumental gate', () => {
  const score = SCORE.replace('"Dm"z32|', '"Dm"C32|');
  assert.throws(() => validateRequestBody(body({ scoreAbc: score, sourceAbcSha256: hash(score) })), { code: 'VOCALS_REJECTED' });
  for (const stylePrompt of ['Epic choir and drums', 'warm singing voice', '电子说唱']) {
    assert.throws(() => applyChanges(validateRequestBody(body()), plan({ stylePrompt })), { code: 'VOCALS_REJECTED' });
  }
});

test('whole-score answer or extra change fields cannot bypass bounded edits', () => {
  const input = validateRequestBody(body());
  assert.throws(() => applyChanges(input, { ...plan(), scoreAbc: SCORE }), { code: 'INVALID_PLAN' });
  assert.throws(() => applyChanges(input, plan({ changes: [{ barIndex: 1, notes: 'G8G8c8c8|', vocal: 'C32' }] })), { code: 'OUTSIDE_REGION' });
});

test('prompt provides complete source, explicit allowed bars, anchors and no-tool instruction', () => {
  const value = prompt(validateRequestBody(body()));
  assert.match(value, /Do not call tools/);
  assert.match(value, /allowedBars.*\[1\]/);
  assert.match(value, /boundaryAnchors/);
  assert.match(value, /Vocal.*rests/);
  assert.match(value, /changes:\[\] is allowed/);
});

test('POST rejects foreign or sibling origin and cross-site metadata without planner execution', async () => {
  let called = false;
  for (const headers of [{ origin: 'https://evil.example' }, { origin: 'http://localhost:3210' }, { origin: '' }, { 'sec-fetch-site': 'same-site' }]) {
    const response = await POST(request(body(), headers), { planner: async () => { called = true; return plan(); } });
    assert.equal(response.status, 403);
  }
  assert.equal(called, false);
});

test('POST validates JSON and returns a private bounded response', async () => {
  const good = await POST(request(), { planner: async () => plan() });
  assert.equal(good.status, 200);
  assert.equal(good.headers.get('cache-control'), 'no-store, private');
  assert.equal((await good.json()).editedAbcSha256.length, 64);
  const bad = new Request('http://127.0.0.1:3210/api/music/region-plan', { method: 'POST', headers: { origin: 'http://127.0.0.1:3210', 'content-type': 'application/json' }, body: '{' });
  assert.equal((await POST(bad)).status, 400);
  const content = await POST(request(body(), { 'content-type': 'text/plain' }));
  assert.equal(content.status, 415);
});

test('POST rejects oversized input before planner and suppresses raw process failure text', async () => {
  const oversized = await POST(request(body({ instruction: 'a'.repeat(330 * 1024) })), { planner: async () => { throw new Error('must not call'); } });
  assert.equal(oversized.status, 413);
  const failed = await POST(request(), { planner: async () => { throw new Error('TOKEN secret raw stderr'); } });
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /TOKEN|secret|stderr/);
});

test('POST serializes a running planner', async () => {
  let release;
  const pending = POST(request(), { planner: () => new Promise(resolve => { release = () => resolve(plan()); }) });
  await new Promise(resolve => setImmediate(resolve));
  const busy = await POST(request(), { planner: async () => plan() });
  assert.equal(busy.status, 429);
  release();
  assert.equal((await pending).status, 200);
});

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-region-test-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const home = path.join(root, 'own-account'), cli = path.join(root, 'codex.exe');
  await fs.mkdir(home);
  await fs.writeFile(cli, 'fake executable, never launched');
  return { root, home, cli, env: { MUPU_MANAGED_CODEX_CLI: cli, MUPU_MANAGED_CODEX_HOME: home, OPENAI_API_KEY: 'must-strip', CODEX_HOME: path.join(root, 'other-account') } };
}

test('managed configuration requires paired absolute app profile and strips inherited provider keys', async t => {
  const f = await fixture(t);
  const value = await managedConfig(f.env);
  assert.equal(value.env.CODEX_HOME, f.home);
  assert.equal(value.env.OPENAI_API_KEY, undefined);
  for (const env of [{}, { MUPU_MANAGED_CODEX_CLI: f.cli }, { ...f.env, MUPU_MANAGED_CODEX_HOME: 'relative' },
    { ...f.env, MUPU_MANAGED_CODEX_HOME: f.env.CODEX_HOME }, { ...f.env, MUPU_MANAGED_CODEX_CLI: '\\\\server\\codex.exe' }]) {
    await assert.rejects(managedConfig(env), { code: 'CODEX_NOT_CONFIGURED' });
  }
  await fs.writeFile(path.join(f.home, 'auth.json'), '{}');
  await assert.rejects(managedConfig(f.env), { code: 'CODEX_PLAINTEXT_CREDENTIALS' });
});

test('CLI checks own ChatGPT login, sends feedback through stdin, fixes safety flags and cleans temporary files', async t => {
  const f = await fixture(t), calls = [];
  const result = await planWithCli(validateRequestBody(body()), undefined, { env: f.env, tempRoot: f.root,
    runProcess: async (config, args, options) => {
      calls.push({ config, args, options });
      if (args.includes('status')) return { code: 0, output: 'Logged in using ChatGPT\n' };
      await fs.writeFile(args[args.indexOf('-o') + 1], JSON.stringify(plan()));
      return { code: 0, output: 'done' };
    } });
  assert.deepEqual(result, plan());
  assert.equal(calls.length, 2);
  assert.equal(calls[1].args.at(-1), '-');
  assert.ok(calls[1].args.includes('--ignore-user-config'));
  assert.ok(calls[1].args.includes('--ephemeral'));
  assert.deepEqual(calls[1].args.slice(3, 5), ['--sandbox', 'read-only']);
  assert.ok(calls[1].args.includes('cli_auth_credentials_store="keyring"'));
  assert.ok(calls[1].args.includes('forced_login_method="chatgpt"'));
  assert.ok(calls[1].args.includes('features.secret_auth_storage=true'));
  assert.doesNotMatch(calls[1].args.join(' '), /第二小节/);
  assert.match(calls[1].options.stdin, /第二小节/);
  assert.equal(calls[1].config.env.CODEX_HOME, f.home);
  assert.equal((await fs.readdir(f.root)).some(name => name.startsWith('mupu-region-')), false);
});

test('signed-out or API-key-only status never triggers planning or automatic OAuth', async t => {
  const f = await fixture(t);
  for (const status of [{ code: 1, output: 'Not logged in' }, { code: 0, output: 'Logged in using an API key: fake' }]) {
    let calls = 0;
    await assert.rejects(planWithCli(validateRequestBody(body()), undefined, { env: f.env,
      runProcess: async () => { calls++; return status; } }), { code: 'CODEX_LOGIN_REQUIRED' });
    assert.equal(calls, 1);
  }
});

test('native child output limits and timeout return fixed messages without secret text', async () => {
  for (const mode of ['oversized', 'timeout']) {
    let killed = false;
    const spawnImpl = () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
      child.kill = () => { killed = true; };
      if (mode === 'oversized') setImmediate(() => child.stderr.write('raw-secret-'.repeat(8000)));
      return child;
    };
    await assert.rejects(runProcess({ cli: '/fake', env: {} }, [], { spawnImpl, timeoutMs: 10, stdin: 'safe' }), error => {
      assert.doesNotMatch(error.message, /raw-secret/);
      return ['CODEX_OUTPUT_LIMIT', 'CODEX_TIMEOUT'].includes(error.code);
    });
    assert.equal(killed, true);
  }
});

test('only native duration values are accepted and explicit duration one is omitted', () => {
  for (const duration of [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48]) {
    assert.equal(readNotes(`C${duration === 1 ? '' : duration}|`).ticks, duration);
  }
  for (const notes of ['C1|', 'z1|', 'C5|', 'D7|', 'E10|', 'F64|', 'G128|', 'A4096|']) assert.throws(() => readNotes(notes), { code: 'INVALID_NOTES' });
});

test('native accidentals propagate by letter across octaves and reset explicitly', () => {
  assert.deepEqual(readNotes('^C8c8=C8c8|').tokens.map(token => token.pitch), [61, 73, 60, 72]);
});

test('complete original score rejects pitch-changing, rest-entering and dangling ties before planning', async () => {
  for (const scoreAbc of [SCORE.replace('C8D8E8F8|', 'C8-D8E8F8|'),
    SCORE.replace('C8D8E8F8|', 'C8D8E8F8-|'),
    SCORE.replace('C8D8E8F8|', 'C8D8E8F8-|').replace('G8A8B8c8|', 'z8A8B8c8|'),
    SCORE.replace('c4z4|', 'c4c4-|')]) {
    let called = false;
    await assert.rejects(planRegion(body({ scoreAbc, sourceAbcSha256: hash(scoreAbc) }), {
      planner: async () => { called = true; return plan(); },
    }), { code: 'INVALID_SCORE_TIE' });
    assert.equal(called, false);
  }
});

test('same-pitch ties preserve an accidental across a barline without altering later notes', () => {
  const source = SCORE.replace('C8D8E8F8|', 'C8D8E8^F8-|').replace('G8A8B8c8|', 'F8A8F8c8|');
  const parsed = parseScore(source);
  assert.equal(parsed.bars[0].tokens.at(-1).pitch, 66);
  assert.equal(parsed.bars[1].tokens[0].pitch, 66);
  assert.equal(parsed.bars[1].tokens[2].pitch, 65);
  const input = validateRequestBody(body({ scoreAbc: source, sourceAbcSha256: hash(source) }));
  const result = applyChanges(input, plan({ changes: [{ barIndex: 1, notes: 'F8G8F8c8|' }] }));
  assert.equal(parseScore(result.editedScoreAbc).bars[1].tokens[0].pitch, 66);
});

test('a proposed invalid internal tie fails even when bar duration and boundary notes are preserved', () => {
  const input = validateRequestBody(body());
  assert.throws(() => applyChanges(input, plan({ changes: [{ barIndex: 1, notes: 'G8A8-B8c8|' }] })), { code: 'PLAN_TIE_INVALID' });
  assert.throws(() => applyChanges(input, plan({ changes: [{ barIndex: 1, notes: 'G8A8-z8c8|' }] })), { code: 'PLAN_TIE_INVALID' });
});

test('parses the real builder across 30 style and duration combinations on the standard native L grid', async () => {
  const { buildYueScore } = await import('../../web/lib/yue-score.ts');
  for (const style of ['epic', 'ambient', 'tension', 'guofeng', 'emotional', 'electronic']) for (const duration of [1, 3.5, 24, 49.78, 180]) {
    const built = buildYueScore({ duration, bpm: 96, style, seed: 4242, intensity: 55, cues: [], hitPoints: [] });
    const parsed = parseScore(built.abc);
    assert.equal(parsed.nominalDurationSeconds, built.report.nominalDurationSeconds);
    assert.ok([32, 64, 128].includes(parsed.unitDenominator));
    assert.ok(Math.abs(parsed.nominalDurationSeconds - duration) <= built.report.endingToleranceSeconds + 1e-9);
  }
  const sixtyFour = buildYueScore({ duration: 8, bpm: 96, style: 'epic', seed: 4242, intensity: 55, cues: [], hitPoints: [] });
  assert.equal(parseScore(sixtyFour.abc).unitDenominator, 32);
});
