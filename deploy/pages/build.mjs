#!/usr/bin/env node
// Static GitHub Pages build of the single-player game (vs CPU, practice) plus the arena page as a REPLAY of bundled
// Soccer Arena recordings (deploy/pages/arena/*.arena.gz -> assets/arena/). No server, no online play, no live arena.
//   node deploy/pages/build.mjs [outDir] [base]       defaults: deploy/pages/out  /football/
// Builds from a clean `git archive HEAD` (PAGES_FROM_WORKTREE=1: from the working tree's tracked + untracked,
// non-ignored files instead, for local testing before a commit), ships only the assets the game
// loads at runtime, quantizes the player meshes (KHR_mesh_quantization: no decoder needed), and stubs out the
// exhibition roster/portrait code paths so none of that is published.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.resolve(process.argv[2] || path.join(REPO, 'deploy/pages/out'));
const BASE = (process.argv[3] || '/football/').replace(/\/?$/, '/');
const sh = (c, o = {}) => execSync(c, { stdio: 'inherit', ...o });
// Optional Google Analytics tag on every page (PAGES_GA_ID=G-XXXX node deploy/pages/build.mjs). Off when unset.
const GA_ID = (process.env.PAGES_GA_ID || '').replace(/[^\w-]/g, '');
const GA_TAG = GA_ID ? `<script async src="https://www.googletagmanager.com/gtag/js?id=${GA_ID}"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${GA_ID}');</script>` : '';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pages-'))); // realpath: /var vs /private/var breaks vite's html entry naming
if (process.env.PAGES_FROM_WORKTREE === '1') {
  console.log(`source: working tree (uncommitted changes included) -> ${tmp}`);
  sh(`git ls-files -z -c -o --exclude-standard | xargs -0 tar -c 2>/dev/null | tar -x -C "${tmp}"`, { cwd: REPO, shell: '/bin/bash' });
} else {
  console.log(`source: git archive HEAD (${execSync('git rev-parse --short HEAD', { cwd: REPO }).toString().trim()}) -> ${tmp}`);
  sh(`git archive HEAD | tar -x -C "${tmp}"`, { cwd: REPO });
}
fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(tmp, 'node_modules'));
const C = path.join(tmp, 'client');

// --- stubs: exhibition roster and portraits are never published
fs.writeFileSync(path.join(tmp, 'shared/exhibition.js'), 'export function exhibitionRoster(base) { return base; }\n');
fs.writeFileSync(path.join(C, 'src/portraits.js'), 'export function showPlayerPortrait() {}\nexport function attachPortrait() {}\n');

// --- vite build with the right base; runtime '/assets/...' strings get the base too; online play hidden;
//     the arena entry is the replay page (VITE_ARENA_STATIC: see client/src/arena/main.js)
const cfg = `
import { defineConfig } from 'vite';
const BASE = ${JSON.stringify(BASE)};
const fixPaths = { name: 'pages-paths', enforce: 'pre', transform(code, id) {
  if (!/client\\/src\\/.*\\.js$/.test(id)) return null;
  let s = code.replace(/(['"\`])\\/assets\\//g, '$1' + BASE + 'assets/')
              .replace("p.startsWith('/') ? p : '/' + p", "p.startsWith('/') ? p : " + JSON.stringify(BASE) + " + p")
              .replace(/location\\.href = '\\/arena\\.html\\?setup=1'/g, "location.href = " + JSON.stringify(BASE + 'arena.html'))
              .replace(/(['"\`])\\/roster\\.json/g, '$1' + BASE + 'roster.json');
  return s === code ? null : { code: s, map: null };
} };
const page = { name: 'pages-html', transformIndexHtml(html) {
  return html.replace('href="/favicon.svg"', 'href="' + BASE + 'favicon.svg"').replace('</head>', ${JSON.stringify(GA_TAG)} + '<style>#b-human{display:none!important}</style><meta name="description" content="Soccer Arena — browser football vs the CPU, and replays of AI agents live-coding football teams"></head>');
} };
export default defineConfig({ root: ${JSON.stringify(C)}, base: BASE, plugins: [fixPaths, page], publicDir: false,
  define: { 'import.meta.env.VITE_ARENA_STATIC': '"1"' },
  build: { outDir: ${JSON.stringify(path.join(tmp, 'pages-dist'))}, emptyOutDir: true, chunkSizeWarningLimit: 4000,
    rollupOptions: { input: { main: ${JSON.stringify(path.join(C, 'index.html'))}, arena: ${JSON.stringify(path.join(C, 'arena.html'))} } } } });
`;
fs.writeFileSync(path.join(tmp, 'pages.vite.config.mjs'), cfg);
sh(`npx vite build --config pages.vite.config.mjs`, { cwd: tmp });

// --- runtime assets only
const D = path.join(tmp, 'pages-dist'), PUB = path.join(REPO, 'client/public'); // assets are gitignored: take them from the working copy (code comes from HEAD)
const cp = (rel) => { const s = path.join(PUB, rel), d = path.join(D, rel); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.cpSync(s, d, { recursive: true }); };
for (const f of ['favicon.svg', 'roster.json', 'assets/crests', 'assets/clubs', 'assets/players/animpack.bin', 'assets/players/v2/hq']) if (fs.existsSync(path.join(PUB, f))) cp(f);
// arena replays: the bundled benchmark recordings (from the build source, i.e. HEAD)
fs.mkdirSync(path.join(D, 'assets/arena'), { recursive: true });
for (const f of fs.readdirSync(path.join(tmp, 'deploy/pages/arena')).filter((n) => n.endsWith('.arena.gz'))) fs.copyFileSync(path.join(tmp, 'deploy/pages/arena', f), path.join(D, 'assets/arena', f));
fs.writeFileSync(path.join(D, 'assets/crests/index.json'), JSON.stringify(fs.readdirSync(path.join(PUB, 'assets/crests')).filter((f) => /\.(png|webp|jpg|svg)$/i.test(f))));
// manifest: drop the 20 MB "4k" GLB fallbacks (the 4k WebP textures in v2/hq are used instead)
const man = JSON.parse(fs.readFileSync(path.join(PUB, 'assets/manifest.json'), 'utf8'));
for (const p of man.players) delete p.modelHQ;
fs.writeFileSync(path.join(D, 'assets/manifest.json'), JSON.stringify(man));
// player models: quantize meshes (positions/normals/uvs/weights to 16/8-bit), keep the WebP textures
fs.mkdirSync(path.join(D, 'assets/players/v2'), { recursive: true });
for (const p of man.players) {
  const src = path.join(PUB, p.model), dst = path.join(D, p.model);
  if (fs.existsSync(dst)) continue;
  sh(`npx gltf-transform quantize "${src}" "${dst}" --quantize-position 14 --quantize-normal 10 --quantize-texcoord 12`, { cwd: REPO, stdio: 'ignore' });
}
// the animation pack carries every clip; the per-clip GLBs are only a debug fallback (?nopack) and are not shipped
fs.writeFileSync(path.join(D, '.nojekyll'), '');

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(D, OUT, { recursive: true });
fs.rmSync(tmp, { recursive: true, force: true });
const du = execSync(`du -sh "${OUT}"`).toString().trim();
console.log(`built ${OUT} (${du}) for base ${BASE}`);
