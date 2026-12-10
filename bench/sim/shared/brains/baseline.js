// BASELINE BRAIN — the starting point every arena agent is given.
// Written against the public brain API only (docs/ARENA_BRAIN_API.md): decide(view) -> orders.
// My team always attacks +x: own goal at x = -52.5, opponent goal at x = +52.5, z across the pitch (-34..34).
// Player ids are 0..10 on both sides (0 = goalkeeper, 1-4 defenders, 5-7 midfielders, 8-10 forwards).

// 4-3-3: where each player stands when the ball is on the centre spot.
const SHAPE = [
  [-49, 0],
  [-27, -22], [-32, -8], [-32, 8], [-27, 22],
  [-13, -13], [-18, 0], [-13, 13],
  [6, -21], [10, 0], [6, 21],
];
const GOAL = { x: 52.5, z: 0 };
const TUNE = {
  shootRange: 23, // shoot inside this distance when the angle is fair
  pressers: 1, // how many players close the opposing carrier down
  passRisk: 1.6, // minimum clear width (m) of a passing lane
  holdTicks: 4, // decisions to wait on the ball before a non-urgent pass
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// distance from point p to the segment a-b
function laneGap(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1;
  const t = clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / l2, 0, 1);
  return Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
}
function nearestOpp(view, pt) {
  let best = 99;
  for (const o of view.opp) if (o.active) best = Math.min(best, dist(o, pt));
  return best;
}

// Formation spot for player i: the block slides with the ball and steps up in possession.
function shapeSpot(view, i) {
  const ball = view.ball, mine = view.possession === 'me' || view.ball.inFlight === 'me';
  const role = view.me[i].role, w = role === 'DF' ? 0.55 : role === 'MF' ? 0.75 : 0.65;
  let x = SHAPE[i][0] + (clamp(ball.x * 0.5, -14, 20) + (mine ? 14 : -3)) * w;
  let z = SHAPE[i][1] * (mine ? 1 : 0.82) + ball.z * (mine ? 0.15 : 0.3);
  if (role === 'FW') x = Math.min(x + 4, view.offsideLine - 0.8); // stay onside
  if (role === 'MF') x = Math.min(x, view.offsideLine - 3);
  if (role === 'DF' && !mine) x = Math.min(x, ball.x - 6); // back line stays behind the ball
  return { x: clamp(x, -50, 50), z: clamp(z, -31, 31) };
}

// Best pass for the carrier, or null. Scores progress, how free the receiver is and how clear the lane is.
function bestPass(view, c, pressure) {
  let best = null, bestScore = pressure < 3 ? -0.2 : 0.55;
  for (const q of view.me) {
    if (!q.active || q.id === c.id) continue;
    const D = dist(c, q), progress = q.x - c.x;
    if (D < 5 || D > 38) continue;
    if (q.x > view.offsideLine && q.x > view.ball.x && q.x > 0) continue; // offside
    if (q.role === 'GK' && (pressure > 3 || c.x > -25)) continue;
    let lane = 99;
    for (const o of view.opp) if (o.active && dist(o, c) > 1.5) lane = Math.min(lane, laneGap(o, c, q));
    const open = nearestOpp(view, { x: q.x + q.vx * 0.5, z: q.z + q.vz * 0.5 });
    let kind = 'ground', score = progress * 0.05 + Math.min(open, 8) * 0.1 + Math.min(lane, 5) * 0.2 - (D > 28 ? 0.4 : 0) - (progress < -4 ? 0.5 : 0);
    if (lane < TUNE.passRisk) {
      if (D > 20 && open > 5 && progress > 8) { kind = 'lob'; score -= 0.9; } else continue;
    } else if (progress > 8 && q.vx > 2 && open > 3) { kind = 'through'; score += 0.15; }
    if (c.x > 20 && q.x > 30 && Math.abs(q.z) < 14) score += 0.25; // in the final third, look for the man in front of goal
    if (score > bestScore) { bestScore = score; best = { type: 'pass', toId: q.id, kind }; }
  }
  return best;
}

function carrierOrder(view, c) {
  const gk = view.opp[0], dGoal = dist(c, GOAL), pressure = nearestOpp(view, c);
  state.held = state.carrier === c.id ? state.held + 1 : 0;
  state.carrier = c.id;
  // 1. shoot when close enough with a sight of goal
  const central = Math.abs(c.z) < 14;
  const longShot = dGoal < TUNE.shootRange + 8 && Math.abs(c.z) < 10 && state.held >= 5; // nothing better came up: have a go from range
  if ((dGoal < TUNE.shootRange && central) || (dGoal < 12 && Math.abs(c.z) < 18) || longShot) {
    return { type: 'shoot', aimZ: gk.z > 0 ? -2.6 : 2.6, power: dGoal < 11 ? 0.6 : 0.8 };
  }
  // 2. cross from wide in the final third
  if (c.x > 34 && Math.abs(c.z) > 16 && state.held >= 2) {
    let target = null, bestOpen = 1.8;
    for (const q of view.me) {
      if (!q.active || q.id === c.id || q.x < 34 || Math.abs(q.z) > 11) continue;
      const open = nearestOpp(view, q);
      if (open > bestOpen) { bestOpen = open; target = q; }
    }
    if (target) return { type: 'pass', toId: target.id, kind: 'cross' };
  }
  // 3. pass: at once under pressure, otherwise after a short look
  if (pressure < 3.5 || state.held >= TUNE.holdTicks) {
    const pass = bestPass(view, c, pressure);
    if (pass) return pass;
    if (pressure < 2.5 && c.x < -28) return { type: 'clear' }; // nothing on near my own box
  }
  // 4. carry the ball toward goal, steering away from defenders in front
  let dx = GOAL.x - c.x, dz = (Math.abs(c.z) > 17 && c.x < 30 ? 0 : -c.z * 0.3);
  const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
  let space = 12;
  for (const o of view.opp) {
    if (!o.active) continue;
    const ox = o.x - c.x, oz = o.z - c.z, D = Math.hypot(ox, oz);
    if (D > 9 || D < 0.1 || ox < -1) continue;
    space = Math.min(space, D);
    dx -= (ox / D) * (2.5 / D); dz -= (oz / D) * (2.5 / D);
  }
  if (Math.abs(c.z) > 30) dz -= Math.sign(c.z) * 0.6; // keep it in play
  return { type: 'dribble', dirX: dx, dirZ: dz, sprint: space > 6 && c.stamina > 0.3 };
}

