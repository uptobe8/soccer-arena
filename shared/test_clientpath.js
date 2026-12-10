// Drives the sim through the REAL client input code (client/src/input.js: key events -> Input.poll -> InputState)
// and a mirror of the local-match loop in client/src/main.js (variable render dt, carry/merge of edges, stripEdges on
// extra sub-steps), with the same keyboard bot as the browser scripts play2.mjs / play2b.mjs (8 Hz polls, key taps; checked in
// pass 18: identical decisions - chase the ball, sprint beyond 4 m, H within 1.8 m every 0.9 s; dribble, pass when a man is within
// 4.5 m beyond 22 m, shoot inside 22 m - and the browser's roster.json gives the same player ratings as the defaults used here).
// Reports what a first-time keyboard player gets on 'normal', at 30 / 60 / 197 fps.
// Usage: SEEDS=6 SECS=150 node shared/test_clientpath.js   (pass 20: POSS=1 / POSS=2 - possession, pass and loss-cause stats, see possTick; pass 23: SAVES=1 - see saveTick)
import assert from 'node:assert';
import { createMatch, stepMatch, getSnapshot } from './index.js';

const listeners = {};
globalThis.window = { addEventListener: (name, fn) => { listeners[name] = fn; } };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { getGamepads: () => [] } });
const { Input, stripEdges, attackingControls } = await import('../client/src/input.js');

const STEP = 1 / 60;
const mergeInput = (a, b) => (!a ? b : { ...b, callShort: a.callShort || b.callShort, pass: a.pass || b.pass, through: a.through || b.through, lob: a.lob || b.lob, shoot: a.shoot || b.shoot, tackle: a.tackle || b.tackle, slide: a.slide || b.slide, switchPlayer: a.switchPlayer || b.switchPlayer, skill: a.skill || b.skill });
const basis = { right: { x: 1, z: 0 }, up: { x: 0, z: -1 } }; // broadcast camera, not flipped (camera.js)

// DEBUG only: the geometry of a pass at the moment it is struck (stick v target, lane, receiver, speed)
function passDiag(m, f, q, ps, inp) {
  const b = m.ball, v0 = Math.hypot(b.vx, b.vz), opp0 = {};
  const ad = (a, c) => Math.abs(Math.atan2(Math.sin(a - c), Math.cos(a - c)));
  const sa = f.kick?.aim && Math.hypot(f.kick.aim.dx || 0, f.kick.aim.dz || 0) > 0.2 ? Math.atan2(f.kick.aim.dz, f.kick.aim.dx) : null;
  let lane = 99, laneAt = 0, laneWho = null;
  if (q) for (const o of m.players) { if (o.team !== 1 || o.off) continue; const tx = q.x - f.x, tz = q.z - f.z, D2 = tx * tx + tz * tz || 1; const al = ((o.x - f.x) * tx + (o.z - f.z) * tz) / D2; const cx = f.x + tx * Math.max(0, Math.min(1, al)), cz = f.z + tz * Math.max(0, Math.min(1, al)); const dd = Math.hypot(o.x - cx, o.z - cz); opp0[o.id] = { lane: dd, al, d: Math.hypot(o.x - f.x, o.z - f.z), spd: Math.hypot(o.vx, o.vz) }; if (al > 0.05 && dd < lane) { lane = dd; laneAt = al; laneWho = o.id; } }
  return { v0, opp0, stickOff: sa != null && q ? ad(sa, Math.atan2(q.z - f.z, q.x - f.x)) : -1, ballOff: q ? ad(Math.atan2(b.vz, b.vx), Math.atan2(q.z - f.z, q.x - f.x)) : -1, lane, laneAt, qSpd: q ? Math.hypot(q.vx, q.vz) : 0, qRole: q ? q.role : '-', fSpd: Math.hypot(f.vx, f.vz), ux: (m.half === 1 ? 1 : -1) * f.x, bodyAng: f.kick?.bodyAng ?? 0, first: f.kick && b.lastTouch === f.id ? 0 : 1 };
}

// POSS=1 (pass 20): possessions of both sides - how many passes each one strings together, where and how it ends (zone in that
// side's attacking direction: own < 35 m < mid < 70 m < final), and every pass by kind / zone / fate. One `POSS {json}` line a run.
// A possession runs from one side gaining the ball to the other side gaining it or a stoppage it does not restart itself (its own
// throw-in / free kick / corner / goal kick continue it). POSS=2 adds who won the ball (user / mate), pass length and a pressed passer.
// 'ok' = the pass reached a team-mate (resolved by his touch, as in the match stats); header shots are not flagged as SHOT.
function possTick(m, P, events) {
  const b = m.ball, own = b.owner != null ? m.players[b.owner] : null, ot = own ? own.team : -1;
  const zoneOf = (team, x) => { const u = m.dir[team] * x + 52.5; return u < 35 ? 'own' : u < 70 ? 'mid' : 'fin'; };
  const inc = (k, v = 1) => { P.c[k] = (P.c[k] || 0) + v; };
  const close = (why) => { const c = P.cur; if (!c) return; P.cur = null; const z = zoneOf(c.team, m.phase === 'play' ? b.x : P.bx ?? b.x), T = c.team ? 'cpu' : 'usr';
    inc(T + ':n'); inc(T + ':passes', c.ok); (P.len[T] ||= []).push(c.ok); inc(T + ':dur', m.time - c.t0); if (c.shot) inc(T + ':shot');
    if (c.reachFin) inc(T + ':reachFin');
    const k = c.shot ? 'SHOT' : why; inc(T + ':end:' + k); if (!c.ok) inc(T + ':end0:' + k + (m.time - c.t0 < 1 ? ' <1s' : '')); inc(T + ':endz:' + z + ':' + k); inc(T + ':endz:' + z); };
  const D2 = process.env.POSS === '2', ctl = m.human[0] ? m.controlled[0] : -1, poke = (m.dbg.poke || 0) !== P.poke0; P.poke0 = m.dbg.poke || 0;
  for (const e of events) { if (e.type === 'tackle' && e.success) P.tk = { t: m.time, team: m.players[e.player].team, user: e.player === ctl, wind: P.ost === 'kick' };
    if (e.type === 'duel') P.duel = m.time;
    if (e.type === 'deflect' && P.act && P.cur && e.team !== P.cur.team) P.act.defl = true;
    if (e.type === 'shot' && P.cur && e.team === P.cur.team) P.cur.shot = true;
    if (e.type === 'kick' && e.kind === 'clear') { if (!P.cur || P.cur.team !== e.team) { close('?'); P.cur = { team: e.team, t0: m.time, ok: 0, restart: m.phase !== 'play' }; } P.act = { type: 'clear', t: m.time }; inc((e.team ? 'cpu' : 'usr') + ':clear'); inc((e.team ? 'cpu' : 'usr') + ':clear:' + zoneOf(e.team, m.players[e.player].x)); }
    if (e.type === 'shot') P.act = { type: 'shot', t: m.time }; }
  if ((m.dbg.bad || 0) !== P.bad0) { P.bad0 = m.dbg.bad || 0; if (P.act && P.cur && b.lastTouchTeam === P.cur.team) { P.act.bad = true; inc((P.cur.team ? 'cpu' : 'usr') + ':badtouch'); } }
  const ps = b.pass;
  if (ps && ps !== P.lastPs) { P.lastPs = ps; const f = m.players[ps.from], q = ps.to != null ? m.players[ps.to] : null;
    if (!P.cur || P.cur.team !== ps.team) { close('?'); P.cur = { team: ps.team, t0: m.time, ok: 0, restart: m.phase !== 'play' }; }
    const kind = ps.kind === 'lob' ? (ps.cross ? 'cross' : 'lob') : ps.kind;
    const r = { team: ps.team, kind, z: zoneOf(ps.team, f.x), D: q ? Math.hypot(q.x - f.x, q.z - f.z) : 0, ps, t: m.time, pressed: 99 };
    for (const o of m.players) if (o.team !== ps.team && !o.off) r.pressed = Math.min(r.pressed, Math.hypot(o.x - f.x, o.z - f.z));
    P.passes.push(r); P.act = { type: kind, t: m.time, r }; }
  for (const r of P.passes) if (r.fate == null) { const p2 = r.ps;
    if (p2.resolved) r.fate = p2.ok ? 'ok' : p2.by != null ? 'int' : 'out';
    else if (b.pass !== p2) { r.fate = own && own.team === r.team && own.id !== p2.from ? 'ok' : own && own.team !== r.team ? 'int' : m.phase !== 'play' ? 'out' : null; if (r.fate == null && m.time - r.t > 5) r.fate = 'loose'; }
    if (r.fate) { const T = r.team ? 'cpu' : 'usr', pr = r.pressed < 3 ? 'P' : 'F'; for (const k of [T + ':pass', T + ':pass:' + r.kind, T + ':pass:' + r.z, T + ':pass:' + r.z + ':' + r.kind, T + ':pass:' + pr, T + ':plen:' + r.kind + ':' + (r.D < 12 ? 'a<12' : r.D < 20 ? 'b12-20' : r.D < 28 ? 'c20-28' : 'd28+')]) { inc(k); if (r.fate === 'ok') inc(k + ':ok'); }
      if (r.fate === 'ok' && P.cur && P.cur.team === r.team) P.cur.ok++; } }
  if (P.passes.length > 400) P.passes = P.passes.filter((r) => r.fate == null);
  if (m.phase !== 'play') { if (P.cur && !P.cur.restart && m.restart && m.restart.team === P.cur.team && m.restart.type !== 'kickoff') P.cur.restart = true; // (the side keeps the ball at its own restart: the possession goes on)
    if (P.cur && !P.cur.restart) { const R = m.restart; close('stop:' + (R ? R.type : m.phase) + (R && R.team === P.cur?.team ? '+' : '-') + ' after ' + (P.act?.type || '?')); } P.act = null; return; }
  if (P.cur) P.cur.restart = false;
  P.bx = b.x; P.ost = own ? own.state : null;
  if (ot >= 0) { if (P.cur && P.cur.team !== ot) {
      const a = P.act, T = P.cur.team; let why;
      const by = D2 ? (own.id === ctl ? ' by user' : own.team === 0 && m.human[0] ? ' by mate' : ' by CPU') : '', ar = P.act?.r;
      if (P.tk && m.time - P.tk.t < 1.0 && P.tk.team !== T) why = 'tackled' + (D2 ? (P.tk.user ? ' by user' : P.tk.team === 0 && m.human[0] ? ' by mate' : ' by CPU') + (P.tk.wind ? ' in wind-up' : '') : '');
      else if (a && a.type !== 'carry' && a.type !== 'shot' && m.time - a.t < 5) why = (a.bad ? 'badtouch after ' : a.defl ? 'deflected ' : a.type === 'clear' ? '' : 'intercepted ') + a.type + (D2 && ar ? by + (ar.D < 12 ? ' <12m' : ar.D < 25 ? ' 12-25m' : ' 25m+') + (ar.pressed < 3 ? ' pressed' : '') : '');
      else if (a && a.type === 'shot') why = 'shot lost';
      else why = a && a.bad ? 'badtouch' : a && a.defl ? 'deflected carry' : 'dispossessed' + (D2 ? (poke ? ' poke' : P.duel && m.time - P.duel < 1 ? ' duel' : ' other') + by : '');
      close(why); }
    if (!P.cur) P.cur = { team: ot, t0: m.time, ok: 0 };
    if (P.act?.type !== 'carry' || P.act.id !== own.id) P.act = { type: 'carry', t: m.time, id: own.id };
    if (zoneOf(ot, own.x) === 'fin') P.cur.reachFin = true; }
}
function possReport(P) { if (P.cur) { P.cur = null; } const out = { ...P.c }; for (const T of ['usr', 'cpu']) { const a = P.len[T] || []; out[T + ':lenHist'] = [0, 1, 2, 3, 4, 5, 6].map((i) => a.filter((x) => (i < 6 ? x === i : x >= 6)).length); } return out; }

