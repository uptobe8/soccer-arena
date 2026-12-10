// Kicks, tackles, ball contact (control, headers, goalkeeper saves).
import { HL, HW, BOX_DEPTH, BOX_HALF_W, PITCH } from './constants.js';
import { predictBall, BALL_R, G, setTopspin, clearSpin, rollDecel, solveLobSim } from './ball.js';
import { angDiff, clamp, distPointSeg, sign } from './util.js';
import { restartAnim } from './player.js';
import { callOffside } from './rules.js';
import { errFactor, crossSpot } from './control.js';
import { deliveryKind, deliveryTarget, deliveryVelocity, commitPenaltyDive, holdDistance } from './setpieces.js';
import { KICK_CONTACT_DELAY } from './constants.js';

const GW = PITCH.goalWidth / 2, GH = PITCH.goalHeight;
export const GOALKICK_CONTACT_AT = 1.6; // (pass 21) earliest strike of a goal kick, seconds after the whistle

export function emit(m, e) {
  if (e.type === 'duel' && Number.isInteger(e.victim) && Number.isInteger(e.player)) {
    const p = m.players[e.player], victim = m.players[e.victim];
    e.victimSide = sign(-Math.sin(victim.facing) * (p.x - victim.x) + Math.cos(victim.facing) * (p.z - victim.z));
    e.t = m.time;
  }
  if (e.type === 'touch' && Number.isInteger(e.player)) {
    const p = m.players[e.player], b = m.ball;
    const lateral = -Math.sin(p.facing) * (b.x - p.x) + Math.cos(p.facing) * (b.z - p.z);
    e.foot ??= lateral >= 0 ? 'R' : 'L';
    p.lastBoot = e.foot;
    Object.assign(e, { t: m.time, x: b.x, y: b.y, z: b.z, vx: b.vx, vz: b.vz });
  }
  m.events.push(e);
  if (m.events.length > 100) m.events.shift();
}
const hdist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const KIND_ANIM = { pass: 'pass', through: 'pass', lob: 'lob', shoot: 'shoot', throw: 'gk_throw' };

export function isSetPhase(ph) {
  return ph === 'kickoff' || ph === 'throwin' || ph === 'goalkick' || ph === 'corner' || ph === 'freekick';
}

export function nearestOpp(m, p, maxD = 99) {
  let best = maxD, o = null;
  for (const q of m.players) {
    if (q.team === p.team || q.off) continue;
    const d = hdist(p, q);
    if (d < best) { best = d; o = q; }
  }
  return o ? { p: o, d: best } : null;
}

// Initial speed for a ground pass so that it arrives at ~10.5 m/s (power: +-25%) after rolling friction.
export function groundPassSpeed(D, power) {
  const va = 10.5 * (0.75 + 0.5 * power);
  let v = va;
  for (let s = 0; s < D; s += 0.5) v += (rollDecel(v) / Math.max(v, 1)) * 0.5; // integrate rolling resistance backwards
  return Math.max(v, 9);
}

// Choose pass target: teammate best aligned with the stick (25 deg cone, widening if empty); nearer wins ties,
// power biases distance; with no stick, the best open mate ahead.
export function pickTarget(m, p, dx, dz, kind, power) {
  const mag = Math.hypot(dx, dz);
  const d = m.dir[p.team];
  const given = mag >= 0.2;
  const ux = given ? dx / mag : d, uz = given ? dz / mag : 0;
  const wantD = kind === 'lob' ? 12 + power * 38 : kind === 'through' ? 10 + power * 26 : 6 + power * 34;
  const cands = [];
  for (const q of m.players) {
    if (q.team !== p.team || q.id === p.id || q.off || q.state === 'fall') continue;
    const tx = q.x - p.x, tz = q.z - p.z;
    const D = Math.hypot(tx, tz);
    if (D < 2.5) continue;
    const cos = (tx * ux + tz * uz) / D;
    cands.push({ q, D, cos, ang: Math.acos(clamp(cos, -1, 1)) });
  }
  let pool = cands;
  if (given) {
    pool = [];
    const lvl = m.opts.assist || 'semi';
    // assisted: the stick is a strong hint, not a command - every team-mate in the forward 100 deg arc is weighed (and the ones
    // behind as well when every lane in that arc has the presser standing in it - see the second pass below)
    const tiers = lvl === 'manual' ? [0.436, 0.6] : lvl === 'assisted' && m.human[p.team] ? [1.75, 3.2] : lvl === 'assisted' ? [0.436, 0.785, 1.15, 1.9] : [0.436, 0.785, 1.15, 1.6];
    for (const tier of tiers) { pool = cands.filter((c) => c.ang <= tier); if (pool.length) break; }
  } else {
    // At kick-off and with your back to goal the safe outlet may be behind you.
    // A neutral short pass still needs a teammate.
    const ahead = cands.filter(c => c.cos > -0.15);
    pool = ahead.length ? ahead : cands;
  }
  const assisted = (m.opts.assist || 'semi') === 'assisted' && m.human[p.team];
  const oppU = m.players.filter((o) => o.team !== p.team && !o.off).map((o) => d * o.x).sort((a, c) => c - a);
  const offLine = oppU.length > 1 ? oppU[1] : 0;
  let best = null, bs = -1e9;
  for (let pass2 = 0; pass2 < 2; pass2++) {
  // second pass: every lane the stick points at has the presser in it - look square (to 120 deg), never straight back
  if (pass2) { if (!(assisted && given && bs < -8.5 && pool.length < cands.length)) break; pool = cands.filter((c) => !pool.includes(c) && c.ang <= 2.1); }
  for (const c of pool) {
    const { q, D, ang } = c;
    let s = given ? -(assisted ? Math.min(ang, 1.5) * 4.5 + Math.max(0, ang - 1.5) * 1.2 : ang * 10) - Math.abs(D - wantD) * 0.03 - D * 0.01 : c.cos * 3 - Math.abs(D - wantD) * 0.04 + d * (q.x - p.x) * 0.03;
    if (kind === 'through') { s += d * (q.x - p.x) * 0.04; if (D < 9) s -= 1; }
    if (kind === 'lob' && D < 14) s -= 0.8;
    let v0 = null;
    const o = nearestOpp(m, q);
    if (o) s += Math.min(o.d, 6) * (assisted ? 0.22 : given ? 0.05 : 0.1);
    if (kind !== 'lob') {
      for (const op of m.players) {
        if (op.team === p.team || op.off) continue;
        if (assisted) { // the man pressing the passer blocks lanes too: never pass through him
          // judged where he will be as the ball is struck (a presser is closing), and further out by whether he gets to the
          // lane before the ball does - a long, slow square ball is cut out by a man 4-6 m off its line
          const od = hdist(op, p), ox = op.x + op.vx * 0.2, oz = op.z + op.vz * 0.2;
          const along = ((ox - p.x) * (q.x - p.x) + (oz - p.z) * (q.z - p.z)) / (D * D);
          if (along > 0.02 && along < 1.05) {
            const dl = Math.min(distPointSeg(ox, oz, p.x, p.z, q.x, q.z), distPointSeg(op.x, op.z, p.x, p.z, q.x, q.z));
            if (od < 4.5) { if (dl < 1.25) s -= dl < 0.8 ? 9 : 3; }
            else if (dl < 1.8) s -= 1.8;
            else { if (v0 == null) v0 = groundPassSpeed(D, Math.max(power, clamp(D / 38, 0.3, 0.8)));
              const late = (along * D) / (v0 * 0.85) - (0.3 + (dl - 0.8) / 6.5); if (late > 0) s -= 0.6 + Math.min(1, late / 0.4) * 1.0; }
          }
        } else if (distPointSeg(op.x, op.z, p.x, p.z, q.x, q.z) < 1.3 && hdist(op, p) > 2) s -= given ? 0.4 : 1.0;
      }
    }
    if (q.role === 'GK') s -= 1 + (assisted ? Math.max(0, D - 25) * 0.25 : 0); // (pass 21) the user's long ball is not sent back to his keeper unless the stick leaves nobody else
    if (assisted) {
      if (o && o.d < 2) s -= 1.2;
      const uq = d * q.x;
      if (uq > 0 && uq > d * p.x + 0.5 && uq > offLine + 0.3) s -= 5;
      if (given && D > wantD + 5) s -= (D - wantD - 5) * 0.25; // a tap is a short pass, not a 40 m switch
    }
    if (s > bs) { bs = s; best = q; }
  }
  }
  return best;
}

function registerShot(m, p, b) {
  m.stats[p.team].shots++; b.shot = { by: p.id, team: p.team, t: m.time, sx: b.x, sz: b.z, dist: Math.hypot(m.dir[p.team] * HL - b.x, b.z) };
  const tr = predictBall(b, 60, 1 / 30);
  const gx = m.dir[p.team] * HL;
  let prev = { x: b.x, y: b.y, z: b.z };
  for (const s of tr) {
    if ((s.x - gx) * Math.sign(gx) >= 0) {
      const f = (gx - prev.x) / (s.x - prev.x || 1e-6);
      const z = prev.z + f * (s.z - prev.z), y = prev.y + f * (s.y - prev.y);
      b.shot.cz = z; b.shot.cy = y; // (pass 23: where it was going to cross the line at the strike - placement)
      if (Math.abs(z) < GW && y < GH) b.shot.on = true; // (pass 21: the prediction at the strike; the on-target stat is counted on the outcome - shotOutcome)
      break;
    }
    prev = s;
  }
}

// (pass 21) Is the ball, as it moves now, going in between the posts and under the bar of the goal at x = gx (nobody touching it)?
export function headingOnFrame(b, gx) {
  if (b.vx * Math.sign(gx) <= 0) return false;
  let prev = { x: b.x, y: b.y, z: b.z };
  for (const s of predictBall(b, 75, 1 / 30)) {
    if ((s.x - gx) * Math.sign(gx) >= 0) { const f = (gx - prev.x) / (s.x - prev.x || 1e-6); return Math.abs(prev.z + f * (s.z - prev.z)) < GW && prev.y + f * (s.y - prev.y) < GH; }
    prev = s;
  }
  return false;
}
// (pass 21) The on-target stat follows what happened to the shot, so that on target = saves + goals (not own goals) + shots stopped
// on the line. It used to be the prediction at the strike: a save of a shot predicted wide, a goal from one predicted wide (or from
// a ball that was not a shot) and a shot predicted on but blocked out in the field made the counters disagree (CPU 3 on target
// with 3 saves by the user's keeper and a CPU goal). Called when player p (the defending side) stops / touches a live shot - before
// the ball's velocity is changed - and from goalScored. Returns true when it counted as a save.
export function shotStopped(m, p, gkSave = false) {
  const b = m.ball, sh = b.shot;
  if (!sh || sh.counted || p.team === sh.team) return false;
  const gx = -m.dir[p.team] * HL;
  if (p.role !== 'GK' && (Math.abs(p.x - gx) > 2.5 || Math.abs(p.z) > GW + 0.6)) return false; // blocked out in the field: not on target
  if (!headingOnFrame(b, gx)) return false; // a keeper touching a shot going wide is not a save
  sh.counted = true; m.stats[sh.team].shotsOn++;
  if (p.role === 'GK') { // (a keeper who stops it with his feet / body outside gkContact - a slowed shot he controls - makes a save too)
    m.stats[p.team].saves++;
    if (!gkSave) emit(m, { type: 'save', player: p.id, team: p.team, caught: false, kind: 'block', dist: Math.round(sh.dist * 10) / 10, reach: Math.round(hdist(m.ball, p) * 100) / 100, dive: false, onTarget: true });
    return true;
  }
  m.stats[p.team].lineClears = (m.stats[p.team].lineClears || 0) + 1; return false;
}

export function giveCard(m, p, color) {
  if (p.off) return;
  if (color === 'yellow') {
    if (p.cards === 1) { emit(m, { type: 'card', player: p.id, team: p.team, color: 'yellow' }); color = 'red'; }
    else { p.cards = 1; emit(m, { type: 'card', player: p.id, team: p.team, color: 'yellow' }); m.stats[p.team].yellows++; return; }
  }
  p.cards = 2; m.stats[p.team].reds++;
  emit(m, { type: 'card', player: p.id, team: p.team, color: 'red' });
  p.off = true; p.state = 'free'; p.x = 0; p.z = -(HW + 8); p.vx = p.vz = 0; p.anim = 'idle'; p.animT = 0;
  if (m.ball.owner === p.id) m.ball.owner = null;
}

