// Ball physics measurements: range table, curl, bounces, roll-out, energy, tunnelling.
import assert from 'node:assert';
import { createBall, stepBallPhysics, BALL_R } from './ball.js';
import { PITCH } from './constants.js';

const DT = 1 / 60;
const spinOf = (b) => [b.sx || 0, b.spin || 0, b.sz || 0];
const KIN = 0.43, RAD = BALL_R;
const energy = (b) => { const w = spinOf(b); return 0.5 * KIN * (b.vx ** 2 + b.vy ** 2 + b.vz ** 2) + KIN * 9.81 * (b.y - RAD) + 0.5 * (2 / 3) * KIN * RAD * RAD * (w[0] ** 2 + w[1] ** 2 + w[2] ** 2); };
function launch(v, deg, opts = {}) {
  const b = createBall(); b.x = opts.x ?? 0; b.z = opts.z ?? 0; b.y = RAD;
  const th = (deg * Math.PI) / 180;
  b.vx = v * Math.cos(th); b.vy = v * Math.sin(th); b.vz = 0;
  if (opts.spin) { b.spin = opts.spin[1] || 0; b.sx = opts.spin[0] || 0; b.sz = opts.spin[2] || 0; }
  return b;
}
const res = {};

// 1. range table (no spin): carry to first ground contact
{
  const tab = {};
  for (const v of [15, 20, 25, 30, 35]) for (const deg of [10, 20, 30, 45]) {
    const b = launch(v, deg, { spin: [0, 15, 0] }); b.x = -45; let t = 0, ap = 0;
    let pv = b.vy; for (; t < 10; t += DT) { stepBallPhysics(b, DT, null); ap = Math.max(ap, b.y); if (t > 0.1 && ((pv < 0 && b.vy > 0) || b.y <= RAD + 0.01)) break; pv = b.vy; }
    tab[`${v}@${deg}`] = +(b.x + 45).toFixed(1);
  }
  res.range = tab;
  const r = tab['25@30'];
  console.log('range table (m carry to first bounce):', JSON.stringify(tab));
  console.log(`25 m/s @ 30 deg carry = ${r} m (real with drag ~40-45)`);
  assert(r > 36 && r < 49, 'range 25@30');
}
// 2. curl: 8 rev/s sidespin, 25 m/s, 8 degrees, lateral deviation at 25 m
{
  const spin = 8 * 2 * Math.PI;
  const b = launch(25, 8, { spin: [0, spin, 0] }); const c = launch(25, 8); let dev = null, devC = null;
  for (let t = 0; t < 3; t += DT) { stepBallPhysics(b, DT, null); stepBallPhysics(c, DT, null); if (dev == null && b.x >= 25) { dev = Math.abs(b.z); devC = Math.abs(c.z); } }
  res.curl = dev;
  console.log(`curl deviation at 25 m with 8 rev/s, 25 m/s: ${dev.toFixed(2)} m (no spin: ${devC.toFixed(2)} m); real 2-4 m`);
  assert(dev > 1.8 && dev < 5, 'curl 2-4 m');
}
// 3. bounce heights from a 2 m drop
{
  const b = createBall(); b.y = 2 + RAD; const apex = []; let prevVy = 0, bounces = 0, t = 0;
  for (; t < 8; t += DT) { stepBallPhysics(b, DT, null); if (prevVy > 0 && b.vy <= 0 && b.y > RAD + 0.02) apex.push(+(b.y - RAD).toFixed(2)); prevVy = b.vy; }
  res.bounces = apex;
  console.log('bounce apex heights from 2 m drop:', apex.join(', '), `(ratio ${(apex[0] / 2).toFixed(2)} => e ~${Math.sqrt(apex[0] / 2).toFixed(2)})`);
  assert(apex.length >= 2 && apex.length <= 6, 'rolls after a few bounces');
  assert(Math.sqrt(apex[0] / 2) > 0.5 && Math.sqrt(apex[0] / 2) < 0.75, 'restitution ~0.6');
}
// 4. roll-out distance
{
  const out = {};
  for (const v of [10, 15, 20]) { const b = launch(v, 0); b.vy = 0; b.sz = -v / RAD; let t = 0; for (; t < 60; t += DT) { stepBallPhysics(b, DT, null); if (Math.hypot(b.vx, b.vz) < 0.05) break; } out[v] = [+b.x.toFixed(1), +t.toFixed(1)]; }
  res.roll = out;
  console.log('ground roll distance [m, s]:', JSON.stringify(out), '(20 m/s should be ~50 m)');
  assert(out[20][0] > 40 && out[20][0] < 62, 'roll 20 m/s ~50 m');
}
// 5. energy never increases (random kicks with spin, bounces)
{
  let worst = 0, n = 0;
  for (let k = 0; k < 400; k++) {
    const rnd = () => Math.sin(k * 12.9898 + n++ * 78.233) * 43758.5453 % 1;
    const b = launch(8 + Math.abs(rnd()) * 25, 5 + Math.abs(rnd()) * 50, { spin: [(rnd()) * 60, rnd() * 60, rnd() * 60] });
    b.x = 0; let e0 = energy(b);
    for (let t = 0; t < 6; t += DT) { stepBallPhysics(b, DT, null); const e = energy(b); worst = Math.max(worst, e - e0); e0 = Math.min(e0, e) + 0; e0 = e; }
  }
  res.energyUp = worst;
  console.log(`max single-step energy increase: ${worst.toFixed(4)} J`);
  assert(worst < 0.25, 'energy never meaningfully increases');
}
// 6. 10k random kicks: no NaN, no tunnelling through posts / crossbar
{
  const HL = PITCH.length / 2, GW = PITCH.goalWidth / 2, GH = PITCH.goalHeight;
  let tunnel = 0, nan = 0, inside = 0;
  let s = 7;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let k = 0; k < 10000; k++) {
    const b = createBall();
    const tx = rnd() < 0.5 ? GW : -GW, onBar = rnd() < 0.4;
    const aimz = onBar ? (rnd() * 2 - 1) * GW : tx, aimy = onBar ? GH : 0.3 + rnd() * 2;
    b.x = HL - 6 - rnd() * 14; b.z = (rnd() * 2 - 1) * 8; b.y = RAD + rnd() * 0.4;
    const dx = HL - b.x, dz = aimz - b.z, dy = aimy - b.y, L = Math.hypot(dx, dz, dy), v = 12 + rnd() * 25;
    b.vx = dx / L * v; b.vz = dz / L * v; b.vy = dy / L * v + 2;
    b.spin = (rnd() - 0.5) * 60; b.sx = (rnd() - 0.5) * 40; b.sz = (rnd() - 0.5) * 40;
    let wasInside = false;
    for (let t = 0; t < 2; t += DT) {
      stepBallPhysics(b, DT, null);
      if (!Number.isFinite(b.x + b.y + b.z + b.vx + b.vy + b.vz)) { nan++; break; }
      // centre of ball must never be inside a post / bar (r 0.06) once it has been outside it
      for (const sz of [-1, 1]) { if (Math.hypot(b.x - HL, b.z - sz * GW) < 0.06 && b.y < GH) { inside++; wasInside = true; } }
      if (Math.abs(b.z) <= GW && Math.hypot(b.x - HL, b.y - GH) < 0.06) { inside++; wasInside = true; }
    }
    if (wasInside) tunnel++;
  }
  res.tunnel = tunnel; res.nan = nan;
  console.log(`10000 random kicks at posts/bar (12-37 m/s): NaN ${nan}, ball centre inside post/bar volume in ${tunnel} kicks`);
  assert(nan === 0 && tunnel === 0, 'no NaN / tunnelling');
}
// 7. pass 19 physics checks: a firmly struck shot with moderate sidespin, drag on a flighted shot, topspin dip, bounce decay
{
  const shot = (w, top = 0) => { const b = launch(25, 12); b.spin = w; b.sx = 0; b.sz = -top; let t = 0, first = null; // (sz < 0 = topspin for a ball travelling +x)
    for (; t < 3 && b.x < 25; t += DT / 2) { stepBallPhysics(b, DT / 2, null); if (first == null && b.y <= RAD + 0.01 && t > 0.1) first = b.x; } return { z: Math.abs(b.z), vx: b.vx, first: first ?? 99 }; };
  const s3 = shot(3 * 2 * Math.PI), s5 = shot(5 * 2 * Math.PI);
  console.log(`25 m/s shot over 25 m: sidespin 3 rev/s curls ${s3.z.toFixed(2)} m, 5 rev/s ${s5.z.toFixed(2)} m; horizontal speed left ${s3.vx.toFixed(1)} m/s`);
  assert(s3.z > 1 && s3.z < 3 && s5.z > s3.z && s5.z < 4, 'a 25 m/s shot with 3-5 rev/s sidespin curls a plausible 1-3 m over 25 m');
  { const b = launch(25, 12); b.y = 1; let t = 0; for (; t < 3 && b.x < 25 && b.y > RAD + 0.01; t += DT / 2) stepBallPhysics(b, DT / 2, null); const loss = 1 - b.vx / (25 * Math.cos(12 * Math.PI / 180));
    console.log(`flighted 25 m/s shot loses ${(100 * loss).toFixed(0)}% of its horizontal speed to drag in ${b.x.toFixed(0)} m`); assert(loss > 0.08 && loss < 0.3, 'drag: a 25 m/s flighted shot loses 8-30% of its pace over ~25 m'); }
  const dipT = shot(0, 40), dip0 = shot(0, 0);
  console.log(`driven shot first bounce: no spin ${dip0.first.toFixed(1)} m, 40 rad/s topspin ${dipT.first.toFixed(1)} m`);
  assert(dipT.first < dip0.first, 'topspin makes a driven shot dip earlier');
  const b = createBall(); b.y = 3; const apex = []; let pv = 0; for (let t = 0; t < 8; t += DT) { stepBallPhysics(b, DT, null); if (pv > 0 && b.vy <= 0 && b.y > RAD + 0.02) apex.push(b.y - RAD); pv = b.vy; }
  for (let i = 1; i < apex.length; i++) assert(apex[i] < apex[i - 1] && apex[i] / apex[i - 1] > 0.2 && apex[i] / apex[i - 1] < 0.65, 'bounce heights decay geometrically on grass');
}
// 8. player locomotion: no instant reversal at a sprint (turning momentum), but a standing player turns quickly
{
  const { createPlayer, locomote } = await import('./player.js');
  const p = createPlayer(0, 6, () => 0.5); p.speedMul = 1; p.stamina = 1; p.vx = 7.5; p.vz = 0; p.facing = 0;
  let t = 0; for (; t < 3 && p.vx > -3; t += DT) { locomote(p, -1, 0, true, DT); p.x += p.vx * DT; }
  const q = createPlayer(0, 6, () => 0.5); q.facing = 0; let t2 = 0; for (; t2 < 2 && Math.abs(angDiff0(q.facing, Math.PI)) > 0.2; t2 += DT) locomote(q, -1, 0, false, DT);
  console.log(`sprinting at 7.5 m/s, reversing to 3 m/s the other way takes ${t.toFixed(2)} s; a standing player turns round in ${t2.toFixed(2)} s`);
  assert(t > 0.6 && t < 2.5, 'a sprinter cannot turn 180 degrees on the spot');
  assert(t2 < 0.6, 'a standing player turns quickly');
}
function angDiff0(a, b) { return Math.atan2(Math.sin(a - b), Math.cos(a - b)); }
console.log('ball OK');
if (process.env.JSON) console.log(JSON.stringify(res));
