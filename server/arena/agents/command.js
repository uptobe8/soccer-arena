// `command` adapter: plug in ANY external tool. Each round the configured command is spawned once,
// receives one JSON request on stdin and must print one JSON object on stdout:
//   stdin : { team, teamName, round, digest, currentCode, apiDocs, baselineCode, lastResult }
//   stdout: { code, notes }      or   { skip: true }   (keep the current brain this round)
// The command comes from server-side configuration only (CLI flag / env), never from the browser.
import { spawn } from 'node:child_process';
import { editLoop } from './common.js';

export function buildRequest(ctx, round, lastResult) {
  return { team: ctx.team, teamName: ctx.teamName, round, digest: ctx.getDigest(), currentCode: ctx.getCurrentCode(), apiDocs: ctx.apiDocs, baselineCode: ctx.baselineCode, lastResult };
}

export function parseReply(text) {
  let obj;
  try { obj = JSON.parse(text); } catch {
    const a = text.indexOf('{'), b = text.lastIndexOf('}'); // tolerate chatter around the JSON object
    if (a < 0 || b <= a) throw new Error('reply is not JSON');
    obj = JSON.parse(text.slice(a, b + 1));
  }
  if (!obj || typeof obj !== 'object') throw new Error('reply is not a JSON object');
  if (obj.skip) return null;
  if (typeof obj.code !== 'string' || !obj.code.trim()) throw new Error('reply has no "code" string');
  return { code: obj.code, notes: typeof obj.notes === 'string' ? obj.notes : '' };
}

function runCommand(command, input, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(reject, new Error(`command timed out after ${timeoutMs / 1000} s`)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; if (out.length > 2e6) { child.kill('SIGKILL'); finish(reject, new Error('command output too large')); } });
    child.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    child.on('error', (e) => finish(reject, e));
    child.on('close', (code) => (code === 0 ? finish(resolve, out) : finish(reject, new Error(`command exited with code ${code}: ${err.slice(0, 300)}`))));
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

export async function start(ctx) {
  const command = ctx.opts?.command;
  if (!command || typeof command !== 'string') throw new Error('command adapter: no command configured (use --home-command / --away-command)');
  const timeoutMs = Math.max(5, +ctx.opts.timeoutSec || 180) * 1000;
  let lastResult = null;
  await editLoop(ctx, async (round) => {
    const reply = parseReply(await runCommand(command, buildRequest(ctx, round, lastResult), timeoutMs));
    if (!reply) { lastResult = { skipped: true }; return { skipped: true }; }
    lastResult = await ctx.submitCode(reply.code, reply.notes);
    ctx.log({ kind: lastResult.ok ? 'submitted' : 'rejected', round, text: lastResult.ok ? `v${lastResult.version} live: ${reply.notes.slice(0, 200)}` : `rejected: ${String(lastResult.error).slice(0, 300)}` });
  });
}
