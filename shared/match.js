// Match orchestration: state, human control, per-player state machine, snapshot.
import { initTeams, applySubstitutions, formationSlot } from './team.js';
import { PITCH, DT, KICK_CONTACT_DELAY, HL, HW, BOX_DEPTH, BOX_HALF_W } from './constants.js';
import { createBall, stepBallPhysics, BALL_R } from './ball.js';
import { createPlayers, locomote, chooseLocoAnim, separatePlayers, setAnim, restartAnim } from './player.js';
import { makeRng, clamp, angDiff, r2, r3 } from './util.js';
import { aiCommand, computeTeamCtx, receiveAssist } from './ai.js';
import { startKick, resolveKick, startTackle, tackleContact, shoulderContact, updateContacts, isSetPhase, emit, startHeader, headBall } from './actions.js';
import { humanCommand, gkHumanCmd, applyBuffer, clearBuffer, updateHud, humanAssists, ballLanding } from './control.js';
import { restartCommand, steerRestart, restartSnapshot, holdDistance } from './setpieces.js';
import { beginRestart, checkBallRules, resolveFoul, updatePhaseFlow, checkTime, restartIdle, restartIdleLimit } from './rules.js';

const newStats = () => ({ goals: 0, shots: 0, shotsOn: 0, shotsOff: 0, passes: 0, passesOk: 0, tackles: 0, fouls: 0, saves: 0, offsides: 0, yellows: 0, reds: 0, longPasses: 0, longOk: 0, crosses: 0, lineClears: 0 });

// CPU difficulty: speed, decision tempo, pressing/tackle intensity, reaction to passes, kick error, keeper quality
export const DIFFICULTY = {
  // grace: seconds a carrier is left alone after receiving; engage: range (m) at which the mid block
  // sends a man to the carrier; mark/markD: how tightly (weight, metres goal-side) opponents are marked;
  // tackleH / reactH (optional): tackle intent and pass-reaction factor used instead of tackle / react against a human side
  // stale: 0 (optional) - a 'direct' side does not force the ball forward / shoot on sight as a move gets older (pass 18: on
  // normal that rule only produced 25 m shots the keeper saves)
  easy: { direct: 1, risk: 1.2, speed: 0.83, think: 2.3, tackle: 0.35, react: 2.6, err: 2.3, gk: 0.55, press2: 0, grace: 1.5, engage: 6, block: 26, mark: 0.3, markD: 4.5 },
  normal: { direct: 1, stale: 0, speed: 0.97, think: 1.15, tackle: 0.65, react: 1.4, err: 1.2, risk: 0.2, gk: 0.95, press2: 0, grace: 0.9, engage: 10, block: 34, mark: 0.58, markD: 2.7, tackleH: 0.85, reactH: 1.15 },
  hard: { speed: 1.0, think: 1.0, tackle: 1.0, react: 1.0, err: 1.0, gk: 1.0, press2: 1, grace: 0.3, engage: 14, block: 40, mark: 0.65, markD: 2.2 },
  legend: { speed: 1.04, think: 0.8, tackle: 1.1, react: 0.7, err: 0.75, gk: 1.12, press2: 1, grace: 0.25, engage: 14, block: 40, mark: 0.66, markD: 2.2 },
};

export function createMatch(opts = {}) {
  const o = {
    halfLengthSec: 180, humanTeams: [0], seed: (Math.random() * 2 ** 31) | 0,
    goalPauseSec: 7.2, halftimeSec: 8, assist: 'assisted', ...opts,
  };
  const rand = makeRng(o.seed);
  const m = {
    opts: o, rand, time: 0, tick: 0, phase: 'kickoff', phaseT: 0, half: 1, halfT: 0, halfLen: o.halfLengthSec,
    score: [0, 0], dir: [1, -1], ball: createBall(), players: createPlayers(rand), events: [],
    human: [o.humanTeams.includes(0), o.humanTeams.includes(1)],
    controlled: [null, null], switchCd: [0, 0], manualT: [0, 0], autoLock: [0, 0],
    buf: [{ kick: null, tackle: 0, t: 0 }, { kick: null, tackle: 0, t: 0 }], hud: { passTarget: [null, null] }, pressReq: [false, false], rushT: [0, 0], recvLock: [null, null],
    directives: [o.directives?.[0] || null, o.directives?.[1] || null], // optional coaching directives, see agent_api.js
    dbg: {}, restart: null, stats: [newStats(), newStats()], tc: [{}, {}], traj: null, pendingFoul: null, goalInfo: null,
  };
  m.evSink = { push: (e) => emit(m, e) };
  { // per-team CPU difficulty (human sides' AI team-mates play at 'hard' baseline)
    const lvl = DIFFICULTY[o.difficulty] || DIFFICULTY.normal;
    // The user's AI team-mates play at 'hard', except that on 'normal' they defend a little less tightly
    // so the CPU can build attacks and the match is a contest rather than a walkover.
    const mates0 = o.difficulty === 'normal' ? { ...DIFFICULTY.hard, tackle: 0.7, mark: 0.48, markD: 3.4, grace: 0.9, react: 1.4, engage: 9, block: 32 } : DIFFICULTY.hard;
    // (pass 27) the user's keeper is never worse than the CPU's on the same shot (he played at 'hard', 1.0, so on 'legend' the CPU
    // keeper, 1.12, was the better one) and on Assisted a shade better (+0.04 - the save and catch odds saturate at ~1.05)
    const mates = { ...mates0, gk: Math.max(mates0.gk, lvl.gk) + (o.assist === 'assisted' ? 0.04 : 0) };
    // grace / engage / block / mark are how much room a HUMAN opponent is given. With no human in the match (CPU v CPU,
    // spectated or arena matches) both sides close down and mark as footballers do, at their own level otherwise.
    const cpuOnly = !m.human[0] && !m.human[1];
    const lvl2 = cpuOnly ? { ...lvl, grace: Math.min(lvl.grace, 0.45), engage: Math.max(lvl.engage, 11), block: Math.max(lvl.block, 36), mark: Math.max(lvl.mark, 0.58), markD: Math.min(lvl.markD, 2.8) }
      : { ...lvl, tackle: lvl.tackleH ?? lvl.tackle, react: lvl.reactH ?? lvl.react };
    m.diff = [0, 1].map((t) => (m.human[t] ? mates : lvl2));
    initTeams(m, o.roster, o.tactics);
  }
  beginRestart(m, 'kickoff', 0, 0, 0);
  return m;
}

