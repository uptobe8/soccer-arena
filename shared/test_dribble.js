// Dribbling measurements: a scripted human dribbles courses with no opposition, then 1v1 vs an AI defender.
import assert from 'node:assert';
import { createMatch, stepMatch } from './index.js';

const N = (o = {}) => ({ seq: 0, moveX: 0, moveZ: 0, sprint: false, pass: 0, through: 0, lob: 0, shoot: 0, tackle: false, slide: false, switchPlayer: false, skill: false, ...o });
const hd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function setup(seed) {
  const m = createMatch({ seed, humanTeams: [0], halfLengthSec: 900 });
  m.phase = 'play'; m.restart = null; m.phaseT = 5; m.manualT[0] = 99;
  m.players.forEach((p, i) => { p.x = p.team === 0 ? -48 + (i % 11) * 0.5 : 48 - (i % 11) * 0.5; p.z = p.team === 0 ? 31 : -31; p.vx = p.vz = 0; p.tackleCd = 99; });
  const c = m.players[9]; c.x = -30; c.z = 0; c.facing = 0; c.vx = c.vz = 0; c.stamina = 1;
  m.ball.owner = 9; m.ball.x = c.x + 0.5; m.ball.z = 0; m.ball.vx = m.ball.vz = 0; m.controlled[0] = 9;
  return { m, c };
}
// run a course: stick(t) returns {moveX,moveZ,sprint}
function course(seed, stick, secs, opts = {}) {
  const { m, c } = setup(seed);
  let own = 0, lostAt = null, dsum = 0, maxDist = 0, behind = 0, touches = [], lastTouch = 0, kinds = {}, n = 0;
  for (let i = 0; i < 60 * secs; i++) {
    const s = stick(i / 60, c, m);
    stepMatch(m, { 0: N(s) }, 1 / 60);
    for (const e of m.events) if (e.type === 'touch' && e.player === 9) { touches.push(i / 60 - lastTouch); lastTouch = i / 60; kinds[e.kind] = (kinds[e.kind] || 0) + 1; }
    m.events = [];
    if (m.ball.owner === 9) { own++; const d = hd(m.ball, c); dsum += d; maxDist = Math.max(maxDist, d); if ((m.ball.x - c.x) * c.vx + (m.ball.z - c.z) * c.vz < -0.1) behind++; n++; } else if (lostAt == null) lostAt = i / 60;
    if (m.phase !== 'play') break;
  }
  return { maxDist, behind: n ? behind / n : 0, retention: own / (60 * secs), meanDist: n ? dsum / n : 0, interval: touches.slice(1).length ? touches.slice(1).reduce((a, b) => a + b, 0) / touches.slice(1).length : 0, lostAt, kinds, dist: hd(c, { x: -30, z: 0 }) };
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const res = {};
for (const [name, mag, sprint] of [['jog (stick 0.7)', 0.7, false], ['run (stick 1.0)', 1, false], ['sprint', 1, true]]) {
  const rs = [1, 2, 3, 4, 5, 6].map((s) => course(s, () => ({ moveX: mag, moveZ: 0, sprint }), 8));
  res[name] = rs;
  console.log(`${name}: retention ${(100 * mean(rs.map((r) => r.retention))).toFixed(0)}%, mean ball distance ${mean(rs.map((r) => r.meanDist)).toFixed(2)} m, touch interval ${mean(rs.map((r) => r.interval)).toFixed(2)} s, travelled ${mean(rs.map((r) => r.dist)).toFixed(0)} m in 8 s`);
}
// 90 degree cuts (slalom) at jog and sprint: retention across cuts
for (const [name, sprint] of [['90deg slalom at jog', false], ['90deg slalom at sprint', true]]) {
  const rs = [1, 2, 3, 4, 5, 6, 7, 8].map((s) => course(s, (t) => { const k = Math.floor(t / 1.5) % 4; const dirs = [[1, 0], [0, 1], [1, 0], [0, -1]]; return { moveX: dirs[k][0] * 0.9, moveZ: dirs[k][1] * 0.9, sprint }; }, 9));
  console.log(`${name}: retention (kept ball through all cuts) ${(100 * rs.filter((r) => r.lostAt == null).length / rs.length).toFixed(0)}%, ownership time ${(100 * mean(rs.map((r) => r.retention))).toFixed(0)}%, touches ${JSON.stringify(rs[0].kinds)}`);
}
// 180 degree turn: time to get moving the other way with the ball
{
  const rs = [1, 2, 3, 4, 5, 6].map((s) => { const { m, c } = setup(s); let tTurn = null, ok = true;
    for (let i = 0; i < 60 * 6; i++) { const t = i / 60; const sp = t < 2 ? { moveX: 1 } : { moveX: -1 }; stepMatch(m, { 0: N(sp) }, 1 / 60); m.events = []; if (t > 2 && tTurn == null && c.vx < -3) tTurn = t - 2; if (m.ball.owner !== 9 && t > 2.05) ok = false; }
    return { tTurn, ok }; });
  console.log(`180deg turn at jog: time to reach 3 m/s the other way ${mean(rs.map((r) => r.tTurn ?? 6)).toFixed(2)} s, retained ${(100 * rs.filter((r) => r.ok).length / rs.length).toFixed(0)}%`);
}
// Original adaptive course and a separate committed-direction course.
for (const committed of [false, true]) {
  let win = 0, lost = 0, tot = 0, outcomes = {}, unresolvedAhead = [];
  for (let seed = 1; seed <= 40; seed++) {
    const m = createMatch({ seed: seed * 31, humanTeams: [0], halfLengthSec: 900 });
    m.phase = 'play'; m.restart = null; m.phaseT = 5; m.manualT[0] = 99;
    m.players.forEach((p, i) => { p.x = p.team === 0 ? -48 + (i % 11) * 0.5 : 48 - (i % 11) * 0.5; p.z = p.team === 0 ? 31 : -31; p.vx = p.vz = 0; });
    const c = m.players[9]; c.x = -10; c.z = 0; c.facing = 0; const d = m.players[12]; d.x = 8; d.z = (seed % 5 - 2) * 0.8; d.facing = Math.PI;
    m.ball.owner = 9; m.ball.x = -9.5; m.ball.z = 0; m.ball.vx = m.ball.vz = 0; m.controlled[0] = 9;
    const gk = m.players[11]; void gk; let res1 = null; let skillCd = 0; let chosenSide = 0;
    for (let i = 0; i < 60 * 7 && res1 == null; i++) {
      const dd = hd(d, c); let inp = { moveX: 1, moveZ: 0, sprint: dd > 6 };
      // human-ish: approach, then a feint + burst past the defender's side
      if (dd < 7 && c.x < d.x + 1) { if (!chosenSide) chosenSide = d.z > c.z ? -1 : 1; const side = committed ? chosenSide : d.z > c.z ? -1 : 1; inp = { moveX: committed ? 0.75 : 0.55, moveZ: side * (committed ? 0.66 : 0.85), sprint: true, skill: skillCd <= 0 && dd < 3.4 }; if (inp.skill) skillCd = 1.2; }
      skillCd -= 1 / 60;
      stepMatch(m, { 0: N(inp) }, 1 / 60); m.events = [];
      if (m.ball.owner != null && m.players[m.ball.owner].team === 1) res1 = 'lost';
      else if (c.x > d.x + (committed ? 2.5 : 3) && m.ball.owner === 9) res1 = 'won';
      if (m.phase !== 'play') res1 = res1 || (m.phase === 'goal' && m.score[0] > 0 ? 'won' : m.phase === 'freekick' ? 'fouled' : 'stopped');
    }
    tot++; if (res1 === 'won') win++; else lost++; outcomes[res1] = (outcomes[res1] || 0) + 1; if (!res1) unresolvedAhead.push({ ahead: c.x - d.x, owner: m.ball.owner, phase: m.phase });
  }
  console.log(`1v1 ${committed ? "committed side, 2.5m" : "original adaptive, 3m"}: ${(100 * win / tot).toFixed(0)}% wins (n=${tot}), outcomes ${JSON.stringify(outcomes)}, unresolved carrying ${unresolvedAhead.filter(r => r.owner === 9 && r.phase === "play").length}, mean lead ${unresolvedAhead.length ? mean(unresolvedAhead.map(r => r.ahead)).toFixed(1) : "n/a"}`);
}
console.log('dribble harness done');


// Actual human input courses: walk and cut, sprint then stop and reverse, rapid slalom.
for (const [name, stick] of [
  ['walk cut', t => t < 2 ? {moveX: 0.45} : {moveZ: 0.45}],
  ['sprint stop turn', t => t < 2 ? {moveX: 1, sprint: true} : t < 2.6 ? {} : {moveX: -1}],
  ['rapid slalom', t => ({moveX: 0.7, moveZ: Math.floor(t / 0.5) % 2 ? -0.7 : 0.7})],
]) {
  const rs = [1, 2, 3, 4, 5, 6].map(seed => course(seed, stick, 5));
  const retention = mean(rs.map(r => r.retention));
  const worstGap = Math.max(...rs.map(r => r.maxDist));
  assert(retention > .98 && worstGap < 1.35, `${name} lost control or exceeded a boot's reach`);
  console.log(`${name}: mean gap ${mean(rs.map(r => r.meanDist)).toFixed(2)} m, worst gap ${worstGap.toFixed(2)} m, behind ${(100 * mean(rs.map(r => r.behind))).toFixed(0)}%, retention ${(100 * retention).toFixed(0)}%`);
}
// An open-space knock-on is loose and contestable, while the human stays selected.
{
  const { m, c } = setup(129);
  m.manualT[0] = 0; c.vx = 7; c.facing = 0;
  stepMatch(m, { 0: N({ moveX: 1, sprint: true, skill: true }) }, 1 / 60);
  assert(m.events.some(e => e.type === 'touch' && e.kind === 'knock'));
  assert.equal(m.ball.owner, null);
  assert.equal(m.controlled[0], c.id);
  assert(c.touchLock > 0 && m.manualT[0] > 0);
}
// Ordinary possession cannot claim a distant ball.
{
  const { m, c } = setup(130); m.ball.x = c.x + 2.2;
  stepMatch(m, { 0: N() }, 1 / 60);
  assert.equal(m.ball.owner, null);
}
