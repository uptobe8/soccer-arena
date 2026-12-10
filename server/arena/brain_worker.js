// Worker thread that hosts ONE team's brain. Protocol (all payloads are plain data):
//   -> {type:'load', id, code, info, seed, oldState}   <- {type:'loaded', id, ok, error?, logs?}
//   -> {type:'decide', id, view}                        <- {type:'orders', id, json, ms, logs, error?, timeout?}
//   -> {type:'state', id}                               <- {type:'state', id, json}
import { parentPort, workerData } from 'node:worker_threads';
import { BrainBox } from './brainbox.js';

const box = new BrainBox(workerData?.limits);
parentPort.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'load') parentPort.postMessage({ type: 'loaded', id: msg.id, ...box.load(msg.code, msg.info, msg.seed, msg.oldState) });
  else if (msg.type === 'decide') parentPort.postMessage({ type: 'orders', id: msg.id, ...box.decide(msg.view) });
  else if (msg.type === 'state') parentPort.postMessage({ type: 'state', id: msg.id, json: box.stateJson() });
});
