// pass 28: foul beat (foul-hold.js) - holds on the incident, never outlasts the sim's restart clock, ends on a kick
import assert from 'node:assert/strict';
import { FoulHold } from './foul-hold.js';
const pl = (id, team, x, vx, anim = 'jog') => ({ id, team, num: id + 1, role: 'MF', x, z: 0, vx, vz: 0, facing: 0, anim, animT: 0.2 });
const play = (t) => ({ t, phase: 'play', players: [pl(0, 0, 10 + 4 * t, 4), pl(1, 1, 11 + 4 * t, 4)], ball: { x: 10.5, y: 0.11, z: 0, vx: 0, vy: 0, vz: 0, owner: 0 }, hud: {} });
const fk = (t, sp = {}) => ({ t, phase: 'freekick', setPiece: { type: 'freekick', team: 0, taker: 0, kickIn: 1.8, ...sp }, players: [{ ...pl(0, 0, 8, 0, 'stumble'), animT: t - 1 }, pl(1, 1, 20, 0, 'idle')], ball: { x: 14, y: 0.11, z: 0, vx: 0, vy: 0, vz: 0, owner: null }, hud: {} });
const ev = [{ type: 'foul', player: 1, victim: 0, team: 1, kind: 'push' }, { type: 'whistle', reason: 'foul', team: 0 }];
{ const h = new FoulHold(); h.apply(play(0.98), [], 1 / 60);
  let v = h.apply(fk(1), ev, 1 / 60);
  assert.ok(h.active && h.started && h.started.foul.victim === 0); assert.equal(v.phase, 'play'); assert.equal(v.setPiece, undefined);
  assert.equal(v.players[0].anim, 'stumble', 'victim plays the sim contact clip'); assert.ok(v.players[1].x < 15, 'fouler not teleported 9 m away');
  let n = 0; for (let t = 1; h.active && n < 200; n++) { t += 1 / 60; v = h.apply(fk(t), [], 1 / 60); }
  assert.ok(n / 60 > 1.0 && n / 60 <= 1.36, 'holds ~1.25 s (kickIn 1.8 - 0.45): ' + n / 60); assert.equal(v.phase, 'freekick'); }
{ const h = new FoulHold(); h.apply(play(0.98), [], 1 / 60); h.apply(fk(1), ev, 1 / 60); assert.ok(h.active);
  const v = h.apply(fk(1.2, { kickAt: 0.5 }), [], 1 / 60); assert.ok(!h.active && v.phase === 'freekick', 'a kick ends the hold'); }
{ const h = new FoulHold(); h.apply(play(0.98), [], 1 / 60); h.apply(fk(1, { kickIn: 0.9 }), ev, 1 / 60); assert.ok(!h.active, 'no hold the sim clock cannot fit'); }
{ const h = new FoulHold(); h.apply(play(0.98), [], 1 / 60); h.apply(fk(1, { autoIn: 4 }), ev, 1 / 60); let n = 0; for (let t = 1; h.active && n < 200; n++) { t += 1 / 60; h.apply(fk(t, { autoIn: 4 - (t - 1) }), [], 1 / 60); }
  assert.ok(n / 60 <= 1.15, 'human restart leaves >= 2.9 s of the idle clock: ' + n / 60); }
{ const h = new FoulHold(); h.apply(play(0.98), [], 1 / 60); h.apply(fk(1), [{ type: 'whistle', reason: 'freekick' }], 1 / 60); assert.ok(!h.active, 'only foul / penalty / offside whistles'); }
console.log('foul-hold OK');
