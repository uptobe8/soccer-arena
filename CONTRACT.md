# Football game — shared contract (all agents MUST follow)

Browser 11v11 football game. Three.js client, Node WebSocket authoritative server, shared pure-JS simulation.
Original players only (no real-person likenesses). Team names/player names/crests come from `client/public/roster.json` (user-editable).

## Layout (ownership)
- `shared/` — pure ESM JS simulation, zero dependencies, runs in Node AND browser. Owner: SIM agent.
- `server/` — Node ESM (`ws` package), rooms + authoritative loop, also serves `client/dist` in production. Owner: SIM agent.
- `client/` — Vite + three.js (`three@0.170`). Rendering, animation, input, UI, net client. Owner: CLIENT agent. `client/vite.config.js` must set `server.fs.allow: ['..']` and proxy `/ws` -> `ws://localhost:8080`.
- `client/public/assets/players/` + `client/public/assets/manifest.json` — Meshy-generated GLBs. Owner: ASSET agent.
- `client/public/roster.json` — owned by CLIENT agent (creates a default).
Do not edit files outside your area. Root `package.json` already has three, ws, vite. Scripts: `npm run dev:server` (port 8080), `npm run dev:client` (vite, port 5173), `npm run build`, `npm start` (serves dist + ws on 8080).

## Coordinates & units
Meters, seconds. Pitch 105 (x) × 68 (z), origin at centre spot, y up. Goals at x = ±52.5, goal mouth width 7.32 (z in [-3.66, 3.66]), crossbar height 2.44.
Team 0 = home, attacks +x in first half; team 1 attacks −x. Sides swap at half time (sim handles it; snapshot always gives world coords).
Sim tick: 60 Hz fixed step (dt = 1/60). Server broadcasts snapshots at 30 Hz. Default match length: 2 halves × 3 real minutes (sim exposes `matchClock` as displayed football minutes 0–90).

## shared/ API (`shared/index.js`)
```js
export function createMatch(opts)   // opts: {halfLengthSec=180, humanTeams:[0]|[0,1]|[], seed}
export function stepMatch(match, inputs, dt) // inputs: {0: InputState|null, 1: InputState|null} keyed by team
export function getSnapshot(match)  // -> Snapshot (plain JSON, small)
export const PITCH = {length:105, width:68, goalWidth:7.32, goalHeight:2.44}
```
### InputState (per human team, sent every client frame/tick, world-space)
```js
{ seq, moveX, moveZ,        // desired move dir in WORLD x/z, magnitude 0..1
  sprint: bool,
  pass: 0|power,            // non-zero ONLY on the frame the button is released; power 0..1 (charge)
  through: 0|power, lob: 0|power, shoot: 0|power,
  tackle: bool (press edge), slide: bool (press edge), switchPlayer: bool (press edge),
  skill: bool }
```
### Snapshot
```js
{ t, phase: 'kickoff'|'play'|'goal'|'halftime'|'fulltime'|'throwin'|'goalkick'|'corner',
  half: 1|2, matchClock /*0..90 float*/, score:[h,a],
  ball: {x,y,z,vx,vy,vz, owner: playerId|null},
  players: [{ id /*0-10 team0, 11-21 team1*/, team, num /*shirt 1-11*/, role:'GK'|'DF'|'MF'|'FW',
      x, z, vx, vz, facing /*rad, = atan2(dirZ, dirX); 0 means facing +x*/,
      anim, animT /*sec since anim began*/, controlled: bool, stamina 0..1 }],
  events: [{type:'kick'|'pass'|'shot'|'goal'|'save'|'tackle'|'foul'|'whistle'|'post'|'net', ...}] // events since last snapshot
}
```
`facing = Math.atan2(vz, vx)` convention (yaw around y; client converts to three.js rotation.y = -facing + offset).

### anim keys (sim decides; client maps to clips, falls back gracefully)
`idle, walk, jog, sprint, pass, shoot, lob, tackle, slide, header, receive, fall, gk_idle, gk_dive_left, gk_dive_right, gk_catch, gk_throw, celebrate, dejected`

## Network protocol (JSON over WebSocket at path `/ws`)
Client→server: `{type:'create'}`, `{type:'join', code}`, `{type:'input', input: InputState}`, `{type:'rematch'}`
Server→client: `{type:'room', code, team}` (creator = team 0), `{type:'waiting'}`, `{type:'start'}`, `{type:'snap', s: Snapshot}`, `{type:'opponent_left'}`, `{type:'error', msg}`
Room codes: 4 uppercase letters. Server sim runs at 60 Hz, sends snap at 30 Hz. Client interpolates ~100 ms behind.
Offline "vs CPU" mode: client imports `../../shared/index.js` and runs the same sim locally with `humanTeams:[0]`.

## Asset manifest (`client/public/assets/manifest.json`)
```json
{ "players": [
   { "id": "home_a", "team": 0, "role": "outfield"|"gk",
     "model": "assets/players/home_a.glb",   // rigged, textured, Y-up, meters, feet at y=0, faces +Z
     "height": 1.8,
     "anims": { "idle": {"file":"assets/players/home_a_idle.glb","clip":0}, "jog": {...}, ... } } ] }
```
Client must work with NO manifest (procedural fallback humanoid) and with partial anim sets (fallback chain e.g. sprint→jog→walk→idle). All Meshy humanoid rigs share the same bone names, so the client may retarget clips across models by bone name.

