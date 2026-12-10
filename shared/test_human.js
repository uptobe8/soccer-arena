// Human playability harness: a simple closed-loop keyboard-style bot (10 Hz reactions) plays team 0
// through the real InputState path against the default CPU. Usage: SEEDS=24 DIFF=normal node test_human.js
import { createMatch, stepMatch } from './index.js';

const SEEDS = +process.env.SEEDS || 12;
const DIFF = process.env.DIFF || 'normal';
const BOT = process.env.BOT || 'simple'; // simple (open-option passing) | naive (original run-at-goal bot) | better
const hd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const N = (o = {}) => ({ seq: 0, moveX: 0, moveZ: 0, sprint: false, pass: 0, through: 0, lob: 0, shoot: 0, tackle: false, slide: false, switchPlayer: false, skill: false, ...o });

const T = { teamOwn: [0, 0], play: 0, mine: 0, passes: 0, passOk: 0, shots: 0, goalsFor: 0, goalsAg: 0, tacklesTried: 0, tacklesWon: 0, carries: [], regain: [], lost: 0, polls: 0, hum: { pass: 0 }, shotsAI: 0, dbg: {} };
let carryStart = null, lostAt = null;
const POSA = [[], [], []]; const POS = [[], [], []], OPT = [[], [], []], FWD = [[], [], []];
let botPress = { id: -1, tick: -99 };
const PB = { n: 0, ok: 0, causes: {} }; const seenPass = new Set(); const live = [];
const L = {}; const H = [0,0,0,0,0,0,0,0,0,0];
const D = { t0own: 0, t0ownCtrl: 0, def: 0, defNearest: 0, defClose: 0 };
let cpuTackleAttempts = 0, cpuTacklesWon = 0;

