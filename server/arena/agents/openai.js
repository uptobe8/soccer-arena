// `openai-compatible` adapter ("Gateway (OpenAI format)"): plain fetch against {base}/v1/chat/completions with
// function calling. For models a gateway serves only through its OpenAI-style endpoint. No SDK.
// Base URL and key come from the server environment only (ARENA_[HOME_|AWAY_]GATEWAY_URL / _KEY); the key is sent
// as a bearer token and is never logged, stored or sent to the browser.
import { editLoop, systemPrompt, roundMessage, toolsFor, runTool, gatewayEnv, openrouterEnv } from './common.js';

class HttpError extends Error { constructor(status, text) { super(`HTTP ${status}${text ? ': ' + text.slice(0, 200) : ''}`); this.status = status; } }

const authHeaders = (key) => (key ? { authorization: `Bearer ${key}` } : {}); // a local gateway needs no key

/** GET {base}/v1/models -> list of model ids. */
export async function listModels({ url, key, problem, fetch: doFetch = fetch }) {
  if (problem) throw new Error(problem);
  const res = await doFetch(`${url}/v1/models`, { headers: authHeaders(key), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new HttpError(res.status, res.status === 401 || res.status === 403 ? 'the gateway rejected the key (or network sharing is off)' : '');
  const body = await res.json();
  const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  return list.map((m) => (typeof m === 'string' ? m : m?.id || m?.name)).filter((s) => typeof s === 'string');
}

export async function start(ctx) {
  const o = ctx.opts || {}, doFetch = o.fetch || fetch;
  const openrouter = o.provider === 'openrouter';
  const gw = openrouter ? openrouterEnv(ctx.team, o.env) : gatewayEnv(ctx.team, o.env);
  const where = openrouter ? 'OpenRouter' : 'gateway';
  if (gw.problem) throw new Error(gw.problem);
  if (gw.warning) ctx.log({ kind: 'info', text: gw.warning });
  const model = String(o.model || gw.model || '');
  if (!model) throw new Error('openai-compatible adapter needs a model name (run `node server/arena/main.js --list-models`)');
  const timeoutMs = Math.max(10, +o.timeoutSec || 240) * 1000;

  if (!o.skipPreflight) {
    try { await listModels({ url: gw.url, key: gw.key, fetch: doFetch }); }
    catch (e) {
      if (e instanceof HttpError && (e.status === 401 || e.status === 403)) throw new Error(`${where} rejected the credential (HTTP ${e.status})`);
      if (!(e instanceof HttpError)) throw new Error(`${where} is unreachable`);
      ctx.log({ kind: 'info', text: `model listing not available here (HTTP ${e.status}); continuing` });
    }
  }
  ctx.log({ kind: 'info', text: `${openrouter ? 'OpenRouter' : 'gateway (OpenAI format)'} agent ready · model ${model}` });

  const SYSTEM = systemPrompt(ctx);
  const tools = toolsFor(ctx).map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }));
  const memory = [];

  async function chat(messages) {
    const body = { model, messages, tools, tool_choice: 'auto' };
    if (o.maxTokens) body.max_tokens = +o.maxTokens;
    const res = await doFetch(`${gw.url}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...authHeaders(gw.key), ...(gw.headers || {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new HttpError(res.status, await res.text().catch(() => ''));
    return res.json();
  }

  async function round(n) {
    const messages = [{ role: 'system', content: SYSTEM }, { role: 'user', content: roundMessage(ctx, n, memory) }];
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (let turn = 0; turn < 16 && !ctx.isOver(); turn++) {
      const out = await chat(messages);
      const u = out?.usage || {};
      usage.input += u.prompt_tokens || 0; usage.output += u.completion_tokens || 0; usage.cacheRead += u.prompt_tokens_details?.cached_tokens || 0;
      const choice = out?.choices?.[0], msg = choice?.message;
      if (!msg) throw new Error('gateway reply has no choices[0].message');
      if (typeof msg.content === 'string' && msg.content.trim()) ctx.log({ kind: 'says', text: msg.content.trim().slice(0, 400) });
      if (choice.finish_reason === 'content_filter') { ctx.log({ kind: 'refusal', text: 'the model declined this round (content filter); keeping the current brain' }); break; }
      if (choice.finish_reason === 'length') { ctx.log({ kind: 'error', text: 'output hit the token limit; a truncated tool call is never executed' }); break; }
      const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls.filter((c) => c?.type === 'function' || c?.function) : [];
      if (!calls.length) break;
      messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: calls });
      let accepted = false;
      for (const c of calls) {
        let input = null, r;
        try { input = JSON.parse(c.function?.arguments || '{}'); } catch { /* reported below */ }
        if (input === null) r = { content: JSON.stringify({ INVALID_JSON: String(c.function?.arguments).slice(0, 500) }), isError: true };
        else r = await runTool(ctx, c.function?.name, input, memory);
        messages.push({ role: 'tool', tool_call_id: c.id, content: r.content });
        if (r.submitted?.ok) accepted = true;
      }
      if (accepted) break;
    }
    return { usage, model };
  }

  await editLoop(ctx, round, { fatal: (e) => e instanceof HttpError && (e.status === 401 || e.status === 403) });
}
