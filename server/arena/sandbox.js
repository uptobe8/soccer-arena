// Host side of the brain sandbox: one worker thread per team (brain_worker.js) with memory limits and a
// watchdog, plus the off-line validator (validate_worker.js). The vm timeout inside the worker is the primary
// time limit; the watchdog here is the backstop that terminates a worker which stops answering at all.
import { Worker } from 'node:worker_threads';
import { LIMITS } from '../../shared/brain_api.js';
import { syntaxError } from './brainbox.js';

const resourceLimits = (mb) => ({ maxOldGenerationSizeMb: mb, maxYoungGenerationSizeMb: Math.max(4, mb >> 3), codeRangeSizeMb: 16, stackSizeMb: 2 });
const workerOpts = (data, mb) => ({ workerData: data, resourceLimits: resourceLimits(mb), env: {}, argv: [], execArgv: [], stdin: false, stdout: true, stderr: true });

export class TeamSandbox {
  constructor({ team, limits = {} }) {
    this.team = team; this.limits = { ...LIMITS, ...limits };
    this.worker = null; this.ready = false; this.busy = false; this.seq = 0; this.pending = new Map();
    this.onCrash = null; // (reason) => void : the worker died outside a request
  }

  _spawn() {
    const w = new Worker(new URL('./brain_worker.js', import.meta.url), workerOpts({ limits: this.limits }, this.limits.memoryMb));
    this.worker = w;
    w.stdout?.resume(); w.stderr?.resume(); // brain code has no console of the host; drain anyway
    w.on('message', (msg) => { const p = this.pending.get(msg?.id); if (!p) return; this.pending.delete(msg.id); clearTimeout(p.timer); p.resolve(msg); });
    const dead = (reason) => {
      if (this.worker !== w) return;
      this.worker = null; this.ready = false; this.busy = false;
      const had = this.pending.size > 0;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.resolve({ crashed: true, error: reason }); }
      this.pending.clear();
      if (!had && this.onCrash) this.onCrash(reason);
    };
    w.on('error', (e) => dead(e?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? `memory limit of ${this.limits.memoryMb} MB exceeded` : `worker error: ${String(e?.message).slice(0, 200)}`));
    w.on('exit', () => dead('worker exited'));
  }

  _rpc(msg, watchdogMs) {
    if (!this.worker) this._spawn();
    const id = ++this.seq, w = this.worker;
    return new Promise((resolve) => {
      const timer = setTimeout(() => setImmediate(() => { // let an answer that is already queued win over the timer
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        if (this.worker === w) { this.worker = null; this.ready = false; this.busy = false; for (const p of this.pending.values()) { clearTimeout(p.timer); p.resolve({ crashed: true, error: 'worker terminated' }); } this.pending.clear(); }
        w.terminate();
        resolve({ watchdog: true, error: `no answer within ${watchdogMs} ms: worker terminated` });
      }), watchdogMs);
      this.pending.set(id, { resolve, timer });
      w.postMessage({ ...msg, id });
    });
  }

  /** (Re)load code into the worker. A failed load leaves the previously loaded brain in place. */
  async load(code, info, seed, oldState = '') {
    const r = await this._rpc({ type: 'load', code, info: JSON.stringify(info), seed, oldState }, 3000);
    if (r.ok) this.ready = true;
    return r.ok ? { ok: true, logs: r.logs || [] } : { ok: false, error: r.error || 'load failed' };
  }

  /** Ask for one decision. Returns null when the sandbox is not ready or still busy with the previous call. */
  decide(viewJson) {
    if (!this.ready || this.busy || !this.worker) return null;
    this.busy = true;
    return this._rpc({ type: 'decide', view: viewJson }, this.limits.hardMs * 5 + 400).then((r) => { this.busy = false; return r; });
  }

  async state() {
    if (!this.ready || !this.worker) return '';
    const r = await this._rpc({ type: 'state' }, 1000);
    return typeof r.json === 'string' ? r.json : '';
  }

  async kill() {
    const w = this.worker; this.worker = null; this.ready = false; this.busy = false;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.resolve({ crashed: true, error: 'worker terminated' }); }
    this.pending.clear();
    if (w) await w.terminate();
  }
}

/** Off-line check of a candidate brain: size, syntax (compile only), then a self-play smoke test in a throw-away worker. */
export function validateBrain(code, { seed = 1, simSeconds = 10, limits = {} } = {}) {
  const L = { ...LIMITS, ...limits };
  if (typeof code !== 'string' || !code.trim()) return Promise.resolve({ ok: false, stage: 'input', error: 'code must be a non-empty string' });
  if (Buffer.byteLength(code) > L.codeBytes) return Promise.resolve({ ok: false, stage: 'input', error: `code is ${Buffer.byteLength(code)} bytes; the limit is ${L.codeBytes}` });
  const se = syntaxError(code);
  if (se) return Promise.resolve({ ok: false, stage: 'syntax', error: se });
  return new Promise((resolve) => {
    let done = false;
    const w = new Worker(new URL('./validate_worker.js', import.meta.url), workerOpts({ code, seed, simSeconds, limits: L }, Math.max(96, L.memoryMb * 2)));
    w.stdout?.resume(); w.stderr?.resume();
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); w.terminate(); resolve(r); };
    const timer = setTimeout(() => finish({ ok: false, stage: 'smoke', error: 'smoke test did not finish in 15 s (endless loop or far too slow)' }), 15000);
    w.on('message', finish);
    w.on('error', (e) => finish({ ok: false, stage: 'smoke', error: e?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'smoke test ran out of memory' : `smoke test crashed: ${String(e?.message).slice(0, 200)}` }));
    w.on('exit', () => finish({ ok: false, stage: 'smoke', error: 'smoke test worker exited early' }));
  });
}
