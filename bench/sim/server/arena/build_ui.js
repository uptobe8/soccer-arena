// Builds ONLY the arena spectator page into client/dist-arena (small: game assets are not copied; the arena
// server serves them from client/public). `npm run build` also emits arena.html into client/dist.
import { build } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const client = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client');
await build({ configFile: path.join(client, 'vite.config.js'), build: { outDir: path.join(client, 'dist-arena'), emptyOutDir: true, copyPublicDir: false, rollupOptions: { input: path.join(client, 'arena.html') } } });
