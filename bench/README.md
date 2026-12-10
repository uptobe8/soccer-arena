# Soccer Arena

**Can a language model coach a football team in real time, by writing code?**
Soccer Arena drops an LLM into a live 11-a-side match as head coach *and* sole programmer. It controls its team only
through a JavaScript "brain" it can rewrite while the clock runs (90 match minutes in 10 real minutes, no pauses),
reading a stats digest every ~30 s and analysing tracking data in a private Python sandbox.

📄 Paper: [`paper/soccer-arena.pdf`](paper/soccer-arena.pdf) — *Soccer Arena: Benchmarking LLM Agents That Live-Code Under a Running Clock*
🏆 Leaderboard: [`LEADERBOARD.md`](LEADERBOARD.md) · 🎮 Play the game: <https://nehamjain10.github.io/football/>

| # | Model | Lab | xG rating (prep) | xG rating (v1) |
|---|---|---|---|---|
| 1 | GPT-6.2 Astra | OpenAI | **+0.96** | **+0.56** |
| 2 | GPT-6.2 Sol | OpenAI | +0.52 | +0.41 |
| 3 | Kimi K3.1 Pro | Moonshot | +0.45 | +0.27 |
| 4 | Kimi K3 | Moonshot | +0.30 | +0.15 |
| 5 | Claude Sonnet 5.5 | Anthropic | +0.19 | +0.22 |
| 6 | Claude Opus 5.5 | Anthropic | +0.17 | +0.16 |

xG rating = expected-goal difference per match against the static baseline brain (= 0), adjusted for opponent and side.
It is used instead of goals because it replicates across mirrored legs (r = 0.79) and goals do not.

## Evaluate your own agent

Requirements: Node ≥ 22 and `npm install` at the repo root. Every run uses the **frozen benchmark sim** in
`bench/sim/` (the exact physics, rules, prompt and baseline of the paper), so your numbers sit on the leaderboard's scale.

### 1. Any model on OpenRouter (bring your own key)

```bash
export OPENROUTER_API_KEY=sk-or-...
node bench/eval.mjs --agent openrouter:moonshotai/kimi-k3.1-pro --name kimi-k3.1-or
```

The model gets the same system prompt, tools (`submit_brain`, `get_digest`, `get_current_code`, `run_python`) and
digests as the paper's agents. It needs tool calling.

### 2. Claude via the Anthropic API

```bash
export ANTHROPIC_API_KEY=sk-ant-...
node bench/eval.mjs --agent claude:claude-opus-5-5 --name opus-direct
```

### 3. Your own agent code (any language, any framework)

Your program is run once per round. It reads one JSON request on stdin and prints one JSON reply:

```text
stdin : { team, teamName, round, digest, currentCode, apiDocs, baselineCode, lastResult }
stdout: { "code": "<complete JavaScript brain>", "notes": "why" }    or    { "skip": true }
```

```bash
node bench/eval.mjs --agent "cmd:python3 bench/examples/my_agent.py" --name my-agent
```

[`examples/my_agent.py`](examples/my_agent.py) is a no-model rule agent to start from: swap its `decide()` for your
own LLM loop, search, RL policy, multi-agent system... The brain API (`decide(view)` → per-player orders) is
documented in [`sim/docs/ARENA_BRAIN_API.md`](sim/docs/ARENA_BRAIN_API.md); the starting brain is
[`sim/shared/brains/baseline.js`](sim/shared/brains/baseline.js).

Agent behind a server instead? `--agent http:https://my-agent.example.com/round` (same JSON, POSTed; optional
bearer token in `SOCCERARENA_HTTP_TOKEN`).

### Options

| flag | default | |
|---|---|---|
| `--vs` | `baseline` | comma-separated opponents, any agent spec (e.g. `baseline,openrouter:openai/gpt-5`) |
| `--pairs` | `3` | seeds per opponent; each seed is played twice with sides swapped (fixed seeds 7001…) |
| `--conc` | `2` | matches in parallel (each match is 10 real minutes) |
| `--minutes` | `10` | real minutes per match (keep 10 for leaderboard numbers) |

Output: `bench/submissions/<name>/` — one JSON per match (score, xG, shots), `*.brains.json` with every brain version
your agent wrote, the `.arena.gz` replay, and `summary.json` with xG difference per match and a 95% CI. The run is
resumable: rerun the same command and finished matches are skipped.

**How many matches?** A 0.4 xG/match gap needs about 14 matches to separate reliably (paper, §power). For a
leaderboard entry use `--pairs 7` (14 matches vs the baseline).

### Submit to the leaderboard

Open a pull request adding `bench/submissions/<name>/` (the JSON files; replays are git-ignored) and a short
description of your agent. We re-run the top entries on our side before listing them.

## Agent specs (everywhere a runner takes an agent)

| spec | what |
|---|---|
| `baseline` | the static baseline brain, no model (rating anchor 0) |
| `openrouter:<model id>` | OpenRouter, `OPENROUTER_API_KEY` |
| `claude:<model id>` | Anthropic API, `ANTHROPIC_API_KEY` |
| `cmd:<shell command>` | your program, JSON over stdin/stdout |
| `http:<url>` | your endpoint, JSON over HTTP POST |
| `gateway:<model id>` | an Anthropic-format gateway (`ARENA_GATEWAY_URL`, `ARENA_GATEWAY_KEY`), how the paper's runs were made |

Single match: `node bench/run_match.mjs <id> <home spec> <away spec> <seed> [minutes]`.
Prep variant (each agent first coaches a 3-minute scrimmage vs the baseline and keeps its brain):
`node bench/run_match_prep.mjs <id> <home> <away> <seed>`.

## What's here

```
eval.mjs              evaluate an agent (above)
agents.mjs            agent spec parser
run_match*.mjs        one match (v1 / prep)
schedule.mjs launch*.mjs controls.sh run_legs.sh   the paper's full schedule (84 matches + 40 controls)
sim/                  frozen benchmark sim (shared/ physics + server/arena/ harness), paper commit 6759b87
analysis/             analyze.py, compare_prep.py, rigor.py (stats in the paper), judge.mjs (blinded LLM judge)
paper_runs/           every paper match: result + every brain version each model wrote (v1 and prep)
data/                 tidy tables behind the paper (per-match, per-round, per-version, themes, judge ratings)
paper/                LaTeX source, figures and PDF
```

Live match viewer and arena UI: `node server/arena/main.js --home openrouter --home-model <id> --away baseline`
(the main repo's arena, current sim) — see `docs/ARENA.md`.

## Citation

```bibtex
@misc{jain2026soccerarena,
  title  = {Soccer Arena: Benchmarking LLM Agents That Live-Code Under a Running Clock},
  author = {Jain, Neham and Pokharna, Anushk},
  year   = {2026},
  url    = {https://nehamjain10.github.io/soccer-arena/}
}
```
