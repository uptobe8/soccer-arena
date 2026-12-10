// AI: team context, 4-3-3 shape, carrier decisions, pressing, marking, keeper, set pieces.
import { formationSlot } from './team.js';
import { HL, HW, BOX_DEPTH, BOX_HALF_W, PITCH, DT } from './constants.js';
import { predictBall } from './ball.js';
import { wallPosition } from './setpieces.js';
import { clamp, distPointSeg, sign } from './util.js';
import { isSetPhase, shotThreat, groundPassSpeed } from './actions.js';

const GW = PITCH.goalWidth / 2;
const hd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// (pass 21) a loose ball whose predicted path crosses team t's own goal line between the posts and under the bar:
// { t (s from now), z, y, i (index of the last trajectory point in front of the line) } or null
export function goalBound(m, t) {
  const b = m.ball;
  if (b.owner != null || !m.traj) return null;
  const ownX = -m.dir[t] * HL, sg = Math.sign(ownX);
  if (b.vx * sg <= 0.5) return null;
  let prev = { t: 0, x: b.x, y: b.y, z: b.z };
  for (let i = 0; i < m.traj.length; i++) {
    const s = m.traj[i];
    if ((s.x - ownX) * sg >= 0) {
      const f = (ownX - prev.x) / (s.x - prev.x || 1e-6), z = prev.z + f * (s.z - prev.z), y = prev.y + f * (s.y - prev.y);
      return Math.abs(z) < GW + 0.25 && y < PITCH.goalHeight + 0.1 ? { t: prev.t + f * (s.t - prev.t), z, y, i: i - 1 } : null;
    }
    if (Math.abs(s.z) > HW) return null;
    prev = s;
  }
  return null;
}

// distance a player can cover in t seconds when sprinting from his current speed (exponential acceleration)
export function reachDist(p, t) {
  const tau = 1.1, vmax = 7.8 * p.speedMul, v0 = Math.hypot(p.vx, p.vz), e = tau * (1 - Math.exp(-t / tau));
  return vmax * (t - e) + v0 * e + 0.4;
}

function attackingRunner(m, owner, tc) {
  // Keep the same runner for the build-up so a pass lane survives small changes
  // in the carrier's heading and nearby defenders' positions.
  if (!owner || (m.human[owner.team] && m.controlled[owner.team] !== owner.id) || owner.role === 'GK' || tc.d * owner.x < -15) return null;
  // A forward offers the channel only when the carrier can see it and there is room behind the line.
  if (tc.d * Math.cos(owner.facing) < 0.35 || tc.line > 95) return null;
  if (tc.runOwner === owner.id && m.time < tc.runRead && tc.runner != null && !m.players[tc.runner].off) return tc.runner;
  tc.runOwner = owner.id; tc.runRead = m.time + 1.15;
  let best = null, score = -Infinity;
  for (const q of m.players) {
    if (q.team !== owner.team || q.id === owner.id || q.role !== 'FW' || q.off || q.state !== 'free') continue;
    const ahead = tc.d * (q.x - owner.x), width = Math.abs(q.z - owner.z);
    if (ahead < -14 || ahead > 24 || width > 33 || q.callUntil > m.time || q.oneTwoRun > m.time) continue;
    const targetX = tc.d * (Math.min(101, tc.line + 8) - HL);
    let space = 12;
    for (const o of m.players) if (o.team !== owner.team && !o.off) space = Math.min(space, Math.hypot(o.x - targetX, o.z - q.z));
    if (space < 3) continue;
    const offer = Math.min(ahead, 8) * 0.45 - Math.abs(width - 11) * 0.55 + space * 0.2;
    if (offer > score) { best = q.id; score = offer; }
  }
  return best;
}

// A timed run from deep: while the carrier faces forward with time, one team-mate behind the last line (a midfielder, a winger who
// has come short, or the ball-side full-back) sprints at a gap in it. He bends his run along the line until the ball is played.
function deepRun(m, owner, tc) {
  const dr = tc.deep, t = owner.team;
  if (dr) { const q = m.players[dr.id]; if (m.time < dr.until && q && !q.off && q.state === 'free' && q.id !== owner.id) return; tc.deep = null; }
  if (m.time < (tc.deepNext || 0) || owner.role === 'GK') return;
  const up = tc.d * owner.x + HL, L = tc.line;
  if (up < 30 || up > 90 || L < 46 || L > 93 || L - up > 34 || tc.d * Math.cos(owner.facing) < 0.25) return;
  let nopp = 99; const line = [];
  for (const o of m.players) { if (o.team === t || o.off) continue; nopp = Math.min(nopp, hd(o, owner)); if (o.role !== 'GK' && tc.d * o.x + HL > L - 7) line.push(o); }
  if (nopp < 2.2) return;
  let best = null, bs = 0.5, bz = 0;
  for (const q of m.players) {
    if (q.team !== t || q.off || q.id === owner.id || q.role === 'GK' || q.state !== 'free' || q.id === tc.runner || q.slot === 2 || q.slot === 3 || q.slot === 6) continue;
    if (m.human[t] && m.controlled[t] === q.id) continue;
    const uq = tc.d * q.x + HL;
    if (uq < L - 17 || uq > L - 2.5 || uq < up - 9 || Math.abs(q.z - owner.z) > 30 || q.stamina < 0.35) continue;
    if (q.role === 'DF' && (up < 55 || Math.sign(q.z) !== Math.sign(owner.z) || Math.abs(owner.z) < 8)) continue; // full-back: only the overlap on the ball side
    for (const cz of q.role === 'DF' ? [Math.sign(q.z) * 29] : [q.z, q.z - 6, q.z + 6]) {
      if (Math.abs(cz) > 30) continue;
      let gap = 9; for (const o of line) gap = Math.min(gap, Math.abs(o.z - cz) + Math.max(0, tc.d * (q.x - o.x)) * 0.3);
      const sc = gap * 0.25 + (uq > up ? 0.3 : 0) - Math.abs(cz) * 0.012 + m.rand() * 0.5 - (q.role === 'DF' ? 0.2 : 0);
      if (gap > 2.5 && sc > bs) { bs = sc; best = q; bz = cz; }
    }
  }
  if (!best) return;
  tc.deep = { id: best.id, z: bz, until: m.time + 3.4, t0: m.time };
  tc.deepNext = m.time + 4.5 + m.rand() * 3; m.dbg.deepRun = (m.dbg.deepRun || 0) + 1;
}

export function computeTeamCtx(m) {
  const b = m.ball;
  const owner = b.owner != null ? m.players[b.owner] : null;
  if (isSetPhase(m.phase)) m.setT = m.time;
  m.traj = null;
  if (!owner && !isSetPhase(m.phase)) m.traj = predictBall(b, 66, 1 / 30);
  // A shot has just been struck: until somebody has the ball again the shooting side stays on the attack and follows it in
  // (rebounds off the keeper, the post or a block), and the defending side does not push out as if it had won it.
  if (b.shot && !isSetPhase(m.phase)) m.shotWatch = { team: b.shot.team, until: m.time + 2.4 };
  if (owner || isSetPhase(m.phase) || m.phase !== 'play' || (m.shotWatch && m.time > m.shotWatch.until)) m.shotWatch = null;
  const sw = m.shotWatch;
  for (let t = 0; t < 2; t++) {
    const d = m.dir[t];
    const tc = m.tc[t];
    tc.d = d; tc.ownGoalX = -d * HL; tc.oppGoalX = d * HL;
    tc.hasBall = owner ? owner.team === t : sw ? sw.team === t : b.lastTouchTeam === t;
    tc.crash = !!(sw && sw.team === t);
    tc.chaser = null; tc.second = null; tc.chaseT = null; tc.userPress = false; tc.cpress = false;
    const us = m.players.filter((o) => o.team !== t && !o.off).map((o) => d * o.x + HL).sort((a, c) => c - a);
    tc.line = us.length > 1 ? us[1] : 60;
    // most advanced opposing outfield player, as metres from OUR goal line (rest defence)
    let high = 105; for (const o of m.players) if (o.team !== t && !o.off && o.role !== 'GK') high = Math.min(high, d * o.x + HL);
    tc.oppHigh = high;
  }
  // how long the carrier has been standing still with it (a presser reads a static, shielding carrier and goes round to the ball)
  if (owner && (m.stillOwner !== owner.id || Math.hypot(owner.vx, owner.vz) >= 1)) { m.stillOwner = owner.id; m.stillSince = m.time; } else if (!owner) m.stillOwner = null;
  if (!owner && b.pass && !b.pass.resolved) m.lastPassSeen = { team: b.pass.team, x0: b.pass.x0 ?? (b.pass.x0 = m.players[b.pass.from].x), t: m.time };
  if (owner && m.seenOwner !== owner.id) {
    // pressing trigger: a square or backward pass has just been received
    const lp = m.lastPassSeen, ot = m.tc[1 - owner.team];
    if (lp && lp.team === owner.team && m.time - lp.t < 0.4 && m.dir[owner.team] * (owner.x - lp.x0) < 2.5 && m.rand() < (m.diff[1 - owner.team].tackle > 1 ? 1 : m.diff[1 - owner.team].tackle >= 1 ? 0.8 : 0.5)) { ot.trigOwner = owner.id; ot.trigUntil = m.time + 2.2; }
    m.seenOwner = owner.id;
  }
  if (!owner) m.seenOwner = null;
  for (let t = 0; t < 2; t++) { // a side that only recycles the ball gets hunted: after a long sterile spell the block steps up as a unit
    const tc = m.tc[t], tk = m.diff[t].tackle;
    if (owner && owner.team === t) tc.spellStart = null;
    else if (owner && tc.spellStart == null) tc.spellStart = m.time;
    // (the hunt holds while their passes are in flight, so the markers do not let go on every pass)
    const theirs = owner ? owner.team !== t : !!(b.pass && !b.pass.resolved && b.pass.team !== t);
    tc.hunt = !!(theirs && m.human[1 - t] && tk >= 0.5 && tc.spellStart != null && !isSetPhase(m.phase) &&
      m.time - tc.spellStart > (tk > 1 ? 6 : tk >= 1 ? 8 : 12) && tc.d * b.x + HL > (tc.hunt ? 30 : 36) && !(owner && owner.role === 'GK'));
    if (tc.hunt && owner) { tc.trigOwner = owner.id; tc.trigUntil = Math.max(tc.trigUntil || 0, m.time + 0.5); }
  }
  if (owner && owner.role !== 'GK') { // ...or the carrier faces his own goal / takes a heavy touch
    const ot = m.tc[1 - owner.team];
    const dwelling = m.human[owner.team] && owner.holdT > 3 && m.diff[1 - owner.team].tackle >= 0.5; // the user is given time, not all day
    if (dwelling || (m.dir[owner.team] * Math.cos(owner.facing) < -0.45 && Math.hypot(owner.vx, owner.vz) < 4) || hd(b, owner) > 1.45) { ot.trigOwner = owner.id; ot.trigUntil = Math.max(ot.trigUntil || 0, m.time + 1.5); }
  }
  if (isSetPhase(m.phase) || m.phase === 'goal') return;
  for (let t = 0; t < 2; t++) {
    const tc = m.tc[t];
    tc.runner = owner && owner.team === t ? attackingRunner(m, owner, tc) : null;
    if (owner && owner.team === t) { deepRun(m, owner, tc); if (m.lastOwnerTeam !== t) { tc.wonAt = m.lastOwnerTeam == null ? -9 : m.time; tc.spellT0 = m.time; tc.wonX = owner.x; tc.wonSet = m.time - (m.setT ?? -9) < 1.5; m.lastOwnerTeam = t; } continue; }
    let best = 1e9, second = 1e9, bi = null, si = null, bt = null;
    for (const p of m.players) {
      if (p.team !== t || p.off || (p.state !== 'free' && p.state !== 'receive')) continue;
      if (m.human[t] && m.controlled[t] === p.id && !(b.pass && b.pass.to === p.id)) continue; // AI team-mates press/chase independently of the human
      let time, tx, tz;
      if (owner) {
        if (p.role === 'GK') continue;
        // Time to meet the carrier on his path, not to where he is now. A player chasing from
        // behind a moving carrier rarely catches him, so the goal-side defender steps out instead.
        let T = hd(p, owner) / 7;
        for (let it = 0; it < 2; it++) T = Math.hypot(owner.x + owner.vx * T - p.x, owner.z + owner.vz * T - p.z) / 7;
        time = T; tx = owner.x + owner.vx * 0.25; tz = owner.z + owner.vz * 0.25;
        const behind = d(tc, p.x) - d(tc, owner.x), toGoal = -tc.d * owner.vx;
        if (behind > 1 && toGoal > 2.5) time += 0.35 + behind * 0.12;
        if (tc.lastChaser === p.id && tc.lastChaserUntil > m.time) time -= 0.3;
      } else {
        let found = null;
        for (const s of m.traj) {
          if (s.y > 2.3) continue;
          const dd = Math.hypot(s.x - p.x, s.z - p.z);
          const tr = b.pass && !b.pass.resolved && b.pass.team !== t ? (b.pass.cross ? 0.15 : 0.6) * m.diff[t].react : 0; // defenders react a beat late to a pass (a cross is seen coming)
          const spd = tr ? 6.6 : 7.4;
          if (dd <= spd * (s.t - tr) + 0.3) { found = s; time = Math.max(s.t, dd / spd + tr); break; }
        }
        if (!found) { found = m.traj[m.traj.length - 1]; time = 9 + hd(p, found) / 7.4; }
        tx = found.x; tz = found.z;
        if (p.role === 'GK') {
          const inBox = Math.abs(tz) < BOX_HALF_W && d(tc, tx) >= 0 && d(tc, tx) <= BOX_DEPTH;
          if (!inBox || Math.hypot(b.vx, b.vz) > 12) continue;
          time *= 0.9;
        }
      }
      if (time < best) { second = best; si = bi; best = time; bi = p.id; bt = { x: tx, z: tz, t: time }; }
      else if (time < second) { second = time; si = p.id; }
    }
    tc.chaser = bi; tc.chaseT = bt;
    if (bt) { bt.x = clamp(bt.x, -HL - 0.5, HL + 0.5); bt.z = clamp(bt.z, -HW - 0.5, HW + 0.5); } // nobody chases a ball metres beyond the lines
    if (owner && bi != null) { if (tc.lastChaser !== bi) tc.lastChaserUntil = m.time + 1.2; tc.lastChaser = bi; }
    if (!owner && b.pass && !b.pass.resolved && b.pass.team === t && b.pass.to != null) {
      const r = m.players[b.pass.to];
      if (r && !r.off && r.state === 'free') {
        let pick = null, bestGap = 1e9, bestS = null;
        // (pass 21) the ball is met before it leaves the pitch - a hard back-pass used to send the keeper to a point behind his
        // own goal line, where the ball had slowed to 13 m/s; a keeper takes a ball running at his goal at the first point he can
        const toGoal = r.role === 'GK' && goalBound(m, t);
        for (const s of m.traj) {
          if (Math.abs(s.x) > HL - 0.4 || Math.abs(s.z) > HW - 0.3) break;
          const dd = Math.hypot(s.x - r.x, s.z - r.z), gap = dd - reachDist(r, s.t);
          if (s.y < 2.3 && gap < bestGap) { bestGap = gap; bestS = s; }
          if (s.y < 2.3 && gap <= 0) { if (!pick) pick = s; if (toGoal || Math.hypot(s.vx, s.vz) <= 13) { pick = s; break; } }
        }
        if (!pick) pick = bestS || m.traj[m.traj.length - 1];
        tc.chaser = r.id; tc.chaseT = { x: pick.x, z: pick.z, t: pick.t };
        const ps2 = b.pass;
        if (ps2.kind === 'through' && ps2.aim) { // run onto the space the ball was played into
          const ahead = (ps2.aim.x - b.x) * b.vx + (ps2.aim.z - b.z) * b.vz;
          if (ahead > 0) tc.chaseT = { x: ps2.aim.x, z: ps2.aim.z, t: pick.t };
        }
        tc.chaseT.x = clamp(tc.chaseT.x, -HL - 0.5, HL + 0.5); tc.chaseT.z = clamp(tc.chaseT.z, -HW - 0.5, HW + 0.5); // (pass 26) a pass running out of play is not chased metres beyond the line (the fallback was the trajectory's last point)
      }
    }
    const style = m.teams[t].sheet.instruction;
    const blockUpfield = style === 'deep' && owner && d(tc, owner.x) > 58;
    if (blockUpfield && !m.pressReq[t]) tc.chaser = null;
    // Mid block: away from our goal the side keeps its shape and only the man whose zone the
    // carrier enters goes to him. Inside our own 40 m (or with a high press) he is always engaged.
    const DP = m.directives?.[t]?.press;
    if (DP === 'high' && owner && second < 4.4) tc.second = si;
    { const otc = m.tc[1 - t]; tc.cpress = !!(owner && !m.human[t] && m.human[1 - t] && owner.role !== 'GK' && !otc.wonSet && m.time - (otc.wonAt ?? -9) < 2 && d(tc, otc.wonX ?? 0) > 52.5); } // counter-press (pass 19, CPU v a human side): for 2 s after losing the ball in the human side's half the CPU does not drop off into its block - the chaser stays on the ball and the next man (within 2.5 s) closes the carrier from goal-side
    if (owner && tc.chaser != null && style !== 'press' && !m.pressReq[t] && DP !== 'high' && !tc.cpress) {
      const tk = m.diff[t].tackle, R = DP === 'low' ? 6 : m.diff[t].engage ?? 14;
      const c = m.players[tc.chaser];
      const engaged = tc.engaged === owner.id && m.time < tc.engageUntil;
      const trig = tk >= 0.5 && tc.trigOwner === owner.id && m.time < tc.trigUntil ? (tc.hunt ? 40 : 8) : 0;
      // the user's own player has been beaten (the carrier is past him and running at our goal): the block does not stand off -
      // the nearest team-mate goes to the carrier at once (he used to be left to carry it 40 m unopposed)
      let beaten = false;
      if (m.human[t] && m.controlled[t] != null) { const u = m.players[m.controlled[t]]; beaten = -tc.d * owner.vx > 1.5 && d(tc, u.x) > d(tc, owner.x) + 1.2 && d(tc, owner.x) < 72; }
      if (!beaten && d(tc, owner.x) > (DP === 'low' ? 28 : m.diff[t].block ?? 40) && hd(c, owner) > (engaged ? R + 4 : R) + trig && owner.role !== 'GK') tc.chaser = null;
      else { tc.engaged = owner.id; tc.engageUntil = m.time + 1.5; }
    }
    // The user is pressing the carrier himself (within 12 m of him, and not much further away than the AI chaser): his AI
    // team-mates do not double up on the same man - the chaser takes the cover position goal-side instead (tc.second). With the
    // AI chaser AND the user both going to the ball, a CPU carrier met two pressers every time - and a user who had been beaten
    // and was chasing back was still bailed out by a team-mate diving in - so the CPU's attacks died in the final third (pass 17).
    // Not while the user holds the team-press button.
    if (owner && owner.team !== t && m.human[t] && m.controlled[t] != null && tc.chaser != null && !m.pressReq[t] && owner.role !== 'GK') {
      const du = hd(m.players[m.controlled[t]], owner);
      if (du < 12 && du < hd(m.players[tc.chaser], owner) + 2.5) { tc.second = tc.chaser; tc.chaser = null; tc.userPress = true; }
    }
    if (owner && ((style === 'press' && second < 4.4) || (style === 'balanced' && second < 2.6 && m.diff[t].press2))) tc.second = si;
    if (tc.cpress && tc.second == null && si != null && second < 2.5) tc.second = si;
    if (owner && tc.chaser != null && tc.second == null && d(tc, owner.x) < 62) {
      const c = m.players[tc.chaser];
      if (d(tc, c.x) > d(tc, owner.x) + 1) { // the presser is behind the ball: somebody goal-side must meet the carrier
        let cp = null, ct = 1e9;
        for (const q of m.players) {
          if (q.team !== t || q.off || q.role === 'GK' || q.id === tc.chaser || q.state !== 'free' || (m.human[t] && m.controlled[t] === q.id)) continue;
          if (d(tc, q.x) > d(tc, owner.x) - 1) continue;
          const tt = Math.hypot(owner.x + owner.vx * 0.8 - q.x, owner.z + owner.vz * 0.8 - q.z);
          if (tt < ct) { ct = tt; cp = q; }
        }
        if (cp && ct < 30) tc.second = cp.id;
      }
    }
    if (owner && m.human[t] && m.opts.assist === 'assisted' && tc.second == null && second < 3.2 && d(tc, owner.x) < 38 && !tc.userPress) tc.second = si; // the user's team-mates help him press in our half
    if (!owner && m.pressReq[t] && !(b.pass && !b.pass.resolved && b.pass.team === t)) tc.second = si;
    // second ball: under a long lofted pass or a clearance the next-nearest man comes round the drop instead of watching it
    tc.aerial2 = false;
    if (!owner && tc.second == null && si != null && bt && b.y > 1.6 && bt.t > 0.5 && second < bt.t + 2.2 && tc.chaser !== si && !(m.human[t] && m.controlled[t] === si)) { const q2 = m.players[si]; if (q2.role !== 'GK' && (q2.role !== 'DF' || d(tc, bt.x) < 45)) { tc.second = si; tc.secondBall = m.time;
      // dropping in our own penalty area: a second defender goes up for it as well instead of waiting for the knock-down
      if (d(tc, bt.x) < 19 && Math.abs(bt.z) < 21 && second < bt.t + 0.25) tc.aerial2 = true; } }
    if (!m.pressReq[t] || m.time >= (tc.pressUntil || 0)) tc.pressSecond = null;
    if (owner && m.pressReq[t]) {
      let bp = null, bd = 1e9;
      for (const q of m.players) { if (q.team !== t || q.off || q.role === 'GK' || q.id === tc.chaser || (m.human[t] && m.controlled[t] === q.id) || q.state !== 'free') continue; const dd = hd(q, owner); if (dd < bd) { bd = dd; bp = q; } }
      const previous = m.players[tc.pressSecond];
      if (previous && previous.team === t && !previous.off && previous.state === 'free' && previous.id !== tc.chaser && previous.id !== m.controlled[t]) bp = previous;
      if (bp) { tc.second = tc.pressSecond = bp.id; tc.pressUntil = m.time + 2; }
    }
  }
}
function d(tc, x) { return tc.d * x + HL; } // distance from own goal line

