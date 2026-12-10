// Rules: restarts, goals, out of play, fouls, halves.
import { formationSlot } from './team.js';
import { HL, HW, BOX_DEPTH, BOX_HALF_W, PITCH } from './constants.js';
import { BALL_R } from './ball.js';
import { emit, giveCard } from './actions.js';
import { restartAnim } from './player.js';
import { prepareRestart, holdDistance } from './setpieces.js';
import { clearBuffer } from './control.js';

const GW = PITCH.goalWidth / 2, GH = PITCH.goalHeight;
const hd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export const MIN_DELAY = { kickoff: 1.3, throwin: 1.1, goalkick: 0.8, corner: 2.4, freekick: 1.8 };
// (pass 24, client presentation) the kick-off after a goal: the players are already set (they walked back during the goal pause /
// behind the replay), so the CPU taker plays it ~1 s after the set-up is on screen instead of ~1.6 s
export const KICKOFF_AFTER_GOAL_DELAY = 0.8;
export const THROWIN_SNAP = 7; // (pass 22) metres: a throw-in taker further than this from the ball is placed at it at the whistle
// where a throw-in taker stands: just behind the ball on the line, 0.9 m back from it on the side of his own goal
export function throwinSpot(m, team, x, z) {
  const gx = m.dir[team] * HL, ax = gx - x, az = -z, al = Math.hypot(ax, az) || 1;
  return { x: x - (ax / al) * 0.9, z: z - (az / al) * 0.9 };
}

function pickTaker(m, type, team, x, z, penalty) {
  const mine = m.players.filter((p) => p.team === team && !p.off);
  if (type === 'kickoff') return (mine.find((p) => p.slot === 9) || mine.find((p) => p.role === 'FW') || mine[0]).id;
  if (penalty) {
    const shooting = p => p.attributes?.shooting ?? p.skill * 100;
    return mine.reduce((best, p) => shooting(p) > shooting(best) ? p : best).id;
  }
  if (type === 'goalkick') {
    const keeper = mine.find(p => p.role === 'GK');
    if (keeper) return keeper.id;
  }
  let best = null, bd = 1e9;
  for (const p of mine) {
    if (p.role === 'GK') continue;
    if (type === 'freekick' && p.role === 'FW' && Math.abs(x) < HL - 30) continue;
    const d = Math.hypot(p.x - x, p.z - z) + (type === 'corner' && p.role === 'DF' ? 40 : 0);
    if (d < bd) { bd = d; best = p; }
  }
  return (best || mine[0]).id;
}

export function teleportFormation(m, kickTeam) {
  const act = m.players.filter((p) => !p.off);
  for (const p of act) {
    const d = m.dir[p.team];
    const [, bu, bv] = formationSlot(m, p);
    const u = Math.min(bu + (p.role === 'GK' ? 0 : 4), 50);
    let x = d * (u - HL), z = bv;
    if (p.team !== kickTeam && Math.hypot(x, z) < 11) x = -d * Math.sqrt(Math.max(0, 11 * 11 - z * z)) - d * 0.5; // outside the centre circle, own half
    p.x = x; p.z = z; p.vx = p.vz = 0; p.facing = d > 0 ? 0 : Math.PI;
    p.state = 'free'; p.stateT = 0; p.kick = null; p.tackleCd = 0; p.touchLock = 0; p.plan = null; p.dived = false;
    p.anim = p.role === 'GK' ? 'gk_idle' : 'idle'; p.animT = 0;
  }
  // kicking team: taker on the ball with a partner beside him
  const kd = m.dir[kickTeam];
  const mine = act.filter((p) => p.team === kickTeam);
  const taker = mine.find((p) => p.slot === 9) || mine.find((p) => p.role === 'FW');
  const partner = mine.find((p) => p.slot === 8 && p !== taker) || mine.find((p) => p.role === 'MF');
  if (taker) { taker.x = -kd * 0.9; taker.z = 0; }
  if (partner) { partner.x = -kd * 2.6; partner.z = -3.4; }
  // relax: nobody closer than 2 m to anybody else (taker/partner fixed), opponents stay out of the circle
  for (let it = 0; it < 12; it++) {
    for (let i = 0; i < act.length; i++) for (let j = i + 1; j < act.length; j++) {
      const a = act[i], b = act[j];
      const dx = b.x - a.x, dz = b.z - a.z, dd = Math.hypot(dx, dz);
      if (dd < 2.0) {
        const push = (2.0 - dd) / 2, nx = dd > 1e-3 ? dx / dd : 0, nz = dd > 1e-3 ? dz / dd : 1;
        const fa = a === taker || a === partner ? 0 : 1, fb = b === taker || b === partner ? 0 : 1;
        if (fa + fb === 0) continue;
        const tot = fa + fb;
        a.x -= nx * push * 2 * fa / tot; a.z -= nz * push * 2 * fa / tot; b.x += nx * push * 2 * fb / tot; b.z += nz * push * 2 * fb / tot;
      }
    }
    for (const p of act) if (p.team !== kickTeam) { const r = Math.hypot(p.x, p.z); if (r < 10.8) { const dd = p.team === 0 ? m.dir[0] : m.dir[1]; p.x = -dd * Math.max(Math.abs(p.x), 0) ; const rr = Math.hypot(p.x, p.z) || 1; if (rr < 10.8) { p.x = -dd * Math.sqrt(Math.max(0, 10.8 * 10.8 - p.z * p.z)); } } }
  }
}

