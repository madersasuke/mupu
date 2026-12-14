'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { configureSuno, handleSunoRequest } = require('../src/suno-jobs.cjs');

test('an unconfigured company provider rejects before any task or compute is created', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-disabled-'));
  let runs = 0;
  try {
    await configureSuno({ dataRoot: root, runJob: async () => { runs++; } });
    const capabilities = await (await handleSunoRequest(new Request('http://127.0.0.1:1234/api/music/capabilities'), '/api/music/capabilities')).json();
    assert.equal(capabilities.providers.find(provider => provider.id === 'yue2').configured, false);
    const form = new FormData();
    form.append('provider', 'yue2'); form.append('mode', 'score'); form.append('requestId', randomUUID());
    const response = await handleSunoRequest(new Request('http://127.0.0.1:1234/api/music/jobs', {
      method: 'POST', headers: { Origin: 'http://127.0.0.1:1234' }, body: form,
    }), '/api/music/jobs');
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'YUE_UNAVAILABLE');
    assert.equal(runs, 0);
    assert.deepEqual(await fs.readdir(root), []);
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^mupu-yue-disabled-/);
    await fs.rm(root, { recursive: true, force: true });
  }
});