// OUTS=1 (pass 22): one `OUTS {json}` line a run. Restarts by type (throw-ins / corners / goal kicks / free kicks) and what put the
// ball out (the last ball kind before it crossed the line: shot, cross, clear, pass, through, lob, deflection / tackle, dribble,
// header, parry, throw); throw-ins: seconds from the whistle until the taker is at the ball (`tiArr`), until it is thrown (`tiGo`),
// seconds the ball lay with nobody within 2 m (`tiAlone`). Keeper distribution (`gd:` keys, both sides): every release from the
// keeper's hands (roll / throw / kick) and from his feet in open play, and goal kicks - n, and turnovers (the other side gains the
// ball within 3 s of the release, or the restart that follows is theirs).
function outTick(m, O, events) {
  const b = m.ball, inc = (k, v = 1) => { O[k] = (O[k] || 0) + v; };
  for (const e of events) {
    if (e.type === 'tackle' && e.success) { O.lastTk = m.time; inc('tks:' + (e.style || '-')); if (e.kept) inc('tkk:' + e.style); if (e.player < 11) inc('tku:' + (e.style || '-')); } // (pass 24) how won tackles look (pass 25: and how many the tackler kept)
    if (e.type === 'tackle' && !e.success) inc('tkf:' + (e.slide ? 'slide' : 'stand')); // (pass 25) failed challenges (no style)
    if (e.type === 'foul') { inc('foul:' + e.kind); inc('foul:all'); } // (pass 26) fouls by kind (trip / slide / pull / push)
    if (e.type === 'card') inc('card:' + e.color); // (pass 26) cards
    if (e.type === 'deflect') { O.lastDf = m.time; if (e.contest) inc('tl50'); } // (pass 25) touchline 50-50s that went out off a man
    if (e.type === 'whistle' && ['throwin', 'corner', 'goalkick', 'freekick'].includes(e.reason)) {
      const pv = O.prev || {}; inc('n:' + e.reason);
      if (e.reason !== 'freekick') { const cause = pv.shot ? 'shot' : pv.cross ? 'cross' : O.lastTk && m.time - O.lastTk < 1.2 ? 'tackle' : O.lastDf && m.time - O.lastDf < 1.2 ? 'deflect' : pv.own ? 'dribble' : pv.kind || 'loose'; inc('why:' + e.reason + ':' + cause); }
      if (e.reason === 'throwin' && m.restart) { O.ti = { t0: m.time, taker: m.restart.taker, d0: Math.hypot(m.players[m.restart.taker].x - b.x, m.players[m.restart.taker].z - b.z), arr: null, alone: 0, human: !!m.human[m.restart.team] }; inc('tiD0', O.ti.d0); }
    }
  }
  if (O.ti) { const R = m.restart;
    if (R && R.type === 'throwin' && !R.kicked) { const tk = m.players[O.ti.taker], d = Math.hypot(tk.x - b.x, tk.z - b.z); if (d < 1.3 && O.ti.arr == null) O.ti.arr = m.time - O.ti.t0; let nr = 99; for (const p of m.players) if (!p.off) nr = Math.min(nr, Math.hypot(p.x - b.x, p.z - b.z)); if (nr > 2) O.ti.alone += 1 / 60; }
    else { const T = O.ti.human ? 'U' : 'A'; inc('tiN' + T); inc('tiArr' + T, O.ti.arr ?? (m.time - O.ti.t0)); inc('tiGo' + T, m.time - O.ti.t0); inc('tiAlone' + T, O.ti.alone); O.tiMaxArr = Math.max(O.tiMaxArr || 0, O.ti.arr ?? (m.time - O.ti.t0)); O.ti = null; } }
  // keeper distribution
  for (const gk of [m.players[0], m.players[11]]) {
    const st = gk.state, was = O['gks' + gk.team];
    if (was === 'hold' && st === 'kick') O['gkp' + gk.team] = { kind: gk.kick?.aim?.roll ? 'roll' : gk.kick?.kind, D: gk.kick?.targetId != null ? Math.hypot(m.players[gk.kick.targetId].x - gk.x, m.players[gk.kick.targetId].z - gk.z) : -1, from: 'hand' };
    if (was !== 'kick' && st === 'kick' && b.owner === gk.id && !b.hold && m.phase === 'play') O['gkp' + gk.team] = { kind: 'foot', from: 'foot' };
    if (O['gkp' + gk.team] && b.lastTouch === gk.id && b.owner !== gk.id && gk.kick?.done) { const p = O['gkp' + gk.team]; O['gkp' + gk.team] = null; (O.gdl ||= []).push({ team: gk.team, t0: m.time, kind: p.kind, D: p.D, from: p.from }); }
    O['gks' + gk.team] = st;
  }
  if (m.restart && m.restart.type === 'goalkick') O.gkR = m.restart; else if (O.gkR && m.phase === 'play') { (O.gdl ||= []).push({ team: O.gkR.team, t0: m.time, kind: 'goalkick', from: 'gk' }); O.gkR = null; } else if (!m.restart) O.gkR = null;
  for (const g of O.gdl || []) if (!g.done) {
    const own = b.owner != null ? m.players[b.owner] : null; let res = null;
    if (own && own.team === g.team && own.role !== 'GK') g.recv = true;
    if (own && own.team !== g.team) res = g.recv ? 'lostAfter' : 'lost';
    else if (m.phase !== 'play' && m.restart && !m.restart.kicked && m.time > g.t0 + 0.05) res = m.restart.team === g.team ? 'kept' : 'lostOut';
    else if (m.time - g.t0 > 6 || (own && own.team === g.team && m.time - g.t0 > 3)) res = 'kept';
    if (res && !g.r3) { g.r3 = true; const k = 'gd:' + g.team + ':' + g.kind, lost = res !== 'kept' && m.time - g.t0 <= 3; inc(k); inc('gd:' + g.team + ':all'); if (lost) { inc(k + ':TO'); inc('gdw:' + g.kind + ':' + res); inc('gd:' + g.team + ':all:TO'); if (process.env.OUTS === '2') console.log(`   GKDIST team ${g.team} ${g.kind} D=${(g.D ?? -1).toFixed(0)} t=${g.t0.toFixed(1)} ${res}`); } }
    if (res) { g.done = true; if (res !== 'kept') inc('gd:' + g.team + ':' + g.kind + ':TO6'); } }
  if (O.gdl && O.gdl.length > 50) O.gdl = O.gdl.filter((g) => !g.done);
  { // loose balls heading out of play (predicted path crosses a line): what came of them - out, or saved by which side (`ho:` keys;
    // 'restarter' = the side that would have had the restart)
    let out = null; if (m.phase === 'play' && b.owner == null && m.traj) for (const s of m.traj) { if (s.y > 3) continue; if (Math.abs(s.z) > 34) { out = 'touch'; break; } if (Math.abs(s.x) > 52.5) { out = Math.abs(s.z) < 3.66 ? null : 'byline'; break; } }
    if (out && !O.ho) O.ho = { kind: out + (b.pass && !b.pass.resolved ? '(pass)' : '(' + (b.kickKind || 'loose') + ')'), lt: b.lastTouchTeam, t: m.time };
    if (O.ho && (b.owner != null || m.phase !== 'play')) { const H = O.ho; O.ho = null; const res = m.phase !== 'play' ? (m.restart && ['throwin', 'corner', 'goalkick'].includes(m.restart.type) ? 'out' : 'other') : (m.players[b.owner].team === H.lt ? 'saved by toucher' : 'saved by restarter'); inc('ho:' + H.kind + ':' + res); }
    else if (O.ho && !out && m.time - O.ho.t > 0.3) O.ho = null; }
  if (m.phase === 'play' && b.owner == null && !(b.pass && !b.pass.resolved) && !b.shot && b.y < 1.5 && m.tick % 6 === 0) { // 50-50s: loose ball, both sides' nearest men within 10 m - is each side's nearest man going for it?
    const nr = [null, null], nd = [99, 99]; for (const p of m.players) { if (p.off || p.role === 'GK') continue; const d = Math.hypot(p.x - b.x, p.z - b.z); if (d < nd[p.team]) { nd[p.team] = d; nr[p.team] = p; } }
    if (nd[0] < 10 && nd[1] < 10) { inc('f50:n'); for (const t of [0, 1]) { const p = nr[t], dx = b.x - p.x, dz = b.z - p.z, d = Math.hypot(dx, dz) || 1, vt = (p.vx * dx + p.vz * dz) / d; if (vt > 2.5 || d < 1.2) inc('f50:go' + t); } } }
  if (m.phase === 'play') { // (pass 24) texture: share of play with the ball owned / in a pass / loose otherwise; pass length (owner to receiver's touch)
    inc('tk:play'); if (b.owner == null) { inc('tk:free'); if (b.pass && !b.pass.resolved) inc('tk:pass'); else if (b.shot) inc('tk:shot'); else inc('tk:loose'); }
    if (b.pass && b.pass !== O.lpS) { O.lpS = b.pass; const f = m.players[b.pass.from]; inc('pl:n'); inc('pl:sum', Math.hypot(b.x - f.x, b.z - f.z) < 3 && b.pass.to != null ? Math.hypot(m.players[b.pass.to].x - f.x, m.players[b.pass.to].z - f.z) : 0); if (b.pass.to != null && Math.hypot(m.players[b.pass.to].x - f.x, m.players[b.pass.to].z - f.z) >= 30) inc('pl:30'); } }
  { const ot = m.phase === 'play' && b.owner != null ? m.players[b.owner].team : null; if (ot != null && O.po != null && ot !== O.po && !events.some((e) => e.type === 'tackle')) inc('nick'); O.po = ot; } // a carrier dispossessed by a touch (no tackle event)
  if (m.phase === 'play') { const own = b.owner != null; O.prev = { shot: !!b.shot, cross: !!b.pass?.cross, kind: b.kickKind, own }; }
}