export function startKick(m, p, kind, power, aim = {}) {
  const b = m.ball;
  const set = m.restart && !m.restart.kicked && m.restart.taker === p.id;
  if (m.restart && !set) return false;
  const holding = p.state === 'hold';
  if (p.state !== 'free' && !holding) return false;
  if (p.kickCd > 0) return false;
  if (!set && !holding) {
    const firstTime = aim.human && kind === 'shoot' && m.opts.assist === 'assisted' && b.owner == null && Math.hypot(m.dir[p.team] * HL - p.x, p.z) < 16;
    if (hdist(b, p) > (b.owner === p.id ? 2.6 : aim.first ? 3.2 : firstTime ? 2.5 : 1.9) || b.y > (b.owner === p.id ? 2.3 : 1.35)) return false;
    if (b.owner != null && b.owner !== p.id) return false;
  }
  if (set && hdist(b, p) > 3.2) return false;
  power = clamp(power || 0.5, 0.05, 1);
  const manual = set && aim.human && m.restart.aim;
  if (manual) kind = deliveryKind(m.restart, kind);
  let target = manual ? deliveryTarget(m.restart, kind) : null;
  let q = null;
  if (target && kind === 'pass' && m.opts.assist === 'assisted') {
    // assisted: a ground pass from a free kick / corner goes to the feet of the best-placed open team-mate near the aim
    // cursor (it used to roll to the cursor's spot - into space, or to a man with a marker on his shoulder)
    const dT = m.dir[p.team], oppU = m.players.filter((o) => o.team !== p.team && !o.off).map((o) => dT * o.x).sort((a, c) => c - a), offLine = oppU.length > 1 ? oppU[1] : 0;
    let bs = -1e9;
    for (const mate of m.players) {
      if (mate.team !== p.team || mate.id === p.id || mate.off || mate.role === 'GK') continue;
      const D = hdist(mate, b), dt = hdist(mate, target);
      if (D < 4 || D > 34 || dt > 24) continue;
      if (m.phase !== 'corner' && dT * mate.x > 0 && dT * mate.x > dT * b.x + 0.5 && dT * mate.x > offLine + 0.3) continue; // offside from a free kick
      const o = nearestOpp(m, mate); let sc = -dt * 0.25 + Math.min(o ? o.d : 6, 6) * 0.6 - Math.max(0, D - 24) * 0.2;
      for (const op of m.players) { if (op.team === p.team || op.off) continue; const al = ((op.x - b.x) * (mate.x - b.x) + (op.z - b.z) * (mate.z - b.z)) / (D * D); if (al > 0.05 && al < 1.05 && distPointSeg(op.x, op.z, b.x, b.z, mate.x, mate.z) < 1.5) sc -= 3; }
      if (sc > bs) { bs = sc; q = mate; }
    }
    if (q) target = { x: q.x, z: q.z, y: target.y, toMate: true };
  }
  if (target) {
    if (!q && kind !== 'shoot') {
      let nearest = 10;
      for (const mate of m.players) {
        if (mate.team !== p.team || mate.id === p.id || mate.off) continue;
        const distance = hdist(mate, target);
        if (distance < nearest) { q = mate; nearest = distance; }
      }
    }
  } else if (aim.targetId != null) q = m.players[aim.targetId];
  else if (aim.spot && kind === 'lob') q = null; // AI delivery to a place (corner variants), not to a man
  else if (kind === 'pass' || kind === 'through' || kind === 'lob' || kind === 'throw') {
    q = pickTarget(m, p, aim.dx || 0, aim.dz || 0, kind === 'throw' ? 'pass' : kind, power);
  }
  p.state = 'kick'; p.stateT = 0; p.stateDur = 0.42;
  p.kick = { kind, power, aim, targetId: q && q.id != null ? q.id : null, done: false, set, spot: null };
  if (holding && kind === 'throw' && q && q.id != null && hdist(p, q) < 20) { p.kick.aim = aim = { ...aim, roll: true }; m.dbg.gkRoll = (m.dbg.gkRoll || 0) + 1; } // short distribution (pass 24: to 20 m, was 16) is rolled out underarm
  if (set) p.kick.restart = m.restart;
  if (!target && aim.spot && kind === 'lob' && aim.targetId == null) p.kick.spot = { x: aim.spot.x, z: aim.spot.z };
  if (target) {
    p.kick.delivery = target; m.restart.delivery = { kind, power };
    if (kind === 'lob' && m.phase === 'corner') aim.cross = true;
  }
  if (kind === 'lob' && aim.human && !set) {
    const cs = crossSpot(m, p, power);
    if (cs) { p.kick.spot = cs.spot; p.kick.targetId = cs.q ? cs.q.id : null; q = cs.q; aim.cross = true; }
  }
  let face = p.facing;
  if (target) face = Math.atan2(target.z - p.z, target.x - p.x);
  else if (q) face = Math.atan2(q.z - p.z, q.x - p.x);
  else if (p.kick.spot) face = Math.atan2(p.kick.spot.z - p.z, p.kick.spot.x - p.x);
  else if (kind === 'shoot') face = Math.atan2(-p.z * 0.3, m.dir[p.team] * HL - p.x);
  else if (Math.hypot(aim.dx || 0, aim.dz || 0) > 0.2) face = Math.atan2(aim.dz, aim.dx);
  p.kick.face = face;
  const bodyAngle = Math.abs(angDiff(face, p.facing));
  const turnTime = bodyAngle > 2.1 ? 0.12 : bodyAngle > 1.2 ? 0.05 : 0;
  const quick = aim.human && m.opts.assist === 'assisted';
  const shortPass = kind === 'pass' && !set && !holding && !aim.driven && power <= 0.55 &&
    bodyAngle < (quick ? 2.0 : 1.15) && hdist(b, p) < (quick ? 1.5 : 1.12) && b.y < 0.38;
  p.kick.bodyAng = bodyAngle;
  p.kick.delay = (shortPass ? 0.12 + power * 0.05 : KICK_CONTACT_DELAY) + turnTime;
  p.stateDur = p.kick.delay + (shortPass ? 0.17 : 0.22);
  const lateral = -Math.sin(face) * (b.x - p.x) + Math.cos(face) * (b.z - p.z);
  p.kick.foot = (Math.abs(lateral) > 0.11 ? lateral : p.foot) > 0 ? 'R' : 'L';
  const throwingIn = m.phase === 'throwin' && set;
  if (throwingIn || (holding && kind === 'throw')) {
    p.kick.delay = throwingIn ? 0.48 : 0.35;
    p.stateDur = p.kick.delay + 0.3;
  }
  if (set && (m.restart.aim || (m.phase === 'goalkick' && hdist(b, p) > 1.5)) && !throwingIn) { // free kick, corner, penalty, goal kick: a pause, then a real run-up to the ball
    p.kick.delay = m.restart.penalty ? 1.2 : 1.0; p.stateDur = p.kick.delay + 0.35;
    p.kick.run = { x: p.x, z: p.z };
  }
  if (set && m.phase === 'goalkick' && p.kick.delay < GOALKICK_CONTACT_AT - m.phaseT) {
    // (pass 21) a goal kick is not struck before 1.6 s after the whistle - time for the opponents to leave the penalty area; a quick
    // press by the user (0.4 s after the whistle, with the keeper already at the ball) used to strike it with men still inside it
    p.kick.delay = GOALKICK_CONTACT_AT - m.phaseT; p.stateDur = p.kick.delay + 0.35; p.kick.run ||= { x: p.x, z: p.z };
  }
  p.kick.style = !set && !holding && b.owner == null && b.y > 0.45 ? 'volley' : aim.finesse ? 'placed' : aim.driven || power >= 0.60 ? 'driven' : 'normal';
  const animation = throwingIn ? 'throw_in' : holding && kind === 'lob' ? 'gk_kick' : holding && aim.roll ? 'gk_roll' : KIND_ANIM[kind];
  restartAnim(p, animation || 'pass');
  return true;
}

function solveLob(D, theta, cap, back = 0.13) { return solveLobSim(D, theta, cap, back); }

function solveLobOld(D, theta, cap) {
  let v = Math.sqrt((D * G) / Math.max(0.2, Math.sin(2 * theta))) * (1.08 + D / 220);
  v = Math.min(v, cap);
  return v;
}

