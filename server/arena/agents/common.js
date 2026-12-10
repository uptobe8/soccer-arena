// Shared pieces of the arena agent adapters.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
//
// THE ADAPTER INTERFACE — every adapter exports
//   start(ctx) -> Promise<void>     runs its edit loop until full-time (or throws at once if it cannot start)
// with ctx = {
//   team, teamName, opts,                      // opts: this team's adapter options (server-side config)
//   apiDocs, baselineCode,                     // docs/ARENA_BRAIN_API.md text, shared/brains/baseline.js text
//   getDigest() -> object,                     // feedback digest (see server/arena/feedback.js)
//   getCurrentCode() -> string,
//   submitCode(code, notes) -> Promise<{ok, error?, version?, warnings?}>,   // validate + hot-swap; never throws
//   log(entry),                                // {kind, text, ...} -> spectators and the server console
//   sleep(seconds) -> Promise, isOver() -> boolean   // match-clock sleep (real seconds in a live match)
// }

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export function systemPrompt(ctx) {
  // Stable for the whole match (and identical for both teams except the name): cache-friendly. No clocks, no ids.
  return [
    `You are the head coach and sole programmer of the football team "${ctx.teamName}" in a live ARENA match.`,
    'Another AI agent coaches the opponent. Each of you controls your eleven players ONLY through a JavaScript "brain": a single source file that defines `function decide(view)`, called 10 times a second for your team. The match is running in real time right now and never pauses; whoever leads after 90 match minutes wins.',
    '',
    'How you work:',
    `- The whole match lasts only about ${ctx.matchMinutes ?? 10} REAL minutes (90 match minutes are compressed into that). You are called once per "round", roughly every half minute, with a fresh digest of match statistics and your current code. Every round message tells you how many real seconds remain.`,
    '- Read the digest, decide what is going wrong or could be exploited, then call `submit_brain` with the COMPLETE new source file and a short note explaining the change. Small, targeted edits that you can evaluate in the next digest beat rewrites: a rewrite costs you minutes of a ten-minute match and usually breaks something.',
    '- A submission is validated off-line first (syntax, then a short self-play smoke test). If it is rejected you get the error back: fix it and submit again in the same round. If it is accepted it is hot-swapped into the live match within a fraction of a second.',
    '- The ONLY way to change your team is the `submit_brain` tool. Describing a change in text does nothing. If you judge that the current brain should stay as it is this round, say so in one sentence and do not submit.',
    '- You may call `get_digest` or `get_current_code` to re-read fresh data (for example after a submission).',
    ...(ctx.runPython ? [
      '- You have a private analysis workspace and the `run_python` tool (Python 3 with pandas, numpy, scipy, matplotlib, scikit-learn, statsmodels). It holds the full match so far in YOUR frame: tracking.csv (every player and the ball, 10 Hz, exactly what your brain sees), events.csv (passes, shots, tackles, saves, fouls, goals...), orders.csv (your own brain\'s orders), digests.jsonl, versions.csv and my_brain/v<N>.js (your own brain versions). README.md documents the columns. Use it when the digest is not enough to find out why you are losing the ball or conceding chances. Files persist between calls, so you can save helper modules or results. No network; each call is limited to 45 s; the match keeps running while you analyse, so keep analyses short and targeted.',
      '- Your workspace is private: the opponent cannot see your code, data or analysis, and you cannot see theirs.',
    ] : []),
    '- Physics, rules and the opponent are not yours to change. You never see the opponent\'s code, only how they play.',
    '- A brain that throws, returns invalid orders or is too slow hurts only your own team: the digest lists such incidents under `incidents`. Fix them first.',
    '- Any player you give no order to is played by the built-in AI.',
    '',
    'Be decisive and economical: the clock is running while you think.',
    '',
    '=== BRAIN API REFERENCE ===',
    ctx.apiDocs,
    '',
    '=== BASELINE BRAIN (the code both teams start from) ===',
    '```js', ctx.baselineCode, '```',
  ].join('\n');
}

export function roundMessage(ctx, round, memory) {
  // Volatile content: goes AFTER the cached system prefix.
  return [
    `Round ${round}. Real time remaining in the match: about ${Math.round(ctx.realSecondsLeft?.() ?? 0)} seconds.`,
    memory.length ? `Your notes from earlier rounds (oldest first):\n${memory.map((m) => `- ${m}`).join('\n')}` : 'This is your first round.',
    '',
    'Current digest (JSON):',
    JSON.stringify(ctx.getDigest()),
    '',
    'Your brain that is live right now:',
    '```js', ctx.getCurrentCode(), '```',
    '',
    'Decide whether to change it. If you do, call submit_brain with the complete new file.',
  ].join('\n');
}

