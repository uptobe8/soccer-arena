// Procedural crowd (pass 21, near LOD pass 22). Replaces the torso + head blocks, which read as rows of flat sprites from the broadcast camera.
//  - one instanced low-poly figure per spectator (legs, torso, two arms with a sleeve / forearm split, head, hair or cap):
//    three body variants (broad, slim, long hair) x per-instance height, build, yaw, shirt / skin / hair / sleeve colours
//  - lit by the stadium lights (Lambert), plus baked depth cues: darker toward the back of each deck and under the roof,
//    haze on the upper tier (shader), irregular seating (empty seats in clusters, jittered positions)
//  - seated vs standing (the ends behind the goals stand); everyone rises for a chance, the scoring side's fans jump with arms
//    up on a goal (driven by game events through react()), idle sway / the odd clapper otherwise
//  - quality: count scales per stand (shuffled, so it thins evenly) and Low swaps in a lite figure (no arms, fewer facets)
//  - pass 22: NEAR LOD. The lower tier is cut into ~20 m chunks; a chunk whose figures are more than ~3% of the frame height tall
//    (replays, celebrations, the broadcast camera zoomed on the far touchline) swaps to a smooth figure: lathe torso with shoulders,
//    capsule limbs with elbows and hands, rounded head with a hair cap / cap with brim, neck; per-vertex shading with a vertical
//    gradient, a cool rim from the camera direction, occlusion at the feet and the seat; fragment hints of eyes, brows and mouth;
//    a jointed arm rig (clapping in time, hands to the head, arms up, holding a scarf over the head), heads that follow the ball,
//    team scarves on some fans. The far LOD is unchanged (the per-chunk switch costs one distance test per chunk per frame).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const _g = new THREE.Color();
const SHIRT = 0, SKIN = 1, LEGS = 2, HAIR = 3, FORE = 4, SCARF = 5, BANNER = 6, HAT = 7;
const SH_Y = 1.36; // shoulder pivot height of the figure (m above its feet)
const EL_Y = SH_Y - 0.28; // elbow pivot (near LOD)

function paint(g, part, arm = 0, fn = null) {
  g = g.index ? g.toNonIndexed() : g; g.deleteAttribute('uv');
  const n = g.attributes.position.count, P = new Float32Array(n), A = new Float32Array(n), pos = g.attributes.position.array;
  for (let t = 0; t < n; t += 3) {
    const cy = (pos[t * 3 + 1] + pos[t * 3 + 4] + pos[t * 3 + 7]) / 3, pt = fn ? fn(cy) : part;
    P[t] = P[t + 1] = P[t + 2] = pt; A[t] = A[t + 1] = A[t + 2] = arm;
  }
  g.setAttribute('aPart', new THREE.BufferAttribute(P, 1)); g.setAttribute('aArm', new THREE.BufferAttribute(A, 1));
  return g;
}
/** one spectator figure, feet at y 0, facing +z. v: { sh shoulder half-width, hip, hair: 'short'|'long'|'cap' } */
function figure(v, lite) {
  const parts = [];
  // ~90 triangles (full) / ~45 (lite): open-ended prisms where the ends are never seen
  const legs = new THREE.CylinderGeometry(v.hip * 1.3, v.hip * 1.1, 0.8, 4, 1, true); legs.rotateY(Math.PI / 4); legs.scale(1, 1, 0.55); legs.translate(0, 0.4, 0); parts.push(paint(legs, LEGS));
  const torso = new THREE.CylinderGeometry(v.sh, v.hip, 0.6, lite ? 4 : 5, 1, false); torso.rotateY(lite ? Math.PI / 4 : Math.PI / 10); torso.scale(1, 1, 0.6); torso.translate(0, 1.08, 0); parts.push(paint(torso, SHIRT));
  const head = new THREE.SphereGeometry(0.102, lite ? 5 : 6, 3); head.scale(0.95, 1.14, 1.02); head.translate(0, 1.52, 0.012); parts.push(paint(head, SKIN));
  if (v.hair === 'long') { const h = new THREE.SphereGeometry(0.113, lite ? 5 : 6, 2, 0, Math.PI * 2, 0, Math.PI * 0.62); h.scale(1, 1.25, 1); h.translate(0, 1.5, -0.02); parts.push(paint(h, HAIR)); }
  else { const h = new THREE.SphereGeometry(v.hair === 'cap' ? 0.114 : 0.108, lite ? 5 : 6, 1, 0, Math.PI * 2, 0, Math.PI * (v.hair === 'cap' ? 0.42 : 0.36)); h.translate(0, v.hair === 'cap' ? 1.56 : 1.55, -0.008); parts.push(paint(h, HAIR)); }
  if (!lite) for (const side of [-1, 1]) {
    const ax = side * (v.sh + 0.04);
    const arm = new THREE.CylinderGeometry(0.055, 0.045, 0.62, 3, 2, true); arm.rotateY(Math.PI / 2); arm.translate(ax, SH_Y - 0.31, 0.01);
    parts.push(paint(arm, SHIRT, ax, (cy) => (cy < SH_Y - 0.31 ? FORE : SHIRT)));
  }
  const g = mergeGeometries(parts);
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3));
  return g;
}

