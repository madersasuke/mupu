'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLocalServer, parseRange } = require('./local-server.cjs');

test('byte ranges support media seeking and reject invalid ranges', () => {
  assert.deepEqual(parseRange('bytes=2-5', 10), { start: 2, end: 5 });
  assert.deepEqual(parseRange('bytes=-3', 10), { start: 7, end: 9 });
  assert.equal(parseRange('bytes=10-', 10), false);
});

test('serves static assets and partial media from loopback', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mupu-server-'));
  fs.writeFileSync(path.join(root, 'index.html'), '<h1>幕谱</h1>');
  fs.writeFileSync(path.join(root, 'demo.mp4'), Buffer.from('0123456789'));
  const { server, origin } = await createLocalServer(root);
  try {
    const page = await fetch(origin);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /幕谱/);
    const media = await fetch(`${origin}/demo.mp4`, { headers: { Range: 'bytes=2-5' } });
    assert.equal(media.status, 206);
    assert.equal(media.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(await media.text(), '2345');
  } finally {
    server.close();
    assert.equal(path.dirname(root), os.tmpdir());
    fs.rmSync(root, { recursive: true, force: true });
  }
});
