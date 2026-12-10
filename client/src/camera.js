import * as THREE from 'three';

const deg = Math.PI / 180;
const DOLLY = 0.42;
const _w = new THREE.Vector3(), _UP = new THREE.Vector3(0, 1, 0); // fraction of the focus x the broadcast camera slides along the touchline
/** hFOV (radians) -> three.js vertical fov (degrees) for an aspect ratio. */
export const vFovFromH = (h, aspect) => (2 * Math.atan(Math.tan(h / 2) / aspect)) / deg;

function smoothDamp(cur, target, vel, smoothTime, dt) { // critically damped (Unity-style)
  const om = 2 / smoothTime, x = om * dt, e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const ch = cur - target, tmp = (vel.v + om * ch) * dt;
  vel.v = (vel.v - om * tmp) * e;
  return target + (ch + tmp) * e;
}

/** Broadcast camera: fixed tripod near the halfway line (pan/zoom only, tiny dolly), behind-player alt camera. */
export class CameraRig {
  constructor(camera) {
    this.cam = camera; this.mode = 'broadcast'; this.flip = false;
    this.heightMul = 1; this.zoomMul = 1; this.height = 10.5; this.back = 50; // lower and closer than the old concourse platform (12.5 m / 57 m): flatter, bigger players for the same framed width; the near stand is hidden in broadcast view
    this.ax = 0; this.az = 0; this.hfov = 31 * deg; this.vx = { v: 0 }; this.vz = { v: 0 }; this.vf = { v: 0 };
    this.lead = 0; this.travel = 0; this.tgtX = 0; this.dir = new THREE.Vector3(0, 0, 1); this.pos = new THREE.Vector3();
    this.look = new THREE.Vector3(); this.aspect = 16 / 9; this.shake = 0;
    this.right = new THREE.Vector3(1, 0, 0); this.up = new THREE.Vector3(0, 0, -1);
  }
  toggle() { this.mode = this.mode === 'broadcast' ? 'behind' : 'broadcast'; }
  setFlip(f) { if (f !== this.flip) { this.flip = f; this.ax = -this.ax; this.az = -this.az; this.tgtX = -this.tgtX; this.lead = -this.lead; } }
  /** world-space basis for input: screen-right and screen-up (forward) on the ground plane. */
  basis() { return { right: this.right, up: this.up }; }
  kick(v = 0.4) { this.shake = Math.max(this.shake, v); }

  /** a shot was struck (main.js onEvent): frame ball + goal for the next ~1.6 s even if the kinematic test below misses it */
  onShot() { this.shotT = 1.6; this.shotGX = null; }

