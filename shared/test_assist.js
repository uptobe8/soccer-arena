// Assisted-control checks (default assist level): auto-receive against a wrong stick, loose-ball collect,
// contain/auto-tackle, auto-aimed shots, HUD receiver/ballLand fields, auto-walk to a throw-in.
import assert from 'node:assert';
import { createMatch, stepMatch, getSnapshot } from './index.js';

const N = (o = {}) => ({ seq: 0, moveX: 0, moveZ: 0, sprint: false, pass: 0, through: 0, lob: 0, shoot: 0, tackle: false, slide: false, switchPlayer: false, skill: false, ...o });
const hd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function setup(seed, opts = {}) {
  const m = createMatch({ seed, humanTeams: [0], ...opts });
  for (let i = 0; i < 200 && m.phase !== 'play'; i++) stepMatch(m, { 0: N({ pass: i === 100 ? 0.4 : 0 }) }, 1 / 60);
  m.phase = 'play'; m.restart = null;
  // park everyone far away so the scene is controlled
  for (const p of m.players) { p.x = (p.team === 0 ? -40 : 40) + (p.slot % 4); p.z = -30 + p.slot * 2; p.vx = p.vz = 0; p.state = 'free'; p.tackleCd = 0; p.touchLock = 0; p.kickCd = 0; }
  const b = m.ball; b.owner = null; b.pass = null; b.shot = null; b.hold = false; b.vx = b.vy = b.vz = 0; b.y = 0.11; b.sx = b.sz = b.spin = 0;
  return m;
}
const give = (m, p) => { const b = m.ball; b.x = p.x + Math.cos(p.facing) * 0.5; b.z = p.z + Math.sin(p.facing) * 0.5; b.owner = p.id; b.lastTouch = p.id; b.lastTouchTeam = p.team; m.controlled[p.team] = p.team === 0 ? p.id : m.controlled[0]; };