export function anchor(m, p, tc, ballX, ballZ) {
  const [role, bu, bv] = formationSlot(m, p);
  const d = tc.d;
  let bUp = d * (ballX ?? m.ball.x) + HL;
  if (tc.hasBall && m.ball.owner != null && ballX == null) bUp += 1.3 * Math.max(0, d * m.ball.vx); // support runs anticipate where the carrier is going
  const bz = ballZ ?? m.ball.z;
  const w = role === 'DF' ? 0.55 : role === 'MF' ? 0.75 : 0.65;
  const shift = clamp((bUp - 52.5) * 0.5, -14, 20) + (tc.hasBall ? 16 : -2);
  let u = bu + shift * w;
  if (role === 'FW') {
    u = Math.min(u + 4, tc.line - 0.5 + 1.8 * Math.sin(m.time * 0.9 + p.id * 2.1)); // on the shoulder of the last man, sometimes a stride early
  }
  else if (role === 'MF') u = Math.min(u, tc.line - 2 + 2.0 * Math.sin(m.time * 0.6 + p.id * 1.9));
  if (role === 'DF') {
    // coordinated defensive line (offside trap when out of possession)
    const lineU = clamp(21.5 + shift * 0.55 + (tc.hasBall ? 3 : 0), 12, 46);
    // Out of possession the four hold one line: the edge of the box while the ball is in front
    // of them, stepping up behind play as it moves away and dropping only when the ball goes deeper.
    const holdU = Math.min(clamp(0.5 * bUp + 3.5, 17, 40), Math.max(6, bUp - 5));
    u = tc.hasBall ? lineU + (bu - 21.5) * 0.5 : holdU;
    if (tc.hasBall && Math.abs(bv) < 15) u = Math.min(u, Math.max(18, (tc.oppHigh ?? 105) - 3)); // rest defence: centre-backs stay goal-side of their highest forward
  }
  // out of possession the block slides across toward the ball side (far-side players tuck in)
  let v = bv * (tc.hasBall ? 1.0 : 0.82) + bz * (tc.hasBall ? 0.22 * w : role === 'DF' ? 0.33 : role === 'MF' ? 0.3 : 0.14);
  if (tc.hasBall && role !== 'DF') {
    u += Math.sin(m.time * 0.45 + p.id * 1.7) * 3.5;
    v += Math.sin(m.time * 0.35 + p.id * 2.3) * 3;
  }
  // midfield supports the carrier into the final third (edge-of-box / cut-back options), defenders step up behind
  if (tc.hasBall && bUp > 60) {
    if (role === 'MF') { u = Math.max(u, Math.min(bUp - 9 - (p.slot === 6 ? 3 : 0), tc.line - 5)); v = bv * 0.85 + bz * 0.35; }
    else if (role === 'DF') u = Math.max(u, Math.min(bUp - 26, 70));
    if (bUp > 72 && m.ball.owner != null && m.ball.owner !== p.id) { // final third: cut-back, far post, edge of box, overlap
      const sgn = Math.sign(bz) || 1;
      if (p.slot === 6) { u = Math.min(bUp - 7, 94); v = -sgn * 3; }          // penalty-spot cut-back option
      else if (p.slot === 5 || p.slot === 7) { u = Math.min(bUp - 12, 88); v = (p.slot === 5 ? -1 : 1) * 14; } // edge-of-box angles both sides
      else if (p.slot === 8 || p.slot === 10) { if (Math.sign(bv) !== sgn) { u = Math.min(tc.line - 0.5, 100); v = -sgn * 8; } else { u = Math.min(bUp + 2, tc.line - 0.5); v = sgn * 26; } } // far-post runner / wide outlet
    }
  }
  if (tc.hasBall && !m.human[p.team] && role === 'DF' && (p.slot === 1 || p.slot === 4) && bUp > 48 && Math.sign(bz) === Math.sign(bv) && Math.abs(bz) > 7) u = Math.max(u, Math.min(bUp - 7, 80)); // ball-side full-back joins in
  // fullback overlap behind a winger / wide carrier
  if (tc.hasBall && role === 'DF' && (p.slot === 1 || p.slot === 4) && m.ball.owner != null) {
    const ow = m.players[m.ball.owner];
    if (ow.team === p.team && ow.id !== p.id && Math.sign(ow.z) === Math.sign(bv) && Math.abs(ow.z) > 12 && d * ow.x + HL > 50) {
      u = Math.min(d * ow.x + HL + 7, 94); v = Math.sign(bv) * clamp(Math.abs(ow.z) + 4, 24, 31);
    }
  }
  // late arrivals into the box when the ball is wide in the attacking third
  if (tc.hasBall && role !== 'DF' && role !== 'GK' && bUp > 72 && Math.abs(bz) > 17) {
    const spots = { 8: [-5, -4], 9: [-11, 0], 10: [-7.5, 8], 7: [-19, 8], 5: [-19, -8], 6: [-16, 0] };
    const sp = spots[p.slot];
    const side = Math.sign(bz) || 1;
    if (sp && Math.abs(p.z - bz) > 4 && m.ball.owner !== p.id) { u = 105 + sp[0]; v = -side * sp[1]; }
  }
  const pocket = tc.hasBall && role !== 'DF' && role !== 'GK' && m.ball.owner !== p.id && (bUp > 72 || (m.human[p.team] && bUp > 28));
  if (pocket) { // find a pocket: step away from nearby defenders (the user's team-mates do it all over the pitch: on hard they are marked tight)
    let sx = d * (u - HL), sz = v; const PR = bUp > 72 ? 4.5 : 6;
    for (let it = 0; it < 2; it++) for (const o of m.players) {
      if (o.team === p.team || o.off) continue;
      const dd = Math.hypot(o.x - sx, o.z - sz);
      if (dd < PR && dd > 0.1) { sx += ((sx - o.x) / dd) * (PR - dd) * 0.6; sz += ((sz - o.z) / dd) * (PR - dd) * 0.6; }
    }
    u = d * sx + HL; v = sz;
  }
  const D = m.directives?.[p.team];
  if (D && role !== 'GK') {
    if (role === 'DF') u += D.line === 'high' ? 6 : D.line === 'deep' ? -5 : 0;
    else u += D.mentality === 'attack' ? 6 : D.mentality === 'defend' ? -7 : 0;
    if (role === 'DF' && tc.hasBall) u += D.mentality === 'attack' ? 4 : D.mentality === 'defend' ? -5 : 0;
    if (D.focus && tc.hasBall && role !== 'DF') v += (D.focus === 'centre' ? -v * 0.25 : (D.focus === 'left' ? -1 : 1) * tc.d * 4); // overload the chosen channel
  }
  const instruction = m.teams[p.team].sheet.instruction;
  if (!tc.hasBall && role !== 'GK') {
    if (instruction === 'press') { u += role === 'DF' ? 6 : 8; v *= 0.94; }
    if (instruction === 'deep') { u -= role === 'FW' ? 13 : 8; v *= 0.85; }
  }
  v = clamp(v, -31, 31); u = clamp(u, 2, 103);
  return { x: d * (u - HL), z: v };
}

