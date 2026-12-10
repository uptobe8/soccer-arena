// animation.js - character animation system.
//
// Public API
//   loadAssets()                      -> Promise<Assets|null>   (manifest.json + GLB/anim loading; null => procedural)
//   createAnimator({assets, entry, kit, height, scale})  -> Animator
//   animator.object                   THREE.Object3D to add to the scene (positioned/rotated by the animator)
//   animator.update(dt, s)            s = { x, z, vx, vz, facing, anim, animT, ball:{x,y,z} }
//   animator.yaw                      current (smoothed, rate-limited) three.js yaw
//   setKickContactDelay(sec)          sim's KICK_CONTACT_DELAY; kick clips are time-warped so contact lines up
//
// Pure helpers (exported for tests): wrapAngle, angleDiff, stepAngle, expLerp, locomotionBlend, warpOneShotTime,
//   stripRootMotion, mirrorQuaternionValues, mirrorTrackName, mirrorClip, prepareClip, HeadingController.
//
// Pipeline per frame (GLB): heading (yaw-rate limited) -> locomotion blend space (idle/walk/jog/sprint weights by speed,
// one shared normalised stride phase so feet stay in step, phase rate = ground speed / blended stride length) ->
// one-shot layers (fade in 0.12 s, out 0.25 s, start at animT, kick clips time-warped to contact) -> mixer ->
// additive model-space spine lean (turn bank + sprint/accel pitch) -> head/neck look-at-ball.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { preparePlayerDetails, animatePlayerDetails, dribbleGuide } from './player-detail.js';
import { patchKitMaterial, makeClubMaterial, releaseClubMaterial, syncClubMaterialTexture } from './kit-shader.js';
import { attachNumbers } from './numbers.js';
import { attachPortrait } from './portraits.js';

// ---------------------------------------------------------------- config
let KICK_CONTACT_DELAY = 0.18;
export function setKickContactDelay(v) { if (typeof v === 'number' && v > 0) KICK_CONTACT_DELAY = v; }
export function getKickContactDelay() { return KICK_CONTACT_DELAY; }

/** 'scale' = mirror dives by flipping the model on X (always geometrically right); 'tracks' = swap L/R tracks. */
export const CONFIG = { mirrorMode: 'tracks', fadeIn: 0.12, fadeOut: 0.25 };
/** Live tuning switches for the procedural layers (exposed as window.__game.dbg.tune). */
export const TUNE = { stride: true, pin: true, lean: 1, look: 1, strideMax: 1.25, strideMin: 0.7, p19: true }; // p19: animation pass 19 layers (foot lock, brake turn, root hold, dribble sync, keeper reach / anticipation, header jump, contact reactions, separation): false = A/B off

// Nominal authored ground speed (stride length x step freq, see REALISM.md): walk .75x1.9, jog 1.2x2.5, run 1.8x3.0, sprint ~2.4x3.2
const LOCO_SPEEDS = { idle: 0, gk_idle: 0, walk: 1.5, jog: 3.0, run: 5.5, sprint: 7.5 };
const LOCO_KEYS = ['idle', 'gk_idle', 'walk', 'jog', 'run', 'sprint'];
export const RATE_MIN = 0.6, RATE_MAX = 1.5; // playback-rate clamp
const KICK_KEYS = new Set(['pass', 'shoot', 'lob']);
const RUNUP_MIN = 0.7; // sim contact delay from which a kick counts as a set-piece run-up (open play: about 0.2 s)
const RUNUP_LEAD = { shoot: 0.42, lob: 0.5, pass: 0.36 }; // seconds of the strike clip shown before contact
// every clip whose contact foot depends on the ball side (mirrored variants prewarmed)
const FOOT_KEYS = new Set(['pass', 'shoot', 'lob', 'run_pass', 'run_shoot', 'volley', 'first_touch_run', 'receive', 'gk_kick', 'instep_strike', 'placed_strike', 'stepover', 'sole_roll', 'dragback', 'body_feint']);
const LOOP_ONESHOT = new Set(['celebrate', 'dejected', 'cheer']);
const ONESHOT_CHAIN = {
  pass: ['pass', 'shoot'], shoot: ['shoot', 'pass'], lob: ['lob', 'shoot', 'pass'],
  tackle: ['tackle', 'slide'], slide: ['slide', 'tackle'], header: ['header', 'receive'],
  receive: ['receive'], fall: ['fall'], gk_catch: ['gk_catch'], gk_throw: ['gk_throw', 'pass'],
  celebrate: ['celebrate'], dejected: ['dejected'], cheer: ['celebrate_lib', 'celebrate'], // cheer: standing fist pump (team-mates joining a celebration, client-side goal director) gk_get_up: ['gk_get_up', 'get_up'], get_up: ['get_up', 'gk_get_up'],
  gk_dive_left: ['gk_dive_left', 'gk_dive_right'], gk_dive_right: ['gk_dive_right', 'gk_dive_left'],
  gk_dive_low_left: ['gk_dive_low_left', 'gk_dive_left'], gk_dive_low_right: ['gk_dive_low_right', 'gk_dive_right'],
  get_up_front: ['get_up_front', 'get_up_back', 'get_up'], get_up_back: ['get_up_back', 'get_up_front', 'get_up'],
  run_pass: ['run_pass', 'pass'], run_shoot: ['run_shoot', 'shoot'], volley: ['volley', 'shoot'], first_touch_run: ['first_touch_run', 'receive'],
  throw_in: ['throw_in'], gk_kick: ['gk_kick', 'shoot'], stumble: ['stumble'], run_stop: ['run_stop'],
  placed_strike: ['placed_strike','shoot'], instep_strike: ['instep_strike','shoot'],
  shoulder_barge: ['shoulder_barge','tackle'], shoulder_brace: ['shoulder_brace','stumble'], shirt_pull: ['shirt_pull','tackle'],
  gk_spread: ['gk_spread','gk_ready'], gk_claim: ['gk_claim','gk_catch'], gk_tip: ['gk_tip','gk_catch'], gk_punch: ['gk_punch','gk_catch'],
  plant_turn: ['plant_turn','turn_180'],
  stepover: ['stepover'], sole_roll: ['sole_roll'], dragback: ['dragback'], body_feint: ['body_feint'],
};
const DEFAULT_CONTACT_FRAC = { pass: 0.35, shoot: 0.4, lob: 0.4 };
// durations/contact times as produced by shared/ (kick 0.42 s, contact at KICK_CONTACT_DELAY; tackle 0.5 s, contact 0.15; slide 0.9; header 0.5)
const ONESHOT_DUR = { pass: 0.42, shoot: 0.42, lob: 0.42, tackle: 0.5, slide: 0.9, header: 0.5, receive: 0.4, stumble: 1.0, throw_in: 1.6, fall: 1.0, gk_dive_left: 0.8, gk_dive_right: 0.8, gk_catch: 0.8, gk_throw: 0.6 };
const CONTACT_SIM = { pass: () => KICK_CONTACT_DELAY, shoot: () => KICK_CONTACT_DELAY, lob: () => KICK_CONTACT_DELAY, tackle: () => 0.15, slide: () => 0.19, header: () => 0.22,
  stepover: () => .34, sole_roll: () => .13, dragback: () => .14, body_feint: () => 0,
  instep_strike: () => KICK_CONTACT_DELAY, placed_strike: () => KICK_CONTACT_DELAY,
  run_pass: () => KICK_CONTACT_DELAY, run_shoot: () => KICK_CONTACT_DELAY, volley: () => KICK_CONTACT_DELAY, gk_kick: () => KICK_CONTACT_DELAY,
  first_touch_run: () => 0.075, receive: () => 0.075, throw_in: () => 0.48, gk_throw: () => 0.35 };
// get-up clips begin with a long lie-still; skip it (seconds into the clip) so the player rises as soon as the sim frees him
const SELF_START = { gk_get_up: 1.0, get_up_front: 0.7, get_up_back: 0.5 };
const GROUND_FRONT = new Set(['slide', 'fall']); // the fall clip ends face-down: rising from the back get-up blended through a twisted upright pose // get-up variant after these (others use get_up_back)

// ---------------------------------------------------------------- pure math
export const wrapAngle = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };
export const angleDiff = (from, to) => wrapAngle(to - from);
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const expLerp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
export function stepAngle(cur, target, maxStep) { const d = angleDiff(cur, target); return wrapAngle(cur + clamp(d, -maxStep, maxStep)); }
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** stops: [{key, v}] sorted by v. Returns [{key, w}] (weights sum to 1) for the given ground speed. */
export function locomotionBlend(speed, stops) {
  if (!stops.length) return [];
  if (speed <= stops[0].v) return [{ key: stops[0].key, w: 1 }];
  const last = stops[stops.length - 1];
  if (speed >= last.v) return [{ key: last.key, w: 1 }];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (speed >= a.v && speed <= b.v) { const t = (speed - a.v) / (b.v - a.v); return [{ key: a.key, w: 1 - t }, { key: b.key, w: t }]; }
  }
  return [{ key: last.key, w: 1 }];
}

/** Piecewise-linear clip time so the clip's contact frame lands exactly `delay` s after animation start.
 *  Pre-contact playback is capped at maxRate (long wind-ups are trimmed from the start instead of played absurdly fast);
 *  after contact the clip plays at 1x. */
export function warpOneShotTime(animT, delay, contact, maxRate = 2.5) {
  if (!(delay > 0) || !(contact > 0)) return animT;
  const s0 = Math.max(0, contact - delay * maxRate), rate = (contact - s0) / delay;
  if (animT <= delay) return s0 + animT * rate;
  return contact + (animT - delay);
}
/** Playback rate for a moving clip blended with idle. The idle weight is not
 * part of the gait's authored speed; including it makes slow walking cycle fast. */
export function gaitRate(speed, weightedSpeed, movingWeight) {
  return movingWeight > 1e-3 && weightedSpeed > 1e-3 ? speed * movingWeight / weightedSpeed : 0;
}

/** Inverse of the stride-frequency table: full L+R cycles per second -> authored ground speed (m/s). */
export function speedFromCycleFreq(f) {
  const P = [[0.95, 1.5], [1.25, 3], [1.5, 5.5], [1.75, 7.5], [1.9, 9.5]];
  if (f <= P[0][0]) return P[0][1] * f / P[0][0];
  for (let i = 0; i < P.length - 1; i++) if (f <= P[i + 1][0]) { const t = (f - P[i][0]) / (P[i + 1][0] - P[i][0]); return P[i][1] + (P[i + 1][1] - P[i][1]) * t; }
  return P[P.length - 1][1];
}

// ---------------------------------------------------------------- clip processing
const normName = (n) => n.replace(/^mixamorig[:_]?/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase();

/** Lock hips x/z translation (sim drives position) to the rest pose and keep the vertical bob, scaled by `yScale`
 *  (target rest hips height / source rest hips height: handles cm-vs-m units AND different leg lengths). Pure on values array. */
export function stripRootMotion(values, restX, yScale, restZ) {
  const n = values.length / 3;
  const out = new Float32Array(values.length);
  for (let i = 0; i < n; i++) { out[i * 3] = restX; out[i * 3 + 1] = values[i * 3 + 1] * yScale; out[i * 3 + 2] = restZ; }
  return out;
}

/** Mean heading (yaw about model Y, relative to rest) of a hips quaternion track, in radians. pq = parent world rotation at rest. */
export function meanHipsYaw(values, restQ, pq) {
  let sx = 0, sy = 0; const q = new THREE.Quaternion(), r = new THREE.Quaternion(), pi = pq.clone().invert(), ri = restQ.clone().invert(), v = new THREE.Vector3();
  for (let i = 0; i < values.length; i += 4) {
    q.fromArray(values, i); r.copy(pq).multiply(q).multiply(ri).multiply(pi);
    v.set(0, 0, 1).applyQuaternion(r); const y = Math.atan2(v.x, v.z); sx += Math.cos(y); sy += Math.sin(y);
  }
  return Math.atan2(sy, sx);
}

/** Retarget a clip onto a model: remap track targets by normalised bone name, drop unknown bones/scale tracks,
 *  strip root motion on the root bone (scaled by opts.yScale), drop other position tracks (different skeleton scales),
 *  optionally remove the clip's mean hips heading (opts.removeYaw) so idle/locomotion clips don't rotate the body off the sim facing. */
export function prepareClip(src, root, opts = {}) {
  const yScale = opts.yScale ?? 1;
  const nodes = new Map(), byNorm = new Map();
  root.updateMatrixWorld(true);
  root.traverse((o) => { if (o.name) { nodes.set(o.name, o); byNorm.set(normName(o.name), o); } });
  const tracks = [];
  for (const tr of src.tracks) {
    const dot = tr.name.lastIndexOf('.');
    if (dot < 0) continue;
    const nodeName = tr.name.slice(0, dot), prop = tr.name.slice(dot + 1);
    if (prop === 'scale') continue;
    const node = nodes.get(nodeName) || byNorm.get(normName(nodeName));
    if (!node || !node.isBone) continue;
    const name = node.name + '.' + prop;
    const isRoot = !(node.parent && node.parent.isBone);
    if (prop === 'position') {
      if (!isRoot) continue;
      tracks.push(new THREE.VectorKeyframeTrack(name, tr.times.slice(), stripRootMotion(tr.values, node.position.x, yScale, node.position.z)));
    } else if (prop === 'quaternion') {
      let vals = tr.values.slice();
      if (isRoot && opts.removeYaw && node.parent) {
        const pq = new THREE.Quaternion(); node.parent.matrixWorld.decompose(new THREE.Vector3(), pq, new THREE.Vector3());
        const m = meanHipsYaw(vals, node.quaternion, pq);
        if (Math.abs(m) > 0.01) {
          const R = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -m), pqi = pq.clone().invert(), q = new THREE.Quaternion();
          for (let i = 0; i < vals.length; i += 4) { q.fromArray(vals, i); q.premultiply(pq).premultiply(R).premultiply(pqi); q.toArray(vals, i); }
        }
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(name, tr.times.slice(), vals));
    }
  }
  const c = new THREE.AnimationClip(src.name, src.duration, tracks);
  c.userData = { ...(src.userData || {}) };
  return c;
}

/** Quaternion mirrored across the YZ plane (left<->right): (x,y,z,w) -> (x,-y,-z,w). */
export function mirrorQuaternionValues(v) {
  const o = new Float32Array(v.length);
  for (let i = 0; i < v.length; i += 4) { o[i] = v[i]; o[i + 1] = -v[i + 1]; o[i + 2] = -v[i + 2]; o[i + 3] = v[i + 3]; }
  return o;
}
export function mirrorTrackName(name) {
  return name
    .replace(/Left/g, '\u0001').replace(/Right/g, 'Left').replace(/\u0001/g, 'Right')
    .replace(/left/g, '\u0001').replace(/right/g, 'left').replace(/\u0001/g, 'right')
    .replace(/([._:])L(?=[._:0-9A-Z]|$)/g, '$1\u0002').replace(/([._:])R(?=[._:0-9A-Z]|$)/g, '$1L').replace(/\u0002/g, 'R');
}
/** Mirror a (prepared) clip by swapping Left/Right bone tracks and mirroring quaternions. */
export function mirrorClip(clip) {
  const tracks = clip.tracks.map((tr) => {
    const dot = tr.name.lastIndexOf('.');
    const node = tr.name.slice(0, dot), prop = tr.name.slice(dot);
    const name = mirrorTrackName(node) + prop;
    if (prop === '.quaternion') return new THREE.QuaternionKeyframeTrack(name, tr.times.slice(), mirrorQuaternionValues(tr.values));
    if (prop === '.position') { const v = tr.values.slice(); for (let i = 0; i < v.length; i += 3) v[i] = -v[i]; return new THREE.VectorKeyframeTrack(name, tr.times.slice(), v); }
    return tr.clone();
  });
  const c = new THREE.AnimationClip(clip.name + '_mirror', clip.duration, tracks);
  c.userData = { ...(clip.userData || {}) };
  return c;
}

/** Authored ground speed of a (prepared, root-motion-free) locomotion clip, measured from the pose: the stance foot (lower ankle,
 *  near the floor) travels backwards relative to the hips at exactly the ground speed the clip was authored for.
 *  `scene` = unscaled rest-pose model scene, `scale` = metres per scene unit (entry.baseScale), cycles = cycles contained in the clip. */
export function measureStanceSpeed(scene, clip, scale, cycles = 1, axis = 'z') {
  const root = SkeletonUtils.clone(scene), mixer = new THREE.AnimationMixer(root), act = mixer.clipAction(clip); act.play();
  const find = (re) => { let r = null; root.traverse((o) => { if (!r && o.isBone && re.test(normName(o.name))) r = o; }); return r; };
  const hips = find(/^hips/), L = find(/^leftfoot$/), R = find(/^rightfoot$/); if (!hips || !L || !R) return null;
  const dur = clip.duration / cycles, n = Math.max(8, Math.round(dur * 60)), dt = dur / n, p = new THREE.Vector3(), h = new THREE.Vector3();
  const pos = []; let minY = 1e9;
  for (let i = 0; i <= n; i++) {
    mixer.setTime(i * dt); root.updateMatrixWorld(true); hips.getWorldPosition(h);
    const f = [L, R].map((b) => { b.getWorldPosition(p); return { z: (p[axis] - h[axis]) * scale, y: p.y * scale }; }); pos.push(f); minY = Math.min(minY, f[0].y, f[1].y);
  }
  const vs = [];
  for (let i = 1; i <= n; i++) for (let k = 0; k < 2; k++) {
    const a = pos[i][k], b = pos[i - 1][k], other = pos[i][1 - k];
    if (a.y <= other.y && a.y < minY + 0.04) vs.push(-(a.z - b.z) / dt);
  }
  if (vs.length < 4) return null;
  vs.sort((x, y) => x - y); return vs[vs.length >> 1]; // median: robust to heel-strike / toe-off spikes
}

/** Phase (0..1 of one cycle) at which the LEFT foot is furthest forward of the hips (= just before heel strike).
 *  Measured the same way for every gait so blended clips stay in step. */
export function measureLeftStrike(scene, clip, cycles = 1) {
  const root = SkeletonUtils.clone(scene), mixer = new THREE.AnimationMixer(root), act = mixer.clipAction(clip); act.play();
  const find = (re) => { let r = null; root.traverse((o) => { if (!r && o.isBone && re.test(normName(o.name))) r = o; }); return r; };
  const hips = find(/^hips/), L = find(/^leftfoot$/), R = find(/^rightfoot$/); if (!hips || !L || !R) return null;
  const dur = clip.duration / cycles, n = 48, a = new THREE.Vector3(), b = new THREE.Vector3(); let sx = 0, sy = 0;
  // first Fourier harmonic of (leftZ - rightZ): robust against noisy single-frame maxima
  for (let i = 0; i < n; i++) { mixer.setTime(i * dur / n); root.updateMatrixWorld(true); L.getWorldPosition(a); R.getWorldPosition(b); const d = a.z - b.z, th = 2 * Math.PI * i / n; sx += d * Math.cos(th); sy += d * Math.sin(th); }
  return ((Math.atan2(sy, sx) / (2 * Math.PI)) % 1 + 1) % 1;
}

/** Authored ground speed of a locomotion clip from its root (hips) position track: horizontal travel / duration.
 *  Returns null for in-place clips or implausible values (caller falls back to the nominal table). */
export function measureClipSpeed(clip, nominal) {
  for (const tr of clip.tracks) {
    if (!/\.position$/.test(tr.name) || !/hips|pelvis|root/i.test(tr.name)) continue;
    const v = tr.values, n = v.length / 3; if (n < 2 || clip.duration <= 0) continue;
    let ymean = 0; for (let i = 0; i < n; i++) ymean += v[i * 3 + 1]; ymean /= n;
    const unit = ymean > 10 ? 0.01 : 1; // cm vs m
    const d = Math.hypot(v[(n - 1) * 3] - v[0], v[(n - 1) * 3 + 2] - v[2]) * unit;
    const sp = d / clip.duration;
    if (sp > nominal * 0.5 && sp < nominal * 1.8) return sp;
  }
  return null;
}

