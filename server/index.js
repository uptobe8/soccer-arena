// Authoritative football server: rooms over WebSocket (/ws) + static client in production.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { teamRestartSnapshot } from '../shared/setpieces.js';
import { exhibitionRoster } from '../shared/exhibition.js';
import { startingTactics } from '../shared/team.js';
import { createMatch, stepMatch, getSnapshot, manageTeam } from '../shared/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(__dirname, '../client/dist');
const DIST_ARENA = path.resolve(__dirname, '../client/dist-arena');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json', '.wasm': 'application/wasm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8', '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json',
};
const TICK = 1 / 60;

function serveStatic(req, res) {
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end('bad request'); }
  let file = path.join(DIST, urlPath);
  if (!file.startsWith(DIST)) { res.writeHead(403); return res.end('forbidden'); }
  const send = (f) => {
    const ext = path.extname(f).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' });
    fs.createReadStream(f).pipe(res);
  };
  fs.stat(file, (err, st) => {
    if (!err && st.isDirectory()) file = path.join(file, 'index.html');
    fs.stat(file, (e2, s2) => {
      if (!e2 && s2.isFile()) return send(file);
      // The arena page (client/dist-arena, built by server/arena/build_ui.js) references hashed /assets/* bundles
      // that are not in client/dist when the two builds were made separately: serve them from there.
      if (urlPath.startsWith('/assets/')) {
        const alt = path.join(DIST_ARENA, urlPath);
        if (alt.startsWith(DIST_ARENA + path.sep) && fs.existsSync(alt) && fs.statSync(alt).isFile()) return send(alt);
      }
      const idx = path.join(DIST, 'index.html');
      if (path.extname(urlPath) === '' && fs.existsSync(idx)) return send(idx);
      res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found');
    });
  });
}

