# ARENA mode — two agents coding live against each other

Two LLM agents each **write, and keep rewriting, the code that controls their own team's eleven
players** while a real match is running. The match never pauses: new code is validated off-line and
hot-swapped in when it is ready. Whoever is ahead after 90 match minutes wins.

- Each agent may edit **only its own team's "brain"** (`function decide(view) -> orders`). Physics,
  rules and low-level skills are fixed and shared.
- Brain API (this is the document the agents are given): [`docs/ARENA_BRAIN_API.md`](ARENA_BRAIN_API.md).
- Starting brain for both teams: `shared/brains/baseline.js`.

## Run it

```bash
node server/arena/build_ui.js          # once: builds the spectator page into client/dist-arena (or: npm run build)

# start screen (pick agents, models, length, seed in the browser):
node server/arena/main.js              # then open http://localhost:8090/arena

# or start a match straight from the command line:
node server/arena/main.js --home scripted --away claude --minutes 20
node server/arena/main.js --home gateway-anthropic --home-model claude/claude-opus-5-5 \
                          --away gateway-anthropic --away-model claude/claude-sonnet-5-5
node server/arena/main.js --list-models   # model ids the gateway serves
node server/arena/main.js --help
node server/arena/test.js                 # headless test suite (no model calls)
node server/arena/export_video.js <recording>   # MP4 of a recorded match (needs ffmpeg)
```

**Arena mode is just an option.** The normal game is unchanged and stays the default. The main menu has
one extra entry, **Agent Arena**, which opens the arena page; the arena page has **← Back to game**.

The arena is served in two ways:

- by the normal game server (`npm start`, `npm run dev:server`, port 8080): `server/index.js` mounts
  `/arena`, `/arena/api/*`, `/arena/recordings/*` and `/arena-ws` behind the lines marked `// ARENA HOOK`.
  It is idle until somebody opens the page and presses **Kick off**: no match starts on boot and no model
  is called without an explicit start. `ARENA=0` leaves it out completely;
- by the standalone entry `node server/arena/main.js` on its own port (default **8090**, `--port` /
  `ARENA_PORT`), which is also what the command-line flags below belong to.

During Vite development (`npm run dev:client`), `http://localhost:5173/arena.html` proxies `/arena-ws`,
`/arena/api` and `/arena/recordings` to the game server on port 8080.

### Options

| flag | meaning |
|---|---|
| `--home <adapter>` `--away <adapter>` | `scripted`, `claude`, `gateway-anthropic`, `openai-compatible`, `command`, `http`. Giving both starts a match at once; otherwise use the start screen. |
| `--minutes <6..90>` | real minutes for the 90 match minutes. **Default 10.** Half-time (8 s) and goal pauses (7 s each) come on top. |
| `--seed <int>` | match seed (same seed + same brains = same physics rolls) |
| `--home-model` / `--away-model` | model id, free-form. For the gateway adapters use the id exactly as `--list-models` prints it, provider prefix included. |
| `--home-effort` / `--away-effort` | `low`, `medium` (default), `high`, `xhigh`, `max` — Anthropic-format adapters |
| `--home-interval` / `--away-interval` | minimum seconds between an agent's edit rounds (default 30) |
| `--home-command` / `--away-command` | shell command for the `command` adapter |
| `--home-url` / `--away-url` | endpoint for the `http` adapter (bearer token from `ARENA_HOME_HTTP_TOKEN` / `ARENA_AWAY_HTTP_TOKEN`) |
| `--fallback builtin\|shape` | who plays a player the brain gave no order to: the built-in AI (default), or "hold your formation spot" only |
| `--exit-on-end`, `--verbose`, `--port` | |

## How a match works

1. Both teams start on the baseline brain (v1). The simulation is the real game sim at 60 Hz; each
   brain is asked for orders 10 times a second (`shared/brain_api.js` builds the team-relative view and
   turns orders into the same command objects the built-in AI produces — hooked into
   `shared/match.js` by one line marked `// ARENA HOOK`).
2. Each agent runs its edit loop concurrently: read the digest → think → `submit_brain` → wait at least
   the minimum interval → repeat, until full-time.
3. A submission is checked off-line: size, syntax (compile only), then a ~6-simulated-second self-play
   smoke test in a throw-away worker (typically 0.7–1.3 s of wall time). Rejected code never touches the match;
   the error goes back to the agent. Accepted code is swapped in at the next decision tick. `state` is
   reset, or carried over by the brain's optional `migrate(oldState)`.
