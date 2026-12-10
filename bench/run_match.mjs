// Soccer Arena: run ONE arena match headless (paper runs used the sim at commit 6759b87) and write a result JSON.
// usage: node run_match.mjs <id> <homeAgent> <awayAgent>   (agent specs: see agents.mjs) <seed> [minutes]
import fs from 'node:fs';
import path from 'node:path';
import { createArena } from './sim/server/arena/server.js';
import { side } from './agents.mjs';
const [id, home, away, seed, minutes = '10'] = process.argv.slice(2);
for (const d of [process.env.RESULTS_DIR || 'results']) fs.mkdirSync(path.resolve(d), { recursive: true });
const recordingsDir = path.resolve(process.env.RECORDINGS_DIR || 'recordings');
const arena = createArena({ server: { home: side(home), away: side(away) }, recordingsDir, log: (s) => console.log(`[${id}] ${s}`) });
const t0 = Date.now();
const fast = home === 'baseline' && away === 'baseline'; // the no-agent control needs no wall clock
const st = await arena.startMatch({ home: {}, away: {}, minutes: +minutes, seed: +seed, fast, halfLengthSec: fast ? +minutes * 30 : undefined });
const r = await st.arena.done;
const xg = st.arena.stats.cum.map((c) => +c.xg.toFixed(3)), shots = st.arena.stats.cum.map((c) => c.shots);
const out = { id, home, away, seed: +seed, minutes: +minutes, score: r.score, xg, shots, reason: r.reason, wallSec: (Date.now() - t0) / 1000, finishedAt: new Date().toISOString() };
// brain versions live only in memory (the agent workspace is deleted at the end): keep every version's code for the analysis
const brains = st.arena.T.map((T) => ({ team: T.team, rejections: T.rejections, versions: T.versions.map((v) => ({ n: v.n, source: v.source, notes: v.notes, code: v.code, proven: v.proven, liveAt: v.liveAt, endedAt: v.endedAt })) }));
fs.writeFileSync(path.resolve(process.env.RESULTS_DIR || 'results', `${id}.brains.json`), JSON.stringify(brains));
fs.writeFileSync(path.resolve(process.env.RESULTS_DIR || 'results', `${id}.json`), JSON.stringify(out, null, 2));
console.log(`[${id}] RESULT ${home} ${r.score.join('-')} ${away} (${r.reason}) · xG ${xg.join('-')}`);
// the server writes the 'end' record and closes the gzip asynchronously after `done`: wait for it, or the file is truncated
for (let i = 0; i < 200 && !st.recorded; i++) await new Promise((r) => setTimeout(r, 100));
await arena.close(); process.exit(0);
