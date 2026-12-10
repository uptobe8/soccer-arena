// Player engine: human control mapping, aiming, input buffering, error model, assists.
import { HL, HW } from './constants.js';
import { clamp, angDiff } from './util.js';
import { pickTarget } from './actions.js';

const hd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
export const BUFFER_SEC = 0.3;

// Multiplier on angular kick error: body angle to target, speed, pressure, stamina, weak foot.
export function errFactor(m, p, k) {
  const shot = k.kind === 'shoot';
  const ang = k.bodyAng || 0;
  let f = 1 + clamp((ang - 0.5) / 1.07, 0, 1) * 1.0 + (ang > 1.57 ? ((ang - 1.57) / 1.57) * 1.5 : 0);
  if (k.aim?.human && m.opts.assist === 'assisted' && ang < 2.1) f = 1 + (f - 1) * 0.4; // quick body adjustment within ~120 deg
  const spd = Math.hypot(p.vx, p.vz);
  f += (shot ? 0.3 : 0.2) * clamp((spd - 3) / 5, 0, 1);
  let press = 0;
  for (const o of m.players) {
    if (o.team === p.team || o.off) continue;
    const d = hd(o, p);
    if (d < 4) press += (1 - d / 4) * 0.35;
  }
  f += Math.min(press, 0.7);
  f += (1 - p.stamina) * (p.stamina < 0.5 ? 0.6 : 0.3);
  const b = m.ball;
  const lat = (b.x - p.x) * -Math.sin(p.facing) + (b.z - p.z) * Math.cos(p.facing);
  if (Math.abs(lat) > 0.12 && Math.sign(lat) !== p.foot) f *= 1.35;
  return f;
}

// Cross from wide in the final third: aim at near post (low power) or far post (high power).
export function crossSpot(m, p, power) {
  const d = m.dir[p.team], gx = d * HL;
  if (Math.abs(p.z) < 16 || d * p.x < HL - 33) return null;
  const near = power < 0.5, sg = Math.sign(p.z) || 1;
  const spot = { x: gx - d * (near ? 5.5 : 7.5), z: (near ? 1 : -1) * sg * 2.6 };
  let q = null, bd = 9;
  for (const t of m.players) {
    if (t.team !== p.team || t.id === p.id || t.off || t.role === 'GK') continue;
    if (d * t.x < HL - 24 || Math.abs(t.z) > 15) continue;
    const dd = Math.hypot(t.x - spot.x, t.z - spot.z);
    if (dd < bd) { bd = dd; q = t; }
  }
  return { spot, q };
}

export function humanCommand(inp) {
  let rx = +inp.moveX || 0, rz = +inp.moveZ || 0;
  const mg = Math.hypot(rx, rz);
  if (mg > 1) { rx /= mg; rz /= mg; }
  if (mg < 0.06) { rx = 0; rz = 0; }
  const ax = +inp.aimX || 0, az = +inp.aimZ || 0;
  const aiming = Math.hypot(ax, az) > 0.2;
  const cmd = {
    dx: rx, dz: rz, rawX: rx, rawZ: rz, sprint: !!inp.sprint, kick: null, tackle: 0, skill: !!inp.skill, human: true,
    shield: !!inp.shield, jockey: !!inp.jockey,
  };
  const aim = { dx: aiming ? ax : rx, dz: aiming ? az : rz, human: true, finesse: !!inp.finesse, driven: !!inp.driven, chip: !!inp.chipMod, oneTwo: !!inp.callShort };
  if (cmd.skill && Number.isFinite(inp.skillX) && Number.isFinite(inp.skillZ)) {
    cmd.skillX = inp.skillX; cmd.skillZ = inp.skillZ;
  }
  if (aiming) { aim.rx = ax; aim.rz = az; }
  if (inp.shoot) cmd.kick = { kind: 'shoot', power: inp.shoot, aim };
  else if (inp.lob) cmd.kick = { kind: 'lob', power: inp.lob, aim };
  else if (inp.through) cmd.kick = { kind: 'through', power: inp.through, aim };
  else if (inp.pass) cmd.kick = { kind: 'pass', power: inp.pass, aim };
  if (inp.slide) cmd.tackle = 2; else if (inp.tackle) cmd.tackle = 1;
  return cmd;
}

