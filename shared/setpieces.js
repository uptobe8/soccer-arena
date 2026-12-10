// The restart cursor is relative to the taker's view. The server owns its position and the delivery.
import { HL, HW, PITCH, BOX_DEPTH, BOX_HALF_W } from './constants.js';
import { BALL_R, createBall, G, setTopspin, solveLobSim, stepBallPhysics } from './ball.js';
import { clamp, r2 } from './util.js';

export function deliveryKind(r, button) {
  if (r.penalty) return 'shoot';
  if (button === 'pass' || button === 'through') return 'pass';
  if (button === 'lob' || r.type === 'corner' || r.indirect) return 'lob';
  if (button === 'shoot') return 'shoot';
  return Math.hypot(r.dir * HL - r.x, r.z) < 34 ? 'shoot' : 'lob';
}

export function deliveryTarget(r, kind) {
  const { side, depth } = r.aim;
  const gx = r.dir * HL;
  if (kind === 'shoot') {
    return { x: gx, z: r.dir * side * (PITCH.goalWidth / 2 + 0.55), y: clamp(1.15 + depth * 1.48, BALL_R, 2.72) };
  }
  const corner = r.type === 'corner';
  const dx = gx - r.x, dz = -r.z, dist = Math.hypot(dx, dz) || 1;
  const ground = kind === 'pass';
  const forward = Math.min(ground ? 12 : 24, Math.max(6, dist - 5));
  const tx = corner ? gx - r.dir * 9 : r.x + dx / dist * forward;
  const tz = corner ? (ground ? Math.sign(r.z) * 24 : 0) : r.z + dz / dist * forward;
  const fx = tx - r.x, fz = tz - r.z, len = Math.hypot(fx, fz) || 1;
  const across = side * (corner ? 12 : 17), along = depth * (corner ? 13 : ground ? 24 : 18);
  return {
    x: clamp(tx + (fx * along - fz * across) / len, -HL + 0.8, HL - 0.8),
    z: clamp(tz + (fz * along + fx * across) / len, -HW + 0.8, HW - 0.8),
    y: BALL_R,
  };
}

export function wallPosition(r, index) {
  const dx = r.dir * HL - r.x, dz = -r.z, len = Math.hypot(dx, dz) || 1;
  const offset = r.wallShift + (index - (r.wall.length - 1) / 2) * 0.56; // shoulder to shoulder
  return { x: clamp(r.x + (dx * 9.5 - dz * offset) / len, -HL + 0.2, HL - 0.2), z: r.z + (dz * 9.5 + dx * offset) / len };
}

function place(p, x, z, facing) {
  p.x = x; p.z = z; p.facing = facing; p.vx = p.vz = 0;
  p.kick = null; p.kickCd = 0; p.touchLock = 0; p.reactAt = null; p.dived = false;
  if (p.state === 'fall') return;
  p.state = 'free'; p.stateT = 0;
  if (p.anim === 'stumble' || p.anim === 'shirt_pull') return;
  p.duelUntil = 0;
  p.anim = p.role === 'GK' ? 'gk_idle' : 'idle'; p.animT = 0;
}

// The 9.15 m rule at a free kick or corner (pass 19): a defending player inside the distance is put on the 9.15 m arc (rotated round
// it to stay on the pitch near a line), keeping the wall and the marked-up corner positions. Applied when the kick is awarded and
// every tick until it is taken, so nobody stands at the ball and wins it straight from the restart.
export const SET_DISTANCE = 9.15;
export function holdDistance(m, r, p, initial) {
  if (!r || r.kicked || r.penalty || p.off || p.team === r.team) return;
  if (r.type === 'goalkick') { // opponents stay outside the penalty area until the ball is in play
    const d = m.dir[r.team], u = d * p.x + HL;
    if (u >= BOX_DEPTH + 0.3 || Math.abs(p.z) >= BOX_HALF_W + 0.3) return;
    const toFront = BOX_DEPTH + 0.4 - u, toSide = BOX_HALF_W + 0.4 - Math.abs(p.z);
    const step = initial ? 99 : 0.2; // (eased out over a few frames, not teleported)
    if (toFront <= toSide) p.x += d * Math.min(step, toFront); else p.z += Math.sign(p.z || 1) * Math.min(step, toSide);
    if ((toFront <= toSide ? d * p.vx : Math.sign(p.z || 1) * p.vz) < 0) { if (toFront <= toSide) p.vx = 0; else p.vz = 0; }
    return;
  }
  if ((r.type !== 'freekick' && r.type !== 'corner')) return;
  if (r.wall?.includes(p.id) || r.cornerSpots?.[p.id]) return;
  const dx = p.x - r.x, dz = p.z - r.z, d = Math.hypot(dx, dz);
  if (d >= SET_DISTANCE) return;
  const a0 = d > 0.05 ? Math.atan2(dz, dx) : Math.atan2(-r.z, -r.x);
  for (let k = 0; k <= 18; k++) for (const sg of k ? [1, -1] : [1]) {
    const a = a0 + sg * k * 0.17, x = r.x + Math.cos(a) * (SET_DISTANCE + 0.05), z = r.z + Math.sin(a) * (SET_DISTANCE + 0.05);
    if (Math.abs(x) > HL - 0.3 || Math.abs(z) > HW - 0.3) continue;
    if (initial) place(p, x, z, Math.atan2(r.z - z, r.x - x)); else { p.x = x; p.z = z; const vr = (p.vx * Math.cos(a) + p.vz * Math.sin(a)); if (vr < 0) { p.vx -= vr * Math.cos(a); p.vz -= vr * Math.sin(a); } }
    return;
  }
}

