import * as THREE from 'three';

const L = 105, W = 68, GW = 7.32, GH = 2.44, GD = 2.2;
const rnd = (() => { let s = 12345; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();

function grassTexture() {
  const cw = 2048, ch = 1024, cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
  const g = cv.getContext('2d');
  const PW = 140, PH = 96; // plane metres
  const mx = (x) => ((x + PW / 2) / PW) * cw, mz = (z) => ((z + PH / 2) / PH) * ch;
  g.fillStyle = '#2f6b2a'; g.fillRect(0, 0, cw, ch);
  // mowing stripes across the pitch (bands along z), 15 bands of 7m
  const bands = 15, bw = L / bands;
  for (let i = 0; i < bands; i++) {
    g.fillStyle = i % 2 ? 'rgba(120,190,70,0.07)' : 'rgba(10,50,15,0.06)'; // most of the stripe contrast is view-dependent now (grass shader)
    g.fillRect(mx(-L / 2 + i * bw), 0, mx(-L / 2 + (i + 1) * bw) - mx(-L / 2 + i * bw), ch);
  }
  // outside runoff slightly different
  g.fillStyle = 'rgba(20,50,20,0.22)';
  g.fillRect(0, 0, mx(-L / 2 - 2), ch); g.fillRect(mx(L / 2 + 2), 0, cw, ch);
  g.fillRect(0, 0, cw, mz(-W / 2 - 2)); g.fillRect(0, mz(W / 2 + 2), cw, ch);
  // mottling
  for (let i = 0; i < 9000; i++) {
    const x = rnd() * cw, y = rnd() * ch, r = 2 + rnd() * 14;
    g.fillStyle = rnd() > 0.5 ? `rgba(150,210,90,${0.008 + rnd() * 0.014})` : `rgba(10,40,10,${0.015 + rnd() * 0.03})`; // pass 22: lighter bright mottles (they added up to pale blotches)
    g.beginPath(); g.ellipse(x, y, r * 1.6, r, rnd() * 3, 0, 7); g.fill();
  }
  // wear patches: goalmouths and centre
  for (const [cx, cz, rr] of [[-50, 0, 6], [50, 0, 6], [0, 0, 5], [-41.5, 0, 1.6], [41.5, 0, 1.6]]) {
    const gr = g.createRadialGradient(mx(cx), mz(cz), 0, mx(cx), mz(cz), rr * (cw / PW));
    gr.addColorStop(0, 'rgba(110,100,60,0.35)'); gr.addColorStop(1, 'rgba(110,100,60,0)');
    g.fillStyle = gr; g.fillRect(mx(cx) - rr * 15, mz(cz) - rr * 15, rr * 30, rr * 30);
  }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 16; return t;
}

function detailMaps() {
  const n = 256, hgt = new Float32Array(n * n);
  for (let i = 0; i < 9000; i++) { // blades as short strokes
    let x = rnd() * n, y = rnd() * n; const a = rnd() * 6.28, len = 3 + rnd() * 7;
    for (let k = 0; k < len; k++) { const ix = ((x | 0) + n) % n, iy = ((y | 0) + n) % n; hgt[iy * n + ix] += 0.35; x += Math.cos(a); y += Math.sin(a); }
  }
  for (let i = 0; i < hgt.length; i++) hgt[i] = Math.min(1, hgt[i]);
  const nc = document.createElement('canvas'), rc = document.createElement('canvas'); nc.width = nc.height = rc.width = rc.height = n;
  const ng = nc.getContext('2d'), rg = rc.getContext('2d'), ni = ng.createImageData(n, n), ri = rg.createImageData(n, n);
  const H = (x, y) => hgt[((y + n) % n) * n + ((x + n) % n)];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const dx = (H(x + 1, y) - H(x - 1, y)) * 1.6, dy = (H(x, y + 1) - H(x, y - 1)) * 1.6, l = Math.hypot(dx, dy, 1), i = (y * n + x) * 4;
    ni.data[i] = (-dx / l * 0.5 + 0.5) * 255; ni.data[i + 1] = (dy / l * 0.5 + 0.5) * 255; ni.data[i + 2] = (1 / l * 0.5 + 0.5) * 255; ni.data[i + 3] = 255;
    const r = 215 + (1 - H(x, y)) * 30 + (rnd() - 0.5) * 20; ri.data[i] = ri.data[i + 1] = ri.data[i + 2] = r; ri.data[i + 3] = 255;
  }
  ng.putImageData(ni, 0, 0); rg.putImageData(ri, 0, 0);
  const mk = (c) => { const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(70, 48); t.anisotropy = 16; return t; };
  return { normal: mk(nc), rough: mk(rc) };
}

/** Flat white line geometry builder (quads). */
class Lines {
  constructor() { this.pos = []; this.idx = []; }
  seg(x1, z1, x2, z2, w = 0.12) {
    const dx = x2 - x1, dz = z2 - z1, l = Math.hypot(dx, dz) || 1, nx = -dz / l * w / 2, nz = dx / l * w / 2, ex = dx / l * w / 2, ez = dz / l * w / 2;
    const a = x1 - ex, b = z1 - ez, c = x2 + ex, d = z2 + ez, i = this.pos.length / 3, y = 0.012;
    this.pos.push(a + nx, y, b + nz, a - nx, y, b - nz, c - nx, y, d - nz, c + nx, y, d + nz); this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  rect(x1, z1, x2, z2) { this.seg(x1, z1, x2, z1); this.seg(x2, z1, x2, z2); this.seg(x2, z2, x1, z2); this.seg(x1, z2, x1, z1); }
  arc(cx, cz, r, a0, a1, n = 48) { for (let i = 0; i < n; i++) { const t0 = a0 + (a1 - a0) * i / n, t1 = a0 + (a1 - a0) * (i + 1) / n; this.seg(cx + r * Math.cos(t0), cz + r * Math.sin(t0), cx + r * Math.cos(t1), cz + r * Math.sin(t1)); } }
  disc(cx, cz, r) { const i = this.pos.length / 3, y = 0.012; this.pos.push(cx, y, cz); for (let k = 0; k <= 16; k++) this.pos.push(cx + r * Math.cos(k / 16 * 6.283), y, cz + r * Math.sin(k / 16 * 6.283)); for (let k = 0; k < 16; k++) this.idx.push(i, i + 2 + k, i + 1 + k); }
  mesh(mat) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3)); g.setIndex(this.idx); g.computeVertexNormals(); const m = new THREE.Mesh(g, mat); m.receiveShadow = true; return m; }
}

