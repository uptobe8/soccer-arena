// Two scripted "coaches" steer one CPU side each through agent_api.js; the stats show the directives biting.
// Usage: SEEDS=6 node shared/demo_agents.js
import { createMatch, stepMatch, getSnapshot } from './index.js';
import { setDirectives, summarize, summaryText } from './agent_api.js';

// Coach A: front-foot football. Coach B: low block and patience; goes for it when behind late on.
const coachA = (view) => ({ press: 'high', line: 'high', tempo: 'fast', mentality: view.score.us > view.score.them && view.time.clock > 75 ? 'balanced' : 'attack', focus: view.ball.zone.endsWith('left') ? 'left' : view.ball.zone.endsWith('right') ? 'right' : 'centre' });
const coachB = (view) => (view.score.us < view.score.them && view.time.clock > 65
  ? { press: 'high', line: 'high', tempo: 'fast', mentality: 'attack' }
  : { press: 'low', line: 'deep', tempo: 'slow', mentality: 'defend', focus: 'centre' });

const SEEDS = +(process.env.SEEDS || 6);
const A = [0, 1].map(() => ({ goals: 0, shots: 0, passes: 0, tackles: 0, fouls: 0, own: 0, line: 0, lineN: 0, highWins: 0, w: 0 }));
let draws = 0, shown = false;
for (let s = 1; s <= SEEDS; s++) {
  const swap = s % 2 === 0; // alternate which team each coach has, to cancel squad differences
  const m = createMatch({ seed: s * 4409, humanTeams: [], difficulty: 'hard' });
  const coach = swap ? [coachB, coachA] : [coachA, coachB];
  let lastOwnerTeam = null;
  for (let tick = 0; m.phase !== 'fulltime' && tick < 60 * 900; tick++) {
    if (tick % 300 === 0) { // each coach looks at the game every 5 s
      const snap = getSnapshot(m);
      for (let t = 0; t < 2; t++) { const view = summarize(snap, t); setDirectives(m, t, coach[t](view)); if (!shown && tick === 1500 && t === 0) { console.log('--- what coach of team 0 sees at 25 s ---\n' + summaryText(view) + '\n'); shown = true; } }
    }
    stepMatch(m, {}, 1 / 60);
    if (m.phase === 'play') {
      const o = m.ball.owner != null ? m.players[m.ball.owner] : null;
      for (let t = 0; t < 2; t++) {
        const k = (coach[t] === coachA ? 0 : 1), d = m.dir[t];
        if (o && o.team === t) A[k].own++;
        if (o && o.team !== t && tick % 30 === 0) { const dfs = m.players.filter((p) => p.team === t && p.role === 'DF' && !p.off); A[k].line += dfs.reduce((a, p) => a + d * p.x + 52.5, 0) / dfs.length; A[k].lineN++; }
        if (o && o.team === t && lastOwnerTeam === 1 - t && d * o.x > 0) A[k].highWins++;
      }
      if (o) lastOwnerTeam = o.team;
    }
    m.events.length = 0;
  }
  for (let t = 0; t < 2; t++) { const k = coach[t] === coachA ? 0 : 1, st = m.stats[t]; A[k].goals += st.goals; A[k].shots += st.shots; A[k].passes += st.passes; A[k].tackles += st.tackles; A[k].fouls += st.fouls; if (m.score[t] > m.score[1 - t]) A[k].w++; }
  if (m.score[0] === m.score[1]) draws++;
}
const f = (v) => (v / SEEDS).toFixed(1), tot = A[0].own + A[1].own;
console.log(`${SEEDS} matches, coach A (high press, high line, fast, attack) v coach B (low block, deep, slow, defend; chases the game late)`);
console.log('              coach A   coach B');
const row = (n, a, b) => console.log(`${n.padEnd(14)}${String(a).padStart(7)}   ${String(b).padStart(7)}`);
row('wins', A[0].w, A[1].w); row('goals/match', f(A[0].goals), f(A[1].goals)); row('shots/match', f(A[0].shots), f(A[1].shots));
row('possession %', (100 * A[0].own / tot).toFixed(0), (100 * A[1].own / tot).toFixed(0)); row('passes/match', f(A[0].passes), f(A[1].passes));
row('tackles won', f(A[0].tackles), f(A[1].tackles)); row('fouls', f(A[0].fouls), f(A[1].fouls));
row('def line (m)', (A[0].line / A[0].lineN).toFixed(1), (A[1].line / A[1].lineN).toFixed(1));
row('ball won high', f(A[0].highWins), f(A[1].highWins));
console.log(`draws ${draws}`);