// Tool definitions in a neutral form; adapters wrap them for their wire format.
export const TOOLS = [
  { name: 'get_digest', description: 'Get a fresh statistics digest for your team: score and time, rolling stats since the last digest and since your last code swap, chances conceded and how, turnovers by zone, the opponent\'s positional profile, recent events, and your own sandbox incidents. Call it when you need newer numbers than the ones in the conversation.',
    schema: { type: 'object', properties: {}, required: [], additionalProperties: false } },
  { name: 'get_current_code', description: 'Get the full source of your brain that is live in the match right now.',
    schema: { type: 'object', properties: {}, required: [], additionalProperties: false } },
  { name: 'submit_brain', description: 'Submit a new brain. `code` must be the COMPLETE JavaScript source defining function decide(view). It is validated off-line and, if accepted, hot-swapped into the live match. Returns {ok:true, version} or {ok:false, error}. On an error, fix the code and call submit_brain again.',
    schema: { type: 'object', properties: { code: { type: 'string', description: 'Complete JavaScript source of the brain.' }, notes: { type: 'string', description: 'One or two sentences: what you changed and why.' } }, required: ['code', 'notes'], additionalProperties: false } },
  { name: 'run_python', description: 'Run a Python 3 script in your private analysis workspace (working directory) and get its stdout/stderr. pandas, numpy, scipy, matplotlib (save figures to out/*.png; up to two new PNGs are returned to you as images where supported), scikit-learn and statsmodels are installed. Data files (refreshed before every call): tracking.csv, events.csv, orders.csv, digests.jsonl, versions.csv, my_brain/; see README.md. Print only what you need: output is capped at 16 000 characters. 45 s limit, no network.',
    schema: { type: 'object', properties: { code: { type: 'string', description: 'Complete Python source to run.' } }, required: ['code'], additionalProperties: false } },
];

/** Tools available to this agent (run_python only when the server gave it a workspace). */
export const toolsFor = (ctx) => TOOLS.filter((t) => t.name !== 'run_python' || !!ctx.runPython);

/** Validate a parsed tool input against the tool's (tiny) schema. Returns null or an error string. */
export function validateToolInput(name, input) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return `unknown tool ${String(name).slice(0, 40)}`;
  if (input == null || typeof input !== 'object' || Array.isArray(input)) return 'input must be an object';
  for (const k of tool.schema.required) if (typeof input[k] !== 'string') return `"${k}" must be a string`;
  for (const k of Object.keys(input)) if (!(k in tool.schema.properties)) return `unexpected property "${k.slice(0, 40)}"`;
  if ((name === 'submit_brain' || name === 'run_python') && !input.code.trim()) return '"code" is empty';
  return null;
}

/** Execute one tool call. Returns { content: string, isError: boolean, submitted?: result }. Never throws. */
export async function runTool(ctx, name, input, memory) {
  const bad = validateToolInput(name, input);
  if (bad) return { content: JSON.stringify({ INVALID_INPUT: bad }), isError: true };
  if (name === 'get_digest') return { content: JSON.stringify(ctx.getDigest()), isError: false };
  if (name === 'get_current_code') return { content: ctx.getCurrentCode(), isError: false };
  if (name === 'run_python') {
    if (!ctx.runPython) return { content: JSON.stringify({ error: 'run_python is not available in this match' }), isError: true };
    const r = await ctx.runPython(input.code);
    const images = r.images || [];
    ctx.log({ kind: 'analysis', text: `run_python ${r.ok ? 'ok' : r.timedOut ? 'timed out' : 'failed'} in ${((r.ms || 0) / 1000).toFixed(1)} s${images.length ? ` · ${images.length} figure(s)` : ''}` });
    const body = { ok: r.ok, exitCode: r.exitCode ?? null, timedOut: !!r.timedOut, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(r.error ? { error: r.error } : {}), figures: images.map((i) => i.file) };
    return { content: JSON.stringify(body), isError: !r.ok, images };
  }
  const r = await ctx.submitCode(input.code, input.notes);
  if (r.ok) memory.push(`v${r.version} at ${r.liveAtMinute ?? '?'}': ${String(input.notes).slice(0, 240)}`);
  if (memory.length > 12) memory.splice(0, memory.length - 12);
  ctx.log({ kind: r.ok ? 'submitted' : 'rejected', text: r.ok ? `v${r.version} live: ${String(input.notes).slice(0, 200)}` : `rejected: ${String(r.error).slice(0, 300)}` });
  return { content: JSON.stringify(r), isError: !r.ok, submitted: r };
}

/**
 * The common edit loop: wait, run one round, wait at least minIntervalSec, repeat until full-time.
 * doRound(round) may throw; `fatal(err)` decides whether the agent gives up (e.g. bad credentials).
 */
