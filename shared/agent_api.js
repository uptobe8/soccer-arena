// Agent-control hook: lets an external "coach" read a compact summary of the match for its side and
// steer the CPU team with high-level directives. Non-invasive: with no directives the AI is unchanged.
//
//   import { createMatch, stepMatch, getSnapshot } from './index.js';
//   import { setDirectives, summarize } from './agent_api.js';
//   const m = createMatch({ humanTeams: [], directives: [{ press: 'high' }, null] });   // or later:
//   setDirectives(m, 1, { press: 'low', line: 'deep', tempo: 'slow', focus: 'left', mentality: 'defend' });
//   const view = summarize(getSnapshot(m), 0);   // plain JSON for team 0; summaryText(view) for a prompt
//
// Directives (all optional; unknown values are dropped):
//   press:     'low' | 'mid' | 'high'     where the block engages the carrier (low: only near own box; high: everywhere, in twos)
//   line:      'deep' | 'normal' | 'high' height of the back line
//   tempo:     'slow' | 'normal' | 'fast' (or a number, 1 = normal) how long carriers dwell before passing
//   focus:     'left' | 'centre' | 'right' preferred attacking channel, from the team's own attacking point of view
//              ('left' = the side at z * attackDir < 0)
//   mentality: 'defend' | 'balanced' | 'attack' how many commit forward, shot selection, risk in passing
const ALLOWED = {
  press: ['low', 'mid', 'high'], line: ['deep', 'normal', 'high'], tempo: ['slow', 'normal', 'fast'],
  focus: ['left', 'centre', 'right'], mentality: ['defend', 'balanced', 'attack'],
};
const HL = 52.5;

export function setDirectives(match, team, d) {
  if (team !== 0 && team !== 1) throw new Error('team must be 0 or 1');
  const clean = {};
  for (const k in ALLOWED) {
    const v = d?.[k];
    if (v == null) continue;
    if (ALLOWED[k].includes(v) || (k === 'tempo' && typeof v === 'number' && Number.isFinite(v))) clean[k] = v;
  }
  if (clean.press === 'mid') delete clean.press;
  if (clean.line === 'normal') delete clean.line;
  if (clean.tempo === 'normal') delete clean.tempo;
  if (clean.mentality === 'balanced') delete clean.mentality;
  match.directives[team] = Object.keys(clean).length ? clean : null;
  return match.directives[team];
}
export const getDirectives = (match, team) => (match.directives[team] ? { ...match.directives[team] } : {});

const r1 = (v) => Math.round(v * 10) / 10;
// Direction a team attacks, from a snapshot: team 0 attacks +x in the first half, sides swap at half time.
export const attackDir = (snap, team) => (team === 0 ? 1 : -1) * (snap.half === 2 ? -1 : 1);

// Compact, team-relative view of a Snapshot. Distances in metres; `up` = metres from own goal line (0..105);
// `side` = across the pitch from the team's point of view (negative = its left); angles in degrees
// relative to the attacking direction (0 = straight at the opponent goal, positive = to the right).
export function summarize(snap, team) {
  const dir = attackDir(snap, team), b = snap.ball;
  const rel = (o) => ({ up: r1(dir * o.x + HL), side: r1(dir * o.z) });
  const third = (u) => (u < 35 ? 'own third' : u < 70 ? 'middle third' : 'attacking third');
  const chan = (s) => (s < -11 ? 'left' : s > 11 ? 'right' : 'centre');
  const bp = rel(b);
  const owner = b.owner != null ? snap.players[b.owner] : null;
  const mine = snap.players.filter((p) => p.team === team), theirs = snap.players.filter((p) => p.team !== team);
  const dist = (a, c) => Math.hypot(a.x - c.x, a.z - c.z);
  const ang = (from, to) => Math.round(Math.atan2(dir * (to.z - from.z), dir * (to.x - from.x)) * 180 / Math.PI);
  const out = {
    team, time: { half: snap.half, clock: snap.matchClock, phase: snap.phase },
    score: { us: snap.score[team], them: snap.score[1 - team] },
    ball: { ...bp, zone: `${third(bp.up)}, ${chan(bp.side)}`, height: r1(b.y) },
    possession: owner ? (owner.team === team ? 'us' : 'them') : 'loose',
    carrier: owner ? { id: owner.id, num: owner.num, role: owner.role, ...rel(owner) } : null,
    pressure: [], options: [],
    shape: {
      ourLine: r1(Math.min(...mine.filter((p) => p.role === 'DF').map((p) => dir * p.x + HL))),
      theirLine: r1(Math.min(...theirs.filter((p) => p.role === 'DF').map((p) => -dir * p.x + HL))),
    },
  };
  if (snap.setPiece) out.setPiece = { type: snap.setPiece.type, ours: snap.setPiece.team === team, penalty: !!snap.setPiece.penalty };
  if (owner) {
    const opp = owner.team === team ? theirs : mine;
    out.pressure = opp.filter((p) => p.role !== 'GK').map((p) => ({ id: p.id, role: p.role, dist: r1(dist(p, owner)), angle: ang(owner, p) }))
      .sort((a, c) => a.dist - c.dist).slice(0, 3);
    if (owner.team === team) {
      out.options = mine.filter((p) => p.id !== owner.id && p.role !== 'GK').map((p) => {
        let free = 99; for (const o of theirs) free = Math.min(free, dist(o, p));
        return { id: p.id, role: p.role, dist: r1(dist(p, owner)), angle: ang(owner, p), free: r1(free), ahead: r1(dir * (p.x - owner.x)) };
      }).filter((o) => o.free > 3.5 && o.dist < 40).sort((a, c) => c.ahead - a.ahead).slice(0, 5);
    }
  }
  return out;
}

export function summaryText(v) {
  const L = [];
  L.push(`${v.time.phase} | half ${v.time.half}, ${Math.floor(v.time.clock)}' | score us ${v.score.us} - ${v.score.them} them`);
  L.push(`ball: ${v.ball.zone} (${v.ball.up} m from our goal), possession: ${v.possession}${v.carrier ? ` (#${v.carrier.num} ${v.carrier.role})` : ''}`);
  if (v.pressure.length) L.push(`nearest ${v.possession === 'us' ? 'opponents' : 'of our players'} to the carrier: ${v.pressure.map((p) => `${p.role} ${p.dist} m @${p.angle}deg`).join(', ')}`);
  if (v.options.length) L.push(`open team-mates: ${v.options.map((o) => `${o.role}#${o.id} ${o.dist} m @${o.angle}deg (${o.ahead >= 0 ? '+' : ''}${o.ahead} m, ${o.free} m free)`).join('; ')}`);
  L.push(`lines: ours ${v.shape.ourLine} m, theirs ${v.shape.theirLine} m from own goal`);
  return L.join('\n');
}