const hdist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function updateControl(m, t, inp, dt) {
  const b = m.ball, ps = m.players;
  m.switchCd[t] -= dt; m.manualT[t] -= dt;
  m.pressReq[t] = !!(inp && inp.teamPress);
  m.rushT[t] = inp && inp.rushKeeper ? m.rushT[t] + dt : 0;
  if (inp && inp.callShort && m.phase === 'play' && m.ball.owner != null && m.players[m.ball.owner].team === t) {
    const ow = m.players[m.ball.owner];
    let bp = null, bd = 1e9;
    for (const q of m.players) { if (q.team !== t || q.off || q.id === ow.id || q.role === 'GK' || q.id === m.controlled[t]) continue; const d = hdist(q, ow); if (d < bd) { bd = d; bp = q; } }
    if (bp) bp.callUntil = m.time + 2.2;
  }
  const owner = b.owner != null ? ps[b.owner] : null;
  const R = m.restart;
  if (isSetPhase(m.phase) && R) {
    if (R.team === t) { m.controlled[t] = R.taker; return; }
    if (R.penalty) { m.controlled[t] = t * 11; return; }
    if (R.wall?.length) { m.controlled[t] = R.wall[Math.floor(R.wall.length / 2)]; return; }
  }
  else if (m.phase === 'play') {
    if (owner && owner.team === t && owner.role !== 'GK') m.controlled[t] = owner.id;
    if (!m.recvLock[t] || owner || !b.pass || b.pass.resolved || b.pass.to !== m.recvLock[t].id || m.time > m.recvLock[t].until) m.recvLock[t] = null;
  }
  const cands = ps.filter((p) => p.team === t && p.role !== 'GK' && !p.off);
  let cur = m.controlled[t] != null ? ps[m.controlled[t]] : null;
  if (!cur || cur.role === 'GK' || cur.off) {
    cur = cands.reduce((a, c) => (hdist(c, b) < hdist(a, b) ? c : a));
    m.controlled[t] = cur.id;
  }
  const busy = (c) => c.state === 'tackle' || c.state === 'slide' || c.state === 'kick' || c.state === 'fall' || c.state === 'header';
  if (m.phase === 'play' && !(owner && owner.team === t) && !m.recvLock[t] && m.manualT[t] <= 0 && m.time >= m.autoLock[t] && m.tick % 10 === 0 && !busy(cur)) {
    // Where the ball can be met: the team's computed interception point when one exists soon,
    // otherwise just ahead of the ball / the opposing carrier.
    const ct = m.tc[t].chaseT;
    const tp = ct && !owner && ct.t < 3.5 ? ct : owner ? { x: owner.x + owner.vx * 0.4, z: owner.z + owner.vz * 0.4 } : { x: b.x + b.vx * 0.5, z: b.z + b.vz * 0.5 };
    const ownGX = -m.dir[t] * HL;
    const score = (c) => { const d = Math.hypot(c.x - tp.x, c.z - tp.z); const goalSide = Math.abs(c.x - ownGX) < Math.abs(tp.x - ownGX) ? -2.5 : 1.5; return d + goalSide; };
    let best = null, bs = 1e9;
    for (const c of cands) { if (busy(c)) continue; const s = score(c); if (s < bs) { bs = s; best = c; } }
    // Switch only when the current player cannot affect play and somebody is clearly better placed;
    // never while the user is steering at the ball with a real chance of getting there.
    const dCur = Math.hypot(cur.x - tp.x, cur.z - tp.z), dNew = best ? Math.hypot(best.x - tp.x, best.z - tp.z) : 1e9;
    const sx = inp ? +inp.moveX || 0 : 0, sz = inp ? +inp.moveZ || 0 : 0, sm = Math.hypot(sx, sz);
    const steering = sm > 0.3 && dCur < 13 && (sx * (tp.x - cur.x) + sz * (tp.z - cur.z)) / (sm * (dCur || 1)) > 0.45;
    if (best && best.id !== cur.id && !steering && dCur > 6.5 && dCur - dNew > 4 && score(cur) - bs > 4) { m.controlled[t] = best.id; m.autoLock[t] = m.time + 1.5; }
  }
  if (inp && inp.switchPlayer && m.switchCd[t] <= 0 && (m.phase === 'play') && !busy(cur)) {
    const hasAim = inp.aimX !== undefined || inp.aimZ !== undefined;
    const mx = hasAim ? +inp.aimX || 0 : +inp.moveX || 0, mz = hasAim ? +inp.aimZ || 0 : +inp.moveZ || 0, mg = Math.hypot(mx, mz);
    let best = null, bs = 1e9;
    for (const c of cands) {
      if (c.id === cur.id) continue;
      let s = hdist(c, b);
      if (mg > 0.4) {
        const dx = c.x - cur.x, dz = c.z - cur.z, D = Math.hypot(dx, dz) || 1;
        const cos = (dx * mx + dz * mz) / (D * mg);
        if (cos < 0.3 || D > 30) continue;
        s = D * (2 - cos);
      }
      if (s < bs) { bs = s; best = c; }
    }
    if (best) { m.controlled[t] = best.id; m.switchCd[t] = 0.25; m.manualT[t] = 2.0; m.recvLock[t] = null; }
  }
}

