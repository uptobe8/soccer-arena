import test from 'node:test';
import assert from 'node:assert/strict';
import { editLoop } from './agents/common.js';

test('reasoning-start telemetry precedes each real agent round', async () => {
  const events = [];
  let done = false;
  await editLoop({ opts: { firstDelaySec: 0 }, sleep: async () => {}, isOver: () => done, log: event => events.push(event.kind) }, async () => {
    events.push('request');
    done = true;
    return {};
  });
  assert.deepEqual(events, ['thinking', 'request', 'round']);
});
