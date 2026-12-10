// Arena host: owns the current ArenaMatch and its two agents, serves the arena HTTP API and streams
// snapshots + arena events to any number of spectators over the /arena-ws WebSocket path.
// Used by the standalone entry (main.js) and mountable into server/index.js (ARENA HOOK).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { ArenaMatch, loadBaseline } from './match.js';
import { ADAPTERS, adapterName } from './agents/index.js';
import { EFFORTS, gatewayEnv, openrouterEnv } from './agents/common.js';
import { listModels } from './agents/openai.js';
import { clockOf } from './stats.js';
import { createRecorder, recordingName, readHeader } from './recorder.js';
import { Workspace, pythonInfo } from './workspace.js';

const MODEL_ADAPTERS = new Set(['claude', 'gateway-anthropic', 'openai-compatible']); // these get a private analysis workspace

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');
const DOCS_PATH = path.join(ROOT, 'docs/ARENA_BRAIN_API.md');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ktx2': 'image/ktx2', '.bin': 'application/octet-stream' };
const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
const SIDES = ['home', 'away'];

function readRoster() {
  for (const f of ['client/public/roster.json', 'client/dist/roster.json']) { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch { /* next */ } }
  return null;
}

/**
 * opts.server: { home: {command, url, token, model, effort, minIntervalSec, script...}, away: {...} } — operator-side
 *   adapter options (CLI / env). The browser can only pick an adapter and the whitelisted fields in ADAPTERS[x].browserOpts.
 * opts.staticRoots: directories searched in order for the spectator page and game assets.
 */
