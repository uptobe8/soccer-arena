// Headless match observation: scripted human bot, event log, ASCII frames, flow statistics and
// flow-violation detectors. Used by watch.js (viewer), stats_flow.js (baseline) and test_flow.js (regression).
import { createMatch, stepMatch } from './index.js';

const HLEN = 52.5, HWID = 34;
const hd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const N = (o = {}) => ({ seq: 0, moveX: 0, moveZ: 0, sprint: false, pass: 0, through: 0, lob: 0, shoot: 0, tackle: false, slide: false, switchPlayer: false, skill: false, ...o });
const SET = new Set(['kickoff', 'throwin', 'goalkick', 'corner', 'freekick']);

// Mid-skill keyboard-style bot (10 Hz decisions) for team 0; same logic as test_human.js.
export function makeBot(kind = 'simple') {
  let holdInp = N(); const cool = { pass: 0, shot: 0, tackle: 0 };
  return function bot(m, tick) {
    const b = m.ball, me = m.players[m.controlled[0]];
    const inp = N({ moveX: holdInp.moveX, moveZ: holdInp.moveZ, sprint: holdInp.sprint, jockey: holdInp.jockey });
    for (const k in cool) cool[k]--;
    if (tick % 6 !== 0 || !me) return inp;
    const dir = m.dir[0], gx = HLEN * dir;
    let nd = 99; for (const o of m.players) if (o.team === 1 && o.role !== 'GK' && !o.off) nd = Math.min(nd, hd(o, me));
    const gk = m.players[11];
    const mx = { moveX: 0, moveZ: 0, sprint: false };
    if (m.phase !== 'play') {
      holdInp = N();
      if (cool.pass < 0 && m.restart && m.restart.team === 0) { inp.pass = 0.4; cool.pass = 90; }
      inp.moveX = 0; inp.moveZ = 0; inp.sprint = false;
    } else if (b.owner === me.id && kind === 'mid') {
      // Mid-skill human: carries at space, takes a sidestep past a lone defender, plays forward when a
      // team-mate is free enough, recycles only under pressure, crosses from wide, shoots from range.
      const dx = gx - me.x, dz = -me.z, dist = Math.hypot(dx, dz), u = dir * me.x + HLEN;
      let ahead = null, ad = 99;
      for (const o of m.players) { if (o.team !== 1 || o.off || o.role === 'GK') continue; const f = dir * (o.x - me.x), D = hd(o, me); if (f > -0.5 && Math.abs(o.z - me.z) < 4 + f * 0.4 && D < ad) { ad = D; ahead = o; } }
      let fwdOpt = null, fs = -99, safe = null, ss = -99, runner = null, boxMate = null;
      for (const q of m.players) {
        if (q.team !== 0 || q.id === me.id || q.role === 'GK' || q.off) continue;
        const D = hd(q, me); if (D < 6 || D > 34) continue;
        let near = 99, lane = 99;
        for (const o of m.players) { if (o.team !== 1 || o.off) continue; near = Math.min(near, hd(o, q)); let t = ((o.x - me.x) * (q.x - me.x) + (o.z - me.z) * (q.z - me.z)) / (D * D); t = Math.max(0, Math.min(1, t)); if (hd(o, me) > 2) lane = Math.min(lane, Math.hypot(o.x - (me.x + (q.x - me.x) * t), o.z - (me.z + (q.z - me.z) * t))); }
        const fwd = dir * (q.x - me.x), qu = dir * q.x + HLEN;
        if (qu > 86 && Math.abs(q.z) < 12) boxMate = q;
        if (lane < 1.8) continue;
        if (fwd > 4 && near > 2.5) { const sc = fwd * 0.08 + Math.min(near, 8) * 0.08 - Math.abs(q.z) * 0.01; if (sc > fs) { fs = sc; fwdOpt = q; } }
        if (near > 4 && lane > 2.5) { const sc = fwd * 0.03 + Math.min(near, 10) * 0.05 - D * 0.01; if (sc > ss) { ss = sc; safe = q; } }
        if (fwd > 7 && near > 3 && dir * q.vx > 2.5 && (!runner || fwd > dir * (runner.x - me.x))) runner = q;
      }
      const passTo = (q, key, pw) => { const D = hd(q, me); inp.moveX = (q.x - me.x) / D; inp.moveZ = (q.z - me.z) / D; inp[key] = pw; cool.pass = 50; holdInp = N(); };
      const central = Math.abs(me.z) < 13;
      if (cool.shot < 0 && ((dist < 17 && central) || (dist < 12 && Math.abs(me.z) < 16) || (dist < 25 && central && ad > 5))) {
        inp.moveX = dir; inp.moveZ = gk.z > 0 ? -1 : 1; inp.shoot = dist < 11 ? 0.5 : 0.7; cool.shot = 80; holdInp = N();
      } else if (Math.abs(me.z) > 15 && u > 84 && boxMate && cool.pass < 0) {
        if (hd(boxMate, me) < 16) passTo(boxMate, 'pass', 0.45); else { inp.moveX = 0; inp.moveZ = -Math.sign(me.z); inp.lob = 0.6; cool.pass = 50; holdInp = N(); }
      } else if (runner && cool.pass < 0 && nd < 7 && dist > 16) passTo(runner, 'through', 0.55);
      else if (fwdOpt && cool.pass < 0 && (nd < 4.5 || ad < 6) && dist > 16) passTo(fwdOpt, 'pass', Math.min(0.8, 0.25 + hd(fwdOpt, me) / 55));
      else if (safe && cool.pass < 0 && nd < 2.6) passTo(safe, 'pass', Math.min(0.8, 0.25 + hd(safe, me) / 55));
      else {
        // carry: toward goal, drifting to the open side of the defender in front
        let vx = dir, vz = Math.abs(dz) > 8 && u > 70 ? Math.sign(dz) * 0.6 : 0;
        if (ahead && ad < 7) { const side = Math.sign(me.z - ahead.z) || (me.z > 0 ? -1 : 1); const room = side > 0 ? HWID - me.z : me.z + HWID; vz = (room > 4 ? side : -side) * (ad < 3.5 ? 1.2 : 0.7); if (ad < 2.2) vx = dir * 0.5; }
        const l = Math.hypot(vx, vz); mx.moveX = vx / l; mx.moveZ = vz / l; mx.sprint = nd > 3.5 || (ahead == null);
        if (ahead && ad < 3 && ad > 1.6 && cool.tackle < 0) { inp.skill = true; cool.tackle = 60; }
        holdInp = N(mx); inp.moveX = mx.moveX; inp.moveZ = mx.moveZ; inp.sprint = mx.sprint;
      }
    } else if (b.owner === me.id) {
      const dx = gx - me.x, dz = -me.z, dist = Math.hypot(dx, dz);
      let bestOpt = null, bs = -99, runner = null;
      if (kind !== 'naive') for (const q of m.players) {
        if (q.team !== 0 || q.id === me.id || q.role === 'GK' || q.off) continue;
        const D = hd(q, me); if (D < 7 || D > 32) continue;
        let near = 99, lane = 99;
        for (const o of m.players) { if (o.team !== 1 || o.off) continue; near = Math.min(near, hd(o, q)); let t = ((o.x - me.x) * (q.x - me.x) + (o.z - me.z) * (q.z - me.z)) / (D * D); t = Math.max(0, Math.min(1, t)); if (hd(o, me) > 2) lane = Math.min(lane, Math.hypot(o.x - (me.x + (q.x - me.x) * t), o.z - (me.z + (q.z - me.z) * t))); }
        if (near < 5 || lane < 2.5) continue;
        const fwd = dir * (q.x - me.x), s2 = fwd * 0.06 + Math.min(near, 10) * 0.05 - D * 0.01;
        if (s2 > bs) { bs = s2; bestOpt = q; }
        if (fwd > 8 && near > 6 && Math.hypot(q.vx, q.vz) > 2.5 && dir * q.vx > 1.5 && (!runner || fwd > dir * (runner.x - me.x))) runner = q;
      }
      const inBox = Math.abs(gx - me.x) < 18 && Math.abs(me.z) < 20;
      if ((dist < 20 && Math.abs(me.z) < 14 || inBox || (dist < 26 && Math.abs(me.z) < 10)) && cool.shot < 0) {
        inp.moveX = dir; inp.moveZ = gk.z > 0 ? -1 : 1; inp.shoot = dist < 11 ? 0.5 : 0.7; cool.shot = 90;
        if (kind === 'better') inp.finesse = dist > 12;
        holdInp = N();
      } else if (runner && nd < 6 && cool.pass < 0 && dist > 18) {
        const D = hd(runner, me); inp.moveX = (runner.x - me.x) / D; inp.moveZ = (runner.z - me.z) / D; inp.through = 0.55; cool.pass = 54; holdInp = N();
      } else if (bestOpt && (nd < 5 || (dir * (bestOpt.x - me.x) > 12 && cool.pass < -30)) && cool.pass < 0 && dist > 20) {
        const D = hd(bestOpt, me); inp.moveX = (bestOpt.x - me.x) / D; inp.moveZ = (bestOpt.z - me.z) / D; inp.pass = Math.min(0.8, 0.25 + D / 55); cool.pass = 54; holdInp = N();
      } else if (kind === 'naive' && nd < 3.2 && cool.pass < 0 && dist > 24) {
        inp.moveX = dir; inp.moveZ = 0; inp.pass = 0.35; cool.pass = 54; holdInp = N({ moveX: dir });
      } else {
        mx.moveX = dir; if (dz > 6) mx.moveZ = 1; else if (dz < -6) mx.moveZ = -1; mx.sprint = nd > 5;
        holdInp = N(mx); inp.moveX = mx.moveX; inp.moveZ = mx.moveZ; inp.sprint = mx.sprint;
      }
    } else {
      const dx = b.x - me.x, dz = b.z - me.z, d = Math.hypot(dx, dz);
      if (d > 0.8) { mx.moveX = Math.abs(dx) > 0.8 ? Math.sign(dx) : 0; mx.moveZ = Math.abs(dz) > 0.8 ? Math.sign(dz) : 0; }
      mx.sprint = d > 4;
      holdInp = N(mx); inp.moveX = mx.moveX; inp.moveZ = mx.moveZ; inp.sprint = mx.sprint;
      const oppOwns = b.owner != null && m.players[b.owner].team === 1;
      if ((kind === 'better' || kind === 'mid') && oppOwns && d < 3.5 && d > 1.8) { holdInp.jockey = true; inp.jockey = true; }
      if (oppOwns && d < 1.8 && cool.tackle < 0) { inp.tackle = true; cool.tackle = 54; }
    }
    return inp;
  };
}

