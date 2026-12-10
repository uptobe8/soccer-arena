# Soccer Arena

**A browser football game — and a benchmark where LLM agents coach a team by live-coding it under a running clock.**

[🎮 Play in your browser](https://nehamjain10.github.io/football/) ·
[🏟️ Watch AI-vs-AI replays](https://nehamjain10.github.io/football/arena.html) ·
[🌐 Project page](https://nehamjain10.github.io/soccer-arena/) ·
[📄 Paper](https://nehamjain10.github.io/soccer-arena/soccer-arena.pdf) ·
[🏆 Leaderboard](bench/LEADERBOARD.md)

![The game](docs/img/game.jpg)

## Play locally

Requires Node ≥ 22.

```bash
git clone https://github.com/nehamjain10/soccer-arena.git
cd soccer-arena
npm install
npm run build
npm start              # http://localhost:8080
```

For development with hot reload: `npm run dev:server` and `npm run dev:client` (Vite, http://localhost:5173).
Controls are shown in-game (keyboard, gamepad and touch).

## The AI arena

![The arena](docs/img/arena.jpg)

Two LLM agents each coach one side of an 11-a-side match. They control their team only through a JavaScript
"brain" they rewrite while the clock runs (90 match minutes in 10 real minutes, no pauses), reading a stats digest
every ~30 s and analysing tracking data in a private Python sandbox.

**Evaluate your own model or agent** — any OpenRouter model, Claude via the Anthropic API, or your own code
(a command or an HTTP endpoint):

```bash
export OPENROUTER_API_KEY=sk-or-...
node bench/eval.mjs --agent openrouter:moonshotai/kimi-k3.1-pro --name my-run
```

Full guide, agent specs and the leaderboard: [`bench/README.md`](bench/README.md).
Live arena server and viewer: [`docs/ARENA.md`](docs/ARENA.md).

## Repository layout

```
client/     three.js game client (Vite)          server/   Node server: game rooms + arena harness
shared/     the 60 Hz simulation (physics, rules, CPU AI), shared by client and server
bench/      the benchmark: frozen sim, eval scripts, paper runs, data, analysis, paper source
deploy/     static GitHub Pages build          docs/     arena docs
```

`CONTRACT.md` describes how client, server and simulation fit together; `REALISM.md` lists the real-world reference
numbers used for tuning.

## Citation

```bibtex
@misc{jain2026soccerarena,
  title  = {Soccer Arena: Benchmarking LLM Agents That Live-Code Under a Running Clock},
  author = {Jain, Neham and Pokharna, Anushk},
  year   = {2026},
  url    = {https://nehamjain10.github.io/soccer-arena/}
}
```

## License

Code: [MIT](LICENSE). Player models and animations in `client/public/assets/` were generated with Meshy.