// Called at kick contact time.
export function resolveKick(m, p) {
  const k = p.kick, b = m.ball, team = p.team, dirT = m.dir[team], rand = m.rand, kind0 = k.kind;
  k.done = true;
  if (m.phase === 'goal' || m.phase === 'halftime' || m.phase === 'fulltime') return;
  if ((m.restart && m.restart !== k.restart) || (k.set && !m.restart)) return;
  const set = k.set && m.restart && !m.restart.kicked;
  if (!set && (hdist(b, p) > (b.owner === p.id ? 2.8 : k.aim?.human && kind0 === 'shoot' && m.opts.assist === 'assisted' ? 2.7 : 2.1) || b.y > 2.4)) return;
  if (b.owner != null && b.owner !== p.id && !set) return;
  let kind = k.kind;
  if (set && m.phase === 'throwin') kind = 'throw';
  if (set && m.phase === 'goalkick') for (const o of m.players) holdDistance(m, m.restart, o, true); // (pass 21) nobody is still in the area as it is struck
  const roll = kind === 'throw' && !set && !!k.aim?.roll;
  if (roll) kind = 'pass'; // an underarm roll-out is a ground pass from the hand
  const q = k.targetId != null ? m.players[k.targetId] : (k.spot ? { id: null, x: k.spot.x, z: k.spot.z, vx: 0, vz: 0, role: 'FW' } : null);
  const bx = b.x, bz = b.z;
  const pr = nearestOpp(m, p);
  const press = pr && pr.d < 2.5 ? 0.025 : 0;
  const ef = errFactor(m, p, k);
  const err = ((1 - p.skill) * 0.11 + 0.01) * (0.6 + 0.8 * k.power) * ef * m.diff[p.team].err;
  const aimFlags = k.aim || {};
  let vx = 0, vy = 0, vz = 0, spin = 0, ang = 0;
  const aimX = k.aim.dx || 0, aimZ = k.aim.dz || 0;
  const aimMag = Math.hypot(aimX, aimZ);
  const fx = Math.cos(p.facing), fz = Math.sin(p.facing);
  const baseAng = aimMag > 0.2 ? Math.atan2(aimZ, aimX) : p.facing;
  const side = aimMag > 0.2 ? clamp(aimX * -fz + aimZ * fx, -1, 1) : 0; // + = to the right of facing
  let isShot = false, aimPt = null;

  const toTarget = (tx, tz, lead) => {
    let X = tx, Z = tz;
    return [X, Z];
  };
  void toTarget;

  let deliveryTop;
  if (set && k.delivery) {
    const target = { ...k.delivery };
    if (target.toMate && q && q.id != null) { target.x = clamp(q.x + q.vx * 0.4, -HL + 0.8, HL - 0.8); target.z = clamp(q.z + q.vz * 0.4, -HW + 0.8, HW - 0.8); } // to where he is as it is struck, not where he stood before the run-up
    const precision = kind === 'shoot' ? 0.05 + (1 - (p.attributes?.shooting ?? 75) / 100) * 0.6 : 0.14 + (1 - p.skill) * 0.3;
    const spread = precision + Math.max(0, k.power - 0.82) * 0.9;
    target.z += rand.gauss() * spread;
    if (kind === 'shoot') target.y = Math.max(BALL_R, target.y + rand.gauss() * spread * 0.55);
    const launch = deliveryVelocity(m.restart, target, kind, k.power);
    vx = launch.vx; vy = launch.vy; vz = launch.vz; deliveryTop = launch.top;
    isShot = kind === 'shoot'; aimPt = target;
  } else if (kind === 'pass' || kind === 'through') {
    let v, tx, tz;
    // (pass 21) the user's ground ball back to his own keeper is played to his feet (arriving at ~8 m/s, no drive, no run into
    // space): the assisted pace (power >= D / 38) sent a 22 m/s ball from 30 m that rolled past him into the net
    const toKeeper = !!(q && q.id != null && aimFlags.human && q.role === 'GK' && q.team === team && p.role !== 'GK');
    if (toKeeper) { kind = 'pass'; m.dbg.backPass = (m.dbg.backPass || 0) + 1; }
    if (q) {
      tx = q.x; tz = q.z;
      let D = Math.hypot(tx - bx, tz - bz);
      if (kind === 'through') {
        const vr = Math.hypot(q.vx, q.vz);
        let rdx = vr > 1.5 ? q.vx / vr : dirT, rdz = vr > 1.5 ? q.vz / vr : 0;
        if (dirT * rdx < 0.75) { rdx += dirT * 1.3; const rl = Math.hypot(rdx, rdz) || 1; rdx /= rl; rdz /= rl; } // into the space behind, not along the line
        v = groundPassSpeed(D, k.power) * 1.1;
        for (let i = 0; i < 4; i++) {
          const T = D / (v * 0.8); // ball flight time (rolling friction slows it)
          const tau = 1.1, vmax = 7.6 * q.speedMul, v0 = vr;
          const runD = vmax * (T - tau * (1 - Math.exp(-T / tau))) + v0 * tau * (1 - Math.exp(-T / tau)); // sprint from current speed
          tx = q.x + rdx * (runD * 0.72 + 0.3); tz = q.z + rdz * (runD * 0.72 + 0.3);
          tx = clamp(tx, -HL + 2, HL - 2); tz = clamp(tz, -HW + 2, HW - 2);
          D = Math.hypot(tx - bx, tz - bz); v = groundPassSpeed(D, k.power) * 1.1;
        }
      } else {
        const pw = toKeeper ? 0 : aimFlags.human && m.opts.assist === 'assisted' ? Math.max(k.power, clamp(D / 38, 0.3, 0.8)) : k.power;
        v = groundPassSpeed(D, pw);
        for (let i = 0; i < 2; i++) {
          const t = D / (v * 0.85);
          tx = q.x + q.vx * t * 0.9; tz = q.z + q.vz * t * 0.9;
          D = Math.hypot(tx - bx, tz - bz); v = groundPassSpeed(D, pw);
        }
      }
      tx = clamp(tx, -HL + 1, HL - 1); tz = clamp(tz, -HW + 1, HW - 1);
      ang = Math.atan2(tz - bz, tx - bx); aimPt = { x: tx, z: tz };
      if (kind === 'through' && q.id != null) { q.runUntil = m.time + 2.4; q.runX = tx; q.runZ = tz; }
      if (kind === 'through' && aimFlags.chip) {
        // lofted through ball
        const Dc = Math.hypot(tx - bx, tz - bz), th = 0.7;
        const vc = solveLob(Dc, th, 26) * (1 + rand.gauss() * 0.03);
        ang += rand.gauss() * err;
        vx = Math.cos(ang) * vc * Math.cos(th); vz = Math.sin(ang) * vc * Math.cos(th); vy = vc * Math.sin(th);
        v = -1;
      }
    } else {
      v = (kind === 'through' ? 10 : 8) + k.power * 17; ang = baseAng;
    }
    if (v >= 0) {
      if (aimFlags.driven && kind === 'pass' && !toKeeper) v = Math.min(v * 1.25, 30);
      if (q && !toKeeper && p.role !== 'GK') v *= 1.1; // (pass 25) a ground ball to a man is played ~10% firmer (arrives ~11.5 m/s): less time travelling, fewer cut out
      ang += rand.gauss() * err * 0.6;
      v *= 1 + rand.gauss() * 0.025;
      if (toKeeper) v = Math.min(v, 18); // (from 35 m+ it arrives slower still: he comes out to it)
      vx = Math.cos(ang) * v; vz = Math.sin(ang) * v;
      if (v > 21 && !aimFlags.driven) vy = 1.2 + rand() * 1.2;
      else if (aimFlags.driven) vy = rand() * 1.1; // slight bobble on a driven ground pass
    }
  } else if (kind === 'lob' || kind === 'throw') {
    const isThrow = kind === 'throw';
    // (pass 24) a keeper's overarm throw is flat (20 deg, up to 22 m/s) and pitched short of the man - it leaves his hand at
    // ~1.5 m, so a throw solved to land at the receiver arrived at head height (and he came to meet it): he headed it into a 50-50.
    // Now it comes down a few metres in front of him and skips into his feet. (At 34 deg it looped 4-5 m up.)
    const gkThrow = isThrow && !set && p.role === 'GK', thTh = gkThrow ? 0.35 : 0.6, thCap = gkThrow ? 22 : 17;
    const pitch = (D) => (gkThrow ? Math.max(6, D * 0.8 - 3) : D);
    let tx, tz, D, v, theta;
    if (q) {
      tx = q.x; tz = q.z; D = Math.hypot(tx - bx, tz - bz);
      theta = isThrow ? thTh : (k.aim.cross || k.spot) ? 0.5 : clamp(1.0 - D / 80, 0.5, 0.95);
      v = solveLob(pitch(D), theta, isThrow ? thCap : (k.aim.cross || k.spot) ? 25 : 31);
      for (let i = 0; i < 2; i++) {
        const T = (2 * v * Math.sin(theta)) / G;
        tx = q.x + q.vx * T * 0.8; tz = q.z + q.vz * T * 0.8;
        tx = clamp(tx, -HL + 1, HL - 1); tz = clamp(tz, -HW + 1, HW - 1);
        D = Math.hypot(tx - bx, tz - bz);
        v = solveLob(pitch(D), theta, isThrow ? thCap : (k.aim.cross || k.spot) ? 25 : 31);
      }
      ang = Math.atan2(tz - bz, tx - bx); aimPt = { x: tx, z: tz };
    } else {
      D = (isThrow ? 7 : 12) + k.power * (isThrow ? 12 : 38);
      theta = isThrow ? 0.6 : clamp(1.0 - D / 80, 0.5, 0.95);
      v = solveLob(D, theta, isThrow ? 17 : 31);
      ang = baseAng;
    }
    ang += rand.gauss() * err * (isThrow ? 0.6 : 0.65);
    v *= 1 + rand.gauss() * 0.015;
    if (!isThrow && !set && (k.aim.cross || k.spot)) { // (pass 22) a defender a stride or two in front of the crosser gets in the way of it (off him it goes behind, into touch or loose)
      for (const o of m.players) { if (o.team === team || o.off || o.role === 'GK' || o.state !== 'free') continue; const od = Math.hypot(o.x - bx, o.z - bz); if (od < 0.7 || od > 3.0) continue;
        if (Math.abs(angDiff(Math.atan2(o.z - bz, o.x - bx), ang)) > 0.75) continue;
        if (rand() < clamp(0.62 - 0.17 * od, 0.1, 0.5)) { ang = Math.atan2(o.z - bz, o.x - bx) + rand.gauss() * 0.06; m.dbg.xblk = (m.dbg.xblk || 0) + 1; } break; } }
    vx = Math.cos(ang) * v * Math.cos(theta); vz = Math.sin(ang) * v * Math.cos(theta);
    vy = v * Math.sin(theta);
    if (!isThrow) spin = q ? rand.gauss() * 1.5 : -side * (15 + 25 * k.power) + rand.gauss() * 3;
  } else if (kind === 'shoot') {
    isShot = true;
    const gx = dirT * HL;
    const gk = m.players[(1 - team) * 11];
    const fin = !!aimFlags.finesse, drv = !!aimFlags.driven, chip = !!aimFlags.chip;
    const sx = aimFlags.rx != null && Math.hypot(aimFlags.rx, aimFlags.rz) > 0.2 ? aimFlags.rz : aimZ;
    const given = aimFlags.human ? (aimMag > 0.2 || (aimFlags.rx != null && Math.hypot(aimFlags.rx, aimFlags.rz) > 0.2)) : false;
    let zt;
    const easyShot = aimFlags.human && m.opts.assist === 'assisted';
    if (given && easyShot && Math.abs(sx) > 0.3) zt = Math.sign(sx) * (2.55 + rand() * 0.3); // inside the post on the stick side
    else if (easyShot) zt = (gk.z > 0 ? -1 : gk.z < 0 ? 1 : rand() < 0.5 ? -1 : 1) * (2.4 + rand() * 0.4); // away from the keeper
    else if (given) zt = clamp(sx * 3.1, -2.92, 2.92) + (rand() - 0.5) * 0.2;
    else if (aimFlags.human) zt = (rand() - 0.5) * 2.2; // centre-biased
    else if (k.aim.zt != null) zt = k.aim.zt;
    else zt = (gk.z > 0 ? -1 : 1) * (m.human[1 - team] ? 1.7 + rand() * 1.3 : 1.5 + rand() * 1.8) * (rand() < 0.2 ? -1 : 1); // CPU finishing: toward the far side, not always inside the post (v a human side 1.7-3.0 m out: pass 23, was 1.3-2.8 - the keeper is now beaten more by placed shots)
    const D0 = Math.hypot(gx - bx, zt - bz);
    let ht = fin ? 0.8 + rand() * 1.3 : drv ? 0.15 + rand() * 0.3 : (rand() < 0.5 ? 0.2 + rand() * 0.8 : 1.2 + rand() * 1.0) + k.power * 0.15;
    let v = fin ? 15 + k.power * 8 : drv ? 24 + k.power * 11 : chip ? 11 + k.power * 5 : 20 + k.power * 14;
    v *= 1 + rand.gauss() * 0.03;
    let se = ((0.05 + (1 - p.skill) * 0.2 + k.power * 0.06 + D0 * 0.0025) * ef + press * 1.5) * m.diff[p.team].err;
    // A composed finisher places the ball more precisely. The input direction, keeper
    // position, shooting angle and pressure still determine which chances are good.
    const shooting = (p.attributes?.shooting ?? 72) / 100;
    se *= clamp(1.05 - 1.3 * (shooting - 0.70), 0.64, 1.36);
    if (fin) se *= 0.6; if (drv) se *= 1.15;
    // Contact quality: a ball arriving across him (first-time strike) or off the ground (volley / half-volley) is
    // harder to place than one under control, and from range the spread grows faster than the distance.
    const relV = b.owner === p.id ? 0 : Math.hypot(b.vx - p.vx, b.vz - p.vz), volley = b.y > 0.35 && !set;
    const contactErr = clamp((relV - 3) / (aimFlags.human ? 14 : 10), 0, aimFlags.human ? 0.7 : 0.9) + (aimFlags.first ? 0.3 : 0) + (volley ? 0.35 + clamp((b.y - 0.35) / 1.0, 0, 0.5) : 0);
    se *= 1 + contactErr * (easyShot ? 0.5 : 1);
    if (aimFlags.human) se *= (m.opts.assist === 'manual' ? 1 : m.opts.assist === 'assisted' ? 0.36 : 0.53); // shooting assist
    if (easyShot && D0 < 8) se *= 0.5; // tap-in / close finish
    if (chip) {
      const Dc = D0 + 0.8, th = 0.66;
      const vc = solveLob(Dc, th, 20);
      ang = Math.atan2(zt * 0.5 - bz, gx - bx) + rand.gauss() * se * 0.7;
      vx = Math.cos(ang) * vc * Math.cos(th); vz = Math.sin(ang) * vc * Math.cos(th); vy = vc * Math.sin(th) * (1 + rand.gauss() * 0.04);
    } else {
      const t = D0 / (v * 0.9);
      vy = (ht - BALL_R + 0.5 * G * t * t) / t;
      let aimZt = zt;
      if (fin) {
        // strong curl: start the ball wide of the aim point and let Magnus bring it back
        const uxn = (gx - bx) / (Math.hypot(gx - bx, zt - bz) || 1), uzn = (zt - bz) / (Math.hypot(gx - bx, zt - bz) || 1);
        const nx = uzn, nz = -uxn; // spin>0 curves toward n
        const s = (zt === 0 ? (rand() < 0.5 ? 1 : -1) : (zt > 0 ? -1 : 1) * Math.sign(nz || 1));
        spin = s * (36 + 10 * k.power);
        const lat = 0.5 * 0.0055 * Math.abs(spin) * v * t * t * 0.85;
        aimZt = zt - nz * s * lat; const gxAim = gx - nx * s * lat; void gxAim;
      }
      ang = Math.atan2(aimZt - bz, gx - bx) + rand.gauss() * se;
      vy += rand.gauss() * (0.5 + k.power * 1.6) * (1.4 - p.skill) * (drv ? 0.3 : 1) * ef;
      if (volley) vy += Math.abs(rand.gauss()) * (0.8 + contactErr) * (easyShot ? 0.5 : 1); // a volley is easily got under
      if (easyShot) { if (k.power > 0.95) vy += rand() * (k.power - 0.95) * 30; if (!drv) vy = Math.min(vy, (GH - 0.25 - BALL_R + 0.5 * G * t * t) / t + (k.power > 0.95 ? 3 : 0)); }
      else if (k.power > 0.85 && !drv) vy += rand() * (k.power - 0.85) * 22;
      if (drv) vy = clamp(vy, 0, 2.8);
      if (vy < 0) vy = 0;
      vx = Math.cos(ang) * v; vz = Math.sin(ang) * v;
      // A placed instep strike has modest sidespin. Aiming across the goal should
      // not turn a straight shot into an uncompensated, full-strength curler.
      if (!fin) spin = -side * (4 + 8 * k.power) + rand.gauss() * 3;
    }
  } else {
    // generic clearance
    const v = 12 + k.power * 14; ang = baseAng + rand.gauss() * err;
    vx = Math.cos(ang) * v * 0.8; vz = Math.sin(ang) * v * 0.8; vy = v * 0.55;
  }

  b.vx = vx; b.vy = vy; b.vz = vz; b.spin = spin;
  {
    // kick technique -> spin: rolling spin on ground passes, backspin on lofted kicks, topspin on driven shots
    const hv = Math.hypot(vx, vz) || 1, ux = vx / hv, uz = vz / hv, vv = Math.hypot(vx, vy, vz);
    let top = 0;
    const lofted = vy > 0.25 * hv;
    if (kind === 'lob' || kind === 'throw' || (kind === 'through' && aimFlags.chip) || (kind === 'shoot' && aimFlags.chip)) top = -0.13 * vv / BALL_R;
    else if (kind === 'shoot') {
      top = aimFlags.driven ? 0.15 * vv / BALL_R : aimFlags.finesse ? -0.03 * vv / BALL_R : 0.06 * vv / BALL_R;
      if (!aimFlags.driven && !aimFlags.finesse && rand() < 0.12) { top = 0; b.spin = rand.gauss() * 2; } // knuckle
    } else if (!lofted) top = (0.85 + rand() * 0.15) * hv / BALL_R; // rolling spin
    else top = 0.4 * hv / BALL_R;
    top += rand.gauss() * (1.3 - p.skill) * 6;
    setTopspin(b, ux, uz, deliveryTop ?? top);
    if (deliveryTop !== undefined) b.spin = 0;
    b.kt = 0; b.kp1 = rand() * 6.28; b.kp2 = rand() * 6.28;
  }
  if (b.hold) { b.y = roll ? 0.25 : Math.max(b.y, 0.9); if (roll) { vy = 0; } }
  b.hold = false; b.owner = null; b.inNet = false;
  if (set) { b.y = Math.max(b.y, BALL_R); }
  b.lastTouch = p.id; b.lastTouchTeam = team; b.kickKind = kind;
  p.touchLock = 0.35; p.kickCd = 0.5;
  if (set) {
    if (m.restart.wall?.length && kind === 'shoot') emit(m, { type: 'walljump', team: 1 - team, players: [...m.restart.wall] });
    b.indirectFrom = m.restart.indirect || m.phase === 'throwin' ? p.id : null;
    commitPenaltyDive(m, m.restart); m.restart.kicked = true; m.restart.beginPlay = true;
  } else b.indirectFrom = null;
  const isPass = kind === 'pass' || kind === 'through' || kind === 'lob' || kind === 'throw';
  b.pass = isPass ? { from: p.id, to: q ? q.id : null, team, kind, resolved: false, t: m.time, off: null, cross: !!k.aim.cross || !!k.spot, long: Math.hypot(vx, vz) > 17, driven: !!aimFlags.driven, aim: aimPt, eased: !!aimFlags.human && m.opts.assist === 'assisted' } : null;
  if (isPass && kind !== 'throw' && !(set && (m.phase === 'goalkick' || m.phase === 'corner' || m.phase === 'throwin'))) {
    const opU = m.players.filter((o) => o.team !== team && !o.off).map((o) => dirT * o.x).sort((a, c) => c - a);
    const second = opU.length > 1 ? opU[1] : 0, bu = dirT * bx;
    const off = m.players.filter((o) => o.team === team && o.id !== p.id && !o.off && dirT * o.x > 0 && dirT * o.x > bu && dirT * o.x > second).map((o) => o.id);
    if (off.length) b.pass.off = off;
  }
  if (isPass) { m.stats[team].passes++; if (b.pass.long) m.stats[team].longPasses++; if (b.pass.cross) m.stats[team].crosses++; }
  if (isShot) { registerShot(m, p, b); } else b.shot = null;
  // Late challenge: a defender arriving at pace as the ball is released sometimes catches the man, not the ball.
  if (!set && pr && pr.d < 1.45 && p.role !== 'GK' && pr.p.role !== 'GK' && !pr.p.cmd?.human && pr.p.state === 'free' && !m.pendingFoul) {
    const o = pr.p, ux = (p.x - o.x) / (pr.d || 1), uz = (p.z - o.z) / (pr.d || 1), closing = (o.vx - p.vx) * ux + (o.vz - p.vz) * uz;
    if (closing > 0.8 && rand() < (m.human[o.team] ? 0.07 : 0.22) * clamp(closing / 3, 0.4, 1)) { trip(p, 0.65); foul(m, o, p, 'trip', false); }
  }
  const spd = Math.hypot(vx, vy, vz);
  if (isShot) emit(m, { type: 'shot', player: p.id, team, speed: spd });
  else if (isPass && kind !== 'throw') emit(m, { type: 'pass', player: p.id, team, to: q ? q.id : null, kind, speed: spd, ...(aimFlags.chip ? { chip: true } : {}) });
  else emit(m, { type: 'kick', player: p.id, team, kind, speed: spd });
  if (isPass && q && q.id != null && aimFlags.oneTwo && kind !== 'throw') { // one-two: passer runs on, mate returns it first time
    const rdx = dirT, rdz = Math.sign(q.z - p.z) * -0.3;
    p.runUntil = m.time + 2.6; p.runX = clamp(q.x + rdx * 14, -HL + 3, HL - 3); p.runZ = clamp(q.z + rdz * 12, -HW + 3, HW - 3); p.oneTwoRun = m.time + 2.6;
    q.oneTwoTo = p.id; q.oneTwoUntil = m.time + 3.0;
  }
  if (isPass && q && q.id != null && m.human[team] && m.controlled[team] === p.id && q.role !== 'GK') {
    m.controlled[team] = q.id; m.manualT[team] = 0;
    m.recvLock[team] = { id: q.id, until: m.time + clamp(hdist(p, q) / 7 + 0.45, 0.65, 4.3) };
  }
}

