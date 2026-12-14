'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSigningConfig, validateCertificate, createTimestampQuery, validateTimestampReply,
  timestampUrl, probeTimestamp } = require('./signing-config.cjs');
const { readSigningPolicy } = require('./verify-signature.cjs');

const fingerprint = 'ABCDEF1234567890ABCDEF1234567890ABCDEF12';
const policy = { version: 1, publisherName: 'Example Company Limited' };
const now = Date.parse('2026-10-21T00:00:00Z');
const certificate = {
  publisherName: policy.publisherName, thumbprint: fingerprint,
  certificateSha256: 'a'.repeat(64),
  notBefore: '2026-01-01T00:00:00Z', notAfter: '2027-01-01T00:00:00Z',
  ekuOids: ['1.3.6.1.5.5.7.3.3'], hasPrivateKey: true, selfSigned: false,
  chainTrusted: true,
};
function options(overrides = {}) {
  return { baseConfig: { appId: 'studio.mupu.score', nsis: { oneClick: false } }, platform: 'win32',
    env: { MUPU_SIGN_CERT_SHA1: fingerprint }, now,
    readPolicy: () => policy, inspect: () => certificate, probe: async () => true, ...overrides };
}

test('release refuses missing certificate before reading policy, preparing runtime or probing network', async () => {
  let visited = false;
  await assert.rejects(createSigningConfig(options({ env: {}, readPolicy: () => { visited = true; } })), /当前未配置可发布证书/);
  assert.equal(visited, false);
});

test('dir is explicitly unsigned and cannot silently retain an inherited signing hook', async () => {
  const result = await createSigningConfig(options({ target: 'dir', env: { CSC_LINK: 'old', WIN_CSC_KEY_PASSWORD: 'secret' },
    baseConfig: { win: { signtoolOptions: { sign: 'custom.cjs' }, azureSignOptions: { publisherName: 'old' } } },
    inspect: () => { throw Error('must not inspect'); } }));
  assert.equal(result.summary.distributable, false);
  assert.equal(result.config.forceCodeSigning, false);
  assert.equal(result.config.win.signExecutable, false);
  assert.equal(result.config.win.signtoolOptions, undefined);
  assert.equal(result.config.win.azureSignOptions, undefined);
  assert.equal(result.env.CSC_LINK, undefined);
  assert.equal(result.env.WIN_CSC_KEY_PASSWORD, undefined);
});

test('release pins selected store identity, trusted publisher, SHA256 and RFC3161, preserving installer options', async () => {
  let source; let timestamp;
  const result = await createSigningConfig(options({ target: ['nsis', 'portable'],
    inspect: value => { source = value; return certificate; }, probe: async value => { timestamp = value; return true; } }));
  assert.deepEqual(source, { mode: 'store', thumbprint: fingerprint });
  assert.equal(timestamp, 'http://timestamp.digicert.com/');
  assert.equal(result.config.forceCodeSigning, true);
  assert.equal(result.config.win.signExecutable, true);
  assert.equal(result.config.win.signAndEditExecutable, true);
  assert.equal(result.config.win.verifyUpdateCodeSignature, true);
  assert.equal(result.config.nsis.oneClick, false);
  assert.deepEqual(result.config.win.signtoolOptions.signingHashAlgorithms, ['sha256']);
  assert.equal(result.config.win.signtoolOptions.publisherName, policy.publisherName);
  assert.equal(result.config.win.signtoolOptions.certificateSha1, fingerprint);
  assert.equal(result.summary.mode, 'store');
});

test('release fails closed for expired, no-private-key, wrong-EKU, untrusted/self-signed, wrong publisher or fingerprint pin', () => {
  for (const [delta, expression] of [
    [{ notAfter: '2025-01-01T00:00:00Z' }, /过期/],
    [{ notBefore: '2027-01-01T00:00:00Z' }, /尚未生效/],
    [{ hasPrivateKey: false }, /私钥/], [{ ekuOids: [] }, /EKU/],
    [{ selfSigned: true }, /自签/], [{ chainTrusted: false }, /信任链/],
    [{ publisherName: 'Another Company' }, /发布者/],
  ]) assert.throws(() => validateCertificate({ ...certificate, ...delta }, policy, now), expression);
  assert.throws(() => validateCertificate(certificate, { ...policy, certificateSha256: 'b'.repeat(64) }, now), /SHA256/);
  assert.equal(validateCertificate(certificate, { ...policy, certificateSha256: 'A'.repeat(64) }, now), certificate);
});

test('existing Azure config, offline signing, both certificate sources and non-Windows release stop explicitly', async () => {
  await assert.rejects(createSigningConfig(options({ platform: 'linux' })), /Windows/);
  await assert.rejects(createSigningConfig(options({ env: { MUPU_SIGN_CERT_SHA1: fingerprint, ELECTRON_BUILDER_OFFLINE: 'true' } })), /时间戳/);
  await assert.rejects(createSigningConfig(options({ env: { MUPU_SIGN_CERT_SHA1: fingerprint, MUPU_SIGN_PFX_FILE: 'conflict.pfx' } })), /只能选择/);
  await assert.rejects(createSigningConfig(options({ baseConfig: { win: { azureSignOptions: {} } } })), /Azure/);
  await assert.rejects(createSigningConfig(options({ env: { MUPU_SIGN_CERT_SHA1: 'bogus' } })), /40 位/);
  await assert.rejects(createSigningConfig(options({ inspect: () => ({ ...certificate, thumbprint: '1'.repeat(40) }) })), /所选指纹/);
});

