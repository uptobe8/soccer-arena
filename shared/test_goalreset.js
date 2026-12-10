// Goal phase -> kick-off reset timing (pass 24, client presentation owner; CONTRACT.md addendum).
// After a goal: the goal pause (opts.goalPauseSec) runs, the kick-off is set with minDelay KICKOFF_AFTER_GOAL_DELAY (0.8 s), and a
// CPU taker plays it ~1 s after the set-up. The match-start / second-half kick-offs keep MIN_DELAY.kickoff.
// Usage: node shared/test_goalreset.js
import assert from 'node:assert';
import { createMatch, stepMatch, getSnapshot } from './index.js';
import { MIN_DELAY, KICKOFF_AFTER_GOAL_DELAY } from './rules.js';

const DT = 1 / 60;
assert(KICKOFF_AFTER_GOAL_DELAY < MIN_DELAY.kickoff && KICKOFF_AFTER_GOAL_DELAY >= 0.5);

// match-start kick-off unchanged
{ const m = createMatch({ humanTeams: [], seed: 5 }); stepMatch(m, {}, DT); if (m.restart && m.restart.type === 'kickoff') assert.equal(m.restart.minDelay, MIN_DELAY.kickoff); }

const rows = [];
for (const [seed, humanTeams] of [[11, []], [23, []], [37, []], [41, [0]], [59, [1]]]) {
  const m = createMatch({ humanTeams, seed, halfLengthSec: 900 });
  let t = 0, tGoal = null, tSet = null, tPlay = null, kickIn = null, team = null;
  while (t < 1800 && tPlay == null) {
    stepMatch(m, {}, DT); t += DT;
    if (tGoal == null && m.phase === 'goal') { tGoal = t; team = 1 - m.goalInfo.team; }
    if (tGoal != null && tSet == null && m.phase !== 'goal' && m.restart && m.restart.type === 'kickoff') {
      tSet = t; assert.equal(m.restart.minDelay, KICKOFF_AFTER_GOAL_DELAY, 'kick-off after a goal uses KICKOFF_AFTER_GOAL_DELAY');
      kickIn = getSnapshot(m).setPiece.kickIn; assert(kickIn <= KICKOFF_AFTER_GOAL_DELAY + 1e-6, 'snapshot kickIn reflects it: ' + kickIn);
    }
    if (tSet != null && m.phase === 'play') tPlay = t;
    if (tGoal != null && tSet == null) assert(t - tGoal < m.opts.goalPauseSec + 0.2, 'goal pause overran');
  }
  if (tGoal == null) continue; // no goal in this seed's half hour: nothing to check
  assert(tPlay != null, `seed ${seed}: kick-off after the goal never played`);
  const human = humanTeams.includes(team), setToPlay = tPlay - tSet;
  // CPU taker ~1 s after the set-up (0.8 s + walking onto the ball); a human taker who does nothing is auto-played (idle limit, unchanged)
  assert(human ? setToPlay < 4.5 : setToPlay < 1.6, `seed ${seed}: set-up -> play ${setToPlay.toFixed(2)} s (${human ? 'human' : 'CPU'} taker)`);
  rows.push({ seed, taker: human ? 'human' : 'cpu', pause: +(tSet - tGoal).toFixed(2), setToPlay: +setToPlay.toFixed(2), kickIn });
}
assert(rows.filter((r) => r.taker === 'cpu').length >= 1, 'no CPU-taken kick-off after a goal was seen');
console.log('goal reset OK', JSON.stringify(rows));