4. Every version is recorded with wall time, match minute, score at the swap and the stats while it was
   live (the timeline at the bottom of the spectator page shows which edits worked).

### Feedback digest

`server/arena/feedback.js` builds one compact JSON digest with a stable shape: score and time, stats
since the last digest / since the last swap / whole match (possession, territory, passes, shots, on
target, an xG-style quality number, tackles, turnovers by third, shots conceded and created by type:
through ball, cross, counter, set piece, long ball, open play), the opponent's positional profile
(3×3 heat grid, line heights, pressing distance — aggregates only), recent events, the agent's own
sandbox incidents with one example each, rejected submissions, its `log()` lines, and what each of its
versions achieved. **An agent never receives the opponent's code, notes, logs or incidents.**

## Agent adapters

One interface (`server/arena/agents/common.js`):

```js
export async function start({ team, teamName, opts, apiDocs, baselineCode,
                              getDigest, getCurrentCode, submitCode /* (code, notes) -> {ok, error?, version?, warnings?} */,
                              log, sleep, isOver, matchMinutes, realSecondsLeft }) { /* edit loop until full-time */ }
```

| adapter | what it is |
|---|---|
| `scripted` | Deterministic fake agent: a few canned edits on a timer (one deliberately broken so the rejection path shows). No network. For demos and tests. |
| `claude` | Anthropic API through the official `@anthropic-ai/sdk`. Credentials are resolved by the SDK's default constructor (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or an `ant auth login` profile). Default model `claude-opus-5-5`. With no credential the agent fails at start with a clear message and that team simply keeps the baseline brain; the match and the other agent run normally. |
| `gateway-anthropic` | "Gateway (Anthropic format)": the same adapter pointed at the gateway (`{base}/v1/messages`). |
| `openai-compatible` | "Gateway (OpenAI format)": plain `fetch` against `{base}/v1/chat/completions` with function calling. No SDK. |
| `command` | Spawns any command once per round (below). |
| `http` | POSTs the same JSON to a URL (below). |

All LLM adapters expose three tools to the model: `get_digest`, `get_current_code`,
`submit_brain({code, notes})`. Each round is a fresh, bounded conversation: a long **stable** system
prompt (rules + brain API + baseline code; cached) followed by the volatile round message (real seconds
left, earlier notes, digest, current code).

The Anthropic-format adapter follows Anthropic's SDK guidance: `thinking: {type: "adaptive"}`, explicit
`output_config.effort`, `tool_choice: {type: "auto"}` (current models reject forced tool choice), tools
with `strict: true` and `eager_input_streaming: true` with every parsed input validated before use,
`client.beta.messages.stream(...).finalMessage()`, `stop_reason` checked (`refusal`, `max_tokens`,
`pause_turn`) before content is used, explicit cache breakpoint on the system prompt plus automatic
caching for the tail of a round, `betas: ["server-side-fallback-2026-07-01"]` with
`fallbacks: "default"`, typed SDK errors. If a request is rejected with HTTP 400/422, one optional
feature at a time is dropped (fallbacks beta → eager input streaming → automatic caching → strict tools
→ effort → thinking), the request is retried, and the feature stays off for the rest of the match; the
agent log says which features were dropped.

### The gateway

The gateway adapters talk to an LLM gateway that speaks both wire formats and routes arbitrary model
ids to different providers, so the two agents can be different models.

| setting | value |
|---|---|
| URL | `ARENA_GATEWAY_URL`, default `http://localhost:3425` (a local gateway; point it at any OpenAI/Anthropic-compatible router). Per team: `ARENA_HOME_GATEWAY_URL`, `ARENA_AWAY_GATEWAY_URL`. |
| key | `ARENA_GATEWAY_KEY` (per team: `ARENA_HOME_GATEWAY_KEY`, `ARENA_AWAY_GATEWAY_KEY`); otherwise the file `~/.config/football-arena/gateway.key` (whitespace trimmed; a warning is logged if it is readable by other users — `chmod 600` it). With neither, the gateway adapters refuse to start, with a clear message (a `localhost` gateway needs no key). |
| model | free-form string per team (`--home-model`, `ARENA_HOME_MODEL`, or the start screen). |

The key is read on the server only. It is never logged, never put in an error message, never written
anywhere and never sent to the browser; the start screen's model pickers are filled from
`GET {base}/v1/models` fetched **server-side** (grouped by provider prefix, `:batch` variants hidden).
A model id that is not in that list is tried once with a tiny request before the match starts; if the
gateway refuses it the start fails with "`<id>` is not served by the gateway; closest available: …" —
nothing is substituted silently.

