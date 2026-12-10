// Off-line smoke test of a candidate brain: a few simulated seconds of headless self-play (the same code
// drives both teams, each in its own BrainBox), run in a throw-away worker thread so the live match never waits.
import { parentPort, workerData } from 'node:worker_threads';
import { createMatch, stepMatch } from '../../shared/index.js';
import { buildView, validateOrders, makeCommander, brainInfo, DECISION_TICKS, LIMITS } from '../../shared/brain_api.js';
import { BrainBox } from './brainbox.js';

function run({ code, seed = 1, simSeconds = 10, limits = {} }) {
  const L = { ...LIMITS, ...limits };
  const m = createMatch({ humanTeams: [], seed, halfLengthSec: 60, difficulty: 'hard' });
  const boxes = [new BrainBox(L), new BrainBox(L)], latest = [null, null];
  for (let t = 0; t < 2; t++) {
    const r = boxes[t].load(code, JSON.stringify(brainInfo(m, t)), seed + t, '');
    if (!r.ok) return { ok: false, stage: 'load', error: r.error };
  }
  m.commanders = [0, 1].map((t) => makeCommander(t, () => latest[t]));
  const out = { ok: true, calls: 0, msTotal: 0, msMax: 0, errors: 0, timeouts: 0, invalid: 0, ordersGiven: 0, firstError: null, firstInvalid: null };
  const ticks = Math.round(simSeconds * 60), times = [];
  for (let i = 0; i < ticks; i++) {
    if (i % DECISION_TICKS === 0) for (let t = 0; t < 2; t++) {
      const r = boxes[t].decide(JSON.stringify(buildView(m, t)));
      out.calls++;
      if (out.calls > 10) { times.push(r.ms); out.msMax = Math.max(out.msMax, r.ms); } // skip the cold calls
      if (r.timeout) { if (++out.timeouts >= 3) { i = ticks; break; } continue; } // a lone hard-limit hit can be scheduling noise; three are a hang
      if (r.error) { out.errors++; out.firstError ??= r.error; continue; }
      let raw = null; try { raw = JSON.parse(r.json); } catch { /* validated below */ }
      const v = validateOrders(raw);
      out.invalid += v.invalid.length; if (v.invalid.length) out.firstInvalid ??= v.invalid[0];
      out.ordersGiven += v.orders.filter(Boolean).length;
      latest[t] = { orders: v.orders, tick: m.tick };
    }
    stepMatch(m, {}, 1 / 60);
  }
  // Wall-clock timing on a busy machine has spikes that are not the brain's fault: judge the lower 90% of calls,
  // and treat only repeated hard-limit hits as a real hang.
  times.sort((a, b) => a - b);
  const kept = times.slice(0, Math.max(1, Math.floor(times.length * 0.9)));
  out.msAvg = kept.length ? kept.reduce((a, b) => a + b, 0) / kept.length : 0;
  if (out.timeouts >= 3) return { ...out, ok: false, stage: 'smoke', error: `decide() hit the ${L.hardMs} ms hard limit repeatedly in a ${simSeconds}s self-play smoke test` };
  if (out.errors) return { ...out, ok: false, stage: 'smoke', error: `decide() threw in ${out.errors} of ${out.calls} calls of the smoke test. First error: ${out.firstError}` };
  if (out.msAvg > L.avgMs) return { ...out, ok: false, stage: 'smoke', error: `decide() averages ${out.msAvg.toFixed(2)} ms per call; the budget is ${L.avgMs} ms` };
  return out;
}

let result;
try { result = run(workerData); } catch (e) { result = { ok: false, stage: 'smoke', error: `validator crashed: ${String(e && e.message).slice(0, 300)}` }; }
parentPort.postMessage(result);