export function prepareRestart(m, r) {
  if (r.type !== 'corner' && r.type !== 'freekick') return;
  r.dir = m.dir[r.team]; r.aim = { side: 0, depth: 0 }; r.lastInput = m.time;
  // (pass 28) the client holds ~1.25 s on the foul before the set-piece camera: the human side's free kick (always after a foul /
  // offside / handball) starts its idle auto-take clock 1.3 s after the whistle, so the user still gets the full 4 s to aim
  if (r.type === 'freekick' && m.human[r.team]) r.lastInput = m.time + 1.3;
  r.wall = []; r.wallShift = 0; r.keeperZ = 0; r.dive = 0;
  const goalX = r.dir * HL;
  const goalDistance = Math.hypot(goalX - r.x, r.z);
  if (r.type === 'freekick' && !r.penalty && goalDistance < 36 && (goalDistance < 31 || Math.abs(r.z) < 14)) { // (pass 19: also a central kick 31-36 m out, with two men)
    const candidates = m.players.filter(p => p.team !== r.team && !p.off && p.role !== 'GK');
    candidates.sort((a, b) => Math.hypot(a.x - r.x, a.z - r.z) - Math.hypot(b.x - r.x, b.z - r.z));
    r.wall = candidates.slice(0, goalDistance < 27 ? 4 : goalDistance < 31 ? 3 : 2).map(p => p.id);
    r.minDelay = Math.max(r.minDelay || 0, 3.2); // a kick at goal with a wall is a set moment: taker and wall are seen standing before it is struck
    r.wall.forEach((id, i) => {
      const spot = wallPosition(r, i);
      place(m.players[id], spot.x, spot.z, Math.atan2(r.z - spot.z, r.x - spot.x));
    });
  }
  if (r.type === 'corner') {
    const side = Math.sign(r.z) || 1;
    // Near post, the penalty spot, far post and the short option each have a runner.
    const zones = [[5.5, side * 4], [11, 0], [7, -side * 6], [9, side * 24]];
    const runners = m.players.filter(p => p.team === r.team && p.id !== r.taker && !p.off && (p.role === 'FW' || p.role === 'MF'));
    runners.sort((a, b) => (b.role === 'FW') - (a.role === 'FW') || a.id - b.id);
    const markers = m.players.filter(p => p.team !== r.team && p.role === 'DF' && !p.off);
    r.cornerSpots = {};
    for (let i = 0; i < Math.min(zones.length, runners.length); i++) {
      const [depth, z] = zones[i], x = goalX - r.dir * depth;
      const runner = runners[i];
      place(runner, x, z, Math.atan2(r.z - z, r.x - x));
      r.cornerSpots[runner.id] = { x, z };
      const marker = markers[i];
      if (marker) {
        const mx = x + r.dir * 1.2, mz = z + side * 0.55;
        place(marker, mx, mz, Math.atan2(r.z - mz, r.x - mx));
        r.cornerSpots[marker.id] = { x: mx, z: mz };
      }
    }
  }
  if (r.penalty) {
    for (const p of m.players) {
      if (p.off || p.id === r.taker) continue;
      if (p.team !== r.team && p.role === 'GK') {
        place(p, goalX - r.dir * 0.07, 0, r.dir > 0 ? Math.PI : 0);
      } else if ((r.dir * p.x > HL - 18 && Math.abs(p.z) < 21) || Math.hypot(p.x - r.x, p.z - r.z) < 9.5) {
        const depth = 20.5 + (p.slot % 2) * 1.3 + (p.team === r.team ? 2.5 : 0);
        place(p, goalX - r.dir * depth, (p.slot - 5) * 2.6, r.dir > 0 ? 0 : Math.PI);
      }
    }
  }
  for (const p of m.players) holdDistance(m, r, p, true);
  const t = deliveryTarget(r, deliveryKind(r));
  const a = Math.atan2(t.z - r.z, t.x - r.x);
  // The taker stands at the top of his run-up: a few strides behind the ball, about 30 degrees off the
  // kick line on the side of his striking foot. The kick itself is a run-up of about a second (startKick).
  const tk = m.players[r.taker], back = r.type === 'corner' ? 2.3 : 2.7, off = a + (tk.foot > 0 ? 1 : -1) * 0.52;
  r.spot = { x: r.x - Math.cos(off) * back, z: r.z - Math.sin(off) * back };
  place(tk, r.spot.x, r.spot.z, Math.atan2(r.z - r.spot.z, r.x - r.spot.x));
}

