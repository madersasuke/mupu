'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { configureSuno, handleSunoRequest } = require('../src/suno-jobs.cjs');

test('authenticated transport capability exposes only approved metadata', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-yue-capabilities-'));
  try {
    await configureSuno({ dataRoot, runJob: async () => {}, runYueJob: async () => {}, yueMetadata: {
      model: 'YuE2', network: 'company-host', transport: 'authenticated-http',
      apiKey: 'test-only-key-do-not-expose', authFile: 'private-auth-file.json', username: 'private-user',
    } });
    const result = await (await handleSunoRequest(new Request('http://localhost/api/music/capabilities'), '/api/music/capabilities')).json();
    const provider = result.providers.find(item => item.id === 'yue2');
    assert.deepEqual(provider, { id: 'yue2', name: 'YuE2 公司主机', configured: true, available: true, modes: ['score', 'text'],
      model: 'YuE2', network: 'company-host', transport: 'authenticated-http', input: 'native-abc', maxVideoSeconds: null, maxPreviewSeconds: 900 });
    assert.equal(JSON.stringify(result).includes('private'), false);
    assert.equal(JSON.stringify(result).includes('test-only-key'), false);
  } finally { await fs.rm(dataRoot, { recursive: true, force: true }); }
});
