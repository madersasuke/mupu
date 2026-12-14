'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
let spawnCalls = 0;
let spawnImplementation = () => { throw new Error('CLI must not start for rejected input'); };
childProcess.spawn = (...args) => { spawnCalls++; return spawnImplementation(...args); };
const { POST, checkedResult, checkedNarrativeArc, validInput, findDesktopCodex, runCli, responseSchema, narrativeResponseSchema, prompt } = require('../src/codex-vision.cjs');

const origin = 'http://127.0.0.1:9999';
function request(body, sourceOrigin = origin) {
  return new Request(`${origin}/api/vision/analyze`, {
    method: 'POST',
    headers: { Origin: sourceOrigin, 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}
function payload(imageDataUrl = 'data:image/jpeg;base64,AAAA') {
  return { imageDataUrl, duration: 24, frameTimes: [1, 3, 5, 9, 11, 13, 17, 19, 22] };
}

test('cross-origin vision request is rejected before spawning Codex', async () => {
  const response = await POST(request(payload(), 'https://example.com'));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, 'ORIGIN_REJECTED');
  assert.equal(spawnCalls, 0);
});

test('malformed JPEG and oversized request are rejected before spawning Codex', async () => {
  const invalid = await POST(request(payload()));
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, 'INVALID_INPUT');

  const oversized = await POST(request('x'.repeat(3_000_100)));
  assert.equal(oversized.status, 400);
  assert.equal((await oversized.json()).code, 'BODY_TOO_LARGE');
  assert.equal(spawnCalls, 0);
});

test('actual Codex probe JSON satisfies the structured result contract', () => {
  const probe = require('./fixtures/codex-vision-response.json');
  assert.equal(probe.status, 200);
  const result = checkedResult(probe.result);
  assert.equal(result.source, 'codex_vision');
  assert.equal(result.emotionByThirds.length, 3);
  assert.ok(result.emotionByThirds.every(section => Number.isInteger(section.energy) && section.energy >= 0 && section.energy <= 100));
  assert.equal(result.suggestedMusicStyle, 'ambient');
  assert.ok(result.uncertainty.length > 0);
});

test('the CLI schema requests a fine music direction and reusable English musical identity', () => {
  assert.ok(responseSchema, 'the real CLI schema must expose its music identity contract');
  const schema = responseSchema.properties;
  assert.equal(schema.musicDirectionId.enum.length, 33);
  for (const id of ['chinese-three-kingdoms','chinese-wuxia','cinematic-western-fantasy','game-japanese-anime']) assert.ok(schema.musicDirectionId.enum.includes(id));
  assert.ok(schema.musicDirectionId.enum.includes('chinese-historical'));
  assert.deepEqual(schema.musicProfile.required, ['stylePrompt', 'instruments', 'mood', 'avoid']);
  assert.ok(responseSchema.required.includes('musicDirectionId'));
  assert.ok(responseSchema.required.includes('musicProfile'));
  const instruction = prompt({ duration: 49.78, frameTimes: [2, 7, 12, 18, 23, 28, 35, 41, 47] });
  assert.match(instruction, /NINE still frames/);
  assert.match(instruction, /only musicProfile.*English/i);
  assert.match(instruction, /Chinese historical battlefield.*low bowed strings.*erhu ensemble.*war drums/i);
  assert.match(instruction, /Low brass may add restrained depth/);
  assert.match(instruction, /suspended phrases.*dotted riding figures.*shield formations.*close combat.*retiring drums/);
  assert.match(instruction, /Lyrical, reflective or court scenes.*guqin, pipa or xiao/);
  assert.match(instruction, /neither force pipa into the battlefield pulse nor globally exclude it/);
  assert.match(instruction, /not measured gait, beat timing or a required sequence/);
  assert.match(instruction, /do not.*motion.*Western epic/i);
  assert.match(instruction, /cannot.*tempo.*nine still frames/i);
  assert.match(instruction, /Three Kingdoms.*chinese-three-kingdoms/);
  assert.match(instruction, /Western high fantasy.*cinematic-western-fantasy/);
  assert.match(instruction, /Japanese shonen.*game-japanese-anime/);
  assert.match(instruction, /positive stylePrompt and instruments must agree/);
});

test('Chinese historical art direction retains its instrumentation rather than collapsing to generic epic', () => {
  const legacy = require('./fixtures/codex-vision-response.json').result;
  const musicProfile = {
    stylePrompt: 'Chinese historical battlefield underscore, restrained and solemn',
    instruments: ['guqin', 'low erhu ensemble', 'Chinese war drums'],
    mood: ['strategic', 'tense'], avoid: ['triumphant brass fanfares', 'EDM drops'],
  };
  const result = checkedResult({ ...legacy, suggestedMusicStyle: 'epic', musicDirectionId: 'chinese-historical', musicProfile });
  assert.ok(result);
  assert.equal(result.musicDirectionId, 'chinese-historical');
  assert.equal(result.suggestedMusicStyle, 'guofeng');
  assert.deepEqual(result.musicProfile, musicProfile);
  assert.ok(checkedResult(legacy), 'saved old analyses remain usable without the new fields');
  assert.equal(checkedResult({ ...legacy, musicDirectionId: 'invented-style' }), null);
  assert.ok(checkedResult({ ...legacy, musicProfile: { ...musicProfile, instruments: Array(6).fill('guqin') } }));
  assert.ok(checkedResult({ ...legacy, musicProfile: { ...musicProfile, stylePrompt: 'x'.repeat(361) } }));
  assert.equal(checkedResult({ ...legacy, musicProfile: { ...musicProfile, instruments: [null] } }), null);
  assert.equal(checkedResult({ ...legacy, musicProfile: { ...musicProfile, stylePrompt: '   ' } }), null);
  assert.equal(checkedResult({ ...legacy, musicProfile: { ...musicProfile, avoid: ['drop\nInjected text'] } }), null);
});

test('partial or invalid managed CLI/home configuration cannot fall back to the operator profile', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-vision-managed-'));
  const cli = path.join(directory, 'bundled-codex.exe');
  await fs.writeFile(cli, 'mock file; this safety boundary must never spawn it');
  const home = path.join(directory, 'app-codex-account');
  const saved = Object.fromEntries(['MUPU_MANAGED_CODEX_CLI', 'MUPU_MANAGED_CODEX_HOME', 'MUPU_CODEX_CLI']
    .map(key => [key, process.env[key]]));
  const jpeg = Buffer.alloc(120, 1); jpeg.set([0xff, 0xd8, 0xff]);
  try {
    // A valid developer fallback must still be ignored when a managed setting
    // exists but its partner is missing or invalid.
    process.env.MUPU_CODEX_CLI = cli;
    for (const [managedCli, managedHome] of [[cli, undefined], [undefined, home], [cli, ''], ['', home],
      [cli, 'relative-profile'], ['relative-cli.exe', home], [cli, path.join(os.homedir(), '.codex')]]) {
      if (managedCli === undefined) delete process.env.MUPU_MANAGED_CODEX_CLI;
      else process.env.MUPU_MANAGED_CODEX_CLI = managedCli;
      if (managedHome === undefined) delete process.env.MUPU_MANAGED_CODEX_HOME;
      else process.env.MUPU_MANAGED_CODEX_HOME = managedHome;
      assert.equal(await findDesktopCodex(), null);
      const response = await POST(request(payload(`data:image/jpeg;base64,${jpeg.toString('base64')}`)));
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, 'CODEX_NOT_INSTALLED');
      assert.equal(spawnCalls, 0);
    }
    process.env.MUPU_MANAGED_CODEX_CLI = cli;
    process.env.MUPU_MANAGED_CODEX_HOME = home;
    assert.equal(await findDesktopCodex(), cli);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(directory));
    if (relative.startsWith('mupu-vision-managed-') && !relative.includes(path.sep) && !relative.includes('..')) {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
});

