#!/usr/bin/env node
// Off-line video export of a recording:
//   node server/arena/export_video.js <recording.arena.gz> [--size 1280x720] [--fps 30] [--crf 30] [--out file.mp4]
//                                     [--from <sec>] [--seconds <n>] [--no-overlay] [--dump-frames <dir>]
// Renders the recording frame by frame in headless Chrome (the arena page in export mode, same renderer as the
// game) and pipes the frames to ffmpeg (H.264 MP4). Needs: ffmpeg on PATH, Google Chrome, puppeteer-core, and the
// built arena page (node server/arena/build_ui.js). Without ffmpeg it stops with instructions; the in-browser
// "Export video" button (WebM via MediaRecorder) needs none of this. --dump-frames writes JPEGs instead of encoding.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createArena } from './server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2), opt = {}, pos = [];
for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a.startsWith('--')) { const k = a.slice(2); if (k === 'no-overlay') opt[k] = true; else opt[k] = argv[++i]; } else pos.push(a); }
if (!pos[0]) { console.error('usage: node server/arena/export_video.js <recording.arena.gz> [--size 1280x720] [--fps 30] [--crf 30] [--out file.mp4] [--from sec] [--seconds n] [--no-overlay] [--dump-frames dir]'); process.exit(64); }
const file = fs.existsSync(pos[0]) ? path.resolve(pos[0]) : path.join(ROOT, 'recordings', path.basename(pos[0]));
if (!fs.existsSync(file)) { console.error(`recording not found: ${pos[0]}`); process.exit(66); }
const [W, H] = String(opt.size || '1280x720').split('x').map((n) => Math.max(160, +n | 0)), fps = Math.min(60, Math.max(5, +opt.fps || 30)), crf = Math.min(45, Math.max(14, +opt.crf || 30));
const dump = opt['dump-frames'] ? path.resolve(opt['dump-frames']) : null;
const out = path.resolve(opt.out || file.replace(/\.arena\.gz$/, '') + '.mp4');

const hasFfmpeg = spawnSync('sh', ['-c', 'command -v ffmpeg'], { encoding: 'utf8' }).status === 0;
if (!hasFfmpeg && !dump) {
  console.error(`ffmpeg is not installed (\`command -v ffmpeg\` found nothing), so an MP4 cannot be encoded here.
Options:
  - install ffmpeg yourself (for example \`brew install ffmpeg\`) and run this command again, or
  - open the recording in the arena page (Recordings -> pick the match -> "Export video"): that saves a WebM
    with the browser's own encoder and needs no extra software, or
  - add --dump-frames <dir> to write the rendered frames as JPEG files.`);
  process.exit(69);
}
let puppeteer;
try { const req = createRequire(import.meta.url); let p; try { p = req.resolve('puppeteer-core'); } catch { p = createRequire(path.join(ROOT, 'assets-src/qa-tools/package.json')).resolve('puppeteer-core'); } puppeteer = (await import(p)).default; }
catch { console.error('puppeteer-core is not installed (npm i -D puppeteer-core, or keep assets-src/qa-tools/node_modules).'); process.exit(69); }
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(chrome)) { console.error(`Chrome not found at ${chrome} (set CHROME_PATH).`); process.exit(69); }

// a private arena host on a free port, serving the page and this recording's folder
const arena = createArena({ recordingsDir: path.dirname(file), record: false, skipModelCheck: true, log: () => {} });
const server = http.createServer((req, res) => arena.handleRequest(req, res, { serveFiles: true }));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const browser = await puppeteer.launch({ executablePath: chrome, headless: 'new', args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', `--window-size=${W},${H}`], defaultViewport: { width: W, height: H, deviceScaleFactor: 1 } });
let code = 0;
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(`http://127.0.0.1:${port}/arena?replay=${encodeURIComponent(path.basename(file))}&export=1&w=${W}&h=${H}${opt['no-overlay'] ? '&overlay=0' : ''}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__export, { timeout: 120000, polling: 250 });
  const duration = await page.evaluate(() => window.__export.duration);
  const from = Math.max(0, +opt.from || 0), seconds = Math.min(duration - from, +opt.seconds > 0 ? +opt.seconds : duration), total = Math.floor(seconds * fps);
  console.log(`rendering ${total} frames (${seconds.toFixed(1)} s at ${fps} fps, ${W}x${H}) from ${path.basename(file)}`);
  let ff = null;
  if (dump) fs.mkdirSync(dump, { recursive: true });
  else {
    ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
    ff.on('error', (e) => { console.error('ffmpeg failed to start:', e.message); code = 1; });
  }
  const t0 = Date.now();
  for (let i = 0; i < 20; i++) await page.evaluate((t, dt) => { window.__export.frame(t, dt); }, from, 1 / fps); // let models, shadows and the camera settle
  for (let i = 0; i < total && !code; i++) {
    const url = await page.evaluate((t, dt) => window.__export.frame(t, dt), from + i / fps, 1 / fps);
    const jpg = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
    if (dump) fs.writeFileSync(path.join(dump, `frame-${String(i).padStart(6, '0')}.jpg`), jpg);
    else if (!ff.stdin.write(jpg)) await new Promise((r) => ff.stdin.once('drain', r));
    if (i % (fps * 10) === 0 && i) console.log(`  ${(i / fps).toFixed(0)} s rendered (${((Date.now() - t0) / 1000).toFixed(0)} s elapsed)`);
  }
  if (ff) { ff.stdin.end(); code = (await new Promise((r) => ff.on('close', r))) || code; }
  if (!code) {
    if (dump) console.log(`wrote ${total} frames to ${dump}`);
    else { const mb = fs.statSync(out).size / 1048576; console.log(`wrote ${out}: ${mb.toFixed(2)} MB, ${(mb / (seconds / 60)).toFixed(2)} MB per minute`); }
  }
} catch (e) { console.error('export failed:', e.message); code = 1; }
await browser.close(); server.close(); await arena.close();
process.exit(code);