// ---- Tackles
function strength(p) { return (p.attributes?.strength ?? 70) / 100; }

function contactPose(m, p, anim, duration) {
  p.duelAnim = anim;
  p.duelUntil = m.time + duration;
  restartAnim(p, anim);
}

function trip(p, duration) {
  p.state = 'fall'; p.stateT = 0; p.stateDur = duration; p.kick = null;
  restartAnim(p, 'fall');
}

function foul(m, p, o, kind, behind) {
  if (m.pendingFoul) return;
  p.foulCount++;
  const booking = kind === 'pull' ? 0.40 : kind === 'slide' && behind ? 0.62 : 0.10;
  const roll = m.rand();
  const card = kind === 'slide' && behind && roll < 0.035 ? 'red'
    : roll < booking + Math.min(0.25, (p.foulCount - 1) * 0.05) ? 'yellow' : null;
  m.stats[p.team].fouls++;
  m.pendingFoul = { by: p, victim: o, card, x: o.x, z: o.z };
  emit(m, { type: 'foul', player: p.id, victim: o.id, team: p.team, kind, x: o.x, z: o.z });
}

function shirtPull(m, p, o) {
  p.state = 'free'; contactPose(m, p, 'shirt_pull', 0.42);
  o.vx *= 0.52; o.vz *= 0.52; o.stunT = 0.24;
  contactPose(m, o, 'stumble', 0.45);
  p.duelCool = o.duelCool = m.time + 1;
  emit(m, { type: 'duel', kind: 'pull', player: p.id, victim: o.id, side: sign(-Math.sin(p.facing) * (o.x - p.x) + Math.cos(p.facing) * (o.z - p.z)) });
  foul(m, p, o, 'pull', true);
}

// A shoulder charge transfers lateral momentum. A beaten defender trying a standing challenge
// from behind can catch the runner's shirt instead. Both actors get their own pose.
export function shoulderContact(m) {
  const b = m.ball;
  if (b.hold) return;
  if (b.owner == null) { looseRace(m); return; }
  const o = m.players[b.owner];
  if (o.state !== 'free' || o.duelCool > m.time) return;
  for (const p of m.players) {
    if (p.off || p.team === o.team || p.role === 'GK' || p.state !== 'free' || p.duelCool > m.time) continue;
    const dx = o.x - p.x, dz = o.z - p.z, dist = Math.hypot(dx, dz);
    if (dist > 1.12 || dist < 0.05) continue;
    const speed = Math.hypot(p.vx, p.vz), run = Math.hypot(o.vx, o.vz);
    if (speed < 1.7 || run < 0.8) continue;
    const behind = (dx * o.vx + dz * o.vz) / (dist * run) > 0.62;
    if (!p.cmd?.human && behind && run > 3.0 && hdist(p, b) > 1.12 && !m.pendingFoul && m.time >= (p.pullRead ?? 0)) {
      p.pullRead = m.time + 0.8;
      const inBox = m.dir[p.team] * p.x + HL < BOX_DEPTH && Math.abs(p.z) < BOX_HALF_W;
      const beaten = run >= speed - 0.5 && o.holdT > 0.25;
      if (beaten && m.rand() < (inBox ? 0.06 : 0.5) * m.diff[p.team].tackle) {
        shirtPull(m, p, o);
        return;
      }
    }
    if (dist > 0.90) continue;
    const sideOfRun = Math.abs(dx * o.vz - dz * o.vx) / (dist * run);
    if (sideOfRun < 0.52 || (o.vx * p.vx + o.vz * p.vz) < -0.3 * run * speed) continue;
    const nx = dx / dist, nz = dz / dist;
    const closing = clamp((p.vx - o.vx) * nx + (p.vz - o.vz) * nz, 0, 3);
    const impulse = clamp(0.65 + 0.38 * closing + 1.5 * (strength(p) - strength(o)) - (o.shield ? 0.55 : 0), 0.15, 2.4);
    o.vx += nx * impulse; o.vz += nz * impulse;
    p.vx -= nx * impulse * 0.55; p.vz -= nz * impulse * 0.55;
    p.duelCool = o.duelCool = m.time + 1.05;
    contactPose(m, p, 'shoulder_barge', 0.36);
    contactPose(m, o, 'shoulder_brace', 0.38);
    if (impulse > 1.45 && !o.shield) { o.heavy = true; o.stunT = 0.14; }
    { const why = speed < 4.5 || run < 3.5 ? 'slow' : (o.vx * p.vx + o.vz * p.vz) < 0.5 * run * speed ? 'notSame' : b.y >= 0.5 ? 'air' : m.pendingFoul ? 'pend' : hdist(p, b) >= Math.min(1.6, hdist(o, b) + 0.8) ? 'farBall' : 'elig'; // (pass 27) instrumentation only
      if (speed >= 3.5 && run >= 3.5) m.dbg['sh:' + why] = (m.dbg['sh:' + why] || 0) + 1;
      if (m.bargeLog) m.bargeLog.push({ t: m.time, shoulder: why, oRun: +run.toFixed(2), ps0: +speed.toFixed(2), dist: +dist.toFixed(2), human: !!p.cmd?.human, team: p.team }); }
    // (pass 26) shoulder to shoulder at speed (both ~5 m/s+, running the same way) and the barger as near the ball as the man: the
    // charge can win it - he comes away with it, or the man is knocked off it and it runs loose. A won `tackle`, style 'barge'.
    if (speed >= 4.5 && run >= 3.5 && (o.vx * p.vx + o.vz * p.vz) >= 0.5 * run * speed && b.y < 0.5 && !m.pendingFoul && hdist(p, b) < Math.min(1.6, hdist(o, b) + 0.8)) { // (pass 27: the man >= 3.5 m/s - a pressed carrier slows - and cos >= 0.5)
      const win = clamp(0.4 + 0.5 * (impulse - 0.9) + (o.shield ? -0.15 : 0), 0.15, 0.7) * (p.cmd?.human ? 1 : clamp(m.diff[p.team].tackle, 0.8, 1.1));
      if (m.rand() < win) {
        m.stats[p.team].tackles++; m.dbg.tackle = (m.dbg.tackle || 0) + 1;
        o.touchLock = Math.max(o.touchLock, 0.8); o.protectT = 0; o.tackleCd = Math.max(o.tackleCd, 1.0); o.holdT = 0;
        if (o.state === 'kick') { o.state = 'free'; o.stateT = 0; o.kick = null; }
        contactPose(m, o, 'stumble', 0.6);
        clearSpin(b); b.pass = null; b.shot = null; b.kickKind = null; b.lastTouch = p.id; b.lastTouchTeam = p.team;
        const kept = hdist(p, b) < 0.95 && m.rand() < 0.55;
        if (kept) { b.owner = p.id; b.vx = p.vx; b.vz = p.vz; p.protectT = 0.4; p.touchCd = 0.16; p.holdT = 0; }
        else { b.owner = null; b.vx = (p.vx + o.vx) * 0.5 - nx * 1.2; b.vz = (p.vz + o.vz) * 0.5 - nz * 1.2; b.vy = 0; } // squeezed out between them, away from the man
        emit(m, { type: 'duel', kind: 'shoulder', player: p.id, victim: o.id, side: sign(-Math.sin(p.facing) * dx + Math.cos(p.facing) * dz) });
        emit(m, { type: 'tackle', player: p.id, victim: o.id, success: true, slide: false, style: 'barge', kept, shoulder: true });
        return;
      }
    }
    if (!p.cmd?.human && impulse > 0.95 && !m.pendingFoul && hdist(p, b) > hdist(o, b) && m.rand() < (m.dir[p.team] * p.x + HL < BOX_DEPTH && Math.abs(p.z) < BOX_HALF_W ? 0.04 : speed >= 4.5 && run >= 3.5 && hdist(p, b) < hdist(o, b) + 0.6 ? 0.12 : 0.3)) foul(m, p, o, 'push', false); // a barge that is not shoulder to shoulder for the ball (pass 26: one at speed within reach of the ball is mostly fair)
    emit(m, { type: 'duel', kind: 'shoulder', player: p.id, victim: o.id, side: sign(-Math.sin(p.facing) * dx + Math.cos(p.facing) * dz) });
    return;
  }
}

// (pass 26) Two opponents racing side by side at speed (both ~5 m/s+, running the same way, bodies < 0.95 m) for a loose ball a
// couple of strides ahead: one shoulders the other off his line (the stronger, the one nearer the ball more often). The loser
// stumbles and is out of the next touch; a won `tackle` event (style 'barge', kept: false - the ball is still loose).
function looseRace(m) {
  const b = m.ball;
  if (b.y > 0.6 || b.shot || (b.pass && !b.pass.resolved && b.pass.to != null && Math.hypot(b.vx, b.vz) > 6)) return;
  for (const p of m.players) {
    if (p.off || p.role === 'GK' || p.state !== 'free' || p.duelCool > m.time) continue;
    const sp = Math.hypot(p.vx, p.vz), pb = hdist(p, b);
    if (sp < 4.5 || pb > 3.2) continue;
    for (const o of m.players) {
      if (o.team === p.team || o.off || o.role === 'GK' || o.state !== 'free' || o.duelCool > m.time) continue;
      const so = Math.hypot(o.vx, o.vz), dx = o.x - p.x, dz = o.z - p.z, dist = Math.hypot(dx, dz);
      if (so < 4.5 || dist > 0.95 || dist < 0.05 || hdist(o, b) > 3.2) continue;
      if (p.vx * o.vx + p.vz * o.vz < 0.6 * sp * so) continue;
      const hx = (p.vx + o.vx) / 2, hz = (p.vz + o.vz) / 2, hl = Math.hypot(hx, hz) || 1;
      if (Math.abs((dx * hx + dz * hz) / hl) > 0.55 * dist) continue; // abreast, not one behind the other
      if (((b.x - p.x) * hx + (b.z - p.z) * hz) / hl < 0.3) continue; // the ball is ahead of them
      p.duelCool = o.duelCool = m.time + 1.05;
      if (m.rand() > 0.65) { contactPose(m, p, 'shoulder_barge', 0.36); contactPose(m, o, 'shoulder_brace', 0.38); emit(m, { type: 'duel', kind: 'shoulder', player: p.id, victim: o.id, side: 0 }); return; } // they lean on each other and run on
      const edge = 0.5 + 1.2 * (strength(p) - strength(o)) + 0.25 * clamp(hdist(o, b) - pb, -1, 1);
      const [w, l] = m.rand() < clamp(edge, 0.2, 0.8) ? [p, o] : [o, p];
      const nx = (l.x - w.x) / dist, nz = (l.z - w.z) / dist;
      l.vx = l.vx * 0.6 + nx * 2.0; l.vz = l.vz * 0.6 + nz * 2.0; l.touchLock = Math.max(l.touchLock, 0.5); l.tackleCd = Math.max(l.tackleCd, 0.8);
      w.vx -= nx * 0.4; w.vz -= nz * 0.4;
      contactPose(m, w, 'shoulder_barge', 0.36); contactPose(m, l, 'stumble', 0.6);
      m.stats[w.team].tackles++; m.dbg.tackle = (m.dbg.tackle || 0) + 1; m.dbg.race = (m.dbg.race || 0) + 1;
      emit(m, { type: 'duel', kind: 'shoulder', player: w.id, victim: l.id, side: sign(-Math.sin(w.facing) * (l.x - w.x) + Math.cos(w.facing) * (l.z - w.z)) });
      emit(m, { type: 'tackle', player: w.id, victim: l.id, success: true, slide: false, style: 'barge', kept: false, race: true });
      return;
    }
  }
}