for (let seed = 1; seed <= SEEDS; seed++) {
  const m = createMatch({ seed: seed * 7907, humanTeams: [0], halfLengthSec: 180, difficulty: DIFF });
  let holdInp = N(), cool = { pass: 0, shot: 0, tackle: 0 }, lastOwnerTeam = null, passes0 = 0;
  const pendingPass = new Set();
  for (let tick = 0; tick < 60 * 400 && m.phase !== 'fulltime'; tick++) {
    const b = m.ball, me = m.players[m.controlled[0]];
    const inp = N({ moveX: holdInp.moveX, moveZ: holdInp.moveZ, sprint: holdInp.sprint, jockey: holdInp.jockey, finesse: holdInp.finesse });
    for (const k in cool) cool[k]--;
    if (tick % 6 === 0 && me) {
      // ---- decision (10 Hz) ----
      const dir = m.dir[0], gx = 52.5 * dir;
      let nd = 99; for (const o of m.players) if (o.team === 1 && o.role !== 'GK') nd = Math.min(nd, hd(o, me));
      const gk = m.players[11];
      const mx = { moveX: 0, moveZ: 0, sprint: false };
      if (m.phase !== 'play') {
        if (cool.pass < 0 && m.restart && m.restart.team === 0) { holdInp = N(); inp.pass = 0.4; cool.pass = 90; }
        else holdInp = N();
        if (m.phase === 'goal' || m.phase === 'halftime') holdInp = N();
      } else if (b.owner === me.id) {
        const dx = gx - me.x, dz = -me.z, dist = Math.hypot(dx, dz);
        // options: open team-mates (>5 m from any opponent, clear lane), scored by progress
        let bestOpt = null, bs = -99, runner = null;
        if (BOT !== 'naive') for (const q of m.players) {
          if (q.team !== 0 || q.id === me.id || q.role === 'GK') continue;
          const D = hd(q, me); if (D < 7 || D > 32) continue;
          let near = 99, lane = 99;
          for (const o of m.players) { if (o.team !== 1) continue; near = Math.min(near, hd(o, q)); let t = ((o.x - me.x) * (q.x - me.x) + (o.z - me.z) * (q.z - me.z)) / (D * D); t = Math.max(0, Math.min(1, t)); if (hd(o, me) > 2) lane = Math.min(lane, Math.hypot(o.x - (me.x + (q.x - me.x) * t), o.z - (me.z + (q.z - me.z) * t))); }
          if (near < 5 || lane < 2.5) continue;
          const fwd = dir * (q.x - me.x), s2 = fwd * 0.06 + Math.min(near, 10) * 0.05 - D * 0.01;
          if (s2 > bs) { bs = s2; bestOpt = q; }
          if (fwd > 8 && near > 6 && Math.hypot(q.vx, q.vz) > 2.5 && dir * q.vx > 1.5 && (!runner || fwd > dir * (runner.x - me.x))) runner = q;
        }
        const inBox = Math.abs(gx - me.x) < 18 && Math.abs(me.z) < 20;
        if ((dist < 20 && Math.abs(me.z) < 14 || inBox || (dist < 26 && Math.abs(me.z) < 10)) && cool.shot < 0) {
          inp.moveX = dir; inp.moveZ = gk.z > 0 ? -1 : 1; inp.shoot = dist < 11 ? 0.5 : 0.7; cool.shot = 90; T.hum.att = (T.hum.att || 0) + 1;
          if (BOT === 'better') inp.finesse = dist > 12;
          holdInp = N();
        } else if (runner && nd < 6 && cool.pass < 0 && dist > 18) {
          const D = hd(runner, me); inp.moveX = (runner.x - me.x) / D; inp.moveZ = (runner.z - me.z) / D; inp.through = 0.55; cool.pass = 54; botPress = { id: me.id, tick }; holdInp = N();
        } else if (bestOpt && (nd < 5 || (dir * (bestOpt.x - me.x) > 12 && cool.pass < -30)) && cool.pass < 0 && dist > 20) {
          const D = hd(bestOpt, me); inp.moveX = (bestOpt.x - me.x) / D; inp.moveZ = (bestOpt.z - me.z) / D; inp.pass = Math.min(0.8, 0.25 + D / 55); cool.pass = 54; botPress = { id: me.id, tick }; holdInp = N();
        } else if (BOT === 'naive' && nd < 3.2 && cool.pass < 0 && dist > 24) {
          inp.moveX = dir; inp.moveZ = 0; inp.pass = 0.35; cool.pass = 54; botPress = { id: me.id, tick }; holdInp = N({ moveX: dir });
        } else {
          mx.moveX = dir; if (dz > 6) mx.moveZ = 1; else if (dz < -6) mx.moveZ = -1; mx.sprint = nd > 5;
          holdInp = N(mx);
        }
      } else {
        const dx = b.x - me.x, dz = b.z - me.z, d = Math.hypot(dx, dz);
        if (d > 0.8) { mx.moveX = Math.abs(dx) > 0.8 ? Math.sign(dx) : 0; mx.moveZ = Math.abs(dz) > 0.8 ? Math.sign(dz) : 0; }
        mx.sprint = d > 4;
        holdInp = N(mx);
        const oppOwns = b.owner != null && m.players[b.owner].team === 1;
        if (BOT === 'better' && oppOwns && d < 3.5 && d > 1.8) holdInp.jockey = true;
        if (oppOwns && d < 1.8 && cool.tackle < 0) { inp.tackle = true; cool.tackle = 54; T.tacklesTried++; }
      }
    }
    const wasMine = b.owner === m.controlled[0]; const before = { ...m.dbg }; const prevCtrl = m.controlled[0];
    stepMatch(m, { 0: inp }, 1 / 60);
    for (const p of m.players) {
      if (p.team === 1 && !p.off && p.cmd?.tackleDone) cpuTackleAttempts++;
    }
    { const ps = m.ball.pass; if (ps && !seenPass.has(ps) && ps.from === botPress.id && tick - botPress.tick < 45) { seenPass.add(ps); const q = ps.to != null ? m.players[ps.to] : null; let near = 99, lane = 99, nd2 = 99; const frm = m.players[ps.from]; for (const o of m.players) { if (o.team !== 1) continue; nd2 = Math.min(nd2, hd(o, frm)); if (q) { near = Math.min(near, hd(o, q)); const D = hd(frm, q) || 1; let t = ((o.x - frm.x) * (q.x - frm.x) + (o.z - frm.z) * (q.z - frm.z)) / (D * D); t = Math.max(0, Math.min(1, t)); if (hd(o, frm) > 2) lane = Math.min(lane, Math.hypot(o.x - (frm.x + (q.x - frm.x) * t), o.z - (frm.z + (q.z - frm.z) * t))); } } live.push({ ps, tag: !q ? 'no target' : near < 4 ? 'target marked' : lane < 2.5 ? 'lane blocked' : nd2 < 3.2 ? 'under pressure' : 'clean', t0: tick }); } }
    for (let li = live.length - 1; li >= 0; li--) { const r = live[li]; if (r.ps.resolved || tick - r.t0 > 240) { PB.n++; const ok = r.ps.ok && r.ps.by === r.ps.to; if (ok) PB.ok++; else { const c = r.tag + (r.ps.resolved ? (r.ps.ok ? ' (other mate got it)' : r.ps.by == null ? ' (out of play)' : ' (intercepted)') : ' (loose)'); PB.causes[c] = (PB.causes[c] || 0) + 1; } live.splice(li, 1); } }
    if (process.env.FARDBG && wasMine && (m.dbg.far || 0) > (before.far || 0)) { const p = m.players[prevCtrl]; console.log('FAR spd', Math.hypot(p.vx, p.vz).toFixed(1), 'ball d', hd(m.ball, p).toFixed(2), 'bv', Math.hypot(m.ball.vx, m.ball.vz).toFixed(1), 'stick', inp.moveX, inp.moveZ, 'td', p.touchDist.toFixed(1), 'tage', p.touchAge.toFixed(2), 'cmd', p.cmd && [p.cmd.dx.toFixed(2), p.cmd.dz.toFixed(2)], 'slowT', (p.slowT - m.time).toFixed(2), 'ph', m.phase); }
    if (wasMine && m.ball.owner !== prevCtrl && m.phase === 'play') { let cause = 'other'; for (const k of ['tackle', 'poke', 'far', 'state']) if ((m.dbg[k] || 0) > (before[k] || 0)) cause = k; if (m.ball.owner == null && cause === 'other') cause = 'loose/pass'; L[cause] = (L[cause] || 0) + 1; const uu = m.dir[0] * m.players[prevCtrl].x + 52.5; const bk = Math.min(9, Math.max(0, Math.floor(uu / 10.5))); H[bk] = (H[bk] || 0) + 1; if (process.env.LOSSDBG && bk >= 8) { const pp = m.players[prevCtrl]; console.log('loss u', uu.toFixed(0), 'z', pp.z.toFixed(0), 'dist', Math.hypot(52.5 * m.dir[0] - pp.x, pp.z).toFixed(0), 'cause', cause, 'cool.shot', cool.shot, 'spd', Math.hypot(pp.vx, pp.vz).toFixed(1)); } }
    // ---- metrics ----
    for (const e of m.events) {
      if (e.type === 'tackle' && e.player === me.id && e.success) T.tacklesWon++;
      if (e.type === 'pass' && e.player === me.id) T.hum.pass++;
      if (e.type === 'shot' && e.player === me.id) T.hum.shot = (T.hum.shot || 0) + 1;
      if (e.type === 'goal') { if (e.team === 0) T.goalsFor++; else T.goalsAg++; }
    }
    m.events = [];
    if (m.phase === 'play' && b.owner === m.controlled[0] && tick % 30 === 0) {
      const dir = m.dir[0], ub = dir * b.x + 52.5, z = ub < 35 ? 0 : ub < 70 ? 1 : 2; let sum = 0, n = 0, open = 0, fwd = 0, posA = 0, nA = 0;
      for (const q of m.players) { if (q.team !== 0 || q.id === me.id || q.role === 'GK') continue; sum += dir * q.x + 52.5 - ub; n++; if (q.role !== 'DF') { posA += dir * q.x + 52.5 - ub; nA++; }
        const D = hd(q, me); let near = 99, lane = 99; for (const o of m.players) { if (o.team !== 1) continue; near = Math.min(near, hd(o, q)); const l2 = D * D || 1; let t = ((o.x - me.x) * (q.x - me.x) + (o.z - me.z) * (q.z - me.z)) / l2; t = Math.max(0, Math.min(1, t)); if (hd(o, me) > 2) lane = Math.min(lane, Math.hypot(o.x - (me.x + (q.x - me.x) * t), o.z - (me.z + (q.z - me.z) * t))); }
        if (D > 8 && D < 18 && near > 4 && lane > 2.5) open++; if (dir * (q.x - me.x) > 3 && near > 4 && lane > 2.5 && D < 35) fwd++; }
      POS[z].push(sum / n); POSA[z].push(posA / Math.max(1, nA)); OPT[z].push(open); FWD[z].push(fwd);
    }
    if (m.phase === 'play') {
      T.play++;
      if (b.owner == null || m.players[b.owner].team === 1) { D.def++; let nn = null, bd = 1e9; for (const q of m.players) if (q.team === 0 && q.role !== 'GK') { const dd = hd(q, b); if (dd < bd) { bd = dd; nn = q; } } if (nn && nn.id === me.id) D.defNearest++; if (hd(me, b) < 6) D.defClose++; }
      if (b.owner != null) {
        const ot = m.players[b.owner].team; T.teamOwn[ot]++;
        if (ot === 0) { D.t0own++; if (b.owner === m.controlled[0]) D.t0ownCtrl++; }
        if (b.owner === m.controlled[0]) { T.mine++; if (carryStart == null) carryStart = { x: me.x, z: me.z }; }
        else if (carryStart) { T.carries.push(hd(carryStart, me)); carryStart = null; }
        if (lastOwnerTeam === 0 && ot === 1) { T.lost++; lostAt = tick; }
        if (lastOwnerTeam === 1 && ot === 0 && lostAt != null) { T.regain.push((tick - lostAt) / 60); lostAt = null; }
        lastOwnerTeam = ot;
      }
    }
  }
  for (const k in m.dbg) T.dbg[k] = (T.dbg[k] || 0) + m.dbg[k];
  cpuTacklesWon += m.stats[1].tackles;
  T.sOn = (T.sOn || 0) + m.stats[0].shotsOn; T.sv = (T.sv || 0) + m.stats[1].saves;
  T.passes += m.stats[0].passes; T.passOk += m.stats[0].passesOk; T.shots += m.stats[0].shots; T.shotsAI += m.stats[1].shots;
}
const pc = (a, b) => (b ? (100 * a / b).toFixed(1) + '%' : '-');
const mean = (a) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : '-');
console.log(`bot=${BOT} difficulty=${DIFF} seeds=${SEEDS}`);
console.log('team possession (ticks with owner):', pc(T.teamOwn[0], T.teamOwn[0] + T.teamOwn[1]), '| controlled player has ball:', pc(T.mine, T.play));
console.log(`team passes ${(T.passes / SEEDS).toFixed(1)}/match, completion ${pc(T.passOk, T.passes)} | shots ${(T.shots / SEEDS).toFixed(1)}/match (CPU ${(T.shotsAI / SEEDS).toFixed(1)}) | goals for ${(T.goalsFor / SEEDS).toFixed(2)} against ${(T.goalsAg / SEEDS).toFixed(2)}`);
console.log(`tackles tried ${(T.tacklesTried / SEEDS).toFixed(1)}/match, won ${pc(T.tacklesWon, T.tacklesTried)} | mean carry ${mean(T.carries)} m (n=${T.carries.length}) | mean time to regain ${mean(T.regain)} s (n=${T.regain.length}) | possessions lost ${(T.lost / SEEDS).toFixed(1)}/match`);
console.log('ball-loss/contact counters (all players):', JSON.stringify(T.dbg));
console.log(`CPU tackles/match: ${(cpuTackleAttempts / SEEDS).toFixed(1)} attempted, ${(cpuTacklesWon / SEEDS).toFixed(1)} won`);
console.log(`diagnosis: when our team owns the ball the controlled player is the owner ${pc(D.t0ownCtrl, D.t0own)} of the time; when we do not, the controlled player is the nearest team-mate to the ball ${pc(D.defNearest, D.def)} and within 6 m ${pc(D.defClose, D.def)}`);
console.log('how the controlled player lost the ball (all seeds):', JSON.stringify(L));
console.log(`human bot: ${(T.hum.pass / SEEDS).toFixed(1)} passes/match, ${((T.hum.shot || 0) / SEEDS).toFixed(1)} shots/match (shoot presses ${((T.hum.att || 0) / SEEDS).toFixed(1)}/match)`);
console.log('where the controlled player lost the ball (attack-direction decile of the pitch, own goal -> opp goal):', H.join(' '));
console.log('human carries: mean team-mate position relative to the ball (m ahead +, per third own/mid/att):', POS.map((a) => mean(a)).join(' / '), '| midfield+forwards only:', POSA.map((a) => mean(a)).join(' / '), '| open short options (8-18 m):', OPT.map((a) => mean(a)).join(' / '), '| open forward options:', FWD.map((a) => mean(a)).join(' / '));
console.log(`bot passes: ${PB.n}, controlled by intended target ${pc(PB.ok, PB.n)}; failures by cause:`, JSON.stringify(PB.causes));
console.log(`team shots on target ${pc(T.sOn, T.shots)}; CPU keeper saves ${pc(T.sv, T.sOn)} of those on target; goals per shot ${pc(T.goalsFor, T.shots)} (${T.goalsFor} of ${T.shots}; one goal = ${pc(1, T.shots)} at this sample - SEEDS=24 or more before reading it as a rate)`);
