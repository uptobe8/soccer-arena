// Per-team match data for the agents' analysis workspaces. Everything here is TEAM-RELATIVE and limited to what
// that team could legitimately observe: the same view its brain gets (positions of all players and the ball, my
// team always attacking +x), its OWN orders and brain versions, and match events with teams named "me"/"opp".
// Never the opponent's code, notes, orders, logs, intended receivers or sandbox incidents.
import { buildView } from '../../shared/brain_api.js';
import { clockOf } from './stats.js';

const EVENT_TYPES = new Set(['pass', 'shot', 'tackle', 'save', 'foul', 'goal', 'card', 'kick', 'deflect', 'whistle', 'substitution']);
const r2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : '');
const csvCell = (v) => { if (v == null) return ''; const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const csvRow = (arr) => arr.map(csvCell).join(',');

export const TRACKING_COLS = ['tick', 'time', 'clock', 'half', 'phase', 'possession', 'score_me', 'score_opp', 'entity', 'id', 'role', 'x', 'z', 'y', 'vx', 'vz', 'has_ball', 'state', 'stamina'];
export const ORDER_COLS = ['tick', 'clock', 'version', 'id', 'type', 'params'];
export const EVENT_COLS = ['tick', 'clock', 'half', 'type', 'team', 'player', 'other', 'detail', 'ball_x', 'ball_z'];

export class TeamData {
  constructor(team) {
    this.team = team;
    this.tracking = []; // csv lines
    this.orders = [];
    this.events = [];
    this.digests = []; // JSON lines
  }

  /** Called with the exact view object the team's brain receives (10 Hz). */
  onView(v) {
    const head = [v.tick, r2(v.time), r2(v.clock), v.half, v.phase, v.possession, v.score.me, v.score.opp];
    const b = v.ball;
    this.tracking.push(csvRow([...head, 'ball', '', '', b.x, b.z, b.y, b.vx, b.vz, '', '', '']));
    for (const p of v.me) this.tracking.push(csvRow([...head, 'me', p.id, p.role, p.x, p.z, '', p.vx, p.vz, p.hasBall ? 1 : 0, p.state, p.stamina]));
    for (const p of v.opp) this.tracking.push(csvRow([...head, 'opp', p.id, p.role, p.x, p.z, '', p.vx, p.vz, p.hasBall ? 1 : 0, p.state, p.stamina]));
  }

  onOrders(m, version, orders) {
    const clock = r2(clockOf(m));
    for (const [id, o] of Object.entries(orders || {})) {
      if (!o || typeof o !== 'object') continue;
      const { type, ...params } = o;
      this.orders.push(csvRow([m.tick, clock, version, id, type, JSON.stringify(params)]));
    }
  }

  /** A raw sim event, converted to this team's frame. */
  onEvent(m, e) {
    if (!e || !EVENT_TYPES.has(e.type)) return;
    const d = m.dir[this.team], P = m.players;
    const side = (t) => (t == null ? '' : t === this.team ? 'me' : 'opp');
    const who = (id) => (Number.isInteger(id) && P[id] ? `${side(P[id].team)}:${P[id].slot}` : '');
    let team = e.team;
    if (team == null && Number.isInteger(e.player) && P[e.player]) team = P[e.player].team;
    let detail = '';
    switch (e.type) {
      case 'pass': detail = `${e.kind || ''}${e.chip ? ' chip' : ''} speed=${r2(e.speed)}`; break;
      case 'shot': case 'kick': case 'deflect': detail = `${e.kind || ''} speed=${r2(e.speed)}`.trim(); break;
      case 'tackle': detail = `${e.success ? 'won' : 'missed'}${e.slide ? ' slide' : ''}`; break;
      case 'save': detail = `${e.kind || ''}${e.caught ? ' caught' : ''}`; break;
      case 'foul': detail = e.kind || ''; break;
      case 'goal': detail = `${e.ownGoal ? 'own goal ' : ''}${e.dist != null ? `dist=${e.dist}` : ''} score=${m.score[this.team]}-${m.score[1 - this.team]}`.trim(); break;
      case 'card': detail = e.color || ''; break;
      case 'whistle': detail = e.reason || ''; break;
      case 'substitution': detail = `out #${e.out} in #${e.in}`; break;
      default: break;
    }
    const player = who(e.type === 'goal' ? e.scorer : e.player);
    const other = who(e.type === 'pass' ? e.to : e.victim);
    this.events.push(csvRow([m.tick, r2(clockOf(m)), m.half, e.type, side(team), player, other, detail, r2(d * m.ball.x), r2(d * m.ball.z)]));
  }

  onDigest(digest) { this.digests.push(JSON.stringify(digest)); }
}

/** Attach both teams' data logs to a running arena match (server/arena/match.js). */
export function attachTeamData(arena) {
  const data = [new TeamData(0), new TeamData(1)];
  arena.teamData = data;
  return data;
}

export { buildView };