function go(p, cmd, tx, tz, urgent = false) {
  const dx = tx - p.x, dz = tz - p.z, dist = Math.hypot(dx, dz);
  if (dist < 0.35) { cmd.dx = 0; cmd.dz = 0; return dist; }
  const mag = clamp(dist / 2.2, 0, 1) * (urgent ? 1 : clamp(0.4 + dist / 30, 0.4, 0.85));
  cmd.dx = (dx / dist) * mag; cmd.dz = (dz / dist) * mag;
  cmd.sprint = urgent ? dist > 4 : dist > 22;
  return dist;
}

// Receiver lock-on: the intended receiver (AI, or human with neutral/blended stick) moves onto the ball path,
// slows and traps. While a pass to a human is being struck, the stick is ignored.
export function receiveAssist(m, p, cmd) {
  const b = m.ball, tc = m.tc[p.team], ps = b.pass;
  const lock = m.recvLock[p.team];
  const pending = lock && lock.id === p.id && m.time < lock.until;
  const mine = ps && !ps.resolved && ps.team === p.team && ps.to === p.id && b.owner == null;
  if (!mine) { if (pending) { cmd.dx = 0; cmd.dz = 0; cmd.sprint = false; } return; }
  const hm = Math.hypot(cmd.dx, cmd.dz);
  // Assisted: the receiver always comes onto the ball; the stick only shades his line.
  const assisted = m.opts.assist === 'assisted';
  const w = m.time - ps.t < 0.4 || hm < 0.15 ? 1 : assisted ? (hd(b, p) < 10 ? 0.85 : 0.6) : hd(b, p) < 8 ? 0.55 : 0;
  if (w === 0) return;
  const tgt = tc.chaser === p.id && tc.chaseT ? tc.chaseT : { x: b.x + b.vx * 0.4, z: b.z + b.vz * 0.4 };
  const tmp = { dx: 0, dz: 0, sprint: false };
  go(p, tmp, tgt.x, tgt.z, true);
  cmd.dx = cmd.dx * (1 - w) + tmp.dx * w; cmd.dz = cmd.dz * (1 - w) + tmp.dz * w;
  cmd.sprint = w >= 0.55 ? tmp.sprint : cmd.sprint;
}

export function aiCommand(m, p) {
  const tc = m.tc[p.team];
  const cmd = { dx: 0, dz: 0, sprint: false, kick: null, tackle: 0, skill: false, human: false };
  if (isSetPhase(m.phase)) return setPieceCommand(m, p, tc, cmd);
  if (m.phase !== 'play') return cmd;
  if (p.role === 'GK') return gkCommand(m, p, tc, cmd);
  if (m.ball.owner === p.id) return carrierCommand(m, p, tc, cmd);
  return offBallCommand(m, p, tc, cmd);
}

// ---------------- carrier
function xgOf(p, tc, opps) {
  const gx = tc.d * HL, dx = Math.abs(gx - p.x);
  const dist = Math.hypot(dx, p.z);
  const ang = Math.abs(Math.atan2(GW - p.z, Math.max(dx, 0.3)) - Math.atan2(-GW - p.z, Math.max(dx, 0.3)));
  let xg = 0.5 * ang * Math.exp(-dist / 18);
  let nopp = 99;
  for (const o of opps) {
    const dd = hd(o, p); nopp = Math.min(nopp, dd);
    if (o.role !== 'GK' && dd < dist && distPointSeg(o.x, o.z, p.x, p.z, gx, 0) < 1.4) xg *= 0.6;
  }
  if (nopp < 1.5) xg *= 0.75;
  return { xg, dist, nopp };
}

// Can the pass p->q (given power) be intercepted? Returns min time margin (opp arrival vs ball) in seconds.
function laneMargin(p, q, power, opps) {
  const D = hd(p, q);
  const v0 = groundPassSpeed(D, power);
  const a = 0.7 + 0.06 * v0 * 0.85;
  const tb = (s) => { const disc = v0 * v0 - 2 * a * s; return disc < 0 ? 9 : (v0 - Math.sqrt(disc)) / a; };
  const T = tb(D);
  const tx = q.x + q.vx * T * 0.7, tz = q.z + q.vz * T * 0.7;
  const D2 = Math.hypot(tx - p.x, tz - p.z) || 1;
  let margin = 9;
  for (let s = 2.5; s <= D2 + 0.01; s += 2.5) {
    const f = Math.min(1, s / D2), px = p.x + (tx - p.x) * f, pz = p.z + (tz - p.z) * f, t = tb(s * (D / D2));
    for (const o of opps) {
      const dist = Math.hypot(o.x - px, o.z - pz);
      const to = 0.3 + Math.max(0, dist - 0.8) / 6.8;
      margin = Math.min(margin, to - t);
    }
  }
  const final = tb(D);
  const tr = Math.max(0, Math.hypot(q.x - tx, q.z - tz) - 0.5) / 6.5;
  return { margin, recvMargin: final - tr };
}