export function startTackle(m, p, slide) {
  if (p.state !== 'free' || p.tackleCd > 0 || m.phase !== 'play') return false;
  const b = m.ball;
  if (b.hold || (b.owner != null && m.players[b.owner].team === p.team)) return false;
  const lead = slide ? 0.20 : 0.13, dx = b.x + b.vx * lead - p.x, dz = b.z + b.vz * lead - p.z;
  if (slide) {
    const approachSide = -dx * Math.sin(p.facing) + dz * Math.cos(p.facing);
    p.slideFoot = approachSide > 0.12 ? 'R' : 'L';
    p.slideContact = null;
  }
  if (Math.hypot(dx, dz) < 6) p.facing = Math.atan2(dz, dx);
  p.state = slide ? 'slide' : 'tackle'; p.stateT = 0; p.stateDur = slide ? 0.94 : 0.49;
  p.tackleDone = false; p.tackleCd = slide ? 1.9 : 1.18;
  p.slideSpeed = clamp(Math.hypot(p.vx, p.vz) + 1.8, 3.4, 8.1);
  // (pass 26) a standing tackle made running with the carrier (chasing him, or alongside) keeps the tackler's momentum through the
  // lunge - it used to drop every lunge to 4.2 m/s, so a challenge from behind or the side of a man at pace never arrived.
  // Head-on lunges (and lunges at a loose ball) are unchanged.
  p.tkCx = p.tkCz = 0; p.tkVx = p.vx; p.tkVz = p.vz; // entry velocity (the duel's label reads it)
  if (!slide && b.owner != null) {
    const o = m.players[b.owner], run = Math.hypot(o.vx, o.vz), v0 = Math.hypot(p.vx, p.vz);
    if (run > 1 && v0 > 1.5) { const al = clamp((p.vx * o.vx + p.vz * o.vz) / (run * v0), 0, 1), k = (Math.min(v0, 8.5) / v0) * al; p.tkCx = p.vx * k; p.tkCz = p.vz * k; }
  }
  m.dbg.tkTry = (m.dbg.tkTry || 0) + 1;
  restartAnim(p, p.state);
  return true;
}

// (pass 27) instrumentation only (no rand, no state): at the moment a standing challenge on a carrier is decided (the ball reached,
// or only the man), the first barge gate it fails - counted in m.dbg['bg:<reason>:<outcome>'] when both men are at a jog or faster
// (the challenges that could look like a shoulder charge) and pushed to m.bargeLog (an optional array a harness may set).
function bargeGate(m, p, o, oRun, ohx, ohz, ps0, pvx0, pvz0, bodyDist, stealGeo, abreastGeo, outcome) {
  const rl = bodyDist || 1, along = ((p.x - o.x) * ohx + (p.z - o.z) * ohz) / rl, same = ps0 > 0.1 ? (pvx0 * ohx + pvz0 * ohz) / ps0 : 0;
  const offL = Math.abs((p.x - o.x) * ohz - (p.z - o.z) * ohx), offA = (p.x - o.x) * ohx + (p.z - o.z) * ohz;
  const why = abreastGeo ? 'barge' : stealGeo ? 'steal' : oRun < 2.0 ? 'oSlow' : ps0 < 4.5 ? 'pSlow' : bodyDist >= 1.6 ? 'far' : offL < 0.45 ? 'behind' : offA < -0.95 ? 'back' : offA > 0.6 ? 'ahead' : 'notSame';
  if (oRun >= 3.5 && ps0 >= 3.5) m.dbg['bg:' + why + ':' + outcome] = (m.dbg['bg:' + why + ':' + outcome] || 0) + 1;
  if (m.bargeLog) m.bargeLog.push({ t: m.time, why, outcome, oRun: +oRun.toFixed(2), ps0: +ps0.toFixed(2), dist: +bodyDist.toFixed(2), along: +along.toFixed(2), offA: +offA.toFixed(2), offL: +offL.toFixed(2), same: +same.toFixed(2), stT: +p.stateT.toFixed(3), human: !!p.cmd?.human, team: p.team, gap: +hdist(m.ball, o).toFixed(2), pF: outcome === 'won' || outcome === 'foul' ? m.dbg.pF : null, behindF: ((p.x - o.x) * Math.cos(o.facing) + (p.z - o.z) * Math.sin(o.facing)) < -0.32 });
}

export function tackleContact(m, p, slide) {
  if (m.phase !== 'play') return;
  const b = m.ball, o = b.owner == null ? null : m.players[b.owner];
  if (b.hold || (o && o.team === p.team)) return;
  const fx = Math.cos(p.facing), fz = Math.sin(p.facing);
  const dx = b.x - p.x, dz = b.z - p.z, along = dx * fx + dz * fz;
  const lateral = Math.abs(dx * fz - dz * fx), distance = Math.hypot(dx, dz);
  const slideSide = (-dx * fz + dz * fx) * (p.slideFoot === 'R' ? -1 : 1);
  // The slide's extended boot reaches roughly a metre ahead of the torso;
  // allow the ball radius as well, rather than contacting it at body reach.
  const easyTackle = !!p.cmd?.human && m.opts.assist === 'assisted';
  const reach = (slide ? 1.00 : 1.25) + (easyTackle ? 0.2 : 0);
  const bodyDist = o ? hdist(o, p) : Infinity;
  const behind = o && ((p.x - o.x) * Math.cos(o.facing) + (p.z - o.z) * Math.sin(o.facing)) < -0.32;
  let shielded = o && bodyDist + 0.22 < distance && distPointSeg(o.x, o.z, p.x, p.z, b.x, b.z) < (o.shield ? 0.47 : 0.30);
  if (shielded && easyTackle && !behind && !o.shield && distance < bodyDist + 0.6) shielded = false; // assisted: a front-on challenge reaches a ball under his feet
  // (pass 26) a challenge from behind, the tackler running with the man (his approach within ~35 deg of the man's run) and the ball
  // ahead of him: the toe reaches round the man's legs to the ball (+0.3 m, not screened unless he is shielding it) - a steal.
  const oRun = o ? Math.hypot(o.vx, o.vz) : 0, ohx = oRun > 1 ? o.vx / oRun : o ? Math.cos(o.facing) : 1, ohz = oRun > 1 ? o.vz / oRun : o ? Math.sin(o.facing) : 0;
  const tvs = Math.hypot(p.tkVx || 0, p.tkVz || 0); // his run into the challenge (a man standing still is not 'approaching')
  // (pass 26) shoulder to shoulder at speed - a barge. (pass 27) The gate was both men >= 4.5 m/s and the tackler strictly abreast
  // (|cos| < 0.55 of the offset to the man's run), and any challenge behind his hips running with him counted as a steal first: in
  // real play a man sprinting up alongside a carrier meets him at his hip, a stride back (a quarter of a metre to a metre behind,
  // half a metre or more to his side) while the carrier, pressed, has slowed to 3.5-4.5 m/s, so a shoulder challenge at pace was a
  // 'steal' (or a trip) and almost never a barge (3% of won side challenges). Now: the tackler running >= 4.5 m/s, the man >= 3.5,
  // the same way (cos >= 0.5), the tackler's body beside him (>= 0.45 m to his side, from 0.95 m behind to 0.6 m ahead of him).
  // A challenge from directly behind (less than 0.45 m to his side) is still a steal.
  // (pass 28) the man >= 2.0 m/s (was 3.5): a carrier slowing as he is pressed (the critic's forced side duels met him at 1.5-3 m/s
  // with the tackler at 5+) was tripped 58% of the time instead of shouldered off it.
  const pvx0 = p.tkVx ?? p.vx, pvz0 = p.tkVz ?? p.vz, ps0 = Math.hypot(pvx0, pvz0);
  const offA = o ? (p.x - o.x) * ohx + (p.z - o.z) * ohz : 0, offL = o ? Math.abs((p.x - o.x) * ohz - (p.z - o.z) * ohx) : 0;
  const abreastGeo = !!o && !slide && oRun >= 2.0 && ps0 >= 4.5 && bodyDist < 1.6 && offL >= 0.45 && offA >= -0.95 && offA <= 0.6 && (pvx0 * ohx + pvz0 * ohz) / ps0 >= 0.5;
  const stealGeo = !!o && !slide && !abreastGeo && oRun > 1.5 && tvs > 1.5 && offA < -0.2 && (p.tkVx * ohx + p.tkVz * ohz) / tvs >= 0.82;
  if ((stealGeo || abreastGeo) && !o.shield) shielded = false; // (pass 27: a shoulder challenge leans across to the ball too)
  if (b.y < (slide ? 0.30 : 0.88) && along > (slide ? 0.15 : -0.25) && distance <= reach + (stealGeo ? (easyTackle ? 0.15 : 0.3) : abreastGeo ? 0.2 : 0) && (slide ? slideSide >= -0.50 && slideSide <= 0.12 : lateral < (easyTackle ? 0.85 : 0.65)) && !shielded && !(o?.protectT > 0 && hdist(b, o) < 0.75)) {
    p.tackleDone = true;
    if (o && bodyDist < 1.3 && o.state !== 'fall') {
      // Reaching the ball is not always a clean tackle: through the back of a runner, into a ball
      // held tight to the feet, or at full pace, the challenge often catches the man as well.
      const gap = hdist(b, o), tight = gap < 0.55, pace = oRun > 6;
      // (pass 28) a standing challenge from the front / side made under control (the tackler at a walk, < 2 m/s, into the ball) is
      // mostly clean: 0.20 (+0.06 tight), rising to the old 0.38 (+0.12 tight) for a lunge at 4.5 m/s+. It was 0.38-0.58 whatever
      // the pace: the CPU's challenges on the user's carrier - nearly all made at a jockey's walk - were a trip 55-67% of the time
      // they reached the ball, and the critic's forced side duels 6 trips of 9.
      // Through the back of the man, the same: 0.34 at a walk (+0.06 tight) to the old 0.58 (+0.12) at pace.
      const ctl = clamp((ps0 - 2) / 2.5, 0, 1);
      let pFoul = slide ? (behind ? 0.68 : 0.42) + (tight ? 0.12 : 0) + (pace ? 0.10 : 0) : (behind ? 0.34 + 0.24 * ctl : 0.20 + 0.18 * ctl) + (tight ? 0.06 + 0.06 * ctl : 0) + (pace ? 0.10 : 0);
      if (stealGeo) { // (pass 26) from behind: a well-timed poke (early in the lunge, the ball out of his feet between touches) is
        // usually clean; a late one, into a ball tight to his feet or arriving much faster than him, still catches the man
        const early = p.stateT <= 0.19, clean = gap >= 0.45, closing = (p.vx - o.vx) * ohx + (p.vz - o.vz) * ohz;
        pFoul = (clean && early ? 0.12 : clean || early ? 0.32 : 0.6) + (closing > 2.5 ? 0.15 : 0);
      } else if (abreastGeo) pFoul = (0.14 + (tight ? 0.06 : 0)) * (easyTackle ? 0.7 : 1); // (pass 26) a fair shoulder charge for the ball; a foul when it is a shove (pass 27: the user's assisted one a little less often, from beside or a stride back alike)
      if (easyTackle && !behind && !abreastGeo) pFoul *= 0.25;
      if (o.cmd?.human && m.opts.assist === 'assisted' && !slide) pFoul += 0.08; // clumsy challenges on the user are punished
      m.dbg.pF = pFoul; // (pass 28) instrumentation: the foul odds of the last challenge that reached the ball near the man
      if (m.rand() < pFoul) {
        if (!slide) bargeGate(m, p, o, oRun, ohx, ohz, ps0, pvx0, pvz0, bodyDist, stealGeo, abreastGeo, 'foul');
        emit(m, { type: 'tackle', player: p.id, victim: o.id, success: false, slide });
        if (abreastGeo) { // (pass 27) a shoulder challenge that is a foul is a shove (push), the man knocked off his stride - not a trip
          contactPose(m, p, 'shoulder_barge', 0.36); contactPose(m, o, 'stumble', 0.6); const rx = o.x - p.x, rz = o.z - p.z, rl = Math.hypot(rx, rz) || 1; o.vx = o.vx * 0.5 + (rx / rl) * 2.2; o.vz = o.vz * 0.5 + (rz / rl) * 2.2;
          foul(m, p, o, 'push', false); return;
        }
        trip(o, slide ? 1.0 : 0.65);
        foul(m, p, o, slide ? 'slide' : 'trip', behind);
        return;
      }
    }
    // (pass 24) duel variety: how a won challenge looks. (pass 25) Picked from the geometry and pace of the duel - against the
    // carrier or, for a ball that has just got away from a man (loose, or a pass about to reach him), the nearest opponent within
    // 1.6 m of it (`duel`): from behind the line of his run a steal; alongside or coming across (not head-on) while he is moving
    // at a jog or more and close enough to lean in, a shoulder barge; front-on a block - or, below, a poke when the ball was off
    // his feet, a ricochet off his shins when it was tight to them. A loose ball met square in its path is a block, one reached
    // for off the line of the ball a poke. Only the label (and the barge's push) depends on this - who wins the ball does not.
    let style = slide ? 'slide' : 'block', duel = o, exposed = false;
    if (!slide) {
      if (!duel) { let bd2 = 1.6; for (const q of m.players) { if (q.off || q.team === p.team || q.role === 'GK') continue; const dq = hdist(q, b); if (dq < bd2) { bd2 = dq; duel = q; } } }
      if (duel) {
        const run = Math.hypot(duel.vx, duel.vz), hx = run > 1 ? duel.vx / run : Math.cos(duel.facing), hz = run > 1 ? duel.vz / run : Math.sin(duel.facing);
        const rx = p.x - duel.x, rz = p.z - duel.z, rl = Math.hypot(rx, rz) || 1, c = (rx * hx + rz * hz) / rl, bdd = hdist(p, duel);
        exposed = hdist(b, duel) > 0.62 || bdd > 1.3;
        if (!o) { const bs = Math.hypot(b.vx, b.vz), lat = bs > 3 ? Math.abs(((p.x - b.x) * b.vz - (p.z - b.z) * b.vx) / bs) : 9; const pvx = p.tkVx ?? p.vx, pvz = p.tkVz ?? p.vz, ps = Math.hypot(pvx, pvz), abreast = Math.abs(c) < 0.55 && run >= 4.5 && ps >= 4.5 && (pvx * hx + pvz * hz) / (ps || 1) >= 0.6 && bdd < 1.5; style = abreast ? 'barge' : c < -0.3 ? 'steal' : lat < 1.15 ? 'block' : 'poke'; } // (pass 26) barge only abreast at speed
        else { // (pass 26) a barge only shoulder to shoulder at speed (both ~5 m/s+, abreast, running the same way); a slower
          // challenge from the side is a toe-in (poke) to a ball off his feet, else a block; from behind a steal
          style = abreastGeo ? 'barge' : stealGeo || c < -0.3 ? 'steal' : c < 0.7 && exposed ? 'poke' : 'block'; // (pass 27: a shoulder challenge a stride back is a barge, not a steal)
        }
      }
    }
    if (o) {
      if (!slide) bargeGate(m, p, o, oRun, ohx, ohz, ps0, pvx0, pvz0, bodyDist, stealGeo, abreastGeo, 'won');
      m.stats[p.team].tackles++; m.dbg.tackle = (m.dbg.tackle || 0) + 1;
      o.touchLock = easyTackle ? 1.0 : 0.7; o.protectT = 0; o.kickCd = Math.max(o.kickCd, 0.30); // the man who has just been tackled is out of the next action
      o.tackleCd = Math.max(o.tackleCd, 1.1); // dispossessed: no instant counter-tackle (ownership ping-pong)
      if (o.state === 'kick') { o.state = 'free'; o.stateT = 0; o.kick = null; }
      if (slide && bodyDist < 1.05 && Math.hypot(o.vx - p.vx, o.vz - p.vz) > 2.7) trip(o, 0.83);
      else if (style === 'barge') { // shouldered off the ball: pushed away from the tackler, a longer stumble
        contactPose(m, o, 'stumble', 0.6); const rx = o.x - p.x, rz = o.z - p.z, rl = Math.hypot(rx, rz) || 1; o.vx = o.vx * 0.5 + (rx / rl) * 2.2; o.vz = o.vz * 0.5 + (rz / rl) * 2.2; o.touchLock = Math.max(o.touchLock, 0.9);
      } else if (bodyDist < 1.15) contactPose(m, o, 'stumble', 0.35);
    } else if (duel && style === 'barge') { // (pass 25) a loose ball won shoulder to shoulder: the rival is knocked off his line
      contactPose(m, duel, 'stumble', 0.6); const rx = duel.x - p.x, rz = duel.z - p.z, rl = Math.hypot(rx, rz) || 1; duel.vx = duel.vx * 0.5 + (rx / rl) * 2.2; duel.vz = duel.vz * 0.5 + (rz / rl) * 2.2; duel.touchLock = Math.max(duel.touchLock, 0.5);
    }
    const contact = slide ? { x: b.x, y: b.y, z: b.z, t: m.time } : null;
    if (slide) p.slideContact = contact;
    clearSpin(b); b.pass = null; b.shot = null; b.kickKind = null;
    b.lastTouch = p.id; b.lastTouchTeam = p.team;
    // A standing toe-poke can be gathered. A sweeping slide knocks the ball free.
    // (pass 19: a clean standing tackle usually leaves the ball with the tackler - was 55% within 1.06 m - and a ball he does not keep
    // is knocked on 3.5 m/s, not 6, and he is back on his feet 0.12 s after the contact to go after it: the ball was left loose
    // for 1.1-1.7 s after most won tackles and the tackler never came away with it)
    const gather = !slide && Math.hypot(b.vx - p.vx, b.vz - p.vz) < 10 && (style === 'steal' && o && distance >= 1.25 ? distance < 1.75 && m.rand() < (easyTackle ? 0.6 : 0.45) // (pass 26) a reach-round steal: he runs onto it about half the time
      : distance < 1.25 && (easyTackle || m.rand() < (Math.abs(b.z) > HW - 6 ? 0.5 : 0.85))); // (pass 22: by the touchline a won ball is often knocked on - and then usually into touch, below)
    b.owner = gather ? p.id : null;
    const v = gather ? 1.8 : slide ? 7.5 : 3.5;
    if (!slide) p.stateDur = Math.min(p.stateDur, p.stateT + 0.12);
    b.vx = fx * v + p.vx * 0.3; b.vz = fz * v + p.vz * 0.3; b.vy = 0;
    if (!slide && gather && o && style === 'block' && !exposed && m.rand() < 0.45) style = 'ricochet'; // (pass 25) front-on into a ball tight to his feet: it comes off the man's shins and falls to the tackler (kept)
    else if (!slide && gather && style === 'block' && exposed && m.rand() < 0.25) style = 'poke'; // (pass 25) front-on to a ball off his feet: toed away from him and kept
    else if (!slide && !gather && !o) { if (style === 'steal') style = 'poke'; } // (pass 25) a loose ball knocked on from behind, not kept
    else if (!gather && !slide && o && style === 'barge') {} // (pass 26) shouldered off it: the ball runs on loose (kept: false)
    else if (!gather && !slide && o && style === 'steal') { // (pass 26) nicked away from behind: toed off his line to the tackler's side, out of the man's stride (kept: false)
      const sd = sign((p.x - o.x) * -ohz + (p.z - o.z) * ohx) || (m.rand() < 0.5 ? 1 : -1), a = Math.atan2(ohz, ohx) + sd * (0.7 + m.rand() * 0.5), sp = 3 + m.rand() * 1.5;
      b.vx = Math.cos(a) * sp + p.vx * 0.3; b.vz = Math.sin(a) * sp + p.vz * 0.3;
    }
    else if (!gather && !slide && o) { // a ball he does not keep: poked away at an angle, or it cannons off the carrier's shins
      if (m.rand() < 0.5) { style = 'poke'; const a = Math.atan2(fz, fx) + (m.rand() - 0.5) * 2.2, sp = 4 + m.rand() * 2.5; b.vx = Math.cos(a) * sp + p.vx * 0.2; b.vz = Math.sin(a) * sp + p.vz * 0.2; }
      else { style = 'ricochet'; const a = Math.atan2(b.z - p.z, b.x - p.x) + Math.PI + (m.rand() - 0.5) * 2.6, sp = 2.5 + m.rand() * 3; b.vx = Math.cos(a) * sp + o.vx * 0.3; b.vz = Math.sin(a) * sp + o.vz * 0.3; b.vy = m.rand() * 1.2; b.lastTouch = o.id; b.lastTouchTeam = o.team; }
    }
    if (!gather && !easyTackle && Math.abs(b.z) > HW - 20 && m.rand() < 0.8) { // defending near the line: put it into touch
      const out = sign(b.z), sp = Math.hypot(b.vx, b.vz) + 2; b.vz = out * sp * 0.9; b.vx = m.dir[p.team] * sp * 0.35; b.vy = 1.5; b.lastTouch = p.id; b.lastTouchTeam = p.team; if (style === 'poke' || style === 'ricochet') style = 'poke';
    }
    p.protectT = 0.52; p.touchCd = 0.16; p.holdT = 0;
    emit(m, { type: 'tackle', player: p.id, victim: o?.id ?? null, success: true, slide, style, kept: b.owner === p.id, ...(contact ? { contact } : {}) });
    return;
  }
  // Swept attempts stay alive until their active window ends. Contact with an opponent
  // before the ball can be punished even if the opponent already pushed the ball away.
  if (!o || bodyDist > (slide ? 0.91 : easyTackle ? 0.92 : 1.15) || o.protectT > 0) return; // a mistimed lunge reaches the man's legs from 1.0-1.2 m
  p.tackleDone = true;
  if (abreastGeo) { // (pass 27) a shoulder challenge at pace that missed the ball but met the man: a shoulder-to-shoulder duel (he rides
    // it and runs on), a push now and then - not a trip or a shirt pull
    const push = m.rand() < 0.12 * (easyTackle ? 0.7 : 1);
    bargeGate(m, p, o, oRun, ohx, ohz, ps0, pvx0, pvz0, bodyDist, stealGeo, abreastGeo, push ? 'bodyFoul' : 'body');
    emit(m, { type: 'tackle', player: p.id, victim: o.id, success: false, slide });
    const rx = o.x - p.x, rz = o.z - p.z, rl = Math.hypot(rx, rz) || 1; o.vx += (rx / rl) * 0.9; o.vz += (rz / rl) * 0.9;
    contactPose(m, p, 'shoulder_barge', 0.36); contactPose(m, o, 'shoulder_brace', 0.38); p.duelCool = o.duelCool = m.time + 1.05;
    emit(m, { type: 'duel', kind: 'shoulder', player: p.id, victim: o.id, side: sign(-Math.sin(p.facing) * rx + Math.cos(p.facing) * rz) });
    if (push) foul(m, p, o, 'push', false);
    return;
  }
  const pull = !slide && behind && Math.hypot(o.vx, o.vz) > 2.0;
  const illegal = m.rand() < (slide ? (behind ? 0.85 : 0.5) : pull ? 0.55 : 0.45) * (easyTackle && !slide ? 0.3 : 1);
  if (!slide) bargeGate(m, p, o, oRun, ohx, ohz, ps0, pvx0, pvz0, bodyDist, stealGeo, abreastGeo, illegal ? 'bodyFoul' : 'body');
  emit(m, { type: 'tackle', player: p.id, victim: o.id, success: false, slide });
  if (!illegal) return;
  if (pull) {
    shirtPull(m, p, o);
    return;
  } else trip(o, slide ? 1.0 : 0.65);
  foul(m, p, o, slide ? 'slide' : 'trip', behind);
}

