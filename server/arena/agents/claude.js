// `claude` adapter (also used as "Gateway (Anthropic format)"): the official @anthropic-ai/sdk in a manual,
// streaming tool loop. Written from the Anthropic skill docs (typescript/claude-api/README.md, tool-use.md,
// shared/tool-use-concepts.md, shared/prompt-caching.md):
//  - adaptive thinking + explicit output_config.effort; tool_choice auto (forced tool choice is a 400 on current models);
//  - client tools with strict: true and eager_input_streaming: true, every parsed input validated before use;
//  - client.beta.messages.stream(...).finalMessage(); stop_reason checked (refusal / max_tokens / pause_turn) before content is used;
//  - prompt caching: the long stable system prompt (rules + API docs + baseline) carries the explicit breakpoint,
//    the volatile digest and code come after it; automatic caching covers the growing tail inside a round;
//  - refusal fallbacks: betas ["server-side-fallback-2026-07-01"] + fallbacks "default";
//  - typed error handling; credentials resolved by the SDK's default constructor (nothing hardcoded, nothing asked for).
// Gateway mode (opts.gateway): baseURL and key come from the environment (ARENA_[HOME_|AWAY_]GATEWAY_URL / _KEY) and are
// passed to the client constructor only. Optional request features a gateway may not support are dropped one at a
// time when a request is rejected with HTTP 400/422, and stay dropped for the rest of the match.
import { editLoop, systemPrompt, roundMessage, toolsFor, runTool, gatewayEnv, EFFORTS } from './common.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';
const FEATURES = [ // drop order when a request is rejected; `hint` only moves a feature to the front of that order
  { key: 'fallbacks', label: 'the server-side refusal fallback beta', hint: ['fallback', 'beta'] },
  { key: 'eager', label: 'eager_input_streaming on tools', hint: ['eager_input_streaming'] },
  { key: 'autocache', label: 'top-level automatic prompt caching', hint: ['cache_control'] },
  { key: 'strict', label: 'strict tool schemas', hint: ['strict'] },
  { key: 'effort', label: 'output_config.effort', hint: ['output_config', 'effort'] },
  { key: 'thinking', label: 'adaptive thinking', hint: ['thinking'] },
];

