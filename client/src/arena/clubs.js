export const CLUBS = [
  { id: 'openai', name: 'OpenAI', short: 'OAI', logo: '/assets/clubs/openai.png', colors: { primary: '#dcebdd', secondary: '#194c3c', shorts: '#194c3c', socks: '#dcebdd', gk: '#d7b75b' } },
  { id: 'claude', name: 'Claude', short: 'CLA', logo: '/assets/clubs/claude.png', colors: { primary: '#cf7857', secondary: '#faeedc', shorts: '#422e29', socks: '#cf7857', gk: '#769fd6' } },
];

export function clubForModel(model) {
  const id = String(model || '').toLowerCase(), name = id.split('/').pop();
  if (/^(openai)[/:]/.test(id) || /^(gpt-|o[1-9](?:-|$)|chatgpt|codex)/.test(name)) return CLUBS[0];
  if (/^(anthropic|claude)[/:]/.test(id) || name.startsWith('claude-') || /^claude (opus|sonnet|haiku)\b/.test(name)) return CLUBS[1]; // also display names (static replays)
  return null;
}

export function modelName(model) {
  return String(model || '').split('/').pop().replace(/^claude-/i, 'Claude ').replace(/\b(opus|sonnet|haiku)-/gi, (_, word) => `${word[0].toUpperCase()}${word.slice(1)} `).replace(/^gpt-/i, 'GPT-');
}

// Presentation only. These seeded ratings never enter the match simulation.
export function cosmeticRatings(model) {
  let seed = 2166136261;
  for (const char of String(model)) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
  return [0, 1, 2].map(() => { seed = Math.imul(seed ^ (seed >>> 16), 2246822507) >>> 0; return 74 + seed % 23; });
}

export function rosterForModels(roster, models = []) {
  if (!roster?.teams) return roster;
  const clubs = models.map(clubForModel);
  return { ...roster, teams: roster.teams.map((team, index) => {
    const club = clubs[index];
    if (!club) return team;
    const colors = { ...club.colors };
    if (index === 1 && clubs[0]?.id === club.id) {
      colors.primary = club.colors.shorts;
      colors.secondary = club.colors.primary;
      colors.shorts = club.colors.primary;
      colors.socks = club.colors.shorts;
    }
    return { ...team, name: modelName(models[index]), short: club.short, club: club.id, crest: club.logo, colors };
  }) };
}