test('managed visual analysis uses the same encrypted ChatGPT credential store as login', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-vision-managed-'));
  const cli = path.join(directory, 'bundled-codex.exe');
  const home = path.join(directory, 'app-codex-account');
  await fs.writeFile(cli, 'mock file; the process is replaced by a local fixture');
  await fs.mkdir(home);
  await fs.writeFile(path.join(home, 'config.toml'), 'cli_auth_credentials_store = "file"\n[features]\nsecret_auth_storage = false\n');
  const saved = Object.fromEntries(['MUPU_MANAGED_CODEX_CLI', 'MUPU_MANAGED_CODEX_HOME', 'OPENAI_API_KEY']
    .map(key => [key, process.env[key]]));
  let invocation;
  const previousImplementation = spawnImplementation;
  spawnImplementation = (file, args, options) => {
    invocation = { file, args, options };
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.kill = () => true;
    void fs.writeFile(args[args.indexOf('-o') + 1], JSON.stringify(require('./fixtures/codex-vision-response.json').result))
      .then(() => child.emit('close', 0), error => child.emit('error', error));
    return child;
  };
  const jpeg = Buffer.alloc(120, 1); jpeg.set([0xff, 0xd8, 0xff]);
  try {
    process.env.MUPU_MANAGED_CODEX_CLI = cli;
    process.env.MUPU_MANAGED_CODEX_HOME = home;
    process.env.OPENAI_API_KEY = 'synthetic-operator-key-must-not-be-inherited';
    const response = await POST(request(payload(`data:image/jpeg;base64,${jpeg.toString('base64')}`)));
    assert.equal(response.status, 200);
    assert.equal(invocation.file, cli);
    assert.deepEqual(invocation.args.slice(0, 12), [
      'exec', '--ignore-user-config', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check',
      '-c', 'cli_auth_credentials_store="keyring"', '-c', 'forced_login_method="chatgpt"',
      '-c', 'features.secret_auth_storage=true',
    ]);
    assert.equal(invocation.options.env.CODEX_HOME, home);
    assert.equal(invocation.options.env.OPENAI_API_KEY, undefined);
    assert.equal(invocation.args.includes('-m'), false, 'managed analysis uses the user account model configuration');
    await assert.rejects(fs.stat(path.join(home, 'auth.json')), { code: 'ENOENT' });
    await assert.rejects(fs.stat(invocation.options.cwd), { code: 'ENOENT' });
  } finally {
    spawnImplementation = previousImplementation;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(directory));
    if (relative.startsWith('mupu-vision-managed-') && !relative.includes(path.sep) && !relative.includes('..')) {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
});

