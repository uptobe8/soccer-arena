#!/usr/bin/env node
// Writes a sanitized copy of an arena recording for the static site: raw gateway / router model ids become display
// names everywhere in the file, and the result is checked for any trace of infrastructure names or local paths.
//   node deploy/pages/sanitize-recording.mjs <in.arena.gz> <out.arena.gz>      (the input is never modified)
import fs from 'node:fs';
import zlib from 'node:zlib';

const NAMES = [ // longest first
  ['openrouter/moonshotai/kimi-k3.1-pro', 'Kimi K3.1 Pro'],
  ['self-hosted/kimi-k3', 'Kimi K3'],
  ['claude/claude-opus-5-5', 'Claude Opus 5.5'],
  ['claude/claude-sonnet-5-5', 'Claude Sonnet 5.5'],
  ['codex/gpt-6.2-astra', 'GPT-6.2 Astra'],
  ['codex/gpt-6.2-sol', 'GPT-6.2 Sol'],
];
// the model id a provider reports as having served a round (agent log "model" fields): same display names
const SERVED = { 'moonshotai/kimi-k3.1-pro': 'Kimi K3.1 Pro', 'kimi-k3.1-pro': 'Kimi K3.1 Pro', 'gpt-6.2-astra': 'GPT-6.2 Astra', 'gpt-6.2-sol': 'GPT-6.2 Sol', 'claude-opus-5-5': 'Claude Opus 5.5', 'claude-sonnet-5-5': 'Claude Sonnet 5.5' };
const FORBIDDEN = /litellm|sglang|ts\.net|\/Users\/|codex\/|openrouter\//gi;

const [src, dst] = process.argv.slice(2);
if (!src || !dst || src === dst) { console.error('usage: sanitize-recording.mjs <in.arena.gz> <out.arena.gz>'); process.exit(2); }
let text = zlib.gunzipSync(fs.readFileSync(src)).toString('utf8');
for (const [raw, name] of NAMES) text = text.split(raw).join(name);
text = text.replace(/"model":"([^"]*)"/g, (m, id) => (SERVED[id] ? `"model":"${SERVED[id]}"` : m));
const left = [...new Set(text.match(FORBIDDEN) || [])];
if (left.length) { console.error(`${src}: still contains ${left.join(', ')}`); process.exit(1); }
fs.writeFileSync(dst, zlib.gzipSync(text, { level: 9 }));
console.log(`${dst}: ${(fs.statSync(dst).size / 1048576).toFixed(2)} MB`);
