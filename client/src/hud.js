// DOM HUD: scoreboard, power bar, player card, banners, overlays, crests.
import { showPlayerPortrait } from './portraits.js';
export function placeholderCrest(initials, c1, c2) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d');
  g.beginPath(); g.moveTo(14, 10); g.lineTo(114, 10); g.lineTo(114, 62); g.quadraticCurveTo(114, 104, 64, 120); g.quadraticCurveTo(14, 104, 14, 62); g.closePath();
  g.fillStyle = c1; g.fill(); g.save(); g.clip(); g.fillStyle = c2; g.globalAlpha = 0.9; for (let i = 0; i < 5; i++) if (i % 2) g.fillRect(14 + i * 20, 0, 20, 128); g.restore();
  g.lineWidth = 6; g.strokeStyle = '#fff'; g.stroke();
  g.font = '800 38px "Segoe UI", Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,.65)'; g.strokeText(initials, 64, 58); g.fillStyle = '#fff'; g.fillText(initials, 64, 58);
  return cv.toDataURL();
}
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const lum = (hex) => { const n = parseInt(String(hex || '#000').slice(1, 7), 16) || 0; return (n >> 16) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11; };
const bump = (el) => { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); };
let crestFiles = null;
const crestList = async () => { if (!crestFiles) crestFiles = fetch('/assets/crests/index.json').then((r) => (r.ok ? r.json() : [])).catch(() => []); return crestFiles; };
const loadImg = async (src) => { const files = await crestList(); const name = src.split('/').pop(); if (!Array.isArray(files) || !files.includes(name)) return null; return new Promise((res) => { const i = new Image(); i.onload = () => res(i.naturalWidth ? src : null); i.onerror = () => res(null); i.src = src; }); };