function narrativeInput(count = 24) {
  const jpeg = Buffer.alloc(120, 1); jpeg.set([0xff, 0xd8, 0xff]);
  return { scoringMode: 'narrative', duration: 24,
    imageDataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
    frameTimes: Array.from({ length: count }, (_, i) => i * 24 / count) };
}
function narrativeResult() {
  const { emotionByThirds, ...identity } = require('./fixtures/codex-vision-response.json').result;
  const boundaries = [0, 5, 9, 20, 24];
  return { ...identity, musicDirectionId: 'ambient-cinematic', musicProfile: {
    stylePrompt: 'Cinematic instrumental theme', instruments: ['piano', 'warm strings'], mood: ['expressive'], avoid: [] },
    narrativeArc: ['joyful', 'suspenseful', 'heroic', 'resolved'].map((mood, i) => ({
      start: boundaries[i], end: boundaries[i + 1], label: `转折 ${i + 1}`, emotion: ['愉悦', '悬疑', '热血', '落定'][i],
      mood, energy: 55, tension: [10, 85, 40, 5][i], transition: i === 1 ? 'sudden' : 'gradual',
      arrangement: { style: ['lyrical', 'suspense', 'martial', 'resolving'][i], lead: 'piano', groove: ['flowing', 'sparse', 'half-time', 'suspended'][i], articulation: i === 3 ? 'sustained' : 'mixed' },
      reason: `实际带时间码画面中的构图变化 ${boundaries[i]} 秒`, uncertainty: [],
    })) };
}

test('narrative accepts 4 through 32 real frame times without weakening the standard nine-frame or JPEG limits', () => {
  for (const count of [4, 9, 24, 32]) assert.ok(validInput(narrativeInput(count)));
  for (const input of [narrativeInput(3), narrativeInput(33), { ...narrativeInput(), scoringMode: 'invented' },
    { ...narrativeInput(), scoringMode: 'standard' }, { ...narrativeInput(), duration: Infinity },
    { ...narrativeInput(), frameTimes: [0, 1, 1, 3] }, { ...narrativeInput(), frameTimes: [0, 1, 2, 25] },
    { ...narrativeInput(), imageDataUrl: 'data:image/png;base64,AAAA' }]) assert.equal(validInput(input), null);
  assert.ok(validInput({ ...narrativeInput(9), scoringMode: 'standard' }));
});

