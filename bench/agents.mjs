// Agent specs for Soccer Arena runners. One string picks the adapter and its model / command / URL:
//   baseline                         the static 173-line baseline brain, no model (rating anchor: 0)
//   openrouter:<model id>            any OpenRouter model with tool calling   (needs OPENROUTER_API_KEY)
//   claude:<model id>                Anthropic API directly                  (needs ANTHROPIC_API_KEY)
//   cmd:<shell command>              YOUR OWN agent: a program that reads one JSON request on stdin and prints
//                                    {"code": "...", "notes": "..."} or {"skip": true}  (see examples/)
//   http:<url>                       YOUR OWN agent behind an HTTP endpoint (same JSON, POSTed; bearer token: SOCCERARENA_HTTP_TOKEN)
//   gateway:<model id>               an Anthropic-format gateway (ARENA_GATEWAY_URL / _KEY), as used for the paper runs
//   <provider>/<model>               (no prefix) same as gateway:, kept so the paper's schedule runs unchanged
export function side(spec) {
  if (!spec || spec === 'baseline') return { adapter: 'scripted', script: [] };
  if (/^https?:\/\//.test(spec)) return { adapter: 'http', url: spec, token: (process.env.SOCCERARENA_HTTP_TOKEN || process.env.FIFABENCH_HTTP_TOKEN) }; // a bare URL
  const m = /^(openrouter|claude|cmd|http|gateway):(.*)$/s.exec(spec), kind = m ? m[1] : /^[a-z]+:/.test(spec) ? spec.split(':')[0] : '', rest = m ? m[2] : spec;
  switch (kind) {
    case 'openrouter': return { adapter: 'openrouter', model: rest };
    case 'claude': return { adapter: 'claude', model: rest };
    case 'cmd': return { adapter: 'command', command: rest };
    case 'http': return { adapter: 'http', url: rest, token: (process.env.SOCCERARENA_HTTP_TOKEN || process.env.FIFABENCH_HTTP_TOKEN) };
    case 'gateway': case '': return { adapter: 'gateway-anthropic', model: rest };
    default: throw new Error(`unknown agent spec "${spec}" (use baseline | openrouter:<id> | claude:<id> | cmd:<command> | http:<url> | gateway:<id>)`);
  }
}
export const isBaseline = (spec) => !spec || spec === 'baseline';
