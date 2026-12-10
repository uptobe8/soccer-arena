// Player entities, locomotion and animation selection.
import { SLOTS, NUMS, HL, HW } from './constants.js';
import { clamp, angDiff } from './util.js';

export const JOG = 5.5, SPRINT = 8.4;

export function createPlayers(rand) {
  const ps = [];
  for (let team = 0; team < 2; team++) {
    for (let slot = 0; slot < 11; slot++) {
      ps.push(createPlayer(team, slot, rand));
    }
  }
  return ps;
}

export function createPlayer(team, slot, rand) {
  const [role] = SLOTS[slot];
  return {
    id: team * 11 + slot, team, slot, num: NUMS[slot], role,
    x: 0, z: 0, vx: 0, vz: 0, facing: team === 0 ? 0 : Math.PI,
    anim: role === 'GK' ? 'gk_idle' : 'idle', animT: 0,
    stamina: 1, tired: false,
    speedMul: 0.95 + rand() * 0.1, skill: 0.72 + rand() * 0.22,
    state: 'free', stateT: 0, stateDur: 0, kick: null,
    touchLock: 0, touchCd: 0, protectT: 0, skillT: 0, tackleCd: 0, thinkT: rand() * 0.3,
    plan: null, holdT: 0, foot: rand() < 0.75 ? 1 : -1, runUntil: 0, runX: 0, runZ: 0, callUntil: 0, shield: false, jockey: false, skillCd: 0, oneTwoRun: 0, oneTwoTo: null, oneTwoUntil: 0, skillDrag: 0, lapseT: 0, drib: 0.6 + rand() * 0.35, touchDist: 0, touchAge: 0, slowT: 0, turnLock: 0, stunT: 0, heavy: false, cards: 0, off: false, foulCount: 0, kickCd: 0, tkCx: 0, tkCz: 0, tkVx: 0, tkVz: 0, diveDir: 0, diveY: 1, tackled: false, extra: 0, recv: 0,
    cmd: null,
  };
}

// yaw-rate cap (rad/s) vs speed: 700deg/s standing, 250 jog, 160 run, 75 sprint
function yawRate(v) {
  const pts = [[0, 12.2], [1.5, 6.3], [3, 4.4], [5.5, 2.8], [8, 1.3]];
  if (v >= 8) return 1.3;
  for (let i = 1; i < pts.length; i++) if (v <= pts[i][0]) { const [a, ya] = pts[i - 1], [b2, yb] = pts[i]; return ya + (yb - ya) * (v - a) / (b2 - a); }
  return 1.3;
}

export function setAnim(p, name) {
  if (p.anim !== name) { p.anim = name; p.animT = 0; }
}
export function restartAnim(p, name) { p.anim = name; p.animT = 0; }

