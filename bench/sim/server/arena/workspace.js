// Private analysis workspace for ONE team's agent, plus a sandboxed Python runner (pandas, numpy, scipy,
// matplotlib, scikit-learn, statsmodels).
//
// Isolation (macOS sandbox-exec, deny-by-default profile, one per workspace):
//   - reads: this team's workspace, the Python install, and system libraries only. Not the other team's workspace,
//     not the repo (so not the opponent's code, the recordings or the server), not ~/.config (the gateway key);
//   - writes: this team's workspace only;
//   - no network (so no reaching the arena HTTP API, which serves both teams' code to spectators);
//   - no exec of anything but the Python interpreter (no shell, no cat);
//   - wall-clock timeout, output caps, a clean environment.
// Each workspace is a fresh random directory (mode 700) under the OS temp dir; the two teams' directories are not
// discoverable from each other (listing the parent is denied too).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { TRACKING_COLS, ORDER_COLS, EVENT_COLS, csvRow } from './teamdata.js';

export const PY_ENV_DIR = process.env.ARENA_PYTHON_ENV || path.join(os.homedir(), '.local/share/football-arena/pyenv');
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const OUT_CAP = 16000, IMG_CAP = 900 * 1024, MAX_IMAGES = 2;

let pyInfo; // { python, prefixes } or { problem }
export function pythonInfo() {
  if (pyInfo) return pyInfo;
  const python = path.join(PY_ENV_DIR, 'bin/python');
  try {
    if (process.platform !== 'darwin' || !fs.existsSync(SANDBOX_EXEC)) throw new Error('the Python sandbox needs macOS sandbox-exec');
    if (!fs.existsSync(python)) throw new Error(`no analysis Python at ${PY_ENV_DIR}: run server/arena/setup_python.sh`);
    const real = fs.realpathSync(python); // the interpreter the venv links to (e.g. a uv-managed CPython)
    const base = path.dirname(path.dirname(real));
    pyInfo = { python, prefixes: [...new Set([fs.realpathSync(PY_ENV_DIR), base])] };
  } catch (e) { pyInfo = { problem: String(e.message || e) }; }
  return pyInfo;
}

const q = (s) => JSON.stringify(s); // SBPL string literal (paths contain no quotes we allow; JSON escaping is compatible)

function profile(ws, prefixes) {
  return `(version 1)
(deny default)
(allow process-fork)
(allow process-exec ${prefixes.map((p) => `(subpath ${q(p)})`).join(' ')})
(allow signal (target self))
(allow sysctl-read)
(allow file-read-metadata)
(allow file-read* ${prefixes.map((p) => `(subpath ${q(p)})`).join(' ')} (subpath ${q(ws)})
  (literal "/") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes")
  (subpath "/private/var/db/dyld") (subpath "/private/var/db/timezone") (subpath "/Library/Apple/System") (literal "/private/etc/localtime")
  (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom"))
(allow file-write* (subpath ${q(ws)}) (literal "/dev/null"))
(allow file-ioctl (literal "/dev/null"))
(deny network*)
`;
}

const README = `# Your team's analysis workspace

Private to your team: the other coach cannot read it, and you cannot read theirs. Python here has pandas, numpy,
scipy, matplotlib (Agg backend: save figures with plt.savefig('out/name.png')), scikit-learn and statsmodels.
No network, and nothing outside this folder is readable. Files are refreshed just before each run_python call.

Coordinates are YOUR team's frame, the same as your brain's view: you always attack +x (opponent goal at x = +52.5,
your goal at x = -52.5), z is across the pitch (-34..34). Units: metres, seconds, m/s. clock = match minute 0..90.

## tracking.csv  (10 rows per second per entity: the exact view your brain receives)
${TRACKING_COLS.join(', ')}
  entity: ball | me | opp.  id: player id 0..10 within that team (the id your orders use).
  possession: me | opp | loose (loose includes passes in flight and dead-ball phases; filter phase == 'play' for open play).  y: ball height (ball rows only).  state: the player's sim state.
  Example: df = pd.read_csv('tracking.csv'); me = df[df.entity == 'me']

## events.csv  (match events)
${EVENT_COLS.join(', ')}
  team: me | opp.  player / other: "me:7" or "opp:3" (for a pass, other = the receiver; for a tackle/foul, the victim).
  types: pass, shot, kick, deflect, tackle (detail won/missed), save, foul, goal, card, whistle (detail = reason), substitution.

## orders.csv  (YOUR brain's validated orders, one row per player per decision)
${ORDER_COLS.join(', ')}
  params: JSON of the order's fields (x, z, targetId, toId, kind, ...).

## digests.jsonl  (every digest you were given, one JSON object per line)
## my_brain/  (every version of YOUR brain: v<N>.js) and versions.csv (when each went live, its notes)
## out/  (write anything you like here or anywhere in this folder; it persists for the rest of the match)
`;