// ---------------------------------------------------------------- heading / lean / look controllers (shared)
/** Max visual yaw rate (rad/s) by speed, from REALISM.md (pivot 700 deg/s, walk 360, jog 250, run 160, sprint ~90-115). */
export function maxYawRate(speed) {
  const pts = [[0, 12], [1.5, 6.3], [3, 4.5], [5.5, 3.0], [8, 2.0]];
  if (speed <= pts[0][0]) return pts[0][1];
  for (let i = 0; i < pts.length - 1; i++) if (speed <= pts[i + 1][0]) { const t = (speed - pts[i][0]) / (pts[i + 1][0] - pts[i][0]); return lerpN(pts[i][1], pts[i + 1][1], t); }
  return pts[pts.length - 1][1];
}
export class HeadingController {
  constructor() { this.yaw = 0; this.yawRate = 0; this.bank = 0; this.pitch = 0; this.speedS = 0; this.accel = 0; this._init = false;
    this.ax = 0; this.az = 0; this._vx = 0; this._vz = 0; this.lookYaw = 0; this.lookPitch = 0; this.fast = false; }
  /** targetYaw is three.js yaw (PI/2 - simFacing); vx,vz sim-world velocity. */
  update(dt, targetYaw, speed, vx = 0, vz = 0) {
    if (!this._init) { this.yaw = targetYaw; this.speedS = speed; this._vx = vx; this._vz = vz; this._init = true; this.ax = this.az = 0; }
    const prev = this.yaw;
    // the sim already rate-limits facing (locomote), so the client only lightly smooths: 16 rad/s, 28 during one-shots
    this.yaw = stepAngle(this.yaw, targetYaw, (this.fast ? 20 : 16) * dt); // 28 rad/s read as a facing snap at tackle/header start
    const rate = dt > 0 ? angleDiff(prev, this.yaw) / dt : 0;
    this.yawRate = expLerp(this.yawRate, rate, 14, dt);
    this.speedS = expLerp(this.speedS, speed, speed > this.speedS ? 30 : 12, dt); // fast attack: no idle-pose glide when setting off
    // acceleration vector from snapshot velocity deltas, smoothed
    if (dt > 0) { this.ax = expLerp(this.ax, (vx - this._vx) / dt, 9, dt); this.az = expLerp(this.az, (vz - this._vz) / dt, 9, dt); }
    this._vx = vx; this._vz = vz;
    const sp = Math.hypot(vx, vz);
    let aAlong = 0, aLatLeft = 0;
    if (sp > 0.3) { const ux = vx / sp, uz = vz / sp; aAlong = this.ax * ux + this.az * uz; aLatLeft = -(ux * this.az - uz * this.ax); }
    this.accel = aAlong;
    // forward trunk lean: base by speed (walk~2deg, jog~6, sprint~11) + atan(a/g) while accelerating; whole range capped at 40 deg
    const base = 0.04 + 0.16 * smoothstep(1, 7.5, this.speedS);
    const pitchT = clamp(base * smoothstep(0.2, 1.2, this.speedS) + Math.atan(clamp(aAlong, -10, 6.5) / 9.81) * 0.95 * smoothstep(0.1, 1.0, this.speedS + Math.max(0, aAlong) * 0.3), -0.4, 0.62);
    // braking: the sim stops a sprinter in ~0.25 s; with the 0.12 s lag the lean-back only arrived once he had stopped. Lean back fast.
    this.pitch = expLerp(this.pitch, pitchT, pitchT < this.pitch && aAlong < -2 ? 18 : 8, dt);
    // hard braking (0..1): the animator sinks the hips and bends the knees into the plant
    this.brake = expLerp(this.brake || 0, smoothstep(2.5, 11, -aAlong) * smoothstep(0.8, 3.5, this.speedS), 16, dt);
    // cornering lean from lateral acceleration (<= 8 m/s^2): atan(a/g) * 0.6
    const bankT = Math.atan(clamp(aLatLeft, -8, 8) / 9.81) * 0.6 * smoothstep(0.5, 2, this.speedS);
    this.bank = expLerp(this.bank, bankT, 8, dt);
  }
  /** Head look toward ball (world coords). Clamped + smoothed; relYaw/relPitch in body space. */
  look(dt, px, pz, ballX, ballY, ballZ, enable = true) {
    let ty = 0, tp = 0;
    if (enable && ballX !== undefined) {
      const dx = ballX - px, dz = ballZ - pz, dist = Math.hypot(dx, dz);
      if (dist < 30 && dist > 0.3) {
        const rel = angleDiff(this.yaw, Math.atan2(dx, dz));
        if (Math.abs(rel) < 2.4) { ty = clamp(rel, -1.0, 1.0); tp = clamp(Math.atan2(1.6 - ballY, dist), -0.4, 0.45); }
      }
    }
    this.lookYaw = expLerp(this.lookYaw, ty, 7, dt);
    this.lookPitch = expLerp(this.lookPitch, tp, 7, dt);
  }
}
const lerpN = (a, b, t) => a + (b - a) * t;

// ---------------------------------------------------------------- base animator
class AnimatorBase {
  constructor() {
    this.object = new THREE.Group();
    this.h = new HeadingController();
    this._lastX = null; this._lastZ = null;
    this._lastAnim = null; this._lastAnimT = 0;
  }
  get yaw() { return this.h.yaw; }
  _common(dt, s) {
    const speed = Math.hypot(s.vx || 0, s.vz || 0);
    const jump = this._lastX !== null ? Math.hypot(s.x - this._lastX, s.z - this._lastZ) : 0;
    if (jump > 6) this.h._init = false; // teleport
    this._placed = jump > 1.2; // placed by the sim (restart, kick-off): view-side offsets and held feet must not drag across
    this._lastX = s.x; this._lastZ = s.z;
    this.object.position.set(s.x, 0, s.z);
    this.h.update(dt, Math.PI / 2 - s.facing - (this.facingBias || 0), speed, s.vx || 0, s.vz || 0);
    this.object.rotation.y = this.h.yaw;
    const b = s.ball;
    this.h.look(dt, s.x, s.z, b && b.x, b && b.y, b && b.z, true);
    return speed;
  }
  /** returns true when snapshot animation (re)started */
  _animRestarted(s) {
    const r = s.anim !== this._lastAnim || s.animT < this._lastAnimT - 0.06;
    this._lastAnim = s.anim; this._lastAnimT = s.animT;
    return r;
  }
}


// ---------------------------------------------------------------- pass 25: tackle styles (view only overlay, see GLBAnimator.duelFx)
/** envelope: 0 before a, rises to 1 at b, holds, falls to 0 between c and d (seconds) */
export const env4 = (t, a, b, c, d) => smoothstep(a, b, t) * (1 - smoothstep(c, d, t));
/** Per style and role ('tk' tackler, 'vc' the man dispossessed):
 *  trunk: [kind, a, b, c, d, amount(, freq)] - 'p' pitch (+ forward, rad), 'r' roll toward the other player (+ = into him, rad),
 *         'f' pitch toward him (sign follows whether he is in front or behind), 'h' hip drop (m), 'w' (pass 26) balance wobble: a roll
 *         that swings side to side at `freq` Hz (rad)
 *  leg:   [a, b, c, d, reach (m), toe height (m)] - the boot on the ball side reaches for where the ball was at contact
 *  arms:  [a, b, c, d, near, far] - near / far arm (relative to the other player): [out, up, forward, weight] from the shoulder (m)
 *  shove: (pass 26) [a, b, c, d, m] - the drawn body is carried this far (smoothly, then eased back onto the sim's position): the
 *         carrier away from the tackler (a step back / a stagger), the tackler toward him (the lunge)
 *  gather:(pass 26, tackler, `kept` poke / ricochet only) [a, b, c, d] - after the contact the boot nearest the ball goes onto it
 *  knock: [impulse magnitude (trunk spring), root knock (m)] for players.js (replaces the generic contact reaction)
 *  Timings are from the won-tackle event (the sim's contact: 0.15 s into the tackle clip).
 *  Pass 26 (critic round 10): sized for the BROADCAST camera, where a player is ~40 px tall (the pass-25 values were judged on a
 *  ~130 px close shot and read as nothing at 40 px): the carrier's reaction is ~1.5x (trunk, arms, a visible step back / stagger,
 *  a wobble on a poke / steal), the tackler's lunge carries his body ~0.2 m into the challenge. 0.45 rad of lean is ~8 px of head
 *  travel at 40 px; the step back adds 3-6 px. */
export const DUEL_FX = {
  // planted front-on block: the tackler sinks into the challenge with an impact jolt (forward then a recoil), the carrier is stopped
  // dead, rocks back on his heels (step back), arms thrown up and out
  block: { dur: 0.85,
    tk: { trunk: [['h', 0.0, 0.06, 0.16, 0.42, 0.14], ['p', 0.0, 0.05, 0.12, 0.3, 0.42], ['p', 0.14, 0.22, 0.26, 0.5, -0.14]], arms: [0.0, 0.08, 0.3, 0.55, [0.46, -0.28, 0.18], [0.5, -0.24, 0.12]], shove: [0.0, 0.07, 0.2, 0.55, 0.2], knock: [0.1, 0] },
    vc: { trunk: [['f', 0.0, 0.05, 0.1, 0.3, -0.62], ['h', 0.04, 0.12, 0.24, 0.55, 0.12], ['w', 0.18, 0.28, 0.55, 0.85, 0.12, 2.6]], arms: [0.02, 0.1, 0.4, 0.75, [0.44, 0.22, 0.34], [0.6, 0.3, 0.22]], shove: [0.0, 0.14, 0.32, 0.85, 0.4], knock: [0.42, 0] } },
  // from behind: the tackler leans round the man and toes the ball away; the carrier is nudged forward off balance, arms flailing, and
  // wobbles as he finds his feet again
  steal: { dur: 0.95,
    tk: { trunk: [['p', 0.0, 0.06, 0.18, 0.45, 0.28], ['r', 0.0, 0.08, 0.2, 0.48, 0.24], ['h', 0.0, 0.08, 0.2, 0.45, 0.08]], leg: [0.0, 0.05, 0.16, 0.36, 0.95, 0.06], arms: [0.0, 0.08, 0.3, 0.6, [0.08, -0.22, 0.42, 0.8], [0.48, -0.16, -0.08]], shove: [0.0, 0.07, 0.2, 0.55, 0.16], knock: [0.06, 0] },
    vc: { trunk: [['p', 0.02, 0.12, 0.28, 0.66, 0.46], ['r', 0.04, 0.14, 0.28, 0.66, -0.22], ['w', 0.22, 0.34, 0.64, 0.95, 0.18, 2.4]], arms: [0.04, 0.14, 0.42, 0.85, [0.5, 0.06, -0.36], [0.64, 0.3, 0.3]], shove: [0.02, 0.16, 0.38, 0.92, 0.36], knock: [0.3, 0] } },
  // side by side at pace, shoulder to shoulder: the tackler leans his near shoulder in; the carrier is knocked off his line, leans hard
  // away and staggers (the sim plays a 0.6 s stumble and pushes him ~2 m/s sideways; players.js shows the brace first, then the stumble)
  barge: { dur: 0.95,
    tk: { trunk: [['r', 0.0, 0.05, 0.2, 0.5, 0.4], ['p', 0.0, 0.06, 0.2, 0.45, 0.1], ['h', 0.0, 0.06, 0.2, 0.45, 0.06]], arms: [0.0, 0.06, 0.3, 0.6, [0.06, -0.34, 0.12], [0.54, -0.1, 0.08]], shove: [0.0, 0.06, 0.18, 0.5, 0.14], knock: [0.12, 0] },
    vc: { trunk: [['r', 0.0, 0.08, 0.34, 0.8, -0.62], ['p', 0.12, 0.25, 0.45, 0.85, 0.3], ['h', 0.14, 0.26, 0.45, 0.8, 0.12], ['w', 0.4, 0.5, 0.7, 0.95, 0.1, 2.2]], arms: [0.02, 0.1, 0.46, 0.9, [0.48, 0.0, 0.3], [0.72, 0.36, -0.02]], shove: [0.0, 0.12, 0.34, 0.95, 0.45], knock: [0.5, 0] } },
  // standing toe-poke: the reaching boot stretches out for the ball, he leans back to reach, arms out for balance; the carrier flinches
  // back off it (a step back), arms out, and wobbles
  poke: { dur: 0.85,
    tk: { trunk: [['p', 0.0, 0.05, 0.18, 0.42, -0.24], ['h', 0.0, 0.06, 0.18, 0.42, 0.12]], leg: [0.0, 0.04, 0.18, 0.4, 1.1, 0.1], arms: [0.0, 0.06, 0.26, 0.5, [0.52, -0.02, 0.12], [0.54, -0.04, 0.04]], shove: [0.0, 0.06, 0.16, 0.45, 0.16], gather: [0.2, 0.3, 0.46, 0.62], knock: [0.06, 0] },
    vc: { trunk: [['p', 0.0, 0.06, 0.2, 0.5, -0.34], ['r', 0.02, 0.1, 0.24, 0.55, -0.22], ['w', 0.14, 0.24, 0.58, 0.85, 0.2, 2.8]], arms: [0.0, 0.08, 0.36, 0.75, [0.54, 0.2, 0.28], [0.62, 0.26, 0.2]], shove: [0.0, 0.11, 0.28, 0.8, 0.32], knock: [0.24, 0] } },
  // the ball cannons off the carrier's shins: he flinches (knees buckle, trunk snaps back then folds forward, arms fly up and out,
  // a step back off the contact)
  ricochet: { dur: 0.85,
    tk: { trunk: [['p', 0.0, 0.05, 0.12, 0.32, 0.22], ['h', 0.0, 0.06, 0.14, 0.38, 0.09]], arms: [0.0, 0.06, 0.24, 0.5, [0.46, -0.22, 0.12], [0.48, -0.2, 0.08]], shove: [0.0, 0.06, 0.16, 0.45, 0.16], gather: [0.22, 0.32, 0.48, 0.64], knock: [0.1, 0] },
    vc: { trunk: [['p', 0.0, 0.04, 0.1, 0.26, -0.6], ['p', 0.16, 0.26, 0.4, 0.7, 0.45], ['h', 0.0, 0.05, 0.22, 0.6, 0.18], ['w', 0.3, 0.4, 0.62, 0.85, 0.12, 2.6]], arms: [0.0, 0.05, 0.34, 0.75, [0.62, 0.4, 0.16], [0.68, 0.46, 0.08]], shove: [0.0, 0.09, 0.26, 0.8, 0.32], knock: [0.34, 0] } },
  // slide: the slide clip / contact IK / trip already read; only the contact reaction as before
  slide: { dur: 0.01, tk: { trunk: [], knock: [0.07, 0] }, vc: { trunk: [], knock: [0.42, 0.16] } },
  // pass 26: touchline 50-50 that went out off one of them (`deflect` with `contest`): the sim plays shoulder_barge / shoulder_brace;
  // both lean their near shoulder into the other, a jolt apart
  contest: { dur: 0.6,
    tk: { trunk: [['r', 0.0, 0.06, 0.2, 0.5, 0.36], ['h', 0.0, 0.06, 0.2, 0.45, 0.06]], arms: [0.0, 0.06, 0.28, 0.55, [0.08, -0.32, 0.12], [0.5, -0.1, 0.06]], shove: [0.06, 0.16, 0.26, 0.6, -0.16], knock: [0.2, 0] },
    vc: { trunk: [['r', 0.0, 0.06, 0.2, 0.5, 0.3], ['h', 0.0, 0.06, 0.2, 0.45, 0.06]], arms: [0.0, 0.06, 0.28, 0.55, [0.08, -0.32, 0.12], [0.5, -0.06, 0.06]], shove: [0.06, 0.16, 0.26, 0.6, 0.16], knock: [0.2, 0] } }, // shove: both jolted apart
};
export const TACKLE_STYLES = ['block', 'steal', 'barge', 'poke', 'ricochet', 'slide'];
/** Style for a won tackle event: the sim's `style` (pass 24) or, from an older server / an unstyled event, the same geometry the sim
 *  uses (slide; side by side at pace => barge; from behind => steal; else block). tk / vc: { x, z, vx, vz, facing } (sim coords). */
export function tackleStyle(e, tk, vc) {
  if (e && TACKLE_STYLES.includes(e.style)) return e.style;
  if (e && e.slide) return 'slide';
  if (!tk || !vc) return 'block';
  const ofx = Math.cos(vc.facing || 0), ofz = Math.sin(vc.facing || 0), rx = tk.x - vc.x, rz = tk.z - vc.z, rl = Math.hypot(rx, rz) || 1;
  const along = (rx * ofx + rz * ofz) / rl;
  if (Math.abs(along) < 0.55 && rl < 1.1 && Math.hypot(vc.vx || 0, vc.vz || 0) > 2.5) return 'barge';
  return along * rl < -0.32 ? 'steal' : 'block';
}

// ---------------------------------------------------------------- GLB animator
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _m = new THREE.Matrix4(), _inv = new THREE.Matrix4();
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _pq = new THREE.Quaternion(), _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
const _A = new THREE.Vector3(), _B = new THREE.Vector3(), _C = new THREE.Vector3(), _T = new THREE.Vector3(), _d = new THREE.Vector3(), _n = new THREE.Vector3(), _B2 = new THREE.Vector3(), _C1 = new THREE.Vector3();
const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1);

const FWD_KEYS = ['walk', 'jog', 'run', 'sprint'];
const DIR_ALIASES = { l: ['strafe_left', 'strafeL', 'strafe_l', 'sidestep_left'], r: ['strafe_right', 'strafeR', 'strafe_r', 'sidestep_right'], b: ['backpedal', 'back', 'run_back', 'walk_back'] };
const GROUND = new Set(['slide', 'fall', 'gk_dive_left', 'gk_dive_right', 'gk_dive_low_left', 'gk_dive_low_right']);
const FADE_OUT = { slide: 0.35, fall: 0.5, gk_dive_left: 0.5, gk_dive_right: 0.5, gk_dive_low_left: 0.5, gk_dive_low_right: 0.5, stumble: 0.3, header: 0.3, celebrate: 0.3, dejected: 0.3 };
const ease3 = (w) => w * w * (3 - 2 * w);
// root hold weight by layer clock (see update): the standing-tackle clip lunges by ~0.15 s and then holds the lunge while the sim slides the body on
const HOLD_ROOT = { tackle: (c) => smoothstep(0.09, 0.17, c) * (1 - smoothstep(0.42, 0.56, c)) * 0.85 };
// one-shots whose feet may be locked to the turf while they are down (no jumps, dives, slides, falls, knee slides)
const LOCKABLE = new Set(['plant_turn', 'run_stop', 'turn_180', 'tackle', 'pass', 'shoot', 'lob', 'run_pass', 'run_shoot', 'instep_strike', 'placed_strike', 'volley',
  'receive', 'first_touch_run', 'stumble', 'shoulder_barge', 'shoulder_brace', 'shirt_pull', 'gk_catch', 'gk_throw', 'gk_kick', 'throw_in', 'cheer', 'dejected', 'gk_spread',
  'stepover', 'sole_roll', 'dragback', 'body_feint']);
// keeper dives: clip time (s) at which the gloves are at full stretch (measured from the clips, assets-src/qa/p19a). Timed onto the ball's arrival; the first 42% (set crouch) is skipped because the sim launches him sideways at once
const DIVE_REACH = { gk_dive_left: 0.86, gk_dive_right: 0.52, gk_dive_low_left: 0.86, gk_dive_low_right: 0.8 };
const _hb = Array.from({ length: 7 }, () => new THREE.Vector3()), _hq = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()]; // scratch for _holdBall
const catOf = (n) => { // bone category from normalised name
  if (/^(left|right)(upleg|leg|foot|toe)/.test(n)) return n.startsWith('left') ? 'legL' : 'legR';
  if (/^hips|^pelvis/.test(n)) return 'hips';
  return 'upper';
};

/** Per-bone pose snapshot (quaternions for all bones + hips position). */
class PoseBuf { constructor(n) { this.q = new Float32Array(n * 4); this.p = new Float32Array(3); } }

