// Arena match statistics: flat cumulative counters per team (so any window is a simple subtraction),
// plus a compact structured event log. Fed once per sim tick by the match runner.
import { HL } from '../../shared/constants.js';

const SET = new Set(['kickoff', 'throwin', 'goalkick', 'corner', 'freekick']);
export const CONCEDED_KINDS = ['through', 'cross', 'counter', 'setPiece', 'longBall', 'openPlay'];

const zero = () => {
  const o = { playTicks: 0, possTicks: 0, attHalfTicks: 0, finalThirdTicks: 0, passes: 0, passesOk: 0, shots: 0, shotsOn: 0, xg: 0, goals: 0, tackles: 0, fouls: 0, offsides: 0, saves: 0, crosses: 0, longPasses: 0,
    turnOwn: 0, turnMid: 0, turnFinal: 0, samples: 0, sampIn: 0, sampOut: 0, cxIn: 0, cxOut: 0, lineOut: 0, widthIn: 0, pressN: 0, pressDist: 0 };
  for (const k of CONCEDED_KINDS) o['conc_' + k] = 0; // shots conceded, by how the chance was made
  for (let i = 0; i < 9; i++) o['heat' + i] = 0; // outfield presence: 3 thirds (own->attacking) x 3 channels (left, centre, right)
  return o;
};
export const cloneStats = (s) => ({ ...s });
export function deltaStats(a, b) { const o = {}; for (const k in a) o[k] = a[k] - (b ? b[k] || 0 : 0); return o; }

export class MatchStats {
  constructor() {
    this.cum = [zero(), zero()];
    this.log = []; // {clock, type, team, ...}
    this.lastOwnerTeam = null; this.wonAt = [null, null]; this.lastPass = [null, null]; this.lastRestart = null; this.prevPhase = null;
    this.pendingShot = null;
  }

  note(m, entry) { this.log.push({ clock: +clockOf(m).toFixed(1), ...entry }); if (this.log.length > 400) this.log.shift(); }

  tick(m, events) {
    const b = m.ball, play = m.phase === 'play';
    if (m.phase !== this.prevPhase) {
      if (SET.has(m.phase) && m.restart) this.lastRestart = { type: m.restart.penalty ? 'penalty' : m.restart.type, team: m.restart.team, t: m.time };
      if (m.phase === 'halftime') this.note(m, { type: 'halftime' });
      if (m.phase === 'fulltime') this.note(m, { type: 'fulltime' });
      this.prevPhase = m.phase;
    }
    if (SET.has(m.phase) && this.lastRestart) this.lastRestart.t = m.time; // "time since the restart was taken"
    const owner = b.owner != null ? m.players[b.owner] : null;
    if (play) {
      for (let t = 0; t < 2; t++) {
        const c = this.cum[t], bx = m.dir[t] * b.x;
        c.playTicks++;
        if (owner && owner.team === t) c.possTicks++;
        if (bx > 0) c.attHalfTicks++;
        if (bx > 17.5) c.finalThirdTicks++;
      }
      if (owner && owner.team !== this.lastOwnerTeam) {
        const t = owner.team, prev = this.lastOwnerTeam;
        if (prev != null) { // turnover by `prev`, located from prev's point of view
          const x = m.dir[prev] * b.x, c = this.cum[prev];
          if (x < -17.5) c.turnOwn++; else if (x < 17.5) c.turnMid++; else c.turnFinal++;
        }
        this.wonAt[t] = { t: m.time, x: m.dir[t] * b.x };
        this.lastOwnerTeam = t;
      }
      if (m.tick % 6 === 0) this.sample(m, owner);
    }
    for (let t = 0; t < 2; t++) { // engine-kept counters
      const s = m.stats[t], c = this.cum[t];
      c.passes = s.passes; c.passesOk = s.passesOk; c.shots = s.shots; c.shotsOn = s.shotsOn; c.goals = m.score[t];
      c.tackles = s.tackles; c.fouls = s.fouls; c.offsides = s.offsides; c.saves = s.saves; c.crosses = s.crosses; c.longPasses = s.longPasses;
    }
    for (const e of events) this.event(m, e);
  }