function setPieceOrder(view) {
  const sp = view.setPiece, orders = {};
  if (!sp || !sp.mine || sp.takerId == null) return orders;
  const taker = view.me[sp.takerId];
  if (sp.penalty) { orders[taker.id] = { type: 'shoot', aimZ: view.opp[0].z > 0 ? -2.8 : 2.8, power: 0.75 }; return orders; }
  if (sp.type === 'corner') {
    let target = null, bestOpen = 0;
    for (const q of view.me) { if (!q.active || q.id === taker.id || q.x < 36) continue; const open = nearestOpp(view, q); if (open > bestOpen) { bestOpen = open; target = q; } }
    if (target) orders[taker.id] = { type: 'pass', toId: target.id, kind: 'cross' };
    return orders;
  }
  if (sp.type === 'freekick' && !sp.indirect && dist(taker, GOAL) < 26) { orders[taker.id] = { type: 'shoot', power: 0.8 }; return orders; }
  let target = null, bestScore = -99; // otherwise: the freest team-mate at a sensible distance
  for (const q of view.me) {
    if (!q.active || q.id === taker.id || q.role === 'GK') continue;
    const D = dist(taker, q);
    if (D < 5 || D > 30) continue;
    const score = Math.min(nearestOpp(view, q), 10) * 0.2 + (q.x - taker.x) * 0.02 - D * 0.02;
    if (score > bestScore) { bestScore = score; target = q; }
  }
  if (target) orders[taker.id] = { type: 'pass', toId: target.id, kind: 'ground' };
  return orders;
}

function decide(view) {
  if (view.phase !== 'play') return setPieceOrder(view);
  const orders = {}, ball = view.ball, me = view.me;
  // everybody starts from the team shape; the keeper is left to the engine
  for (let i = 1; i <= 10; i++) {
    if (!me[i].active) continue;
    const s = shapeSpot(view, i);
    orders[i] = { type: 'moveTo', x: s.x, z: s.z, sprint: dist(me[i], s) > 18 };
  }
  if (me[0].state === 'hold') { // keeper has it in his hands: throw to the freest defender or midfielder
    let target = null, bestOpen = 4;
    for (const q of me) { if (!q.active || q.role === 'GK' || q.role === 'FW') continue; const open = nearestOpp(view, q); if (open > bestOpen) { bestOpen = open; target = q; } }
    if (target) orders[0] = { type: 'pass', toId: target.id, kind: dist(me[0], target) > 26 ? 'lob' : 'ground' };
  }
  if (ball.owner != null) {
    if (ball.owner !== 0 || me[0].state !== 'hold') orders[ball.owner] = carrierOrder(view, me[ball.owner]);
    return orders;
  }
  state.carrier = null;
  if (ball.inFlight === 'me') return orders; // my pass is on its way: the engine brings the receiver onto it
  // out of possession (or loose ball): the nearest players go to the ball, everyone else keeps the shape
  const target = ball.oppOwner != null ? view.opp[ball.oppOwner] : (ball.land || { x: ball.x + ball.vx * 0.5, z: ball.z + ball.vz * 0.5 });
  const order = [];
  for (let i = 1; i <= 10; i++) if (me[i].active && me[i].state === 'free') order.push(i);
  // a defender who is goal-side of the ball is worth a couple of metres
  order.sort((a, b) => (dist(me[a], target) + (me[a].x > target.x ? 2.5 : 0)) - (dist(me[b], target) + (me[b].x > target.x ? 2.5 : 0)));
  const n = ball.oppOwner != null ? TUNE.pressers : 1;
  for (let k = 0; k < n && k < order.length; k++) orders[order[k]] = ball.oppOwner != null ? { type: 'press' } : { type: 'chase' };
  // defenders pick up runners in front of them inside my own half
  for (let i = 1; i <= 4; i++) {
    if (!me[i].active || (orders[i] && orders[i].type !== 'moveTo')) continue;
    for (const o of view.opp) {
      if (!o.active || o.hasBall || o.x > -8 || dist(o, orders[i]) > 7) continue;
      orders[i] = { type: 'mark', targetId: o.id, goalSide: 2 };
      break;
    }
  }
  return orders;
}