class GLBAnimator extends AnimatorBase {
  constructor(assets, entry, scale = 1, label = null, portraitId = null, kit = null) {
    super();
    this.assets = assets; this.entry = entry;
    this.flip = new THREE.Group(); this.object.add(this.flip);
    this.model = SkeletonUtils.clone(entry.scene);
    this.clubMaterials=new Map();
    if(kit) this.model.traverse(o=>{
      if(!o.isSkinnedMesh||o.userData.numberDecal)return;
      const assign=source=>{
        if(!this.clubMaterials.has(source))this.clubMaterials.set(source,makeClubMaterial(source,kit));
        return this.clubMaterials.get(source);
      };
      o.material=Array.isArray(o.material)?o.material.map(assign):assign(o.material);
    });
    this.model.scale.setScalar(entry.baseScale * scale);
    this.model.rotation.y = entry.rotationY || 0;
    this.flip.add(this.model);
    this.detailMeshes = [];
    this.model.traverse(o => { if (o.morphTargetDictionary?.shirtFold === 0) this.detailMeshes.push(o); });
    this.model.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; if (o.isSkinnedMesh && !o.userData.numberDecal) for(const m of [].concat(o.material)) patchKitMaterial(m); } });
    // ---- bones
    this.bones = []; this.bIdx = new Map(); this.cat = [];
    this.model.traverse((o) => { if (o.isBone) { this.bIdx.set(o.name, this.bones.length); this.bones.push(o); this.cat.push(catOf(normName(o.name))); } });
    const find = (re) => this.bones.find((b) => re.test(normName(b.name)));
    this.hips = this.bones.find((b) => !(b.parent && b.parent.isBone)) || null;
    this.spines = this.bones.filter((b) => /^(spine|chest)/.test(normName(b.name))).sort((a, b) => depth(a) - depth(b));
    this.neck = find(/^neck/); this.head = find(/^head$/);
    this.legs = {}; for (const side of ['left', 'right']) {
      const up = find(new RegExp('^' + side + 'upleg')), low = find(new RegExp('^' + side + 'leg$')), foot = find(new RegExp('^' + side + 'foot$'));
      if (up && low && foot) { this.legs[side] = { up, low, foot, pin: null, len: 0.9 }; }
    }
    this.model.updateMatrixWorld(true);
    this.object.updateMatrixWorld(true);
    if (portraitId) attachPortrait(this.model, this.head, portraitId);
    if (label) { try { attachNumbers(this.model, this.object, this.spines[this.spines.length - 1], label); } catch (e) { console.warn('number decals failed', e); } }
    for (const lg of Object.values(this.legs)) { lg.up.getWorldPosition(_A); lg.low.getWorldPosition(_B); lg.foot.getWorldPosition(_C); lg.len = _A.distanceTo(_B) + _B.distanceTo(_C); }
    this.ankleRest = 0.09; // metres above ground in the bind pose
    this.object.updateMatrixWorld(true);
    { const f = this.legs.left?.foot; if (f) { f.getWorldPosition(_p); this.ankleRest = Math.max(0.03, _p.y - this.object.position.y); } }
    // ---- mixers: locomotion and one-shots are evaluated in separate passes and blended per bone by us
    this.mixLoco = new THREE.AnimationMixer(this.model); this.mixAct = new THREE.AnimationMixer(this.model);
    const nb = this.bones.length;
    this.stLoco = new PoseBuf(nb); this.stAct = new PoseBuf(nb); this.out = new PoseBuf(nb); this.tmp = new PoseBuf(nb);
    for (let i = 0; i < nb; i++) { this.bones[i].quaternion.toArray(this.stLoco.q, i * 4); this.stAct.q.set(this.stLoco.q.subarray(i * 4, i * 4 + 4), i * 4); }
    if (this.hips) { this.hips.position.toArray(this.stLoco.p); this.hips.position.toArray(this.stAct.p); }
    // ---- locomotion clips
    this.loco = {}; this.groups = { f: [], l: [], r: [], b: [], x: [] };
    const addLoco = (k, group, clipKey) => {
      const c = assets.getClip(entry, clipKey || k, false);
      if (!c) return;
      const cycles = c.cycles || 1, cd = c.clip.duration / cycles / (c.ts || 1);
      const a = this.mixLoco.clipAction(c.clip); a.setLoop(THREE.LoopRepeat, Infinity); a.setEffectiveTimeScale(0); a.setEffectiveWeight(0); a.play(); a.enabled = false;
      const rec = { key: k, action: a, dur: c.clip.duration, cycles, cd, v: c.v ?? LOCO_SPEEDS[k] ?? 2.5, w: 0, tw: 0, group, off: c.off ?? 0.5, still: k === 'idle' || k === 'gk_idle' || k === 'idle_tired' || k === 'jockey' };
      this.loco[k] = rec; this.groups[group].push(rec);
    };
    const idleSrc = entry.clips.idle || entry.clips.gk_idle;
    const gkIdleKey = assets.getClip(entry, 'gk_ready', false) ? 'gk_ready' : 'gk_idle';
    if (assets.getClip(entry, 'idle', false)) addLoco('idle', 'f');
    if (entry.role === 'gk' && assets.getClip(entry, gkIdleKey, false)) addLoco('gk_idle', 'f', gkIdleKey);
    else if (!this.loco.idle && assets.getClip(entry, 'gk_idle', false)) addLoco('gk_idle', 'f');
    this.idleKeys = ['idle', 'gk_idle'].filter((k) => this.loco[k]);
    // a GK-less alias: if only idle exists, gk_idle -> same record (single phase, review #14)
    if (this.loco.idle && !this.loco.gk_idle) this.loco.gk_idle = this.loco.idle;
    if (this.loco.gk_idle && !this.loco.idle) this.loco.idle = this.loco.gk_idle;
    for (const k of FWD_KEYS) addLoco(k, 'f');
    addLoco('idle_tired', 'x'); addLoco('jockey', 'x');
    for (const g of ['l', 'r', 'b']) for (const al of DIR_ALIASES[g]) if (assets.getClip(entry, al, false)) { addLoco(al, g); break; }
    this.phase = Math.random(); this.phases = { f: Math.random(), l: 0, r: 0, b: 0 };
    this.idleT = Math.random(); this.dirW = { f: 1, l: 0, r: 0, b: 0 };
    // ---- one-shot layers (prewarmed)
    this.layerCache = new Map(); this.active = null; this.layers = [];
    this.estT = 0; this._seenAnimT = -1; this._sinceSnap = 0;
    this.lean = new THREE.Quaternion(); this.lookQ = new THREE.Quaternion();
    this.gate = 1; this.lastSpeed = 0; this.hipDrop = 0; this.peak = 0; this.strideS = 1; this.strideDrop = 0; this.jw = 0; this.tiredW = 0; this.headForce = 0; this.ball = null;
    this.hitP = this.hitVP = this.hitR = this.hitVR = 0; this.lagX = this.lagZ = 0; this.hopT = 0; this.jumpY = 0; this.recvMode = null;
    for (const k of Object.keys(ONESHOT_CHAIN)) { this._getLayer(k, ''); if (FOOT_KEYS.has(k) || k === 'slide') this._getLayer(k, 'M'); }
  }

  dispose() {
    for(const [source,material] of this.clubMaterials) releaseClubMaterial(source,material);
    this.clubMaterials.clear();
    this.mixLoco.uncacheRoot(this.model);
    this.mixAct.uncacheRoot(this.model);
    this.model.traverse(o => {
      if (o.isSkinnedMesh) o.skeleton.dispose();
      if (o.userData.numberDecal) { o.geometry.dispose(); o.material.dispose(); }
    });
    this.model.removeFromParent();
  }

  /** While diving / on the ground / getting up, a held ball belongs between the gloves. Writes the hands' midpoint to `out`,
   *  returns the blend weight (0 = use the sim's ball position). */
  handBall(out, throwing = false) {
    let w = 0; for (const L of this.layers) if (GROUND.has(L.key) || L.key.includes('get_up') || (throwing && L.key === 'throw_in')) w = Math.max(w, L.w);
    if (w < 0.05) return 0;
    if (this._hands === undefined) { const f = (re) => this.bones.find((b) => re.test(normName(b.name))); const l = f(/^lefthand$/), r = f(/^righthand$/); this._hands = l && r ? [l, r] : null; }
    if (!this._hands) return 0;
    this._hands[0].getWorldPosition(_A); this._hands[1].getWorldPosition(_B); out.copy(_A).add(_B).multiplyScalar(0.5);
    return ease3(Math.min(1, w));
  }
  /** One-shot layer for (key, variant). variant 'M' = mirrored (opposite foot) clip. */
  _getLayer(key, variant, inst = 0) {
    const id = variant || inst ? key + '|' + variant + '|' + inst : key; let L = this.layerCache.get(id);
    if (L !== undefined) return L;
    L = null;
    const chain = ONESHOT_CHAIN[key];
    if (chain) for (const k of chain) {
      const c = this.assets.getClip(this.entry, k, k !== key && /gk_dive/.test(key), variant === 'M');
      if (!c) continue;
      const a = this.mixAct.clipAction(inst ? c.clip.clone() : c.clip); a.setLoop(THREE.LoopRepeat, Infinity); a.setEffectiveWeight(1); a.setEffectiveTimeScale(0); a.play(); a.enabled = false;
      const contact = CONTACT_SIM[key] ? (c.contact ?? c.release ?? c.clip.duration * (DEFAULT_CONTACT_FRAC[key] ?? 0.35)) : 0;
      L = { key, variant, inst, action: a, dur: c.clip.duration, end: Math.min(c.clip.duration, c.recover || c.clip.duration), w: 0, target: 0, contact, fit: 1, t: 0, clock: 0, loop: LOOP_ONESHOT.has(key), early: !!c.softFollow, foot: c.foot || 'R', mask: 'full', mv: 0, pinT: -1, rate: 1 };
      break;
    }
    this.layerCache.set(id, L);
    return L;
  }

  _has(k) { return !!this._getLayer(k, '', 0); }
  /** Map the sim's anim key to the best available clip given context (speed, ball height, role). */
  _pickKey(anim, s, speed) {
    const b = s.ball, gk = this.entry.role === 'gk';
    if (anim === 'gk_dive_left' || anim === 'gk_dive_right') { const low = anim.replace('dive', 'dive_low'), y = s.diveY ?? (b ? b.y : 1); if (y < 0.75 && this._has(low)) return low; return anim; } // diveY: height of the ball he commits to (sim pass 19); older snapshots: ball height at the start
    if (gk && anim === 'lob' && this._has('gk_kick') && speed < 2) return 'gk_kick';
    if (s.contactT >= RUNUP_MIN && KICK_KEYS.has(anim)) return anim === 'lob' ? 'shoot' : anim; // (the lob clip stands still for its first half and holds the leg out at hip height: the instep strike reads better for a lofted delivery)
    // set-piece kick with a run-up: plain strike clip, timed by _activate (lead)
    if (anim === 'shoot' || anim === 'pass') {
      // the sim tags a foot strike at a loose ball above 0.45 m as strike:'volley' (older snapshots without the tag: ball height at the trigger)
      if ((s.strike === 'volley' || (s.strike === undefined && b && b.y > 0.52)) && this._has('volley')) return 'volley';
      if (anim === 'shoot' && (s.strike === 'placed' || s.contactT > KICK_CONTACT_DELAY + .025) && this._has('placed_strike')) return 'placed_strike';
      if (anim === 'shoot' && s.strike === 'driven' && this._has('instep_strike')) return 'instep_strike';
      if (speed > 3.0) { const k = anim === 'shoot' ? 'run_shoot' : 'run_pass'; if (this._has(k)) return k; }
    }
    if (anim === 'receive' && speed > 2 && this._has('first_touch_run')) return 'first_touch_run';
    return anim;
  }
  /** Client-driven one-shot (get-up, run-stop...): plays through to its recovery marker at `rate`x. */
  _startSelf(key, rate = 1.4, variant = '') {
    const L = this._getLayer(key, variant, 0); if (!L) return null;
    if (this.layers.includes(L) && L.self && L.w > 0.05) return L;
    L.self = true; L.rate = rate; L.clock = (SELF_START[key] || 0) / rate; L.t = SELF_START[key] || 0; L.w = key.includes('get_up') ? 1 : 0; L.target = 1; L.mask = 'full'; L.gotUp = false; // get-ups cut in whole: any blend between two different lying poses swings the body upright for a frame
    if (!this.layers.includes(L)) this.layers.push(L);
    return L;
  }
  _autoLayers(dt, s, speed, oneShot) {
    // run-stop: sprinting then braking to a halt
    this.peak = Math.max(speed, this.peak - dt * 1.6);
    this.turnCooldown = Math.max(0, (this.turnCooldown || 0) - dt);
    if (oneShot || this.layers.some(L => L.self && L.target)) return;
    if (this.layers.some(L => GROUND.has(L.key) || L.key.includes('get_up'))) { this.peak = 0; return; } // a faller's speed drop is not a 'hard stop': run_stop over fall/get-up popped the hips 0.8 m
    const slip = angleDiff(s.facing, Math.atan2(s.vz, s.vx));
    if (speed > .7 && speed < 4 && Math.abs(slip) > 1.15 && this.peak > 3 && !this.turnCooldown) {
      const turn = this._startSelf('plant_turn', 1.1, slip > 0 ? 'M' : '');
      if (turn) { this.turnCooldown = .65; this.peak = speed; }
    } else if (this.peak > 4.1 && speed < 1.6 && this._has('run_stop')) {
      this.peak = 0; this._startSelf('run_stop', 1.8);
    }
  }

  _activate(L, s, speed) {
    L.clock = s.animT || 0; L.target = 1; L.pinT = -1; L.gotUp = false; L.carry = false;
    L.hitTime = s.contactT ?? CONTACT_SIM[L.key]?.();
    L.impact = null;
    L.mask = (KICK_KEYS.has(L.key) && speed > 1.8) ? 'kickMoving' : 'full';
    // set-piece run-up (contact about 1 s after the kick starts): the first part is locomotion (the body really travels to the ball);
    // the strike clip only comes in for its last `lead` seconds and plays at 1x so its contact frame lands on the sim's contact
    L.lead = s.contactT >= RUNUP_MIN && FOOT_KEYS.has(L.key) && L.contact > 0.2 ? Math.min(L.contact, RUNUP_LEAD[L.key] ?? 0.42) : 0;
    L.self = false;
    // fit non-contact clips to the sim's own duration for this action (animDur) when provided, else our table
    if (!CONTACT_SIM[L.key] && !L.loop) { const simDur = s.animDur > 0 ? s.animDur : (ONESHOT_DUR[L.key] ?? L.end); L.fit = clamp(L.end / simDur, 0.8, 3); } else L.fit = 1;
    L.dive = false; L.jumpAdd = 0; L.recv = null; L.warp = null;
    if (DIVE_REACH[L.key] && TUNE.p19) { // keeper dive: full stretch on the ball's arrival, then land in the sim's time
      const b = s.ball, vx = b ? b.vx || 0 : 0, vz = b ? b.vz || 0 : 0, v2 = vx * vx + vz * vz;
      let tc = v2 > 9 && b.owner == null ? ((s.x - b.x) * vx + (s.z - b.z) * vz) / v2 : -1;
      if (!(tc > 0.06 && tc < 0.8)) tc = 0.32;
      if (s.reachNow) tc = 0.03; // post-save fallback (main.js): the ball has already been met
      L.hitTime = (s.animT || 0) + tc; L.contact = Math.min(DIVE_REACH[L.key], L.end * 0.5); L.dive = true;
      L.post = clamp((L.end - L.contact) / Math.max(0.25, (s.animDur > 0 ? s.animDur : 0.9) - L.hitTime), 1, 4.5);
    }
    if (TUNE.p19 && (L.key === 'header') && s.ball && !s.wallJump && L.contact > 0) { // jump to the ball: the head meets it at the contact frame
      const tc = Math.max(0, (L.hitTime || 0.22) - (s.animT || 0)), b = s.ball;
      const yb = b.owner == null ? b.y + (b.vy || 0) * tc - 4.905 * tc * tc : 1.9;
      if (this._hdrHead === undefined) this._hdrHead = this._clipHeadY(L, L.contact);
      if (this._hdrHead > 1) { const dy = yb + 0.02 - this._hdrHead; L.jumpAdd = dy > 0.1 ? clamp(dy, 0.1, 0.42) : clamp(dy, -0.32, 0); } // pass 21: a real jump only for a ball clearly above head height, else a standing / stooping header
      // the sim meets a header up to 1.15 m away: carry the body toward where the ball will be so the forehead, not the air, meets it
      const bx = b.x + (b.vx || 0) * tc - (s.x + (s.vx || 0) * tc), bz = b.z + (b.vz || 0) * tc - (s.z + (s.vz || 0) * tc), l = Math.hypot(bx, bz), sh = clamp(l - 0.2, 0, 0.55);
      if (b.owner == null && l > 0.25) L.warp = { x: bx / l * sh, z: bz / l * sh, e: 0 };
    }
    if (TUNE.p19 && (L.key === 'receive' || L.key === 'first_touch_run') && s.ball && s.ball.owner == null) { // a dropping ball is taken on the chest or the thigh
      const tc = Math.max(0, (L.hitTime || 0.075) - (s.animT || 0)), b = s.ball, yb = b.y + (b.vy || 0) * tc - 4.905 * tc * tc;
      const dx = b.x - s.x, dz = b.z - s.z, lat = -Math.sin(s.facing) * dx + Math.cos(s.facing) * dz;
      if (yb > 0.95 && yb < 1.7) L.recv = { mode: 'chest', y: yb }; else if (yb > 0.42 && yb <= 0.95) L.recv = { mode: 'thigh', y: yb, side: (s.kickFoot ? s.kickFoot === 'R' : lat >= 0) ? 'right' : 'left' };
    }
    if (!this.layers.includes(L)) this.layers.push(L);
  }
  /** Head height (m above the turf) of one-shot `L` evaluated at clip time `t` on this model (used once per animator). */
  _clipHeadY(L, t) {
    if (!this.head) return 0;
    const en = this.layers.map((x) => x.action.enabled); for (const x of this.layers) x.action.enabled = false;
    L.action.enabled = true; L.action.time = t; L.action.setEffectiveWeight(1);
    const sq = this.stAct.q.slice(), sp = this.stAct.p.slice();
    this._runPass(this.mixAct, this.stAct, 0); this.model.updateMatrixWorld(true); this.head.getWorldPosition(_p);
    const y = _p.y - this.object.position.y;
    this.stAct.q.set(sq); this.stAct.p.set(sp); L.action.enabled = false; this.layers.forEach((x, i) => { x.action.enabled = en[i]; });
    return y;
  }

  _runPass(mixer, st, dt) { // restore what this mixer last wrote (it skips writes for unchanged values), update, record
    const nb = this.bones.length, bq = this.bones;
    for (let i = 0; i < nb; i++) bq[i].quaternion.fromArray(st.q, i * 4);
    if (this.hips) this.hips.position.fromArray(st.p);
    mixer.update(dt);
    for (let i = 0; i < nb; i++) bq[i].quaternion.toArray(st.q, i * 4);
    if (this.hips) this.hips.position.toArray(st.p);
  }

  /** Contact reaction (view only): a shove / bump / tackle that knocks the body along world direction (wx, wz). `mag` ~0.1 brush,
   *  0.25 shoulder charge, 0.4 legs taken. Drives a damped spring on the trunk (pitch / roll) and a short root knock. */
  impulse(wx, wz, mag, knock = 0) {
    const l = Math.hypot(wx, wz); if (!(l > 1e-6) || !(mag > 0) || !TUNE.p19) return;
    wx /= l; wz /= l; const yaw = this.h.yaw, fx = Math.sin(yaw), fz = Math.cos(yaw);
    const f = wx * fx + wz * fz, r = wx * fz - wz * fx; // along facing / to the body's left (+x when facing +z)
    this.hitVP = (this.hitVP || 0) + f * mag * 15; this.hitVR = (this.hitVR || 0) - r * mag * 15;
    if (knock > 0) { this.lagX = (this.lagX || 0) + wx * knock; this.lagZ = (this.lagZ || 0) + wz * knock; }
  }
  /** Where a ball just played by boot `side` ('L' | 'R') sits: in front of that boot's toe (world x/z into `out`). */
  footPoint(side, out) { const leg = this.legs[side === 'L' ? 'left' : 'right']; if (!leg) return false; leg.foot.getWorldPosition(out); const y = this.h.yaw; out.x += Math.sin(y) * 0.22; out.z += Math.cos(y) * 0.22; return true; }
  /** Keeper split-step: a small hop that lands as the shooter strikes (`t` = seconds until his contact). */
  hop(t) { if (!(this.hopT > 0)) { this.hopT = 0.001; this.hopDur = clamp(t + 0.1, 0.22, 0.42); } }
  /** Pass 25: tackle style overlay (view only), started by players.js on a won `tackle` event. style: block | steal | barge | poke |
   *  ricochet | slide; role 'tk' (tackler) / 'vc' (the man dispossessed); (ox, oz) world direction toward the other player;
   *  (bx, bz) where the ball was at contact. Drives trunk lean / jolt, a hip drop, two-bone IK on the reaching leg and the arms
   *  (see DUEL_FX, _duelTrunk, _duelLimbs). The sim's own clips (tackle, stumble, slide) keep playing underneath. */
  duelFx(style, role, ox, oz, bx, bz, kept = false) {
    const F = DUEL_FX[style]; if (!F || !TUNE.p19) return;
    const l = Math.hypot(ox, oz) || 1, bl = Math.hypot(bx - this.object.position.x, bz - this.object.position.z);
    this.dfx = { style, role, F: F[role], dur: F.dur, t: 0, ox: ox / l, oz: oz / l, bx, bz, bl, kept: !!kept, ref: role === 'tk' && (style === 'poke' || style === 'steal') ? this._reachLeg(bx, bz) : null };
  }
  /** pass 26: the duel overlay's body carry (DUEL_FX shove), world metres, applied on top of the sim position each frame */
  _duelShove() {
    const D = this.dfx, S = D && D.F.shove; if (!S) return;
    const e = env4(D.t, S[0], S[1], S[2], S[3]) * S[4] * (D.role === 'tk' ? 1 : -1); if (Math.abs(e) < 1e-4) return;
    this.object.position.x += D.ox * e; this.object.position.z += D.oz * e;
  }
  _reachLeg(bx, bz) { const y = this.h.yaw, dx = bx - this.object.position.x, dz = bz - this.object.position.z; return dx * Math.cos(y) - dz * Math.sin(y) >= 0 ? 'left' : 'right'; }
  /** body-local (lateral + = left, along + = forward) of a world direction */
  _local(wx, wz) { const y = this.h.yaw, fx = Math.sin(y), fz = Math.cos(y); return [wx * fz - wz * fx, wx * fx + wz * fz]; }
  /** per-frame trunk terms of the duel overlay and the sustained duel lean (shielding / pressing / 50-50); read by _additive */
  _duelTrunk(dt, s) {
    let P = 0, R = 0, drop = 0; const D = this.dfx;
    if (D) {
      D.t += dt; if (D.t > D.dur || this._placed) this.dfx = null;
      else { const [r, f] = this._local(D.ox, D.oz), sr = r >= 0 ? 1 : -1, F = D.F, t = D.t;
        for (const k of F.trunk) { const e = env4(t, k[1], k[2], k[3], k[4]); if (k[0] === 'p') P += k[5] * e; else if (k[0] === 'r') R += -k[5] * sr * e; else if (k[0] === 'f') P += k[5] * Math.sign(f || 1) * e; else if (k[0] === 'w') R += k[5] * Math.sin(2 * Math.PI * k[6] * (t - k[1])) * e; else drop += k[5] * e; } }
    }
    const L = s.duelLean, want = L && this.gate > 0.5 ? L.w : 0;
    this.dlW = (this.dlW || 0) + (want - (this.dlW || 0)) * (1 - Math.exp(-(want > (this.dlW || 0) ? 6 : 4) * dt));
    if (L) this._dl = L;
    if (this.dlW > 0.01 && this._dl) {
      const [r, f] = this._local(this._dl.ox, this._dl.oz), sr = r >= 0 ? 1 : -1, w = ease3(Math.min(1, this.dlW)), side = Math.min(1, Math.abs(r) * 1.4);
      if (this._dl.kind === 'shield') { R += -0.2 * sr * side * w; P += (f < 0 ? -0.09 : 0.04) * w; drop += 0.07 * w; } // backs into him, low and wide
      else if (this._dl.kind === 'press') { R += -0.12 * sr * side * w; P += 0.1 * w; drop += 0.03 * w; } // leaning in on the carrier
      else { R += -0.17 * sr * side * w; P += 0.06 * w; drop += 0.04 * w; } // 50-50: shoulder to shoulder
    }
    { // pass 25: joining a celebration: lean in for the hug, bend right over the kneeling scorer for the pile-on, hop for a high five
      const K = s.celePose === 'hug' ? 1 : s.celePose === 'pile' ? 2 : s.celePose === 'five' ? 3 : 0;
      this.cgW = (this.cgW || 0) + ((K ? 1 : 0) - (this.cgW || 0)) * (1 - Math.exp(-(K ? 6 : 5) * dt)); if (K) this._cgK = K;
      if (this.cgW > 0.01) { const w = ease3(Math.min(1, this.cgW)), tt = s.time || 0;
        if (this._cgK === 1) { P += 0.2 * w; drop += 0.03 * w; R += 0.05 * Math.sin(tt * 6.5) * w; } // rocking side to side in the hug
        else if (this._cgK === 2) { P += 0.62 * w; drop += 0.2 * w; } }
    }
    this.dP = P; this.dR = R; this.dDrop = drop;
  }
  /** reaching leg (poke / steal) and arm poses of the duel overlay; after the foot IK so it wins */
  _duelLimbs(s) {
    const D = this.dfx; if (!D) return;
    const F = D.F, t = D.t, y = this.h.yaw, fx = Math.sin(y), fz = Math.cos(y), lx = fz, lz = -fx, k = (this.entry.height || 1.8) / 1.8;
    const [r] = this._local(D.ox, D.oz), near = r >= 0 ? 'left' : 'right';
    if (F.leg && D.ref && this.legs[D.ref]) { // toe reaching for where the ball was at contact
      const e = env4(t, F.leg[0], F.leg[1], F.leg[2], F.leg[3]);
      if (e > 0.02) {
        const leg = this.legs[D.ref], ox = this.object.position.x, oz = this.object.position.z;
        let tx = D.bx - ox, tz = D.bz - oz; const dl = Math.hypot(tx, tz) || 1, reach = clamp(dl, 0.55, F.leg[4] * k); tx = tx / dl * reach; tz = tz / dl * reach;
        _hq[0].copy(leg.up.quaternion); _hq[1].copy(leg.low.quaternion); _hq[2].copy(leg.foot.quaternion);
        this._solveLeg(leg, ox + tx, this.object.position.y + this.ankleRest + F.leg[5], oz + tz);
        leg.up.quaternion.copy(_hq[0].slerp(leg.up.quaternion, e)); leg.low.quaternion.copy(_hq[1].slerp(leg.low.quaternion, e)); leg.foot.quaternion.copy(_hq[2]); leg.up.updateMatrixWorld(true);
      }
    }
    if (F.gather && D.kept && s.ball && s.carrying) { // pass 26: kept poke / ricochet: after the contact the nearest boot goes onto the ball he has won
      const e = env4(t, F.gather[0], F.gather[1], F.gather[2], F.gather[3]), ox = this.object.position.x, oz = this.object.position.z;
      const bx = s.ballDraw ? s.ballDraw.x : s.ball.x, bz = s.ballDraw ? s.ballDraw.z : s.ball.z, side = this._reachLeg(bx, bz), leg = this.legs[side];
      let tx = bx - ox, tz = bz - oz; const dl = Math.hypot(tx, tz);
      if (e > 0.02 && leg && dl > 0.05 && dl < 1.3) {
        const reach = clamp(dl - 0.08, 0.32, 0.78 * k); tx = tx / dl * reach; tz = tz / dl * reach;
        _hq[0].copy(leg.up.quaternion); _hq[1].copy(leg.low.quaternion); _hq[2].copy(leg.foot.quaternion);
        this._solveLeg(leg, ox + tx, this.object.position.y + this.ankleRest + 0.09, oz + tz);
        leg.up.quaternion.copy(_hq[0].slerp(leg.up.quaternion, e)); leg.low.quaternion.copy(_hq[1].slerp(leg.low.quaternion, e)); leg.foot.quaternion.copy(_hq[2]); leg.up.updateMatrixWorld(true);
      }
    }
    if (!F.arms || !this._armsRig()) return;
    const ea = env4(t, F.arms[0], F.arms[1], F.arms[2], F.arms[3]); if (ea < 0.02) return;
    const SL = _hb[0], SR = _hb[1], tmp = _hb[6];
    this.arms.left.up.getWorldPosition(SL); this.arms.right.up.getWorldPosition(SR);
    for (const sd of ['left', 'right']) {
      const o = sd === near ? F.arms[4] : F.arms[5]; if (!o) continue;
      const arm = this.arms[sd], S = sd === 'left' ? SL : SR, sg = sd === 'left' ? 1 : -1; // o = [out (m, away from the body's centre line), up, forward]
      tmp.set(S.x + (lx * o[0] * sg + fx * o[2]) * k, S.y + o[1] * k, S.z + (lz * o[0] * sg + fz * o[2]) * k);
      _hq[0].copy(arm.up.quaternion); _hq[1].copy(arm.low.quaternion);
      this._solveLeg(arm, tmp.x, tmp.y, tmp.z);
      const w = ea * (o[3] ?? 1);
      arm.up.quaternion.copy(_hq[0].slerp(arm.up.quaternion, w)); arm.low.quaternion.copy(_hq[1].slerp(arm.low.quaternion, w)); arm.up.updateMatrixWorld(true);
    }
  }
  update(dt, s) {
    { // braking into a turn: the sim turns the facing while the body is still sliding along at speed, so the player spun on the spot
      // while braking. Keep the trunk square to the travel until the speed is off, then pivot (feet are held by the foot lock).
      const sp = Math.hypot(s.vx || 0, s.vz || 0); let bias = 0;
      if (TUNE.p19 && sp > 0.9 && this.h.accel < -2.5 && this.dirW.f > 0.7 && !ONESHOT_CHAIN[s.anim || 'idle']) {
        const vel = Math.atan2(s.vz, s.vx), d = angleDiff(vel, s.facing);
        if (Math.abs(d) > 0.35 && Math.abs(d) < 2.95) bias = -d * smoothstep(0.9, 2.4, sp) * smoothstep(2.5, 6, -this.h.accel);
      }
      this.facingBias = bias;
    }
    const speed = this._common(dt, s);
    if (this._placed) { this.lagX = this.lagZ = 0; for (const lg of Object.values(this.legs)) { lg.glock = lg.grel = lg.lock = lg.stance = lg.pin = null; } }
    { // contact-reaction spring (see impulse)
      const k = 90, c = 11, n = Math.min(6, Math.ceil(dt * 60)), st = n > 0 ? dt / n : 0;
      if (this.hitVP || this.hitP || this.hitVR || this.hitR) for (let i = 0; i < n; i++) {
        this.hitVP += (-k * this.hitP - c * this.hitVP) * st; this.hitP = clamp(this.hitP + this.hitVP * st, -0.6, 0.6);
        this.hitVR += (-k * this.hitR - c * this.hitVR) * st; this.hitR = clamp(this.hitR + this.hitVR * st, -0.6, 0.6);
      }
      if (Math.abs(this.hitP) + Math.abs(this.hitVP) + Math.abs(this.hitR) + Math.abs(this.hitVR) < 1e-4) this.hitP = this.hitVP = this.hitR = this.hitVR = 0;
    }
    // Only steer a boot at an authoritative contact. Tracking the ball every
    // frame pulls the leg out of its gait during the long intervals between touches.
    const touchAge = s.touch ? Math.max(0, s.time - s.touch.t) : Infinity;
    this.guide = touchAge < 0.16 ? dribbleGuide(s) : null;
    if (s.touch && s.touch.t !== this._touchT) { this._touchT = s.touch.t; // the sim's touch foot ignores the gait: use the boot that is swinging forward right now
      this._touchFoot = (speed > 1.5 && this.dirW.f > 0.7 && s.touch.kind === 'dribble') ? (this.phase < 0.5 ? 'L' : 'R') : null; }
    if (this.guide && this._touchFoot && !ONESHOT_CHAIN[s.anim]) this.guide.foot = this._touchFoot;
    const anim = s.anim || 'idle';
    const oneShot = !!ONESHOT_CHAIN[anim];
    const restarted = this._animRestarted(s);
    // snapshot-time estimate between (possibly sparse) animT updates
    if (restarted || s.animT !== this._seenAnimT) { this._seenAnimT = s.animT; this._sinceSnap = 0; } else this._sinceSnap += dt;
    const est = (s.animT || 0) + this._sinceSnap;
    // keeper pick-up (sim: ball stays on the grass until animT 0.3 s, in the hands by 0.5 s): there is no gather clip, so the catch clip gets a
    // procedural bend (spine forward, hips down) and the hands are IK'd onto the ball on the turf (see _additive / _holdBall)
    this.pickT = s.gkPick || anim === 'gk_pickup' ? est : -1; this.rollT = s.gkRoll ? est : -1; // gk_roll: underarm roll-out (same bend, ball taken down to the turf in both hands; the overarm throw clip only supplies the legs)
    { const want = this.pickT >= 0 ? smoothstep(0, 0.22, this.pickT) * (1 - smoothstep(0.34, 0.56, this.pickT)) : this.rollT >= 0 ? 0.85 * smoothstep(0.02, 0.28, this.rollT) * (1 - smoothstep(0.42, 0.7, this.rollT)) : 0; this.pick = (this.pick || 0) + (want - (this.pick || 0)) * (1 - Math.exp(-22 * dt)); }

    // ---- choose / activate one-shot layer
    this.ball = s.ball || null;
    // keeper catches the ball mid-dive: the sim jumps to a standing catch; keep the dive playing through the landing instead
    // ...and a dive whose sim key flips left/right (or restarts) while the keeper is already in the air must not restart from the standing pose
    const carryDive = oneShot && this.active && !this.active.self && /^gk_dive/.test(this.active.key) && this.active.w > 0.4 && (/^gk_(catch|claim)$/.test(anim) || (/^gk_dive/.test(anim) && this.active.clock > 0.3 && (restarted || this.active.carry)));
    if (carryDive) this.active.carry = true;
    if (oneShot && !carryDive && (!this.active || restarted)) {
      const key = this._pickKey(anim, s, speed);
      let variant = '';
      if (key === 'slide' && s.slideFoot === 'R') variant = 'M';
      if (FOOT_KEYS.has(key) && s.ball) { // kicking foot by ball side (ball to the right of facing => right foot)
        const dx = s.ball.x - s.x, dz = s.ball.z - s.z, lat = -Math.sin(s.facing) * dx + Math.cos(s.facing) * dz; // + = right of facing (sim)
        const base = this._getLayer(key, '');
        const wantRight = s.kickFoot ? s.kickFoot === 'R' : lat >= 0;
        variant = (base && (base.foot === 'R') !== wantRight && this._getLayer(key, 'M')) ? 'M' : '';
      }
      if (s.contactSide < 0 && (anim.startsWith('shoulder_') || anim === 'shirt_pull' || anim === 'gk_tip')) variant = 'M';
      let inst = 0;
      if (restarted && this.active && this.active.key === key && this.active.w > 0.15) inst = this.active.inst ^ 1; // restart while still visible: cross-fade into a second instance
      else if (this.active && this.active.key === key) inst = this.active.inst;
      const L = this._getLayer(key, variant, inst) || this._getLayer(key, '', 0) || this._getLayer(anim, '', 0);
      if (L) {
        if (this.active !== L || (restarted && inst === L.inst && L.w < 0.15)) { this.active = L; this._activate(L, s, speed); }
      } else this.active = null;
    } else if (!oneShot) this.active = null;
    this._autoLayers(dt, s, speed, oneShot);
    // ---- layer clocks (own clock, soft resync, keeps running through fade-out)
    let osSum = 0;
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const L = this.layers[i];
      if (L === this.active && !L.self) { if (L.carry) L.clock += dt; else L.clock = est; L.target = 1;
        // the library shot's follow-through swings the boot above hip height; blend back to the run shortly after contact so it peaks around knee/thigh height
        if (L.early && L.hitTime && L.clock > L.hitTime + 0.07) L.target = 0;
        if (L.lead && L.clock < L.hitTime - L.lead) L.target = 0; }
      else if (L.self) { L.clock += dt; L.target = !oneShot && !(L.key === 'run_stop' && speed > 2.5) && L.clock * L.rate < L.end - 0.12 * L.rate ? 1 : 0; }
      else {
        L.clock += dt; L.target = 0;
        // sim left a ground state (dive/fall/slide): get up (front/back/keeper clip) cross-fading from the prone pose
        const needsRecovery = GROUND.has(L.key) && !(L.key === 'slide' && L.t >= .80);
        if (needsRecovery && L.w > 0.5 && !L.gotUp) { L.gotUp = true; const gk = this.entry.role === 'gk', front = GROUND_FRONT.has(L.key); this._startSelf(gk ? 'gk_get_up' : front ? 'get_up_front' : 'get_up_back', gk || front ? 1.45 : 2.1); } // back get-up is long: play it fast or the sim has sprinted away
      }
      // celebrate: the clip idles ~1 s, then runs into a knee slide and ends kneeling. Skip the idle and hold the end pose (looping popped back to standing)
      const raw = L.key === 'celebrate' ? Math.min(L.dur - 0.03, 0.9 + L.clock) : L.loop ? L.clock % L.dur : L.self ? L.clock * L.rate : L.dive ? (L.clock <= L.hitTime ? L.contact * (0.42 + 0.58 * L.clock / L.hitTime) : L.contact + (L.clock - L.hitTime) * L.post) : L.lead ? Math.max(0, L.contact + (L.clock - L.hitTime)) : L.hitTime ? warpOneShotTime(L.clock, L.hitTime, L.contact) : L.clock * L.fit;
      let rw = raw; if (L.early && L.hitTime && L.clock > L.hitTime + 0.03) rw = L.contact + 0.03 + (L.clock - L.hitTime - 0.03) * 0.38; // slow the follow-through: the leg stops rising around knee height
      L.t = clamp(rw, 0, L.dur - 1e-3);
      if (!L.loop && raw > L.dur - 0.05 && !(L.carry && L === this.active)) L.target = 0; // a carried dive holds its landed pose until the get-up
      // get-ups cut in almost instantly: slerping a body lying on its side into one lying prone swings it through an upright pose
      const rate = L.target > L.w ? 1 / (L.self && L.key.includes('get_up') ? 0.035 : CONFIG.fadeIn) : 1 / (FADE_OUT[L.key] ?? CONFIG.fadeOut);
      L.w = L.target > L.w ? Math.min(L.target, L.w + dt * rate) : Math.max(L.target, L.w - dt * rate);
      if (L.w <= 0 && L.target === 0 && !(L.lead && L === this.active)) { L.action.enabled = false; this.layers.splice(i, 1); continue; }
      osSum += L.w;
    }
    this.h.fast = osSum > 0.05;
    { // getting up: the sim already walks the player away; hold the body where it lies and catch up once standing
      const gu = this.layers.find((L) => L.self && L.target && L.key.includes('get_up'));
      // in-place one-shots during which the sim still slides the body (the standing tackle lunges, then the sim glides the body
      // ~1 m with the lunge pose frozen): hold the root while the clip is planted and catch up afterwards
      let hold = 0; if (!gu && TUNE.p19) for (const L of this.layers) { const f = HOLD_ROOT[L.key]; if (f && !L.self && L.w > 0.2) hold = Math.max(hold, f(L.clock) * ease3(Math.min(1, L.w))); }
      if (gu && gu.t < gu.end - 0.4) { this.lagX -= (s.vx || 0) * dt; this.lagZ -= (s.vz || 0) * dt; const l = Math.hypot(this.lagX, this.lagZ); if (l > 2.0) { this.lagX *= 2.0 / l; this.lagZ *= 2.0 / l; } }
      else if (hold > 0.01) { this.lagX -= (s.vx || 0) * dt * hold; this.lagZ -= (s.vz || 0) * dt * hold; const l = Math.hypot(this.lagX, this.lagZ); if (l > 0.6) { this.lagX *= 0.6 / l; this.lagZ *= 0.6 / l; } }
      else { // catch up: a big gap (after a get-up) quickly, a small one no faster than the feet can hide (<= 0.6 m/s + 30% of his speed)
        const l = Math.hypot(this.lagX, this.lagZ);
        if (l > 1e-4) { let step = l * (1 - Math.exp(-4 * dt)); if (l < 0.7) step = Math.min(step, (0.6 + 0.3 * speed) * dt); const k = (l - step) / l; this.lagX *= k; this.lagZ *= k; } else this.lagX = this.lagZ = 0;
      }
      this.object.position.x += this.lagX; this.object.position.z += this.lagZ;
      if (this.dfx && TUNE.p19) this._duelShove();
    }
    this._locomotion(dt, s, speed, anim, osSum);

    // ---- pass 1: locomotion
    this._runPass(this.mixLoco, this.stLoco, dt);
    this.out.q.set(this.stLoco.q); this.out.p.set(this.stLoco.p);
    // ---- pass 2: one-shot layers blended per bone onto the locomotion pose
    for (const L of this.layers) {
      for (const L2 of this.layers) L2.action.enabled = L2 === L;
      L.action.time = L.t; L.action.setEffectiveWeight(1);
      this._runPass(this.mixAct, this.stAct, 0);
      const w = ease3(L.w), nb = this.bones.length, o = this.out.q, a = this.stAct.q;
      const kickSide = L.mask === 'kickMoving' ? (L.foot === 'R' ? 'legR' : 'legL') : null;
      for (let i = 0; i < nb; i++) {
        let bw = w;
        if (kickSide) { const c = this.cat[i]; bw = (c === 'upper' || c === kickSide) ? w : 0; }
        if (bw > 0) THREE.Quaternion.slerpFlat(o, i * 4, o, i * 4, a, i * 4, bw);
      }
      if (L.mask === 'full' && this.hips) for (let k = 0; k < 3; k++) this.out.p[k] += (this.stAct.p[k] - this.out.p[k]) * w;
    }
    for (const L of this.layers) L.action.enabled = false;
    // ---- write final pose
    for (let i = 0; i < this.bones.length; i++) this.bones[i].quaternion.fromArray(this.out.q, i * 4);
    if (this.hips) this.hips.position.fromArray(this.out.p);
    this.gate = Math.max(0, 1 - osSum);
    { // vertical: header jump fitted to the ball's height, keeper split-step; chest / thigh control envelopes
      let jy = 0, chest = 0; this.thigh = null;
      for (const L of this.layers) {
        if (L.jumpAdd) { const h = L.hitTime || 0.22; jy += L.jumpAdd * Math.sin(Math.PI * clamp((L.clock - (h - 0.2)) / 0.42, 0, 1)) * ease3(Math.min(1, L.w)); }
        if (L.warp) { const h = L.hitTime || 0.22, e = smoothstep(h - 0.24, h - 0.02, L.clock) * (L.w > 0.05 ? 1 : 0), de = e - L.warp.e; L.warp.e = e; // moved into the lag: bled off afterwards
          if (de > 0) { this.lagX += L.warp.x * de; this.lagZ += L.warp.z * de; this.object.position.x += L.warp.x * de; this.object.position.z += L.warp.z * de; } }
        if (L.recv) { const h = L.hitTime || 0.075, env = smoothstep(h - 0.22, h - 0.03, L.clock) * (1 - smoothstep(h + 0.08, h + 0.34, L.clock)) * ease3(Math.min(1, L.w));
          if (L.recv.mode === 'chest') chest = Math.max(chest, env); else if (env > 0.01) this.thigh = { side: L.recv.side, y: L.recv.y, w: env }; }
      }
      if (this.hopT > 0) { this.hopT += dt; const u = this.hopT / this.hopDur; if (u >= 1) this.hopT = 0; else jy += 0.075 * Math.sin(Math.PI * u); }
      this.jumpY = jy; this.chestW = chest; this.object.position.y = jy;
    }
    // the whole subtree: the object was moved / turned this frame and every world-space target below (foot locks, ball contact) needs
    // its current matrix (updating only the model used last frame's object transform: up to 0.1 m off at a sprint)
    this.object.updateMatrixWorld(true);
    this._duelTrunk(dt, s);
    this._additive();
    if (this.pick > 0.01 && this.hips) this._dropHips(0.34 * this.pick);
    if (this.dDrop > 0.003 && this.hips) this._dropHips(this.dDrop);
    this._grounding();
    this._ik(dt, s, speed);
    this._slideContactIK(s);
    this._duelLimbs(s);
    this._gkReach(dt, s);
    this._holdBall(dt, s);
    this._touchArm(dt, s);
    this._headerArms(dt, s);
    this._celeArms(dt, s);
    animatePlayerDetails(this.detailMeshes, this.idleT, speed, this.h.accel, this.h.bank,
      clamp(speed / 12 + osSum * .42 + (1 - (s.stamina ?? 1)) * .4, 0, 1), anim === 'celebrate', s.tug);
  }

  /** Directional locomotion blend space with a phase in cycles (single stride cycle per clip). */
  _locomotion(dt, s, speed, anim, osSum) {
    const L = this.loco, H = this.h;
    const sp = H.speedS;
    // direction of travel relative to facing (sim coords: + = to the right of facing)
    let theta = 0; if (speed > 0.35) theta = angleDiff(s.facing, Math.atan2(s.vz, s.vx));
    const at = Math.abs(theta);
    let wF = 1 - smoothstep(0.62, 1.4, at), wB = smoothstep(1.75, 2.5, at); let wS = Math.max(0, 1 - wF - wB);
    const hasL = this.groups.l.length > 0, hasR = this.groups.r.length > 0, hasB = this.groups.b.length > 0;
    let wR = theta > 0 ? wS : 0, wL = theta > 0 ? 0 : wS;
    if (wR > 0 && !hasR) { wF += wR; wR = 0; } if (wL > 0 && !hasL) { wF += wL; wL = 0; } if (wB > 0 && !hasB) { wF += wB; wB = 0; }
    const dw = this.dirW; const k = 1 - Math.exp(-10 * dt);
    dw.f += (wF - dw.f) * k; dw.l += (wL - dw.l) * k; dw.r += (wR - dw.r) * k; dw.b += (wB - dw.b) * k;
    const norm = dw.f + dw.l + dw.r + dw.b || 1;
    const mv = smoothstep(0.15, 1.2, sp), mvS = smoothstep(0.15, 0.7, sp);
    // forward group blend
    const idleKey = (anim === 'gk_idle' || (this.entry.role === 'gk' && anim === 'idle')) && L.gk_idle ? 'gk_idle' : (L.idle ? 'idle' : null);
    const stops = []; if (idleKey) stops.push({ key: idleKey, v: 0 });
    { const fw = FWD_KEYS.filter((kk) => L[kk]).map((kk) => ({ key: kk, v: L[kk].v })).sort((p, q) => p.v - q.v); // measured speeds may not be in key order
      for (const f of fw) { const prev = stops[stops.length - 1]; if (!prev || f.v > prev.v + 0.15) stops.push(f); } }
    for (const kk in L) L[kk].tw = 0;
    let vSum = 0, cdSum = 0, wMove = 0;
    let blend = locomotionBlend(sp, stops);
    if (blend.length === 2 && blend[0].key !== 'idle' && blend[0].key !== 'gk_idle') { // gait-to-gait: short crossfade around the midpoint instead of a long mush
      const va = L[blend[0].key].v, vb = L[blend[1].key].v, mid = va + (vb - va) * 0.62, bw = Math.min(0.5, (vb - va) / 3); const t = smoothstep(mid - bw, mid + bw, sp); blend = [{ key: blend[0].key, w: 1 - t }, { key: blend[1].key, w: t }];
    }
    for (const b of blend) {
      L[b.key].tw += b.w * (dw.f / norm);
      if (b.key !== 'idle' && b.key !== 'gk_idle') { vSum += b.w * L[b.key].v; cdSum += b.w * L[b.key].cd; wMove += b.w; }
    }
    let nonF = 0;
    for (const [g, wg] of [['l', dw.l], ['r', dw.r], ['b', dw.b]]) { if (wg > 0.001 && this.groups[g][0]) { this.groups[g][0].tw += (wg / norm) * mvS; nonF += wg / norm; } }
    if (idleKey) L[idleKey].tw += nonF * (1 - mvS);
    // ---- jockey stance (defender backing off / shadowing: slow, body not aligned with travel) and tired idle
    // The crouched jockey clip barely moves its feet (0.35 m/s): it used to take over at up to 2.6 m/s, so defenders and the
    // keeper glided sideways. Now it is only the low stance at near-standstill; real movement uses the side-step / backpedal clips.
    const offAxis = at > 0.5 ? 1 : 0;
    const jTarget = offAxis * smoothstep(0.1, 0.3, sp) * (1 - smoothstep(0.45, 0.9, sp));
    // procedural defensive stance on top: hips down, wide base, slight forward lean whenever the body is not travelling forwards
    const crouchT = clamp((dw.l + dw.r + dw.b) / norm, 0, 1) * smoothstep(0.3, 0.8, sp) * (1 - osSum > 0 ? 1 - Math.min(1, osSum) : 0);
    this.crouch = (this.crouch || 0) + (crouchT - (this.crouch || 0)) * (1 - Math.exp(-8 * dt));
    this.crouchBack = dw.b / norm;
    this.jw += (jTarget - this.jw) * (1 - Math.exp(-6 * dt));
    if (L.jockey && this.jw > 0.01) { for (const kk in L) L[kk].tw *= (1 - this.jw); L.jockey.tw += this.jw; }
    const tiredT = (L.idle_tired && s.stamina !== undefined && s.stamina < 0.35 && s.phase && s.phase !== 'play' && speed < 0.3) ? 1 : 0;
    this.tiredW += (tiredT - this.tiredW) * (1 - Math.exp(-3 * dt));
    if (L.idle_tired && this.tiredW > 0.01 && idleKey) { const moved = L[idleKey].tw * this.tiredW; L[idleKey].tw -= moved; L.idle_tired.tw += moved; }
    // ---- phase advance (in cycles) + stride warping.
    // rateNeeded = ground speed / authored speed. Cadence is capped (~3.6 steps/s) and the remainder is delivered as longer strides:
    // S = stride-length scale applied to the feet by IK (_ik). Below authored speed S<1 shortens strides instead of slowing past RATE_MIN.
    const ph = this.phases; let S = 1;
    if (speed < 0.25) this._still = true; else if (this._still && speed > 0.35) { this._still = false; ph.f = 0.82; } // setting off: start the cycle at a toe-off so the first step shows immediately
    if (wMove > 1e-3 && speed > 0.05) {
      const cd = cdSum / wMove, rateNeeded = gaitRate(speed, vSum, wMove), rCap = (speed > 6 ? 2.05 : 1.8) * cd;
      let r = rateNeeded;
      if (rateNeeded > rCap) r = Math.min(rateNeeded, Math.max(rCap, rateNeeded / 2.2));
      r = Math.max(r, RATE_MIN);
      S = TUNE.stride ? clamp(rateNeeded / r, TUNE.strideMin, TUNE.strideMax) : 1;
      r = rateNeeded / S; // whatever the stride warp does not deliver comes from cadence, so feet never skate
      // dribbling: bend the cadence (<= +-18%, stride length compensates so the feet still match the ground speed) so that a boot is at its
      // forward-most point (just before heel strike: L at phase .48, R at .98) when the sim's next touch is due -> the touch comes off the foot
      if (TUNE.stride && TUNE.p19 && s.carrying && s.touch && s.touch.gap && speed > 1.2 && dw.f / norm > 0.8 && s.ball && s.ball.y < 0.3) {
        const rem = s.touch.t + s.touch.gap - s.time, adv = rem * r / cd;
        if (rem > 0.06 && rem < 0.7 && adv > 0.05) {
          let best = 1e9; for (const tgt of [0.48, 0.98]) { let d = ((tgt - ph.f) % 1 + 1) % 1; for (let k = 0; k < 3; k++, d += 1) if (Math.abs(d - adv) < Math.abs(best - adv)) best = d; }
          const S2 = clamp(rateNeeded / (r * clamp(best / adv, 0.82, 1.18)), TUNE.strideMin, TUNE.strideMax); S = S2; r = rateNeeded / S2;
        }
      }
      ph.f = (ph.f + dt * r / cd) % 1;
    }
    for (const g of ['l', 'r', 'b']) { const c = this.groups[g][0]; if (c && speed > 0.05 && c.tw > 0.001) ph[g] = (ph[g] + dt * clamp(speed / c.v, 0.45, 1.6) / c.cd) % 1; }
    this.phase = ph.f;
    this.strideTarget = 1 + (S - 1) * Math.min(1, dw.f / norm) * (1 - this.jw);
    this.strideS += (this.strideTarget - this.strideS) * (1 - Math.exp(-14 * dt));
    this.idleT += dt;
    // weights + times
    let tot = 0; const seen = new Set();
    for (const kk in L) { const c = L[kk]; if (seen.has(c)) continue; seen.add(c); c.w += (c.tw - c.w) * (1 - Math.exp(-(c.tw > c.w && !c.still ? 22 : 12) * dt)); tot += c.w; }
    for (const c of seen) {
      const on = c.w > 0.002 && tot > 0; c.action.enabled = on;
      if (!on) continue;
      let phase = c.still ? (this.idleT / c.dur) % 1 : ph[c.group === 'f' ? 'f' : c.group];
      if (!c.still && c.group === 'f') phase = (phase + c.off - 0.5 + 1) % 1;
      c.action.time = c.still ? (this.idleT % c.dur) : phase * (c.dur / c.cycles);
      c.action.setEffectiveWeight(c.w / tot);
    }
  }

  /** Additive model-space spine lean + neck/head look, applied on top of the blended pose (never stacks: bones are restored each frame). */
  _additive() {
    const { spines, neck, head } = this, g = this.gate, H = this.h;
    _inv.copy(this.model.matrixWorld).invert();
    const hw = Math.max(g, 0.65); // contact reactions also show over one-shots (a tackled player mid-stumble)
    const pitch = (H.pitch * 0.75 + 0.03 * (this.strideS - 1) + 0.14 * (this.crouch || 0) * (0.6 + 0.5 * (this.crouchBack || 0))) * g * TUNE.lean + 1.15 * (this.pick || 0) + this.hitP * hw + (this.chestW || 0) * -0.42 - 0.16 * (H.brake || 0) * g + (this.dP || 0),
      roll = (-H.bank + (this.guide?.lean || 0)) * g * TUNE.lean + this.hitR * hw + (this.dR || 0);
    _qa.setFromAxisAngle(AX, pitch); _qb.setFromAxisAngle(AZ, roll); this.lean.multiplyQuaternions(_qb, _qa);
    if (spines.length) { const f = 1 / spines.length; for (const b of spines) this._applyModelRot(b, _q.identity().slerp(this.lean, f)); }
    const hg = Math.max(g, this.headForce) * TUNE.look, ly = H.lookYaw * hg, lp = H.lookPitch * hg;
    if ((head || neck) && (Math.abs(ly) > 1e-4 || Math.abs(lp) > 1e-4)) {
      this.lookQ.multiplyQuaternions(_q2.setFromAxisAngle(AY, ly), _qb.setFromAxisAngle(AX, lp));
      if (neck && head) { this._applyModelRot(neck, _q.identity().slerp(this.lookQ, 0.4)); this._applyModelRot(head, _q.identity().slerp(this.lookQ, 0.6)); }
      else this._applyModelRot(head || neck, this.lookQ);
    }
  }
  _applyModelRot(bone, R) {
    if (!bone.parent) return;
    _m.multiplyMatrices(_inv, bone.parent.matrixWorld).decompose(_p, _pq, _s);
    bone.quaternion.premultiply(_pq).premultiply(R).premultiply(_q3.copy(_pq).invert());
  }

  /** Pelvis height correction for lying/low poses: if the whole body hovers (lowest joint well above the turf) lower the hips. */
  _grounding() {
    // knee slide: the kneeling part of the celebrate clip keeps the hips at standing-ish height, so the body hovered ~0.4 m; always ground it
    let kneel = 0; for (const L of this.layers) if (L.key === 'celebrate' && L.t > 1.1) kneel = Math.max(kneel, ease3(L.w) * smoothstep(1.1, 1.32, L.t));
    const A = this.active; if ((this.gate > 0.6 && kneel < 0.01) || !this.hips) return;
    this.hips.getWorldPosition(_p); const hy = _p.y - this.object.position.y;
    const f = Math.max(kneel, 1 - smoothstep(0.55, 0.95, hy)); if (f <= 0.01) return;
    let mn = 1e9; for (const b of this.bones) { _s.setFromMatrixPosition(b.matrixWorld); if (_s.y < mn) mn = _s.y; }
    const drop = clamp(mn - this.object.position.y - 0.1, 0, kneel > 0.01 ? 0.8 : 0.4) * Math.max(kneel, f * (1 - this.gate));
    if (drop < 0.003) return;
    _p.y -= drop; this.hips.parent.worldToLocal(_p); this.hips.position.copy(_p); this.hips.updateMatrixWorld(true);
  }

  _dropHips(d) { this.hips.getWorldPosition(_p); _p.y -= d; this.hips.parent.worldToLocal(_p); this.hips.position.copy(_p); this.hips.updateMatrixWorld(true); }

  /** Foot IK: pelvis correction, stride-length warping (feet trajectory scaled fore-aft about the hips), ground clamp,
   *  plant-foot pinning during kick wind-up, and pulling the kicking foot onto the ball in the last ~0.08 s before contact. */
  _ik(dt, s, speed) {
    const legs = this.legs; if (!legs.left || !legs.right || !this.hips) return;
    const A = this.active, kicking = A && FOOT_KEYS.has(A.key) && A.mask === 'full' && speed < 2 && A.w > 0.3 && A.clock < A.hitTime + 0.1;
    const planted = kicking ? (A.foot === 'R' ? 'left' : 'right') : null;
    const gy = this.object.position.y, floor = Math.min(gy, 0) + this.ankleRest * 0.85; // jumps (header, hop) lift the object: the turf stays at y 0
    // pelvis height correction (clips authored on a different leg length)
    legs.left.foot.getWorldPosition(_C); const yl = _C.y; legs.right.foot.getWorldPosition(_C); const yr = _C.y;
    const gap = Math.min(yl, yr) - gy - this.ankleRest;
    const wantDrop = (gap > 0.004 && gap < 0.1) ? gap : 0;
    this.hipDrop += (wantDrop - this.hipDrop) * (1 - Math.exp(-18 * dt));
    if (this.hipDrop > 0.002) this._dropHips(this.hipDrop);
    // stride warp targets
    const S = this.strideS, warp = this.gate > 0.5 && Math.abs(S - 1) > 0.03;
    const yaw = this.h.yaw, fx = Math.sin(yaw), fz = Math.cos(yaw);
    const tg = {};
    if (warp) {
      this.hips.getWorldPosition(_p); const hx = _p.x, hz = _p.z;
      let dropNeed = 0;
      for (const side of ['left', 'right']) {
        const leg = legs[side]; leg.foot.getWorldPosition(_C);
        const rx = _C.x - hx, rz = _C.z - hz, along = rx * fx + rz * fz, lx = rx - along * fx, lz = rz - along * fz;
        const T = { x: hx + fx * along * S + lx, y: Math.max(_C.y, floor), z: hz + fz * along * S + lz };
        tg[side] = T;
        leg.up.getWorldPosition(_A);
        const L = leg.len * 0.975, h2 = (T.x - _A.x) ** 2 + (T.z - _A.z) ** 2, vy = _A.y - T.y, vyMax = Math.sqrt(Math.max(0, L * L - h2));
        if (vy > vyMax) dropNeed = Math.max(dropNeed, vy - vyMax);
      }
      this.strideDrop += (Math.min(0.32, dropNeed) - this.strideDrop) * (1 - Math.exp(-20 * dt));
    } else this.strideDrop += (0 - this.strideDrop) * (1 - Math.exp(-12 * dt));
    if (this.strideDrop > 0.003) this._dropHips(this.strideDrop);
    const cr = (this.crouch || 0) * this.gate, crDrop = cr * (0.05 + 0.09 * (this.crouchBack || 0)); // backpedal clip is upright: lower it most
    if (crDrop > 0.004) this._dropHips(crDrop);
    const brDrop = 0.075 * (this.h.brake || 0) * this.gate; // braking: sink into the plant (knees bend through the leg IK below)
    if (brDrop > 0.003) this._dropHips(brDrop);
    // generic foot lock: while one-shots that stay on the ground dominate (plant turn, run stop, tackle, kicks, receive...) or the player is
    // (nearly) standing, a boot that is down stays where it landed; the leg IK absorbs the body's travel and turn. When it would over-stretch
    // or the body has turned too far, the boot is released and re-planted with a short lifted step (procedural stepping while turning on
    // the spot) instead of skating with the body.
    const nonLock = this.layers.some((L) => L.w > 0.05 && !LOCKABLE.has(L.key));
    const genLock = TUNE.pin && TUNE.p19 && !nonLock && ((this.gate < 0.9) || (speed < 0.45 && this.gate > 0.5)) && this.jumpY < 0.02 && !(this.hopT > 0) && !((this.pick || 0) > 0.05) && !(this._gkReachW > 0.05);
    const rawY = { left: yl, right: yr };
    // ball contact: pull the kicking foot onto the ball over the last 0.08 s before contact (<= 0.35 m correction)
    let contactSide = null, contactT = null, cw = 0;
    if (!A && this.guide) {
      contactSide = this.guide.foot === 'R' ? 'right' : 'left'; contactT = this.guide; cw = this.guide.weight;
      // p19: the drawn ball now starts at the boot (Players.visualBall), so the boot only leans toward the touch; at full weight from the
      // touch frame on it was yanked up to 0.35 m in one frame whenever the gait had the other foot forward
      if (TUNE.p19) cw *= 0.45 * smoothstep(0, 0.07, Math.max(0, s.time - (s.touch?.t ?? s.time)));
    }
    if (A && FOOT_KEYS.has(A.key) && A.hitTime && this.ball && A.w > 0.2) {
      const tc = A.hitTime - A.clock;
      if (tc >= 0 || !A.impact) A.impact = this.ball;
      if (tc < 0.08 && tc > -0.05) { cw = tc > 0 ? 1 - tc / 0.08 : 1 - (-tc) / 0.05; cw = ease3(clamp(cw, 0, 1)); contactSide = A.foot === 'R' ? 'right' : 'left'; contactT = A.impact; }
    }
    // eyes on the ball through kicks, headers, receptions and keeper actions (the look is otherwise gated off under one-shots)
    this.headForce = (A && A.w > 0.1 && (FOOT_KEYS.has(A.key) || ((A.key === 'header' || A.key === 'receive' || A.key === 'first_touch_run' || /^gk_(catch|claim|punch|tip|spread)/.test(A.key)) && A.clock < (A.hitTime || 0.3) + 0.08))) ? 1 : this.entry.role === 'gk' && !this.layers.some((L) => GROUND.has(L.key) && L.w > 0.2) ? 0.8 : 0;
    for (const side of ['left', 'right']) {
      const leg = legs[side]; leg.foot.getWorldPosition(_C);
      let tx = _C.x, ty = _C.y, tz = _C.z, need = false;
      if (tg[side]) { tx = tg[side].x; ty = tg[side].y; tz = tg[side].z; need = true; }
      if (cr > 0.02) { // wider base: push each foot outwards from the hips, keep its height above the turf
        this.hips.getWorldPosition(_p); const rx = tx - _p.x, rz = tz - _p.z, al = rx * fx + rz * fz, lx = rx - al * fx, lz = rz - al * fz, ll = Math.hypot(lx, lz) || 1, w = 0.07 * cr * (0.4 + (this.crouchBack || 0));
        tx += lx / ll * w; tz += lz / ll * w; ty += crDrop; need = true; } // feet keep their animated height: only the hips sink
      // contact foot-lock for side-steps / backpedal (their clips are blended loops with no reliable stance phase): while the
      // animated foot is on the turf, hold it where it landed and let the leg IK absorb the body's travel; release on lift-off
      // or when the leg would over-stretch.
      if (TUNE.pin && this.gate > 0.9 && this.dirW.f < 0.5 && speed > 0.45 && speed < 3.8) {
        const down = _C.y + crDrop < floor + (leg.lock ? 0.05 : 0.03);
        if (!down) { leg.lock = null; leg.lockOff = false; }
        else if (!leg.lockOff) {
          if (!leg.lock) leg.lock = { x: tx, z: tz };
          const dx = leg.lock.x - tx, dz = leg.lock.z - tz, dd = Math.hypot(dx, dz);
          if (dd > 0.46) { leg.lock = null; leg.lockOff = true; } else { tx += dx; tz += dz; ty = Math.min(ty, floor + 0.01); need = true; }
        }
      } else { leg.lock = null; leg.lockOff = false; }
      // The walk clip's heel-down interval starts later in the shared phase
      // than the running clips. Pinning at .5 grabbed the swinging boot.
      const walking = speed < 2;
      const step = (this.phase + (side === 'left' ? .5 : 0) + .97) % 1; // every gait: left heel strike at phase .5 (measureLeftStrike)
      const stanceEnd = walking ? .36 : .29;
      const stance = TUNE.pin && speed > .65 && speed < 9 && this.gate > .9 && this.dirW.f > .8 &&
        step < stanceEnd && ty < floor + .095 && !(contactSide === side && cw > .15);
      if (stance) {
        if (!leg.stance) leg.stance = { x: tx, z: tz };
        const dx = leg.stance.x - tx, dz = leg.stance.z - tz;
        const weight = (1 - smoothstep(walking ? .28 : .23, stanceEnd, step)) * Math.min(1, .35 / Math.max(.001, Math.hypot(dx,dz)));
        tx += dx * weight; tz += dz * weight; need = true;
      } else leg.stance = null;
      if (genLock && !stance && !leg.lock) {
        const down = rawY[side] < gy + this.ankleRest + (leg.glock ? 0.05 : 0.035) && !(contactSide === side && cw > 0.1);
        if (!down) { if (leg.glock) { leg.grel = this._relFrom(leg.glock, tx, tz, 0.09, 0); leg.glock = null; } }
        else if (!(leg.gcool > 0)) {
          if (!leg.glock) leg.glock = { x: tx, z: tz, yaw: this.h.yaw };
          const dx = leg.glock.x - tx, dz = leg.glock.z - tz, dd = Math.hypot(dx, dz), turn = Math.abs(angleDiff(leg.glock.yaw, this.h.yaw));
          const other = legs[side === 'left' ? 'right' : 'left'];
          if ((dd > 0.36 || turn > 0.85) && !(other.grel && other.grel.arc > 0 && dd < 0.55)) { // re-plant: a short lifted step to the animated spot
            leg.grel = this._relFrom(leg.glock, tx, tz, clamp(0.1 + dd * 0.25, 0.12, 0.2), clamp(0.03 + dd * 0.12, 0.04, 0.09)); leg.glock = null; leg.gcool = leg.grel.dur;
          } else { tx += dx; tz += dz; ty = Math.min(ty, floor + 0.01); need = true; }
        }
      } else if (leg.glock) { leg.grel = this._relFrom(leg.glock, tx, tz, 0.12, 0); leg.glock = null; }
      if (leg.gcool > 0) leg.gcool -= dt;
      if (leg.grel) { // blend from where the boot was held to where the animation has it (with a lift for a re-plant)
        leg.grel.t += dt; const u = clamp(leg.grel.t / leg.grel.dur, 0, 1), e = ease3(u);
        if (u >= 1) leg.grel = null; else { tx = leg.grel.x + (tx - leg.grel.x) * e; tz = leg.grel.z + (tz - leg.grel.z) * e; ty += leg.grel.arc * Math.sin(Math.PI * u); need = true; }
      }
      if (planted === side) {
        if (!leg.pin) leg.pin = { x: _C.x, z: _C.z };
        const dx = leg.pin.x - _C.x, dz = leg.pin.z - _C.z, d = Math.hypot(dx, dz);
        if (d > 0.005 && d < 0.4) { tx = leg.pin.x; tz = leg.pin.z; need = true; }
      } else leg.pin = null;
      if (contactSide === side && cw > 0.01) {
        const sole = A?.key === 'sole_roll' || A?.key === 'dragback';
        const back = sole ? .08 : 0;
        const dx = contactT.x - back * Math.cos(s.facing) - _C.x;
        const dy = Math.max(contactT.y + (sole ? .14 : -.02), floor) - _C.y;
        const dz = contactT.z - back * Math.sin(s.facing) - _C.z;
        const distance = Math.hypot(dx, dy, dz), k = distance > .35 ? .35 / distance : 1;
        tx = _C.x + dx * k * cw; ty = _C.y + dy * k * cw; tz = _C.z + dz * k * cw; need = true;
      }
      if (this.thigh && this.thigh.side === side) { // thigh control: the knee comes up to meet a dropping ball
        this.hips.getWorldPosition(_p); const w = this.thigh.w, kx = _p.x + fx * 0.24, kz = _p.z + fz * 0.24, ky = Math.max(floor + 0.05, this.thigh.y - 0.4);
        tx += (kx - tx) * w; ty += (ky - ty) * w; tz += (kz - tz) * w; need = true;
      }
      if (ty < floor) { ty = floor; need = true; }
      if (need) this._solveLeg(leg, tx, ty, tz);
    }
  }
  /** Keeper with the ball in his hands. The sim parks a held ball 0.3 m in front of him at chest height while the clips do their own
   *  thing (the ready stance spreads the arms wide: the ball hung in mid-air). Here the ball gets a spot in front of the chest
   *  measured from the posed shoulders and both wrists are IK'd onto its sides; in the throw it rides in the throwing hand, in the
   *  punt it drops from the hands onto the boot. Players.visualBall() draws the ball at heldBall(). */
  /** Release blend for a held boot: starts where it was held (at most 0.5 m from where the animation has it, so a fast body turn never
   *  stretches the leg) and eases onto the animated spot, lifted by `arc` for a re-plant step. */
  _relFrom(lock, tx, tz, dur, arc) {
    let x = lock.x, z = lock.z; const dx = x - tx, dz = z - tz, d = Math.hypot(dx, dz); if (d > 0.5) { x = tx + dx * 0.5 / d; z = tz + dz * 0.5 / d; }
    return { x, z, t: 0, dur, arc };
  }
  _armsRig() {
    if (this.arms === undefined) { const f = (re) => this.bones.find((b) => re.test(normName(b.name))); const mk = (sd) => { const up = f(new RegExp('^' + sd + 'arm$')), low = f(new RegExp('^' + sd + 'forearm$')), foot = f(new RegExp('^' + sd + 'hand$')); return up && low && foot ? { up, low, foot } : null; };
      const l = mk('left'), r = mk('right'); this.arms = l && r ? { left: l, right: r } : null; }
    return this.arms;
  }
  /** Keeper: gloves to the ball. In the last ~0.35 s before a shot reaches him (dive, standing save or a ball he only gets near) both wrists
   *  are IK'd to either side of where the ball will be, so the save is made with the hands on the ball instead of the clip's generic reach.
   *  Fades out once the ball is past or in his hands (_holdBall / handBall take over). */
  _gkReach(dt, s) {
    let want = 0; const b = s.ball;
    if (TUNE.p19 && this.entry.role === 'gk' && b && b.owner == null && !s.carrying && this._armsRig()) {
      const vx = b.vx || 0, vz = b.vz || 0, vy = b.vy || 0, v2 = vx * vx + vz * vz;
      if (v2 > 36) {
        const cx = this.object.position.x, cz = this.object.position.z, tc = ((cx - b.x) * vx + (cz - b.z) * vz) / v2;
        if (tc > -0.08 && tc < 0.4) {
          const t = Math.max(0, tc), px = b.x + vx * t, pz = b.z + vz * t, py = Math.max(0.12, b.y + vy * t - 4.905 * t * t);
          const lat = Math.hypot(px - cx, pz - cz);
          if (lat < 2.2 && py < 2.7) {
            want = (tc > 0 ? smoothstep(0.38, 0.1, tc) : 1 - smoothstep(0, 0.08, -tc)) * (1 - smoothstep(1.7, 2.2, lat));
            const T = this._reachT || (this._reachT = new THREE.Vector3()); T.set(px, py, pz);
            this._reachSide = this._reachSide || new THREE.Vector3(); this._reachSide.set(-vz, 0, vx).normalize();
          }
        }
      }
    }
    if (this.layers.some((L) => (L.key.includes('get_up') || L.key === 'fall') && L.w > 0.1)) want = 0;
    this._gkReachW = (this._gkReachW || 0) + (want - (this._gkReachW || 0)) * (1 - Math.exp(-(want > (this._gkReachW || 0) ? 30 : 14) * dt));
    const w = this._gkReachW; if (!(w > 0.02) || !this._reachT) return;
    const arms = this.arms, T = this._reachT, side = this._reachSide, tmp = _hb[6];
    const sgnL = (side.x * Math.cos(this.h.yaw) - side.z * Math.sin(this.h.yaw)) >= 0 ? 1 : -1; // +side points to the body's left
    for (const sd of ['left', 'right']) {
      const arm = arms[sd], sg = sd === 'left' ? sgnL : -sgnL;
      _hq[0].copy(arm.up.quaternion); _hq[1].copy(arm.low.quaternion);
      tmp.copy(T).addScaledVector(side, sg * 0.13); tmp.x += (this.object.position.x - T.x) * 0.06; tmp.z += (this.object.position.z - T.z) * 0.06; // wrists just behind the ball
      this._solveLeg(arm, tmp.x, tmp.y, tmp.z);
      if (w < 0.999) { arm.up.quaternion.copy(_hq[0].slerp(arm.up.quaternion, w)); arm.low.quaternion.copy(_hq[1].slerp(arm.low.quaternion, w)); arm.up.updateMatrixWorld(true); }
    }
  }
  /** Hand on an opponent while waiting at a set piece (players.js passes `touchArm` = his x/z): the arm on that side reaches for his
   *  near shoulder blade at chest height. */
  _touchArm(dt, s) {
    const T = s.touchArm, want = T && this.gate > 0.8 ? 1 : 0;
    this.armW = (this.armW || 0) + (want - (this.armW || 0)) * (1 - Math.exp(-(want ? 5 : 8) * dt));
    if (T) this._armT = { x: T.x, z: T.z };
    if (!(this.armW > 0.02) || !this._armT || !this._armsRig()) return;
    const dx = this._armT.x - this.object.position.x, dz = this._armT.z - this.object.position.z, d = Math.hypot(dx, dz) || 1, y = this.h.yaw;
    const left = dx * Math.cos(y) - dz * Math.sin(y) >= 0, arm = this.arms[left ? 'left' : 'right'];
    _hq[0].copy(arm.up.quaternion); _hq[1].copy(arm.low.quaternion);
    const r = Math.max(0.15, d - 0.2), tx = this.object.position.x + dx / d * r, tz = this.object.position.z + dz / d * r;
    this._solveLeg(arm, tx, 1.18 * (this.entry.height || 1.8) / 1.8, tz);
    const w = ease3(Math.min(1, this.armW)) * 0.85;
    arm.up.quaternion.copy(_hq[0].slerp(arm.up.quaternion, w)); arm.low.quaternion.copy(_hq[1].slerp(arm.low.quaternion, w)); arm.up.updateMatrixWorld(true);
  }
  /** Pass 21: jump header arms. The header clip (and the wall-jump reuse of it) raised both arms overhead, which from the broadcast
   *  camera read as a celebration. During an open-play header the arms are driven (two-bone IK) out to the sides and a little forward
   *  at chest height, the balance pose of a real jump header, then handed back to the clip after contact. */
  _headerArms(dt, s) {
    let L = null; for (const x of this.layers) if (x.key === 'header' && x.w > 0.05) L = x;
    const want = L && !s.wallJump && TUNE.p19 ? 1 : 0;
    let env = 0;
    if (want) { const h = L.hitTime || 0.22; env = smoothstep(-0.02, Math.min(0.14, h * 0.6), L.clock) * (1 - smoothstep(h + 0.12, h + 0.38, L.clock)) * ease3(Math.min(1, L.w)); }
    this.hdrArmW = env; if (env < 0.02 || !this._armsRig()) return;
    const arms = this.arms, SL = _hb[0], SR = _hb[1], C = _hb[2], tmp = _hb[6], fx = Math.cos(s.facing), fz = Math.sin(s.facing);
    arms.left.up.getWorldPosition(SL); arms.right.up.getWorldPosition(SR); C.addVectors(SL, SR).multiplyScalar(0.5);
    const k = (this.entry.height || 1.8) / 1.8;
    for (const [arm, S] of [[arms.left, SL], [arms.right, SR]]) {
      _hq[0].copy(arm.up.quaternion); _hq[1].copy(arm.low.quaternion);
      const sx = S.x - C.x, sz = S.z - C.z, sl = Math.hypot(sx, sz) || 1;
      tmp.set(S.x + (sx / sl) * 0.4 * k + fx * 0.22 * k, S.y - 0.16 * k, S.z + (sz / sl) * 0.4 * k + fz * 0.22 * k);
      this._solveLeg(arm, tmp.x, tmp.y, tmp.z);
      arm.up.quaternion.copy(_hq[0].slerp(arm.up.quaternion, env)); arm.low.quaternion.copy(_hq[1].slerp(arm.low.quaternion, env)); arm.up.updateMatrixWorld(true);
    }
  }
  /** Pass 22: celebration arm poses (goal-director.js `celePose`), two-bone IK over whatever clip runs:
   *  'airplane' both arms straight out to the sides at shoulder height (a slow bank with the run), 'point' one arm up at the sky. */
  _celeArms(dt, s) {
    const kind = s.celePose === 'airplane' ? 1 : s.celePose === 'point' ? 2 : s.celePose === 'hug' ? 3 : s.celePose === 'pile' ? 4 : s.celePose === 'five' ? 5 : s.celePose === 'hips' ? 6 : s.celePose === 'head' ? 7 : 0;
    this.celeW = (this.celeW || 0) + ((kind ? 1 : 0) - (this.celeW || 0)) * (1 - Math.exp(-(kind ? 5 : 7) * dt));
    if (kind) this._celeK = kind;
    if (s.celeTo) this._celeTo = s.celeTo;
    if (!(this.celeW > 0.02) || !this._armsRig()) return;
    if (this._celeK >= 3 && this._celeTo) { this._groupArms(s); return; }
    const arms = this.arms, SL = _hb[0], SR = _hb[1], C = _hb[2], tmp = _hb[6], fx = Math.cos(s.facing), fz = Math.sin(s.facing);
    arms.left.up.getWorldPosition(SL); arms.right.up.getWorldPosition(SR); C.addVectors(SL, SR).multiplyScalar(0.5);
    const k = (this.entry.height || 1.8) / 1.8, w = ease3(Math.min(1, this.celeW)), t = s.time || 0, bank = Math.sin(t * 2.1) * 0.1 * k;
    for (const [arm, S, sg] of [[arms.left, SL, 1], [arms.right, SR, -1]]) {
      const sx = S.x - C.x, sz = S.z - C.z, sl = Math.hypot(sx, sz) || 1, ux = sx / sl, uz = sz / sl;
      if (this._celeK === 6 || this._celeK === 7) { // pass 27, the conceding side: hands on hips (elbows out and back) / hands on the head (elbows out wide)
        const pole = _hb[5];
        if (this._celeK === 6) { tmp.set(C.x + ux * 0.17 * k + fx * 0.03 * k, S.y - 0.44 * k, C.z + uz * 0.17 * k + fz * 0.03 * k); pole.set(S.x + ux * 0.5 - fx * 0.25, S.y - 0.2 * k, S.z + uz * 0.5 - fz * 0.25); }
        else { const Hd = _hb[4]; if (this.head) this.head.getWorldPosition(Hd); else Hd.set(C.x, S.y + 0.25 * k, C.z);
          tmp.set(Hd.x + ux * 0.07 * k - fx * 0.03 * k, Hd.y + 0.1 * k, Hd.z + uz * 0.07 * k - fz * 0.03 * k); pole.set(S.x + ux * 0.55 + fx * 0.12, S.y + 0.2 * k, S.z + uz * 0.55 + fz * 0.12); }
        _hq[0].copy(arm.up.quaternion); _hq[1].copy(arm.low.quaternion);
        this._solveLeg(arm, tmp.x, tmp.y, tmp.z, pole);
        arm.up.quaternion.copy(_hq[0].slerp(arm.up.quaternion, w)); arm.low.quaternion.copy(_hq[1].slerp(arm.low.quaternion, w)); arm.up.updateMatrixWorld(true);
        continue;
      }
      if (this._celeK === 1) tmp.set(S.x + ux * 0.62 * k - fx * 0.06 * k, S.y - 0.02 * k + bank * sg, S.z + uz * 0.62 * k - fz * 0.06 * k);
      else if (sg < 0) tmp.set(S.x + ux * 0.1 * k + fx * 0.14 * k, S.y + 0.6 * k, S.z + uz * 0.1 * k + fz * 0.14 * k); // right arm: up, finger to the sky
      else continue;
      _hq[0].copy(arm.up.quaternion); _hq[1].copy(arm.low.quaternion);
      this._solveLeg(arm, tmp.x, tmp.y, tmp.z);
      arm.up.quaternion.copy(_hq[0].slerp(arm.up.quaternion, w)); arm.low.quaternion.copy(_hq[1].slerp(arm.low.quaternion, w)); arm.up.updateMatrixWorld(true);
    }
  }
  /** Pass 25: team-mates joining the scorer (goal-director.js joiners): 'hug' arms round the others, 'pile' leaning over the kneeling
   *  scorer with both hands on his shoulders, 'five' one hand up to meet his. celeTo = the player he turns to (x / z); celeNb (pass 26) =
   *  the other bodies of the group close by ({ x, z, hub }: hub = the scorer, the man the others gather round).
   *  Pass 26 (critic round 10: an arm went straight through a team-mate): every hand goes to a point OUTSIDE the body it wraps - round
   *  the hub's flank / back, or behind a neighbour's back and onto his far shoulder - picked per arm from the bodies on that arm's side,
   *  pulled round the body's surface toward the shoulder until it is in reach, with the elbow bowed outward (IK pole) so the forearm
   *  goes round the body, not through it. Who goes over the shoulders and who round the waist is fixed (the hub high, a hugger of the
   *  hub low, between neighbours by id) so two arms do not occupy the same place. Body spacing is players.js _separate. */
  _groupArms(s) {
    const arms = this.arms, SL = _hb[0], SR = _hb[1], tmp = _hb[6], pole = _hb[5], T = this._celeTo, k = (this.entry.height || 1.8) / 1.8, w = ease3(Math.min(1, this.celeW));
    arms.left.up.getWorldPosition(SL); arms.right.up.getWorldPosition(SR);
    const ox = this.object.position.x, oz = this.object.position.z, dx = T.x - ox, dz = T.z - oz, d = Math.hypot(dx, dz) || 1, ux = dx / d, uz = dz / d;
    const y = this.h.yaw, lx = Math.cos(y), lz = -Math.sin(y), fx = Math.sin(y), fz = Math.cos(y); // body's left / forward
    const K = this._celeK, t = s.time || 0;
    if (K === 3 && TUNE.p19) { // ---- hug (pass 26)
      if (s.celeNb) this._celeNb = s.celeNb;
      const nb = this._celeNb || [], me = s.id;
      const bodies = this._gaB || (this._gaB = []); bodies.length = 0;
      for (const q of nb) bodies.push(q); // drawn chests of the group (players.js)
      if (!nb.some((q) => q.id === T.id)) bodies.push({ x: T.x, z: T.z, hub: T.hub ?? !s.isHub, id: T.id ?? -1 });
      const reach = 0.56 * k, R = 0.23 * k;
      for (const [arm, S, sg] of [[arms.left, SL, 1], [arms.right, SR, -1]]) {
        const sx = lx * sg, sz = lz * sg; let best = null, bs = -9;
        for (const B of bodies) { const vx = B.x - ox, vz = B.z - oz, dd = Math.hypot(vx, vz); if (dd < 0.2 || dd > 1.05) continue;
          const f = (vx * fx + vz * fz) / dd, l = (vx * sx + vz * sz) / dd; if (f < -0.25 || l < -0.45) continue;
          const sc = l * 0.9 + f * 0.6 - dd * 0.4 + (B.hub ? 0.25 : 0); if (sc > bs) { bs = sc; best = B; } }
        if (!best) continue;
        const vx = best.x - ox, vz = best.z - oz, dd = Math.hypot(vx, vz), bx = vx / dd, bz = vz / dd;
        let px = sx - bx * (sx * bx + sz * bz), pz = sz - bz * (sx * bx + sz * bz); const pl = Math.hypot(px, pz); // my side, square to the line to him
        if (pl < 0.2) { px = -bz * sg; pz = bx * sg; } else { px /= pl; pz /= pl; }
        // height: the hub's arms over the shoulders, a hugger of the hub round his back below them; between neighbours the lower id high
        const high = s.isHub ? true : best.hub ? false : (me ?? 0) < (best.id ?? 0);
        const hy = high ? S.y + 0.09 * k : best.hub ? S.y - 0.3 * k : S.y - 0.16 * k; const Rb = best.hub ? R : R * 1.15; // a neighbour (not the hub): his arms are round the hub at waist height, go round him higher and wider // high: resting on top of his shoulders (the joint line is ~0.08 m under the deltoid)
        // round his surface (radius R) from the side facing me (th = 0) toward his back (th = 145 deg) as far as the arm reaches
        let hx = 0, hz = 0;
        for (let th = 2.55; th >= 1.1; th -= 0.18) {
          const cx = -bx * Math.cos(th) + px * Math.sin(th), cz = -bz * Math.cos(th) + pz * Math.sin(th);
          hx = best.x + cx * Rb; hz = best.z + cz * Rb;
          if (Math.hypot(hx - S.x, hz - S.z, hy - S.y) <= reach) break;
        }
        tmp.set(hx, hy + 0.025 * Math.sin(t * 7 + sg) * k, hz);
        pole.set(S.x + px * 0.45 + bx * 0.12, S.y + (high ? 0.12 : -0.12), S.z + pz * 0.45 + bz * 0.12); // elbow out to the side (round him): up over the shoulders, down round the back
        _hq[0].copy(arm.up.quaternion); _hq[1].copy(arm.low.quaternion); _hq[2].copy(arm.foot.quaternion);
        this._solveLeg(arm, tmp.x, tmp.y, tmp.z, pole);
        arm.foot.quaternion.copy(_hq[2]); // the hand follows the forearm (flat on his back / shoulder), not the clip's hanging hand
        arm.up.quaternion.copy(_hq[0].slerp(arm.up.quaternion, w)); arm.low.quaternion.copy(_hq[1].slerp(arm.low.quaternion, w)); arm.up.updateMatrixWorld(true);
      }
      return;
    }
    for (const [arm, S, sg] of [[this.arms.left, SL, 1], [this.arms.right, SR, -1]]) {
      if (K === 5 && sg > 0) continue; // high five: right hand only
      let reach = Math.min(d - 0.12, 0.55 * k), ty, spread;
      if (K === 3) { ty = S.y - 0.06 * k + 0.03 * Math.sin(t * 7 + sg); reach = Math.min(d + 0.05, 0.62 * k); spread = 0.24 + 0.05 * (d < 0.7 ? 1 : 0); } // (p19 off) hands round his upper back
      else if (K === 4) { // pile-on: hands on the kneeling man's shoulders, either side of his neck (pass 26: they went into his back / head)
        ty = TUNE.p19 ? Math.max(0.95, Math.min(S.y - 0.3 * k, 1.22 * k)) : Math.max(0.75, S.y - 0.55 * k); reach = TUNE.p19 ? d : Math.min(d + 0.1, 0.66 * k); spread = TUNE.p19 ? 0.19 : 0.16; }
      else { ty = S.y + 0.55 * k; reach = Math.min(d * 0.5, 0.42 * k); spread = 0.04; } // high five, between the two of them
      tmp.set(S.x + ux * reach + lx * sg * spread * k, ty, S.z + uz * reach + lz * sg * spread * k);
      if (K === 4 && TUNE.p19) { // on his shoulders: his drawn chest (players.js; he kneels leaning back, well off his root) +- half a shoulder width, just above the joints
        const c = (s.celeNb || this._celeNb || []).find((q) => q.id === T.id) || null; if (s.celeNb) this._celeNb = s.celeNb;
        const cx = c ? c.x : T.x, cz = c ? c.z : T.z, hw = c && c.w ? c.w * 0.5 : 0.18 * k;
        tmp.set(cx + lx * sg * hw * 0.85, c ? c.y + 0.1 * k : ty, cz + lz * sg * hw * 0.85); }
      _hq[0].copy(arm.up.quaternion); _hq[1].copy(arm.low.quaternion);
      this._solveLeg(arm, tmp.x, tmp.y, tmp.z);
      arm.up.quaternion.copy(_hq[0].slerp(arm.up.quaternion, w)); arm.low.quaternion.copy(_hq[1].slerp(arm.low.quaternion, w)); arm.up.updateMatrixWorld(true);
    }
  }
  _holdBall(dt, s) {
    const A = this.active, key = A && A.w > 0.25 ? A.key : '';
    const down = this.layers.some((L) => L.w > 0.05 && (GROUND.has(L.key) || L.key.includes('get_up')));
    const own = this.entry.role === 'gk' && s.carrying && s.ball && !down && (s.ball.y > 0.7 || this.holdW > 0.05 || this.pickT >= 0);
    if (!own) { this.holdW = 0; this.heldPos = null; this._throwHand = null; this._throwU = 0; return; }
    this.holdW = (this.holdW || 0) + (1 - (this.holdW || 0)) * (1 - Math.exp(-dt * 12));
    if (this.arms === undefined) { const f = (re) => this.bones.find((b) => re.test(normName(b.name))); const mk = (sd) => { const up = f(new RegExp('^' + sd + 'arm$')), low = f(new RegExp('^' + sd + 'forearm$')), foot = f(new RegExp('^' + sd + 'hand$')); return up && low && foot ? { up, low, foot } : null; };
      const l = mk('left'), r = mk('right'); this.arms = l && r ? { left: l, right: r } : null; }
    const arms = this.arms; if (!arms) return;
    const SL = _hb[0], SR = _hb[1], C = _hb[2], side = _hb[3], n = _hb[4], pos = _hb[5], tmp = _hb[6];
    arms.left.up.getWorldPosition(SL); arms.right.up.getWorldPosition(SR);
    C.addVectors(SL, SR).multiplyScalar(0.5); side.subVectors(SL, SR); side.y = 0; const sw = side.length() || 0.36; side.multiplyScalar(1 / sw); const k = sw / 0.36;
    n.set(-side.z, 0, side.x); if (n.x * Math.cos(s.facing) + n.z * Math.sin(s.facing) < 0) n.multiplyScalar(-1);
    pos.copy(C).addScaledVector(n, 0.27 * k); pos.y -= 0.2 * k; // cradle spot: in front of the lower chest
    if (this.pickT >= 0) { tmp.set(s.ball.x, s.ball.y, s.ball.z); // gathering: hands go to the ball where the sim has it
      if (s.ball.y > 0.5 && this.pickT < 0.45) tmp.set(this.object.position.x + n.x * 0.42, 0.3, this.object.position.z + n.z * 0.42); // a low shot scooped (players.js anticipation): the sim already has it at the chest, the gloves gather it at the shins first
      pos.lerpVectors(tmp, pos, smoothstep(0.32, 0.52, this.pickT)); }
    let two = 1;
    if (this.rollT >= 0) { tmp.set(this.object.position.x + n.x * 0.55, this.object.position.y + 0.24, this.object.position.z + n.z * 0.55); pos.lerp(tmp, smoothstep(0.04, 0.33, this.rollT)); this._throwHand = null; this._throwU = 0; }
    else if (key === 'gk_throw') { // the ball goes with the throwing arm (whichever hand the clip raises)
      arms.left.foot.getWorldPosition(SL); arms.right.foot.getWorldPosition(SR);
      if (!this._throwHand && A.clock > 0.08 && Math.abs(SL.y - SR.y) > 0.1) this._throwHand = SL.y > SR.y ? 'left' : 'right';
      if (this._throwHand) { this._throwU = Math.min(1, (this._throwU || 0) + dt / 0.14); const u = ease3(this._throwU), arm = arms[this._throwHand];
        arm.low.getWorldPosition(tmp); const H = this._throwHand === 'left' ? SL : SR; tmp.subVectors(H, tmp).normalize(); // forearm direction: the palm is ~9 cm beyond the wrist
        tmp.multiplyScalar(0.1 * k).add(H); pos.lerp(tmp, u); two = 1 - u; }
    } else { this._throwHand = null; this._throwU = 0; }
    if (key === 'gk_kick' && A.hitTime) { // punt: let go ~0.25 s before the strike, the ball drops onto the kicking boot
      const u = smoothstep(A.hitTime - 0.26, A.hitTime - 0.02, A.clock), leg = this.legs[A.foot === 'L' ? 'left' : 'right'];
      if (leg && u > 0) { leg.foot.getWorldPosition(tmp); tmp.addScaledVector(n, 0.16 * k); tmp.y += 0.03; pos.lerp(tmp, u * u); two = 1 - smoothstep(0, 0.3, u); }
    }
    const w = this.holdW * two;
    if (w > 0.02) for (const sd of ['left', 'right']) {
      const arm = arms[sd], sg = sd === 'left' ? 1 : -1; _hq[0].copy(arm.up.quaternion); _hq[1].copy(arm.low.quaternion);
      tmp.copy(pos).addScaledVector(side, sg * 0.165 * k).addScaledVector(n, -0.03 * k); tmp.y -= 0.02 * k; // wrist: just outside the ball, palm on its side
      this._solveLeg(arm, tmp.x, tmp.y, tmp.z);
      if (w < 0.999) { arm.up.quaternion.copy(_hq[0].slerp(arm.up.quaternion, w)); arm.low.quaternion.copy(_hq[1].slerp(arm.low.quaternion, w)); arm.up.updateMatrixWorld(true); }
    }
    (this.heldPos || (this.heldPos = new THREE.Vector3())).copy(pos);
  }
  /** Where a held ball is drawn (see _holdBall). Returns the blend weight (0 = not held). */
  heldBall(out) { if (!this.heldPos || !(this.holdW > 0.02)) return 0; out.copy(this.heldPos); return ease3(Math.min(1, this.holdW)); }
  _slideContactIK(s) {
    if (s.anim !== 'slide' || !s.slideContact) return;
    const right = s.slideFoot === 'R', leg = this.legs[right ? 'right' : 'left'];
    const toe = this.model.getObjectByName(right ? 'RightToeBase' : 'LeftToeBase');
    if (!toe || !leg) return;
    const b = s.slideContact, dx = b.x - s.x, dz = b.z - s.z;
    const along = dx * Math.cos(s.facing) + dz * Math.sin(s.facing);
    const lateral = (-dx * Math.sin(s.facing) + dz * Math.cos(s.facing)) * (right ? -1 : 1);
    if (along < 0.15 || along > 1.1 || lateral > .3 || lateral < -.65) return;
    toe.getWorldPosition(_A); leg.foot.getWorldPosition(_C);
    // ToeBase sits inside the boot: aim it just behind the ball's near surface.
    const targetX = b.x - .16 * Math.cos(s.facing), targetZ = b.z - .16 * Math.sin(s.facing);
    const cx = targetX - _A.x, cz = targetZ - _A.z, distance = Math.hypot(cx, cz);
    if (distance > .32) return;
    this._solveLeg(leg, _C.x + cx, Math.max(this.object.position.y + this.ankleRest * .85, _C.y), _C.z + cz);
  }
  /** two-bone IK (leg or arm). pole (optional, pass 26): world point the middle joint (knee / elbow) bends toward; default = keep
   *  the bend plane the clip has. */
  _solveLeg(leg, tx, ty, tz, pole = null) {
    const { up, low, foot } = leg;
    up.getWorldPosition(_A); low.getWorldPosition(_B); foot.getWorldPosition(_C);
    const l1 = _B.distanceTo(_A), l2 = _C.distanceTo(_B); if (l1 < 1e-4 || l2 < 1e-4) return;
    _T.set(tx, ty, tz); _d.subVectors(_T, _A); let d = _d.length(); if (d < 1e-4) return;
    const dirAT = _d.clone().divideScalar(d); d = clamp(d, Math.abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
    const cosA = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1), sinA = Math.sqrt(1 - cosA * cosA);
    if (pole) { _n.subVectors(pole, _A); const pp = dirAT.dot(_n); _n.addScaledVector(dirAT, -pp); if (_n.lengthSq() < 1e-8) _n.subVectors(_B, _A); }
    else _n.subVectors(_B, _A);
    const proj = dirAT.dot(_n); _n.addScaledVector(dirAT, -proj); if (_n.lengthSq() < 1e-8) return; _n.normalize();
    _B2.copy(_A).addScaledVector(dirAT, l1 * cosA).addScaledVector(_n, l1 * sinA);
    const bOld = _B.clone().sub(_A).normalize(), bNew = _B2.clone().sub(_A).normalize();
    const q1 = new THREE.Quaternion().setFromUnitVectors(bOld, bNew);
    _C1.copy(_C).sub(_A).applyQuaternion(q1).add(_A);
    const Tr = _A.clone().addScaledVector(dirAT, d);
    const q2 = new THREE.Quaternion().setFromUnitVectors(_C1.clone().sub(_B2).normalize(), Tr.clone().sub(_B2).normalize());
    // world quats (before change)
    const wUpParent = new THREE.Quaternion(), wUp = new THREE.Quaternion(), wLow = new THREE.Quaternion(), wFoot = new THREE.Quaternion();
    up.parent.matrixWorld.decompose(_p, wUpParent, _s); up.matrixWorld.decompose(_p, wUp, _s); low.matrixWorld.decompose(_p, wLow, _s); foot.matrixWorld.decompose(_p, wFoot, _s);
    // up leg: local' = parent^-1 * q1 * parent * local
    up.quaternion.premultiply(wUpParent).premultiply(q1).premultiply(_q3.copy(wUpParent).invert());
    // lower leg: its parent (up) world rotation is now q1*wUp
    const pNew = new THREE.Quaternion().multiplyQuaternions(q1, wUp);
    low.quaternion.premultiply(pNew).premultiply(q2).premultiply(_q3.copy(pNew).invert());
    // foot keeps its original world orientation
    const lowNew = new THREE.Quaternion().multiplyQuaternions(q2, pNew).multiply(_q3.copy(wUp).invert()).multiply(wLow); // = q2*q1*wLow
    foot.quaternion.copy(_q3.copy(lowNew).invert()).multiply(wFoot);
    foot.updateMatrixWorld(true); up.updateMatrixWorld(true);
  }
}
const depth = (o) => { let d = 0; while (o.parent) { d++; o = o.parent; } return d; };

