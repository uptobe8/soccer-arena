// Human-scripted scenarios for the player engine.
import assert from 'node:assert';
import { createMatch, stepMatch, getSnapshot } from './index.js';

function setup(seed = 7) {
  const m = createMatch({ seed, humanTeams: [0], halfLengthSec: 900 });
  m.phase = 'play'; m.restart = null; m.phaseT = 5;
  m.players.forEach((p, i) => { p.x = p.team === 0 ? -48 + (i % 11) * 0.5 : 48 - (i % 11) * 0.5; p.z = p.team === 0 ? 31 : -31; p.vx = p.vz = 0; });
  m.manualT[0] = 99;
  return m;
}
const place = (m, id, x, z, facing = 0) => { const p = m.players[id]; p.x = x; p.z = z; p.vx = p.vz = 0; p.facing = facing; p.state = 'free'; return p; };
const give = (m, p) => { m.ball.owner = p.id; m.ball.x = p.x + Math.cos(p.facing) * 0.5; m.ball.z = p.z + Math.sin(p.facing) * 0.5; m.ball.y = 0.11; m.ball.vx = m.ball.vy = m.ball.vz = 0; m.controlled[0] = p.id; };
const N = (o = {}) => ({ seq: 0, moveX: 0, moveZ: 0, sprint: false, pass: 0, through: 0, lob: 0, shoot: 0, tackle: false, slide: false, switchPlayer: false, skill: false, ...o });
const run = (m, inp, n, keep = false) => { for (let i = 0; i < n; i++) { stepMatch(m, { 0: i === 0 ? inp : keep ? N({ moveX: inp.moveX, moveZ: inp.moveZ, ...hold(inp) }) : N() }, 1 / 60); getSnapshot(m); } };
const hold = (inp) => ({ jockey: inp.jockey, shield: inp.shield, sprint: inp.sprint, aimX: inp.aimX, aimZ: inp.aimZ });

// 1. Pass direction -> intended teammate
{
  const dirs = { east: [1, 0, 1], west: [-1, 0, 2], north: [0, -1, 3], south: [0, 1, 4] };
  for (const [name, [dx, dz, want]] of Object.entries(dirs)) {
    const m = setup();
    const c = place(m, 9, 0, 0, 0);
    place(m, 1, 16, 0); place(m, 2, -16, 0); place(m, 3, 0, -16); place(m, 4, 0, 16);
    give(m, c);
    run(m, N({ moveX: dx, moveZ: dz, pass: 0.5 }), 26);
    assert(m.ball.pass && m.ball.pass.to === want, `pass ${name}: target ${m.ball.pass && m.ball.pass.to} != ${want}`);
    for (let i = 0; i < 200 && m.ball.owner !== want; i++) { stepMatch(m, { 0: N() }, 1 / 60); getSnapshot(m); }
    assert(m.ball.owner === want, `pass ${name}: not received (owner ${m.ball.owner})`);
  }
  // no direction: best open mate ahead; hud exposes it
  const m = setup(); const c = place(m, 9, 0, 0, 0); place(m, 1, 18, 4); place(m, 2, -16, 0); give(m, c);
  stepMatch(m, { 0: N() }, 1 / 60);
  assert(getSnapshot(m).hud.passTarget[0] === 1, 'hud pass target ahead');
  console.log('pass directions OK');
}

// A carrier can move east and pick a teammate to the north with the aiming stick.
{
  const m = setup(), c = place(m, 9, 0, 0);
  place(m, 1, 13, 0); place(m, 2, 0, -12); give(m, c);
  const input = N({ moveX: 1, aimX: 0, aimZ: -1 });
  stepMatch(m, { 0: input }, 1 / 60);
  assert.equal(getSnapshot(m).hud.passTarget[0], 2);
  run(m, { ...input, pass: .3 }, 30);
  assert.equal(m.ball.pass?.to, 2);
  const aligned = setup(), a = place(aligned, 9, 0, 0);
  place(aligned, 1, 12, 0); give(aligned, a);
  stepMatch(aligned, { 0: N({ moveX: 1, pass: .3 }) }, 1 / 60);
  assert(a.kick.delay > .12 && a.kick.delay < .15, 'short inside-foot pass contact');
}