// GKICK=1 (pass 21): at every goal kick, where the opponents are when the ball is struck - nearest opponent to the ball, how many
// stand in the penalty area - and how long after the whistle it was struck. One `GKICK {json}` line per goal kick.
function gkickTick(m, S) {
  const R = m.restart;
  if (R && R.type === 'goalkick' && !R.kicked) { if (S.gkR !== R) { S.gkR = R; S.gkT0 = m.time; S.gkMin = 99; S.gkW = null; }
    let nr = 99; for (const o of m.players) if (o.team !== R.team && !o.off) nr = Math.min(nr, Math.hypot(o.x - R.x, o.z - R.z));
    S.gkW ??= +nr.toFixed(1); if (m.time - S.gkT0 > 0.5) S.gkMin = Math.min(S.gkMin, nr); return; }
  if (!S.gkR || !S.gkR.kicked) { if (!R) S.gkR = null; return; }
  const G = S.gkR, d = m.dir[G.team]; let near = 99, inBox = 0;
  for (const o of m.players) { if (o.team === G.team || o.off) continue; near = Math.min(near, Math.hypot(o.x - G.x, o.z - G.z)); if (d * o.x + 52.5 < 16.5 && Math.abs(o.z) < 20.16) inBox++; }
  console.log('GKICK ' + JSON.stringify({ team: G.team, human: !!m.human[G.team], near: +near.toFixed(1), inBox, after: +(m.time - S.gkT0).toFixed(2), atWhistle: S.gkW, minAfter05: +S.gkMin.toFixed(1) }));
  S.gkR = null; S.gkT0 = null;
}