## Addendum (gameplay pass, optional / backward compatible)
- `createMatch` opt `assist`: `'assisted'` (NEW DEFAULT) | `'semi'` (previous default) | `'manual'`. Assisted adds: receiver always comes onto a pass (stick only shades his line), loose balls within ~2.8 m are collected when moving roughly toward them, running at / jockeying a carrier auto-times a standing tackle (more reach, fewer fouls), pass targeting avoids offside or tightly marked team-mates, shots are aimed inside the post on the stick side (no stick: away from the keeper) and do not balloon below ~95% charge, closer dribble touches, +4% pace for the controlled player, throw-in/goal-kick takers walk to the ball by themselves.
- Snapshot `hud.receiver`: `[idOrNull, idOrNull]` per team — intended receiver while that team's pass is in flight (null otherwise).
- Snapshot `hud.ballLand`: `{x, z, t}` or `null` — where a lofted ball will first land, or where the intended receiver will meet a ground pass; `t` = seconds from now. Only while the ball has no owner in open play.
- `DIFFICULTY` entries gained `grace`, `engage`, `block`, `mark`, `markD` (CPU defending looseness). `InputState` is unchanged.
- Headless tools: `node shared/watch.js` (ASCII match viewer + event log), `node shared/stats_flow.js` (flow statistics), `node shared/test_flow.js` (flow regression), `node shared/test_assist.js` (assist checks).

## Addendum (gameplay pass 8, all additive / backward compatible)
- Player snapshot field `holding: true` — present only while a goalkeeper has the ball in his hands (`state` hold). For the first 0.65 s (0.5 s after a pick-up) he is stationary with `anim` = `gk_catch` / `gk_claim` / `gk_pickup`; after that he may walk or jog inside his own penalty area (max ~3.4 m/s) and `anim` is the ordinary locomotion key (`gk_idle`, `walk`, `jog`) while `holding` stays true — the client should layer a "ball in hands" upper body on those. CPU keepers carry for 1.6–3.0 s, a human side's keeper up to 4 s (assisted) / 6 s; the user's stick moves him.
- New anim key `gk_pickup` (0.5 s): a slow ground ball (< 9 m/s, below 0.45 m, no dive) is picked up. `ball.owner` is the keeper from the first tick, but the ball stays on the grass where it was until `animT` 0.3 s, then rises to the hands (1.1 m) by 0.5 s — the snapshot ball position already does this.
- New anim key `gk_roll`: underarm roll-out, used instead of `gk_throw` when the target is within 16 m. Kick state as for a throw: `contactT` 0.35, `animDur` 0.65. The ball leaves along the ground from 0.25 m; the event is an ordinary `{type:'pass', kind:'pass'}`.
- Goal kicks now use the free-kick run-up scheme: `setPiece.type === 'goalkick'`, the taker **walks** to the top of his run-up (2.7 m behind the ball, 30° off the line on his striking-foot side), then `anim` `pass`/`lob` with `contactT` 1.0, `animDur` 1.35, standing for the first 30% and running onto the ball. CPU goal kicks are struck ~2.6 s after the whistle.
- Run-up speed profile (free kick, corner, penalty, goal kick) changed: accelerate, cruise, brake into the plant — about 1.3–1.5 m/s at contact (was top speed at contact). Start point, contact tick and `contactT` are unchanged, so a client-side timing override is no longer needed.
- Goal pause: for the last 3 s of phase `goal` (`resetIn` ≤ 3) every player walks/jogs (runs if > 22 m away) toward his kick-off position with ordinary locomotion anims instead of `celebrate` / `dejected`; a player who has arrived shows the rest pose again. Players further than ~10–15 m away are still placed at the kick-off (`resetIn` = 0), so the cut still needs hiding for them.
- Foul event `kind` gained the value `'push'` (a barge off the ball; no trip, the victim only stumbles).
- No InputState change.

## Addendum (gameplay pass 10, all additive / backward compatible)
- Network: client→server `{type:'ping', t}` is answered with `{type:'pong', t}` (same `t`), any time after connecting. Needs a server restart to take effect.
- `createMatch` default `goalPauseSec` is now 7.2 (was 5); `resetIn` counts down from it. From 2.7 s into phase `goal` every player makes his way back to his kick-off position (walk / jog / run chosen so he arrives in time), so only stragglers are still placed at `resetIn` = 0.
- Free-kick wall: slots are 0.56 m apart (was 0.73) and wall players are not pushed apart by player-player separation while the kick is pending.
- `gk_pickup`: during the first 0.25 s the ball rolls on to 0.38 m in front of the keeper's feet (along his facing), stays there until `animT` 0.3 s, then rises to the hands by 0.5 s.
- Header: while `anim` is `header` and the ball has not been met, the player's `facing` turns toward the ball (max 5 rad/s); at contact it follows the header by at most 0.6 rad (no snap), and the ball leaves within 100° of his facing.
- A header at goal is only registered as a shot (stats, `save.dist`) inside ~13.5 m; from further out it is a knock-down / pass. No `shot` event is emitted for headers (unchanged).
- Event `deflect` is now also emitted when an opponent only gets a touch on a firm pass (it skids on instead of being controlled).
- An opponent's free kick / corner: a user-controlled player inside 9.9 m is taken over by the AI and run back out (this was already in the sim; the :8080 server had been running an older build).
- No InputState change, no new snapshot fields or anim keys.