  update(view, dt, controlled) {
    this.aspect = this.cam.aspect || 16 / 9;
    const b = view.ball;
    if (this.mode === 'behind') { this._behind(view, dt, controlled); this.guard(b); return; }
    const s = this.flip ? -1 : 1; // team-1 online: view from the other touchline so attack goes left->right
    // work in "camera-normalised" coords: x' = s*x (so attack to the right), z' = s*z (near side = +z')
    // The camera aims at the focus point AT ITS REAL DEPTH (this.az = focus z'), so the visible width is measured there.
    // (It used to aim at a point near the pitch centre line, which pushed the ball off the bottom/side of the frame near
    // the camera-side touchline and left everything tiny on the far side.)
    // pass 21: throw-in on the far half: from 10.5 m the camera looked almost flat at the far touchline and the stand filled ~45% of
    // the frame (worst by the corner flag). Rise to ~16 m and aim a little infield so thrower + receivers fill the frame.
    const thrT = view.phase === 'throwin' && view.setPiece ? Math.max(0, Math.min(1, (-b.z * s - 8) / 14)) : 0;
    this.raise = (this.raise || 0) + (thrT - (this.raise || 0)) * Math.min(1, dt * (thrT > (this.raise || 0) ? 2.2 : 1.2));
    const camH = this.height * this.heightMul * (1 + 0.55 * this.raise);
    const dist = Math.hypot(this.back - this.az, camH, this.ax * (1 - DOLLY));
    const Wv = 2 * dist * Math.tan(this.hfov / 2);
    // ---- focus: the ball, but ANTICIPATE while it travels: lead toward the receiver / landing point / where a struck ball is going
    let fx = b.x, fz = b.z, travel = 0;
    const land = view.hud && view.hud.ballLand, bsp = Math.hypot(b.vx || 0, b.vz || 0);
    const recv = b.owner == null && b.receiver != null ? view.players.find((p) => p.id === b.receiver) : null;
    if (b.owner == null) {
      let tx, tz;
      if (land && Number.isFinite(land.x) && Number.isFinite(land.z)) { tx = land.x; tz = land.z; }
      else if (recv) { tx = recv.x + (recv.vx || 0) * 0.3; tz = recv.z + (recv.vz || 0) * 0.3; }
      else if (bsp > 6) { tx = b.x + b.vx * 0.7; tz = b.z + b.vz * 0.7; }
      if (tx !== undefined) {
        tx = Math.max(-52.5, Math.min(52.5, tx)); tz = Math.max(-34, Math.min(34, tz));
        travel = Math.hypot(tx - b.x, tz - b.z); fx = b.x + (tx - b.x) * 0.6; fz = b.z + (tz - b.z) * 0.6;
      }
    }
    const fh = this.focusHold; // pass 28: foul beat (foul-hold.js): frame the incident (victim + ball) and tighten a little
    if (fh && fh.k > 0) { fx += (fh.x - fx) * fh.k; fz += (fh.z - fz) * fh.k; }
    this.travel += (travel - this.travel) * Math.min(1, dt * (travel > this.travel ? 6 : 1.2));
    // ---- pass 21: goal-bound ball (a shot, an own goal, a clearance toward goal). The playtester's conceded goals: the camera stayed on
    // the controlled player while the ball ran ~1 s off-screen into the net. Kinematic test (free ball crossing a goal line inside
    // ~1.6 s, near the goal mouth) OR a recent 'shot' event; while it holds, the frame is built round ball + goal mouth.
    let gbT = 0;
    if (b.owner == null && bsp > 7 && Math.abs(b.vx || 0) > 4) {
      const lineX = Math.sign(b.vx) * 52.5, tl = (lineX - b.x) / b.vx;
      if (tl > 0 && tl < 1.6 && Math.abs(b.z + (b.vz || 0) * tl) < 12) { gbT = 1; this.gx = lineX; }
    }
    if ((this.shotT || 0) > 0) { // the struck ball's goal is latched on the first free-ball frame; a save / stop / pick-up ends it
      this.shotT -= dt;
      if (b.owner == null && this.shotGX == null && Math.abs(b.vx || 0) > 2) this.shotGX = Math.sign(b.vx) * 52.5;
      if (b.owner != null || (this.shotGX != null && bsp < 5)) this.shotT = 0;
      else if (this.shotGX != null && !gbT && Math.sign(b.vx || 0) === Math.sign(this.shotGX)) { gbT = 1; this.gx = this.shotGX; }
    }
    this.gb = (this.gb || 0) + (gbT - (this.gb || 0)) * Math.min(1, dt * (gbT > (this.gb || 0) ? 9 : 1.6));
    // fast free ball heading for a box (long ball, cross, cleared shot): the ball, not my player, owns the frame
    const boxBound = b.owner == null && bsp > 10 && Math.sign(b.vx || 0) === Math.sign(b.x || 1) && Math.abs(b.x) > 20 ? 1 : 0;
    const fastFree = b.owner == null ? Math.max(0, Math.min(1, (bsp - 9) / 8)) : 0;
    this.bw = (this.bw || 0) + (Math.max(fastFree, boxBound, gbT) - (this.bw || 0)) * Math.min(1, dt * 6);
    const gb = this.gb, bw = Math.max(this.bw, gb);
    // ---- room ahead of the attack: shift toward the goal the team in possession attacks (+ a little for the carrier's run)
    const owner = b.owner != null ? view.players.find((p) => p.id === b.owner) : recv;
    let leadT = 0;
    if (owner) {
      const gk = view.players.find((p) => p.team === owner.team && p.role === 'GK');
      const dir = gk && Math.abs(gk.x) > 10 ? -Math.sign(gk.x) : (owner.team === 0 ? 1 : -1);
      leadT = (dir * 0.13 * Wv + Math.max(-1, Math.min(1, (owner.vx || 0) / 8)) * 0.05 * Wv) * s;
    }
    this.lead += (leadT * (1 - gb) - this.lead) * Math.min(1, dt * (gb > 0.2 ? 4 : 1.1));
    let cx = fx * s + this.lead;
    // ---- keep my controlled player in frame too (never at the cost of losing the ball; dropped while a fast / goal-bound ball travels)
    let need = 0;
    if (controlled && bw < 0.98) {
      const px = controlled.x * s, half = 0.36 * Wv / Math.max(0.02, 1 - bw);
      if (px - cx > half) cx = px - half; else if (cx - px > half) cx = px + half;
      need = Math.abs(px - b.x * s) * (1 - bw);
    }
    const bxs = b.x * s;
    // goal-bound: aim between ball and goal mouth (the ball keeps its margin; a long-range shot favours the ball)
    let gbW = 0;
    if (gb > 0.01 && this.gx !== undefined) {
      const gxs = this.gx * s, mid = (bxs + gxs) / 2, span = Math.abs(gxs - bxs);
      gbW = Math.min(52, (span + 9) / 0.74);
      const cxg = Math.max(bxs - 0.3 * gbW, Math.min(bxs + 0.3 * gbW, mid));
      cx += (cxg - cx) * gb;
    }
    const keep = 0.38 * Wv; cx = Math.max(bxs - keep, Math.min(bxs + keep, cx));
    // small dead zone against micro-pans, then critically damped pan (quicker when the ball is flying)
    if (Math.abs(cx - this.tgtX) > 0.04 * Wv * (1 - bw)) this.tgtX = cx - Math.sign(cx - this.tgtX) * 0.04 * Wv * (1 - bw);
    const maxX = Math.max(30, 53.5 - 0.24 * Wv * (1 - 0.6 * gb)); // near the goal lines keep the goal in view without staring at the stand behind it
    this.ax = smoothDamp(this.ax, Math.max(-maxX, Math.min(maxX, this.tgtX)), this.vx, 0.5 - 0.28 * bw, dt);
    fz = Math.max(b.z - 9, Math.min(b.z + 9, fz)); // never drift so far toward the receiver that the ball leaves the top/bottom
    if (gb > 0.01) fz += (b.z * 0.6 - fz) * gb; // shot: depth between ball and goal centre (z 0)
    fz -= Math.sign(b.z || 1) * 7 * this.raise; // throw-in: aim infield of the thrower
    this.az = smoothDamp(this.az, Math.max(-35, Math.min(35, fz * s)), this.vz, 0.6 - 0.25 * bw, dt);
    this.ay = smoothDamp(this.ay || 0, Math.min(0.9, Math.max(0, (b.y || 0) - 1.5) * 0.15), this.vy || (this.vy = { v: 0 }), 0.6, dt); // tilt up a little with a lofted ball (pass 22: <= 0.9 m, was 2.2: aerials still put a third of the frame in the stand)
    // ---- zoom: ~31 deg hFOV; tighter near the camera side / in the boxes; wider for long balls, high balls and when my player is far from the ball
    // Zoom by DISTANCE so the framed width of pitch at the ball stays roughly constant (~30 m): tighter lens when play is on the
    // far touchline (it used to be tiny there), wider when it is right under the camera (it used to overflow the frame).
    const box = Math.max(0, Math.min(1, (Math.abs(b.x) - 32) / 8)) * (1 - gb);
    const long = Math.max(0, Math.min(1, (this.travel - 14) / 26)), high = Math.max(0, Math.min(1, ((b.y || 0) - 1.5) / 5));
    const wide = Math.max(0, Math.min(1, (need - 0.55 * Wv) / (0.5 * Wv)));
    // pass 22 (dynamic broadcast zoom): a ball in the air no longer opens the lens by itself (only the distance it travels does), and
    // play on the far half / a high ball on the far side tightens it, so the far stand does not take a third of the frame
    // pass 23: base framing ~14% tighter (23.3 -> 20 m at the ball: players ~15% taller on screen); the lens opens only when it is
    // needed: a long ball (travel), a fast break (carrier at a sprint / a fast free ball), a high ball, my player far from the ball
    const carrier = b.owner != null ? owner : null, csp = carrier ? Math.hypot(carrier.vx || 0, carrier.vz || 0) : 0;
    this.brk = (this.brk || 0) + (Math.max(carrier ? Math.max(0, Math.min(1, (csp - 5.6) / 2.4)) : 0, fastFree) - (this.brk || 0)) * Math.min(1, dt * (csp > 5.6 || fastFree > (this.brk || 0) ? 2.5 : 0.8));
    let wantW = 20 - 2.5 * box * (1 - long) + 9 * long + 2.5 * high * (1 - long) + 3.5 * this.brk * (1 - long) + 9 * wide + 5 * this.raise;
    wantW = Math.max(wantW, gbW * gb);
    if (fh && fh.k > 0) wantW *= 1 - 0.14 * fh.k;
    const farT = Math.max(0, Math.min(1, (-this.az - 6) / 20)) * (1 - gb); // play on the far half: tighter lens instead of a wide frame of empty stand
    const airT = Math.max(0, Math.min(1, ((b.y || 0) - 2) / 3)) * (1 - Math.max(0, Math.min(1, ((b.y || 0) - 9) / 5))) * Math.max(0, Math.min(1, (-this.az + 4) / 14)) * (1 - gb) * (1 - wide);
    this.zin = (this.zin || 0) + (Math.max(0.3 * farT, 0.22 * airT + 0.3 * farT) - (this.zin || 0)) * Math.min(1, dt * 1.5);
    let target = 2 * Math.atan(wantW * (1 - this.zin) / (2 * dist));
    target = Math.max(17.5 * deg, Math.min(48 * deg, target)); // pass 23: 21 -> 17.5 deg floor (the far touchline was always at the floor)
    // a high ball (predicted apex) the pitch clamp cannot fit with this lens (far boards <= 40% AND ball <= 66% above centre, i.e. both
    // inside 26% of the half-frame): open the lens just enough, ahead of the ball rising (no lag)
    if (b.owner == null && gb < 0.5) {
      const apex = (b.y || 0) + Math.max(0, b.vy || 0) ** 2 / 19.6;
      if (apex > 2.5) { const C = this.cam.position, hb = Math.hypot(b.x - C.x, b.z - C.z), hf = Math.hypot(b.x - C.x, -37.6 * s - C.z);
        const span = Math.atan2(Math.min(apex, 14) - C.y, hb) - Math.atan2(1.0 - C.y, hf);
        if (span > 0) { const vMin = 2 * Math.atan(Math.tan(span) / 0.26), hMin = 2 * Math.atan(Math.tan(vMin / 2) * this.aspect); target = Math.max(target, Math.min(40 * deg, hMin)); } }
    }
    this.hfov = smoothDamp(this.hfov, Math.max(15 * deg, Math.min(56 * deg, target * this.zoomMul)), this.vf, 0.9 - 0.45 * gb, dt);
    this._pose(b, s, camH);
    // ---- pass 21 hard rule, part 1: if the ball is outside the 14% safe margin, move the PAN itself (persistent: the damped pan then
    // continues from there instead of pulling the ball back out next frame). Part 2 (guard) rotates the final camera.
    for (let i = 0; i < 3; i++) { // angles in camera space (robust when the ball is far off-axis or beside the camera, where NDC blows up)
      const yawErr = this._err(b, 0.66).yaw; if (!yawErr) break;
      const hd = Math.hypot(b.x - this.cam.position.x, b.z - this.cam.position.z);
      const dx = Math.max(-18, Math.min(18, Math.tan(Math.max(-1.2, Math.min(1.2, yawErr))) * hd / (1 - 0.5 * DOLLY)));
      this.ax += dx; this.tgtX = dx > 0 ? Math.max(this.tgtX, this.ax) : Math.min(this.tgtX, this.ax);
      if (Math.sign(this.vx.v) !== Math.sign(dx)) this.vx.v = 0;
      this._pose(b, s, camH);
    }
    if (!Number.isFinite(this.ax)) { this.ax = this.tgtX = b.x * s; this.vx.v = 0; this._pose(b, s, camH); }
    this.shT = (this.shT || 0) + dt;
    if (this.shake > 0.001) { // smooth handheld-style shake (sum of sines) instead of per-frame white noise, which read as a glitch
      const k = this.shT * 23, a = this.shake * 0.6;
      this.cam.position.x += a * (Math.sin(k) * 0.6 + Math.sin(k * 2.3 + 1.7) * 0.4); this.cam.position.y += a * 0.5 * (Math.sin(k * 1.7 + 0.4) * 0.6 + Math.sin(k * 3.1) * 0.4); this.shake *= Math.exp(-dt * 5); }
    this.guard(b);
    // screen basis: right = +x*s, up(forward away from camera) = -z*s
    this.right.set(s, 0, 0); this.up.set(0, 0, -s);
  }

