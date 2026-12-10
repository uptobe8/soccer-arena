// ARENA brain interface: the fixed, shared layer between a team's "brain" (untrusted, model-written
// decision code) and the simulation. Pure ESM, zero dependencies, runs in Node and the browser.
//
//   buildView(match, team)          -> compact team-relative view (my team always attacks +x)
//   validateOrders(raw)             -> { orders: [11 slots], invalid: [{id, reason}] }
//   makeCommander(team, getOrders)  -> (match, player) => command | null   (the ARENA HOOK in match.js)
//
// A brain never sees the match object. It gets the view, returns orders; the engine keeps every
// low-level skill (locomotion, first touch, tackle timing, kick execution, keeper saves).
// Documentation for brain authors: docs/ARENA_BRAIN_API.md.
import { HL, HW, BOX_DEPTH, BOX_HALF_W, PITCH } from './constants.js';
import { anchor } from './ai.js';
import { isSetPhase } from './actions.js';
import { ballLanding } from './control.js';
import { clamp, distPointSeg } from './util.js';

export const BRAIN_API_VERSION = 1;
export const DECISION_TICKS = 6; // 60 Hz sim -> 10 Hz decisions
export const LIMITS = {
  decisionHz: 60 / DECISION_TICKS,
  avgMs: 4, // rolling average budget per decide() call
  hardMs: 20, // one call over this is killed
  codeBytes: 64 * 1024,
  outputBytes: 8 * 1024,
  stateBytes: 64 * 1024,
  memoryMb: 64,
  staleSec: 0.5, // orders older than this are ignored (built-in AI takes over)
};

export const ORDER_TYPES = ['auto', 'holdShape', 'moveTo', 'press', 'mark', 'chase', 'pass', 'shoot', 'dribble', 'clear', 'shield'];
const PASS_KINDS = { ground: 'pass', pass: 'pass', through: 'through', lob: 'lob', cross: 'lob' };
const SHOT_STYLES = { placed: 'finesse', driven: 'driven', chip: 'chip' };

const r2 = (v) => Math.round(v * 100) / 100;
const hd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** Static facts handed to a brain's init(info). */
export function brainInfo(match, team) {
  return {
    api: BRAIN_API_VERSION,
    pitch: { length: PITCH.length, width: PITCH.width, goalWidth: PITCH.goalWidth, boxDepth: BOX_DEPTH, boxHalfWidth: BOX_HALF_W },
    decisionHz: LIMITS.decisionHz,
    halfLengthSec: match.halfLen,
    teamName: match.teams?.[team]?.sheet?.name ?? (team === 0 ? 'Home' : 'Away'),
    roles: match.players.filter((p) => p.team === team).map((p) => p.role),
    limits: { avgMs: LIMITS.avgMs, hardMs: LIMITS.hardMs, outputBytes: LIMITS.outputBytes },
  };
}

