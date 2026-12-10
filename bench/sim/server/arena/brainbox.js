// BrainBox: evaluates one brain's source inside a bare `vm` context. Runs INSIDE a worker thread
// (brain_worker.js, validate_worker.js) — never on the server's main thread.
//
// Isolation rules followed here:
//  - the context starts from an empty object: no require / process / module loader / timers / fetch;
//  - `codeGeneration: { strings: false, wasm: false }`: eval and new Function are disabled inside it;
//  - NO host object or host function is ever placed in the context (a host function's .constructor would
//    be the host's Function). Everything crosses the boundary as a primitive string (JSON);
//  - every entry into brain code goes through vm with a hard `timeout`;
//  - Math.random is replaced by a seeded generator, Date is removed (determinism, no wall clock).
// This guards against buggy or greedy code. It is NOT a hardened security boundary (see docs/ARENA.md).
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

const BOOT = `(function (seed, OUT_CAP, STATE_CAP) {
  'use strict';
  var J = JSON, parse = J.parse, stringify = J.stringify, freeze = Object.freeze, keys = Object.keys, isArr = Array.isArray, Str = String;
  var logs = [];
  function log() {
    if (logs.length >= 20) return;
    try {
      var parts = [];
      for (var i = 0; i < arguments.length && i < 8; i++) { var a = arguments[i]; parts.push(typeof a === 'string' ? a : stringify(a)); }
      logs.push(Str(parts.join(' ')).slice(0, 300));
    } catch (e) {}
  }
  var s = seed >>> 0;
  function random() { s = (s + 0x6D2B79F5) >>> 0; var t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
  function deepFreeze(o) { if (o && typeof o === 'object') { var k = isArr(o) ? o : keys(o).map(function (n) { return o[n]; }); for (var i = 0; i < k.length; i++) deepFreeze(k[i]); freeze(o); } return o; }
  function errText(e) { try { return Str(e && e.stack ? Str(e.stack).split('\\n').slice(0, 3).join(' | ') : e).slice(0, 500); } catch (x) { return 'error'; } }
  var G = globalThis;
  G.log = log; G.console = freeze({ log: log, info: log, warn: log, error: log });
  G.random = random; Math.random = random; G.Date = undefined;
  G.state = {}; G.module = { exports: {} }; G.exports = G.module.exports;
  function fn(name) {
    var f; try { f = (0, G.__get)(name); } catch (e) { f = undefined; }
    if (typeof f !== 'function' && G.module && G.module.exports && typeof G.module.exports[name] === 'function') f = G.module.exports[name];
    return typeof f === 'function' ? f : null;
  }
  G.__has = function (name) { return fn(name) ? 1 : 0; };
  G.__decide = function (viewJson) {
    var l;
    try {
      var d = fn('decide');
      if (!d) return stringify({ err: 'decide is not a function' });
      var out = d(deepFreeze(parse(viewJson)));
      var str = stringify(out === undefined ? null : out);
      l = logs; logs = [];
      if (typeof str !== 'string') return stringify({ err: 'decide() returned a value that is not JSON', logs: l });
      if (str.length > OUT_CAP) return stringify({ err: 'orders too large (' + str.length + ' > ' + OUT_CAP + ' bytes)', logs: l });
      return '{"o":' + str + ',"logs":' + stringify(l) + '}';
    } catch (e) { l = logs; logs = []; return stringify({ err: errText(e), logs: l }); }
  };
  G.__init = function (infoJson, oldStateJson) {
    try {
      var i = fn('init'); if (i) i(deepFreeze(parse(infoJson)));
      var mg = fn('migrate');
      if (mg && oldStateJson) { var ns = mg(parse(oldStateJson)); if (ns && typeof ns === 'object') (0, G.__setState)(ns); }
      var l = logs; logs = [];
      return stringify({ ok: true, logs: l });
    } catch (e) { return stringify({ err: errText(e) }); }
  };
  G.__state = function () {
    try { var str = stringify((0, G.__getState)()); return typeof str === 'string' && str.length <= STATE_CAP ? str : ''; } catch (e) { return ''; }
  };
})`;
// Lexical lookups (work for function declarations, var, let and const at the brain's top level).
const LOOKUP = `globalThis.__get = function (n) { return n === 'decide' ? (typeof decide === 'undefined' ? undefined : decide) : n === 'init' ? (typeof init === 'undefined' ? undefined : init) : n === 'migrate' ? (typeof migrate === 'undefined' ? undefined : migrate) : undefined; };
globalThis.__getState = function () { return state; }; globalThis.__setState = function (v) { state = v; };`;

