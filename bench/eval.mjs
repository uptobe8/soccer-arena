#!/usr/bin/env node
// Soccer Arena: evaluate YOUR agent on the frozen benchmark sim and place it on the leaderboard scale.
//
//   node bench/eval.mjs --agent openrouter:moonshotai/kimi-k3.1-pro --name kimi-or
//   node bench/eval.mjs --agent "cmd:python3 bench/examples/my_agent.py" --name my-agent
//   node bench/eval.mjs --agent claude:claude-opus-5-5 --name opus --vs baseline,openrouter:openai/gpt-5 --pairs 3
//
// Each opponent is played on --pairs fixed seeds, twice per seed (sides swapped, same seed), so roster/side and
// luck of the draw cancel. The xG rating vs the static baseline (= 0) is on the same scale as the paper's leaderboard.
// Results: bench/submissions/<name>/<id>.json (+ .brains.json with every code version the agent wrote).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { side } from './agents.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((a, k, i, v) => (k.startsWith('--') ? [...a, [k.slice(2), v[i + 1] && !v[i + 1].startsWith('--') ? v[i + 1] : true]] : a), []));
if (!args.agent || args.help) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(args.help ? 0 : 1);
}
side(args.agent); // validates the spec
const name = String(args.name || args.agent).replace(/[^\w.-]+/g, '_').slice(0, 60);
const opponents = String(args.vs || 'baseline').split(',').map((s) => s.trim()).filter(Boolean);
const pairs = Math.max(1, +(args.pairs || 3)), minutes = +(args.minutes || 10), conc = Math.max(1, +(args.conc || 2));
const SEEDS = [7001, 7002, 7003, 7004, 7005, 7006, 7007, 7008, 7009, 7010]; // fixed evaluation seeds, the same for every submission
const dir = path.join(HERE, 'submissions', name);
fs.mkdirSync(path.join(dir, 'recordings'), { recursive: true });

const games = [];
opponents.forEach((opp, oi) => SEEDS.slice(0, pairs).forEach((seed) => {
  const tag = opp === 'baseline' ? 'bl' : `o${oi}`;
  games.push({ id: `${tag}_${seed}_a`, home: args.agent, away: opp, seed, me: 0, opp });
  games.push({ id: `${tag}_${seed}_b`, home: opp, away: args.agent, seed, me: 1, opp });
}));
const todo = games.filter((g) => !fs.existsSync(path.join(dir, `${g.id}.json`)));
console.log(`${name}: ${games.length} matches (${todo.length} to play, ${conc} at a time, ${minutes} real minutes each)`);
const run = (g) => new Promise((res) => {
  const p = spawn(process.execPath, [path.join(HERE, 'run_match.mjs'), g.id, g.home, g.away, String(g.seed), String(minutes)],
    { cwd: dir, env: { ...process.env, RESULTS_DIR: dir, RECORDINGS_DIR: path.join(dir, 'recordings') }, stdio: ['ignore', 'pipe', 'pipe'] });
  const logf = fs.createWriteStream(path.join(dir, `${g.id}.log`));
  p.stdout.on('data', (d) => { logf.write(d); const s = String(d); if (s.includes('RESULT')) process.stdout.write(s.trim().split('\n').filter((l) => l.includes('RESULT')).join('\n') + '\n'); });
  p.stderr.pipe(logf);
  p.on('exit', (code) => { if (code) console.log(`${g.id} exited with code ${code} (see ${path.join(dir, g.id + '.log')})`); res(); });
});
const q = [...todo];
await Promise.all(Array.from({ length: conc }, async () => { while (q.length) await run(q.shift()); }));

// ---- summary
const rows = games.map((g) => { try { return { ...g, r: JSON.parse(fs.readFileSync(path.join(dir, `${g.id}.json`), 'utf8')) }; } catch { return null; } }).filter((x) => x?.r?.xg);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const summary = { name, agent: args.agent, minutes, sim: 'soccer-arena-v1 (frozen, commit 6759b87)', opponents: {} };
for (const opp of opponents) {
  const R = rows.filter((x) => x.opp === opp);
  if (!R.length) continue;
  const xgd = R.map((x) => x.r.xg[x.me] - x.r.xg[1 - x.me]), gd = R.map((x) => x.r.score[x.me] - x.r.score[1 - x.me]);
  // bootstrap over seeds (both legs of a seed stay together)
  const bySeed = Object.values(Object.groupBy(R.map((x, i) => ({ s: x.seed, d: xgd[i] })), (o) => o.s)).map((v) => v.map((o) => o.d));
  const boots = [];
  for (let b = 0; b < 4000; b++) { const pick = bySeed.map(() => bySeed[Math.floor(Math.random() * bySeed.length)]).flat(); boots.push(mean(pick)); }
  boots.sort((a, b) => a - b);
  summary.opponents[opp] = { matches: R.length, W: gd.filter((d) => d > 0).length, D: gd.filter((d) => d === 0).length, L: gd.filter((d) => d < 0).length,
    xgdPerMatch: +mean(xgd).toFixed(3), ci95: [+boots[Math.floor(0.025 * boots.length)].toFixed(3), +boots[Math.floor(0.975 * boots.length)].toFixed(3)] };
}
fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log('\n' + JSON.stringify(summary, null, 2));
const bl = summary.opponents.baseline;
if (bl) {
  const LB = { 'GPT-6.2 Astra': 0.56, 'GPT-6.2 Sol': 0.41, 'Kimi K3.1 Pro': 0.27, 'Claude Sonnet 5.5': 0.22, 'Claude Opus 5.5': 0.16, 'Kimi K3': 0.15, 'Static baseline': 0 }; // paper, v1 xG ratings
  const all = Object.entries({ ...LB, [`>> ${name}`]: bl.xgdPerMatch }).sort((a, b) => b[1] - a[1]);
  console.log(`\nxG rating vs the baseline (Soccer Arena v1 scale; yours from ${bl.matches} matches vs the baseline only, 95% CI [${bl.ci95.join(', ')}]):`);
  all.forEach(([n, v], i) => console.log(`${String(i + 1).padStart(2)}. ${n.padEnd(24)} ${v >= 0 ? '+' : ''}${v.toFixed(2)}`));
  console.log(`\nAbout 14 matches separate a 0.4 xG/match gap reliably (paper, power analysis): use --pairs 7 for a leaderboard entry.`);
}