export async function start(ctx) {
  const o = ctx.opts || {};
  const Anthropic = o.sdk || (await import('@anthropic-ai/sdk')).default; // lazy: the arena runs without the SDK for other adapters
  let client = o.client, gw = null;
  if (!client) {
    if (o.gateway) {
      gw = gatewayEnv(ctx.team, o.env);
      if (gw.problem) throw new Error(gw.problem);
      if (gw.warning) ctx.log({ kind: 'info', text: gw.warning });
      client = new Anthropic({ baseURL: gw.url, apiKey: gw.key || 'no-key-configured' }); // a local gateway needs no key; the SDK insists on some value
    } else client = new Anthropic(); // ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN / `ant auth login` profile
  }
  const model = String(o.model || gw?.model || (o.gateway ? '' : DEFAULT_MODEL));
  if (!model) throw new Error('the gateway adapter needs a model name exactly as the gateway lists it (run `node server/arena/main.js --list-models`)');
  const effort = EFFORTS.includes(o.effort) ? o.effort : 'medium';
  const maxTokens = Math.min(64000, Math.max(2000, +o.maxTokens || 32000));

  if (!o.client && !o.skipPreflight) { // fail clearly at start, before the match depends on this agent (free call)
    try { await client.models.list({ limit: 1 }); }
    catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new Error(`${o.gateway ? 'gateway' : 'Anthropic API'} rejected the credential (HTTP ${e.status})`);
      if (e instanceof Anthropic.APIConnectionError) throw new Error(`${o.gateway ? 'gateway' : 'Anthropic API'} is unreachable`);
      if (!(e instanceof Anthropic.APIError)) throw new Error(o.gateway ? 'gateway client could not be set up' : 'no Anthropic credential found (set ANTHROPIC_API_KEY, or run `ant auth login`)');
      ctx.log({ kind: 'info', text: `model listing not available here (HTTP ${e.status}); continuing` });
    }
  }
  ctx.log({ kind: 'info', text: `${o.gateway ? 'gateway (Anthropic format)' : 'claude'} agent ready · model ${model} · effort ${effort}` });

  const SYSTEM = systemPrompt(ctx); // frozen for the whole match
  const on = Object.fromEntries(FEATURES.map((f) => [f.key, true]));
  const memory = [];

  const build = (messages) => {
    const p = {
      model, max_tokens: maxTokens,
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }], // tools + system cached together
      tools: toolsFor(ctx).map((t) => ({ name: t.name, description: t.description, input_schema: t.schema, ...(on.strict ? { strict: true } : {}), ...(on.eager ? { eager_input_streaming: true } : {}) })),
      tool_choice: { type: 'auto' },
      messages,
    };
    if (on.autocache) p.cache_control = { type: 'ephemeral' };
    if (on.thinking) p.thinking = { type: 'adaptive' };
    if (on.effort) p.output_config = { effort };
    if (on.fallbacks) { p.betas = ['server-side-fallback-2026-07-01']; p.fallbacks = 'default'; }
    return p;
  };

  async function call(messages) {
    for (;;) {
      try { return await client.beta.messages.stream(build(messages)).finalMessage(); }
      catch (err) {
        if (!(err instanceof Anthropic.BadRequestError || err instanceof Anthropic.UnprocessableEntityError)) throw err;
        const live = FEATURES.filter((f) => on[f.key]);
        if (!live.length) throw err;
        const text = String(err.message || '').toLowerCase();
        const pick = live.find((f) => f.hint.some((h) => text.includes(h))) || live[0];
        on[pick.key] = false;
        ctx.log({ kind: 'degraded', text: `request rejected (HTTP ${err.status}); retrying without ${pick.label} for the rest of the match` });
      }
    }
  }

  async function round(n) {
    const messages = [{ role: 'user', content: roundMessage(ctx, n, memory) }];
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let jsonRetries = 0, servedBy = model;
    for (let turn = 0; turn < 16 && !ctx.isOver(); turn++) {
      let message;
      try { message = await call(messages); jsonRetries = 0; }
      catch (err) { // unparseable eager tool input or a dropped stream: re-issue the turn; API errors go to the caller
        if (err instanceof Anthropic.APIError || jsonRetries++ >= 2) throw err;
        turn--; continue;
      }
      const u = message.usage || {};
      usage.input += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      usage.output += u.output_tokens || 0; usage.cacheRead += u.cache_read_input_tokens || 0; usage.cacheWrite += u.cache_creation_input_tokens || 0;
      servedBy = message.model || servedBy;
      if (message.stop_reason === 'refusal') { ctx.log({ kind: 'refusal', text: `the model declined this round${message.stop_details?.category ? ` (${message.stop_details.category})` : ''}; keeping the current brain` }); break; }
      if (message.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: message.content }); continue; }
      const content = Array.isArray(message.content) ? message.content : [];
      const said = content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
      if (said) ctx.log({ kind: 'says', text: said.slice(0, 400) });
      const calls = content.filter((b) => b.type === 'tool_use');
      if (message.stop_reason === 'max_tokens') { ctx.log({ kind: 'error', text: 'output hit max_tokens; a truncated tool call is never executed' }); break; }
      if (!calls.length) break; // end_turn without a submission: the current brain stays
      messages.push({ role: 'assistant', content });
      const results = [];
      let accepted = false;
      for (const c of calls) {
        const r = await runTool(ctx, c.name, c.input, memory); // validates the parsed input first
        const resultContent = r.images?.length // figures from run_python come back as image blocks the model can look at
          ? [{ type: 'text', text: r.content }, ...r.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } }))]
          : r.content;
        results.push({ type: 'tool_result', tool_use_id: c.id, content: resultContent, ...(r.isError ? { is_error: true } : {}) });
        if (r.submitted?.ok) accepted = true;
      }
      if (accepted) break; // live: this round is done, the next one starts from a fresh digest
      messages.push({ role: 'user', content: results });
    }
    return { usage, model: servedBy };
  }

  await editLoop(ctx, round, { fatal: (e) => e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError });
}