export async function editLoop(ctx, doRound, { fatal = () => false } = {}) {
  const o = ctx.opts || {};
  const minInterval = Math.max(5, +o.minIntervalSec || 30), first = Math.max(0, +(o.firstDelaySec ?? 10));
  await ctx.sleep(first);
  let round = 0, failures = 0;
  while (!ctx.isOver()) {
    round++;
    const t0 = Date.now();
    try {
      ctx.log({ kind: 'thinking', round, text: 'Reviewing the match and considering tactical changes.' });
      const info = await doRound(round);
      failures = 0;
      ctx.log({ kind: 'round', round, ms: Date.now() - t0, ...(info || {}), text: `round ${round} done in ${((Date.now() - t0) / 1000).toFixed(1)} s${info?.usage ? ` · in ${info.usage.input} (cached ${info.usage.cacheRead}) out ${info.usage.output} tok` : ''}` });
    } catch (e) {
      failures++;
      const msg = String(e?.message || e).slice(0, 300);
      ctx.log({ kind: 'error', round, ms: Date.now() - t0, text: `round ${round} failed: ${msg}` });
      if (fatal(e) || failures >= 5) { ctx.log({ kind: 'stopped', text: `agent stopped after ${failures} failure(s); the current brain keeps playing` }); return; }
    }
    if (ctx.isOver()) break;
    await ctx.sleep(minInterval * Math.min(4, 1 + failures));
  }
}

export const DEFAULT_GATEWAY_URL = 'http://localhost:3425';
export const GATEWAY_KEY_FILE = path.join(os.homedir(), '.config/football-arena/gateway.key');
const isLocalUrl = (u) => { try { const h = new URL(u).hostname; return h === 'localhost' || h === '127.0.0.1' || h === '[::1]'; } catch { return false; } };

/**
 * Per-team gateway settings. Server-side only: from the environment, or (key only) from the private file
 * ~/.config/football-arena/gateway.key. Never from the browser. The key is never logged, echoed or stored elsewhere.
 * Returns { url, key, model, problem, warning }: `problem` is set when the gateway adapters must not start.
 */
export function gatewayEnv(team, env = process.env) {
  const side = team === 0 ? 'HOME' : 'AWAY';
  const url = (env[`ARENA_${side}_GATEWAY_URL`] || env.ARENA_GATEWAY_URL || DEFAULT_GATEWAY_URL).replace(/\/+$/, '').replace(/\/v1$/, '');
  let key = (env[`ARENA_${side}_GATEWAY_KEY`] || env.ARENA_GATEWAY_KEY || '').trim(), warning = null, problem = null;
  if (!key) {
    try {
      const st = fs.statSync(GATEWAY_KEY_FILE);
      key = fs.readFileSync(GATEWAY_KEY_FILE, 'utf8').trim();
      if (st.mode & 0o077) warning = `${GATEWAY_KEY_FILE} is readable by other users; run: chmod 600 ${GATEWAY_KEY_FILE}`;
    } catch { /* no key file */ }
  }
  if (!key && !isLocalUrl(url)) problem = `no gateway key: set ARENA_GATEWAY_KEY or put the key in ${GATEWAY_KEY_FILE} (chmod 600)`;
  return { url, key, model: env[`ARENA_${side}_MODEL`] || '', problem, warning };
}

export const OPENROUTER_URL = 'https://openrouter.ai/api';
/**
 * OpenRouter settings for the `openrouter` adapter (bring your own key). Server-side only, from the environment:
 * OPENROUTER_API_KEY (per team: ARENA_HOME_OPENROUTER_KEY / ARENA_AWAY_OPENROUTER_KEY), optional OPENROUTER_BASE_URL.
 * Model: --home-model / ARENA_HOME_MODEL, any OpenRouter id with tool calling (e.g. openai/gpt-5, anthropic/claude-opus-4).
 */
export function openrouterEnv(team, env = process.env) {
  const side = team === 0 ? 'HOME' : 'AWAY';
  const url = (env.OPENROUTER_BASE_URL || OPENROUTER_URL).replace(/\/+$/, '').replace(/\/v1$/, '');
  const key = (env[`ARENA_${side}_OPENROUTER_KEY`] || env.OPENROUTER_API_KEY || '').trim();
  return { url, key, model: env[`ARENA_${side}_MODEL`] || '', problem: key ? null : 'no OpenRouter key: set OPENROUTER_API_KEY (get one at https://openrouter.ai/keys)', warning: null,
    headers: { 'HTTP-Referer': 'https://github.com/nehamjain10/soccer-arena', 'X-Title': 'Soccer Arena' } };
}