  /** camera pose from the damped state (ax, az, ay, hfov) + vertical composition + pitch guard */
  _pose(b, s, camH) {
    this.pos.set(this.ax * DOLLY * s, camH, this.back * s); // the camera tracks along the touchline so corners are not viewed at a wild angle
    this.look.set(this.ax * s, this.ay, this.az * s);
    this.cam.position.copy(this.pos);
    this.cam.fov = vFovFromH(this.hfov, this.aspect); this.cam.updateProjectionMatrix();
    this.cam.lookAt(this.look);
    // Vertical composition: on the far touchline put play in the upper part of the frame (less empty stand above it); on the
    // near touchline put it in the lower-middle so the pitch beyond it (team-mates, the goal) stays visible and the ball
    // never slides under the bottom HUD.
    const depthT = Math.max(0, Math.min(1, (this.az + 34) / 68)); // 0 = far touchline, 1 = near touchline
    const yn = 0.2 - 0.66 * depthT; // desired screen offset of the focus point (+up), as a fraction of half the frame height
    this.cam.rotateX(-Math.atan(yn * Math.tan((this.cam.fov * deg) / 2)));
    // Pitch guard: keep the far touchline boards at >= 70% of the frame height (pitch >= 70% of the picture) unless that would push
    // the ball above ~78% height. Play on the far side / under a high ball used to leave a strip of pitch under half a frame of crowd.
    { const th = Math.tan((this.cam.fov * deg) / 2), far = this._gf || (this._gf = new THREE.Vector3()), bl = this._gb || (this._gb = new THREE.Vector3());
      for (let i = 0; i < 3; i++) {
        // far boards sampled at the centre, both frame edges and under the ball: the line is slanted when the camera pans along the
        // stand, so the stand's share of the frame is judged by the mean of the three (area) and by the height above the ball
        this.cam.updateMatrixWorld(); const hw = Math.tan(this.hfov / 2) * Math.hypot(this.cam.position.x - this.ax * s, this.cam.position.z + 37.6 * s);
        let fy = 0; for (const k of [-0.9, 0, 0.9]) fy += far.set(this.ax * s + k * hw, 1.0, -37.6 * s).project(this.cam).y / 3;
        const fyb = far.set(b.x, 1.0, -37.6 * s).project(this.cam).y; far.y = Math.max(fy, fyb - 0.03);
        bl.set(b.x, Math.max(0, b.y || 0), b.z).project(this.cam);
        // pass 22: boards at >= 41% above centre (pitch >= 70% of the frame, with a margin); a ball in the air may then sit up to 68% above centre (guard: 70%)
        const air = Math.max(0, Math.min(1, ((b.y || 0) - 1.5) / 3));
        const need = 0.415 - far.y, room = 0.55 + 0.13 * air + 0.1 * (this.raise || 0) - bl.y; if (need <= 0.005 || room <= 0.005) break;
        this.cam.rotateX(-Math.atan(Math.min(need, room) * th));
      } }
  }