export class Hud {
  constructor(root) {
    this.root = root;
    root.innerHTML = `
      <div id="lbox"></div>
      <div id="score"><div class="team t0"><img id="c0" alt=""><span id="n0"></span></div><div class="sc"><span class="num" id="s0">0</span><span class="dash">-</span><span class="num" id="s1">0</span></div><div class="team t1"><span id="n1"></span><img id="c1" alt=""></div><div class="clock"><span id="clk">00:00</span><span class="half" id="half">1.ª</span></div></div>
      <div id="player"><div class="pnum" id="pnum"></div><img id="player-photo" alt="" hidden><div class="pinfo"><div><span class="pname" id="pname"></span><span class="prole" id="prole"></span></div><div class="stam"><i id="stam"></i></div></div></div>
      <div id="power"><i></i></div><canvas id="minimap" width="380" height="246"></canvas><div id="ptgt" class="hidden"></div><div id="adv" class="hidden">VENTAJA</div><div id="card" class="hidden"></div><div id="plabel" class="hidden"><span class="pl-n"></span><i class="pl-s"><b></b></i></div><div id="edge-p" class="edge hidden"><span>TÚ</span></div><div id="edge-b" class="edge ball hidden"><span>BALÓN</span></div><div id="firsthint" class="off"></div><div id="banner"></div><div id="goalfx"></div><div id="l3"></div><div id="rl3"></div><div id="wipe"></div><div id="toast"></div><div id="fps"></div><div id="netstat"></div><div id="replay" class="hidden">REPETICIÓN <small>pulsa una tecla para omitir</small></div>
      <div id="hint">WASD move · Shift sprint · Space/J pass · K shoot · L through · I lob · H tackle · G slide · Q switch · C camera · P pause</div>`;
    this.$ = (id) => root.querySelector('#' + id);
    this.bannerT = 0; this.toastT = 0;
  }
  async setRoster(roster) {
    this.roster = roster;
    for (let t = 0; t < 2; t++) {
      const tm = roster.teams[t]; this.$('n' + t).textContent = tm.short; this.root.style.setProperty('--k' + t, tm.colors.primary);
      const ph = placeholderCrest(tm.short.slice(0, 2), tm.colors.primary, tm.colors.secondary === tm.colors.primary ? '#999' : tm.colors.secondary);
      this.$('c' + t).src = ph; this.crest = this.crest || {}; this.crest[t] = ph;
      if (tm.crest) loadImg('/' + tm.crest.replace(/^\//, '')).then((u) => { if (u && this.roster?.teams?.[t] === tm) { this.$('c' + t).src = u; this.crest[t] = u; } });
    }
  }
  /** Off-screen pointer: ndc = projected position (x,y in -1..1, z<1 in front) or null. Shows an arrow at the screen edge. */
  edgeArrow(which, ndc) {
    const el = this.$(which === 'ball' ? 'edge-b' : 'edge-p');
    if (!ndc) { el.classList.add('hidden'); return; }
    let x = ndc.x, y = ndc.y; if (ndc.z > 1) { x = -x; y = -y; }
    if (ndc.z <= 1 && Math.abs(x) < 0.97 && Math.abs(y) < 0.95) { el.classList.add('hidden'); return; }
    const k = 1 / Math.max(Math.abs(x) / 0.92, Math.abs(y) / 0.86, 1e-3), ex = x * k, ey = y * k;
    el.classList.remove('hidden'); el.style.left = ((ex * 0.5 + 0.5) * window.innerWidth) + 'px'; el.style.top = ((-ey * 0.5 + 0.5) * window.innerHeight) + 'px';
    el.style.transform = `rotate(${Math.atan2(x, y)}rad)`; el.firstChild.style.transform = `rotate(${-Math.atan2(x, y)}rad)`;
  }
  /** First-run control hints: each chip ticks off when the player performs the action; the strip fades once all are done (or after 40 s). */
  firstHints(pad) {
    const el = this.$('firsthint'); let done = false; try { done = (localStorage.getItem('fifabench.hints') || localStorage.getItem('pitchnight.hints')) === '1'; } catch { /* ignore */ }
    if (done) { this.hints = null; el.classList.add('off'); return; }
    const items = pad ? [['move', 'Joystick izq.', 'Mover'], ['sprint', 'RT', 'Correr'], ['pass', 'A', 'Pase'], ['shoot', 'B', 'Tiro'], ['tackle', 'B', 'Entrada'], ['switch', 'LB', 'Cambiar']]
      : [['move', 'WASD', 'Mover'], ['sprint', 'Shift', 'Correr'], ['pass', 'Space', 'Pase (mantener para más potencia)'], ['shoot', 'K', 'Tiro'], ['tackle', 'H', 'Entrada'], ['switch', 'Q', 'Cambiar jugador']];
    el.innerHTML = items.map(([k, key, txt]) => `<div data-k="${k}"><b>${key}</b>${txt}</div>`).join(''); el.classList.remove('off');
    this.hints = { left: new Set(items.map((i) => i[0])), t: 0, moveT: 0 };
  }
  hintProgress(inp, dt) {
    const h = this.hints; if (!h || !inp) return; h.t += dt;
    const mark = (k) => { if (h.left.delete(k)) this.$('firsthint').querySelector(`[data-k="${k}"]`)?.classList.add('done'); };
    if (Math.hypot(inp.moveX || 0, inp.moveZ || 0) > 0.5) { h.moveT += dt; if (h.moveT > 0.6) mark('move'); if (inp.sprint && h.moveT > 0.3) mark('sprint'); }
    if (inp.pass || inp.through || inp.lob) mark('pass'); if (inp.shoot) mark('shoot'); if (inp.tackle || inp.slide) mark('tackle'); if (inp.switchPlayer) mark('switch');
    if (!h.left.size || h.t > 40) { try { localStorage.setItem('fifabench.hints', '1'); } catch { /* ignore */ } /* remembered either way: the strip used to come back on every reload until every action had been tried */ this.hints = null; setTimeout(() => this.$('firsthint').classList.add('off'), 900); }
  }
  hideBanner() { this.bannerT = 0; const b = this.$('banner'); b.classList.remove('on'); b.innerHTML = ''; }
  replayTag(on) { this.$('replay').classList.toggle('hidden', !on); }
  setNet(txt) { this.$('netstat').textContent = txt || ''; }
  setPower(p, at) { const el = this.$('power'); if (p === null || !at) el.classList.remove('on'); else { el.classList.add('on'); el.style.left = at.x + 'px'; el.style.top = (at.y + 6) + 'px'; el.firstChild.style.width = (p * 100).toFixed(0) + '%'; } } // under the overhead name tag (it sat on top of the tag)
  minimap(view, flip, myTeam) {
    // broadcast radar: dark glass, mown-stripe pitch, team-colour dots with outlines, my controlled man ringed, ball with a glow
    const cv = this.$('minimap'), g = cv.getContext('2d'), W = cv.width, H = cv.height, pad = 12, sx = (W - 2 * pad) / 105, sz = (H - 2 * pad) / 68;
    const X = (x) => pad + ((flip ? -x : x) + 52.5) * sx, Z = (z) => pad + ((flip ? -z : z) + 34) * sz;
    if (!this._mmBg || this._mmBg.width !== W) { // static pitch layer, drawn once
      const bg = this._mmBg = document.createElement('canvas'); bg.width = W; bg.height = H; const b = bg.getContext('2d');
      b.fillStyle = 'rgba(6,12,20,0.78)'; b.fillRect(0, 0, W, H);
      for (let i = 0; i < 10; i++) { b.fillStyle = i % 2 ? 'rgba(40,110,60,0.42)' : 'rgba(32,94,52,0.42)'; b.fillRect(pad + i * (W - 2 * pad) / 10, pad, (W - 2 * pad) / 10 + 0.5, H - 2 * pad); }
      b.strokeStyle = 'rgba(255,255,255,0.5)'; b.lineWidth = 1.5; b.strokeRect(pad, pad, W - 2 * pad, H - 2 * pad);
      const Xs = (x) => pad + (x + 52.5) * sx, Zs = (z) => pad + (z + 34) * sz;
      b.beginPath(); b.moveTo(Xs(0), pad); b.lineTo(Xs(0), H - pad); b.stroke(); b.beginPath(); b.arc(Xs(0), Zs(0), 9.15 * sx, 0, 7); b.stroke();
      for (const s of [-1, 1]) { b.strokeRect(Math.min(Xs(s * 52.5), Xs(s * 36)), Zs(-20.16), 16.5 * sx, 40.32 * sz); b.strokeRect(Math.min(Xs(s * 52.5), Xs(s * 47)), Zs(-9.16), 5.5 * sx, 18.32 * sz); b.fillStyle = 'rgba(255,255,255,0.75)'; b.fillRect(s > 0 ? W - pad : pad - 3, Zs(-3.66), 3, 7.32 * sz); }
    }
    g.clearRect(0, 0, W, H); g.drawImage(this._mmBg, 0, 0);
    if (flip) { g.save(); } // static layer is symmetric: no flip needed
    const col = (t) => (this.roster ? this.roster.teams[t].colors.primary : t ? '#fff' : '#38f');
    const light = (hex) => { const n = parseInt(String(hex).slice(1), 16); return ((n >> 16) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11) > 150; };
    for (const p of view.players) { if (p.cards === 2) continue; const me = p.controlled && p.team === myTeam, c = col(p.team);
      g.fillStyle = c; g.beginPath(); g.arc(X(p.x), Z(p.z), me ? 7.5 : 5.6, 0, 7); g.fill();
      g.lineWidth = me ? 3 : 1.4; g.strokeStyle = me ? '#ffd23f' : light(c) ? 'rgba(0,0,0,.7)' : 'rgba(255,255,255,.85)'; g.stroke(); }
    if (flip) g.restore();
    const bx = X(view.ball.x), bz = Z(view.ball.z), gl = g.createRadialGradient(bx, bz, 0, bx, bz, 12); gl.addColorStop(0, 'rgba(255,255,255,0.8)'); gl.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gl; g.beginPath(); g.arc(bx, bz, 12, 0, 7); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.arc(bx, bz, 4, 0, 7); g.fill(); g.strokeStyle = '#000'; g.lineWidth = 1.2; g.stroke();
  }
  /** cinematic presentation (goal celebration / replay): letterbox bars, gameplay widgets faded out */
  cine(on) { if (on !== this._cine) { this._cine = on; this.root.classList.toggle('cine', on); } }
  /** broadcast goal graphic: team-colour slab, GOAL, scorer + minute + new score */
  goal({ color, scorer, minute, line }) {
    const el = this.$('goalfx'); el.classList.remove('on'); void el.offsetWidth;
    el.style.setProperty('--gc', color || '#2f66e0');
    el.innerHTML = `<div class="slab"></div><div class="word"><span>GOL</span></div><div class="info"><span>${esc(scorer || '')}${minute != null ? ` ${minute}'` : ''}<b>${esc(line || '')}</b></span></div>`;
    this._goalFit(el);
    el.classList.add('on'); clearTimeout(this._gfx); this._gfx = setTimeout(() => el.classList.remove('on'), 3700);
  }
  /** broadcast lower third: "HOME v AWAY" with team colours + a sub line (match intro, second half) */
  lowerThird(sub) {
    const r = this.roster; if (!r) return; const el = this.$('l3'), T = r.teams;
    el.innerHTML = `<div class="bar"><div class="tm a"><i style="background:${T[0].colors.primary}"></i>${esc(T[0].name)}</div><div class="vs">V</div><div class="tm b">${esc(T[1].name)}<i style="background:${T[1].colors.primary}"></i></div></div><div class="sub">${esc(sub)}</div>`;
    el.classList.remove('on'); void el.offsetWidth; el.classList.add('on'); clearTimeout(this._l3); this._l3 = setTimeout(() => el.classList.remove('on'), 4700);
  }
  /** pass 23: replay lower third: team-colour bar, shirt number, scorer's name, minute + how it was scored. null hides it */
  replayCard(c) {
    const el = this.$('rl3'); if (!el) return; clearTimeout(this._rl3); el.classList.remove('on');
    if (!c) return;
    el.style.setProperty('--gc', c.color || '#2f66e0');
    el.innerHTML = `<i></i>${c.num != null ? `<b class="n">${esc(String(c.num))}</b>` : ''}<div class="t"><b>${esc(c.name || '')}</b><span>${esc(c.club || '')}${c.minute != null ? ` · ${c.minute}'` : ''}${c.how ? ` · ${esc(c.how)}` : ''}</span></div>`;
    void el.offsetWidth; el.classList.add('on'); this._rl3 = setTimeout(() => el.classList.remove('on'), 4600);
  }
  /** pass 26: the shrunk GOAL graphic's resting place for this frame size (critic round 10: it was cut off at the top on some shots).
   *  Its visible top (the slab, or the glyphs if higher) goes 8 px under the letterbox bar (9vh, the goal is always shown in the cine
   *  framing); in the scorebug's row if the word clears the scorebug sideways, else 8 px under the scorebug. Sets --gy / --gs. */
  _goalFit(el) {
    const host = el.offsetParent || this.root, Hh = host.clientHeight || innerHeight, Ww = host.clientWidth || innerWidth;
    el.style.visibility = 'hidden'; el.style.display = 'block';
    const sp = el.querySelector('.word span'), sl = el.querySelector('.slab'), elTop = el.offsetTop, wordW = sp ? sp.offsetWidth : 420;
    const glyphTop = sp ? sp.offsetTop + Math.max(0, (sp.offsetHeight - parseFloat(getComputedStyle(sp).fontSize)) / 2) : 22, visTop = Math.min(sl ? sl.offsetTop : 22, glyphTop);
    el.style.display = ''; el.style.visibility = '';
    const s = Ww < 560 ? 0.5 : 0.42, lb = 0.09 * Hh, sc = this.$('score'), r = sc ? sc.getBoundingClientRect() : null, hr = host.getBoundingClientRect();
    const sbRight = r && r.width ? r.right - hr.left : 0, sbH = r && r.height ? r.height : 38;
    const half = (wordW * s) / 2 + 14, skew = Ww * 0.6 * s * Math.tan(Math.PI / 90); // the slab is skewed 2 deg: its right end rises ~skew px
    let top = lb + 8 + skew * 0.5; if (Ww / 2 - half < sbRight + 10) top = lb + 10 + sbH + 8;
    el.style.setProperty('--gs', String(s)); el.style.setProperty('--gy', (top - elTop - visTop * s).toFixed(1) + 'px');
    this._goalTop = top;
  }
  hideGoal() { clearTimeout(this._gfx); this.$('goalfx').classList.remove('on'); }
  /** pass 24: length of the GOAL graphic (s), set right after goal() in the same frame (the replay plan decides when the cut comes) */
  goalDur(sec) { const el = this.$('goalfx'); el.style.setProperty('--gd', sec.toFixed(2) + 's'); clearTimeout(this._gfx); this._gfx = setTimeout(() => el.classList.remove('on'), sec * 1000 + 100); }
  /** replay sting: two skewed panels sweep across the screen (cover the cut into / out of the replay) */
  wipe(text = 'REPETICIÓN') { const el = this.$('wipe'); el.classList.remove('on'); void el.offsetWidth; el.innerHTML = `<i></i><i></i><b>${text}</b>`; el.classList.add('on'); clearTimeout(this._wp); this._wp = setTimeout(() => el.classList.remove('on'), 820); }
  update(view, ctl, labelScreen, dt, fps) {
    this.$('s0').textContent = view.score[0]; this.$('s1').textContent = view.score[1];
    const m = Math.floor(view.matchClock), s = Math.floor((view.matchClock - m) * 60);
    this.$('clk').textContent = String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    this.$('half').textContent = view.half === 1 ? '1.ª' : '2.ª';
    if (view.score[0] !== this._sc0) { if (this._sc0 !== undefined) bump(this.$('s0')); this._sc0 = view.score[0]; }
    if (view.score[1] !== this._sc1) { if (this._sc1 !== undefined) bump(this.$('s1')); this._sc1 = view.score[1]; }
    if (ctl && this.roster) {
      const tm = this.roster.teams[ctl.team];
      const rp = tm.players.find(p => p.num === ctl.num) || tm.bench?.find(p => p.num === ctl.num);
      showPlayerPortrait(this.$('player-photo'), rp?.portraitId);
      if (this._pcard !== ctl.id + ':' + ctl.team) { this._pcard = ctl.id + ':' + ctl.team;
        const pc = ctl.role === 'GK' ? tm.colors.gk || '#e8c21a' : tm.colors.primary, card = this.$('player');
        card.style.setProperty('--pc', pc); card.style.setProperty('--pt', lum(pc) > 150 ? '#0a0e1c' : '#fff');
        this.$('pnum').textContent = ctl.num; this.$('pname').textContent = rp ? rp.name : '#' + ctl.num; this.$('prole').textContent = ctl.role || ''; }
      const st = Math.max(0, Math.min(1, ctl.stamina ?? 1)), sw = (st * 100).toFixed(0) + '%', si = this.$('stam'); if (si.style.width !== sw) { si.style.width = sw; si.classList.toggle('low', st < 0.35); }
      const lb = this.$('plabel');
      if (labelScreen) { lb.classList.remove('hidden'); lb.style.left = labelScreen.x + 'px'; lb.style.top = labelScreen.y + 'px'; const nm = rp ? rp.name.split(' ').pop() : '#' + ctl.num; if (lb.firstChild.textContent !== nm) lb.firstChild.textContent = nm;
        const b = lb.lastChild.firstChild; if (b.style.width !== sw) { b.style.width = sw; b.style.background = st < 0.35 ? '#ff6a3d' : st < 0.6 ? '#ffd23f' : '#3ee06b'; } } else lb.classList.add('hidden');
      if (ctl.id !== this._ctlId) { this._ctlId = ctl.id; lb.classList.remove('pulse'); void lb.offsetWidth; lb.classList.add('pulse'); } // control hand-over: name pulses
    } else { this.$('plabel').classList.add('hidden'); showPlayerPortrait(this.$('player-photo')); }
    if (this.bannerT > 0) { this.bannerT -= dt; if (this.bannerT <= 0) { const b = this.$('banner'); b.classList.remove('on'); setTimeout(() => { if (!b.classList.contains('on')) b.innerHTML = ''; }, 400); } }
    if (this.advT > 0) { this.advT -= dt; if (this.advT <= 0) this.$('adv').classList.add('hidden'); }
    if (this.cardT > 0) { this.cardT -= dt; if (this.cardT <= 0) this.$('card').className = 'hidden'; }
    if (this.toastT > 0) { this.toastT -= dt; if (this.toastT <= 0) this.$('toast').classList.remove('on'); }
    if (fps) this.$('fps').textContent = Math.round(fps) + ' fps';
  }
  banner(text, sub = '', sec = 3.5) { const b = this.$('banner'); b.innerHTML = `${text}<small>${sub}</small>`; b.classList.add('on'); this.bannerT = sec; }
  toast(msg, sec = 3) { const t = this.$('toast'); t.textContent = msg; t.classList.add('on'); this.toastT = sec; }
  passMarker(p) { const e = this.$('ptgt'); if (!p) { e.classList.add('hidden'); return; } e.classList.remove('hidden'); e.style.left = p.x + 'px'; e.style.top = p.y + 'px'; }
  advantage(sec = 2.5) { this.advT = sec; this.$('adv').classList.remove('hidden'); }
  card(color, name, sec = 3) { const c = this.$('card'); c.className = ''; c.innerHTML = `<span class="cd ${color}"></span><span>${name}</span>`; this.cardT = sec; }
  show(v) { this.root.classList.toggle('hidden', !v); }
}