export function beginRestart(m, type, team, x, z, opts = {}) {
  const b = m.ball;
  clearBuffer(m, 0); clearBuffer(m, 1);
  m.phase = type; m.phaseT = 0; m.pendingFoul = null;
  x = Math.max(-HL, Math.min(HL, x)); z = Math.max(-HW, Math.min(HW, z));
  b.x = x; b.y = BALL_R; b.z = z; b.vx = b.vy = b.vz = 0; b.spin = 0;
  b.owner = null; b.hold = false; b.inNet = false; b.pass = null; b.shot = null; b.kickKind = null; b.indirectFrom = null; b.sx = b.sz = 0;
  // release any keeper holding
  for (const p of m.players) { if (p.state === 'hold') { p.state = 'free'; } }
  if (type === 'kickoff') teleportFormation(m, team);
  const penalty = !!opts.penalty;
  const taker = pickTaker(m, type, team, x, z, penalty);
  m.restart = { type, team, x, z, taker, kicked: false, beginPlay: false, penalty, indirect: !!opts.indirect, minDelay: MIN_DELAY[type] };
  if (!opts.keepAdvantage) m.advantage = null;
  const tp = m.players[taker];
  if (type === 'kickoff') { tp.x = -m.dir[team] * 0.9; tp.z = 0; tp.facing = m.dir[team] > 0 ? 0 : Math.PI; }
  prepareRestart(m, m.restart);
  if (type === 'goalkick') { // top of the taker's run-up: 2.7 m behind the ball, 30 degrees off the line on the side of his striking foot (he walks there)
    const dd = m.dir[team], zs = (tp.foot || 1) * dd;
    m.restart.spot = { x: x - dd * 2.7 * 0.866, z: z - zs * 2.7 * 0.5 };
    for (const p of m.players) holdDistance(m, m.restart, p, true); // (pass 21) opponents are outside the penalty area from the whistle, as the defending side is on the 9.15 m arc at a free kick (they used to be eased out at 12 m/s and stood 1-5 m from the ball in the first second)
  }
  let snap = false;
  if (type === 'throwin') { // (pass 22) the taker is at the ball at once: a man more than THROWIN_SNAP m away is placed there (the
    // client fades the cut, `snap` on the whistle event); a nearer one sprints to it (he used to take 2-4 s, the ball alone at the line)
    const sp = throwinSpot(m, team, x, z);
    if (hd(tp, sp) > THROWIN_SNAP) { tp.x = sp.x; tp.z = sp.z; tp.vx = tp.vz = 0; tp.facing = Math.atan2(-Math.sign(z), 0); tp.state = 'free'; tp.stateT = 0; tp.kick = null; tp.anim = 'idle'; tp.animT = 0; snap = true; m.restart.snap = true; }
  }
  if (m.human[team]) m.controlled[team] = taker;
  b.lastTouchTeam = team;
  emit(m, { type: 'whistle', reason: type, team, ...(snap ? { snap: true } : {}) });
}

