'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { embeddedSunoScript, sunoRuntimeEnvironment } = require('./runtime-paths.cjs');
const { testPythonCommand } = require('./test-python.cjs');
const { runSunoJob } = require('./suno-runner.cjs');

const embedded = embeddedSunoScript('', true);
const detector = /_check\s*=\s*r"""([\s\S]*?)"""/.exec(embedded)?.[1];
function element(text, { hidden = false, control = false } = {}) {
  return { innerText: text, style: { visibility: hidden ? 'hidden' : 'visible', display: 'block' },
    getBoundingClientRect: () => ({ width: 200, height: 100 }), querySelector: () => control ? {} : null };
}
function detect({ dialogs = [], buttons = [], challenges = [] } = {}) {
  assert.ok(detector, 'Read the real injected authentication detector');
  return vm.runInNewContext(detector, { document: { querySelectorAll(selector) {
    if (selector.startsWith('iframe')) return challenges;
    if (selector.startsWith('[role="dialog"]')) return dialogs;
    if (selector.startsWith('button')) return buttons;
    throw new Error(`Unexpected DOM query: ${selector}`);
  } }, getComputedStyle: node => node.style }, { timeout: 500 });
}

test('visible upload choices stay in background; only visible authentication controls request interaction', () => {
  assert.equal(detect({ dialogs: [element('上传音频 选择一首完整歌曲 本地文件 兼容性上传 从我的作品选择')],
    buttons: [element('上传音频'), element('取消'), element('创作（2首/10积分）')] }), null);
  assert.equal(detect({ dialogs: [element('登录 手机号 密码', { hidden: true, control: true })],
    buttons: [element('登录', { hidden: true })], challenges: [element('', { hidden: true })] }), null);
  assert.equal(detect({ dialogs: [element('登录 手机号 密码', { control: true })] }), 'login');
  assert.equal(detect({ buttons: [element('登录/注册')] }), 'login');
  assert.equal(detect({ challenges: [element('')] }), 'verification');
  assert.equal(detect({ dialogs: [element('请完成安全验证后继续')] }), 'verification');
  assert.equal(detect(), null, 'Dismissed controls must resolve interaction');
});

test('bundled Python authentication helper resumes after resolution and retains login-needed state on timeout', () => {
    const command = testPythonCommand();
    const scenario = String.raw`
class FakeTime:
    def __init__(self): self.now = 0
    def monotonic(self): return self.now
    def sleep(self, seconds): self.now += 100

def probe(reasons):
    global _mupu_time, js, report
    _mupu_time = FakeTime()
    reports = []
    state = {"attempted": False}
    remaining = list(reasons)
    def check(expression):
        assert "document.querySelectorAll" in expression
        return remaining.pop(0) if len(remaining) > 1 else remaining[0]
    def emit(stage, message, **extra):
        state.update(extra)
        reports.append({"stage": stage, **extra})
    js = check
    report = emit
    continued = False
    error = None
    try:
        _mupu_wait_for_auth()
        continued = True
    except RuntimeError as exc:
        error = str(exc)
    return {"continued": continued, "reports": reports, "state": state, "error": error}

print(_mupu_json.dumps({"ordinary": probe([None]), "login": probe(["login", None]),
    "verification": probe(["verification", "verification", None]),
    "timeout": probe(["login"])}, ensure_ascii=False))
`;
    const result = spawnSync(command.executable, [...command.args, '-'], {
      input: embedded + scenario, encoding: 'utf8', windowsHide: true, timeout: 15000,
      env: sunoRuntimeEnvironment({ env: process.env }),
    });
    assert.equal(result.status, 0, result.stderr);
    const actual = JSON.parse(result.stdout);
    assert.equal(actual.ordinary.continued, true);
    assert.deepEqual(actual.ordinary.reports, []);
    for (const kind of ['login', 'verification']) {
      assert.equal(actual[kind].continued, true);
      assert.deepEqual(actual[kind].reports.map(item => item.interactionRequired), [true, false]);
      assert.equal(actual[kind].state.interactionRequired, false);
      assert.equal(actual[kind].state.attempted, false);
    }
    assert.equal(actual.timeout.continued, false);
    assert.equal(actual.timeout.state.interactionRequired, true);
    assert.equal(actual.timeout.state.attempted, false);
    assert.deepEqual(actual.timeout.reports.map(item => item.interactionRequired), [true]);
    assert.match(actual.timeout.error, /登录或验证等待超时/);
  });

