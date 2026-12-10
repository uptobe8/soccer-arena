// Live arena match: the real 60 Hz simulation with both teams driven by sandboxed brains.
// The match never pauses. New code from an agent is validated off-line and hot-swapped at a decision tick.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createMatch, stepMatch, getSnapshot } from '../../shared/index.js';
import { buildView, validateOrders, makeCommander, brainInfo, DECISION_TICKS, LIMITS } from '../../shared/brain_api.js';
import { TeamSandbox, validateBrain } from './sandbox.js';
import { MatchStats, cloneStats, clockOf } from './stats.js';
import { buildDigest, versionSummary } from './feedback.js';
import { TeamData } from './teamdata.js';

const DT = 1 / 60;
export const BASELINE_PATH = new URL('../../shared/brains/baseline.js', import.meta.url);
export const loadBaseline = () => fs.readFileSync(BASELINE_PATH, 'utf8');

const PROVEN_CALLS = 50; // clean decisions before a version counts as "last good"
const newIncidents = () => ({ errors: { count: 0, example: null }, timeouts: { count: 0, example: null }, invalid: { count: 0, example: null }, skipped: { count: 0 } });

export class ArenaMatch extends EventEmitter {
  /**
   * opts: minutes (real minutes for the 90 match minutes, 6..90; default 10), seed, roster, fast (run as fast as
   * possible, for tests), limits (override shared LIMITS), fallback ('builtin'|'shape'), baselineCode, smokeSeconds,
   * minSubmitGapSec (per team, sim seconds between accepted submissions).
   */
  constructor(opts = {}) {
    super();
    this.opts = { minutes: 10, fast: false, fallback: 'builtin', smokeSeconds: 6, minSubmitGapSec: 5, ...opts };
    this.limits = { ...LIMITS, ...(opts.limits || {}) };
    this.seed = (opts.seed ?? (Math.random() * 2 ** 31)) | 0;
    const halfLengthSec = Math.max(20, (this.opts.halfLengthSec ?? this.opts.minutes * 30));
    this.m = createMatch({ humanTeams: [], seed: this.seed, halfLengthSec, difficulty: 'hard', roster: opts.roster });
    this.stats = new MatchStats();
    this.teamData = [new TeamData(0), new TeamData(1)]; // per-team analysis data (see teamdata.js / workspace.js)
    this.zeroStats = [cloneStats(this.stats.cum[0]), cloneStats(this.stats.cum[1])];
    this.baseline = opts.baselineCode || loadBaseline();
    this.T = [0, 1].map((team) => ({
      team, sandbox: new TeamSandbox({ team, limits: this.limits }), versions: [], live: null, latest: null,
      pendingSwap: null, swapping: false, validating: false, lastSubmitSim: -1e9,
      health: { calls: 0, msAvg: 0, msMax: 0, errors: 0, timeouts: 0, invalid: 0, kills: 0, skipped: 0, lastError: null },
      incidents: newIncidents(), msRing: [], logs: [], rejections: [], rollbacks: 0, killTimes: [], recent: [], slowRun: 0, digestMark: null, nextN: 1,
    }));
    this.m.commanders = [0, 1].map((t) => makeCommander(t, () => this.T[t].latest, { fallback: this.opts.fallback }));
    this.pendingEvents = []; this.timeline = []; this.sleepers = []; this.work = new Set(); this.inflight = new Set();
    this.over = false; this.started = false; this.timer = null; this.startedAtMs = null; this.result = null;
    this.done = new Promise((res) => { this._finish = res; });
    this.lastScore = [0, 0]; this.scoreLog = [];
  }

  // ------------------------------------------------------------------ lifecycle
  async init() {
    for (const T of this.T) {
      T.sandbox.onCrash = (reason) => this._recover(T, 'crash', reason);
      const own = this.opts.startCode?.[T.team]; // Soccer Arena prep variant: a team may start from the brain it built in its scrimmage
      const v = own ? this._newVersion(T, own, 'Brain prepared before kick-off (pre-match scrimmage).', 'prep') : this._newVersion(T, this.baseline, 'Baseline brain (starting point for every agent).', 'baseline');
      const r = await T.sandbox.load(v.code, brainInfo(this.m, T.team), this.seed + T.team);
      if (!r.ok) throw new Error(`baseline brain failed to load: ${r.error}`);
      this._goLive(T, v);
    }
    return this;
  }