// ---------------------------------------------------------------- procedural humanoid
const defaultPose = () => ({ y: 0, pitch: 0, roll: 0, yaw: 0, spineP: 0, tR: 0, tL: 0, kR: 0.05, kL: 0.05, aR: 0, aL: 0, eR: 0.2, eL: 0.2, abR: 0.1, abL: 0.1, headP: 0 });
function lerpPose(a, b, t) { const o = {}; for (const k in a) o[k] = a[k] + ((b[k] ?? a[k]) - a[k]) * t; return o; }
const ease = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };

/** Procedural one-shot poses (partial overrides on top of defaults). t = seconds since anim start. */
function oneshotPose(key, t) {
  const P = defaultPose(); const d = KICK_CONTACT_DELAY;
  const kick = (amp, lean) => { // backswing -> contact at d -> follow-through -> recover
    const tb = d * 0.55;
    let th, kn;
    if (t < tb) { th = -0.9 * amp * ease(t / tb); kn = lerpN(0.1, 1.3, ease(t / tb)); }
    else if (t < d) { const u = ease((t - tb) / (d - tb)); th = lerpN(-0.9 * amp, 1.1 * amp, u); kn = lerpN(1.3, 0.2, u); }
    else { const u = ease((t - d) / 0.4); th = lerpN(1.1 * amp, 0.2, u); kn = lerpN(0.2, 0.1, u); }
    P.tR = th; P.kR = kn; P.tL = -0.15 * amp; P.kL = 0.3;
    P.pitch = (t < d ? -0.12 * amp * ease(t / d) : lerpN(-0.12 * amp, 0.18, ease((t - d) / 0.2)) * (1 - ease((t - d - 0.3) / 0.3))) * lean;
    P.aL = -0.6 * amp; P.abL = 0.7; P.aR = 0.5 * amp; P.abR = 0.5; P.eL = 0.3; P.eR = 0.3;
    P.y = -0.03;
  };
  switch (key) {
    case 'pass': case 'run_pass': kick(0.8, 1); break;
    case 'shoot': case 'run_shoot': case 'instep_strike': case 'placed_strike': case 'gk_kick': case 'volley': kick(1.1, 1.4); break;
    case 'lob': kick(1.0, 0.6); P.kR += 0.4; break;
    case 'tackle': { const e = ease(t / 0.2) * (1 - ease((t - 0.35) / 0.2)); P.tR = 1.3 * e; P.kR = 0.2; P.tL = -0.5 * e; P.kL = 0.9 * e; P.pitch = 0.35 * e; P.y = -0.25 * e; P.aL = -0.8 * e; P.aR = 0.8 * e; P.abL = 0.8; P.abR = 0.8; break; }
    case 'slide': { const e = ease(t / 0.15) * (1 - ease((t - 0.7) / 0.2)); P.pitch = -1.2 * e; P.y = -0.62 * e; P.tR = 1.4 * e; P.tL = 1.1 * e; P.kR = 0.05; P.kL = 0.2; P.aL = 0.3; P.aR = 0.3; P.abL = 1.0 * e; P.abR = 1.0 * e; P.spineP = 0.3 * e; break; }
    case 'header': { const e = Math.sin(clamp(t / 0.55, 0, 1) * Math.PI); P.y = 0.28 * e; P.pitch = -0.3 * ease(t / 0.2) + 0.55 * ease((t - 0.18) / 0.1) * (1 - ease((t - 0.35) / 0.2)); P.tR = -0.5 * e; P.tL = 0.4 * e; P.kR = 1.1 * e; P.kL = 0.6 * e; P.aL = -1.4 * e; P.aR = -1.4 * e; P.abL = 0.5; P.abR = 0.5; break; }
    case 'receive': { const e = Math.sin(clamp(t / 0.45, 0, 1) * Math.PI); P.tR = 0.55 * e; P.kR = 0.9 * e; P.y = -0.08 * e; P.pitch = 0.1 * e; P.abL = 0.6; P.abR = 0.6; break; }
    case 'fall': { const e = ease(t / 0.35); P.pitch = -1.45 * e; P.y = -0.7 * e; P.tR = 0.4 * e; P.tL = 0.1; P.kR = 0.6 * e; P.aL = -1 * e; P.aR = -0.6 * e; P.abL = 0.9; P.abR = 0.9; break; }
    case 'gk_dive_left': case 'gk_dive_right': { const sd = key === 'gk_dive_left' ? 1 : -1; const e = ease(t / 0.25) * (1 - ease((t - 0.6) / 0.25)); P.roll = -sd * 1.35 * e; P.y = (0.45 * Math.sin(clamp(t / 0.6, 0, 1) * Math.PI) - 0.1) * 1; P.aL = -2.7 * e; P.aR = -2.7 * e; P.abL = 0.2; P.abR = 0.2; P.eL = 0.1; P.eR = 0.1; P.tR = -0.3 * e; P.tL = 0.3 * e; P.kR = 0.5 * e; break; }
    case 'gk_catch': { const e = ease(t / 0.12) * (1 - ease((t - 0.35) / 0.2)); P.aL = -1.5 * e; P.aR = -1.5 * e; P.eL = 0.5; P.eR = 0.5; P.abL = 0.15; P.abR = 0.15; P.pitch = 0.15 * e; P.y = 0.08 * Math.sin(clamp(t / 0.4, 0, 1) * Math.PI); break; }
    case 'throw_in': case 'gk_throw': { const e = ease(t / 0.25); const f = ease((t - 0.25) / 0.12); P.aR = lerpN(-2.9, 0.5, f) * e; P.eR = lerpN(1.2, 0.1, f); P.abR = 0.4; P.aL = key === 'throw_in' ? P.aR : -0.5; P.pitch = lerpN(-0.15, 0.25, f) * e * (1 - ease((t - 0.45) / 0.15)); break; }
    case 'stepover': case 'sole_roll': case 'dragback': case 'body_feint': {
      const duration = { stepover: .53, sole_roll: .44, dragback: .48, body_feint: .34 }[key];
      const phase = clamp(t / duration, 0, 1), lift = Math.sin(Math.PI * phase), sweep = Math.sin(2 * Math.PI * phase);
      P.y = -.11*lift; P.pitch = .25*lift; P.roll = -.20*sweep;
      P.tR = key === 'dragback' ? .78*sweep : .66*lift;
      P.kR = (key === 'stepover' ? 1.2 : .72)*lift;
      P.kL = .44*lift; P.abR = .39*lift; P.abL = .46*lift; P.aL = .32*sweep; break;
    }
    case 'shoulder_barge': case 'shoulder_brace': case 'shirt_pull': {
      const w = Math.sin(Math.PI * clamp(t/.45,0,1)); P.roll = .28*w; P.y = -.10*w;
      P.kL = .48*w; P.abR = .52*w; P.aR = (key === 'shirt_pull' ? 1.3 : .45)*w; break;
    }
    case 'gk_tip': case 'gk_claim': case 'gk_punch': case 'gk_spread': {
      const w = Math.sin(Math.PI * clamp(t/.6,0,1)), spread = key === 'gk_spread';
      P.aR = P.aL = (spread ? .65 : 2.9)*w; P.abR = P.abL = (spread ? 1.35 : .6)*w;
      P.y = (spread ? -.35 : .29)*w; P.kR = P.kL = (spread ? .9 : .55)*w; break;
    }
    case 'celebrate': { const b = Math.abs(Math.sin(t * 7)); P.aL = -2.7; P.aR = -2.7; P.abL = 0.5 + 0.3 * Math.sin(t * 14); P.abR = 0.5 - 0.3 * Math.sin(t * 14); P.eL = 0.2; P.eR = 0.2; P.y = 0.14 * b; P.kL = 0.3 * b; P.kR = 0.3 * b; P.pitch = -0.05; P.headP = -0.2; break; }
    case 'dejected': { const e = ease(t / 0.5); P.headP = 0.55 * e; P.pitch = 0.22 * e; P.aL = 0.15; P.aR = 0.15; P.abL = 0.05; P.abR = 0.05; P.y = -0.03 * e; break; }
  }
  return P;
}

