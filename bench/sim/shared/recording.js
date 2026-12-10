// Compact match recording: quantised, delta-encoded snapshots. Pure ESM, zero dependencies, runs in Node and
// the browser. It knows nothing about the arena: it takes Snapshots (the same objects the client renders) plus
// their events, and gives Snapshots back. Container (see server/arena/recorder.js): gzip of newline-delimited
// JSON, first line a header, then one record per line. Snapshot records are produced here.
//
//   const enc = createFrameEncoder();        enc.encode(snapshot) -> record   (plain JSON-able object)
//   const dec = createFrameDecoder();        dec.decode(record)   -> snapshot (a fresh object every call)
//
// Quantisation: positions and ball height 1 cm, velocities 0.1 m/s, facing 1 degree, clocks 1 ms / 0.01 match
// minute, stamina 0.01, animation time 0.01 s. Every numeric stream is stored as the integer DELTA from the previous
// frame (mostly tiny numbers, which gzip packs well); everything else is stored only when it changes. A key frame
// (absolute values, all properties) is written every KEY_EVERY frames so a player can seek.
export const RECORDING_FORMAT = 'football-recording/1';
export const KEY_EVERY = 150;

const RAD = 180 / Math.PI;
const q = (v, s) => Math.round((+v || 0) * s);
// per player: x, z (cm), vx, vz (dm/s), facing (deg), animT (cs), stamina (%)
const P_N = 7;
const pInts = (p) => [q(p.x, 100), q(p.z, 100), q(p.vx, 10), q(p.vz, 10), q(p.facing, RAD), q(p.animT, 100), q(p.stamina, 100)];
// ball: x, y, z (cm), vx, vy, vz (dm/s), spin x3 (x10)
const bInts = (b) => [q(b.x, 100), q(b.y, 100), q(b.z, 100), q(b.vx, 10), q(b.vy, 10), q(b.vz, 10), q(b.spin?.[0], 10), q(b.spin?.[1], 10), q(b.spin?.[2], 10)];
const P_NUMERIC = new Set(['x', 'z', 'vx', 'vz', 'facing', 'animT', 'stamina', 'speed']);
const TOP_SKIP = new Set(['t', 'matchClock', 'ball', 'players', 'events']);
const r1 = (v) => Math.round(v * 10) / 10;

// Fast-changing decorative numbers are coarsened so they do not defeat the "only when changed" rule.
function coarse(key, v) {
  if (v == null) return v;
  if (key === 'resetIn') return r1(v);
  if (key === 'setPiece') return { ...v, kickIn: v.kickIn == null ? v.kickIn : r1(v.kickIn), kickAt: v.kickAt == null ? v.kickAt : r1(v.kickAt) };
  if (key === 'hud' && v.ballLand) return { ...v, ballLand: { x: r1(v.ballLand.x), z: r1(v.ballLand.z), t: r1(v.ballLand.t) } };
  return v;
}

export function createFrameEncoder() {
  let n = 0, prevP = null, prevB = null, prevT = 0, prevC = 0, prevProps = [], prevTop = {}, prevBall = '';
  return {
    /** snapshot -> record. Key frames carry `K: 1`. */
    encode(s) {
      const key = n % KEY_EVERY === 0 || !prevP || prevP.length !== s.players.length * P_N;
      n++;
      const rec = { k: 'f' };
      if (key) rec.K = 1;
      const T = q(s.t, 1000), C = q(s.matchClock, 100);
      rec.t = key ? T : T - prevT; rec.c = key ? C : C - prevC; prevT = T; prevC = C;
      const B = bInts(s.ball);
      rec.b = key ? B : B.map((v, i) => v - prevB[i]); prevB = B;
      const ballProps = JSON.stringify([s.ball.owner ?? null, s.ball.receiver ?? null]);
      if (key || ballProps !== prevBall) { rec.o = [s.ball.owner ?? null, s.ball.receiver ?? null]; prevBall = ballProps; }
      const P = new Array(s.players.length * P_N); let x = null;
      s.players.forEach((p, i) => {
        const v = pInts(p); for (let j = 0; j < P_N; j++) P[i * P_N + j] = v[j];
        const props = {}; for (const k in p) if (!P_NUMERIC.has(k)) props[k] = p[k];
        const js = JSON.stringify(props);
        if (key || js !== prevProps[i]) { (x ||= {})[i] = props; prevProps[i] = js; }
      });
      rec.p = key ? P : P.map((v, i) => v - prevP[i]); prevP = P;
      if (x) rec.x = x;
      let g = null;
      const seen = new Set();
      for (const k in s) {
        if (TOP_SKIP.has(k)) continue;
        seen.add(k);
        const v = coarse(k, s[k]), js = JSON.stringify(v);
        if (key || js !== prevTop[k]) { (g ||= {})[k] = v; prevTop[k] = js; }
      }
      for (const k in prevTop) if (!seen.has(k)) { (g ||= {})[k] = null; delete prevTop[k]; } // field disappeared (e.g. setPiece)
      if (g) rec.g = g;
      if (s.events && s.events.length) rec.e = s.events;
      return rec;
    },
  };
}

