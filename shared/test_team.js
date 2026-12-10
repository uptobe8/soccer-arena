import assert from 'node:assert/strict';
import { createMatch, getSnapshot, manageTeam, stepMatch } from './index.js';
import { anchor, computeTeamCtx } from './ai.js';
import { makeSquad } from './team.js';
import { beginRestart } from './rules.js';
import { locomote } from './player.js';

const m = createMatch({ seed: 173 });
const oldest = getSnapshot(m);
assert.equal(m.players.length, 22);
assert.equal(makeSquad({ players: [{ num: 77, name: 'Custom keeper' }] })[0].num, 77);
const position = m.players[3];
m.phase = 'play'; m.restart = null;
m.ball.owner = 20; m.players[20].x = 24;
const depth = style => {
  assert.equal(manageTeam(m, 0, { instruction: style }), null);
  computeTeamCtx(m);
  return anchor(m, position, m.tc[0]).x;
};
assert.ok(depth('press') - depth('deep') >= 12);
assert.equal(m.tc[0].chaser, null, 'low block retreats from pressure in the opposing half');
assert.equal(manageTeam(m, 0, { formation: '3-5-2' }), null);
assert.deepEqual(['GK','DF','MF','FW'].map(r=>m.players.filter(p=>p.team===0 && p.role===r).length), [1,3,5,2]);
assert.equal(oldest.teams[0].formation, '4-3-3');
assert.equal(m.teams[1].sheet.formation, '4-3-3');
assert.ok(manageTeam(m, 0, { formation: { toString: null } }));

const out = m.players[9], fresh = m.teams[0].squad.find(a => a.num === 18);
out.cards = 1; out.stamina = 0.11;
assert.equal(manageTeam(m, 0, { sub: { out: out.num, in: 18 } }), null);
assert.equal(m.players[out.id], out);
assert.ok(manageTeam(m, 0, { sub: { out: out.num, in: 18 } }), 'duplicate queued substitution');
assert.equal(manageTeam(m, 0, { cancel: out.num }), null);
assert.equal(m.teams[0].sheet.pending.length, 0);
assert.equal(manageTeam(m, 0, { sub: { out: out.num, in: 18 } }), null);
beginRestart(m, 'throwin', 1, -11, 34);
stepMatch(m, {});
const incoming = m.players[out.id];
assert.equal(incoming.num, 18);
assert.equal(incoming.cards, 0); assert.equal(incoming.stamina, 1);
assert.equal(incoming.id, out.id); assert.equal(incoming.attributes.strength, fresh.attributes.strength);
assert.ok(getSnapshot(m).events.some(e => e.type === 'substitution' && e.in === 18));
assert.ok(manageTeam(m, 0, { sub: { out: 18, in: out.num } }));
assert.ok(manageTeam(m, 0, { sub: { out: 18, in: 12 } }));
for (const [off, on] of [[2,13],[3,14],[6,15],[7,17]]) assert.equal(manageTeam(m,0,{sub:{out:off,in:on}}),null);
assert.equal(m.teams[0].sheet.used,5);
assert.ok(manageTeam(m,0,{sub:{out:5,in:16}}));
assert.equal(new Set(m.players.slice(0,11).map(p=>p.num)).size,11);

const r = createMatch({seed:33});
r.phase = 'play';
assert.equal(manageTeam(r,0,{sub:{out:2,in:14}}),null);
r.players[1].off = true; r.players[1].cards = 2;
beginRestart(r,'corner',1,52,34); stepMatch(r,{});
assert.equal(r.teams[0].sheet.used,0);
assert.equal(r.teams[0].sheet.pending.length,0);
assert.equal(r.players[1].num,2);

const slow = { ...r.players[2], x:0, z:0, vx:0, vz:0, facing:0 };
const fast = { ...r.players[8], x:0, z:0, vx:0, vz:0, facing:0 };
for (let i=0;i<180;i++) { locomote(slow,1,0,true,1/60); locomote(fast,1,0,true,1/60); }
assert.ok(fast.vx > slow.vx + 0.9, `pace changes sprint speed, ${fast.vx} / ${slow.vx}`);
assert.ok(fast.drib > slow.drib + 0.15);
console.log('team management OK');