/** Locomotion cycle pose. phase in [0,1). Foot speed during stance equals body speed by construction (see freq()). */
const LEG = 0.85;
const FREQ_PTS = [[1.5, 0.95], [3, 1.25], [5.5, 1.5], [7.5, 1.75], [9.5, 1.9]]; // [speed m/s, full L+R cycles/s] = step freq / 2
export function procLocoFreq(speed) {
  if (speed <= FREQ_PTS[0][0]) return FREQ_PTS[0][1];
  for (let i = 0; i < FREQ_PTS.length - 1; i++) if (speed <= FREQ_PTS[i + 1][0]) { const t = (speed - FREQ_PTS[i][0]) / (FREQ_PTS[i + 1][0] - FREQ_PTS[i][0]); return lerpN(FREQ_PTS[i][1], FREQ_PTS[i + 1][1], t); }
  return FREQ_PTS[FREQ_PTS.length - 1][1];
}
/** Hip swing amplitude (rad): chosen so stance-foot ground speed = LEG * amp * 2*pi*f equals the body speed (no sliding). */
export function procLocoAmp(speed) { return Math.min(1.05, speed / (LEG * 2 * Math.PI * procLocoFreq(speed))); }
function locoPose(phase, speed, idleT, gk) {
  const P = defaultPose();
  const s = clamp(speed / 7.5, 0, 1), amp = procLocoAmp(speed), m = smoothstep(0.05, 0.8, speed);
  const c = 2 * Math.PI * phase, sn = Math.sin(c);
  P.tR = amp * sn; P.tL = -amp * sn;
  const kmax = 0.25 + 1.1 * s;
  P.kR = 0.08 + m * kmax * Math.max(0, Math.cos(c)); P.kL = 0.08 + m * kmax * Math.max(0, -Math.cos(c));
  P.aR = -0.85 * P.tR * 1.0 + 0; P.aL = -0.85 * P.tL;
  P.eR = 0.25 + m * (0.35 + 0.9 * s); P.eL = P.eR;
  P.abR = 0.08 + 0.05 * s; P.abL = P.abR;
  P.y = -(0.01 + 0.045 * s) * m * Math.cos(2 * c) - 0.02 * s + Math.sin(idleT * 1.7) * 0.006 * (1 - m);
  P.yaw = 0.18 * s * sn * m; // counter-rotation of shoulders
  if (gk) { // goalkeeper ready stance when idle
    const g = 1 - m; P.kR += 0.25 * g; P.kL += 0.25 * g; P.tR += 0.2 * g; P.tL += 0.2 * g; P.pitch += 0.12 * g; P.y -= 0.07 * g; P.abR += 0.55 * g; P.abL += 0.55 * g; P.aR -= 0.4 * g; P.aL -= 0.4 * g; P.eR += 0.5 * g; P.eL += 0.5 * g;
  }
  return P;
}

