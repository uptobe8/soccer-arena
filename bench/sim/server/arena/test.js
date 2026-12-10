// Headless arena tests:  node server/arena/test.js
// 1. brain API units (orders validation, view frame)        2. sandbox isolation and limits
// 3. a full fast-forward arena match with two scripted agents (hot-swaps, rejected and killed brains, no leaks)
// 4. the baseline brain plays plausible football against the built-in AI
// 5. agent adapters against mocks (claude with a mocked client, openai-compatible / http with a mocked fetch, command with a real child process)
import assert from 'node:assert/strict';
import { createMatch, stepMatch } from '../../shared/index.js';
import { buildView, validateOrders, LIMITS } from '../../shared/brain_api.js';
import { BrainBox, syntaxError } from './brainbox.js';
import { validateBrain } from './sandbox.js';
import { ArenaMatch, loadBaseline } from './match.js';
import * as scripted from './agents/scripted.js';

const baseline = loadBaseline();
let passed = 0;
const ok = (name) => { passed++; console.log(`  ok  ${name}`); };
const section = (s) => console.log(`\n== ${s}`);
const t00 = Date.now();

// ---------------------------------------------------------------- 1. brain API
section('brain API');
{
  const v = validateOrders({ 3: { type: 'moveTo', x: 999, z: -999, sprint: 1 }, 4: { type: 'fly' }, 5: { type: 'pass', toId: 77 }, x: { type: 'auto' }, 9: { type: 'shoot', aimZ: 9 }, 2: 'run', 6: { type: 'dribble', dirX: 3, dirZ: 4 } });
  assert.deepEqual(v.orders[3], { type: 'moveTo', x: 52.5, z: -34, sprint: true });
  assert.equal(v.orders[4], null); assert.equal(v.orders[5], null); assert.equal(v.orders[2], null);
  assert.equal(v.orders[9].aimZ, 3.4);
  assert.ok(Math.abs(v.orders[6].dirX - 0.6) < 1e-9);
  assert.equal(v.invalid.length, 4);
  for (const junk of [null, undefined, 7, 'x', [], [[]], { a: { b: { c: 1 } } }, [{ id: 1 }], { 1: null }]) assert.doesNotThrow(() => validateOrders(junk));
  assert.deepEqual(validateOrders([{ id: 1, type: 'press' }]).orders[1], { type: 'press', targetId: null });
  ok('orders are validated, clamped and never throw');

  const m = createMatch({ humanTeams: [], seed: 3, halfLengthSec: 30 });
  for (let i = 0; i < 400; i++) stepMatch(m, {}, 1 / 60);
  const a = buildView(m, 0), b = buildView(m, 1);
  assert.ok(a.me[0].x < -30 && b.me[0].x < -30, 'both keepers stand at -x in their own frame');
  assert.equal(a.me[5].x, -b.opp[5].x); assert.equal(a.ball.z, -b.ball.z === 0 ? 0 : -b.ball.z);
  const keys = Object.keys(a).sort().join();
  assert.equal(keys, 'ball,clock,half,me,offsideLine,opp,phase,possession,score,setPiece,tick,time');
  assert.equal(Object.keys(a.opp[3]).sort().join(), 'active,hasBall,id,role,stamina,state,vx,vz,x,z');
  for (let i = 0; i < 60 * 40; i++) stepMatch(m, {}, 1 / 60); // into the second half: sides swapped in world space
  for (let i = 0; i < 60 * 30 && m.half !== 2; i++) stepMatch(m, {}, 1 / 60); // (a goal in the short first half delays half-time by the goal pause)
  assert.equal(m.half, 2);
  assert.ok(buildView(m, 0).me[0].x < -30 && buildView(m, 1).me[0].x < -30);
  ok('view is team-relative (my team attacks +x in both halves) with a fixed set of keys');
}

