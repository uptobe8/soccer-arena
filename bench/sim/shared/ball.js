// Ball physics: full 3D spin, Magnus, drag crisis, knuckle, spin-coupled bounce, skid-to-roll,
// sub-stepped integration with posts / crossbar / net.
import { PITCH } from './constants.js';

export const BALL_R = 0.11, BALL_M = 0.43, G = 9.81;
const HL = PITCH.length / 2, GW = PITCH.goalWidth / 2, GH = PITCH.goalHeight;
const NET_DEPTH = 2.2, POST_R = 0.06;
const MAGNUS_K = 0.053, CL_MAX = 0.28, CL_GAIN = 0.85;

export function createBall() {
  return {
    x: 0, y: BALL_R, z: 0, vx: 0, vy: 0, vz: 0,
    spin: 0, sx: 0, sz: 0, // spin vector (rad/s): x = sx, y (vertical, side-spin) = spin, z = sz
    kt: 0, kp1: 0.4, kp2: 1.9,
    owner: null, hold: false, inNet: false,
    lastTouch: null, lastTouchTeam: null, pass: null, kickKind: null,
  };
}

// rolling resistance: ~50 m from a 20 m/s ground pass, ~21 m from 10 m/s
export function rollDecel(sp) { return 0.9 + 0.25 * sp; }

// topspin amount t (rad/s, + = topspin) about the horizontal axis perpendicular to direction (ux,uz)
export function setTopspin(b, ux, uz, t) { b.sx = t * uz; b.sz = -t * ux; }

function collidePosts(b, ev) {
  const rr = BALL_R + POST_R;
  for (const sx of [-1, 1]) {
    const gx = sx * HL;
    for (const sz of [-1, 1]) {
      const dx = b.x - gx, dz = b.z - sz * GW;
      const d = Math.hypot(dx, dz);
      if (d < rr && d > 1e-6 && b.y < GH + BALL_R) {
        const nx = dx / d, nz = dz / d;
        const vn = b.vx * nx + b.vz * nz;
        if (vn < 0) {
          b.vx -= 1.6 * vn * nx; b.vz -= 1.6 * vn * nz;
          b.x = gx + nx * rr; b.z = sz * GW + nz * rr;
          b.spin *= 0.5; b.sx *= 0.6; b.sz *= 0.6;
          if (ev) ev.push({ type: 'post', x: gx, z: sz * GW, speed: Math.abs(vn) });
        }
      }
    }
    if (Math.abs(b.z) <= GW) {
      const dx = b.x - gx, dy = b.y - GH;
      const d = Math.hypot(dx, dy);
      if (d < rr && d > 1e-6) {
        const nx = dx / d, ny = dy / d;
        const vn = b.vx * nx + b.vy * ny;
        if (vn < 0) {
          b.vx -= 1.55 * vn * nx; b.vy -= 1.55 * vn * ny;
          b.x = gx + nx * rr; b.y = GH + ny * rr;
          b.spin *= 0.5; b.sx *= 0.6; b.sz *= 0.6;
          if (ev) ev.push({ type: 'post', x: gx, z: b.z, speed: Math.abs(vn), bar: true });
        }
      }
    }
  }
}

function bounce(b, ev) {
  const vn = -b.vy;
  const e = vn < 3 ? 0.65 : Math.max(0.45, 0.65 - 0.012 * (vn - 3)); // restitution falls with impact speed
  if (ev && vn > 2) ev.push({ type: 'bounce', speed: vn, x: b.x, z: b.z });
  // contact-point velocity (ball surface at the ground)
  const cx = b.vx + b.sz * BALL_R, cz = b.vz - b.sx * BALL_R;
  const cm = Math.hypot(cx, cz);
  if (cm > 1e-4) {
    const mu = 0.45;
    const Jslide = mu * (1 + e) * vn, Jstick = cm / 2.5;
    const J = Math.min(Jslide, Jstick);
    const ux = cx / cm, uz = cz / cm;
    const Fx = -J * ux, Fz = -J * uz;
    b.vx += Fx; b.vz += Fz;
    b.sx += (-1.5 * Fz) / BALL_R; b.sz += (1.5 * Fx) / BALL_R;
  }
  // side-spin (vertical axis) kicks the ball sideways off the turf
  const hs = Math.hypot(b.vx, b.vz);
  if (hs > 1) { const k = 0.15 * b.spin * BALL_R / hs; b.vx += b.vz * k; b.vz -= b.vx * k; }
  b.spin *= 0.6;
  b.vy = vn * e;
  b.y = BALL_R;
}