function stripedTexture(c1, c2) {
  const cv = document.createElement('canvas'); cv.width = 64; cv.height = 32; const g = cv.getContext('2d');
  for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? c2 : c1; g.fillRect(i * 8, 0, 8, 32); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; return t;
}

class ProceduralAnimator extends AnimatorBase {
  constructor(kit, scale = 1) {
    super();
    const skin = new THREE.MeshStandardMaterial({ color: kit.skin || 0xc99a76, roughness: 0.7 });
    const shirt = kit.primary === kit.secondary
      ? new THREE.MeshStandardMaterial({ color: kit.primary, roughness: 0.65 })
      : new THREE.MeshStandardMaterial({ map: stripedTexture(kit.primary, kit.secondary), roughness: 0.65 });
    const shorts = new THREE.MeshStandardMaterial({ color: kit.shorts, roughness: 0.7 });
    const socks = new THREE.MeshStandardMaterial({ color: kit.socks, roughness: 0.8 });
    const boots = new THREE.MeshStandardMaterial({ color: 0x15151a, roughness: 0.5 });
    const hair = new THREE.MeshStandardMaterial({ color: kit.hair || 0x2a1d14, roughness: 0.9 });
    const mk = (geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; return m; };
    const root = new THREE.Group(); this.object.add(root); root.scale.setScalar(scale * (kit.height ? kit.height / 1.8 : 1));
    this.rig = root;
    this.body = new THREE.Group(); this.body.position.y = 0.93; root.add(this.body);
    const pelvis = mk(new THREE.CapsuleGeometry(0.15, 0.1, 4, 10), shorts, 0, 0.0, 0); pelvis.scale.set(1.15, 1, 0.85); this.body.add(pelvis);
    this.spine = new THREE.Group(); this.spine.position.y = 0.06; this.body.add(this.spine);
    const torso = mk(new THREE.CapsuleGeometry(0.16, 0.3, 4, 12), shirt, 0, 0.27, 0); torso.scale.set(1.1, 1, 0.78); this.spine.add(torso);
    this.neck = new THREE.Group(); this.neck.position.y = 0.62; this.spine.add(this.neck);
    this.head = new THREE.Group(); this.head.position.y = 0.04; this.neck.add(this.head);
    this.head.add(mk(new THREE.SphereGeometry(0.105, 16, 12), skin, 0, 0.12, 0));
    const hr = mk(new THREE.SphereGeometry(0.108, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), hair, 0, 0.125, -0.005); hr.rotation.x = -0.25; this.head.add(hr);
    const limb = (side, isLeg) => {
      const g = new THREE.Group();
      if (isLeg) {
        g.position.set(side * 0.095, -0.02, 0); this.body.add(g);
        g.add(mk(new THREE.CapsuleGeometry(0.075, 0.28, 3, 8), shorts, 0, -0.2, 0));
        const knee = new THREE.Group(); knee.position.y = -0.43; g.add(knee);
        knee.add(mk(new THREE.CapsuleGeometry(0.06, 0.3, 3, 8), socks, 0, -0.2, 0));
        knee.add(mk(new THREE.BoxGeometry(0.09, 0.07, 0.2), boots, 0, -0.43, 0.04));
        return { hip: g, knee };
      }
      g.position.set(side * 0.215, 0.52, 0); this.spine.add(g);
      g.add(mk(new THREE.CapsuleGeometry(0.05, 0.2, 3, 8), shirt, 0, -0.15, 0));
      const elbow = new THREE.Group(); elbow.position.y = -0.3; g.add(elbow);
      elbow.add(mk(new THREE.CapsuleGeometry(0.042, 0.2, 3, 8), skin, 0, -0.14, 0));
      return { sh: g, elbow };
    };
    // right = -X (model's right when facing +Z), left = +X
    this.legR = limb(-1, true); this.legL = limb(1, true); this.armR = limb(-1, false); this.armL = limb(1, false);
    this.phase = Math.random(); this.idleT = Math.random() * 10; this.os = { key: null, w: 0, t: 0, flipSide: 1 };
    this.gk = !!kit.gk;
    this.pose = defaultPose();
  }
  dispose() {
    const materials = new Set();
    this.rig.traverse(o => { if (o.isMesh) { o.geometry.dispose(); materials.add(o.material); } });
    for (const material of materials) { material.map?.dispose(); material.dispose(); }
  }
  update(dt, s) {
    const speed = this._common(dt, s);
    this.idleT += dt;
    const anim = s.anim || 'idle';
    const freq = speed > 0.05 ? procLocoFreq(speed) : 0;
    this.phase = (this.phase + dt * freq) % 1;
    const loco = locoPose(this.phase, speed, this.idleT, this.gk || anim === 'gk_idle');
    // one-shot layer
    const restarted = this._animRestarted(s);
    const isOS = !!ONESHOT_CHAIN[anim];
    const os = this.os;
    if (isOS) {
      os.key = anim; os.t = s.animT; os.target = 1;
      if (restarted) os.left = s.kickFoot === 'L' || (s.kickFoot == null && s.contactSide < 0);
      const dur = LOOP_ONESHOT.has(anim) ? Infinity : (s.animDur || ONESHOT_DUR[anim] || 0.6);
      if (s.animT > dur - CONFIG.fadeOut) os.target = 0;
    } else os.target = 0;
    os.w = os.target > os.w ? Math.min(1, os.w + dt / CONFIG.fadeIn) : Math.max(0, os.w - dt / CONFIG.fadeOut);
    if (os.w <= 0) os.key = null;
    let P = loco;
    if (os.key && os.w > 0) {
      const t = FOOT_KEYS.has(os.key) && s.contactT ? warpOneShotTime(os.t, s.contactT, KICK_CONTACT_DELAY) : os.t;
      const action = oneshotPose(os.key, t);
      if (os.left) {
        for (const part of ['t','k','a','e','ab']) [action[part+'L'],action[part+'R']] = [action[part+'R'],action[part+'L']];
        action.roll = -action.roll;
      }
      P = lerpPose(loco, action, ease(os.w));
    }
    const guide = s.touch && s.time - s.touch.t < 0.16 ? dribbleGuide(s) : null;
    if (guide && !isOS) {
      const k = guide.foot;
      P['t'+k] += .42*guide.weight; P['k'+k] += .31*guide.weight;
      P.roll += guide.lean; P.abL += guide.weight*.13; P.abR += guide.weight*.13;
    }
    // apply
    const b = this.body, h = this.h;
    b.position.y = 0.93 + P.y;
    b.rotation.set(P.pitch + h.pitch * (1 - os.w), 0, P.roll - h.bank * (1 - os.w * 0.7));
    this.spine.rotation.set(P.spineP, P.yaw, 0);
    this.legR.hip.rotation.x = -P.tR; this.legL.hip.rotation.x = -P.tL;
    this.legR.knee.rotation.x = P.kR; this.legL.knee.rotation.x = P.kL;
    // right = -X: abduction rotates outward
    this.armR.sh.rotation.set(-P.aR, 0, -P.abR); this.armL.sh.rotation.set(-P.aL, 0, P.abL);
    this.armR.elbow.rotation.x = -P.eR; this.armL.elbow.rotation.x = -P.eL;
    this.neck.rotation.set(h.lookPitch * 0.4 + P.headP * 0.5, h.lookYaw * 0.4, 0);
    this.head.rotation.set(h.lookPitch * 0.6 + P.headP * 0.5, h.lookYaw * 0.6, 0);
  }
}

