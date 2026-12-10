// Deterministic positional drill for support and the offside line.
import assert from 'node:assert/strict';
import { createMatch } from './index.js';
import { computeTeamCtx, aiCommand } from './ai.js';
import { HL } from './constants.js';

for (const direction of [1, -1]) {
  const m = createMatch({ seed: 77, humanTeams: [0] });
  m.phase = 'play'; m.dir[0] = direction; m.dir[1] = -direction;
  const owner = m.players.find(p => p.team === 0 && p.role === 'MF');
  m.controlled[0] = owner.id; m.ball.owner = owner.id;
  owner.x = direction * 5; owner.z = 0; owner.facing = direction === 1 ? 0 : Math.PI;
  m.ball.x = owner.x; m.ball.z = 0;
  const mates = m.players.filter(p => p.team === 0 && p.id !== owner.id && p.role !== 'GK');
  mates.forEach((p, i) => { p.x = direction * (i < 3 ? 2 + i * 2 : 14); p.z = (i - 4) * 5; p.state = 'free'; });
  const opp = m.players.filter(p => p.team === 1);
  opp.forEach((p, i) => { p.x = direction * (i < 2 ? 22 : 15); p.z = (i - 5) * 6; });
  // Press the carrier without occupying the diagonal outlet.
  opp[2].x = owner.x + direction * 2; opp[2].z = 1;
  computeTeamCtx(m);
  const runner = m.tc[0].runner;
  assert.notEqual(runner, null, 'facing forward offers one run');
  const outlet = mates.filter(p => p.id !== runner).sort((a, b) => Math.hypot(a.x-owner.x,a.z-owner.z)-Math.hypot(b.x-owner.x,b.z-owner.z))[0];
  const cmd = aiCommand(m, outlet);
  assert.ok(Math.hypot(cmd.dx, cmd.dz) > 0.1, 'nearest teammate moves to offer support');
  const forward = aiCommand(m, m.players[runner]);
  assert.ok(direction * forward.dx > 0, 'runner approaches the line');
  owner.facing = direction === 1 ? Math.PI : 0;
  computeTeamCtx(m);
  assert.equal(m.tc[0].runner, null, 'runner is not triggered when carrier faces away');
  // A player already beyond the line must move back, including final-third formation runs.
  const q = mates.find(p => p.role === 'FW');
  q.x = direction * 27; q.z = 0;
  const recover = aiCommand(m, q);
  assert.ok(direction * recover.dx < 0, `forward recovers behind line ${m.tc[0].line - HL}`);
}
console.log('support drill OK: diagonal outlet, facing-dependent run, onside recovery in both directions');