// ---------------------------------------------------------------- 2. sandbox
section('sandbox');
{
  const view = JSON.stringify(buildView(createMatch({ humanTeams: [], seed: 1 }), 0));
  const probe = (code) => { const box = new BrainBox(LIMITS); const l = box.load(code, '{}', 1, ''); return l.ok ? box.decide(view) : { loadError: l.error }; };
  const leaks = probe(`function decide(v) { return { r: typeof require, p: typeof process, g: typeof global, st: typeof setTimeout, f: typeof fetch, d: typeof Date, im: typeof module.require }; }`);
  assert.deepEqual(JSON.parse(leaks.json), { r: 'undefined', p: 'undefined', g: 'undefined', st: 'undefined', f: 'undefined', d: 'undefined', im: 'undefined' });
  ok('no require / process / timers / fetch / Date in a brain');
  for (const esc of ['return eval("1+1")', 'return new Function("return 1")()', 'return (function(){}).constructor("return process")()', 'return v.constructor.constructor("return process")()', 'return log.constructor("return process")()'])
    assert.ok(probe(`function decide(v) { ${esc}; }`).error, `must be blocked: ${esc}`);
  ok('eval / Function-constructor escapes are blocked');
  assert.match(probe('function decide(v) { v.ball.x = 1; "use strict"; return {}; }').json, /\{\}/);
  assert.ok(probe('"use strict"; function decide(v) { v.me[0].x = 5; return {}; }').error, 'frozen view');
  ok('the view is frozen');
  const slow = probe('function decide(v) { for (;;) {} }');
  assert.equal(slow.timeout, true); assert.ok(slow.ms < 400);
  ok(`an endless loop is cut off (${slow.ms.toFixed(0)} ms on a cold call)`);
  assert.ok(probe('function decide(v) { throw new Error("boom " + v.tick); }').error.includes('boom'));
  assert.ok(probe('function decide(v) { const a = []; for (let i = 0; i < 5000; i++) a.push({ id: i % 11, type: "moveTo", x: i, z: i }); return a; }').error.includes('too large'));
  assert.ok(probe('const x = 1;').loadError.includes('decide'));
  assert.ok(probe('export function decide(view) { return {}; }\nexport const TUNE = 1;').json);
  ok('throwing, oversized output, missing decide and `export` syntax are handled');
  const box = new BrainBox(LIMITS);
  box.load('function decide(v) { state.n = (state.n || 0) + 1; log("n", state.n); return { 1: { type: "auto" }, r: random() }; }', '{}', 42, '');
  const r1 = box.decide(view), r2 = box.decide(view);
  assert.deepEqual(r2.logs, ['n 2']);
  const box2 = new BrainBox(LIMITS);
  box2.load('function migrate(old) { return { n: old.n * 10 }; }\nfunction decide(v) { return { n: state.n, r: random() }; }', '{}', 42, box.stateJson());
  assert.equal(JSON.parse(box2.decide(view).json).n, 20);
  const box3 = new BrainBox(LIMITS); box3.load('function decide(v) { return { r: random() }; }', '{}', 42, '');
  assert.equal(JSON.parse(box3.decide(view).json).r, JSON.parse(r1.json).r);
  ok('state persists, migrate() carries it across a swap, random() is seeded');
  assert.ok(syntaxError('function decide( {'));
  const [bad, thrower, hog, good] = await Promise.all([
    validateBrain('function decide(view) { return {}; '), validateBrain('function decide(view) { return view.nope.x; }'),
    validateBrain('function decide(view) { let s = 0; for (let i = 0; i < 3e7; i++) s += i % 7; return {}; }'), validateBrain(baseline),
  ]);
  assert.equal(bad.stage, 'syntax'); assert.equal(thrower.stage, 'smoke'); assert.match(thrower.error, /threw/); assert.equal(hog.ok, false);
  assert.equal(good.ok, true); assert.ok(good.ordersGiven > 500); assert.equal(good.invalid, 0);
  ok(`off-line validation: syntax error, throwing and too-slow brains rejected; baseline accepted (avg ${good.msAvg.toFixed(2)} ms per decision)`);
}