// SAVES=1 (pass 23): one `SAVES {json}` line a run - every struck shot (headers too) of both sides by distance band (<12 / 12-18 /
// 18-25 / 25+ m) and placement (where it was going to cross the line at the strike: c = within 1.5 m of the centre, m = 1.5-2.8 m,
// p = beyond 2.8 m, toward a post; lo / hi = under / over 1.5 m), with its outcome: goal, catch, parry, tip, block, spread, line
// (cleared off the line) or off (not on target: wide, blocked out in the field). On target = goal + saves + line clears, as in the
// match stats. A save not held is followed to its rebound: who touches it first (att = the shooting side, def = the keeper's side),
// whether it was in the danger zone then (within 13 m of the goal line and 11 m of the centre: 'D'), out of play, and goals from it.
const clamp01 = (v) => Math.max(0, Math.min(1, v));
function saveTick(m, V, events) {
  const b = m.ball, inc = (k, v = 1) => { V.c[k] = (V.c[k] || 0) + v; }, T = (t) => (t ? 'cpu' : 'usr');
  const fin = (c, out) => { if (c.done) return; c.done = true; const band = c.dist < 12 ? 'a<12' : c.dist < 18 ? 'b12-18' : c.dist < 25 ? 'c18-25' : 'd25+';
    const pl = c.cz == null ? 'x' : Math.abs(c.cz) < 1.5 ? 'c' : Math.abs(c.cz) < 2.8 ? 'm' : 'p', h = c.cy == null ? '' : c.cy < 1.5 ? 'lo' : 'hi';
    inc(T(c.team) + ':' + band + ':' + pl + ':' + out); inc(T(c.team) + ':h:' + h + ':' + out);
    if (process.env.SHOTLOG && c.cz != null) console.log('SHOT ' + JSON.stringify({ seed: m.opts.seed, t: +c.t.toFixed(2), side: T(c.team), out, dist: +c.dist.toFixed(1), cz: +c.cz.toFixed(2), cy: +(c.cy ?? 0).toFixed(2), sp: c.sp, ang: c.ang, gkOff: c.gkOff, gkDepth: c.gkDepth, gkLine: c.gkLine, gkV: c.gkV, gst: c.gst, own: c.own, opp: c.opp, modes: c.modes, L: c.L, dive: c.dive, diveFrac: c.diveFrac, diveDz: c.diveDz, pSave: c.pSave, reached: c.reached, flight: c.flight })); }; // (pass 27) per-shot keeper detail
  if (b.shot && b.shot !== V.sh) { if (V.cur) fin(V.cur, 'off'); V.sh = b.shot; V.cur = { team: b.shot.team, dist: b.shot.dist, cz: b.shot.cz, cy: b.shot.cy, t: m.time, lc: m.stats[1 - b.shot.team].lineClears || 0 };
    if (process.env.SHOTLOG) { const c = V.cur, g = m.players.find((q) => q.team !== c.team && q.role === 'GK' && !q.off), gx = m.dir[c.team] * 52.5;
      const r4 = (v) => Math.round(v * 1e4) / 1e4; c.L = [b.x, b.y, b.z, b.vx, b.vy, b.vz, b.spin, b.sx, b.sz, b.kt, b.kp1, b.kp2, gx].map(r4); // (pass 27) the launch, to re-fire it
      c.sp = +Math.hypot(b.vx, b.vy, b.vz).toFixed(1); c.ang = +Math.abs(b.shot.sz).toFixed(1); c.g = g; c.sx = b.shot.sx; c.sz = b.shot.sz; c.gx = gx;
      if (g && c.cz != null) { c.gkOff = +Math.abs(g.z - c.cz).toFixed(2); c.gkDepth = +Math.abs(gx - g.x).toFixed(2);
        const lx = gx - c.sx, lz = -c.sz, ll = Math.hypot(lx, lz) || 1; c.gkLine = +Math.abs(((g.x - c.sx) * lz - (g.z - c.sz) * lx) / ll).toFixed(2); c.gkV = +Math.hypot(g.vx, g.vz).toFixed(1); c.own = +(m.time - (V.ownT ?? m.time)).toFixed(2); c.gst = g.state; c.modes = (V.gkHist && V.gkHist[g.team] || []).join(''); }
      let n = 0; for (const q of m.players) if (q.team !== c.team && q.role !== 'GK' && !q.off && Math.hypot(q.x - b.x, q.z - b.z) < 3) n++; c.opp = n; } }
  if (process.env.SHOTLOG && m.tick % 6 === 0) { V.gkHist ||= [[], []]; for (const g of m.players) if (g.role === 'GK' && !g.off) { const h = V.gkHist[g.team]; h.push(g.state === 'free' ? (g.gkMode || '-') : g.state[0]); if (h.length > 15) h.shift(); } } // (pass 27) keeper mode, every 0.1 s, last 1.5 s
  if (process.env.SHOTLOG && b.owner != null && b.owner !== V.lastOwner) { V.lastOwner = b.owner; V.ownT = m.time; } if (b.owner == null && !b.shot) V.lastOwner = null;
  const c = V.cur;
  if (process.env.SHOTLOG && c && !c.done && c.g) { const g = c.g; // (pass 27) when the keeper left the ground: share of the ball's way to the line covered
    if (c.dive == null && g.state === 'dive') { c.dive = +(m.time - c.t).toFixed(3); const tot = Math.abs(c.gx - c.sx) || 1; c.diveFrac = +(clamp01(1 - Math.abs(c.gx - b.x) / tot)).toFixed(2); c.diveDz = +Math.abs(g.z - c.cz).toFixed(2); }
    if (g.lastPSave && g.lastPSave.shot === V.sh && c.pSave == null) { c.pSave = +g.lastPSave.p.toFixed(3); c.reached = 1; }
    if (c.flight == null && Math.abs(b.x) >= 52.5 && Math.sign(b.x) === Math.sign(c.gx)) c.flight = +(m.time - c.t).toFixed(3); }
  for (const e of events) {
    if (e.type === 'save' && e.onTarget && c && !c.done && e.team !== c.team) { const k = e.caught ? 'catch' : e.kind; fin(c, k); if (!e.caught) V.reb = { team: c.team, t: m.time, lt: b.lastTouch }; }
    if (e.type === 'goal') { if (c && !c.done && e.team === c.team && !e.ownGoal && m.time - c.t < 4) fin(c, 'goal'); if (V.reb && e.team === V.reb.team && m.time - V.reb.t < 5) { inc(T(V.reb.team) + ':rebGoal'); V.reb = null; } if (V.rg && e.team === V.rg.team && m.time - V.rg.t < 5) { inc(T(V.rg.team) + ':rebGoal'); V.rg = null; } }
  }
  if (c && !c.done && (m.stats[1 - c.team].lineClears || 0) > c.lc) fin(c, 'line');
  if (c && !c.done && m.time - c.t > 4) fin(c, 'off');
  const R = V.reb;
  if (R) { let who = null;
    if (m.phase !== 'play') who = 'out';
    else if (b.owner != null) who = m.players[b.owner].team === R.team ? 'att' : 'def';
    else if (b.lastTouch !== R.lt && b.lastTouch != null) who = m.players[b.lastTouch].team === R.team ? 'att' : 'def';
    else if (m.time - R.t > 3) who = 'loose';
    if (who) { const gx = -m.dir[R.team] * 0 + m.dir[R.team] * 52.5, D = Math.abs(gx - b.x) < 13 && Math.abs(b.z) < 11 ? 'D' : '';
      inc(T(R.team) + ':reb:' + who + (who === 'att' || who === 'def' ? D : '')); V.reb = null; if (who === 'att') V.rg = { team: R.team, t: R.t }; } }
}
function run(seed, fps, secs, difficulty) {
  const input = new Input();
  const m = createMatch({ seed, humanTeams: [0], halfLengthSec: 180, difficulty });
  if (process.env.TKGEO) m.bargeLog = []; // (pass 28) every standing challenge on a carrier decided at the ball / the man, see TKGEO below
  let curr = getSnapshot(m), acc = 0, carry = null, now = 0;
  const down = new Set(), queue = []; // queue: {t, code, isDown}
  const key = (code, isDown) => { listeners[isDown ? 'keydown' : 'keyup']({ code, repeat: false, preventDefault() {} }); if (isDown) down.add(code); else down.delete(code); };
  const setKeys = (want) => { for (const k of [...down]) if (!want.has(k)) key(k, false); for (const k of want) if (!down.has(k)) key(k, true); };
  const tap = (code, ms) => { key(code, true); queue.push({ t: now + ms / 1000, code, isDown: false }); return ms / 1000; };
  const S = { tk: [0, 0], tkW: [0, 0], utk: 0, utkW: 0, pp: 0, fouls: 0, lastOT: -1, lastChg: -9, play: 0, own: [0, 0], shotsFor: 0, shotsAg: 0, edgesSent: 0, kicksStarted: 0, presses: 0, koStuck: 0 };
  let botAt = 0, lastShot = -9, lastPass = -9, lastT = -9, lastSkill = -9, rs = (seed * 2654435761) >>> 0;
  const rnd = () => { rs = (rs * 1664525 + 1013904223) >>> 0; return rs / 4294967296; };
  // BOT=critic (pass 28): the playtest critic's keyboard bot (critic/play.mjs): shoots inside 24 m (|z| < 16), pressed beyond 24 m a
  // skill move 15% (4 s apart) / through ball 20% / pass, tackles with slide 20% / stand 80%, polls every ~0.12 s (90 ms + page latency).
  const criticBot = () => {
    const b = m.ball, me = m.players[m.controlled[0]], own = b.owner != null ? m.players[b.owner] : null;
    let nd = 99; for (const o of m.players) if (o.team === 1 && o.role !== 'GK') nd = Math.min(nd, Math.hypot(o.x - me.x, o.z - me.z));
    const gk = m.players[11], dir = m.half === 1 ? 1 : -1, gx = 52.5 * dir, want = new Set();
    const mine = !!own && own.id === me.id, team = own ? own.team : -1;
    if (m.phase !== 'play') { setKeys(want); if (m.phase !== 'goal' && now - lastPass > 1.8) { tap('Space', 120); lastPass = now; S.presses++; } return 0.15; }
    const fwd = dir > 0 ? 'KeyD' : 'KeyA';
    if (mine) {
      const dist = Math.hypot(gx - me.x, me.z);
      if (dist < 24 && Math.abs(me.z) < 16 && now - lastShot > 1.5) { setKeys(new Set([fwd, gk.z > 0 ? 'KeyW' : 'KeyS'])); const d = tap('KeyK', dist < 12 ? 220 : 380); lastShot = now; S.presses++; return d + 0.9; }
      if (nd < 4.5 && now - lastPass > 0.9 && dist > 24) { const r = rnd(); setKeys(new Set([fwd])); let d; if (r < 0.15 && now - lastSkill > 4) { d = tap('KeyE', 80); lastSkill = now; } else d = tap(r < 0.35 ? 'KeyL' : 'Space', 150); lastPass = now; S.presses++; return d + 0.3; }
      want.add(fwd); if (me.z > 8) want.add('KeyW'); else if (me.z < -8) want.add('KeyS'); if (nd > 6) want.add('ShiftLeft');
    } else if (team !== 0) {
      const dx = b.x - me.x, dz = b.z - me.z, d = Math.hypot(dx, dz);
      if (Math.abs(dx) > 0.8) want.add(dx > 0 ? 'KeyD' : 'KeyA'); if (Math.abs(dz) > 0.8) want.add(dz > 0 ? 'KeyS' : 'KeyW'); if (d > 4) want.add('ShiftLeft');
      if (team === 1 && d < 1.8 && now - lastT > 0.9) { setKeys(want); tap(rnd() < 0.2 ? 'KeyG' : 'KeyH', 60); lastT = now; }
    }
    setKeys(want); return 0.09 + 0.03 + 0.04 * rnd();
  };
  const bot = process.env.BOT === 'critic' ? criticBot : () => { // same decisions as play2.mjs; returns seconds until the next poll
    const b = m.ball, me = m.players[m.controlled[0]], own = b.owner != null ? m.players[b.owner] : null;
    let nd = 99; for (const o of m.players) if (o.team === 1 && o.role !== 'GK') nd = Math.min(nd, Math.hypot(o.x - me.x, o.z - me.z));
    const gk = m.players[11], dir = m.half === 1 ? 1 : -1, gx = 52.5 * dir, want = new Set();
    const mine = !!own && own.id === me.id, team = own ? own.team : -1;
    if (m.phase !== 'play') { setKeys(want); if (now - lastPass > 1.5) { tap('Space', 120); lastPass = now; S.presses++; } return 0.13; }
    const fwd = dir > 0 ? 'KeyD' : 'KeyA';
    if (mine) {
      const dist = Math.hypot(gx - me.x, me.z);
      if (dist < 22 && Math.abs(me.z) < 15 && now - lastShot > 1.5) { setKeys(new Set([fwd, gk.z > 0 ? 'KeyW' : 'KeyS'])); const d = tap('KeyK', dist < 11 ? 220 : 380); lastShot = now; S.presses++; return d + 0.95; }
      if (nd < 4.5 && now - lastPass > 0.9 && dist > 22) { setKeys(new Set([fwd])); const d = tap('Space', 150); lastPass = now; S.presses++; return d + 0.3; }
      want.add(fwd); if (me.z > 8) want.add('KeyW'); else if (me.z < -8) want.add('KeyS'); if (nd > 6) want.add('ShiftLeft');
    } else if (team !== 0 && !process.env.NOCHASE && !(process.env.NOCHASEZ && Math.abs(b.x + gx) > +process.env.NOCHASEZ)) { // (NOCHASEZ=x diagnostic: no chase while the ball is more than x m from the user's goal line)
      const dx = b.x - me.x, dz = b.z - me.z, d = Math.hypot(dx, dz);
      if (Math.abs(dx) > 0.8) want.add(dx > 0 ? 'KeyD' : 'KeyA'); if (Math.abs(dz) > 0.8) want.add(dz > 0 ? 'KeyS' : 'KeyW'); if (d > 4) want.add('ShiftLeft');
      if (team === 1 && d < 1.8 && now - lastT > 0.9) { setKeys(want); tap('KeyH', 60); lastT = now; }
    }
    setKeys(want); return 0.1;
  };
  const dtFrame = 1 / fps;
  let koT = 0;
  while (now < secs && m.phase !== 'fulltime') {
    now += dtFrame;
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].t <= now) { key(queue[i].code, queue[i].isDown); queue.splice(i, 1); }
    if (now >= botAt) botAt = now + bot();
    // ---- mirror of main.js local loop
    const restart = curr.setPiece;
    const polled = input.poll(dtFrame, basis, { hasBall: attackingControls(curr, 0), restart: !!restart?.aim });
    let inp = mergeInput(carry, polled); carry = null;
    acc += dtFrame; let stepped = false;
    while (acc >= STEP) {
      const send = stepped ? stripEdges(inp) : inp;
      if (send.pass || send.shoot) S.edgesSent++;
      const wasKick = m.players[m.controlled[0]].state === 'kick';
      if (process.env.TKLOG) { const o9 = m.ball.owner != null ? m.players[m.ball.owner] : null; if (o9 && o9.team === 1) { if (S.o9 !== o9.id) { let nd9 = 99; for (const q of m.players) if (q.team === 0 && q.role !== 'GK') nd9 = Math.min(nd9, Math.hypot(q.x - o9.x, q.z - o9.z)); S.rcvNear = nd9; S.rcvPh = m.phaseT; } S.o9 = o9.id; S.o9st = o9.state + (o9.state === 'kick' ? '@' + o9.stateT.toFixed(2) + '/' + (o9.kick?.delay ?? 0).toFixed(2) : ''); } else S.o9 = null; }
      stepMatch(m, { 0: send, 1: null }, STEP); curr = getSnapshot(m); stepped = true; acc -= STEP;
      if (process.env.TRACE) { const [t0, t1] = process.env.TRACE.split(',').map(Number); if (now >= t0 && now <= t1) { const me = m.players[S.ctl ?? m.controlled[0]], b5 = m.ball; let no = null, nd5 = 99; for (const o of m.players) if (o.team === 1) { const d5 = Math.hypot(o.x - me.x, o.z - me.z); if (d5 < nd5) { nd5 = d5; no = o; } }
        console.log(now.toFixed(2), `me h${me.id} ${me.state}${me.state === 'kick' ? `(${me.stateT.toFixed(2)}/${(me.kick?.delay ?? 0).toFixed(2)} ->${me.kick?.targetId} ${me.kick?.kind})` : ''} (${me.x.toFixed(1)},${me.z.toFixed(1)}) f=${me.facing.toFixed(2)} v=${Math.hypot(me.vx, me.vz).toFixed(1)} | ball (${b5.x.toFixed(1)},${b5.z.toFixed(1)}) own=${b5.owner} v=${Math.hypot(b5.vx, b5.vz).toFixed(1)} | opp A${no.id % 11} ${no.state} (${no.x.toFixed(1)},${no.z.toFixed(1)}) d=${nd5.toFixed(1)} v=(${no.vx.toFixed(1)},${no.vz.toFixed(1)}) | in: mv(${(send.moveX || 0).toFixed(1)},${(send.moveZ || 0).toFixed(1)}) pass=${send.pass || 0} hudT=${m.hud.passTarget[0]}`); } }
      if (process.env.EVLOG) { const nm = (id) => (id == null ? '--' : (id < 11 ? 'h' : 'A') + (id % 11)); const b3 = m.ball;
        for (const e of curr.events) { if (e.type === 'tackle') console.log(now.toFixed(1), 'TACKLE', nm(e.player), 'on', nm(e.victim), e.success ? 'WON' : 'missed', e.player === m.controlled[0] ? '(user)' : ''); else if (e.type === 'foul') console.log(now.toFixed(1), 'FOUL by', nm(e.player)); else if (e.type === 'shot') console.log(now.toFixed(1), 'SHOT', nm(e.player)); else if (e.type === 'pass') console.log(now.toFixed(1), 'pass', nm(e.player), '->', nm(e.to), `(${b3.x.toFixed(0)},${b3.z.toFixed(0)})`); else if (e.type === 'whistle') console.log(now.toFixed(1), 'WHISTLE', e.reason); }
        if (Math.round(now * 60) % (+process.env.EVSTEP || 60) === 0 && m.phase === 'play') { const o = b3.owner != null ? m.players[b3.owner] : null, me = m.players[m.controlled[0]], tc = m.tc[0]; console.log(now.toFixed(1), ' owner', nm(b3.owner), o ? `(${o.x.toFixed(0)},${o.z.toFixed(0)})` : `ball(${b3.x.toFixed(0)},${b3.z.toFixed(0)})`, 'user', nm(me.id), `(${me.x.toFixed(0)},${me.z.toFixed(0)}) d=${Math.hypot(me.x - b3.x, me.z - b3.z).toFixed(1)}`, 'AIpress', nm(tc.chaser), tc.chaser != null ? 'd=' + Math.hypot(m.players[tc.chaser].x - b3.x, m.players[tc.chaser].z - b3.z).toFixed(1) : '', '2nd', nm(tc.second), o ? '' : `y=${b3.y.toFixed(1)} v=${Math.hypot(b3.vx, b3.vz).toFixed(1)} ${b3.kickKind || ''} ${tc.chaser != null ? m.players[tc.chaser].state + ' tl=' + m.players[tc.chaser].touchLock.toFixed(2) : ''}`); } }
      if (process.env.SHOTS) { for (const e of curr.events) if (e.type === 'shot' && m.ball.shot) { const sh = m.ball.shot, pl = m.players[e.player]; let nd6 = 99; for (const o of m.players) if (o.team !== pl.team && o.role !== 'GK') nd6 = Math.min(nd6, Math.hypot(o.x - pl.x, o.z - pl.z)); S.shotLog = { t: now, team: pl.team, dist: sh.dist, z: Math.abs(pl.z), on: !!sh.on, near: nd6, g: m.score[pl.team], spell: now - ((S.spells || []).slice(-1)[0]?.t0 ?? now) }; (S.shotsL ||= []).push(S.shotLog); }
        if (S.shotLog) for (const e of curr.events) if (e.type === 'save' && e.dist != null && e.team !== S.shotLog.team) S.shotLog.saved = true; // (pass 19: keeper save on that shot)
        if (S.shotLog && m.score[S.shotLog.team] > S.shotLog.g && now - S.shotLog.t < 4) { S.shotLog.goal = true; S.shotLog = null; } }
      if (process.env.TKLOG) for (const e of curr.events) if (e.type === 'tackle' && e.player < 11 && e.victim != null) { const v = m.players[e.victim]; console.log(`TK t=${now.toFixed(2)} ${e.player === m.controlled[0] ? 'user' : 'mate'} ${e.success ? 'WON' : 'miss'} victim before=${S.o9st} hold=${(v.holdT ?? 0).toFixed(2)} nearestAtReceipt=${(S.rcvNear ?? 99).toFixed(1)} ux=${((m.half === 1 ? -1 : 1) * v.x + 52.5).toFixed(0)}`); } // every tackle by the user's side on a CPU carrier: the carrier's state the tick before (kick = in his wind-up)
      for (const e of curr.events) if (e.type === 'goal') (S.goals ||= []).push({ team: e.team, own: !!e.ownGoal });
      for (const e of curr.events) if (e.type === 'tackle') { const tm = e.player < 11 ? 0 : 1; S.tk[tm]++; if (e.success) S.tkW[tm]++; if (e.player === m.controlled[0]) { S.utk++; if (e.success) S.utkW++; } } else if (e.type === 'foul') S.fouls++;
      { const ot = m.ball.owner != null ? m.players[m.ball.owner].team : -1; if (ot >= 0 && ot !== S.lastOT) { if (S.lastOT >= 0 && now - S.lastChg < 1.5 && m.phase === 'play') S.pp++; S.lastOT = ot; S.lastChg = now; } }
      if (!wasKick && m.players.some((p) => p.team === 0 && p.state === 'kick' && p.stateT < 0.02 && p.cmd?.human)) S.kicksStarted++;
      if (process.env.DEBUG) { const ps = m.ball.pass; if (ps && !ps._seen && ps.team === 0) { ps._seen = true; const f = m.players[ps.from], q = ps.to != null ? m.players[ps.to] : null; let near = 99, nf = 99; for (const o of m.players) if (o.team === 1) { if (q) near = Math.min(near, Math.hypot(o.x - q.x, o.z - q.z)); nf = Math.min(nf, Math.hypot(o.x - f.x, o.z - f.z)); } (S.pl ||= []).push({ t: now, x: f.x, z: f.z, ps, human: !!f.cmd?.human, kind: ps.kind, D: q ? Math.hypot(q.x - f.x, q.z - f.z) : -1, fwd: q ? (m.half === 1 ? 1 : -1) * (q.x - f.x) : 0, near, nf, pw: f.kick?.power, ...passDiag(m, f, q, ps, send) }); } }
      if (process.env.DEBUG) for (const r of S.pl || []) if (!r.end) { const b4 = m.ball; // follow each pass to its end: who got it, where on the lane, what stopped it
        for (const e of curr.events) if (e.type === 'deflect' || e.type === 'whistle' || e.type === 'save') r.ev = e.type + (e.reason ? ':' + e.reason : '') + (e.player != null ? ' ' + (e.player < 11 ? 'h' : 'A') + (e.player % 11) : '');
        if (b4.pass !== r.ps || r.ps.resolved || m.phase !== 'play') { const by = r.ps.by != null ? m.players[r.ps.by] : b4.owner != null ? m.players[b4.owner] : null;
          r.end = { dt: now - r.t, frac: Math.hypot(b4.x - r.x, b4.z - r.z) / Math.max(1, r.D), by: by ? (by.team ? 'A' : 'h') + (by.id % 11) : '--', byWasAt: by && r.opp0[by.id] ? r.opp0[by.id] : null, ev: r.ev || '', phase: m.phase, recvD: r.ps.to != null ? Math.hypot(m.players[r.ps.to].x - b4.x, m.players[r.ps.to].z - b4.z) : -1 }; } }
      if (m.phase === 'play') { S.play++; const o = m.ball.owner != null ? m.players[m.ball.owner] : null; if (o) S.own[o.team]++; }
      if (m.phase === 'play') { // spells by last touch (ball in flight counts for the side that played it)
        const o = m.ball.owner != null ? m.players[m.ball.owner] : null; const sp = (S.spells ||= []); let cur = sp[sp.length - 1];
        for (const e of curr.events) if (e.type === 'tackle' && e.success) S.lastTk = { t: now, user: e.player === m.controlled[0] || e.player === S.ctl, team: e.player < 11 ? 0 : 1 };
        for (const e of curr.events) { if (e.type === 'deflect') S.lastDef = { t: now, who: e.player === m.controlled[0] ? 'user' : e.team === 0 ? 'mate' : 'own man' }; }
        if (m.ball.kickKind === 'header') S.lastHdr = now; if (o && o.team === 1) S.lastPoke = m.dbg.poke;
        if (m.ball.pass && m.ball.pass.team === 1) S.lastCpuPass = { t: now, kind: m.ball.pass.kind + (process.env.FUNNEL === '2' ? ' by ' + m.players[m.ball.pass.from].role + (m.ball.pass.cross ? ' cross' : '') + ' len ' + (Math.round(Math.hypot(m.ball.pass.aim ? m.ball.pass.aim.x - m.players[m.ball.pass.from].x : 0, m.ball.pass.aim ? m.ball.pass.aim.z - m.players[m.ball.pass.from].z : 0) / 15) * 15) : ''), len: Math.hypot(m.ball.x - m.players[m.ball.pass.from].x, m.ball.z - m.players[m.ball.pass.from].z) };
        if (o && cur && !cur.closed && cur.team === 1 && o.team === 0) cur.how = S.lastTk && now - S.lastTk.t < 1.2 ? (S.lastTk.user ? 'tackled by user' : 'tackled by mate') : S.lastCpuPass && now - S.lastCpuPass.t < 0.3 ? (S.lastCpuPass.kind === 'lob' || S.lastCpuPass.kind === 'clear' ? 'long ball lost' : S.lastCpuPass.kind === 'through' ? 'through ball cut out' : 'pass cut out by ' + (o.id === m.controlled[0] ? 'user' : 'mate')) : S.lastDef && now - S.lastDef.t < 2.5 ? 'pass deflected by ' + S.lastDef.who + ', then lost' : S.lastCpuPass && now - S.lastCpuPass.t < 2.5 ? 'after a CPU ' + S.lastCpuPass.kind + ' (' + (S.lastHdr && now - S.lastHdr < 2.5 ? 'header' : 'miscontrol / run on') + ')' : S.lastPoke === m.dbg.poke ? 'loose ball / other' : 'ball nicked off a heavy touch';
        if (m.ball.pass && m.ball.pass.team === 0) S.lastUserPass = { t: now, kind: m.ball.pass.kind, human: !!m.players[m.ball.pass.from].cmd?.human };
        if (o && cur && !cur.closed && cur.team === 0 && o.team === 1) cur.how = S.lastTk && now - S.lastTk.t < 1.2 ? 'tackled by CPU' : S.lastUserPass && now - S.lastUserPass.t < 0.3 ? (S.lastUserPass.human ? 'user ' : 'mate ') + S.lastUserPass.kind + ' cut out' : S.lastUserPass && now - S.lastUserPass.t < 2.5 ? 'after a ' + (S.lastUserPass.human ? 'user ' : 'mate ') + S.lastUserPass.kind + ' (loose / header)' : 'carrier dispossessed / loose';
        if (o && (!cur || cur.team !== o.team || cur.closed)) { const how0 = !cur || cur.closed ? 'restart' : o.role === 'GK' ? 'keeper' : S.lastTk && now - S.lastTk.t < 1.2 && S.lastTk.team === o.team ? 'tackle' : 'loose'; cur = { team: o.team, t0: now, n: 0, x0: o.x * (m.half === 1 ? 1 : -1), how0 }; sp.push(cur); }
        if (cur && !cur.closed) { cur.n++; cur.t1 = now; (S.lt ||= [0, 0])[cur.team]++; const ux = m.ball.x * (m.half === 1 ? 1 : -1) * (cur.team ? -1 : 1); cur.deep = Math.max(cur.deep ?? -99, ux); for (const e of curr.events) if (e.type === 'shot' && (e.player < 11 ? 0 : 1) === cur.team) cur.shot = (cur.shot || 0) + 1; }
      } else { const sp = S.spells, cur = sp && sp[sp.length - 1]; if (cur && !cur.closed) { cur.closed = m.phase; } }
      { const c = m.controlled[0], b2 = m.ball; if (S.ctl != null && c !== S.ctl && b2.owner !== c && !(b2.pass && b2.pass.to === c) && m.phase === 'play') S.sw = (S.sw || 0) + 1; S.ctl = c; }
      if (process.env.COVER && m.phase === 'play') { // unopposed carries: metres a CPU carrier gains toward the user's goal with no user-side outfielder within 4.5 m of him
        const o = m.ball.owner != null ? m.players[m.ball.owner] : null, C = (S.cov ||= { id: null, gain: 0, list: [] });
        if (!o || o.team !== 1 || o.id !== C.id) { if (C.gain > 18) { C.list.push(Math.round(C.gain)); if (process.env.COVER === '2') console.log(`   carry ${Math.round(C.gain)} m ending ${now.toFixed(1)}`); } C.id = o && o.team === 1 ? o.id : null; C.gain = 0; C.x = o ? o.x : 0; }
        else { let nd7 = 99; for (const q of m.players) if (q.team === 0 && q.role !== 'GK') nd7 = Math.min(nd7, Math.hypot(q.x - o.x, q.z - o.z)); const adv = -(m.half === 1 ? 1 : -1) * (o.x - C.x); C.x = o.x; if (nd7 > 4.5 && (m.half === 1 ? 1 : -1) * o.x < 10) C.gain += Math.max(0, adv); else { if (C.gain > 18) { C.list.push(Math.round(C.gain)); if (process.env.COVER === '2') console.log(`   carry ${Math.round(C.gain)} m ending ${now.toFixed(1)}`); } C.gain = 0; } } }
      if (process.env.FRAMES) { const [f0, f1, fs] = process.env.FRAMES.split(',').map(Number); if (now >= f0 && now <= f1 && Math.round(now * 60) % Math.round((fs || 0.5) * 60) === 0) { // ASCII pitch: digits = user side (shirt-1, 0 = GK), letters = CPU (a = GK), * = ball; CPU attacks to the left in half 1
        const W = 70, H = 23, g = Array.from({ length: H }, () => Array(W).fill('.')); const put = (x, z, c) => { const i = Math.round((z + 34) / 68 * (H - 1)), j = Math.round((x + 52.5) / 105 * (W - 1)); if (i >= 0 && i < H && j >= 0 && j < W) g[i][j] = c; };
        for (let i = 0; i < H; i++) { g[i][0] = g[i][W - 1] = '|'; g[i][(W - 1) / 2 | 0] = ':'; }
        for (const q of m.players) if (!q.off) put(q.x, q.z, q.team === 0 ? String(q.num - 1) : 'abcdefghijk'[q.num - 1]);
        put(m.ball.x, m.ball.z, '*'); const o = m.ball.owner != null ? m.players[m.ball.owner] : null;
        console.log(`t=${now.toFixed(1)} owner ${o ? (o.team ? 'CPU ' + 'abcdefghijk'[o.num - 1] : 'user ' + (o.num - 1)) + ' ' + o.state : 'none'} ${m.ball.pass && !m.ball.pass.resolved ? 'pass ' + m.ball.pass.kind + ' to ' + (m.ball.pass.to != null ? (m.players[m.ball.pass.to].team ? 'abcdefghijk'[m.players[m.ball.pass.to].num - 1] : m.players[m.ball.pass.to].num - 1) : '-') : ''} line(CPU attacking) ${m.tc[1].line?.toFixed(0)} runner ${m.tc[1].runner != null ? 'abcdefghijk'[m.players[m.tc[1].runner].num - 1] : '-'} deep ${m.tc[1].deep ? 'abcdefghijk'[m.players[m.tc[1].deep.id].num - 1] : '-'}`);
        console.log(g.map((r) => r.join('')).join('\n')); } }
      if (process.env.CPASS) { // every CPU pass: kind, length, metres gained, zone it was played from, fate
        const ps = m.ball.pass; if (ps && !ps._cp && ps.team === 1) { ps._cp = { t: now, f: m.players[ps.from], x0: m.players[ps.from].x, z0: m.players[ps.from].z, kind: ps.kind + (ps.cross ? '-cross' : '') + (m.time - (m.players[ps.from].thirdT ?? -9) < 0.6 ? '-THIRD' : '') }; (S.cpl ||= []).push(ps); }
        for (const ps of S.cpl || []) if (!ps._cpEnd && (ps.resolved || m.phase !== 'play' || (m.ball.pass !== ps && m.ball.owner != null))) { const sgn = m.half === 1 ? -1 : 1, by = ps.by != null ? m.players[ps.by] : m.ball.owner != null ? m.players[m.ball.owner] : null; ps._cpEnd = { ok: !!ps.ok || (by && by.team === 1 && by.id !== ps.from), ux: sgn * ps._cp.x0 + 52.5, gain: by ? sgn * (by.x - ps._cp.x0) : 0, out: m.phase !== 'play' ? m.phase : '' }; } }
      if (process.env.ATK && m.phase === 'play') { // CPU attacking shape v the user (pass 17): box entries, wide carries in the final third, crosses and their fate, header shots
        const A = (S.atk ||= { box: 0, wide: 0, cross: 0, crossCpu: 0, crossHdrShot: 0, crossUser: 0, cut: 0, shotIn: 0, shotOut: 0, hdr: 0, inBox: false, wideId: -1, cx: null }); const o = m.ball.owner != null ? m.players[m.ball.owner] : null, sgn = m.half === 1 ? -1 : 1;
        const uxOf = (x) => sgn * x + 52.5; // metres from the CPU's own goal line (105 = the user's goal line)
        const inB = !!o && o.team === 1 && uxOf(o.x) > 105 - 16.5 && Math.abs(o.z) < 20.15; if (inB && !A.inBox) A.box++; A.inBox = inB || (!!o && o.team === 1 && A.inBox && false);
        if (o && o.team === 1 && uxOf(o.x) > 73 && Math.abs(o.z) > 17 && A.wideId !== o.id) { A.wide++; A.wideId = o.id; } if (!o || o.team !== 1) A.wideId = -1;
        const ps = m.ball.pass; if (ps && ps.team === 1 && !ps._atk) { ps._atk = 1; if (ps.cross) { A.cross++; A.cx = { ps, t: now }; } const f = m.players[ps.from], q = ps.to != null ? m.players[ps.to] : null; if (q && uxOf(f.x) > 89 && Math.abs(f.z) > 6 && uxOf(q.x) < uxOf(f.x) - 2 && !ps.cross) A.cut++; }
        if (A.cx) { if (o) { if (o.team === 1) A.crossCpu++; else A.crossUser++; A.cx = null; } else if (m.ball.kickKind === 'header' && m.ball.lastTouchTeam === 1) { if (m.ball.shot) A.crossHdrShot++; else A.crossCpu++; A.cx = null; } else if (m.ball.lastTouchTeam === 0 && m.ball.kickKind !== 'lob') { A.crossUser++; A.cx = null; } else if (now - A.cx.t > 4) A.cx = null; }
        for (const e of curr.events) if (e.type === 'shot' && e.team === 1) { const sh = m.ball.shot; if (sh && sh.dist < 16.5) A.shotIn++; else A.shotOut++; }
        for (const e of curr.events) if (e.type === 'kick' && e.kind === 'header' && e.team === 1 && m.ball.shot) A.hdr++;
        if (o && o.team === 1) { const u9 = uxOf(o.x); A[u9 < 35 ? 'tOwn' : u9 < 55 ? 'tMid1' : u9 < 73 ? 'tMid2' : u9 < 88.5 ? 'tFin' : 'tBox'] = (A[u9 < 35 ? 'tOwn' : u9 < 55 ? 'tMid1' : u9 < 73 ? 'tMid2' : u9 < 88.5 ? 'tFin' : 'tBox'] || 0) + STEP; }
      }
      if (process.env.PRESS) { // pass 18: each CPU carrier's touch while the user's controlled player is on him (min distance < 4 m) and what came of it
        const P = (S.prs ||= { cur: null, pend: [], out: {} }), o = m.ball.owner != null ? m.players[m.ball.owner] : null, me = m.players[m.controlled[0]], sgn = m.half === 1 ? -1 : 1;
        const fin = (c, how) => { c.how = how; if (c.minD < 4) { const k = (process.env.PRESSZ ? (c.x0 + 52.5 < 35 ? 'Z1 ' : c.x0 + 52.5 < 70 ? 'Z2 ' : 'Z3 ') : '') + (c.tk ? how : (c.kicked ? c.kicked + ' ' : 'held ') + how); P.out[k] = (P.out[k] || 0) + 1; P.n = (P.n || 0) + 1; P.hold = (P.hold || 0) + c.hold; } };
        if (P.cur && (!o || o.id !== P.cur.id || m.phase !== 'play')) { P.cur.endT = now; P.pend.push(P.cur); P.cur = null; }
        if (o && o.team === 1 && m.phase === 'play' && o.role !== 'GK') { if (!P.cur) P.cur = { id: o.id, t0: now, minD: 99, kicked: false, x0: sgn * o.x, hold: 0 }; const dd = Math.hypot(me.x - o.x, me.z - o.z); P.cur.minD = Math.min(P.cur.minD, dd); if (o.state === 'kick' && !P.cur.kicked) P.cur.ks = `kick ${o.kick?.kind} pow=${(o.kick?.power ?? 0).toFixed(2)} delay=${(o.kick?.delay ?? 0).toFixed(2)} body=${(o.kick?.bodyAng ?? 0).toFixed(1)} userD=${dd.toFixed(1)} hold=${(now - P.cur.t0).toFixed(2)} q=${o.kick?.aim?.quick ? 1 : 0}`; if (o.state === 'kick') P.cur.kicked = (o.kick?.kind || 'pass') + (o.kick?.aim?.why ? '(' + o.kick.aim.why + ')' : o.kick?.aim?.cross ? '(cross)' : ''); P.cur.hold = now - P.cur.t0; }
        for (const e of curr.events) if (e.type === 'tackle' && e.success && P.pend.length && e.victim === P.pend[P.pend.length - 1].id && now - P.pend[P.pend.length - 1].endT < 0.05) { { const c9 = P.pend[P.pend.length - 1]; if (process.env.PRESS === '2') { const vv = m.players[c9.id], tu = m.players[e.player]; const rel = ((tu.x - vv.x) * Math.cos(vv.facing) + (tu.z - vv.z) * Math.sin(vv.facing)) / Math.max(0.1, Math.hypot(tu.x - vv.x, tu.z - vv.z)); console.log(`   TKW ${rel < -0.3 ? 'BEHIND' : rel > 0.3 ? 'FRONT' : 'SIDE'} spd=${Math.hypot(vv.vx, vv.vz).toFixed(1)} t=${now.toFixed(1)} ${c9.ks || 'no kick'} hold=${c9.hold.toFixed(2)} minD=${c9.minD.toFixed(1)} ux=${(c9.x0 + 52.5).toFixed(0)}`); } } P.pend[P.pend.length - 1].tk = (e.player === m.controlled[0] ? 'TACKLED by user' : 'TACKLED by mate') + (P.pend[P.pend.length - 1].kicked ? ' in wind-up' : ''); }
        for (let i = P.pend.length - 1; i >= 0; i--) { const c = P.pend[i]; let how = null;
          if (c.tk) how = c.tk; else if (m.phase !== 'play') how = 'stoppage'; else if (o && o.team === 1 && o.id !== c.id) how = 'kept' + (sgn * o.x - c.x0 > 5 ? '+fwd' : ''); else if (o && o.team === 0) how = o.id === m.controlled[0] ? 'lost to user' : 'lost to mate'; else if (o && o.id === c.id) how = 'kept'; else if (now - c.endT > 3) how = 'loose';
          if (how) { fin(c, how); P.pend.splice(i, 1); } } }
      if (process.env.DRIB && m.phase === 'play') { const o = m.ball.owner != null ? m.players[m.ball.owner] : null; if (o && o.role !== 'GK' && !m.ball.hold) { const sp = Math.hypot(o.vx, o.vz), k = (o.team ? 'cpu' : 'user') + (sp < 2 ? ' walk' : sp < 4.5 ? ' jog' : sp < 6.5 ? ' run' : ' sprint'); ((S.drib ||= {})[k] ||= []).push(Math.hypot(m.ball.x - o.x, m.ball.z - o.z)); } } // pass 19: carrier-ball separation
      if (process.env.POSS) possTick(m, (S.poss ||= { c: {}, len: {}, passes: [], bad0: m.dbg.bad || 0 }), curr.events);
      if (process.env.GKICK) gkickTick(m, S); // (pass 21) goal-kick encroachment
      if (process.env.OUTS) outTick(m, (S.outs ||= {}), curr.events); // (pass 22) out of play, throw-in takers, keeper distribution
      if (process.env.SAVES) saveTick(m, (S.saves ||= { c: {} }), curr.events); // (pass 23) save rate by band / placement, rebounds
      if (process.env.TRACE && Math.abs(m.time - (+process.env.TRACE - 1.2)) < 1.3 && m.tick % 3 === 0) { const b = m.ball, g = m.players[0], ow = b.owner != null ? m.players[b.owner] : null; console.log(`T ${m.time.toFixed(2)} ball ${b.x.toFixed(1)},${b.z.toFixed(1)} y${b.y.toFixed(2)} v${Math.hypot(b.vx, b.vz).toFixed(1)} own ${ow ? ow.id + '/' + ow.state : '-'} kk ${b.kickKind} pass ${b.pass ? b.pass.to + (b.pass.resolved ? 'R' : '') : '-'} | GK0 ${g.x.toFixed(1)},${g.z.toFixed(1)} v${Math.hypot(g.vx, g.vz).toFixed(1)} ${g.state}/${g.gkMode} chaser0 ${m.tc[0].chaser} ${(m.dbg.lastKick || '')}`); } // (pass 27) keeper trace
      if (m.phase === 'kickoff') { koT += STEP; S.koStuck = Math.max(S.koStuck, koT); } else koT = 0;
    }
    if (!stepped) carry = inp;
  }
  if (process.env.DEBUG) for (const r of S.pl || []) console.log(`${r.t.toFixed(1)} (${r.x.toFixed(0)},${r.z.toFixed(0)}) ${r.human ? 'HUMAN' : 'mate '} ${r.kind} D=${r.D.toFixed(0)} fwd=${r.fwd.toFixed(0)} targetFree=${r.near.toFixed(1)} passerPressure=${r.nf.toFixed(1)} power=${(r.pw ?? 0).toFixed(2)} -> ${r.ps.resolved ? (r.ps.ok ? (r.ps.by === r.ps.to ? 'OK' : 'ok(other mate)') : r.ps.by != null ? 'INTERCEPTED' : 'OUT/whistle') : 'unresolved'}${process.env.DEBUG === '2' ? ` | ux=${r.ux.toFixed(0)} v0=${r.v0.toFixed(0)} stickOff=${r.stickOff.toFixed(2)} ballOff=${r.ballOff.toFixed(2)} lane=${r.lane.toFixed(1)}@${r.laneAt.toFixed(2)} qSpd=${r.qSpd.toFixed(1)} ${r.qRole} fSpd=${r.fSpd.toFixed(1)} body=${r.bodyAng.toFixed(1)} | end ${r.end ? `dt=${r.end.dt.toFixed(2)} frac=${r.end.frac.toFixed(2)} by=${r.end.by} ${r.end.byWasAt ? `wasLane=${r.end.byWasAt.lane.toFixed(1)}@${r.end.byWasAt.al.toFixed(2)} d=${r.end.byWasAt.d.toFixed(1)} spd=${r.end.byWasAt.spd.toFixed(1)}` : ''} recvD=${r.end.recvD.toFixed(1)} ${r.end.ev} ${r.end.phase}` : 'run ended'}` : ''}`);
  if (process.env.CPASS) for (const ps of S.cpl || []) if (ps._cpEnd) console.log(`   cpass ${ps._cp.kind} from=${ps._cpEnd.ux.toFixed(0)} gain=${ps._cpEnd.gain.toFixed(0)} ${ps._cpEnd.ok ? 'OK' : 'LOST'} ${ps._cpEnd.out}`);
  if (process.env.COVER) console.log(`   unopposed CPU carries > 18 m (in the user's half or just outside): ${JSON.stringify(S.cov?.list || [])}`);
  if (process.env.SHOTS) for (const h of S.shotsL || []) console.log(`   shot ${h.team ? 'CPU ' : 'user'} t=${h.t.toFixed(1)} dist=${h.dist.toFixed(0)} z=${h.z.toFixed(0)} ${h.on ? 'on' : 'off'} nearestDef=${h.near.toFixed(1)} spellAge=${h.spell.toFixed(1)} ${h.goal ? 'GOAL' : ''}${h.saved ? 'SAVED' : ''}`);
  if (process.env.SPELLS) for (const c of S.spells || []) if (c.n > 60 * (+process.env.SPELLS || 1)) console.log(`   spell ${c.team ? 'CPU ' : 'user'} ${c.t0.toFixed(1)}-${c.t1.toFixed(1)} (${(c.n / 60).toFixed(1)} s) from x=${c.x0.toFixed(0)} ${c.how || ""} ${c.closed ? '-> ' + c.closed : ''}`);
  if (process.env.FUNNEL) { // what the CPU's possessions come to against the user (deep = furthest the ball got toward the user's goal line, 52.5 = on it)
    const cp = (S.spells || []).filter((c) => c.team === 1 && c.n > 45), band = (c) => (c.deep > 36 ? 'box' : c.deep > 17.5 ? 'final3rd' : c.deep > -17.5 ? 'middle' : 'own3rd');
    const F = {}; for (const c of cp) { const k = (process.env.FUNNELX ? 'from ' + (-c.x0 < -17.5 ? 'own3rd' : -c.x0 < 17.5 ? 'mid' : 'opp3rd') + ' to ' : '') + band(c) + (c.shot ? ' SHOT' : c.closed ? ' ' + c.closed : ' lost: ' + (c.how || 'end of run')); F[k] = (F[k] || 0) + 1; }
    const up = (S.spells || []).filter((c) => c.team === 0 && c.n > 45), F2 = {}; for (const c of up) { const k = band({ deep: c.deep }) + (c.shot ? ' SHOT' : c.closed ? ' ' + c.closed : ' lost: ' + (c.how || 'end of run')); F2[k] = (F2[k] || 0) + 1; }
    console.log(`   USER spells ${up.length}, mean ${(up.reduce((a, c) => a + c.n, 0) / 60 / Math.max(1, up.length)).toFixed(1)} s: ${Object.entries(F2).sort().map(([k, v]) => k + ' ' + v).join(', ')}`);
    console.log(`   CPU spells ${cp.length}, mean ${(cp.reduce((a, c) => a + c.n, 0) / 60 / Math.max(1, cp.length)).toFixed(1)} s: ${Object.entries(F).sort().map(([k, v]) => k + ' ' + v).join(', ')}`);
  }
  if (process.env.REGAIN) { // pass 19: CPU spells by how / where they began (zone in the CPU's attacking direction: own / mid / opp third) and how far
    // they got; and the CPU's counter-press - spells the CPU lost (not to a stoppage) by where the user's side won the ball, and how
    // many of those the CPU won back within 4 s
    const R9 = {}, inc = (k) => { R9[k] = (R9[k] || 0) + 1; }, sp = S.spells || [], zn = (u) => (u < -17.5 ? 'own' : u < 17.5 ? 'mid' : 'opp');
    for (let i = 0; i < sp.length; i++) { const c = sp[i]; if (c.team !== 1 || c.n < 20) continue; const k = c.how0 + ':' + zn(-c.x0); inc(k); inc('all:' + zn(-c.x0)); if (c.shot) { inc(k + ':shot'); inc('all:' + zn(-c.x0) + ':shot'); } if (c.deep > -17.5) inc('all:' + zn(-c.x0) + ':mid'); if (c.deep > 17.5) inc('all:' + zn(-c.x0) + ':fin');
      const u = sp[i + 1]; if (u && u.team === 0 && !c.closed && u.how0 !== 'restart') { const lz = 'lost:' + zn(-u.x0); inc(lz); const v = sp[i + 2]; if (v && v.team === 1 && !u.closed && v.t0 - u.t0 < 4) inc(lz + ':re4'); } }
    console.log('REGAIN ' + JSON.stringify(R9)); }
  if (process.env.ATK) { const A = S.atk || {}; console.log(`ATK box ${A.box || 0} wide ${A.wide || 0} cross ${A.cross || 0} crossCpu ${A.crossCpu || 0} crossHdrShot ${A.crossHdrShot || 0} crossUser ${A.crossUser || 0} cut ${A.cut || 0} shotIn ${A.shotIn || 0} shotOut ${A.shotOut || 0} hdrShot ${A.hdr || 0} tOwn ${(A.tOwn || 0).toFixed(1)} tMid1 ${(A.tMid1 || 0).toFixed(1)} tMid2 ${(A.tMid2 || 0).toFixed(1)} tFin ${(A.tFin || 0).toFixed(1)} tBox ${(A.tBox || 0).toFixed(1)} goalsAg ${m.score[1]}`); }
  if (process.env.PRESS) { const P = S.prs || { out: {} }; console.log(`PRESS n ${P.n || 0} hold ${((P.hold || 0) / Math.max(1, P.n || 0)).toFixed(2)} ${Object.entries(P.out).map(([k, v]) => k.replace(/ /g, '_') + ' ' + v).join(' ')}`); }
  if (process.env.DRIB) for (const [k, a] of Object.entries(S.drib || {})) { const b = [...a].sort((x, y) => x - y); console.log(`DRIB ${k}: n ${a.length} median ${b[b.length >> 1].toFixed(2)} p90 ${b[Math.floor(b.length * 0.9)].toFixed(2)} >1.5 m ${(100 * a.filter((x) => x > 1.5).length / a.length).toFixed(1)}%`); }
  if (process.env.POSS) console.log('POSS ' + JSON.stringify(possReport(S.poss || { c: {}, len: {} })));
  if (process.env.OUTS) { const O = { ...(S.outs || {}) }; for (const k of ['prev', 'ti', 'gdl', 'gkR', 'lastTk', 'lastDf', 'gks0', 'gks1', 'gkp0', 'gkp1', 'lpS', 'ho', 'po']) delete O[k]; for (const [k, v] of Object.entries(m.dbg)) if (k.startsWith('bg:') || k.startsWith('sh:')) O[k] = v; console.log('OUTS ' + JSON.stringify(O)); }
  if (process.env.SAVES) console.log('SAVES ' + JSON.stringify((S.saves || { c: {} }).c));
  if (process.env.TKGEO) { // (pass 28) standing challenges on a carrier: team | where the tackler was (behind: >0.2 m back and < 0.45 m to his side; side: beside, 0.95 m back to 0.6 m ahead; front) | tackler pace band | carrier pace band | outcome
    const C = {}; const band = (v, a, b2) => (v < a ? 'lo' : v < b2 ? 'mid' : 'hi');
    for (const g of m.bargeLog || []) { if (g.shoulder) { const k = `${g.team}|shoulder|${g.shoulder}`; C[k] = (C[k] || 0) + 1; continue; }
      const geo = g.offA < -0.2 && g.offL < 0.45 ? 'behind' : g.offL >= 0.45 && g.offA >= -0.95 && g.offA <= 0.6 ? 'side' : g.offA < -0.95 ? 'back' : 'front';
      const k = `${g.team}|${geo}|p${band(g.ps0, 2, 4.5)}|o${band(g.oRun, 1.5, 3.5)}|${g.outcome}`; C[k] = (C[k] || 0) + 1; }
    C['F|0'] = m.stats[0].fouls; C['F|1'] = m.stats[1].fouls; console.log('TKGEO ' + JSON.stringify(C)); }
  if (process.env.DBGOUT) console.log('DBG ' + JSON.stringify(m.dbg, (k, v) => (Array.isArray(v) || (v && typeof v === 'object' && k)) ? undefined : v));
  const st = m.stats;
  { // pass 21: shots on target = saves by the other keeper + goals that are not own goals + shots stopped on the line (both sides)
    const og = [0, 0]; for (const g of S.goals || []) if (g.own) og[g.team]++;
    for (const t of [0, 1]) assert.equal(st[t].shotsOn, st[1 - t].saves + m.score[t] - og[t] + st[1 - t].lineClears, `seed ${seed} ${fps} fps team ${t}: on target ${st[t].shotsOn}, saves ${st[1 - t].saves}, goals ${m.score[t]} (own ${og[t]}), line clears ${st[1 - t].lineClears}`); }
  return { possLT: S.lt ? 100 * S.lt[0] / Math.max(1, S.lt[0] + S.lt[1]) : 50, maxCpuSpell: Math.max(0, ...(S.spells || []).filter((c) => c.team === 1).map((c) => c.n / 60)), poss: 100 * S.own[0] / Math.max(1, S.own[0] + S.own[1]), passes: st[0].passes, passOk: st[0].passesOk, shots: st[0].shots, shotsAg: st[1].shots, gf: m.score[0], ga: m.score[1], presses: S.presses, edges: S.edgesSent, ko: S.koStuck, sw: S.sw || 0, tkW: S.tkW, tk: S.tk, utk: S.utk, utkW: S.utkW, pp: S.pp, fouls: S.fouls, playSec: S.play / 60 };
}