const skillTiming = {
  stepover: { anim: 'stepover', contact: .34, duration: .53, cooldown: .85 },
  roll: { anim: 'sole_roll', contact: .13, duration: .44, cooldown: .68 },
  dragback: { anim: 'dragback', contact: .14, duration: .48, cooldown: .75 },
  cut: { anim: 'body_feint', contact: 0, duration: .34, cooldown: 1 },
};

function startSkillPose(m, p, kind, dx, dz) {
  const timing = skillTiming[kind], b = m.ball;
  const lateral = (b.z - p.z) * Math.cos(p.facing) - (b.x - p.x) * Math.sin(p.facing);
  const exitSide = dz * Math.cos(p.facing) - dx * Math.sin(p.facing);
  let side = Math.abs(lateral) > .12 ? Math.sign(lateral) : p.foot;
  if (Math.abs(lateral) <= .12 && Math.abs(exitSide) > .5) side = kind === 'roll' ? -Math.sign(exitSide) : Math.sign(exitSide);
  p.skillMove = { ...timing, kind, dx, dz, foot: side > 0 ? 'R' : 'L', at: m.time, touched: timing.contact === 0 };
  p.skillCd = timing.cooldown;
  if (timing.contact > 0) {
    p.slowT = Math.max(p.slowT, m.time + timing.contact);
    p.vx *= .60; p.vz *= .60;
  }
}

function advanceSkill(m, p) {
  const move = p.skillMove;
  if (!move) return;
  const age = m.time - move.at, b = m.ball;
  if (m.phase !== 'play' || p.state !== 'free' || b.owner !== p.id || age >= move.duration) {
    p.skillMove = null; return;
  }
  if (move.touched || age < move.contact) return;
  move.touched = true;
  if (hdist(b, p) > 1.12 || b.y > .40) { p.skillMove = null; return; }
  const { dx, dz, kind } = move;
  if (kind === 'dragback') {
    b.vx = dx * 2.4; b.vz = dz * 2.4;
    p.turnLock = m.time + .12;
  } else if (kind === 'roll') {
    b.vx = p.vx * .5 + dx * 2.8; b.vz = p.vz * .5 + dz * 2.8;
    p.protectT = .16;
  } else {
    const outside = move.foot === 'R' ? 1 : -1;
    b.vx = p.vx + dx * 2.7 - dz * outside * 1.35;
    b.vz = p.vz + dz * 2.7 + dx * outside * 1.35;
    p.vx += dx * .75; p.vz += dz * .75; p.protectT = .12;
  }
  p.touchCd = .23; p.touchAge = p.touchDist = 0;
  emit(m, { type: 'touch', player: p.id, kind, foot: move.foot });
}