// ---------------------------------------------------------------- assets
const tsig = (ms) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
async function fetchJSON(url, ms = 15000) { // pass 21: never hang the boot on one request (a cold load once stalled ~30 s on net::ERR_TIMED_OUT)
  try { const r = await fetch(url, { cache: 'no-cache', signal: tsig(ms) }); if (!r.ok) return null; return await r.json(); } catch { return null; }
}
/** resolves like `p`, or with `fallback` once `stalled()` has reported no progress for `ms` (checked every second) */
function stallGuard(p, stalled, ms, fallback, label) {
  return new Promise((res) => {
    let done = false; const iv = setInterval(() => { if (!done && stalled() > ms) { done = true; clearInterval(iv); console.warn('asset load stalled, continuing without it:', label); res(fallback); } }, 1000);
    p.then((v) => { if (!done) { done = true; clearInterval(iv); res(v); } }, () => { if (!done) { done = true; clearInterval(iv); res(fallback); } });
  });
}
const abs = (p) => (/^(https?:)?\/\//.test(p) || p.startsWith('/') ? p : '/' + p);

export async function loadAssets(maxAniso = 8, hq = false, onProgress = null) {
  hq = false; // 4k models share the base geometry: they are streamed in after kickoff by assets.loadHQ() instead of blocking the first load (127 MB)
  const manifest = await fetchJSON('/assets/manifest.json');
  if (!manifest || !Array.isArray(manifest.players) || !manifest.players.length) return null;
  const loader = new GLTFLoader();
  const cache = new Map(); let nReq = 0, nDone = 0;
  // byte-based progress: every requested file counts with its real size once known (3.5 MB guess before the first progress event)
  const prog = new Map(), report = () => { if (!onProgress) return; let l = 0, t = 0; for (const p of prog.values()) { l += p.done ? (p.total || 1) : Math.min(p.loaded, p.total || p.loaded); t += p.total || 3.5e6; } onProgress(l, Math.max(t, 1), nDone, nReq); };
  const track = (url) => { const p = { loaded: 0, total: 0, done: false }; prog.set(url, p); return p; };
  // compact animation pack (assets-src/pack-anims.mjs): every clip of every animation GLB in one ~1 MB file. Files that are
  // missing from the pack (or a pack that fails to load / decode) fall back to the original GLBs.
  const usePack = manifest.animPack && manifest.animPack.file && typeof DecompressionStream !== 'undefined' && !(typeof location !== 'undefined' && /[?&]nopack\b/.test(location.search)); // ?nopack: load the original GLBs (debug / comparison)
  const pack = usePack ? (() => { const pp = track(manifest.animPack.file); if (manifest.animPack.bytes) pp.total = manifest.animPack.bytes; nReq++;
    pp.last = performance.now();
    return stallGuard(loadAnimPack(abs(manifest.animPack.file) + (manifest.animPack.rev ? '?v=' + encodeURIComponent(manifest.animPack.rev) : ''), (l) => { pp.loaded = l; pp.last = performance.now(); report(); }).catch((e) => { console.warn('animation pack failed, using the GLB clips', e); return null; }), () => performance.now() - pp.last, 10000, null, "animation pack").then((r) => { nDone++; pp.done = true; report(); return r; }); })() : Promise.resolve(null);
  const load = (url) => {
    if (!cache.has(url)) {
      const revision = manifest.revisions?.[url];
      const src = abs(url) + (revision ? '?v=' + encodeURIComponent(revision) : '');
      const pp = track(url);
      pp.last = performance.now();
      nReq++; cache.set(url, stallGuard(loader.loadAsync(src, (ev) => { pp.loaded = ev.loaded || 0; pp.last = performance.now(); if (ev.lengthComputable) pp.total = ev.total; report(); }).catch(e => { console.warn('GLB load failed', url, e); return null; }), () => performance.now() - pp.last, 10000, null, url).then((g) => { nDone++; pp.done = true; report(); return g; }));
    }
    return cache.get(url);
  };
  const loadAnim = async (url) => { const pk = await pack; return (pk && pk[url]) || load(url); };
  const entries = [];
  await Promise.all(manifest.players.map(async (p) => {
    const gltf = await load(hq && p.modelHQ ? p.modelHQ : p.model);
    if (!gltf) return;
    await applyTextures(gltf.scene, p.textures, maxAniso);
    preparePlayerDetails(gltf.scene);
    gltf.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(gltf.scene, true);
    const center=box.getCenter(new THREE.Vector3()), height=box.max.y-box.min.y;
    if(height>0){
      const world=new THREE.Vector3();
      gltf.scene.traverse(mesh=>{
        if(!mesh.isSkinnedMesh||!mesh.geometry?.attributes.position)return;
        mesh.skeleton.update();
        const pos=mesh.geometry.attributes.position, values=new Float32Array(pos.count*3);
        for(let i=0;i<pos.count;i++){
          mesh.getVertexPosition(i,world).applyMatrix4(mesh.matrixWorld);
          values[i*3]=(world.x-center.x)*1.8/height;
          values[i*3+1]=(world.y-box.min.y)*1.8/height;
          values[i*3+2]=(world.z-center.z)*1.8/height;
        }
        mesh.geometry.setAttribute('clubBind',new THREE.BufferAttribute(values,3));
      });
    }
    const h = box.max.y - box.min.y;
    const entry = { modelHQ: p.modelHQ || null, texturesHQ: p.texturesHQ || null, id: p.id, team: p.team, role: p.role === 'gk' ? 'gk' : 'outfield', height: p.height || 1.8, scene: gltf.scene,
      baseScale: (h > 0 ? (p.height || 1.8) / h : 1), rotationY: p.rotationY || 0, clips: {}, processed: new Map(), minY: box.min.y };
    // clips baked into the model file
    for (const c of gltf.animations || []) { const k = guessKey(c.name); if (k && !entry.clips[k]) entry.clips[k] = { clip: c }; }
    const rootBone = (scene) => { let r = null; scene.traverse((o) => { if (!r && o.isBone && !(o.parent && o.parent.isBone)) r = o; }); return r; };
    entry.hipsY = rootBone(gltf.scene)?.position.y || 1;
    const anims = p.anims || {};
    await Promise.all(Object.entries(anims).map(async ([key, a]) => {
      const g = await loadAnim(a.file); if (!g || !g.animations.length) return;
      const clip = g.animations[a.clip ?? 0] || g.animations[0];
      const ts = a.timeScale || 1, cycles = a.cycles || 1;
      const baseKey = key.replace(/_lib$/, '');
      let v = a.speed; // authored ground speed (m/s)
      if (v === undefined && LOCO_SPEEDS[baseKey]) { // fall back: root-motion measurement, else from cycle frequency
        v = (a.rootMotion && a.rootTravel && a.seamlessLoop !== false ? a.rootTravel / (a.duration || clip.duration) : 0) || speedFromCycleFreq(ts * cycles / (a.duration || clip.duration));
        if (baseKey === 'walk') v = Math.min(Math.max(v, 1.2), 1.9);
      }
      const srcHips = g.scene ? rootBone(g.scene) : null; // packed clips carry no scene (the source files have no skin either)
      entry.clips[key] = { clip, auto: a.speed === undefined && !!LOCO_SPEEDS[baseKey], contact: a.contact, release: a.release, recover: a.recover, off: a.footContacts && a.footContacts.L && a.footContacts.L.length ? a.footContacts.L[0] : undefined, v, ts, cycles, foot: a.contactFoot === 'L' ? 'L' : 'R', mirrorX: !!a.mirrorX,
        seamless: a.seamlessLoop !== false, srcHipsY: a.srcHipsY ?? srcHips?.position.y ?? entry.hipsY };
    }));
    // 'run' gait: the generated loco_run clip is hunched ~45 deg with arms trailing (looked wrong at the game's most common speed);
    // the library run (run.glb, natural arm swing, one clean cycle) replaces it. Its speed/phase are measured from the pose.
    if (entry.clips.jog_lib) entry.clips.run = { ...entry.clips.jog_lib, auto: true, measure: true, off: undefined, strike: undefined, cycles: 1 };
    // Kick clips, judged from frame strips (ANIMATION_QA.md): the generated shoot / run_shoot / instep_strike clips twirl or
    // stutter with no visible strike; the library shot (shoot_lib) is a real instep drive with a full follow-through, and the
    // generated standing pass is a clean side-foot. Use those two for every kick variant.
    if (entry.clips.volley) entry.clips.volley.softFollow = true; // real volley (p7/a/volley_real.jpg): the boot went to head height and hung there for 0.2 s
    if (entry.clips.gk_kick) entry.clips.gk_kick.softFollow = true; // punt: the boot finished at head height; same slowed, early-released follow-through as the outfield shot
    if (entry.clips.shoot_lib) { entry.clips.shoot_lib.softFollow = true; for (const k of ['shoot', 'run_shoot', 'instep_strike']) entry.clips[k] = entry.clips.shoot_lib; }
    if (entry.clips.pass) for (const k of ['run_pass', 'placed_strike']) entry.clips[k] = entry.clips.pass;
    // clips that are not clean loops (seamlessLoop:false, no cycles info) fall back to their *_lib variant
    for (const k of ['walk', 'jog', 'run', 'sprint', 'gk_ready']) {
      const c = entry.clips[k], lib = entry.clips[k + '_lib'];
      if (c && !c.seamless && lib) entry.clips[k] = lib;
    }
    entries.push(entry);
  }));
  if (!entries.length) return null;
  const pool = {};
  for (const e of entries) for (const [k, c] of Object.entries(e.clips)) (pool[k] ||= []).push(c);
  const NOYAW = new Set(['idle', 'gk_idle', 'gk_ready', 'walk', 'jog', 'run', 'sprint', 'strafe_left', 'strafe_right', 'backpedal']);
  const assets = {
    entries, pool, hqQueue: [], hqState: 'idle',
    /** High quality: fetch the 4k-texture variants one by one in the background (same mesh, bigger textures). Decoded textures are
     *  queued; pumpHQ() uploads them one at a time during dead-ball moments so play never hitches. */
    async loadHQ() {
      if (assets.hqState !== 'idle') return; assets.hqState = 'loading';
      const bmp = new THREE.ImageBitmapLoader(); bmp.setOptions({ colorSpaceConversion: 'none' }); // decoded off the main thread, same as GLTFLoader
      for (const e of entries) {
        if (e.texturesHQ) { // standalone 4k WebP textures (assets-src/extract-hq-textures.mjs): ~3 MB per kit instead of a 20 MB GLB
          const mats = []; e.scene.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) if (m && !mats.includes(m)) mats.push(m); });
          let ok = mats.length === 1;
          for (const k of ['map', 'normalMap', 'roughnessMap']) {
            const url = e.texturesHQ[k], m = mats[0]; if (!ok || !url || !m[k]) continue;
            const img = await bmp.loadAsync(abs(url)).catch(() => null); if (!img) { ok = false; break; }
            const tex = m[k].clone(); tex.image = img; tex.anisotropy = maxAniso; tex.needsUpdate = true; // keeps wrap / filter / colour space / flipY of the texture it replaces
            assets.hqQueue.push({ mat: m, key: k, tex, also: k === 'roughnessMap' && m.metalnessMap === m.roughnessMap ? 'metalnessMap' : null });
          }
          if (ok) continue;
        }
        if (!e.modelHQ) continue;
        const g = await loader.loadAsync(abs(e.modelHQ)).catch(() => null); if (!g) continue;
        const src = []; g.scene.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) if (m && !src.includes(m)) src.push(m); });
        const dst = []; e.scene.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) if (m && !dst.includes(m)) dst.push(m); });
        dst.forEach((m, i) => { const s = src[i] || src[0]; if (!s) return; for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) if (s[k] && m[k] && s[k] !== m[k] && !assets.hqQueue.some((q) => q.tex === s[k])) { s[k].anisotropy = maxAniso; assets.hqQueue.push({ mat: m, key: k, tex: s[k], also: k === 'roughnessMap' && m.metalnessMap === m.roughnessMap ? 'metalnessMap' : null }); } });
      }
      assets.hqState = 'done';
    },
    /** Upload + swap at most one queued HQ texture. Call only when a ~50 ms pause is invisible (dead ball, menu). */
    pumpHQ(renderer) {
      const q = assets.hqQueue.shift(); if (!q) return false;
      if (q.key === 'metalnessMap' && q.mat.metalnessMap === q.mat.roughnessMap && q.mat.roughnessMap.image === q.tex.image) return true;
      renderer.initTexture(q.tex); const old = q.mat[q.key]; q.mat[q.key] = q.tex; if (q.also) q.mat[q.also] = q.tex;
      syncClubMaterialTexture(q.mat,q.key,q.tex,q.also);
      if (old && old !== q.tex && !Object.values(q.mat).includes(old)) old.dispose();
      return true;
    },
    /** Retargeted clip for `entry`/key. mirrorFallback: use the opposite-side clip mirrored if this side is missing.
     *  forceMirror: mirrored copy of this clip (opposite foot for kicks). */
    getClip(entry, key, mirrorFallback, forceMirror) {
      let own = entry.clips[key] || (pool[key] && pool[key][0]), mirror = !!(own && own.mirrorX) || !!forceMirror;
      if (!own && mirrorFallback) { const fk = key.endsWith('left') ? key.replace('left', 'right') : key.replace('right', 'left'); own = entry.clips[fk] || (pool[fk] && pool[fk][0]); mirror = true; }
      if (!own) return null;
      const id = own.clip.uuid + ':' + key + (mirror ? ':m' : '');
      let c = entry.processed.get(id);
      if (!c) {
        const yScale = (entry.hipsY && own.srcHipsY) ? entry.hipsY / own.srcHipsY : 1;
        let clip = prepareClip(own.clip, entry.scene, { yScale, removeYaw: NOYAW.has(key) });
        if (!clip.tracks.length) return null;
        if (mirror) clip = mirrorClip(clip);
        let v = own.v;
        if ((own.auto || (own.measure !== false && /^(walk|jog|run|sprint)$/.test(key))) && !mirror) { // measure the real authored speed from the pose (stance-foot travel), scaled by timeScale
          const m = measureStanceSpeed(entry.scene, clip, entry.baseScale, own.cycles || 1);
          if (m && Math.abs(m) > 0.3 && Math.abs(m) < 14) { v = Math.abs(m) * (own.ts || 1); own.v = v; }
          own.auto = false; own.measure = false;
        }
        if (/^(strafe_left|strafe_right|backpedal)$/.test(key) && !mirror && !own.sideMeasured) { own.sideMeasured = true; // side-step / backpedal: real stance-foot speed along the travel axis (manifest value made the cadence too slow => skating)
          const m = measureStanceSpeed(entry.scene, clip, entry.baseScale, own.cycles || 1, key === 'backpedal' ? 'z' : 'x'); if (m && Math.abs(m) > 0.4 && Math.abs(m) < 6) { v = Math.abs(m); own.v = v; } }
        if (/^(walk|jog|run|sprint)$/.test(key) && !mirror && own.strike === undefined) { const ph = measureLeftStrike(entry.scene, clip, own.cycles || 1); own.strike = ph ?? null; if (ph != null) own.off = ph; }
        c = { clip, flip: false, softFollow: !!own.softFollow, off: own.off, contact: own.contact, release: own.release, recover: own.recover, v, ts: own.ts, cycles: own.cycles, foot: mirror && !own.mirrorX ? (own.foot === 'R' ? 'L' : 'R') : own.foot };
        entry.processed.set(id, c);
      }
      return c;
    },
  };
  return assets;
}
/** Fetch + decode the animation pack: gzip( u32 jsonLength | json | chunks ), see assets-src/pack-anims.mjs.
 *  -> { '<manifest file>': { animations: AnimationClip[] } } with the same track names/values GLTFLoader would produce. */