// Keeper holding the ball for a human team: shoot = drop-kick long, pass = throw/roll to targeted mate.
export function gkHumanCmd(m, p, inp) {
  const cmd = { dx: 0, dz: 0, sprint: false, kick: null, tackle: 0, skill: false, human: true };
  const mx = +inp.moveX || 0, mz = +inp.moveZ || 0;
  const aim = { dx: mx, dz: mz, human: true };
  if (inp.shoot) cmd.kick = { kind: 'lob', power: Math.max(0.8, inp.shoot), aim: { ...aim, dx: mx || m.dir[p.team] } };
  else if (inp.lob || inp.through) cmd.kick = { kind: 'lob', power: inp.lob || inp.through, aim };
  else if (inp.pass) cmd.kick = { kind: 'throw', power: inp.pass, aim };
  return cmd;
}

// One queued action (kick or tackle) for up to BUFFER_SEC; lets a button pressed just before the ball
// arrives (first-time pass/shot) or while mid-action fire as soon as possible.
export function applyBuffer(m, t, cmd, dt) {
  const buf = m.buf[t];
  buf.t -= dt;
  if (cmd.kick) { buf.kick = cmd.kick; buf.t = BUFFER_SEC; buf.tackle = 0; }
  else if (cmd.tackle) { buf.tackle = cmd.tackle; buf.kick = null; buf.t = BUFFER_SEC; }
  else if (buf.t > 0) { if (buf.kick) cmd.kick = buf.kick; else if (buf.tackle) cmd.tackle = buf.tackle; }
  if (buf.t <= 0) { buf.kick = null; buf.tackle = 0; }
}

// Where a ball in flight / a pass will come down or be met: {x, z, t (seconds from now)} or null.
export function ballLanding(m) {
  const b = m.ball;
  if (b.owner != null || m.phase !== 'play' || !m.traj) return null;
  const r = (v) => Math.round(v * 100) / 100;
  if (b.y > 0.6 || b.vy > 1.5) {
    for (const s of m.traj) if (s.y <= 0.2 && s.vy <= 0) return { x: r(s.x), z: r(s.z), t: r(s.t) };
    const e = m.traj[m.traj.length - 1]; return { x: r(e.x), z: r(e.z), t: r(e.t) };
  }
  const ps = b.pass;
  if (ps && !ps.resolved && ps.to != null) {
    const tc = m.tc[ps.team];
    if (tc.chaser === ps.to && tc.chaseT) return { x: r(tc.chaseT.x), z: r(tc.chaseT.z), t: r(tc.chaseT.t) };
  }
  return null;
}

