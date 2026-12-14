const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { handleApi } = require('../dist/api.cjs');

async function fixture(run) {
  let origin;
  const server = createServer(async (req, res) => {
    if (!await handleApi(req, res, origin)) {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  try { await run(origin); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('local config keeps the original response shape without exposing secrets', async () => {
  await fixture(async origin => {
    const response = await fetch(origin + '/api/config');
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(typeof data.geminiConfigured, 'boolean');
    assert.equal(typeof data.elevenConfigured, 'boolean');
    assert.equal(typeof data.geminiModel, 'string');
    assert.equal(typeof data.musicModel, 'string');
    assert.equal(JSON.stringify(data).includes('API_KEY'), false);
  });
});

test('POST requires the exact application origin', async () => {
  await fixture(async origin => {
    for (const headers of [
      { 'Content-Type': 'application/json' },
      { 'Content-Type': 'application/json', Origin: 'https://example.com' },
    ]) {
      const response = await fetch(origin + '/api/music', { method: 'POST', headers, body: '{}' });
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, 'ORIGIN_REJECTED');
    }
  });
});
test('complete Suno style authoring rejects foreign and missing origins before any CLI process',async()=>{
  await fixture(async origin=>{
    for(const headers of [{'Content-Type':'application/json'},{'Content-Type':'application/json',Origin:'https://example.com'}]){
      const response=await fetch(origin+'/api/music/suno-style',{method:'POST',headers,body:'{}'});
      assert.equal(response.status,403);assert.equal((await response.json()).code,'ORIGIN_REJECTED');
    }
    const invalid=await fetch(origin+'/api/music/suno-style',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:'{}'});
    assert.equal(invalid.status,400);
  });
});

test('invalid local JSON returns the original safe error contract', async () => {
  await fixture(async origin => {
    const response = await fetch(origin + '/api/music', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'x-eleven-key': 'test-key-value' },
      body: '{',
    });
    assert.equal(response.status, 400);
    const data = await response.json();
    assert.equal(data.code, 'INVALID_JSON');
    assert.equal(JSON.stringify(data).includes('test-key-value'), false);
  });
});

test('unmatched paths remain available to the renderer static server', async () => {
  await fixture(async origin => {
    const response = await fetch(origin + '/demo.mp4');
    assert.equal(response.status, 404);
  });
});
