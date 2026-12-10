// Where possessions get to and how they end. Usage: MODE=naive|simple|mid|ai DIFF=normal TEAM=1 SEEDS=10 SECS=360 node shared/funnel.js
// z: furthest point of each possession (own half / to 70 m / to 88 m / beyond, metres from own goal); end: how it ended;
// endHi: the same for possessions that reached the final third; tackledBy: role of the man tackled x zone he was in.
import { runMatch } from './flowlib.js';
const mode = process.env.MODE || 'naive', diff = process.env.DIFF || 'normal', team = +(process.env.TEAM ?? 1);
const A = { spells: 0, z: [0, 0, 0, 0], end: {}, endHi: {}, tackled: {}, shots: 0, secHi: 0 };
const opp = team === 1 ? 'h' : 'A';
const reT = new RegExp(`TACKLE ${opp}.*WON|\\(tackle\\)`);
for (let s = 1; s <= +(process.env.SEEDS || 10); s++) {
  let cur = null;
  const close = (why) => { if (!cur) return; A.spells++; const k = cur.max < 52 ? 0 : cur.max < 70 ? 1 : cur.max < 88 ? 2 : 3; A.z[k]++; if (k >= 2) A.endHi[why] = (A.endHi[why] || 0) + 1; if (k === 0) { (A.endLo ||= {})[why] = (A.endLo[why] || 0) + 1; A.durLo = (A.durLo || 0) + cur.n / 60; } A.end[why] = (A.end[why] || 0) + 1;
    if (why === 'tackled') { const key = cur.role + (cur.u < 35 ? ' own third' : cur.u < 70 ? ' middle' : ' final third'); A.tackled[key] = (A.tackled[key] || 0) + 1; } cur = null; };
  const T = runMatch({ seed: s * 7907, mode, difficulty: diff, maxSec: +(process.env.SECS || 360) }, {
    onLog: (l) => { if (!cur) return; if (/SHOT/.test(l)) cur.why = 'shot'; else if (reT.test(l)) cur.why = 'tackled'; else if (/FAILED \(taken/.test(l)) cur.why = 'pass intercepted'; else if (/FAILED \(out/.test(l)) cur.why = 'pass out/offside'; else if (/poke/.test(l)) cur.why = 'poke'; },
    onTick: (m) => {
      const o = m.ball.owner != null ? m.players[m.ball.owner] : null;
      if (m.phase !== 'play') { close(cur?.why || 'stoppage'); return; }
      if (o && o.team === team) { cur ||= { max: 0, why: null, n: 0 }; cur.n++; cur.u = m.dir[team] * o.x + 52.5; cur.role = o.role; cur.max = Math.max(cur.max, cur.u); if (cur.u > 70) A.secHi += 1 / 60; if (cur.why !== 'shot') cur.why = null; }
      else if (o && o.team !== team) close(cur?.why || 'loose/other');
    },
  });
  A.shots += T.m.stats[team].shots;
}
console.log(mode, diff, 'team', team, JSON.stringify(A, null, 1).replace(/\n\s+/g, ' '));