function updatePlayer(m, p, cmd, dt) {
  const b = m.ball;
  advanceSkill(m, p);
  p.stateT += dt;
  p.touchLock = Math.max(0, p.touchLock - dt); p.touchCd = Math.max(0, p.touchCd - dt);
  p.protectT = Math.max(0, p.protectT - dt); p.skillT = Math.max(0, p.skillT - dt);
  p.tackleCd = Math.max(0, p.tackleCd - dt); p.thinkT -= dt; p.recv = Math.max(0, p.recv - dt);
  p.kickCd = Math.max(0, (p.kickCd || 0) - dt); p.skillCd = Math.max(0, p.skillCd - dt);
  const f = { x: Math.cos(p.facing), z: Math.sin(p.facing) };
  switch (p.state) {
    case 'free': {
      const owns = b.owner === p.id;
      p.jockey = false; p.shield = false; p.shieldThreat = null;
      if (cmd.kick) {
        if (cmd.human && !owns && b.owner == null && b.y > 1.4 && b.y < 2.48 && hdist(b, p) < 1.2 && p.touchLock <= 0) {
          const intent = cmd.kick.kind === 'shoot' ? 'shoot' : 'pass';
          if (b.y <= 1.94 && hdist(b, p) < 0.65) headBall(m, p, intent);
          else startHeader(p, intent);
          cmd.kickDone = true; break;
        }
        if (!startKick(m, p, cmd.kick.kind, cmd.kick.power, { ...cmd.kick.aim, targetId: cmd.kick.targetId })) { p.thinkT = 0.05; }
        else { cmd.kickDone = true; locomote(p, 0, 0, false, dt, { noTurn: true }); break; }
      }
      if (cmd.tackle && !owns && startTackle(m, p, cmd.tackle === 2)) { cmd.tackleDone = true; break; }
      let cap = (owns ? 0.92 : 1) * (p.recv > 0 ? 0.75 : 1), noTurn = false, fast = false;
      if (cmd.human && m.opts.assist === 'assisted') cap *= 1.04; // the player you control gets a slight edge
      if (p.slowT > m.time) cap *= 0.45;
      if (p.turnLock > m.time) cap *= 0.4;
      if (p.stunT > 0) { cap *= 0.2; p.stunT -= dt; }
      if (cmd.skill && owns && p.skillCd <= 0 && p.stamina > 0.1 && hdist(p, b) <= 1.35 && b.y < .45) {
        p.stamina -= 0.04;
        const moveX = cmd.skillX ?? cmd.dx, moveZ = cmd.skillZ ?? cmd.dz;
        const sl = Math.hypot(moveX, moveZ), spd0 = Math.hypot(p.vx, p.vz);
        let kind, timedTouch = false;
        if (sl > 0.1) {
          const sx = moveX / sl, sz = moveZ / sl;
          const forward = sx * f.x + sz * f.z;
          if (forward < -0.55 && spd0 < 6) {
            // Sole drag across the body, with a short planted pivot.
            kind = 'dragback'; timedTouch = true;
          } else if (cmd.shield && Math.abs(forward) < 0.65) {
            kind = 'roll'; timedTouch = true;
          } else if (!cmd.sprint && forward > 0.83 && spd0 < 5) {
            // Circle the ball, then exit across the standing foot.
            kind = 'stepover'; timedTouch = true;
          } else if (cmd.sprint && spd0 > 6 && forward > 0.55 && !m.players.some(q => q.team !== p.team && !q.off && hdist(q, p) < 5)) { // knock into open space and race for the loose ball
            b.vx = p.vx + sx * 6.5; b.vz = p.vz + sz * 6.5; b.owner = null; p.touchLock = 0.25; p.skillCd = 1.6; p.touchCd = 0.9; kind = 'knock';
            if (cmd.human) m.manualT[p.team] = Math.max(m.manualT[p.team], 1.2);
          } else { // feint / body swerve: burst touch that wrong-foots committed defenders
            const load = clamp((spd0 - 1) / 4, 0, 1);
            const plant = 0.86 - 0.54 * load;
            const touch = 5.65 - (0.55 + p.drib - 0.88) * load;
            const burst = 1.2 + 1.45 * (p.drib - 0.88);
            b.vx = p.vx * plant + sx * touch; b.vz = p.vz * plant + sz * touch;
            p.vx = p.vx * plant + sx * burst; p.vz = p.vz * plant + sz * burst;
            p.skillCd = 1.0; p.touchCd = 0.4; kind = 'cut';
            for (const q of m.players) {
              if (q.team === p.team || q.off || hdist(q, p) > 2.3) continue;
              if (q.state === 'tackle' || q.state === 'slide' || q.cmd?.tackle) q.stunT = Math.max(q.stunT, 0.30);
            }
          }
          if (skillTiming[kind]) startSkillPose(m, p, kind, sx, sz);
          p.skillT = 0.7;
        } else { // stop the ball dead at the feet
          b.vx = p.vx * 0.15; b.vz = p.vz * 0.15; p.vx *= 0.3; p.vz *= 0.3; p.skillCd = 0.8; p.touchCd = 0.4; p.skillDrag = m.time + 0.25; kind = 'trap';
        }
        p.touchDist = 0;
        if (!timedTouch) emit(m, { type: 'touch', player: p.id, foot: p.skillMove?.foot, kind });
      }
      if (p.skillMove && !p.skillMove.touched) noTurn = true;
      if (cmd.jockey && !owns) {
        const o = b.owner != null && m.players[b.owner].team !== p.team ? m.players[b.owner] : b;
        const want = Math.atan2(o.z - p.z, o.x - p.x);
        p.facing += clamp(angDiff(want, p.facing), -12 * dt, 12 * dt);
        p.jockey = true; cap = cmd.human ? 0.43 : 0.8; noTurn = true; fast = true;
      } else if (cmd.shield && owns) {
        p.shield = true; cap *= 0.50; fast = true;
        let nearest = null, nd = 1e9;
        for (const o of m.players) { if (o.team === p.team || o.off) continue; const d = hdist(o, p); if (d < nd) { nd = d; nearest = o; } }
        if (nearest && nd < 6) {
          p.shieldThreat = nearest.id;
          const away = Math.atan2(p.z - nearest.z, p.x - nearest.x);
          p.facing += clamp(angDiff(away, p.facing), -10 * dt, 10 * dt);
          noTurn = true;
        }
      }
      locomote(p, cmd.dx, cmd.dz, cmd.sprint && !p.jockey && !p.shield, dt, { cap, noTurn, fastAccel: fast, carrying: owns });
      if (cmd.restPose) setAnim(p, cmd.restPose);
      else if (p.duelUntil > m.time) setAnim(p, p.duelAnim);
      else if (p.skillMove) setAnim(p, p.skillMove.anim);
      else if (cmd.keeperPose) setAnim(p, cmd.keeperPose);
      else setAnim(p, p.recv > 0 ? 'receive' : chooseLocoAnim(p));
      break;
    }
    case 'kick': {
      const k = p.kick;
      if (k.run && !k.done) {
        // set-piece run-up: stand for the first 30% of the delay, then accelerate onto the ball
        const bb = m.ball, T = k.delay, u = clamp((p.stateT - 0.3 * T) / (0.7 * T), 0, 1), e = 0.82 * u * u * (3 - 2 * u) + 0.18 * u * u; // accelerate, then brake into the plant (~1 m/s at contact)
        const ax = bb.x - k.run.x, az = bb.z - k.run.z, al = Math.hypot(ax, az) || 1, reach = Math.max(0, al - 0.6);
        const nx = k.run.x + (ax / al) * reach * e, nz = k.run.z + (az / al) * reach * e;
        p.vx = (nx - p.x) / dt; p.vz = (nz - p.z) / dt; p.x = nx; p.z = nz;
        const want = u < 0.85 ? Math.atan2(az, ax) : k.face;
        p.facing += clamp(angDiff(want, p.facing), -5 * dt, 5 * dt);
      } else {
        const diff = angDiff(k.face, p.facing);
        p.facing += clamp(diff, -(k.run ? 6 : 16) * dt, (k.run ? 6 : 16) * dt);
        locomote(p, 0, 0, false, dt, { noTurn: true });
      }
      if (!k.done && p.stateT >= (k.delay || KICK_CONTACT_DELAY)) resolveKick(m, p);
      if (p.stateT >= p.stateDur) { p.state = 'free'; p.kick = null; }
      break;
    }
    case 'tackle': {
      const k = Math.max(0, 1 - p.stateT / p.stateDur);
      p.vx = f.x * 4.2 * k; p.vz = f.z * 4.2 * k;
      if (p.tkCx || p.tkCz) { // (pass 26) momentum carried from a run with the carrier (startTackle)
        const c = Math.max(0, 1 - 0.7 * p.stateT / p.stateDur), cap = Math.max(4.2 * k, Math.hypot(p.tkCx, p.tkCz));
        p.vx += p.tkCx * c; p.vz += p.tkCz * c; const sv = Math.hypot(p.vx, p.vz); if (sv > cap) { p.vx *= cap / sv; p.vz *= cap / sv; }
      }
      p.x += p.vx * dt; p.z += p.vz * dt;
      if (!p.tackleDone && p.stateT >= 0.12 && p.stateT <= 0.27) tackleContact(m, p, false);
      if (p.stateT >= p.stateDur) { p.state = 'free'; }
      break;
    }
    case 'slide': {
      const v = p.slideSpeed * Math.max(0, 1 - p.stateT / 0.88);
      p.vx = f.x * v; p.vz = f.z * v; p.x += p.vx * dt; p.z += p.vz * dt;
      if (!p.tackleDone && p.stateT >= 0.1 && p.stateT <= 0.65) tackleContact(m, p, true);
      if (p.stateT >= p.stateDur) { p.state = 'free'; }
      break;
    }
    case 'fall': {
      p.vx *= 1 - 6 * dt; p.vz *= 1 - 6 * dt; p.x += p.vx * dt; p.z += p.vz * dt;
      if (p.stateT >= p.stateDur) p.state = 'free';
      break;
    }
    case 'dive': {
      p.vz *= 1 - 1.6 * dt; p.x += p.vx * dt; p.z += p.vz * dt;
      setAnim(p, p.duelUntil > m.time ? p.duelAnim : Math.cos(p.facing) * p.diveDir > 0 ? 'gk_dive_right' : 'gk_dive_left');
      if (p.stateT >= p.stateDur) { p.state = 'free'; p.vx = p.vz = 0; }
      break;
    }
    case 'header': {
      if (p.headerPending && cmd.kick) { p.headerIntent = cmd.kick.kind; cmd.kickDone = true; }
      locomote(p, cmd.dx, cmd.dz, false, dt, { cap: 0.5, noTurn: true });
      if (p.headerPending) { // through the jump he keeps his eyes on the ball (turn-rate limited), he does not spin in the air
        const want = Math.atan2(m.ball.z - p.z, m.ball.x - p.x), df = angDiff(want, p.facing);
        if (Math.hypot(m.ball.x - p.x, m.ball.z - p.z) > 0.4) p.facing += clamp(df, -5 * dt, 5 * dt);
      }
      if (p.stateT >= p.stateDur) { p.state = 'free'; p.headerPending = false; }
      break;
    }
    case 'hold': {
      p.holdT -= dt; p.heldFor = (p.heldFor || 0) + dt;
      if (p.stateT < (p.catchAnim === 'gk_pickup' ? 0.5 : 0.65) || !(Math.hypot(cmd.dx, cmd.dz) > 0.05)) locomote(p, 0, 0, false, dt, { noTurn: p.stateT < 0.5 });
      else { // carrying the ball in his hands: walk / jog inside his own area
        const dd = m.dir[p.team], u = dd * p.x + HL;
        let cx = cmd.dx, cz = cmd.dz;
        if ((u > BOX_DEPTH - 1.6 && cx * dd > 0) || (u < 0.8 && cx * dd < 0)) cx = 0;
        if (Math.abs(p.z) > BOX_HALF_W - 1.6 && cz * p.z > 0) cz = 0;
        locomote(p, cx, cz, false, dt, { cap: 0.62 });
        const uu = clamp(dd * p.x + HL, 0.5, BOX_DEPTH - 1.2); p.x = dd * (uu - HL); p.z = clamp(p.z, -BOX_HALF_W + 1.2, BOX_HALF_W - 1.2);
      }
      if (cmd.kick) {
        if (!startKick(m, p, cmd.kick.kind, cmd.kick.power, { ...cmd.kick.aim, targetId: cmd.kick.targetId })) p.holdT = 0.3;
      }
      if (p.state === 'hold') setAnim(p, p.stateT < (p.catchAnim === 'gk_pickup' ? 0.5 : 0.65) ? (p.catchAnim || 'gk_catch') : chooseLocoAnim(p));
      break;
    }
  }
  p.x = clamp(p.x, -HL - 5, HL + 5); p.z = clamp(p.z, -HW - 4, HW + 4);
  if (p.state === 'free' && p.anim.startsWith('gk_dive')) setAnim(p, 'gk_idle');
  p.animT += 0; // advanced below
}

