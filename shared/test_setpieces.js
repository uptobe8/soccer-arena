// Actual restart inputs, including the half-time reversal and simultaneous inputs from both teams.
import assert from 'node:assert/strict';
import { createMatch, getSnapshot, stepMatch } from './match.js';
import { beginRestart, checkBallRules } from './rules.js';
import { startKick, startTackle } from './actions.js';
import { BALL_R, stepBallPhysics } from './ball.js';
import { deliveryKind, deliveryTarget, teamRestartSnapshot, wallPosition } from './setpieces.js';
import { computeTeamCtx, gkDistribution } from './ai.js';
import { THROWIN_SNAP } from './rules.js';

const DT = 1 / 60;
function award(type, team, direction, penalty = false) {
  const m = createMatch({ seed: 923, humanTeams: [0, 1], halfLengthSec: 900 });
  m.dir[team] = direction; m.dir[1 - team] = -direction;
  m.half = direction === (team === 0 ? 1 : -1) ? 1 : 2;
  const corner = type === 'corner';
  beginRestart(m, type, team, (corner ? 52.3 : penalty ? 41.5 : 28) * direction, corner ? -33.8 : 0, { penalty });
  return m;
}

function tick(m, team, own = {}, opponent = {}) {
  stepMatch(m, { [team]: own, [1 - team]: opponent }, DT);
}

function release(m, team, kind, power, defence = {}) {
  tick(m, team, { [kind]: power }, defence);
  for (let i = 0; i < 95 && m.phase !== 'play'; i++) tick(m, team); // set-piece kicks have a run-up of about a second
  assert.equal(m.phase, 'play');
  return { ...m.ball };
}

for (const team of [0, 1]) for (const dir of [-1, 1]) {
  const m = award('freekick', team, dir, true), r = m.restart;
  const taker = m.players[r.taker], keeper = m.players[(1 - team) * 11];
  const start = [taker.x, taker.z];
  assert(!startKick(m, keeper, 'shoot', 1));
  assert(!startTackle(m, keeper, true));
  for (let i = 0; i < 43; i++) tick(m, team, { moveZ: dir, moveX: 0.4 * dir }, { moveZ: -dir });
  assert.deepEqual([taker.x, taker.z], start);
  assert.equal(m.controlled[1 - team], keeper.id);
  assert(r.aim.side > 0.65 && r.aim.depth > 0.26);
  assert(keeper.z * dir < -0.15);
  const target = deliveryTarget(r, 'shoot');
  assert(target.z * dir > 2.5 && target.y > 1.4);
  const s = getSnapshot(m);
  assert.equal(teamRestartSnapshot(s, 1 - team).setPiece.aim.side, 0);
  assert.equal(teamRestartSnapshot(s, team).setPiece.aim.side, s.setPiece.aim.side);
  const b = release(m, team, 'shoot', 0.62, { tackle: true, moveZ: -dir });
  assert.equal(keeper.state, 'dive'); assert.equal(keeper.diveDir, -dir);
  for (let i = 0; i < 300 && b.x * dir < 52.5; i++) stepBallPhysics(b, DT / 2);
  assert(Math.abs(b.z - target.z) < 0.65 && Math.abs(b.y - target.y) < 0.45, 'shot missed the cursor');
}

{
  const m = award('freekick', 0, 1);
  const r = m.restart, ids = [...r.wall];
  assert.equal(ids.length, 4); assert.equal(new Set(ids).size, ids.length);
  for (let i = 0; i < 150; i++) tick(m, 0, {}, { moveZ: 1 });
  assert.deepEqual(r.wall, ids); assert(r.wallShift > 1.8);
  r.wall.forEach((id, index) => {
    const target = wallPosition(r, index);
    assert(Math.hypot(target.x - r.x, target.z - r.z) >= 9.15);
    assert(Math.hypot(m.players[id].x - target.x, m.players[id].z - target.z) < 1.1);
  });
  for (let i = 1; i < ids.length; i++) { const a = wallPosition(r, i - 1), c = wallPosition(r, i), gap = Math.hypot(a.x - c.x, a.z - c.z); assert(gap >= 0.5 && gap <= 0.6, `wall slots ${gap.toFixed(2)} m apart (shoulder to shoulder is 0.5-0.6 m)`); const pa = m.players[ids[i - 1]], pc = m.players[ids[i]], pg = Math.hypot(pa.x - pc.x, pa.z - pc.z); assert(pg > 0.5 && pg < 0.62, `wall players ${pg.toFixed(2)} m apart`); }
  assert.equal(release(m, 0, 'shoot', 0.7).kickKind, 'shoot');
}