function carrierCommand(m, p, tc, cmd) {
  const dir = tc.d, gx = dir * HL, rand = m.rand;
  const opps = m.players.filter((o) => o.team !== p.team && !o.off);
  if (p.oneTwoUntil > m.time) { // one-two: give it straight back into the run of the passer
    const r = m.players[p.oneTwoTo];
    let wallOk = !!r && !r.off;
    if (wallOk && !(p.cmd?.human)) { const ur = dir * r.x + HL; if (ur > tc.line + 0.3 && ur > dir * p.x + HL) wallOk = false; else for (const o of opps) if (hd(o, p) > 1.5 && distPointSeg(o.x, o.z, p.x, p.z, r.x + r.vx * 0.5, r.z + r.vz * 0.5) < 1.3) wallOk = false; if (!wallOk) p.oneTwoUntil = 0; }
    if (wallOk && p.holdT > 0.05) {
      p.oneTwoUntil = 0;
      cmd.kick = { kind: 'through', power: 0.6, targetId: r.id, aim: {} };
      return cmd;
    }
  }
  if (p.thinkT <= 0 || !p.plan) {
    p.thinkT = (0.12 + rand() * 0.15) * m.diff[p.team].think;
    const { xg, dist: dGoal, nopp: nopp0 } = xgOf(p, tc, opps);
    // Against a human side the carrier reads a presser by when he will ARRIVE, not only by how near he is: a man sprinting
    // at him from 5 m is on him in half a second (the user's assisted tackle used to land before the ball was released).
    let nopp = nopp0;
    const vsHuman = m.human[1 - p.team];
    if (vsHuman) for (const o of opps) { if (o.role === 'GK') continue; const ox = p.x - o.x, oz = p.z - o.z, od = Math.hypot(ox, oz); if (od > 8 || od < 0.1) continue;
      const closing = ((o.vx - p.vx) * ox + (o.vz - p.vz) * oz) / od; if (closing > 2) nopp = Math.min(nopp, Math.max(1.2, od - closing * 0.42)); }
    // ...a man arriving on him that fast (v a human side) is played round, not over: no hopeful long ball while he closes (pass 18)
    const pressedH = vsHuman && !m.human[p.team] && nopp < 3.5;
    // ...and the longer a move has gone on, the more directly it is played (stale 0..1 from 4 s to 9 s into the spell; easy only - normal has stale: 0 since pass 18)
    const stale = vsHuman && m.diff[p.team].direct && m.diff[p.team].stale !== 0 ? clamp((m.time - (tc.spellT0 ?? m.time) - 4) / 5, 0, 1) : 0;
    // shoot on expected goals
    if (p.holdT > 0.2 || nopp < 2.2) {
      // Shoot from genuine chances (roughly inside 18-22 m with a sight of goal). A speculative
      // long-range effort is occasional, not the default end of every attack.
      const ment = m.directives?.[p.team]?.mentality;
      // against a human the lower levels play direct football: forward early and a shot when one is on,
      // so the ball changes hands instead of being kept for a minute
      const direct = m.diff[p.team].direct || 0;
      let room = 12; // open grass between the carrier and the goal: with room he carries on instead of shooting from range
      for (const o of opps) { if (o.role === 'GK') continue; const ox = o.x - p.x, oz = o.z - p.z, od = Math.hypot(ox, oz); if (od < room && (ox * dir) / (od || 1) > 0.5) room = od; }
      let carryOn = room > 5 && nopp > 3 && dGoal > 11.5 ? 2.0 : 1;
      // clean through, only the keeper ahead: he takes it on into the area and finishes from close in
      if (room >= 12 && nopp > 1.7 && dGoal > 7.5 && dGoal < 30 && Math.abs(p.z) < 15) { const gk0 = m.players[(1 - p.team) * 11]; if (hd(gk0, p) > 5.5) carryOn = 8; } // (shoots once the keeper has come to him or he is on the six-yard line)
      // a team-mate much better placed inside the area, onside, with the lane open: square it / slide it in instead of shooting
      p.feed = null;
      if (dGoal > 11) { let fb = Math.max(0.1, xg * 1.7 + 0.03); const pu0 = dir * p.x + HL;
        for (const q of m.players) { if (q.team !== p.team || q.id === p.id || q.off || q.role === 'GK' || q.state !== 'free') continue;
          const D = hd(p, q), uq = dir * q.x + HL; if (D < 4 || D > 20 || uq < 86 || Math.abs(q.z) > 13 || uq > Math.max(tc.line, pu0) + 0.1) continue;
          const xq = xgOf(q, tc, opps); if (xq.xg < fb || xq.nopp < 1.6) continue;
          let clear = true; for (const o of opps) if (hd(o, p) > 1.3 && distPointSeg(o.x, o.z, p.x, p.z, q.x + q.vx * 0.3, q.z + q.vz * 0.3) < 1.5) { clear = false; break; }
          if (clear) { fb = xq.xg; p.feed = q.id; } } }
      // (pass 19: v a human side the CPU takes a chance inside 20 m more readily - x0.6 on the threshold - its attacks used to die there)
      const thr = ((nopp < 2.2 ? 0.03 : 0.04) + rand() * 0.04) * (ment === 'attack' ? 0.8 : ment === 'defend' ? 1.25 : 1) * (direct ? 0.8 : 1) * (1 - 0.3 * stale) * carryOn * (dGoal < 16.5 && carryOn === 1 ? 0.55 : 1) * (vsHuman && !m.human[p.team] && dGoal < 20 ? 0.6 : 1); // inside the area a half-chance is taken (blocks, corners and rebounds follow)
      if (p.feed == null && (xg > thr || (dGoal < (vsHuman ? 25 : 27) && xg > 0.02 && rand() < (direct ? 0.03 : 0.02) + 0.04 * stale))) {
        p.plan = null;
        cmd.kick = { kind: 'shoot', power: 0.55 + rand() * 0.4, aim: {} };
        return cmd;
      }
    }
    const inOwnThird = dir * p.x < -HL + 25;
    const wide = Math.abs(p.z) > 17 && dir * p.x > HL - 32;
    const mates = m.players.filter((q) => q.team === p.team && q.id !== p.id && !q.off);
    // second-last defender line (offside)
    let bestS = -9, bestQ = null, bestKind = 'pass', bestCross = false;
    // a man closed down outside the final third sets the ball back or square first time instead of holding it
    const layoff = nopp < 3.5 && dir * p.x + HL < 80 && m.diff[p.team].think < 2;
    for (const q of mates) {
      const dx = q.x - p.x, dz = q.z - p.z, D = Math.hypot(dx, dz);
      if (D < 4 || D > 42) continue;
      { const uq = dir * q.x + HL; if (uq > HL && uq > dir * p.x + HL && uq > tc.line + 0.2 + Math.abs(rand.gauss()) * 2.0 && rand() > 0.1) continue; } // would be offside (sometimes misjudged)
      let open = 99;
      for (const o of opps) open = Math.min(open, Math.hypot(o.x - (q.x + q.vx * 0.5), o.z - (q.z + q.vz * 0.5)), vsHuman ? Math.hypot(o.x + o.vx * 0.6 - (q.x + q.vx * 0.6), o.z + o.vz * 0.6 - (q.z + q.vz * 0.6)) : 99); // (v a human: also where the men running at him will be)
      const power = clamp(0.35 + D / 60, 0.3, 0.95);
      const lm = laneMargin(p, q, power, opps);
      // v a human: the man closing him down is judged where he will be as the ball leaves - a pass along the line he is
      // running in on is a present to him (the user's player used to pick off one CPU pass in three this way)
      if (vsHuman) for (const o of opps) { const od = hd(o, p); if (od > 5.5 || o.role === 'GK') continue; const ox = o.x + o.vx * 0.3, oz = o.z + o.vz * 0.3;
        if ((ox - p.x) * dx + (oz - p.z) * dz > 0 && Math.min(distPointSeg(ox, oz, p.x, p.z, q.x, q.z), distPointSeg(o.x, o.z, p.x, p.z, q.x, q.z)) < 1.1) { lm.margin = Math.min(lm.margin, -0.3); break; } }
      const pu = dir * p.x + HL, uq = dir * q.x + HL;
      const cutback = pu > 89 && Math.abs(p.z) > 6 && uq > 82 && uq < pu - 2 && Math.abs(q.z) < 14;
      let s = 0.085 * (dir * dx) - (dir * dx < -3 && !cutback ? (layoff ? 0.1 : 0.5) : 0) + (cutback ? 1.3 : 0) + 0.1 * Math.min(open, 8) + 1.4 * Math.min(Math.max(lm.margin, -0.5), 0.8) + 0.8 * Math.min(Math.max(lm.recvMargin, -0.5), 1) - (D < 7 ? 0.5 : 0) - 0.02 * Math.max(0, D - 25) + (rand() - 0.5) * (0.4 + 2 * (m.diff[p.team].risk || 0)); // weaker sides misjudge passes more often
      let kind = 'pass', cross = false;
      if (lm.margin < 0.2 && lm.margin >= 0.05) s -= 0.5;
      if (q.role === 'GK') s -= inOwnThird && nopp < 3 ? 0.2 : 1.2;
      if (lm.margin < 0.12) {
        if (D > 22 && open > (vsHuman ? 6.5 : 4.5) && dir * dx > 10) { kind = 'lob'; s -= pressedH ? 4.0 : 2.0; } // (under the user's press a lofted ball over him was lost two times in three)
        else s -= 2.4;
      } else if (dir * dx > 8 && dir * q.vx > 1.5 && lm.margin > 0.3 && D > 12 && open > 3 && rand() < 0.8) { kind = 'through'; s += 0.2; }
      if (wide && dir * q.x > HL - 20 && Math.abs(q.z) < 13 && open > 1.8) {
        if (lm.margin > 0.25 && D < 26 && rand() < 0.65) { kind = 'pass'; s += 1.5; } // the lane along the ground is open: a low ball to feet, not a hanging cross
        else { kind = 'lob'; cross = true; s += 1.3; } }
      if (p.feed === q.id) { kind = 'pass'; cross = false; s += 2.2; }
      { const DF2 = m.directives?.[p.team];
        if (DF2?.focus) { const side = q.z * dir; s += DF2.focus === 'centre' ? (Math.abs(q.z) < 11 ? 0.3 : -0.1) : ((DF2.focus === 'left' ? side < -9 : side > 9) ? 0.35 : 0); }
        if (DF2?.mentality === 'attack') s += 0.03 * (dir * dx); else if (DF2?.mentality === 'defend' && dir * dx < 0) s += 0.25;
        if (DF2?.tempo === 'fast' && kind === 'through') s += 0.2;
        if (m.diff[p.team].direct && kind !== 'lob') s += (lm.margin > 0.3 ? 0.03 * Math.min(dir * dx, 18) : 0) - (dir * dx < -2 && !layoff ? 0.4 : 0); } // direct, not blind: forward early when the lane is there
      if (m.time - (tc.wonAt ?? -9) < 3.5 && kind !== 'lob' && lm.margin > 0.45 && open > 3 && dir * dx > 3) s += 0.035 * Math.min(dir * dx, 20);
      if (stale && !cutback && p.feed !== q.id) s += stale * (lm.margin > 0.3 && open > 2.5 ? 0.04 * clamp(dir * dx, 0, 20) : 0) - stale * (dir * dx < 2 ? 0.45 : 0); // a move that has gone on: forward or not at all
      if (s > bestS) { bestS = s; bestQ = q; bestKind = kind; bestCross = cross; }
    }
    { // a ball in behind for a forward on the shoulder of the last man: he is onside as it is struck and runs onto it
      const pu = dir * p.x + HL, L = tc.line;
      // v a human side caught with its back line high (often still pushed up after its own attack) the ball is also played in
      // behind from deeper - into the half it has left open (this was never considered with the line under 48 m from our goal)
      const high = vsHuman && L <= 48;
      if (L > (vsHuman ? 25 : 48) && L < 90 && pu > (high ? 12 : 28) && pu < L - 4 && p.holdT > 0.25) for (const q of mates) {
        if (q.role !== 'FW' || q.state !== 'free') continue;
        const uq = dir * q.x + HL;
        const onL = vsHuman ? Math.max(L, HL) : L; // (no offside in his own half: against a high line he may already be past it)
        if (uq < L - 4 || uq > onL + 0.1 + Math.abs(rand.gauss()) * 1.2) continue; // level at best (now and then he has gone too early)
        const T = { x: dir * (Math.min(Math.max(L, Math.min(uq, onL)) + 5.5, 98) - HL), z: q.z - sign(q.z) * Math.min(Math.abs(q.z), 2.5) };
        const D = hd(p, T), run = hd(q, T);
        if (D < 10 || D > 34) continue;
        let ok = true, gap = 6;
        for (const o of opps) {
          const od = hd(o, T);
          if (o.role === 'GK') { if (od < 9) ok = false; continue; }
          gap = Math.min(gap, od - run);
          if (hd(o, p) > 1.5 && distPointSeg(o.x, o.z, p.x, p.z, T.x, T.z) < 1.6) ok = false; // somebody stands in the lane
        }
        if (!ok || gap < 0.3) continue;
        const sB = 1.15 + (vsHuman ? 0.3 : 0) + 0.12 * gap + (rand() - 0.5) * 0.6 - (D > 26 ? 0.3 : 0) + (m.directives?.[p.team]?.tempo === 'fast' ? 0.2 : 0);
        if (sB > bestS) { bestS = sB; bestQ = q; bestKind = 'through'; bestCross = false; p.planBehind = m.time; }
      }
    }
    let playNow = false;
    if (tc.deep && m.time < tc.deep.until && tc.deep.id !== p.id) { // the runner from deep: slide it into the gap as he arrives on the line
      const q = m.players[tc.deep.id], L = tc.line, uq = dir * q.x + HL, pu = dir * p.x + HL;
      if (!q.off && q.state === 'free' && uq > L - 8 && uq <= Math.max(L, pu) + 0.15 + Math.abs(rand.gauss()) * 1.5 && dir * q.vx > 2.5 && pu < 96) {
        const T = { x: dir * (Math.min(Math.max(L, uq) + 7, 99) - HL), z: tc.deep.z * 0.8 + q.z * 0.2 };
        const D = hd(p, T), run = hd(q, T);
        let ok = D > 8 && D < 36, gap = 6;
        if (ok) for (const o of opps) {
          const od = hd(o, T);
          if (o.role === 'GK') { if (od < 8) ok = false; continue; }
          gap = Math.min(gap, od - run + (dir * o.vx < 1 ? 1.2 : 0)); // a flat-footed defender has to turn
          if (hd(o, p) > 1.5 && distPointSeg(o.x, o.z, p.x, p.z, T.x, T.z) < (vsHuman ? 1.4 : 2.2)) ok = false; // (v a human: a lane of 1.4 m will do - the 2.2 m one almost never existed)
        }
        if (ok && gap > 1.2 && nopp > 1.8) { const sB = 1.3 + (vsHuman ? 0.5 : 0) + 0.12 * Math.min(gap, 5) + (rand() - 0.5) * 0.5; if (sB > bestS) { bestS = sB; bestQ = q; bestKind = 'through'; bestCross = false; playNow = p.holdT > 0.2; } }
        if (bestQ === q && playNow) p.planDeep = m.time;
      }
    }
    let space = 14;
    for (const o of opps) {
      const dx = o.x - p.x, dz = o.z - p.z, D = Math.hypot(dx, dz);
      if (D > 14) continue;
      const cos = (dx * dir) / (D || 1);
      if (cos > 0.55) space = Math.min(space, D);
    }
    // in his own half a player with a presser arriving moves the ball on instead of waiting to be tackled
    const hurried = p.role !== 'FW' && dir * p.x < 5 && nopp < 5 && m.diff[p.team].think < 2;
    let driveH = 0;
    if (vsHuman && !m.human[p.team] && p.role !== 'GK') { // v a human side: run at the block when nobody stands in front of him (pass 17)
      const pu = dir * p.x + HL; let front = 99;
      for (const o of opps) { if (o.role === 'GK') continue; const ox = o.x - p.x, oz = o.z - p.z, od = Math.hypot(ox, oz); if ((ox * dir) / (od || 1) > 0.35) front = Math.min(front, od); }
      if (pu > 50 && pu < 92 && front > 3.5 && nopp > 2.4 && p.stamina > 0.3) driveH = clamp((front - 3.5) / 3, 0.3, 1);
    }
    const dribS = driveH + 0.5 + 0.09 * Math.min(space, 10) - (nopp < 2.5 ? 0.55 : 0) + (dir * p.x > 15 ? 0.2 : 0) - (hurried ? 0.45 : layoff ? 0.25 : 0) + 0.3 * stale * (space > 5 ? 1 : 0);
    const DC = m.directives?.[p.team], tempo = DC?.tempo === 'fast' ? 0.55 : DC?.tempo === 'slow' ? 1.8 : typeof DC?.tempo === 'number' ? clamp(1 / DC.tempo, 0.4, 2.5) : 1;
    const minHold = layoff ? 0.1 : nopp < 2.2 ? 0.35 : hurried ? 0.3 : (0.4 + rand() * 0.45) * tempo; // (was 0.6-1.2 s: the ball is moved on a touch sooner)
    if (hurried && nopp < 4 && p.holdT > 0.3 && bestS < dribS + 0.45 && p.role !== 'GK' && !pressedH) {
      // pressed at the back with nothing safe on: go long over the press to the freest man upfield
      let lq = null, ls = 2.5;
      for (const q of mates) {
        const fwd = dir * (q.x - p.x); if (fwd < 22 || fwd > 50 || q.role === 'GK' || dir * q.x + HL > tc.line) continue;
        let open = 99; for (const o of opps) open = Math.min(open, hd(o, q));
        const sc = Math.min(open, 8) + (q.role === 'FW' ? 1.5 : 0) + rand() * 2;
        if (sc > ls) { ls = sc; lq = q; }
      }
      if (lq) { cmd.kick = { kind: 'lob', power: 0.8, targetId: lq.id, aim: {} }; return cmd; }
    }
    const crossNow = bestCross && p.holdT > 0.35 && rand() < 0.7;
    if (bestQ && p.feed === bestQ.id && p.holdT > 0.12) playNow = true;
    const trans = m.time - (tc.wonAt ?? -9) < 3.5; // just won it: the first pass goes forward, early
    // open grass ahead and nobody on him: he drives forward with the ball instead of moving it square or back
    // (a pass that gains real ground, a cut-back or a feed into the area is still played)
    const pu1 = dir * p.x + HL;
    const drive = !m.human[p.team] && p.role !== 'GK' && space >= 9 && nopp > 4 && pu1 > 12 && pu1 < 84 && p.stamina > 0.3 && bestQ && !playNow && !crossNow && dir * (bestQ.x - p.x) < 9 && p.feed !== bestQ.id ? 1.6 : 0;
    if (bestQ && (playNow || p.holdT > minHold * (trans && dir * (bestQ.x - p.x) > 4 ? 0.35 : 1)) && (crossNow || bestS > dribS + 0.1 + drive)) {
      const D = hd(p, bestQ), fwd = dir * (bestQ.x - p.x), pu = dir * p.x + HL;
      // wall pass: a short ball into a team-mate's feet with a defender in front and grass behind him - give it and go
      const wall = bestKind === 'pass' && !bestCross && D > 5 && D < 15 && fwd > -2 && pu > 38 && pu < 88 && p.role !== 'DF' && space < 8 && space > 2 && bestQ.role !== 'GK' && pu + 14 < tc.line + 6 && rand() < 0.4;
      if (wall) m.dbg.wall = (m.dbg.wall || 0) + 1; if (p.planBehind === m.time && bestKind === 'through') { const k0 = 'behind' + p.team; m.dbg[k0] = (m.dbg[k0] || 0) + 1; } if (playNow && p.planDeep === m.time) m.dbg.deepPass = (m.dbg.deepPass || 0) + 1;
      cmd.kick = { kind: bestKind, power: bestCross ? 0.75 : clamp(0.35 + D / 60, 0.3, 0.95), targetId: bestQ.id, aim: { cross: bestCross, ...(wall ? { oneTwo: true } : {}) } };
      return cmd;
    }
    if ((inOwnThird || (dir * p.x < 0 && Math.abs(p.z) > HW - 9 && nopp < 2.4)) && nopp < 3.2 && p.role !== 'FW' && !m.human[p.team] && (bestS < dribS + 0.3 || !bestQ) && rand() < 0.8) { // (also: hemmed in against the touchline in his own half)
      const toLine = Math.abs(p.z) > 6 ? sign(p.z) : (rand() < 0.5 ? 1 : -1);
      cmd.kick = { kind: 'clear', power: 0.6 + rand() * 0.35, aim: { dx: dir * (0.35 + rand() * 0.45), dz: toLine * (0.7 + rand() * 0.3) } }; // (pass 22) under pressure in his own third he puts it into the stands on his side (it used to go 30-60 deg off straight upfield, often back into play)
      return cmd;
      cmd.kick = { kind: 'clear', power: 0.55 + rand() * 0.3, aim: { dx: dir * (0.55 + rand() * 0.4), dz: toLine * (0.5 + rand() * 0.5) } };
      return cmd;
    }
    if (inOwnThird && nopp < 3.2 && rand() < 0.05 && bestQ) {
      cmd.kick = { kind: 'lob', power: 0.8, targetId: bestQ.id, aim: {} };
      return cmd;
    }
    // dribble direction (wingers keep width until the final third)
    const u = dir * p.x + HL;
    let bx = gx - p.x, bz = Math.abs(p.z) > 17 ? (u < 80 ? 0 : -p.z * 0.25) : -p.z * 0.25;
    const bl = Math.hypot(bx, bz) || 1; bx /= bl; bz /= bl;
    let rx = 0, rz = 0;
    for (const o of opps) {
      const dx = p.x - o.x, dz = p.z - o.z, D = Math.hypot(dx, dz);
      if (D < 9 && D > 0.1) {
        const ahead = ((o.x - p.x) * bx + (o.z - p.z) * bz) / D;
        if (ahead > -0.2) { rx += (dx / D) * (1 / D); rz += (dz / D) * (1 / D); }
      }
    }
    let fx = bx + 2.8 * rx, fz = bz + 2.8 * rz;
    if (Math.abs(p.z) > HW - 4) fz -= sign(p.z) * 0.6;
    if (Math.abs(p.z) > HW - 2.5 && fz * p.z > 0) fz = -sign(p.z) * 0.15; // never steered over the touchline (a chaser on the inside used to push him off the pitch with the ball)
    const fl = Math.hypot(fx, fz) || 1;
    p.plan = { dx: fx / fl, dz: fz / fl, sprint: space > 6 && p.stamina > 0.25 };
    if (nopp < 1.8 && rand() < 0.05 && p.skillT <= 0) p.plan.skill = true;
  }
  cmd.dx = p.plan.dx; cmd.dz = p.plan.dz; cmd.sprint = p.plan.sprint;
  { // ball got away behind / to the side: go and retrieve it before continuing
    const bb = m.ball, tx = bb.x - p.x, tz = bb.z - p.z, td = Math.hypot(tx, tz);
    if (td > 1.1 && (tx * p.plan.dx + tz * p.plan.dz) / td < 0.3) { cmd.dx = tx / td; cmd.dz = tz / td; cmd.sprint = td > 2.5; }
  }
  if (p.plan.skill) { cmd.skill = true; p.plan.skill = false; }
  return cmd;
}

