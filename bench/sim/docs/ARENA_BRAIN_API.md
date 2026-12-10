# Arena brain API (v1)

A **brain** is one self-contained JavaScript source file that controls one team's eleven players.
It must define `function decide(view)`. The engine calls it **10 times per second** with a compact
view of the match and applies the **orders** it returns. Physics, rules, locomotion, first touch,
tackle timing, kick execution and goalkeeping are done by the engine and cannot be changed.

```js
function decide(view) {
  const orders = {};
  // ... fill orders[playerId] = { type: ... }
  return orders;
}
```

Optional: `function init(info)` (called once when the brain is loaded) and
`function migrate(oldState)` (called on a hot-swap with a JSON copy of the previous brain's `state`;
return the object to use as the new `state`).

## Coordinates

Metres and seconds. **Your team always attacks +x**, in both halves:

- your goal is at `x = -52.5`, the opponent's goal at `x = +52.5`; the half-way line is `x = 0`;
- `z` runs across the pitch from `-34` (your left) to `+34` (your right);
- goal mouth: `|z| < 3.66`; penalty areas: within 16.5 m of a goal line and `|z| < 20.16`;
- `y` is height (only the ball has one).

Player ids are `0..10` on **both** sides: `0` goalkeeper, `1-4` defenders (1 left back, 2-3 centre
backs, 4 right back), `5-7` midfielders, `8-10` forwards (8 left, 9 centre, 10 right).
`view.me[i].id === i` and `view.opp[i].id === i`.

## The view

```js
{
  tick, time,            // sim tick (60 per second) and seconds since kick-off
  clock,                 // match minutes 0..90
  half,                  // 1 | 2
  phase,                 // 'play' | 'kickoff' | 'throwin' | 'goalkick' | 'corner' | 'freekick' | 'goal' | 'halftime' | 'fulltime'
  score: { me, opp },
  possession,            // 'me' | 'opp' | 'loose'
  ball: {
    x, z, y, vx, vz, vy,
    owner,               // id of MY player in possession, or null
    oppOwner,            // id of the OPPONENT in possession, or null
    lastTouch,           // 'me' | 'opp' | null
    inFlight,            // 'me' | 'opp' | null : whose pass is travelling
    receiver,            // id of MY intended receiver while my pass is in flight, else null
    land                 // { x, z, t } where a lofted ball comes down / my receiver meets it (t = seconds), or null
  },
  offsideLine,           // x of the second-last opponent. A team-mate beyond it (and beyond the ball, in their half) is offside.
  setPiece,              // null, or { type, mine, takerId, x, z, penalty, indirect } (takerId only when mine)
  me:  [ { id, role, x, z, vx, vz, stamina, hasBall, state, active }, ... 11 ],
  opp: [ { id, role, x, z, vx, vz, stamina, hasBall, state, active }, ... 11 ]
}
```

- `role`: `'GK' | 'DF' | 'MF' | 'FW'`. `stamina`: 0..1 (sprinting drains it; a tired player is slower).
- `state`: `'free'` (can act), `'kick'`, `'tackle'`, `'slide'`, `'fall'`, `'dive'`, `'header'`,
  `'hold'` (a goalkeeper with the ball in his hands). Orders only take effect in `'free'` (and `'hold'` for the keeper).
- `active: false` means sent off: ignore that player.
- The view and everything in it is **frozen** (read-only). Top speed is about 8 m/s sprinting, 5.5 m/s jogging.

You see the opponent's positions, velocities and states — never their code or their orders.

## Orders

Return an object keyed by your player id (`{ 9: {type:'shoot'}, 3: {...} }`) or an array of
`{ id, type, ... }`. **A player without a valid order is played by the built-in AI** for that
moment, so you can take over as much or as little as you want. Orders are re-read on every
decision; just return what each player should be doing *now*.

### Any player without the ball

