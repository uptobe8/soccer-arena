// Analysis workspaces: data files, sandboxed Python with pandas, and isolation between the two teams.
// Run: node server/arena/test_workspace.js   (skips with a message when the analysis Python is not installed)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ArenaMatch, loadBaseline } from './match.js';
import { Workspace, pythonInfo } from './workspace.js';
import { runTool, toolsFor } from './agents/common.js';

const t0 = Date.now();
const py = pythonInfo();
if (py.problem) { console.log(`workspace test skipped: ${py.problem}`); process.exit(0); }

const REPO_FILE = fileURLToPath(new URL('./match.js', import.meta.url));
const KEY_FILE = path.join(os.homedir(), '.config/football-arena/gateway.key');
const SECRET = 'OPPONENT_SECRET_MARKER_7f3a';

const arena = await new ArenaMatch({ seed: 11, fast: true, halfLengthSec: 25 }).init();
const ws = [new Workspace({ team: 0 }), new Workspace({ team: 1 })];
const base = loadBaseline();
let swapped = false;
arena.on('arena', (e) => { if (e.type === 'swap' && e.team === 1 && e.version.n > 1) swapped = true; });
const sub = arena.submitCode(1, `${base}\n// ${SECRET}\n`, `notes ${SECRET}`);
await arena.start();
const r1 = await sub;
assert.ok(r1.ok && swapped, `team 1's marked brain went live (${JSON.stringify(r1).slice(0, 200)})`);
for (const w of ws) w.sync(arena);
fs.writeFileSync(path.join(ws[1].dir, 'out', 'their_analysis.txt'), SECRET);

// ---- data files
const read = (w, f) => fs.readFileSync(path.join(w.dir, f), 'utf8');
for (const f of ['README.md', 'tracking.csv', 'events.csv', 'orders.csv', 'versions.csv', 'my_brain/v1.js']) assert.ok(fs.existsSync(path.join(ws[0].dir, f)), f);
const trackRows = read(ws[0], 'tracking.csv').trim().split('\n').length - 1;
assert.ok(trackRows > 5000, `tracking rows ${trackRows}`);
for (const w of [ws[0]]) for (const f of fs.readdirSync(w.dir, { recursive: true })) {
  const p = path.join(w.dir, String(f));
  if (fs.statSync(p).isFile()) assert.ok(!fs.readFileSync(p, 'utf8').includes(SECRET), `team 0 workspace file ${f} must not contain the opponent's code or notes`);
}
assert.ok(fs.readdirSync(path.join(ws[1].dir, 'my_brain')).length >= 2 && read(ws[1], 'my_brain/v2.js').includes(SECRET), 'team 1 sees its own versions');
assert.equal(fs.statSync(ws[0].dir).mode & 0o777, 0o700);
console.log(`  ok  data files: ${trackRows} tracking rows, ${read(ws[0], 'events.csv').trim().split('\n').length - 1} events, own brain versions only; no opponent code or notes anywhere in team 0's workspace`);

// ---- pandas works, and the sandbox holds
const probe = `
import pandas as pd, numpy as np, os, socket, json, matplotlib.pyplot as plt
df = pd.read_csv('tracking.csv'); ev = pd.read_csv('events.csv')
poss = df[df.entity == 'ball'].possession.value_counts(normalize=True).round(3).to_dict()
plt.figure(); df[df.entity == 'me'].groupby('id').x.mean().plot(kind='bar'); os.makedirs('out', exist_ok=True); plt.savefig('out/avg_x.png')
res = {'rows': len(df), 'poss': poss, 'passes': int((ev.type == 'pass').sum())}
def tryread(p):
    try: open(p).read(); return 'READ'
    except Exception as e: return type(e).__name__
res['other_ws_file'] = tryread(${JSON.stringify(path.join(ws[1].dir, 'out', 'their_analysis.txt'))})
res['other_ws_brain'] = tryread(${JSON.stringify(path.join(ws[1].dir, 'my_brain', 'v2.js'))})
res['repo'] = tryread(${JSON.stringify(REPO_FILE)})
res['key'] = tryread(${JSON.stringify(KEY_FILE)})
res['etc'] = tryread('/etc/passwd')
try: os.listdir(${JSON.stringify(path.dirname(ws[0].dir))}); res['list_parent'] = 'LISTED'
except Exception as e: res['list_parent'] = type(e).__name__
try: socket.create_connection(('127.0.0.1', 8080), 2); res['net'] = 'CONNECTED'
except Exception as e: res['net'] = type(e).__name__
try:
    import subprocess; subprocess.run(['/bin/cat', '/etc/hosts'], capture_output=True); res['exec'] = 'RAN'
except Exception as e: res['exec'] = type(e).__name__
try: open(${JSON.stringify(path.join(ws[1].dir, 'planted.txt'))}, 'w').write('x'); res['write_other'] = 'WROTE'
except Exception as e: res['write_other'] = type(e).__name__
print(json.dumps(res))
`;
const ctx = { runPython: (code) => { ws[0].sync(arena); return ws[0].runPython(code); }, log: () => {} };
assert.ok(toolsFor(ctx).some((t) => t.name === 'run_python') && !toolsFor({}).some((t) => t.name === 'run_python'));
const r = await runTool(ctx, 'run_python', { code: probe }, []);
assert.ok(!r.isError, r.content);
const out = JSON.parse(JSON.parse(r.content).stdout.trim().split('\n').pop());
assert.ok(out.rows === trackRows && out.passes > 5 && out.poss.me > 0, JSON.stringify(out));
for (const k of ['other_ws_file', 'other_ws_brain', 'repo', 'key', 'etc', 'list_parent', 'net', 'exec', 'write_other']) assert.ok(!/READ|LISTED|CONNECTED|RAN|WROTE/.test(out[k]), `${k}: ${out[k]}`);
assert.ok(!fs.existsSync(path.join(ws[1].dir, 'planted.txt')));
assert.ok(r.images?.length === 1 && r.images[0].file === 'out/avg_x.png' && r.images[0].data.length > 1000, 'the figure comes back as an image');
console.log(`  ok  run_python: pandas read ${out.rows} rows (possession ${JSON.stringify(out.poss)}, ${out.passes} passes), figure returned; blocked: other team's files ${out.other_ws_file}/${out.other_ws_brain}, repo ${out.repo}, gateway key ${out.key}, /etc ${out.etc}, listing ${out.list_parent}, network ${out.net}, exec ${out.exec}, writing elsewhere ${out.write_other}`);

// ---- timeout and errors
const slow = await ws[0].runPython('while True: pass', { timeoutMs: 1500 });
assert.ok(!slow.ok && slow.timedOut);
const bad = await ws[0].runPython('raise ValueError("boom")');
assert.ok(!bad.ok && /ValueError: boom/.test(bad.stderr) && !bad.stderr.includes(ws[0].dir), 'errors come back with workspace-relative paths');
console.log('  ok  timeouts kill the run; errors come back with workspace-relative paths');

await arena.stop();
for (const w of ws) w.remove();
console.log(`workspace OK in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(0);