export function createFrameDecoder() {
  let P = null, B = null, T = 0, C = 0, props = [], top = {}, ballProps = [null, null];
  return {
    /** Decode records IN ORDER, starting at a key frame. Returns a Snapshot. */
    decode(rec) {
      if (rec.K) { P = rec.p.slice(); B = rec.b.slice(); T = rec.t; C = rec.c; props = []; top = {}; }
      else {
        if (!P) throw new Error('recording: decoding must start at a key frame');
        for (let i = 0; i < P.length; i++) P[i] += rec.p[i];
        for (let i = 0; i < B.length; i++) B[i] += rec.b[i];
        T += rec.t; C += rec.c;
      }
      if (rec.o) ballProps = rec.o;
      if (rec.x) for (const i in rec.x) props[i] = rec.x[i];
      if (rec.g) for (const k in rec.g) { if (rec.g[k] === null) delete top[k]; else top[k] = rec.g[k]; }
      const players = [];
      for (let i = 0; i * P_N < P.length; i++) {
        const o = i * P_N, vx = P[o + 2] / 10, vz = P[o + 3] / 10;
        players.push({ ...props[i], x: P[o] / 100, z: P[o + 1] / 100, vx, vz, facing: P[o + 4] / RAD, animT: P[o + 5] / 100, stamina: P[o + 6] / 100, speed: Math.round(Math.hypot(vx, vz) * 100) / 100 });
      }
      const ball = { x: B[0] / 100, y: B[1] / 100, z: B[2] / 100, vx: B[3] / 10, vy: B[4] / 10, vz: B[5] / 10, owner: ballProps[0], spin: [B[6] / 10, B[7] / 10, B[8] / 10] };
      if (ballProps[1] != null) ball.receiver = ballProps[1];
      return { ...top, t: T / 1000, matchClock: C / 100, ball, players, events: rec.e || [] };
    },
  };
}

/**
 * Parse the text of a recording (already gunzipped) into { header, frames, others, keyIndex }.
 * `frames` are the raw snapshot records (decode lazily with frameAt); `others` are all non-frame records in order,
 * each tagged with `at` = index of the frame that follows it.
 */
export function parseRecording(text) {
  const lines = text.split('\n');
  let header = null; const frames = [], others = [], keyIndex = [], times = [];
  let T = 0;
  for (const line of lines) {
    if (!line) continue;
    let rec; try { rec = JSON.parse(line); } catch { continue; } // a truncated last line (match still running / crashed) is skipped
    if (!header) { header = rec; continue; }
    if (rec.k === 'f') { T = rec.K ? rec.t : T + rec.t; if (rec.K) keyIndex.push(frames.length); times.push(T / 1000); frames.push(rec); }
    else { rec.at = frames.length; others.push(rec); }
  }
  if (!header || header.format !== RECORDING_FORMAT) throw new Error('not a football recording');
  return { header, frames, others, keyIndex, times };
}

/** Random access: a cursor that returns the Snapshot for frame i, decoding forward from the nearest key frame. */
export function createCursor(rec) {
  let dec = null, at = -1, cur = null;
  return function frameAt(i) {
    i = Math.max(0, Math.min(rec.frames.length - 1, i));
    if (i === at) return cur;
    if (i < at || at < 0 || i - at > KEY_EVERY) {
      let k = 0; for (const ki of rec.keyIndex) { if (ki <= i) k = ki; else break; }
      if (!(at >= k && at < i)) { dec = createFrameDecoder(); at = k - 1; }
    }
    while (at < i) cur = dec.decode(rec.frames[++at]);
    return cur;
  };
}
