import assert from 'node:assert';
import { WebSocket } from 'ws';
import { startServer } from './index.js';

const s = await startServer(0);
const url = `ws://localhost:${s.port}/ws`;
const open = (u) => new Promise((res, rej) => { const w = new WebSocket(u); w.msgs = []; w.on('message', (d) => w.msgs.push(JSON.parse(d))); w.on('open', () => res(w)); w.on('error', rej); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const a = await open(url), b = await open(url);
a.send(JSON.stringify({ type: 'create' }));
await wait(100);
const room = a.msgs.find((m) => m.type === 'room');
assert(room && /^[A-Z]{4}$/.test(room.code) && room.team === 0, 'room msg');
assert(a.msgs.some((m) => m.type === 'waiting'));
b.send(JSON.stringify({ type: 'join', code: 'ZZZZ' }));
await wait(50);
assert(b.msgs.some((m) => m.type === 'error'), 'bad code error');
b.send(JSON.stringify({ type: 'join', code: room.code.toLowerCase(), tactics: { formation: '3-5-2', instruction: 'deep' } }));
await wait(100);
assert(b.msgs.find((m) => m.type === 'room').team === 1);
assert(a.msgs.some((m) => m.type === 'start') && b.msgs.some((m) => m.type === 'start'));
assert.equal(b.msgs.find(m => m.type === 'start').squad.length, 18);
const kickoff = b.msgs.find(m => m.type === 'snap').s;
assert.equal(kickoff.teams[1].formation, '3-5-2');
assert.equal(kickoff.teams[1].instruction, 'deep');
const sub = { formation: '4-4-2', instruction: 'press', sub: { out: 2, in: 13 } };
b.send(JSON.stringify({ type: 'manage', team: 0, change: sub }));
b.send(JSON.stringify({ type: 'manage', change: sub }));
// kickoff: team 0 sends a pass press after kickoff delay
for (let i = 0; i < 20; i++) { a.send(JSON.stringify({ type: 'input', input: { seq: i, moveX: 0, moveZ: 0, sprint: false, pass: i === 15 ? 0.5 : 0 } })); await wait(100); }
const snaps = a.msgs.filter((m) => m.type === 'snap');
assert(snaps.length > 40, 'snaps received: ' + snaps.length);
assert(b.msgs.filter((m) => m.type === 'snap').length > 40);
const last = snaps[snaps.length - 1].s;
assert(last.players.length === 22 && last.t > 1.5);
for (const peer of [a, b]) {
  const sheet = peer.msgs.filter(m => m.type === 'snap').at(-1).s.teams;
  assert.equal(sheet[0].used, 0);
  assert.equal(sheet[0].formation, '4-3-3');
  assert.equal(sheet[1].used, 1);
  assert.equal(sheet[1].formation, '4-4-2');
  assert.equal(sheet[1].instruction, 'press');
}
assert(b.msgs.some(m => m.type === 'teamError'));
assert(last.players.some(p => p.team === 1 && p.id === 12 && p.num === 13));
console.log('snaps', snaps.length, 'phase', last.phase, 'score', last.score, 'bytes', JSON.stringify(snaps[5]).length);
assert(snaps.some((m) => m.s.phase === 'play'), 'reached play');
assert(snaps.some((m) => m.s.events.some((e) => e.type === 'pass' || e.type === 'kick')), 'pass latched');
// rematch & leave
a.send(JSON.stringify({ type: 'rematch' })); await wait(50);
assert(a.msgs.at(-1).type === 'waiting' || a.msgs.some((m) => m.type === 'waiting'));
b.send(JSON.stringify({ type: 'rematch' })); await wait(100);
assert(a.msgs.filter((m) => m.type === 'start').length === 2, 'rematch restarts');
const newSheet = a.msgs.filter(m => m.type === 'snap').at(-1).s.teams[1];
assert.equal(newSheet.used, 0);
assert.equal(newSheet.formation, '3-5-2');
b.close(); await wait(100);
assert(a.msgs.some((m) => m.type === 'opponent_left'), 'opponent_left');
assert(s.rooms.size === 0, 'room cleaned');
a.close();
await s.close();
console.log('server OK');
process.exit(0);