// Input axes are encoded in the existing world-space movement fields. Aim stays put when released.
export function steerRestart(m, inputs, dt) {
  const r = m.restart;
  if (!r?.aim || r.kicked) return;
  const attacking = m.human[r.team] && inputs[r.team];
  if (attacking && m.players[r.taker].state !== 'kick' && !r.humanTimeout) {
    const sx = clamp((attacking.moveZ || 0) * r.dir, -1, 1);
    const sy = clamp((attacking.moveX || 0) * r.dir, -1, 1);
    r.aim.side = clamp(r.aim.side + sx * 0.95 * dt, -1, 1);
    r.aim.depth = clamp(r.aim.depth + sy * 0.95 * dt, -1, 1);
    if (Math.abs(sx) + Math.abs(sy) > 0.12 || attacking.charging || attacking.pass || attacking.lob || attacking.shoot) r.lastInput = m.time;
  }
  const defending = m.human[1 - r.team] && inputs[1 - r.team];
  if (!defending) return;
  const across = clamp(defending.moveZ || 0, -1, 1);
  if (r.penalty) {
    if (r.dive) return;
    if (Math.abs(across) > 0.2) r.lastKeeperSide = Math.sign(across);
    r.keeperZ = clamp(r.keeperZ + across * 2.9 * dt, -2.5, 2.5);
    if (defending.tackle || defending.slide) r.dive = r.lastKeeperSide || Math.sign(r.keeperZ) || r.dir;
  } else if (r.wall.length) {
    r.wallShift = clamp(r.wallShift + across * r.dir * 2.1 * dt, -2.4, 2.4);
  }
}

export function restartCommand(m, p, cmd) {
  const r = m.restart;
  if (!r) return;
  if (!r.aim) {
    // throw-in / goal kick: the taker walks to the ball by himself; the user only chooses the delivery
    if (p.id === r.taker && r.type === 'kickoff') { if (p.state === 'free') { cmd.dx = cmd.dz = 0; cmd.sprint = false; cmd.tackle = 0; cmd.skill = false; } } // the taker stays on the ball
    else if (p.id === r.taker && !r.kicked && p.state === 'free') {
      const sp = r.type === 'goalkick' && r.spot ? r.spot : m.ball;
      const dx = sp.x - p.x, dz = sp.z - p.z, dist = Math.hypot(dx, dz);
      if (dist > (sp === m.ball ? 1.1 : 0.35)) { cmd.dx = dx / dist; cmd.dz = dz / dist; cmd.sprint = dist > (r.type === 'throwin' ? 1.8 : 6); } else { cmd.dx = cmd.dz = 0; cmd.sprint = false; } // (pass 22: a throw-in taker sprints to the ball)
      cmd.tackle = 0; cmd.skill = false;
    }
    return;
  }
  if (p.id === r.taker) {
    cmd.dx = cmd.dz = 0; cmd.sprint = false; cmd.skill = false; cmd.tackle = 0;
    if (p.state === 'free') { // he looks at the ball he is about to strike; the aim is shown by the cursor, not by spinning the taker
      const want = Math.atan2(m.ball.z - p.z, m.ball.x - p.x); let df = want - p.facing;
      while (df > Math.PI) df -= 2 * Math.PI; while (df < -Math.PI) df += 2 * Math.PI;
      p.facing += clamp(df, -0.06, 0.06);
      // knocked off the top of his run-up (an opponent was standing on it at the whistle): he steps back onto it,
      // otherwise the ball can end up out of his kicking range and the restart is never taken
      if (r.spot && !r.kicked) { const dx = r.spot.x - p.x, dz = r.spot.z - p.z, dist = Math.hypot(dx, dz); if (dist > 0.3) { const k = Math.min(1, dist) * 0.6 / dist; cmd.dx = dx * k; cmd.dz = dz * k; } }
    }
  }
}