const nm = (m, id) => { if (id == null) return '--'; const p = m.players[id]; return (p.team === 0 ? 'h' : 'A') + p.slot + p.role[0]; };
export const playerName = nm;

// 53 x 17 pitch (2 m x 4 m cells). Team 0: a-k (controlled = [x]); team 1: A-K. Ball: o (loose) or * next to owner label.
export function asciiFrame(m) {
  const W = 53, H = 17, g = [];
  for (let r = 0; r < H; r++) g.push(new Array(W).fill('.'));
  const cell = (x, z) => [Math.max(0, Math.min(W - 1, Math.floor((x + HLEN) / 2))), Math.max(0, Math.min(H - 1, Math.floor((z + HWID) / 4)))];
  for (let r = 0; r < H; r++) g[r][26] = g[r][26] === '.' ? ':' : g[r][26];
  for (const p of m.players) {
    if (p.off) continue;
    const [c, r] = cell(p.x, p.z);
    const ch = String.fromCharCode((p.team === 0 ? 97 : 65) + p.slot);
    g[r][c] = g[r][c] === '.' || g[r][c] === ':' ? ch : '#';
  }
  const b = m.ball; const [bc, br] = cell(b.x, b.z);
  if (b.owner == null) g[br][bc] = b.y > 1.5 ? '^' : 'o';
  const own = b.owner != null ? nm(m, b.owner) : 'loose';
  const ctl = m.human[0] && m.controlled[0] != null ? nm(m, m.controlled[0]) : '-';
  const head = `t=${m.time.toFixed(1)} ${m.phase} ${m.score.join('-')} ball(${b.x.toFixed(0)},${b.z.toFixed(0)},y${b.y.toFixed(1)}) owner=${own} ctl=${ctl} dir0=${m.dir[0] > 0 ? '>' : '<'}`;
  return head + '\n' + g.map((r) => r.join('')).join('\n');
}