function goalScored(m, scoringTeam) {
  const b = m.ball;
  m.score[scoringTeam]++; m.advantage = null;
  m.phase = 'goal'; m.phaseT = 0; b.inNet = true; b.owner = null; b.hold = false;
  const own = b.lastTouchTeam !== scoringTeam;
  const scorer = b.lastTouch;
  m.goalInfo = { team: scoringTeam, scorer: own ? null : scorer, own };
  m.stats[scoringTeam].goals++;
  if (own) m.dbg['ownGoal' + (1 - scoringTeam)] = (m.dbg['ownGoal' + (1 - scoringTeam)] || 0) + 1; // (pass 21 diagnostics: own goals conceded by team 0 / 1)
  if (!own) { // (pass 21) every goal that is not an own goal is a shot on target (one from a ball that was not struck as a shot - a cross or a pass that goes in - is a shot as well)
    if (!(b.shot && b.shot.team === scoringTeam)) m.stats[scoringTeam].shots++;
    if (!(b.shot && b.shot.team === scoringTeam && b.shot.counted)) m.stats[scoringTeam].shotsOn++;
    if (b.shot) b.shot.counted = true;
  }

  emit(m, { type: 'goal', team: scoringTeam, scorer: m.goalInfo.scorer, ownGoal: own, dist: b.shot ? Math.round(b.shot.dist * 10) / 10 : undefined });
  emit(m, { type: 'whistle', reason: 'goal' });
  for (const p of m.players) { p.state = p.state === 'hold' ? 'free' : p.state; }
}

export function checkBallRules(m) {
  if (m.phase !== 'play') return;
  const b = m.ball;
  if (b.indirectFrom != null && b.lastTouch !== b.indirectFrom) b.indirectFrom = null;
  if (Math.abs(b.x) > HL && Math.abs(b.z) < GW && b.y < GH) {
    const side = Math.sign(b.x);
    const team = m.dir[0] === side ? 0 : 1;
    if (b.indirectFrom != null) {
      const defender = 1 - team;
      if (b.lastTouchTeam === defender) beginRestart(m, 'corner', team, side * (HL - 0.2), Math.sign(b.z || 1) * (HW - 0.2));
      else beginRestart(m, 'goalkick', defender, side * (HL - 5.5), 0);
      return;
    }
    goalScored(m, team);
    return;
  }
  if (b.hold) return;
  if (Math.abs(b.x) > HL) {
    const side = Math.sign(b.x);
    const defTeam = m.dir[0] === -side ? 0 : 1;
    if (m.stats && b.pass && !b.pass.resolved) b.pass.resolved = true;
    if (b.shot && b.shot.team !== defTeam) m.stats[b.shot.team].shotsOff = (m.stats[b.shot.team].shotsOff || 0) + 1;
    if (b.lastTouchTeam === defTeam) {
      beginRestart(m, 'corner', 1 - defTeam, side * (HL - 0.2), Math.sign(b.z || 1) * (HW - 0.2));
    } else {
      beginRestart(m, 'goalkick', defTeam, side * (HL - 5.5), (b.z > 0 ? 1 : -1) * 4.5 * 0);
    }
    return;
  }
  if (Math.abs(b.z) > HW) {
    if (b.pass && !b.pass.resolved) b.pass.resolved = true;
    const team = 1 - (b.lastTouchTeam ?? 0);
    beginRestart(m, 'throwin', team, Math.max(-HL + 1, Math.min(HL - 1, b.x)), Math.sign(b.z) * (HW - 0.1));
  }
}

export function callOffside(m, p) {
  const t = 1 - p.team;
  const x = Math.max(-HL + 1, Math.min(HL - 1, p.x)), z = Math.max(-HW + 1, Math.min(HW - 1, p.z));
  beginRestart(m, 'freekick', t, x, z, { indirect: true });
}

