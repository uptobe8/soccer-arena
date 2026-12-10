// Touch controls (phones / tablets): floating left stick + context-switched action buttons on the right.
// Everything feeds the SAME Input object the keyboard and gamepad use (input.touch for the analog stick / held
// modifiers, input._press/_release for chargeable kicks, input.edges for one-frame actions), so open play, set pieces,
// penalties and kick-offs all run through one code path. Shown only on touch devices (pointer: coarse, or after the
// first touch event); never on desktop.

export const STICK_RADIUS = 52; // px: knob travel
export const STICK_DEAD = 0.14; // fraction of the radius
export const STICK_SPRINT = 0.97; // pushed to the edge = sprint

/** Button set per context. Slots are fixed screen positions, so a thumb resting on "Shoot" lands on "Tackle" after a turnover. */
export function touchButtons(attacking) {
  return attacking
    ? [{ id: 'shoot', label: 'Tiro', slot: 'big' }, { id: 'pass', label: 'Pase', slot: 'a' }, { id: 'through', label: 'Al hueco', slot: 'b' }, { id: 'lob', label: 'Centro', slot: 'c' }, { id: 'sprint', label: 'Correr', slot: 'd' }]
    : [{ id: 'tackle', label: 'Entrada', slot: 'big' }, { id: 'switch', label: 'Cambiar', slot: 'a' }, { id: 'slide', label: 'Deslizar', slot: 'b' }, { id: 'press', label: 'Presión', slot: 'c' }, { id: 'sprint', label: 'Correr', slot: 'd' }];
}

/** Screen-space thumb offset (px, y down) -> stick {x right, y up} in 0..1 with a rescaled deadzone, plus edge-sprint. */
export function stickVector(dx, dy, radius = STICK_RADIUS, dead = STICK_DEAD) {
  const raw = Math.hypot(dx, dy) / radius;
  if (raw < dead) return { x: 0, y: 0, mag: 0, sprint: false };
  const mag = Math.min(1, (raw - dead) / (1 - dead)), k = mag / (raw * radius);
  return { x: dx * k, y: -dy * k, mag, sprint: raw >= STICK_SPRINT };
}

/** Apply a touch button press / release to an Input (pure mapping; tested in touch.test.mjs). */
export function touchAction(input, id, down) {
  const t = input.touch;
  input.usingPad = false; input.usingTouch = true;
  switch (id) {
    case 'pass': case 'shoot': case 'through': case 'lob': if (down) input._press(id); else input._release(id); break;
    case 'tackle': if (down) input.edges.tackle = true; break;
    case 'slide': if (down) input.edges.slide = true; break;
    case 'switch': if (down) input.edges.switchPlayer = true; break;
    case 'sprint': t.sprintBtn = down; break;
    case 'press': t.press = down; break;
  }
}
/** Drop a held button without firing it (context changed under the thumb, controls hidden). */
export function touchCancel(input, id) {
  if (id in input.held) { input.held[id] = false; input.hold[id] = 0; }
  else if (id === 'sprint') input.touch.sprintBtn = false;
  else if (id === 'press') input.touch.press = false;
}

export function isTouchDevice() {
  try { return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || navigator.maxTouchPoints > 0 && window.matchMedia('(hover: none)').matches; } catch { return false; }
}