// ---------------- off-ball
function challenge(m, p, owner, cmd) {
  const b = m.ball;
  if (p.tackleCd > 0 || b.hold) return;
  let grace = m.diff[p.team].grace ?? 0.3;
  if (m.human[owner.team]) { // the user's receiver is given time to settle - but not one who has turned his back on play (facing his own goal)
    // or who took the ball with a man already on him: a defender may tackle him far sooner (pass 16)
    if (m.dir[owner.team] * Math.cos(owner.facing) < -0.3) grace *= 0.4;
    if ((owner.rcvNear ?? 9) < 3) grace *= 0.45;
  }
  if (owner.holdT < grace) return; // a moment on the ball after receiving
  const gap = hd(b, owner), dist = hd(p, owner), ballDist = hd(b, p);
  if (owner.protectT > 0 && gap < 0.85) return;
  // he is already striking it: a lunge now arrives after the ball has gone (the commonest wasted tackle) - stay on the feet
  if (owner.state === 'kick' && owner.kick && !owner.kick.done && (owner.kick.delay || 0.2) - owner.stateT < 0.12) return;
  if (dist > 4.3 && ballDist > 3.2) return;
  const goalSide = (p.x - owner.x) * m.dir[owner.team] >= -0.5;
  // Judge the ball at standing-tackle contact, including the defender's momentum.
  const reach = Math.hypot(b.x + (b.vx - p.vx) * 0.13 - p.x, b.z + (b.vz - p.vz) * 0.13 - p.z);
  const bodyBetween = dist + 0.22 < ballDist && distPointSeg(owner.x, owner.z, p.x, p.z, b.x, b.z) < (owner.shield ? 0.47 : 0.30);
  const intent = m.diff[p.team].tackle;
  { // (pass 26) chasing a carrier from behind, running with him (within ~35 deg of his run) and keeping up: a toe-poke round his
    // legs to a ball ahead of him (a steal; actions.tackleContact gives it +0.3 m of reach and judges the timing for the foul)
    const run = Math.hypot(owner.vx, owner.vz), ps = Math.hypot(p.vx, p.vz);
    if (run > 1.5 && ps > 1.5 && !owner.shield) {
      const hx = owner.vx / run, hz = owner.vz / run, al = (p.x - owner.x) * hx + (p.z - owner.z) * hz, lat = Math.abs((p.x - owner.x) * hz - (p.z - owner.z) * hx);
      // (pass 27) beside him at pace - his body half a metre or more to the man's side, from a stride back to just ahead - is a shoulder
      // challenge (the same geometry actions.tackleContact now calls a barge), checked before the steal from behind
      // (pass 28: the man at 2 m/s+, was 3.5 - as in actions.tackleContact)
      if (run >= 2.0 && ps >= 4.5 && lat >= 0.45 && al >= -0.95 && al <= 0.6 && (p.vx * hx + p.vz * hz) / ps >= 0.6 && dist < 1.5 && ballDist < 1.7) {
        if (m.rand() < 0.5 * intent) cmd.tackle = 1;
        return;
      }
      if (al < -0.2 && (p.vx * hx + p.vz * hz) / ps >= 0.85 && ps >= run - 0.3 && dist < 1.45 && ballDist < 1.85) {
        if (m.rand() < 0.2 * intent) cmd.tackle = 1;
        return;
      }
    }
  }
  // ...and where the lunge itself will have taken him by then: a standing tackle only travels ~0.7 m in its first 0.2 s
  // whatever pace he arrived at, so a ball knocked on by a carrier at speed is out of reach again before the foot gets there
  // (these lunges at a heavy touch were the commonest tackle that hit nothing)
  let lunge = 0;
  { const lx = b.x + b.vx * 0.13 - p.x, lz = b.z + b.vz * 0.13 - p.z, ll = Math.hypot(lx, lz) || 1;
    lunge = Math.hypot(b.x + b.vx * 0.2 - p.x - (lx / ll) * 0.67, b.z + b.vz * 0.2 - p.z - (lz / ll) * 0.67); }
  if (!bodyBetween && (reach <= 1.7 || ballDist < 1.3) && lunge <= 1.15) {
    const rate = gap > 0.8 ? 0.42 : goalSide ? 0.22 : 0.14;
    const shy = owner.cmd?.human && m.opts.assist === 'assisted' && gap <= 0.8 ? 0.6 : 1; // the user's close control is respected
    if (m.rand() < rate * intent * shy) cmd.tackle = 1;
    return;
  }
  if (gap < 0.95 || reach > 3.1 || !goalSide || Math.hypot(p.vx, p.vz) < 2.5) return;
  const inOwnBox = m.dir[p.team] * p.x + HL < BOX_DEPTH && Math.abs(p.z) < BOX_HALF_W;
  if (m.rand() < (inOwnBox ? 0.018 : 0.052) * intent) cmd.tackle = 2;
}

