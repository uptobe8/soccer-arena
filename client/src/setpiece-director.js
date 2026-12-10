// Client-side staging of set-piece kicks (view only, never the sim), in the spirit of goal-director.js.
//   taker   the sim runs him onto the ball with u^2 easing: top speed (about 6 m/s) exactly at contact, so he sprints through the
//           ball. Here the same path (his mark -> 0.6 m short of the ball) is re-timed: a beat standing, three jogging strides,
//           slowing into the plant; he is at the sim's own contact position on the sim's contact tick, then eases back onto the sim.
//   wall    jumps as the shot is struck ('walljump' event; fallback: a shot from a free kick with setPiece.wall ids)
// Everything keys off optional snapshot fields (player.contactT, setPiece.wall) and does nothing without them.
const STAND = 0.24;          // fraction of the delay spent standing before the first step
const hash = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
// progress 0..1 over the moving part: accelerate (30%), cruise, brake to 30% of top speed at contact
const A0 = 0.3, A1 = 0.72, END_V = 0.3, AREA = A0 / 2 + (A1 - A0) + (1 - A1) * (1 + END_V) / 2;
function prog(w) {
  if (w <= 0) return 0; if (w >= 1) return 1;
  let s;
  if (w < A0) s = w * w / (2 * A0);
  else if (w < A1) s = A0 / 2 + (w - A0);
  else { const u = (w - A1) / (1 - A1); s = A0 / 2 + (A1 - A0) + (1 - A1) * (u - (1 - END_V) * u * u / 2); }
  return s / AREA;
}

export class SetPieceDirector {
  constructor() { this.run = null; this.jump = null; this.lastT = 0; }
  reset() { this.run = null; this.jump = null; }
  notify(e, view) {
    if (e.type === 'walljump' && Array.isArray(e.players)) this.jump = { t: e.t ?? view?.t ?? this.lastT, ids: e.players };
  }
  apply(view) {
    const t = view.t ?? 0, dt = Math.max(0, Math.min(0.1, t - this.lastT)); this.lastT = t;
    if (this.jump && (t - this.jump.t > 1.2 || t < this.jump.t - 0.05)) this.jump = null;
    const sp = view.setPiece;
    let run = this.run;
    if (run && (t < run.t - 0.05 || t - run.t > 14)) run = this.run = null;
    // ---- start: the taker has just begun a kick with a long contact delay
    if (!run && sp && sp.taker != null) {
      const p = view.players.find((q) => q.id === sp.taker);
      if (p && p.contactT >= 0.7 && (p.animT || 0) < p.contactT - 0.25 && (p.anim === 'shoot' || p.anim === 'lob' || p.anim === 'pass')) {
        const bx = view.ball.x, bz = view.ball.z, T = p.contactT, a = p.animT || 0;
        // where the sim started him from: undo its own easing if we joined late (online, first snapshot after the start)
        const u = Math.max(0, Math.min(1, (a - 0.3 * T) / (0.7 * T))), e = u * u;
        let sx = p.x, sz = p.z;
        if (e > 0.001 && e < 0.9) { const dx = bx - p.x, dz = bz - p.z, d = Math.hypot(dx, dz), al = (d - 0.6 * (1 - e)) / (1 - e); if (d > 0.7 && al < 6) { sx = bx - dx / d * al; sz = bz - dz / d * al; } }
        const ax = bx - sx, az = bz - sz, al = Math.hypot(ax, az);
        if (al > 1.2 && al < 6) run = this.run = { id: p.id, t: t - a, T, sx, sz, ux: ax / al, uz: az / al, reach: al - 0.6, x: p.x, z: p.z, done: false };
      }
    }
    if (!run && !this.jump) return view;
    const out = view.players.map((p) => {
      if (run && p.id === run.id) {
        const a = t - run.t;
        if (!run.done && p.contactT >= 0.7 && a < run.T) { // re-timed run-up
          const w = (a - STAND * run.T) / ((1 - STAND) * run.T), d = run.reach * prog(w);
          const x = run.sx + run.ux * d, z = run.sz + run.uz * d;
          const vx = dt > 0 ? (x - run.x) / dt : 0, vz = dt > 0 ? (z - run.z) / dt : 0; run.x = x; run.z = z;
          return { ...p, x, z, vx, vz, facing: w < 0.8 ? Math.atan2(run.uz, run.ux) : p.facing, runup: 1 };
        }
        // after contact (or the kick was cancelled). The sim coasts him about a metre past the spot; chasing that position read as a
        // pointless little jog. He finishes his follow-through where he struck the ball, and the gap to the sim position is bled away
        // only as the sim itself moves him (2.5 m of his own travel), so the correction hides inside his next movement.
        const after = a - run.T;
        if (!run.done) { run.done = true; run.vx = (p.contactT >= 0.7 ? 1 : 0) * run.ux * 1.1; run.vz = (p.contactT >= 0.7 ? 1 : 0) * run.uz * 1.1; run.trav = 0; run.px = p.x; run.pz = p.z; run.free = false; }
        if (!run.free) { // still in the kick state: a short decelerating step through the ball
          const k = Math.exp(-dt / 0.12); run.x += run.vx * dt; run.z += run.vz * dt; run.vx *= k; run.vz *= k;
          if (p.contactT === undefined || after > 0.6) { run.free = true; run.ox = run.x - p.x; run.oz = run.z - p.z; run.px = p.x; run.pz = p.z; }
          return { ...p, x: run.x, z: run.z, vx: run.vx, vz: run.vz };
        }
        run.trav += Math.hypot(p.x - run.px, p.z - run.pz) + (after > 6 ? dt * 1.2 : 0); run.px = p.x; run.pz = p.z;
        const sc = 1 - run.trav / 2.5;
        if (sc <= 0 || Math.hypot(run.ox, run.oz) > 4) { this.run = null; return p; }
        const e = sc * sc * (3 - 2 * sc);
        return { ...p, x: p.x + run.ox * e, z: p.z + run.oz * e };
      }
      if (this.jump && this.jump.ids.includes(p.id) && (p.anim === 'idle' || p.anim === 'walk' || p.anim === 'jog')) {
        const tj = t - this.jump.t - 0.1 - hash(p.id) * 0.07; // take off just after the strike, not all on the same frame
        if (tj >= 0 && tj < 0.62) return { ...p, anim: 'header', animT: tj, contactT: 0.24, animDur: 0.62, wallJump: 1 };
      }
      return p;
    });
    return { ...view, players: out };
  }
}