| order | meaning |
|---|---|
| `{ type: 'moveTo', x, z, sprint? }` | Run to a point. `sprint: true` = flat out; otherwise an economical jog. |
| `{ type: 'holdShape' }` | Take up the built-in 4-3-3 position for the current ball position (no pressing). |
| `{ type: 'press', targetId? }` | Close down an opponent (default: the ball carrier): approach goal-side, jockey, and tackle when the ball is exposed (the engine times the tackle). With a `targetId` who does not have the ball: get tight to him. With a loose ball and no target: go for the ball. |
| `{ type: 'mark', targetId, goalSide? }` | Stay `goalSide` metres (default 1.8, range 0.5-12) on the line between opponent `targetId` and your goal. No tackling. |
| `{ type: 'chase' }` | Go to where this player can first reach a loose ball; if an opponent has it, press him. |
| `{ type: 'auto' }` | Explicitly leave this player to the built-in AI (same as giving no order). |

### The ball carrier (`view.ball.owner`)

| order | meaning |
|---|---|
| `{ type: 'pass', toId, kind?, power? }` | Pass to team-mate `toId`. `kind`: `'ground'` (default, to feet), `'through'` (into space ahead of his run), `'lob'` (lofted, over defenders), `'cross'` (lofted delivery into the box). `power` 0..1 is optional; by default it is set from the distance. |
| `{ type: 'shoot', aimZ?, power?, style? }` | Shoot. `aimZ` = target across the goal line (`-3.66..3.66` is inside the posts; default: away from the keeper). `power` 0..1 (default 0.75; higher is faster but less accurate). `style`: `'placed'` (slower, accurate), `'driven'` (low and hard), `'chip'`. |
| `{ type: 'dribble', dirX, dirZ, sprint?, skill? }` | Carry the ball in a direction (any length; it is normalised). `skill: true` attempts a feint/trick (costs stamina, has a cooldown). |
| `{ type: 'moveTo', x, z, sprint? }` | Carry the ball toward a point. |
| `{ type: 'shield' }` | Stand over the ball and protect it from the nearest opponent. |
| `{ type: 'clear', dirX?, dirZ? }` | Hoof it away (default: upfield toward the nearer touchline). |

`pass`, `shoot` and `clear` given to a player who is *not* the carrier are executed as a
**first-time strike** if the ball is loose and within about 1.7 m of him; otherwise they are ignored
for now (the built-in AI moves him).

A kick takes about 0.2 s to strike and 0.4 s in total; the player is in state `'kick'` meanwhile.

### Goalkeeper (id 0)

Positioning, saves, claims and coming for crosses belong to the engine. You decide the
**distribution**: when `view.me[0].state === 'hold'` (ball in his hands) a `pass` order throws or
rolls it to `toId` (`kind: 'lob'` kicks it long), and `clear` punts it upfield. With the ball at his
feet (`hasBall` and state `'free'`) he takes carrier orders like anyone else. Other orders for the
keeper are ignored.

### Set pieces (`view.phase` is `kickoff`, `throwin`, `goalkick`, `corner` or `freekick`)

The engine walks everybody into position and keeps the required distance. If the set piece is yours
(`view.setPiece.mine`), you may give the taker (`view.setPiece.takerId`) a `pass`, `shoot` or `clear`
order: it is used as his delivery when he is ready (a throw-in turns any pass into a throw; a penalty
takes `shoot` with `aimZ`). Without an order the built-in routine chooses. Orders for other players
are ignored until play resumes.

### Engine-owned moments (orders are ignored)

- the intended receiver of your own pass is brought onto the ball by the engine;
- players who are kicking, tackling, sliding, falling or heading finish that action first;
- during `goal`, `halftime` and `fulltime` nobody takes orders.

## Things available inside a brain

- `state` — a plain object that persists between calls (`state.foo = 1`). It is reset when new code is
  swapped in, unless the new code defines `migrate(oldState)`. Top-level variables of your file also
  persist between calls, but only `state` can be migrated. Keep it small (64 KB as JSON).
- `random()` — seeded random number in `[0, 1)`; `Math.random` is the same generator.
- `log(...)` / `console.log(...)` — up to 20 short lines per call; the most recent lines come back to you
  in the digest under `incidents.log`. Use it to debug.
