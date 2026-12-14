'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { browserUseCommand, sunoRuntimeEnvironment } = require('./runtime-paths.cjs');
const { spawnSync } = require('node:child_process');
const { testPythonCommand } = require('./test-python.cjs');
const { createHash } = require('node:crypto');
const { embeddedSunoScript } = require('./runtime-paths.cjs');

test('isolated test Python preserves Chinese Suno source through the actual stdin path', async()=>{
  const command=testPythonCommand();
  for(const name of ['suno-browser.py','suno-browser-arrange.py']){
    const source=embeddedSunoScript(await fs.readFile(path.join(__dirname,name),'utf8'),true);
    // Compile both complete production scripts without executing a single web action.
    const probe='import sys,hashlib,json; source=sys.stdin.read(); compile(source,"<suno-stdin>","exec"); print(json.dumps({"sha256":hashlib.sha256(source.encode("utf-8")).hexdigest(),"isolated":sys.flags.isolated,"utf8":sys.flags.utf8_mode}))';
    const result=spawnSync(command.executable,[...command.args,'-c',probe],{input:source,encoding:'utf8',windowsHide:true,timeout:15000,env:sunoRuntimeEnvironment({env:process.env})});
    assert.equal(result.status,0,`${name}: ${result.stderr}`);
    const actual=JSON.parse(result.stdout);
    assert.equal(actual.sha256,createHash('sha256').update(source).digest('hex'),'all Chinese UI selectors and messages must survive unchanged');
    assert.equal(actual.isolated,1);assert.equal(actual.utf8,1);
  }
});

test('installed runtime resolves after relocation without PATH or developer paths', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-runtime-paths-'));
  try {
    const runtime = path.join(root, 'resources', 'runtime');
    for (const file of ['manifest.json', 'python/python.exe', 'python/python312._pth', 'python/Lib/site-packages/browser_use/__main__.py']) {
      const target = path.join(runtime, file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, 'test');
    }
    const result = browserUseCommand({ env: {}, resourcesPath: path.join(root, 'resources'), projectRoot: root });
    assert.equal(result.executable, path.join(runtime, 'python', 'python.exe'));
    assert.deepEqual(result.args, ['-I', '-B', '-X', 'utf8', '-m', 'browser_use']);
    assert.equal(result.bundled, true);
    await fs.unlink(path.join(runtime, 'python', 'python312._pth'));
    assert.throws(() => browserUseCommand({ env: {}, resourcesPath: path.join(root, 'resources'), projectRoot: root }), /内置浏览运行时文件缺失/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('Suno isolates local browser endpoint and strips inherited provider credentials', () => {
  const environment = sunoRuntimeEnvironment({ env: {
    OPENAI_API_KEY: 'private', GEMINI_API_KEY: 'private', BROWSER_USE_API_KEY: 'private',
    BU_CDP_WS: 'ws://outside', BU_BROWSER_ID: 'foreign', BU_AUTOSPAWN: '1', PYTHONPATH: 'foreign',
    BH_RUNTIME_DIR: 'foreign', BH_CONFIG_DIR: 'foreign', BH_TMP_DIR: 'foreign',
  }, userDataDir: path.resolve('user-data'), browserEndpoint: 'http://127.0.0.1:12345' });
  for (const key of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'BROWSER_USE_API_KEY', 'BU_CDP_WS', 'BU_BROWSER_ID', 'BU_AUTOSPAWN', 'PYTHONPATH']) assert.equal(environment[key], undefined);
  assert.equal(environment.BU_CDP_URL, 'http://127.0.0.1:12345');
  assert.equal(environment.BU_NAME, 'default');
  assert.equal(environment.BH_RUNTIME_DIR, path.resolve('user-data', 'suno-browser-harness', 'runtime', '12345'));
  assert.equal(environment.BH_TELEMETRY, '0');
  assert.throws(() => sunoRuntimeEnvironment({ browserEndpoint: 'http://10.0.0.1:12345', userDataDir: path.resolve('user-data') }), /回环/);
});
