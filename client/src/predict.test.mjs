import assert from 'node:assert/strict';
import { Predictor } from './predict.js';
import { locomote } from '../../shared/player.js';

const player = { id: 1, team: 0, num: 9, role: 'FW', controlled: true, anim: 'idle', x: 0, z: 0, vx: 0, vz: 0, facing: 0, stamina: 1, speedMul: 1, motion: { drib: .9, tired: false, recv: 0, slow: 0, turn: 0, stun: 0 } };
for (const [owns, input, opts] of [
  [true, { moveX: 1, sprint: true }, { cap: .92, carrying: true }],
  [true, { moveX: 1, sprint: true, shield: true }, { cap: .46, carrying: true, fastAccel: true }],
  [false, { moveX: 1, sprint: true, jockey: true }, { cap: .43, noTurn: true, fastAccel: true }],
]) {
  const predictor = new Predictor();
  predictor.onSnapshot({ phase: 'play', ball: { owner: owns ? 1 : null, x: 10, z: 0 }, players: [player] }, 0, 0);
  const expected = { ...player, drib: .9, tired: false };
  for (let i = 0; i < 60; i++) {
    predictor.step(1 / 60, input, 'play');
    locomote(expected, 1, 0, !!input.sprint && !input.shield && !input.jockey, 1 / 60, opts);
  }
  assert.ok(Math.abs(predictor.st.x - expected.x) < 1e-8, 'prediction matches shared locomotion');
}
const old = new Predictor();
const { motion, ...legacy } = player;
old.onSnapshot({ phase: 'play', ball: { owner: 1 }, players: [legacy] }, 0, 0);
old.step(1 / 60, { moveX: 1 }, 'play');
assert.ok(Number.isFinite(old.st.x), 'legacy snapshots remain usable');
console.log('prediction movement OK');
