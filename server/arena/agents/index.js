// Adapter registry. Adapters are loaded lazily so a missing optional dependency only affects the agent that needs it.
export const ADAPTERS = {
  scripted: { label: 'Scripted demo agent (no model)', load: () => import('./scripted.js'), browserOpts: [] },
  claude: { label: 'Claude (Anthropic API)', load: () => import('./claude.js'), browserOpts: ['model', 'effort', 'minIntervalSec'], defaults: { model: 'claude-opus-5-5', effort: 'medium' } },
  'gateway-anthropic': { label: 'Gateway (Anthropic format)', load: () => import('./claude.js'), browserOpts: ['model', 'effort', 'minIntervalSec'], force: { gateway: true }, needsModel: true },
  'openai-compatible': { label: 'Gateway (OpenAI format)', load: () => import('./openai.js'), browserOpts: ['model', 'minIntervalSec'], needsModel: true },
  openrouter: { label: 'OpenRouter (your API key, any model)', load: () => import('./openai.js'), browserOpts: ['model', 'minIntervalSec'], force: { provider: 'openrouter' }, needsModel: true },
  command: { label: 'External command (server-configured)', load: () => import('./command.js'), browserOpts: ['minIntervalSec'], serverOnly: ['command'] },
  http: { label: 'HTTP endpoint (server-configured)', load: () => import('./http.js'), browserOpts: ['minIntervalSec'], serverOnly: ['url'] },
};
export const ADAPTER_ALIASES = { gateway: 'gateway-anthropic', 'gateway-openai': 'openai-compatible', openai: 'openai-compatible' };
export const adapterName = (n) => (ADAPTERS[n] ? n : ADAPTER_ALIASES[n] || null);