  start() {
    if (this.started) return this.done;
    this.started = true; this.startedAtMs = Date.now();
    if (this.opts.fast) { this._runFast(); return this.done; }
    let acc = 0, last = performance.now();
    const loop = () => {
      if (this.over) return;
      const now = performance.now();
      acc += Math.min(0.25, (now - last) / 1000); last = now;
      let steps = 0;
      while (acc >= DT && steps < 8 && !this.over) { this._tick(); acc -= DT; steps++; }
      this.timer = setTimeout(loop, 4);
    };
    this.timer = setTimeout(loop, 4);
    return this.done;
  }

  async _runFast() {
    while (!this.over) {
      this._tick();
      if (this.m.tick % DECISION_TICKS === 0 || this.work.size) {
        await new Promise((r) => setImmediate(r)); // let agents react to the sim clock
        while (this.inflight.size || this.work.size) await Promise.all([...this.inflight, ...this.work]);
      }
    }
  }

  async stop(reason = 'stopped') {
    if (!this.over) this._end(reason);
    await Promise.all(this.T.map((T) => T.sandbox.kill()));
  }

  realSecondsLeft() {
    const m = this.m;
    if (m.phase === 'fulltime') return 0;
    return Math.max(0, m.halfLen - m.halfT) + (m.half === 1 ? m.halfLen + m.opts.halftimeSec : 0);
  }

  /** Resolves after `seconds` of match (sim) time, or immediately once the match is over. Agents wait with this. */
  sleep(seconds) {
    if (this.over) return Promise.resolve();
    return new Promise((resolve) => this.sleepers.push({ at: this.m.time + Math.max(0, seconds), resolve }));
  }

  // ------------------------------------------------------------------ one sim tick
  _tick() {
    const m = this.m;
    if (m.tick % DECISION_TICKS === 0) for (const T of this.T) this._decide(T);
    stepMatch(m, {}, DT);
    const ev = m.events; m.events = [];
    for (const e of ev) for (const D of this.teamData) D.onEvent(m, e);
    this.stats.tick(m, ev);
    for (const e of ev) this.pendingEvents.push(e);
    if (m.score[0] !== this.lastScore[0] || m.score[1] !== this.lastScore[1]) {
      this.lastScore = [...m.score];
      const g = { score: [...m.score], clock: +clockOf(m).toFixed(2) }; this.scoreLog.push(g);
      this._emit({ type: 'score', ...g });
    }
    if (m.tick % 2 === 0 && (!this.opts.fast || this.opts.emitSnaps)) { const s = getSnapshot(m); s.events = this.pendingEvents; this.pendingEvents = []; this.emit('snap', s); }
    else if (this.opts.fast && this.pendingEvents.length > 200) this.pendingEvents.length = 0;
    if (m.tick % 300 === 0) this._sampleTimeline();
    if (m.tick % 60 === 0 && !this.opts.fast) this._emit({ type: 'health', teams: this.T.map((T) => this.healthOf(T)), clock: +clockOf(m).toFixed(2), realSecondsLeft: Math.round(this.realSecondsLeft()) });
    if (this.sleepers.length) {
      const due = this.sleepers.filter((s) => s.at <= m.time);
      if (due.length) { this.sleepers = this.sleepers.filter((s) => s.at > m.time); for (const s of due) s.resolve(); }
    }
    if (m.phase === 'fulltime') this._end('fulltime');
  }

  _sampleTimeline() {
    const c = this.stats.cum, prev = this._tlPrev || this.zeroStats;
    const dp = [c[0].possTicks - prev[0].possTicks, c[1].possTicks - prev[1].possTicks];
    const s = {
      clock: +clockOf(this.m).toFixed(2), score: [...this.m.score], poss: dp[0] + dp[1] > 0 ? Math.round((100 * dp[0]) / (dp[0] + dp[1])) : 50,
      shots: [c[0].shots, c[1].shots], xg: [+c[0].xg.toFixed(2), +c[1].xg.toFixed(2)],
    };
    this._tlPrev = [cloneStats(c[0]), cloneStats(c[1])];
    this.timeline.push(s);
    this._emit({ type: 'timeline', sample: s });
  }

  _end(reason) {
    if (this.over) return;
    this.over = true;
    if (this.timer) clearTimeout(this.timer);
    const m = this.m;
    for (const T of this.T) this._closeVersion(T);
    this._sampleTimeline();
    this.result = { reason, score: [...m.score], winner: m.score[0] > m.score[1] ? 0 : m.score[1] > m.score[0] ? 1 : -1, clock: +clockOf(m).toFixed(1) };
    if (!this.opts.fast || this.opts.emitSnaps) { const s = getSnapshot(m); s.events = this.pendingEvents; this.pendingEvents = []; this.emit('snap', s); }
    this._emit({ type: 'end', result: this.result });
    for (const s of this.sleepers) s.resolve(); this.sleepers = [];
    this._finish(this.result);
  }