function updateOwner(m, dt) {
  const b = m.ball;
  if (b.owner == null) return;
  const o = m.players[b.owner];
  if (b.hold) {
    if (o.catchAnim === 'gk_pickup' && o.state === 'hold' && o.stateT < 0.5) { // bends down for it: the ball stays on the grass until his hands reach it at 0.3 s, then comes up with him
      const k = clamp((o.stateT - 0.3) / 0.2, 0, 1), k0 = clamp(o.stateT / 0.25, 0, 1);
      const hx = o.x + Math.cos(o.facing) * 0.3, hz = o.z + Math.sin(o.facing) * 0.3;
      const gx0 = o.x + Math.cos(o.facing) * 0.38, gz0 = o.z + Math.sin(o.facing) * 0.38; // it rolls on to 0.38 m in front of his feet, where the hands reach it
      const px = (o.pickX ?? b.x) + (gx0 - (o.pickX ?? b.x)) * k0, pz = (o.pickZ ?? b.z) + (gz0 - (o.pickZ ?? b.z)) * k0;
      b.x = px + (hx - px) * k; b.z = pz + (hz - pz) * k; b.y = BALL_R + (1.1 - BALL_R) * k; b.vx = b.vy = b.vz = 0; return;
    }
    b.x = o.x + Math.cos(o.facing) * 0.3; b.z = o.z + Math.sin(o.facing) * 0.3; b.y = 1.1 + Math.max(0, (o.catchHeight ?? 1.1) - 1.1) * Math.max(0, 1 - o.stateT / 0.38);
    b.vx = b.vy = b.vz = 0; return;
  }
  const d = hdist(b, o);
  // Possession is a reachable claim, not permission to control a remote ball.
  // Intentional knock-ons become loose at the strike, and all players can race.
  if (d > 1.8 || b.y > 1.3 || o.state === 'fall' || o.state === 'slide' || o.state === 'dive') {
    b.owner = null; m.dbg[d > 1.8 ? 'far' : 'state'] = (m.dbg[d > 1.8 ? 'far' : 'state'] || 0) + 1; return;
  }
  o.holdT += dt;
  if (o.state === 'tackle') return;
  const spd = Math.hypot(o.vx, o.vz);
  if (o.state === 'kick') {
    if (d < 2.2) {
      const side = o.kick.foot === 'R' ? 0.14 : -0.14;
      const tx = o.x + Math.cos(o.facing) * 0.44 - Math.sin(o.facing) * side;
      const tz = o.z + Math.sin(o.facing) * 0.44 + Math.cos(o.facing) * side;
      b.x += (tx - b.x) * 0.25; b.z += (tz - b.z) * 0.25; b.vx = o.vx; b.vz = o.vz;
    }
    return;
  }
  const cmd = o.cmd || { dx: 0, dz: 0 };
  const mg = Math.hypot(cmd.dx, cmd.dz);
  if (o.skillDrag > m.time || (o.skillMove && !o.skillMove.touched)) return;
  // A touch changes velocity only: between contacts the ball rolls freely and
  // opponents can intercept it. Aim for a point ahead of the player's near-future
  // position, rather than pushing blindly along the current velocity.
  const ux = mg > 0.1 ? cmd.dx / mg : (spd > 0.5 ? o.vx / spd : Math.cos(o.facing));
  const uz = mg > 0.1 ? cmd.dz / mg : (spd > 0.5 ? o.vz / spd : Math.sin(o.facing));
  const vdx = spd > 0.5 ? o.vx / spd : ux, vdz = spd > 0.5 ? o.vz / spd : uz;
  const turn = mg > 0.1 ? Math.abs(angDiff(Math.atan2(uz, ux), Math.atan2(vdz, vdx))) : 0;
  o.touchDist += spd * dt; o.touchAge += dt;
  const ahead = (b.x - o.x) * ux + (b.z - o.z) * uz;
  const moving = mg > 0.1;
  const cut = moving && spd > 1 && turn > 0.55;
  const stopping = !moving && Math.hypot(b.vx, b.vz) > 0.7;
  const pressure = o.shield && o.shieldThreat != null ? m.players[o.shieldThreat] : null;
  const safeAngle = pressure ? Math.atan2(o.z - pressure.z, o.x - pressure.x) : o.facing;
  const safeX = Math.cos(safeAngle), safeZ = Math.sin(safeAngle);
  const exposed = pressure && (b.x-o.x)*safeX + (b.z-o.z)*safeZ < .19;
  const cadence = o.shield ? 0.20 : spd > 6 ? 0.34 : spd > 3 ? 0.28 : 0.24;
  const recovery = moving && ahead < 0.25 && spd > 0.8;
  const due = o.touchCd <= 0 && d < 1.35 && (
    (cut && o.touchAge > 0.11) || (stopping && o.touchAge > 0.10) || (exposed && o.touchAge >= cadence) ||
    (recovery && o.touchAge > 0.12) || (moving && o.touchAge >= cadence));
  if (!due) return;
  const horizon = spd > 6 && !cut ? 0.28 : 0.20;
  const easyTouch = cmd.human && m.opts.assist === 'assisted';
  const lead = moving ? (o.shield ? 0.36 : spd > 6 && !cut ? (easyTouch ? 0.82 : 1.10) : (easyTouch ? 0.42 : 0.48)) : 0.42;
  // Blend predicted motion toward the requested direction on cuts. This avoids
  // inheriting a large sideways component from the player's old running line.
  const blend = cut ? 0.75 : 0.32;
  const predictedSpeed = Math.max(0, o.vx * ux + o.vz * uz);
  const pvx = o.vx * (1 - blend) + ux * predictedSpeed * blend;
  const pvz = o.vz * (1 - blend) + uz * predictedSpeed * blend;
  const tx = o.x + pvx * horizon + (pressure ? safeX * .37 + ux * (moving ? .12 : 0) : ux * lead);
  const tz = o.z + pvz * horizon + (pressure ? safeZ * .37 + uz * (moving ? .12 : 0) : uz * lead);
  const jitter = (1.25 - o.drib) * 0.025;
  b.vx = (tx - b.x) / horizon + m.rand.gauss() * jitter;
  b.vz = (tz - b.z) / horizon + m.rand.gauss() * jitter;
  const maxTouch = Math.max(3, spd + (spd > 6 ? 2.4 : 1.8));
  const ballSpeed = Math.hypot(b.vx, b.vz);
  if (ballSpeed > maxTouch) { b.vx *= maxTouch / ballSpeed; b.vz *= maxTouch / ballSpeed; }
  if (o.heavy) { b.vx *= 1.3; b.vz *= 1.3; o.heavy = false; }
  o.touchCd = 0.10; o.touchDist = 0; o.touchAge = 0; b.lastTouch = o.id; b.lastTouchTeam = o.team;
  const lat = (b.x - o.x) * -Math.sin(o.facing) + (b.z - o.z) * Math.cos(o.facing);
  emit(m, { type: 'touch', player: o.id, foot: lat >= 0 ? 'R' : 'L', kind: cut ? 'cut' : 'dribble' });
}

