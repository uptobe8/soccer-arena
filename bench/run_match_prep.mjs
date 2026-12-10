// Soccer Arena "prep" variant: before kick-off each LLM agent gets PREP real minutes of a solo scrimmage against the
// static baseline brain, on its own side of the pitch, with the same prompt and tools. Its final scrimmage brain then
// becomes its starting brain (v1) in the competitive match, which is otherwise identical to v1 (same pairing, side and seed).
// usage: node run_match_prep.mjs <id> <homeAgent> <awayAgent>   (agent specs: see agents.mjs) <seed> [minutes] [prepMinutes]
import fs from 'node:fs';
import path from 'node:path';
import { createArena } from './sim/server/arena/server.js';
import { side } from './agents.mjs';
const [id, home, away, seed, minutes = '10', prep = '3'] = process.argv.slice(2);
const OUT = path.resolve('prep');
for (const d of ['recordings', 'results']) fs.mkdirSync(path.join(OUT, d), { recursive: true });
const recordingsDir = path.join(OUT, 'recordings');
const log = (s) => console.log(`[${id}] ${s}`);
const dumpBrains = (st) => st.arena.T.map((T) => ({ team: T.team, rejections: T.rejections, versions: T.versions.map((v) => ({ n: v.n, source: v.source, notes: v.notes, code: v.code, proven: v.proven, liveAt: v.liveAt, endedAt: v.endedAt })) }));
const waitRecorded = async (st) => { for (let i = 0; i < 200 && !st.recorded; i++) await new Promise((r) => setTimeout(r, 100)); };

async function scrimmage(team, model) {
  // the agent keeps its real side (rosters differ); the other side is the static baseline
  const cfg = team === 0 ? { home: side(model), away: side('baseline') } : { home: side('baseline'), away: side(model) };
  const arena = createArena({ server: cfg, recordingsDir, log: (s) => log(`prep${team} ${s}`) });
  const st = await arena.startMatch({ home: {}, away: {}, minutes: +prep, seed: +seed + 100000 + team, allowShort: true });
  const r = await st.arena.done;
  const T = st.arena.T[team];
  const code = (T.live || T.versions[T.versions.length - 1]).code;
  fs.writeFileSync(path.join(OUT, 'results', `${id}.prep${team}.json`), JSON.stringify({ id, team, model, score: r.score, versions: T.versions.length, liveVersion: T.live?.n }, null, 2));
  fs.writeFileSync(path.join(OUT, 'results', `${id}.prep${team}.brains.json`), JSON.stringify(dumpBrains(st)));
  await waitRecorded(st); await arena.close();
  log(`prep${team} done: ${r.score.join('-')} vs baseline, starting brain = v${T.live?.n}`);
  return code;
}

const t0 = Date.now();
const names = [home, away];
const startCode = await Promise.all(names.map((m, t) => (m === 'baseline' ? null : scrimmage(t, m))));
const prepSec = (Date.now() - t0) / 1000;
const arena = createArena({ server: { home: side(home), away: side(away) }, recordingsDir, log });
const st = await arena.startMatch({ home: {}, away: {}, minutes: +minutes, seed: +seed, startCode });
const r = await st.arena.done;
const out = { id, variant: 'prep', prepMinutes: +prep, home, away, seed: +seed, minutes: +minutes, score: r.score, reason: r.reason, prepSec, wallSec: (Date.now() - t0) / 1000, finishedAt: new Date().toISOString() };
fs.writeFileSync(path.join(OUT, 'results', `${id}.brains.json`), JSON.stringify(dumpBrains(st)));
fs.writeFileSync(path.join(OUT, 'results', `${id}.json`), JSON.stringify(out, null, 2));
log(`RESULT ${home} ${r.score.join('-')} ${away} (${r.reason})`);
await waitRecorded(st); await arena.close(); process.exit(0);
