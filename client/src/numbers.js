import * as THREE from 'three';

const texCache = new Map();
/** Canvas decal texture: shirt number (+ small surname on the back). */
export function numberTexture(num, name, color, outline, withName) {
  const key = [num, name, color, outline, withName].join('|'); if (texCache.has(key)) return texCache.get(key);
  // pass 22: 2x resolution (the name was soft in replays / the kick-off card), a heavier, slightly larger surname, thicker outline
  const W = 512, H = withName ? 640 : 512, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d');
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  if (withName) { let fs = 104; g.font = `900 ${fs}px "Segoe UI", Arial, sans-serif`; const t = (name || '').toUpperCase().slice(0, 12); const tw = g.measureText(t).width; if (tw > W - 56) { fs = Math.floor(fs * (W - 56) / tw); g.font = `900 ${fs}px "Segoe UI", Arial, sans-serif`; } // long surnames shrink to fit instead of being clipped
    g.lineWidth = Math.max(8, fs * 0.17); g.strokeStyle = outline; g.fillStyle = color; g.strokeText(t, W / 2, 86); g.fillText(t, W / 2, 86); }
  g.font = '900 384px "Segoe UI", Arial, sans-serif'; g.lineWidth = 30; g.strokeStyle = outline; g.fillStyle = color;
  const cy = withName ? 392 : H / 2; g.strokeText(String(num), W / 2, cy); g.fillText(String(num), W / 2, cy);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; texCache.set(key, t); return t;
}

const _rc = new THREE.Raycaster(), _m = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

const _ray = new THREE.Ray(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _hit = new THREE.Vector3(), _bary = new THREE.Vector3();
const MIDW = 0.45;
const DIRS = { 1: new THREE.Vector3(0, 0, 1), '-1': new THREE.Vector3(0, 0, -1) };

/** World-space (rest pose) vertex positions of a skinned mesh, computed once. */
function restSurface(mesh) {
  const pos = mesh.geometry.attributes.position, n = pos.count, out = new Float32Array(n * 3), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) { mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld); out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z; }
  return out;
}

/** Attach back + chest number decals. Each decal is a small grid draped over the shirt surface (one ray per grid vertex in the
 *  rest pose) and SKINNED with the weights of the shirt underneath, so it follows the curved back and every pose. (It used to be
 *  a flat plane on the chest bone: on most rigs the spine valley swallowed it and only slivers of the number showed.) */
