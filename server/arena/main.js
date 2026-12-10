#!/usr/bin/env node
// Standalone arena server:  node server/arena/main.js --home scripted --away claude --minutes 20
// See docs/ARENA.md. Serves the spectator page at http://localhost:8090/arena
import http from 'node:http';
import { createArena } from './server.js';
import { adapterName, ADAPTERS } from './agents/index.js';
import { gatewayEnv } from './agents/common.js';
import { listModels } from './agents/openai.js';

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) continue;
    const eq = k.indexOf('=');
    if (eq > 0) a[k.slice(2, eq)] = k.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) a[k.slice(2)] = argv[++i];
    else a[k.slice(2)] = true;
  }
  return a;
}
const args = parseArgs(process.argv.slice(2));
const env = process.env;

if (args.help) {
  console.log(`Usage: node server/arena/main.js [options]
  --home <adapter> --away <adapter>   ${Object.keys(ADAPTERS).join(' | ')}
                                      (giving both starts a match at once; otherwise use the start screen)
  --minutes <6..90>                   real minutes for the 90 match minutes (default 10)
  --seed <int>                        match seed
  --port <n>                          default 8090 (env ARENA_PORT)
  --home-model / --away-model <id>    model id (free-form; a gateway routes it)
  --home-effort / --away-effort       low | medium | high | xhigh | max (claude / gateway-anthropic)
  --home-interval / --away-interval   minimum seconds between edit rounds (default 30)
  --home-command / --away-command     shell command for the "command" adapter
  OpenRouter: --home openrouter --home-model moonshotai/kimi-k3.1-pro   (key: OPENROUTER_API_KEY)
  --home-url / --away-url             endpoint for the "http" adapter (bearer token: ARENA_HOME_HTTP_TOKEN / ARENA_AWAY_HTTP_TOKEN)
  --fallback builtin|shape            who plays a player without an order (default builtin = the built-in AI)
  --list-models                       print the model ids of the configured gateway and exit
  --exit-on-end                       exit when the match is over
  --verbose                           print agent logs
Gateway: ARENA_GATEWAY_URL (default: the server gateway; http://localhost:3425 for the local one), key from ARENA_GATEWAY_KEY or ~/.config/football-arena/gateway.key (per team: ARENA_HOME_GATEWAY_URL/_KEY, ARENA_AWAY_GATEWAY_URL/_KEY; model: ARENA_HOME_MODEL / ARENA_AWAY_MODEL)`);
  process.exit(0);
}

if (args['list-models']) {
  const seen = new Set();
  let failed = false;
  for (const team of [0, 1]) {
    const gw = gatewayEnv(team);
    if (seen.has(gw.url + '\n' + gw.key)) continue;
    seen.add(gw.url + '\n' + gw.key);
    if (gw.warning) console.error(`warning: ${gw.warning}`);
    try {
      const ids = await listModels(gw);
      console.log(`# ${gw.url} (${ids.length} models)`);
      for (const id of ids) console.log(id);
    } catch (e) { failed = true; console.error(`could not list models${gw.url ? ' at ' + gw.url : ''}: ${e.message}`); }
  }
  process.exit(failed ? 1 : 0);
}

const side = (name) => {
  const U = name.toUpperCase(), o = {};
  const put = (key, v) => { if (v != null && v !== true && v !== '') o[key] = v; };
  put('adapter', args[name] && args[name] !== true ? adapterName(String(args[name])) || String(args[name]) : null);
  put('model', args[`${name}-model`] || env[`ARENA_${U}_MODEL`]);
  put('effort', args[`${name}-effort`]);
  put('minIntervalSec', args[`${name}-interval`]);
  put('command', args[`${name}-command`] || env[`ARENA_${U}_COMMAND`]);
  put('url', args[`${name}-url`] || env[`ARENA_${U}_HTTP_URL`]);
  put('token', env[`ARENA_${U}_HTTP_TOKEN`]);
  return o;
};
const server = { home: side('home'), away: side('away') };
const arena = createArena({ server, verbose: !!args.verbose });
const port = +(args.port || env.ARENA_PORT || 8090);

const httpServer = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); res.end('ok'); return; }
  arena.handleRequest(req, res, { serveFiles: true });
});
httpServer.on('upgrade', (req, socket, head) => { if (!arena.handleUpgrade(req, socket, head)) socket.destroy(); });
httpServer.listen(port, async () => {
  console.log(`[arena] spectator page: http://localhost:${port}/arena`);
  if (server.home.adapter && server.away.adapter) {
    try {
      const st = await arena.startMatch({ home: {}, away: {}, minutes: args.minutes, seed: args.seed, fallback: args.fallback });
      st.arena.done.then((r) => { console.log(`[arena] result: ${r.score.join('-')} (${r.reason})`); if (args['exit-on-end']) arena.close().then(() => process.exit(0)); });
    } catch (e) { console.error(`[arena] could not start the match: ${e.message}`); process.exit(1); }
  } else console.log('[arena] no agents given on the command line: configure the match on the start screen');
});