  _emit(e) { this.emit('arena', e); }

  // ------------------------------------------------------------------ decisions
  _decide(T) {
    const m = this.m;
    if (T.pendingSwap && !T.swapping) this._track(this._applySwap(T));
    if (T.swapping) return;
    const view = buildView(m, T.team);
    this.teamData[T.team].onView(view);
    const p = T.sandbox.decide(JSON.stringify(view));
    if (!p) { if (T.sandbox.ready) { T.health.skipped++; T.incidents.skipped.count++; } return; }
    const version = T.live;
    const q = p.then((r) => { this.inflight.delete(q); this._onDecision(T, version, r); });
    this.inflight.add(q);
  }

  _onDecision(T, version, r) {
    if (this.over || version !== T.live) return;
    const h = T.health, inc = T.incidents;
    if (r.logs?.length) { for (const l of r.logs) T.logs.push(`${clockOf(this.m).toFixed(1)}' ${l}`); if (T.logs.length > 40) T.logs.splice(0, T.logs.length - 40); }
    if (typeof r.ms === 'number') { // rolling MEDIAN of the last 101 calls: wall-clock spikes on a busy machine are not the brain's fault
      h.calls++; h.msMax = Math.max(h.msMax, r.ms);
      T.msRing.push(r.ms); if (T.msRing.length > 101) T.msRing.shift();
      if (h.calls % 10 === 0 || h.calls < 10) { const s = [...T.msRing].sort((a, b) => a - b); h.msAvg = s[s.length >> 1]; }
    }
    if (r.timeout && !r.watchdog && !r.crashed) {
      // The call was cut off at the hard limit (wall clock). One hit can be scheduling noise on a busy machine:
      // that decision is lost and reported. Three hits within 10 s are a hang: the worker is terminated.
      const now = this.m.time;
      T.strikes = (T.strikes || []).filter((t) => now - t < 10); T.strikes.push(now);
      h.timeouts++; inc.timeouts.count++; inc.timeouts.example ??= r.error; h.lastError = r.error;
      if (T.strikes.length < 3) { if (T.strikes.length === 1) this._incident(T, 'timeout', r.error); return; }
      T.strikes = [];
      this._incident(T, 'timeout', `${r.error} (3 times within 10 s: worker terminated)`);
      this._track(this._recover(T, 'timeout', r.error));
      return;
    }
    const fatal = r.watchdog || r.crashed;
    if (fatal) {
      h.timeouts++; inc.timeouts.count++; inc.timeouts.example ??= r.error; h.lastError = r.error;
      this._incident(T, r.timeout || r.watchdog ? 'timeout' : 'crash', r.error);
      this._track(this._recover(T, r.timeout || r.watchdog ? 'timeout' : 'crash', r.error));
      return;
    }
    T.recent.push(r.error ? 1 : 0); if (T.recent.length > 40) T.recent.shift();
    if (r.error) {
      h.errors++; inc.errors.count++; inc.errors.example ??= r.error; h.lastError = r.error;
      if (inc.errors.count === 1 || inc.errors.count % 50 === 0) this._incident(T, 'error', r.error);
      // a brain that throws most of the time is not playing: go back to the last good one
      if (T.recent.length >= 40 && T.recent.reduce((a, b) => a + b, 0) >= 30) this._track(this._rollback(T, `decide() threw in ${T.recent.reduce((a, b) => a + b, 0)} of the last 40 calls`));
      return; // no new orders: the previous ones age out and the built-in AI plays
    }
    let raw = null; try { raw = JSON.parse(r.json); } catch { /* treated as no orders */ }
    const v = validateOrders(raw);
    if (v.invalid.length) {
      h.invalid += v.invalid.length; inc.invalid.count += v.invalid.length;
      if (!inc.invalid.example) { inc.invalid.example = `player ${v.invalid[0].id}: ${v.invalid[0].reason}`; this._incident(T, 'invalid', inc.invalid.example); }
    }
    T.latest = { orders: v.orders, tick: this.m.tick };
    this.teamData[T.team].onOrders(this.m, version.n, v.orders);
    if (++version.cleanCalls === PROVEN_CALLS) version.proven = true;
    T.slowRun = h.msAvg > this.limits.avgMs ? T.slowRun + 1 : 0;
    if (T.slowRun === 150) this._track(this._rollback(T, `decide() took ${h.msAvg.toFixed(1)} ms (rolling median) for 15 s (budget ${this.limits.avgMs} ms)`));
  }