function cross(power) {
  const m = award('corner', 0, -1), r = m.restart;
  assert.equal(Object.keys(r.cornerSpots).length, 8);
  for (let i = 0; i < 22; i++) tick(m, 0, { moveX: -0.45, moveZ: 0.4 });
  const target = deliveryTarget(r, 'lob');
  const b = release(m, 0, 'lob', power);
  assert.equal(b.kickKind, 'lob');
  assert(b.pass.cross && Math.hypot(b.pass.aim.x - target.x, b.pass.aim.z - target.z) < 0.7);
  const speed = Math.hypot(b.vx, b.vy, b.vz);
  let y = b.y;
  for (let i = 0; i < 500; i++) {
    stepBallPhysics(b, DT / 2);
    if (y > BALL_R && b.vy > 0 && b.y < BALL_R + 0.06) break;
    y = b.y;
  }
  return { distance: Math.hypot(b.x - r.x, b.z - r.z), error: Math.hypot(b.x - target.x, b.z - target.z), speed };
}
const light = cross(0.06), firm = cross(0.8);
assert(firm.distance > light.distance + 8 && firm.speed > light.speed + 4);
assert(firm.error < 1.3);

{
  const m = award('corner', 1, 1), r = m.restart;
  const target = deliveryTarget(r, 'pass');
  assert(Math.abs(target.z - r.z) < 11);
  const b = release(m, 1, 'pass', 0.35);
  assert.equal(b.kickKind, 'pass'); assert.equal(b.vy, 0);
  // pass 14: an assisted ground pass from a restart goes to the cursor's spot or to the feet of an open team-mate near it
  const off = Math.hypot(b.pass.aim.x - target.x, b.pass.aim.z - target.z), q = b.pass.to != null ? m.players[b.pass.to] : null;
  assert(off < 0.6 || (q && off < 24.5 && Math.hypot(b.pass.aim.x - q.x, b.pass.aim.z - q.z) < 3), `short corner aim ${off.toFixed(1)} m from the cursor and not at a team-mate`);
}

{
  const m = award('freekick', 0, 1), r = m.restart;
  r.aim.depth = -0.94;
  release(m, 0, 'shoot', 0.4);
  for (let i = 0; i < 60; i++) tick(m, 0);
  assert(m.events.some(e => e.type === 'deflect' && r.wall.includes(e.player)), 'wall should block a low shot');
}

{
  const m = award('freekick', 1, -1, true), r = m.restart;
  tick(m, 1, {}, { moveZ: 1, tackle: true });
  const z = r.keeperZ;
  tick(m, 1, {}, { moveZ: -1, tackle: true });
  assert.equal(r.dive, 1); assert.equal(r.keeperZ, z);
}

{
  const m = createMatch({ humanTeams: [0, 1], tactics: [{ formation: '3-5-2' }, { formation: '4-4-2' }] });
  const replacement = m.players[5]; replacement.attributes = { ...replacement.attributes, shooting: 99 };
  m.players[9].off = true;
  beginRestart(m, 'freekick', 0, 41.5, 0, { penalty: true });
  assert.equal(m.restart.taker, replacement.id);
  beginRestart(m, 'corner', 1, -52.3, 33.8);
  assert.equal(Object.keys(m.restart.cornerSpots).length, 7);
  assert(!m.restart.cornerSpots[9]);
}

