// Pass 24: goal replay pacing. Pure functions (no three / DOM) so the timing is unit-tested (replay-plan.test.mjs).
//
// Critic round 8: every goal took 13-14 s from the goal to play (4.2 s celebration, ~8.5 s replay at 0.6x / 0.3x, the kick-off).
// The default ('short') is now ~4.3 s of celebration (pass 26; 2.8 in pass 25, 2.3 before), a 2-angle replay of ~2.6 s (build-up tracking shot, finish angle), and the
// kick-off set-up is on screen right behind the closing wipe: ~7 s from the goal to the kick-off set-up, play ~1 s later (~8 s). A spectacular finish
// (strike from > 22 m, a volley, a header from outside the six-yard box) adds a 3rd angle of the finish (~2.5 s).
// 'full' keeps the old pacing (+ the 3rd angle for spectacular goals); 'off' cuts from the celebration straight to the kick-off.
// Online the server's goal pause governs: `fitOnline` squeezes the plan into the pause (`resetIn`) so it can never run past the kick-off.

export const REPLAY_MODES = ['full', 'short', 'off'];
// slow-motion window round the moment the ball crosses the line (seconds of match time relative to the goal)
export const SLOW_A = -0.55, SLOW_B = 0.2, END_HOLD = 0.25, THIRD_PRE = 1.0, THIRD_POST = 0.35, THIRD_SPEED = 0.55;
export const PLANS = {
  full: { cele: 4.2, span: 3.4, tail: 0.7, sB: 0.6, sS: 0.3, third: true },
  // pass 25: +0.5 s celebration (team-mates join the scorer), 0.4 s less build-up: same total. Pass 26 (critic round 10: the wipe came
  // ~2.8 s after the goal and the group hug got ~0.4 s on screen): the replay starts 1.5 s later (4.3 s) and is 1.6 s shorter - 1.1 s of
  // build-up (was 1.9), 0.35 s after the line (was 0.55), the slow motion at 0.5x (was 0.42), the rest at 0.85x - so goal -> kick-off
  // set-up stays ~7 s (play ~8 s)
  short: { cele: 4.3, span: 1.1, tail: 0.35, sB: 0.85, sS: 0.5, third: true },
  off: { cele: 3.2, span: 0, tail: 0, sB: 1, sS: 1, third: false, off: true },
};

export function normMode(m) { return REPLAY_MODES.includes(m) ? m : 'short'; }
/** replay playback speed at match time tt (goal at tg) */
export function speedAt(plan, tt, tg) { const d = tt - tg; return d > SLOW_A && d < SLOW_B ? plan.sS : plan.sB; }
/** seconds of screen time the main replay takes (incl. the end hold), for content [tg - span, tg + tail] */
export function mainDur(plan) {
  const a = Math.min(plan.span, -SLOW_A), b = Math.min(plan.tail, SLOW_B);
  return (plan.span - a) / plan.sB + (a + b) / plan.sS + (plan.tail - b) / plan.sB + END_HOLD / plan.sB;
}
export function thirdDur() { return (THIRD_PRE + THIRD_POST) / THIRD_SPEED; }
/** total presentation from the goal to the cut to the kick-off set-up */
export function totalDur(plan, third) { return plan.off ? plan.cele : plan.cele + mainDur(plan) + (third ? thirdDur() : 0); }

/** spectacular finish => a 3rd replay angle. shot: { dist (m from the goal line centre), header, volley, depth (m from the goal line) } */
export function spectacular(shot) {
  if (!shot) return false;
  return shot.dist > 22 || (!!shot.volley && !shot.header) || (!!shot.header && shot.depth > 5.5);
}

/** the plan for a goal. online: resetIn = seconds left of the server's goal pause when the goal is seen. -> { ...plan, third } */
export function planFor(mode, shot, online = false, resetIn = null) {
  const m = normMode(mode), base = PLANS[online && m === 'full' ? 'short' : m]; // online the server pause (7.2 s) is the limit: Full = Short there
  let p = { ...base, third: base.third && spectacular(shot) };
  if (online) p = fitOnline(p, resetIn);
  return p;
}

/** squeeze a plan into the server's goal pause: over 0.35 s before the kick-off positions are set (the fade to the kick-off
 *  set-up starts at resetIn 0.26). Celebration first gives way, then the build-up, then playback speeds up. */
export function fitOnline(plan, resetIn) {
  const budget = Math.max(1.5, (resetIn != null ? resetIn : 5) - 0.35);
  const p = { ...plan };
  if (p.off) { p.cele = Math.min(p.cele, budget); return p; }
  p.cele = Math.min(p.cele, Math.max(budget * 0.4, budget - mainDur(p) - (p.third ? thirdDur() : 0))); // pass 26: the celebration keeps what the replay does not need
  let room = budget - p.cele;
  if (p.third && mainDur(p) + thirdDur() > room) p.third = false;
  if (p.third) room -= thirdDur();
  while (mainDur(p) > room && p.span > 1.0) p.span = Math.max(1.0, p.span - 0.05);
  while (mainDur(p) > room && p.tail > 0.3) p.tail = Math.max(0.3, p.tail - 0.05);
  const d = mainDur(p); if (d > room) { const k = d / room; p.sB *= k; p.sS *= k; }
  return p;
}