function offBallCommand(m, p, tc, cmd) {
  const b = m.ball, rand = m.rand;
  const owner = b.owner != null ? m.players[b.owner] : null;
  const oppHas = owner && owner.team !== p.team;
  // First-time finish: a ball arriving at his feet inside the area with a sight of goal is struck without a touch.
  if (!owner && !m.human[p.team] && p.state === 'free' && p.kickCd <= 0 && !b.shot && b.y < 0.9 && m.traj && (tc.chaser === p.id || (b.pass && !b.pass.resolved && b.pass.to === p.id && b.pass.team === p.team))) {
    const gxo = tc.d * HL, dG = Math.hypot(gxo - p.x, p.z);
    if (dG < 15 && Math.abs(p.z) < 13 && hd(p, b) < 3.1) {
      const s6 = m.traj[5];
      if (s6 && s6.y < 0.7 && Math.hypot(p.x + p.vx * 0.2 - s6.x, p.z + p.vz * 0.2 - s6.z) < 0.95) {
        const opps = m.players.filter((o) => o.team !== p.team && !o.off);
        if (xgOf(p, tc, opps).xg > 0.075 && rand() < 0.9) { m.dbg.first = (m.dbg.first || 0) + 1; cmd.kick = { kind: 'shoot', power: 0.5 + rand() * 0.3, aim: { first: true } }; return cmd; }
      }
    }
  }
  if (tc.chaser === p.id && tc.chaseT) {
    if (!oppHas || !owner) {
      go(p, cmd, tc.chaseT.x, tc.chaseT.z, true);
      // Chasing a rolling ball from behind: the meeting point is always just ahead, and easing off into it
      // means trailing the ball a stride away for seconds. Run through it at full pace.
      const cl = Math.hypot(cmd.dx, cmd.dz);
      if (!owner && cl > 0.01 && cl < 1 && Math.hypot(b.vx, b.vz) > 1.5 && hd(p, b) > 0.8 && b.y < 1.2) { cmd.dx /= cl; cmd.dz /= cl; cmd.sprint = hd(p, b) > 1.8; }
      return cmd;
    }
    // contain the carrier: close down, then jockey goal-side and only strike when the ball is exposed
    const dist = hd(p, owner), gap = hd(b, owner);
    const gx = tc.ownGoalX, vx = gx - owner.x, vz = -owner.z, l = Math.hypot(vx, vz) || 1;
    const closing = ((p.vx - owner.vx) * (owner.x - p.x) + (p.vz - owner.vz) * (owner.z - p.z)) / Math.max(dist, 0.1);
    const ospd = Math.hypot(owner.vx, owner.vz);
    const goalSide = d(tc, p.x) < d(tc, owner.x) + 0.3;
    if (!goalSide && ospd > 3) {
      // beaten: recover on the shortest line toward goal-side of the ball, flat out
      const lead = clamp(dist / 7, 0.15, 0.9);
      go(p, cmd, owner.x + owner.vx * lead + (vx / l) * 1.2, owner.z + owner.vz * lead + (vz / l) * 1.2, true);
    } else if (dist > 7 || (dist > 4 && closing < 5)) {
      // close down along the carrier's path, arriving between him and the goal
      const lead = clamp(dist / 9, 0.2, 1.0), off = Math.min(2, dist * 0.25);
      const target = gap > 1.25 ? b : owner;
      go(p, cmd, target.x + owner.vx * lead + (vx / l) * off, target.z + owner.vz * lead + (vz / l) * off, true);
    } else if (ospd > 4.2) {
      // a carrier at pace: do not plant the feet. Turn and run with him goal-side,
      // showing him away from goal until the ball is within a stride.
      const lead = 0.32, cushion = clamp(dist * 0.55, 0.9, 1.8);
      const ballSide = gap > 0.8 && hd(p, b) < dist + 0.2 && hd(p, b) < 3;
      if (ballSide) go(p, cmd, b.x + b.vx * 0.12, b.z + b.vz * 0.12, true);
      else go(p, cmd, owner.x + owner.vx * lead + (vx / l) * cushion, owner.z + owner.vz * lead + (vz / l) * cushion, true);
    } else if (ospd < 1 && dist < 3.2 && !b.hold && m.time - (m.stillSince ?? m.time) > clamp(1.25 - 0.65 * m.diff[p.team].tackle, 0.5, 1.0)) {
      // the carrier has stood still on the ball (shielding it, or simply waiting): after a beat he is not jockeyed for ever -
      // the presser goes round to the ball's side of him and challenges for it (a still human carrier with the ball on his far
      // side used to freeze the game: the defender parked 1.3 m off him and his body was always between them)
      const ux = b.x - owner.x, uz = b.z - owner.z, ul = Math.hypot(ux, uz) || 1;
      go(p, cmd, b.x + (ux / ul) * 0.3, b.z + (uz / ul) * 0.3, true);
    } else {
      // Brake before meeting a runner head-on. From the goal side, an upright
      // defender can still shift onto either exit of a feint.
      const cushion = closing > 5 && dist > 2.5 ? 2.3 : 1.0;
      // Close on the exposed side rather than running into the carrier's back.
      const exposed = clamp((gap - 0.45) / 1.2, 0, 1);
      const tx = owner.x + (vx / l) * (cushion - 0.6 * exposed);
      const tz = owner.z + (vz / l) * (cushion - 0.6 * exposed);
      const ballSide = gap > 0.8 && hd(p, b) < dist + 0.2 && hd(p, b) < 4;
      if (ballSide) go(p, cmd, b.x + b.vx * 0.12, b.z + b.vz * 0.12, true);
      else go(p, cmd, tx + (b.x - owner.x + b.vx * 0.10) * exposed, tz + (b.z - owner.z + b.vz * 0.10) * exposed, dist > 2.4);
      cmd.jockey = !ballSide && (dist < 2.8 || closing > 5);
    }
    challenge(m, p, owner, cmd);
    return cmd;
  }
  if (!owner && tc.second === p.id && tc.chaseT && tc.aerial2) { go(p, cmd, tc.chaseT.x, tc.chaseT.z, true); return cmd; }
  if (!owner && tc.second === p.id && tc.chaseT) {
    go(p, cmd, clamp(tc.chaseT.x - tc.d * (tc.secondBall === m.time ? 5 : 2), -HL + 1, HL - 1), clamp(tc.chaseT.z + (tc.secondBall === m.time ? (p.z > tc.chaseT.z ? 2.5 : -2.5) : 0), -HW + 1, HW - 1), true);
    return cmd;
  }
  if (oppHas && tc.second === p.id) {
    const gx = tc.ownGoalX;
    const vx = gx - owner.x, vz = -owner.z, l = Math.hypot(vx, vz) || 1;
    const dsec = hd(p, owner);
    const pc = tc.chaser != null ? m.players[tc.chaser] : null;
    const beaten = pc && d(tc, pc.x) > d(tc, owner.x) + 1;
    const cover = m.pressReq[p.team] || tc.cpress ? 0.8 : dsec < 3 ? 0.9 : beaten ? 1.6 : 4.5;
    go(p, cmd, owner.x + owner.vx * 0.2 + (vx / l) * cover, owner.z + owner.vz * 0.2 + (vz / l) * cover, true);
    challenge(m, p, owner, cmd);
    return cmd;
  }
  if (tc.crash && !owner && p.role !== 'DF' && !(m.human[p.team] && m.controlled[p.team] === p.id)) {
    // follow the shot in: forwards and the advanced midfielders attack the six-yard area either side of the ball's line,
    // the holding midfielder takes the edge of the box for whatever is cleared
    const up = d(tc, p.x);
    if (up > 105 - 34) {
      if (p.slot === 6 || up < 105 - 26) go(p, cmd, tc.d * (HL - 19), clamp(b.z * 0.5 + (p.z > b.z ? 4 : -4), -14, 14), true);
      else go(p, cmd, tc.d * (HL - 6.5), clamp(p.z * 0.5, -8, 8), true);
      return cmd;
    }
  }
  if (p.oneTwoRun > m.time && owner && owner.team === p.team && owner.id !== p.id) { go(p, cmd, p.runX, p.runZ, true); return cmd; }
  if (p.runUntil > m.time && !owner && b.pass && !b.pass.resolved && b.pass.to === p.id && hd(p, b) > 5) { go(p, cmd, p.runX, p.runZ, true); return cmd; }
  if (p.callUntil > m.time && owner && owner.team === p.team) {
    const vx = p.x - owner.x, vz = p.z - owner.z, l = Math.hypot(vx, vz) || 1;
    go(p, cmd, owner.x + (vx / l) * 8, owner.z + (vz / l) * 8, true); return cmd;
  }
  if (tc.deep && tc.deep.id === p.id && m.time < tc.deep.until && owner && owner.team === p.team && !m.restart) {
    const up = d(tc, p.x), L = tc.line;
    if (up < L - 3.2) go(p, cmd, tc.d * (Math.min(L + 6, 101) - HL), tc.deep.z, true);
    else { // level with the last man and the ball not played yet: bend the run along the line, do not stand offside
      const zc = tc.deep.z - sign(tc.deep.z || 1) * Math.min(Math.abs(tc.deep.z), 7);
      go(p, cmd, tc.d * (L - 0.8 - HL), up > L - 0.6 ? p.z : zc, true);
    }
    return cmd;
  }
  // Complete the support run briefly after a successful press wins possession.
  if (owner && owner.team === p.team && m.pressReq[p.team] && tc.pressSecond === p.id && m.time < tc.pressUntil) {
    go(p, cmd, owner.x - tc.d * 2, owner.z + (p.z >= owner.z ? 3 : -3), true); return cmd;
  }
  // formation
  const a = anchor(m, p, tc);
  let tx = a.x, tz = a.z;
  if (tc.hasBall && owner && owner.team === p.team && p.role !== 'GK' && p.id !== tc.runner) {
    // show for the ball: the 2-3 nearest team-mates offer angles ~9-16 m from the carrier
    const dOwn = hd(p, owner);
    const near = m.players.filter((q) => q.team === p.team && !q.off && q.id !== owner.id && q.id !== tc.runner && q.role !== 'GK' && q.state === 'free' && !(q.callUntil > m.time) && !(q.oneTwoRun > m.time)).sort((q1, q2) => hd(q1, owner) - hd(q2, owner)).slice(0, 3);
    const ni = near.findIndex((q) => q.id === p.id);
    if (ni >= 0 && dOwn < 30) {
      const sd = (p.z >= owner.z ? 1 : -1) * (ni === 2 ? -1 : 1);
      // The nearest outlet drops diagonally, especially useful when the carrier is pressed.
      let ox = owner.x + tc.d * (ni === 0 ? -3 : 5 + ni * 2), oz = owner.z + sd * (ni === 0 ? 8 : 10 + ni * 2);
      let nearest = 99, nx = 0, nz = 0;
      for (const o of m.players) { if (o.team === p.team || o.off) continue; const dd = Math.hypot(o.x - ox, o.z - oz); if (dd < nearest) { nearest = dd; nx = o.x; nz = o.z; } }
      if (nearest < 6) { ox += ((ox - nx) / (nearest || 1)) * (6 - nearest); oz += ((oz - nz) / (nearest || 1)) * (6 - nearest); }
      const uo = tc.d * ox + HL; const cap = tc.line - 0.4;
      if (uo > cap) ox = tc.d * (cap - HL);
      if (m.human[p.team] && m.controlled[p.team] === owner.id && tc.d * owner.x + HL > 50) {
        // the user carries it in the opposition half: each of the three outlets picks, within his own sector (lateral / forward on
        // his side / forward on the other side), the onside spot 9-18 m away with the most room and the clearest lane from the ball,
        // preferring the penalty area - a pass a simple player can see (5 m of room, a 2.5 m lane) instead of a man held by his marker (pass 17)
        const capU = Math.max(tc.line, HL) - 0.6; let bsc = -99;
        const angs = ni === 0 ? [80, 100, 120, -80, -100, -120] : ni === 1 ? [20, 40, 60] : [-20, -40, -60, 0];
        for (const a0 of angs) for (const r of [9, 12, 15, 18]) {
          const a = (a0 * (ni === 0 ? 1 : sd)) * Math.PI / 180, cx = owner.x + tc.d * Math.cos(a) * r, cz = owner.z + Math.sin(a) * r, cu = tc.d * cx + HL;
          if (cu > capU || Math.abs(cz) > HW - 2.5 || cu > 104) continue;
          let open = 9, lane = 4;
          for (const o of m.players) { if (o.team === p.team || o.off) continue; open = Math.min(open, Math.hypot(o.x - cx, o.z - cz)); if (hd(o, owner) > 2) lane = Math.min(lane, distPointSeg(o.x, o.z, owner.x, owner.z, cx, cz)); }
          for (const q of near) if (q.id !== p.id) open = Math.min(open, Math.hypot(q.x - cx, q.z - cz) + 3); // (not on top of another outlet)
          const sc = 0.5 * open + 0.8 * lane + 0.06 * tc.d * (cx - owner.x) + (cu > 88.5 && Math.abs(cz) < 20 ? 1 : 0) - 0.04 * Math.hypot(cx - p.x, cz - p.z);
          if (sc > bsc) { bsc = sc; ox = cx; oz = cz; }
        }
      }
      const weight = ni === 0 ? 0.9 : 0.7;
      tx = tx * (1 - weight) + ox * weight; tz = tz * (1 - weight) + clamp(oz, -HW + 3, HW - 3) * weight;
    }
  }
  // (pass 24) build-up while our keeper holds it: the centre-backs split toward the corners of the box and the full-backs offer a
  // throw wide - each to the spot in his own channel with the most room (an opponent standing there is avoided, the reason pass 23's
  // fixed split lost rolls); a defender with no spot with ~6 m of room keeps his place in the shape. AI sides only: the human's own
  // keeper releases it within ~1.5 s, before the shape forms, and with it his side's 3 s turnovers rose 2% -> 11% (pass 24 runs).
  if (!m.human[p.team] && owner && owner.team === p.team && owner.role === 'GK' && owner.state === 'hold' && !m.restart && formationSlot(m, p)[0] === 'DF') {
    const bv = formationSlot(m, p)[2], side = Math.sign(bv) || (p.z >= 0 ? 1 : -1), fb = Math.abs(bv) >= 15, mid = bv === 0;
    const us = mid ? [17, 21] : fb ? [18, 23, 28] : [8, 12, 16], vs = mid ? [0, -6, 6] : fb ? [22, 26] : [14, 18, 22];
    let bsc = -99, sx = 0, sz = 0, room0 = 0;
    for (const u of us) for (const v0 of vs) {
      const cx = tc.d * (u - HL), cz = mid ? v0 : side * v0;
      let room = 14; for (const o of m.players) if (o.team !== p.team && !o.off) room = Math.min(room, Math.hypot(o.x + o.vx * 0.5 - cx, o.z + o.vz * 0.5 - cz));
      for (const q of m.players) if (q.team === p.team && q.id !== p.id && !q.off && q.role !== 'GK') room = Math.min(room, Math.hypot(q.x - cx, q.z - cz) + 4);
      const sc = room - 0.04 * Math.hypot(cx - p.x, cz - p.z);
      if (sc > bsc) { bsc = sc; sx = cx; sz = cz; room0 = room; }
    }
    if (room0 >= 6) { go(p, cmd, sx, sz, hd(p, { x: sx, z: sz }) > 6); return cmd; }
  }
  if (owner && owner.team === p.team && tc.runner === p.id && !m.restart) {
    const ownerUp = tc.d * owner.x + HL;
    const onside = Math.max(tc.line, ownerUp) - 1.1;
    const runUp = Math.min(99, onside, Math.max(ownerUp + 12, tc.d * p.x + HL + 2));
    tx = tc.d * (runUp - HL);
    const side = Math.sign(p.z - owner.z) || (p.slot % 2 ? 1 : -1);
    tz = ownerUp > 77 && Math.abs(owner.z) > 13
      ? -Math.sign(owner.z) * 4.5 : clamp(owner.z + side * 11, -27, 27);
  }
  // a triggered press is collective: the men around the ball lock on to the carrier's nearest outlets
  const pressOn = !!(tc.hunt || (owner && oppHas && tc.trigOwner === owner.id && m.time < tc.trigUntil && tc.chaser != null && m.diff[p.team].tackle > 1)); // hunting a sterile spell, or legend
  const ref = owner || b;
  let tightMark = false;
  if (!tc.hasBall && (p.role !== 'FW' || (pressOn && (tc.hunt || hd(p, ref) < 28)))) {
    // marking: nearest unmarked dangerous opponent near anchor
    let best = null, bd = pressOn && tc.hunt ? 28 : 13;
    for (const o of m.players) {
      if (o.team === p.team || o.off || o.role === 'GK' || o.id === (owner ? owner.id : -1)) continue;
      const dd = Math.hypot(o.x - a.x, o.z - a.z);
      if (dd < bd && !o.markedBy) { /* claim lazily */ }
      if (dd < bd && (!o.markedBy || o.markedBy === p.id || o.markedT !== m.tick)) { bd = dd; best = o; }
    }
    if (best) {
      best.markedBy = p.id; best.markedT = m.tick;
      const gx = tc.ownGoalX, vx = gx - best.x, vz = -best.z, l = Math.hypot(vx, vz) || 1;
      const tight = pressOn && hd(best, ref) < (tc.hunt ? 45 : 26);
      tightMark = tight && !!tc.hunt;
      // a cross or corner in the air: get touch-tight to the man in our box, goal-side
      const crossIn = !owner && b.y > 1.2 && b.pass && b.pass.cross && b.pass.team !== p.team && d(tc, best.x) < 20 && Math.abs(best.z) < 22;
      if (crossIn) tightMark = true;
      const mk = crossIn ? 0.95 : tight ? 0.88 : m.diff[p.team].mark ?? 0.65, mD = crossIn ? 0.9 : tight ? 1.5 : m.diff[p.team].markD ?? 2.2;
      const mx = best.x + (vx / l) * mD, mz = best.z + (vz / l) * mD;
      tx = a.x * (1 - mk) + mx * mk; tz = a.z * (1 - mk) + mz * mk;
    }
  }
  if (!tc.hasBall && p.role !== 'GK') {
    if (p.lapseT > 0) p.lapseT -= 1 / 60;
    // an occasional lapse in concentration (ball-watching), rarer the better the side; never the men engaging the ball
    else if (p.id !== tc.chaser && p.id !== tc.second && rand() < 0.0005 * (m.diff[p.team].tackle < 0.5 ? 4 : m.diff[p.team].tackle < 1 ? 1.6 : m.diff[p.team].tackle > 1 ? 0.5 : 1)) p.lapseT = 0.8 + rand() * 1.0;
  } else p.lapseT = 0;
  // spacing from teammates
  for (const q of m.players) {
    if (q.team !== p.team || q.id === p.id || q.off) continue;
    const dd = hd(p, q);
    if (dd < 5 && dd > 0.1) { tx += ((p.x - q.x) / dd) * (5 - dd) * 0.5; tz += ((p.z - q.z) / dd) * (5 - dd) * 0.5; }
  }
  // Normal support stays behind the second-last defender or the ball; explicit
  // one-twos and passes into space have already returned above.
  if (owner && owner.team === p.team && !m.restart) {
    // (a forward gambling on the shoulder is a stride beyond the line now and then)
    const cap = Math.max(HL, tc.line, tc.d * owner.x + HL) - 1.2 + (p.role === 'FW' && !m.human[p.team] ? 3.3 * Math.max(0, Math.sin(m.time * 0.8 + p.id * 2.1) - 0.45) / 0.55 : 0);
    tx = tc.d * (Math.min(tc.d * tx + HL, cap) - HL);
  }
  tx = clamp(tx, -HL + 1, HL - 1); tz = clamp(tz, -HW + 1.5, HW - 1.5);
  {
    const behind = owner && owner.team === p.team ? (tc.d * owner.x + HL) - (tc.d * p.x + HL) : 0; // metres behind the carrier
    const ahead = tc.d * (tx - p.x);
    const trans = tc.hasBall && owner && owner.team === p.team && m.time - (tc.wonAt ?? -9) < 3.5 && p.role !== 'DF' && ahead > 4 && p.stamina > 0.35; // break forward when the ball is won
    const catchUp = trans || (tc.hasBall && p.role !== 'DF' && (behind > 12 || (ahead > 9 && behind > -4)) && p.stamina > 0.3);
    go(p, cmd, tx, tz, catchUp || tightMark || p.id === tc.runner || (tc.hasBall && p.role === 'FW' && tc.d * tx + HL > tc.line - 2 && p.stamina > 0.4));
  }
  if (p.lapseT > 0 && p.id !== tc.chaser && p.id !== tc.second) { cmd.dx *= 0.4; cmd.dz *= 0.4; cmd.sprint = false; } // switched off / ball-watching
  return cmd;
}

// ---------------- goalkeeper
// (pass 22) Keeper distribution, both sides: a team-mate is a target only when no opponent is within ~5 m of him (now, and where
// he will be when the ball arrives) or of the ball's path (a throw only where it is low - out of the hand and as it comes down),
// and nobody stands in front of the keeper on that line. Short (6-18 m): rolled out; 16-34 m: thrown, a full-back / wide man
// preferred; long (a forward or midfielder 28-70 m upfield): kicked, to the one with the most room where the ball lands. The safest
// wins (room x lane x a little progress). Nothing free: null (he keeps it) until `forced`, then the long kick with the most room.
export function gkDistribution(m, p, tc, hands, forced, calm = false) {
  const dir = tc.d, rand = m.rand, opps = m.players.filter((o) => o.team !== p.team && !o.off);
  let best = null, bs = -1e9, bestLong = null, bl = -1e9;
  for (const q of m.players) {
    if (q.team !== p.team || q.id === p.id || q.off || q.role === 'GK' || (q.state !== 'free' && q.state !== 'receive')) continue;
    const D = hd(p, q), fwd = dir * (q.x - p.x);
    if (D < 6 || D > 70) continue;
    const long = D > 34;
    if (long && (fwd < 28 || q.role === 'DF')) continue;
    // (pass 24) unhurried (`calm`: nobody pressing him, his side caught upfield): he waits for a man to come short and settle - a
    // centre-back at the corner of the box (roll / throw to ~22 m) or a full-back wide (throw to ~28 m) - not one still sprinting
    // back toward his own goal, and nothing long
    if (calm && (long || D > (Math.abs(q.z) > 14 && q.role === 'DF' ? 28 : 22) || dir * q.vx < -3)) continue;
    const T = long ? 0.9 + D / 24 : D < 20 ? 0.35 + D / 11 : 0.35 + D / 14; // seconds until the ball is with him (pass 24: rolled to 20 m)
    const tx = q.x + q.vx * T * 0.6, tz = q.z + q.vz * T * 0.6;
    let room = 99, lane = 99;
    for (const o of opps) {
      // where the opponent can be when it arrives (he reacts as it is released: ~45% of a sprint in the flight time, at most 4 m)
      // (pass 23: the human's controlled player reacts at once and sprints - a roll to a man he can reach used to be lost after
      // the first touch: ~10% of the CPU keeper's rolls v the keyboard bot)
      const run = m.human[o.team] && m.controlled[o.team] === o.id ? Math.min(6, 0.8 * 7 * Math.max(0, T - 0.25)) : Math.min(4, 0.45 * 6.5 * Math.max(0, T - 0.3));
      room = Math.min(room, hd(o, q) - (long ? 0.5 * run : 0), Math.hypot(o.x - tx, o.z - tz) - run * (long ? 0.5 : 1));
      if (long) continue;
      const lx = tx - p.x, lz = tz - p.z, L2 = lx * lx + lz * lz || 1, al = ((o.x - p.x) * lx + (o.z - p.z) * lz) / L2;
      if (al < -0.05 || al > 1.1) continue;
      if (D >= 20 && al > 0.3 && al < 0.7) continue; // a throw is over his head in the middle of its flight
      // (pass 23) the lane is judged on time: can he get a foot (1 m) to the ball's path - reacting in 0.25 s, at 6 m/s - before it
      // passes that point, with 0.2 s to spare (0.3 s for a throw)? An opponent 2-4 m to the side of the keeper used to close every
      // lane (a flat 4 m), so a forward standing by him forced the long kick (half of all distributions)
      const dl = distPointSeg(o.x, o.z, p.x, p.z, tx, tz), tb = Math.max(0, al) * T, to = 0.25 + Math.max(0, dl - 1.0) / 6.0, mg = D >= 20 ? 0.3 : 0.2;
      lane = Math.min(lane, to < tb + mg ? 0 : 4 + Math.min(5, (to - tb - mg) * 6));
    }
    if (long) {
      const s = Math.min(room, 14) + 0.03 * fwd + (q.role === 'FW' ? 1 : 0) + (rand() - 0.5) * 1.5;
      if (s > bl) { bl = s; bestLong = { q, room, D }; }
      continue;
    }
    if (room < 5 || lane < 4) continue;
    const wide = Math.abs(q.z) > 14 && q.role === 'DF';
    const s = 0.12 * Math.min(room, 14) + 0.06 * Math.min(lane, 9) + 0.015 * fwd + (D >= 16 && wide ? 0.4 : 0) - (D >= 16 && !hands ? 0.3 : 0) - (calm ? 0.03 * Math.max(0, D - 18) : 0) + (rand() - 0.5) * 0.3;
    if (s > bs) { bs = s; best = { q, D }; }
  }
  if (best) {
    m.dbg.gkShort = (m.dbg.gkShort || 0) + 1;
    const power = clamp(0.3 + best.D / 50, 0.35, 0.8);
    return hands ? { kind: 'throw', power, targetId: best.q.id, aim: {} } : { kind: 'pass', power, targetId: best.q.id, aim: {} };
  }
  if (bestLong && (forced || (!calm && bestLong.room > 9))) { m.dbg.gkLong = (m.dbg.gkLong || 0) + 1; return { kind: 'lob', power: 0.9, targetId: bestLong.q.id, aim: {} }; }
  if (forced) { m.dbg.gkLong = (m.dbg.gkLong || 0) + 1; return { kind: 'lob', power: 0.9, aim: { dx: dir, dz: 0 } }; }
  return null;
}

