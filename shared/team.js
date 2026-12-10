// Team-sheet numbers identify footballers. Simulation IDs identify the eleven places on the pitch.
import { NUMS, SLOTS } from './constants.js';
import { createPlayer } from './player.js';
import { clamp } from './util.js';

export const FORMATIONS = {
  '4-3-3': SLOTS,
  '4-4-2': [
    ['GK', 3, 0], ['DF', 24, -25], ['DF', 19, -8], ['DF', 19, 8], ['DF', 24, 25],
    ['MF', 41, -25], ['MF', 35, -8], ['MF', 35, 8], ['FW', 59, -8], ['FW', 60, 8], ['MF', 41, 25],
  ],
  '3-5-2': [
    ['GK', 3, 0], ['MF', 40, -28], ['DF', 20, -13], ['DF', 17, 0], ['DF', 20, 13],
    ['MF', 39, -10], ['MF', 32, 0], ['MF', 39, 10], ['FW', 59, -8], ['FW', 60, 8], ['MF', 40, 28],
  ],
};
export const INSTRUCTIONS = { balanced: 'Equilibrado', press: 'Presión alta', deep: 'Bloque bajo' };
export const SUB_LIMIT = 5;
export const RATING_NAMES = ['pace', 'shooting', 'strength', 'dribbling'];

// The defaults also give older team files without individual ratings distinct player profiles.
const profiles = [
  [58, 31, 88, 62], [84, 53, 73, 77], [64, 43, 94, 59], [72, 49, 89, 65], [89, 57, 70, 81],
  [78, 77, 74, 86], [73, 66, 88, 77], [82, 83, 68, 91], [94, 79, 65, 94], [80, 94, 87, 83], [91, 86, 70, 89],
  [62, 30, 82, 58], [71, 47, 91, 62], [88, 56, 70, 78], [75, 72, 85, 81],
  [82, 80, 68, 90], [96, 75, 64, 85], [75, 92, 94, 72],
];
const reserveRoles = ['GK', 'DF', 'DF', 'MF', 'MF', 'FW', 'FW'];
const validNumber = n => Number.isInteger(n) && n > 0 && n <= 99;

export function makeSquad(team = {}) {
  const supplied = Array.isArray(team.players) ? team.players : [];
  const starters = supplied.slice(0, 11);
  const consumed = new Set();
  const numbers = new Set();
  const take = (p, index, role, fallbackNum) => {
    let num = validNumber(p?.num) ? p.num : fallbackNum;
    while (numbers.has(num)) num = num % 99 + 1;
    numbers.add(num);
    const values = profiles[index] || profiles[{ GK: 11, DF: 12, MF: 14, FW: 17 }[role] ?? 14];
    const attributes = Object.fromEntries(RATING_NAMES.map((key, i) =>
      [key, Number.isFinite(p?.attributes?.[key]) ? clamp(Math.round(p.attributes[key]), 1, 99) : values[i]]));
    return { num, name: p?.name || `#${num}`, role, attributes };
  };
  // Older files use NUMS shirt ordering. Reserve known matches before filling custom numbers by position.
  const starting = NUMS.map(n => {
    const i = starters.findIndex((p, idx) => p?.num === n && !consumed.has(idx));
    if (i >= 0) consumed.add(i);
    return i;
  });
  const squad = starting.map((i, slot) => {
    if (i < 0) {
      i = starters.findIndex((p, n) => p && !consumed.has(n));
      if (i >= 0) consumed.add(i);
    }
    return take(starters[i], slot, SLOTS[slot][0], NUMS[slot]);
  });
  const reserves = supplied.length > 11 ? supplied.slice(11, 41)
    : Array.isArray(team.bench) ? team.bench.slice(0, 30) : reserveRoles.map((role, i) => ({ role, num: 12 + i }));
  reserves.forEach((p, i) => {
    const role = ['GK', 'DF', 'MF', 'FW'].includes(p?.role) ? p.role : 'MF';
    squad.push(take(p, 11 + i, role, 12 + i));
  });
  return squad;
}

function dressPlayer(p, athlete, difficulty) {
  p.num = athlete.num;
  p.attributes = athlete.attributes;
  p.speedMul = (0.67 + athlete.attributes.pace * 0.0044) * difficulty.speed;
  p.drib = 0.30 + athlete.attributes.dribbling * 0.007;
  p.skill = 0.52 + (athlete.attributes.dribbling + athlete.attributes.shooting) * 0.002;
}