{
  const m = award('freekick', 0, 1); m.restart.indirect = true;
  assert.equal(deliveryKind(m.restart, 'shoot'), 'lob');
  release(m, 0, 'pass', 0.6);
  m.ball.x = 52.7; m.ball.z = 0; m.ball.y = 0.5;
  checkBallRules(m); assert.equal(m.phase, 'goalkick'); assert.deepEqual(m.score, [0, 0]);
}
{ // pass 19: the 9.15 m rule - opponents standing at the ball when a free kick / corner is awarded are put back on the arc and kept
  // there until the kick (a CPU player used to stand 1-2 m from a free kick by the user's box and win it straight from the restart)
  for (const [x, z, type] of [[-48, 20.7, 'freekick'], [10, 0, 'freekick'], [52.3, 33.8, 'corner']]) {
    const m = createMatch({ seed: 77, humanTeams: [0], halfLengthSec: 900 });
    const opp = m.players.filter((p) => p.team === 1 && p.role !== 'GK');
    opp.forEach((p, i) => { p.x = x + Math.cos(i) * (0.8 + i * 0.4); p.z = Math.max(-33, Math.min(33, z + Math.sin(i) * (0.8 + i * 0.4))); });
    beginRestart(m, type, 0, x, z);
    const R = m.restart, dist = (p) => Math.hypot(p.x - R.x, p.z - R.z), held = (p) => R.wall?.includes(p.id) || R.cornerSpots?.[p.id];
    let worst = 99;
    for (let i = 0; i < 90 && !R.kicked; i++) { for (const p of opp) if (!held(p)) worst = Math.min(worst, dist(p)); stepMatch(m, { 0: {}, 1: null }, DT); }
    for (const p of opp) assert(Math.abs(p.x) <= 52.5 && Math.abs(p.z) <= 34, 'the defenders moved back stay on the pitch');
    assert(worst >= 9.1, `${type} at (${x}, ${z}): opponents kept 9.15 m from the ball until the kick (closest ${worst.toFixed(2)} m)`);
  }
}

{ // pass 19: a central free kick ~35 m out gets a (two-man) wall; at a goal kick the opponents are kept out of the penalty area
  const m = createMatch({ seed: 78, humanTeams: [0], halfLengthSec: 900 }), d = m.dir[0];
  beginRestart(m, 'freekick', 0, d * 18, -4);
  assert(m.restart.wall.length >= 2, 'a central free kick 35 m out has a wall');
  const g = createMatch({ seed: 79, humanTeams: [0], halfLengthSec: 900 }), dg = g.dir[0];
  const opp = g.players.filter((p) => p.team === 1 && p.role !== 'GK');
  opp.forEach((p, i) => { p.x = -dg * (52.5 - 6 - i); p.z = (i - 5) * 3; });
  beginRestart(g, 'goalkick', 0, -dg * 47, 0);
  let inside = 0;
  for (let i = 0; i < 240 && !g.restart?.kicked; i++) { stepMatch(g, { 0: {}, 1: null }, DT); if (i > 60) for (const p of opp) if (dg * p.x + 52.5 < 16.5 && Math.abs(p.z) < 20.16) inside++; }
  assert.equal(inside, 0, 'opponents are out of the penalty area at a goal kick within a second and stay out until it is taken');
}

