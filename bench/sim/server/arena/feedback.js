// Feedback to arena agents: one compact digest with a stable shape (same keys every time, so prompts
// built from it cache and diff well). It contains the agent's OWN sandbox incidents and version history,
// shared match facts, and only aggregate positional information about the opponent — never the opponent's
// code, notes, logs or sandbox incidents.
import { cloneStats, deltaStats, summarise, shapeProfile, clockOf } from './stats.js';

const EVENT_LINES = 24;

function eventLine(e, team) {
  const who = (t) => (t === team ? 'WE' : 'THEY');
  const c = `${e.clock.toFixed(1)}'`;
  switch (e.type) {
    case 'goal': return `${c} GOAL ${who(e.team)}${e.ownGoal ? ' (own goal)' : ''} -> ${e.score[team]}-${e.score[1 - team]}`;
    case 'shot': return `${c} shot ${who(e.team)} ${e.dist}m xg ${e.xg} via ${e.how}${e.on ? ' on target' : ' off target'}`;
    case 'save': return `${c} save by ${who(e.team)} keeper`;
    case 'card': return `${c} ${e.color} card ${who(e.team)}`;
    case 'offside': return `${c} offside ${who(e.team)}`;
    case 'penalty': return `${c} penalty to ${who(e.team)}`;
    case 'halftime': return `${c} half-time`;
    case 'fulltime': return `${c} full-time`;
    case 'swap': return e.team === team ? `${c} WE deployed brain v${e.version}` : `${c} THEY deployed a new brain`;
    case 'rollback': return e.team === team ? `${c} OUR brain was auto-rolled back to v${e.to} (${e.reason})` : null;
    default: return null;
  }
}

// The opponent's shape, expressed in MY frame (I attack +x, so they attack -x).
function opponentProfile(s) {
  const p = shapeProfile(s), neg = (v) => (v == null ? null : -v);
  return {
    // rows: my own third, middle third, my attacking third; columns: my left (z<0), centre, my right. Percent of their outfield presence.
    heatPct: p.heatPct.slice().reverse().map((row) => row.slice().reverse()),
    avgXInPossession: neg(p.avgXInPossession), avgXOutOfPossession: neg(p.avgXOutOfPossession),
    backLineXOutOfPossession: neg(p.backLineXOutOfPossession), widthInPossession: p.widthInPossession, nearestPresserDistance: p.nearestPresserDistance,
  };
}

export function versionSummary(arena, team, v) {
  const end = v.statsAtEnd || arena.stats.cum;
  const win = [deltaStats(end[0], v.statsAtStart[0]), deltaStats(end[1], v.statsAtStart[1])];
  const s = summarise(win, team);
  return {
    version: v.n, source: v.source, liveFromMinute: v.liveAt.clock, liveToMinute: v.endedAt ? v.endedAt.clock : null,
    scoreAtSwap: `${v.liveAt.score[team]}-${v.liveAt.score[1 - team]}`, notes: (v.notes || '').slice(0, 200),
    whileLive: { playSeconds: s.playSeconds, goalsFor: s.me.goals, goalsAgainst: s.opp.goals, possessionPct: s.me.possessionPct, shots: s.me.shots, shotsAgainst: s.opp.shots, xg: s.me.xg, xgAgainst: s.opp.xg, passPct: s.me.passPct },
  };
}

/**
 * Digest for `team`. With mark=true (default) the "sinceLastDigest" window restarts after this call.
 */
export function buildDigest(arena, team, { mark = true } = {}) {
  const m = arena.m, T = arena.T[team], cum = arena.stats.cum;
  const now = [cloneStats(cum[0]), cloneStats(cum[1])];
  const base = T.digestMark || arena.zeroStats;
  const live = T.live;
  const sinceDigest = [deltaStats(now[0], base[0]), deltaStats(now[1], base[1])];
  const sinceSwap = [deltaStats(now[0], live.statsAtStart[0]), deltaStats(now[1], live.statsAtStart[1])];
  const inc = T.incidents, h = T.health;
  const digest = {
    match: {
      clock: +clockOf(m).toFixed(1), half: m.half, phase: m.phase, score: { me: m.score[team], opp: m.score[1 - team] },
      minutesLeft: +(90 - clockOf(m)).toFixed(1), realSecondsLeft: Math.round(arena.realSecondsLeft()),
    },
    brain: {
      version: live.n, liveSinceMinute: live.liveAt.clock, decisions: h.calls, msAvg: +h.msAvg.toFixed(2), msMax: +h.msMax.toFixed(1),
      budget: { avgMs: arena.limits.avgMs, hardMs: arena.limits.hardMs }, pendingSubmission: !!T.validating || !!T.pendingSwap,
    },
    sinceLastDigest: summarise(sinceDigest, team),
    sinceLastSwap: summarise(sinceSwap, team),
    wholeMatch: summarise(now, team),
    opponent: { sinceLastSwap: opponentProfile(sinceSwap[1 - team]), wholeMatch: opponentProfile(now[1 - team]) },
    events: arena.stats.log.map((e) => eventLine(e, team)).filter(Boolean).slice(-EVENT_LINES),
    incidents: { // since the current version went live
      errors: { count: inc.errors.count, example: inc.errors.example },
      timeouts: { count: inc.timeouts.count, example: inc.timeouts.example },
      invalidOrders: { count: inc.invalid.count, example: inc.invalid.example },
      skippedDecisions: inc.skipped.count, rollbacks: T.rollbacks,
      rejectedSubmissions: T.rejections.slice(-3),
      log: T.logs.slice(-8),
    },
    versions: T.versions.slice(-6).map((v) => versionSummary(arena, team, v)),
  };
  if (mark) T.digestMark = now;
  return digest;
}
