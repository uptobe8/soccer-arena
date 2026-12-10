// Client-side staging of the goal pause. The sim freezes every player on the spot for the 5 s after a goal (rest pose
// 'celebrate' / 'dejected'), which read as 22 statues from the broadcast camera. This rewrites the VIEW only (never the sim):
//   scorer      runs away from the goal toward the camera-side touchline, drops into the knee slide and holds it, arms out
//   team-mates  sprint over and gather round him with fist pumps (far ones and the keeper cheer where they stand)
//   opponents   hands on head / on hips or just turning away, then a walk back toward their own half round the celebration (pass 27)
// plus (pass 27) one cut, after the GOAL graphic's shrink, to a chest-height close camera on the group (the old push-in when the window is short). Positions snap back to the sim at the kick-off cut.
import * as THREE from 'three';

const RUN_V = 6.3, RUN_A = 0.25, RUN_T = 1.45; // scorer: accelerate to 6.3 m/s (time constant 0.25 s), run for 1.45 s ...
const SLIDE_V = 5.2, SLIDE_B = 0.42; // ... then a knee slide that starts at 5.2 m/s and decays (about 2.2 m)
const T_SCORER = 0.55, T_MATES = 0.75;
const hash = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const runDist = (t) => RUN_V * (t - RUN_A * (1 - Math.exp(-t / RUN_A)));
const runSpeed = (t) => RUN_V * (1 - Math.exp(-t / RUN_A));
const slideDist = (t) => SLIDE_V * SLIDE_B * (1 - Math.exp(-t / SLIDE_B));
const STYLES = ['knee', 'airplane', 'sky'], AIR_V = 0.82; // pass 22: celebration styles; the airplane run is slower
const smoothEnd = (u) => { u = Math.max(0, Math.min(1, (u - 0.7) / 0.3)); return u * u * (3 - 2 * u); };
// pass 25: the 2-3 nearest team-mates JOIN the scorer inside the celebration window (Short: 2.8 s before the replay wipe; they used to
// set off at 0.75-1.25 s at a jog and were still arriving when the replay cut in, so most CPU goals showed a lone scorer).
// They set off at once at a sprint (8 m/s), aimed at where the scorer will end up; if they cannot get there the scorer's run is
// turned toward them and shortened. On arrival: a group hug round a standing scorer, a pile-on over the knee slide, a high five
// for the man arriving first after a point to the sky.
// pass 27: the celebration close camera (see camera()): cut time (s after the goal), distance, height, group height / frame height
const CUT = 1.72, CLOSE_D = 10.5, CLOSE_Y = 1.5, CLOSE_FRAC = 0.52; // FRAC: of a 1.99 m nominal height (the hug bends the men to ~1.75 m): ~45% measured, head top to feet
/** how far from (x, z) along (ux, uz) a camera can stand inside the board surround (boards at |z| 37.5, |x| 56; the goal frames) */
function fitD(x, z, ux, uz) { let d = 40; const ZM = 36.3, XM = 54.5;
  if (uz > 1e-3) d = Math.min(d, (ZM - z) / uz); else if (uz < -1e-3) d = Math.min(d, (-ZM - z) / uz);
  if (ux > 1e-3) d = Math.min(d, (XM - x) / ux); else if (ux < -1e-3) d = Math.min(d, (-XM - x) / ux);
  for (let t = 0.5; t <= d; t += 0.5) { const px = x + ux * t, pz = z + uz * t; if (Math.abs(px) > 51.3 && Math.abs(pz) < 5.5) { d = t - 0.5; break; } } // not inside a goal
  return Math.max(0, d); }
const J_V = 8.0, J_A = 0.3, J_T0 = 0.15, J_REACH = 1.85; // joiner sprint, its time constant, start (s after the goal), latest arrival (s after start)
const jDist = (t) => J_V * (t - J_A * (1 - Math.exp(-t / J_A))), jSpeed = (t) => J_V * (1 - Math.exp(-t / J_A));

/** where the scorer is drawn this frame (his staged path; good enough for the joiners to face / reach for him) */
function out0(g, view) {
  const P = g.path; if (!P) return null; const tau = view.t - g.t0 - T_SCORER;
  if (tau <= 0) return { x: P.x, z: P.z };
  const d = Math.min(P.total, g.style === 'knee' ? (tau < P.runT ? runDist(tau) : runDist(P.runT) + slideDist(tau - P.runT)) * P.k : P.total * Math.min(1, tau / P.runT));
  return { x: P.x + P.dx * d, z: P.z + P.dz * d };
}

