// Baseline flow statistics. Usage: MODE=ai|simple|naive|better DIFF=normal SEEDS=24 node shared/stats_flow.js
import { runMatch } from './flowlib.js';

const E = process.env, SEEDS = +(E.SEEDS || 12), MODE = E.MODE || 'ai', DIFF = E.DIFF || 'normal';
const A = { goals: [0, 0], shots: [0, 0], on: [0, 0], saves: [0, 0], passes: [0, 0], passOk: [0, 0], tackles: 0, fouls: 0, offs: 0, y: 0, r: 0, play: 0, loose: 0, own: [0, 0], restarts: {}, rdur: {}, viol: {}, turn: {}, hp: 0, hpOk: 0, ht: 0, htW: 0, loss: {}, lossZone: [0, 0, 0], tkTry: 0, spells: [], seq: [], crosses: 0, longP: 0, w: [0, 0, 0], shotD: [0, 0, 0, 0], goalD: [0, 0, 0, 0], sv: [0, 0, 0, 0], onD: [0, 0, 0, 0] };
const bucket = (d) => (d < 8 ? 0 : d < 16 ? 1 : d < 24 ? 2 : 3);
for (let s = 1; s <= SEEDS; s++) {
  let shotsLive = new Map();
  const T = runMatch({ seed: s * 7907, mode: MODE, difficulty: DIFF });
  const m = T.m, st = m.stats;
  for (let t = 0; t < 2; t++) { A.goals[t] += st[t].goals; A.shots[t] += st[t].shots; A.on[t] += st[t].shotsOn; A.saves[t] += st[t].saves; A.passes[t] += st[t].passes; A.passOk[t] += st[t].passesOk; A.own[t] += T.own[t]; A.crosses += st[t].crosses; A.longP += st[t].longPasses; }
  A.tackles += st[0].tackles + st[1].tackles; A.fouls += st[0].fouls + st[1].fouls; A.offs += st[0].offsides + st[1].offsides; A.y += st[0].yellows + st[1].yellows; A.r += st[0].reds + st[1].reds;
  A.play += T.play; A.loose += T.loose; A.tkTry += m.dbg.tkTry || 0;
  for (const k in T.restarts) A.restarts[k] = (A.restarts[k] || 0) + T.restarts[k];
  for (const k in T.restartDur) (A.rdur[k] ||= []).push(...T.restartDur[k]);
  for (const v of T.violations) { A.viol[v.kind] = (A.viol[v.kind] || 0) + 1; if (E.VERBOSE) console.log(`seed ${s} t=${v.t.toFixed(1)} ${v.kind}: ${v.msg}`); }
  for (const k in T.turnovers) A.turn[k] = (A.turn[k] || 0) + T.turnovers[k];
  A.hp += T.human.passes; A.hpOk += T.human.passOk; A.ht += T.human.tackles; A.htW += T.human.tacklesWon;
  for (const k in T.human.loss) A.loss[k] = (A.loss[k] || 0) + T.human.loss[k];
  T.human.lossZone.forEach((v, i) => (A.lossZone[i] += v));
  A.spells.push(...T.possSpells); A.seq.push(...T.passSeq);
  A.w[m.score[0] > m.score[1] ? 0 : m.score[0] === m.score[1] ? 1 : 2]++;
  for (const sh of T.shots) { if (sh.dist == null) continue; const k = bucket(sh.dist); A.shotD[k]++; if (sh.on) A.onD[k]++; }
  for (const l of T.log) { const g = l.match(/GOAL team\d scorer \S+ dist ([\d.]+)/); if (g) A.goalD[bucket(+g[1])]++; const v = l.match(/SAVE \S+ \S+.* dist ([\d.]+)/); if (v) A.sv[bucket(+v[1])]++; }
  if (E.VERBOSE) console.log(`seed ${s}: ${m.score.join('-')} shots ${st[0].shots}/${st[1].shots} fouls ${st[0].fouls + st[1].fouls}`);
}
const n = SEEDS, f = (v, d = 1) => (v / n).toFixed(d), pc = (a, b) => (b ? (100 * a / b).toFixed(0) + '%' : '-'), mean = (a) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : '-'), mx = (a) => (a.length ? Math.max(...a).toFixed(1) : '-');
console.log(`== mode=${MODE} diff=${DIFF} seeds=${n} (team0 ${MODE === 'ai' ? 'AI' : 'human bot'} / team1 CPU)`);
console.log(`goals ${f(A.goals[0], 2)} / ${f(A.goals[1], 2)} (total ${f(A.goals[0] + A.goals[1], 2)}) | W-D-L ${A.w.join('-')} | shots ${f(A.shots[0])} / ${f(A.shots[1])} | on target ${pc(A.on[0], A.shots[0])} / ${pc(A.on[1], A.shots[1])} | save% (of on target) by keeper1 ${pc(A.saves[1], A.on[0])} keeper0 ${pc(A.saves[0], A.on[1])}`);
console.log(`possession ${pc(A.own[0], A.own[0] + A.own[1])} | pass ${f(A.passes[0])} / ${f(A.passes[1])} per match, completion ${pc(A.passOk[0], A.passes[0])} / ${pc(A.passOk[1], A.passes[1])} | crosses ${f(A.crosses)} long ${f(A.longP)}`);
console.log(`tackles won ${f(A.tackles)} (attempts ${f(A.tkTry)}) | fouls ${f(A.fouls)} | offsides ${f(A.offs)} | cards Y ${f(A.y, 2)} R ${f(A.r, 2)} | loose-ball ${pc(A.loose, A.play)} of play`);
console.log(`restarts/match: ${Object.entries(A.restarts).map(([k, v]) => `${k} ${f(v)}`).join(', ')}`);
console.log(`restart duration mean/max s: ${Object.entries(A.rdur).map(([k, v]) => `${k} ${mean(v)}/${mx(v)}`).join(', ')}`);
console.log(`possession spells: mean ${mean(A.spells)} s, mean passes per spell ${mean(A.seq)} | turnovers/match by cause: ${Object.entries(A.turn).map(([k, v]) => `${k} ${f(v)}`).join(', ')}`);
console.log(`shots by distance <8/8-16/16-24/>24 m: ${A.shotD.map((v) => f(v)).join(' / ')} | goals ${A.goalD.map((v) => f(v, 2)).join(' / ')} | saves ${A.sv.map((v) => f(v, 2)).join(' / ')} | save% of saves+goals ${A.sv.map((v, i) => pc(v, v + A.goalD[i])).join(' / ')}`);
if (MODE !== 'ai') console.log(`human: passes ${f(A.hp)} to intended target ${pc(A.hpOk, A.hp)} | tackles ${f(A.ht)} won ${pc(A.htW, A.ht)} | controlled-player ball losses/match ${Object.entries(A.loss).map(([k, v]) => `${k} ${f(v)}`).join(', ')} | dispossessed by third own/mid/att ${A.lossZone.map((v) => f(v)).join('/')}`);
console.log(`violations (total over ${n} matches): ${JSON.stringify(A.viol)}`);