// ---- Ball contact: GK saves, headers, controlling the ball.
function gkContact(m, g) {
  const b = m.ball;
  if ((g.state !== 'free' && g.state !== 'dive') || b.owner != null || g.touchLock > 0) return false;
  const depth = m.dir[g.team] * b.x + HL;
  if (g.off || Math.abs(b.z) > BOX_HALF_W || depth < 0 || depth > BOX_DEPTH) return false;
  const dive = g.state === 'dive', hd = hdist(b, g);
  const crossBall = b.kickKind === 'lob' || b.kickKind === 'header' || b.kickKind === 'throw';
  const aerial = !b.shot && crossBall && b.lastTouchTeam !== g.team && b.y > 1.65 && b.vy < 1.0;
  const spread = g.duelAnim === 'gk_spread' && g.duelUntil > m.time;
  const reachH = dive ? 1.60 : aerial ? 1.18 : spread ? 1.38 : 1.08;
  if (hd > reachH || b.y > (aerial ? 2.95 : dive ? 2.75 : 2.4)) return false;
  if (dive && g.stateT < 0.15 && hd > 1.08) return false; // a dive only stretches his reach once he is off his feet (the client sees the dive >= 0.15 s before such a save)
  if (dive && Math.abs(b.y - g.diveY) > 1.2) return false;
  const sp = Math.hypot(b.vx, b.vy, b.vz);
  const ownGoalSide = -m.dir[g.team];
  const towards = b.vx * ownGoalSide > 0;
  const fromMate = b.lastTouchTeam === g.team;
  const rand = m.rand;
  if (fromMate && ['pass', 'through', 'lob', 'throw', 'shoot'].includes(b.kickKind)) {
    // A team-mate's deliberate ball may not be handled (back-pass rule): he takes it with his feet (the control below). One running
    // past him into his net that he can only reach at full stretch is blocked with his body / legs and knocked away from goal (pass 21).
    if (!dive || !towards || b.y > 1.2) return false;
    b.vx = -ownGoalSide * (2 + rand() * 3); b.vz = sign(b.z - g.z || g.diveDir || 1) * (4 + rand() * 4); b.vy = 0.8 + rand() * 1.5;
    clearSpin(b); b.kickKind = 'deflection'; b.lastTouch = g.id; b.lastTouchTeam = g.team; b.pass = null; g.touchLock = 0.5;
    m.dbg.gkBackBlock = (m.dbg.gkBackBlock || 0) + 1;
    emit(m, { type: 'deflect', player: g.id, team: g.team, speed: Math.hypot(b.vx, b.vz) });
    return true;
  }
  const wasShot = !!(b.shot && b.shot.team !== g.team);
  b.shotDist = wasShot ? Math.round(b.shot.dist * 10) / 10 : undefined;
  const shot = sp > 7 && !(crossBall && !(b.shot && b.shot.team !== g.team));
  if (shot) {
    if (!towards && !dive) return false;
    let block = (0.9 - clamp((sp - 16) / 38, 0, 0.4)) * (0.85 + 0.15 * g.skill) * m.diff[g.team].gk;
    if (b.shot && b.shot.dist < 8) block *= 0.36;
    else if (b.shot && b.shot.dist < 12) block *= 1.08;
    else if (b.shot && b.shot.dist < 17) block *= 1.12;
    if (b.shot) for (const o of m.players) { if (o.id === g.id || o.id === b.shot.by || o.off) continue; if (distPointSeg(o.x, o.z, b.shot.sx, b.shot.sz, g.x, g.z) < 0.9 && Math.hypot(o.x - b.shot.sx, o.z - b.shot.sz) > 1.2) { block *= 0.7; break; } }
    // One committed reach per shot. Checking on every physics tick would give a slow
    // ball several independent chances to stick to the same outstretched glove.
    if (wasShot) {
      if (g.attemptedShot === b.shot) return false;
      g.attemptedShot = b.shot;
      // A shot he can get to is saved according to how far he is stretched, not on a flat dice roll: one that
      // passes close to his body is all but always kept out; at full stretch, at pace or point-blank he is beaten more.
      const hv = Math.hypot(b.vx, b.vz) || 1, tca = Math.max(0, ((g.x - b.x) * b.vx + (g.z - b.z) * b.vz) / (hv * hv));
      const gxc = g.x + g.vx * tca, gzc = g.z + g.vz * tca; // where his dive has taken him when the ball passes
      const perp = Math.abs((gxc - b.x) * b.vz - (gzc - b.z) * b.vx) / hv;
      let stretch = clamp(perp / reachH, 0, 1); if (b.y > 2.0) stretch = Math.max(stretch, 0.7);
      g.saveStretch = stretch;
      const far = clamp((b.shot.dist - 14) / 12, 0, 1); // from range he has seen it all the way and is set
      let ps = 0.99 - (0.15 * stretch * stretch + clamp((sp - 20) / 18, 0, 1) * (0.02 + 0.13 * stretch)) * (1 - 0.35 * far);
      if (b.shot.dist < 8) ps *= 0.62; else if (b.shot.dist < 14) ps *= 0.85;
      // (pass 19: inside 25 m a shot that stretches him or is struck hard beats him more often - the shortfall from a sure save is
      // 2.2 x what it was; a shot at his body is still kept out, and from 25 m+ nothing changes. Keepers saved 86-91% of the bot's
      // on-target shots from 12-25 m, and goals were too rare in a 150 s run)
      if (b.shot.dist < 25) ps = 0.99 - (0.99 - ps) * 2.2;
      { // (pass 23) placement: a shot going in toward a corner is beaten more often than one at the middle of the goal, however
        // well he has shuffled across - 0 at 1 m from the centre, full beyond 3.3 m (inside the post), up to 0.2 off the save
        // chance for a firm one (half for a soft one). Inside 30 m only. Keepers held 85-89% of on-target shots from 12-25 m and the
        // ones placed 1.5-2.8 m from the centre (89%) as well as the central ones (87%) - placement did not count.
        const zc = Math.abs(b.vx) > 1 ? b.z + b.vz * (ownGoalSide * HL - b.x) / b.vx : b.z, cf = clamp((Math.abs(zc) - 1.0) / 2.3, 0, 1);
        g.saveCorner = cf;
        if (b.shot.dist < 30) ps -= 0.2 * cf * (0.5 + 0.5 * clamp((sp - 14) / 14, 0, 1));
      }
      if (block < 0.7 * (0.9 - clamp((sp - 16) / 38, 0, 0.4)) * (0.85 + 0.15 * g.skill) * m.diff[g.team].gk * (b.shot.dist < 8 ? 0.36 : b.shot.dist < 12 ? 1.08 : b.shot.dist < 17 ? 1.12 : 1) + 1e-9) ps -= 0.05; // unsighted
      { const gq = m.diff[g.team].gk; block = ps * (0.96 + 0.04 * g.skill) * (gq < 0.9 ? gq + 0.2 : Math.min(1.02, 0.6 + 0.4 * gq)); }
      g.lastPSave = { shot: b.shot, p: block }; // (pass 27) instrumentation only: the save chance of the shot he reached
    }
    if (rand() > block) return false;
  }
  const saveOn = wasShot && shotStopped(m, g, true); // (pass 21: a save is counted, with the shot on target, when the shot was going in)
  const crowded = aerial && m.players.some((p) => p.team !== g.team && !p.off && hdist(p, b) < 1.45);
  let catchP = aerial ? (crowded ? 0.27 : 0.92) : crossBall ? 0.78 : 0.97;
  if (shot) { // a shot he gets to: held when it comes at his body at a height he can gather, parried at full stretch or when it is hit hard
    // (it used to depend on pace alone - 8% of firm shots were held - so nearly every save was a rebound)
    const st = wasShot ? (g.saveStretch ?? 0.5) : 0.5, h = b.y;
    const speedF = clamp(1.6 - sp / 30, 0.3, 0.95), bodyF = 1 - 0.85 * clamp((st - 0.25) / 0.6, 0, 1), heightF = h > 1.9 ? 0.35 : h < 0.22 ? 0.8 : 1;
    catchP = (1 - 0.5 * (wasShot ? (g.saveCorner ?? 0) : 0)) * speedF * bodyF * heightF * (dive && st > 0.5 ? 0.6 : 1) * (b.shot && b.shot.dist < 8 ? 0.6 : 1) * clamp(m.diff[g.team].gk, 0.6, 1.05);
    m.dbg.gkSaves = (m.dbg.gkSaves || 0) + 1;
  }
  if (rand() < catchP) {
    g.state = 'hold'; g.stateT = 0; g.holdT = m.human[g.team] ? (m.opts.assist === 'assisted' ? 4 : 6) : 1.6 + rand() * 1.4;
    g.catchAnim = aerial ? 'gk_claim' : !shot && !dive && b.y < 0.45 && sp < 9 ? 'gk_pickup' : 'gk_catch'; g.catchHeight = b.y; g.heldFor = 0;
    if (g.catchAnim === 'gk_pickup') { g.pickX = b.x; g.pickZ = b.z; g.vx *= 0.3; g.vz *= 0.3; m.dbg.gkPick = (m.dbg.gkPick || 0) + 1; }
    if (g.anim !== g.catchAnim) restartAnim(g, g.catchAnim);
    b.owner = g.id; b.hold = true; b.vx = b.vy = b.vz = 0; b.pass = null; clearSpin(b);
    if (shot) m.dbg.gkCatch = (m.dbg.gkCatch || 0) + 1;
    b.lastTouch = g.id; b.lastTouchTeam = g.team;
    b.shot = null;
    if (shot || aerial || saveOn) emit(m, { type: 'save', player: g.id, team: g.team, caught: true, kind: aerial ? 'claim' : spread ? 'spread' : 'catch', dist: b.shotDist, reach: Math.round(hd * 100) / 100, dive, onTarget: saveOn });
  } else {
    const tip = wasShot && towards && b.y > 1.65 && hd > 0.30 && Math.abs(b.z) < GW + 0.25;
    if (tip) {
      g.contactSide = sign(-Math.sin(g.facing) * (b.x - g.x) + Math.cos(g.facing) * (b.z - g.z));
      const line = HL - Math.abs(b.x), vx = clamp(Math.abs(b.vx) * 0.58, 5.5, 16);
      const flight = clamp(line / (vx * 0.90), 0.04, 0.85);
      b.vx = ownGoalSide * vx; b.vz *= 0.24;
      b.vy = clamp((GH + 0.50 - b.y) / flight + 0.5 * G * flight + 0.5, 4.4, 14);
      clearSpin(b); contactPose(m, g, 'gk_tip', 0.45);
    } else if (aerial) {
      b.vx = m.dir[g.team] * (9 + rand() * 5); b.vz = sign(b.z || g.z) * (4 + rand() * 4); b.vy = 5 + rand() * 2;
      clearSpin(b); contactPose(m, g, 'gk_punch', 0.50);
    } else if (wasShot && rand() < (dive ? 0.4 : Math.abs(b.z - g.z) > 0.35 ? 0.4 : 0.1)) { // (pass 23: a diving parry is turned round the post 40% of the time, was 70%)
      // turned round the post / over the line for a corner
      b.vx = ownGoalSide * (3 + rand() * 4); b.vz = sign(b.z - g.z || g.diveDir) * (7 + rand() * 4); b.vy = 2 + rand() * 2;
    } else if (wasShot && rand() > 0.55) { // pushed away wide of the goal (45%; pass 23 - was 75%: more rebounds drop into the area)
      const side = Math.abs(b.z) > 0.6 ? sign(b.z) : sign(b.z - g.z || g.diveDir || 1);
      b.vx = -ownGoalSide * (1.5 + rand() * 3); b.vz = side * (6 + rand() * 5); b.vy = spread ? 1.3 : 1.5 + rand() * 2.5;
      m.dbg.gkWide = (m.dbg.gkWide || 0) + 1;
    } else {
      b.vx = -b.vx * 0.33;
      b.vz = b.vz * 0.25 + sign(b.z - g.z) * (3.5 + rand() * 4);
      b.vy = spread ? 1.3 : 2.5 + rand() * 2;
    }
    b.kickKind = 'parry';
    b.lastTouch = g.id; b.lastTouchTeam = g.team; b.pass = null; b.shot = null;
    g.touchLock = 0.5;
    emit(m, { type: 'save', player: g.id, team: g.team, caught: false, kind: tip ? 'tip' : aerial ? 'punch' : spread ? 'spread' : 'parry', punch: aerial, dist: b.shotDist, reach: Math.round(hd * 100) / 100, dive, onTarget: saveOn });
  }
  return true;
}

