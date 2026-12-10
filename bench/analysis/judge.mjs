// Blinded coaching-style profiles. For each model, every note it wrote (deployed-version notes + "says" lines) is
// anonymised as "Coach A..F" in a random order and rated by a judge model from a lab that is NOT in the tournament,
// called through the same model gateway. Run 3 times with different shuffles; data/judge.json keeps every rating.
import fs from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { gatewayEnv } from '../sim/server/arena/agents/common.js';

const JUDGE = process.env.JUDGE || 'openrouter/google/gemini-4-neon';
const gw = gatewayEnv(0);
const client = new Anthropic({ baseURL: gw.url, apiKey: gw.key });
const rows = fs.readFileSync('data/notes.csv', 'utf8');
// tiny CSV parser (quoted fields)
function parseCsv(t) {
  const out = []; let row = [], f = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"' && t[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n') { row.push(f); out.push(row); row = []; f = ''; } else f += c;
  }
  if (f || row.length) { row.push(f); out.push(row); }
  return out;
}
const [hdr, ...data] = parseCsv(rows);
const col = Object.fromEntries(hdr.map((h, i) => [h, i]));
const byModel = {};
for (const r of data) {
  const m = r[col.model]; if (!m || m === 'baseline') continue;
  if (r[col.kind] === 'rejected') continue;
  let t = r[col.text].replace(/^v\d+ live:\s*/, '');
  (byModel[m] ||= []).push(`[${r[col.match]} @${r[col.clock]}'] ${t}`);
}
const DIMS = ['aggression (pressing, high line, attacking risk)', 'possession orientation (short, safe passing vs direct)', 'analytical grounding (cites specific numbers/evidence from the digest or analysis)',
  'edit granularity (1 = small parameter tweaks, 5 = large rewrites)', 'adaptiveness to the scoreline (changes plan when leading/trailing)', 'self-correction (notices own mistakes, reverts or fixes)', 'decisiveness (acts vs. holds and waits)'];
const results = [];
for (let rep = 0; rep < 3; rep++) {
  const models = Object.keys(byModel).sort(() => Math.random() - 0.5);
  const letters = 'ABCDEFGH';
  const blocks = models.map((m, i) => `=== Coach ${letters[i]} (${byModel[m].length} notes) ===\n${byModel[m].slice(0, 120).join('\n').slice(0, 14000)}`);
  const prompt = `Below are the complete written notes of ${models.length} anonymous AI football coaches. Each coach live-edited the code controlling its team during several real-time matches; every note was written when it changed (or decided not to change) its team's code. Notes are prefixed with [match @minute].\n\n${blocks.join('\n\n')}\n\nRate every coach from 1 to 5 on each dimension, judging only from the notes:\n${DIMS.map((d, i) => `${i + 1}. ${d}`).join('\n')}\n\nAlso give each coach a one-sentence "coaching philosophy" and one distinctive verbatim-style habit you noticed. Reply with ONLY JSON: {"coaches":[{"coach":"A","ratings":[7 integers in the order above],"philosophy":"...","habit":"..."}, ...]}`;
  const t0 = Date.now();
  let js = null;
  for (let attempt = 0; attempt < 3 && !js; attempt++) {
    const r = await client.messages.create({ model: JUDGE, max_tokens: 16000, messages: [{ role: 'user', content: prompt }] });
    const text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('');
    try { js = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { console.log(`rep ${rep} attempt ${attempt}: unparsable (${r.stop_reason}, ${text.length} chars)`); }
  }
  if (!js) continue;
  for (const c of js.coaches) results.push({ rep, judge: JUDGE, model: models[letters.indexOf(c.coach)], ratings: c.ratings, philosophy: c.philosophy, habit: c.habit });
  console.log(`rep ${rep} ok in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
fs.writeFileSync('data/judge.json', JSON.stringify({ judge: JUDGE, dims: DIMS, results }, null, 2));
console.log('wrote data/judge.json');
