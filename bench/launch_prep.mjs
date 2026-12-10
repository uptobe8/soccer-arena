// Runs the schedule, CONC matches at a time, skipping games that already have results/<id>.json (resumable).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { schedule, MODELS } from './schedule.mjs';
const CONC = +(process.env.CONC || 7);
const todo = schedule().filter((g) => !fs.existsSync(`prep/results/p_${g.id}.json`));
console.log(`${new Date().toISOString()} ${todo.length} games to run, ${CONC} at a time`);
const model = (n) => (n === 'baseline' ? 'baseline' : MODELS[n]);
async function run(g) {
  return new Promise((res) => {
    const log = fs.openSync(`logs/p_${g.id}.log`, 'a');
    const p = spawn(process.execPath, ['run_match_prep.mjs', 'p_' + g.id, model(g.home), model(g.away), String(g.seed), '10'], { stdio: ['ignore', log, log] });
    p.on('exit', (code) => { console.log(`${new Date().toISOString()} ${g.id} exit ${code}`); res(); });
  });
}
const q = [...todo];
await Promise.all(Array.from({ length: CONC }, async () => { while (q.length) await run(q.shift()); }));
console.log(`${new Date().toISOString()} all done`);