function buildMarkings() {
  const l = new Lines(), hl = L / 2, hw = W / 2;
  l.rect(-hl, -hw, hl, hw); l.seg(0, -hw, 0, hw);
  l.arc(0, 0, 9.15, 0, Math.PI * 2, 64); l.disc(0, 0, 0.2);
  for (const s of [-1, 1]) {
    l.rect(s * hl, -20.16, s * (hl - 16.5), 20.16);
    l.rect(s * hl, -9.16, s * (hl - 5.5), 9.16);
    l.disc(s * (hl - 11), 0, 0.2);
    const a = Math.acos(5.5 / 9.15); // 16.5-11 = 5.5 from spot to box edge
    if (s > 0) l.arc(hl - 11, 0, 9.15, Math.PI - a, Math.PI + a, 32); else l.arc(-hl + 11, 0, 9.15, -a, a, 32);
    for (const z of [-1, 1]) { // corner arcs r=1
      const cx = s * hl, cz = z * hw, a0 = Math.atan2(-z, -s);
      l.arc(cx, cz, 1, s > 0 ? (z > 0 ? Math.PI : Math.PI) : 0, 0, 1); // placeholder no-op (n=1 degenerate fixed below)
    }
  }
  // proper corner arcs
  const c = new Lines();
  c.pos = l.pos; c.idx = l.idx;
  const quarter = (cx, cz, sx, sz) => { // arc spanning the quadrant that points inside the pitch
    const a0 = Math.atan2(-sz, 0), a1 = Math.atan2(0, -sx); let s0 = a0, s1 = a1;
    if (s1 - s0 > Math.PI) s1 -= Math.PI * 2; if (s0 - s1 > Math.PI) s0 -= Math.PI * 2;
    c.arc(cx, cz, 1, s0, s1, 10);
  };
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) quarter(sx * hl, sz * hw, sx, sz);
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, emissive: 0x181818, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  return c.mesh(mat);
}

function netTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64; const g = cv.getContext('2d');
  g.clearRect(0, 0, 64, 64); g.strokeStyle = '#fff'; g.lineWidth = 5; g.strokeRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace; return t;
}