async function fixture(t, source) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-auth-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  const script = path.join(root, 'suno-browser.py');
  await fs.writeFile(script, String.raw`
const fs = require('node:fs');
const path = require('node:path');
const job = JSON.parse(fs.readFileSync(process.env.MUPU_SUNO_JOB, 'utf8'));
const work = path.dirname(process.env.MUPU_SUNO_JOB);
fs.appendFileSync(path.join(work, 'starts.txt'), 'start\n');
const progress = value => {
  const temp = path.join(work, 'progress.tmp');
  fs.writeFileSync(temp, JSON.stringify({ id: job.id, attempted: false, ...value }));
  fs.renameSync(temp, path.join(work, 'progress.json'));
};
const finish = () => {
  const audio = path.join(work, 'offline-fixture.mp3');
  fs.writeFileSync(audio, 'offline-test-only');
  fs.writeFileSync(path.join(work, 'result.json'), JSON.stringify({ path: audio, filename: 'offline-fixture.mp3' }));
  process.exit(0);
};
` + source);
  return { root, script, job: { id: randomUUID(), mode: 'prompt-only', workDir: root, prompt: 'Instrumental', videoDuration: 24 },
    options: { env: { ...process.env, MUPU_BROWSER_USE_EXE: process.execPath } } };
}

test('runner leaves ordinary upload stages hidden and shows once until authentication resolves', async t => {
  const f = await fixture(t, String.raw`
const states = [
  { stage: 'upload_choices' },
  { stage: 'interaction_required', interactionRequired: true, progress: 1 },
  { stage: 'interaction_required', interactionRequired: true, progress: 2 },
  { stage: 'interaction_resolved', interactionRequired: false },
  { stage: 'upload_selected', interactionRequired: false },
];
let index = 0;
progress(states[index]);
const timer = setInterval(() => {
  if (!fs.existsSync(path.join(work, 'seen-' + index))) return;
  if (++index === states.length) { clearInterval(timer); finish(); }
  else progress(states[index]);
}, 20);
setTimeout(() => process.exit(9), 12000);
`);
  const events = [];
  let stage = 0;
  const result = await runSunoJob(f.job, async patch => {
    if (patch.stage === 'upload_choices') assert.deepEqual(events, []);
    await fs.writeFile(path.join(f.root, `seen-${stage++}`), 'seen');
  }, f.script, { ...f.options,
    onInteractionRequired: () => { events.push('show'); }, onInteractionResolved: () => { events.push('hide'); } });
  assert.ok(result.path.endsWith('offline-fixture.mp3'));
  assert.deepEqual(events, ['show', 'hide']);
  assert.equal((await fs.readFile(path.join(f.root, 'starts.txt'), 'utf8')).trim().split('\n').length, 1);
});

test('runner serializes a slow show with a resolution observed by the next poll', async t => {
  const f = await fixture(t, String.raw`
progress({ stage: 'interaction_required', interactionRequired: true });
const timer = setInterval(() => {
  if (fs.existsSync(path.join(work, 'show-finished'))) { clearInterval(timer); finish(); }
}, 20);
setTimeout(() => process.exit(9), 10000);
`);
  const events = [];
  await runSunoJob(f.job, async () => {}, f.script, { ...f.options,
    onInteractionRequired: async () => {
      events.push('show-start');
      await fs.writeFile(path.join(f.root, 'progress.json'), JSON.stringify({ id: f.job.id,
        stage: 'interaction_resolved', attempted: false, interactionRequired: false }));
      await new Promise(resolve => setTimeout(resolve, 1600));
      events.push('show-finished');
      await fs.writeFile(path.join(f.root, 'show-finished'), 'done');
    },
    onInteractionResolved: () => { events.push('hide'); },
  });
  assert.deepEqual(events, ['show-start', 'show-finished', 'hide']);
});

test('authentication timeout stays visible and preserves a resumable login-required error', async t => {
  const f = await fixture(t, String.raw`
progress({ stage: 'interaction_required', interactionRequired: true, message: 'Suno 登录或验证等待超时' });
process.exit(1);
`);
  const events = [];
  await assert.rejects(runSunoJob(f.job, async () => {}, f.script, { ...f.options,
    onInteractionRequired: () => { events.push('show'); }, onInteractionResolved: () => { events.push('hide'); } }),
  error => error.code === 'SUNO_INTERACTION_REQUIRED');
  assert.deepEqual(events, ['show']);
});

for (const scenario of [{ label: 'unknown receipt', attempted: false, status: 'unknown' },
  { label: 'paid attempt', attempted: true, status: 'accepted' }]) {
  test(`${scenario.label} takes priority over authentication and never repeats the process`, async t => {
    const f = await fixture(t, `progress(${JSON.stringify({ stage: 'interaction_required', attempted: scenario.attempted,
      status: scenario.status, interactionRequired: true, message: 'Suno 登录或验证等待超时' })}); process.exit(1);`);
    await assert.rejects(runSunoJob(f.job, async () => {}, f.script, { ...f.options,
      onInteractionRequired() {}, onInteractionResolved() {} }), error => error.code === 'UNKNOWN_SUBMISSION');
    assert.equal((await fs.readFile(path.join(f.root, 'starts.txt'), 'utf8')).trim().split('\n').length, 1);
    if (scenario.attempted) assert.equal(JSON.parse(await fs.readFile(path.join(f.root, 'attempt-ack.json'))).attempted, true);
    else await assert.rejects(fs.access(path.join(f.root, 'attempt-ack.json')));
  });
}