export function attachNumbers(model, object, bone, label) {
  if (!bone || !label) return;
  object.updateMatrixWorld(true); bone.updateWorldMatrix(true, false);
  const meshes = []; model.traverse((o) => { if (o.isSkinnedMesh && !o.userData.numberDecal) meshes.push(o); });
  const bp = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld);
  const surf = new Map();
  const make = (dir, w, h, tex, yOff, xOff = 0) => {
    const cx = bp.x + xOff, cy = bp.y + yOff, D = DIRS[dir], z0 = bp.z - dir * 1.2;
    // candidate triangles per mesh: inside the decal rectangle (+margin), on this side of the torso
    let best = null;
    for (const mesh of meshes) {
      if (!mesh.geometry.attributes.skinIndex) continue;
      let P = surf.get(mesh); if (!P) { P = restSurface(mesh); surf.set(mesh, P); }
      const idx = mesh.geometry.index, nt = (idx ? idx.count : P.length / 3) / 3, tris = [];
      const mx = w / 2 + 0.06, my = h / 2 + 0.06;
      for (let t = 0; t < nt; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3, i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        const x = (P[i0 * 3] + P[i1 * 3] + P[i2 * 3]) / 3, y = (P[i0 * 3 + 1] + P[i1 * 3 + 1] + P[i2 * 3 + 1]) / 3, z = (P[i0 * 3 + 2] + P[i1 * 3 + 2] + P[i2 * 3 + 2]) / 3;
        if (Math.abs(x - cx) > mx || Math.abs(y - cy) > my || (z - bp.z) * dir > 0.03) continue;
        tris.push(i0, i1, i2);
      }
      const cast = (x, y) => { // nearest hit along the ray => outermost surface
        _ray.origin.set(x, y, z0); _ray.direction.copy(D); let bd = Infinity, res = null;
        for (let k = 0; k < tris.length; k += 3) {
          _a.fromArray(P, tris[k] * 3); _b.fromArray(P, tris[k + 1] * 3); _c.fromArray(P, tris[k + 2] * 3);
          if (!_ray.intersectTriangle(_a, _b, _c, false, _hit)) continue;
          const d = (_hit.z - z0) * dir; if (d >= bd) continue; bd = d;
          THREE.Triangle.getBarycoord(_hit, _a, _b, _c, _bary);
          res = { z: _hit.z, t: [tris[k], tris[k + 1], tris[k + 2]], v: _bary.x >= _bary.y && _bary.x >= _bary.z ? tris[k] : _bary.y >= _bary.z ? tris[k + 1] : tris[k + 2] };
        }
        return res;
      };
      const c0 = cast(cx, cy); if (c0 && (!best || (c0.z - best.c0.z) * dir < 0)) best = { mesh, cast, c0, P };
    }
    if (!best) return;
    const { mesh, cast, c0, P } = best, nx = 8, ny = 10, geo = new THREE.PlaneGeometry(w, h, nx, ny), gp = geo.attributes.position, n = gp.count;
    const si = mesh.geometry.attributes.skinIndex, sw = mesh.geometry.attributes.skinWeight, SI = new Uint16Array(n * 4), SW = new Float32Array(n * 4), hits = new Array(n), filled = new Array(n), v = new THREE.Vector3();
    for (let i = 0; i < n; i++) hits[i] = cast(cx - dir * gp.getX(i), cy + gp.getY(i));
    // rest-pose world -> bind-space map (the rig's bind space differs from the posed local space, e.g. cm vs m): affine fit from the centre triangle
    const bpA = mesh.geometry.attributes.position, basis = (a, b, c, o) => { const e1 = b.clone().sub(a), e2 = c.clone().sub(a), nn = e1.clone().cross(e2).normalize().multiplyScalar(e1.length()); return o.makeBasis(e1, e2, nn); };
    const wa = new THREE.Vector3().fromArray(P, c0.t[0] * 3), wb = new THREE.Vector3().fromArray(P, c0.t[1] * 3), wc = new THREE.Vector3().fromArray(P, c0.t[2] * 3);
    const ba = new THREE.Vector3().fromBufferAttribute(bpA, c0.t[0]), bb = new THREE.Vector3().fromBufferAttribute(bpA, c0.t[1]), bc = new THREE.Vector3().fromBufferAttribute(bpA, c0.t[2]);
    const W2B = basis(ba, bb, bc, new THREE.Matrix4()).multiply(basis(wa, wb, wc, new THREE.Matrix4()).invert());
    for (let i = 0; i < n; i++) { // vertices that miss the body (edge of the silhouette) borrow the nearest hit in their row, else the centre
      let hh = hits[i];
      if (!hh) { const row = Math.floor(i / (nx + 1)), col = i % (nx + 1); for (let d = 1; d <= nx && !hh; d++) for (const cc of [col - d, col + d]) if (cc >= 0 && cc <= nx && hits[row * (nx + 1) + cc]) { hh = hits[row * (nx + 1) + cc]; break; } }
      if (!hh) hh = c0;
      filled[i] = hh;
    }
    for (let i = 0; i < n; i++) { // reject outliers (collar, hair, a fold): take the neighbour closest to the local median depth
      let hh = filled[i]; const row = Math.floor(i / (nx + 1)), col = i % (nx + 1), nb = [];
      for (let r = row - 1; r <= row + 1; r++) for (let c = col - 1; c <= col + 1; c++) if (r >= 0 && r <= ny && c >= 0 && c <= nx) nb.push(filled[r * (nx + 1) + c]);
      const zs = nb.map((q) => q.z).sort((a, b) => a - b), med = zs[zs.length >> 1];
      if (Math.abs(hh.z - med) > 0.012) hh = nb.reduce((a, b) => (Math.abs(b.z - med) < Math.abs(a.z - med) ? b : a));
      v.set(cx - dir * gp.getX(i), cy + gp.getY(i), hh.z - dir * 0.02).sub(wa); v.applyMatrix4(W2B).add(ba); gp.setXYZ(i, v.x, v.y, v.z);
      // skin weights: mostly the spine-line vertex of this row (stable), partly the shirt right underneath. Pure local weights
      // inherit the scapula pinch of the rig and garble the lettering between the shoulder blades.
      const mid = filled[row * (nx + 1) + (nx >> 1)] || hh, acc = new Map();
      for (const [src, f] of [[mid.v, MIDW], [hh.v, 1 - MIDW]]) for (let k = 0; k < 4; k++) { const b = si.getComponent(src, k), wv = sw.getComponent(src, k) * f; if (wv > 0) acc.set(b, (acc.get(b) || 0) + wv); }
      const top = [...acc.entries()].sort((p1, p2) => p2[1] - p1[1]).slice(0, 4), tot = top.reduce((t, e) => t + e[1], 0) || 1;
      for (let k = 0; k < 4; k++) { SI[i * 4 + k] = top[k] ? top[k][0] : 0; SW[i * 4 + k] = top[k] ? top[k][1] / tot : 0; }
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(SI, 4)); geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(SW, 4));
    geo.computeVertexNormals(); geo.computeBoundingSphere();
    // pass 22: lit like the shirt (the unlit decal glowed flat in shadow and read as a sticker), with a little emission so it stays legible
    const mat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.18, roughness: 0.78, metalness: 0, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, side: THREE.DoubleSide, color: 0xe2e2e2 });
    const d = new THREE.SkinnedMesh(geo, mat); d.userData.numberDecal = true; d.renderOrder = 3; d.frustumCulled = false;
    d.position.copy(mesh.position); d.quaternion.copy(mesh.quaternion); d.scale.copy(mesh.scale);
    mesh.parent.add(d); d.updateMatrixWorld(true); d.bind(mesh.skeleton, mesh.bindMatrix);
  };
  make(1, 0.30, 0.375, numberTexture(label.num, label.name, label.color, label.outline, true), -0.155);  // back (visible from behind)
  make(-1, 0.11, 0.11, numberTexture(label.num, '', label.color, label.outline, false), -0.1, 0.085);         // chest
}