## Addendum (gameplay pass 11, all additive / backward compatible)
- No InputState, snapshot, event or anim-key change.
- Internal kick `aim` flags used by the built-in AI only: `aim.spot {x, z}` (a lofted delivery to a place instead of a player; `ball.pass.to` is then `null` and `pass.cross` true) and `aim.first` (first-time finish: may be started with the ball up to 3.2 m away).
- CPU corners are now delivered short / near post / centre / far post / edge of the area; `hud.receiver` is `null` for the lofted ones.
- A header can be won by an opponent within 1.55 m of the ball (aerial duel) unless either player is user-controlled.
- `createMatch` with no human team: both CPU sides use tighter `grace` / `engage` / `block` / `mark` / `markD` than the `DIFFICULTY` row (which describes the room given to a human).

## Addendum (gameplay pass 12, all additive / backward compatible)
- No InputState, snapshot, event or anim-key change.
- During an aimed restart (free kick, corner, penalty) a user's taker who has been pushed off the top of his run-up (`setPiece` spot) walks back onto it by himself; the stick still only moves the aim. Previously he could be left out of kicking range and the restart could not be taken.
- After a shot the shooting side's forwards and advanced midfielders run in on goal until somebody has the ball again (at most 2.4 s); CPU carriers with open grass ahead carry the ball instead of passing square. Internal AI behaviour only.