  sample(m, owner) {
    for (let t = 0; t < 2; t++) {
      const c = this.cum[t], d = m.dir[t], has = owner ? owner.team === t : null;
      let sx = 0, n = 0, zmin = 99, zmax = -99; const xs = [];
      for (const p of m.players) {
        if (p.team !== t || p.off || p.role === 'GK') continue;
        const x = d * p.x, z = d * p.z;
        sx += x; n++; xs.push(x); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z);
        c['heat' + ((x < -17.5 ? 0 : x < 17.5 ? 1 : 2) * 3 + (z < -11 ? 0 : z > 11 ? 2 : 1))]++;
      }
      if (!n) continue;
      c.samples += n;
      if (has === true) { c.sampIn++; c.cxIn += sx / n; c.widthIn += zmax - zmin; }
      if (has === false) {
        xs.sort((a, b2) => a - b2);
        c.sampOut++; c.cxOut += sx / n; c.lineOut += (xs[0] + xs[1] + (xs[2] ?? xs[1]) + (xs[3] ?? xs[1])) / 4;
        let near = 99; for (const p of m.players) if (p.team === t && !p.off && p.role !== 'GK') near = Math.min(near, Math.hypot(p.x - owner.x, p.z - owner.z));
        c.pressN++; c.pressDist += Math.min(near, 30);
      }
    }
  }

  event(m, e) {
    const t = e.team;
    switch (e.type) {
      case 'pass': if (t === 0 || t === 1) this.lastPass[t] = { kind: e.kind, cross: !!m.ball.pass?.cross, long: !!m.ball.pass?.long, t: m.time }; break;
      case 'shot': {
        const p = m.players[e.player]; if (!p) break;
        const gx = m.dir[t] * HL, dx = Math.abs(gx - p.x), dist = Math.hypot(dx, p.z);
        const ang = Math.abs(Math.atan2(3.66 - p.z, Math.max(dx, 0.3)) - Math.atan2(-3.66 - p.z, Math.max(dx, 0.3)));
        const xg = Math.min(0.9, Math.max(0.01, 0.5 * ang * Math.exp(-dist / 18)));
        const lp = this.lastPass[t], lr = this.lastRestart, won = this.wonAt[t];
        let how = 'openPlay';
        if (lr && lr.team === t && lr.type !== 'kickoff' && lr.type !== 'goalkick' && m.time - lr.t < 7) how = 'setPiece';
        else if (lp && m.time - lp.t < 6 && lp.kind === 'through') how = 'through';
        else if (lp && m.time - lp.t < 6 && lp.cross) how = 'cross';
        else if (won && m.time - won.t < 9 && won.x < 0) how = 'counter';
        else if (lp && m.time - lp.t < 6 && lp.long) how = 'longBall';
        this.cum[t].xg += xg; this.cum[1 - t]['conc_' + how]++;
        this.note(m, { type: 'shot', team: t, dist: Math.round(dist), xg: +xg.toFixed(2), how, on: !!m.ball.shot?.on });
        break;
      }
      case 'goal': this.note(m, { type: 'goal', team: t, score: [...m.score], ownGoal: !!e.ownGoal }); break;
      case 'save': this.note(m, { type: 'save', team: t }); break;
      case 'card': this.note(m, { type: 'card', team: t, color: e.color }); break;
      case 'whistle':
        if (e.reason === 'offside') this.note(m, { type: 'offside', team: t });
        else if (e.reason === 'penalty') this.note(m, { type: 'penalty', team: t });
        break;
    }
  }
}

export function clockOf(m) {
  return m.phase === 'fulltime' ? 90 : m.phase === 'halftime' ? 45 : Math.min(90, (m.half - 1) * 45 + (45 * Math.min(m.halfT, m.halfLen)) / m.halfLen);
}

const pct = (a, b) => (b > 0 ? Math.round((100 * a) / b) : 0);
const r1 = (v) => Math.round(v * 10) / 10;

/** Readable summary of a stats window for `team` (mine/theirs = cumulative or delta objects per team). */
export function summarise(win, team) {
  const a = win[team], o = win[1 - team];
  const side = (s, other) => ({
    possessionPct: pct(s.possTicks, s.possTicks + other.possTicks), territoryPct: pct(s.attHalfTicks, s.playTicks), finalThirdPct: pct(s.finalThirdTicks, s.playTicks),
    passes: s.passes, passPct: pct(s.passesOk, s.passes), shots: s.shots, onTarget: s.shotsOn, xg: +s.xg.toFixed(2), goals: s.goals,
    tacklesWon: s.tackles, fouls: s.fouls, offsides: s.offsides, crosses: s.crosses, longPasses: s.longPasses,
    turnovers: { ownThird: s.turnOwn, middle: s.turnMid, finalThird: s.turnFinal },
  });
  const conceded = {}; for (const k of CONCEDED_KINDS) conceded[k] = a['conc_' + k];
  const created = {}; for (const k of CONCEDED_KINDS) created[k] = o['conc_' + k];
  return { playSeconds: Math.round(a.playTicks / 60), me: side(a, o), opp: side(o, a), shotsConcededBy: conceded, shotsCreatedBy: created };
}

/** How a team has been positioned (aggregates only): used to describe the OPPONENT to an agent. */
export function shapeProfile(s) {
  const heat = []; for (let i = 0; i < 9; i++) heat.push(pct(s['heat' + i], s.samples));
  return {
    // rows: their own third, middle third, attacking third; columns: their left, centre, right (percent of outfield presence)
    heatPct: [heat.slice(0, 3), heat.slice(3, 6), heat.slice(6, 9)],
    avgXInPossession: s.sampIn ? r1(s.cxIn / s.sampIn) : null, avgXOutOfPossession: s.sampOut ? r1(s.cxOut / s.sampOut) : null,
    backLineXOutOfPossession: s.sampOut ? r1(s.lineOut / s.sampOut) : null, widthInPossession: s.sampIn ? r1(s.widthIn / s.sampIn) : null,
    nearestPresserDistance: s.pressN ? r1(s.pressDist / s.pressN) : null,
  };
}
