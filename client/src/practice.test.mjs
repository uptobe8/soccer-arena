import assert from 'node:assert/strict';
import { createMatch, stepMatch } from '../../shared/index.js';
import { setupDribblingPractice, preparePracticeStep, startsPractice } from './practice.js';
const m = createMatch({ seed: 771, humanTeams: [0] });
const { forward, mate, defender } = setupDribblingPractice(m);
assert.equal(m.phase, 'play'); assert.equal(m.ball.owner, forward); assert.equal(m.controlled[0], forward);
assert.equal(m.players[forward].role, 'FW');
assert.ok(Math.hypot(m.players[mate].x, m.players[mate].z) < 15);
assert.ok(Math.hypot(m.players[defender].x, m.players[defender].z) < 12);
let ready = true;
const tick = input => { if (ready && startsPractice(input)) ready = false; if (!ready) { preparePracticeStep(m); stepMatch(m, { 0: input }, 1/60); } };
for (let i = 0; i < 600; i++) tick({ moveX: 0, moveZ: 0 });
assert.equal(m.time, 0, 'neutral input keeps the drill ready for ten seconds');
assert.equal(m.ball.owner, forward); assert.equal(m.players[defender].x, 10);
assert.equal(startsPractice({ moveX: .04, moveZ: 0 }), false, 'stick noise does not start');
const input = { moveX: 1, moveZ: 0, sprint: true };
for (let i = 0; i < 60; i++) tick(input);
assert.equal(ready, false, 'movement starts the live drill');
assert.ok(m.players[forward].x > 1, 'direct human controls move forward');
assert.ok(m.players[defender].x < 10, 'defender is live');
setupDribblingPractice(m); ready = true;
assert.equal(ready, true); assert.equal(m.players[forward].x, 0); assert.equal(m.ball.owner, forward);
// A neutral human command remains human-controlled rather than calling carrier AI.
for (let i = 0; i < 60; i++) { preparePracticeStep(m); stepMatch(m, { 0: { moveX: 0, moveZ: 0 } }, 1/60); }
assert.ok(Math.abs(m.players[forward].x) < .1, 'waiting does not make AI dribble');
const normal = createMatch({ seed: 771, humanTeams: [0] });
assert.equal(normal.phase, 'kickoff', 'normal match remains kickoff');
console.log('dribbling practice setup, controls, defender, reset and normal kickoff OK');
