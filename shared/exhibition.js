// Reuses the original kit, positions, ratings and substitutes. Only starter identities change.
const CEOS = [
  ['Sam Altman', 'sam-altman'], ['Elon Musk', 'elon-musk'], ['Dario Amodei', 'dario-amodei'],
  ['Demis Hassabis', 'demis-hassabis'], ['Jensen Huang', 'jensen-huang'],
  ['Lisa Su', 'lisa-su'], ['Aravind Srinivas', 'aravind-srinivas'], ['Arthur Mensch', 'arthur-mensch'],
  ['Aidan Gomez', 'aidan-gomez'], ['Mati Staniszewski', 'mati-staniszewski'],
];
// One striker, winger, attacking midfielder, centre back and central midfielder per side.
const CEO_SHIRTS = [9, 7, 10, 4, 8];
export function exhibitionRoster(base, seed) {
  const result = structuredClone(base);
  // Use the existing fictional starter pool, without replacement, with a reproducible seeded shuffle.
  const pool = base.teams.flatMap(team => team.players.slice(0, 11).map(p => p.name));
  let state = (seed >>> 0) || 1;
  for (let i = pool.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1); [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  let next = 0;
  for (let t = 0; t < 2; t++) {
    const team = result.teams[t];
    team.name = t ? 'AI CEO XI White' : 'AI CEO XI Blue'; team.short = t ? 'CEO W' : 'CEO B';
    delete team.crest;
    team.players = team.players.map((p, i) => {
      if (i >= 11) return p;
      const slot = CEO_SHIRTS.indexOf(p.num);
      if (slot >= 0) { const [name, portraitId] = CEOS[t * 5 + slot]; return { ...p, name, portraitId }; }
      return { ...p, name: pool[next++] };
    });
  }
  result.exhibition = true;
  return result;
}
