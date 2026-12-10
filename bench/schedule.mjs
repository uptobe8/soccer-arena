// Soccer Arena v1 schedule: 6 models (2 per lab), full round robin (each pair once, sides balanced so every model is home
// 2-3 times) + every model once against the static baseline brain. Seeds fixed and distinct.
export const MODELS = {
  'opus-5.5': 'claude/claude-opus-5-5',
  'sonnet-5.5': 'claude/claude-sonnet-5-5',
  'gpt-6.2-astra': 'codex/gpt-6.2-astra',
  'gpt-6.2-sol': 'codex/gpt-6.2-sol',
  'kimi-k3.1-pro': 'openrouter/moonshotai/kimi-k3.1-pro',
  'kimi-k3': 'self-hosted/kimi-k3',
};
export const LAB = { 'opus-5.5': 'Anthropic', 'sonnet-5.5': 'Anthropic', 'gpt-6.2-astra': 'OpenAI', 'gpt-6.2-sol': 'OpenAI', 'kimi-k3.1-pro': 'Moonshot', 'kimi-k3': 'Moonshot' };
const names = Object.keys(MODELS);
export function schedule() {
  const games = []; let s = 2001;
  // circle method -> 5 rounds of 3 disjoint pairs; alternate sides by round so home counts balance
  const arr = [...names]; const homes = {};
  for (let r = 0; r < names.length - 1; r++) {
    for (let i = 0; i < names.length / 2; i++) {
      let a = arr[i], b = arr[names.length - 1 - i];
      if ((homes[b] || 0) < (homes[a] || 0) || ((homes[b] || 0) === (homes[a] || 0) && (r + i) % 2)) [a, b] = [b, a]; // balance home (= Blaugrana roster) counts
      homes[a] = (homes[a] || 0) + 1;
      games.push({ id: `rr${r + 1}_${i + 1}`, home: a, away: b, seed: s++ });
    }
    arr.splice(1, 0, arr.pop());
  }
  names.forEach((n, i) => games.push((homes[n] || 0) >= 3 ? { id: `bl_${n}`, home: 'baseline', away: n, seed: s++ } : { id: `bl_${n}`, home: n, away: 'baseline', seed: s++ }));
  return games;
}
if (process.argv[1].endsWith('schedule.mjs')) { const g = schedule(); console.table(g); const h = {}; for (const x of g) { h[x.home] = (h[x.home] || 0) + 1; } console.log('home counts', h); }
