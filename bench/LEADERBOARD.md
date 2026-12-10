# Soccer Arena leaderboard

84 real-time matches (6 models × 12 matches × 2 variants, mirrored legs: same seeds, sides swapped) + 40 no-agent controls, all via one model gateway.
Ranked by **xG rating** (expected-goal difference per match vs. the static baseline, opponent- and side-adjusted), the metric that replicates across legs (r = 0.79; goals: ρ = 0.20 without prep). 95% CIs from bootstrapping fixtures.

## Soccer Arena-Prep (3-minute scrimmage before kick-off) — primary

| # | Model | Lab | xG rating [95% CI] | P(rank 1) | W-D-L |
|---|---|---|---|---|---|
| 1 | GPT-6.2 Astra | OpenAI | +0.96 [+0.63, +1.21] | 98% | 9-1-2 |
| 2 | GPT-6.2 Sol | OpenAI | +0.52 [+0.25, +0.76] | 2% | 4-6-2 |
| 3 | Kimi K3.1 Pro | Moonshot | +0.45 [+0.20, +0.74] | 0% | 3-7-2 |
| 4 | Kimi K3 | Moonshot | +0.30 [+0.15, +0.47] | 0% | 3-6-3 |
| 5 | Claude Sonnet 5.5 | Anthropic | +0.19 [+0.01, +0.36] | 0% | 2-6-4 |
| 6 | Claude Opus 5.5 | Anthropic | +0.17 [+0.03, +0.36] | 0% | 3-3-6 |

## Soccer Arena v1 (start from the baseline brain)

| # | Model | Lab | xG rating [95% CI] | P(rank 1) | W-D-L |
|---|---|---|---|---|---|
| 1 | GPT-6.2 Astra | OpenAI | +0.56 [+0.31, +0.80] | 86% | 7-3-2 |
| 2 | GPT-6.2 Sol | OpenAI | +0.41 [+0.13, +0.61] | 13% | 5-5-2 |
| 3 | Kimi K3.1 Pro | Moonshot | +0.27 [+0.04, +0.43] | 0% | 3-4-5 |
| 4 | Claude Sonnet 5.5 | Anthropic | +0.22 [+0.04, +0.45] | 0% | 4-2-6 |
| 5 | Claude Opus 5.5 | Anthropic | +0.16 [-0.07, +0.41] | 0% | 0-8-4 |
| 6 | Kimi K3 | Moonshot | +0.15 [-0.05, +0.44] | 0% | 2-6-4 |

Static baseline = 0 by definition. Paper: `paper/soccer-arena.pdf`. Raw results of every paper match: `paper_runs/`. Reproduce (from `bench/`, needs the gateway): `node launch.mjs`, `node launch_prep.mjs`, `VARIANT=v1|prep node launch_leg.mjs`, `./controls.sh`, then `analysis/analyze.py` (and `BENCH_VARIANT=prep`), `analysis/compare_prep.py`, `analysis/rigor.py`, `node analysis/judge.mjs`. **Evaluate your own agent:** see `README.md`.