// helper: fire a shot and capture ball at x>=45
function shoot(seed, inp) {
  const m = setup(seed); const c = place(m, 10, 33, 0, 0); give(m, c);
  const gk = m.players[11]; gk.x = 51; gk.z = 0;
  stepMatch(m, { 0: inp }, 1 / 60);
  let first = null, spin = 0, maxY = 0;
  for (let i = 0; i < 150; i++) {
    stepMatch(m, { 0: N() }, 1 / 60); getSnapshot(m);
    const b = m.ball;
    if (!first && b.owner == null && Math.hypot(b.vx, b.vz) > 8) { first = { vx: b.vx, vz: b.vz, x: b.x, z: b.z, sp: Math.hypot(b.vx, b.vy, b.vz) }; spin = b.spin; }
    if (first && b.x < 46) maxY = Math.max(maxY, b.y);
    if (first && b.x >= 46) { return { ...first, z45: b.z, spin, maxY, dev: b.z - (first.z + (first.vz / first.vx) * (b.x - first.x)) }; }
  }
  return first ? { ...first, z45: null, spin, maxY, dev: 0 } : null;
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
{
  const up = [], dn = [];
  for (let s = 1; s <= 8; s++) { up.push(shoot(s, N({ moveX: 0.3, moveZ: 1, shoot: 0.7 })).z45); dn.push(shoot(s, N({ moveX: 0.3, moveZ: -1, shoot: 0.7 })).z45); }
  assert(mean(up) > 1.2 && mean(dn) < -1.2, `aim mapping ${mean(up)} ${mean(dn)}`);
  const lo = mean([1, 2, 3, 4].map((s) => shoot(s, N({ shoot: 0.25 })).sp)), hi = mean([1, 2, 3, 4].map((s) => shoot(s, N({ shoot: 0.95 })).sp));
  assert(hi > lo + 6, `power maps to speed ${lo} ${hi}`);
  console.log(`shot aim/power OK (aim z ${mean(up).toFixed(1)}/${mean(dn).toFixed(1)}, speed ${lo.toFixed(1)}->${hi.toFixed(1)})`);
  const fin = [1, 2, 3, 4, 5, 6].map((s) => shoot(s, N({ shoot: 0.7, finesse: true })));
  const nor = [1, 2, 3, 4, 5, 6].map((s) => shoot(s, N({ shoot: 0.7 })));
  assert(mean(fin.map((r) => Math.abs(r.spin))) > 25 && mean(nor.map((r) => Math.abs(r.spin))) < 15, 'finesse spin');
  assert(mean(fin.map((r) => Math.abs(r.dev))) > mean(nor.map((r) => Math.abs(r.dev))) + 0.3, `finesse curls (${mean(fin.map((r) => Math.abs(r.dev))).toFixed(2)} vs ${mean(nor.map((r) => Math.abs(r.dev))).toFixed(2)})`);
  assert(mean(fin.map((r) => r.sp)) < mean(nor.map((r) => r.sp)), 'finesse slower');
  console.log(`finesse OK (curl dev ${mean(fin.map((r) => Math.abs(r.dev))).toFixed(2)} m vs ${mean(nor.map((r) => Math.abs(r.dev))).toFixed(2)} m)`);
  const drv = [1, 2, 3, 4, 5, 6].map((s) => shoot(s, N({ shoot: 0.8, driven: true })));
  assert(Math.max(...drv.map((r) => r.maxY)) < 0.95, `driven low ${Math.max(...drv.map((r) => r.maxY))}`);
  assert(mean(drv.map((r) => r.sp)) > mean(nor.map((r) => r.sp)), 'driven faster');
  console.log(`driven OK (max height ${Math.max(...drv.map((r) => r.maxY)).toFixed(2)} m)`);
  const chip = [1, 2, 3].map((s) => shoot(s, N({ shoot: 0.6, chipMod: true })));
  assert(chip.every((r) => r.sp < 20), 'chip slower');
  console.log('chip OK');
}

// jockey slows
{
  const top = (jock) => {
    const m = setup(); const d = place(m, 5, 0, 0, 0); const o = place(m, 16, 10, 0, Math.PI); give(m, o); m.ball.owner = o.id; m.controlled[0] = d.id;
    let mx = 0;
    for (let i = 0; i < 90; i++) { stepMatch(m, { 0: N({ moveX: 0, moveZ: 1, sprint: true, jockey: jock }) }, 1 / 60); getSnapshot(m); mx = Math.max(mx, Math.hypot(d.vx, d.vz)); }
    return { mx, face: d.facing };
  };
  const j = top(true), n = top(false);
  assert(j.mx < 3.8 && n.mx > 5, `jockey speed ${j.mx} vs ${n.mx}`);
  assert(Math.abs(j.face) < 0.9 && Math.abs(n.face) > 1.1, `jockey faces carrier (${j.face.toFixed(2)} vs ${n.face.toFixed(2)})`);
  console.log(`jockey OK (${j.mx.toFixed(1)} vs ${n.mx.toFixed(1)} m/s)`);
}

// buffered first-time pass
{
  const m = setup(); const r = place(m, 9, 0, 0, 0); place(m, 1, 16, 0); m.controlled[0] = r.id;
  const b = m.ball; b.x = -9; b.z = 0; b.y = 0.11; b.vx = 9; b.vz = 0; b.vy = 0; b.sz = -9 / 0.11; b.owner = null; b.lastTouchTeam = 0;
  let pressed = false, owned = false, firstTime = false;
  for (let i = 0; i < 120; i++) {
    const inp = N();
    if (!pressed && Math.hypot(b.x - r.x, b.z - r.z) < 3.4) { inp.pass = 0.5; pressed = true; }
    stepMatch(m, { 0: inp }, 1 / 60);
    for (const e of getSnapshot(m).events) if (e.type === 'pass' && e.player === r.id) firstTime = true;
    if (b.owner === r.id) owned = true;
  }
  assert(pressed && firstTime && !owned, `buffered first-time pass (pressed ${pressed}, fired ${firstTime}, controlled ${owned})`);
  console.log('buffered first-time pass OK');
}

const stepN = (m, inp, n, keep = true) => { for (let i = 0; i < n; i++) { stepMatch(m, { 0: i === 0 || keep ? inp : N() }, 1 / 60); getSnapshot(m); } };

// skill: burst feint with direction, drag-back without
{
  const m = setup(); const c = place(m, 9, 0, 0, 0); give(m, c);
  stepMatch(m, { 0: N({ moveX: 0, moveZ: 1, skill: true }) }, 1 / 60); getSnapshot(m);
  assert(m.ball.vz > 5 && c.skillCd > 0.5, `skill burst (vz ${m.ball.vz}, cd ${c.skillCd})`);
  const m2 = setup(); const c2 = place(m2, 9, 0, 0, 0); give(m2, c2);
  stepMatch(m2, { 0: N({ skill: true }) }, 1 / 60); getSnapshot(m2);
  assert(Math.hypot(m2.ball.vx, m2.ball.vz) < 1, `skill stop ball (${m2.ball.vx})`);
  const sk = c.skillCd; stepMatch(m, { 0: N({ moveZ: 1, skill: true }) }, 1 / 60);
  assert(c.skillCd <= sk, 'skill cooldown blocks repeat');
  console.log('skill OK');
}
// shield: back to the opponent, ball kept on the far side, slow strafe
{
  const m = setup(); const c = place(m, 9, 0, 0, 0); const o = place(m, 16, 2, 0, Math.PI); give(m, c); m.ball.owner = c.id;
  o.tackleCd = 99;
  let mx = 0;
  for (let i = 0; i < 70; i++) { stepMatch(m, { 0: N({ moveX: 0, moveZ: 1, shield: true }) }, 1 / 60); getSnapshot(m); mx = Math.max(mx, Math.hypot(c.vx, c.vz)); }
  const away = Math.atan2(c.z - o.z, c.x - o.x);
  assert(c.shield && Math.abs(Math.atan2(Math.sin(c.facing - away), Math.cos(c.facing - away))) < 0.9, 'shield: back to opponent');
  assert(mx < 3.2, `shield slow strafe ${mx}`);
  assert(Math.hypot(m.ball.x - o.x, m.ball.z - o.z) > Math.hypot(c.x - o.x, c.z - o.z) - 0.1, 'shield: body between ball and opponent');
  console.log('shield OK');
}
// teamPress: nearest AI team-mate closes down the carrier
{
  const dist = (press) => {
    const m = setup(); const o = place(m, 16, 0, 0, Math.PI); give(m, o); m.ball.owner = o.id;
    place(m, 4, -4, 5); const d = place(m, 5, -26, 12); const h = place(m, 6, -20, -12); m.controlled[0] = h.id; m.manualT[0] = 99;
    o.vx = 0; for (let i = 0; i < 200; i++) { o.x = 0; o.z = 0; o.thinkT = 9; stepMatch(m, { 0: N({ teamPress: press }) }, 1 / 60); getSnapshot(m); }
    return Math.hypot(d.x - o.x, d.z - o.z);
  };
  const withP = dist(true), without = dist(false);
  assert(withP < without - 4, `teamPress ${withP} vs ${without}`);
  console.log(`teamPress OK (${withP.toFixed(1)} m vs ${without.toFixed(1)} m)`);
}
// callShort: nearest team-mate comes short
{
  const dist = (call) => {
    const m = setup(); const c = place(m, 9, 0, 0, 0); give(m, c);
    const t = place(m, 7, 20, 18);
    for (let i = 0; i < 130; i++) { stepMatch(m, { 0: N({ callShort: call && i === 0 }) }, 1 / 60); getSnapshot(m); }
    return Math.hypot(t.x - c.x, t.z - c.z);
  };
  const a = dist(true), b = dist(false);
  assert(a < b - 3, `callShort ${a} vs ${b}`);
  console.log(`callShort OK (${a.toFixed(1)} m vs ${b.toFixed(1)} m)`);
}
// GK human distribution: shoot = long drop-kick, pass = throw to targeted mate
{
  const mk = () => {
    const m = setup(); const g = m.players[0]; g.x = -50; g.z = 0; g.state = 'hold'; g.holdT = 6; g.facing = 0;
    const b = m.ball; b.owner = 0; b.hold = true; b.x = -49.7; b.y = 1.1; b.z = 0; b.vx = b.vy = b.vz = 0;
    place(m, 2, -35, -14); place(m, 3, -30, 14);
    return { m, g };
  };
  { const { m } = mk(); let kind = null, sp = 0;
    for (let i = 0; i < 40; i++) { stepMatch(m, { 0: i === 0 ? N({ shoot: 0.9 }) : N() }, 1 / 60); for (const e of getSnapshot(m).events) if (e.type === 'kick' || e.type === 'pass') { kind = e.kind; sp = e.speed; } }
    assert(kind === 'lob' && sp > 15, `GK drop-kick ${kind} ${sp}`); }
  { const { m } = mk(); let kind = null, to = null;
    for (let i = 0; i < 40; i++) { stepMatch(m, { 0: i === 0 ? N({ pass: 0.5, moveX: 0.82, moveZ: 0.57 }) : N() }, 1 / 60); for (const e of getSnapshot(m).events) if (e.type === 'kick' || e.type === 'pass') { kind = e.kind; } }
    assert(kind === 'throw' && m.ball.pass && m.ball.pass.to === 3, `GK throw to targeted mate (${kind}, ${m.ball.pass && m.ball.pass.to})`); }
  { const { m, g } = mk(); for (let i = 0; i < 120; i++) { stepMatch(m, { 0: N() }, 1 / 60); getSnapshot(m); } assert(g.state === 'hold', 'human keeper holds until the player decides'); }
  console.log('GK human distribution OK');
}
// rushKeeper: keeper charges out at a carrier
{
  const out = (rush) => {
    const m = setup(); const g = m.players[0]; g.x = -50; g.z = 0; g.vx = g.vz = 0;
    const o = place(m, 16, -30, 0, Math.PI); give(m, o); m.ball.owner = o.id; m.controlled[0] = 5; place(m, 5, -20, 20); m.manualT[0] = 99;
    o.tackleCd = 99;
    for (let i = 0; i < 100; i++) { o.thinkT = 9; o.plan = { dx: 0, dz: 0, sprint: false }; o.x = -30; o.z = 0; stepMatch(m, { 0: N({ rushKeeper: rush }) }, 1 / 60); getSnapshot(m); }
    return g.x;
  };
  const a = out(true), b = out(false);
  assert(a > b + 5, `rushKeeper ${a} vs ${b}`);
  console.log(`rushKeeper OK (keeper at x=${a.toFixed(1)} vs ${b.toFixed(1)})`);
}
// responsiveness: input -> movement within 2 ticks, input -> kick start within 1-3 ticks, no dead time after receiving
{
  const m = setup(); const c = place(m, 9, 0, 0, 0);
  let t1 = null; for (let i = 1; i <= 4 && t1 == null; i++) { stepMatch(m, { 0: N({ moveX: 0, moveZ: 1 }) }, 1 / 60); getSnapshot(m); if (c.vz > 0.05) t1 = i; }
  assert(t1 != null && t1 <= 2, `stick -> movement latency ${t1} ticks`);
  const m2 = setup(); const c2 = place(m2, 9, 0, 0, 0); place(m2, 1, 16, 0); give(m2, c2);
  let t2 = null; for (let i = 1; i <= 4 && t2 == null; i++) { stepMatch(m2, { 0: i === 1 ? N({ moveX: 1, pass: 0.5 }) : N() }, 1 / 60); getSnapshot(m2); if (c2.state === 'kick') t2 = i; }
  assert(t2 != null && t2 <= 3, `pass press -> kick start ${t2} ticks`);
  const m3 = setup(); const c3 = place(m3, 9, 0, 0, 0); give(m3, c3);
  let tOwn = 0; for (let i = 0; i < 30; i++) { stepMatch(m3, { 0: N({ moveX: 1, sprint: true }) }, 1 / 60); getSnapshot(m3); if (m3.ball.owner === 9) tOwn++; }
  assert(tOwn >= 29, 'keeps the ball from the first tick');
  console.log(`responsiveness OK (movement ${t1} tick, kick start ${t2} tick)`);
}
// auto-switch never moves control away from a player who is mid-tackle
{
  const m = setup(); const o = place(m, 16, 0, 0, Math.PI); give(m, o); m.ball.owner = o.id;
  const d = place(m, 5, -3, 0, 0); const far = place(m, 6, -1.5, 2, 0); m.controlled[0] = d.id; m.manualT[0] = 0;
  d.state = 'tackle'; d.stateT = 0; d.stateDur = 0.5; d.tackleDone = true;
  for (let i = 0; i < 25; i++) { stepMatch(m, { 0: N() }, 1 / 60); getSnapshot(m); if (d.state === 'tackle') assert(m.controlled[0] === d.id, 'switched away mid-tackle'); }
  void far; console.log('no switch mid-tackle OK');
}
// pass 21: the keeper stops a ground ball running into his own net. (1) The user's assisted back-pass from 12-40 m, any power,
// driven or not, with the keeper where his AI has put him: it is never an own goal, and a long one is played to his feet (a 22 m/s
// ball from 30 m used to roll past him for 1.8 s into the net). (2) A hard loose ball at his goal - a team-mate's pass into space, a
// deflection off a team-mate, an opponent's miscue (not a shot) - from 18-32 m at 16-24 m/s, inside the posts, with him set: he gets
// to it every time.
{
  const own = [0, 0, 0]; let n = 0, maxV = 0;
  for (const D of [12, 18, 25, 30, 35, 40]) for (const ang of [0, 0.4, -0.75]) for (const power of [0.3, 0.7, 1]) for (const driven of [false, true]) for (const settle of [0, 90]) {
    const m = setup(31 + n++), gk = place(m, 0, -51, 0, 0), c = place(m, 3, -52.5 + Math.cos(ang) * D, Math.sin(ang) * D, Math.PI + ang);
    for (let i = 1; i < 11; i++) if (i !== 3) place(m, i, 5 + i, -25 + i * 5); // team-mates upfield: the stick back toward goal finds the keeper
    give(m, c); m.manualT[0] = 99;
    for (let i = 0; i < settle; i++) { stepMatch(m, { 0: N() }, 1 / 60); getSnapshot(m); } // on his line, or where his AI puts him
    m.ball.owner = c.id; c.vx = c.vz = 0;
    let v0 = null;
    for (let i = 0; i < 360 && m.phase === 'play' && m.ball.owner !== 0; i++) {
      stepMatch(m, { 0: i < 3 ? N({ moveX: -Math.cos(ang), moveZ: -Math.sin(ang), pass: i === 1 ? power : 0, driven }) : N() }, 1 / 60); getSnapshot(m);
      if (v0 == null && m.ball.pass && m.ball.pass.from === 3) { v0 = Math.hypot(m.ball.vx, m.ball.vz); if (m.ball.pass.to === 0 && D >= 25) maxV = Math.max(maxV, v0); }
    }
    if (m.phase === 'goal') own[0]++; else if (m.ball.owner === 0) own[1]++; else own[2]++;
    assert(m.phase !== 'goal', `back-pass from ${D} m (angle ${ang}, power ${power}${driven ? ', driven' : ''}) rolled into the net`);
    assert(gk.state !== 'hold' || m.ball.owner !== 0, 'a deliberate back-pass is not picked up');
  }
  assert(maxV <= 18.5, `a back-pass to the keeper from 25 m+ left the boot at ${maxV.toFixed(1)} m/s`);
  const out = {};
  for (const kind of ['space', 'defl', 'opp']) for (const D of [18, 25, 32]) for (const ang of [0, 0.5, -0.8]) for (const v of [16, 20, 24]) for (const zt of [-2.6, 0, 2.2]) {
    const m = setup(500 + n++), gk = place(m, 0, -51, 0, 0), team = kind === 'opp' ? 1 : 0, from = team ? 20 : 3, b = m.ball;
    const bx = -52.5 + Math.cos(ang) * D, bz = Math.sin(ang) * D, l = Math.hypot(-52.5 - bx, zt - bz);
    place(m, from, bx + Math.cos(ang) * 1.5, bz + Math.sin(ang) * 1.5);
    Object.assign(b, { owner: null, x: bx, z: bz, y: 0.11, vx: (-52.5 - bx) / l * v, vz: (zt - bz) / l * v, vy: 0, lastTouch: from, lastTouchTeam: team, kickKind: kind === 'defl' ? 'deflection' : 'pass', shot: null, pass: kind === 'defl' ? null : { team, from, to: null, kind: 'pass', t: m.time, resolved: false } });
    for (let i = 0; i < 240 && m.phase === 'play' && b.owner == null && !(b.lastTouch === 0); i++) { stepMatch(m, { 0: N() }, 1 / 60); getSnapshot(m); }
    out[kind + (m.phase === 'goal' ? ' GOAL' : ' kept')] = (out[kind + (m.phase === 'goal' ? ' GOAL' : ' kept')] || 0) + 1;
    assert(m.phase !== 'goal', `${kind} ball from ${D} m at ${v} m/s to z=${zt} beat the set keeper`);
    void gk;
  }
  console.log(`keeper v balls at his goal OK (back-passes: ${own[1]} collected / ${own[2]} elsewhere, none in; fastest to him from 25 m+ ${maxV.toFixed(1)} m/s; loose balls ${JSON.stringify(out)})`);
}
console.log('control OK');