// Assisted control (default): collect nearby loose balls, hold a containing position and time a
// standing tackle when the ball is exposed. Stick input still steers; the assist only blends in.
export function humanAssists(m, p, cmd) {
  if (m.opts.assist !== 'assisted' || m.phase !== 'play' || p.state !== 'free') return;
  const b = m.ball, mag = Math.hypot(cmd.dx, cmd.dz);
  // A standing-tackle press that cannot win anything this instant is not thrown away on a lunge at air: while the ball is
  // leaving the carrier's foot the press waits in the input buffer (0.3 s) and is dropped once the pass has gone; while the
  // carrier has only just taken the ball (protected) it is swallowed.
  if (cmd.tackle === 1) {
    const o = b.owner != null ? m.players[b.owner] : null;
    if (o && o.team !== p.team && !b.hold) {
      const leaving = o.state === 'kick' && o.kick && !o.kick.done && (o.kick.delay || 0.2) - o.stateT < 0.12;
      if (leaving) { cmd.tackle = 0; return; }
      if (o.protectT > 0 && hd(b, o) < 0.75) { cmd.tackle = 0; m.buf[p.team].tackle = 0; } // just taken it: the press is swallowed (no lunge, no cooldown); the auto-timed tackle below goes in when it can be won
    } else if (!o && b.lastTouchTeam != null && b.lastTouchTeam !== p.team && Math.hypot(b.vx, b.vz) > 8) { cmd.tackle = 0; m.buf[p.team].tackle = 0; }
  }
  if (b.owner == null) {
    if (b.pass && !b.pass.resolved && b.pass.team === p.team && b.pass.to !== p.id) return; // a team-mate's ball
    if (b.y > 1.3) return;
    const lead = 0.18, bx = b.x + b.vx * lead, bz = b.z + b.vz * lead;
    const dx = bx - p.x, dz = bz - p.z, dist = Math.hypot(dx, dz);
    if (dist > 2.8 || dist < 0.2) return;
    const toward = mag > 0.15 ? (cmd.dx * dx + cmd.dz * dz) / (mag * dist) : 1;
    if (toward < 0.2 && !(p.collectUntil > m.time)) return;
    if (toward >= 0.2) p.collectUntil = m.time + 0.5; // once committed, finish the pick-up
    const w = 0.92, mg = Math.max(mag, 0.9);
    cmd.dx = cmd.dx * (1 - w) + (dx / dist) * mg * w; cmd.dz = cmd.dz * (1 - w) + (dz / dist) * mg * w;
    return;
  }
  const o = m.players[b.owner];
  if (o.team === p.team || b.hold || cmd.kick || cmd.tackle) return;
  const dx = o.x - p.x, dz = o.z - p.z, dist = Math.hypot(dx, dz);
  if (dist > 5) return;
  const toward = mag > 0.15 ? (cmd.dx * dx + cmd.dz * dz) / (mag * (dist || 1)) : 0;
  if (!cmd.jockey && toward < 0.35) return;
  if (cmd.jockey) { // contain: slide onto the line between the carrier and our goal, a stride off him
    const gx = -m.dir[p.team] * HL, vx = gx - o.x, vz = -o.z, l = Math.hypot(vx, vz) || 1;
    const tx = o.x + o.vx * 0.2 + (vx / l) * 1.5 - p.x, tz = o.z + o.vz * 0.2 + (vz / l) * 1.5 - p.z, tl = Math.hypot(tx, tz);
    if (tl > 0.3) { const w = mag > 0.3 ? 0.55 : 1, g = Math.min(1, tl / 1.5); cmd.dx = cmd.dx * (1 - w) + (tx / tl) * g * w; cmd.dz = cmd.dz * (1 - w) + (tz / tl) * g * w; }
  }
  if (p.tackleCd > 0 || o.protectT > 0) return;
  if (o.state === 'kick' && o.kick && !o.kick.done && (o.kick.delay || 0.2) - o.stateT < 0.09) return; // the ball is leaving his foot: do not lunge at air
  // auto-timed standing tackle: ball within a lunge, not screened by his body, not through his back
  const gap = hd(b, o), ballDist = hd(b, p);
  // judged late and close: the lunge itself covers the last half metre, so a cut by the carrier rarely beats it
  const reach = Math.max(ballDist - 0.15, Math.hypot(b.x + b.vx * 0.1 - p.x - p.vx * 0.04, b.z + b.vz * 0.1 - p.z - p.vz * 0.04));
  const behind = (p.x - o.x) * Math.cos(o.facing) + (p.z - o.z) * Math.sin(o.facing) < -0.3;
  const screened = dist + 0.6 < ballDist || (o.shield && dist + 0.2 < ballDist);
  if (!behind && !screened && reach <= 1.6 && (gap > 0.3 || reach < 1.3)) cmd.tackle = 1;
}

export function clearBuffer(m, t) { const b = m.buf[t]; b.kick = null; b.tackle = 0; b.t = 0; }

// Would-be pass target per human team (HUD indicator)
export function updateHud(m, inputs) {
  for (let t = 0; t < 2; t++) {
    m.hud.passTarget[t] = null;
    if (!m.human[t] || m.controlled[t] == null) continue;
    const p = m.players[m.controlled[t]];
    if (!p || p.off) continue;
    const b = m.ball;
    if (b.owner !== p.id && hd(b, p) > 4) continue;
    const inp = inputs[t] || {};
    const aiming = Math.hypot(inp.aimX || 0, inp.aimZ || 0) > 0.2;
    const q = pickTarget(m, p, (aiming ? inp.aimX : inp.moveX) || 0, (aiming ? inp.aimZ : inp.moveZ) || 0, 'pass', inp.pass || 0.5);
    m.hud.passTarget[t] = q ? q.id : null;
  }
}

export { angDiff, HW };
