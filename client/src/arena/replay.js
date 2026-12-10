// Replay of a recorded match (recordings/*.arena.gz): loads and inflates the file in the browser, rebuilds the
// arena state (versions, timeline, goals, logs) and plays the snapshots through the same renderer and panels.
import { parseRecording, createCursor } from '../../../shared/recording.js';
import { lerpSnap } from '../net.js';

export async function loadRecording(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`recording not found (HTTP ${res.status})`);
  let text;
  try {
    const buf = new Uint8Array(await res.arrayBuffer()); // a host that sends the .gz with Content-Encoding: gzip has already inflated it
    text = buf[0] === 0x1f && buf[1] === 0x8b ? await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text() : new TextDecoder().decode(buf);
  } catch { throw new Error('this recording could not be read (it may still be being written)'); }
  return parseRecording(text);
}

/** Arena state in the same shape the live page uses, rebuilt from the recording. */
export function stateFromRecording(rec) {
  const h = rec.header;
  const S = {
    seed: h.seed, minutes: h.minutes, halfLengthSec: h.halfLengthSec, clock: 0, phase: 'kickoff', score: [0, 0], realSecondsLeft: 0, over: false, result: null, limits: h.limits,
    teams: [0, 1].map((t) => ({ team: t, versions: (h.versions?.[t] || []).map((v) => ({ ...v })), health: null, rejections: [] })),
    timeline: [], scoreLog: [], teamsInfo: h.teams, agents: (h.agents || []).map((a) => ({ ...a, status: 'recorded', log: [] })), healthLog: [],
  };
  for (const o of rec.others) {
    if (o.k === 'a') {
      const e = o.e, T = e.team != null ? S.teams[e.team] : null;
      if (e.type === 'swap' && !T.versions.some((v) => v.n === e.version.n)) {
        if (e.previous) { const p = T.versions.find((v) => v.n === e.previous.n), w = e.previous.summary.whileLive; if (p) p.summary = `while live (${Math.round(w.playSeconds)} s of play): goals ${w.goalsFor}–${w.goalsAgainst}, shots ${w.shots}–${w.shotsAgainst}, possession ${w.possessionPct}%`; }
        T.versions.push(e.version);
      } else if (e.type === 'reject') T.rejections.push({ atMinute: e.clock, error: e.error });
      else if (e.type === 'timeline') S.timeline.push(e.sample);
      else if (e.type === 'score') S.scoreLog.push({ score: e.score, clock: e.clock });
      else if (e.type === 'health') S.healthLog.push({ ...e, replayT: rec.times[o.at] ?? rec.times.at(-1) ?? 0 });
    } else if (o.k === 'l') { S.agents[o.team].log.push({ ...o.entry, replayT: rec.times[o.at] ?? rec.times.at(-1) ?? 0 }); if (o.agent?.model) S.agents[o.team].model = o.agent.model; }
    else if (o.k === 'end') S.result = o.result;
  }
  return S;
}

export function createReplayPlayer(rec) {
  const frameAt = createCursor(rec), times = rec.times, n = times.length;
  const clocks = new Float32Array(n); { let c = 0; rec.frames.forEach((f, i) => { c = f.K ? f.c : c + f.c; clocks[i] = c / 100; }); }
  const t0 = times[0] ?? 0, t1 = times[n - 1] ?? 0;
  const P = { T: t0, playing: false, speed: 1, t0, t1, duration: t1 - t0, ended: false, onEnd: null };
  let cache = { i: -2, a: null, b: null }, lastIdx = -1;
  const indexAt = (T) => { let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (times[m] <= T) lo = m; else hi = m - 1; } return lo; };
  P.clockAt = (T) => clocks[indexAt(T)];
  P.timeAtClock = (c) => { let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (clocks[m] < c) lo = m + 1; else hi = m; } return times[lo]; };
  P.seek = (T) => { P.T = Math.max(t0, Math.min(t1, T)); P.ended = false; lastIdx = -1; };
  /** Advance by dt real seconds (when playing) and return { view, events } for the renderer. */
  P.sample = (dt) => {
    if (!n) return null;
    if (P.playing) { P.T += dt * P.speed; if (P.T >= t1) { P.T = t1; P.playing = false; P.ended = true; if (P.onEnd) P.onEnd(); } }
    const i = indexAt(P.T);
    if (i !== cache.i) cache = i === cache.i + 1 && cache.b ? { i, a: cache.b, b: frameAt(Math.min(n - 1, i + 1)) } : { i, a: frameAt(i), b: frameAt(Math.min(n - 1, i + 1)) };
    const events = [];
    if (P.playing && lastIdx >= 0 && i > lastIdx && i - lastIdx < 12) for (let j = lastIdx + 1; j <= i; j++) if (rec.frames[j].e) events.push(...rec.frames[j].e);
    lastIdx = i;
    const span = i + 1 < n ? times[i + 1] - times[i] : 0;
    const view = span > 0 ? lerpSnap(cache.a, cache.b, Math.max(0, Math.min(1, (P.T - times[i]) / span))) : cache.a;
    return { view, events };
  };
  return P;
}