export class TouchControls {
  constructor(input, parent, { onPause, onEnable } = {}) {
    this.input = input; this.onPause = onPause; this.onEnable = onEnable; this.enabled = false; this.visible = false; this.attacking = null; this.defSince = 0;
    this.stick = null; // { id, x0, y0 }
    this.btnTouch = new Map(); // touch identifier -> button id
    const root = this.root = document.createElement('div');
    root.id = 'touch'; root.className = 'hidden';
    root.innerHTML = `<div class="tc-zone"></div><div class="tc-stick idle"><i></i></div>
      <div class="tc-btns">${['big', 'a', 'b', 'c', 'd'].map((s) => `<button class="tc-btn s-${s}" data-slot="${s}" tabindex="-1"><span></span></button>`).join('')}</div>
      <button class="tc-pause" aria-label="Pausa" tabindex="-1"><i></i><i></i></button>
      <div class="tc-rotate">Rotate your phone for the best view</div>`;
    parent.appendChild(root);
    this.base = root.querySelector('.tc-stick'); this.knob = this.base.firstChild;
    this.slots = {}; for (const b of root.querySelectorAll('.tc-btn')) this.slots[b.dataset.slot] = b;
    const opts = { passive: false };
    root.addEventListener('touchstart', (e) => this._start(e), opts);
    root.addEventListener('touchmove', (e) => this._move(e), opts);
    root.addEventListener('touchend', (e) => this._end(e), opts);
    root.addEventListener('touchcancel', (e) => this._end(e), opts);
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    root.querySelector('.tc-pause').addEventListener('click', () => this.onPause && this.onPause());
    document.addEventListener('gesturestart', (e) => e.preventDefault()); // iOS pinch zoom
    if (isTouchDevice()) this.enable();
    else window.addEventListener('touchstart', () => this.enable(), { once: true, passive: true });
    this.setContext(true);
  }
  enable() {
    if (this.enabled) return; this.enabled = true;
    document.documentElement.classList.add('touch');
    this.input.usingTouch = true;
    const skip = document.querySelector('#replay small'); if (skip) skip.textContent = 'toca para omitir';
    if (this.onEnable) this.onEnable();
    this._apply();
  }
  /** Called every frame: show while a match is live (no menu / pause overlay), labels follow possession. */
  update(visible, attacking) {
    if (visible !== this.visible) { this.visible = visible; if (!visible) this.cancelAll(); this._apply(); }
    if (!visible) return;
    // a dribble has loose-ball frames between touches: switch to the defending set only once it has lasted ~0.3 s (attack at once)
    const now = performance.now();
    if (attacking) this.defSince = 0; else if (!this.defSince) this.defSince = now;
    const want = attacking || (this.attacking && now - this.defSince < 300) ? true : false;
    if (want !== this.attacking) this.setContext(want);
  }
  _apply() { this.root.classList.toggle('hidden', !(this.enabled && this.visible)); document.documentElement.classList.toggle('touch-play', this.enabled && this.visible); }
  setContext(attacking) {
    const prev = this.attacking; this.attacking = attacking;
    if (prev !== null) for (const [tid, id] of this.btnTouch) if (id !== 'sprint') { touchCancel(this.input, id); this.btnTouch.delete(tid); } // labels swap under the thumb: drop the old action
    for (const b of touchButtons(attacking)) { const el = this.slots[b.slot]; el.dataset.act = b.id; el.firstChild.textContent = b.label; el.classList.toggle('def', !attacking); }
    this._pressedState();
  }
  cancelAll() {
    for (const id of this.btnTouch.values()) touchCancel(this.input, id);
    this.btnTouch.clear(); this._stickEnd();
    this._pressedState();
  }
  _pressedState() { const on = new Set(this.btnTouch.values()); for (const el of Object.values(this.slots)) el.classList.toggle('on', on.has(el.dataset.act)); }
  _btnAt(t) { const el = document.elementFromPoint(t.clientX, t.clientY); return el && el.closest && el.closest('.tc-btn'); }
  _start(e) {
    if (!this.visible) return;
    if (!(e.target.closest && e.target.closest('.tc-pause'))) e.preventDefault(); // no scroll / zoom / long-press / synthetic mouse (the pause button keeps its click)
    for (const t of e.changedTouches) {
      const btn = this._btnAt(t);
      if (btn) { const id = btn.dataset.act; this.btnTouch.set(t.identifier, id); touchAction(this.input, id, true); continue; }
      if (!this.stick && t.clientX < window.innerWidth * 0.5) {
        const r = STICK_RADIUS, x0 = Math.max(r + 8, Math.min(window.innerWidth * 0.5 - r, t.clientX)), y0 = Math.max(r + 8, Math.min(window.innerHeight - r - 8, t.clientY));
        this.stick = { id: t.identifier, x0, y0 };
        this.base.classList.remove('idle'); this.base.style.left = x0 + 'px'; this.base.style.top = y0 + 'px';
        this._stickTo(t.clientX, t.clientY);
      }
    }
    this._pressedState();
  }
  _move(e) {
    e.preventDefault();
    for (const t of e.changedTouches) if (this.stick && t.identifier === this.stick.id) this._stickTo(t.clientX, t.clientY);
  }
  _end(e) {
    if (!(e.target.closest && e.target.closest('.tc-pause'))) e.preventDefault(); // (the pause button needs its synthesized click)
    for (const t of e.changedTouches) {
      if (this.stick && t.identifier === this.stick.id) this._stickEnd();
      const id = this.btnTouch.get(t.identifier);
      if (id) { this.btnTouch.delete(t.identifier); if (e.type === 'touchcancel') touchCancel(this.input, id); else touchAction(this.input, id, false); }
    }
    this._pressedState();
  }
  _stickTo(x, y) {
    const s = this.stick, r = STICK_RADIUS; let dx = x - s.x0, dy = y - s.y0;
    const d = Math.hypot(dx, dy); if (d > r) { dx *= r / d; dy *= r / d; }
    this.knob.style.transform = `translate(${dx}px,${dy}px)`;
    const v = stickVector(x - s.x0, y - s.y0), T = this.input.touch;
    T.mx = v.x; T.my = v.y; T.sprint = v.sprint; this.input.usingPad = false; this.input.usingTouch = true;
    this.base.classList.toggle('sprint', v.sprint);
  }
  _stickEnd() {
    this.stick = null; const T = this.input.touch; T.mx = T.my = 0; T.sprint = false;
    this.base.classList.add('idle'); this.base.classList.remove('sprint'); this.base.style.left = ''; this.base.style.top = ''; this.knob.style.transform = '';
  }
}