const SEEDS = +(process.env.SEEDS || 4), SECS = +(process.env.SECS || 150), DIFF = process.env.DIFF || 'normal';
const out = {};
const RATES = process.env.FPS ? [+process.env.FPS] : process.env.DEBUG ? [60] : [30, 60, 197];
for (const fps of RATES) {
  const R = []; for (let s = +(process.env.ONLY || process.env.FROM || 1); s <= (+process.env.ONLY || SEEDS); s++) { const r = run(s * 7907, fps, SECS, DIFF); R.push(r); if (process.env.VERBOSE) console.log(`  seed ${s}: poss ${r.poss.toFixed(0)}% comp ${(100 * r.passOk / Math.max(1, r.passes)).toFixed(0)}% shots ${r.shots} v ${r.shotsAg} score ${r.gf}-${r.ga} switches ${r.sw} | tackles won us ${r.tkW[0]}/${r.tk[0]} (user ${r.utkW}/${r.utk}) cpu ${r.tkW[1]}/${r.tk[1]} pingpong ${r.pp} fouls ${r.fouls} play ${r.playSec.toFixed(0)}s | last-touch poss ${r.possLT.toFixed(0)}% longest CPU spell ${r.maxCpuSpell.toFixed(0)}s`); }
  let medPoss = 0;
  { const med = (a) => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
    medPoss = med(R.map((r) => r.poss));
    console.log(`  median possession ${med(R.map((r) => r.poss)).toFixed(0)}% | median completion ${med(R.map((r) => 100 * r.passOk / Math.max(1, r.passes))).toFixed(0)}% | shots for >= against in ${R.filter((r) => r.shots >= r.shotsAg).length}/${R.length} | W-D-L ${R.filter((r) => r.gf > r.ga).length}-${R.filter((r) => r.gf === r.ga).length}-${R.filter((r) => r.gf < r.ga).length} | auto-switches/150 s ${(R.reduce((a, r) => a + r.sw, 0) / R.length * 150 / SECS).toFixed(0)}`); }
  const sum = (f) => R.reduce((a, r) => a + f(r), 0), n = R.length;
  { const srt = (f) => R.map(f).sort((x, y) => x - y).join(' '); console.log(`  dist: poss [${srt((r) => Math.round(r.poss))}] | shots for [${srt((r) => r.shots)}] against [${srt((r) => r.shotsAg)}] | tackles won us [${srt((r) => r.tkW[0])}] user [${srt((r) => r.utkW)}] cpu [${srt((r) => r.tkW[1])}] | pingpong [${srt((r) => r.pp)}] | score [${R.map((r) => r.gf + '-' + r.ga).join(' ')}]`); }
  out[fps] = { medPoss, poss: sum((r) => r.poss) / n, comp: 100 * sum((r) => r.passOk) / Math.max(1, sum((r) => r.passes)), shots: sum((r) => r.shots) / n, shotsAg: sum((r) => r.shotsAg) / n, gf: sum((r) => r.gf) / n, ga: sum((r) => r.ga) / n, lost: sum((r) => r.presses - r.edges), presses: sum((r) => r.presses), ko: Math.max(...R.map((r) => r.ko)) };
  const o = out[fps];
  console.log(`${String(fps).padStart(3)} fps, ${n} x ${SECS} s on ${DIFF}: possession ${o.poss.toFixed(0)}% | team pass completion ${o.comp.toFixed(0)}% | shots ${o.shots.toFixed(1)} v ${o.shotsAg.toFixed(1)} | goals ${o.gf.toFixed(2)} v ${o.ga.toFixed(2)} | pass/shot key taps ${o.presses}, release edges reaching the sim ${o.presses - o.lost} | longest kickoff wait ${o.ko.toFixed(1)} s`);
  assert(Math.abs(o.lost) <= n, `${o.lost} pass/shot releases were lost or duplicated at ${fps} fps`); // a tap still held when the run ends is not a loss
  assert(o.ko < 4, `kickoff stalled ${o.ko.toFixed(1)} s at ${fps} fps`);
}
if (out[30] && out[197]) assert(Math.abs(out[30].poss - out[197].poss) < 15, 'possession should not depend on the render rate');
if (DIFF === 'normal') for (const fps of RATES) { assert(out[fps].poss >= 45, `keyboard beginner mean possession too low at ${fps} fps: ${out[fps].poss.toFixed(0)}%`); assert(out[fps].medPoss >= 45, `keyboard beginner median possession too low at ${fps} fps: ${out[fps].medPoss.toFixed(0)}%`); assert(out[fps].comp >= 70, `pass completion too low at ${fps} fps: ${out[fps].comp.toFixed(0)}%`); }
console.log('client path OK');