export function commitPenaltyDive(m, r) {
  if (!r?.penalty || !m.human[1 - r.team]) return;
  const p = m.players[(1 - r.team) * 11];
  if (p.off || p.state !== 'free') return;
  p.penaltyFacedAt = m.time;
  if (!r.dive) return;
  p.state = 'dive'; p.stateT = 0; p.stateDur = 0.9; p.dived = true;
  p.vx = 0; p.vz = r.dive * 5.2; p.diveDir = r.dive; p.diveY = 1.2;
  p.facing = r.dir > 0 ? Math.PI : 0;
}

export function restartSnapshot(r) {
  if (!r.aim) return {};
  return {
    dir: r.dir, aim: { side: r2(r.aim.side), depth: r2(r.aim.depth) },
    wallCount: r.wall.length, wall: [...r.wall], dive: r.dive, humanTimeout: !!r.humanTimeout,
    ...(r.delivery ? { delivery: r.delivery } : {}),
  };
}

// Solve the vertical component against the game's actual ball flight, including drag and dip.
// The trial starts at midfield so a post cannot deflect the trial ball.
function shotLift(distance, speed, height, top) {
  const t = distance / (speed * 0.87);
  let vy = (height - BALL_R) / t + G * t * 0.5;
  for (let j = 0; j < 4; j++) {
    const b = createBall();
    b.x = -HL + 3; const end = b.x + Math.min(distance, 99);
    b.vx = speed; b.vy = vy; setTopspin(b, 1, 0, top);
    let elapsed = 0;
    while (b.x < end && b.vx > 1 && elapsed < 5) {
      const dt = Math.min(1 / 40, (end - b.x) / b.vx);
      if (dt < 0.0001) break;
      stepBallPhysics(b, dt); elapsed += dt;
      if (b.y < BALL_R + 0.01 && b.vy <= 0.2 && elapsed > 0.2) break;
    }
    const miss = height - b.y;
    if (Math.abs(miss) < 0.035 || elapsed < 0.1) break;
    vy = clamp(vy + miss / elapsed, 0, 20);
  }
  return vy;
}

export function deliveryVelocity(r, target, kind, power) {
  const dx = target.x - r.x, dz = target.z - r.z, distance = Math.max(0.1, Math.hypot(dx, dz));
  const ux = dx / distance, uz = dz / distance;
  let horizontal, vy, top;
  if (kind === 'shoot') {
    horizontal = (r.penalty ? 16 : 13.3) + power * 15;
    top = (r.penalty ? 0.025 : 0.145) * horizontal / BALL_R;
    vy = shotLift(distance, horizontal, target.y, top);
  } else if (kind === 'lob') {
    const angle = 0.82 - 0.35 * power;
    const speed = solveLobSim(distance, angle, 14 + 17 * power, 0.13);
    horizontal = speed * Math.cos(angle); vy = speed * Math.sin(angle); top = -0.13 * speed / BALL_R;
  } else {
    horizontal = Math.min(25, 5 + 0.32 * distance + 10 * power);
    vy = 0; top = horizontal / BALL_R;
  }
  return { vx: ux * horizontal, vz: uz * horizontal, vy, top };
}

// Do not reveal the striker's cursor or the keeper's dive choice to the opponent before contact.
export function teamRestartSnapshot(s, team) {
  const r = s.setPiece;
  if (!r?.aim) return s;
  const setPiece = team === r.team ? { ...r, dive: 0 } : { ...r, aim: { side: 0, depth: 0 }, delivery: undefined };
  return { ...s, setPiece };
}