// One-line shape summary per team: defensive line / mid / forward mean depth (m from own goal), width, bunching near ball.
export function shapeLine(m) {
  const out = [];
  for (let t = 0; t < 2; t++) {
    const d = m.dir[t], u = (p) => d * p.x + HLEN;
    const by = (role) => m.players.filter((p) => p.team === t && !p.off && p.role === role);
    const mean = (a, f) => (a.length ? a.reduce((s, p) => s + f(p), 0) / a.length : 0);
    const of = m.players.filter((p) => p.team === t && !p.off && p.role !== 'GK');
    const zs = of.map((p) => p.z), us = of.map(u);
    const near = of.filter((p) => hd(p, m.ball) < 6).length;
    out.push(`T${t} DF${mean(by('DF'), u).toFixed(0)} MF${mean(by('MF'), u).toFixed(0)} FW${mean(by('FW'), u).toFixed(0)} len${(Math.max(...us) - Math.min(...us)).toFixed(0)} wid${(Math.max(...zs) - Math.min(...zs)).toFixed(0)} n6=${near} gk${u(m.players[t * 11]).toFixed(0)}`);
  }
  return out.join(' | ');
}

// Run one match. opts: {seed, mode:'ai'|'simple'|'naive'|'better', difficulty, halfLengthSec, maxSec}
// hooks.onTick(m, tick, tracker), hooks.onLog(line)
export function runMatch(opts = {}, hooks = {}) {
  const mode = opts.mode || 'ai';
  const m = createMatch({ seed: opts.seed ?? 7919, humanTeams: mode === 'ai' ? [] : [0], halfLengthSec: opts.halfLengthSec ?? 180, difficulty: opts.difficulty || 'normal', ...(opts.matchOpts || {}) });
  const bot = mode === 'ai' ? null : makeBot(mode);
  const T = {
    m, log: [], violations: [], ticks: 0, play: 0, loose: 0, own: [0, 0], restarts: {}, restartDur: {}, restartMax: {}, stalls: [],
    ownerChanges: 0, turnovers: {}, phaseDur: {}, passes: [], shots: [], bunchMax: 0, human: { passes: 0, passOk: 0, tackles: 0, tacklesWon: 0, loss: {}, lossZone: [0, 0, 0] },
    possSpells: [], passSeq: [], inputLag: [],
  };
  const log = (s) => { const line = `${m.time.toFixed(2).padStart(7)} ${s}`; T.log.push(line); hooks.onLog?.(line); };
  const viol = (kind, s) => { T.violations.push({ kind, t: m.time, msg: s }); log(`!! ${kind}: ${s}`); };
  let lastPass = null, lastOwner = null, lastOwnerTeam = null, lastPhase = m.phase, phaseStart = 0;
  let stallRef = { x: 0, z: 0, t: 0 }, stallFlag = false;
  let flap = []; // recent owner-change records {t, a, b}
  let bunchT = [0, 0], spell = null, seqN = 0, seqTeam = null;
  let restartStart = null, restartType = null;
  const maxTicks = (opts.maxSec ?? 900) * 60;
  const pos = (p) => `(${p.x.toFixed(0)},${p.z.toFixed(0)})`;
  for (let tick = 0; tick < maxTicks && m.phase !== 'fulltime'; tick++) {
    const inp = bot ? bot(m, tick) : null;
    const prevOwner = m.ball.owner, prevCtl = m.controlled[0], dbg0 = { ...m.dbg };
    stepMatch(m, bot ? { 0: inp } : {}, 1 / 60);
    T.ticks++;
    const b = m.ball;
    // ---- sanity
    if (!Number.isFinite(b.x + b.y + b.z + b.vx + b.vy + b.vz)) { viol('nan', 'ball'); break; }
    for (const p of m.players) {
      if (!Number.isFinite(p.x + p.z + p.vx + p.vz + p.facing)) { viol('nan', 'player ' + p.id); break; }
      if (!p.off && (Math.abs(p.x) > HLEN + 4.5 || Math.abs(p.z) > HWID + 3.5)) { if (!p._offPitch) viol('offpitch', `${nm(m, p.id)} at ${pos(p)}`); p._offPitch = true; } else p._offPitch = false;
    }
    if (m.phase === 'play' && !b.hold && (Math.abs(b.x) > HLEN + 0.6 || Math.abs(b.z) > HWID + 0.6)) viol('oob', `ball ${pos(b)} y${b.y.toFixed(1)} still in play`);
    // ---- events
    for (const e of m.events) {
      if (e.type === 'shot') { T.shots.push({ t: m.time, team: e.team, by: e.player, dist: b.shot?.dist, on: !!b.shot?.on }); log(`SHOT ${nm(m, e.player)} from ${b.shot ? b.shot.dist.toFixed(0) : '?'}m ${b.shot?.on ? 'on target' : 'off'} v=${e.speed.toFixed(0)}`); }
      else if (e.type === 'goal') log(`GOAL team${e.team} scorer ${nm(m, e.scorer)}${e.ownGoal ? ' (own goal)' : ''} dist ${e.dist ?? '?'} -> ${m.score.join('-')}`);
      else if (e.type === 'save') log(`SAVE ${nm(m, e.player)} ${e.kind}${e.caught ? ' caught' : ''} dist ${e.dist ?? '-'}`);
      else if (e.type === 'tackle') { log(`TACKLE ${nm(m, e.player)} on ${nm(m, e.victim)} ${e.slide ? 'slide ' : ''}${e.success ? 'WON' + (e.style ? ' (' + e.style + ')' : '') : 'missed'}`); if (bot && e.player === prevCtl) { T.human.tackles++; if (e.success) T.human.tacklesWon++; } }
      else if (e.type === 'foul') log(`FOUL ${nm(m, e.player)} on ${nm(m, e.victim)} ${e.kind} at (${e.x.toFixed(0)},${e.z.toFixed(0)})`);
      else if (e.type === 'card') log(`CARD ${e.color} ${nm(m, e.player)}`);
      else if (e.type === 'whistle') log(`WHISTLE ${e.reason}${e.team != null ? ' team' + e.team : ''}`);
      else if (e.type === 'advantage') log(`ADVANTAGE team${e.team}`);
      else if (e.type === 'deflect') log(`DEFLECT off ${nm(m, e.player)}`);
      else if (e.type === 'duel') log(`DUEL ${e.kind} ${nm(m, e.player)} v ${nm(m, e.victim)}`);
      else if (e.type === 'kick' && e.kind === 'header') { if (b.shot && b.shot.by === e.player && b.shot.t === m.time) { T.shots.push({ t: m.time, team: e.team, by: e.player, dist: b.shot.dist, on: !!b.shot.on, header: true }); log(`SHOT ${nm(m, e.player)} from ${b.shot.dist.toFixed(0)}m ${b.shot.on ? 'on target' : 'off'} v=${e.speed.toFixed(0)} header`); } else log(`HEADER ${nm(m, e.player)}`); }
    }
    m.events = [];
    // ---- passes
    const ps = b.pass;
    if (ps && ps !== lastPass) {
      lastPass = ps; const f = m.players[ps.from], q = ps.to != null ? m.players[ps.to] : null;
      ps._rec = { t: m.time, from: ps.from, to: ps.to, kind: ps.kind, team: ps.team, len: q ? hd(f, q) : 0, fwd: q ? m.dir[ps.team] * (q.x - f.x) : 0, human: bot && ps.from === prevCtl && ps.team === 0 };
      T.passes.push(ps._rec);
      log(`PASS ${nm(m, ps.from)}${pos(f)} -> ${q ? nm(m, ps.to) + pos(q) : 'space'} ${ps.kind}${ps.cross ? ' cross' : ''}${ps.off ? ' [offside set]' : ''}`);
    }
    for (const r of T.passes) if (r.done == null) {
      const live = lastPass && lastPass._rec === r ? lastPass : null;
      if (live && live.resolved) { r.done = true; r.ok = !!live.ok; r.by = live.by; r.exact = live.ok && live.by === live.to; if (!r.ok) log(`  pass ${nm(m, r.from)}->${nm(m, r.to)} FAILED (${live.by != null ? 'taken by ' + nm(m, live.by) : 'out/whistle'})`); }
      else if (!live || m.time - r.t > 6) { r.done = true; r.ok = false; r.lost = true; }
    }
    // ---- ownership
    if (m.phase === 'play') {
      T.play++;
      if (b.owner == null) T.loose++; else T.own[m.players[b.owner].team]++;
      if (b.owner != null && b.owner !== lastOwner) {
        T.ownerChanges++;
        const o = m.players[b.owner];
        if (lastOwner != null) {
          flap.push({ t: m.time, a: lastOwner, b: b.owner });
          flap = flap.filter((f) => m.time - f.t < 2);
          const pair = flap.filter((f) => (f.a === lastOwner && f.b === b.owner) || (f.a === b.owner && f.b === lastOwner));
          if (pair.length > 4 && m.players[lastOwner].team !== o.team) { viol('flap', `${nm(m, lastOwner)} <-> ${nm(m, b.owner)} ${pair.length} changes in 2 s`); flap = []; }
        }
        if (lastOwnerTeam != null && lastOwnerTeam !== o.team) {
          let cause = 'loose';
          for (const k of ['tackle', 'poke']) if ((m.dbg[k] || 0) > (T._dbg?.[k] || 0)) cause = k;
          const lp = T.passes[T.passes.length - 1];
          if (cause === 'loose' && lp && lp.team === lastOwnerTeam && m.time - lp.t < 6 && lp.done && !lp.ok) cause = 'pass intercepted';
          T.turnovers[cause] = (T.turnovers[cause] || 0) + 1;
          log(`TURNOVER -> ${nm(m, b.owner)}${pos(o)} (${cause})`);
          if (spell) { T.possSpells.push(m.time - spell.t); T.passSeq.push(seqN); }
          spell = { t: m.time }; seqN = 0;
        } else if (!spell) spell = { t: m.time };
        if (lastOwnerTeam === o.team && lastOwner !== b.owner) seqN++;
        T._dbg = { ...m.dbg };
        lastOwner = b.owner; lastOwnerTeam = o.team;
      }
      // human loss cause
      if (bot && prevOwner === prevCtl && prevOwner != null && b.owner !== prevOwner && m.players[prevOwner].team === 0) {
        let cause = 'pass/shot/loose';
        for (const k of ['tackle', 'poke', 'far', 'state']) if ((m.dbg[k] || 0) > (dbg0[k] || 0)) cause = k;
        T.human.loss[cause] = (T.human.loss[cause] || 0) + 1;
        if (cause !== 'pass/shot/loose') { const u = m.dir[0] * m.players[prevOwner].x + HLEN; T.human.lossZone[u < 35 ? 0 : u < 70 ? 1 : 2]++; log(`HUMAN LOSES BALL (${cause}) at ${pos(m.players[prevOwner])}`); }
      }
      // bunching: > 2 team-mates within 1 m of the carrier for > 3 s
      if (b.owner != null) {
        const o = m.players[b.owner];
        for (let t = 0; t < 2; t++) {
          let n = 0; for (const p of m.players) if (p.team === t && !p.off && p.id !== o.id && hd(p, o) < 1.0) n++;
          if (n > 2) { bunchT[t] += 1 / 60; if (bunchT[t] > 3 && bunchT[t] - 1 / 60 <= 3) viol('bunch', `${n} team${t} players within 1 m of carrier ${nm(m, o.id)} for 3 s`); } else bunchT[t] = 0;
          T.bunchMax = Math.max(T.bunchMax, bunchT[t]);
        }
      }
      // stall: ball has not left a 4 m circle for 12 s of open play
      if (hd(b, stallRef) > 4) { stallRef = { x: b.x, z: b.z, t: m.time }; stallFlag = false; }
      else if (m.time - stallRef.t > (opts.stallSec ?? 12) && !stallFlag) { stallFlag = true; T.stalls.push({ t: m.time, x: b.x, z: b.z }); viol('stall', `ball within 4 m of ${pos(stallRef)} for ${(m.time - stallRef.t).toFixed(0)} s, owner ${nm(m, b.owner)}${b.hold ? ' (keeper hold)' : ''}`); }
    } else { stallRef = { x: b.x, z: b.z, t: m.time }; lastOwner = null; if (m.phase !== 'play' && !SET.has(m.phase)) lastOwnerTeam = null; }
    // ---- phases & restarts
    if (m.phase !== lastPhase) {
      const dur = m.time - phaseStart;
      (T.phaseDur[lastPhase] ||= []).push(dur);
      if (SET.has(lastPhase)) { (T.restartDur[lastPhase] ||= []).push(dur); }
      if (SET.has(m.phase)) { T.restarts[m.phase] = (T.restarts[m.phase] || 0) + 1; const R = m.restart; log(`RESTART ${m.phase}${R?.penalty ? ' PENALTY' : ''}${R?.indirect ? ' indirect' : ''} team${R?.team} at (${R?.x.toFixed(0)},${R?.z.toFixed(0)}) taker ${nm(m, R?.taker)}${R ? pos(m.players[R.taker]) : ''}`); restartStart = m.time; restartType = m.phase; }
      else if (SET.has(lastPhase)) log(`  restart taken after ${dur.toFixed(1)} s`);
      lastPhase = m.phase; phaseStart = m.time; lastOwnerTeam = SET.has(m.phase) ? null : lastOwnerTeam;
    }
    if (SET.has(m.phase) && restartStart != null && m.time - restartStart > (opts.restartLimit ?? 12)) { viol('restart', `${m.phase} not taken after ${(m.time - restartStart).toFixed(0)} s (taker ${nm(m, m.restart?.taker)})`); restartStart = null; }
    hooks.onTick?.(m, tick, T, inp);
  }
  if (bot) for (const r of T.passes) if (r.human) { T.human.passes++; if (r.exact) T.human.passOk++; }
  return T;
}