export function createArena(opts = {}) {
  const serverOpts = [opts.server?.home || {}, opts.server?.away || {}];
  const staticRoots = (opts.staticRoots || [path.join(ROOT, 'client/dist-arena'), path.join(ROOT, 'client/dist'), path.join(ROOT, 'client/public')]).filter((d) => fs.existsSync(d));
  const allowRemote = opts.allowRemote ?? process.env.ARENA_ALLOW_REMOTE === '1';
  const wss = new WebSocketServer({ noServer: true });
  const log = opts.log || ((...a) => console.log('[arena]', ...a));
  const recDir = opts.recordingsDir || path.join(ROOT, 'recordings');
  let cur = null; // { arena, config, agents: [{adapter, label, model, status, error, log: [], rounds, tokens}], roster }

  const broadcast = (obj) => { const msg = JSON.stringify(obj); for (const ws of wss.clients) if (ws.readyState === 1 && ws.bufferedAmount < 2e6) ws.send(msg); };

  function available(name, team) {
    const a = ADAPTERS[name], so = serverOpts[team], gw = gatewayEnv(team);
    if (name === 'command') return so.command ? null : `no command configured (start the server with --${SIDES[team]}-command)`;
    if (name === 'http') return so.url ? null : `no URL configured (start the server with --${SIDES[team]}-url)`;
    if (a.force?.provider === 'openrouter') return openrouterEnv(team).problem;
    if (a.force?.gateway || name === 'openai-compatible') return gw.problem || (gwModels[team].error ? `gateway at ${gw.url} is not answering (${gwModels[team].error})` : null);
    return null;
  }

  // Model ids offered by the gateway, fetched server-side (the browser never talks to the gateway or sees a key).
  const gwModels = [{ ids: [], error: 'not checked yet', at: 0 }, { ids: [], error: 'not checked yet', at: 0 }];
  async function refreshModels(force = false) {
    await Promise.all([0, 1].map(async (t) => {
      if (!force && Date.now() - gwModels[t].at < 30000) return;
      const gw = gatewayEnv(t);
      try { gwModels[t] = { ids: await listModels({ ...gw, fetch: opts.fetch }), error: null, at: Date.now() }; }
      catch (e) { gwModels[t] = { ids: [], error: String(e?.message || e).slice(0, 120), at: Date.now() }; }
    }));
  }

  // A configured model id that the gateway does not list may still be routed: try it once with a tiny request.
  // If the gateway refuses it, say so (with the closest listed id) instead of silently substituting another model.
  const probed = new Map();
  const closest = (model, ids) => {
    const tail = (s) => s.split('/').pop();
    let best = null, bs = -1;
    for (const id of ids) { const a = tail(model), b = tail(id); let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; const sc = n + (id.split('/')[0] === model.split('/')[0] ? 0.5 : 0); if (sc > bs) { bs = sc; best = id; } }
    return best;
  };
  async function checkGatewayModel(team, adapter, model) {
    if (opts.skipModelCheck || gwModels[team].error || gwModels[team].ids.includes(model)) return;
    const gw = gatewayEnv(team), k = `${gw.url}|${adapter}|${model}`;
    if (!probed.has(k)) {
      let ok = false, why = '';
      try {
        if (adapter === 'openai-compatible') {
          const res = await (opts.fetch || fetch)(`${gw.url}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...(gw.key ? { authorization: `Bearer ${gw.key}` } : {}) }, body: JSON.stringify({ model, max_tokens: 2000, messages: [{ role: 'user', content: 'Reply with OK.' }] }), signal: AbortSignal.timeout(60000) });
          ok = res.ok; why = `HTTP ${res.status}`;
        } else {
          const Anthropic = (await import('@anthropic-ai/sdk')).default;
          await new Anthropic({ baseURL: gw.url, apiKey: gw.key || 'no-key-configured', maxRetries: 0 }).messages.create({ model, max_tokens: 2000, messages: [{ role: 'user', content: 'Reply with OK.' }] });
          ok = true;
        }
      } catch (e) { why = e?.status ? `HTTP ${e.status}` : 'no answer'; }
      probed.set(k, { ok, why });
    }
    const r = probed.get(k);
    if (!r.ok) { const c = closest(model, gwModels[team].ids); throw new Error(`${model} is not served by the gateway (${r.why})${c ? `; closest available: ${c}` : ''}`); }
    log(`${SIDES[team]}: ${model} is not in the gateway's model list but the gateway accepted it`);
  }

  function publicConfig() {
    const roster = readRoster();
    return {
      adapters: Object.entries(ADAPTERS).map(([name, a]) => ({ name, label: a.label, fields: a.browserOpts, needsModel: !!a.needsModel, defaults: a.defaults || {}, unavailable: [available(name, 0), available(name, 1)] })),
      efforts: EFFORTS, minutes: { min: 6, max: 90, default: 10 },
      gateway: [0, 1].map((t) => ({ url: gatewayEnv(t).url, models: gwModels[t].ids.filter((id) => !/:batch$/.test(id)), error: gwModels[t].error })),
      teams: [0, 1].map((t) => ({ name: roster?.teams?.[t]?.name || (t ? 'Away' : 'Home'), short: roster?.teams?.[t]?.short || (t ? 'AWY' : 'HOM'), colors: roster?.teams?.[t]?.colors || null })),
      uiDefaults: { home: { adapter: 'gateway-anthropic', model: 'claude/claude-opus-5-5', effort: 'medium' }, away: { adapter: 'gateway-anthropic', model: 'claude/claude-sonnet-5-5', effort: 'medium' } },
      serverDefaults: serverOpts.map((s, t) => ({ adapter: s.adapter || null, model: s.model || gatewayEnv(t).model || null })),
      running: !!cur && !cur.arena.over,
    };
  }

  function cleanAgentConfig(raw, team) {
    const so = serverOpts[team];
    const name = adapterName(String(raw?.adapter || so.adapter || 'scripted'));
    if (!name) throw new Error(`unknown adapter "${String(raw?.adapter).slice(0, 40)}"`);
    const a = ADAPTERS[name], o = { ...(a.defaults || {}), ...so, ...(a.force || {}) };
    delete o.adapter;
    if (a.browserOpts.includes('model') && typeof raw?.model === 'string' && raw.model.trim()) o.model = raw.model.trim().slice(0, 120);
    if (a.browserOpts.includes('effort') && EFFORTS.includes(raw?.effort)) o.effort = raw.effort;
    if (a.browserOpts.includes('minIntervalSec') && Number.isFinite(+raw?.minIntervalSec) && +raw.minIntervalSec > 0) o.minIntervalSec = Math.min(900, Math.max(5, +raw.minIntervalSec));
    return { adapter: name, opts: o };
  }

  const agentPublic = (ag) => ({ adapter: ag.adapter, label: ag.label, model: ag.model, status: ag.status, error: ag.error, rounds: ag.rounds, tokens: ag.tokens, log: ag.log.slice(-40) });
  const fullState = () => (cur ? { ...cur.arena.publicState(), recording: cur.recording, config: cur.config, agents: cur.agents.map(agentPublic), teamsInfo: publicConfig().teams, startedAtMs: cur.arena.startedAtMs } : null);

  async function startMatch(config = {}) {
    const minutes = Math.min(90, Math.max(config.fast ? 0.2 : config.allowShort ? 3 : 6, +config.minutes || 10)); // allowShort: Soccer Arena prep scrimmages (3 min)
    if (!opts.skipModelCheck) await refreshModels();
    const cfg = [cleanAgentConfig(config.home, 0), cleanAgentConfig(config.away, 1)];
    for (let t = 0; t < 2; t++) { const why = available(cfg[t].adapter, t); if (why) throw new Error(`${SIDES[t]}: ${why}`); }
    for (let t = 0; t < 2; t++) if (ADAPTERS[cfg[t].adapter].needsModel) {
      if (ADAPTERS[cfg[t].adapter].force?.provider === 'openrouter') { if (!cfg[t].opts.model && !openrouterEnv(t).model) throw new Error(`${SIDES[t]}: choose an OpenRouter model id (e.g. moonshotai/kimi-k3.1-pro)`); continue; }
      if (!cfg[t].opts.model && !gatewayEnv(t).model) throw new Error(`${SIDES[t]}: choose a model for the gateway`);
      await checkGatewayModel(t, cfg[t].adapter, cfg[t].opts.model || gatewayEnv(t).model);
    }
    if (cur) await stopMatch();
    if (cur?.workspaces) for (const w of cur.workspaces) w?.remove(); // the previous match's analysis workspaces
    const roster = readRoster();
    const seed = Number.isFinite(+config.seed) && config.seed !== '' && config.seed != null ? +config.seed | 0 : (Math.random() * 2 ** 31) | 0;
    const arena = await new ArenaMatch({ minutes, seed, roster, fast: !!config.fast, emitSnaps: !!config.fast && opts.record !== false, halfLengthSec: config.fast ? config.halfLengthSec : undefined, fallback: config.fallback, limits: opts.limits, startCode: config.startCode }).init();
    const apiDocs = fs.existsSync(DOCS_PATH) ? fs.readFileSync(DOCS_PATH, 'utf8') : '';
    const baselineCode = loadBaseline();
    const state = {
      arena, roster, config: { minutes, seed, home: { adapter: cfg[0].adapter }, away: { adapter: cfg[1].adapter } },
      agents: cfg.map((c) => ({ adapter: c.adapter, label: ADAPTERS[c.adapter].label, model: c.adapter === 'scripted' || c.adapter === 'command' || c.adapter === 'http' ? null : c.opts.model || null, status: 'starting', error: null, log: [], rounds: 0, tokens: { input: 0, output: 0, cacheRead: 0 } })),
    };
    cur = state;
    // One private analysis workspace per model-driven agent (see workspace.js): its own data only, sandboxed Python.
    const py = pythonInfo();
    state.workspaces = cfg.map((c, t) => {
      if (!(MODEL_ADAPTERS.has(c.adapter) || opts.workspaceForAll) || config.analysis === false) return null;
      if (py.problem) { log(`${SIDES[t]}: no analysis workspace (${py.problem})`); return null; }
      return new Workspace({ team: t, root: opts.workspaceRoot });
    });
    // Every match is recorded (compact replay file; see shared/recording.js and docs/ARENA.md).
    const teamNames0 = publicConfig().teams;
    const rec = opts.record === false ? null : createRecorder({ dir: recDir, name: recordingName(teamNames0[0].short, teamNames0[1].short), header: {
      kind: 'arena', createdAt: new Date().toISOString(), seed, minutes, halfLengthSec: arena.m.halfLen, snapshotHz: 30, teams: teamNames0,
      agents: state.agents.map((a) => ({ adapter: a.adapter, label: a.label, model: a.model })), limits: arena.limits, roster,
      versions: arena.T.map((T) => T.versions.map((v) => arena.publicVersion(T, v))) } });
    state.recording = rec ? rec.name : null; state.rec = rec;
    let healthN = 0;
    arena.on('snap', (s) => { if (rec) rec.frame(s); if (cur === state) broadcast({ type: 'snap', s }); });
    if (rec) {
      arena.on('arena', (e) => { if (e.type !== 'health' || healthN++ % 5 === 0) rec.write({ k: 'a', e }); });
      arena.done.then(() => { rec.write({ k: 'end', result: arena.result, agents: state.agents.map(agentPublic) }); return rec.close(); }).then((r) => { state.recorded = r; log(`recording saved: ${r.file} (${(r.bytes / 1024).toFixed(0)} KB, ${r.frames} frames)`); if (cur === state) broadcast({ type: 'recorded', name: rec.name, bytes: r.bytes }); });
    }
    arena.on('arena', (e) => { if (cur === state) broadcast({ type: 'arena', e }); if (e.type === 'swap' && e.version.n > 1) log(`${SIDES[e.team]} v${e.version.n} live at ${e.version.liveAt.clock}' (${e.version.source})`); if (e.type === 'reject') log(`${SIDES[e.team]} submission rejected: ${e.error.slice(0, 140)}`); if (e.type === 'end') log(`full time ${e.result.score.join('-')}`); });
    const teamNames = publicConfig().teams;
    cfg.forEach((c, team) => {
      const ag = state.agents[team];
      const agentLog = (entry) => {
        const e = { t: Date.now(), clock: +clockOf(arena.m).toFixed(1), kind: String(entry.kind || 'info'), text: String(entry.text || '').slice(0, 600), round: entry.round ?? null, ms: entry.ms ?? null, usage: entry.usage ?? null };
        if (entry.kind === 'round') { ag.rounds++; if (entry.usage) { ag.tokens.input += entry.usage.input || 0; ag.tokens.output += entry.usage.output || 0; ag.tokens.cacheRead += entry.usage.cacheRead || 0; } if (entry.model) ag.model = entry.model; }
        ag.log.push(e); if (ag.log.length > 200) ag.log.shift();
        if (rec) rec.write({ k: 'l', team, entry: e, agent: { status: ag.status, model: ag.model, rounds: ag.rounds, tokens: ag.tokens } });
        if (cur === state) broadcast({ type: 'agent', team, entry: e, agent: { status: ag.status, error: ag.error, rounds: ag.rounds, tokens: ag.tokens, model: ag.model } });
        if (opts.verbose) log(`${SIDES[team]} agent [${e.kind}] ${e.text.slice(0, 160)}`);
      };
      const ctx = {
        team, teamName: teamNames[team].name, opts: c.opts, apiDocs, baselineCode, matchMinutes: minutes, realSecondsLeft: () => arena.realSecondsLeft(),
        getDigest: () => { const d = arena.getDigest(team); if (rec) rec.write({ k: 'd', team, digest: d }); return d; }, getCurrentCode: () => arena.getCode(team),
        submitCode: (code, notes) => arena.submitCode(team, code, notes),
        runPython: state.workspaces[team] ? (code) => { const ws = state.workspaces[team]; ws.sync(arena); return ws.runPython(code); } : null,
        log: agentLog, sleep: (s) => arena.sleep(s), isOver: () => arena.over,
      };
      ag.status = 'running';
      ADAPTERS[c.adapter].load().then((mod) => mod.start(ctx)).then(
        () => { ag.status = 'finished'; agentLog({ kind: 'info', text: 'agent loop ended' }); },
        (err) => { ag.status = 'failed'; ag.error = String(err?.message || err).slice(0, 300); agentLog({ kind: 'failed', text: `agent could not run: ${ag.error}. The baseline brain keeps playing for this team.` }); log(`${SIDES[team]} agent (${c.adapter}) FAILED: ${ag.error}`); },
      );
    });
    broadcast({ type: 'hello', state: fullState(), roster });
    arena.start();
    log(`match started: ${teamNames[0].name} (${cfg[0].adapter}) v ${teamNames[1].name} (${cfg[1].adapter}), ${minutes} real minutes, seed ${seed}`);
    return state;
  }

  async function stopMatch() { const s = cur; if (!s) return; await s.arena.stop('stopped'); }

  // ------------------------------------------------------------------ HTTP
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  function readBody(req) {
    return new Promise((resolve, reject) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 1e5) { reject(new Error('body too large')); req.destroy(); } }); req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { reject(new Error('bad JSON')); } }); req.on('error', reject); });
  }
  function mayControl(req) { // starting a match spends the operator's model credits: local only unless explicitly opened
    if (!allowRemote && !isLoopback(req.socket.remoteAddress)) return 'starting matches is limited to this machine (set ARENA_ALLOW_REMOTE=1 to open it)';
    const origin = req.headers.origin;
    if (origin) { try { if (new URL(origin).host !== req.headers.host) return 'cross-origin request refused'; } catch { return 'bad origin'; } }
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return 'content-type must be application/json';
    return null;
  }

  function serveStatic(urlPath, res) {
    let rel = urlPath === '/arena' || urlPath === '/arena/' ? '/arena.html' : urlPath;
    try { rel = decodeURIComponent(rel); } catch { res.writeHead(400); res.end('bad request'); return; }
    for (const root of staticRoots) {
      const file = path.join(root, rel);
      if (!file.startsWith(root + path.sep)) continue;
      let st; try { st = fs.statSync(file); } catch { continue; }
      if (!st.isFile()) continue;
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' });
      fs.createReadStream(file).pipe(res);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end(rel === '/arena.html' ? 'arena page not built: run `node server/arena/build_ui.js` (or `npm run build`)' : 'not found');
  }

  function listRecordings() {
    let names = []; try { names = fs.readdirSync(recDir).filter((n) => n.endsWith('.arena.gz')); } catch { /* none yet */ }
    return names.map((name) => {
      const st = fs.statSync(path.join(recDir, name)), h = readHeader(path.join(recDir, name)) || {};
      return { name, bytes: st.size, modified: st.mtimeMs, createdAt: h.createdAt || null, minutes: h.minutes ?? null, teams: (h.teams || []).map((t) => t.name), agents: (h.agents || []).map((a) => a.model || a.adapter), live: !!cur && cur.recording === name && !cur.arena.over };
    }).sort((a, b) => b.modified - a.modified).slice(0, 200);
  }

  /** Returns true when the request was handled (so it can be chained in front of another handler). */
  function handleRequest(req, res, { serveFiles = false } = {}) {
    let p; try { p = new URL(req.url, 'http://x').pathname; } catch { return false; }
    if (p.startsWith('/arena/api/')) {
      const route = p.slice('/arena/api/'.length);
      if (req.method === 'GET' && route === 'config') refreshModels().then(() => json(res, 200, publicConfig()));
      else if (req.method === 'GET' && route === 'state') json(res, 200, { state: fullState() });
      else if (req.method === 'GET' && route === 'recordings') json(res, 200, { recordings: listRecordings() });
      else if (req.method === 'POST' && (route === 'start' || route === 'stop')) {
        const no = mayControl(req);
        if (no) { json(res, 403, { ok: false, error: no }); return true; }
        readBody(req).then((body) => (route === 'start' ? startMatch(body) : stopMatch())).then(() => json(res, 200, { ok: true }), (e) => json(res, 400, { ok: false, error: String(e?.message || e).slice(0, 300) }));
      } else json(res, 404, { ok: false, error: 'unknown arena route' });
      return true;
    }
    if (p.startsWith('/arena/recordings/')) { // the raw .arena.gz (the page inflates it itself)
      const name = path.basename(decodeURIComponent(p.slice('/arena/recordings/'.length))), file = path.join(recDir, name);
      if (!/\.arena\.gz$/.test(name) || !fs.existsSync(file)) { res.writeHead(404); res.end('no such recording'); return true; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': fs.statSync(file).size });
      fs.createReadStream(file).pipe(res); return true;
    }
    if (p === '/arena' || p === '/arena/' || p === '/arena.html') { serveStatic(p, res); return true; }
    if (serveFiles) { serveStatic(p === '/' ? '/arena.html' : p, res); return true; }
    return false;
  }

  /** Returns true when the upgrade was for /arena-ws. */
  function handleUpgrade(req, socket, head) {
    let p; try { p = new URL(req.url, 'http://x').pathname; } catch { return false; }
    if (p !== '/arena-ws') return false;
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => {});
      ws.send(JSON.stringify({ type: 'hello', state: fullState(), roster: cur?.roster || readRoster(), config: publicConfig() }));
    });
    return true;
  }

  return { handleRequest, handleUpgrade, refreshModels, startMatch, stopMatch, publicConfig, get current() { return cur; }, wss, close: async () => { await stopMatch(); for (const c of wss.clients) c.terminate(); wss.close(); } };
}