export function startServer(port = process.env.PORT || 8080) {
  const rooms = new Map();
  let arena = null; if (process.env.ARENA !== '0') import('./arena/server.js').then((m) => { arena = m.createArena(); }).catch(() => {}); // ARENA HOOK: mounts /arena, /arena/api/* and /arena-ws (idle until someone opens the page and presses Kick off; ARENA=0 disables); see docs/ARENA.md
  const server = http.createServer((req, res) => {
    if (req.url === '/health') { res.writeHead(200); return res.end('ok'); }
    if (arena && arena.handleRequest(req, res)) return; // ARENA HOOK
    if (process.env.NODE_ENV === 'production') return serveStatic(req, res);
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('football server (use vite dev client)');
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (arena && arena.handleUpgrade(req, socket, head)) return; // ARENA HOOK
    if (p !== '/ws') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  const send = (ws, obj) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); };
  const genCode = () => {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    for (;;) {
      let c = ''; for (let i = 0; i < 4; i++) c += A[(Math.random() * A.length) | 0];
      if (!rooms.has(c)) return c;
    }
  };
  const freshLatch = () => ({ moveX: 0, moveZ: 0, sprint: false, skill: false, seq: 0, pass: 0, through: 0, lob: 0, shoot: 0, tackle: false, slide: false, switchPlayer: false, callShort: false, finesse: false, driven: false, chipMod: false, jockey: false, shield: false, teamPress: false, rushKeeper: false });

  function stopLoop(room) { if (room.timer) { clearTimeout(room.timer); room.timer = null; } }

  function startMatch(room) {
    stopLoop(room);
    let roster;
    const file = process.env.NODE_ENV === 'production' ? path.join(DIST, 'roster.json') : path.resolve(__dirname, '../client/public/roster.json');
    try { roster = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* use built-in squad profiles */ }
    if (room.exhibition && roster) roster = exhibitionRoster(roster, (Math.random() * 0x100000000) >>> 0);
    room.match = createMatch({ humanTeams: [0, 1], roster, tactics: room.tactics });
    room.latch = [freshLatch(), freshLatch()];
    room.rematch = [false, false];
    room.acc = 0; room.last = performance.now(); room.tick = 0;
    for (const [t, c] of room.clients.entries()) send(c, { type: 'start', squad: room.match.teams[t].squad, roster });
    const loop = () => {
      const now = performance.now();
      room.acc += Math.min(0.25, (now - room.last) / 1000); room.last = now;
      let steps = 0;
      while (room.acc >= TICK && steps < 8) {
        const inputs = {};
        for (let t = 0; t < 2; t++) {
          const l = room.latch[t];
          inputs[t] = { ...l };
          // consume edge-triggered presses
          l.pass = l.through = l.lob = l.shoot = 0; l.tackle = l.slide = l.switchPlayer = l.callShort = l.skill = false;
          delete l.skillX; delete l.skillZ;
        }
        stepMatch(room.match, inputs, TICK);
        room.acc -= TICK; steps++; room.tick++;
        if (room.tick % 2 === 0) {
          const s = getSnapshot(room.match);
          if (s.setPiece?.aim) {
            for (const c of room.clients) if (c) send(c, { type: 'snap', s: teamRestartSnapshot(s, c.team) });
          } else {
            const msg = JSON.stringify({ type: 'snap', s });
            for (const c of room.clients) if (c && c.readyState === 1) c.send(msg);
          }
        }
      }
      room.timer = setTimeout(loop, 4);
    };
    room.timer = setTimeout(loop, 4);
  }

  function leave(ws) {
    const room = ws.room; if (!room) return;
    ws.room = null;
    const i = room.clients.indexOf(ws);
    if (i >= 0) room.clients[i] = null;
    stopLoop(room);
    const other = room.clients.find((c) => c);
    if (other) { send(other, { type: 'opponent_left' }); other.room = null; }
    rooms.delete(room.code);
  }

  wss.on('connection', (ws) => {
    ws.room = null; ws.team = -1; ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (data) => {
      let msg; try { msg = JSON.parse(data.toString()); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;
      switch (msg.type) {
        case 'ping': { send(ws, { type: 'pong', t: msg.t }); break; } // application-level RTT probe: echoes the client's timestamp
        case 'create': {
          if (ws.room) leave(ws);
          const code = genCode();
          const room = { code, exhibition: msg.exhibition === true, clients: [ws, null], tactics: [startingTactics(msg.tactics), null], match: null, timer: null, created: Date.now() };
          rooms.set(code, room); ws.room = room; ws.team = 0;
          send(ws, { type: 'room', code, team: 0 }); send(ws, { type: 'waiting' });
          break;
        }
        case 'join': {
          const code = String(msg.code || '').toUpperCase().trim();
          const room = rooms.get(code);
          if (!room) return send(ws, { type: 'error', msg: 'Room not found' });
          if (room.clients[1] || room === ws.room) return send(ws, { type: 'error', msg: 'Room is full' });
          if (ws.room) leave(ws);
          room.clients[1] = ws; room.tactics[1] = startingTactics(msg.tactics); ws.room = room; ws.team = 1;
          send(ws, { type: 'room', code, team: 1 });
          startMatch(room);
          break;
        }
        case 'input': {
          const room = ws.room; if (!room || !room.latch || !msg.input) return;
          const i = msg.input, l = room.latch[ws.team];
          const num = (v) => (Number.isFinite(+v) ? +v : 0);
          l.moveX = Math.max(-1, Math.min(1, num(i.moveX))); l.moveZ = Math.max(-1, Math.min(1, num(i.moveZ)));
          l.charging = !!i.charging; l.sprint = !!i.sprint; l.seq = num(i.seq);
          if (i.skill) {
            l.skill = true;
            if (Number.isFinite(i.skillX) && Number.isFinite(i.skillZ)) {
              l.skillX = Math.max(-1, Math.min(1, i.skillX)); l.skillZ = Math.max(-1, Math.min(1, i.skillZ));
            } else { delete l.skillX; delete l.skillZ; }
          }
          for (const k of ['pass', 'through', 'lob', 'shoot']) { const v = Math.max(0, Math.min(1, num(i[k]))); if (v > l[k]) l[k] = v; }
          for (const k of ['tackle', 'slide', 'switchPlayer', 'callShort']) if (i[k]) l[k] = true;
          for (const k of ['finesse', 'driven', 'chipMod', 'jockey', 'shield', 'teamPress', 'rushKeeper']) l[k] = !!i[k];
          if (i.aimX === undefined && i.aimZ === undefined) { delete l.aimX; delete l.aimZ; } else { l.aimX = Math.max(-1, Math.min(1, num(i.aimX))); l.aimZ = Math.max(-1, Math.min(1, num(i.aimZ))); }
          break;
        }
        case 'manage': {
          if (!ws.room?.match) return;
          const error = manageTeam(ws.room.match, ws.team, msg.change);
          if (error) send(ws, { type: 'teamError', msg: error });
          break;
        }
        case 'rematch': {
          const room = ws.room; if (!room || !room.match || room.clients.some((c) => !c)) return;
          room.rematch[ws.team] = true;
          if (room.rematch[0] && room.rematch[1]) startMatch(room);
          else send(ws, { type: 'waiting' });
          break;
        }
      }
    });
    ws.on('close', () => leave(ws));
    ws.on('error', () => leave(ws));
  });

  const hb = setInterval(() => {
    for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; try { ws.ping(); } catch {} }
    const now = Date.now();
    for (const [code, room] of rooms) if (!room.clients[1] && now - room.created > 30 * 60 * 1000) { for (const c of room.clients) if (c) { c.room = null; send(c, { type: 'error', msg: 'Room expired' }); } rooms.delete(code); }
  }, 15000);
  hb.unref();

  return new Promise((resolve) => {
    server.listen(port, () => {
      resolve({
        server, wss, rooms, port: server.address().port,
        close: () => new Promise((r) => { clearInterval(hb); for (const room of rooms.values()) stopLoop(room); for (const c of wss.clients) c.terminate(); wss.close(); server.close(() => r()); }),
      });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer().then((s) => console.log(`football server on :${s.port}${process.env.NODE_ENV === 'production' ? ' (static from client/dist)' : ''}`));
}