test('narrative arc is variable, continuous, duration-bound, and keeps emotion separate from energy', () => {
  const input = validInput(narrativeInput());
  const raw = narrativeResult();
  const result = checkedResult(raw, input);
  assert.equal(result.scoringMode, 'narrative');
  assert.equal(result.emotionByThirds, undefined);
  assert.deepEqual(result.frameTimes, input.frameTimes);
  assert.equal(result.duration, 24);
  assert.deepEqual(result.narrativeArc.map(segment => segment.start), [0, 5, 9, 20]);
  assert.deepEqual(result.narrativeArc.map(segment => segment.energy), [55, 55, 55, 55]);
  assert.notEqual(result.narrativeArc[0].tension, result.narrativeArc[1].tension);
  const one = [{ ...raw.narrativeArc[0], end: 24 }];
  assert.ok(checkedNarrativeArc(one, 24), 'a clip with no evidenced turn needs only one segment');
  const bad = [[], Array(31).fill(one[0]), [{ ...one[0], start: 1 }], [{ ...one[0], end: 23.9 }],
    [{ ...one[0], end: 24.1 }], [{ ...one[0], mood: 'exciting' }], [{ ...one[0], tension: 101 }],
    [{ ...one[0], tension: .5 }], [{ ...one[0], transition: 'cut' }], [{ ...one[0], energy: '55' }],
    [{ ...one[0], reason: '' }], [{ ...one[0], uncertainty: ['a', 'b', null] }],
    raw.narrativeArc.map((segment, i) => i === 1 ? { ...segment, start: segment.start + .1 } : segment),
    raw.narrativeArc.map((segment, i) => i === 1 ? { ...segment, start: segment.start - .1 } : segment)];
  for (const arc of bad) assert.equal(checkedResult({ ...raw, narrativeArc: arc }, input), null);
  assert.equal(checkedResult(raw), null, 'a narrative response cannot pass as standard');
  assert.equal(checkedResult(require('./fixtures/codex-vision-response.json').result, input), null);
  assert.equal(checkedResult({ ...raw, musicProfile: undefined }, input), null);
  const sparse = checkedResult({ ...raw, confidence: 1, uncertainty: Array(8).fill('既有不确定性') }, validInput(narrativeInput(4)));
  assert.equal(sparse.confidence, .6);
  assert.equal(sparse.uncertainty.length, 9);
  assert.deepEqual(sparse.uncertainty.slice(0, 8), Array(8).fill('既有不确定性'));
  assert.match(sparse.uncertainty.at(-1), /实际仅 4 张/);
});

test('narrative CLI schema and prompt require actual turns, evidence limitations and one instrumental theme', () => {
  assert.equal(narrativeResponseSchema.properties.emotionByThirds, undefined);
  assert.ok(narrativeResponseSchema.required.includes('narrativeArc'));
  assert.equal(narrativeResponseSchema.properties.narrativeArc.items.properties.tension.maximum, 100);
  assert.deepEqual(narrativeResponseSchema.properties.narrativeArc.items.properties.transition.enum, ['gradual', 'sudden']);
  const instruction = prompt(validInput(narrativeInput(4)));
  for (const expression of [/4 ACTUAL/, /EIGHT columns and FOUR rows/, /blank cells are not frames/,
    /NOT equal thirds/, /NOT a forced four-part story/, /ONE segment is correct/,
    /Energy is musical intensity; tension/, /ONE recurring melodic theme/, /pure instrumental/,
    /cannot establish an entire plot/, /timestamp/, /fewer than 12 frames/]) assert.match(instruction, expression);
  assert.equal(narrativeResponseSchema.properties.narrativeArc.maxItems, undefined);
  for (const field of ['label', 'emotion', 'reason']) assert.equal(narrativeResponseSchema.properties.narrativeArc.items.properties[field].maxLength, undefined);
  assert.doesNotMatch(instruction, /between 1 and 30|2 to 5 main instruments|max 360|up to 5 English|65 characters each/);
});

test('narrative API actually selects its CLI schema and rejects a legacy or incomplete result', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-vision-narrative-'));
  const cli = path.join(directory, 'fixture.exe'), home = path.join(directory, 'account');
  await fs.writeFile(cli, 'synthetic CLI fixture'); await fs.mkdir(home);
  const saved = Object.fromEntries(['MUPU_MANAGED_CODEX_CLI', 'MUPU_MANAGED_CODEX_HOME'].map(key => [key, process.env[key]]));
  const previous = spawnImplementation;
  let output = narrativeResult(), selectedSchema, invocationDirectory;
  spawnImplementation = (file, args, options) => {
    invocationDirectory = options.cwd;
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
    void fs.readFile(args[args.indexOf('--output-schema') + 1], 'utf8').then(raw => {
      selectedSchema = JSON.parse(raw);
      return fs.writeFile(args[args.indexOf('-o') + 1], JSON.stringify(output));
    }).then(() => child.emit('close', 0), error => child.emit('error', error));
    return child;
  };
  try {
    process.env.MUPU_MANAGED_CODEX_CLI = cli; process.env.MUPU_MANAGED_CODEX_HOME = home;
    let response = await POST(request(narrativeInput()));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).narrativeArc.length, 4);
    assert.deepEqual(selectedSchema, narrativeResponseSchema);
    await assert.rejects(fs.stat(invocationDirectory), { code: 'ENOENT' });
    output = narrativeResult();
    delete output.narrativeArc[0].arrangement;
    response = await POST(request(narrativeInput()));
    assert.equal(response.status, 503, 'fresh analysis cannot return description-only arrangement');
    output = require('./fixtures/codex-vision-response.json').result;
    response = await POST(request(narrativeInput()));
    assert.equal(response.status, 503);
    const failure = await response.json();
    assert.equal(failure.code, 'CODEX_UNAVAILABLE');
    assert.match(failure.message, /尚未完成/);
    assert.doesNotMatch(failure.message, /已改用/);
  } finally {
    spawnImplementation = previous;
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(directory));
    if (relative.startsWith('mupu-vision-narrative-') && !relative.includes(path.sep) && !relative.includes('..'))
      await fs.rm(directory, { recursive: true, force: true });
  }
});

