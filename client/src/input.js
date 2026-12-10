// Keyboard + gamepad -> InputState (world space). Edges (release/press) are latched until poll().
const KEYS = {
  up: ['KeyW', 'ArrowUp'], down: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft', 'ShiftRight'], pass: ['Space', 'KeyJ'], shoot: ['KeyK'], through: ['KeyL'], lob: ['KeyI'],
  tackle: ['KeyH'], slide: ['KeyG'], switch: ['KeyQ'], skill: ['KeyE'],
  finesse: ['KeyU'], driven: ['KeyO'], chip: ['AltLeft', 'KeyN'], jockey: ['ControlLeft', 'KeyM'], press: ['KeyF'], rush: ['KeyT'],
};
const CHARGE_TIME = 0.9; // s to full power
const TOUCH0 = () => ({ mx: 0, my: 0, sprint: false, sprintBtn: false, press: false });
const EDGE0 = () => ({ tackle: false, slide: false, switchPlayer: false, skill: false, camera: false, callShort: false });

export function attackingControls(view, team) {
  if (view?.setPiece) return view.setPiece.team === team;
  if (!view?.ball) return false;
  const { owner, receiver } = view.ball;
  if (owner != null) return view.players.some(p => p.id === owner && p.team === team);
  return receiver != null && view.players.some(p => p.id === receiver && p.controlled && p.team === team);
}