## Addendum (gameplay pass 13, all additive / backward compatible)
- No InputState, snapshot, event or anim-key change.
- Internal AI behaviour only: a defender (and the assisted auto-tackle) no longer starts a standing tackle in the last 0.09 s before the carrier's kick leaves his foot. Against a human side CPU carriers judge pressure by a presser's arrival time (release earlier under the user's press) and, on easy / normal, play more directly the longer a move lasts (4-9 s into a possession: forward passes preferred, square/back passes penalised, a lofted ball toward the front men, more speculative shots inside ~30 m).
- `shared/test_clientpath.js` gained env switches `SPELLS=<min seconds>` (list possession spells) and `FUNNEL=1` (how far each CPU possession got and how it ended), and prints last-touch possession and the longest CPU spell per run under `VERBOSE`.

## Addendum (gameplay pass 14, all additive / backward compatible)
- No InputState, snapshot, event or anim-key change.
- Assisted pass targeting (`pickTarget`, human side on `assist: 'assisted'` only): a lane is judged where the presser will be as the ball is struck (0.2 s on) and, beyond 4.5 m, by whether an opponent reaches the lane before the ball; a team-mate whose lane has the presser standing in it is effectively never chosen, and when EVERY lane within 100° of the stick is like that the pass is played square (up to 120° off the stick) instead - never straight back. The stick still picks among the open men.
- Assisted free kick / corner: a ground pass (`pass` / `through` button) goes to the feet of the best-placed open team-mate within ~24 m of the aim cursor instead of to the cursor's spot.
- Assisted standing tackle: a press made within 0.12 s of the ball leaving the carrier's foot waits in the 0.3 s input buffer and is dropped if the pass has gone; a press made while the carrier's ball is still protected just after he has taken it is swallowed (no lunge, no cooldown). The auto-timed tackle is unchanged.
- Stats: a pass that is whistled back for a foul on the passing side before anybody received it is no longer counted as a pass attempt (`stats[].passes`, `longPasses`, `crosses`).
- Internal AI only: when the user's controlled player has been beaten by a carrier running at the user's goal, the nearest AI team-mate engages at once (the mid-block stand-off is skipped); CPU carriers against a human side do not pass along the line their presser is running in on, only loft the ball to a receiver with 6.5 m of room, shoot from beyond 25 m far less often and aim their finishes a little further inside the post; no AI player starts a standing tackle that its own lunge (about 0.7 m in 0.2 s) cannot carry to the ball, or within 0.12 s of the carrier's kick (was 0.09).
- `shared/test_clientpath.js` env switches: `DEBUG=2` (geometry and fate of every pass by the user's side), `TRACE=t0,t1` (per-tick trace of the controlled player, ball and nearest opponent), `SHOTS=1` (every struck shot: distance, on target, nearest defender, goal), `COVER=1` (unopposed CPU carries), `FUNNEL=2` (adds who played the last CPU pass).

## Addendum (gameplay pass 15, all additive / backward compatible)
- No InputState, snapshot, event or anim-key change.
- Internal AI only: a keeper facing an opposing carrier within ~32 m takes up his set position on the line from goal to where the
  ball will be ~0.2 s on, with a much smaller random error, and moves into it with quick set steps (all modes, both sides). CPU
  carriers against a human side also play the ball in behind when the human side's back line is high (from 25 m out of the CPU's
  goal; a forward beyond a line inside the CPU's own half counts as onside). A human side's AI team-mates step away from nearby
  opponents (6 m) in midfield when their side has the ball, and make timed deep runs as often as CPU players do.
- `shared/test_clientpath.js` env switches: `CPASS=1` (every CPU pass with zone, gain and fate), `FRAMES=t0,t1[,step]` (ASCII pitch),
  `COVER=2` (prints when each unopposed carry ended), `DBGOUT=1` (dumps `m.dbg`); `FUNNEL=1` also prints how the user's spells end.
- `server/arena/test.js`: the "second half" check steps on until half 2 has begun (at most 30 s more) instead of asserting at a
  fixed tick.

## Addendum (gameplay pass 16, all additive / backward compatible)
- No InputState, snapshot, event or anim-key change.
- `DIFFICULTY` entries may carry optional `tackleH` / `reactH`: used instead of `tackle` / `react` by a CPU side facing a human
  side (normal: 0.85 / 1.15; AI v AI keeps `tackle` / `react`). Normal's room given to a human tightened (grace 0.9, engage 10,
  block 34, mark 0.58, markD 2.7); the user's AI team-mates on normal defend slightly looser.
- Internal AI only: a human receiver's grace from CPU tackles is shortened while he faces his own goal (x0.4) and when he took the
  ball with an opponent within 3 m (x0.45). AI carriers are not steered over the touchline; a player off the pitch at a restart
  walks back onto it first.
- Keeper: shots are held depending on pace, distance from his body and height (about 4 saves in 10 are now catches, was ~1 in 8);
  most parries go wide of the goal instead of back into the area. `save` events unchanged.
- `shared/test_clientpath.js` env switches `TKLOG=1` (tackles on CPU carriers with the carrier's prior state) and `NOCHASE=1`
  (diagnostic: the bot's controlled player does not chase).

## Addendum (gameplay pass 17, all additive / backward compatible)
- No InputState, snapshot, event or anim-key change.
- Internal AI only (human side's AI team-mates): while the user's controlled player is within 12 m of an opposing carrier and not
  much further from him than the nearest AI team-mate, that team-mate takes the goal-side cover position instead of pressing the
  same man (also when the user is chasing back after being beaten); the assisted "help him press" second man is not added then.
  Holding the team-press button restores the old behaviour. When the user carries the ball in the opposition half, his three
  nearest outlets each move to the most open onside spot 9-18 m away with a clear lane (one lateral, one forward on each side).
- Internal AI only (CPU v a human side, any level): a carrier in the opposition half with nobody within 3.5 m in front of him is
  more likely to run at the defence than to pass square; the occasional speculative shot is again limited to 25 m (pass 16 had
  28 m, which cost the CPU goals against every bot).
- `shared/test_clientpath.js` env switches: `ATK=1` (per run: CPU box entries, wide carries in the final third, crosses and their
  fate, cut-backs, CPU shots inside / outside the area, header shots, CPU carrier time by zone) and `NOCHASEZ=<m>` (diagnostic: the
  bot does not chase while the ball is more than <m> metres from its own goal line).

## Addendum (gameplay pass 18, all additive / backward compatible)
- No InputState, snapshot, event or anim-key change.
- `DIFFICULTY` entries may carry optional `stale: 0`: a `direct` side then does not force the ball forward / take
  speculative shots as a move gets older against a human side. `normal` now has `stale: 0` (easy keeps the rule).
- Internal AI only (CPU v a human side, any level): a carrier with one of the human side's players arriving on him (judged by
  arrival time, under ~3.5 m) no longer hits a hopeful lofted ball over him or the "long ball over the press" from his own half -
  he plays it short / round him; the runner from deep is found through a 1.4 m lane (was 2.2 m) and is preferred a little more.
- `shared/test_clientpath.js` env switches: `PRESS=1` (every CPU carrier touch with the user's controlled player within 4 m of
  him and what came of it: kept / kept and moved >5 m forward / lost to the user / to a team-mate / loose / tackled, in or out of
  the kick wind-up; `PRESS=2` also prints each tackle with the kick in progress and the tackler's side; `PRESSZ=1` splits by
  third) and `FUNNELX=1` (with `FUNNEL=1`: CPU spells keyed by the third they started in).

## Addendum (gameplay pass 19, all additive / backward compatible)
- No InputState or anim-key change.
- Snapshot: a keeper in his dive carries `diveDir` (+1 / -1, the world-z side he dives to) and `diveY` (metres, height of the ball
  he dives for) on his `players[]` entry from the tick he leaves his feet (`anim` is `gk_dive_left` / `gk_dive_right` as before).
  A save that needs more than the standing reach (1.08 m) is only possible once the dive has lasted 0.15 s, so a client sees the
  dive at least that long before such a save. `save` events also carry `reach` (ball-keeper horizontal distance at contact, m)
  and `dive` (bool).
- Rules: at a free kick or corner the defending side is put on the 9.15 m arc when the kick is awarded and held there every tick
  until it is taken (wall and marked-up corner positions excepted; rotated round the arc to stay on the pitch). At a goal kick the
  opponents (human team and its AI included) are eased out of the penalty area and kept out until it is taken. Central free kicks
  31-36 m out get a two-man wall (3 men 27-31 m, 4 inside 27 m as before).
- Internal AI / physics only: a presser facing a carrier who has stood still on the ball for 0.5-1.0 s (by level) goes round to the
  ball's side and challenges (a still, shielding human carrier used to freeze the game). See GAMEPLAY_QA.md pass 19 for the keeper
  and tackle changes and their numbers.
- `shared/test_clientpath.js` env switches: `REGAIN=1` (CPU spells by how / where they began and how far they got; CPU counter-press
  regains within 4 s by zone), `SHOTS=1` now flags keeper saves (`SAVED`), `DRIB=1` (carrier-ball separation by speed band).

## Addendum (gameplay pass 20, all additive / backward compatible)
- No InputState, snapshot, event or anim-key change; no simulation change (shared/ simulation files are identical to pass 19).
- `shared/test_clientpath.js` env switches: `POSS=1` (one `POSS {json}` line per run: possessions of both sides with passes completed
  per possession, duration, final-third / shot share, every pass by kind / zone / length band / pressed passer and its fate, and how
  and where each possession ended; a side's own restart continues its possession) and `POSS=2` (adds who won the ball - the user's
  controlled player, an AI team-mate or the CPU - the lost pass's length and pressure, and zero-pass possessions lost within 1 s).

## Addendum (gameplay pass 21, all additive / backward compatible)
- No InputState, snapshot or anim-key change.
- Events: `save` carries `onTarget` (bool) - true when it counts as a save of a shot that was going in (only those are in
  `stats.saves`); claims of crosses, punches and saves of hard non-shots / shots going wide have `onTarget: false`. A keeper who
  stops an on-target shot with his feet / body outside his handling contact (a slowed shot he controls) sends a `save` with
  `kind: 'block'`, `caught: false`, `onTarget: true`. A header at goal: its `kick` event (`kind: 'header'`) carries `shot: true`
  (no `shot` event is sent for headers). A keeper who blocks a team-mate's back-pass at full stretch (he may not handle it) sends a
  `deflect` event with himself as `player`.
- Match stats (`match.stats[t]`, local mode): `shotsOn` is counted on the outcome, so that for every side
  `shotsOn = other side's saves + goals that are not own goals + other side's lineClears`; new counter `lineClears` (shots stopped
  by an outfield player within 2.5 m of his goal line, between the posts, that were going in); a goal that is not an own goal
  scored from a ball that was not struck as a shot (a cross / pass that goes in) also counts as a shot. `saves` = save events
  with `onTarget: true`.
- Rules: at a goal kick the opponents are placed outside the penalty area when it is awarded (as the defending side is put on the
  9.15 m arc at a free kick) and held there until it is struck; the kick is not struck before 1.6 s after the whistle (a user who
  presses earlier gets a longer run-up).
- Internal AI / control: a keeper always goes for a loose ball running on target into his goal that is not an opponent's shot
  (back-pass, deflection, miscue) - onto its path at the first point he can reach, else a dive; the intended receiver of a pass
  never runs to a point beyond the lines. The user's assisted ground pass back to his own keeper is played to his feet (arriving
  ~8 m/s, at most 18 m/s off the boot, no drive) and a long assisted pass (25 m+) prefers an outfield team-mate to the keeper.
- `shared/test_clientpath.js` env switch `GKICK=1` (one `GKICK {json}` line per goal kick: nearest opponent to the ball and
  opponents in the area when it is struck, seconds after the whistle, nearest opponent at the whistle); every run now asserts the
  on-target identity above.

## Addendum (gameplay pass 22, all additive / backward compatible)
- No InputState or anim-key change.
- Events: a `whistle` event for a throw-in carries `snap: true` when the taker was more than 7 m from the ball and has been
  PLACED at it (on the line, 0.9 m back toward his own goal, facing the pitch) in the same tick. Snapshot: `setPiece.snap: true`
  on that throw-in for as long as it lasts. A client should hide the jump as it does for free kicks / corners with `aim` (a short
  dip to black on the phase change); a nearer taker sprints to the ball and is never placed. Throw-in `kickIn` (min delay before
  the AI throws) is now 1.1 s (was 1.4 s); a human taker can throw as soon as he is at the ball, as before.
- Internal AI only: keeper distribution (hands, feet, both sides) goes only to a team-mate with no opponent within ~5 m of him or
  of the ball's path (after the ball's flight time); with nobody free he keeps it (walking to the edge of his area) for up to ~6 s,
  then kicks long to the forward / midfielder with the most room. Under pressure in his own third a CPU defender clears into
  touch on his side.
- Physics / contact only: a cross struck with a defender 0.7-3 m in front of the crosser can hit him (block, ricochet as any
  deflection); a won standing tackle within 6 m of the touchline is gathered 50% of the time (was 85%) - the rest is knocked on and
  usually put into touch; a firm pass cut out within 9 m of the touchline more often only gets a touch (`deflect` event).
- `shared/test_clientpath.js` env switch `OUTS=1` (one `OUTS {json}` line per run: restarts by type and what put the ball out,
  throw-in taker arrival / throw / ball-alone seconds, keeper distribution by kind with turnovers within 3 s (and 6 s, and whether
  the receiver had touched it first), loose balls heading out of play and who saved them, 50-50 engagement); `OUTS=2` also prints
  each keeper turnover.

## Addendum (gameplay pass 23, all additive / backward compatible)
- No InputState, event or anim-key change.
- Snapshot: `setPiece.autoIn` (seconds, optional) - present while the restart belongs to a human side and his AI has not taken it
  over: the time left before the AI takes it if the human does nothing (`humanTimeout` then becomes true, as before). A client may
  show it as a countdown ("auto in 3"). Idle limits: on `assist: 'assisted'` a corner / free kick is taken 4 s after the last aim
  input (was 9 s - ~10 s of nothing with the run-up; now ~5 s), a throw-in / goal kick 4.5 s after the whistle (was 6 s); a penalty
  keeps 9 s; `semi` / `manual` keep 9 s / 6 s. Kick-offs unchanged (2.5 s).
- Internal only: `ball.shot` carries `cz` / `cy` (where the shot was going to cross the goal line at the strike: z and height).
- Behaviour (no field change): a keeper is beaten more by shots placed toward a corner (save chance up to 0.2 lower inside 30 m,
  scaled by how far from the centre the shot is going in and its pace; central shots unchanged) and holds fewer of them (parries
  instead); a diving parry is turned round the post 40% of the time (was 70%) and a parry is pushed wide 45% of the time (was 75%) -
  more rebounds drop into the area. CPU finishes v a human are aimed 1.7-3.0 m from the centre (was 1.3-2.8). Keeper distribution
  judges a lane on time (can an opponent get a foot to the ball's path before it passes him, with 0.2 s / 0.3 s for a throw to
  spare) instead of a flat 4 m, so a forward standing by the keeper no longer forces the long kick. An AI side (not the human's
  team-mates) keeps its wide men wide in possession in the middle third.
- `shared/test_clientpath.js` env switch `SAVES=1` (one `SAVES {json}` line per run: every struck shot of both sides by distance
  band and placement at the strike with its outcome - goal / catch / parry / tip / block / spread / line / off - and each save not
  held followed to its rebound: first touch by the shooting / defending side, in the danger zone or not, out of play, goals).
- (pass 24, client presentation owner) Kick-off after a goal: `m.restart.minDelay` is `KICKOFF_AFTER_GOAL_DELAY` = 0.8 s (exported
  from `shared/rules.js`; other kick-offs keep `MIN_DELAY.kickoff` 1.3 s), so a CPU taker plays it ~1 s after the set-up is on
  screen (was ~1.6 s). The snapshot's `setPiece.kickIn` reflects it. `goalPauseSec` (7.2 s), the walk-back and the human idle limit
  (2.5 s) are unchanged. Client: the goal presentation is paced by the `Replays` setting (Full / Short default / Off); online it is
  fitted inside the server's `resetIn` (and sped up from the live `resetIn` if frames run slow) and ended as soon as the live phase
  leaves `goal`. Covered by `shared/test_goalreset.js` (pause length, `minDelay`, snapshot `kickIn`, CPU set-up -> play ~1.1 s).
- (pass 24, gameplay) Additive on the won `tackle` event (`success: true`): `style` - how the challenge looked, for the animation /
  commentary: `'block'` (front-on standing tackle), `'steal'` (from behind, toe-in), `'barge'` (side by side at pace, shoulder to
  shoulder: the carrier is pushed ~2 m/s off his line and plays a longer `stumble` contact pose, 0.6 s), `'slide'` (any won slide),
  and, for a standing tackle whose ball the tackler does not keep, `'poke'` (toed away at an angle, 4-6.5 m/s, loose) or
  `'ricochet'` (cannons back off the carrier's shins: low bounce, `ball.lastTouch` = the carrier). A failed tackle has no `style`.
  Typical mix over a full match (both sides): block ~80%, poke ~8%, ricochet ~7%, steal ~3%, barge ~3%, slide <1%. Old clients
  ignore it. Keeper overarm throws are now flat (20 deg, up to 22 m/s, pitched a few metres short of the man); rolls go to 20 m.
- `shared/test_clientpath.js` (pass 24): `FROM=n` starts the seed loop at n (sharding); `OUTS=1` adds `tk:play / tk:free / tk:pass /
  tk:loose / tk:shot` (ticks of play with the ball owned / free, by why), `pl:n / pl:sum / pl:30` (passes, summed length, 30 m+) and
  `tks:<style>` (won tackles by style).

## Addendum (gameplay pass 25, all additive / backward compatible)
- No InputState, snapshot or anim-key change.
- `tackle` event (`success: true`): `style` is now chosen from the geometry and pace of the duel (against the carrier, or - for a
  loose ball / a pass about to reach a man - the nearest opponent within 1.6 m of the ball): `'steal'` from behind the line of his
  run; `'barge'` alongside or coming across (not head-on), he moving at a jog or faster, bodies within 1.5 m (he - or, on a loose
  ball, the rival - is pushed ~2 m/s off his line and plays `stumble`, 0.6 s); front-on `'block'`, or `'poke'` when the ball was
  off his feet, or `'ricochet'` when it was tight to them; a loose ball met square in its path `'block'`, reached for off the line
  of the ball `'poke'`; `'slide'` for any won slide. A won standing tackle whose ball the tackler does not keep is still `'poke'`
  (toed away, loose) or `'ricochet'` (off the carrier's shins, `ball.lastTouch` = the carrier), as in pass 24.
  New boolean `kept`: true when the tackler has the ball at his feet after the contact (a `'poke'` / `'ricochet'` can now be kept:
  toe-poked or bounced off the man's shins and collected - animate the poke / the rebound, then the tackler on the ball); false =
  the ball is loose. Every won tackle carries a `style`. A failed tackle (`success: false` - a miss that reached the man, a foul,
  a shirt pull) has no `style` and never changes possession (a foul gives a free kick). Possession changes with no `tackle`
  event at all: interceptions / first touches and a carrier's loose ball nicked off his toe by a touch (~0.7 a match; `poke` in
  `m.dbg`), touchline 50-50s (below).
  Typical mix over a full match v the keyboard bot (both sides): block ~48%, poke ~18%, ricochet ~12-15%, steal ~10-12%,
  barge ~9-10%, slide <1% (was block ~80%). The user's own (assisted) tackles: block ~35%, steal ~20%, poke ~15%, ricochet ~18%,
  barge ~10%.
- `deflect` event: new optional `contest: true` and `rival` (player id) - a loose ball contested by the touchline (within 6 m of
  it, two opponents within ~1.3 m of it) that came off `player` and is going out; the throw-in goes to the other side (`rival`'s).
  Both men play a short `shoulder_barge` / `shoulder_brace` contact pose. ~0.3 a match.
- Behaviour (no field change): ground passes and through balls to a man are struck ~10% firmer (arrive ~11.5 m/s, was ~10.5),
  for the user's passes and the AI's alike; back-passes the user plays to his keeper and the keeper's own distribution unchanged.
- `shared/test_clientpath.js` `OUTS=1` adds `tkf:stand / tkf:slide` (failed tackles), `tkk:<style>` (won tackles the tackler
  kept), `nick` (possession changes from carrier to opponent with no tackle event) and `tl50` (touchline 50-50s that went out).
  `shared/flowlib.js` logs the style on a won tackle (`TACKLE a on b WON (barge)`).

## Addendum (gameplay pass 26, all additive / backward compatible)
- No InputState, snapshot or anim-key change. Player objects carry two more internal fields, `tkVx` / `tkVz` (his velocity
  when he went into a standing tackle) and `tkCx` / `tkCz` (the part of it he carries through the lunge); not in the snapshot.
- `tackle` event (`success: true`), `style` now follows the duel more strictly:
  - `'steal'` - from behind the man, the tackler running with him (his run into the challenge within ~35 deg of the man's run,
    > 1.5 m/s): the toe reaches round the man's legs to a ball ahead of him (+0.3 m of reach, +0.15 m on the user's assisted
    press; not screened unless the man is shielding). A well-timed one (the poke early in the lunge, the ball out of his feet
    between touches) is a foul ~12% of the time; a late one into a ball tight to his feet ~60% (+15% arriving > 2.5 m/s faster
    than him) - those are `success: false` + `foul` (`kind: 'trip'`), as before. A steal the tackler does not keep is still
    `'steal'` with `kept: false` (toed off the man's line to the tackler's side, 3-4.5 m/s) - it used to be relabelled poke /
    ricochet. Any other challenge from behind the line of his run is also `'steal'`.
  - `'barge'` - only shoulder to shoulder at speed: both men >= 4.5 m/s, the tackler abreast of him (not ahead / behind) and
    running the same way. A barge that does not keep the ball stays `'barge'` with `kept: false` (the man is pushed ~2 m/s off
    his line, `stumble` 0.6 s). Foul odds ~16-24%. A slower challenge from the side is `'poke'` (ball off his feet) or `'block'`.
  - New sources of a won `'barge'` with no tackle button: (a) a shoulder contact (`duel` `kind: 'shoulder'`) between a carrier and
    an opponent both >= 4.5 m/s running the same way, the barger within reach of the ball, can win it - the `duel` event is
    followed in the same tick by `tackle` `{ success: true, style: 'barge', kept, shoulder: true }` (kept: he has it; else it is
    squeezed out loose); (b) two opponents racing abreast at speed for a loose ball ahead of them: about half the time one
    shoulders the other off (`duel` `kind: 'shoulder'` then `tackle` `{ success: true, style: 'barge', kept: false, race: true,
    victim: the man knocked off }` - nobody owned the ball, it stays loose). Otherwise they lean on each other (`duel` only).
  - Typical mix of won tackles (both sides, full match v the keyboard bot): block ~42%, steal ~21%, poke ~15%, ricochet ~12%,
    barge ~10%, slide <1%; AI v AI block ~40%, poke ~26%, barge ~12%, steal ~11%, ricochet ~10%.
- Behaviour (no field change): a standing tackle made running with the carrier keeps the tackler's momentum through the lunge (it
  used to drop every lunge to 4.2 m/s, so no challenge from behind or alongside a man at pace could arrive); head-on lunges are
  unchanged. CPU defenders chasing a carrier from behind (within ~35 deg of his run, keeping up) try the steal, and alongside him
  at pace lean in for the barge. A shoulder charge at speed within reach of the ball is a `push` foul 12% of the time (was 30%).
- Fix: the receiver of a pass running out of play no longer chases a point beyond the line (AI v AI seed 23 `offpitch`).
- `shared/test_clientpath.js` `OUTS=1` adds `foul:<kind>` / `foul:all` (fouls), `card:yellow` / `card:red`, and `tku:<style>`
  (won tackles by team 0 - the user's side).

## Addendum (gameplay pass 27, all additive / backward compatible)
- No InputState, snapshot or anim-key change. No new event types.
- `tackle` event, `style: 'barge'` now covers the real side challenge at pace: the tackler running >= 4.5 m/s, the man >= 3.5 m/s
  (a pressed carrier slows; was 4.5 for both), running the same way (cos >= 0.5; was 0.6), the tackler's body beside him - at
  least 0.45 m to his side, from 0.95 m behind to 0.6 m ahead of him (it used to need him strictly abreast, and anything behind the
  man's hips running with him was a `'steal'` first). A challenge from straight behind (less than 0.45 m to his side) is still
  `'steal'`. Foul odds for such a challenge ~14% (+6% into a ball tight to his feet; x0.7 on the user's Assisted press); that foul
  is `tackle` `{ success: false }` + `foul` `{ kind: 'push' }` with the man in `stumble` (knocked off his stride, not `fall` - so
  advantage can be played), not a trip. The
  shoulder-contact barge (`duel` `kind: 'shoulder'` followed by `tackle` `{ style: 'barge', shoulder: true }`) uses the same pace
  gate (the barger >= 4.5, the man >= 3.5, cos >= 0.5).
- New combination: a standing tackle in that barge geometry that misses the ball but meets the man is `tackle` `{ success: false }`
  followed in the same tick by `duel` `{ kind: 'shoulder', player, victim, side }` (both men play `shoulder_barge` /
  `shoulder_brace`, the man is nudged ~0.9 m/s off his line and runs on) and, ~12% of the time (x0.7 on Assisted), `foul`
  `{ kind: 'push' }` - it used to be a trip or a shirt pull. Clients that animate `duel` shoulder already handle it.
- Typical won-tackle mix, full match v the keyboard bot (both sides): block ~39%, steal ~20%, barge ~15%, poke ~15%, ricochet
  ~12%; the user's side: steal ~33%, block ~27%, ricochet ~16%, barge ~13%, poke ~12%. AI v AI: block ~36%, poke ~26%, barge ~16%.
- Keepers (behaviour, no field change): the human side's keeper is never worse than the CPU keeper on the same shot - his quality is
  max(the user's team-mates' level, the CPU level) + 0.04 on Assisted (on 'legend' he played at 1.0 against the CPU keeper's 1.12);
  a keeper reads an opponent's ground pass across his box (a cut-back to a man within ~24 m of goal) and gets across to where it
  will be met instead of tracking the rolling ball at a shuffle; on a low shot from 17 m+ going wide of him he leaves the ground once
  the ball is ~38% of the way in (a slow one used to be dived for only at half-way or later), the dive paced to reach the line of
  the ball as it arrives (`state: 'dive'` may now last up to ~1.5 s instead of 0.9 s).
- Internal / debug only (not in the snapshot): player fields `gkMode` (one letter, the keeper branch: T set on a carrier, O coming
  out, X reading a cut-back, P positioning, L cross landing, H chasing, G goal-bound ball, S saving, R rush, C claim) and
  `lastPSave`; `m.dbg['bg:<gate>:<outcome>']` (why a standing challenge at pace was or was not a barge) and `m.dbg['sh:<gate>']`
  (shoulder contacts at pace); an optional `m.bargeLog` array a harness may set to receive the geometry of each decided challenge.
- `shared/test_clientpath.js`: `SHOTLOG=1` (with `SAVES=1`) prints one `SHOT {json}` line per struck shot (side, outcome, distance,
  placement, speed, keeper position / line offset / speed / branch history at the strike, dive start and share of the ball's way
  covered, the save chance when he reached it, and the launch to re-fire it); `TRACE=<match seconds>` prints a ball / keeper trace
  for the 2.5 s before it (use with `ONLY=<seed>`); `OUTS=1` adds the `bg:*` / `sh:*` counters.

## Pass 28 addendum (gameplay: barge for a slowing carrier, calmer standing challenges, cut-back read removed, human free-kick clock)
Additive / behaviour only. No new event types, no snapshot or InputState field change.
- `tackle` `style: 'barge'`: the man's pace gate is now >= 2.0 m/s (was 3.5) - the tackler still >= 4.5 m/s, beside him (>= 0.45 m to
  his side, 0.95 m behind to 0.6 m ahead), running the same way. A carrier slowing as he is pressed and met at pace from the side is
  shouldered off the ball (`barge`, or `foul` `{ kind: 'push' }` with the man in `stumble`) instead of tripped. The CPU leans in for
  it at the same gate. The shoulder-contact barge (no press) keeps its gate (barger >= 4.5, man >= 3.5).
- Foul odds of a standing challenge that reaches the ball near the man now depend on the tackler's pace into it: front / side 0.20
  at a walk (< 2 m/s) rising to the old 0.38 at 4.5 m/s+ (into a tight ball +0.06 -> +0.12); through the back 0.34 -> 0.58. Slide
  tackles, the steal from behind and the barge are unchanged. Expect fewer `foul` `{ kind: 'trip' }` from the CPU's jockeying
  challenges on the user's carrier, and more won `tackle`s (`block` / `ricochet` / `poke`) in their place.
- Keepers: the pass-27 cut-back read is removed (`gkMode` 'X' no longer occurs): on an opponent's ground pass across his box the
  keeper positions on the ball as before pass 27. Set 3-5 m out on the line to where the pass would be met he stood in its path and
  claimed it, which cost the CPU ~0.5 shots / ~0.3 goals a match. Keeper quality parity (pass 27) and the dive timing are kept.
- Set pieces: a free kick to the HUMAN side starts its idle auto-take clock 1.3 s after the whistle (`restart.lastInput = time + 1.3`),
  so the client's ~1.25 s foul hold does not eat the aiming time: `setPiece.autoIn` reads ~5.3 s at the whistle on Assisted (was 4),
  ~10.3 on Semi / Manual and on a penalty (was 9). CPU free kicks, corners, throw-ins and goal kicks are unchanged.
- Debug only: `m.bargeLog` entries also carry `team`, `gap` (ball to the man), `pF` (the foul odds rolled) and `behindF`;
  `m.dbg.pF`. `shared/test_clientpath.js`: `BOT=critic` drives the playtest critic's keyboard bot (critic/play.mjs: shoots inside
  24 m, skill / through ball / pass when pressed, 20% slide tackles); `TKGEO=1` prints one `TKGEO {json}` line per run - standing
  challenges on a carrier by team / geometry / tackler pace / carrier pace / outcome, and each team's fouls (`F|0`, `F|1`).