function gkCommand(m, p, tc, cmd) {
  const b = m.ball, rand = m.rand, dir = tc.d;
  if (b.shot && p.penaltyFacedAt === b.shot.t && b.lastTouch === b.shot.by && m.time - b.shot.t < 1.1) return cmd;
  if (m.rushT[p.team] >= 0.3 && p.state === 'free' && dir * b.x + HL < 55 + HL * 0) {
    const ow = b.owner != null ? m.players[b.owner] : null;
    if (!ow || ow.team !== p.team) {
      const tx = ow ? ow.x + ow.vx * 0.25 : b.x, tz = ow ? ow.z + ow.vz * 0.25 : b.z;
      const dist = go(p, cmd, tx, tz, true);
      if (ow && dist < 1.6 && p.tackleCd <= 0 && m.rand() < 0.1) cmd.tackle = 1;
      p.gkMode = 'R'; return cmd;
    }
  }
  if (p.state === 'hold') {
    const walk = () => { // walks out toward the edge of his area with the ball (never more than ~6 s with it)
      const tx = tc.ownGoalX + dir * 12.5, tz = clamp(p.z * 0.7, -12, 12), dist = Math.hypot(tx - p.x, tz - p.z);
      if (dist > 1 && (p.heldFor || 0) < 5.5) { cmd.dx = ((tx - p.x) / dist) * 0.55; cmd.dz = ((tz - p.z) / dist) * 0.55; }
    };
    if (p.holdT > 0 || (p.heldFor || 0) < 1.0) { walk(); p.gkWaitFrom = null; return cmd; }
    // (pass 22) he releases it only to a man who is free - nobody within ~5 m of him or of the ball's path - and waits (up to the
    // ~6 s a keeper has) for one to come free; then the safest of a short roll, a throw to a full-back or a kick long to a forward.
    // It used to go to the "most open" man by a noisy score with no lane check: a throw into an opponent standing 3 m away.
    p.gkWaitFrom ??= p.heldFor;
    // (pass 24) unpressed (no opponent within 12 m of him), the CPU keeper does not hit it long: his defenders drop to the corners
    // of the box and wide (offBallCommand) and he rolls / throws it to one once he has come short (gkDistribution `calm`); long only
    // if pressed, or after ~4 s of waiting with nobody short, or forced
    let near = 99; for (const o of m.players) if (o.team !== p.team && !o.off) near = Math.min(near, hd(o, p));
    const waited = p.heldFor - p.gkWaitFrom, calm = near > 12 && !m.human[p.team];
    const forced = waited > (m.human[p.team] ? 1.5 : calm ? 4.6 : 3.0) || p.heldFor > 6.5;
    const k = gkDistribution(m, p, tc, true, forced, calm && waited < 4.0 && p.heldFor < 6);
    if (k) cmd.kick = k; else walk();
    return cmd;
  }
  const ownX = tc.ownGoalX;
  const own = (x) => -ownX * 0 + (x * -Math.sign(ownX)); // not used
  void own;
  if (b.owner === p.id) {
    // foot control (back-pass) -> clear
    if (p.holdT > 0.5) { // (pass 22) the same choice with his feet: a short pass to a free man, else long - at once if somebody is closing him down
      let near = 99; for (const o of m.players) if (o.team !== p.team && !o.off) near = Math.min(near, hd(o, p));
      const k = gkDistribution(m, p, tc, false, near < 6 || p.holdT > 2.2);
      if (k) cmd.kick = k;
    }
    return cmd;
  }
  // Read a flighted cross early and attack its descending point. Coming off the line
  // is limited by reach and by how far the keeper can travel before the ball arrives.
  if (p.state === 'free' && !b.shot && b.owner == null && b.lastTouchTeam !== p.team && (b.kickKind === 'lob' || b.kickKind === 'throw') && m.traj) {
    const meet = m.traj.find((s) => s.t <= 1.2 && s.vy < 0 && s.y >= 1.25 && s.y <= 2.9 &&
      d(tc, s.x) >= 0 && d(tc, s.x) < 8.5 && Math.abs(s.z) < 8.5 && hd(p, s) <= reachDist(p, s.t) + 0.4);
    if (meet) {
      go(p, cmd, meet.x, meet.z, true);
      if (meet.t < 0.35) cmd.keeperPose = 'gk_claim';
      p.gkMode = 'C'; return cmd;
    }
  }
  if (b.owner != null && m.players[b.owner].team !== p.team && Math.hypot(b.x - ownX, b.z) < 14 && p.state === 'free') {
    const carrier = m.players[b.owner], dx = carrier.x - ownX, dz = carrier.z;
    const dist = Math.hypot(dx, dz) || 1;
    const covered = m.players.some((q) => q.team === p.team && q.role !== 'GK' && !q.off &&
      d(tc, q.x) < d(tc, carrier.x) && hd(q, carrier) < 3.5);
    if (!covered) {
      const out = clamp(dist * 0.55, 1.0, 6.5);
      go(p, cmd, ownX + dx / dist * out, dz / dist * out, true);
      if (hd(p, carrier) < 5.5) { cmd.keeperPose = 'gk_spread'; p.duelAnim = 'gk_spread'; p.duelUntil = m.time + 0.32; }
      p.gkMode = 'O'; return cmd;
    }
  }
  // (pass 21) a loose ball running on target into his goal that is not an opponent's shot (those are read below) - a back-pass,
  // a deflection, a miscued clearance - is always gone for: he moves onto its path at the first point he can reach in front of
  // the line and takes it (in his hands, or with his feet from a team-mate's deliberate pass). When he cannot get there on his
  // feet he sprints for the nearest point of its path and dives for it in the last half second (a team-mate's ball he cannot
  // handle is then blocked away - actions.js gkContact). A 22 m/s back-pass used to roll past him into the net.
  let gb = null;
  if (p.state === 'free' && !(b.shot && b.shot.team !== p.team)) {
    gb = goalBound(m, p.team);
    if (gb && gb.t < 3.2) {
      let meet = null, near = null, ng = 1e9;
      for (let i = 0; i <= gb.i; i++) {
        const s = m.traj[i]; if (s.y > 2.3 || s.t < 0.05) continue;
        const gap = hd(p, s) - (reachDist(p, s.t) * 0.75 - 0.3); // (a keeper shuffling across is slower than a sprinter)
        if (gap <= 0 && s.y < 2.0) { meet = s; break; }
        if (gap < ng) { ng = gap; near = s; }
      }
      if (meet) {
        if (hd(p, meet) < 0.5) { cmd.dx = 0; cmd.dz = 0; } else { go(p, cmd, meet.x, meet.z, true); cmd.sprint = hd(p, meet) > 1.2; }
        p.gkMode = 'G'; return cmd;
      }
      if (near) {
        const dz = near.z - p.z;
        if (near.t < 0.5 && !p.dived && Math.abs(dz) > 0.6 && hd(p, near) < 4.5) {
          p.state = 'dive'; p.stateT = 0; p.stateDur = 0.9; p.dived = true;
          p.vx = 0; p.vz = sign(dz) * clamp(Math.abs(dz) / 0.4, 2, 5.0);
          p.diveDir = sign(dz); p.diveY = clamp(near.y, 0.3, 2.1); p.facing = tc.ownGoalX < 0 ? 0 : Math.PI;
          return cmd;
        }
        go(p, cmd, near.x, near.z, true); cmd.sprint = true;
        p.gkMode = 'G'; return cmd;
      }
    }
  }
  // chase loose ball in box
  if (tc.chaser === p.id && tc.chaseT) { go(p, cmd, tc.chaseT.x, tc.chaseT.z, true); p.gkMode = 'H'; return cmd; }
  // save logic
  const thr = shotThreat(m, p);
  // A shot is read from the moment it is struck (reaction 0.15-0.25 s, longer unsighted): with time in hand the
  // keeper moves his feet across first and only leaves the ground for the last ~0.6 s of the flight.
  if (thr && p.state === 'free' && (thr.t < 0.62 || (b.shot && b.shot.team !== p.team && thr.t < 1.7)) && Math.abs(thr.z) < GW + 1.4 && thr.y < 2.8 && !p.dived) {
    p.gkMode = 'S';
    if (p.reactAt == null) {
      let unsighted = false;
      if (b.shot) for (const o of m.players) { if (o.id === p.id || o.id === b.shot.by || o.off) continue; if (distPointSeg(o.x, o.z, b.shot.sx, b.shot.sz, p.x, p.z) < 0.9 && Math.hypot(o.x - b.shot.sx, o.z - b.shot.sz) > 1.2) unsighted = true; }
      p.reactAt = m.time + 0.15 + m.rand() * 0.1 + (unsighted ? 0.12 : 0);
    }
    if (m.time < p.reactAt) { cmd.dx = 0; cmd.dz = 0; return cmd; }
    const dz = thr.z - p.z;
    // (pass 27) a low shot from range going wide of him (a corner): he leaves the ground once the ball is ~38% of the way in, not
    // at a fixed 0.62 s before it arrives - a slow one (16-20 m/s from 20-25 m) used to be dived for only when it was half-way or
    // more, which read as a late dive; the dive is paced to arrive with the ball (and lasts until it has passed him)
    const sh = b.shot && b.shot.team !== p.team ? b.shot : null, way = sh ? 1 - Math.abs(ownX - b.x) / (Math.abs(ownX - sh.sx) || 1) : 0;
    const early = !!sh && sh.dist >= 17 && thr.t >= 0.62 && thr.t < 1.25 && thr.y < 1.0 && Math.abs(dz) > 1.2 && way >= 0.38;
    if (thr.t >= 0.62 && !early) { // feet first: side-steps across the line of the shot
      if (Math.abs(dz) > 0.3) { cmd.dx = 0; cmd.dz = sign(dz) * clamp(Math.abs(dz) / 1.2, 0.45, 0.8); cmd.sprint = false; } else { cmd.dx = 0; cmd.dz = 0; }
      return cmd;
    }
    if (Math.abs(dz) > 0.7 || thr.y > 1.9) {
      p.state = 'dive'; p.stateT = 0; p.stateDur = early ? Math.max(0.9, thr.t + 0.3) : 0.9; p.dived = true;
      const wrongFooted = p.vz * dz < -0.5 ? 0.6 : 1;
      const sp = (early ? clamp((Math.abs(dz) - 0.3) * 1.6 / (1 - Math.exp(-1.6 * thr.t)), 2, 5.0) : clamp(Math.abs(dz) / 0.4, 2, 5.0)) * wrongFooted;
      p.vx = 0; p.vz = sign(dz) * sp;
      p.diveDir = sign(dz); p.diveY = clamp(thr.y, 0.3, 2.1);
      p.facing = Math.atan2(0, -ownX); // face the pitch
      p.facing = ownX < 0 ? 0 : Math.PI;
      p.diveAnimRight = (-Math.sin(p.facing) * 0 + Math.cos(p.facing) * p.diveDir) > 0;
      return cmd;
    }
    go(p, cmd, p.x, thr.z, true);
    return cmd;
  }
  if (!thr) { p.dived = false; p.reactAt = null; }
  // positioning on the bisector toward ball
  // An opposing carrier within shooting range: he stays square to where the ball is going (a stride of lead) and does not
  // drift off the ball-goal line. (He used to creep the last metre at under 1 m/s and wander up to ~0.9 m off it, and the
  // assisted shot, aimed away from him, found the gap: a third of on-target shots from 16-24 m with him 0.6 m+ out of line
  // went in, against one in nine with him set.)
  const ow0 = b.owner != null ? m.players[b.owner] : null;
  const gcx = ownX, bl0 = Math.hypot(b.x - gcx, b.z);
  // (pass 27 read cut-backs here: an opponent's ground pass in flight to a man within ~24 m of goal sent the keeper sprinting to his
  // set position on the line to where it would be met. Pass 28 removed it: set 3-5 m out he stood in the pass's path and claimed it,
  // which took ~0.5 shots and ~0.3 goals a match off the CPU against the playtest critic's bot (CPU 6.6 -> 6.0 shots, 1.86 -> 1.61
  // goals; with it off 6.5 / 1.93) for a few points of save rate on the shots that did come; capped at 2.5 m off his line it still
  // cost the CPU goals against the harness bot (1.32 -> 1.21).)
  const set = !!(ow0 && ow0.team !== p.team && bl0 < 32);
  const lead = set ? 0.22 : 0;
  const bx = b.x + (set ? ow0.vx * lead : 0) - gcx, bz = b.z + (set ? ow0.vz * lead : 0), bl = Math.hypot(bx, bz) || 1;
  const near = clamp(1 - (bl - 8) / 30, 0, 1);
  const r = 1.8 + 3.4 * near + (tc.hasBall ? 1.5 : 0);
  if (m.time > (p.gkErrT || 0)) { p.gkErr = m.rand.gauss() * 0.45; p.gkErrT = m.time + 1.5; }
  let tx = gcx + (bx / bl) * r, tz = (bz / bl) * r + (p.gkErr || 0) * (set ? clamp((bl - 12) / 40, 0.15, 0.5) : 1);
  tz = clamp(tz, -GW - 1.5, GW + 1.5);
  // A ball in the air across his box (cross, switch): he moves across with it, set for where it will come down.
  let land = null;
  if (b.owner == null && b.y > 1.2 && bl < 45 && !b.shot) { if (!m.traj) m.traj = predictBall(b, 66, 1 / 30); for (const q of m.traj) if (q.y <= 1.9 && q.vy <= 0) { land = q; break; } }
  if (land && Math.hypot(land.x - gcx, land.z) < 26) {
    const lx = land.x - gcx, lz = land.z, ll = Math.hypot(lx, lz) || 1, rr = 1.6 + (ll > 7 ? 1.4 : 0);
    tx = gcx + (lx / ll) * Math.min(rr, ll * 0.5); tz = clamp((lz / ll) * Math.min(rr, ll * 0.5), -GW - 0.5, GW + 0.5);
  }
  const gd = go(p, cmd, tx, tz, false); p.gkMode = set ? 'T' : land ? 'L' : 'P';
  const hurry = gd > 1.2 ? 1 : 0.55; // set position is walked into; a long way off it he shuffles at 3-3.5 m/s
  if (hurry === 1 && gd > 0.35) { const cl = Math.hypot(cmd.dx, cmd.dz) || 1, mg = clamp(gd / 2.5, 0.55, 0.75); cmd.dx = cmd.dx / cl * mg; cmd.dz = cmd.dz / cl * mg; }
  else if (set && gd > 0.2) { const cl = Math.hypot(cmd.dx, cmd.dz) || 1, mg = clamp(gd / 1.2, 0.3, 0.7); cmd.dx = cmd.dx / cl * mg; cmd.dz = cmd.dz / cl * mg; } // short, quick set steps
  else { cmd.dx *= 0.55; cmd.dz *= 0.55; }
  cmd.sprint = false;
  return cmd;
}

