// Mirrored second leg: every v1 fixture replayed with home/away swapped and the SAME seed.
// usage: VARIANT=v1|prep CONC=n node launch_leg.mjs     (ids: b_<id> for v1, pb_<id> for prep)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { schedule, MODELS } from './schedule.mjs';
const VARIANT = process.env.VARIANT || 'v1';
const CONC = +(process.env.CONC || 8);
const pre = VARIANT === 'prep' ? 'pb_' : 'b_';
const resDir = VARIANT === 'prep' ? 'prep/results' : 'results';
const games = schedule().map((g) => ({ id: pre + g.id, home: g.away, away: g.home, seed: g.seed }));
const todo = games.filter((g) => !fs.existsSync(`${resDir}/${g.id}.json`));
console.log(`${new Date().toISOString()} ${VARIANT} leg B: ${todo.length} games, ${CONC} at a time`);
const model = (n) => (n === 'baseline' ? 'baseline' : MODELS[n]);
const run = (g) => new Promise((res) => {
  const log = fs.openSync(`logs/${g.id}.log`, 'a');
  const script = VARIANT === 'prep' ? 'run_match_prep.mjs' : 'run_match.mjs';
  const p = spawn(process.execPath, [script, g.id, model(g.home), model(g.away), String(g.seed), '10'], { stdio: ['ignore', log, log] });
  p.on('exit', (code) => { console.log(`${new Date().toISOString()} ${g.id} exit ${code}`); res(); });
});
const q = [...todo];
await Promise.all(Array.from({ length: CONC }, async () => { while (q.length) await run(q.shift()); }));
console.log(`${new Date().toISOString()} all done`);