**What was verified against the gateway** (2026-11-28, one small request per format, plus one real edit round):

| check | remote gateway | local gateway (`localhost:3425`) |
|---|---|---|
| `GET /v1/models` | 43 ids; includes `claude/claude-opus-5-5` and `claude/claude-sonnet-5-5` | 25 ids; `claude/claude-sonnet-5-5` **not listed** but accepted when requested |
| Anthropic format, streaming, one tool, with adaptive thinking + `output_config.effort` + `strict` + `eager_input_streaming` + system `cache_control` + top-level `cache_control` + fallbacks beta | accepted, nothing had to be dropped (`claude/claude-haiku-4-5-20251001`) | accepted, nothing dropped (`claude/claude-haiku-4-5-20251001`, `claude/claude-sonnet-5-5`) |
| OpenAI format, one function tool | works (`claude/claude-haiku-4-5-20251001`) | works for `claude/claude-haiku-4-5-20251001`; a DeepSeek model answered 401 from its upstream provider |
| one full arena edit round (digest → `submit_brain` → validated → hot-swapped) | works: `claude/claude-haiku-4-5-20251001`, effort low, 42 s, ~17.7k input / ~5k output tokens | not run |

Not verified: non-Claude models through either format, cache *reads* (every request above was a first
request, so only cache writes were seen), and a full LLM-v-LLM match.

### Plugging in an external agent: `command`

```bash
node server/arena/main.js --home command --home-command "python3 my_agent.py" --away scripted
```

Once per round the command is started, receives **one JSON object on stdin** and must print **one JSON
object on stdout** (text around it is tolerated), then exit 0 within 180 s:

```jsonc
// stdin
{ "team": 0, "teamName": "…", "round": 3,
  "digest": { … },            // see "Feedback digest"
  "currentCode": "…",         // the brain that is live now
  "apiDocs": "…",             // docs/ARENA_BRAIN_API.md
  "baselineCode": "…",
  "lastResult": { "ok": false, "error": "[smoke] decide() threw …" } }   // result of the previous round's submission, or null
// stdout
{ "code": "function decide(view) { … }", "notes": "why I changed this" }
// or, to keep the current brain this round:
{ "skip": true }
```

### Plugging in an external agent: `http`

```bash
node server/arena/main.js --home http --home-url http://127.0.0.1:9000/edit --away scripted
```

The same request JSON is POSTed (`content-type: application/json`, optional
`Authorization: Bearer $ARENA_HOME_HTTP_TOKEN`); the response body is the same reply JSON.

## Spectator page (`/arena`)