{ // pass 21: goal kicks - opponents (the CPU at the user's kick, the user's side at the CPU's) are outside the penalty area from the
  // whistle, whichever side takes it and however quickly the user presses (a press 0.4 s after the whistle used to strike it with CPU
  // men 1.9-5.4 m from the ball), and it is not struck before 1.6 s after the whistle
  const inBox = (m, team, p) => m.dir[team] * p.x + 52.5 < 16.5 && Math.abs(p.z) < 20.16;
  for (const [team, quick] of [[0, 0], [0, 1], [0, 8], [1, 0]]) for (const seed of [81, 82, 83]) {
    const m = createMatch({ seed, humanTeams: [0], halfLengthSec: 900 }), d = m.dir[team];
    const opp = m.players.filter((p) => p.team !== team && !p.off);
    opp.forEach((p, i) => { if (p.role === 'GK') return; p.x = -d * (52.5 - 1 - i * 1.4); p.z = (i - 5) * 2.2; p.vx = -d * 6; p.vz = 0; }); // charging in at the goal-kick spot
    beginRestart(m, 'goalkick', team, -d * 47, 0);
    const R = m.restart, keeper = m.players[R.taker];
    if (team === 0) { keeper.x = R.x - d * 0.9; keeper.z = 0; } // the user's keeper is already at the ball
    let worst = 99, inside = 0; const t0 = m.time;
    for (let i = 0; i < 400 && !R.kicked; i++) {
      for (const p of opp) { worst = Math.min(worst, Math.hypot(p.x - R.x, p.z - R.z)); if (inBox(m, team, p)) inside++; }
      const press = team === 0 && i === quick ? { pass: 0.6 } : {};
      stepMatch(m, { 0: press, 1: null }, DT);
    }
    assert(R.kicked, `goal kick (team ${team}, press at tick ${quick}) was taken`);
    assert.equal(inside, 0, `goal kick team ${team} press ${quick} seed ${seed}: opponents stayed out of the penalty area until it was struck`);
    assert(worst > 11, `goal kick team ${team}: nearest opponent ${worst.toFixed(1)} m from the ball before the kick`);
    assert(m.time - t0 >= 1.6 - 1e-6 && m.time - t0 < 4, `goal kick struck ${(m.time - t0).toFixed(2)} s after the whistle (1.6 s at the earliest, without a long wait)`);
  }
}

{ // pass 22: keeper distribution (both sides) - only to a man with nobody within ~5 m of him or of the ball's path, never into an
  // opponent standing near the keeper; he keeps it while nobody is free and then kicks long. (The CPU keeper used to throw at 13.5 m/s
  // to the "most open" man by a noisy score - once straight to the user's striker 3 m away, who headed it in.)
  for (const team of [0, 1]) for (const seed of [5, 6, 7]) {
    const m = createMatch({ seed, humanTeams: [], halfLengthSec: 900 }); m.phase = 'play'; m.restart = null;
    const d = m.dir[team], X = (u) => d * (u - 52.5), gk = m.players[team * 11];
    const mates = m.players.filter((p) => p.team === team && p.role !== 'GK'), opps = m.players.filter((p) => p.team !== team && p.role !== 'GK');
    gk.x = X(12); gk.z = 0; gk.state = 'hold'; gk.holdT = 0; gk.heldFor = 1.2; m.ball.owner = gk.id; m.ball.hold = true;
    const park = (p, u, z) => { p.x = X(u); p.z = z; p.vx = p.vz = 0; p.state = 'free'; };
    mates.forEach((p, i) => park(p, 40 + i * 4, -30 + i * 6)); opps.forEach((p, i) => park(p, 41.5 + i * 4, -30 + i * 6)); // everybody marked
    const cb = mates.find((p) => p.role === 'DF'), fb = mates.filter((p) => p.role === 'DF')[1], fw = mates.find((p) => p.role === 'FW');
    park(cb, 22, 4); park(opps[0], 17, 2); // a centre-back 10 m away, an opponent standing in the lane 5 m from the keeper
    park(fb, 26, -24); park(fw, 70, 10);   // a free full-back wide, a forward upfield
    park(opps[1], 75, 13); park(opps[2], 68, 6);
    computeTeamCtx(m);
    for (let i = 0; i < 20; i++) { const k = gkDistribution(m, gk, m.tc[team], true, false); assert(k, 'a free full-back: he releases it'); assert.equal(k.targetId, fb.id, `team ${team} seed ${seed}: to the free full-back, not into the opponent in the lane`); }
    park(opps[3], 24, -21); // now the full-back is marked too: nobody free -> he keeps it ...
    computeTeamCtx(m);
    for (let i = 0; i < 20; i++) assert.equal(gkDistribution(m, gk, m.tc[team], true, false), null, `team ${team} seed ${seed}: nobody free, he keeps the ball`);
    const kf = gkDistribution(m, gk, m.tc[team], true, true); // ... until he has to let it go: long, to the forward
    assert(kf && kf.kind === 'lob' && kf.targetId != null && m.players[kf.targetId].role !== 'DF' && m.dir[team] * (m.players[kf.targetId].x - gk.x) > 28, `team ${team} seed ${seed}: forced - kicked long upfield (${JSON.stringify(kf)})`);
    // in the match loop: held with nobody free, then out within the ~6 s a keeper has
    let t = 0; for (; t < 600 && gk.state === 'hold'; t++) stepMatch(m, {}, DT);
    assert(gk.state !== 'hold' && gk.heldFor < 6.8, `team ${team} seed ${seed}: released after ${gk.heldFor.toFixed(1)} s with the ball`);
  }
}

