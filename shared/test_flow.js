// Match-flow regression harness. Fails on: stall > 12 s, ball out of bounds without a restart, NaN,
// ownership flapping, players leaving the pitch, bunching on the carrier (> 2 team-mates within 1 m for > 3 s),
// restart not taken within 12 s. Covers AI-vs-AI and the scripted human bots on every difficulty.
// Usage: SEEDS=3 node shared/test_flow.js   (SEEDS = matches per configuration)
import assert from 'node:assert';
import { runMatch } from './flowlib.js';

const SEEDS = +(process.env.SEEDS || 3);
const configs = [
  { mode: 'ai', difficulty: 'normal' }, { mode: 'ai', difficulty: 'legend' },
  { mode: 'simple', difficulty: 'easy' }, { mode: 'simple', difficulty: 'normal' }, { mode: 'simple', difficulty: 'legend' },
  { mode: 'naive', difficulty: 'normal' }, { mode: 'mid', difficulty: 'normal' },
];
// Hard failures: never tolerated. Soft: tolerated at a very low rate (emergent, logged for inspection).
const HARD = ['nan', 'oob', 'stall', 'restart', 'bunch'];
const SOFT_LIMIT = { flap: 0.34, offpitch: 0.34 }; // per match, averaged over the whole run
const counts = {}; let matches = 0; const lines = [];
for (const c of configs) {
  for (let s = 1; s <= SEEDS; s++) {
    const T = runMatch({ seed: s * 7907 + 13, ...c, stallSec: 12, restartLimit: 12 });
    matches++;
    assert(T.m.phase === 'fulltime', `${c.mode}/${c.difficulty} seed ${s}: match did not finish (${T.m.phase})`);
    assert(T.own[0] + T.own[1] > 0, 'nobody ever had the ball');
    for (const v of T.violations) { counts[v.kind] = (counts[v.kind] || 0) + 1; lines.push(`${c.mode}/${c.difficulty} seed ${s} t=${v.t.toFixed(1)} ${v.kind}: ${v.msg}`); }
  }
}
for (const l of lines) console.log(l);
console.log(`flow: ${matches} matches, violations ${JSON.stringify(counts)}`);
for (const k of HARD) assert(!counts[k], `flow violation "${k}" x${counts[k]}`);
for (const k in SOFT_LIMIT) assert((counts[k] || 0) / matches <= SOFT_LIMIT[k], `too many "${k}" violations: ${counts[k]} in ${matches} matches`);
console.log('flow OK');