// Locomotion: accelerate toward desired velocity, limited turning and braking.
export function locomote(p, dx, dz, sprint, dt, opts = {}) {
  const inputLength = Math.hypot(dx, dz), mag = Math.min(1, inputLength);
  const cap = opts.cap ?? 1;
  const sMax = SPRINT * p.speedMul * (0.82 + 0.18 * clamp(p.stamina / 0.3, 0, 1));
  const jMax = JOG * p.speedMul;
  const sprinting = sprint && !p.tired && mag > 0.3;
  const top = (sprinting ? sMax : jMax) * cap;
  let wantX = 0, wantZ = 0;
  const speed = Math.hypot(p.vx, p.vz);
  const agility = opts.carrying ? clamp(.76 + .34 * (p.drib ?? .82), .88, 1.12) : 1;
  let alignment = 1;
  if (mag > 0.05) {
    const ux = dx / inputLength, uz = dz / inputLength, ang = Math.atan2(uz, ux);
    alignment = speed > .15 ? clamp((p.vx*ux + p.vz*uz)/speed, -1, 1) : 1;
    const diff = angDiff(ang, p.facing);
    if (!opts.noTurn) {
      // When the runner plants to reverse, the hips can swivel as speed drops.
      const plant = !sprinting ? Math.max(0, 1 - alignment) * .32 : 0;
      const tr = yawRate(speed) * (1 + plant) * agility * dt;
      p.facing += clamp(diff, -tr, tr);
    }
    const turnLoad = opts.noTurn ? 0 : clamp((speed - 1.2) / 4, 0, 1);
    const sp = top * mag * (1 - turnLoad * .58 * (1 - Math.max(0, Math.cos(diff))));
    wantX = ux * sp; wantZ = uz * sp;
  }
  let ddx = wantX - p.vx, ddz = wantZ - p.vz;
  const dl = Math.hypot(ddx, ddz);
  const wantSp = Math.hypot(wantX, wantZ);
  // Braking, planting and pushing off are different jobs. Retain momentum at full
  // sprint, but let a planted player accelerate out of a small-space change of direction.
  const launch = speed < 3 ? 8.0 - .5 * speed : speed < 6 ? 5.7 : 3.0;
  const planted = speed > .6 && alignment < .78;
  const braking = mag <= .05 || wantSp + .05 < speed;
  // a jogging player plants and pushes off the other way in ~0.65 s; a sprinter needs longer
  let rate = planted ? (sprinting ? 8.6 : alignment < -0.2 || speed < 3.2 ? (opts.carrying ? 18.5 : 22) : 11.1) : braking ? (speed > 6 ? 8.0 : 9.6) : launch;
  rate *= agility;
  const acc = rate * dt * (opts.fastAccel ? 1.35 : 1);
  if (dl > acc) { ddx *= acc / dl; ddz *= acc / dl; }
  p.vx += ddx; p.vz += ddz;
  if (!opts.noTurn && mag <= 0.05 && speed > 1) p.facing += clamp(angDiff(Math.atan2(p.vz, p.vx), p.facing), -4 * dt, 4 * dt);
  // stamina
  const sp2 = Math.hypot(p.vx, p.vz);
  if (sprinting && sp2 > 5.5) p.stamina -= 0.075 * dt;
  else p.stamina += (sp2 < 1 ? 0.07 : 0.035) * dt;
  p.stamina = clamp(p.stamina, 0, 1);
  if (p.stamina < 0.03) p.tired = true; else if (p.stamina > 0.18) p.tired = false;
  p.x += p.vx * dt; p.z += p.vz * dt;
  p.x = clamp(p.x, -HL - 5, HL + 5); p.z = clamp(p.z, -HW - 4, HW + 4);
}

export function chooseLocoAnim(p) {
  const sp = Math.hypot(p.vx, p.vz);
  if (p.role === 'GK' && sp < 0.5) return 'gk_idle';
  if (sp < 0.4) return 'idle';
  if (sp < 2.6) return 'walk';
  if (sp < 5.3) return 'jog';
  return 'sprint';
}

export function separatePlayers(ps, match) {
  for (let i = 0; i < ps.length; i++) {
    const a = ps[i];
    for (let j = i + 1; j < ps.length; j++) {
      const b = ps[j];
      const dx = b.x - a.x, dz = b.z - a.z;
      const d2 = dx * dx + dz * dz;
      if (d2 >= 0.49) continue;
      if (a.inWall && b.inWall && d2 >= 0.25) continue; // a wall stands shoulder to shoulder
      const d = Math.sqrt(d2), push = (0.7 - d) * 0.5;
      const nx = d > 1e-6 ? dx / d : 1, nz = d > 1e-6 ? dz / d : 0;
      const wa = a.state === 'slide' ? 0.2 : 1, wb = b.state === 'slide' ? 0.2 : 1;
      a.x -= nx * push * wa; a.z -= nz * push * wa;
      b.x += nx * push * wb; b.z += nz * push * wb;
      if (!match || a.team === b.team || a.state !== 'free' || b.state !== 'free') continue;
      const closing = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
      if (closing < 4.5 || a.vx * b.vx + a.vz * b.vz >= -2) continue;
      // Stop the component of a head-on run that would carry either body through
      // the other. Both retain their sideways momentum and can run past.
      const massA = 65 + (a.attributes?.strength ?? 70) * 0.25;
      const massB = 65 + (b.attributes?.strength ?? 70) * 0.25;
      const dvA = closing * massB / (massA + massB), dvB = closing - dvA;
      a.vx -= nx * dvA; a.vz -= nz * dvA; b.vx += nx * dvB; b.vz += nz * dvB;
      if (a.duelCool > match.time || b.duelCool > match.time) continue;
      for (const p of [a, b]) {
        p.duelAnim = 'stumble'; p.duelUntil = match.time + 0.30; p.duelCool = match.time + 0.65;
        restartAnim(p, 'stumble');
      }
      const side = -Math.sin(a.facing) * dx + Math.cos(a.facing) * dz < 0 ? -1 : 1;
      match.evSink.push({ type: 'duel', kind: 'collision', player: a.id, victim: b.id, side });
    }
  }
}