// ---------------- set pieces
function setPieceCommand(m, p, tc, cmd) {
  const R = m.restart, b = m.ball, rand = m.rand;
  if (!R) return cmd;
  const dir = tc.d;
  if (R.taker === p.id) {
    if (m.human[p.team] && m.controlled[p.team] === p.id && !R.humanTimeout) return cmd;
    // approach spot
    const goalX = dir * HL;
    const ax = goalX - b.x, az = -b.z, al = Math.hypot(ax, az) || 1;
    let tx = b.x - (ax / al) * 0.9, tz = b.z - (az / al) * 0.9;
    if (R.type === 'kickoff') { tx = b.x - dir * 0.9; tz = b.z; }
    if (R.spot) { tx = R.spot.x; tz = R.spot.z; } // placed at the top of his run-up
    const dist = go(p, cmd, tx, tz, true);
    // a free kick is not taken while an opponent is still inside the distance (the referee waits a moment for them)
    let encroach = false;
    if (R.type === 'freekick' && !R.penalty && m.phaseT < R.minDelay + 2.5) for (const o of m.players) if (o.team !== p.team && !o.off && hd(o, b) < 8.9) encroach = true;
    const ready = hd(p, b) < (R.spot ? 3.1 : 2.0) && (!R.spot || hd(p, R.spot) < 0.6) && !encroach && m.phaseT > R.minDelay + (R.type === 'kickoff' ? 0 : 0);
    if (ready && m.phaseT > R.minDelay) {
      p.facing += 0;
      cmd.kick = takerKick(m, p, tc, R);
    }
    void dist;
    return cmd;
  }
  const t = setPieceTarget(m, p, tc, R);
  if ((R.type === 'freekick' || R.type === 'corner') && !R.penalty && p.team !== R.team && p.role !== 'GK' && !R.wall?.includes(p.id) && !R.cornerSpots?.[p.id] && hd(p, b) < 9.4) {
    // inside the distance: straight back out, whatever his position in the shape says, and nobody crosses the ball
    const ox = p.x - b.x, oz = p.z - b.z, ol = Math.hypot(ox, oz) || 1, gx0 = Math.sign(tc.ownGoalX - b.x) * 0.4;
    let rx = p.x + (ox / ol + gx0) * 4, rz = p.z + (oz / ol) * 4;
    if (Math.abs(rz) > HW - 1 || Math.abs(rx) > HL - 1) { // no room that way (kick near a line): round the ball on the pitch, toward his own goal
      const sg = Math.sign(tc.ownGoalX - b.x) || 1, inz = b.z > 0 ? -1 : 1;
      rx = clamp(b.x + sg * 8.2, -HL + 1, HL - 1); rz = clamp(b.z + inz * 5.5, -HW + 1, HW - 1);
      if (hd(p, { x: rx, z: rz }) > 3) { const mx = (p.x + rx) / 2, mz = (p.z + rz) / 2, md = Math.hypot(mx - b.x, mz - b.z); if (md < 3) { rx = p.x + sg * 4; rz = clamp(p.z, -HW + 1, HW - 1); } }
    }
    go(p, cmd, rx, rz, true);
  } else if (Math.abs(p.z) > HW - 0.3 || Math.abs(p.x) > HL - 0.3) { // carried off the pitch by his own momentum: back onto it first, then to his place
    go(p, cmd, clamp(p.x + clamp(t.x - p.x, -3, 3), -HL + 2, HL - 2), clamp(p.z + clamp(t.z - p.z, -3, 3), -HW + 2, HW - 2), true);
  } else go(p, cmd, t.x, t.z, hd(p, t) > 6);
  if (R.wall?.includes(p.id) || (R.penalty && p.role === 'GK' && p.team !== R.team)) cmd.jockey = true;
  return cmd;
}

function takerKick(m, p, tc, R) {
  const rand = m.rand, dir = tc.d;
  const mates = m.players.filter((q) => q.team === p.team && q.id !== p.id && q.role !== 'GK' && !q.off);
  const scoreTarget = (q, wantFwd) => {
    let open = 99;
    for (const o of m.players) if (o.team !== p.team && !o.off) open = Math.min(open, hd(o, q));
    return Math.min(open, 10) * 0.2 + wantFwd * dir * (q.x - p.x) * 0.03 - hd(p, q) * 0.02 + rand() * 0.6;
  };
  const best = (fn, filter = () => true) => {
    let bq = null, bs = -99;
    for (const q of mates) { if (!filter(q)) continue; const s = fn(q); if (s > bs) { bs = s; bq = q; } }
    return bq;
  };
  const gx = dir * HL;
  const dGoal = Math.hypot(gx - p.x, p.z);
  switch (R.type) {
    case 'kickoff': { const q = best((q) => -hd(p, q) + rand(), (q) => dir * q.x < dir * p.x + 12); return { kind: 'pass', power: 0.4, targetId: q ? q.id : null, aim: {} }; }
    case 'throwin': { const q = best((q) => scoreTarget(q, 0.5), (q) => hd(p, q) < 24 && hd(p, q) > 4); return { kind: 'throw', power: 0.5, targetId: q ? q.id : null, aim: {} }; }
    case 'goalkick': {
      if (rand() < 0.85) { const q = best((q) => scoreTarget(q, 0.3) - Math.hypot(q.vx, q.vz) * 0.35 - (Math.abs(q.z) > 26 ? 1 : 0), (q) => q.role === 'DF' || q.role === 'MF'); return { kind: 'pass', power: 0.6, targetId: q ? q.id : null, aim: {} }; }
      const q = best((q) => scoreTarget(q, 1.2), (q) => q.role !== 'DF'); return { kind: 'lob', power: 0.95, targetId: q ? q.id : null, aim: {} };
    }
    case 'corner': {
      // Deliveries vary: short, near post, the middle of the goal area / penalty spot, far post, pulled back to the edge.
      // The ball is put into a place, not onto a man's head, and a corner is not struck to the yard.
      const side = sign(p.z) || 1, v = rand();
      if (v < 0.13) { const q = best((q) => -hd(p, q) + rand() * 3, (q) => hd(p, q) < 26 && hd(p, q) > 5 && Math.abs(q.z) > 12 && sign(q.z) === side); if (q) return { kind: 'pass', power: 0.42, targetId: q.id, aim: {} }; }
      let depth, z;
      if (v < 0.40) { depth = 4.8 + rand() * 2.2; z = side * (2.2 + rand() * 2.6); }
      else if (v < 0.68) { depth = 7.5 + rand() * 4; z = (rand() - 0.5) * 5; }
      else if (v < 0.92) { depth = 5.5 + rand() * 3.5; z = -side * (3.2 + rand() * 4); }
      else { depth = 13.5 + rand() * 4; z = side * (rand() * 9 - 3); }
      const e = 1.1 + (1 - p.skill) * 2.6;
      const spot = { x: gx - dir * Math.max(2.2, depth + rand.gauss() * e * 0.8), z: z + rand.gauss() * e };
      return { kind: 'lob', power: 0.6, aim: { spot, cross: true } };
    }
    case 'freekick': {
      if (R.penalty) return { kind: 'shoot', power: 0.75, aim: {} };
      if (R.indirect) { const q = best((q) => scoreTarget(q, 0.8), (q) => hd(p, q) < 30 && hd(p, q) > 5); return { kind: 'pass', power: 0.5, targetId: q ? q.id : null, aim: {} }; }
      if (dGoal < 27 && rand() < 0.55) return { kind: 'shoot', power: 0.8, aim: {} };
      if (dGoal < 45 && rand() < 0.5) { const q = best((q) => -Math.hypot(gx - dir * 9 - q.x, q.z) + rand() * 5, (q) => dir * q.x > HL - 24); if (q) return { kind: 'lob', power: 0.6, targetId: q.id, aim: {} }; }
      const q = best((q) => scoreTarget(q, 0.6), (q) => hd(p, q) < 30 && hd(p, q) > 5);
      return { kind: 'pass', power: 0.5, targetId: q ? q.id : null, aim: {} };
    }
  }
  return { kind: 'pass', power: 0.5, aim: {} };
}

export function setPieceTarget(m, p, tc, R) {
  const b = m.ball, dir = tc.d;
  if (R.cornerSpots?.[p.id]) return R.cornerSpots[p.id];
  const rt = R.team;
  const attacking = p.team === rt;
  let a = anchor(m, p, tc, R.type === 'kickoff' ? 0 : b.x, R.type === 'kickoff' ? 0 : b.z);
  let { x, z } = a;
  const rdir = m.dir[rt], rgx = rdir * HL;
  const taker = m.players[R.taker];
  if (R.type === 'kickoff') {
    const u = dir * x + HL; if (u > 50) x = dir * (50 - HL);
  }
  if (R.type === 'corner') {
    if (attacking && p.role !== 'DF' && p.role !== 'GK') {
      const i = (p.slot * 3) % 5, zs = [-7, 0, 7, -3.5, 3.5];
      x = rgx - rdir * (6 + (i % 3) * 2.5); z = zs[i];
    } else if (!attacking && p.role !== 'FW' && p.role !== 'GK') {
      const i = (p.slot * 2) % 5, zs = [-9, -3, 3, 9, 0];
      x = rgx - rdir * (4 + (i % 2) * 2.5); z = zs[i];
    } else if (!attacking && p.role === 'GK') { x = rgx - rdir * 0.6; z = 0; }
  }
  if (R.type === 'freekick' && R.penalty) {
    if (p.role === 'GK' && !attacking) { x = rgx - rdir * 0.07; z = R.keeperZ || 0; }
    else if (p.role !== 'GK') {
      const i = p.slot;
      x = rgx - rdir * (19 + (i % 3)); z = (i - 5) * 3.5 + (i % 2 ? 2 : -2);
      if (Math.hypot(x - R.x, z - R.z) < 10) z += z >= 0 ? 8 : -8;
    }
  }
  const wallIndex = R.wall?.indexOf(p.id) ?? -1;
  if (wallIndex >= 0) return wallPosition(R, wallIndex);
  if (R.type === 'throwin' && attacking && p.id !== R.taker && p.role !== 'GK') {
    const outl = m.players.filter((q) => q.team === p.team && !q.off && q.id !== R.taker && q.role !== 'GK').sort((q1, q2) => hd(q1, R) - hd(q2, R)).slice(0, 2);
    const oi = outl.findIndex((q) => q.id === p.id);
    const inward = -sign(R.z);
    if (oi === 0) { x = R.x + rdir * 9; z = R.z + inward * 12; }
    if (oi === 1) { x = R.x - rdir * 4; z = R.z + inward * 8; }
  }
  if (R.type === 'goalkick' && !attacking) {
    const u = rdir * x + HL; // distance from the kicking team's own goal line... keep outside their box
    const du = (-rdir) * (x - (-rdir * 0)) ;
    void u; void du;
    const gl = -rdir * HL * -1; void gl;
    const ownGoalX = -rdir * HL;
    if (Math.abs(x - ownGoalX) < 24 && Math.abs(z) < 24) x = ownGoalX + rdir * 26;
  }
  // keep distance
  const minD = R.type === 'throwin' ? 3.5 : R.type === 'kickoff' ? 9.8 : (R.type === 'goalkick' ? 0 : 9.5);
  if (!attacking && minD > 0 && p.role !== 'GK' || (R.type === 'kickoff' && !attacking)) {
    const dx = x - b.x, dz = z - b.z, dd = Math.hypot(dx, dz);
    if (dd < minD && !(R.type === 'freekick' && !R.penalty && dd >= 9 && false)) {
      const ux = dd > 0.01 ? dx / dd : -dir, uz = dd > 0.01 ? dz / dd : 0;
      x = b.x + ux * minD; z = b.z + uz * minD;
    }
  }
  void taker;
  x = clamp(x, -HL + 0.5, HL - 0.5); z = clamp(z, -HW + 0.5, HW - 0.5); // waiting players stay on the pitch
  return { x, z };
}
export { isSetPhase, DT };
