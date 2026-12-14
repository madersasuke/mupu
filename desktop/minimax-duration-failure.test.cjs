'use strict';
const fs = require('node:fs'), path = require('node:path');
const test = require('node:test'), assert = require('node:assert/strict');
const { validatedMinimaxDurationFailure } = require('./minimax-completion.cjs');
const fixture = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/minimax-duration-limit.json'), 'utf8'));
test('synthetic graph-bound failure is classified as an ending limit without claiming generated audio exists', () => {
  const result = validatedMinimaxDurationFailure(fixture());
  assert.equal(result.reason, 'duration-limit-without-eos');
  assert.equal(result.actualDurationSeconds, 12.4);
  assert.equal(result.targetDurationSeconds, 11.25);
  assert.equal(result.audioAvailable, false);
});
test('ordinary errors, different nodes and changed input identities never authorize a duration retry', () => {
  for (const mutate of [
    x => { x.input.id = '00000000-0000-0000-0000-000000000000'; },
    x => { x.input.seed++; },
    x => { x.input.provider = 'stable-audio3'; },
    x => { x.bundle.workflow['4'].inputs.caption += 'changed'; },
    x => { x.bundle.workflow['4'].inputs.max_duration++; },
    x => { x.item.status.status_str = 'success'; },
    x => { x.item.status.messages[0][1].node_id = '7'; },
    x => { x.item.status.messages[0][1].exception_message = 'CUDA out of memory'; },
    x => { x.item.status.messages[0][1].exception_message = 'MINIMAX_DURATION_LIMIT_WITHOUT_EOS {}'; },
  ]) { const value = fixture(); mutate(value); assert.equal(validatedMinimaxDurationFailure(value), undefined); }
});