- Standard JavaScript built-ins (`Math`, `JSON`, `Map`, `Set`, arrays...). There is **no** `require`,
  `import`, `process`, timers, network, file system, `eval`, `new Function`, or `Date`.

`init(info)` receives `{ api, pitch: { length, width, goalWidth, boxDepth, boxHalfWidth }, decisionHz,
halfLengthSec, teamName, roles: [11], limits }`.

## Limits

| limit | value | what happens |
|---|---|---|
| time per `decide()` call, typical (rolling median) | 4 ms | sustained overrun (about 15 s): automatic rollback to your last good version |
| time per `decide()` call, hard | 20 ms (100 ms for the first 5 calls of a new brain) | the call is cut off and that decision is lost; three hits within 10 s restart the worker, and a new version that does this is rolled back |
| source size | 64 KB | submission rejected |
| returned orders (as JSON) | 8 KB | that decision is discarded |
| memory | 64 MB | worker restarted / version rolled back |
| orders older than 0.5 s | — | ignored; the built-in AI plays |

If `decide()` throws or returns something invalid, that decision is dropped (the built-in AI covers)
and the incident is reported in your digest with an example. A brain that throws in most calls is
rolled back automatically.

## Submitting new code (hot-swap)

A submission is validated off-line: size, syntax, then a few seconds of headless self-play with your
code on both sides. It is **rejected** — with the error returned to you — if it does not compile, has
no `decide`, throws even once in the smoke test, hangs, or is too slow. Invalid orders in the smoke test are
returned as warnings. An accepted brain replaces the old one at the next decision tick (within about
0.1 s); the match never pauses. You cannot submit while a previous submission is being validated, or
more often than once every 5 seconds.

## Examples

Press with the two nearest outfield players, everyone else keeps the shape:

```js
function decide(view) {
  const orders = {};
  for (let i = 1; i <= 10; i++) orders[i] = { type: 'holdShape' };
  if (view.ball.oppOwner != null) {
    const carrier = view.opp[view.ball.oppOwner];
    const near = view.me.filter((p) => p.id !== 0 && p.active)
      .sort((a, b) => Math.hypot(a.x - carrier.x, a.z - carrier.z) - Math.hypot(b.x - carrier.x, b.z - carrier.z));
    orders[near[0].id] = { type: 'press' };
    orders[near[1].id] = { type: 'press' };
  }
  return orders; // the carrier, the keeper and loose balls are left to the built-in AI
}
```

Shoot early, otherwise let the built-in AI play:

```js
function decide(view) {
  const id = view.ball.owner;
  if (id == null) return {};
  const me = view.me[id], keeper = view.opp[0];
  if (Math.hypot(52.5 - me.x, me.z) < 24 && Math.abs(me.z) < 15) {
    return { [id]: { type: 'shoot', aimZ: keeper.z > 0 ? -2.8 : 2.8, power: 0.8, style: 'driven' } };
  }
  return {};
}
```

Remember something between calls and survive a hot-swap:

```js
function migrate(old) { return { lastOwner: old.lastOwner ?? null, lostBall: old.lostBall ?? 0 }; }
function decide(view) {
  if (state.lastOwner != null && view.possession === 'opp') state.lostBall = (state.lostBall || 0) + 1;
  state.lastOwner = view.ball.owner;
  if (view.tick % 600 === 0) log('turnovers so far', state.lostBall || 0);
  return {};
}
```

## The digest you get back

Every round you receive (and can request) a JSON digest: `match` (clock, score, real seconds left),
`brain` (your live version, decision time), `sinceLastDigest` / `sinceLastSwap` / `wholeMatch`
(possession, territory, passes and completion, shots, on target, xg, tackles, turnovers by third, and
`shotsConcededBy` / `shotsCreatedBy` grouped as `through`, `cross`, `counter`, `setPiece`, `longBall`,
`openPlay`), `opponent` (where their outfield players have been — a 3×3 heat grid in *your* frame,
average line heights, pressing distance), `events` (recent goals, shots, cards...), `incidents` (your
errors, timeouts, invalid orders with one example each, rejected submissions, your `log` lines) and
`versions` (what each of your versions achieved while it was live).