function completePass(m, p) {
  const b = m.ball;
  if (b.pass && !b.pass.resolved) {
    b.pass.resolved = true; b.pass.ok = b.pass.team === p.team && b.pass.from !== p.id; b.pass.by = p.id;
    if (b.pass.team === p.team && b.pass.from !== p.id) { m.stats[p.team].passesOk++; if (b.pass.long) m.stats[p.team].longOk++; }
  }
}

function checkOffside(m, p) {
  const b = m.ball;
  if (b.pass && !b.pass.resolved && b.pass.team === p.team && b.pass.off && b.pass.off.includes(p.id)) {
    b.pass.resolved = true;
    m.stats[p.team].offsides++;
    emit(m, { type: 'whistle', reason: 'offside', player: p.id, team: p.team });
    callOffside(m, p);
    return true;
  }
  return false;
}

export function updateContacts(m) {
  const b = m.ball, ps = m.players, rand = m.rand;
  if (b.hold) return;
  gkContact(m, ps[0]); gkContact(m, ps[11]);
  if (b.hold) return;
  // hard-hit balls ricochet off bodies and legs (energy loss); the intended receiver and the kicker are exempt
  {
    const spd = Math.hypot(b.vx, b.vz);
    if (b.owner == null && spd > 13 && b.y < 1.9) {
      for (const p of ps) {
        if (p.off || p.role === 'GK' || p.touchLock > 0 || (b.pass && (b.pass.to === p.id || b.pass.team === p.team))) continue;
        const d = b.px != null ? distPointSeg(p.x, p.z, b.px, b.pz, b.x, b.z) : hdist(b, p);
        const R = b.shot && p.team !== b.shot.team && p.state === 'free' && m.time - b.shot.t > 0.06 ? 0.62 : 0.42; // a defender throws a leg at a shot
        if (d > R) continue;
        let nx = b.x - p.x, nz = b.z - p.z;
        if (b.px != null) {
          // Normal at entry to the body radius. The ball may already have passed
          // the player's centre by the end of this physics tick.
          const dx = b.x - b.px, dz = b.z - b.pz, step = Math.hypot(dx, dz);
          if (step > 1e-5) {
            const x0 = b.px - p.x, z0 = b.pz - p.z;
            const along = -(x0 * dx + z0 * dz) / step;
            const perp2 = Math.max(0, x0 * x0 + z0 * z0 - along * along);
            const t = clamp((along - Math.sqrt(Math.max(0, R * R - perp2))) / step, 0, 1);
            nx = x0 + dx * t; nz = z0 + dz * t;
          }
        }
        const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
        const vn = b.vx * nx + b.vz * nz;
        if (vn >= 0) continue;
        shotStopped(m, p); // (pass 21: a shot blocked on the line was on target)
        b.vx -= 1.35 * vn * nx; b.vz -= 1.35 * vn * nz;
        b.vx = b.vx * 0.7 + p.vx * 0.3; b.vz = b.vz * 0.7 + p.vz * 0.3; b.vy += 1 + m.rand() * 2.5;
        clearSpin(b); b.sx = (m.rand() - 0.5) * 20; b.sz = (m.rand() - 0.5) * 20;
        b.lastTouch = p.id; b.lastTouchTeam = p.team; b.kickKind = 'deflection'; b.pass = null;
        p.touchLock = 0.25;
        emit(m, { type: 'deflect', player: p.id, team: p.team, speed: spd });
        return;
      }
    }
  }
  if (b.owner == null && b.y > 1.35) {
    let closest = null, closestDist = Infinity;
    for (const p of ps) {
      if (p.off || p.touchLock > 0 || p.role === 'GK') continue;
      const rising = p.state === 'header' && p.headerPending;
      if (rising && (p.stateT < 0.21 || p.stateT > 0.31)) continue;
      if (!rising && p.state !== 'free') continue;
      if (b.y > (rising ? 2.48 : 1.94)) continue;
      const dist = hdist(b, p);
      if (dist < (rising ? 1.03 : 0.65) && dist < closestDist) { closest = p; closestDist = dist; }
    }
    if (closest) {
      // Aerial duel: an opponent up with him at the ball (within a stride of it, on his feet or in his jump) wins it
      // about as often as not - more often the defender in his own box, who only has to get something on it.
      let rival = null, rd = 1.55;
      for (const o of ps) {
        if (o.team === closest.team || o.off || o.role === 'GK' || o.touchLock > 0 || (o.state !== 'free' && !(o.state === 'header' && o.headerPending))) continue;
        const dd = hdist(b, o); if (dd < rd) { rd = dd; rival = o; }
      }
      if (rival && !(closest.cmd?.human) && !(rival.cmd?.human)) {
        const defending = m.dir[rival.team] * b.x + HL < 20 && Math.abs(b.z) < 22; // the rival is in his own box
        const pWin = clamp(0.52 - (rd - closestDist) * 0.22 + (strength(rival) - strength(closest)) * 0.6 + (defending ? 0.1 : Math.abs(b.x) < HL - 20 ? -0.2 : -0.04), 0.08, 0.8);
        if (rand() < pWin) { m.dbg.aerial = (m.dbg.aerial || 0) + 1; closest.touchLock = Math.max(closest.touchLock, 0.3); closest = rival; }
      }
      headBall(m, closest, closest.headerPending ? closest.headerIntent : undefined); return;
    }
    // Look ahead one take-off interval. The ball stays live during the jump and another
    // player can beat the jumper to it, so an early commitment can miss.
    const atHead = m.traj?.[6];
    if (atHead && atHead.y > 1.65 && atHead.y < 2.48 && atHead.vy < 2.0) {
      for (const p of ps) {
        if (p.off || p.role === 'GK' || p.touchLock > 0 || p.state !== 'free') continue;
        if (Math.hypot(p.x + p.vx * 0.22 - atHead.x, p.z + p.vz * 0.22 - atHead.z) > 0.9) continue;
        startHeader(p, p.cmd?.kick?.kind);
      }
    }
  }
  // control
  // A full-speed strike may hit a defender and rebound above. A first touch only
  // becomes possible after the shot loses pace.
  if (b.y > 1.05 || (b.shot && Math.hypot(b.vx, b.vz) > 11)) return;
  let best = null, bs = 1e9;
  for (const p of ps) {
    if (p.off || p.state !== 'free' || p.touchLock > 0) continue;
    let reach = b.owner == null && b.pass && b.pass.team !== p.team ? (b.pass.eased && m.time - b.pass.t < 0.35 ? 0.5 : b.pass.eased ? 0.8 : 0.95) : b.owner == null && b.pass && b.pass.to === p.id ? 1.2 : 0.85;
    if (b.owner == null && b.pass && !b.pass.resolved && b.pass.team === p.team && b.pass.to != null && p.id !== b.pass.to && p.id !== b.pass.from && ps[b.pass.to].state === 'free' && !ps[b.pass.to].off && (Math.hypot(b.vx, b.vz) > 3 || hdist(b, ps[b.pass.to]) < 6)) continue; // let it run to the target
    if (b.owner != null) {
      const o = ps[b.owner];
      if (o.id === p.id || o.team === p.team) continue;
      if (hdist(b, o) < 0.8 || o.protectT > 0) continue;
      reach = 0.45;
    }
    const d = b.px != null && Math.hypot(b.vx, b.vz) > 5 ? distPointSeg(p.x, p.z, b.px, b.pz, b.x, b.z) : hdist(b, p);
    if (d > reach) continue;
    const s = d + rand() * 0.15 - (b.pass && b.pass.to === p.id ? 0.3 : 0);
    if (s < bs) { bs = s; best = p; }
  }
  if (!best) return;
  const p = best;
  if (checkOffside(m, p)) return;
  // (pass 25) a loose ball contested by the touchline (within 6 m of it, an opponent of the man about to take it within 1.3 m of the
  // ball): 80% of the time the two come together and it goes out off one of them (either, 50/50 - the other side has the throw)
  if (b.owner == null && !b.shot && !(b.pass && !b.pass.resolved && b.pass.to === p.id && b.pass.team === p.team) && Math.abs(b.z) > HW - 6 && m.phase === 'play') {
    let rv = null, rd = 1.3; for (const o of ps) { if (o.off || o.team === p.team || o.role === 'GK' || o.state !== 'free') continue; const dd = hdist(b, o); if (dd < rd) { rd = dd; rv = o; } }
    if (rv && m.rand() < 0.8) {
      const off = m.rand() < 0.5 ? p : rv, out = sign(b.z), sp = 3 + m.rand() * 2.5;
      b.vz = out * sp; b.vx = b.vx * 0.3 + (m.rand() - 0.5) * 3; b.vy = 0.3 + m.rand() * 0.8; b.owner = null; b.pass = null; b.kickKind = 'deflection'; clearSpin(b);
      b.lastTouch = off.id; b.lastTouchTeam = off.team; p.touchLock = 0.3; rv.touchLock = 0.3;
      contactPose(m, p, 'shoulder_barge', 0.36); contactPose(m, rv, 'shoulder_brace', 0.38);
      m.dbg.tl50 = (m.dbg.tl50 || 0) + 1;
      emit(m, { type: 'deflect', player: off.id, team: off.team, speed: sp, contest: true, rival: (off === p ? rv : p).id });
      return;
    }
  }
  shotStopped(m, p);
  const prevOwner = b.owner != null ? ps[b.owner] : null;
  if (prevOwner) { prevOwner.touchLock = 0.3; m.dbg.poke = (m.dbg.poke || 0) + 1; }
  const rel = Math.hypot(b.vx - p.vx, b.vz - p.vz) + Math.abs(b.vy) * 0.5;
  const intended = b.pass && b.pass.to === p.id && b.pass.team === p.team;
  const q = 0.995 - clamp((rel - (intended ? 14 : 9)) / (intended ? 12 : 20), 0, 1) * 0.4 * (1.15 - p.skill) * (intended ? 0.5 : 1) - (nearestOpp(m, p, 1.2) ? 0.03 : 0) - (!intended && hdist(b, p) > 1.0 ? 0.1 : 0) - (b.pass && b.pass.driven && b.pass.team === p.team ? 0.12 : 0);
  // a pass struck straight into an opponent a stride away is a block, not a clean interception
  const blocked = b.pass && b.pass.team !== p.team && m.time - b.pass.t < 0.22 && rel > 7;
  const wonIt = b.lastTouchTeam != null && b.lastTouchTeam !== p.team; // taken off the other side (interception, loose ball, poke)
  completePass(m, p);
  b.lastTouch = p.id; b.lastTouchTeam = p.team;
  m.dbg.touch = (m.dbg.touch || 0) + 1;
  // An opponent who cuts out a firm pass at a stretch often only gets something on it: the ball skids on off his
  // boot or shin (into touch, behind, or loose) instead of sticking - the more so the harder it was hit.
  const cutOut = !blocked && b.owner == null && b.pass && b.pass.team !== p.team && !(p.cmd?.human) && rel > 8;
  if (cutOut && rand() < clamp((rel - 8) / 16, 0, 0.5) + (hdist(b, p) > 0.6 ? 0.12 : 0) + (Math.abs(b.z) > HW - 9 ? 0.2 : 0)) { // (pass 22: near the touchline more often only a touch - out of play)
    const sp0 = Math.hypot(b.vx, b.vz), wideSide = Math.abs(b.z) > HW - 9 ? sign(b.z) * sign(b.vx || 1) : 0; // near the line it usually runs out
    const a0 = Math.atan2(b.vz, b.vx) + (wideSide && rand() < 0.75 ? wideSide : rand() < 0.5 ? -1 : 1) * (0.25 + rand() * 0.7), keep = 0.4 + rand() * 0.25;
    b.vx = Math.cos(a0) * sp0 * keep; b.vz = Math.sin(a0) * sp0 * keep; b.vy = 0.5 + rand() * 2.5; b.owner = null; b.pass = null; b.kickKind = 'deflection';
    clearSpin(b); p.touchLock = 0.3;
    emit(m, { type: 'deflect', player: p.id, team: p.team, speed: sp0 * keep });
    return;
  }
  if (rand() > (blocked ? 0.2 : q)) {
    m.dbg.bad = (m.dbg.bad || 0) + 1;
    const a = rand() * Math.PI * 2;
    b.vx = b.vx * 0.2 + Math.cos(a) * 2.2 + p.vx * 0.4; b.vz = b.vz * 0.2 + Math.sin(a) * 2.2 + p.vz * 0.4;
    b.vy = Math.max(0, b.vy * 0.2); b.owner = null; b.pass = null; p.touchLock = 0.25;
    return;
  }
  b.owner = p.id; b.pass = null; b.shot = null;
  b.vx = p.vx + (b.vx - p.vx) * 0.12; b.vz = p.vz + (b.vz - p.vz) * 0.12; b.vy = 0; b.y = BALL_R;
  b.kickKind = null;
  { // cushion: the ball is brought to the feet
    const ox = b.x - p.x, oz = b.z - p.z, od = Math.hypot(ox, oz);
    if (od > 0.7) { b.x = p.x + (ox / od) * 0.7; b.z = p.z + (oz / od) * 0.7; }
  }
  p.holdT = 0; p.touchCd = 0.1;
  { const no = nearestOpp(m, p, 9); p.rcvNear = no ? no.d : 9; }
  if (wonIt) p.protectT = Math.max(p.protectT || 0, m.human[p.team] ? 0.7 : 0.35); // the man who has just nicked it gets a moment before it can be nicked straight back (shorter for a CPU player, so the user can still press him)
  if (rel > 5) p.recv = 0.3;
}