test('narrative orchestration reaches canonical result and schema without losing half-time and sustained intent', () => {
  const raw = narrativeResult(), input = validInput(narrativeInput());
  const result = checkedResult(raw, input);
  assert.deepEqual(result.narrativeArc.map(s => s.arrangement), raw.narrativeArc.map(s => s.arrangement));
  assert.equal(result.narrativeArc[2].arrangement.groove, 'half-time');
  assert.equal(result.narrativeArc[3].arrangement.articulation, 'sustained');
  assert.ok(narrativeResponseSchema.properties.narrativeArc.items.required.includes('arrangement'));
  for (const arrangement of [null, {}, { ...raw.narrativeArc[0].arrangement, groove: 'double-double' }, { ...raw.narrativeArc[0].arrangement, ignored: 'pipa' }]) {
    const bad = structuredClone(raw); bad.narrativeArc[0].arrangement = arrangement;
    assert.equal(checkedResult(bad, input), null);
  }
  const legacy = structuredClone(raw); delete legacy.narrativeArc[0].arrangement;
  assert.ok(checkedResult(legacy, input), 'legacy decoder remains compatible; fresh CLI result is checked separately');
  assert.match(prompt(input), /Do not leave musical instructions only in reason/);
});

test('CLI stdin preserves long Chinese input and leaves the original no-input invocation unchanged', async () => {
  const previous = spawnImplementation;
  const saved = Object.fromEntries(['MUPU_MANAGED_CODEX_CLI', 'MUPU_MANAGED_CODEX_HOME'].map(key => [key, process.env[key]]));
  let invocation, received, writes = 0;
  spawnImplementation = (file, args, options) => {
    invocation = { file, args, options };
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.kill = () => true;
    child.stdin.end = text => { received = text; writes++; queueMicrotask(() => child.emit('close', 0)); };
    if (options.stdio[0] === 'ignore') queueMicrotask(() => child.emit('close', 0));
    return child;
  };
  try {
    delete process.env.MUPU_MANAGED_CODEX_CLI; delete process.env.MUPU_MANAGED_CODEX_HOME;
    const completeInput = `${'完整中文音乐思路，保持原旋律与结尾。'.repeat(6000)}最后的音乐要求`;
    await runCli('synthetic-codex.exe', ['exec', '-'], process.cwd(), undefined, completeInput);
    assert.ok(completeInput.length > 32767);
    assert.equal(received, completeInput);
    assert.deepEqual(invocation.args, ['exec', '-']);
    assert.deepEqual(invocation.options.stdio, ['pipe', 'pipe', 'pipe']);
    assert.equal(writes, 1);
    await runCli('synthetic-codex.exe', ['exec', 'existing short prompt'], process.cwd());
    assert.deepEqual(invocation.options.stdio, ['ignore', 'pipe', 'pipe']);
    assert.equal(writes, 1);
  } finally {
    spawnImplementation = previous;
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test('CLI stdin write errors reject and stop the child without exposing the prompt', async () => {
  const previous = spawnImplementation;
  const saved = Object.fromEntries(['MUPU_MANAGED_CODEX_CLI', 'MUPU_MANAGED_CODEX_HOME'].map(key => [key, process.env[key]]));
  let stopped = 0;
  try {
    delete process.env.MUPU_MANAGED_CODEX_CLI; delete process.env.MUPU_MANAGED_CODEX_HOME;
    for (const synchronous of [false, true]) {
      spawnImplementation = () => {
        const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
        child.kill = () => { stopped++; return true; };
        child.stdin.end = () => {
          const error = new Error('synthetic broken pipe with private prompt details');
          if (synchronous) throw error;
          queueMicrotask(() => child.stdin.emit('error', error));
        };
        return child;
      };
      await assert.rejects(runCli('synthetic-codex.exe', ['exec', '-'], process.cwd(), undefined, '完整音乐思路'), /^Error: CLI_STDIN_FAILED$/);
    }
    assert.equal(stopped, 2);
  } finally {
    spawnImplementation = previous;
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
