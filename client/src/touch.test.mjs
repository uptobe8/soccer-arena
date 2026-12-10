// Touch -> Input mapping: the virtual stick and buttons drive the same InputState the keyboard / gamepad produce.
import assert from 'node:assert/strict';
const listeners = {};
globalThis.window = { addEventListener: (name, fn) => { listeners[name] = fn; } };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { getGamepads: () => [] } });
const { Input } = await import('./input.js');
const { touchButtons, stickVector, touchAction, touchCancel, STICK_RADIUS } = await import('./touch.js');

const basis = { right: { x: 1, z: 0 }, up: { x: 0, z: -1 } };
const input = new Input();
const poll = (hasBall = true, dt = 0.05, restart = false) => input.poll(dt, basis, { hasBall, restart });

// labels swap with possession on fixed slots
assert.deepEqual(touchButtons(true).map((b) => b.id), ['shoot', 'pass', 'through', 'lob', 'sprint']);
assert.deepEqual(touchButtons(false).map((b) => b.id), ['tackle', 'switch', 'slide', 'press', 'sprint']);
assert.deepEqual(touchButtons(true).map((b) => b.slot), touchButtons(false).map((b) => b.slot));

// stick: deadzone, analog magnitude (jog), edge = sprint, screen y down -> stick y up
assert.equal(stickVector(3, 2).mag, 0);
const half = stickVector(STICK_RADIUS * 0.55, 0); assert(half.mag > 0.4 && half.mag < 0.6 && !half.sprint);
const up = stickVector(0, -STICK_RADIUS * 2); assert.equal(up.mag, 1); assert(up.sprint); assert(Math.abs(up.y - 1) < 1e-9 && Math.abs(up.x) < 1e-9);

// stick feeds moveX/moveZ through the camera basis, magnitude kept
Object.assign(input.touch, { mx: half.x, my: half.y });
let s = poll(); assert(Math.abs(s.moveX - half.mag) < 1e-9); assert.equal(s.sprint, false);
input.touch.sprint = true; s = poll(); assert.equal(s.sprint, true); input.touch.sprint = false;
touchAction(input, 'sprint', true); assert.equal(poll().sprint, true); touchAction(input, 'sprint', false); assert.equal(poll().sprint, false);
Object.assign(input.touch, { mx: 0, my: 1 }); s = poll(); assert(Math.abs(s.moveZ + 1) < 1e-9);
Object.assign(input.touch, { mx: 0, my: 0 });

// shoot: hold charges (same as K / B), release fires with power ~ hold time
touchAction(input, 'shoot', true); poll(); assert.equal(input.charge().kind, 'shoot');
for (let i = 0; i < 8; i++) assert.equal(poll().shoot, 0);
touchAction(input, 'shoot', false); s = poll(); assert(s.shoot > 0.3 && s.shoot <= 1); assert.equal(poll().shoot, 0);
touchAction(input, 'pass', true); touchAction(input, 'pass', false); assert(poll().pass > 0);
touchAction(input, 'through', true); touchAction(input, 'through', false); assert(poll().through > 0);
touchAction(input, 'lob', true); touchAction(input, 'lob', false); assert(poll().lob > 0);
// set piece: charging flag while held
touchAction(input, 'shoot', true); assert.equal(poll(true, 0.05, true).charging, true); touchCancel(input, 'shoot'); s = poll(); assert.equal(s.shoot, 0); assert.equal(input.charge(), null);

// defending: one-frame edges + held press
touchAction(input, 'tackle', true); s = poll(false); assert.equal(s.tackle, true); assert.equal(poll(false).tackle, false);
touchAction(input, 'slide', true); assert.equal(poll(false).slide, true);
touchAction(input, 'switch', true); assert.equal(poll(false).switchPlayer, true); assert.equal(poll(false).switchPlayer, false);
touchAction(input, 'press', true); assert.equal(poll(false).teamPress, true); touchAction(input, 'press', false); assert.equal(poll(false).teamPress, false);

// keyboard still wins / mixes: a key press beats an idle stick; reset clears touch state
listeners.keydown({ code: 'KeyD', repeat: false, preventDefault() {} }); assert.equal(poll().moveX, 1);
listeners.keyup({ code: 'KeyD', repeat: false, preventDefault() {} });
Object.assign(input.touch, { mx: 1, my: 0, sprint: true, press: true }); input.reset(); s = poll();
assert.equal(s.moveX, 0); assert.equal(s.sprint, false); assert.equal(s.teamPress, false);
console.log('touch stick / buttons -> InputState mapping OK');