async function loadAnimPack(url, onBytes) {
  const res = await fetch(url); if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
  let got = 0; const counted = res.body.pipeThrough(new TransformStream({ transform(chunk, ctl) { got += chunk.byteLength; if (onBytes) onBytes(got); ctl.enqueue(chunk); } }));
  const buf = await new Response(counted.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const dv = new DataView(buf), jl = dv.getUint32(0, true), J = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, jl))), base = 4 + jl;
  if (J.v !== 1) throw new Error('unknown pack version');
  const times = new Map();
  const getTimes = (id, n) => { let t = times.get(id); if (!t) { t = new Float32Array(buf.slice(base + J.chunks[id][0], base + J.chunks[id][0] + n * 4)); times.set(id, t); } return t; };
  const out = {};
  for (const [file, f] of Object.entries(J.files)) {
    out[file] = { animations: f.clips.map((c) => {
      const tracks = c.tracks.map(([bone, kind, tc, vc, n, step]) => {
        const off = base + J.chunks[vc][0]; let tr;
        if (kind === 'q') { // int16, planar, delta-coded along time
          const d = new Int16Array(buf, off, n * 4), v = new Float32Array(n * 4);
          for (let k = 0; k < 4; k++) { let acc = 0; for (let i = 0; i < n; i++) { acc = (acc + d[k * n + i]) << 16 >> 16; v[i * 4 + k] = acc / 32767; } }
          for (let i = 0; i < n; i++) { const l = Math.hypot(v[i * 4], v[i * 4 + 1], v[i * 4 + 2], v[i * 4 + 3]) || 1; v[i * 4] /= l; v[i * 4 + 1] /= l; v[i * 4 + 2] /= l; v[i * 4 + 3] /= l; }
          tr = new THREE.QuaternionKeyframeTrack(bone + '.quaternion', getTimes(tc, n), v);
        } else tr = new THREE.VectorKeyframeTrack(bone + '.position', getTimes(tc, n), new Float32Array(buf.slice(off, off + n * 12)));
        if (step) tr.setInterpolation(THREE.InterpolateDiscrete);
        return tr;
      });
      return new THREE.AnimationClip(c.name, c.duration, tracks);
    }) };
  }
  return out;
}

/** Apply optional manifest textures (baseColor/normal/metallicRoughness) to the model's materials. Materials are shared
 *  by all SkeletonUtils clones, so the 11 players of a model share one material + texture set. */
async function applyTextures(scene, tex, maxAniso) {
  const loader = new THREE.TextureLoader();
  const ld = (u, srgb) => u ? loader.loadAsync(abs(u)).then((t) => { t.flipY = false; t.anisotropy = maxAniso; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; return t; }).catch(() => null) : null;
  const [bc, nm, mr] = tex ? await Promise.all([ld(tex.baseColor, true), ld(tex.normal, false), ld(tex.metallicRoughness, false)]) : [null, null, null];
  const seen = new Set();
  scene.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      if (!m || seen.has(m)) continue; seen.add(m);
      if (bc && !m.map) m.map = bc; if (nm && !m.normalMap) m.normalMap = nm;
      if (mr && !m.roughnessMap) { m.roughnessMap = mr; m.metalnessMap = mr; m.roughness = 1; m.metalness = 1; }
      for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) if (m[k]) m[k].anisotropy = maxAniso;
      if (m.metalness > 0.9 && !m.metalnessMap) m.metalness = 0.0; // guard against flat-metal exports
      m.needsUpdate = true;
    }
  });
}

function guessKey(name) {
  const n = (name || '').toLowerCase();
  for (const k of ['gk_dive_left', 'gk_dive_right', 'gk_catch', 'gk_throw', 'gk_idle', 'sprint', 'jog', 'walk', 'idle', 'pass', 'shoot', 'lob', 'tackle', 'slide', 'header', 'receive', 'fall', 'celebrate', 'dejected']) if (n.includes(k)) return k;
  return null;
}

/** Create an animator. entry => GLB-driven; otherwise procedural humanoid in `kit` colours. */
export function createAnimator({ assets, entry, kit, scale = 1, label = null, portraitId = null }) {
  if (assets && entry) return new GLBAnimator(assets, entry, scale, label, portraitId, kit);
  return new ProceduralAnimator(kit, scale);
}