// ---------------------------------------------------------------- 3. full arena match, two scripted agents
section('full arena match (fast-forward), two scripted agents');
{
  const SECRET = 'SECRET_AWAY_TACTIC_7f3a';
  const tune = (key, value) => (code) => code.replace(new RegExp(`(${key}: )[\\d.]+`), `$1${value}`);
  const results = [[], []];
  const rec = (t) => (r) => results[t].push(r);
  const home = [
    { afterSec: 8, notes: 'two pressers', edit: tune('pressers', 2), onResult: rec(0) },
    { afterSec: 10, notes: 'broken on purpose (syntax)', edit: (c) => c.replace('function decide(view) {', 'function decide(view) {{'), onResult: rec(0) },
    { afterSec: 8, notes: 'broken on purpose (throws)', edit: (c) => c.replace('function decide(view) {', 'function decide(view) {\n  if (view.tick > 60) return view.missing.field;'), onResult: rec(0) },
    // passes the smoke test (60 calls per side), then hangs live after 150 decisions -> hard kill -> worker restarted, same version (it had proven itself)
    { afterSec: 8, notes: 'hangs after 150 decisions', edit: (c) => c.replace('function decide(view) {', 'function decide(view) {\n  state.calls = (state.calls || 0) + 1; if (state.calls > 150) for (;;) {}'), onResult: rec(0) },
    { afterSec: 45, notes: 'back to a sane brain, longer shots', edit: (c) => tune('shootRange', 24)(c.replace(/\n  state\.calls = [^\n]*/, '')), onResult: rec(0) },
  ];
  const away = [
    { afterSec: 6, notes: `${SECRET} notes`, edit: (c) => `// ${SECRET}\n` + c.replace('function decide(view) {', `function decide(view) {\n  if (view.tick % 300 === 0) log('${SECRET} log');`), onResult: rec(1) },
    // passes the smoke test (match time < 10 s there), hangs on its first live call -> never proven -> automatic rollback
    { afterSec: 14, notes: 'hangs as soon as it is live', edit: (c) => c.replace('function decide(view) {', 'function decide(view) {\n  if (view.time > 10) for (;;) {}'), onResult: rec(1) },
    { afterSec: 12, notes: 'far too slow', edit: (c) => c.replace('function decide(view) {', 'function decide(view) {\n  let s = 0; for (let i = 0; i < 3e7; i++) s += i % 7;'), onResult: rec(1) },
    { afterSec: 10, notes: 'invalid orders mixed in', edit: (c) => { const i = c.lastIndexOf('  return orders;\n}'); return c.slice(0, i) + '  orders[3] = { type: "fly" };\n' + c.slice(i); }, onResult: rec(1) },
    { afterSec: 20, notes: 'clean again', edit: (c) => tune('holdTicks', 3)(c.replace('  orders[3] = { type: "fly" };\n', '')), onResult: rec(1) },
  ];
  const arena = await new ArenaMatch({ fast: true, halfLengthSec: 90, seed: 11 }).init();
  const events = [];
  arena.on('arena', (e) => events.push(e));
  const views0 = []; const origTick = arena._tick.bind(arena);
  arena._tick = () => { origTick(); if (arena.m.tick % 600 === 0) views0.push(JSON.stringify(buildView(arena.m, 0))); };
  const digests = [[], []];
  const mk = (team, script) => scripted.start({
    team, opts: { script }, getDigest: () => { const d = arena.getDigest(team); digests[team].push(d); return d; }, getCurrentCode: () => arena.getCode(team),
    submitCode: (code, notes) => arena.submitCode(team, code, notes), log: () => {}, sleep: (s) => arena.sleep(s), isOver: () => arena.over,
  });
  const agents = [mk(0, home), mk(1, away)];
  const t0 = Date.now();
  const result = await arena.start();
  await Promise.all(agents);
  const st = arena.publicState();
  console.log(`  (180 sim seconds in ${((Date.now() - t0) / 1000).toFixed(1)} s wall; score ${result.score.join('-')}; home versions ${st.teams[0].versions.map((v) => `v${v.n}:${v.source}`).join(' ')}; away ${st.teams[1].versions.map((v) => `v${v.n}:${v.source}`).join(' ')})`);

  assert.equal(result.reason, 'fulltime'); assert.equal(result.clock, 90); assert.equal(arena.m.phase, 'fulltime');
  ok('match ran to full time (90 match minutes)');
  assert.deepEqual(results[0].map((r) => r.ok), [true, false, false, true, true]);
  assert.deepEqual(results[1].map((r) => r.ok), [true, true, false, true, true]);
  assert.ok(st.teams[0].versions.filter((v) => v.source === 'agent').length === 3 && st.teams[1].versions.filter((v) => v.source === 'agent').length === 4);
  for (const v of st.teams[0].versions) { assert.ok(v.liveAt.clock >= 0 && v.liveAt.wallMs > 0 && Array.isArray(v.liveAt.score)); }
  assert.ok(st.teams[0].versions.every((v, i, a) => i === 0 || v.liveAt.simT > a[i - 1].liveAt.simT));
  ok('accepted submissions were hot-swapped in order, with match minute / score / timestamp per version');
  assert.match(results[0][1].error, /^\[syntax\]/); assert.match(results[0][2].error, /^\[smoke\].*threw/); assert.match(results[0][2].error, /missing|undefined/);
  assert.match(results[1][2].error, /^\[smoke\]/);
  assert.equal(events.filter((e) => e.type === 'reject').length, 3);
  ok('broken code (syntax error, exception, too slow) was rejected with the error returned to its author; the old brain kept playing');
  const restarts = events.filter((e) => e.type === 'restart' && e.team === 0), rollbacks = events.filter((e) => e.type === 'swap' && e.version.source === 'rollback');
  assert.ok(restarts.length >= 1, 'home: hung worker restarted with the same (proven) version');
  assert.ok(rollbacks.some((e) => e.team === 1), 'away: unproven hanging version rolled back');
  const rb = st.teams[1].versions.find((v) => v.source === 'rollback');
  assert.equal(rb.code, st.teams[1].versions[rb.rollbackOf - 1].code);
  assert.ok(arena.T[0].health.kills >= 1 && arena.T[1].health.kills >= 1);
  const lastHome = arena.T[0].live, lastAway = arena.T[1].live;
  assert.ok(lastHome.cleanCalls > 200 && lastAway.cleanCalls > 200, 'both sandboxes kept deciding after the kills');
  ok(`sandbox kills and recovers (home: ${restarts.length} restart(s) of a proven version; away: rollback to v${rb.rollbackOf})`);
  assert.ok(results[1][3].warnings.some((w) => /invalid orders/.test(w)));
  const awayInvalid = digests[1].some((d) => d.incidents.invalidOrders.count > 0 && /fly/.test(d.incidents.invalidOrders.example));
  assert.ok(awayInvalid, 'invalid orders reported to their author with an example');
  assert.ok(digests[0].some((d) => d.incidents.rejectedSubmissions.length > 0));
  assert.ok(digests[1].some((d) => d.incidents.rollbacks > 0) || arena.getDigest(1).incidents.rollbacks > 0);
  assert.ok(arena.getDigest(1, { mark: false }).incidents.log.some((l) => l.includes(SECRET)) || digests[1].some((d) => d.incidents.log.some((l) => l.includes(SECRET))));
  ok('incidents (invalid orders, rejections, rollbacks, own log lines) reach the author through the digest');
  const homeSees = JSON.stringify([digests[0], arena.getDigest(0, { mark: false }), views0]);
  assert.ok(!homeSees.includes(SECRET), 'opponent code / notes / log lines must never reach the other team');
  assert.ok(!homeSees.includes('fly') && !homeSees.includes('far too slow') && !homeSees.includes('hangs as soon'));
  assert.ok(JSON.stringify(arena.getDigest(0, { mark: false }).opponent).length > 50);
  const d0 = arena.getDigest(0, { mark: false }), d1 = arena.getDigest(1, { mark: false });
  assert.deepEqual(Object.keys(d0), Object.keys(d1));
  assert.deepEqual(Object.keys(d0), ['match', 'brain', 'sinceLastDigest', 'sinceLastSwap', 'wholeMatch', 'opponent', 'events', 'incidents', 'versions']);
  assert.equal(d0.wholeMatch.me.shots, d1.wholeMatch.opp.shots);
  ok('no cross-team leak in views or digests; digest shape is stable');
  assert.ok(arena.timeline.length >= 30 && arena.timeline.every((s) => s.poss >= 0 && s.poss <= 100));
  await arena.stop();
}