  _incident(T, kind, detail) { this._emit({ type: 'incident', team: T.team, kind, detail: String(detail || '').slice(0, 300), clock: +clockOf(this.m).toFixed(2), version: T.live?.n }); }
  _track(promise) { const p = Promise.resolve(promise).catch((e) => this.emit('error-log', e)).finally(() => this.work.delete(p)); this.work.add(p); return p; }

  // ------------------------------------------------------------------ versions
  _newVersion(T, code, notes, source) {
    return { n: T.nextN++, team: T.team, code, notes: String(notes || '').slice(0, 2000), source, submittedAtMs: Date.now(), cleanCalls: 0, proven: source === 'baseline', liveAt: null, endedAt: null, statsAtStart: null, statsAtEnd: null };
  }

  _stamp() { const m = this.m; return { simT: +m.time.toFixed(2), clock: +clockOf(m).toFixed(2), half: m.half, wallMs: Date.now(), score: [...m.score] }; }

  _closeVersion(T) {
    const v = T.live; if (!v || v.endedAt) return;
    v.endedAt = this._stamp(); v.statsAtEnd = [cloneStats(this.stats.cum[0]), cloneStats(this.stats.cum[1])];
  }

  _goLive(T, v) {
    this._closeVersion(T);
    v.liveAt = this._stamp(); v.statsAtStart = [cloneStats(this.stats.cum[0]), cloneStats(this.stats.cum[1])];
    const prev = T.live;
    T.live = v; T.versions.push(v); T.latest = null; T.recent = []; T.slowRun = 0; T.killTimes = []; T.strikes = []; T.msRing = [];
    T.incidents = newIncidents();
    T.health.msAvg = 0; T.health.msMax = 0; T.health.calls = 0;
    if (v.n > 1) this.stats.note(this.m, v.source === 'rollback' ? { type: 'rollback', team: T.team, to: v.rollbackOf, reason: v.notes } : { type: 'swap', team: T.team, version: v.n });
    this._emit({ type: 'swap', team: T.team, version: this.publicVersion(T, v), previous: prev ? { n: prev.n, summary: versionSummary(this, T.team, prev) } : null });
  }

  async _applySwap(T) {
    const job = T.pendingSwap; T.pendingSwap = null; T.swapping = true;
    try {
      const oldState = await T.sandbox.state();
      const r = await T.sandbox.load(job.version.code, brainInfo(this.m, T.team), this.seed + T.team + job.version.n * 7919, oldState);
      if (this.over) { job.resolve({ ok: false, error: 'the match is over' }); return; }
      if (!r.ok) { this._reject(T, r.error, job.version.notes); job.resolve({ ok: false, error: r.error }); if (!T.sandbox.ready) await this._reload(T, T.live); return; }
      this._goLive(T, job.version);
      job.resolve({ ok: true, version: job.version.n, liveAtMinute: job.version.liveAt.clock, warnings: job.warnings });
    } finally { T.swapping = false; }
  }

  async _reload(T, v) {
    T.swapping = true;
    try {
      await T.sandbox.kill();
      const r = await T.sandbox.load(v.code, brainInfo(this.m, T.team), this.seed + T.team + v.n * 7919 + T.health.kills);
      return r.ok;
    } finally { T.swapping = false; T.latest = null; }
  }

  /** The worker was killed (hard time limit, crash, memory): restart it; a version that keeps dying is rolled back. */
  async _recover(T, kind, detail) {
    if (this.over || T.swapping) return;
    const h = T.health, now = this.m.time;
    h.kills++; T.killTimes.push(now); T.killTimes = T.killTimes.filter((t) => now - t < 30);
    const v = T.live;
    if (!v.proven || T.killTimes.length >= 3) return this._rollback(T, `${kind}: ${detail}`);
    this._emit({ type: 'restart', team: T.team, kind, detail: String(detail || '').slice(0, 200), clock: +clockOf(this.m).toFixed(2), version: v.n });
    if (!(await this._reload(T, v))) return this._rollback(T, 'reload failed');
  }

  async _rollback(T, reason) {
    if (this.over || T.swapping) return;
    const bad = T.live;
    const good = [...T.versions].reverse().find((v) => v !== bad && v.proven && v.code !== bad.code) || T.versions[0];
    T.rollbacks++;
    const v = this._newVersion(T, good.code, `Auto-rollback to v${good.n}: ${String(reason).slice(0, 300)}`, 'rollback');
    v.rollbackOf = good.n; v.proven = true;
    await this._reload(T, v);
    if (this.over) return;
    this._goLive(T, v);
    T.rejections.push({ atMinute: +clockOf(this.m).toFixed(1), error: `v${bad.n} was removed while live: ${String(reason).slice(0, 300)}` });
  }

