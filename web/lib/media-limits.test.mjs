import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { previewDurationLimit, MAX_PREVIEW_SECONDS, MAX_PLAN_BYTES, MAX_MOTION_POINTS, MAX_REFERENCE_BYTES } from './media-limits.ts';
const limits=createRequire(import.meta.url)('../../shared/media-limits.cjs');
test('frontend and service share actual preview ranges and preserve plan, motion and PCM resource bounds',()=>{
  for(const [provider,seconds] of [['suno',480],['yue2',900],['ace-step15xl',600],['stable-audio3',0],['minimax-music3',0],['missing',0],['__proto__',0]]){
    assert.equal(previewDurationLimit(provider),seconds);
    assert.equal(limits.previewDurationLimit(provider),seconds);
  }
  assert.equal(MAX_PREVIEW_SECONDS,900);
  assert.equal(MAX_PLAN_BYTES,256*1024);
  assert.equal(MAX_MOTION_POINTS,3000);
  assert.equal(MAX_REFERENCE_BYTES,limits.maxReferenceBytes);
  assert.ok(MAX_REFERENCE_BYTES>=44+900*44100*2*2);
});