/** Team-relative view. Coordinates are rotated so `team` always attacks +x (own goal at x = -52.5). */
export function buildView(m, team) {
  const d = m.dir[team], b = m.ball;
  const owner = b.owner != null ? m.players[b.owner] : null;
  const pl = (p) => ({
    id: p.slot, role: p.role, x: r2(d * p.x), z: r2(d * p.z), vx: r2(d * p.vx), vz: r2(d * p.vz),
    stamina: r2(p.stamina), hasBall: b.owner === p.id, state: p.state, active: !p.off,
  });
  const me = [], opp = [];
  for (const p of m.players) (p.team === team ? me : opp).push(pl(p));
  const live = m.phase === 'play' || isSetPhase(m.phase);
  const clock = m.phase === 'fulltime' ? 90 : Math.min(90, (m.half - 1) * 45 + (45 * Math.min(m.halfT, m.halfLen)) / m.halfLen);
  const pass = b.owner == null && b.pass && !b.pass.resolved ? b.pass : null;
  const land = live ? ballLanding(m) : null;
  const R = isSetPhase(m.phase) ? m.restart : null;
  return {
    tick: m.tick, time: r2(m.time), clock: r2(clock), half: m.half, phase: m.phase,
    score: { me: m.score[team], opp: m.score[1 - team] },
    possession: owner ? (owner.team === team ? 'me' : 'opp') : 'loose',
    ball: {
      x: r2(d * b.x), z: r2(d * b.z), y: r2(b.y), vx: r2(d * b.vx), vz: r2(d * b.vz), vy: r2(b.vy),
      owner: owner && owner.team === team ? owner.slot : null,
      oppOwner: owner && owner.team !== team ? owner.slot : null,
      lastTouch: b.lastTouchTeam == null ? null : b.lastTouchTeam === team ? 'me' : 'opp',
      // only my own side's intended receiver is visible; an opponent's intent is not
      receiver: pass && pass.team === team && pass.to != null ? m.players[pass.to].slot : null,
      inFlight: pass ? (pass.team === team ? 'me' : 'opp') : null,
      land: land ? { x: r2(d * land.x), z: r2(d * land.z), t: land.t } : null,
    },
    // x of the second-last opponent: a team-mate beyond it (and beyond the ball, in their half) is offside
    offsideLine: r2((m.tc[team].line ?? 105) - HL),
    setPiece: R ? {
      type: R.type, mine: R.team === team, takerId: R.team === team ? m.players[R.taker].slot : null,
      x: r2(d * R.x), z: r2(d * R.z), penalty: !!R.penalty, indirect: !!R.indirect,
    } : null,
    me, opp,
  };
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const isId = (v) => Number.isInteger(v) && v >= 0 && v <= 10;

function cleanOrder(o) {
  if (o == null || typeof o !== 'object') return 'order is not an object';
  const type = o.type;
  if (typeof type !== 'string' || !ORDER_TYPES.includes(type)) return `unknown order type ${JSON.stringify(type)?.slice(0, 40)}`;
  switch (type) {
    case 'auto': case 'holdShape': case 'chase': case 'shield': return { type };
    case 'moveTo':
      if (!num(o.x) || !num(o.z)) return 'moveTo needs finite x and z';
      return { type, x: clamp(o.x, -HL, HL), z: clamp(o.z, -HW, HW), sprint: !!o.sprint };
    case 'press':
      if (o.targetId != null && !isId(o.targetId)) return 'press targetId must be an opponent id 0..10';
      return { type, targetId: o.targetId ?? null };
    case 'mark':
      if (!isId(o.targetId)) return 'mark needs targetId (opponent id 0..10)';
      if (o.goalSide != null && !num(o.goalSide)) return 'mark goalSide must be a number';
      return { type, targetId: o.targetId, goalSide: clamp(o.goalSide ?? 1.8, 0.5, 12) };
    case 'pass': {
      if (!isId(o.toId)) return 'pass needs toId (team-mate id 0..10)';
      const kind = o.kind == null ? 'ground' : o.kind;
      if (!Object.hasOwn(PASS_KINDS, kind)) return `pass kind must be ground|through|lob (got ${JSON.stringify(kind)?.slice(0, 30)})`;
      if (o.power != null && !num(o.power)) return 'pass power must be a number 0..1';
      return { type, toId: o.toId, kind, power: o.power == null ? null : clamp(o.power, 0.05, 1) };
    }
    case 'shoot':
      if (o.aimZ != null && !num(o.aimZ)) return 'shoot aimZ must be a number';
      if (o.power != null && !num(o.power)) return 'shoot power must be a number 0..1';
      if (o.style != null && !Object.hasOwn(SHOT_STYLES, o.style)) return 'shoot style must be placed|driven|chip';
      return { type, aimZ: o.aimZ == null ? null : clamp(o.aimZ, -3.4, 3.4), power: o.power == null ? null : clamp(o.power, 0.05, 1), style: o.style ?? null };
    case 'dribble': {
      if (!num(o.dirX) || !num(o.dirZ)) return 'dribble needs finite dirX and dirZ';
      const l = Math.hypot(o.dirX, o.dirZ);
      if (l < 1e-6) return 'dribble direction is zero';
      return { type, dirX: o.dirX / l, dirZ: o.dirZ / l, sprint: !!o.sprint, skill: !!o.skill };
    }
    case 'clear':
      if ((o.dirX != null && !num(o.dirX)) || (o.dirZ != null && !num(o.dirZ))) return 'clear dirX/dirZ must be numbers';
      return { type, dirX: o.dirX ?? null, dirZ: o.dirZ ?? null };
  }
  return 'unknown order';
}

/**
 * Validate a brain's return value. Accepts {id: order, ...} or [{id, type, ...}, ...].
 * Never throws; anything unusable is reported in `invalid` and that player falls back to the built-in AI.
 */
export function validateOrders(raw) {
  const orders = new Array(11).fill(null), invalid = [];
  if (raw == null) return { orders, invalid };
  if (typeof raw !== 'object') { invalid.push({ id: null, reason: `decide() must return an object or array, got ${typeof raw}` }); return { orders, invalid }; }
  const put = (id, o) => {
    if (!isId(id)) { invalid.push({ id: null, reason: `bad player id ${String(id).slice(0, 20)}` }); return; }
    const c = cleanOrder(o);
    if (typeof c === 'string') invalid.push({ id, reason: c }); else orders[id] = c;
  };
  if (Array.isArray(raw)) { for (const o of raw.slice(0, 22)) put(o && typeof o === 'object' ? o.id : null, o); }
  else { let n = 0; for (const k of Object.keys(raw)) { if (++n > 22) break; put(/^\d+$/.test(k) ? +k : null, raw[k]); } }
  return { orders, invalid };
}

// ---------------------------------------------------------------- order -> engine command
const blank = () => ({ dx: 0, dz: 0, sprint: false, kick: null, tackle: 0, skill: false, human: false });

function go(p, cmd, tx, tz, urgent) {
  const dx = tx - p.x, dz = tz - p.z, dist = Math.hypot(dx, dz);
  if (dist < 0.35) { cmd.dx = 0; cmd.dz = 0; return dist; }
  const mag = clamp(dist / 2.2, 0, 1) * (urgent ? 1 : clamp(0.4 + dist / 30, 0.4, 0.85));
  cmd.dx = (dx / dist) * mag; cmd.dz = (dz / dist) * mag;
  cmd.sprint = urgent ? dist > 4 : dist > 22;
  return dist;
}

// Standing / sliding tackle timing (engine-side skill, same rules as the built-in defender).
function challenge(m, p, owner, cmd) {
  const b = m.ball;
  if (p.tackleCd > 0 || b.hold) return;
  if (owner.holdT < 0.3) return;
  const gap = hd(b, owner), dist = hd(p, owner), ballDist = hd(b, p);
  if (owner.protectT > 0 && gap < 0.85) return;
  if (dist > 4.3 && ballDist > 3.2) return;
  const goalSide = (p.x - owner.x) * m.dir[owner.team] >= -0.5;
  const reach = Math.hypot(b.x + (b.vx - p.vx) * 0.13 - p.x, b.z + (b.vz - p.vz) * 0.13 - p.z);
  const bodyBetween = dist + 0.22 < ballDist && distPointSeg(owner.x, owner.z, p.x, p.z, b.x, b.z) < (owner.shield ? 0.47 : 0.30);
  const intent = m.diff[p.team].tackle;
  if (!bodyBetween && (reach <= 1.7 || ballDist < 1.3)) {
    if (m.rand() < (gap > 0.8 ? 0.42 : goalSide ? 0.22 : 0.14) * intent) cmd.tackle = 1;
    return;
  }
  if (gap < 0.95 || reach > 3.1 || !goalSide || Math.hypot(p.vx, p.vz) < 2.5) return;
  const inOwnBox = m.dir[p.team] * p.x + HL < BOX_DEPTH && Math.abs(p.z) < BOX_HALF_W;
  if (m.rand() < (inOwnBox ? 0.018 : 0.052) * intent) cmd.tackle = 2;
}

// Close a carrier down: approach on his path, get goal-side, jockey, strike when the ball is exposed.
function contain(m, p, owner, cmd) {
  const b = m.ball, tc = m.tc[p.team];
  const dist = hd(p, owner), gap = hd(b, owner);
  const vx = tc.ownGoalX - owner.x, vz = -owner.z, l = Math.hypot(vx, vz) || 1;
  const closing = ((p.vx - owner.vx) * (owner.x - p.x) + (p.vz - owner.vz) * (owner.z - p.z)) / Math.max(dist, 0.1);
  const ospd = Math.hypot(owner.vx, owner.vz);
  const up = (x) => tc.d * x + HL;
  const goalSide = up(p.x) < up(owner.x) + 0.3;
  if (!goalSide && ospd > 3) {
    const lead = clamp(dist / 7, 0.15, 0.9);
    go(p, cmd, owner.x + owner.vx * lead + (vx / l) * 1.2, owner.z + owner.vz * lead + (vz / l) * 1.2, true);
  } else if (dist > 7 || (dist > 4 && closing < 5)) {
    const lead = clamp(dist / 9, 0.2, 1.0), off = Math.min(2, dist * 0.25);
    const target = gap > 1.25 ? b : owner;
    go(p, cmd, target.x + owner.vx * lead + (vx / l) * off, target.z + owner.vz * lead + (vz / l) * off, true);
  } else if (ospd > 4.2) {
    const cushion = clamp(dist * 0.55, 0.9, 1.8);
    const ballSide = gap > 0.8 && hd(p, b) < dist + 0.2 && hd(p, b) < 3;
    if (ballSide) go(p, cmd, b.x + b.vx * 0.12, b.z + b.vz * 0.12, true);
    else go(p, cmd, owner.x + owner.vx * 0.32 + (vx / l) * cushion, owner.z + owner.vz * 0.32 + (vz / l) * cushion, true);
  } else {
    const cushion = closing > 5 && dist > 2.5 ? 2.3 : 1.0;
    const exposed = clamp((gap - 0.45) / 1.2, 0, 1);
    const tx = owner.x + (vx / l) * (cushion - 0.6 * exposed), tz = owner.z + (vz / l) * (cushion - 0.6 * exposed);
    const ballSide = gap > 0.8 && hd(p, b) < dist + 0.2 && hd(p, b) < 4;
    if (ballSide) go(p, cmd, b.x + b.vx * 0.12, b.z + b.vz * 0.12, true);
    else go(p, cmd, tx + (b.x - owner.x + b.vx * 0.10) * exposed, tz + (b.z - owner.z + b.vz * 0.10) * exposed, dist > 2.4);
    cmd.jockey = !ballSide && (dist < 2.8 || closing > 5);
  }
  challenge(m, p, owner, cmd);
}

// Run to where this player can first meet a loose ball.
function chaseBall(m, p, cmd) {
  const b = m.ball;
  let tx = b.x + b.vx * 0.4, tz = b.z + b.vz * 0.4;
  if (m.traj) {
    let found = null;
    for (const s of m.traj) { if (s.y > 2.3) continue; if (Math.hypot(s.x - p.x, s.z - p.z) <= 7.4 * s.t + 0.3) { found = s; break; } }
    if (!found) found = m.traj[m.traj.length - 1];
    if (found) { tx = found.x; tz = found.z; }
  }
  go(p, cmd, clamp(tx, -HL - 0.5, HL + 0.5), clamp(tz, -HW - 0.5, HW + 0.5), true);
  const cl = Math.hypot(cmd.dx, cmd.dz);
  if (cl > 0.01 && cl < 1 && Math.hypot(b.vx, b.vz) > 1.5 && hd(p, b) > 0.8 && b.y < 1.2) { cmd.dx /= cl; cmd.dz /= cl; cmd.sprint = hd(p, b) > 1.8; }
}

function kickFromOrder(m, p, o, d, heldByKeeper) {
  const mates = (id) => { const q = m.players[p.team * 11 + id]; return q && !q.off && q.id !== p.id ? q : null; };
  if (o.type === 'pass') {
    const q = mates(o.toId);
    if (!q) return null;
    const D = hd(p, q);
    let kind = PASS_KINDS[o.kind];
    if (heldByKeeper && kind !== 'lob') kind = 'throw'; // from the hands: thrown / rolled out
    const power = o.power ?? (kind === 'lob' ? clamp(0.5 + D / 90, 0.5, 0.95) : clamp(0.35 + D / 60, 0.3, 0.95));
    return { kind, power, targetId: q.id, aim: o.kind === 'cross' ? { cross: true } : {} };
  }
  if (o.type === 'shoot') {
    if (heldByKeeper) return null;
    const aim = {};
    if (o.aimZ != null) aim.zt = d * o.aimZ;
    if (o.style) aim[SHOT_STYLES[o.style]] = true;
    return { kind: 'shoot', power: o.power ?? 0.75, aim };
  }
  if (o.type === 'clear') {
    if (heldByKeeper) return { kind: 'lob', power: 0.9, aim: { dx: d, dz: 0 } };
    const dx = o.dirX ?? 0.8, dz = o.dirZ ?? (d * p.z >= 0 ? 0.6 : -0.6), l = Math.hypot(dx, dz) || 1;
    return { kind: 'clear', power: 0.7, aim: { dx: (d * dx) / l, dz: (d * dz) / l } };
  }
  return null;
}

/**
 * Translate one validated order into an engine command for player p.
 * Returns null when the built-in AI should act (no order, order does not apply right now, engine-owned moment).
 */
export function orderToCommand(m, p, o) {
  if (!o || o.type === 'auto') return null;
  const b = m.ball, d = m.dir[p.team], tc = m.tc[p.team];
  const isKick = o.type === 'pass' || o.type === 'shoot' || o.type === 'clear';
  if (isSetPhase(m.phase)) {
    // Set pieces: the engine walks everybody into place; my taker's delivery may be chosen by the brain.
    const R = m.restart;
    if (!R || R.team !== p.team || R.taker !== p.id || !isKick || R.kicked) return null;
    const k = kickFromOrder(m, p, o, d, false);
    return k ? { setPieceKick: k } : null; // applied by the commander on top of the built-in taker routine
  }
  if (m.phase !== 'play') return null;
  const cmd = blank();
  const owner = b.owner != null ? m.players[b.owner] : null;
  if (p.role === 'GK') {
    if (p.state === 'hold') { // ball in hands: the brain may choose the distribution
      if (!isKick || p.stateT < 0.8) return null;
      cmd.kick = kickFromOrder(m, p, o, d, true);
      return cmd.kick ? cmd : null;
    }
    if (b.owner !== p.id) return null; // positioning, saves, claims: engine
  }
  if (p.state !== 'free') return null;
  const pass = b.pass && !b.pass.resolved && b.owner == null ? b.pass : null;
  if (pass && pass.team === p.team && pass.to === p.id) return null; // receiving: engine brings him onto the ball
  if (b.owner === p.id) {
    if (isKick) { cmd.kick = kickFromOrder(m, p, o, d, false); return cmd.kick ? cmd : null; }
    let dx, dz, sprint = false;
    if (o.type === 'dribble') { dx = d * o.dirX; dz = d * o.dirZ; sprint = o.sprint; if (o.skill && p.skillT <= 0) cmd.skill = true; }
    else if (o.type === 'moveTo') { const ex = d * o.x - p.x, ez = d * o.z - p.z, l = Math.hypot(ex, ez); if (l < 0.6) return cmd; dx = ex / l; dz = ez / l; sprint = o.sprint; }
    else if (o.type === 'shield') { cmd.shield = true; return cmd; }
    else return null;
    cmd.dx = dx; cmd.dz = dz; cmd.sprint = sprint && p.stamina > 0.15;
    const tx = b.x - p.x, tz = b.z - p.z, td = Math.hypot(tx, tz); // ball got away: fetch it first
    if (td > 1.1 && (tx * dx + tz * dz) / td < 0.3) { cmd.dx = tx / td; cmd.dz = tz / td; cmd.sprint = td > 2.5; }
    return cmd;
  }
  switch (o.type) {
    case 'moveTo': go(p, cmd, d * o.x, d * o.z, o.sprint); return cmd;
    case 'holdShape': { const a = anchor(m, p, tc); go(p, cmd, a.x, a.z, hd(p, a) > 14); return cmd; }
    case 'mark': {
      const q = m.players[(1 - p.team) * 11 + o.targetId];
      if (!q || q.off) return null;
      const vx = tc.ownGoalX - q.x, vz = -q.z, l = Math.hypot(vx, vz) || 1;
      const tx = q.x + q.vx * 0.3 + (vx / l) * o.goalSide, tz = q.z + q.vz * 0.3 + (vz / l) * o.goalSide;
      go(p, cmd, tx, tz, Math.hypot(tx - p.x, tz - p.z) > 3);
      return cmd;
    }
    case 'press': {
      const q = o.targetId != null ? m.players[(1 - p.team) * 11 + o.targetId] : owner && owner.team !== p.team ? owner : null;
      if (q && q.off) return null;
      if (q && b.owner === q.id) { if (q.role === 'GK' && q.state === 'hold') { go(p, cmd, q.x + d * -6, q.z, false); return cmd; } contain(m, p, q, cmd); return cmd; }
      if (q) { go(p, cmd, q.x + q.vx * 0.3, q.z + q.vz * 0.3, true); return cmd; } // close the named man down before he gets it
      if (!owner) { chaseBall(m, p, cmd); return cmd; }
      return null; // my own side has the ball: nothing to press
    }
    case 'chase':
      if (owner) { if (owner.team === p.team) return null; contain(m, p, owner, cmd); return cmd; }
      chaseBall(m, p, cmd); return cmd;
    case 'pass': case 'shoot': case 'clear': {
      // first-time strike of a loose ball within reach; otherwise the order simply does not apply yet
      if (owner || hd(b, p) > 1.7 || b.y > 1.2 || p.kickCd > 0) return null;
      cmd.kick = kickFromOrder(m, p, o, d, false);
      return cmd.kick ? cmd : null;
    }
  }
  return null;
}

/**
 * Build the per-team commander used by the ARENA HOOK in match.js.
 * getOrders() -> { orders: [11], tick } | null (latest validated orders of this team).
 * opts.fallback: 'builtin' (default: built-in AI plays any player without a usable order) | 'shape'
 * (outfield players without an order only hold their formation position).
 */
export function makeCommander(team, getOrders, opts = {}) {
  return function commander(m, p, builtin) {
    if (p.team !== team) return null;
    const cur = getOrders();
    let o = null;
    if (cur && (m.tick - cur.tick) / 60 <= LIMITS.staleSec) o = cur.orders[p.slot];
    let cmd = null;
    try { cmd = orderToCommand(m, p, o); } catch { cmd = null; }
    if (cmd && cmd.setPieceKick) { // taker: built-in approach and timing, brain's choice of delivery
      const base = builtin(m, p);
      if (base.kick) base.kick = cmd.setPieceKick;
      return base;
    }
    if (!cmd && opts.fallback === 'shape' && m.phase === 'play' && p.role !== 'GK' && p.state === 'free' && m.ball.owner !== p.id) {
      const pass = m.ball.pass;
      if (!(pass && !pass.resolved && pass.to === p.id)) return orderToCommand(m, p, { type: 'holdShape' });
    }
    return cmd;
  };
}
