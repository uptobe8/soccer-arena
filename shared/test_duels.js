// Authoritative contacts, keepers and contextual skills. All coordinates are world metres.
import assert from 'node:assert/strict';
import { createMatch, stepMatch, getSnapshot } from './index.js';
import { shoulderContact, startTackle, tackleContact, updateContacts } from './actions.js';
import { stepBallPhysics, predictBall } from './ball.js';
import { checkBallRules, resolveFoul } from './rules.js';

function scenario(ids) {
  const m = createMatch({ seed: 812, humanTeams: [0, 1], halfLengthSec: 600 });
  m.phase = 'play'; m.restart = null; m.events = [];
  for (const p of m.players) { p.off = !ids.includes(p.id); p.x = p.team ? 44 : -44; p.z = 26; p.vx = p.vz = 0; }
  return m;
}
function put(p, x, z, facing) { Object.assign(p, { x, z, facing }); return p; }
function give(m, p, x, z) {
  Object.assign(m.ball, { owner: p.id, x, z, y: 0.11, lastTouchTeam: p.team, lastTouch: p.id });
  m.controlled[p.team] = p.id;
}
const advance = (m, inputs = {}) => { stepMatch(m, inputs, 1 / 60); return getSnapshot(m); };

{
  const m = scenario([9, 20]);
  const d = put(m.players[9], 0, 0, 0), a = put(m.players[20], 3.65, 0, Math.PI);
  d.vx = 4; // a defender running toward the challenge
  give(m, a, 3.17, 0); m.controlled[0] = d.id;
  const first = advance(m, { 0: { slide: true }, 1: {} });
  assert.equal(first.players[d.id].anim, 'slide');
  let won = 0, at;
  for (let tick = 1; tick <= 50; tick++) {
    const snap = advance(m, { 0: {}, 1: {} });
    if (snap.events.some(e => e.type === 'tackle' && e.player === d.id && e.success)) { won++; at = tick / 60; }
  }
  assert.equal(won, 1);
  assert(at > 0.2 && at < 0.66, 'a slide can win the ball after its first contact sample');
  assert.equal(m.stats[0].tackles, 1);
}
{
  const m = scenario([9, 20]), d = put(m.players[9], 0, 0, 0), a = put(m.players[20], 3.65, 0, Math.PI);
  give(m, a, 3.17, 0); m.controlled[0] = d.id;
  advance(m, { 0: { slide: true }, 1: {} });
  for (let tick = 1; tick <= 50; tick++) assert(!advance(m, { 0: {}, 1: {} }).events.some(e => e.type === 'tackle' && e.player === d.id && e.success), 'standing slide cannot reach distant ball');
}
{
  // Select the lead leg from the original facing, then test the swept side.
  const m = scenario([9]), d = put(m.players[9], 0, 0, 0);
  Object.assign(m.ball, { owner: null, x: .8, y: .11, z: .3, vx: 0, vz: 0 });
  assert(startTackle(m, d, true)); assert.equal(d.slideFoot, 'R');
  d.facing = 0; tackleContact(m, d, true);
  assert(m.events.some(e => e.type === 'tackle' && e.success && e.slide));
  assert.equal(getSnapshot(m).players[d.id].slideFoot, 'R');
  const miss = scenario([9]), defender = put(miss.players[9], 0, 0, 0);
  Object.assign(miss.ball, { owner: null, x: .8, y: .11, z: .3, vx: 0, vz: 0 });
  assert(startTackle(miss, defender, true)); assert.equal(defender.slideFoot, 'R');
  defender.facing = 0; miss.ball.z = -.3; tackleContact(miss, defender, true);
  assert(!miss.events.some(e => e.type === 'tackle' && e.success), 'wrong side must miss');
}
{
  const m = scenario([9, 20]), d = put(m.players[9], -0.71, 0, 0), a = put(m.players[20], 0, 0, 0);
  a.vx = 3; give(m, a, 0.95, 0);
  startTackle(m, d, false); m.rand = () => 0.10; tackleContact(m, d, false);
  assert.equal(m.ball.owner, a.id);
  assert(m.events.some(e => e.type === 'duel' && e.kind === 'pull' && e.victim === a.id));
  assert.equal(m.pendingFoul.by.id, d.id);
  assert.equal(d.anim, 'shirt_pull'); assert.equal(a.anim, 'stumble');
}
{
  const m = scenario([9, 20]), attacker = put(m.players[9], 15, 0, 0), defender = m.players[20];
  give(m, attacker, 15.5, 0); attacker.vx = 4; attacker.state = 'fall'; attacker.anim = 'fall';
  m.pendingFoul = { by: defender, victim: attacker, x: 15, z: 0, card: null }; m.rand = () => 0;
  resolveFoul(m); assert.equal(m.phase, 'freekick'); assert.equal(attacker.state, 'fall');
}
{
  const m = scenario([9, 20]), a = put(m.players[20], 0, 0, 0), d = put(m.players[9], -0.1, 0.7, 0);
  a.vx = 4; d.vx = 5; d.vz = -2; give(m, a, 0.4, 0); m.rand = () => 0.99; // (pass 27: at this pace the charge can now win the ball - here it does not)
  shoulderContact(m); shoulderContact(m);
  assert.equal(m.events.filter(e => e.kind === 'shoulder').length, 1);
  assert.equal(d.anim, 'shoulder_barge'); assert.equal(a.anim, 'shoulder_brace'); assert(a.vz < -0.4);
}
{
  const m = scenario([8, 9, 20]);
  const carrier = put(m.players[8], -25, 0, 0); give(m, carrier, -24.6, 0);
  const a = put(m.players[9], -0.33, 0, 0), b = put(m.players[20], 0.33, 0, Math.PI);
  a.vx = 5.4; b.vx = -5.1;
  const snap = advance(m, { 0: {}, 1: {} });
  assert(snap.events.some(e => e.kind === 'collision'));
  assert.equal(a.anim, 'stumble'); assert.equal(b.anim, 'stumble');
  assert(b.x - a.x > 0.69); assert(Math.abs(a.vx - b.vx) < 0.1);
}
{
  const m = scenario([9, 11, 20]), a = put(m.players[9], 45, 0, 0), g = put(m.players[11], 49.0, 0, Math.PI);
  put(m.players[20], 25, 18, Math.PI); give(m, a, 45.5, 0);
  const snap = advance(m, { 0: {}, 1: {} });
  assert.equal(snap.players[g.id].anim, 'gk_spread');
  // A missed reach stays missed while the same ball passes within range.
  Object.assign(m.ball, { owner: null, x: 48.55, y: 0.16, z: 0.3, vx: 25, vy: 0, vz: 0, lastTouchTeam: 0, kickKind: 'shoot', shot: { team: 0, by: 9, dist: 8, sx: 44, sz: 1 } });
  m.rand = () => 0.999; updateContacts(m); m.rand = () => 0; updateContacts(m);
  assert.equal(m.ball.owner, null); assert.equal(m.ball.vx, 25); assert.equal(m.stats[1].saves, 0);
  const defender = put(m.players[20], 42, 0.65, Math.PI);
  Object.assign(m.ball, { x: defender.x, z: 0, px: defender.x - 0.42, pz: 0 }); updateContacts(m);
  assert.equal(m.ball.owner, null); assert.equal(m.ball.vx, 25);
  // Swept contact catches a ball that has already passed the defender's centre.
  Object.assign(m.ball, { x: defender.x + 0.12, z: 0.72, px: defender.x - 0.3, pz: 0.72 });
  updateContacts(m); assert.equal(m.ball.kickKind, 'deflection'); assert(m.ball.vx < 0);
  Object.assign(m.ball, { x: g.x - 0.2, z: g.z, y: 1.15, vx: 1, vy: 0, vz: 0, shot: null, kickKind: 'pass' });
  updateContacts(m); assert.equal(m.ball.hold, false);
  m.ball.kickKind = 'deflection'; updateContacts(m);
  assert.equal(m.ball.owner, g.id); assert.equal(m.ball.hold, true);
}
{
  for (const contested of [false, true]) {
    const m = scenario([9, 11]), g = put(m.players[11], 49, 0, Math.PI);
    put(m.players[9], contested ? 48.6 : 39, 0, 0);
    Object.assign(m.ball, { x: 48.8, z: 0, y: 2.6, vy: -1.7, vx: 5, kickKind: 'lob', lastTouchTeam: 0 });
    m.rand = () => contested ? 0.75 : 0.20; updateContacts(m);
    assert.equal(g.anim, contested ? 'gk_punch' : 'gk_claim');
    assert.equal(m.ball.hold, !contested); assert.equal(m.stats[1].saves, 0);
    assert.equal(m.events.at(-1).kind, contested ? 'punch' : 'claim');
  }
  const m = scenario([9, 11, 20]), g = put(m.players[11], 50.0, 0, Math.PI);
  const b = m.ball; Object.assign(b, { x: 49.45, y: 2.08, z: 0.48, vx: 22, vy: 0, vz: 0, kickKind: 'shoot', lastTouchTeam: 0, shot: { team: 0, by: 9, dist: 16, sx: 36, sz: 1 } });
  const rolls = [0, 0.99]; m.rand = () => rolls.shift() ?? 0.5;
  updateContacts(m);
  assert.equal(g.anim, 'gk_tip'); assert.equal(m.stats[1].saves, 1);
  assert.equal(getSnapshot(m).players[g.id].contactSide, -1);
  for (let i = 0; i < 150 && m.phase === 'play'; i++) { stepBallPhysics(b, 1 / 60); checkBallRules(m); }
  assert.equal(m.phase, 'corner'); assert.equal(m.restart.team, 0);
}
{
  const m = scenario([9, 20]), p = put(m.players[9], 0, 0, 0);
  m.controlled = [9, 20]; put(m.players[20], 30, 10, Math.PI);
  Object.assign(m.ball, { x: 0, z: -1.7, y: 2.26, vx: 0, vz: 7.5, vy: -0.1, kickKind: 'lob', lastTouchTeam: 0 });
  m.traj = predictBall(m.ball, 12, 1 / 30);
  updateContacts(m); assert.equal(p.anim, 'header'); assert(p.headerPending);
  let hit;
  for (let i = 1; i <= 25; i++) {
    const s = advance(m, { 0: {}, 1: {} });
    if (s.events.some(e => e.kind === 'header')) { hit = s.players[9].animT; break; }
  }
  assert.equal(hit, 0.22);
}
{
  const m = scenario([9, 20]), p = put(m.players[9], 0, 0, 0);
  put(m.players[20], 30, 10, Math.PI); m.controlled = [9, 20];
  Object.assign(m.ball, { x: 0.3, z: 0, y: 2.31, vx: 0, vz: 0, vy: -1.0, kickKind: 'lob', lastTouchTeam: 1 });
  const takeoff = advance(m, { 0: { shoot: 0.5 }, 1: {} });
  assert.equal(p.headerPending, true); assert(!takeoff.events.some(e => e.kind === 'header'));
  let hit = false;
  for (let i = 0; i < 24; i++) {
    const snap = advance(m, { 0: {}, 1: {} });
    if (snap.events.some(e => e.kind === 'header')) { hit = true; assert.equal(snap.players[9].animT, 0.22); }
  }
  assert(hit);
}
{
  for (const [kind, command] of [['stepover', { moveX: 1 }], ['dragback', { moveX: -1 }], ['roll', { moveZ: 1, shield: true }]]) {
    const m = scenario([9, 20]), p = put(m.players[9], 0, 0, 0);
    give(m, p, 0.48, 0); p.vx = 2;
    const first = advance(m, { 0: { ...command, skill: true }, 1: {} });
    const pose = first.players[p.id], contact = pose.contactT;
    assert.equal(pose.anim, kind === 'roll' ? 'sole_roll' : kind);
    assert.equal(pose.animT, 0);
    assert(contact > 0 && !first.events.some(e => e.type === 'touch' && e.kind === kind));
    const hits = [];
    for (let tick = 1; tick < 35; tick++) {
      const snap = advance(m, { 0: command, 1: {} });
      for (const e of snap.events.filter(e => e.type === 'touch' && e.kind === kind)) {
        assert.equal(e.foot, pose.kickFoot);
        assert(Math.abs(tick / 60 - contact) <= 1 / 60);
        hits.push(e);
      }
    }
    assert.equal(hits.length, 1, 'exactly one impulse on the marked boot contact');
  }
  const m = scenario([9, 20]), p = put(m.players[9], 0, 0, 0);
  give(m, p, .48, 0);
  advance(m, { 0: { moveX: 1, skill: true }, 1: {} });
  give(m, m.players[20], 35, 22);
  for (let i = 0; i < 28; i++) {
    const snap = advance(m, { 0: {}, 1: {} });
    assert(!snap.events.some(e => e.player === p.id && e.kind === 'stepover'), 'beaten to the ball during the wind-up');
  }
}
{
  const m = scenario([7, 9, 20]), passer = put(m.players[9], 0, 0, 0), target = put(m.players[7], 13, 0, 0);
  put(m.players[20], 30, 17, Math.PI); give(m, passer, 0.48, 0);
  const first = advance(m, { 0: { pass: 0.35, moveX: 1 }, 1: {} });
  assert.equal(first.players[passer.id].anim, 'pass'); assert.equal(m.controlled[0], passer.id);
  let released = false;
  for (let i = 0; i < 40 && !released; i++) {
    const snap = advance(m, { 0: {}, 1: {} });
    released = snap.events.some(e => e.type === 'pass' && e.player === passer.id);
    assert.equal(m.controlled[0], released ? target.id : passer.id);
  }
  assert(released); assert.equal(m.recvLock[0].id, target.id);
  const scored = scenario([9, 20]);
  scored.phase = 'goal'; scored.phaseT = 0.6; scored.goalInfo = { team: 0, scorer: 9 };
  const t1 = advance(scored).players[9].animT, t2 = advance(scored).players[9].animT;
  assert.equal(scored.players[9].anim, 'celebrate'); assert(t2 > t1);
}
{ // pass 19: a human carrier standing still with the ball on his far side (shielded from a goal-side CPU presser 1.3 m away) is
  // challenged after a short reaction delay - the game used to freeze with the presser parked off him for ever
  const lostAfter = {};
  for (const diff of ['easy', 'normal', 'legend']) {
    const m = createMatch({ seed: 5, humanTeams: [0], halfLengthSec: 600, difficulty: diff });
    m.phase = 'play'; m.restart = null;
    const c = m.players[8], d = m.players[17], dir0 = m.dir[0];
    Object.assign(c, { x: -13.6, z: 1, vx: 0, vz: 0, facing: dir0 > 0 ? 0 : Math.PI, holdT: 1 });
    Object.assign(d, { x: -13.6 + dir0 * 1.3, z: 1, vx: 0, vz: 0, facing: dir0 > 0 ? Math.PI : 0 });
    Object.assign(m.ball, { owner: c.id, x: c.x - dir0 * 0.45, z: 1, y: 0.11, vx: 0, vz: 0, lastTouch: c.id, lastTouchTeam: 0 });
    m.controlled[0] = c.id;
    let lost = null; for (let i = 0; i < 60 * 10 && lost == null; i++) { stepMatch(m, { 0: {}, 1: null }, 1 / 60); const o = m.ball.owner; if (o == null || m.players[o].team !== 0 || m.phase !== 'play') lost = i / 60; }
    lostAfter[diff] = lost;
    assert(lost != null && lost > 0.5 && lost < 4, `${diff}: a still, shielding carrier is challenged after a beat (lost after ${lost})`);
  }
  assert(lostAfter.easy >= lostAfter.legend, 'easy reacts no faster than legend');
}
{ // (pass 26) from behind, running with the carrier (within ~35 deg of his run), the ball ahead of him and the poke early: a clean steal
  const m = scenario([9, 20]), a = put(m.players[20], 0, 0, 0), d = put(m.players[9], -1.0, 0.2, 0);
  a.vx = 4; d.vx = 5; give(m, a, 0.5, 0); m.events = [];
  assert(startTackle(m, d, false)); d.stateT = 0.13; m.rand = () => 0.5; tackleContact(m, d, false);
  const e = m.events.find(e => e.type === 'tackle');
  assert(e && e.success && e.style === 'steal', 'a timed challenge from behind is a steal: ' + JSON.stringify(e));
  assert(!m.pendingFoul, 'a well-timed steal is not a foul');
}
{ // ...but a late lunge from behind into a ball tight to his feet still catches the man
  const m = scenario([9, 20]), a = put(m.players[20], 0, 0, 0), d = put(m.players[9], -1.0, 0.2, 0);
  a.vx = 4; d.vx = 5; give(m, a, 0.4, 0); m.events = [];
  startTackle(m, d, false); d.stateT = 0.26; m.rand = () => 0.5; tackleContact(m, d, false); // late, ball tight to his feet
  assert(m.pendingFoul && m.pendingFoul.by.id === d.id, 'a late, clumsy challenge from behind is a foul');
}
{ // (pass 26) shoulder to shoulder at speed: a barge
  const m = scenario([9, 20]), a = put(m.players[20], 0, 0, 0), d = put(m.players[9], 0, 1.0, 0);
  a.vx = 6; d.vx = 6; give(m, a, 0.6, 0); m.events = [];
  assert(startTackle(m, d, false)); d.stateT = 0.13; m.rand = () => 0.5; tackleContact(m, d, false);
  const e = m.events.find(e => e.type === 'tackle');
  assert(e && e.success && e.style === 'barge', 'abreast at pace is a barge: ' + JSON.stringify(e));
  // the same challenge from the side at a jog is not a barge
  const j = scenario([9, 20]), a2 = put(j.players[20], 0, 0, 0), d2 = put(j.players[9], 0, 1.0, 0);
  a2.vx = 2.5; d2.vx = 2.5; give(j, a2, 0.6, 0); j.events = [];
  startTackle(j, d2, false); d2.stateT = 0.13; j.rand = () => 0.5; tackleContact(j, d2, false);
  const e2 = j.events.find(e => e.type === 'tackle');
  assert(e2 && e2.success && e2.style !== 'barge', 'a slow challenge from the side is not a barge: ' + JSON.stringify(e2));
}
{ // (pass 27) the browser's side challenge: sprinting up alongside a pressed carrier (4 m/s) and meeting him at his hip, a stride back
  // (half a metre back) and 0.65 m to his side - a barge (it used to be a steal or a trip); straight behind him it is still a steal
  const m = scenario([9, 20]), a = put(m.players[20], 0, 0, 0), d = put(m.players[9], -0.5, 0.65, 0);
  a.vx = 4; d.vx = 6.5; give(m, a, 0.6, 0); m.events = [];
  assert(startTackle(m, d, false)); d.stateT = 0.13; m.rand = () => 0.5; tackleContact(m, d, false);
  const e = m.events.find(e => e.type === 'tackle');
  assert(e && e.success && e.style === 'barge', 'a shoulder challenge at pace from a stride back is a barge: ' + JSON.stringify(e));
  assert(!m.pendingFoul, 'a fair shoulder challenge is not a foul');
  const b2 = scenario([9, 20]), a2 = put(b2.players[20], 0, 0, 0), d2 = put(b2.players[9], -0.9, 0.25, 0);
  a2.vx = 4; d2.vx = 6.5; give(b2, a2, 0.6, 0); b2.events = [];
  startTackle(b2, d2, false); d2.stateT = 0.13; b2.rand = () => 0.5; tackleContact(b2, d2, false);
  const e2 = b2.events.find(e => e.type === 'tackle');
  assert(e2 && e2.success && e2.style === 'steal', 'from straight behind it is a steal: ' + JSON.stringify(e2));
  // a shoulder challenge at pace that misses the ball but meets the man is a shoulder duel (he rides it), not a trip
  const c3 = scenario([9, 20]), a3 = put(c3.players[20], 0, 0, 0), d3 = put(c3.players[9], -0.5, 0.75, 0);
  a3.vx = 5; d3.vx = 6; give(c3, a3, 0.6, 0.0); c3.events = [];
  startTackle(c3, d3, false); c3.ball.x = 3; c3.ball.z = -0.3; d3.stateT = 0.13; c3.rand = () => 0.5; tackleContact(c3, d3, false); // the ball out of reach
  assert(c3.events.some(e => e.type === 'duel' && e.kind === 'shoulder'), 'a shoulder duel: ' + JSON.stringify(c3.events));
  assert(!c3.pendingFoul && a3.state !== 'fall', 'not a trip');
}
{ // (pass 28) the critic's forced side duel: a carrier slowing as he is pressed (2.5 m/s) met beside him by a man at pace is a barge
  const m = scenario([9, 20]), a = put(m.players[20], 0, 0, 0), d = put(m.players[9], -0.3, 0.75, 0);
  a.vx = 2.5; d.vx = 5.5; give(m, a, 0.6, 0); m.events = [];
  assert(startTackle(m, d, false)); d.stateT = 0.13; m.rand = () => 0.5; tackleContact(m, d, false);
  const e = m.events.find(e => e.type === 'tackle');
  assert(e && e.success && e.style === 'barge', 'a slowing carrier shouldered off it at pace: ' + JSON.stringify(e));
  // a standing challenge from the side on a still man, made at a walk, is clean where a lunge at pace at the same roll is a trip
  const calm = (v) => { const c = scenario([9, 20]), a2 = put(c.players[20], 0, 0, 0), d2 = put(c.players[9], 0.55, 0.85, -Math.PI / 2 + 0.6);
    d2.vx = v * Math.cos(d2.facing); d2.vz = v * Math.sin(d2.facing); give(c, a2, 0.45, 0.25); c.events = [];
    startTackle(c, d2, false); d2.stateT = 0.13; c.rand = () => 0.36; tackleContact(c, d2, false); return c; };
  const slow = calm(1.0), fast = calm(5.0);
  assert(slow.events.some(e => e.type === 'tackle' && e.success) && !slow.pendingFoul, 'a controlled challenge at a walk is clean: ' + JSON.stringify(slow.events));
  assert(fast.pendingFoul && fast.pendingFoul.by.id === 9, 'the same challenge lunged at 5 m/s catches the man: ' + JSON.stringify(fast.events));
}
{ // (pass 26) two men racing abreast at speed for a loose ball ahead: one shoulders the other off it (barge, ball still loose)
  const m = scenario([9, 20]), p = put(m.players[9], 0, 0, 0), o = put(m.players[20], 0, 0.8, 0);
  p.vx = 6; o.vx = 6; Object.assign(m.ball, { owner: null, x: 2, z: 0.4, y: 0.11, vx: 3, vz: 0, pass: null, shot: null }); m.events = [];
  m.rand = () => 0.1; shoulderContact(m);
  const e = m.events.find(e => e.type === 'tackle');
  assert(e && e.success && e.style === 'barge' && e.race && e.kept === false, 'loose-ball race barge: ' + JSON.stringify(e));
  assert.equal(m.ball.owner, null);
}
console.log('duels, keeper contacts, header timing and contextual skills OK');
