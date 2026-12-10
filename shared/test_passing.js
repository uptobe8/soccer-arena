// Passing measurement harness: a scripted human in live matches (humanTeams:[0]) passes to random mates.
// Usage: KIND=pass|through|lob SEEDS=20 SECS=150 node test_passing.js
import { createMatch, stepMatch } from './index.js';
import { predictBall } from './ball.js';

const KIND = process.env.KIND || 'pass';
const SEEDS = +process.env.SEEDS || 16;
const SECS = +process.env.SECS || 150;
const hd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const N = (o = {}) => ({ seq: 0, moveX: 0, moveZ: 0, sprint: false, pass: 0, through: 0, lob: 0, shoot: 0, tackle: false, slide: false, switchPlayer: false, skill: false, ...o });

const recs = [];
for (let seed = 1; seed <= SEEDS; seed++) {
  const m = createMatch({ seed: seed * 104729, humanTeams: [0], halfLengthSec: 600 });
  let rng = seed * 7919 >>> 0;
  const rnd = () => ((rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) / 4294967296);
  let pending = null, holdTicks = 0;
  const active = new Map();
  for (let tick = 0; tick < 60 * SECS; tick++) {
    const b = m.ball;
    const inp = N();
    const cp = m.controlled[0] != null ? m.players[m.controlled[0]] : null;
    if (cp && b.owner === cp.id && m.phase === 'play' && cp.state === 'free') {
      holdTicks++;
      if (holdTicks > 24 + (seed % 5) * 6 && !pending) {
        const mates = m.players.filter((q) => q.team === 0 && q.id !== cp.id && q.role !== 'GK' && !q.off && hd(q, cp) > 8 && hd(q, cp) < 35 && m.dir[0] * (q.x - cp.x) > -12);
        if (mates.length) {
          const q = mates[(rnd() * mates.length) | 0];
          const D = hd(q, cp); const dx = (q.x - cp.x) / D, dz = (q.z - cp.z) / D;
          let power = Math.min(0.9, Math.max(0.3, 0.2 + D / 45));
          inp.moveX = dx; inp.moveZ = dz; inp.sprint = rnd() < 0.3;
          inp[KIND] = power;
          let press = 99; for (const o of m.players) if (o.team === 1) press = Math.min(press, hd(o, cp));
          let laneMin = 99; let open = true; for (const o of m.players) { if (o.team !== 1) continue; if (hd(o, q) < 5 || hd(o, cp) < 6) open = false; const l2 = hd(cp, q) ** 2; let t = ((o.x - cp.x) * (q.x - cp.x) + (o.z - cp.z) * (q.z - cp.z)) / l2; t = Math.max(0, Math.min(1, t)); const ld = Math.hypot(o.x - (cp.x + (q.x - cp.x) * t), o.z - (cp.z + (q.z - cp.z) * t)); if (hd(o, cp) > 2) laneMin = Math.min(laneMin, ld); if (ld < 3.0) open = false; }
          pending = { laneMin, open, tick, pointed: q.id, D, press, sprint: inp.sprint, from: cp.id, kind: KIND, power, spd: Math.hypot(cp.vx, cp.vz) };
          holdTicks = 0;
        }
      }
    } else holdTicks = 0;
    stepMatch(m, { 0: inp }, 1 / 60);
    // bind pending to the pass object
    const ps = b.pass;
    if (pending && ps && ps.from === pending.from && ps.t >= m.time - 0.6 && !active.has(ps)) {
      const rec = { seed, ...pending, obj: ps, chosen: ps.to, match: ps.to === pending.pointed, t0: m.time, minD: 99, prevSpd: 0, outcome: null, sec: 0, rel: null };
      if (ps.aim && ps.to != null) { const rn = m.players[ps.to]; const rd = hd(rn, ps.aim); let free = true; for (const o of m.players) if (o.team === 1 && hd(o, ps.aim) < rd * 0.95 + 3.5) free = false; rec.space = free; rec.dbg = { rp: [rn.x.toFixed(1), rn.z.toFixed(1), Math.hypot(rn.vx, rn.vz).toFixed(1)], aim: [ps.aim.x.toFixed(1), ps.aim.z.toFixed(1)], from: [m.players[ps.from].x.toFixed(1), m.players[ps.from].z.toFixed(1)], ctrl: m.controlled[0] }; rec.aimOut = Math.abs(ps.aim.x) > 51 || Math.abs(ps.aim.z) > 33; }
      if (ps.kind === 'lob' && ps.aim) { const tr = predictBall(b, 150, 1 / 30); const l = tr.find((x) => x.t > 0.4 && x.y < 0.3); if (l) { rec.lobErr = Math.hypot(l.x - ps.aim.x, l.z - ps.aim.z); const ux = ps.aim.x - b.x, uz = ps.aim.z - b.z, ul = Math.hypot(ux, uz) || 1; rec.lobRange = ((l.x - ps.aim.x) * ux + (l.z - ps.aim.z) * uz) / ul; rec.lobSide = (-(l.x - ps.aim.x) * uz + (l.z - ps.aim.z) * ux) / ul; } }
      active.set(ps, rec); recs.push(rec); pending = null;
    }
    if (pending && tick - pending.tick > 30) pending = null;
    for (const [obj, rec] of active) {
      const tgt = obj.to != null ? m.players[obj.to] : null;
      if (tgt && !obj.resolved) rec.minD = Math.min(rec.minD, hd(b, tgt));
      const spd = Math.hypot(b.vx, b.vz);
      if (obj.resolved) {
        const by = obj.by != null ? m.players[obj.by] : null;
        if (obj.ok && by) rec.outcome = obj.by === obj.to ? 'target' : 'other mate';
        else if (by && by.team === 1) rec.outcome = 'intercepted';
        else if (by) rec.outcome = 'passer re-touch';
        else rec.outcome = 'out of play';
        rec.sec = m.time - rec.t0; rec.arrSpd = rec.prevSpd; if (process.env.ICPT && by && by.team === 1 && rec.open && rec.press > 3) console.log('ICPT sec', rec.sec.toFixed(2), 'by', by.id, by.role, 'bypos', by.x.toFixed(1), by.z.toFixed(1), 'ball', b.x.toFixed(1), b.z.toFixed(1), 'dist', hd(b, by).toFixed(2), 'passer', m.players[rec.from].x.toFixed(1), m.players[rec.from].z.toFixed(1), 'tgt', m.players[rec.chosen].x.toFixed(1), m.players[rec.chosen].z.toFixed(1), 'press', rec.press.toFixed(1)); rec.recv = by ? by.id : null; rec.checkAt = tick + 3; rec.by = by;
        active.delete(obj); rec.done = true;
      } else if (b.pass !== obj && m.time - rec.t0 > 0.3) { rec.outcome = 'lost (deflect/other)'; active.delete(obj); rec.done = true; rec.sec = m.time - rec.t0; }
      else if (m.time - rec.t0 > 3.5) { rec.outcome = b.owner != null ? 'other mate' : 'loose > 3 s'; if (b.owner != null && m.players[b.owner].team === 1) rec.outcome = 'intercepted'; active.delete(obj); rec.done = true; rec.sec = m.time - rec.t0; }
      rec.prevSpd = spd;
      if (obj.kind === 'lob') { if (b.y > 2.5) rec.apex = true; if (rec.apex && rec.landing === undefined && b.y < 2.3 && obj.aim) { rec.landing = hd(b, obj.aim); rec.landingT = tgt ? hd(b, tgt) : 99; } }
    }
    if (process.env.TR) for (const rec of recs) if (rec.checkAt && tick >= rec.checkAt - 3 && tick <= rec.checkAt && rec.outcome === 'target' && rec.by) console.log('tr', tick - rec.checkAt, 'owner', b.owner, 'by', rec.by.id, 'bpos', b.x.toFixed(1), b.z.toFixed(1), 'p', rec.by.x.toFixed(1), rec.by.z.toFixed(1), 'state', rec.by.state, 'ph', m.phase, 'sp', Math.hypot(b.vx, b.vz).toFixed(1));
    for (const rec of recs) {
      if (rec.seed === seed && rec.checkAt && tick === rec.checkAt) {
        const by = rec.by;
        rec.ftOk = by && b.owner === by.id ? hd(b, by) < 1.0 : false; rec.ftD = by ? hd(b, by) : 99; rec.ftHeld = by && b.owner === by.id; if (process.env.DBG && rec.outcome==='target' && !rec.ftHeld) console.log('ft fail', b.owner, by.id, hd(b,by).toFixed(2), Math.hypot(b.vx,b.vz).toFixed(1), by.state, m.phase);
        if (by && by.team === 0 && b.owner === by.id) rec.ftDist = hd(b, by);
      }
    }
  }
}
const pct = (a, b) => (b ? (100 * a / b).toFixed(1) + '%' : '-');
const done = recs.filter((r) => r.outcome);
const byOut = {};
for (const r of done) byOut[r.outcome] = (byOut[r.outcome] || 0) + 1;
console.log(`KIND=${KIND} passes ${done.length} over ${SEEDS} seeds`);
console.log('target selection matches stick:', pct(done.filter((r) => r.match).length, done.length));
console.log('outcomes:', Object.fromEntries(Object.entries(byOut).map(([k, v]) => [k, pct(v, done.length)])));
console.log('completion (target or other mate):', pct(done.filter((r) => r.outcome === 'target' || r.outcome === 'other mate').length, done.length));
if (KIND === 'pass') {
  const op = done.filter((r) => r.open);
  console.log(`open receiver (opp >5 m from receiver, >6 m from passer, >3 m from lane): n=${op.length} controlled by intended ${pct(op.filter((r) => r.outcome === 'target').length, op.length)}, completion ${pct(op.filter((r) => r.outcome === 'target' || r.outcome === 'other mate').length, op.length)}`);
  const lc = done.filter((r) => r.laneMin > 2.5);
  console.log(`lane clear (no opp within 2.5 m of the path): n=${lc.length} completion ${pct(lc.filter((r) => r.outcome === 'target' || r.outcome === 'other mate').length, lc.length)}, by intended ${pct(lc.filter((r) => r.outcome === 'target').length, lc.length)}`);
  const clean = done.filter((r) => r.D <= 25 && r.open);
  console.log(`unpressured <=25 m: n=${clean.length} controlled by intended target ${pct(clean.filter((r) => r.outcome === 'target').length, clean.length)}`);
  const sp = done.filter((r) => r.outcome === 'target' && r.arrSpd != null);
  console.log('arrival speed at receiver (mean/p90 m/s):', (sp.reduce((a, r) => a + r.arrSpd, 0) / Math.max(1, sp.length)).toFixed(1), sp.map((r) => r.arrSpd).sort((a, b) => a - b)[Math.floor(sp.length * 0.9)]?.toFixed(1));
  const ft = done.filter((r) => r.outcome === 'target' && r.ftHeld !== undefined);
  
  const near = ft.filter((r) => r.ftD < 5);
  console.log(`first touch (ball within 5 m of receiver 0.05 s after control, n=${near.length}): owned ${pct(near.filter((r) => r.ftHeld).length, near.length)}, within 1 m of feet ${pct(near.filter((r) => r.ftD < 1).length, near.length)}`);
  console.log('miss distance of target to ball path (median m):', done.map((r) => r.minD).sort((a, b) => a - b)[Math.floor(done.length / 2)]?.toFixed(2));
  console.log('sprinting passer controlled-by-target:', pct(done.filter((r) => r.sprint && r.outcome === 'target').length, done.filter((r) => r.sprint).length), ' pressured(<3m):', pct(done.filter((r) => r.press <= 3 && r.outcome === 'target').length, done.filter((r) => r.press <= 3).length));
}
if (KIND === 'through') { const sp = done.filter((r) => r.space); console.log(`runner reaches ball (target controls) overall ${pct(done.filter((r) => r.outcome === 'target').length, done.length)}; where space exists (no opp nearer to the lead point than the runner by 3.5 m): ${pct(sp.filter((r) => r.outcome === 'target').length, sp.length)} (n=${sp.length}); out of play there: ${pct(sp.filter((r) => r.outcome === 'out of play').length, sp.length)}`); }
if (KIND === 'lob') { const E = done.filter((r) => r.lobErr != null); console.log(`lob first-bounce within 2 m of the aim point: ${pct(E.filter((r) => r.lobErr <= 2).length, E.length)} (n=${E.length}, mean range err ${(E.reduce((a, r) => a + r.lobRange, 0) / E.length).toFixed(2)} m, side sd ${Math.sqrt(E.reduce((a, r) => a + r.lobSide ** 2, 0) / E.length).toFixed(2)} m, range sd ${Math.sqrt(E.reduce((a, r) => a + r.lobRange ** 2, 0) / E.length).toFixed(2)} m, median error ${E.map((r) => r.lobErr).sort((a, b) => a - b)[Math.floor(E.length / 2)]?.toFixed(2)} m)`); const L = done.filter((r) => r.landing != null); console.log('lob arrives (descending through 2.3 m) within 2 m of aim point:', pct(L.filter((r) => r.landing <= 2).length, L.length), 'within 2 m of the intended target:', pct(L.filter((r) => r.landingT <= 2).length, L.length), `(n=${L.length})`); }
if (process.env.FAILS) {
  for (const r of done.filter((r) => r.open && r.press > 3 && r.D <= 25 && r.outcome !== 'target').slice(0, 25)) console.log(r.outcome, 'D', r.D.toFixed(1), 'press', r.press.toFixed(1), 'sprint', r.sprint, 'minD', r.minD.toFixed(2), 'sec', r.sec.toFixed(2), 'arr', (r.arrSpd || 0).toFixed(1), 'byTeam', r.by ? r.by.team : '-');
}
if (process.env.TFAILS) for (const r of done.filter((r) => r.space && r.outcome !== 'target').slice(0, 14)) console.log(r.outcome, 'D', r.D.toFixed(1), 'minD', r.minD.toFixed(2), 'sec', r.sec.toFixed(2), 'press', r.press.toFixed(1), 'aimOut', r.aimOut, JSON.stringify(r.dbg));