{ // pass 23: an opponent standing by the keeper (2.5 m away, 2.4 m off the line of the roll) no longer closes every lane -
  // a free centre-back 12 m away gets the ball rolled to him; with that opponent ON the line he does not
  for (const team of [0, 1]) for (const seed of [5, 6, 7]) {
    const m = createMatch({ seed, humanTeams: [], halfLengthSec: 900 }); m.phase = 'play'; m.restart = null;
    const d = m.dir[team], X = (u) => d * (u - 52.5), gk = m.players[team * 11];
    const mates = m.players.filter((p) => p.team === team && p.role !== 'GK'), opps = m.players.filter((p) => p.team !== team && p.role !== 'GK');
    gk.x = X(12); gk.z = 0; gk.state = 'hold'; gk.holdT = 0; gk.heldFor = 1.2; m.ball.owner = gk.id; m.ball.hold = true;
    const park = (p, u, z) => { p.x = X(u); p.z = z; p.vx = p.vz = 0; p.state = 'free'; };
    mates.forEach((p, i) => park(p, 40 + i * 4, -30 + i * 6)); opps.forEach((p, i) => park(p, 41.5 + i * 4, -30 + i * 6)); // everybody else marked
    const cb = mates.find((p) => p.role === 'DF');
    park(cb, 22, 7); park(opps[0], 14, -1.5); // the centre-back free 12 m away; an opponent 2.5 m from the keeper, 2.4 m off the line
    computeTeamCtx(m);
    for (let i = 0; i < 20; i++) { const k = gkDistribution(m, gk, m.tc[team], true, false); assert(k && k.targetId === cb.id && k.kind === 'throw', `team ${team} seed ${seed}: rolled to the free centre-back past the man beside him (${JSON.stringify(k)})`); }
    park(opps[0], 17, 3.5); // now on the line of the roll, 5 m out
    computeTeamCtx(m);
    for (let i = 0; i < 20; i++) { const k = gkDistribution(m, gk, m.tc[team], true, false); assert(!k || k.targetId !== cb.id, `team ${team} seed ${seed}: not rolled through the man in the lane`); }
  }
}

