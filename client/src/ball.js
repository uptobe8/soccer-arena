import * as THREE from 'three';

function ballTexture() {
  const W = 1024, H = 512, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d'), img = g.createImageData(W, H);
  const phi = (1 + Math.sqrt(5)) / 2;
  const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
  const pent = [];
  for (const a of [-1, 1]) for (const b of [-phi, phi]) { pent.push(norm([0, a, b]), norm([a, b, 0]), norm([b, 0, a])); }
  const hex = []; // icosahedron face centres = dodecahedron vertices
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) hex.push(norm([x, y, z]));
  for (const a of [-1 / phi, 1 / phi]) for (const b of [-phi, phi]) { hex.push(norm([0, a, b]), norm([a, b, 0]), norm([b, 0, a])); }
  for (let y = 0; y < H; y++) {
    const th = (y / H) * Math.PI;
    for (let x = 0; x < W; x++) {
      const ph = (x / W) * Math.PI * 2;
      const d = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      let d1 = -2, d2 = -2;
      for (const p of pent) d1 = Math.max(d1, d[0] * p[0] + d[1] * p[1] + d[2] * p[2]);
      for (const p of hex) d2 = Math.max(d2, d[0] * p[0] + d[1] * p[1] + d[2] * p[2]);
      const seam = Math.abs(d1 - d2) < 0.012;
      const isPent = d1 > d2;
      const i = (y * W + x) * 4;
      const c = seam ? 70 : isPent ? 22 : 245;
      img.data[i] = c; img.data[i + 1] = c; img.data[i + 2] = c + (isPent || seam ? 0 : 0); img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

export class BallView {
  constructor(scene) {
    this.R = 0.15; // slightly enlarged (real 0.11) for broadcast readability
    const tex = ballTexture();
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(this.R, 48, 32),
      new THREE.MeshStandardMaterial({ map: tex, bumpMap: tex, bumpScale: 0.6, roughness: 0.38, metalness: 0.0 }));
    this.mesh.castShadow = true; this.mesh.receiveShadow = false;
    scene.add(this.mesh);
    this.blob = new THREE.Mesh(new THREE.CircleGeometry(0.3, 20), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }));
    this.blob.rotation.x = -Math.PI / 2; this.blob.position.y = 0.02; scene.add(this.blob);
    // high-ball readability (a lofted ball against the crowd was unreadable): dark rim + slight self-illumination above ~2 m,
    // and a thin white landing ring under it that grows in as the blob shadow fades
    this.mesh.material.emissive = new THREE.Color(0xffffff); this.mesh.material.emissiveIntensity = 0;
    this.rim = new THREE.Mesh(new THREE.SphereGeometry(this.R, 24, 16), new THREE.MeshBasicMaterial({ color: 0x05070c, side: THREE.BackSide, transparent: true, opacity: 0, depthWrite: false }));
    this.rim.scale.setScalar(1.32); this.rim.visible = false; this.mesh.add(this.rim);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.26, 0.33, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.y = 0.025; this.ring.visible = false; scene.add(this.ring);
    // trail
    this.N = 16; this.trailPos = new Float32Array(this.N * 3); this.trailCol = new Float32Array(this.N * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3)); g.setAttribute('color', new THREE.BufferAttribute(this.trailCol, 3));
    this.trail = new THREE.Line(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.trail.frustumCulled = false; scene.add(this.trail);
    this.hist = []; this.q = new THREE.Quaternion(); this.dq = new THREE.Quaternion(); this.axis = new THREE.Vector3(); this.power = 0;
  }
  update(ball, dt) {
    const m = this.mesh; m.position.set(ball.x, Math.max(ball.y, this.R), ball.z); // ball.y is the centre height
    const vx = ball.vx || 0, vy = ball.vy || 0, vz = ball.vz || 0;
    // rotation: rolling about (up x v) / R; airborne keeps spinning at same rate (cheap Magnus-less approximation)
    const sp = Math.hypot(vx, vz), w = ball.spin;
    if (Array.isArray(w) && dt > 0) { // true angular velocity from the sim (rad/s, world axes)
      const wm = Math.hypot(w[0], w[1], w[2]);
      if (wm > 1e-3) { this.axis.set(w[0] / wm, w[1] / wm, w[2] / wm); this.dq.setFromAxisAngle(this.axis, wm * dt); m.quaternion.premultiply(this.dq); }
    } else if (sp > 0.05 && dt > 0) {
      this.axis.set(vz, 0, -vx).normalize(); // up x v
      this.dq.setFromAxisAngle(this.axis, (sp / this.R) * dt);
      m.quaternion.premultiply(this.dq);
    }
    const hgt = Math.max(0, ball.y - 0.11);
    this.blob.position.set(ball.x, 0.02, ball.z);
    const s = 1 + hgt * 0.15; this.blob.scale.set(s, s, s); this.blob.material.opacity = Math.max(0.08, 0.4 - hgt * 0.06);
    { const k = Math.max(0, Math.min(1, (hgt - 1.6) / 2.4)); this.mesh.material.emissiveIntensity = 0.28 * k; this.rim.visible = k > 0.01; this.rim.material.opacity = 0.75 * k;
      this.ring.visible = k > 0.01; this.ring.material.opacity = 0.45 * k; this.ring.position.x = ball.x; this.ring.position.z = ball.z; const rs = 1 + hgt * 0.06; this.ring.scale.set(rs, rs, rs); }
    // trail on powered shots
    const speed = Math.hypot(vx, vy, vz);
    const on = speed > 20;
    this.power = on ? Math.min(1, this.power + dt * 8) : Math.max(0, this.power - dt * 4);
    this.hist.unshift(m.position.clone()); if (this.hist.length > this.N) this.hist.pop();
    for (let i = 0; i < this.N; i++) {
      const p = this.hist[Math.min(i, this.hist.length - 1)];
      this.trailPos.set([p.x, p.y, p.z], i * 3);
      const f = (1 - i / this.N) * this.power * 0.9;
      this.trailCol.set([f, f * 0.9, f * 0.7], i * 3);
    }
    this.trail.geometry.attributes.position.needsUpdate = true; this.trail.geometry.attributes.color.needsUpdate = true;
    this.trail.visible = this.power > 0.02;
  }
}