function stepSub(b, h, ev) {
  const sp = Math.hypot(b.vx, b.vy, b.vz);
  const grounded = b.y <= BALL_R + 0.004 && Math.abs(b.vy) < 0.35;
  if (!grounded) {
    b.vy -= G * h;
    // drag with drag crisis: Cd 0.47 below 8 m/s -> 0.22 above 12 m/s
    const cd = sp < 8 ? 0.47 : sp > 12 ? 0.19 : 0.47 - (sp - 8) * 0.07;
    const k = MAGNUS_K * cd * sp * h;
    b.vx -= b.vx * k; b.vy -= b.vy * k; b.vz -= b.vz * k;
    // Magnus: a = k * Cl * v^2 * unit(w x v), Cl = min(1.2 R w / v, 0.35)
    const wx = b.sx, wy = b.spin, wz = b.sz;
    const w = Math.hypot(wx, wy, wz);
    if (w > 0.5 && sp > 1) {
      const cxp = wy * b.vz - wz * b.vy, cyp = wz * b.vx - wx * b.vz, czp = wx * b.vy - wy * b.vx;
      const cl = Math.min(CL_GAIN * BALL_R * w / sp, CL_MAX);
      const f = (MAGNUS_K * cl * sp * h) / w;
      b.vx += cxp * f; b.vy += cyp * f; b.vz += czp * f;
      // knuckle: unstable lateral wobble at low spin and high speed
      if (w < 10 && sp > 16) {
        b.kt += h;
        const amp = 3.5 * (1 - w / 10) * Math.min(1, (sp - 16) / 10);
        const s1 = Math.sin(b.kt * 4.2 + b.kp1), s2 = Math.sin(b.kt * 6.1 + b.kp2);
        // wobble in the plane perpendicular to v
        const hx = b.vx / sp, hy = b.vy / sp, hz = b.vz / sp;
        let ax = -hz, az = hx; const al = Math.hypot(ax, az) || 1; ax /= al; az /= al; // horizontal perpendicular
        b.vx += (ax * s1) * amp * h; b.vz += (az * s1) * amp * h; b.vy += s2 * amp * 0.5 * h;
        void hy;
      }
    } else if (w <= 0.5 && sp > 16) {
      b.kt += h; const amp = 3.5 * Math.min(1, (sp - 16) / 10);
      const hx = b.vx / sp, hz = b.vz / sp; let ax = -hz, az = hx; const al = Math.hypot(ax, az) || 1; ax /= al; az /= al;
      const s1 = Math.sin(b.kt * 4.2 + b.kp1), s2 = Math.sin(b.kt * 6.1 + b.kp2);
      b.vx += ax * s1 * amp * h; b.vz += az * s1 * amp * h; b.vy += s2 * amp * 0.5 * h;
    }
    const dec = 1 - 0.1 * h; b.spin *= dec; b.sx *= dec; b.sz *= dec; // spin decay ~10%/s
  }
  b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h;
  if (b.y <= BALL_R) {
    if (b.vy < -0.6) bounce(b, ev);
    else { b.y = BALL_R; b.vy = 0; }
  }
  if (b.y <= BALL_R + 0.004 && b.vy === 0) {
    // on the turf: skid (sliding friction) until rolling, then rolling resistance
    const cx = b.vx + b.sz * BALL_R, cz = b.vz - b.sx * BALL_R;
    const cm = Math.hypot(cx, cz);
    if (cm > 0.08) {
      const a = 0.3 * G * h, ux = cx / cm, uz = cz / cm;
      const use = Math.min(a, cm / 2.5); // never overshoot rolling
      b.vx -= use * ux; b.vz -= use * uz;
      b.sx += (1.5 * use * uz) / BALL_R; b.sz += (-1.5 * use * ux) / BALL_R;
    } else { b.sx = b.vz / BALL_R; b.sz = -b.vx / BALL_R; }
    const s = Math.hypot(b.vx, b.vz);
    if (s > 0) {
      const dec = rollDecel(s) * h, ns = s <= dec ? 0 : s - dec, f = ns / s;
      b.vx *= f; b.vz *= f;
    }
    b.spin *= 1 - 4 * h;
    if (Math.hypot(b.vx, b.vz) < 0.02) { b.vx = b.vz = 0; b.sx = b.sz = 0; }
  }
  if (b.inNet) {
    const damp = 1 - 2.5 * h;
    b.vx *= damp; b.vz *= damp;
    const back = HL + NET_DEPTH;
    if (Math.abs(b.x) > back) {
      if (ev && Math.abs(b.vx) > 1) ev.push({ type: 'net', speed: Math.abs(b.vx) });
      b.x = Math.sign(b.x) * back; b.vx *= -0.12; b.vz *= 0.5;
    }
    if (Math.abs(b.z) > GW - BALL_R) { b.z = Math.sign(b.z) * (GW - BALL_R); b.vz *= -0.15; }
    if (b.y > GH - BALL_R) { b.y = GH - BALL_R; b.vy = -Math.abs(b.vy) * 0.2; }
  } else collidePosts(b, ev);
}

// Sub-stepped (<= ~0.12 m per sub-step) so that nothing tunnels at 35+ m/s.
export function stepBallPhysics(b, dt, ev) {
  const sp = Math.hypot(b.vx, b.vy, b.vz);
  const n = Math.min(10, Math.max(1, Math.ceil((sp * dt) / 0.12)));
  const h = dt / n;
  for (let i = 0; i < n; i++) stepSub(b, h, ev);
}

export function predictBall(b, steps, dt) {
  const c = { ...b, inNet: false };
  const out = [];
  for (let i = 0; i < steps; i++) {
    stepBallPhysics(c, dt, null);
    out.push({ t: (i + 1) * dt, x: c.x, y: c.y, z: c.z, vx: c.vx, vy: c.vy, vz: c.vz });
  }
  return out;
}

export function clearSpin(b) { b.spin = 0; b.sx = 0; b.sz = 0; }

// Launch speed for a lofted kick landing D metres away (simulated, so drag + backspin lift are accounted for).
export function solveLobSim(D, theta, cap, back) {
  let v = Math.sqrt((D * G) / Math.max(0.2, Math.sin(2 * theta))) * (1.1 + D / 200);
  for (let it = 0; it < 5; it++) {
    const b = createBall();
    b.vx = v * Math.cos(theta); b.vy = v * Math.sin(theta);
    setTopspin(b, 1, 0, -back * v / BALL_R);
    let pv = b.vy, r = D;
    for (let i = 0; i < 400; i++) {
      stepBallPhysics(b, 1 / 30, null);
      if (i > 2 && ((pv < 0 && b.vy > 0) || b.y <= BALL_R + 0.01)) { r = b.x; break; }
      pv = b.vy;
    }
    if (r < 0.5) break;
    v *= Math.pow(D / r, 0.55);
    if (Math.abs(r - D) < 0.4) break;
  }
  return Math.min(v, cap);
}