// ---------------------------------------------------------------- 4. baseline football
section('baseline brain v built-in AI');
{
  const sum = { passes: 0, passesOk: 0, shots: 0, oppShots: 0, poss: 0, incidents: 0, worst: 0, ms: 0 }, scores = [];
  for (const seed of [9, 13]) { // two matches: the engine is tuned by other people, one seed alone is too brittle a check
    const arena = await new ArenaMatch({ fast: true, halfLengthSec: 240, seed }).init();
    let still = 0; const origTick = arena._tick.bind(arena);
    arena._tick = () => { origTick(); const m = arena.m, b = m.ball; if (m.phase === 'play' && Math.hypot(b.vx, b.vz) < 0.15) { still++; sum.worst = Math.max(sum.worst, still); } else still = 0; };
    arena.submitCode(1, 'function decide(view) { return {}; }', 'built-in AI only');
    const res = await arena.start();
    const dg = arena.getDigest(0), d = dg.wholeMatch, inc = dg.incidents;
    scores.push(res.score.join('-'));
    sum.passes += d.me.passes; sum.passesOk += Math.round((d.me.passes * d.me.passPct) / 100); sum.shots += d.me.shots; sum.oppShots += d.opp.shots; sum.poss += d.me.possessionPct / 2;
    sum.incidents += inc.errors.count + inc.timeouts.count + inc.invalidOrders.count; sum.ms = Math.max(sum.ms, arena.T[0].health.msAvg);
    await arena.stop();
  }
  console.log(`  (baseline v built-in over two 8-minute matches: ${scores.join(', ')}; baseline possession ${sum.poss.toFixed(0)}%, passes ${sum.passes} (${Math.round((100 * sum.passesOk) / sum.passes)}%), shots ${sum.shots}; built-in shots ${sum.oppShots}; longest dead ball in play ${(sum.worst / 60).toFixed(1)} s)`);
  assert.ok(sum.passes >= 120 && sum.passesOk / sum.passes >= 0.6, 'baseline passes the ball');
  assert.ok(sum.shots >= 2 && sum.shots + sum.oppShots >= 6, 'shots happen');
  assert.ok(sum.poss >= 25 && sum.poss <= 75);
  assert.ok(sum.worst / 60 < 8, 'no stalls');
  assert.equal(sum.incidents, 0);
  assert.ok(sum.ms < LIMITS.avgMs);
  ok('baseline produces plausible football: passes, shots, no stalls, no incidents, within the time budget');
}

