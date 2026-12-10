// node client/src/replay-plan.test.mjs : goal replay pacing (pass 24)
import assert from 'node:assert';
import { PLANS, planFor, mainDur, thirdDur, totalDur, spectacular, normMode, speedAt } from './replay-plan.js';

// default = short: ~7 s from the goal to the kick-off set-up (play ~1 s later: ~8 s), 4.3 s celebration then 2 angles in ~2.6 s (pass 26)
assert.equal(normMode(undefined), 'short'); assert.equal(normMode('bogus'), 'short');
const s = planFor('short', { dist: 9, header: false, volley: false, depth: 9 });
assert(!s.third, 'ordinary finish: no 3rd angle');
assert(mainDur(s) > 2.3 && mainDur(s) < 3.2, 'short replay ~2.6 s (pass 26): ' + mainDur(s));
assert(s.cele >= 4.0, 'short: the celebration (group hug) gets >= 4 s before the replay (pass 26): ' + s.cele);
assert(totalDur(s, false) >= 6.5 && totalDur(s, false) <= 7.3, 'goal -> kick-off set-up ~7 s: ' + totalDur(s, false));
// full keeps the old pacing (~12.7 s)
assert(Math.abs(totalDur(PLANS.full, false) - 12.7) < 0.2);
// off: celebration only
assert(totalDur(planFor('off', null), false) < 3.5);
// spectacular => 3rd angle
assert(spectacular({ dist: 24 })); assert(spectacular({ dist: 10, volley: true })); assert(spectacular({ dist: 12, header: true, depth: 11 }));
assert(!spectacular({ dist: 5, header: true, depth: 4 })); assert(!spectacular({ dist: 10, header: true, volley: true, depth: 4 })); assert(!spectacular(null));
const sp = planFor('short', { dist: 25 });
assert(sp.third && totalDur(sp, true) < 9.8, 'spectacular short: ' + totalDur(sp, true));
// slow motion only round the finish
assert.equal(speedAt(s, 10 - 0.3, 10), s.sS); assert.equal(speedAt(s, 10 - 1.5, 10), s.sB);
// online: never past the server's kick-off (resetIn - 0.35), for every mode and finish, incl. a late-seen goal (small resetIn)
for (const mode of ['full', 'short', 'off']) for (const shot of [null, { dist: 9 }, { dist: 30 }, { dist: 8, volley: true }]) for (const resetIn of [7.2, 6.0, 5.0, 3.0]) {
  const p = planFor(mode, shot, true, resetIn), t = totalDur(p, p.third);
  assert(t <= Math.max(1.5, resetIn - 0.35) + 1e-6, `online ${mode} ${JSON.stringify(shot)} resetIn ${resetIn}: ${t}`);
  assert(p.span === 0 || p.span >= 1.0 - 1e-9);
}
assert(thirdDur() < 3.2);
console.log('replay-plan ok', { short: +totalDur(s, false).toFixed(2), spectacular: +totalDur(sp, true).toFixed(2), full: +totalDur(PLANS.full, false).toFixed(2) });
