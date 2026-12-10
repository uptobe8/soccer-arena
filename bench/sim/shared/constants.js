export const PITCH = { length: 105, width: 68, goalWidth: 7.32, goalHeight: 2.44 };
export const DT = 1 / 60;
export const KICK_CONTACT_DELAY = 0.2;
export const HL = 52.5, HW = 34;
export const BOX_DEPTH = 16.5, BOX_HALF_W = 20.16;
// 4-3-3 slots: [role, u (m from own goal line toward opp), v (z)]
export const SLOTS = [
  ['GK', 3, 0],
  ['DF', 24, -25], ['DF', 19, -8.5], ['DF', 19, 8.5], ['DF', 24, 25],
  ['MF', 38, -14], ['MF', 33, 0], ['MF', 38, 14],
  ['FW', 57, -22], ['FW', 61, 0], ['FW', 57, 22],
];
export const NUMS = [1, 2, 3, 4, 5, 6, 8, 10, 7, 9, 11];