export function resolveFoul(m) {
  const f = m.pendingFoul; m.pendingFoul = null;
  if (!f || m.phase !== 'play') return;
  const v = f.victim, t = v.team, d = m.dir[t];
  const inBox = d * v.x > HL - BOX_DEPTH && Math.abs(v.z) < BOX_HALF_W;
  if (f.card) giveCard(m, f.by, f.card);
  // advantage: victim's side keeps the ball in an attacking position
  const b = m.ball;
  if (!inBox && !f.card && v.state !== 'fall' && b.owner === v.id && d * v.x > 5 && Math.hypot(v.vx, v.vz) > 2 && m.rand() < 0.6) {
    m.advantage = { team: t, x: f.x, z: f.z, t: 0, by: f.by.id };
    emit(m, { type: 'advantage', team: t });
    return;
  }
  // a pass struck as the passer was fouled and whistled back before anybody received it is not a pass attempt
  if (b.pass && !b.pass.resolved && b.pass.team === t && b.owner == null && m.stats[t].passes > 0) { b.pass.resolved = true; m.stats[t].passes--; if (b.pass.long) m.stats[t].longPasses--; if (b.pass.cross) m.stats[t].crosses--; }
  if (inBox) beginRestart(m, 'freekick', t, d * (HL - 11), 0, { penalty: true });
  else beginRestart(m, 'freekick', t, v.x, v.z);
  emit(m, { type: 'whistle', reason: inBox ? 'penalty' : 'foul', team: t });
}

function updateAdvantage(m, dt) {
  const a = m.advantage; if (!a) return;
  if (m.phase !== 'play') { m.advantage = null; return; }
  a.t += dt;
  const b = m.ball, o = b.owner != null ? m.players[b.owner] : null;
  if ((o && o.team !== a.team) || (!o && b.lastTouchTeam !== a.team)) {
    m.advantage = null;
    beginRestart(m, 'freekick', a.team, a.x, a.z);
    emit(m, { type: 'whistle', reason: 'foul', team: a.team });
  } else if (a.t > 4) m.advantage = null;
}

export function updatePhaseFlow(m, dt) {
  updateAdvantage(m, dt);
  if (m.restart && m.restart.beginPlay) { m.phase = 'play'; m.phaseT = 0; m.restart = null; return; }
  if (m.phase === 'goal' && m.phaseT > m.opts.goalPauseSec) {
    beginRestart(m, 'kickoff', 1 - m.goalInfo.team, 0, 0);
    m.restart.minDelay = KICKOFF_AFTER_GOAL_DELAY;
  } else if (m.phase === 'halftime' && m.phaseT > m.opts.halftimeSec) {
    m.half = 2; m.halfT = 0; m.dir = [-1, 1];
    beginRestart(m, 'kickoff', 1, 0, 0);
  }
  // restart watchdog: human taker idle too long -> AI takes it
  if (m.restart && restartIdle(m) > restartIdleLimit(m)) m.restart.humanTimeout = true;
}

// (pass 23) How long the human taker may leave a restart untouched before his AI takes it. A corner / free kick waited 9 s from the
// last aim input (plus the run-up: ~10 s of nothing when the user pressed nothing); on assisted controls it is now 4 s (a penalty
// keeps 9 s), a throw-in / goal kick 4.5 s from the whistle (was 6 s). Semi / manual keep the old limits.
export function restartIdleLimit(m) {
  const r = m.restart, assisted = m.opts.assist === 'assisted';
  if (r.type === 'kickoff') return 2.5;
  if (r.aim) return assisted && !r.penalty ? 4 : 9;
  return assisted ? 4.5 : 6;
}
export function restartIdle(m) { return m.restart.aim ? m.time - m.restart.lastInput : m.phaseT; }

export function checkTime(m) {
  if (m.phase === 'goal' || m.phase === 'halftime' || m.phase === 'fulltime' || m.phase === 'kickoff') return;
  if (m.halfT < m.halfLen) return;
  emit(m, { type: 'whistle', reason: m.half === 1 ? 'halftime' : 'fulltime' });
  m.ball.owner = null; m.ball.hold = false;
  for (const p of m.players) { if (p.state === 'hold') p.state = 'free'; }
  m.restart = null;
  if (m.half === 1) { m.phase = 'halftime'; m.phaseT = 0; }
  else {
    m.phase = 'fulltime'; m.phaseT = 0;
  }
}