export class Input {
  constructor() {
    this.down = new Set(); this.seq = 0; this.hold = { pass: 0, shoot: 0, through: 0, lob: 0 }; this.held = { pass: false, shoot: false, through: false, lob: false };
    this.rel = { pass: 0, shoot: 0, through: 0, lob: 0 }; this.edges = EDGE0();
    this.padPrev = {}; this.onCamera = null; this.onPause = null; this.onControls = null; this.enabled = true;
    this.padLBt = 0; this.stickArmed = true;
    this.touch = TOUCH0(); this.usingTouch = false; // touch.js writes the virtual stick / held modifiers here (one input path)
    window.addEventListener('keydown', (e) => this._key(e, true)); window.addEventListener('keyup', (e) => this._key(e, false));
    window.addEventListener('blur', () => this.reset());
  }
  reset() {
    this.down.clear(); this.flick = null; this.edges = EDGE0(); this.touch = TOUCH0();
    for (const n in this.held) { this.held[n] = false; this.hold[n] = this.rel[n] = 0; }
  }
  _is(code, name) { return KEYS[name].includes(code); }
  _press(name) { if (name in this.held && !this.held[name]) { this.held[name] = true; this.hold[name] = 0; } }
  _release(name) { if (this.held[name]) { this.rel[name] = Math.max(0.05, Math.min(1, this.hold[name] / CHARGE_TIME)); this.held[name] = false; } }
  _key(e, isDown) {
    if (!this.enabled) return;
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'AltLeft'].includes(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.usingPad = false; this.usingTouch = false;
    const c = e.code;
    if (isDown) this.down.add(c); else this.down.delete(c);
    if (isDown && c === 'Tab' && this.onControls) this.onControls();
    if (isDown && (c === 'KeyP') && this.onPause) this.onPause();
    for (const n of ['pass', 'shoot', 'through', 'lob']) if (this._is(c, n)) isDown ? this._press(n) : this._release(n);
    if (isDown) {
      if (this._is(c, 'tackle')) { if (this._sprintKey()) this.edges.slide = true; else this.edges.tackle = true; }
      if (this._is(c, 'slide')) this.edges.slide = true;
      if (this._is(c, 'switch')) this.edges.switchPlayer = true;
      if (this._is(c, 'skill')) this.edges.skill = true;
      if (c === 'KeyR') this.edges.callShort = true;
      if (c === 'KeyC') this.edges.camera = true;
    }
  }
  _sprintKey() { return KEYS.sprint.some((k) => this.down.has(k)); }
  _anyKey(n) { return KEYS[n].some((k) => this.down.has(k)); }
  charge() {
    let best = null, bt = 0;
    for (const n of ['pass', 'shoot', 'through', 'lob']) if (this.held[n] && (best === null || this.hold[n] < bt)) { best = n; bt = this.hold[n]; }
    return best ? { kind: best, power: Math.min(1, bt / CHARGE_TIME) } : null;
  }
  /** Gamepad (standard layout), context-switched by possession. */
  _pad(dt, atk, basis, restart) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : []; const pad = [...pads].find((p) => p && p.connected);
    if (!pad) { this.usingPad = false; this.flick = null; this.stickArmed = true; return null; }
    const b = (i) => !!(pad.buttons[i] && pad.buttons[i].pressed), P = this.padPrev;
    const dz = (x, y, d = 0.18) => { const m = Math.hypot(x, y); if (m < d) return [0, 0]; const k = Math.min(1, (m - d) / (1 - d)) / m; return [x * k, y * k]; };
    const [lx, ly] = dz(pad.axes[0] || 0, pad.axes[1] || 0), [rx, ry] = dz(pad.axes[2] || 0, pad.axes[3] || 0, 0.25);
    if (lx || ly || rx || ry || pad.buttons.some(button => button.pressed)) this.usingPad = true;
    const o = { mx: lx, my: -ly, rx, ry, sprint: b(7) || (pad.buttons[7] && pad.buttons[7].value > 0.5), finesse: false, chip: false, driven: false, jockey: false, shield: false, press: false, rush: false };
    const A = b(0), B = b(1), X = b(2), Y = b(3), LB = b(4), RB = b(5), LT = b(6) || (pad.buttons[6] && pad.buttons[6].value > 0.5);
    const edge = (id, now, f) => { if (now && !P[id]) f(); P[id] = now; };
    if (atk) {
      for (const [n, v] of [['pass', A], ['shoot', B], ['through', X], ['lob', Y]]) { const was = !!P['b' + n]; if (v && !was) this._press(n); if (!v && was) this._release(n); P['b' + n] = v; }
      o.finesse = RB && !LB; o.chip = LB && !RB; o.driven = RB && LB; o.shield = LT;
      
    } else {
      for (const n of ['pass', 'shoot', 'through', 'lob']) {
        if (P['b' + n]) { this.held[n] = false; this.hold[n] = 0; P['b' + n] = false; }
      }
      o.press = A; o.rush = Y; o.jockey = LT;
      edge('B', B, () => { this.edges.tackle = true; }); edge('X', X, () => { this.edges.slide = true; });
      // LB tap = switch player
      if (LB && !P.lb) this.padLBt = 0; if (LB) this.padLBt += dt; if (!LB && P.lb && this.padLBt < 0.25) this.edges.switchPlayer = true; P.lb = LB;
    }
    edge('r3', b(11), () => { this.edges.skill = true; }); edge('l3', b(10), () => { this.edges.callShort = true; });
    edge('start', b(9), () => { if (this.onPause) this.onPause(); }); edge('back', b(8), () => { if (this.onControls) this.onControls(); });
    edge('dup', b(12), () => { this.edges.camera = true; });
    // A quick flick and release takes a directional touch. Holding the stick aims
    // a pass or shot. Defenders switch immediately in the indicated direction.
    const rm = Math.hypot(rx, ry);
    if (rm > .78 && this.stickArmed) {
      this.stickArmed = false;
      if (!atk && !restart) this.edges.switchPlayer = true;
      else if (atk && !restart) this.flick = {
        x: basis.right.x*rx - basis.up.x*ry, z: basis.right.z*rx - basis.up.z*ry, age: 0,
      };
    }
    if (this.flick) {
      this.flick.age += dt;
      if (!atk || restart || A || B || X || Y || this.charge() || Object.values(this.rel).some(Boolean) || this.flick.age > .22) this.flick = null;
      else if (rm < .35 || this.edges.skill) {
        this.edges.skill = true; this.edges.skillX = this.flick.x; this.edges.skillZ = this.flick.z;
        this.flick = null;
      }
    }
    if (rm < .35) this.stickArmed = true;
    return o;
  }
  /** basis = {right, up} world-space screen axes; ctx = {hasBall}. Returns an InputState and clears edges. */
  poll(dt, basis, ctx = { hasBall: true }) {
    for (const n in this.held) if (this.held[n]) this.hold[n] += dt;
    const atk = ctx.hasBall;
    const pad = this._pad(dt, atk, basis, ctx.restart);
    let sx = (this._anyKey('right') ? 1 : 0) - (this._anyKey('left') ? 1 : 0), sy = (this._anyKey('up') ? 1 : 0) - (this._anyKey('down') ? 1 : 0);
    const km = Math.hypot(sx, sy); if (km > 1) { sx /= km; sy /= km; }
    let sprint = this._sprintKey();
    if (pad && Math.hypot(pad.mx, pad.my) > Math.hypot(sx, sy)) { sx = pad.mx; sy = pad.my; }
    if (pad && pad.sprint) sprint = true;
    const T = this.touch;
    if (Math.hypot(T.mx, T.my) > Math.hypot(sx, sy)) { sx = T.mx; sy = T.my; }
    if (T.sprint || T.sprintBtn) sprint = true;
    const W = (x, y) => [basis.right.x * x + basis.up.x * y, basis.right.z * x + basis.up.z * y];
    const [mx, mz] = W(sx, sy);
    const kj = this._anyKey('jockey');
    const st = {
      seq: ++this.seq, moveX: mx, moveZ: mz, sprint,
      pass: this.rel.pass, through: this.rel.through, lob: this.rel.lob, shoot: this.rel.shoot,
      tackle: this.edges.tackle, slide: this.edges.slide, switchPlayer: this.edges.switchPlayer, skill: this.edges.skill, callShort: this.edges.callShort,
      finesse: this._anyKey('finesse') || !!(pad && pad.finesse), driven: this._anyKey('driven') || !!(pad && pad.driven), chipMod: this._anyKey('chip') || !!(pad && pad.chip),
      jockey: (!atk && (kj || !!(pad && pad.jockey))), shield: (atk && (kj || !!(pad && pad.shield))),
      teamPress: this._anyKey('press') || !!(pad && pad.press) || T.press, rushKeeper: this._anyKey('rush') || !!(pad && pad.rush),
    };
    if (ctx.restart && this.charge()) st.charging = true;
    if (this.edges.skillX !== undefined) { st.skillX = this.edges.skillX; st.skillZ = this.edges.skillZ; }
    if (pad && (pad.rx || pad.ry)) { const [ax, az] = W(pad.rx, -pad.ry); st.aimX = ax; st.aimZ = az; }
    const cam = this.edges.camera;
    for (const n in this.rel) this.rel[n] = 0;
    this.edges = EDGE0();
    if (cam && this.onCamera) this.onCamera();
    return st;
  }
}
/** Copy of an input state with one-frame edges cleared (for extra sim sub-steps within one render frame). */
export function stripEdges(s) { return { ...s, pass: 0, through: 0, lob: 0, shoot: 0, tackle: false, slide: false, switchPlayer: false, skill: false, callShort: false }; }
