import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildCrowd } from './crowd.js';

const ROWS = 16, ROW_D = 0.9, ROW_H = 0.6;
const SPONSORS = ['QUILLON', 'ZANTHE MOTORS', 'PELAGIC AIR', 'HELVARA', 'BRIGHTMOOR FOODS', 'TAVIAN ENERGY', 'KORVEX', 'NIMBUS TELECOM'];
const _white = new THREE.Color(1, 1, 1);
const rnd = (() => { let s = 987654321; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();

function adTexture() {
  // LED perimeter board strip: 8 ads at 256x128 px each; text is measured and shrunk to fit its panel (long names used to run
  // into the next panel: "HELVARABRIGHTMOOR FOO"), faint LED scanlines + a soft highlight band
  const cv = document.createElement('canvas'); cv.width = 2048; cv.height = 128; const g = cv.getContext('2d');
  const pal = [['#0b2a6b', '#ffffff'], ['#d4202a', '#ffffff'], ['#111111', '#ffd23f'], ['#0d7a4a', '#ffffff'], ['#6a1b9a', '#ffe6ff'], ['#ff8a00', '#111111'], ['#12a5c9', '#ffffff'], ['#222b3a', '#7fe0ff']];
  const w = cv.width / SPONSORS.length;
  SPONSORS.forEach((s, i) => {
    const x0 = i * w, gr = g.createLinearGradient(0, 0, 0, 128); gr.addColorStop(0, pal[i][0]); gr.addColorStop(1, shade(pal[i][0], -0.35));
    g.fillStyle = gr; g.fillRect(x0, 0, w, 128);
    g.fillStyle = pal[i][1]; g.textAlign = 'center'; g.textBaseline = 'middle';
    let fs = 64; g.font = `italic 800 ${fs}px "Segoe UI", Arial, sans-serif`;
    const tw = g.measureText(s).width; if (tw > w - 26) { fs = Math.floor(fs * (w - 26) / tw); g.font = `italic 800 ${fs}px "Segoe UI", Arial, sans-serif`; }
    g.fillText(s, x0 + w / 2, 68);
    g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(x0, 0, w, 10);
    g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillRect(x0, 0, 3, 128);
  });
  g.fillStyle = 'rgba(0,0,0,0.16)'; for (let y = 0; y < 128; y += 3) g.fillRect(0, y, cv.width, 1);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.anisotropy = 16; return t;
}
function shade(hex, k) { const c = new THREE.Color(hex); c.multiplyScalar(1 + k); return '#' + c.getHexString(); }

function skyTexture() {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 512; const g = cv.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 512); gr.addColorStop(0, '#02040a'); gr.addColorStop(0.55, '#0a1226'); gr.addColorStop(0.8, '#1a2540'); gr.addColorStop(1, '#2a3555');
  g.fillStyle = gr; g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(255,255,255,${0.2 + rnd() * 0.6})`; g.fillRect(rnd() * 512, rnd() * 300, 1 + (rnd() > 0.9), 1 + (rnd() > 0.9)); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}


// pass 25: procedural fan-made textures (no real brands / crests): a 4x4 atlas of flags / placards in the two teams' colours (stripes,
// halves, sash, checks, a number, a short made-up chant) + neutral ones, and a strip of hanging banners with fictional slogans.
// Redrawn when the kits are known (setKit). Mipmapped + anisotropic, so text and stripes fade into flat colour with distance (no shimmer).
const CHANTS = ['VAMOS', 'ALLEZ', 'OLE OLE', 'COME ON', 'NO SURRENDER', 'TOGETHER'];
const SLOGANS = ['ONE CLUB  ·  ONE CITY', 'SING TILL THE END', 'HOME END  ·  SINCE 1899', 'HEART OF THE STAND', 'WE ARE THE 12TH', 'FOREVER LOUD'];
function fanAtlas(cv, A, A2, B, B2) {
  const g = cv.getContext('2d'), C = 128, css = (c) => '#' + c.getHexString();
  const pal = [[css(A), css(A2)], [css(B), css(B2)]];
  for (const pp of pal) if (pp[0] === pp[1]) pp[1] = new THREE.Color(pp[0]).getHSL({}).l > 0.5 ? '#14204a' : '#f2f2f2'; // one-colour kit: a contrast second colour
  const text = (t, x, y, w, col, size) => { g.fillStyle = col; g.textAlign = 'center'; g.textBaseline = 'middle'; let fs = size; g.font = `900 ${fs}px "Arial Black", Arial, sans-serif`; const tw = g.measureText(t).width; if (tw > w) { fs = Math.floor(fs * w / tw); g.font = `900 ${fs}px "Arial Black", Arial, sans-serif`; } g.fillText(t, x, y); };
  for (let i = 0; i < 16; i++) {
    const cx = (i % 4) * C, cy = (3 - Math.floor(i / 4)) * C; // cell i: column i % 4, row i / 4 counted from the BOTTOM (texture v up)
    g.save(); g.beginPath(); g.rect(cx, cy, C, C); g.clip();
    const team = i < 6 ? 0 : i < 12 ? 1 : -1, d = i < 12 ? i % 6 : i - 12, [p0, p1] = team >= 0 ? pal[team] : [['#ffd23f', '#1d1d1d'], ['#ff8a00', '#ffffff'], ['#2d5b46', '#f4f4f4']][d % 3];
    g.fillStyle = p0; g.fillRect(cx, cy, C, C);
    if (team < 0 && i === 15) { g.fillStyle = '#3a3d44'; g.fillRect(cx, cy, C, C); g.restore(); continue; } // poles / sticks
    g.fillStyle = p1;
    if (d === 0) { g.fillRect(cx, cy + C / 3, C, C / 3); }
    else if (d === 1) { g.fillRect(cx + C / 2, cy, C / 2, C); }
    else if (d === 2) { g.beginPath(); g.moveTo(cx, cy + C * 0.75); g.lineTo(cx + C * 0.25, cy + C); g.lineTo(cx + C, cy + C * 0.25); g.lineTo(cx + C * 0.75, cy); g.closePath(); g.fill(); }
    else if (d === 3) { text(String([12, 7, 9, 10][i % 4]), cx + C / 2, cy + C / 2 + 4, C * 0.8, p1, 92); }
    else if (d === 4) { g.fillStyle = p1; g.fillRect(cx, cy, C, C); text(CHANTS[(i + team) % CHANTS.length], cx + C / 2, cy + C / 2, C * 0.9, p0, 40); g.fillStyle = p0; g.fillRect(cx, cy + C - 12, C, 12); g.fillRect(cx, cy, C, 12); }
    else { for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) if ((a + b) % 2) g.fillRect(cx + a * C / 4, cy + b * C / 4, C / 4, C / 4); }
    g.restore();
  }
}
function bannerStrip(cv, A, A2, B, B2) {
  const g = cv.getContext('2d'), W = cv.width, H = cv.height / 8, css = (c) => '#' + c.getHexString();
  for (let i = 0; i < 8; i++) {
    const y = (7 - i) * H, [p0, p1] = i % 2 ? [css(B), css(B2)] : [css(A), css(A2)], q1 = p0 === p1 ? (new THREE.Color(p0).getHSL({}).l > 0.5 ? '#14204a' : '#f2f2f2') : p1;
    g.fillStyle = p0; g.fillRect(0, y, W, H); g.fillStyle = q1; g.fillRect(0, y, W, 8); g.fillRect(0, y + H - 8, W, 8);
    for (let k = 0; k < 6; k++) g.fillRect(k < 3 ? 14 + k * 18 : W - 24 - (k - 3) * 18, y + 14, 8, H - 28); // stripes at the ends
    g.fillStyle = q1; g.textAlign = 'center'; g.textBaseline = 'middle'; let fs = Math.floor(H * 0.62); g.font = `italic 900 ${fs}px "Arial Black", Arial, sans-serif`;
    const t = SLOGANS[i % SLOGANS.length], tw = g.measureText(t).width; if (tw > W - 150) { fs = Math.floor(fs * (W - 150) / tw); g.font = `italic 900 ${fs}px "Arial Black", Arial, sans-serif`; }
    g.fillText(t, W / 2, y + H / 2 + 2);
  }
}
/** atlas cell (0..15) -> map uv; aCell attribute per instance, poles / sticks (uv -1) use the grey cell 15 */
const CELL_UV = `#include <uv_vertex>
#ifdef USE_MAP
  vMapUv = uv.x < -0.5 ? vec2(0.97, 0.97) : vec2((mod(aCell, 4.0) + clamp(vMapUv.x, 0.02, 0.98)) * 0.25, (floor(aCell / 4.0) + clamp(vMapUv.y, 0.02, 0.98)) * 0.25);
#endif`;

export const TOWERS = [[-100, 52, -76], [100, 52, -76], [-100, 52, 76], [100, 52, 76]];
const LOW = { rows: 16, rd: 0.9, rh: 0.6 }, UP = { rows: 12, rd: 0.9, rh: 0.7, u0: 18, h0: 12 };
const CAM_U = 16; // camera platform: in the concourse between decks (z = off + CAM_U, y = 12)
export const CAMERA_PLATFORM = { z: 41 + CAM_U, y: UP.h0 };

function glowTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,244,220,1)'); gr.addColorStop(0.15, 'rgba(255,236,200,0.55)'); gr.addColorStop(0.5, 'rgba(255,225,180,0.12)'); gr.addColorStop(1, 'rgba(255,220,170,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128); const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export function buildStadium(scene, renderer) {
  const group = new THREE.Group(); scene.add(group);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(400, 32, 16), new THREE.MeshBasicMaterial({ map: skyTexture(), side: THREE.BackSide, fog: false, depthWrite: false, color: 0x6a7080 }));
  group.add(sky);

  // ---- double-deck stands. Local frame: along x, distance u from touchline, height h.
  const concrete = new THREE.MeshStandardMaterial({ color: 0x2f343d, roughness: 0.95 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x14171d, roughness: 0.7, metalness: 0.3 });
  const lowerRows = [], upperRows = [];
  for (let i = 0; i < LOW.rows; i++) lowerRows.push({ u: i * LOW.rd + LOW.rd * 0.5, h: LOW.rh * (i + 1) });
  for (let j = 0; j < UP.rows; j++) upperRows.push({ u: UP.u0 + j * UP.rd + UP.rd * 0.5, h: UP.h0 + UP.rh * (j + 1) });
  const lowTop = LOW.rh * LOW.rows, lowEnd = LOW.rd * LOW.rows, upEnd = UP.u0 + UP.rd * UP.rows, upTop = UP.h0 + UP.rh * UP.rows;
  const standGeo = (len) => {
    const sh = new THREE.Shape(); sh.moveTo(0, 0); sh.lineTo(0, LOW.rh);
    for (let i = 0; i < LOW.rows; i++) { sh.lineTo(i * LOW.rd + LOW.rd, LOW.rh * (i + 1)); if (i < LOW.rows - 1) sh.lineTo(i * LOW.rd + LOW.rd, LOW.rh * (i + 2)); }
    sh.lineTo(UP.u0, lowTop); sh.lineTo(UP.u0, UP.h0 + UP.rh);
    for (let j = 0; j < UP.rows; j++) { sh.lineTo(UP.u0 + j * UP.rd + UP.rd, UP.h0 + UP.rh * (j + 1)); if (j < UP.rows - 1) sh.lineTo(UP.u0 + j * UP.rd + UP.rd, UP.h0 + UP.rh * (j + 2)); }
    sh.lineTo(upEnd, upTop + 4); sh.lineTo(upEnd + 0.5, upTop + 4); sh.lineTo(upEnd + 0.5, 0); sh.lineTo(0, 0);
    const g = new THREE.ExtrudeGeometry(sh, { depth: len, bevelEnabled: false });
    g.translate(0, 0, -len / 2); g.rotateY(-Math.PI / 2);
    return g;
  };
  const defs = [
    { len: 121, off: 41, rot: 0 }, { len: 121, off: 41, rot: Math.PI },
    { len: 142, off: 60.5, rot: Math.PI / 2 }, { len: 142, off: 60.5, rot: -Math.PI / 2 },
  ];
  const toWorld = (d, a, u, h) => { const c = Math.cos(d.rot), s = Math.sin(d.rot), lz = d.off + u; return new THREE.Vector3(a * c + lz * s, h, -a * s + lz * c); };
  for (const d of defs) {
    const pivot = new THREE.Group(); pivot.rotation.y = d.rot; group.add(pivot); pivot.userData.side = defs.indexOf(d);
    const m = new THREE.Mesh(standGeo(d.len), concrete); m.position.z = d.off; m.receiveShadow = true; pivot.add(m);
    // roof: tilted dark slab over the upper deck + front lip
    const roof = new THREE.Mesh(new THREE.BoxGeometry(d.len + 2, 0.5, 15), roofMat); roof.position.set(0, upTop + 4.5, d.off + upEnd - 5.5); roof.rotation.x = 0.12; pivot.add(roof);
    const lip = new THREE.Mesh(new THREE.BoxGeometry(d.len + 2, 1.2, 0.4), new THREE.MeshStandardMaterial({ color: 0x20242c, roughness: 0.6 })); lip.position.set(0, upTop + 4.2, d.off + UP.u0 - 1); pivot.add(lip);
    for (let k = -3; k <= 3; k++) { const col = new THREE.Mesh(new THREE.BoxGeometry(0.5, upTop + 4, 0.5), roofMat); col.position.set(k * d.len / 6.4, (upTop + 4) / 2, d.off + upEnd + 0.3); pivot.add(col); }
  }

  // ---- crowd (instanced; vertex shader bounce)
  const crowdU = { uTime: { value: 0 }, uExcite: { value: 0.15 }, uWave: { value: 0 } };
  const patch = (mat) => {
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = crowdU.uTime; sh.uniforms.uExcite = crowdU.uExcite; sh.uniforms.uWave = crowdU.uWave;
      sh.vertexShader = 'attribute float aPhase; uniform float uTime; uniform float uExcite; uniform float uWave;\n' + sh.vertexShader.replace('#include <begin_vertex>',
        `#include <begin_vertex>
         float ph = aPhase * 6.2831;
         float jump = max(0.0, sin(uTime * (5.0 + aPhase * 5.0) + ph)) * uExcite * 0.3;
         float wv = max(0.0, sin(uTime * 2.6 - (instanceMatrix[3].x + instanceMatrix[3].z) * 0.14)) * uWave;
         transformed.y += jump + wv * 0.38 + sin(uTime * 1.3 + ph) * 0.015;
         transformed.x += sin(uTime * 2.0 + ph * 3.0) * 0.025 * (0.5 + uExcite * 3.0);
         transformed.z += sin(uTime * 1.7 + ph * 2.0) * 0.02;`);
    };
    return mat;
  };
  // pass 21: spectators are built by crowd.js (instanced 3D figures with arms, seated / standing, event reactions). Placement here:
  // irregular (jitter, empty seats in clusters as well as singles), home fans behind the -x goal, away fans behind +x, mixed sides.
  const pts = [];
  const hash2 = (a, b) => { const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return x - Math.floor(x); };
  const teamAt = (x, stand) => {
    const homeP = stand === 'end' ? (x < 0 ? 0.93 : 0.07) : x < -30 ? 0.82 : x > 30 ? 0.2 : 0.62 - x / 120;
    return rnd() < (stand === 'end' ? 0.94 : 0.82) ? (rnd() < homeP ? 0 : 1) : 2;
  };
  const place = (d, rows, upper, si) => {
    const sp = 0.52, n = Math.floor(d.len / sp), stand = si >= 2 ? 'end' : 'side';
    rows.forEach((row, ri) => {
      for (let i = 0; i < n; i++) {
        if (rnd() < 0.05 || hash2(si * 7 + Math.floor(ri / 2) + (upper ? 50 : 0), Math.floor((i + ri * 3) / 4)) < 0.05) continue; // single empty seats + small empty patches (staggered, so they never line up into rectangles)
        const a = -d.len / 2 + (i + 0.5) * (d.len / n) + (rnd() - 0.5) * 0.16;
        const w = toWorld(d, a, row.u - 0.05 + (rnd() - 0.5) * 0.12, row.h);
        pts.push({ w, yaw: Math.atan2(-w.x * 0.3, -w.z) + (rnd() - 0.5) * 0.6, team: teamAt(w.x, stand), upper, depth: ri / (rows.length - 1), stand });
      }
    });
  };
  const standRanges = []; // one instanced batch per stand (own bounding sphere => the stand behind the camera is frustum-culled)
  defs.forEach((d, si) => {
    const a0 = pts.length; place(d, lowerRows, false, si); place(d, upperRows, true, si);
    for (let i = pts.length - 1; i > a0; i--) { const j = a0 + ((rnd() * (i - a0 + 1)) | 0); [pts[i], pts[j]] = [pts[j], pts[i]]; } // shuffled: quality presets cut the tail => even thinning
    standRanges.push([a0, pts.length]);
  });
  const colA = new THREE.Color(0x2f66e0), colA2 = new THREE.Color(0xc42a4a), colB = new THREE.Color(0xf4f4f4), colB2 = new THREE.Color(0xf4f4f4);

  const cornerRanges = [];
  // ---- corner infill: the four stands are straight blocks, so each corner showed the bare end wall of the side stand and a black void
  // up to the roof. A quarter-turn sweep (lathe) of the same terrace profile around the corner pivot closes it, with a matching roof
  // sector and a (thinner, neutral-coloured) crowd. The two corners on a long stand's side hide with that stand (hideNear).
  {
    const prof = [new THREE.Vector2(0.01, 0), new THREE.Vector2(0.01, LOW.rh)];
    for (let i = 0; i < LOW.rows; i++) { prof.push(new THREE.Vector2((i + 1) * LOW.rd, LOW.rh * (i + 1))); if (i < LOW.rows - 1) prof.push(new THREE.Vector2((i + 1) * LOW.rd, LOW.rh * (i + 2))); }
    prof.push(new THREE.Vector2(UP.u0, lowTop), new THREE.Vector2(UP.u0, UP.h0 + UP.rh));
    for (let j = 0; j < UP.rows; j++) { prof.push(new THREE.Vector2(UP.u0 + (j + 1) * UP.rd, UP.h0 + UP.rh * (j + 1))); if (j < UP.rows - 1) prof.push(new THREE.Vector2(UP.u0 + (j + 1) * UP.rd, UP.h0 + UP.rh * (j + 2))); }
    prof.push(new THREE.Vector2(upEnd, upTop + 4), new THREE.Vector2(upEnd + 0.5, upTop + 4), new THREE.Vector2(upEnd + 0.5, 0));
    const cMat = concrete.clone(); cMat.side = THREE.DoubleSide; const cornerStart = pts.length;
    const roofRing = new THREE.RingGeometry(UP.u0 - 1, upEnd + 1, 24, 1, 0, Math.PI / 2); roofRing.rotateX(-Math.PI / 2);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const phi0 = sx > 0 ? (sz > 0 ? 0 : Math.PI / 2) : (sz < 0 ? Math.PI : Math.PI * 1.5);
      const px = sx * 60.5, pz = sz * 41, side = sz > 0 ? 0 : 1;
      const m = new THREE.Mesh(new THREE.LatheGeometry(prof, 18, phi0, Math.PI / 2), cMat); m.position.set(px, 0, pz); m.receiveShadow = true; m.userData.side = side; group.add(m);
      const r = new THREE.Mesh(roofRing.clone(), roofMat); r.material = roofMat; r.position.set(px, upTop + 4.6, pz);
      r.rotation.y = phi0 - Math.PI / 2; r.userData.side = side; group.add(r); // RingGeometry theta runs from +x toward -z after the X rotation
      [...lowerRows, ...upperRows].forEach((row, ri) => { const n = Math.floor(row.u * Math.PI / 2 / 0.62), up = row.h > UP.h0;
        for (let i = 0; i < n; i++) { if (rnd() < 0.16) continue; const ph = phi0 + (i + 0.5) / n * Math.PI / 2 + (rnd() - 0.5) * 0.01, w = new THREE.Vector3(px + row.u * Math.sin(ph), row.h, pz + row.u * Math.cos(ph));
          pts.push({ w, yaw: Math.atan2(-w.x * 0.3, -w.z) + (rnd() - 0.5) * 0.6, team: teamAt(w.x, 'side'), upper: up, depth: up ? (ri - LOW.rows) / (UP.rows - 1) : ri / (LOW.rows - 1), stand: 'corner', side }); } });
    }
    // corner crowd sorted into two ranges (side 0 / 1: hidden with the long stand on its side), shuffled within each
    const P = pts.splice(cornerStart).map((p) => [p, rnd()]).sort((a, b) => a[0].side - b[0].side || a[1] - b[1]).map((x) => x[0]); pts.push(...P);
    const k = cornerStart + Math.max(0, P.findIndex((p) => p.side === 1));
    cornerRanges.push([cornerStart, k, { side: 0 }], [k, pts.length, { side: 1 }]);
  }
  const N = pts.length, mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const crowd = buildCrowd(group, pts, [...standRanges.map(([a0, a1], i) => [a0, a1, { side: i }]), ...cornerRanges]);
  const recolor = () => crowd.recolor(colA, colA2, colB, colB2);
  recolor();

  // ---- seat rows (dark seat strips on every tread)
  { const seatL = new THREE.MeshStandardMaterial({ color: 0x1d2b48, roughness: 0.8 }), seatU = new THREE.MeshStandardMaterial({ color: 0x151b2c, roughness: 0.8 });
    for (const d of defs) { const pivot = new THREE.Group(); pivot.rotation.y = d.rot; group.add(pivot); pivot.userData.side = defs.indexOf(d);
      for (const [rows, mat] of [[lowerRows, seatL], [upperRows, seatU]]) for (const r of rows) { const m = new THREE.Mesh(new THREE.BoxGeometry(d.len, 0.07, 0.42), mat); m.position.set(0, r.h + 0.03, d.off + r.u - 0.12); pivot.add(m); } } }
  // ---- flags & scarves on poles (team colours), waving
  const flagG = mergeGeometries([(() => { const g = new THREE.BoxGeometry(0.025, 1.1, 0.025).translate(0, 0.55, 0); g.attributes.uv.array.fill(-1); return g; })(), new THREE.PlaneGeometry(0.62, 0.38, 6, 1).translate(0.33, 1.0, 0)]);
  const atlasCv = document.createElement('canvas'); atlasCv.width = atlasCv.height = 512; const bannerCv = document.createElement('canvas'); bannerCv.width = 1024; bannerCv.height = 1024;
  const atlasTex = new THREE.CanvasTexture(atlasCv), bannerTex = new THREE.CanvasTexture(bannerCv);
  for (const t of [atlasTex, bannerTex]) { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; }
  const flagMat = patch(new THREE.MeshStandardMaterial({ roughness: 0.8, side: THREE.DoubleSide, map: atlasTex }));
  const flagOnB = flagMat.onBeforeCompile; flagMat.onBeforeCompile = (sh) => { flagOnB(sh); sh.vertexShader = 'attribute float aCell;\n' + sh.vertexShader.replace('#include <uv_vertex>', CELL_UV); sh.vertexShader = sh.vertexShader.replace('transformed.z += sin(uTime * 1.7 + ph * 2.0) * 0.02;', 'transformed.z += sin(uTime * 5.0 + position.x * 9.0 + ph * 6.0) * 0.07 * max(position.x, 0.0) * (1.0 + uExcite * 2.0);'); };
  const flagMeshes = [];
  standRanges.forEach(([a0, a1], side) => {
    const flagPts = pts.slice(a0, a1).filter((p, i) => !p.upper && i % 9 === 0).slice(0, 175);
    const flags = new THREE.InstancedMesh(flagG.clone(), flagMat, flagPts.length); const fph = new Float32Array(flagPts.length), fcell = new Float32Array(flagPts.length);
    flagPts.forEach((p, i) => { q.setFromAxisAngle(up, p.yaw + (rnd() - 0.5) * 0.6); sc.setScalar(0.8 + rnd() * 0.5); mtx.compose(new THREE.Vector3(p.w.x, p.w.y + 0.7, p.w.z), q, sc); flags.setMatrixAt(i, mtx); fph[i] = rnd(); flags.setColorAt(i, _white); fcell[i] = p.team === 0 ? Math.floor(rnd() * 6) : p.team === 1 ? 6 + Math.floor(rnd() * 6) : 12 + Math.floor(rnd() * 3); });
    flags.geometry.setAttribute('aPhase', new THREE.InstancedBufferAttribute(fph, 1)); flags.geometry.setAttribute('aCell', new THREE.InstancedBufferAttribute(fcell, 1)); flags.frustumCulled = false; flags.userData.side = side; group.add(flags); flagMeshes.push(flags);
  });
  // pass 25: placards held up over the heads (a card on a stick, atlas designs: numbers, chants, colours), bobbing with the noise
  const stick = (g) => { g.attributes.uv.array.fill(-1); return g; };
  { const cardG = mergeGeometries([stick(new THREE.BoxGeometry(0.02, 0.5, 0.02).translate(0, 0.25, 0)), new THREE.PlaneGeometry(0.56, 0.4, 1, 1).translate(0.0, 0.62, 0.012)]);
    const cardMat = patch(new THREE.MeshStandardMaterial({ roughness: 0.7, side: THREE.DoubleSide, map: atlasTex }));
    const cOnB = cardMat.onBeforeCompile; cardMat.onBeforeCompile = (sh) => { cOnB(sh); sh.vertexShader = 'attribute float aCell;\n' + sh.vertexShader.replace('#include <uv_vertex>', CELL_UV); };
    standRanges.forEach(([a0, a1], side) => {
      const cp = pts.slice(a0, a1).filter((p, i) => !p.upper && p.team !== 2 && i % 23 === 5).slice(0, 110); if (!cp.length) return;
      const cards = new THREE.InstancedMesh(cardG, cardMat, cp.length), cph = new Float32Array(cp.length), cc = new Float32Array(cp.length);
      cp.forEach((p, i) => { q.setFromAxisAngle(up, p.yaw + (rnd() - 0.5) * 0.4); sc.setScalar(0.9 + rnd() * 0.25); mtx.compose(new THREE.Vector3(p.w.x, p.w.y + (p.stand === 'end' ? 1.25 : 0.85), p.w.z), q, sc); cards.setMatrixAt(i, mtx); cph[i] = rnd(); cc[i] = (p.team === 0 ? 0 : 6) + [3, 4, 3, 4, 0, 1][Math.floor(rnd() * 6)]; });
      cards.geometry.setAttribute('aPhase', new THREE.InstancedBufferAttribute(cph, 1)); cards.geometry.setAttribute('aCell', new THREE.InstancedBufferAttribute(cc, 1));
      cards.frustumCulled = false; cards.userData.side = side; group.add(cards); flagMeshes.push(cards);
    }); }
  // pass 25: hanging banners on the upper-deck fascia (fictional slogans, team colours), 3 per stand
  { const banMat = new THREE.MeshStandardMaterial({ map: bannerTex, roughness: 0.85, side: THREE.DoubleSide });
    defs.forEach((d, si) => { const pivot = group.children.find((o) => o.userData.side === si && o.isGroup && o.rotation.y === d.rot); if (!pivot) return;
      for (let k = 0; k < 3; k++) { const w = 9 + rnd() * 3, row = (si * 3 + k) % 8, g2 = new THREE.PlaneGeometry(w, 1.25, 8, 1); const uv = g2.attributes.uv; for (let v = 0; v < uv.count; v++) uv.setY(v, (row + 0.04 + uv.getY(v) * 0.92) / 8);
        const pa = g2.attributes.position; for (let v = 0; v < pa.count; v++) pa.setZ(v, Math.sin(pa.getX(v) * 1.3 + k) * 0.05); // a little sag / ripple
        const m = new THREE.Mesh(g2, banMat); m.position.set((k - 1) * d.len * 0.3 + (rnd() - 0.5) * 6, LOW.rh * LOW.rows + 1.35, d.off + UP.u0 - 0.08); m.rotation.y = Math.PI; m.userData.banner = true; pivot.add(m); flagMeshes.push(m); } }); }
  const redrawFans = () => { fanAtlas(atlasCv, colA, colA2, colB, colB2); bannerStrip(bannerCv, colA, colA2, colB, colB2); atlasTex.needsUpdate = true; bannerTex.needsUpdate = true; };
  redrawFans();

  // ---- advertising boards
  const adTex = adTexture(), adTexs = [];
  const board = (len, x, z, ry, side) => {
    const t = adTex.clone(); t.needsUpdate = true; t.repeat.set(len / 36, 1); adTexs.push(t);
    const m = new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.75, roughness: 0.5 });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.9), m); mesh.position.set(x, 0.5, z); mesh.rotation.y = ry; group.add(mesh); mesh.userData.side = side;
    const back = new THREE.Mesh(new THREE.BoxGeometry(len, 0.9, 0.1), new THREE.MeshStandardMaterial({ color: 0x111418, roughness: 0.8 }));
    back.position.set(x, 0.5, z); back.rotation.y = ry; back.translateZ(-0.07); group.add(back); back.userData.side = side;
  };
  board(112, 0, 37.5, Math.PI, 0); board(112, 0, -37.5, 0, 1); board(78, 56, 0, -Math.PI / 2); board(78, -56, 0, Math.PI / 2);

  // ---- floodlight towers: lamps + glow sprites + faint light shafts + 4 shadowless base spots
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x4a4f58, roughness: 0.6, metalness: 0.5 });
  const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.96, 0.85).multiplyScalar(6), fog: false });
  const glowTex = glowTexture();
  const shaftMat = new THREE.MeshBasicMaterial({ color: 0xfff0d0, transparent: true, opacity: 0.0035, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
  for (const [x, y, z] of TOWERS) {
    const sx = Math.sign(x), sz = Math.sign(z);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 1.1, y - 2, 10), poleMat); pole.position.set(x, (y - 2) / 2, z); group.add(pole);
    const head = new THREE.Group(); head.position.set(x, y + 1, z); group.add(head);
    head.add(new THREE.Mesh(new THREE.BoxGeometry(13, 8, 0.7), new THREE.MeshStandardMaterial({ color: 0x15181d, roughness: 0.7 })));
    for (let i = 0; i < 7; i++) for (let j = 0; j < 4; j++) { const l = new THREE.Mesh(new THREE.CircleGeometry(0.75, 12), lampMat); l.position.set(-5.4 + i * 1.8, -2.5 + j * 1.7, 0.4); head.add(l); }
    head.lookAt(-sx * 10, 0, -sz * 8);
    const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffeccc, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    spr.scale.set(46, 46, 1); spr.position.set(x - sx * 3, y + 1, z - sz * 3); group.add(spr);
    // shaft cone from lamp head toward the pitch
    const tx = -sx * 12, tz = -sz * 9, len = Math.hypot(x - tx, y, z - tz);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(18, len, 24, 1, true), shaftMat);
    cone.position.set((x + tx) / 2, y / 2, (z + tz) / 2); cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(x - tx, y, z - tz).normalize()); group.add(cone);
    const sp = new THREE.SpotLight(0xfff0d8, 0.55, 0, 0.9, 1.0, 0); sp.position.set(x, y, z); sp.target.position.set(-sx * 12, 0, -sz * 9);
    scene.add(sp, sp.target);
  }

  const api = {
    group, crowdU, crowd, count: N,
    setPreset(p) { sky.material.color.set(p.sky); roofMat.color.set(p.roof); roofMat.visible=!p.open; concrete.color.set(p.concrete); if(scene.fog) scene.fog.color.set(p.sky).multiplyScalar(0.18); },
    update(dt, t) { // LED boards: rotate to the next ad every 8 s with a quick 0.45 s slide (all boards in sync, like a real LED ring)
      const cyc = t / 8, k = Math.floor(cyc), f = Math.min(1, (cyc - k) * 8 / 0.45), e = f * f * (3 - 2 * f), off = ((k + e) / SPONSORS.length) % 1;
      for (const tx of adTexs) tx.offset.x = off;
      crowdU.uTime.value = t; crowdU.uExcite.value += (api._target - crowdU.uExcite.value) * Math.min(1, dt * 1.5); crowdU.uWave.value = Math.max(0, Math.min(1, (crowdU.uExcite.value - 0.35) * 1.6)); api._target = Math.max(0.12, api._target - dt * 0.12);
      crowd.update(dt, t, crowdU.uExcite.value, scene.userData.playerCamera); },
    _target: 0.15,
    excite(v) { api._target = Math.max(api._target, v); },
    /** ball position: the near-LOD crowd's heads follow it */
    setBall(x, y, z) { crowd.setBall(x, y, z); },
    /** game events -> crowd reactions: 'goal' (team = scoring side: its fans jump, arms up; the others slump), 'chance', 'shot' */
    react(kind, team) { crowd.react(kind, team); if (kind === 'chance') api.excite(0.5); },
    setKit(c0, c1, c1b, c0b) { colA.set(c0); colA2.set(c1b || c0); colB.set(c1); colB2.set(c0b || c1); recolor(); redrawFans(); },
    setQuality(q) { crowd.setQuality(q); api._q = q; api._hid = -2; api.hideNear(-1); },
    /** Broadcast camera sits in one long stand: hide that stand (deck, seats, crowd, flags, its ad board) so its front rows and the
     *  back of the boards never poke into the bottom of the frame. side: 0 = +z stand, 1 = -z stand, -1 = show everything. */
    hideNear(side) { if (side === api._hid) return; api._hid = side; for (const o of group.children) if (o.userData.side !== undefined) o.visible = o.userData.side !== side && !(flagMeshes.includes(o) && api._q === 'low');
      for (const m of flagMeshes) if (m.userData.banner) m.visible = api._q !== 'low'; }, // banners hang in the stand pivots (hidden with them)
  };
  return api;
}