{ // pass 24: the CPU keeper handed the ball with his side caught upfield and nobody pressing him (the critic's forced holds) does not
  // hit it long at once: his centre-backs split toward the corners of the box and it goes short (roll / throw); a keeper's throw is
  // flat (never looping over 3.5 m), pitched short of the man and reaches his feet (it used to arrive at head height: headed on)
  let shortN = 0, longN = 0, maxY = 0, headed = 0;
  for (const team of [0, 1]) for (const seed of [5, 6, 7, 8]) {
    const m = createMatch({ seed, humanTeams: [1 - team], halfLengthSec: 900 }); m.phase = 'play'; m.restart = null;
    const d = m.dir[team], X = (u) => d * (u - 52.5), gk = m.players[team * 11];
    const mates = m.players.filter((p) => p.team === team && p.role !== 'GK'), opps = m.players.filter((p) => p.team !== team && p.role !== 'GK');
    const park = (p, u, z) => { p.x = X(u); p.z = z; p.vx = p.vz = 0; p.state = 'free'; };
    mates.forEach((p, i) => park(p, 36 + (i % 5) * 5, -24 + i * 5)); opps.forEach((p, i) => park(p, 44 + (i % 4) * 5, -25 + i * 5)); // his side upfield, theirs back in their half
    gk.x = X(4); gk.z = 0; gk.state = 'hold'; gk.holdT = 0; gk.heldFor = 1.2; m.ball.owner = gk.id; m.ball.hold = true; m.ball.x = gk.x; m.ball.z = 0; m.ball.y = 1.1;
    let kind = null, cbSplit = false;
    for (let t = 0; t < 600 && !kind; t++) { stepMatch(m, { [1 - team]: null }, DT); if (gk.state === 'kick' && gk.kick) kind = gk.kick.aim?.roll ? 'roll' : gk.kick.kind; }
    { // the shape on its own: the same start with the keeper kept on the ball for 6.5 s
      const m2 = createMatch({ seed, humanTeams: [1 - team], halfLengthSec: 900 }); m2.phase = 'play'; m2.restart = null; const g2 = m2.players[team * 11];
      m2.players.filter((p) => p.team === team && p.role !== 'GK').forEach((p, i) => { p.x = X(36 + (i % 5) * 5); p.z = -24 + i * 5; p.vx = p.vz = 0; });
      m2.players.filter((p) => p.team !== team && p.role !== 'GK').forEach((p, i) => { p.x = X(44 + (i % 4) * 5); p.z = -25 + i * 5; p.vx = p.vz = 0; });
      g2.x = X(4); g2.z = 0; g2.state = 'hold'; g2.holdT = 0; m2.ball.owner = g2.id; m2.ball.hold = true; m2.ball.x = g2.x; m2.ball.z = 0; m2.ball.y = 1.1;
      for (let t = 0; t < 390; t++) { g2.heldFor = 0.5; stepMatch(m2, { [1 - team]: null }, DT); }
      cbSplit = m2.players.filter((p) => p.team === team && p.role === 'DF' && Math.abs(p.z) > 10 && d * p.x + 52.5 < 23).length >= 2; }
    let hd1 = false; m.events.length = 0;
    for (let t = 0; t < 150; t++) { stepMatch(m, { [1 - team]: null }, DT); if (m.ball.owner == null && m.ball.lastTouch === gk.id) maxY = Math.max(maxY, m.ball.y);
      if (m.events.some((e) => e.type === 'kick' && e.kind === 'header' && m.players[e.player].team === team)) hd1 = true; m.events.length = 0; }
    if (hd1) headed++;
    if (kind === 'lob') longN++; else if (kind) shortN++;
    assert(cbSplit, `team ${team} seed ${seed}: two defenders dropped wide toward the corners of the box while the keeper held it`);
  }
  assert(shortN >= 7 && longN <= 1, `unpressed keeper plays short: short ${shortN}, long ${longN}`);
  assert(maxY < 3.5, `keeper throws are flat (peak ${maxY.toFixed(1)} m)`);
  assert(headed <= 1, `the keeper's roll / throw reaches the man's feet - headed on ${headed} times of 8`);
}

{ // pass 22: a throw-in taker is at the ball at once - a far one is placed there at the whistle (`snap` on the whistle event), a near
  // one sprints; the ball does not lie alone at the line for seconds (it took 2-4 s)
  let snaps = 0;
  for (const seed of [11, 12, 13, 14]) for (const team of [0, 1]) for (const dist of [3, 6, 15, 30]) {
    const m = createMatch({ seed, humanTeams: [0], halfLengthSec: 900 }); m.phase = 'play'; m.restart = null;
    const z = 33.9 * (seed % 2 ? 1 : -1), x = 10;
    const mine = m.players.filter((p) => p.team === team && p.role !== 'GK');
    mine.forEach((p, i) => { p.x = x + 25 + i * 3; p.z = 0; p.vx = p.vz = 0; });
    mine[0].x = x; mine[0].z = z - Math.sign(z) * dist; // the nearest man, `dist` metres in from the line
    m.events = [];
    beginRestart(m, 'throwin', team, x, z);
    const w = m.events.find((e) => e.type === 'whistle'), tk = m.players[m.restart.taker];
    assert.equal(tk.id, mine[0].id);
    if (dist > THROWIN_SNAP) { snaps++; assert(w.snap === true, 'a far taker is snapped (whistle event carries snap)'); }
    else assert(!w.snap, 'a near taker runs to the ball');
    let at = null;
    for (let i = 0; i < 240 && !m.restart?.kicked && m.phase === 'throwin'; i++) { if (at == null && Math.hypot(tk.x - m.ball.x, tk.z - m.ball.z) < 1.3) at = i * DT; stepMatch(m, { 0: {}, 1: null }, DT); }
    assert(at != null && at < 1.4, `seed ${seed} team ${team} dist ${dist}: taker at the ball after ${at?.toFixed(2)} s`);
  }
  assert(snaps > 0);
}

