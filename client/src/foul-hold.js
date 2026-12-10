// Pass 28: a broadcast beat after a foul / penalty / offside whistle (view only, never the sim).
// The sim restarts on the whistle tick itself: the ball is placed on the spot, the fouler is moved 9.15 m away, the wall and the
// taker are placed, and the set-piece camera used to cut in ~0.15 s later - the victim's stumble was never seen. Here the last
// open-play frame is CONTINUED for HOLD seconds on the broadcast camera: everybody pulls up (velocity bled off), the victim and
// the fouler play the sim's own contact clips (stumble / fall / shirt_pull ...) from the live snapshot, the ball rolls on and
// stops, the bystanders near the incident turn to look at it. Then the usual dip to black reveals the live set-up.
// Desync safety: nothing here feeds back into the sim. The hold never outlasts the sim's own restart clock (it ends 0.45 s before
// `setPiece.kickIn` and at once if the taker starts a kick, the phase leaves the restart, or a button is pressed); while it runs
// main.js sends a neutral input (the taker is not aimed / struck unseen).
const HOLD = 1.25;                 // seconds on the incident
const LOCO = /^(idle|gk_idle|walk|jog|run|sprint)$/;
const REASONS = { foul: 1, penalty: 1, offside: 1 };

export class FoulHold {
  constructor() { this.base = null; this.h = null; this.foul = null; this.started = null; }
  reset() { this.base = null; this.h = null; this.foul = null; this.started = null; }
  get active() { return !!this.h; }
  /** focus point for the broadcast camera while holding ({x, z, k}) or null */
  get focus() { return this.h ? this.h.focus : null; }
  skip() { if (this.h) this.h.end = true; }

  /** live: the frame's view (after interpolation / prediction); events: this frame's sim events. Returns the view to present. */
  apply(live, events, dt) {
    this.started = null;
    if (!live) return live;
    let wh = null;
    for (const e of events) {
      if (e.type === 'foul') this.foul = { victim: e.victim, by: e.player, team: e.team, kind: e.kind, t: live.t };
      if (e.type === 'whistle' && REASONS[e.reason]) wh = e;
    }
    if (this.h) {
      const h = this.h, sp = live.setPiece, tk = sp && live.players.find((p) => p.id === sp.taker);
      h.tau += Math.max(0, Math.min(0.1, dt));
      const kicking = (sp && sp.kickAt != null) || (tk && tk.contactT > 0);
      if (h.end || h.tau >= h.dur || live.phase !== h.phase || !sp || kicking || live.t < h.t0 - 0.05) { this.h = null; this.base = null; return live; }
      return this._synth(live);
    }
    if (live.phase === 'play') { this.base = live; return live; }
    const base = this.base; this.base = null;
    if (!wh || !base || live.phase !== 'freekick' || !live.setPiece || live.t - base.t > 0.35) return live;
    const kickIn = live.setPiece.kickIn ?? 1.8;
    // a human side's restart: the sim's idle clock (setPiece.autoIn, 4 s on Assisted) runs from the whistle; leave him >= 2.9 s of it
    const autoIn = live.setPiece.autoIn, dur = Math.min(HOLD, kickIn - 0.45, autoIn != null ? autoIn - 2.9 : HOLD);
    if (dur < 0.6) return live;
    const f = this.foul && live.t - this.foul.t < 0.5 && wh.reason !== 'offside' ? this.foul : null;
    const v = f && base.players.find((p) => p.id === f.victim);
    const b = base.ball, o = b.owner != null ? base.players.find((p) => p.id === b.owner) : null;
    this.h = { t0: live.t, tau: 0, dur, phase: live.phase, base, f, reason: wh.reason, loco: new Map(),
      ball: { x: b.x, y: b.y || 0, z: b.z, vx: o ? o.vx * 1.15 : b.vx || 0, vy: o ? 0 : b.vy || 0, vz: o ? o.vz * 1.15 : b.vz || 0 },
      ix: v ? v.x : b.x, iz: v ? v.z : b.z, focus: null };
    this.started = { reason: wh.reason, foul: f, team: wh.team };
    return this._synth(live);
  }