/** Normalise model-written source: tolerate ESM `export` keywords and markdown fences. */
export function normaliseSource(code) {
  let src = String(code);
  const fence = src.match(/^\s*```[a-zA-Z]*\n([\s\S]*?)\n```\s*$/);
  if (fence) src = fence[1];
  return src.replace(/^([ \t]*)export\s+(default\s+)?(?=(async\s+)?function\b|const\b|let\b|var\b|class\b)/gm, '$1');
}

/** Compile-only syntax check. Safe on any thread (nothing is executed). Returns null or an error string. */
export function syntaxError(code) {
  try { new vm.Script(normaliseSource(code), { filename: 'brain.js' }); return null; }
  catch (e) { return `${e.name}: ${e.message}${e.stack ? ' (' + String(e.stack).split('\n')[0] + ')' : ''}`.slice(0, 500); }
}

const isTimeout = (e) => { try { return e && e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT'; } catch { return false; } };

export class BrainBox {
  constructor(limits) {
    this.limits = { hardMs: 20, loadMs: 150, outputBytes: 8192, stateBytes: 65536, ...limits };
    this.ctx = null; this.calls = 0;
  }

  /** Build a fresh context for `code`. On failure the previous context (if any) stays in place. */
  load(code, infoJson, seed, oldStateJson) {
    const L = this.limits;
    let ctx;
    try {
      ctx = vm.createContext(Object.create(null), { name: 'brain', codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
      vm.runInContext(`${BOOT}(${seed >>> 0}, ${L.outputBytes | 0}, ${L.stateBytes | 0})`, ctx, { timeout: 200 });
      new vm.Script(normaliseSource(code), { filename: 'brain.js' }).runInContext(ctx, { timeout: L.loadMs });
      vm.runInContext(LOOKUP, ctx, { timeout: 50 });
      if (vm.runInContext(`__has('decide')`, ctx, { timeout: 50 }) !== 1) return { ok: false, error: 'the brain must define function decide(view)' };
      ctx.__a = String(infoJson); ctx.__b = oldStateJson ? String(oldStateJson) : '';
      const r = vm.runInContext('__init(__a, __b)', ctx, { timeout: L.loadMs });
      const res = typeof r === 'string' ? JSON.parse(r) : { err: 'init failed' };
      if (res.err) return { ok: false, error: `init/migrate threw: ${res.err}` };
      this.ctx = ctx; this.calls = 0;
      this.call = new vm.Script('__decide(__a)', { filename: 'call.js' });
      return { ok: true, logs: res.logs || [] };
    } catch (e) {
      if (isTimeout(e)) return { ok: false, error: `top-level code / init took longer than ${L.loadMs} ms` };
      let msg = 'load failed'; try { msg = `${e.name}: ${e.message}`.slice(0, 500); } catch { /* hostile error object */ }
      return { ok: false, error: msg };
    }
  }

  /** One decision. Returns { json|null, ms, logs, error?, timeout? } — `json` is the raw orders JSON text. */
  decide(viewJson) {
    if (!this.ctx) return { json: null, ms: 0, logs: [], error: 'no brain loaded' };
    const t0 = performance.now();
    let r;
    try {
      this.ctx.__a = viewJson;
      // the first few calls of a fresh brain run cold (not yet optimised): they get a longer leash
      r = this.call.runInContext(this.ctx, { timeout: this.calls++ < 5 ? this.limits.hardMs * 5 : this.limits.hardMs });
    } catch (e) {
      const ms = performance.now() - t0;
      return isTimeout(e) ? { json: null, ms, logs: [], timeout: true, error: `decide() exceeded the hard limit of ${this.limits.hardMs} ms` } : { json: null, ms, logs: [], error: 'decide() failed outside its own try/catch' };
    }
    const ms = performance.now() - t0;
    if (typeof r !== 'string' || r.length > this.limits.outputBytes + 8192) return { json: null, ms, logs: [], error: 'bad return from sandbox' };
    let res; try { res = JSON.parse(r); } catch { return { json: null, ms, logs: [], error: 'unparseable return from sandbox' }; }
    const logs = Array.isArray(res.logs) ? res.logs.filter((s) => typeof s === 'string').slice(0, 20) : [];
    if (res.err) return { json: null, ms, logs, error: String(res.err).slice(0, 500) };
    return { json: JSON.stringify(res.o ?? null), ms, logs };
  }

  stateJson() {
    if (!this.ctx) return '';
    try { const r = vm.runInContext('__state()', this.ctx, { timeout: 50 }); return typeof r === 'string' ? r : ''; } catch { return ''; }
  }
}