// ---------------------------------------------------------------- 5. adapters against mocks
section('agent adapters (mocked backends — no model calls)');
{
  const Anthropic = (await import('@anthropic-ai/sdk')).default;
  const fakeCtx = (opts, over = { n: 0 }) => {
    const log = [], submitted = [];
    return {
      log, submitted,
      ctx: { team: 0, teamName: 'Test FC', opts: { firstDelaySec: 0, minIntervalSec: 5, ...opts }, apiDocs: 'DOCS', baselineCode: baseline, matchMinutes: 10, realSecondsLeft: () => 300,
        getDigest: () => ({ match: { clock: 12 } }), getCurrentCode: () => baseline, log: (e) => { log.push(e); if (e.kind === 'round' || e.kind === 'error') over.n++; }, sleep: async () => {}, isOver: () => over.n >= (opts.rounds ?? 2),
        submitCode: async (code, notes) => { submitted.push({ code, notes }); return code.includes('BROKEN') ? { ok: false, error: '[syntax] SyntaxError: nope' } : { ok: true, version: submitted.length + 1, liveAtMinute: 12 }; } },
    };
  };
  const msg = (content, stop_reason = 'tool_use') => ({ content, stop_reason, model: 'mock-model', usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 } });
  const use = (name, input, id = 'tu_' + Math.random().toString(36).slice(2)) => ({ type: 'tool_use', id, name, input });
  { // normal flow: digest -> broken submit -> fixed submit; request shape per the Anthropic docs
    const requests = [];
    const replies = [
      msg([{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'Checking numbers.' }, use('get_digest', {})]),
      msg([use('submit_brain', { code: '/* BROKEN */', notes: 'try 1' })]),
      msg([use('submit_brain', { code: 'function decide(v){return {}}', notes: 'fixed' })]),
      msg([{ type: 'text', text: 'Keeping it.' }], 'end_turn'),
    ];
    const client = { beta: { messages: { stream: (p) => { requests.push(structuredClone(p)); return { finalMessage: async () => replies.shift() ?? msg([], 'end_turn') }; } } } };
    const f = fakeCtx({ client, sdk: Anthropic, rounds: 1 });
    await (await import('./agents/claude.js')).start(f.ctx);
    const p = requests[0];
    assert.equal(p.model, 'claude-opus-5-5'); assert.deepEqual(p.thinking, { type: 'adaptive' }); assert.deepEqual(p.output_config, { effort: 'medium' });
    assert.deepEqual(p.tool_choice, { type: 'auto' }); assert.deepEqual(p.betas, ['server-side-fallback-2026-07-01']); assert.equal(p.fallbacks, 'default');
    assert.deepEqual(p.tools.map((t) => t.name), ['get_digest', 'get_current_code', 'submit_brain']);
    assert.ok(p.tools.every((t) => t.strict === true && t.eager_input_streaming === true && t.input_schema.additionalProperties === false));
    assert.deepEqual(p.system[0].cache_control, { type: 'ephemeral' }); assert.ok(p.system[0].text.includes('DOCS') && p.system[0].text.includes('Test FC'));
    assert.ok(!p.system[0].text.includes('"clock"'), 'volatile digest must not be in the cached system prompt');
    assert.ok(p.messages[0].content.includes('"clock":12') && p.messages[0].content.includes('300 seconds'));
    assert.equal(requests[0].system[0].text, requests[2].system[0].text);
    assert.equal(requests[2].messages.length, 5); assert.equal(requests[2].messages[4].content[0].is_error, true);
    assert.equal(requests[1].messages[1].content[0].type, 'thinking', 'assistant content is echoed back unmodified');
    assert.equal(f.submitted.length, 2); assert.equal(requests.length, 3, 'the round ends once a submission is live');
    assert.ok(f.log.some((e) => e.kind === 'round' && e.usage.cacheRead === 2700));
    ok('claude adapter: request shape (adaptive thinking, effort, strict + eager tools, auto tool choice, cached system prefix, fallbacks beta), tool loop, retry after a rejected submission');
  }
  { // refusal, max_tokens, invalid tool input, degradation on a gateway, auth failure
    const mkClient = (fn) => ({ beta: { messages: { stream: (p) => ({ finalMessage: async () => fn(p) }) } } });
    let f = fakeCtx({ sdk: Anthropic, rounds: 1, client: mkClient(() => msg([use('submit_brain', { code: 'x' })], 'refusal')) });
    await (await import('./agents/claude.js')).start(f.ctx);
    assert.equal(f.submitted.length, 0); assert.ok(f.log.some((e) => e.kind === 'refusal'));
    f = fakeCtx({ sdk: Anthropic, rounds: 1, client: mkClient(() => msg([use('submit_brain', { code: 'function decide(' })], 'max_tokens')) });
    await (await import('./agents/claude.js')).start(f.ctx);
    assert.equal(f.submitted.length, 0);
    let n = 0, second;
    f = fakeCtx({ sdk: Anthropic, rounds: 1, client: mkClient((p) => { if (n++ === 0) return msg([use('submit_brain', { code: 42, extra: 1 })]); second = p; return msg([], 'end_turn'); }) });
    await (await import('./agents/claude.js')).start(f.ctx);
    assert.equal(f.submitted.length, 0); assert.match(second.messages[2].content[0].content, /INVALID_INPUT/);
    ok('claude adapter: refusal and max_tokens stop the round before any tool runs; an invalid tool input is returned as an error, not executed');
    const seen = [];
    const picky = mkClient((p) => {
      seen.push({ fallbacks: 'fallbacks' in p, strict: !!p.tools[0].strict, eager: !!p.tools[0].eager_input_streaming, thinking: 'thinking' in p });
      if ('fallbacks' in p) throw new Anthropic.BadRequestError(400, { error: { message: 'unknown field' } }, 'unknown field', new Headers());
      if (p.tools[0].strict) throw new Anthropic.BadRequestError(400, { error: { message: 'tools.0.strict: Extra inputs are not permitted' } }, 'tools.0.strict: Extra inputs are not permitted', new Headers());
      return msg([use('submit_brain', { code: 'function decide(v){return {}}', notes: 'n' })]);
    });
    f = fakeCtx({ sdk: Anthropic, rounds: 2, client: picky });
    await (await import('./agents/claude.js')).start(f.ctx);
    assert.deepEqual(seen[0], { fallbacks: true, strict: true, eager: true, thinking: true });
    assert.deepEqual(seen[2], { fallbacks: false, strict: false, eager: true, thinking: true });
    assert.ok(seen.slice(2).every((s) => !s.fallbacks && !s.strict), 'dropped features stay dropped for the rest of the match');
    assert.equal(f.log.filter((e) => e.kind === 'degraded').length, 2);
    ok('claude adapter: a rejected optional feature is dropped (fallbacks, then strict), remembered and logged');
    f = fakeCtx({ sdk: Anthropic, rounds: 5, client: mkClient(() => { throw new Anthropic.AuthenticationError(401, {}, 'bad key', new Headers()); }) });
    await (await import('./agents/claude.js')).start(f.ctx);
    assert.ok(f.log.some((e) => e.kind === 'stopped')); assert.equal(f.log.filter((e) => e.kind === 'error').length, 1);
    const saved = { k: process.env.ANTHROPIC_API_KEY, t: process.env.ANTHROPIC_AUTH_TOKEN };
    delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_AUTH_TOKEN;
    let failedClearly = null;
    if (!saved.k && !saved.t) { try { await (await import('./agents/claude.js')).start(fakeCtx({}).ctx); } catch (e) { failedClearly = e.message; } assert.match(failedClearly || '', /credential/i); }
    if (saved.k) process.env.ANTHROPIC_API_KEY = saved.k; if (saved.t) process.env.ANTHROPIC_AUTH_TOKEN = saved.t;
    ok(`claude adapter: an authentication error stops the agent; with no credential it fails at start ("${failedClearly ?? 'skipped: a credential is configured'}")`);
  }
  { // openai-compatible with a mocked fetch
    const calls = [];
    const reply = (message, finish_reason = 'tool_calls') => ({ ok: true, status: 200, json: async () => ({ choices: [{ message, finish_reason }], usage: { prompt_tokens: 5, completion_tokens: 6 } }), text: async () => '' });
    const queue = [
      reply({ role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_current_code', arguments: '{}' } }] }),
      reply({ role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'submit_brain', arguments: '{"code": "function decide' } }] }),
      reply({ role: 'assistant', content: 'ok', tool_calls: [{ id: 'c3', type: 'function', function: { name: 'submit_brain', arguments: JSON.stringify({ code: 'function decide(v){return {}}', notes: 'n' }) } }] }),
    ];
    const fetchMock = async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/v1/models')) return { ok: true, status: 200, json: async () => ({ data: [{ id: 'prov/model-a' }, { id: 'prov/model-b' }] }) };
      return queue.shift() ?? reply({ role: 'assistant', content: 'done' }, 'stop');
    };
    const env = { ARENA_GATEWAY_URL: 'https://gw.example:18543/v1/', ARENA_HOME_GATEWAY_KEY: 'k-123' };
    const f = fakeCtx({ fetch: fetchMock, env, model: 'prov/model-a', rounds: 1 });
    const oa = await import('./agents/openai.js');
    await oa.start(f.ctx);
    const chat = calls.filter((c) => c.url === 'https://gw.example:18543/v1/chat/completions');
    assert.equal(chat.length, 3); assert.equal(chat[0].headers.authorization, 'Bearer k-123'); assert.equal(chat[0].body.model, 'prov/model-a');
    assert.equal(chat[0].body.tools[2].function.name, 'submit_brain'); assert.equal(chat[0].body.tool_choice, 'auto');
    assert.match(chat[2].body.messages.at(-1).content, /INVALID_JSON/); assert.equal(chat[2].body.messages.at(-1).role, 'tool');
    assert.equal(f.submitted.length, 1);
    assert.ok(!JSON.stringify(f.log).includes('k-123'), 'the key never appears in logs');
    assert.deepEqual(await oa.listModels({ url: 'https://gw.example:18543', key: '', fetch: fetchMock }), ['prov/model-a', 'prov/model-b']);
    assert.equal(calls.at(-1).headers.authorization, undefined, 'no Authorization header without a key');
    ok('openai-compatible adapter: chat/completions tool loop, bearer key from env only, bad JSON arguments returned as an error, model listing');
  }
  { // command + http
    const cmd = `node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);console.log(JSON.stringify({code:r.currentCode.replace('pressers: 1','pressers: 2'),notes:'round '+r.round+' '+(r.digest.match.clock)}))})"`;
    let f = fakeCtx({ command: cmd, rounds: 1 });
    await (await import('./agents/command.js')).start(f.ctx);
    assert.equal(f.submitted.length, 1); assert.ok(f.submitted[0].code.includes('pressers: 2')); assert.equal(f.submitted[0].notes, 'round 1 12');
    let body;
    f = fakeCtx({ url: 'http://agent.example/edit', token: 't', rounds: 1, fetch: async (url, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, text: async () => 'Here you go: {"code": "function decide(v){return {}}", "notes": "via http"}' }; } });
    await (await import('./agents/http.js')).start(f.ctx);
    assert.deepEqual(Object.keys(body), ['team', 'teamName', 'round', 'digest', 'currentCode', 'apiDocs', 'baselineCode', 'lastResult']);
    assert.equal(f.submitted[0].notes, 'via http');
    await assert.rejects((await import('./agents/command.js')).start(fakeCtx({}).ctx), /no command configured/);
    ok('command adapter (real child process, JSON on stdin/stdout) and http adapter (mocked fetch)');
  }
}