// ---- near LOD figure (indexed, ~430 triangles; ~560 with the pass-26 knees / shoulders / ears / collar): every part is its own closed / smooth primitive so the silhouette reads round
function tag(g, part, arm = 0, seg = 0) {
  g.deleteAttribute('uv');
  const n = g.attributes.position.count;
  g.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(n).fill(part), 1));
  g.setAttribute('aArm', new THREE.BufferAttribute(new Float32Array(n).fill(arm), 1));
  g.setAttribute('aSeg', new THREE.BufferAttribute(new Float32Array(n).fill(seg), 1));
  return g;
}
function figureHi(v) {
  const P = [];
  // legs + shoes. Pass 26 (critic round 10: limb shapes up close): a lathe profile per leg - thigh, a narrower knee, calf, ankle (was a
  // straight tapered tube); the seated pose bends the shins forward below the knee (shader: y < 0.5)
  const legP = (v.hip > 0.162 ? [[0.036, 0.06], [0.044, 0.12], [0.056, 0.27], [0.047, 0.45], [0.062, 0.56], [0.078, 0.74], [0.074, 0.85]] : [[0.034, 0.06], [0.041, 0.12], [0.052, 0.27], [0.044, 0.45], [0.058, 0.56], [0.071, 0.74], [0.068, 0.85]]).map(([r, y]) => new THREE.Vector2(r, y));
  for (const s of [-1, 1]) {
    const leg = new THREE.LatheGeometry(legP, 6); leg.translate(s * 0.088, 0, 0); P.push(tag(leg, LEGS));
    const shoe = new THREE.SphereGeometry(0.06, 6, 3, 0, Math.PI * 2, 0, Math.PI / 2); shoe.scale(0.85, 0.75, 2.0); shoe.translate(s * 0.09, 0.0, 0.045); P.push(tag(shoe, LEGS)); // rounded toe cap (was a box)
  }
  // torso: lathe profile hip -> waist -> chest -> rounded shoulders -> collar (flattened front to back)
  const h = v.hip, sh = v.sh;
  const prof = [[h * 0.95, 0.76], [h * 1.02, 0.88], [h * 0.96, 1.0], [sh * 0.9, 1.18], [sh * 1.0, 1.28], [sh * 0.93, 1.36], [sh * 0.62, 1.415], [0.06, 1.44]].map(([r, y]) => new THREE.Vector2(r, y));
  const torso = new THREE.LatheGeometry(prof, 8); torso.rotateY(Math.PI / 8); torso.scale(1, 1, 0.6); P.push(tag(torso, SHIRT));
  const neck = new THREE.CylinderGeometry(0.043, 0.05, 0.1, 5, 1, true); neck.translate(0, 1.47, 0.005); P.push(tag(neck, SKIN));
  // head (slightly egg-shaped) + nose + hair
  const head = new THREE.SphereGeometry(0.098, 8, 6); head.scale(0.92, 1.12, 1.0); head.translate(0, 1.565, 0.012); P.push(tag(head, SKIN));
  const nose = new THREE.ConeGeometry(0.016, 0.03, 3); nose.rotateX(Math.PI / 2); nose.translate(0, 1.55, 0.11); P.push(tag(nose, SKIN));
  for (const s of [-1, 1]) { const ear = new THREE.SphereGeometry(0.024, 4, 3); ear.scale(0.45, 1.0, 0.75); ear.translate(s * 0.092, 1.56, 0.0); P.push(tag(ear, SKIN)); } // pass 26: ears (the head read as a ball side-on)
  if (v.top === 'collar') { const col = new THREE.TorusGeometry(0.068, 0.018, 3, 8, Math.PI * 1.4); col.rotateX(Math.PI / 2); col.rotateY(Math.PI * 0.8); col.translate(0, 1.425, 0.005); P.push(tag(col, SHIRT)); } // pass 26: polo / jacket collar
  else if (v.top === 'hood') { const hd = new THREE.TorusGeometry(0.085, 0.032, 3, 7, Math.PI); hd.rotateX(Math.PI / 2 + 0.5); hd.rotateY(Math.PI); hd.translate(0, 1.44, -0.035); P.push(tag(hd, SHIRT)); } // hood down on the back
  if (v.hair === 'long') { const hr = new THREE.SphereGeometry(0.108, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.64); hr.scale(1, 1.22, 1.02); hr.rotateX(-0.25); hr.translate(0, 1.57, -0.012); P.push(tag(hr, HAIR, 0, 6)); }
  else if (v.hair === 'cap') {
    const dome = new THREE.SphereGeometry(0.106, 8, 2, 0, Math.PI * 2, 0, Math.PI * 0.44); dome.translate(0, 1.585, 0.0); P.push(tag(dome, HAIR, 0, 5));
    const brim = new THREE.CylinderGeometry(0.075, 0.075, 0.012, 6, 1); brim.scale(1, 1, 0.9); brim.translate(0, 1.625, 0.1); P.push(tag(brim, HAIR, 0, 5));
  } else { const hr = new THREE.SphereGeometry(0.104, 8, 2, 0, Math.PI * 2, 0, Math.PI * 0.42); hr.rotateX(-0.32); hr.translate(0, 1.578, -0.004); P.push(tag(hr, HAIR, 0, 2)); }
  // pass 27 (critic round 11: faceless, same-headed near crowd): per-fan head styles in the same geometry, picked in the shader by a
  // hash (the pieces not in use collapse, like the scarves): a knitted beanie in the team's colours with a folded band and a bobble
  // (aSeg 3), a rounded afro / curly volume (aSeg 4, not on the long-hair variant), or a shaved head (the short crop hidden)
  { const bd = new THREE.SphereGeometry(0.11, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.55); bd.scale(1, 1.18, 1.02); bd.translate(0, 1.575, -0.004); P.push(tag(bd, HAT, 0, 3));
    const band = new THREE.TorusGeometry(0.104, 0.017, 3, 9); band.rotateX(Math.PI / 2); band.scale(1, 1, 1.02); band.translate(0, 1.6, -0.004); P.push(tag(band, HAT, 0, 3));
    const bob = new THREE.SphereGeometry(0.03, 5, 3); bob.translate(0, 1.71, -0.01); P.push(tag(bob, HAT, 0, 3)); }
  if (v.hair !== 'long') { const af = new THREE.SphereGeometry(0.128, 8, 5, 0, Math.PI * 2, 0, Math.PI * 0.62); af.scale(1.04, 1.0, 1.06); af.translate(0, 1.565, -0.018); P.push(tag(af, HAIR, 0, 4)); }
  // arms: sleeve (upper), forearm, hand; pivots: shoulder (aArm = its x) and elbow (aSeg 1 = below the elbow)
  for (const s of [-1, 1]) {
    const ax = s * (sh + 0.035);
    const cap = new THREE.SphereGeometry(0.06, 6, 3, 0, Math.PI * 2, 0, Math.PI * 0.55); cap.scale(0.95, 0.9, 0.85); cap.translate(ax - s * 0.006, SH_Y + 0.0, 0); P.push(tag(cap, SHIRT, ax, 0)); // pass 26: rounded shoulder (the sleeve met the torso in a hard step)
    const up = new THREE.CylinderGeometry(0.054, 0.045, 0.3, 6, 1, true); up.translate(ax, SH_Y - 0.13, 0); P.push(tag(up, SHIRT, ax, 0));
    const fo = new THREE.LatheGeometry([[0.033, -0.135], [0.043, -0.06], [0.044, 0.05], [0.039, 0.135]].map(([r, y]) => new THREE.Vector2(r, y)), 5); fo.translate(ax, EL_Y - 0.12, 0); P.push(tag(fo, FORE, ax, 1)); // forearm: wrist -> muscle -> elbow
    const hd = new THREE.SphereGeometry(0.046, 5, 3); hd.scale(0.72, 1.2, 1.05); hd.translate(ax, EL_Y - 0.285, 0.006); P.push(tag(hd, SKIN, ax, 1));
  }
  // scarf (worn: ring + hanging end) and the same scarf held up over the head between the hands (banner): the shader collapses
  // whichever is not in use (and both for fans without one)
  const ring = new THREE.TorusGeometry(0.075, 0.024, 3, 7); ring.rotateX(Math.PI / 2); ring.scale(1, 1, 0.8); ring.translate(0, 1.435, 0.01); P.push(tag(ring, SCARF));
  const end = new THREE.BoxGeometry(0.075, 0.3, 0.02); end.translate(0.045, 1.28, 0.115); P.push(tag(end, SCARF));
  const ban = new THREE.BoxGeometry(1.02, 0.17, 0.014, 6, 1, 1); ban.translate(0, 1.86, 0.05); P.push(tag(ban, BANNER));
  const g = mergeGeometries(P);
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3));
  return g;
}
const VARIANTS = [{ sh: 0.215, hip: 0.165, hair: 'short', top: 'collar' }, { sh: 0.19, hip: 0.16, hair: 'cap', top: 'hood' }, { sh: 0.175, hip: 0.165, hair: 'long' }]; // pass 26: + collar / hood (near LOD only)

