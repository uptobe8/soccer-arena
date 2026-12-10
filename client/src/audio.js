// Synthesised WebAudio sound: crowd ambience, kick thud, whistle, goal roar. No external files.
export class GameAudio {
  constructor() { this.ctx = null; this.level = 0.3; this.target = 0.3; this.muted = false; }
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    const c = this.ctx = new AC(); this.master = c.createGain(); this.applySettings(); this.master.connect(c.destination);
    this.fx = c.createGain(); this.fx.connect(this.master); this.applySettings(); this.noiseBuf = this._noise(3);
    // crowd bed: two filtered noise layers with slow modulation
    this.crowdGain = c.createGain(); this.crowdGain.gain.value = 0.0; this.crowdGain.connect(this.master);
    for (const [f, q, g] of [[420, 0.6, 1.0], [1100, 0.8, 0.5], [180, 0.5, 0.8]]) {
      const s = c.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true; const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = q;
      const gn = c.createGain(); gn.gain.value = g; s.connect(bp); bp.connect(gn); gn.connect(this.crowdGain); s.start(c.currentTime + Math.random());
      const lfo = c.createOscillator(); lfo.frequency.value = 0.07 + Math.random() * 0.15; const lg = c.createGain(); lg.gain.value = g * 0.3; lfo.connect(lg); lg.connect(gn.gain); lfo.start();
    }
  }
  applySettings(s) { if (!this.master) return; const st = s || this.st; if (st) {this.master.gain.value = st.mute ? 0 : 0.9 * st.volume; if(this.fx) this.fx.gain.value = st.fxVolume ?? 0.85; if(st.mute || !st.commentary) globalThis.speechSynthesis?.cancel();} }
  say(text) { if(!this.st?.commentary || this.st.mute || !globalThis.speechSynthesis || !globalThis.SpeechSynthesisUtterance) return; try { const u=new SpeechSynthesisUtterance(text); u.lang='es-ES'; u.volume=this.st.volume; u.rate=1.08; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch {} }
  _noise(sec) { const c = this.ctx, b = c.createBuffer(1, c.sampleRate * sec, c.sampleRate), d = b.getChannelData(0); let l = 0; for (let i = 0; i < d.length; i++) { l = l * 0.6 + (Math.random() * 2 - 1) * 0.4; d[i] = l; } return b; }
  update(dt) { if (!this.ctx) return; this.holdT = Math.max(0, (this.holdT || 0) - dt);
    this.target = Math.max(0.22 + 0.5 * (this.danger || 0), this.holdT > 0 ? this.target : this.target - dt * 0.15);
    this.level += (this.target - this.level) * Math.min(1, dt * (this.target > this.level ? 3 : 1.2)); this.crowdGain.gain.value = (0.06 + this.level * 0.16) * (this.st?.crowdVolume ?? 0.8) * (this.st?.crowdMode==='derby'?1.65:this.st?.crowdMode==='quiet'?0.22:1); }
  /** pass 22: crowd swell. The bed rises to `v` (0..1) and holds there `hold` seconds before it decays (goal ~6 s, near miss ~1.5 s) */
  swell(v, hold = 1.5) { if (!this.ctx) return; this.target = Math.max(this.target, v); this.holdT = Math.max(this.holdT || 0, hold); }
  /** a shot is struck: the crowd draws breath (a short rising swell of the bed + a formant rise) */
  rise() { if (!this.ctx) return; this._burst(300, 700, 1.1, 0.22, 0.9); this.swell(0.6, 0.6); }
  /** near miss (wide / over / saved / post): ooh + swell, then the groan of the home end as it settles */
  nearMiss() { if (!this.ctx) return; this.ooh(); this.swell(0.8, 1.4); this._burst(520, 260, 0.9, 0.22, 1.4, 0.9); }
  /** rhythmic clapping after a goal (filtered-noise claps in a loose 2/4, a few hundred hands => spread in time) */
  claps(n = 10, period = 0.48, delay = 2.6) { if (!this.ctx) return; const c = this.ctx, t0 = c.currentTime + delay;
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const t = t0 + i * period + k * 0.018 + Math.random() * 0.02, src = c.createBufferSource(); src.buffer = this.noiseBuf;
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1300 + k * 500; f.Q.value = 0.9; const g = c.createGain(); this._env(g, t, 0.003, 0.09, 0.12 * (1 - i / (n + 4)));
      src.connect(f); f.connect(g); g.connect(this.fx || this.master); src.start(t, Math.random()); src.stop(t + 0.14); } }
  excite(v) { this.target = Math.max(this.target, v); }
  _env(g, t0, a, d, peak) { g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(peak, t0 + a); g.gain.exponentialRampToValueAtTime(0.0001, t0 + a + d); }
  kick(power = 0.5) {
    if (!this.ctx) return; const c = this.ctx, t = c.currentTime, o = c.createOscillator(), g = c.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(160 + power * 60, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.12); this._env(g, t, 0.004, 0.14, 0.5 + power * 0.5);
    o.connect(g); g.connect(this.fx || this.master); o.start(t); o.stop(t + 0.2);
    const n = c.createBufferSource(); n.buffer = this.noiseBuf; const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 1500; const g2 = c.createGain(); this._env(g2, t, 0.002, 0.05, 0.15 + power * 0.2);
    n.connect(f); f.connect(g2); g2.connect(this.fx || this.master); n.start(t, Math.random()); n.stop(t + 0.08);
  }
  touch(v = 0.4) { if (!this.ctx) return; const c = this.ctx, t = c.currentTime, o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(90, t + 0.05); this._env(g, t, 0.002, 0.06, 0.12 + v * 0.2); o.connect(g); g.connect(this.fx || this.master); o.start(t); o.stop(t + 0.1); }
  thud(v = 0.5) { this.kick(v * 0.5); }
  whistle(kind = false) {
    if (kind === 'foul') { this.whistle(false); setTimeout(() => this.whistle(false), 260); return; }
    if (kind === 'end') { this.whistle(true); setTimeout(() => this.whistle(true), 1000); setTimeout(() => this.whistle(true), 2000); return; }
    if (!this.ctx) return; const c = this.ctx, t = c.currentTime, dur = kind === true ? 0.9 : kind === 'kickoff' ? 0.55 : 0.35;
    const o = c.createOscillator(), o2 = c.createOscillator(), g = c.createGain(), lfo = c.createOscillator(), lg = c.createGain();
    o.type = 'sine'; o2.type = 'sine'; o.frequency.value = 2850; o2.frequency.value = 3050; lfo.frequency.value = 38; lg.gain.value = 90; lfo.connect(lg); lg.connect(o.frequency); lg.connect(o2.frequency);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.28, t + 0.03); g.gain.setValueAtTime(0.28, t + dur - 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); o2.connect(g); g.connect(this.fx || this.master); o.start(t); o2.start(t); lfo.start(t); o.stop(t + dur); o2.stop(t + dur); lfo.stop(t + dur);
  }
  goal() {
    if (!this.ctx) return; const c = this.ctx, t = c.currentTime; this.target = 1; this.level = Math.max(this.level, 0.7);
    for (const [f, q, pk] of [[600, 0.7, 1.0], [1500, 1.0, 0.6], [300, 0.6, 0.9]]) {
      const n = c.createBufferSource(); n.buffer = this.noiseBuf; n.loop = true; const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.setValueAtTime(f * 0.7, t); bp.frequency.linearRampToValueAtTime(f * 1.2, t + 1.2); bp.Q.value = q;
      const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5 * pk, t + 0.35); g.gain.exponentialRampToValueAtTime(0.0001, t + 4.2);
      n.connect(bp); bp.connect(g); g.connect(this.fx || this.master); n.start(t); n.stop(t + 4.3);
    }
    setTimeout(() => this.whistle(), 800);
  }
  /** attacking danger 0..1 (ball near a box): swells the crowd bed */
  setDanger(d) { this.danger = d; }
  _burst(f0, f1, q, peak, dur, delay = 0) { // filtered-noise formant sweep (oohs / swish / roars)
    if (!this.ctx) return; const c = this.ctx, t = c.currentTime + delay, n = c.createBufferSource(); n.buffer = this.noiseBuf; n.loop = true;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = q; bp.frequency.setValueAtTime(f0, t); bp.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.8);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + dur * 0.35); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    n.connect(bp); bp.connect(g); g.connect(this.fx || this.master); n.start(t, Math.random()); n.stop(t + dur + 0.05);
  }
  ooh() { this._burst(380, 620, 1.4, 0.55, 1.3); this._burst(760, 1100, 1.6, 0.25, 1.2, 0.05); this.target = Math.max(this.target, 0.55); this.holdT = Math.max(this.holdT || 0, 1); }
  groan() { this._burst(500, 220, 1.0, 0.5, 1.6); this.target = Math.max(0.25, this.target - 0.1); }
  swish() { this._burst(5200, 2400, 1.2, 0.22, 0.35); }
  click() { if (!this.ctx) return; const c = this.ctx, t = c.currentTime, o = c.createOscillator(), g = c.createGain(); o.type = 'square'; o.frequency.value = 1400; this._env(g, t, 0.001, 0.03, 0.08); o.connect(g); g.connect(this.fx || this.master); o.start(t); o.stop(t + 0.05); }
  /** home (my team) goal: big bright roar; opponent goal: smaller, lower, with a groan */
  goalFor(mine) { if (!this.ctx) return; if (mine) { this.goal(); this._burst(1800, 3200, 0.8, 0.35, 2.5, 0.2); this.swell(1, 6); this.claps(); } else { this._burst(600, 300, 0.8, 0.45, 2.2); this.groan(); this.target = 0.7; this.swell(0.75, 3); this.claps(8, 0.5, 3.2); } } // pass 22: the bed swells and holds through the celebration, then rhythmic clapping (the away end, quieter, after a goal against)
  post() { if (!this.ctx) return; const c = this.ctx, t = c.currentTime, o = c.createOscillator(), g = c.createGain(); o.type = 'triangle'; o.frequency.value = 520; this._env(g, t, 0.003, 0.5, 0.3); o.connect(g); g.connect(this.fx || this.master); o.start(t); o.stop(t + 0.6); }
  save() { this.kick(0.3); this.excite(0.6); }
}