  /** Pass 21 hard rule, part 2: the ball never leaves a ~14% safe margin of the frame (|ndc| <= 0.72). Rotates the camera as it
   *  stands (yaw about world up, pitch about its own x) by the minimum that brings the ball back inside. Safe to call after any
   *  camera override (set-piece hold) during live play. */
  /** how far (radians) the ball sits outside a safe box of `lim` x the half-frame: yaw (+ = to the camera's right), pitch (+ = above) */
  _err(b, lim) {
    const cam = this.cam, v = this._v2 || (this._v2 = new THREE.Vector3());
    cam.updateMatrixWorld(); v.set(b.x, Math.max(0.11, b.y || 0), b.z).applyMatrix4(cam.matrixWorldInverse); // camera looks down -z
    const th = Math.tan((cam.fov * deg) / 2), tw = th * (cam.aspect || this.aspect);
    const ya = Math.atan2(v.x, -v.z), yl = Math.atan(lim * tw), pa = Math.atan2(v.y, Math.hypot(v.x, v.z) * Math.sign(-v.z || 1)), pl = Math.atan(lim * th);
    return { yaw: Math.abs(ya) > yl ? ya - Math.sign(ya) * yl : 0, pitch: Math.abs(pa) > pl ? pa - Math.sign(pa) * pl : 0 };
  }

