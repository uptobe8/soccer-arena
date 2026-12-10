// Local-only drill setup; the normal simulation and controls run unchanged.
export function setupDribblingPractice(m) {
  m.phase = 'play'; m.phaseT = 0; m.restart = null;
  m.halfT = 0; m.halfLen = 36000; m.dir = [1, -1];
  const forward = m.players.find(p => p.team === 0 && p.slot === 9);
  const mate = m.players.find(p => p.team === 0 && p.slot === 10);
  const defender = m.players.find(p => p.team === 1 && p.slot === 5);
  for (const p of m.players) {
    p.x = p.team === 0 ? -35 : 35;
    p.z = (p.slot - 5) * 5;
    p.vx = p.vz = 0; p.state = 'free'; p.facing = p.team === 0 ? 0 : Math.PI;
  }
  Object.assign(forward, { x: 0, z: 0, facing: 0, holdT: 0 });
  Object.assign(mate, { x: 5, z: 12 });
  Object.assign(defender, { x: 10, z: 0 });
  Object.assign(m.ball, { x: 0.5, y: 0.11, z: 0, vx: 0, vy: 0, vz: 0, owner: forward.id, lastTouch: forward.id, lastTouchTeam: 0 });
  m.controlled[0] = forward.id; m.manualT[0] = 10;
  m.events = [];
  return { forward: forward.id, mate: mate.id, defender: defender.id };
}

export function preparePracticeStep(m) {
  // Preserve direct control even after waiting or a restart; switching remains manual.
  m.manualT[0] = Math.max(m.manualT[0], 10);
  if (m.restart?.team === 0) m.restart.humanTimeout = false;
}

// Stick deadzone avoids starting the drill from controller noise.
export function startsPractice(input) {
  return !!input && (Math.hypot(input.moveX || 0, input.moveZ || 0) > 0.15 ||
    ['pass', 'through', 'lob', 'shoot', 'skill', 'shield', 'tackle', 'slide', 'switchPlayer', 'callShort'].some(k => input[k]));
}