test('timestamp failure cannot produce a release configuration', async () => {
  await assert.rejects(createSigningConfig(options({ probe: async () => false })), /时间戳/);
  await assert.rejects(createSigningConfig(options({ probe: async () => { throw Error('unreachable'); } })), /unreachable/);
  for (const bad of ['file:///C:/tmp', 'https://user:password@example.com/', 'https://example.com/#fragment']) {
    assert.throws(() => timestampUrl(bad), /时间戳/);
  }
});

test('PFX password only enters child environment, never configuration, summary or error', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mupu-signing-test-'));
  const filename = path.join(directory, 'fixture.pfx');
  const sentinel = 'test-only-private-password';
  fs.writeFileSync(filename, 'not a real certificate');
  try {
    const env = { MUPU_SIGN_PFX_FILE: filename, MUPU_SIGN_PFX_PASSWORD: sentinel,
      CSC_LINK: 'old link', CSC_KEY_PASSWORD: 'old password' };
    let inspected;
    const result = await createSigningConfig(options({ env, inspect: (source, inherited) => {
      inspected = source; assert.equal(inherited.MUPU_SIGN_PFX_PASSWORD, sentinel); return certificate;
    } }));
    assert.deepEqual(inspected, { mode: 'pfx', file: filename });
    assert.equal(result.config.win.signtoolOptions.certificateFile, filename);
    assert.equal(result.env.WIN_CSC_KEY_PASSWORD, sentinel);
    assert.equal(result.env.CSC_LINK, undefined);
    assert.equal(result.env.CSC_KEY_PASSWORD, undefined);
    assert.equal(JSON.stringify({ config: result.config, summary: result.summary }).includes(sentinel), false);
    const noPassword = { ...env }; delete noPassword.MUPU_SIGN_PFX_PASSWORD;
    await assert.rejects(createSigningConfig(options({ env: noPassword })), /环境变量/);
    const emptyPassword = await createSigningConfig(options({ env: { ...env, MUPU_SIGN_PFX_PASSWORD: '' } }));
    assert.equal(emptyPassword.env.WIN_CSC_KEY_PASSWORD, '');
    await assert.rejects(createSigningConfig(options({ env: { ...env, MUPU_SIGN_PFX_PASSWORD: ' secret ' } })), /首尾含空白/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('real public policy reader is required for release; the example is never implicitly used', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mupu-signing-policy-'));
  const filename = path.join(directory, 'signing-policy.json');
  try {
    const configured = options({ policyFile: filename }); delete configured.readPolicy;
    await assert.rejects(createSigningConfig(configured), /policy|策略|证书|签名/i);
    fs.writeFileSync(filename, JSON.stringify(policy));
    assert.deepEqual(readSigningPolicy(filename), policy);
    const result = await createSigningConfig(configured);
    assert.equal(result.config.win.signtoolOptions.publisherName, policy.publisherName);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('RFC3161 liveness query uses SHA256 and rejects invalid, denied, stale or tokenless replies', () => {
  const query = createTimestampQuery();
  assert.equal(query.digest.length, 32);
  assert.ok(query.body.includes(query.digest));
  const signedDataOid = Buffer.from('06092a864886f70d010702', 'hex');
  const tokenBody = Buffer.concat([signedDataOid, Buffer.from([0x04, 0x20]), query.digest]);
  const token = Buffer.concat([Buffer.from([0x30, tokenBody.length]), tokenBody]);
  const granted = Buffer.from('3003020100', 'hex');
  const responseBody = Buffer.concat([granted, token]);
  const response = Buffer.concat([Buffer.from([0x30, responseBody.length]), responseBody]);
  assert.equal(validateTimestampReply(response, query.digest), true);
  assert.equal(validateTimestampReply(response, Buffer.alloc(32)), false);
  const denied = Buffer.from(response); denied[6] = 2;
  assert.equal(validateTimestampReply(denied, query.digest), false);
  assert.equal(validateTimestampReply(Buffer.from('30053003020100', 'hex'), query.digest), false);
  assert.equal(validateTimestampReply(Buffer.from('<html>proxy auth</html>'), query.digest), false);
});

test('release and development configurations pass the installed electron-builder 26.15.3 schema', async () => {
  const { validateConfiguration } = require('app-builder-lib/out/util/config/config');
  const baseConfig = require('../package.json').build;
  const debugLogger = { isEnabled: false };
  const release = await createSigningConfig(options({ baseConfig }));
  await validateConfiguration(release.config, debugLogger);
  const development = await createSigningConfig(options({ baseConfig, target: 'dir' }));
  await validateConfiguration(development.config, debugLogger);
});

test('real HTTP timestamp liveness probe requires a granted response containing the request digest', async () => {
  const http = require('node:http');
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const query = Buffer.concat(chunks);
      const index = query.indexOf(Buffer.from([0x04, 0x20]));
      const digest = query.subarray(index + 2, index + 34);
      const tokenBody = Buffer.concat([Buffer.from('06092a864886f70d0107020420', 'hex'), digest]);
      const body = Buffer.concat([Buffer.from('3003020100', 'hex'), Buffer.from([0x30, tokenBody.length]), tokenBody]);
      response.writeHead(200, { 'content-type': 'application/timestamp-reply' });
      response.end(Buffer.concat([Buffer.from([0x30, body.length]), body]));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { assert.equal(await probeTimestamp(`http://127.0.0.1:${server.address().port}/`), true); }
  finally { await new Promise(resolve => server.close(resolve)); }
});