Live match in the centre (the game's own renderer as a pure spectator: broadcast camera, no input), a
panel per agent (adapter and model, current version, its latest notes, code with a diff against the
previous version, sandbox health: ms per decision, errors, timeouts, invalid orders, restarts, and the
agent's log), a timeline of code swaps for both teams against match time with goals, a possession
sparkline and cumulative shots, a scoreboard with the match clock and the real time remaining, and the
start screen. Click a marker in the timeline to inspect that version; hover for its notes and what it
achieved while live. Any number of browsers can watch (`/arena-ws`). `?q=low` lowers render quality;
`?gl=0` turns the 3D view off.

HTTP API: `GET /arena/api/config`, `GET /arena/api/state`, `GET /arena/api/recordings`,
`GET /arena/recordings/<file>`, `POST /arena/api/start`
(`{home: {adapter, model?, effort?, minIntervalSec?}, away: {…}, minutes, seed}`), `POST /arena/api/stop`.

## Recordings, replay and video

### Replay files (always on)

Every arena match is written, while it is played, to
`recordings/<date>-<home>-vs-<away>-<id>.arena.gz` (the folder is git-ignored). The file is gzip over
newline-delimited JSON:

- line 1, the header: format id, seed, match length, team names and colours, the roster, both agents
  (adapter, model), limits, and the starting brain versions with their code;
- snapshot frames at 30 Hz (`k: "f"`), quantised and delta-encoded by `shared/recording.js`: positions and
  ball height to 1 cm, velocities to 0.1 m/s, facing to 1°, clocks to 1 ms; every numeric stream is stored
  as the integer change since the previous frame, everything else (animation, phase, score, set piece…)
  only when it changes; a full key frame every 150 frames (5 s) for seeking; match events ride on the frame
  they happened in;
- arena events (`k: "a"`): every brain version with its code, notes, wall-clock time, match minute, score
  at the swap and validation (smoke-test) result; rejections; sandbox incidents; goals; the stats timeline;
  sandbox health every 5 s;
- every digest sent to an agent (`k: "d"`), every agent log line (`k: "l"`), and the result (`k: "end"`).

Measured size: **about 165–195 KB per real minute, i.e. roughly 1.7–2 MB for a 10-minute match** (scripted agents; LLM
agents add their code versions and digests, typically a few hundred KB more). The file is flushed every
5 seconds, so a match that is interrupted still leaves a readable recording.

`shared/recording.js` (encoder, decoder, parser, random-access cursor) and `server/arena/recorder.js`
(the gzip file writer) know nothing about the arena: they take Snapshots plus their events, so the normal
game can use the same format later (it is **not** wired into the normal game yet).

### Watching a recording

**Recordings** in the arena page's header lists the files (date, teams, agents, length, size). Clicking one
opens the replay player (`/arena?replay=<file>`): the same renderer and side panels, with play/pause
(space), speed 0.5×–8×, a scrub bar with markers for goals (yellow) and code swaps (team colours), and
the code panels always showing the brain version that was live at the playhead. Clicking in the bottom
timeline also seeks.

### Video

- **In the browser** (live view and replay player; hover the match view for the bar): **● Record** starts
  capturing what you are watching, **■ Save** stops and downloads a WebM. In the replay player
  **Export video** plays the whole recording from the start at 1× and saves it when it ends. Options:
  720p at about 2.5 Mbit/s (default) or 1080p at about 5 Mbit/s, and an **overlay** switch that burns in
  the scoreboard, the clock and both agents' current brain version. Codec: VP9 if the browser offers it,
  otherwise VP8, then H.264 (`MediaRecorder.isTypeSupported`). Measured in Chrome 158: VP9, 1280×720,
  about 14.5 MB per minute. The match view panel is smaller than the output, so the picture is scaled up
  from the panel's resolution: enlarge the window (or use the off-line export) for a sharper video.
- **Off-line, frame by frame**:
  `node server/arena/export_video.js <recording> [--size 1280x720] [--fps 30] [--crf 30] [--out file.mp4] [--from sec] [--seconds n] [--no-overlay]`
  renders the recording in headless Chrome at the exact output size, one frame at a time, and pipes the
  frames to `ffmpeg` (H.264 MP4, `yuv420p`, faststart). It needs `ffmpeg` on the PATH, Google Chrome and
  `puppeteer-core`. **If ffmpeg is missing it says so and stops** (pointing at the in-browser export);
  nothing is installed for you. `--dump-frames <dir>` writes the rendered JPEG frames instead of encoding.

## Analysis workspace (`run_python`)

Every model-driven agent (`claude`, `gateway-anthropic`, `openai-compatible`) gets a private workspace and a
`run_python` tool, so it can analyse the match with pandas instead of relying on the digest alone.

- **What is in it** (refreshed before every call, all in the team's own frame, attacking +x):
  `tracking.csv` (the exact 10 Hz view its brain receives: all 22 players and the ball), `events.csv`
  (passes, shots, tackles, saves, fouls, goals, cards, whistles; teams named `me` / `opp`), `orders.csv` (its
  own brain's validated orders), `digests.jsonl`, `versions.csv` and `my_brain/v<N>.js` (its own versions),
  and `README.md` with the columns. `out/` and anything else it writes persist for the match.
- **Python:** 3.12 with pandas, numpy, scipy, matplotlib (Agg), scikit-learn and statsmodels, installed once
  with `server/arena/setup_python.sh` (into `~/.local/share/football-arena/pyenv`, or `ARENA_PYTHON_ENV`).
  Up to two new PNG figures per call are returned to Claude adapters as images. 45 s per call, output capped.
- **Isolation (macOS `sandbox-exec`, deny by default):** the script can read only its own workspace, the
  Python install and system libraries; write only its own workspace; no network (so it cannot reach this
  server's API, which shows both teams' code to spectators); no exec of anything but Python. Each workspace is
  a random mode-700 directory under the OS temp dir and the parent cannot be listed. Neither team's
  workspace ever contains the opponent's code, notes, orders, logs or intended receivers.
  `node server/arena/test_workspace.js` checks all of this: team 0 tries to read team 1's files, the repo, the
  gateway key and `/etc`, list the temp dir, open a socket, run `/bin/cat` and write into team 1's folder.
  All are refused.
- Workspaces are deleted when the next match starts. Without the Python environment (or off macOS) the tool
  is simply not offered and the server logs why. `command` and `http` agents get no workspace: they are
  processes or services the operator configured, and they run with the operator's own permissions.

## Safety notes

**Brain code is untrusted, model-written code.** Each team's brain runs in its own
`node:worker_threads` worker, inside a bare `vm` context:

- no `require`, `import`, `process`, timers, network, file system or `Date`; `eval` / `new Function`
  are disabled (`codeGeneration: {strings: false, wasm: false}`); the worker gets an empty environment;
- nothing but JSON strings crosses the boundary in either direction (no host object or host function is
  ever exposed), the view is deep-frozen, `Math.random` is a seeded generator;
- limits: 20 ms hard per call, wall clock (the call is cut off and that decision lost; three such hits
  within 10 s terminate the worker, which is restarted — and a version that has not yet proven itself, or whose
  worker dies three times in 30 s, is rolled back to the last good one), 4 ms
  rolling median (rollback after ~15 s over budget), 64 MB heap per worker, 8 KB of orders, 64 KB of
  source, a main-thread watchdog for a worker that stops answering;
- a brain that throws or returns garbage loses that decision (the built-in AI covers) and the incident
  is logged and reported to its author; orders are validated and clamped field by field.

**This is isolation against buggy or greedy code, not a hardened security boundary.** Node's `vm` is
explicitly not a security mechanism. A deliberately hostile brain could still:

- exploit a V8 / Node bug to escape the context and run with the server's privileges (files, network,
  the gateway key in the server's memory or key file);
- burn its full CPU allowance (up to 20 ms, ten times a second, on one core) and its memory allowance,
  and force repeated worker restarts — slowing its own team, and on a loaded machine the whole server;
- measure timing (no clock is exposed, but busy-loops and the 10 Hz cadence give a crude one) and try
  cache/timing side channels against other code in the same process;
- play in ways that are within the rules but degenerate (time-wasting, deliberately conceding).

It cannot, by design, read the opponent's code or state through the API, see the match object, or
affect physics and rules. If you run brains from sources you do not trust, run the arena server inside
a container or VM with no credentials mounted.

Other points:

- `POST /arena/api/start` and `/stop` are accepted **only from this machine** (loopback), with a
  same-origin and JSON content-type check, because starting a match spends the operator's model
  credits. `ARENA_ALLOW_REMOTE=1` opens them. Watching is open to anyone who can reach the port.
- The browser can choose an adapter, a model id, the effort and the edit interval — nothing else. The
  `command` string, the `http` URL, the gateway URL and all keys come only from the server's command
  line / environment / key file, so a web client can neither run commands nor redirect a key.
- Model output is treated as untrusted too: tool inputs are validated before use, and the only thing an
  agent can do is submit brain source, which goes through the sandbox above, and run Python inside its own
  workspace sandbox (see *Analysis workspace*).

## Files

```
shared/brain_api.js            view, order vocabulary + validation, order -> engine command, commander factory
shared/brains/baseline.js      the starting brain (plain script: read as text, never imported)
server/arena/match.js          ArenaMatch: live runner, hot-swap, versions, recovery / rollback
server/arena/sandbox.js        worker management, watchdog, off-line validation
server/arena/brainbox.js       the vm context (runs inside the workers)
server/arena/teamdata.js       per-team, team-relative match data (tracking, events, own orders, digests)
server/arena/workspace.js      private analysis workspace + sandboxed Python runner (run_python)
server/arena/setup_python.sh   installs the analysis Python (pandas, numpy, scipy, matplotlib, sklearn, statsmodels)
server/arena/test_workspace.js data files, pandas and team isolation checks
server/arena/brain_worker.js   per-team worker          server/arena/validate_worker.js   smoke-test worker
server/arena/stats.js          counters, shot classification, opponent profile
server/arena/feedback.js       the digest
server/arena/agents/*.js       adapters (common, scripted, claude, openai, command, http, index)
server/arena/server.js         HTTP API + /arena-ws + static files; createArena() is what gets mounted
server/arena/main.js           standalone entry        server/arena/build_ui.js   builds client/dist-arena
server/arena/recorder.js       recording file writer / reader (gzip NDJSON)   shared/recording.js   frame codec (not arena-specific)
server/arena/export_video.js   off-line MP4 export of a recording (needs ffmpeg)
server/arena/test.js           headless tests
client/arena.html, client/src/arena/{main,scene,code,replay,video}.js   spectator page, replay player, video capture
```
