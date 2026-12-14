import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesProjectVideo } from './video-identity.ts';

const first = 'a'.repeat(64);
const second = 'b'.repeat(64);

test('relink preserves cues only for the same hashed video', () => {
  assert.equal(matchesProjectVideo({ duration: 24, videoSha256: first }, { duration: 24, sha256: first }), true);
  assert.equal(matchesProjectVideo({ duration: 24, videoSha256: first }, { duration: 24, sha256: second }), false);
  assert.equal(matchesProjectVideo({ duration: 24 }, { duration: 24, sha256: first }), false);
  assert.equal(matchesProjectVideo({ duration: 24, videoSha256: first }, { duration: 24.2, sha256: first }), false);
});