  /** Pass 21 hard rule, part 2: the ball never leaves a ~14% safe margin of the frame (|ndc| <= 0.7). Rotates the camera as it
   *  stands (yaw about world up, then pitch about its own x) by the minimum that brings the ball back inside. Safe to call after
   *  any camera override (set-piece hold) during live play. */
  guard(b, lim = 0.7) {
    const cam = this.cam;
    for (let i = 0; i < 4; i++) {
      let e = this._err(b, lim); if (!e.yaw && !e.pitch) break;
      if (e.yaw) { cam.rotateOnWorldAxis(_UP, -e.yaw * 1.01); e = this._err(b, lim); }
      if (e.pitch) cam.rotateX(e.pitch * 1.01);
    }
    cam.updateMatrixWorld();
  }

  /** "Pro" camera: high behind the play, always looking down the pitch toward the goal my team attacks. It never follows the
   *  player's facing (the old one swung around with every turn): only the damped ball position moves it. */
  _behind(view, dt, p) {
    const b = view.ball;
    if (p) { const gk = view.players.find((q) => q.team === p.team && q.role === 'GK'); if (gk && Math.abs(gk.x) > 10) this.proDir = -Math.sign(gk.x); }
    const d = this.proDir || 1;
    if (this._proInit !== d) { this._proInit = d; this.px = b.x; this.pz = b.z; this.pvx = { v: 0 }; this.pvz = { v: 0 }; }
    let fx = b.x, fz = b.z;
    if (p) { fx = b.x * 0.7 + p.x * 0.3; fz = b.z * 0.7 + p.z * 0.3; }
    this.px = smoothDamp(this.px, Math.max(-50, Math.min(50, fx)), this.pvx, 0.45, dt);
    this.pz = smoothDamp(this.pz, Math.max(-30, Math.min(30, fz)), this.pvz, 0.55, dt);
    const h = 12.5 * this.heightMul, back = 23;
    this.cam.position.set(this.px - d * back, h, this.pz * 0.72);
    this.look.set(this.px + d * 7, 0, this.pz * 0.9);
    this.cam.lookAt(this.look);
    this.cam.fov += (44 / this.zoomMul - this.cam.fov) * Math.min(1, dt * 3); this.cam.updateProjectionMatrix();
    this.up.set(d, 0, 0); this.right.set(0, 0, d);
  }
}