  _synth(live) {
    const h = this.h, base = h.base, T = h.tau, f = h.f;
    const out = [];
    for (const bp of base.players) {
      const lp = live.players.find((q) => q.id === bp.id);
      if (!lp || lp.cards === 2) continue;
      const inv = f && (bp.id === f.victim || bp.id === f.by);
      const tau = inv ? 0.32 : 0.55, k = Math.exp(-T / tau), dec = tau * (1 - k);
      const x = bp.x + (bp.vx || 0) * dec, z = bp.z + (bp.vz || 0) * dec, vx = (bp.vx || 0) * k, vz = (bp.vz || 0) * k;
      const sp = Math.hypot(vx, vz);
      let p;
      if (inv && !LOCO.test(lp.anim || '')) { // the sim's own contact clip (stumble, fall, shirt_pull, tackle, slide ...)
        p = { ...bp, anim: lp.anim, animT: lp.animT, animDur: lp.animDur, x, z, vx, vz, speed: sp };
        if (lp.slideFoot) p.slideFoot = lp.slideFoot;
      } else if (!LOCO.test(bp.anim || '') && (bp.animT || 0) + T < Math.max(0.35, bp.animDur || 0.5)) { // a kick / tackle in progress finishes
        p = { ...bp, animT: (bp.animT || 0) + T, x, z, vx, vz, speed: sp };
      } else {
        const gk = bp.role === 'GK', want = sp > 5.6 ? 'sprint' : sp > 2.6 ? 'jog' : sp > 0.7 ? 'walk' : gk ? 'gk_idle' : 'idle';
        let L = h.loco.get(bp.id); if (!L || L.anim !== want) { L = { anim: want, t0: T }; h.loco.set(bp.id, L); }
        let facing = bp.facing;
        // bystanders who have pulled up turn toward the incident (eased, at most ~70 degrees)
        const dx = h.ix - x, dz = h.iz - z, dd = Math.hypot(dx, dz);
        if (!inv && sp < 2 && dd > 1.5 && dd < 30) {
          let d = Math.atan2(dz, dx) - facing; d = Math.atan2(Math.sin(d), Math.cos(d));
          const w = Math.max(0, Math.min(1, (T - 0.35) / 0.6)); facing += Math.max(-1.2, Math.min(1.2, d)) * w * w * (3 - 2 * w);
        }
        p = { ...bp, anim: want, animT: T - L.t0, animDur: 0, x, z, vx, vz, facing, speed: sp };
        delete p.contactT; delete p.kickFoot; delete p.strike;
      }
      out.push(p);
    }
    // the ball: rolls on (or drops) and stops; nobody has it
    const B = h.ball, kb = Math.exp(-T / 0.9), db = 0.9 * (1 - kb);
    const y = B.y > 0.2 ? Math.max(0.11, B.y + B.vy * T - 4.9 * T * T) : 0.11;
    const ball = { ...base.ball, x: B.x + B.vx * db, y, z: B.z + B.vz * db, vx: B.vx * kb, vy: 0, vz: B.vz * kb, owner: null };
    delete ball.receiver;
    // camera: between the incident (the victim, eased with him) and the ball
    const vic = f && out.find((p) => p.id === f.victim);
    if (vic) { h.ix = vic.x; h.iz = vic.z; }
    const kf = Math.min(1, T / 0.45);
    h.focus = { x: (h.ix * 2 + ball.x) / 3, z: (h.iz * 2 + ball.z) / 3, k: kf * kf * (3 - 2 * kf) };
    return { ...live, phase: 'play', setPiece: undefined, ball, players: out, events: [], foulHold: true,
      hud: { ...(base.hud || {}), receiver: [null, null], ballLand: null } };
  }
}