export function startHeader(p, intent) {
  p.state = 'header'; p.stateT = 0; p.stateDur = 0.58;
  p.headerPending = true; p.headerIntent = intent;
  restartAnim(p, 'header');
}

export function headBall(m, p, intent) {
  const b = m.ball, d = m.dir[p.team], rand = m.rand;
  if (checkOffside(m, p)) return;
  shotStopped(m, p);
  completePass(m, p);
  let vx, vz, vy;
  const inp = p.cmd && p.cmd.human ? p.cmd : null;
  const gx = d * HL;
  const dGoal = Math.hypot(gx - p.x, p.z);
  let headShot = false, headErr = 0;
  let ux = d, uz = 0, v = 9 + rand() * 4;
  vy = 3 + rand() * 2;
  if (intent !== 'shoot' && inp && Math.hypot(inp.rawX, inp.rawZ) > 0.3) {
    const mg = Math.hypot(inp.rawX, inp.rawZ); ux = inp.rawX / mg; uz = inp.rawZ / mg;
    const q = pickTarget(m, p, ux, uz, 'pass', 0.5);
    if (q) { ux = q.x - p.x; uz = q.z - p.z; const l = Math.hypot(ux, uz); ux /= l; uz /= l; v = clamp(l * 0.5 + 5, 6, 14); vy = 1.2 + rand() * 1.3; }
  } else if (intent === 'shoot' || (intent == null && dGoal < 13.5 && (dGoal < 7 || Math.abs(p.z) < 10))) {
    // A header at goal: 10-16 m/s (REALISM 4), directed down or up, and far less accurate than a struck ball -
    // worse again when an opponent is up with him. Beyond ~13 m a header is a knock-down, not a shot.
    const zt = (m.players[(1 - p.team) * 11].z > 0 ? -1 : 1) * (1 + rand() * 2.2);
    const no = nearestOpp(m, p), contested = !!no && no.d < 1.4, inSp = Math.hypot(b.vx, b.vz);
    ux = gx - p.x; uz = zt - p.z; const l = Math.hypot(ux, uz); ux /= l; uz /= l;
    v = (9.5 + rand() * 4 + Math.min(inSp, 20) * 0.12) * (contested ? 0.9 : 1);
    const tF = l / v, ht = rand() < 0.55 ? 0.2 + rand() * 0.8 : 1.2 + rand() * 1.1;
    vy = (ht - b.y + 0.5 * G * tF * tF) / tF + rand.gauss() * (1.1 + (contested ? 0.9 : 0));
    headErr = (0.09 + (contested ? 0.09 : 0) + 0.006 * dGoal + (1.2 - p.skill) * 0.08) * (inp && m.opts.assist === 'assisted' ? 0.6 : 1);
    headShot = true;
  } else {
    const q = pickTarget(m, p, d, 0, 'pass', 0.5);
    if (q) { ux = q.x - p.x; uz = q.z - p.z; const l = Math.hypot(ux, uz); ux /= l; uz /= l; v = clamp(l * 0.5 + 5, 6, 14); vy = 1.2 + rand() * 1.3; }
    else vy = 2 + rand();
    // Defending header: in his own box with a man on him he often just gets it away - behind for a corner -
    // and one won near the touchline regularly goes out for a throw.
    if (!inp) { const uOwn = d * p.x + HL, no2 = nearestOpp(m, p);
      if (uOwn < 13 && Math.abs(p.z) < 16 && no2 && no2.d < 2.2 && rand() < 0.4) { ux = -d * 0.75; uz = sign(p.z || rand() - 0.5) * 0.66; v = 8 + rand() * 4; vy = 3 + rand() * 2; }
      else if (Math.abs(p.z) > HW - 8 && no2 && no2.d < 3 && rand() < 0.45) { ux = d * 0.45; uz = sign(p.z) * 0.9; v = 8 + rand() * 4; vy = 2.5 + rand() * 2; } }
  }
  let a = Math.atan2(uz, ux) + rand.gauss() * (0.12 * (1.2 - p.skill) + headErr);
  // The ball is redirected off the forehead: it leaves within ~100 deg of the way he is facing (a glance beyond
  // ~60 deg loses pace), and his body follows the header round by a part-turn instead of snapping to it.
  const face0 = p.facing, da = angDiff(a, face0);
  if (Math.abs(da) > 1.75) a = face0 + sign(da) * 1.75;
  if (Math.abs(da) > 1.05) v *= 0.85;
  vx = Math.cos(a) * v; vz = Math.sin(a) * v;
  b.vx = vx; b.vz = vz; b.vy = vy; b.owner = null; clearSpin(b); b.pass = null; b.shot = null;
  b.lastTouch = p.id; b.lastTouchTeam = p.team; b.kickKind = 'header';
  if (headShot) registerShot(m, p, b);
  p.state = 'header'; p.stateT = 0.22; p.stateDur = 0.58; p.touchLock = 0.43; p.headerPending = false;
  p.facing = face0 + clamp(angDiff(a, face0), -0.6, 0.6);
  restartAnim(p, 'header'); p.animT = p.stateT;
  emit(m, { type: 'kick', player: p.id, team: p.team, kind: 'header', speed: Math.hypot(vx, vy, vz), ...(headShot ? { shot: true } : {}) }); // (pass 21: a header at goal is a shot in the stats; no 'shot' event is sent for it)
}

// ---- GK shot prediction (cached per tick)
export function shotThreat(m, g) {
  const b = m.ball;
  const ownX = -m.dir[g.team] * HL;
  const sp = Math.hypot(b.vx, b.vz);
  if (b.owner != null || sp < 6 || b.vx * Math.sign(ownX) < 3) return null;
  if (!m.traj) m.traj = predictBall(b, 66, 1 / 30);
  const tr = m.traj;
  let prev = { t: 0, x: b.x, y: b.y, z: b.z };
  for (const s of tr) {
    if ((s.x - g.x) * Math.sign(ownX) >= 0 && (prev.x - g.x) * Math.sign(ownX) < 0) {
      // crosses GK plane
      const f = (g.x - prev.x) / (s.x - prev.x || 1e-6);
      return { t: prev.t + f * (s.t - prev.t), z: prev.z + f * (s.z - prev.z), y: prev.y + f * (s.y - prev.y) };
    }
    prev = s;
  }
  return null;
}
export { distPointSeg, BOX_DEPTH, BOX_HALF_W, GW, GH };
