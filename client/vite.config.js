import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));

// Lists which crest images exist so the client never requests missing files (no 404 noise).
const crestIndex = () => {
  const list = () => { try { return fs.readdirSync(path.join(here, 'public/assets/crests')).filter((f) => /\.(png|webp|jpg|svg)$/i.test(f)); } catch { return []; } };
  return {
    name: 'crest-index',
    configureServer(server) { server.middlewares.use('/assets/crests/index.json', (req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(list())); }); },
    generateBundle() { this.emitFile({ type: 'asset', fileName: 'assets/crests/index.json', source: JSON.stringify(list()) }); },
  };
};

export default defineConfig({
  plugins: [crestIndex()],
  root: here,
  server: {
    port: 5173,
    fs: { allow: [path.resolve(here, '..')] }, // i.e. ['..'] so ../shared is importable
    proxy: { '/ws': { target: 'ws://localhost:8080', ws: true }, '/arena-ws': { target: 'ws://localhost:8080', ws: true }, '/arena/api': { target: 'http://localhost:8080' }, '/arena/recordings': { target: 'http://localhost:8080' } }, // ARENA: dev proxy to the arena mounted in server/index.js
  },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 3000, rollupOptions: { input: { main: path.join(here, 'index.html'), arena: path.join(here, 'arena.html') } } }, // ARENA: second entry (spectator page)
});