export class GoalDirector {
  constructor() { this.g = null; this.focus = new THREE.Vector3(); this.k = 0; this._obs = []; this.grp = null; this.close = false; this.cc = null; this._g = new THREE.Vector3(); this._d = new THREE.Vector3(); this._p = new THREE.Vector3(); }
  get active() { return !!this.g; }
  reset() { this.g = null; this.k = 0; this._obs.length = 0; this.grp = null; this.close = false; this.cc = null; }
  /** view: snapshot at the goal; team: scoring side; scorerId may be null (own goal); camSide: sign of the broadcast camera's z;
   *  style (pass 22): 'knee' (run + knee slide), 'airplane' (long arcing run, arms out, then fist pumps), 'sky' (short burst toward
   *  the fans, stop and point to the sky, then fist pumps). The run to the corner flag was tried: from a goal-area finish it is ~28 m,
   *  longer than the ~4 s before the replay cuts in. */
  start(view, team, scorerId, camSide = 1, style = 'knee', cele = 2.8) {
    const b = view.ball, goalSign = Math.sign(b.x) || 1;
    let sc = scorerId != null ? view.players.find((p) => p.id === scorerId && p.team === team) : null;
    if (!sc) { let best = 1e9; for (const p of view.players) if (p.team === team && p.role !== 'GK') { const d = Math.hypot(p.x - b.x, p.z - b.z); if (d < best) { best = d; sc = p; } } }
    this.g = { t0: view.t, team, scorer: sc ? sc.id : null, goalSign, camSide: camSide || 1, base: new Map(), plan: new Map(), down: new Map(), style: STYLES.includes(style) ? style : 'knee', cele, opp: new Map() };
    // joiners: the nearest outfield team-mates (up to 3 within 40 m; the nearest one always)
    const mates = sc ? view.players.filter((p) => p.team === team && p.id !== sc.id && p.role !== 'GK' && p.cards !== 2).map((p) => ({ id: p.id, d: Math.hypot(p.x - sc.x, p.z - sc.z) })).sort((a, b) => a.d - b.d) : [];
    this.g.join = mates.filter((m, i) => i === 0 || (i < 3 && m.d < 40)).map((m) => m.id);
    this.k = 0; this._obs.length = 0; this.grp = null; this.close = false; this.cc = null;
  }
  _base(p) { let b = this.g.base.get(p.id); if (!b) { b = { x: p.x, z: p.z, f: p.facing }; this.g.base.set(p.id, b); } return b; }
  /** -> view with the staged players (same object when nothing is staged) */
  apply(view) {
    const g = this.g; if (!g) return view;
    if (view.phase !== 'goal' || view.t < g.t0 - 0.01) { this.reset(); return view; }
    const tau = view.t - g.t0, sc = g.scorer != null ? view.players.find((p) => p.id === g.scorer) : null;
    if (!sc) return view;
    // ---- scorer path (fixed once he sets off)
    if (!g.path) {
      const b = this._base(sc);
      for (const p of view.players) if (g.join.includes(p.id)) this._base(p);
      const air = g.style === 'airplane', sky = g.style === 'sky';
      // the airplane run is cut to fit the celebration window (Short: it used to run past the replay wipe). Pass 26: the window is longer
      // (Short 4.3 s) so the group hug gets ~2 s on screen; the runs keep their 2.8 s budget (a longer run would only delay the hug)
      const cb = Math.min(g.cele, 2.8);
      const runT = air ? Math.min(RUN_T * 1.75, Math.max(1.3, cb - T_SCORER - 0.75)) : sky ? 1.25 : Math.min(RUN_T, Math.max(0.9, cb - T_SCORER - 1.15)); // knee: a shorter run in Short so the slide ends inside the window
      let dx = -g.goalSign * 0.5, dz = g.camSide * 0.87; let total = air ? runDist(runT) * AIR_V : sky ? runDist(runT) * 0.85 : runDist(runT) + slideDist(9);
      const total0 = total;
      if (Math.abs(b.z + dz * total) > 30.5) { dz = (g.camSide * 30.5 - b.z) / total; dx = -g.goalSign * Math.sqrt(Math.max(0.05, 1 - dz * dz)); } // already near that touchline: run along it instead
      let n = Math.hypot(dx, dz); dx /= n; dz /= n;
      // pass 25: can the joiners reach where he ends up (within J_REACH of setting off)? If not, he runs toward them, and less far
      const reach = jDist(J_REACH) + 0.6;
      // a joiner out of shot at the goal (the camera is on the goal mouth / scorer) who could not get there in time is brought in, still
      // out of shot, to sprinting range (view only: the sim's positions come back at the kick-off cut behind the wipe)
      if (this.cam) { const c = this.cam; c.updateMatrixWorld(); const F0x = b.x + dx * total, F0z = b.z + dz * total;
        for (const id of g.join) { const q = g.base.get(id), dq = Math.hypot(q.x - F0x, q.z - F0z); if (dq <= reach - 1) continue;
          const V = this._p.set(q.x, 1, q.z).project(c); if (Math.abs(V.x) < 1.08 && Math.abs(V.y) < 1.08 && V.z < 1) continue;
          const k2 = (reach - 1.5) / dq, nx = F0x + (q.x - F0x) * k2, nz = F0z + (q.z - F0z) * k2, W = this._p.set(nx, 1, nz).project(c);
          if (Math.abs(W.x) < 1.08 && Math.abs(W.y) < 1.08 && W.z < 1) continue; // would pop into view: leave him
          q.x = nx; q.z = nz; } }
      const far = (fx, fz) => Math.max(0, ...g.join.map((id) => { const q = g.base.get(id); return q ? Math.hypot(fx - q.x, fz - q.z) : 0; }));
      if (g.join.length && far(b.x + dx * total, b.z + dz * total) > reach) {
        let cx = 0, cz = 0; for (const id of g.join) { const q = g.base.get(id); cx += q.x / g.join.length; cz += q.z / g.join.length; }
        const tx = cx - b.x, tz = cz - b.z, tl = Math.hypot(tx, tz) || 1;
        dx = tx / tl * 0.8 + dx * 0.2; dz = tz / tl * 0.8 + dz * 0.2; n = Math.hypot(dx, dz) || 1; dx /= n; dz /= n;
        total = Math.min(total, Math.max(2.5, tl - jDist(J_REACH) + 1.5, tl * 0.45));
        if (Math.abs(b.z + dz * total) > 31.5) total = Math.max(1.5, Math.abs((Math.sign(dz) * 31.5 - b.z) / (dz || 1)));
      }
      g.path = { x: b.x, z: b.z, dx, dz, fx: b.x + dx * total, fz: b.z + dz * total, runT, total, k: total / total0 };
      g.join = g.join.filter((id, i) => { const q = g.base.get(id); return q && (i === 0 || Math.hypot(g.path.fx - q.x, g.path.fz - q.z) < reach + 2); });
    }
    const F = g.path ? { x: g.path.fx, z: g.path.fz } : { x: sc.x, z: sc.z };
    const out = view.players.map((p) => {
      if (p.cards === 2) return p;
      const staged = p.anim === 'celebrate' || p.anim === 'dejected' || p.anim === 'idle' || p.anim === 'gk_idle' || p.anim === 'walk' || p.anim === 'jog' || p.anim === 'run' || p.anim === 'sprint'; // sprint/run: the sim's walk-back (last 3 s of the pause) sprints the far players; unstaged, the kneeling scorer popped to his sim position mid-celebration
      if (!staged) { if (/dive|fall|slide|stumble/.test(p.anim)) g.down.set(p.id, tau); return p; } // still finishing a shot / dive / fall: leave the sim's animation alone
      // on the ground when the goal went in: the sim flips him straight to 'dejected' / 'celebrate' (a one-frame pop from lying to standing);
      // show a neutral stance first so the animator's get-up plays, then the reaction
      if (tau - (g.down.get(p.id) ?? -9) < 1.9) return { ...p, anim: p.role === 'GK' ? 'gk_idle' : 'idle', animT: tau };
      const h = hash(p.id + 3), base = this._base(p);
      if (p.id === g.scorer) {
        if (!g.path || tau < T_SCORER) return p;
        const t = tau - T_SCORER, P = g.path, heading = Math.atan2(P.dz, P.dx), K = P.k;
        const near = g.arrived ? 1 : 0; // a team-mate is on him: the scorer turns to them (hug / high five), see the joiners below
        if (g.style === 'airplane') { // a slower, banking run with the arms out (arc: the heading swings ~50 deg over the run), then fist pumps
          const T2 = P.runT, u = Math.min(1, t / T2), sw = (u - 0.5) * 0.9 * -g.goalSign * g.camSide, hd = heading + sw;
          if (t < T2) { const v = runSpeed(t) * AIR_V * K * (1 - 0.55 * smoothEnd(u)), d = Math.min(P.total, runDist(t) * AIR_V * K);
            return { ...p, x: P.x + P.dx * d - P.dz * Math.sin(u * Math.PI) * 2.2 * Math.sign(sw || 1), z: P.z + P.dz * d + P.dx * Math.sin(u * Math.PI) * 2.2 * Math.sign(sw || 1), vx: Math.cos(hd) * v, vz: Math.sin(hd) * v, facing: hd, anim: v > 5.4 ? 'sprint' : v > 2 ? 'jog' : 'walk', animT: t, celePose: 'airplane' }; }
          return { ...p, x: P.fx, z: P.fz, vx: 0, vz: 0, facing: near ? g.arrFace : Math.atan2(g.camSide, 0), anim: near ? 'idle' : 'cheer', animT: t - T2, celePose: near ? 'hug' : t - T2 < 0.5 ? 'airplane' : undefined, celeTo: near ? g.arrPos : undefined, isHub: !!near };
        }
        if (g.style === 'sky') { // a short burst toward the fans, stop, point to the sky, then fist pumps as the team-mates arrive
          if (t < P.runT) { const d = Math.min(P.total, runDist(t) * 0.85 * K), v = runSpeed(t) * 0.85 * K * (1 - smoothEnd(t / P.runT) * 0.8); return { ...p, x: P.x + P.dx * d, z: P.z + P.dz * d, vx: P.dx * v, vz: P.dz * v, facing: heading, anim: v > 5.4 ? 'sprint' : 'jog', animT: t }; }
          const ta = t - P.runT;
          if (near) return { ...p, x: P.fx, z: P.fz, vx: 0, vz: 0, facing: g.arrFace, anim: 'idle', animT: ta, celePose: g.five && tau - g.arrT < 0.55 ? 'five' : 'hug', celeTo: g.arrPos, isHub: true };
          return { ...p, x: P.fx, z: P.fz, vx: 0, vz: 0, facing: Math.atan2(g.camSide, -g.goalSign * 0.4), anim: ta < 1.7 ? 'idle' : 'cheer', animT: ta < 1.7 ? ta : ta - 1.7, celePose: ta < 1.8 ? 'point' : undefined };
        }
        if (t < P.runT) { const d = runDist(t) * K, v = runSpeed(t) * K; return { ...p, x: P.x + P.dx * d, z: P.z + P.dz * d, vx: P.dx * v, vz: P.dz * v, facing: heading, anim: v > 5.4 ? 'sprint' : 'jog', animT: t }; }
        const ts = t - P.runT, d = (runDist(P.runT) + slideDist(ts)) * K, v = SLIDE_V * K * Math.exp(-ts / SLIDE_B);
        return { ...p, x: P.x + P.dx * d, z: P.z + P.dz * d, vx: 0, vz: 0, slideV: v, facing: heading, anim: 'celebrate', animT: ts + 0.1 };
      }
      const ji = g.path ? g.join.indexOf(p.id) : -1;
      if (ji >= 0) { // pass 25: a joiner (see J_V): sprint to a spot round the scorer's end point, then hug / pile on / high five
        const t = tau - J_T0 - ji * 0.07; if (t < 0) return p.anim === 'celebrate' ? { ...p, anim: 'idle', animT: tau } : p;
        let pl = g.plan.get(p.id);
        if (!pl) {
          // pass 26: the hug is chest to chest (0.44 m, the first man) with the others ~77 deg round the scorer either side (0.59 m from
          // the first man: they used to stand 0.5 m apart, inside each other's reach, and the arms went through the next man)
          const knee = g.style === 'knee', F2 = { x: g.path.fx, z: g.path.fz }, a0 = Math.atan2(base.z - F2.z, base.x - F2.x), ang = a0 + (ji === 0 ? 0 : ji === 1 ? 1 : -1) * (knee ? 1.3 : 1.35); // pile-on: 0.75 m apart round the kneeling man (bent over him they met at 0.62)
          const r = knee ? 0.62 : ji === 0 ? 0.44 : 0.5, tx = F2.x + Math.cos(ang) * r, tz = F2.z + Math.sin(ang) * r, dist = Math.hypot(tx - base.x, tz - base.z) || 1e-3;
          pl = { ux: (tx - base.x) / dist, uz: (tz - base.z) / dist, dist, v: Math.min(1, Math.max(0.55, dist / Math.max(1, jDist(J_REACH)))) }; g.plan.set(p.id, pl);
        }
        const d = jDist(t) * pl.v;
        if (d < pl.dist - 0.7) { const v = jSpeed(t) * pl.v; return { ...p, x: base.x + pl.ux * d, z: base.z + pl.uz * d, vx: pl.ux * v, vz: pl.uz * v, facing: Math.atan2(pl.uz, pl.ux), anim: v > 5.4 ? 'sprint' : 'jog', animT: t }; }
        if (pl.tArr === undefined) { pl.tArr = t; pl.dArr = Math.min(d, pl.dist);
          if (!g.arrived && (g.style !== 'knee' || tau - T_SCORER > g.path.runT)) { g.arrived = true; g.arrT = tau; g.arrPos = { x: base.x + pl.ux * pl.dist, z: base.z + pl.uz * pl.dist, hub: false, id: p.id }; g.arrFace = Math.atan2(g.arrPos.z - g.path.fz, g.arrPos.x - g.path.fx); g.five = g.style === 'sky'; } }
        const ta = t - pl.tArr, dd = Math.min(pl.dist, pl.dArr + 0.7 * (1 - Math.exp(-ta / 0.2))), x = base.x + pl.ux * dd, z = base.z + pl.uz * dd;
        const scr = out0(g, view), to = scr ? { x: scr.x, z: scr.z, hub: true, id: g.scorer } : { x: g.path.fx, z: g.path.fz, hub: true, id: g.scorer };
        const pose = g.style === 'knee' ? (tau - T_SCORER > g.path.runT + 0.2 ? 'pile' : null) : g.five && ji === 0 && ta < 0.55 ? 'five' : 'hug';
        return { ...p, x, z, vx: 0, vz: 0, facing: Math.atan2(to.z - z, to.x - x), anim: pose ? 'idle' : 'cheer', animT: ta, celePose: pose || undefined, celeTo: to };
      }
      if (p.team === g.team) {
        const faceF = Math.atan2(F.z - base.z, F.x - base.x), far = Math.hypot(F.x - base.x, F.z - base.z);
        const t = tau - T_MATES - h * 0.5;
        if (t < 0) return p.anim === 'celebrate' ? { ...p, anim: 'idle', animT: tau } : p;
        if (p.role === 'GK' || far > 42 || !g.path) return { ...p, facing: faceF, anim: 'cheer', animT: t };
        let pl = g.plan.get(p.id);
        if (!pl) { // a spot on a loose ring round where the scorer will end up, on the side this player arrives from
          const ang = Math.atan2(base.z - F.z, base.x - F.x) + (h - 0.5) * 2.4, r = 0.8 + ((p.id * 7) % 4) * 0.38; // a huddle round the scorer (they used to stop 2-4 m short)
          const tx = F.x + Math.cos(ang) * r, tz = F.z + Math.sin(ang) * r, dist = Math.hypot(tx - base.x, tz - base.z) || 1e-3;
          pl = { ux: (tx - base.x) / dist, uz: (tz - base.z) / dist, dist, v: 0.92 + h * 0.16 }; g.plan.set(p.id, pl);
        }
        const d = runDist(t) * pl.v;
        if (d < pl.dist - 0.9) { const v = runSpeed(t) * pl.v; return { ...p, x: base.x + pl.ux * d, z: base.z + pl.uz * d, vx: pl.ux * v, vz: pl.uz * v, facing: Math.atan2(pl.uz, pl.ux), anim: v > 5.4 ? 'sprint' : 'jog', animT: t }; }
        if (pl.tArr === undefined) { pl.tArr = t; pl.dArr = Math.min(d, pl.dist); }
        const ta = t - pl.tArr, dd = Math.min(pl.dist, pl.dArr + 0.9 * (1 - Math.exp(-ta / 0.25))), x = base.x + pl.ux * dd, z = base.z + pl.uz * dd; // ease the last 0.9 m
        return { ...p, x, z, vx: 0, vz: 0, facing: Math.atan2(g.path.fz - z, g.path.fx - x), anim: 'cheer', animT: ta };
      }
      return this._concede(p, base, h, tau);
    });
    // pass 27: the close camera's line of sight: a team-mate running in to the ring round the scorer is kept 1.2 m to the side of it
    // (one ran across the lens at 2 m and filled the frame); continuous (a projection to the corridor's edge), view only
    if (this.cc) { const c = this.cc;
      for (let i = 0; i < out.length; i++) { const p = out[i]; if (p.team !== g.team || p.id === g.scorer || g.join.includes(p.id) || p.cards === 2) continue;
        const cx = c.x + c.ux * CLOSE_D, cz = c.z + c.uz * CLOSE_D, dc = Math.hypot(p.x - cx, p.z - cz); // and >= 3 m from the lens itself
        if (dc < 3) { const q = { ...p, x: cx + (p.x - cx) / (dc || 1) * 3, z: cz + (p.z - cz) / (dc || 1) * 3 }; out[i] = q; }
        const P2 = out[i], rx = P2.x - c.x, rz = P2.z - c.z, sA = rx * c.ux + rz * c.uz, lt = -rx * c.uz + rz * c.ux; if (sA < 0.8 || sA > CLOSE_D - 2.6 || Math.abs(lt) >= 1.2) continue;
        const sg = lt >= 0 ? 1 : -1; out[i] = { ...P2, x: c.x + c.ux * sA - c.uz * sg * 1.2, z: c.z + c.uz * sA + c.ux * sg * 1.2 }; } }
    // pass 27: what the conceding side steers round next frame (the hug and every celebrating body) and what the close camera frames
    { const obs = this._obs; obs.length = 0; const S = out.find((p) => p.id === g.scorer); let gx = 0, gz = 0, n = 0, r = 0;
      for (const p of out) if (p.team === g.team && p.role !== 'GK' && p.cards !== 2 && Math.hypot(p.x - F.x, p.z - F.z) < 4.5) obs.push({ x: p.x, z: p.z, r: 0.5 });
      if (S) obs.push({ x: S.x, z: S.z, r: 0.9 });
      if (g.path) obs.push({ x: F.x, z: F.z, r: 1.7 });
      if (this.cc) for (let t = 2.5; t < CLOSE_D; t += 1.6) obs.push({ x: this.cc.x + this.cc.ux * t, z: this.cc.z + this.cc.uz * t, r: 0.35 }); // and the close camera's line of sight to the group
      // the group the close camera frames: the scorer and the team-mates within 3.2 m of him (the joiners as they arrive)
      if (S) { for (const p of out) if (p.team === g.team && p.cards !== 2 && Math.hypot(p.x - S.x, p.z - S.z) < 3.2) { gx += p.x; gz += p.z; n++; }
        gx /= n; gz /= n; for (const p of out) if (p.team === g.team && p.cards !== 2 && Math.hypot(p.x - S.x, p.z - S.z) < 3.2) r = Math.max(r, Math.hypot(p.x - gx, p.z - gz));
        this.grp = { x: gx, z: gz, n, r, vx: S.vx || 0, vz: S.vz || 0, low: g.style === 'knee' && S.anim === 'celebrate' }; } }
    const me = out.find((p) => p.id === g.scorer); if (me) this.focus.set(me.x, 1.0, me.z);
    this.tau = tau;
    return { ...view, players: out };
  }
  /** pass 27 (critic round 11: an opponent walked straight through the hug; the sim's own walk-back moved the men who were left on
   *  their sim positions). Every outfield man and the keeper of the conceding side is staged: a reaction where he stands (hands on
   *  head, hands on hips, or just turning away), then a slow walk back toward his own half for the kick-off, steered round the
   *  celebration (the hug's circle and every celebrating body, `_obs`, with a margin); a man the celebration comes toward steps aside. */
  _concede(p, base, h, tau) {
    const g = this.g; let s = g.opp.get(p.id);
    if (!s) {
      const gk = p.role === 'GK', nearGoal = Math.hypot(base.x - g.goalSign * 52.5, base.z) < 20, h2 = hash(p.id + 17);
      const react = gk ? 'head' : nearGoal ? (h2 < 0.55 ? 'head' : 'hips') : h2 < 0.4 ? 'hips' : h2 < 0.62 ? 'head' : 'none';
      // the conceding side kicks off: back into his own half (x on the conceded goal's side of halfway), pulled toward the middle
      const tx = gk ? base.x : g.goalSign * (3 + 15 * hash(p.id + 29)), tz = gk ? base.z : base.z * 0.6;
      s = { x: base.x, z: base.z, f: p.facing ?? 0, v: 0, react, t1: gk ? 99 : 0.5 + h * 1.1 + (nearGoal ? 0.5 : 0), tx, tz, last: tau, wt: 0, gk };
      g.opp.set(p.id, s);
    }
    const dt = Math.min(0.1, Math.max(0, tau - s.last)); s.last = tau;
    const walking = tau >= s.t1;
    let dx = 0, dz = 0;
    if (walking) { dx = s.tx - s.x; dz = s.tz - s.z; const l = Math.hypot(dx, dz); if (l > 0.6) { dx /= l; dz /= l; } else { dx = 0; dz = 0; } }
    let push = 0;
    for (const o of this._obs) { // keep 0.6 m clear of every celebrating body / the hug circle; start bending away 2.5 m before it
      const ox = s.x - o.x, oz = s.z - o.z, d = Math.hypot(ox, oz) || 1e-3, R = o.r + 0.6; if (d > R + 2.5) continue;
      const nx = ox / d, nz = oz / d, w = Math.min(3, ((R + 2.5 - d) / 2.5) ** 2 * 2.5); let tx = -nz, tz = nx; if (tx * dx + tz * dz < 0) { tx = -tx; tz = -tz; }
      dx += nx * w * (walking ? 0.6 : 1) + tx * w * (walking ? 0.8 : 0.3); dz += nz * w * (walking ? 0.6 : 1) + tz * w * (walking ? 0.8 : 0.3); push = Math.max(push, w);
    }
    const l = Math.hypot(dx, dz); if (l > 1e-3) { dx /= l; dz /= l; }
    const vT = l < 0.05 ? 0 : walking ? 1.3 + 0.3 * h + (push > 0.4 ? 0.5 : 0) : push > 0.25 ? 1.4 : 0;
    s.v += (vT - s.v) * (1 - Math.exp(-dt / 0.3));
    // heading: turn toward where he walks (or, standing, away from the goal toward his own half) at <= 3.5 rad/s
    const want = s.v > 0.15 && l > 1e-3 ? Math.atan2(dz, dx) : tau > 0.35 && !s.gk ? Math.atan2(s.tz - s.z, s.tx - s.x) : s.f;
    let da = want - s.f; da = Math.atan2(Math.sin(da), Math.cos(da)); s.f += Math.max(-3.5 * dt, Math.min(3.5 * dt, da));
    const mv = s.v * Math.max(0, Math.cos(da)); s.x += Math.cos(s.f) * mv * dt + dx * Math.max(0, s.v - mv) * dt; s.z += Math.sin(s.f) * mv * dt + dz * Math.max(0, s.v - mv) * dt;
    for (const o of this._obs) { const ox = s.x - o.x, oz = s.z - o.z, d = Math.hypot(ox, oz) || 1e-3, R = o.r + 0.45; if (d < R) { s.x = o.x + ox / d * R; s.z = o.z + oz / d * R; } } // never inside
    if (s.v > 0.3) s.wt += dt; const moving = s.v > 0.3;
    const pose = s.react === 'hips' && tau > 0.6 ? 'hips' : s.react === 'head' && moving && s.wt < 1.6 ? 'head' : undefined;
    const anim = moving ? 'walk' : s.react === 'head' && tau < (s.gk ? 2.2 : s.t1 + 0.3) && tau > 0.25 ? 'dejected' : s.gk ? 'gk_idle' : 'idle';
    return { ...p, x: s.x, z: s.z, vx: Math.cos(s.f) * s.v, vz: Math.sin(s.f) * s.v, facing: s.f, anim, animT: moving ? s.wt : tau, celePose: pose };
  }
  _closeCam(cam, dt) {
    const G = this.grp, first = !this.cc, aspect = cam.aspect || 16 / 9;
    const c = this.cc || (this.cc = { x: G.x, z: G.z, ux: 0, uz: 1, fov: 0, D: CLOSE_D });
    const lead = 0.35, gx = G.x + G.vx * lead, gz = G.z + G.vz * lead;
    if (first) {
      c.x = gx; c.z = gz;
      // from the group toward the broadcast camera (same side of the action), then turned toward the nearer goal line / the middle
      // in 8 deg steps until the camera fits inside the board surround at CLOSE_D (else the best one, closer in)
      let bx = cam.position.x - gx, bz = cam.position.z - gz; const bl = Math.hypot(bx, bz) || 1; bx /= bl; bz /= bl;
      let best = null, bestD = -1;
      for (let i = 0; i <= 20; i++) { const a = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.14, ca = Math.cos(a), sa = Math.sin(a), ux = bx * ca - bz * sa, uz = bx * sa + bz * ca;
        const fit = fitD(gx, gz, ux, uz); if (fit >= CLOSE_D) { best = [ux, uz]; bestD = CLOSE_D; break; } if (fit > bestD) { bestD = fit; best = [ux, uz]; } }
      c.ux = best[0]; c.uz = best[1];
    } else { const k = 1 - Math.exp(-dt * 3.2); c.x += (gx - c.x) * k; c.z += (gz - c.z) * k; }
    const D = Math.max(4.5, Math.min(CLOSE_D, fitD(c.x, c.z, c.ux, c.uz)));
    const low = G.low, hSub = low ? 1.8 : 1.99, lookY = low ? 0.78 : 0.97;
    const wantH = Math.max(hSub / CLOSE_FRAC, (2 * G.r + 1.5) / aspect);
    const fov = Math.max(12, Math.min(55, (2 * Math.atan(wantH / 2 / D) * 180) / Math.PI));
    c.fov = first ? fov : c.fov + (fov - c.fov) * (1 - Math.exp(-dt * 2.5));
    const Dp = D * (1.07 - 0.07 * Math.min(1, Math.max(0, (this.tau - CUT) / 2.2))); // a slow push-in over the shot (the lens is solved for D)
    cam.position.set(c.x + c.ux * Dp, CLOSE_Y, c.z + c.uz * Dp); cam.lookAt(c.x, lookY, c.z);
    cam.fov = c.fov; cam.updateProjectionMatrix();
    this.focus.set(c.x, 1.0, c.z); this.close = true;
  }
  /** Pass 27 (critic round 11: the push-in swung across the pitch while the GOAL graphic was shrinking, then sat high and wide with the
   *  hug small in the lower middle under the ad boards). Now: the broadcast shot holds while the graphic animates, then ONE hard cut
   *  (CUT s after the goal, after the graphic's shrink ends at 1.6 s and before its fade-out at ~3.06 s) to a close camera at chest
   *  height on the broadcast side of the group, ~10 m away, framing the scorer + team-mates at ~44% of the frame height, centred,
   *  following them (a damped follow with a little lead while the scorer still runs). Its azimuth is fixed at the cut (same side as the
   *  broadcast camera: no line cross), turned along the touchline only as far as needed to stay inside the board surround.
   *  When the celebration window is too short for the shot (online squeezed plans), the old push-in is used. */
  camera(cam, dt) {
    const g = this.g; if (!g || !g.path) { this.k = 0; this.close = false; return; }
    if (g.cele >= CUT + 1.2) {
      if (this.tau < CUT || !this.grp) { this.close = false; return; } // hold the broadcast shot through the graphic's animation
      this._closeCam(cam, dt); return;
    }
    const want = this.tau > T_SCORER + 0.25 ? 1 : 0; this.k += (want - this.k) * (1 - Math.exp(-dt * 2.6));
    const k = this.k * this.k * (3 - 2 * this.k); if (k < 0.002) return;
    // where the normal camera looks (its view ray on the turf), then blend position / target / lens toward a tighter shot from the same side
    cam.getWorldDirection(this._d); const tt = this._d.y < -0.01 ? (1 - cam.position.y) / this._d.y : 40; this._g.copy(cam.position).addScaledVector(this._d, tt);
    this._p.set(this.focus.x - cam.position.x, 0, this.focus.z - cam.position.z); const dist = this._p.length() || 1; this._p.multiplyScalar(1 / dist);
    const near = Math.min(dist, 24), px = this.focus.x - this._p.x * near, pz = this.focus.z - this._p.z * near, py = Math.min(cam.position.y, 6.5);
    cam.position.set(cam.position.x + (px - cam.position.x) * k, cam.position.y + (py - cam.position.y) * k, cam.position.z + (pz - cam.position.z) * k);
    this._g.lerp(this.focus, k); cam.lookAt(this._g);
    cam.fov += (Math.min(cam.fov, 21) - cam.fov) * k; cam.updateProjectionMatrix();
    // pass 24: the GOAL graphic fills the top ~45% of the frame; centred on the scorer's chest, the close shot put the celebrating
    // players' heads under it. Tilt up so the focus sits ~24% of the half-height below the centre (heads below the graphic, team-mates arriving from below still in frame).
    cam.rotateX(Math.atan(0.24 * Math.tan((cam.fov * Math.PI) / 360)) * k);
  }
}
