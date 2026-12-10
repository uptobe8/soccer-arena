import assert from 'node:assert/strict';
import { Input, attackingControls } from './input.js';

const listeners = {};
globalThis.window = { addEventListener: (name, fn) => { listeners[name] = fn; } };
const pad = { connected: true, axes: [0, 0, 0, 0], buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })) };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { getGamepads: () => [pad] } });
const basis = { right: { x: 0, z: 1 }, up: { x: -1, z: 0 } };
const input = new Input();
const poll = (hasBall = true, restart = false, dt = 0.05) => input.poll(dt, basis, { hasBall, restart });
const stick = (x, y = 0) => { pad.axes[2] = x; pad.axes[3] = y; };
const button = (i, pressed) => { pad.buttons[i].pressed = pressed; };
const quiet = s => { assert.equal(s.skill, false); assert.equal(s.switchPlayer, false); };

stick(1); quiet(poll());
stick(0); let state = poll();
assert.equal(state.skill, true); assert.equal(state.switchPlayer, false);
assert.equal(state.skillX, 0); assert.equal(state.skillZ, 1);
quiet(poll());

// A held aim expires without triggering a flick, including when charging a kick.
stick(1); for (let i = 0; i < 6; i++) { state = poll(); quiet(state); assert.equal(state.aimZ, 1); }
stick(0); quiet(poll());
for (const i of [0, 1]) {
  button(i, true); stick(1); quiet(poll()); quiet(poll());
  stick(0); quiet(poll()); button(i, false); quiet(poll());
}

stick(1); state = poll(false); assert.equal(state.switchPlayer, true); assert.equal(state.skill, false);
quiet(poll(false)); stick(0); quiet(poll(false));
for (const hasBall of [true, false]) {
  stick(1); quiet(poll(hasBall, true)); stick(0); quiet(poll(hasBall, true));
}
listeners.keydown({ code: 'KeyE', repeat: false, preventDefault() {} });
state = poll(); assert.equal(state.skill, true); assert.equal(state.switchPlayer, false);
quiet(poll());
listeners.keyup({ code: 'KeyE', repeat: false, preventDefault() {} });
const incoming = { ball: { owner: null, receiver: 9 }, players: [{ id: 9, controlled: true, team: 0 }] };
assert.equal(attackingControls(incoming, 0), true);
assert.equal(attackingControls(incoming, 1), false);
button(1, true); state = poll(attackingControls(incoming, 0)); assert.equal(state.tackle, false);
button(1, false); state = poll(attackingControls(incoming, 0)); assert(state.shoot > 0);
assert.equal(attackingControls({ ...incoming, ball: { owner: null } }, 0), false);
console.log('client gamepad flick, aiming, defensive switch, restart and keyboard skill OK');

// Returning to the menu must release gameplay input before keyboard navigation.
listeners.keydown({ code: 'KeyW', repeat: false, preventDefault() {} });
listeners.keydown({ code: 'Space', repeat: false, preventDefault() {} });
assert.notEqual(poll().moveX, 0);
input.reset();
state = poll();
assert.equal(state.moveX, 0); assert.equal(state.moveZ, 0);
assert.equal(state.pass, 0); assert.equal(input.charge(), null);
console.log('menu transition releases movement and charged actions OK');