class Goal {
  constructor(side, netTex) {
    this.side = side; this.group = new THREE.Group();
    this.group.position.x = side * L / 2; if (side < 0) this.group.rotation.y = Math.PI;
    const white = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.35, metalness: 0.2 });
    const r = 0.06, cyl = (len, x, y, z, rx, rz) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 12), white); m.position.set(x, y, z); m.rotation.set(rx, 0, rz); m.castShadow = true; return m; };
    this.group.add(cyl(GH, 0, GH / 2, -GW / 2, 0, 0), cyl(GH, 0, GH / 2, GW / 2, 0, 0), cyl(GW + 2 * r, 0, GH, 0, Math.PI / 2, 0));
    // back frame
    this.group.add(cyl(GW, GD, GH, 0, Math.PI / 2, 0), cyl(GD, GD / 2, GH, -GW / 2, 0, Math.PI / 2), cyl(GD, GD / 2, GH, GW / 2, 0, Math.PI / 2));
    this.group.add(cyl(GH, GD, GH / 2, -GW / 2, 0, 0), cyl(GH, GD, GH / 2, GW / 2, 0, 0));
    // net planes: local geometry; each has a displacement normal
    const mats = () => { const t = netTex.clone(); t.needsUpdate = true; return new THREE.MeshStandardMaterial({ map: t, alphaTest: 0.35, transparent: false, side: THREE.DoubleSide, roughness: 1, color: 0xffffff }); };
    this.planes = [];
    const add = (w, h, sw, sh, setup, normal) => {
      const g = new THREE.PlaneGeometry(w, h, sw, sh); setup(g); const m = mats(); m.map.repeat.set(sw, sh);
      const mesh = new THREE.Mesh(g, m); mesh.castShadow = false; mesh.receiveShadow = false; this.group.add(mesh);
      this.planes.push({ mesh, base: g.attributes.position.array.slice(), normal });
    };
    add(GW, GH, 28, 10, (g) => { g.rotateY(-Math.PI / 2); g.translate(GD, GH / 2, 0); }, new THREE.Vector3(1, 0, 0));       // back
    add(GD, GW, 9, 28, (g) => { g.rotateX(Math.PI / 2); g.translate(GD / 2, GH, 0); }, new THREE.Vector3(0, 1, 0));         // top
    add(GD, GH, 9, 10, (g) => { g.translate(GD / 2, GH / 2, -GW / 2); }, new THREE.Vector3(0, 0, -1));                       // side -z
    add(GD, GH, 9, 10, (g) => { g.translate(GD / 2, GH / 2, GW / 2); }, new THREE.Vector3(0, 0, 1));                         // side +z
    this.ripples = [];
  }
  /** local-space impact */
  ripple(lx, ly, lz, amp = 0.5) { this.ripples.push({ p: new THREE.Vector3(lx, ly, lz), age: 0, amp }); if (this.ripples.length > 4) this.ripples.shift(); }
  update(dt) {
    if (!this.ripples.length) return;
    for (const r of this.ripples) r.age += dt;
    this.ripples = this.ripples.filter((r) => r.age < 2.5);
    const v = new THREE.Vector3();
    for (const pl of this.planes) {
      const pos = pl.mesh.geometry.attributes.position, a = pos.array, b = pl.base;
      for (let i = 0; i < a.length; i += 3) {
        let d = 0; v.set(b[i], b[i + 1], b[i + 2]);
        for (const r of this.ripples) { const dist = v.distanceTo(r.p); d += r.amp * Math.exp(-r.age * 2.2) * Math.exp(-dist * 0.45) * Math.sin(dist * 3.2 - r.age * 14); }
        a[i] = b[i] + pl.normal.x * d; a[i + 1] = b[i + 1] + pl.normal.y * d; a[i + 2] = b[i + 2] + pl.normal.z * d;
      }
      pos.needsUpdate = true;
      if (!this.ripples.length) { a.set(b); }
    }
    if (!this.ripples.length) for (const pl of this.planes) { pl.mesh.geometry.attributes.position.array.set(pl.base); pl.mesh.geometry.attributes.position.needsUpdate = true; }
  }
}