// ---------------------------------------------------------------- 6. recording round trip
section('recording / replay round trip');
{
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const { createArena } = await import('./server.js');
  const { readRecording } = await import('./recorder.js');
  const { createCursor } = await import('../../shared/recording.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-rec-'));
  const host = createArena({ recordingsDir: dir, skipModelCheck: true, log: () => {} });
  const st = await host.startMatch({ fast: true, halfLengthSec: 45, seed: 9, home: { adapter: 'scripted' }, away: { adapter: 'scripted' } });
  const originals = [];
  st.arena.on('snap', (s) => originals.push(JSON.parse(JSON.stringify(s))));
  await st.arena.done;
  await new Promise((r) => { const w = setInterval(() => { if (st.recorded) { clearInterval(w); r(); } }, 20); });
  const rec = readRecording(st.recorded.file), frameAt = createCursor(rec);
  const off = rec.frames.length - originals.length; // the first few snapshots are emitted before this test can listen
  assert.ok(off >= 0 && off <= 4);
  assert.equal(rec.header.kind, 'arena'); assert.equal(rec.header.seed, 9); assert.equal(rec.header.versions[0][0].code, baseline);
  let maxPos = 0, maxFacing = 0;
  for (const i of [0, 1, 7, 149, 150, 151, 777, 1500, originals.length - 1, 400, 3]) { // out of order on purpose: random access
    const a = originals[i], b = frameAt(i + off);
    assert.equal(b.phase, a.phase); assert.deepEqual(b.score, a.score); assert.equal(b.ball.owner, a.ball.owner); assert.equal(b.players.length, 22);
    assert.ok(Math.abs(b.t - a.t) <= 0.001 && Math.abs(b.matchClock - a.matchClock) <= 0.011);
    maxPos = Math.max(maxPos, Math.abs(b.ball.x - a.ball.x), Math.abs(b.ball.y - a.ball.y), Math.abs(b.ball.z - a.ball.z));
    a.players.forEach((p, j) => {
      const r = b.players[j];
      maxPos = Math.max(maxPos, Math.abs(r.x - p.x), Math.abs(r.z - p.z));
      let df = Math.abs(r.facing - p.facing) % (2 * Math.PI); if (df > Math.PI) df = 2 * Math.PI - df; maxFacing = Math.max(maxFacing, df);
      assert.equal(r.anim, p.anim); assert.equal(r.id, p.id); assert.equal(r.role, p.role); assert.equal(r.holding, p.holding);
      assert.ok(Math.abs(r.animT - p.animT) <= 0.0051 && Math.abs(r.vx - p.vx) <= 0.051 && Math.abs(r.stamina - p.stamina) <= 0.0051);
    });
  }
  assert.ok(maxPos <= 0.0051, `positions within 1 cm quantisation (max error ${maxPos})`);
  assert.ok(maxFacing <= 0.0088, `facing within 1 degree quantisation (max error ${maxFacing})`);
  const evA = originals.reduce((n, s) => n + s.events.length, 0), evB = rec.frames.reduce((n, f) => n + (f.e ? f.e.length : 0), 0);
  assert.ok(evB >= evA && evB - evA <= 3);
  const kinds = {}; for (const o of rec.others) kinds[o.k] = (kinds[o.k] || 0) + 1;
  const swaps = rec.others.filter((o) => o.k === 'a' && o.e.type === 'swap');
  assert.ok(swaps.length >= 2 && swaps.every((o) => o.e.version.code.includes('function decide') && o.e.version.notes && o.e.version.liveAt.wallMs && o.e.version.smoke));
  assert.ok(kinds.d >= 2 && kinds.l >= 2 && kinds.end === 1 && rec.others.some((o) => o.k === 'a' && o.e.type === 'timeline'));
  const list = host.listRecordings?.() ?? null;
  const perMin = st.recorded.bytes / 1.5;
  console.log(`  (${rec.frames.length} frames at 30 Hz for 90 s of match: ${(st.recorded.bytes / 1024).toFixed(0)} KB = ${(perMin / 1024).toFixed(0)} KB per real minute -> about ${((perMin * 10) / 1048576).toFixed(2)} MB for a 10-minute match; max position error ${(maxPos * 100).toFixed(2)} cm)`);
  assert.ok(perMin * 10 < 5 * 1048576, 'a 10-minute match stays well under 5 MB');
  void list;
  ok('recording round trip: every frame and event is in the file; sampled frames match the originals within quantisation; versions (code, notes, time, validation), digests and timeline are stored');
  await host.close(); fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${passed} checks passed in ${((Date.now() - t00) / 1000).toFixed(1)} s`);
process.exit(0);
