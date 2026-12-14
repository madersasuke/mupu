'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateSigningPolicy, readSigningPolicy, validateSignatureInspection, verifySignature, inspectAuthenticode } = require('../scripts/verify-signature.cjs');

const policy = { version: 1, publisherName: 'Company Test Publisher' };
const fingerprint = 'A'.repeat(64);
function valid(overrides = {}) {
  return { status: 'Valid', signatureType: 'Authenticode', publisherName: policy.publisherName,
    certificateSha256: fingerprint, codeSigningEku: true, signerTrusted: true,
    hasTimestamp: true, timestampTrusted: true, ...overrides };
}

test('only trusted embedded, timestamped signatures matching the public publisher policy pass', () => {
  assert.deepEqual(validateSignatureInspection(valid(), policy), { verified: true, status: 'Valid',
    publisherName: policy.publisherName, certificateSha256: fingerprint, timestampVerified: true });
  assert.equal(validateSignatureInspection(valid(), { ...policy, certificateSha256: fingerprint.toLowerCase() }).verified, true);
});

for (const status of ['NotSigned', 'HashMismatch', 'NotTrusted', 'UnknownError']) {
  test(`Windows ${status} never passes publication validation`, () => {
    assert.throws(() => validateSignatureInspection(valid({ status }), policy), new RegExp(status));
  });
}

test('untrusted chains, catalog-only signatures and non-code-signing certificates are rejected', () => {
  assert.throws(() => validateSignatureInspection(valid({ signerTrusted: false }), policy), /不受本机信任/);
  assert.throws(() => validateSignatureInspection(valid({ codeSigningEku: false }), policy), /代码签名用途/);
  assert.throws(() => validateSignatureInspection(valid({ signatureType: 'Catalog' }), policy), /嵌入式/);
});

test('missing or untrusted timestamps are rejected independently from signer trust', () => {
  assert.throws(() => validateSignatureInspection(valid({ hasTimestamp: false }), policy), /时间戳/);
  assert.throws(() => validateSignatureInspection(valid({ timestampTrusted: false }), policy), /时间戳/);
});

test('another publisher or an explicitly pinned different certificate cannot pass', () => {
  assert.throws(() => validateSignatureInspection(valid({ publisherName: 'Other Publisher' }), policy), /发布者/);
  assert.throws(() => validateSignatureInspection(valid(), { ...policy, certificateSha256: 'B'.repeat(64) }), /证书.*不一致/);
  assert.throws(() => validateSignatureInspection(valid({ certificateSha256: '' }), policy), /证书.*不一致/);
});

test('public policy must be explicit and valid; missing files never enable unsigned publishing', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mupu-signature-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filename = path.join(root, 'signing-policy.json');
  assert.throws(() => readSigningPolicy(filename), /不能发布未签名/);
  for (const value of [{}, { ...policy, publisherName: '' }, { ...policy, publisherName: ' leading' },
    { ...policy, certificateSha256: 'invalid' }, { ...policy, version: 2 }]) {
    assert.throws(() => validateSigningPolicy(value), /发布者名称/);
  }
  fs.writeFileSync(filename, JSON.stringify(policy));
  assert.deepEqual(readSigningPolicy(filename), policy);
});

test('inspection errors redact provider diagnostics and unknown status text', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mupu-signature-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filename = path.join(root, 'test.exe'); fs.writeFileSync(filename, 'MZtest');
  const secret = 'private-provider-token-test';
  await assert.rejects(verifySignature(filename, { policy, inspect: async () => { throw new Error(secret); } }), (error) => {
    assert.equal(error.code, 'ERR_MUPU_AUTHENTICODE');
    assert.equal(error.message.includes(secret), false);
    return true;
  });
  assert.throws(() => validateSignatureInspection(valid({ status: secret }), policy), (error) => {
    assert.equal(error.message.includes(secret), false); return true;
  });
  const result = await verifySignature(filename, { policy, inspect: async (inspected) => {
    assert.equal(inspected, filename); return valid();
  } });
  assert.equal(result.verified, true);
});

test('the real trust inspector cannot silently succeed on a non-Windows publishing host', async () => {
  await assert.rejects(inspectAuthenticode('unused.exe', { platform: 'linux' }), /必须在 Windows/);
});