export function buildPitch(scene, anisotropy = 16) {
  const group = new THREE.Group(); scene.add(group);
  const det = detailMaps();
  const mat = new THREE.MeshStandardMaterial({ map: grassTexture(), normalMap: det.normal, normalScale: new THREE.Vector2(0.9, 0.9), roughnessMap: det.rough, roughness: 1, metalness: 0 });
  mat.envMap = scene.environment; mat.envMapIntensity = 0.32; mat.roughness = 0.8; // soft sheen from the floodlight panels in the env map (pass 22: 0.45 / 0.7 -> 0.32 / 0.8; the 2 m roughness noise below 0.9 + 0.2 n -> 0.97 + 0.06 n: its blotches caught the sheen as pale washed-out patches near the corners)
  // seen from a low camera looking toward the key light (set-piece camera from the reverse angle, corners) the grazing-angle specular lobe
  // washed the turf round the ball out to white: fade the direct specular out below broadcast-camera elevations (N.V 0.42 -> 0.12)
  // Turf shading in the shader:
  //  - mowing stripes whose contrast depends on the view direction (blades in alternate 7 m bands lean toward +x / -x, so a band
  //    is bright when its blades lean away from the camera and the pattern fades/flips across the frame like a real broadcast)
  //  - two octaves of world-space value noise for patchy albedo and roughness (breaks the texture tiling seen in close-ups)
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = 'varying vec3 vPnW;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  vPnW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    sh.fragmentShader = 'varying vec3 vPnW;\nfloat pnH( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }\nfloat pnN( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f ); return mix( mix( pnH( i ), pnH( i + vec2( 1, 0 ) ), f.x ), mix( pnH( i + vec2( 0, 1 ) ), pnH( i + vec2( 1, 1 ) ), f.x ), f.y ); }\n' + sh.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
  {
    float onPitch = step( abs( vPnW.x ), 53.0 ) * step( abs( vPnW.z ), 35.0 );
    float band = mod( floor( ( vPnW.x + 52.5 ) / 7.0 ), 2.0 ) * 2.0 - 1.0;
    vec3 vd = normalize( cameraPosition - vPnW );
    float stripe = band * ( 0.035 + 0.16 * vd.x ) * onPitch;
    float n = pnN( vPnW.xz * 0.11 ) * 0.5 + pnN( vPnW.xz * 1.3 ) * 0.5;
    diffuseColor.rgb *= ( 1.0 + stripe ) * ( 0.985 + 0.03 * n ); // subtle: a stronger low-frequency term read as muddy dark patches (pass 22: 5% -> 3%)
  }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = clamp( roughnessFactor * ( 0.97 + 0.06 * pnN( vPnW.xz * 0.5 ) ), 0.0, 1.0 );')
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n  reflectedLight.directSpecular *= 0.7 * mix( 0.15, 1.0, smoothstep( 0.12, 0.42, saturate( dot( geometryNormal, geometryViewDir ) ) ) );');
  };
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(140, 96), mat); plane.rotation.x = -Math.PI / 2; plane.receiveShadow = true; group.add(plane);
  const apron = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshStandardMaterial({ color: 0x1c2a1c, roughness: 1, envMap: scene.environment, envMapIntensity: 0.2 }));
  apron.rotation.x = -Math.PI / 2; apron.position.y = -0.05; apron.receiveShadow = true; group.add(apron);
  group.add(buildMarkings());
  const nt = netTexture();
  const goals = [new Goal(-1, nt), new Goal(1, nt)];
  goals.forEach((g) => group.add(g.group));
  // corner flags: 1.6 m white pole with red bands and a cloth flag (10x4 segments) that waves along its length, hinged at the pole
  const flags = [];
  const bandTex = (() => { const cv = document.createElement('canvas'); cv.width = 4; cv.height = 64; const g = cv.getContext('2d'); g.fillStyle = '#f4f4f4'; g.fillRect(0, 0, 4, 64); g.fillStyle = '#d42a2a'; for (let i = 0; i < 64; i += 16) g.fillRect(0, i, 4, 8); const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t; })();
  const poleMat = new THREE.MeshStandardMaterial({ map: bandTex, roughness: 0.4 }), flagMat = new THREE.MeshStandardMaterial({ color: 0xffc21a, side: THREE.DoubleSide, roughness: 0.75, emissive: 0x2a1c00 });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 1.6, 10), poleMat);
    pole.position.set(sx * L / 2, 0.8, sz * W / 2); pole.castShadow = true; group.add(pole);
    const g = new THREE.PlaneGeometry(0.46, 0.32, 10, 4); g.translate(0.23, 0, 0);
    const flag = new THREE.Mesh(g, flagMat); flag.position.set(sx * L / 2, 1.42, sz * W / 2); flag.rotation.y = sx > 0 ? Math.PI : 0; flag.castShadow = true; group.add(flag);
    flag.userData.base = g.attributes.position.array.slice(); flags.push(flag);
  }
  let time = 0;
  return {
    group, goals,
    update(dt) {
      time += dt;
      goals.forEach((g) => g.update(dt));
      flags.forEach((f, i) => { const p = f.geometry.attributes.position, b0 = f.userData.base; // travelling wave, amplitude grows away from the pole, slight droop
        for (let k = 0; k < p.count; k++) { const x = b0[k * 3], y = b0[k * 3 + 1], u = x / 0.46; p.setZ(k, (Math.sin(time * 5.2 + i * 1.3 - x * 11) * 0.07 + Math.sin(time * 8.1 - x * 17 + y * 6) * 0.025) * u); p.setY(k, y - u * u * 0.035 + Math.sin(time * 4.4 - x * 9) * 0.012 * u); }
        p.needsUpdate = true; f.geometry.computeVertexNormals(); });
    },
    /** world impact on the goal at the side of x */
    netRipple(wx, wy, wz, amp = 0.55) {
      const g = goals[wx > 0 ? 1 : 0]; const v = g.group.worldToLocal(new THREE.Vector3(wx, wy, wz));
      v.x = Math.min(Math.max(v.x, 0.2), GD); v.y = Math.min(Math.max(v.y, 0.1), GH); v.z = Math.max(-GW / 2, Math.min(GW / 2, v.z));
      g.ripple(v.x, v.y, v.z, amp);
    },
    setAnisotropy() {},
  };
}