function updateControlsAndCmds(m, inputs, dt) {
  for (let t = 0; t < 2; t++) {
    if (m.human[t]) updateControl(m, t, inputs[t] || null, dt);
  }
}

export function stepMatch(m, inputs, dt = DT) {
  inputs = inputs || {};
  m.tick++; m.time += dt; m.phaseT += dt;
  applySubstitutions(m);
  const ph = m.phase;
  if (ph === 'play' || (isSetPhase(ph) && ph !== 'kickoff')) m.halfT += dt;
  computeTeamCtx(m);
  steerRestart(m, inputs, dt);
  updateControlsAndCmds(m, inputs, dt);
  updateHud(m, inputs);
  const live = ph === 'play' || isSetPhase(ph);
  const controlledAtInput = [...m.controlled];
  const winner = m.score[0] > m.score[1] ? 0 : m.score[1] > m.score[0] ? 1 : -1;
  for (const p of m.players) {
    if (p.off) { p.animT += dt; continue; }
    let cmd;
    if (!live) {
      let restPose = p.role === 'GK' ? 'gk_idle' : 'idle';
      if (ph === 'goal' && m.phaseT > 0.5) restPose = p.team === m.goalInfo.team ? 'celebrate' : 'dejected';
      if (ph === 'fulltime' && winner >= 0) restPose = p.team === winner ? 'celebrate' : 'dejected';
      cmd = { dx: 0, dz: 0, sprint: false, kick: null, tackle: 0, skill: false, restPose };
      if (ph === 'goal' && m.phaseT > Math.min(2.7, m.opts.goalPauseSec - 3) && p.state === 'free') { // tail of the goal pause: everybody makes his way back for the kick-off
        const dd = m.dir[p.team], [, bu, bv] = formationSlot(m, p), tx = dd * (Math.min(bu + (p.role === 'GK' ? 0 : 4), 50) - HL), dx = tx - p.x, dz = bv - p.z, dist = Math.hypot(dx, dz);
        if (dist > 0.6) { const left = Math.max(0.5, m.opts.goalPauseSec - m.phaseT - 0.3), need = dist / left, g = need > 4.6 ? 1 : need > 2.4 ? 0.8 : dist > 3 ? 0.4 : 0.3; cmd.dx = (dx / dist) * g; cmd.dz = (dz / dist) * g; cmd.sprint = need > 5.6; /* pace chosen so he is back in time: walk if he can, jog or run if he must */ cmd.restPose = null; cmd.walkBack = true; }
      }
    }
    else if (m.restart?.team !== p.team && (m.restart?.penalty || m.restart?.wall?.includes(p.id))) cmd = aiCommand(m, p);
    else if (m.human[p.team] && inputs[p.team] && controlledAtInput[p.team] === p.id && !(m.restart && m.restart.humanTimeout && m.restart.taker === p.id)) {
      cmd = humanCommand(inputs[p.team]);
      applyBuffer(m, p.team, cmd, dt);
      receiveAssist(m, p, cmd);
      humanAssists(m, p, cmd);
    } else if (p.role === 'GK' && p.state === 'hold' && m.human[p.team] && inputs[p.team]) {
      cmd = gkHumanCmd(m, p, inputs[p.team]);
      if (!cmd.kick) { const mx = +inputs[p.team].moveX || 0, mz = +inputs[p.team].moveZ || 0; cmd = aiCommand(m, p); if (!cmd.kick && Math.hypot(mx, mz) > 0.2) { cmd.dx = mx; cmd.dz = mz; } }
    } else cmd = (m.commanders && m.commanders[p.team] && m.commanders[p.team](m, p, aiCommand)) || aiCommand(m, p); // ARENA HOOK: optional per-team commander (shared/brain_api.js); null => built-in AI
    if (cmd.human && m.restart && !m.restart.kicked && m.restart.team !== p.team) {
      // the user's player must respect the distance at an opponent's restart like everybody else
      const need = m.restart.type === 'throwin' ? 3.5 : m.restart.type === 'goalkick' ? 0 : 9.5;
      if (hdist(p, m.ball) < need + 0.4) cmd = aiCommand(m, p);
    }
    if (cmd.human && m.restart) restartCommand(m, p, cmd);
    if (!cmd.human && p.state === 'free' && m.ball.owner !== p.id) { // nobody charges off the pitch: brake when he would overrun a line by more than a stride and the ball is not at his feet
      const dlz = HW - Math.abs(p.z), vz = p.vz * Math.sign(p.z || 1), dlx = HL - Math.abs(p.x), vx = p.vx * Math.sign(p.x || 1), near = hdist(p, m.ball) < 1.2;
      if (!near && vz > 3 && dlz < vz * vz / 13 - 1.0 && cmd.dz * Math.sign(p.z) > 0) { cmd.dz = 0; cmd.sprint = false; }
      if (!near && vx > 3 && dlx < vx * vx / 13 - 1.0 && cmd.dx * Math.sign(p.x) > 0) { cmd.dx = 0; cmd.sprint = false; }
    }
    p.cmd = cmd;
    updatePlayer(m, p, cmd, dt);
    if ((cmd.kickDone || cmd.tackleDone) && cmd.human && controlledAtInput[p.team] === p.id) clearBuffer(m, p.team);
    p.animT += dt;
  }
  { const wl = m.restart && !m.restart.kicked ? m.restart.wall : null; for (const p of m.players) p.inWall = !!wl && wl.includes(p.id); }
  separatePlayers(m.players.filter((p) => !p.off), m.phase === 'play' ? m : null);
  if (m.restart && !m.restart.kicked) for (const p of m.players) holdDistance(m, m.restart, p, false); // 9.15 m held until the kick (after the bodies are separated)
  if (m.phase === 'play') shoulderContact(m);
  if (m.pendingFoul) resolveFoul(m);
  if (live || ph === 'goal') {
    updateOwner(m, dt);
    if (!isSetPhase(m.phase)) {
      m.ball.px = m.ball.x; m.ball.pz = m.ball.z;
      stepBallPhysics(m.ball, dt, m.evSink);
      if (m.phase === 'play') updateContacts(m);
    }
  }
  checkBallRules(m);
  updatePhaseFlow(m, dt);
  checkTime(m);
}

