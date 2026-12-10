// WebSocket client + snapshot interpolation buffer.
export class NetClient {
  constructor() {
    this.ws = null; this.h = {}; this.team = 0; this.code = null;
    const q = new URLSearchParams(location.search); this.lag = Math.max(0, +q.get('lag') || 0); // ?lag=80 => artificial 80 +/- 20 ms each way (testing)
    this.rtt = 0.1; this.rttSamples = 0; this.lastSend = 0; this.sendCarry = null; this.pingId = 0;
    this._relIn = 0; this._relOut = 0;
  }
  _delayed(dirKey, fn) {
    if (!this.lag) return fn();
    const now = performance.now(); let at = now + this.lag + (Math.random() * 2 - 1) * this.lag * 0.25;
    at = Math.max(at, this[dirKey] + 0.5); this[dirKey] = at; setTimeout(fn, at - now);
  }
  /** input-to-state latency sample (seconds): used as RTT when the server has no pong */
  rttSample(s) { this.rtt = this.rttSamples++ === 0 ? s : this.rtt + (s - this.rtt) * 0.15; }
  on(name, fn) { this.h[name] = fn; return this; }
  _emit(n, ...a) { if (this.h[n]) this.h[n](...a); }
  connect() {
    return new Promise((res, rej) => {
      const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
      let settled = false;
      const ws = new WebSocket(url); this.ws = ws;
      ws.onopen = () => { settled = true; res(); };
      ws.onerror = () => { if (!settled) { settled = true; rej(new Error('Could not connect to server')); } };
      ws.onclose = () => { this._emit('close'); };
      ws.onmessage = (ev0) => this._delayed('_relIn', () => {
        const ev = ev0; let m; try { m = JSON.parse(ev.data); } catch { return; }
        switch (m.type) {
          case 'room': this.code = m.code; this.team = m.team ?? this.team; this._emit('room', m); break;
          case 'waiting': this._emit('waiting', m); break;
          case 'start': if (m.team !== undefined) this.team = m.team; this._emit('start', m); break;
          case 'snap': this._emit('snap', m.s); break;
          case 'teamError': this._emit('teamError', m.msg); break;
          case 'opponent_left': this._emit('opponent_left'); break;
          case 'error': this._emit('error', m.msg); break;
          case 'pong': if (typeof m.t === 'number') { this.rttSamples++; this.rtt = this.rtt + ((performance.now() - m.t) / 1000 - this.rtt) * 0.3; this.havePong = true; } break;
        }
      });
    });
  }
  _send(o) { if (this.ws && this.ws.readyState === 1) { const d = JSON.stringify(o); this._delayed('_relOut', () => { if (this.ws && this.ws.readyState === 1) this.ws.send(d); }); } }
  ping() { this._send({ type: 'ping', t: performance.now() }); }
  create(opts = {}) { this._send({ type: 'create', ...opts }); }
  join(code, tactics) { this._send({ type: 'join', code: String(code).toUpperCase(), tactics }); }
  sendInput(input) { this._send({ type: 'input', input }); }
  manage(change) { this._send({ type: 'manage', change }); }
  rematch() { this._send({ type: 'rematch' }); }
  close() { if (this.ws) { this.ws.onclose = null; this.ws.close(); this.ws = null; } }
}

const lerp = (a, b, t) => a + (b - a) * t;
const lerpAngle = (a, b, t) => { let d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return a + d * t; };

