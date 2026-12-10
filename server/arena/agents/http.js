// `http` adapter: the same request/response JSON as the `command` adapter, POSTed to a URL.
// URL and optional bearer token come from server-side configuration only (CLI flag / env).
import { editLoop } from './common.js';
import { buildRequest, parseReply } from './command.js';

export async function start(ctx) {
  const url = ctx.opts?.url, doFetch = ctx.opts?.fetch || fetch;
  if (!url || typeof url !== 'string') throw new Error('http adapter: no URL configured (use --home-url / --away-url)');
  const timeoutMs = Math.max(5, +ctx.opts.timeoutSec || 180) * 1000;
  const headers = { 'content-type': 'application/json' };
  if (ctx.opts.token) headers.authorization = `Bearer ${ctx.opts.token}`;
  let lastResult = null;
  await editLoop(ctx, async (round) => {
    const res = await doFetch(url, { method: 'POST', headers, body: JSON.stringify(buildRequest(ctx, round, lastResult)), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status} from agent endpoint`);
    const reply = parseReply(await res.text());
    if (!reply) { lastResult = { skipped: true }; return { skipped: true }; }
    lastResult = await ctx.submitCode(reply.code, reply.notes);
    ctx.log({ kind: lastResult.ok ? 'submitted' : 'rejected', round, text: lastResult.ok ? `v${lastResult.version} live: ${reply.notes.slice(0, 200)}` : `rejected: ${String(lastResult.error).slice(0, 300)}` });
  });
}