// Unlit material with the lighting done per vertex in object space: every spectator faces the pitch (+z), so "the floodlights" are a
// fixed key from the front and above, plus a sky fill and a floor bounce. No light loop per fragment: with ~1.5 M crowd triangles
// in view the Lambert version cost ~2.5 ms more per frame than the old blocks; this one about a third of that.
function material(U) {
  const m = new THREE.MeshBasicMaterial({ vertexColors: true });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = `attribute float aPart; attribute float aArm; attribute vec3 aShirt; attribute vec3 aSkin; attribute vec3 aHair; attribute vec4 aInfo;
uniform float uTime; uniform float uExcite; uniform float uWave; uniform float uJump0; uniform float uJump1; uniform float uRise; uniform float uSad0; uniform float uSad1; uniform float uLight;
varying float vHaze;
${GLSL_ROT}
` + sh.vertexShader
      .replace('#include <morphcolor_vertex>', `#include <morphcolor_vertex>
  { float r = fract(aInfo.x * 17.0);
    vec3 legs = mix(vec3(0.045, 0.05, 0.065), vec3(0.11, 0.14, 0.22), step(0.55, fract(aInfo.x * 31.0))) * aInfo.w;
    vColor.rgb = aPart < 0.5 ? aShirt : aPart < 1.5 ? aSkin : aPart < 2.5 ? legs : aPart < 3.5 ? aHair : (r > 0.45 ? aSkin : aShirt); }`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
  float ph = aInfo.x * 6.2831, team = aInfo.y;
  float fan = team < 0.5 ? uJump0 : team < 1.5 ? uJump1 : 0.3 * max(uJump0, uJump1);
  float sad = team < 0.5 ? uSad0 : team < 1.5 ? uSad1 : 0.0;
  float standUp = clamp(max(max(fan * 2.0, uRise * step(0.12, fract(aInfo.x * 5.0))), 1.0 - aInfo.z), 0.0, 1.0);
  float pump = 0.8 + 0.2 * sin(uTime * 7.5 + ph * 2.0);
  float raise = fan * 2.75 * pump * step(0.08, fract(aInfo.x * 11.0));
  raise = max(raise, uRise * 2.45 * step(0.3, fract(aInfo.x * 7.0)) * (1.0 - fan)); // a chance: hands go to heads
  raise = max(raise, (0.22 + 0.22 * sin(uTime * 10.0 + ph * 5.0)) * step(0.92, fract(aInfo.x * 13.0)) * (0.25 + uExcite)); // the odd clapper
  raise *= 1.0 - 0.8 * sad;
  vec3 nrm = normal;
  if (aArm != 0.0) { float aa = raise * sign(aArm), ca = cos(aa), sa = sin(aa);
    vec2 q = vec2(transformed.x - aArm, transformed.y - ${SH_Y.toFixed(2)}); transformed.x = aArm + q.x * ca - q.y * sa; transformed.y = ${SH_Y.toFixed(2)} + q.x * sa + q.y * ca; transformed.z += (1.0 - abs(ca)) * 0.08;
    nrm.xy = vec2(nrm.x * ca - nrm.y * sa, nrm.x * sa + nrm.y * ca); }
  // pass 23: idle pose variants (arms crossed / hands in pockets / leaning forward / leaning back / neutral) + per-fan lean, so long
  // rows no longer repeat one pose; they hand over to the reactions above (idleK)
  float pv = fract(aInfo.x * 41.0), idleK = (1.0 - smoothstep(0.05, 0.3, raise)) * (1.0 - clamp(fan * 2.0, 0.0, 1.0));
  float crossK = step(pv, 0.22) * idleK, pockK = step(0.22, pv) * step(pv, 0.4) * idleK;
  float leanF = (step(0.4, pv) * step(pv, 0.55) * 0.3 * (0.4 + 0.6 * seatedK(aInfo.z)) - step(0.55, pv) * step(pv, 0.64) * 0.14) * idleK;
  if (aArm != 0.0) { float sg = sign(aArm); vec3 shp = vec3(aArm, ${SH_Y.toFixed(2)}, 0.0);
    float pf = 0.85 * crossK - 0.12 * pockK + 0.5 * step(0.4, pv) * step(pv, 0.55) * idleK, sw = -0.75 * crossK, ab = -0.1 * pockK;
    transformed = pnRotX(transformed, shp, -pf); nrm = pnRotX(nrm, vec3(0.0), -pf);
    transformed = pnRotY(transformed, shp, sw * sg); nrm = pnRotY(nrm, vec3(0.0), sw * sg);
    transformed = pnRotZ(transformed, shp, ab * sg); nrm = pnRotZ(nrm, vec3(0.0), ab * sg); }
  float leanS = (fract(aInfo.x * 53.0) - 0.5) * 0.14, leanB = leanF + (fract(aInfo.x * 67.0) - 0.5) * 0.08;
  // small angles: shear instead of rotations (no trig on the ~1.5 M far-figure vertices)
  transformed.z += max(0.0, transformed.y - 0.75) * leanB; transformed.x -= transformed.y * leanS * (1.0 - fan);
  float swr = 1.0 + 0.45 * fract(aInfo.x * 29.0);
  float jump = max(0.0, sin(uTime * (6.5 + aInfo.x * 3.0) + ph)) * fan * 0.34 + max(0.0, sin(uTime * (5.0 + aInfo.x * 4.0) + ph)) * uExcite * 0.05;
  float wv = max(0.0, sin(uTime * 2.6 - (instanceMatrix[3].x + instanceMatrix[3].z) * 0.14)) * uWave;
  transformed.y += -0.52 * (1.0 - standUp) + jump + wv * 0.3 + sin(uTime * 1.3 * swr + ph) * 0.012 - 0.05 * sad;
  transformed.x += sin(uTime * 1.9 * swr + ph * 3.0) * 0.03 * (0.4 + uExcite * 2.0) * (transformed.y / 1.6);
  transformed.z += sin(uTime * 1.6 * swr + ph * 2.0) * 0.02 * (transformed.y / 1.6) - 0.06 * sad * (transformed.y / 1.6);
  // lighting (object space; +z = toward the pitch): floodlight key from the front / above, sky fill, form gradient (lower body in the rows' shade)
  float key = max(0.0, dot(nrm, vec3(0.0, 0.62, 0.78))), side = abs(nrm.x) * 0.18;
  float lit = (0.26 + 0.62 * key + 0.12 * (nrm.y * 0.5 + 0.5) + side) * mix(0.62, 1.05, smoothstep(0.55, 1.5, position.y));
  vColor.rgb *= lit * uLight;
  vHaze = smoothstep(9.5, 22.0, instanceMatrix[3].y) * 0.38;`);
    sh.fragmentShader = 'uniform vec3 uHazeCol; varying float vHaze;\n' + sh.fragmentShader.replace('#include <fog_fragment>', 'gl_FragColor.rgb = mix(gl_FragColor.rgb, uHazeCol, vHaze);\n#include <fog_fragment>');
  };
  return m;
}

// Near LOD material: same per-vertex lighting idea, plus the jointed arm rig, head turn, scarves and per-fragment face hints.
const GLSL_ROT = `
float seatedK(float z) { return z; }
vec3 pnRotX(vec3 p, vec3 o, float a) { vec3 q = p - o; float c = cos(a), s = sin(a); return o + vec3(q.x, q.y * c - q.z * s, q.y * s + q.z * c); }
vec3 pnRotY(vec3 p, vec3 o, float a) { vec3 q = p - o; float c = cos(a), s = sin(a); return o + vec3(q.x * c + q.z * s, q.y, -q.x * s + q.z * c); }
vec3 pnRotZ(vec3 p, vec3 o, float a) { vec3 q = p - o; float c = cos(a), s = sin(a); return o + vec3(q.x * c - q.y * s, q.x * s + q.y * c, q.z); }
`;
function materialHi(U) {
  const m = new THREE.MeshBasicMaterial({ vertexColors: true });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = `attribute float aPart; attribute float aArm; attribute float aSeg; attribute vec3 aShirt; attribute vec3 aSkin; attribute vec3 aHair; attribute vec4 aInfo; attribute vec4 aFx;
uniform float uTime; uniform float uExcite; uniform float uWave; uniform float uJump0; uniform float uJump1; uniform float uRise; uniform float uSad0; uniform float uSad1; uniform float uLight; uniform float uClap; uniform float uNearFx;
uniform vec3 uBall; uniform vec3 uScA0; uniform vec3 uScB0; uniform vec3 uScA1; uniform vec3 uScB1;
varying float vHaze; varying vec3 vObj; varying float vPartF; varying vec3 vScB; varying vec4 vFace; varying vec3 vHairC; varying float vTeam;
${GLSL_ROT}
` + sh.vertexShader
      .replace('#include <morphcolor_vertex>', `#include <morphcolor_vertex>
  float team = aInfo.y;
  vec3 scA = team < 0.5 ? uScA0 : uScA1, scB = team < 0.5 ? uScB0 : uScB1;
  { float r = fract(aInfo.x * 17.0);
    vec3 legs = mix(vec3(0.045, 0.05, 0.065), vec3(0.11, 0.14, 0.22), step(0.55, fract(aInfo.x * 31.0))) * aInfo.w;
    if (position.y < 0.09) legs = vec3(0.03, 0.03, 0.035) + 0.1 * step(0.8, fract(aInfo.x * 23.0)); // shoes (the odd white trainer)
    vColor.rgb = aPart < 0.5 ? aShirt : aPart < 1.5 ? aSkin : aPart < 2.5 ? legs : aPart < 3.5 ? aHair : aPart < 4.5 ? (r > 0.45 ? aSkin : aShirt) : scA * aInfo.w; }
  vScB = scB * aInfo.w; vObj = position; vPartF = aPart; vTeam = team;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
  float ph = aInfo.x * 6.2831;
  float fan = team < 0.5 ? uJump0 : team < 1.5 ? uJump1 : 0.3 * max(uJump0, uJump1);
  float sad = team < 0.5 ? uSad0 : team < 1.5 ? uSad1 : 0.0;
  float seated = aInfo.z;
  vFace = vec4(aInfo.x, fan, sad, uRise); vHairC = aHair * aInfo.w; // pass 24: per-fan face variation + expression (fragment)
  float standUp = clamp(max(max(fan * 2.0, uRise * step(0.12, fract(aInfo.x * 5.0))), 1.0 - seated), 0.0, 1.0);
  // ---- arm rig: elbow bend (el), forward raise (pf), swing across the body (sw), raise out to the side (ab)
  float pf = mix(0.62, 0.08, standUp) + 0.08 * sin(uTime * 0.7 + ph * 3.0), el = mix(0.95, 0.22, standUp), sw = mix(-0.25, 0.0, standUp), ab = 0.06;
  // pass 23: idle pose variants (same classes as the far figure): arms crossed, hands in pockets, leaning forward (elbows toward the
  // knees when seated), leaning back, neutral; the reactions below take over from them
  float pv = fract(aInfo.x * 41.0);
  float crossK = step(pv, 0.22), pockK = step(0.22, pv) * step(pv, 0.4), fwdK = step(0.4, pv) * step(pv, 0.55);
  pf = mix(pf, 0.25, crossK); el = mix(el, 1.65, crossK); sw = mix(sw, -1.1, crossK); ab = mix(ab, 0.1, crossK);
  pf = mix(pf, -0.12, pockK); el = mix(el, 0.32, pockK); sw = mix(sw, 0.12, pockK); ab = mix(ab, -0.07, pockK);
  pf = mix(pf, 0.95 * seated + 0.3, fwdK); el = mix(el, 1.25, fwdK); sw = mix(sw, -0.3, fwdK);
  float clapK = step(0.78, fract(aInfo.x * 13.0)) * clamp(0.2 + uExcite * 1.4 + uClap, 0.0, 1.0) * (1.0 - fan) * (1.0 - sad);
  float clapT = sin(uTime * (10.5 + 1.5 * fract(aInfo.x * 3.0)) + ph * 4.0);
  pf = mix(pf, 1.05, clapK); el = mix(el, 1.15, clapK); sw = mix(sw, -0.58 + 0.32 * max(0.0, clapT), clapK); ab = mix(ab, 0.05, clapK);
  float headK = smoothstep(0.3, 0.6, max(uRise * step(0.3, fract(aInfo.x * 7.0)) * (1.0 - fan), sad * step(0.55, fract(aInfo.x * 19.0))));
  pf = mix(pf, 2.55, headK); el = mix(el, 2.25, headK); sw = mix(sw, -0.35, headK); ab = mix(ab, 0.35, headK);
  float upK = smoothstep(0.25, 0.55, fan) * step(0.08, fract(aInfo.x * 11.0)) * (1.0 - aFx.z);
  float pump = 0.8 + 0.2 * sin(uTime * 7.5 + ph * 2.0);
  pf = mix(pf, 0.35, upK); el = mix(el, 0.25, upK); sw = mix(sw, 0.0, upK); ab = mix(ab, 2.45 + 0.3 * sin(uTime * 7.5 + ph * 2.0), upK); // arms up, pumping (never down to horizontal)
  float banK = aFx.z * smoothstep(0.45, 0.6, max(uExcite, fan));
  pf = mix(pf, 0.3, banK); el = mix(el, 0.12, banK); sw = mix(sw, 0.0, banK); ab = mix(ab, 2.55 + 0.05 * sin(uTime * 3.0 + ph), banK);
  vec3 nrm = normal;
  if (aArm != 0.0) {
    float sg = sign(aArm); vec3 shp = vec3(aArm, ${SH_Y.toFixed(2)}, 0.0);
    if (aSeg > 0.5) { transformed = pnRotX(transformed, vec3(aArm, ${EL_Y.toFixed(2)}, 0.0), -el); nrm = pnRotX(nrm, vec3(0.0), -el); }
    transformed = pnRotX(transformed, shp, -pf); nrm = pnRotX(nrm, vec3(0.0), -pf);
    transformed = pnRotY(transformed, shp, sw * sg); nrm = pnRotY(nrm, vec3(0.0), sw * sg);
    transformed = pnRotZ(transformed, shp, ab * sg); nrm = pnRotZ(nrm, vec3(0.0), ab * sg);
  }
  // scarves: the worn one hides while it is held up; fans without one collapse both pieces
  if (aSeg > 1.5) { // pass 27: head styles (see figureHi)
    float hv = fract(aInfo.x * 113.0), beanie = step(hv, 0.15), afro = step(0.15, hv) * step(hv, 0.27), bald = step(0.27, hv) * step(hv, 0.34);
    float showH = aSeg < 2.5 ? 1.0 - max(max(beanie, afro), bald) : aSeg < 3.5 ? beanie : aSeg < 4.5 ? afro : aSeg < 5.5 ? 1.0 - max(beanie, afro) : 1.0;
    transformed = mix(vec3(0.0, 1.2, 0.0), transformed, step(0.5, showH));
  }
  if (aPart > 4.5 && aPart < 6.5) {
    float show = aFx.x * (aPart < 5.5 ? 1.0 - banK : banK);
    if (aPart > 5.5) transformed.z += sin(uTime * 6.0 + position.x * 5.0 + ph) * 0.05 * banK * abs(position.x);
    transformed = mix(vec3(0.0, 1.2, 0.0), transformed, step(0.01, show));
  }
  // ---- heads follow the ball (yaw in the figure's frame, limited), the trunk turns a little with them
  vec3 dw = uBall - instanceMatrix[3].xyz;
  float hy = clamp(atan(dot(dw, normalize(instanceMatrix[0].xyz)), max(0.2, dot(dw, normalize(instanceMatrix[2].xyz)))), -0.95, 0.95) * aFx.w;
  if (position.y > 0.72) { transformed = pnRotY(transformed, vec3(0.0), hy * 0.25); nrm = pnRotY(nrm, vec3(0.0), hy * 0.25); }
  { float idleK = (1.0 - clamp(fan * 2.0, 0.0, 1.0)) * (1.0 - headK) * (1.0 - clapK) * (1.0 - banK);
    float leanB = ((fwdK * 0.32 * (0.4 + 0.6 * seated) - step(0.55, pv) * step(pv, 0.64) * 0.14) * idleK + (fract(aInfo.x * 67.0) - 0.5) * 0.08);
    float leanS = (fract(aInfo.x * 53.0) - 0.5) * 0.14 * (1.0 - fan);
    if (position.y > 0.72) { transformed = pnRotX(transformed, vec3(0.0, 0.75, 0.0), leanB); nrm = pnRotX(nrm, vec3(0.0), leanB); }
    transformed = pnRotZ(transformed, vec3(0.0), leanS); nrm = pnRotZ(nrm, vec3(0.0), leanS); }
  if (position.y > 1.445 && aArm == 0.0 && (aPart < 4.5 || aPart > 6.5)) { transformed = pnRotY(transformed, vec3(0.0, 0.0, 0.01), hy * 0.75); nrm = pnRotY(nrm, vec3(0.0), hy * 0.75); }
  float jump = max(0.0, sin(uTime * (6.5 + aInfo.x * 3.0) + ph)) * fan * 0.34 + max(0.0, sin(uTime * (5.0 + aInfo.x * 4.0) + ph)) * uExcite * 0.05;
  float wv = max(0.0, sin(uTime * 2.6 - (instanceMatrix[3].x + instanceMatrix[3].z) * 0.14)) * uWave;
  // seated: legs fold (the lower legs drop out of sight behind the row in front), the body sits 0.52 m lower
  if (position.y < 0.5 && aPart > 1.5 && aPart < 2.5) transformed.z += (0.5 - position.y) * 0.9 * (1.0 - standUp);
  float swr = 1.0 + 0.45 * fract(aInfo.x * 29.0);
  transformed.y += -0.52 * (1.0 - standUp) + jump + wv * 0.3 + sin(uTime * 1.3 * swr + ph) * 0.012 - 0.05 * sad;
  transformed.x += sin(uTime * 1.9 * swr + ph * 3.0) * 0.03 * (0.4 + uExcite * 2.0) * (transformed.y / 1.6);
  transformed.z += sin(uTime * 1.6 * swr + ph * 2.0) * 0.02 * (transformed.y / 1.6) - 0.06 * sad * (transformed.y / 1.6) + 0.05 * (1.0 - standUp) * smoothstep(0.9, 1.5, position.y);
  // ---- lighting: key from the front / above, sky fill, vertical gradient, cool rim toward the camera's silhouette,
  // occlusion at the feet, in the lap / on the seat (seated), under the arms
  float key = max(0.0, dot(nrm, vec3(0.0, 0.62, 0.78))), side = abs(nrm.x) * 0.14;
  // pass 25: more form - a darker ambient and a stronger, wrapped key (the near figures read as evenly lit mannequins)
  float keyW = clamp((dot(nrm, vec3(0.0, 0.62, 0.78)) + 0.25) / 1.25, 0.0, 1.0);
  float lit = (0.15 + 0.78 * keyW * keyW + 0.12 * (nrm.y * 0.5 + 0.5) + side * 0.8) * mix(0.46, 1.1, smoothstep(0.25, 1.6, position.y));
  lit *= mix(0.45, 1.0, smoothstep(0.0, 0.3, position.y));
  lit *= 1.0 - 0.28 * (1.0 - standUp) * (1.0 - smoothstep(0.7, 1.0, position.y));
  if (aArm != 0.0) lit *= 0.8 + 0.2 * smoothstep(-0.2, 0.6, nrm.x * sign(aArm));
  vec3 wp = (instanceMatrix * vec4(transformed, 1.0)).xyz, nW = normalize(mat3(instanceMatrix) * nrm), V = normalize(cameraPosition - wp);
  float rim = pow(1.0 - max(0.0, dot(nW, V)), 3.0) * (0.22 + 0.2 * nrm.y);
  // pass 25: back light from the floodlights / roof behind the stand: a warm edge on the head, shoulders and arms where the surface
  // turns away from the camera and faces up / back; faded out with distance (no sub-pixel sparkle on the far rows)
  float bkF = (1.0 - smoothstep(22.0, 55.0, length(cameraPosition - wp))) * uNearFx;
  float back = pow(1.0 - max(0.0, dot(nW, V)), 2.0) * max(0.0, dot(nrm, vec3(0.0, 0.6, -0.8)) + 0.2) * smoothstep(0.9, 1.4, position.y);
  vColor.rgb = vColor.rgb * lit * uLight + rim * vec3(0.5, 0.56, 0.7) * uLight * aInfo.w + back * bkF * vec3(1.0, 0.93, 0.8) * 0.55 * uLight;
  vScB *= lit * uLight;
  vHaze = smoothstep(9.5, 22.0, instanceMatrix[3].y) * 0.38;`);
    sh.fragmentShader = 'uniform vec3 uHazeCol; varying float vHaze; varying vec3 vObj; varying float vPartF; varying vec3 vScB; varying vec4 vFace; varying vec3 vHairC; varying float vTeam;\n' + sh.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
  if (vPartF > 0.5 && vPartF < 1.5 && vObj.y > 1.49 && vObj.y < 1.66) { // face hints: eye sockets, brow line, mouth, darker cheeks at the sides
    float front = smoothstep(0.03, 0.085, vObj.z);
    float ex = abs(vObj.x);
    // pass 24: per-fan faces (hash of the instance): eye spacing / size / height, brow weight and slope, mouth width; stubble or a
    // beard (~22%), glasses (~8%); expression from the crowd state: open mouth + raised brows when cheering, corners down and inner
    // brows up when the fan's side concedes, an "oh" mouth on a near miss. All procedural, ~20 ALU on the near-tier head pixels only.
    // pass 25: features ~1 cm wide alias into blobs once a pixel covers more than ~5 mm of face: fade them to a soft generic face
    // (shadowed eye band + mouth area) instead
    float fpx = fwidth(vObj.y), fk = 1.0 - smoothstep(0.006, 0.014, fpx); // pass 27: features are widened with the pixel size (below) and kept further out
    float h = vFace.x, cheer = smoothstep(0.2, 0.6, vFace.y) * step(0.25, fract(h * 29.0)), sadF = vFace.z, ooh = smoothstep(0.3, 0.7, vFace.w) * (1.0 - cheer) * step(0.4, fract(h * 47.0));
    float es = 0.027 + 0.009 * fract(h * 71.0), ey = 1.574 + 0.007 * (fract(h * 83.0) - 0.5), ew = 0.0105 + 0.0045 * fract(h * 97.0);
    float eh = 0.0055 + 0.0025 * fract(h * 13.0) + 0.002 * cheer + fpx * 0.5; ew += fpx * 0.5;
    float eye = (1.0 - smoothstep(eh, eh + 0.005, abs(vObj.y - ey))) * (1.0 - smoothstep(ew * 0.55, ew, abs(ex - es)));
    float bs = (fract(h * 59.0) - 0.5) * 0.3 + sadF * 0.45 - cheer * 0.15, by = ey + 0.019 + 0.004 * cheer + 0.003 * ooh - (ex - es) * bs;
    float bw = 0.0045 + 0.0025 * fract(h * 61.0) + fpx * 0.45;
    float brow = (1.0 - smoothstep(bw, bw + 0.004, abs(vObj.y - by))) * (1.0 - smoothstep(0.013, 0.021, abs(ex - es)));
    float mw = 0.015 + 0.009 * fract(h * 43.0) - 0.006 * ooh, smile = (fract(h * 37.0) * 0.35 - 0.08 + cheer * 0.25 - sadF * 0.55) * 14.0;
    float my = 1.517 + smile * ex * ex - 0.004 * cheer, mo = 0.0032 + 0.011 * cheer + 0.006 * ooh + fpx * 0.35;
    float mouth = (1.0 - smoothstep(mo, mo + 0.004, abs(vObj.y - my))) * (1.0 - smoothstep(mw * 0.7, mw, ex));
    float beardK = step(0.78, fract(h * 89.0)) * (0.55 + 0.45 * step(0.5, fract(h * 53.0)));
    float jaw = (1.0 - smoothstep(1.528, 1.545, vObj.y)) * smoothstep(0.012, 0.03, ex + 0.02 * (1.0 - smoothstep(1.5, 1.51, vObj.y))) * (1.0 - mouth);
    float glasses = step(0.92, fract(h * 101.0)) * (smoothstep(0.012, 0.016, length(vec2((ex - es) * 0.85, vObj.y - ey))) * (1.0 - smoothstep(0.016, 0.02, length(vec2((ex - es) * 0.85, vObj.y - ey)))) + (1.0 - smoothstep(0.002, 0.004, abs(vObj.y - ey - 0.004))) * (1.0 - smoothstep(0.012, 0.015, ex)));
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * min(vec3(1.0), 0.3 + 1.4 * vHairC), front * beardK * jaw * mix(0.45, 0.8, fk));
    float soft = (1.0 - smoothstep(0.008, 0.02, abs(vObj.y - 1.576))) * (1.0 - smoothstep(0.035, 0.055, ex)) * 0.22 + (1.0 - smoothstep(0.006, 0.016, abs(vObj.y - 1.518))) * (1.0 - smoothstep(0.012, 0.03, ex)) * 0.14;
    // pass 27: eyes with a light sclera round a dark iris (close up), brows in the fan's hair colour, lips a darker red-brown,
    // a shadow under the nose and the chin, a little colour on the cheeks; then the darkening above
    float iris = (1.0 - smoothstep(eh * 0.9, eh * 0.9 + 0.004, abs(vObj.y - ey))) * (1.0 - smoothstep(ew * 0.28, ew * 0.48 + fpx * 0.4, abs(ex - es)));
    float scl = eye * (1.0 - iris) * fk * (1.0 - smoothstep(0.004, 0.007, fpx));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.76, 0.72) * (0.55 + 0.45 * dot(diffuseColor.rgb, vec3(0.6))), front * scl * 0.75);
    diffuseColor.rgb = mix(diffuseColor.rgb, vHairC * 0.7 + 0.02, front * brow * fk * 0.7);
    float lips = (1.0 - smoothstep(mo + 0.003, mo + 0.008, abs(vObj.y - my))) * (1.0 - smoothstep(mw * 0.75, mw * 1.08, ex));
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.72, 0.42, 0.4), front * lips * 0.55);
    float nsh = (1.0 - smoothstep(0.003, 0.008 + fpx, abs(vObj.y - 1.536))) * (1.0 - smoothstep(0.01, 0.018, ex)) + (1.0 - smoothstep(1.496, 1.506, vObj.y)) * 0.6;
    float cheek = (1.0 - smoothstep(0.006, 0.02, abs(vObj.y - 1.548))) * (1.0 - smoothstep(0.01, 0.024, abs(ex - 0.045)));
    diffuseColor.rgb *= 1.0 - front * 0.22 * nsh; diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.08, 0.86, 0.82), front * cheek * 0.5);
    // pass 28 (critic round 12: near-crowd faces still blank at broadcast close-up scale, heads ~10-20 px): in the mid range, where the
    // fine features above have faded (fk -> 0), two dark eye dots and a mouth blob sized to >= ~1 px, so a face reads as a face
    float mid = smoothstep(0.004, 0.01, fpx) * (1.0 - smoothstep(0.035, 0.06, fpx)), er = max(0.0105, fpx * 0.85);
    float dotE = 1.0 - smoothstep(er * 0.6, er, length(vec2(ex - es, (vObj.y - ey) * 1.2)));
    float dotM = 1.0 - smoothstep(0.55, 1.0, length(vec2(ex / (mw + fpx * 0.6), (vObj.y - my) / max(0.0065, mo + fpx * 0.55))));
    diffuseColor.rgb *= 1.0 - front * mid * (1.0 - fk * 0.6) * (0.62 * dotE + 0.38 * dotM);
    soft *= 1.0 + 0.6 * (1.0 - mid);
    diffuseColor.rgb *= 1.0 - front * mix(soft, (0.72 * iris + 0.25 * eye * (1.0 - fk)) + 0.42 * brow + (0.45 + 0.35 * cheer) * mouth + 0.7 * glasses, fk) * mix(1.0, 0.9, scl);
    diffuseColor.rgb *= 0.8 + 0.2 * front;
  }
  if (vPartF < 0.5 && vObj.y > 0.74) { // pass 27: clothing detail on the near tier: team shirts get a trim (collar / V in the second colour)
    // and, per fan, a chest band, stripes or a sleeve cuff; neutral fans wear jackets (zip, darker collar, pocket line)
    float cs = fract(vFace.x * 131.0), ax = abs(vObj.x), fr = smoothstep(0.0, 0.05, vObj.z), neck = smoothstep(1.375, 1.395, vObj.y) * (1.0 - step(0.12, ax));
    vec3 trim = vScB;
    if (vTeam < 1.5) {
      float vneck = (1.0 - smoothstep(0.004, 0.012, abs(vObj.y - (1.42 - (0.06 - ax) * 0.9 * step(cs, 0.35))))) * (1.0 - step(0.06, ax)) * fr;
      float band = step(0.35, cs) * step(cs, 0.55) * (1.0 - smoothstep(0.0, 0.01, abs(vObj.y - 1.16) - 0.035)) * step(ax, 0.26);
      float strp = step(0.55, cs) * step(cs, 0.68) * step(0.5, fract(vObj.x * 11.0 + 0.25)) * step(ax, 0.24) * step(vObj.y, 1.37);
      float cuff = step(0.24, ax) * (1.0 - smoothstep(0.0, 0.008, abs(vObj.y - 1.1) - 0.012));
      diffuseColor.rgb = mix(diffuseColor.rgb, trim, clamp(max(max(neck * 0.85, vneck), max(band, max(strp, cuff * step(0.4, fract(vFace.x * 151.0))))), 0.0, 1.0));
    } else {
      float zip = (1.0 - smoothstep(0.003, 0.007, ax)) * fr * step(vObj.y, 1.42) * step(fract(vFace.x * 151.0), 0.6);
      float pocket = (1.0 - smoothstep(0.002, 0.006, abs(vObj.y - 0.93))) * step(0.04, ax) * step(ax, 0.13) * fr;
      diffuseColor.rgb *= 1.0 - 0.45 * zip - 0.3 * pocket - 0.3 * neck;
      diffuseColor.rgb += zip * 0.06;
    }
  }
  if (vPartF > 4.5) { // scarf stripes (team colours); pass 27: the beanie's folded band / stripes
    float st = vPartF > 6.5 ? step(1.585, vObj.y) * step(vObj.y, 1.617) + step(1.69, vObj.y) : vPartF > 5.5 ? step(0.5, fract(vObj.x * 4.0 + 0.25)) : step(0.5, fract(vObj.y * 14.0));
    diffuseColor.rgb = mix(diffuseColor.rgb, vScB, st);
  }`)
      .replace('#include <fog_fragment>', 'gl_FragColor.rgb = mix(gl_FragColor.rgb, uHazeCol, vHaze);\n#include <fog_fragment>');
  };
  return m;
}

