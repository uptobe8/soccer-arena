import test from 'node:test';
import assert from 'node:assert/strict';
import { managerIdentity, describeManager } from './manager.js';

const version = { n: 3, notes: 'Press higher and move the ball down the left.', liveAt: { clock: 22, simT: 44 } };
const agent = { model: 'anthropic/claude-opus-4-1', status: 'running', log: [] };

test('playing identities use the specific model and provider logo', () => {
  const identity = managerIdentity(agent, 0);
  assert.equal(identity.name, 'Opus 4.1');
  assert.equal(identity.logo, '/assets/clubs/claude.png');
  assert.equal(managerIdentity({ model: 'openai/gpt-6.2-astra' }, 1).name, 'GPT-6.2 Astra');
  assert.equal(managerIdentity({ model: 'openai/gpt-5' }, 1).name, 'GPT-5');
  assert.equal(managerIdentity({ adapter: 'scripted' }, 0).name, 'Home demo');
});

test('replay events respect precise frame times and rounded submission clocks', () => {
  const current = { ...version, liveAt: { clock: 18.01, simT: 50, wallMs: 1000 } };
  const logged = { ...agent, log: [{ kind: 'submitted', clock: 18, t: 1001, replayT: 50.1 }] };
  assert.equal(describeManager(logged, current, { now: 1100, atClock: 18.01, atTime: 50 }).phase, 'watching');
  assert.equal(describeManager(logged, current, { now: 1100, atClock: 18.01, atTime: 50.2 }).phase, 'updating');
  const briefing = { ...agent, log: [{ kind: 'says', text: 'Hold our shape.', clock: 22, t: 2000, replayT: 52 }, { kind: 'round', clock: 22, t: 2000, replayT: 52 }] };
  assert.equal(describeManager(briefing, version, { now: 2100, atTime: 53 }).phase, 'briefing');
  assert.equal(describeManager(briefing, version, { now: 2100, atTime: 51 }).message, version.notes);
  assert.equal(describeManager(briefing, version, { now: 2100, atTime: 60 }).phase, 'watching');
});

test('manager activity follows actual reasoning and submission events', () => {
  const thinking = { ...agent, log: [{ kind: 'thinking', t: 1000, clock: 22 }] };
  assert.equal(describeManager(thinking, version, { now: 1500 }).phase, 'thinking');
  const updated = { ...agent, log: [...thinking.log, { kind: 'says', text: 'We need more width.', t: 2000, clock: 22 }, { kind: 'submitted', t: 3000, clock: 23 }, { kind: 'round', t: 3100, clock: 23 }] };
  const activity = describeManager(updated, version, { now: 3500 });
  assert.equal(activity.phase, 'updating');
  assert.equal(activity.message, version.notes);
  assert.equal(describeManager(updated, version, { now: 11000 }).phase, 'watching');
  assert.equal(describeManager(updated, version, { now: 3500, over: true }).phase, 'finished');
});

test('historical views do not present future reasoning or rejected code as live', () => {
  const logged = { ...agent, log: [{ kind: 'says', text: 'Attack the right flank.', clock: 30, t: 3000 }, { kind: 'rejected', clock: 31, t: 3100 }] };
  assert.equal(describeManager(logged, version, { atClock: 25 }).message, version.notes);
  assert.equal(describeManager(logged, version, { atClock: 30 }).message, 'Attack the right flank.');
  const rejected = describeManager(logged, version, { atClock: 32 });
  assert.equal(rejected.phase, 'issue');
  assert.equal(rejected.message, version.notes);
  const pinned = describeManager(logged, version, { pinned: true });
  assert.equal(pinned.phase, 'history');
  assert.equal(pinned.message, version.notes);
});