export class Workspace {
  constructor({ team, root } = {}) {
    this.team = team;
    const base = root || os.tmpdir();
    this.dir = fs.realpathSync(fs.mkdtempSync(path.join(base, 'arena-ws-')));
    fs.chmodSync(this.dir, 0o700);
    for (const d of ['my_brain', 'out', '.runs', '.tmp']) fs.mkdirSync(path.join(this.dir, d), { recursive: true });
    fs.writeFileSync(path.join(this.dir, 'README.md'), README);
    this.written = { tracking: 0, orders: 0, events: 0, digests: 0 };
    this.runs = 0;
    for (const [f, cols] of [['tracking.csv', TRACKING_COLS], ['orders.csv', ORDER_COLS], ['events.csv', EVENT_COLS]]) fs.writeFileSync(path.join(this.dir, f), csvRow(cols) + '\n');
    fs.writeFileSync(path.join(this.dir, 'digests.jsonl'), '');
  }

  /** Append new rows from the arena's TeamData and refresh the brain versions. Cheap: append-only. */
  sync(arena) {
    const D = arena.teamData[this.team], T = arena.T[this.team];
    const append = (key, file, rows) => {
      const n = this.written[key];
      if (rows.length > n) { fs.appendFileSync(path.join(this.dir, file), rows.slice(n).join('\n') + '\n'); this.written[key] = rows.length; }
    };
    append('tracking', 'tracking.csv', D.tracking);
    append('orders', 'orders.csv', D.orders);
    append('events', 'events.csv', D.events);
    append('digests', 'digests.jsonl', D.digests);
    const lines = [csvRow(['version', 'source', 'live_from_clock', 'live_to_clock', 'score_at_swap_me', 'score_at_swap_opp', 'notes'])];
    for (const v of T.versions) { // OWN versions only
      const f = path.join(this.dir, 'my_brain', `v${v.n}.js`);
      if (!fs.existsSync(f)) fs.writeFileSync(f, v.code);
      lines.push(csvRow([v.n, v.source, v.liveAt?.clock ?? '', v.endedAt?.clock ?? '', v.liveAt?.score?.[this.team] ?? '', v.liveAt?.score?.[1 - this.team] ?? '', v.notes]));
    }
    fs.writeFileSync(path.join(this.dir, 'versions.csv'), lines.join('\n') + '\n');
  }

  _images(before) {
    const out = [];
    const walk = (d, depth) => {
      if (depth > 2) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const f = path.join(d, e.name);
        if (e.isDirectory()) walk(f, depth + 1);
        else if (/\.png$/i.test(e.name)) { const st = fs.statSync(f); if (st.mtimeMs >= before && st.size <= IMG_CAP) out.push({ file: path.relative(this.dir, f), mtime: st.mtimeMs }); }
      }
    };
    try { walk(this.dir, 0); } catch { /* ignore */ }
    return out.sort((a, b) => b.mtime - a.mtime).slice(0, MAX_IMAGES).map((i) => ({ file: i.file, mediaType: 'image/png', data: fs.readFileSync(path.join(this.dir, i.file)).toString('base64') }));
  }

  /**
   * Run Python source inside the sandbox, cwd = workspace. Never throws.
   * -> { ok, exitCode, timedOut, stdout, stderr, ms, images: [{file, mediaType, data(base64)}] , error? }
   */
  runPython(code, { timeoutMs = 45000 } = {}) {
    const info = pythonInfo();
    if (info.problem) return Promise.resolve({ ok: false, error: info.problem });
    const n = ++this.runs, file = path.join(this.dir, '.runs', `run_${n}.py`);
    fs.writeFileSync(file, String(code));
    const started = Date.now();
    const env = { HOME: this.dir, TMPDIR: path.join(this.dir, '.tmp'), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', MPLBACKEND: 'Agg', MPLCONFIGDIR: path.join(this.dir, '.tmp'), PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1', OPENBLAS_NUM_THREADS: '2', OMP_NUM_THREADS: '2' };
    return new Promise((resolve) => {
      let stdout = '', stderr = '', timedOut = false, done = false;
      const child = spawn(SANDBOX_EXEC, ['-p', profile(this.dir, info.prefixes), info.python, '-I', '-B', file], { cwd: this.dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const cap = (s, d) => (s.length < OUT_CAP * 2 ? s + d : s);
      child.stdout.on('data', (d) => { stdout = cap(stdout, d.toString()); });
      child.stderr.on('data', (d) => { stderr = cap(stderr, d.toString()); });
      const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } } };
      const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
      const finish = (exitCode, error) => {
        if (done) return; done = true; clearTimeout(timer);
        const trim = (s) => (s.length > OUT_CAP ? `${s.slice(0, OUT_CAP)}\n... [${s.length - OUT_CAP} more characters cut]` : s);
        const scrub = (s) => s.split(this.dir + '/').join('').split(this.dir).join('.'); // workspace-relative paths only
        resolve({ ok: !timedOut && exitCode === 0 && !error, exitCode, timedOut, stdout: scrub(trim(stdout)), stderr: scrub(trim(stderr)), ms: Date.now() - started, images: this._images(started - 1), ...(error ? { error } : {}) });
      };
      child.on('error', (e) => finish(null, String(e.message || e)));
      child.on('close', (c) => finish(c));
    });
  }

  remove() { try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
}
