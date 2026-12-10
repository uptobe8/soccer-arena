import { createMatch, stepMatch, getSnapshot, PITCH, KICK_CONTACT_DELAY } from './index.js';
import assert from 'node:assert';

function run(seed, humanTeams = [], verbose = false) {
  const m = createMatch({ seed, humanTeams, halfLengthSec: 180 });
  const phases = new Set(); let maxSnap = 0; let evCount = {};
  const t0 = Date.now(); let ticks = 0; const shotOut = []; const lt = { play: 0, unowned: 0, flight: 0 }; const realGoals = [0, 0], saveEv = [0, 0];
  while (m.phase !== 'fulltime' && ticks < 60 * 60 * 20) {
    stepMatch(m, {}, 1 / 60); ticks++;
    phases.add(m.phase);
    if (m.phase === 'kickoff' && m.phaseT < 0.02 && m.restart && !m.restart.checked) {
      m.restart.checked = true; kickoffs++;
      const act = m.players.filter((p) => !p.off);
      for (let a = 0; a < act.length; a++) for (let c = a + 1; c < act.length; c++) { const d = Math.hypot(act[a].x - act[c].x, act[a].z - act[c].z); koMin = Math.min(koMin, d); }
      for (const p of act) if (p.team !== m.restart.team) koCircle = Math.min(koCircle, Math.hypot(p.x, p.z));
    }
    if (m.phase === 'play') { lt.play++; if (m.ball.owner == null) { lt.unowned++; if (m.ball.shot || (m.ball.pass && !m.ball.pass.resolved)) lt.flight++; } }
    const b = m.ball;
    assert(Number.isFinite(b.x + b.y + b.z + b.vx + b.vy + b.vz), 'ball NaN');
    assert(Math.abs(b.x) < 60 && Math.abs(b.z) < 45 && b.y < 60 && b.y >= 0, `ball out of bounds ${b.x} ${b.y} ${b.z} ${m.phase}`);
    for (const p of m.players) assert(Number.isFinite(p.x + p.z + p.vx + p.vz + p.facing), 'player NaN');
    if (ticks % 2 === 0) {
      const s = getSnapshot(m); const j = JSON.stringify(s); maxSnap = Math.max(maxSnap, j.length);
      for (const e of s.events) { evCount[e.type] = (evCount[e.type] || 0) + 1; if ((e.type === 'goal' || e.type === 'save') && e.dist != null && !e.ownGoal) shotOut.push({ d: e.dist, goal: e.type === 'goal' }); if (e.type === 'goal' && !e.ownGoal) realGoals[e.team]++; if (e.type === 'save' && e.onTarget) saveEv[e.team]++; }
    }
  }
  // pass 21: the counters agree - on target = saves by the other keeper + goals that are not own goals + shots stopped on the line,
  // and the save events flagged onTarget are the saves (a match showed CPU 3 on target with 3 saves by the user's keeper and a CPU goal)
  const st = m.stats;
  for (const t of [0, 1]) {
    assert.equal(st[t].shotsOn, st[1 - t].saves + realGoals[t] + st[1 - t].lineClears, `seed ${seed} team ${t}: on target ${st[t].shotsOn} != saves ${st[1 - t].saves} + goals ${realGoals[t]} + line clears ${st[1 - t].lineClears}`);
    assert(st[t].shots >= st[t].shotsOn, 'more shots on target than shots');
    assert.equal(saveEv[t], st[t].saves, `seed ${seed} team ${t}: save events flagged onTarget ${saveEv[t]} != saves ${st[t].saves}`);
  }
  return { m, phases, maxSnap, evCount, ms: Date.now() - t0, ticks, shotOut, lt };
}
let kickoffs = 0, koMin = 99, koCircle = 99;
const results = []; const agg = []; const allOut = []; const allLt = { play: 0, unowned: 0, flight: 0 };
for (let seed = 1; seed <= (+process.env.N || 6); seed++) {
  const r = run(seed * 7919);
  const s = r.m.stats;
  results.push(r);
  const pc = (t) => (s[t].passes ? (100 * s[t].passesOk / s[t].passes).toFixed(0) : '-');
  const sv = (t) => s[t].saves + s[1 - t].goals ? (100 * s[t].saves / (s[t].saves + s[1 - t].goals)).toFixed(0) : '-';
  console.log(`seed ${seed}: ${r.m.score.join('-')} | pass% ${pc(0)}/${pc(1)} (long ${s[0].longOk}/${s[0].longPasses},${s[1].longOk}/${s[1].longPasses}) shots ${s[0].shots}(${s[0].shotsOn} on),${s[1].shots}(${s[1].shotsOn} on) sv% ${sv(0)}/${sv(1)} crosses ${s[0].crosses + s[1].crosses} tackles ${s[0].tackles + s[1].tackles} fouls ${s[0].fouls + s[1].fouls} offs ${s[0].offsides + s[1].offsides} cards Y${s[0].yellows + s[1].yellows} R${s[0].reds + s[1].reds} ${(r.ms / 1000).toFixed(1)}s snap<=${r.maxSnap}B`);
  agg.push(s); allOut.push(...r.shotOut); allLt.play += r.lt.play; allLt.unowned += r.lt.unowned; allLt.flight += r.lt.flight;
  for (const ph of ['kickoff', 'play', 'goal', 'halftime', 'fulltime']) assert(r.phases.has(ph) || ph === 'goal', 'missing phase ' + ph);
  assert(r.maxSnap < 6000, 'snapshot too big ' + r.maxSnap);
}
// fuzz: two humans with random inputs
{
  const m = createMatch({ seed: 99, humanTeams: [0, 1], halfLengthSec: 40 });
  let seed = 1; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const mk = () => ({ seq: 0, moveX: rnd() * 2 - 1, moveZ: rnd() * 2 - 1, sprint: rnd() < 0.5, pass: rnd() < 0.03 ? rnd() : 0, through: rnd() < 0.01 ? rnd() : 0, lob: rnd() < 0.01 ? rnd() : 0, shoot: rnd() < 0.02 ? rnd() : 0, tackle: rnd() < 0.03, slide: rnd() < 0.01, switchPlayer: rnd() < 0.03, skill: rnd() < 0.02 });
  const seen = new Set();
  for (let i = 0; i < 60 * 120 && m.phase !== 'fulltime'; i++) {
    stepMatch(m, { 0: mk(), 1: mk() }, 1 / 60); seen.add(m.phase);
    const b = m.ball; assert(Number.isFinite(b.x + b.y + b.z) && Math.abs(b.x) < 60 && Math.abs(b.z) < 45, 'fuzz ball');
    for (const p of m.players) assert(Number.isFinite(p.x + p.z + p.facing), 'fuzz player');
    if (i % 2 === 0) JSON.stringify(getSnapshot(m));
  }
  assert(m.phase === 'fulltime', 'fuzz reached fulltime: ' + m.phase);
  console.log('fuzz OK phases', [...seen].join(','), 'score', m.score, 'ctrl', m.controlled);
}
const totalGoals = results.reduce((a, r) => a + r.m.score[0] + r.m.score[1], 0);
assert(totalGoals > 0, 'no goals ever');
assert(PITCH.length === 105 && KICK_CONTACT_DELAY > 0);
{
  const sum = (f) => agg.reduce((a, s) => a + f(s[0]) + f(s[1]), 0);
  const n = agg.length;
  console.log(`AVG per match: goals ${(sum((x) => x.goals) / n).toFixed(2)} shots/team ${(sum((x) => x.shots) / n / 2).toFixed(1)} on-target% ${(100 * sum((x) => x.shotsOn) / Math.max(1, sum((x) => x.shots))).toFixed(0)} save% ${(100 * sum((x) => x.saves) / Math.max(1, sum((x) => x.saves) + sum((x) => x.goals))).toFixed(0)} pass% ${(100 * sum((x) => x.passesOk) / sum((x) => x.passes)).toFixed(0)} long% ${(100 * sum((x) => x.longOk) / Math.max(1, sum((x) => x.longPasses))).toFixed(0)} passes/team ${(sum((x) => x.passes) / n / 2).toFixed(0)} crosses ${(sum((x) => x.crosses) / n).toFixed(1)} fouls ${(sum((x) => x.fouls) / n).toFixed(1)} offsides ${(sum((x) => x.offsides) / n).toFixed(1)} yellows ${(sum((x) => x.yellows) / n).toFixed(1)} reds ${(sum((x) => x.reds) / n).toFixed(2)} tackles ${(sum((x) => x.tackles) / n).toFixed(1)}`);
}
{
  const bk = [['<8m', 0, 8], ['8-16m', 8, 16], ['16-24m', 16, 24], ['>24m', 24, 99]];
  console.log('keeper save% by shot distance (saves/(saves+goals)): ' + bk.map(([n, a, b]) => { const x = allOut.filter((o) => o.d >= a && o.d < b); const sv = x.filter((o) => !o.goal).length; return `${n} ${x.length ? (100 * sv / x.length).toFixed(0) : '-'}% (n=${x.length})`; }).join(', '));
}
console.log(`ball without an owner: ${(100 * allLt.unowned / allLt.play).toFixed(1)}% of play time = ${(100 * allLt.flight / allLt.play).toFixed(1)}% passes/shots in flight + ${(100 * (allLt.unowned - allLt.flight) / allLt.play).toFixed(1)}% genuinely loose`);
assert(koMin >= 1.4, `kickoff players too close: ${koMin}`); assert(koCircle >= 9.15, `opponent inside centre circle at kickoff: ${koCircle}`);
console.log(`kickoff setups checked: ${kickoffs}, min distance between any two players ${koMin.toFixed(2)} m, closest opponent to the centre ${koCircle.toFixed(2)} m`);
console.log('avg goals/match', (totalGoals / results.length).toFixed(2));
console.log('OK');