export function getSnapshot(m) {
  const b = m.ball;
  const clock = m.phase === 'fulltime' ? 90 : m.phase === 'halftime' ? 45 : Math.min(90, (m.half - 1) * 45 + (45 * Math.min(m.halfT, m.halfLen)) / m.halfLen);
  const snap = {
    t: r3(m.time), phase: m.phase, half: m.half, matchClock: r2(clock), score: [m.score[0], m.score[1]],
    ball: { x: r2(b.x), y: r2(b.y), z: r2(b.z), vx: r2(b.vx), vy: r2(b.vy), vz: r2(b.vz), owner: b.owner,
      ...(b.owner == null && b.pass?.to != null && !b.pass.resolved ? { receiver: b.pass.to } : {}),
      spin: [Math.round(b.sx * 10) / 10, Math.round(b.spin * 10) / 10, Math.round(b.sz * 10) / 10] },
    players: m.players.map((p) => ({
      id: p.id, team: p.team, num: p.num, role: p.role, x: r2(p.x), z: r2(p.z), vx: r2(p.vx), vz: r2(p.vz),
      facing: r3(p.facing), anim: p.anim, animT: r3(p.state === 'kick' ? p.stateT : p.skillMove?.anim === p.anim ? m.time - p.skillMove.at : p.animT), controlled: m.human[p.team] && m.controlled[p.team] === p.id,
      ...(p.state === 'kick' && p.kick ? { kickFoot: p.kick.foot, contactT: r3(p.kick.delay), strike: p.kick.style } : {}),
      ...(p.skillMove?.anim === p.anim ? { kickFoot: p.skillMove.foot, contactT: p.skillMove.contact } : {}),
      ...(p.anim === 'gk_tip' ? { contactSide: p.contactSide } : {}),
      ...(p.state === 'hold' ? { holding: true } : {}),
      ...(p.state === 'dive' ? { diveDir: p.diveDir, diveY: r2(p.diveY) } : {}), // pass 19: the keeper's committed dive (side +1/-1 in world z, height of the ball he dives for), from the moment he leaves his feet
      ...(p.anim === 'slide' ? { slideFoot: p.slideFoot || 'L' } : {}),
      ...(p.anim === 'slide' && p.slideContact && m.time - p.slideContact.t < 0.08 ? { slideContact: p.slideContact } : {}),
      ...(m.human[p.team] && m.controlled[p.team] === p.id ? { speedMul: r3(p.speedMul), motion: { free: p.state === 'free' && !p.skillMove && !(p.duelUntil > m.time), drib: r3(p.drib), tired: p.tired, recv: r3(p.recv), slow: r3(Math.max(0, p.slowT - m.time)), turn: r3(Math.max(0, p.turnLock - m.time)), stun: r3(Math.max(0, p.stunT)) } } : {}),
      stamina: r2(p.stamina), cards: p.cards, animDur: p.state !== 'free' && p.state !== 'hold' ? r2(p.stateDur) : p.skillMove?.anim === p.anim ? p.skillMove.duration : p.recv > 0 ? 0.3 : 0, speed: r2(Math.hypot(p.vx, p.vz)),
    })),
    events: m.events,
    teams: m.teams.map(t => t.sheet),
    hud: { passTarget: [m.hud.passTarget[0], m.hud.passTarget[1]],
      receiver: [0, 1].map((t) => (b.owner == null && b.pass && !b.pass.resolved && b.pass.team === t && b.pass.to != null ? b.pass.to : null)),
      ballLand: ballLanding(m) },
  };
  if (m.restart) snap.setPiece = { ...restartSnapshot(m.restart), type: m.restart.type, team: m.restart.team, taker: m.restart.taker, x: r2(m.restart.x), z: r2(m.restart.z), penalty: !!m.restart.penalty, indirect: !!m.restart.indirect, ...(m.restart.snap ? { snap: true } : {}), kickIn: r2(Math.max(0, (m.restart.minDelay || 0) - m.phaseT)), ...(m.human[m.restart.team] && !m.restart.humanTimeout ? { autoIn: r2(Math.max(0, restartIdleLimit(m) - restartIdle(m))) } : {}),
    kickAt: (() => { const tp = m.players[m.restart.taker]; return tp.state === 'kick' && tp.kick && !tp.kick.done ? r3(Math.max(0, tp.kick.delay - tp.stateT)) : null; })() };
  if (m.phase === 'goal') snap.resetIn = r2(Math.max(0, m.opts.goalPauseSec - m.phaseT));
  m.events = [];
  return snap;
}
export { PITCH, KICK_CONTACT_DELAY };