/** Interpolate two snapshots. Big jumps (kick-offs, teleports) snap to b. */
export function lerpSnap(a, b, t) {
  if (!a || t >= 1) return b; if (t <= 0 && a) { /* fallthrough: still return interpolated at 0 */ }
  const out = { ...b };
  const ba = a.ball, bb = b.ball, jump = Math.hypot(bb.x - ba.x, bb.z - ba.z) > 10;
  const k = jump ? 1 : t;
  out.ball = { ...bb, x: lerp(ba.x, bb.x, k), y: lerp(ba.y, bb.y, k), z: lerp(ba.z, bb.z, k), vx: lerp(ba.vx, bb.vx, k), vy: lerp(ba.vy, bb.vy, k), vz: lerp(ba.vz, bb.vz, k) };
  out.matchClock = lerp(a.matchClock, b.matchClock, t);
  out.t = lerp(a.t, b.t, t);
  const pa = new Map(); for (const p of a.players) pa.set(p.id, p);
  out.players = b.players.map((p) => {
    const q = pa.get(p.id); if (!q || q.num !== p.num || Math.hypot(p.x - q.x, p.z - q.z) > 6) return p;
    const sameAction = q.anim === p.anim && p.animT >= q.animT;
    return { ...p, animT: sameAction ? lerp(q.animT || 0, p.animT || 0, t) : p.animT, x: lerp(q.x, p.x, t), z: lerp(q.z, p.z, t), vx: lerp(q.vx, p.vx, t), vz: lerp(q.vz, p.vz, t), facing: lerpAngle(q.facing, p.facing, t), stamina: lerp(q.stamina, p.stamina, t) };
  });
  return out;
}

/** Snapshot buffer: interpolates on the *server* clock (snapshot.t) using an estimated client<->server clock offset, so network
 *  jitter does not distort motion; renders `delay` ms behind the newest data and extrapolates (decaying) up to 100 ms when starved. */
export class SnapBuffer {
  constructor(delay = 100) { this.delay = delay; this.snaps = []; this.offset = null; this.lastT = -1; this.lastRecv = 0; this.jitter = 5; this.adaptive = true; }
  clear() { this.snaps = []; this.offset = null; this.lastT = -1; }
  push(s) {
    const now = performance.now(), t = typeof s.t === 'number' ? s.t : now / 1000;
    if (this.lastRecv) { const iv = now - this.lastRecv, dev = Math.abs(iv - 33.3); this.jitter += (Math.min(dev, 200) - this.jitter) * 0.05; if (this.adaptive) this.delay += (Math.max(60, Math.min(120, 33 + 2.6 * this.jitter + 20)) - this.delay) * 0.05; }
    this.lastRecv = now;
    if (t < this.lastT - 1) this.clear(); // sim restarted (rematch)
    this.lastT = t;
    const d = now - t * 1000;
    if (this.offset === null || d < this.offset) this.offset = d; else this.offset += (d - this.offset) * 0.01; // min-tracking with slow upward drift
    this.snaps.push({ s, t, ev: false }); if (this.snaps.length > 90) this.snaps.shift();
  }
  /** returns {view, events} */
  sample() {
    const n = this.snaps; if (!n.length) return { view: null, events: [] };
    const rt = (performance.now() - this.offset - this.delay) / 1000, events = [];
    for (const e of n) if (!e.ev && e.t <= rt) { e.ev = true; if (e.s.events && e.s.events.length) events.push(...e.s.events); }
    let i = 0; while (i < n.length - 2 && n[i + 1].t <= rt) i++;
    const a = n[i], b = n[Math.min(i + 1, n.length - 1)];
    let view;
    if (rt <= a.t || a === b) view = a.s;
    else if (rt <= b.t) view = lerpSnap(a.s, b.s, (rt - a.t) / Math.max(1e-3, b.t - a.t));
    else view = extrapolate(b.s, Math.min(0.1, rt - b.t));
    return { view, events };
  }
}

function extrapolate(s, dt) {
  if (dt <= 0.001) return s;
  const k = dt * (1 - dt / 0.2); // velocity decays to 0 across the extrapolation window
  const out = { ...s };
  out.t = s.t + dt;
  out.ball = { ...s.ball, x: s.ball.x + s.ball.vx * k, z: s.ball.z + s.ball.vz * k, y: Math.max(0.11, s.ball.y + s.ball.vy * k) };
  out.players = s.players.map((p) => ({ ...p, x: p.x + p.vx * k, z: p.z + p.vz * k, animT: (p.animT || 0) + dt }));
  return out;
}
