// Text match viewer. Usage:
//   MODE=ai|simple|naive|better DIFF=normal SEED=1 FROM=30 TO=75 STEP=2 node shared/watch.js
// Prints the timestamped event log for [FROM, TO] seconds and an ASCII pitch frame every STEP seconds
// (STEP=0: event log only). Team 0 = a-k (attacks in the direction of dir0), team 1 = A-K, o/^ = loose ball (ground/air).
import { runMatch, asciiFrame, shapeLine } from './flowlib.js';

const E = process.env;
const from = +(E.FROM ?? 0), to = +(E.TO ?? 60), step = +(E.STEP ?? 2);
let nextFrame = from;
runMatch({ seed: (+(E.SEED ?? 1)) * 7907, mode: E.MODE || 'ai', difficulty: E.DIFF || 'normal', maxSec: to + 1 }, {
  onLog: (line) => { const t = parseFloat(line); if (t >= from && t <= to) console.log(line); },
  onTick: (m) => {
    if (step > 0 && m.time >= nextFrame && m.time <= to) { nextFrame += step; console.log(asciiFrame(m)); console.log('   ' + shapeLine(m)); }
  },
});