  _reject(T, error, notes) {
    const rec = { atMinute: +clockOf(this.m).toFixed(1), error: String(error).slice(0, 600) };
    T.rejections.push(rec); if (T.rejections.length > 10) T.rejections.shift();
    this._emit({ type: 'reject', team: T.team, error: rec.error, notes: String(notes || '').slice(0, 300), clock: rec.atMinute });
  }

  // ------------------------------------------------------------------ agent-facing API
  /** Validate (off-line) and hot-swap a new brain for `team`. Resolves once it is live or rejected. Never throws. */
  submitCode(team, code, notes = '') {
    const T = this.T[team];
    if (this.over) return Promise.resolve({ ok: false, error: 'the match is over' });
    if (T.validating || T.pendingSwap) return Promise.resolve({ ok: false, error: 'a previous submission is still being validated' });
    if (this.m.time - T.lastSubmitSim < this.opts.minSubmitGapSec) return Promise.resolve({ ok: false, error: `submissions are limited to one every ${this.opts.minSubmitGapSec} s` });
    if (typeof code === 'string' && code === T.live.code) return Promise.resolve({ ok: false, error: 'this code is identical to the brain that is already live' });
    T.validating = true; T.lastSubmitSim = this.m.time;
    const validation = validateBrain(code, { seed: this.seed + 17, simSeconds: this.opts.smokeSeconds, limits: this.limits })
      .catch((e) => ({ ok: false, stage: 'smoke', error: String(e?.message || e) })).finally(() => { T.validating = false; });
    this._track(validation); // (fast mode waits for the validation, not for the swap that follows it)
    return validation.then((check) => {
      if (this.over) return { ok: false, error: 'the match is over' };
      if (!check.ok) { this._reject(T, `[${check.stage}] ${check.error}`, notes); return { ok: false, error: `[${check.stage}] ${check.error}` }; }
      const warnings = [];
      if (check.invalid) warnings.push(`${check.invalid} invalid orders in the smoke test, e.g. player ${check.firstInvalid?.id}: ${check.firstInvalid?.reason}`);
      if (check.timeouts) warnings.push(`${check.timeouts} decision(s) hit the ${this.limits.hardMs} ms hard limit in the smoke test (machine load, or a slow path in your code)`);
      if (!check.ordersGiven) warnings.push('the brain gave no orders at all in the smoke test (the built-in AI would play everything)');
      const version = this._newVersion(T, code, notes, 'agent');
      version.smoke = { msAvg: +check.msAvg.toFixed(3), msMax: +check.msMax.toFixed(2), invalid: check.invalid };
      return new Promise((resolve) => { T.pendingSwap = { version, warnings, resolve }; });
    });
  }

  getCode(team) { return this.T[team].live.code; }
  getDigest(team, o) { const d = buildDigest(this, team, o); this.teamData[team].onDigest(d); return d; }

  // ------------------------------------------------------------------ spectator-facing state
  healthOf(T) {
    const h = T.health, i = T.incidents;
    return { team: T.team, version: T.live?.n, calls: h.calls, msAvg: +h.msAvg.toFixed(2), msMax: +h.msMax.toFixed(1), errors: i.errors.count, timeouts: i.timeouts.count, invalid: i.invalid.count, skipped: i.skipped.count, kills: h.kills, rollbacks: T.rollbacks, lastError: h.lastError, validating: T.validating || !!T.pendingSwap };
  }

  publicVersion(T, v) {
    return { n: v.n, team: T.team, source: v.source, notes: v.notes, code: v.code, liveAt: v.liveAt, endedAt: v.endedAt, rollbackOf: v.rollbackOf ?? null, smoke: v.smoke ?? null };
  }

  publicState() {
    const m = this.m;
    return {
      seed: this.seed, minutes: this.opts.minutes, halfLengthSec: m.halfLen, clock: +clockOf(m).toFixed(2), phase: m.phase, score: [...m.score],
      realSecondsLeft: Math.round(this.realSecondsLeft()), over: this.over, result: this.result, limits: this.limits,
      teams: this.T.map((T) => ({ team: T.team, versions: T.versions.map((v) => this.publicVersion(T, v)), health: this.healthOf(T), rejections: T.rejections })),
      timeline: this.timeline, scoreLog: this.scoreLog,
    };
  }
}