export function startingTactics(plan) {
  const formation = plan?.formation, instruction = plan?.instruction;
  return {
    formation: typeof formation === 'string' && Object.hasOwn(FORMATIONS, formation) ? formation : '4-3-3',
    instruction: typeof instruction === 'string' && Object.hasOwn(INSTRUCTIONS, instruction) ? instruction : 'balanced',
  };
}

export function initTeams(m, roster, tactics) {
  m.teams = [0, 1].map(t => {
    const squad = makeSquad(roster?.teams?.[t]);
    const plan = startingTactics(tactics?.[t]);
    for (let s = 0; s < 11; s++) {
      const player = m.players[t * 11 + s];
      dressPlayer(player, squad[s], m.diff[t]);
      player.role = FORMATIONS[plan.formation][s][0];
    }
    return {
      squad,
      sheet: { ...plan, bench: squad.slice(11).map(p => p.num), used: 0, pending: [] },
    };
  });
}

export function formationSlot(m, p) {
  return FORMATIONS[m.teams[p.team].sheet.formation][p.slot];
}
const canSub = m => m.phase !== 'play' && m.phase !== 'fulltime';
function eligible(p, athlete) {
  return p && !p.off && athlete && (p.role === 'GK') === (athlete.role === 'GK');
}

export function applySubstitutions(m) {
  if (!canSub(m)) return;
  for (const [t, team] of m.teams.entries()) {
    const sheet = team.sheet;
    if (!sheet.pending.length) continue;
    const pending = [], bench = [...sheet.bench];
    let used = sheet.used;
    for (const request of sheet.pending) {
      const p = m.players.find(a => a.team === t && a.num === request.out);
      const incoming = team.squad.find(a => a.num === request.in);
      if (!eligible(p, incoming) || !bench.includes(request.in) || used >= SUB_LIMIT) continue;
      if (p.state === 'kick' && m.restart?.taker === p.id) { pending.push(request); continue; }
      const replacement = createPlayer(t, p.slot, m.rand);
      dressPlayer(replacement, incoming, m.diff[t]);
      Object.assign(replacement, { x: p.x, z: p.z, facing: p.facing, role: p.role });
      m.players[p.id] = replacement;
      if (m.ball.owner === p.id) { m.ball.owner = null; m.ball.hold = false; }
      if (m.controlled[t] === p.id) m.buf[t] = { kick: null, tackle: 0, t: 0 };
      bench.splice(bench.indexOf(request.in), 1);
      used++;
      m.events.push({ type: 'substitution', team: t, out: p.num, in: incoming.num });
    }
    team.sheet = { ...sheet, used, bench, pending };
  }
}

// Commands are validated atomically and always scoped to the side that sent them.
export function manageTeam(m, t, request) {
  if (m.phase === 'fulltime' || (t !== 0 && t !== 1) || !request || typeof request !== 'object') return 'Partido no disponible';
  const team = m.teams[t], sheet = team.sheet;
  const formation = request.formation ?? sheet.formation;
  const instruction = request.instruction ?? sheet.instruction;
  if (typeof formation !== 'string' || typeof instruction !== 'string' || !Object.hasOwn(FORMATIONS, formation) || !Object.hasOwn(INSTRUCTIONS, instruction)) return 'Táctica desconocida';
  let pending = sheet.pending;
  if (request.cancel != null) {
    if (request.sub || !validNumber(request.cancel)) return 'Cambio no válido';
    pending = pending.filter(s => s.out !== request.cancel);
  }
  if (request.sub) {
    const change = request.sub;
    if (!validNumber(change.out) || !validNumber(change.in)) return 'Selecciona dos jugadores';
    const current = m.players.find(p => p.team === t && p.num === change.out);
    const incoming = team.squad.find(p => p.num === change.in);
    if (!eligible(current, incoming) || !sheet.bench.includes(change.in)) return 'Cambio no disponible';
    if (sheet.used + pending.length >= SUB_LIMIT) return 'Los cinco cambios están comprometidos';
    if (pending.some(s => s.out === change.out || s.in === change.in)) return 'El jugador ya tiene un cambio pendiente';
    pending = [...pending, { out: change.out, in: change.in }];
  }
  team.sheet = { ...sheet, formation, instruction, pending };
  for (const p of m.players) if (p.team === t) p.role = formationSlot(m, p)[0];
  applySubstitutions(m);
  return null;
}