{ // (pass 23) an idle human restart is taken by his AI: on assisted after ~4 s (corner / free kick) or 4.5 s (throw-in / goal kick)
  // from the whistle with no input, on semi after 9 s / 6 s as before; a penalty keeps 9 s; the snapshot counts down `autoIn`
  for (const [assist, type, lo, hi] of [['assisted', 'corner', 4.0, 6.5], ['semi', 'corner', 9.0, 11.5], ['assisted', 'throwin', 4.5, 7], ['semi', 'throwin', 6.0, 8.5], ['assisted', 'goalkick', 4.5, 7.5]]) {
    const m = createMatch({ seed: 41, humanTeams: [0], halfLengthSec: 900, assist });
    const x = type === 'goalkick' ? -m.dir[0] * 52.5 : type === 'corner' ? m.dir[0] * 52.3 : 10, z = type === 'goalkick' ? 5 : type === 'corner' ? -33.8 : -34;
    beginRestart(m, type, 0, x, z); getSnapshot(m);
    const s0 = getSnapshot(m); assert(s0.setPiece.autoIn > 0, `${assist} ${type}: autoIn shown`);
    let t = 0; for (; t < 15 && m.phase !== 'play'; t += DT) stepMatch(m, { 0: {}, 1: null }, DT);
    assert(t >= lo && t <= hi, `${assist} ${type}: idle restart taken after ${t.toFixed(2)} s (want ${lo}-${hi})`);
  }
  const m = award('freekick', 0, 1, true); // penalty: the idle limit stays 9 s even on assisted
  let t = 0; for (; t < 15 && m.phase !== 'play'; t += DT) stepMatch(m, { 0: {}, 1: {} }, DT);
  assert(t > 9, `penalty taken after ${t.toFixed(2)} s`);
}

{ // (pass 24) the kick-off after a goal: a CPU taker plays it ~0.8-1.3 s after the set-up (other kick-offs keep 1.3 s); goal pause unchanged
  const m = createMatch({ seed: 52, humanTeams: [], halfLengthSec: 900 });
  for (let i = 0; i < 400; i++) stepMatch(m, { 0: null, 1: null }, DT); // the opening kick-off is long gone
  const b = m.ball; b.owner = null; b.hold = false; b.x = m.dir[0] * 52.2; b.y = 1; b.z = 0; b.vx = m.dir[0] * 10; b.vy = 0; b.vz = 0;
  b.lastTouch = m.players.find((p) => p.team === 0 && p.role !== 'GK').id; b.lastTouchTeam = 0;
  let t = 0; for (; t < 2 && m.phase !== 'goal'; t += DT) stepMatch(m, { 0: null, 1: null }, DT);
  assert.equal(m.phase, 'goal');
  let tg = 0; for (; tg < 12 && m.phase === 'goal'; tg += DT) stepMatch(m, { 0: null, 1: null }, DT);
  assert(Math.abs(tg - m.opts.goalPauseSec) < 0.05, `goal pause ${tg.toFixed(2)} s`);
  assert.equal(m.phase, 'kickoff'); assert(Math.abs(m.restart.minDelay - 0.8) < 1e-9);
  let tk = 0; for (; tk < 5 && m.phase !== 'play'; tk += DT) stepMatch(m, { 0: null, 1: null }, DT);
  assert(tk >= 0.8 && tk <= 1.4, `CPU kick-off after a goal taken ${tk.toFixed(2)} s after the set-up`);
}

console.log('set pieces OK: aim, charge, camera-relative axes, opposing keeper, wall, corners and indirect kicks');