{ // 1. receiver traps the pass although the user holds the stick the wrong way; HUD fields present in flight
  let ok = 0, n = 12, sawRecv = 0, sawLand = 0;
  for (let s = 1; s <= n; s++) {
    const m = setup(s * 31), a = m.players[6], r = m.players[9];
    a.x = 0; a.z = 0; a.facing = 0; r.x = 16; r.z = 6; give(m, a);
    let got = false;
    for (let i = 0; i < 240; i++) {
      stepMatch(m, { 0: i === 2 ? N({ moveX: 0.93, moveZ: 0.35, pass: 0.5 }) : i < 2 ? N() : N({ moveX: -1, moveZ: -0.4 }) }, 1 / 60);
      const snap = getSnapshot(m);
      if (snap.hud.receiver[0] === r.id) sawRecv++;
      if (snap.hud.ballLand) sawLand++;
      if (m.ball.owner === r.id) { got = true; break; }
    }
    if (got) { ok++; assert(m.controlled[0] === r.id, 'control follows the pass'); }
  }
  assert(ok >= n - 1, `auto-receive against wrong stick: ${ok}/${n}`);
  assert(sawRecv > n * 5 && sawLand > n * 5, `hud.receiver / hud.ballLand populated (${sawRecv}, ${sawLand})`);
  console.log(`auto-receive ${ok}/${n}; hud.receiver frames ${sawRecv}, hud.ballLand frames ${sawLand}`);
}
{ // 2. loose ball 2 m to the side is collected when running roughly toward it
  const m = setup(7), p = m.players[6]; p.x = 0; p.z = 0; m.controlled[0] = p.id; m.ball.x = 4; m.ball.z = 1.5;
  let got = false;
  for (let i = 0; i < 120 && !got; i++) { stepMatch(m, { 0: N({ moveX: 1 }) }, 1 / 60); got = m.ball.owner === p.id; }
  assert(got, 'loose-ball auto-collect');
}
{ // 3. contain assist: running at a dribbler wins the ball (or draws a duel) without pressing tackle; manual does not auto-tackle
  const run = (assist) => { let won = 0, tried = 0; for (let s = 1; s <= 16; s++) {
    const m = setup(s * 17, { assist, difficulty: 'normal' }), d = m.players[3], a = m.players[11 + 9];
    d.x = -6; d.z = 0; d.facing = 0; a.x = 4; a.z = 0.6; a.facing = Math.PI; give(m, a); m.controlled[0] = d.id; a.holdT = 2;
    for (let i = 0; i < 150; i++) {
      const o = m.ball.owner != null ? m.players[m.ball.owner] : m.ball; const dx = o.x - d.x, dz = o.z - d.z, l = Math.hypot(dx, dz) || 1;
      stepMatch(m, { 0: N({ moveX: dx / l, moveZ: dz / l, sprint: l > 4 }) }, 1 / 60);
      if (d.state === 'tackle') tried = tried + (d.stateT < 0.02 ? 1 : 0);
      const hit = m.events.some((e) => e.type === 'tackle' && e.player === d.id && e.success); m.events = [];
      if (hit || m.ball.owner === d.id) { won++; break; }
      if (m.phase !== 'play') break;
    } }
    return { won, tried }; };
  const A = run('assisted'), M = run('manual');
  console.log(`contain assist: assisted won ${A.won}/16 (auto tackles ${A.tried}), manual won ${M.won}/16 (auto tackles ${M.tried})`);
  assert(A.tried >= 10 && M.tried === 0, 'auto-timed tackle only on assisted');
  assert(A.won >= 8, `assisted run-at tackle wins/dislodges the ball often enough (${A.won}/16)`);
}
{ // 4. assisted shots: on target toward the stick-side corner / away from the keeper; no ballooning at 90% power
  let on = 0, side = 0, n = 60;
  for (let s = 1; s <= n; s++) {
    const m = setup(s * 13), p = m.players[9]; p.x = 34; p.z = (s % 5 - 2) * 4; p.facing = 0.3; give(m, p);
    const gk = m.players[11]; gk.x = 51.5; gk.z = 0;
    const want = s % 3 === 0 ? 0 : s % 3 === 1 ? 1 : -1;
    for (let i = 0; i < 40 && !m.ball.shot; i++) stepMatch(m, { 0: i === 1 ? N({ moveX: 1, moveZ: want, shoot: 0.9 }) : N() }, 1 / 60);
    assert(m.ball.shot, 'shot taken');
    if (m.ball.shot.on) on++;
    if (want !== 0 && Math.sign(m.ball.vz * 1 + (0 - p.z) * 0) !== 0) { const t = (52.5 - m.ball.x) / m.ball.vx, zAt = m.ball.z + m.ball.vz * t; if (Math.sign(zAt) === want) side++; }
  }
  console.log(`assisted shots from ~18 m: ${on}/${n} on target, stick-side corner ${side}/${Math.floor(n * 2 / 3)}`);
  assert(on >= n * 0.8, `assisted shots on target ${on}/${n}`);
  assert(side >= n * 2 / 3 * 0.85, 'shot goes to the stick side');
}
{ // 5. throw-in: the taker walks to the ball without stick input and a pass press takes it promptly
  const m = createMatch({ seed: 5, humanTeams: [0] });
  for (let i = 0; i < 300 && m.phase !== 'play'; i++) stepMatch(m, { 0: N({ pass: i % 30 === 29 ? 0.4 : 0 }) }, 1 / 60);
  m.ball.owner = null; m.ball.pass = null; m.ball.x = 10; m.ball.z = 34.6; m.ball.vx = 0; m.ball.vz = 1; m.ball.lastTouchTeam = 1; m.ball.lastTouch = 15;
  let t0 = null, taken = null;
  for (let i = 0; i < 600 && taken == null; i++) {
    stepMatch(m, { 0: N({ pass: m.phase === 'throwin' && i % 20 === 0 ? 0.4 : 0 }) }, 1 / 60);
    if (m.phase === 'throwin' && t0 == null) t0 = m.time;
    if (t0 != null && m.phase === 'play') taken = m.time - t0;
  }
  assert(t0 != null && taken != null && taken < 6, `throw-in taken without walking the taker manually (${taken})`);
  console.log(`human throw-in taken after ${taken.toFixed(1)} s with no stick input`);
}
console.log('assist OK');