const rndS = (() => { let s = 1357911; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
const SKINS = [0xf1c8a5, 0xe3b48c, 0xd9a577, 0xc28a62, 0xa36f4c, 0x7a4b32, 0x5a3624, 0xe8b98f, 0xf6d5c0, 0xb98058, 0x8d5a3b, 0x3f261a, 0xd4a07c, 0xc69a6d].map((c) => new THREE.Color(c));
const HAIRS = [0x15100c, 0x241810, 0x3b2716, 0x5a3b1e, 0x8a6a3a, 0xb59a6a, 0x6e6e6e, 0x111111].map((c) => new THREE.Color(c));
const NEUTRAL = [0x262b36, 0x3a3f4a, 0x59606c, 0x2c3e5a, 0x6b2f2f, 0x2d5b46, 0x4d3f66, 0x8a7a50, 0x161616, 0x7a4a24, 0x9aa0a8, 0x3d4f3a].map((c) => new THREE.Color(c));
// near LOD switch: a chunk goes hi when its figures are taller than this fraction of the frame height (per quality; low never)
const HI_FRAC = { high: 0.028, medium: 0.085, low: Infinity };

/**
 * pts: [{ w: Vector3 (feet), yaw, team 0|1|2, upper, depth 0..1 (front->back of its deck), stand: 'side'|'end'|'corner', side }]
 * groups: [[a0, a1, userData]] index ranges -> instanced batches (own bounding sphere: frustum culling per chunk)
 */
export function buildCrowd(parent, pts, groups) {
  const U = { uTime: { value: 0 }, uExcite: { value: 0.15 }, uWave: { value: 0 }, uJump0: { value: 0 }, uJump1: { value: 0 }, uRise: { value: 0 }, uSad0: { value: 0 }, uSad1: { value: 0 }, uHazeCol: { value: new THREE.Color(0x1b2338) }, uLight: { value: 0.6 }, uNearFx: { value: 1 },
    uClap: { value: 0 }, uBall: { value: new THREE.Vector3(0, 0, 0) }, uScA0: { value: new THREE.Color(0x2f66e0) }, uScB0: { value: new THREE.Color(0xc42a4a) }, uScA1: { value: new THREE.Color(0xf4f4f4) }, uScB1: { value: new THREE.Color(0x1a2a5a) } };
  const mat = material(U), matHi = materialHi(U);
  const N = pts.length;
  const info = new Float32Array(N * 4), fx = new Float32Array(N * 4), skin = new Float32Array(N * 3), hair = new Float32Array(N * 3), variant = new Uint8Array(N);
  const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
  const mats = new Float32Array(N * 16);
  pts.forEach((p, i) => {
    const kid = rndS() < 0.06, hs = kid ? 0.72 + rndS() * 0.1 : 0.92 + rndS() * 0.16, build = 0.9 + rndS() * 0.22;
    q.setFromAxisAngle(up, p.yaw); sc.set(build * hs, hs, build * hs); mtx.compose(p.w, q, sc); mtx.toArray(mats, i * 16);
    const r = rndS(); variant[i] = r < 0.46 ? 0 : r < 0.72 ? 1 : 2;
    // depth cues: the back of each deck is darker (roof / upper-deck shadow), the upper deck as a whole sits under the roof
    const shade = (p.upper ? 0.62 - 0.22 * p.depth : 1 - 0.3 * p.depth) * (p.stand === 'corner' ? 0.85 : 1) * (0.86 + rndS() * 0.2);
    const seated = p.stand === 'end' ? (rndS() < 0.12 ? 1 : 0) : (rndS() < 0.8 ? 1 : 0);
    info.set([rndS(), p.team, seated, shade], i * 4);
    // near LOD extras: scarf (team fans), scarf held over the head when it gets loud (a third of those), how much the head follows the ball
    const scarf = p.team !== 2 && rndS() < (p.stand === 'end' ? 0.42 : 0.3) ? 1 : 0; // pass 27: more scarves (0.34 / 0.2)
    fx.set([scarf, rndS(), scarf && rndS() < 0.4 ? 1 : 0, 0.55 + rndS() * 0.45], i * 4);
    p.shade = shade;
    c.copy(SKINS[(rndS() * SKINS.length) | 0]).multiplyScalar(shade * 0.9); c.toArray(skin, i * 3);
    c.copy(HAIRS[(rndS() * HAIRS.length) | 0]).multiplyScalar(0.9 + shade * 0.2); c.toArray(hair, i * 3);
  });
  // pass 23: a few more empty seats (single + small clusters by a position hash; the stand's own gaps stay): breaks up long full rows
  const h1 = (a, b, c) => { const x = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453; return x - Math.floor(x); };
  const empty = pts.map((p) => h1(Math.floor(p.w.x / 2.6), Math.floor(p.w.z / 2.6), Math.floor(p.w.y / 1.6)) < 0.06 || h1(p.w.x * 3.1, p.w.y * 1.7, p.w.z * 2.3) < 0.035);
  const geos = VARIANTS.map((v) => ({ full: figure(v, false), lite: figure(v, true), hi: figureHi(v) }));
  const A = (arr, n) => new THREE.InstancedBufferAttribute(arr, n);
  const batches = [];
  const mkBatch = (idx, kv, ud, upper, chunk) => {
    const n = idx.length, mI = new Float32Array(n * 16), iI = new Float32Array(n * 4), fI = new Float32Array(n * 4), hI = new Float32Array(n * 3), kI = new Float32Array(n * 3), sI = new Float32Array(n * 3);
    idx.forEach((i, j) => { mI.set(mats.subarray(i * 16, i * 16 + 16), j * 16); iI.set(info.subarray(i * 4, i * 4 + 4), j * 4); fI.set(fx.subarray(i * 4, i * 4 + 4), j * 4); hI.set(hair.subarray(i * 3, i * 3 + 3), j * 3); kI.set(skin.subarray(i * 3, i * 3 + 3), j * 3); });
    const attrs = { aInfo: A(iI, 4), aFx: A(fI, 4), aHair: A(hI, 3), aSkin: A(kI, 3), aShirt: A(sI, 3) };
    const full = geos[kv].full.clone(), lite = geos[kv].lite.clone(), hi = chunk ? geos[kv].hi.clone() : null;
    for (const g of [full, lite, hi]) if (g) for (const [nm, at] of Object.entries(attrs)) g.setAttribute(nm, at);
    const im = new THREE.InstancedMesh(full, mat, n); im.instanceMatrix.array.set(mI);
    const box = new THREE.Box3(); for (const i of idx) box.expandByPoint(pts[i].w); box.expandByScalar(2.2);
    im.boundingBox = box; im.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    im.userData = { ...ud, n, idx, full, lite, hi, chunk, crowd: true, upper, end: pts[idx[0]].stand === 'end', lod: 0 };
    parent.add(im); batches.push(im);
  };
  for (const [a0, a1, ud] of groups) {
    // lower tier: cut into chunks by angle round the pitch centre (along the stand), ~20 m each; upper tier: one batch per variant
    const lower = []; for (let i = a0; i < a1; i++) if (!pts[i].upper) lower.push([Math.atan2(pts[i].w.z, pts[i].w.x), i]);
    if (lower.length) {
      let lo = Infinity, hiA = -Infinity; // angular span (corner groups hold two corners on opposite ends: chunks still split them)
      const ref = lower[0][0]; for (const l of lower) { l[0] = ref + Math.atan2(Math.sin(l[0] - ref), Math.cos(l[0] - ref)); lo = Math.min(lo, l[0]); hiA = Math.max(hiA, l[0]); }
      const K = pts[lower[0][1]].stand === 'corner' ? 4 : 6;
      const chunks = Array.from({ length: K }, () => []);
      for (const [a, i] of lower) chunks[Math.min(K - 1, Math.floor((a - lo) / (hiA - lo + 1e-6) * K))].push(i);
      for (const ch of chunks) { if (!ch.length) continue; ch.sort((x, y) => x - y); // keep the shuffled order: quality presets cut the tail
        for (let kv = 0; kv < VARIANTS.length; kv++) { const idx = ch.filter((i) => variant[i] === kv && !empty[i]); if (idx.length) mkBatch(idx, kv, ud, false, true); } }
    }
    for (let kv = 0; kv < VARIANTS.length; kv++) {
      const idx = []; for (let i = a0; i < a1; i++) if (variant[i] === kv && pts[i].upper && !empty[i]) idx.push(i);
      if (idx.length) mkBatch(idx, kv, ud, true, false);
    }
  }
  // compile the near program with the rest (Players.prewarm renders every object once, visible or not): a first switch mid-match
  // would otherwise link a program on the spot (100-300 ms on Metal)
  { const g0 = batches.find((b) => b.userData.hi); if (g0) { const w = new THREE.InstancedMesh(g0.userData.hi, matHi, 1); w.visible = false; w.frustumCulled = false; w.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, -50, 0)); parent.add(w); } }
  let quality = 'high';
  const _v = new THREE.Vector3(), _fr = new THREE.Frustum(), _pm = new THREE.Matrix4();
  const api = {
    U, batches, count: N,
    /** shirt colours: c0 / c0b home primary / secondary, c1 away (also used at the ends: home end behind x < 0) */
    recolor(c0, c0b, c1, c1b) {
      const pal = [[c0, c0, c0b], [c1, c1, c1b || c1]];
      for (const b of batches) { const arr = b.geometry.attributes.aShirt.array;
        b.userData.idx.forEach((i, j) => { const p = pts[i];
          if (p.team === 2 || rndS() < 0.12) c.copy(NEUTRAL[(rndS() * NEUTRAL.length) | 0]).multiplyScalar(0.8 + rndS() * 0.35);
          else { c.copy(pal[p.team][(rndS() * 3) | 0]); const l = c.r * 0.3 + c.g * 0.59 + c.b * 0.11; c.lerp(_g.setScalar(l), 0.2); if (l > 0.7) c.multiplyScalar(0.7); c.multiplyScalar(0.66 + rndS() * 0.34); }
          c.multiplyScalar(p.shade); arr[j * 3] = c.r; arr[j * 3 + 1] = c.g; arr[j * 3 + 2] = c.b; });
        b.geometry.attributes.aShirt.needsUpdate = true; }
      // scarves: primary + secondary stripes; a one-colour kit gets a dark second stripe
      const scarf = (a, b, A0, B0) => { A0.copy(a).multiplyScalar(0.85); B0.copy(b || a); if (Math.abs(A0.r - B0.r) + Math.abs(A0.g - B0.g) + Math.abs(A0.b - B0.b) < 0.25) B0.setRGB(0.08, 0.1, 0.2); B0.multiplyScalar(0.85); };
      scarf(c0, c0b, U.uScA0.value, U.uScB0.value); scarf(c1, c1b, U.uScA1.value, U.uScB1.value);
    },
    /** density + LOD: High = full figures (lite only on the far upper tier of the ends), Medium = 72% density, full figures on the
     *  lower tier of the side / corner stands only, Low = 42% density, lite figures (no arms) everywhere. The near LOD (lower-tier
     *  chunks, update()) is used on High / Medium only. */
    setQuality(q) { quality = q; U.uNearFx.value = q === 'low' ? 0 : 1; const f = q === 'high' ? 1 : q === 'medium' ? 0.72 : 0.42;
      for (const b of batches) { const u = b.userData, lite = q === 'low' || (q === 'medium' && (u.upper || u.end)) || (q === 'high' && u.upper && u.end);
        u.base = lite ? u.lite : u.full; u.lod = 0; b.count = Math.floor(u.n * f); b.geometry = u.base; b.material = mat; } },
    _jump: [0, 0], _rise: 0, _sad: [0, 0],
    /** game events -> crowd. 'goal' (team scored), 'chance' (save / post / near miss), 'shot' */
    react(kind, team) {
      if (kind === 'goal' && (team === 0 || team === 1)) { api._jump[team] = 1; api._sad[1 - team] = 1; api._rise = 0; }
      else if (kind === 'chance') api._rise = Math.max(api._rise, 1);
      else if (kind === 'shot') api._rise = Math.max(api._rise, 0.55);
    },
    /** ball position (the near LOD's heads follow it) */
    setBall(x, y, z) { U.uBall.value.set(x, y, z); },
    /** per chunk: near figures when they are big on screen (hysteresis 15%) */
    lod(camera) {
      const thr = HI_FRAC[quality] ?? Infinity; let nHi = 0;
      if (!camera) return 0;
      const th = Math.tan((camera.fov * Math.PI) / 360) * 2;
      camera.updateMatrixWorld(); _fr.setFromProjectionMatrix(_pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      for (const b of batches) { const u = b.userData; if (!u.chunk) continue;
        let want = 0;
        if (thr < Infinity && b.visible && _fr.intersectsBox(b.boundingBox)) { const d = Math.max(1, u.boundingBoxDist = b.boundingBox.distanceToPoint(_v.copy(camera.position))); const fr = 1.7 / (d * th); want = fr > thr * (u.lod ? 0.85 : 1) && d > 0.5 ? 1 : 0; } // d <= 0.5: the camera stands in that chunk (the corner camera in the stand): far LOD. Pass 27: was d <= 9, so a camera close to the front rows (crowd close-ups, the touchline) drew the faceless far figures
        if (want !== u.lod) { u.lod = want; b.geometry = want ? u.hi : u.base; b.material = want ? matHi : mat; }
        nHi += want ? b.count : 0; }
      api.nHi = nHi; return nHi;
    },
    update(dt, t, excite, camera) {
      U.uTime.value = t; U.uExcite.value = excite; U.uWave.value = Math.max(0, Math.min(1, (excite - 0.35) * 1.6));
      // goal: the jump holds ~5 s then fades over ~3 s; a chance: up for ~1.4 s
      for (let k = 0; k < 2; k++) { const j = api._jump[k]; U.uJump0.value = k === 0 ? Math.min(1, j * 1.6) : U.uJump0.value; if (k === 1) U.uJump1.value = Math.min(1, j * 1.6); api._jump[k] = Math.max(0, j - dt * 0.2); api._sad[k] = Math.max(0, api._sad[k] - dt * 0.15); }
      U.uSad0.value = Math.min(1, api._sad[0] * 1.5); U.uSad1.value = Math.min(1, api._sad[1] * 1.5);
      U.uRise.value += (Math.min(1, api._rise * 1.8) - U.uRise.value) * Math.min(1, dt * 6); api._rise = Math.max(0, api._rise - dt * 0.7);
      if (camera) api.lod(camera);
    },
  };
  return api;
}
