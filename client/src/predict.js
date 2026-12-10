// Client-side prediction for the locally controlled player (online mode).
// Runs the shared locomotion (read-only import) from my own inputs, and reconciles with server snapshots:
// server state is rewound to "when my inputs had arrived" (now - RTT), buffered inputs are replayed on top, and the visual
// difference is bled off smoothly (error correction) instead of snapping.
import { locomote } from '../../shared/player.js';
import { angDiff, clamp } from '../../shared/util.js';

const ONESHOT = new Set(['pass', 'shoot', 'lob', 'tackle', 'slide', 'header', 'fall', 'receive', 'gk_catch', 'gk_throw', 'gk_dive_left', 'gk_dive_right', 'celebrate', 'dejected', 'stumble']);

export class Predictor {
  constructor() { this.reset(); }
  reset() {
    this.id = -1; this.num = null; this.st = null; this.off = { x: 0, z: 0 }; this.inputs = []; this.enabled = false;
    this.stats = { n: 0, sum: 0, max: 0, last: 0, snaps: 0, corrSum: 0, corrMax: 0 };
  }
  _mk(p) { const motion = p.motion || {}; return { x: p.x, z: p.z, vx: p.vx, vz: p.vz, facing: p.facing, stamina: p.stamina ?? 1, tired: motion.tired ?? false, speedMul: p.speedMul ?? 1, drib: motion.drib ?? 0.82, recv: motion.recv ?? 0, slow: motion.slow ?? 0, turn: motion.turn ?? 0, stun: motion.stun ?? 0 }; }
  _move(st, inp, dt) {
    const owns = this.owner === this.id;
    let cap = (owns ? 0.92 : 1) * (st.recv > 0 ? 0.75 : 1), noTurn = false, fast = false;
    if (st.slow > 0) cap *= 0.45; if (st.turn > 0) cap *= 0.4; if (st.stun > 0) cap *= 0.2;
    if (inp.jockey && !owns) {
      const target = this.carrier || this.ball;
      if (target) { const want = Math.atan2(target.z - st.z, target.x - st.x); st.facing += clamp(angDiff(want, st.facing), -12 * dt, 12 * dt); }
      cap = 0.43; noTurn = fast = true;
    } else if (inp.shield && owns) {
      cap *= 0.5; fast = true;
      if (this.opponent && Math.hypot(st.x - this.opponent.x, st.z - this.opponent.z) < 6) {
        const away = Math.atan2(st.z - this.opponent.z, st.x - this.opponent.x); st.facing += clamp(angDiff(away, st.facing), -10 * dt, 10 * dt); noTurn = true;
      }
    }
    locomote(st, inp.dx, inp.dz, inp.sprint && !(inp.jockey && !owns) && !(inp.shield && owns), dt, { cap, noTurn, fastAccel: fast, carrying: owns });
    for (const key of ['recv', 'slow', 'turn', 'stun']) st[key] = Math.max(0, st[key] - dt);
  }
  /** call every frame with the same InputState that is sent (world-space move) */
  step(dt, inp, phase) {
    const input = { dt, dx: inp.moveX || 0, dz: inp.moveZ || 0, sprint: !!inp.sprint, shield: !!inp.shield, jockey: !!inp.jockey };
    this.inputs.push(input);
    if (this.inputs.length > 240) this.inputs.shift();
    if (!this.st || !this.enabled) return;
    this._move(this.st, input, dt);
    // bleed off the visual error
    const k = 1 - Math.exp(-10 * dt); this.off.x -= this.off.x * k; this.off.z -= this.off.z * k;
  }
  /** newest raw snapshot; rtt in seconds; ageSec = time since it arrived (0 when called on arrival) */
  onSnapshot(s, rtt, myTeam) {
    const me = s.players.find((p) => p.controlled && p.team === myTeam);
    if (!me) { this.enabled = false; return; }
    if (me.id !== this.id || me.num !== this.num) {
      this.id = me.id; this.num = me.num; this.st = this._mk(me); this.off = { x: 0, z: 0 }; this.inputs = [];
    }
    this.owner = s.ball?.owner ?? null; this.ball = s.ball || null;
    this.carrier = s.players.find(p => p.id === this.owner && p.team !== myTeam) || null;
    const opponents = s.players.filter(p => p.team !== myTeam && p.x != null && p.z != null);
    this.opponent = opponents.reduce((best, p) => !best || Math.hypot(p.x - me.x, p.z - me.z) < Math.hypot(best.x - me.x, best.z - me.z) ? p : best, null);
    this.enabled = s.phase === 'play' && (me.motion?.free ?? !ONESHOT.has(me.anim)) && me.role !== undefined;
    this.stats.snaps++;
    if (!this.enabled) { this.st = this._mk(me); this.off = { x: 0, z: 0 }; return; }
    // rewind: server state reflects my inputs up to ~(now - rtt); replay what I pressed since
    const old = this.st ? { x: this.st.x + this.off.x, z: this.st.z + this.off.z } : { x: me.x, z: me.z };
    const ns = this._mk(me);
    let need = Math.max(0, rtt), i = this.inputs.length - 1, acc = 0; const seq = [];
    while (i >= 0 && acc < need) { seq.push(this.inputs[i]); acc += this.inputs[i].dt; i--; }
    for (let k = seq.length - 1; k >= 0; k--) this._move(ns, seq[k], seq[k].dt);
    const ex = old.x - ns.x, ez = old.z - ns.z, err = Math.hypot(ex, ez);
    this.stats.n++; this.stats.sum += err; this.stats.max = Math.max(this.stats.max, err); this.stats.last = err;
    this.st = ns;
    if (err > 3) this.off = { x: 0, z: 0 }; else { this.off = { x: ex, z: ez }; this.stats.corrSum += err; this.stats.corrMax = Math.max(this.stats.corrMax, err); }
  }
  /** visual state or null */
  visual() { return this.enabled && this.st ? { x: this.st.x + this.off.x, z: this.st.z + this.off.z, vx: this.st.vx, vz: this.st.vz, facing: this.st.facing } : null; }
}
