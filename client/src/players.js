import * as THREE from 'three';
import { createAnimator, TUNE, DUEL_FX, tackleStyle } from './animation.js';
import { TOWERS } from './stadium.js';

/** Cheap fake floodlight shadows: for 3 of the 4 towers a soft elongated decal under each player pointing away from that tower
 *  (the 4th tower is the real shadow-casting key light) => classic multi-shadow look. */
class BlobShadows {
  constructor(scene, n = 24) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 64; const g = cv.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(0,0,0,0.9)'); gr.addColorStop(0.6, 'rgba(0,0,0,0.35)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(cv);
    this.n = n; this.towers = TOWERS.slice(1); // tower 0 = real key light
    const geo = new THREE.PlaneGeometry(1, 1); geo.rotateX(-Math.PI / 2);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.3, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, fog: false }), n * this.towers.length);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 2; this.mesh.count = 0; scene.add(this.mesh);
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.p = new THREE.Vector3(); this.s = new THREE.Vector3(); this.up = new THREE.Vector3(0, 1, 0);
  }
  update(list) {
    let k = 0;
    for (const e of list) for (const [tx, ty, tz] of this.towers) {
      const dx = e.x - tx, dz = e.z - tz, d = Math.hypot(dx, dz) || 1, ux = dx / d, uz = dz / d;
      const len = Math.min(3.6, 1.7 * d / ty * 1.0 + 0.5);
      this.q.setFromAxisAngle(this.up, Math.atan2(-uz, ux));
      this.p.set(e.x + ux * len * 0.45, 0.02, e.z + uz * len * 0.45); this.s.set(len, 1, 0.75);
      this.m.compose(this.p, this.q, this.s); this.mesh.setMatrixAt(k++, this.m);
    }
    this.mesh.count = k; this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** Pass 22: contact shadows. The key light's shadow map is soft and 4k over the whole pitch, so a boot on the turf had no dark core
 *  under it and players read as standing slightly above the grass. A small multiply decal under each boot (fades as the foot lifts,
 *  elongated along the facing) and a wide faint one under the hips (ambient occlusion of the body). One instanced draw. */
class ContactShadows {
  constructor(scene, n = 26) {
    const geo = new THREE.PlaneGeometry(1, 1); geo.rotateX(-Math.PI / 2);
    geo.setAttribute('aK', new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 1));
    const mat = new THREE.ShaderMaterial({
      vertexShader: 'attribute float aK; varying vec2 vUv; varying float vK; void main() { vUv = uv; vK = aK; gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying vec2 vUv; varying float vK; void main() { float d = length(vUv - 0.5) * 2.0; float a = 1.0 - smoothstep(0.15, 1.0, d); a *= a; gl_FragColor = vec4(vec3(1.0 - vK * a), 1.0); }',
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, n * 3); this.mesh.frustumCulled = false; this.mesh.renderOrder = 2; this.mesh.count = 0; scene.add(this.mesh);
    this.k = geo.attributes.aK; this.n = n;
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.p = new THREE.Vector3(); this.s = new THREE.Vector3(); this.f = new THREE.Vector3(); this.up = new THREE.Vector3(0, 1, 0);
  }
  update(players) {
    let k = 0; const K = this.k.array;
    const put = (x, z, yaw, sx, sz, kk) => { if (k >= this.n * 3 || kk < 0.01) return; this.q.setFromAxisAngle(this.up, yaw); this.p.set(x, 0.016, z); this.s.set(sx, 1, sz); this.m.compose(this.p, this.q, this.s); this.mesh.setMatrixAt(k, this.m); K[k++] = kk; };
    for (const [p, it] of players) {
      const an = it.an, o = an.object; if (o.parent == null || !o.visible) continue;
      const yaw = -(p.facing || 0), down = /^(slide|fall|gk_dive|get_up)/.test(p.anim || '');
      put(o.position.x, o.position.z, yaw, down ? 1.9 : 1.0, down ? 1.0 : 0.8, down ? 0.3 : 0.26);
      if (an.legs) for (const side of ['left', 'right']) { const lg = an.legs[side]; if (!lg) continue;
        lg.foot.getWorldPosition(this.f); const h = this.f.y - (an.ankleRest || 0.09);
        put(this.f.x + Math.cos(p.facing || 0) * 0.05, this.f.z + Math.sin(p.facing || 0) * 0.05, yaw, 0.4, 0.22, 0.7 * (1 - Math.min(1, Math.max(0, (h - 0.02) / 0.22)))); }
    }
    this.mesh.count = k; this.mesh.instanceMatrix.needsUpdate = true; this.k.needsUpdate = true;
  }
}


/** Pass 25: turf / dust kicked up where a tackle meets the ball (block, poke, ricochet, slide): a few specks thrown up and out along the
 *  ball's new path, gone in ~0.45 s. One Points draw, a fixed pool. Sized to read at the broadcast distance without looking like a marker. */
class ImpactPuffs {
  constructor(scene, n = 72) {
    const g = new THREE.BufferGeometry(); this.n = n; this.pos = new Float32Array(n * 3); this.col = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.life = new Float32Array(n); this.max = new Float32Array(n);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    const cv = document.createElement('canvas'); cv.width = cv.height = 32; const x = cv.getContext('2d'), gr = x.createRadialGradient(16, 16, 0, 16, 16, 16); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.6)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = gr; x.fillRect(0, 0, 32, 32);
    this.pts = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.16, map: new THREE.CanvasTexture(cv), vertexColors: true, transparent: true, depthWrite: false, sizeAttenuation: true }));
    this.pts.frustumCulled = false; this.pts.renderOrder = 3; scene.add(this.pts); this.k = 0; this.any = false; this.hide();
  }
  hide() { this.pos.fill(0); for (let i = 0; i < this.n; i++) this.pos[i * 3 + 1] = -50; this.pts.geometry.attributes.position.needsUpdate = true; }
  burst(x, z, dx, dz, n, spread = 1) {
    const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
    for (let j = 0; j < n; j++) {
      const i = this.k = (this.k + 1) % this.n, a = Math.atan2(dz, dx) + (Math.random() - 0.5) * 2.2 * spread, v = 1.2 + Math.random() * 2.2;
      this.pos.set([x + (Math.random() - 0.5) * 0.2, 0.06, z + (Math.random() - 0.5) * 0.2], i * 3); this.vel.set([Math.cos(a) * v, 1.4 + Math.random() * 1.8, Math.sin(a) * v], i * 3);
      const turf = Math.random() < 0.55, c = turf ? [0.26, 0.42, 0.18] : [0.78, 0.8, 0.7]; this.col.set(c, i * 3); this.life[i] = this.max[i] = 0.32 + Math.random() * 0.2;
    }
    this.any = true;
  }
  update(dt) {
    if (!this.any) return; let alive = false;
    for (let i = 0; i < this.n; i++) {
      if (!(this.life[i] > 0)) continue; this.life[i] -= dt;
      if (this.life[i] <= 0) { this.pos[i * 3 + 1] = -50; continue; } alive = true;
      this.vel[i * 3 + 1] -= 9.8 * dt; for (let k = 0; k < 3; k++) this.pos[i * 3 + k] += this.vel[i * 3 + k] * dt; if (this.pos[i * 3 + 1] < 0.03) { this.pos[i * 3 + 1] = 0.03; this.vel[i * 3] *= 0.5; this.vel[i * 3 + 2] *= 0.5; }
    }
    this.any = alive; this.pts.geometry.attributes.position.needsUpdate = true;
  }
}

const GK_ACTION = /^gk_(dive|catch|claim|tip|punch|spread|pickup|parry)/;
const ONESHOT_LOCO = /^(idle|walk|jog|run|sprint)$/; // a clip swap may ride over the sim's locomotion, not over a new action
function hash(i) { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

export class Players {
  /** roster: {teams:[{colors,...}]}; assets from loadAssets() or null (procedural fallback) */
  constructor(scene, assets, roster) {
    this.scene = scene; this.assets = assets; this.roster = roster; this.items = new Map();
    this.root = new THREE.Group(); scene.add(this.root);
    // controlled indicator
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.78, 40), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.y = 0.03; this.ring.visible = false; scene.add(this.ring);
    this.arrow = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.45, 4), new THREE.MeshBasicMaterial({ color: 0xffd23f }));
    this.arrow.rotation.x = Math.PI; this.arrow.visible = false; scene.add(this.arrow);
    // ---- control feedback markers: intended receiver ring, landing spot for lofted balls, aim/power arrow while charging a kick
    const flat = (geo, color, opacity = 0.9) => { const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, fog: false })); m.rotation.x = -Math.PI / 2; m.position.y = 0.035; m.visible = false; m.renderOrder = 3; scene.add(m); return m; };
    this.recvRing = flat(new THREE.RingGeometry(0.7, 0.84, 36), 0x7fe0ff);
    this.land = flat(new THREE.RingGeometry(0.42, 0.56, 28), 0xffffff, 0.85);
    { const sh = new THREE.Shape(); sh.moveTo(0, -0.14); sh.lineTo(0.74, -0.14); sh.lineTo(0.74, -0.34); sh.lineTo(1, 0); sh.lineTo(0.74, 0.34); sh.lineTo(0.74, 0.14); sh.lineTo(0, 0.14); sh.closePath();
      this.aim = flat(new THREE.ShapeGeometry(sh), 0xffd23f, 0.8); this.aim.rotation.order = 'YXZ'; }
    this.touches = new Map(); this.duels = new Map(); this.hits = []; this.bumpT = new Map(); this.close = new Set(); this.flash = 0; this.time = 0; this.labelPos = new THREE.Vector3(); this.controlled = null;
    this.usingModels = !!(assets && assets.entries.length);
    this.blobs = new BlobShadows(scene);
    this.contact = new ContactShadows(scene);
    this.puffs = new ImpactPuffs(scene); this.tackles = []; this.swap = new Map(); this.styleCount = {}; // pass 25: won tackles waiting for their style overlay
    this.frustum = new THREE.Frustum(); this.cameraMatrix = new THREE.Matrix4(); this.cullSphere = new THREE.Sphere(new THREE.Vector3(), 6);
  }
  /** Create every player's model up front and compile all programs / upload textures while the kick-off is still on screen:
   *  models used to be built (and their shaders compiled) the first time a player came into view => 200+ ms hitches in play. */
  prewarm(renderFn, view) {
    this.warm = true;
    for (const p of view.players) { if (p.cards === 2 || this.items.has(p.id)) continue; const it = this._make(p); this.items.set(p.id, it); it.an.update(0, { ...p, time: view.t ?? 0, phase: view.phase, ball: view.ball }); }
    // Draw ONE real frame with every object in the scene visible and unculled (ball trail, markers, set-piece guide, net, all
    // players, shadow pass): three links a program on first use (blocking getProgramInfoLog, 130-300 ms each on Metal), so
    // anything that first appears mid-match (first shot trail, first free kick, a new player entering view) froze the game.
    const saved = []; this.scene.traverse((o) => { saved.push([o, o.visible, o.frustumCulled]); o.visible = true; o.frustumCulled = false; });
    try { renderFn(); } catch (e) { /* warm-up is an optimisation only */ }
    for (const [o, v, f] of saved) { o.visible = v; o.frustumCulled = f; }
  }
  _entryFor(team, role, idx) {
    if (!this.assets) return null;
    const want = role === 'GK' ? 'gk' : 'outfield';
    let list = this.assets.entries.filter((e) => e.team === team && e.role === want);
    if (!list.length) list = this.assets.entries.filter((e) => e.role === want && e.team !== team);
    if (!list.length && want === 'gk') list = this.assets.entries.filter((e) => e.team === team && e.role === 'outfield');
    if (!list.length) return null;
    return list[idx % list.length];
  }
  _make(p) {
    const colors = this.roster.teams[p.team].colors;
    const gk = p.role === 'GK';
    const kit = gk ? { primary: colors.gk, secondary: colors.gk, shorts: '#111111', socks: colors.gk, gk: true } : { ...colors, gk: false };
    kit.height = 1.8;
    const idx = p.num > 11 ? p.num : p.id % 11;
    const entry = this._entryFor(p.team, p.role, idx);
    const tm = this.roster.teams[p.team], rp = [...(tm.players || []), ...(tm.bench || [])].find(r => r.num === p.num) || {};
    let scale = 0.97 + hash(p.id) * 0.07;
    if (rp.height) scale = rp.height / 1.8; // optional per-player height (m) from roster.json
    if (rp.build) scale *= 1 + (rp.build - 1) * 0.4; // optional build multiplier (uniform, mild: skeleton-safe)
    const hex=kit.primary.replace('#',''), light=[0,2,4].reduce((sum,i,n)=>sum+parseInt(hex.slice(i,i+2),16)*[0.299,0.587,0.114][n],0)>145;
    const dark = light, label = { num: p.num, name: (rp.name || '').split(' ').pop(), color: dark ? '#14285e' : '#ffffff', outline: dark ? '#ffffff' : '#10204a' };
    const an = createAnimator({ assets: this.assets, entry, kit, scale, label, portraitId: rp.portraitId });
    this.root.add(an.object);
    return { an, num: p.num };
  }
  notify(e) {
    if (e.type === 'touch' && Number.isFinite(e.x)) { const prev = this.touches.get(e.player); e.gap = prev && e.t - prev.t > 0.12 && e.t - prev.t < 0.6 ? e.t - prev.t : 0.3; this.touches.set(e.player, e); }
    if (e.type === 'duel') {
      this.duels.set(e.player, { side: e.side, t: e.t ?? this.time });
      this.duels.set(e.victim, { side: e.victimSide ?? -e.side, t: e.t ?? this.time, pulled: e.kind === 'pull' });
    }
    // contact reactions (view only): who was hit, by whom, how hard. Applied in update() once both positions are known.
    // pass 25: a won tackle is staged by its style (resolved in update(), where both players' positions are known)
    if (e.type === 'tackle' && e.success && e.victim != null) this.tackles.push(e);
    if (e.type === 'deflect' && e.contest && e.rival != null && e.player != null) this.tackles.push({ ...e, style: 'contest', victim: e.rival }); // pass 26: touchline 50-50
    if (e.type === 'duel' && e.victim != null) {
      const k = e.kind === 'collision' ? [0.26, 0.26, 0.1] : e.kind === 'shoulder' ? [0.24, 0.1, 0.1] : [0.13, 0.05, 0];
      this.hits.push({ id: e.victim, from: e.player, mag: k[0], knock: k[2] }); this.hits.push({ id: e.player, from: e.victim, mag: k[1], knock: k[2] * 0.5 });
      this.bumpT.set(e.player, this.time); this.bumpT.set(e.victim, this.time);
    }
    if (e.type === 'foul' && e.victim != null) this.hits.push({ id: e.victim, from: e.player, mag: 0.3, knock: 0.12 });
  }
  /** view: interpolated snapshot; myTeam: team whose controlled player is highlighted */
  update(view, dt, myTeam) {
    const now = view.t ?? this.time + dt;
    dt = Math.min(dt, Math.max(0, now - this.time));
    this.time = now;
    let ctl = null; const seen = new Set();
    const camera = this.scene.userData.playerCamera;
    if (camera) { camera.updateMatrixWorld(); this.cameraMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); this.frustum.setFromProjectionMatrix(this.cameraMatrix); }
    if (this.tackles.length) this._stageTackles(view);
    const leans = TUNE.p19 && view.phase === 'play' ? this._duelLeans(view) : null;
    // pass 26: group celebration: each hugger gets the drawn positions of the other bodies of the group round him (animation.js _groupArms)
    let grp = null; if (view.phase === 'goal') for (const q of view.players) if (q.celePose === 'hug' || q.celePose === 'pile' || q.celePose === 'five') (grp || (grp = [])).push(q);
    for (const p0 of view.players) {
      let p = p0;
      if (p.cards === 2) continue; // sent off: parked off the pitch, hidden
      seen.add(p.id);
      let it = this.items.get(p.id);
      if (it && it.num !== p.num) {
        this.root.remove(it.an.object); this.touches.delete(p.id); this.duels.delete(p.id);
        it.an.dispose?.(); it = null;
      }
      if (!it) { it = this._make(p); this.items.set(p.id, it); }
      const duel = this.duels.get(p.id);
      const age = duel ? now - duel.t : Infinity;
      const tug = duel?.pulled && age >= 0 && age < .42 ? duel.side * Math.sin(Math.PI * age / .42) : 0;
      this.cullSphere.center.set(p.x, 1, p.z);
      // A generous margin prevents pop-in while the camera pans. Keep the ball,
      // controlled player and duels at full rate even outside that margin.
      const onCamera = !camera || this.frustum.intersectsSphere(this.cullSphere);
      const nearBall = Math.hypot(p.x - view.ball.x, p.z - view.ball.z) < 12;
      const active = onCamera || p.controlled || nearBall || age < .65;
      const object = it.an.object;
      if (active) {
        if (object.parent !== this.root) this.root.add(object);
      } else if (object.parent === this.root) this.root.remove(object);
      it.pending = (it.pending || 0) + dt;
      // Background poses continue at 10 Hz, so animation clocks and transitions
      // stay current while the detached skeleton is outside the render tree.
      if (active || it.pending >= .1) {
        // keeper shuffling across his goal: the sim turns him to face where he walks; show him square to the ball, side-stepping
        if (p.role === 'GK' && (p.anim === 'walk' || p.anim === 'gk_idle' || p.anim === 'idle') && view.ball.owner !== p.id) {
          const sp = Math.hypot(p.vx, p.vz), bd = Math.hypot(view.ball.x - p.x, view.ball.z - p.z);
          it.sq = (it.sq || 0) + ((sp < 3.0 && bd > 2 && bd < 60 ? 1 : 0) - (it.sq || 0)) * Math.min(1, it.pending * 6);
          if (it.sq > 0.02) { const want = Math.atan2(view.ball.z - p.z, view.ball.x - p.x); let d = want - p.facing; d = Math.atan2(Math.sin(d), Math.cos(d)); p = { ...p, facing: p.facing + d * it.sq }; }
        } else if (it.sq) it.sq = 0;
        // optional keeper states the sim may add later: carry while holding (walk/jog with the ball cradled), roll-out, pick-up from the turf.
        // Until dedicated clips exist they map onto the nearest existing ones.
        if (p.role === 'GK' && (p.anim === 'gk_carry' || p.anim === 'gk_roll' || p.anim === 'gk_pickup')) p = { ...p, anim: p.anim === 'gk_carry' ? (Math.hypot(p.vx, p.vz) > 2.4 ? 'jog' : Math.hypot(p.vx, p.vz) > 0.3 ? 'walk' : 'gk_idle') : p.anim === 'gk_roll' ? 'gk_throw' : 'gk_catch', gkPick: p.anim === 'gk_pickup', gkRoll: p.anim === 'gk_roll' };
        if (p.role === 'GK' && TUNE.p19) p = this._keeper(p, it, view, now);
        { const w = this.swap.get(p.id); // pass 25: tackle-style clip swap (see _stageTackles)
          if (w && (now > w.until || now < w.t0 - 0.05 || /^(slide|fall|gk_)/.test(p.anim || ''))) this.swap.delete(p.id);
          else if (w && (p.anim === 'tackle' || p.anim === 'stumble' || !w.anim)) p = w.anim ? { ...p, anim: w.anim, animT: w.a0 + (now - w.t0), contactSide: w.side } : p.anim === 'stumble' ? { ...p, anim: Math.hypot(p.vx, p.vz) > 2.2 ? 'jog' : 'idle', animT: now - w.t0 } : p;
          else if (w && w.anim && !ONESHOT_LOCO.test(p.anim || '')) this.swap.delete(p.id);
          else if (w && w.anim) p = { ...p, anim: w.anim, animT: w.a0 + (now - w.t0), contactSide: w.side }; }
        let touchArm = null; // waiting at a corner / free kick: a hand on the man he is marking (or the one marking him)
        if (TUNE.p19 && p.role !== 'GK' && (view.phase === 'corner' || view.phase === 'freekick') && (p.anim === 'idle' || p.anim === 'walk') && !(view.setPiece && view.setPiece.taker === p.id)) {
          let best = 1.15; for (const q of view.players) { if (q.team === p.team || q.role === 'GK' || q.cards === 2) continue; const d = Math.hypot(q.x - p.x, q.z - p.z); if (d < best && d > 0.3) { best = d; touchArm = q; } }
          if (touchArm) touchArm = { x: touchArm.x, z: touchArm.z };
        }
        const lean = leans && leans.get(p.id); // pass 25: shielding / pressing / 50-50: lean into him, a hand on him
        if (lean && !touchArm && lean.w > 0.35) touchArm = { x: lean.tx, z: lean.tz };
        // (chest = the drawn shoulder line's centre, last frame: a man leaning into the hug / kneeling back has his chest well off his root)
        let celeNb; if (grp && (p.celePose === 'hug' || p.celePose === 'pile')) { celeNb = []; const po = it.an.object.position;
          for (const q of grp) { if (q.id === p.id) continue; const c = this._chest(q); if (Math.hypot(c.x - po.x, c.z - po.z) < 1.15) celeNb.push({ ...c, hub: !!q.isHub, id: q.id }); }
          const to = p.celeTo; if (to && to.id != null && !celeNb.some((c) => c.id === to.id)) { const q = view.players.find((r) => r.id === to.id); if (q) celeNb.push({ ...this._chest(q), hub: !!to.hub, id: to.id }); } }
        it.an.update(it.pending, { ...p, celeNb, time: now, phase: view.phase, ball: view.ball, carrying: view.ball.owner === p.id || !!p.holding,
          touchArm, touch: this.touches.get(p.id), contactSide: p.contactSide ?? (age < .65 ? duel?.side : undefined), tug, duelLean: lean || null });
        it.pending = 0;
      } else object.position.set(p.x, 0, p.z);
      object.visible = true;
      if (p0.controlled && p0.team === myTeam) ctl = p0;
    }
    for (const [id, it] of this.items) if (!seen.has(id)) it.an.object.visible = false; // sent off
    if (this.hits.length) { // contact reactions queued by notify()
      for (const h of this.hits) { const an = this.items.get(h.id)?.an, pv = view.players.find((q) => q.id === h.id), pf = view.players.find((q) => q.id === h.from); if (an?.impulse && pv && pf) an.impulse(pv.x - pf.x, pv.z - pf.z, h.mag, h.knock); }
      this.hits.length = 0;
    }
    if (TUNE.p19) this._separate(view, dt);
    this.puffs.update(dt);
    this.blobs.update(view.players);
    { const L = this._csList || (this._csList = []); L.length = 0; for (const p of view.players) { if (p.cards === 2) continue; const it = this.items.get(p.id); if (it) L.push([p, it]); } this.contact.update(L); }
    this.controlled = ctl;
    const hasBall = ctl && view.ball.owner != null && view.players.find((q) => q.id === view.ball.owner)?.team === myTeam;
    if (ctl && ctl.id !== this.lastCtl) { this.flash = 0.7; this.lastCtl = ctl.id; }
    if (hasBall !== this.lastHas) { if (this.lastHas !== undefined) this.flash = Math.max(this.flash, 0.4); this.lastHas = hasBall; }
    this.flash = Math.max(0, (this.flash || 0) - dt);
    this.ring.material.color.set(hasBall ? 0xffd23f : 0x9fe8ff); this.arrow.material.color.set(hasBall ? 0xffd23f : 0x9fe8ff);
    if (ctl) {
      this.ring.visible = this.arrow.visible = true;
      this.ring.position.set(ctl.x, 0.03, ctl.z); const f = this.flash || 0, s = 1 + Math.sin(this.time * 5) * 0.06 + f * 1.6; this.ring.scale.set(s, s, 1); this.ring.material.opacity = 0.95 - f * 0.4;
      this.arrow.position.set(ctl.x, 2.55 + Math.sin(this.time * 4) * 0.08, ctl.z); this.arrow.rotation.y = this.time * 2;
      this.labelPos.set(ctl.x, 2.9, ctl.z);
    } else { this.ring.visible = this.arrow.visible = false; }
  }
  /** Keeper, view only. (1) Anticipation: a shot that will pass within his reach while the sim keeps him on his feet (standing saves,
   *  shots he only gets near) starts a catch / jumping claim / dive so the gloves arrive with the ball; it replaces the old post-hoc
   *  dive that started on the save event, i.e. after contact. The sim's own dive (state dive, diveDir / diveY) always wins.
   *  (2) Split-step: a small hop that lands as an opponent near his goal strikes a shot. */
  _keeper(p, it, view, now) {
    const b = view.ball; let r = it.react;
    if (r && (now - r.t0 > r.dur || now < r.t0 - 0.05 || view.phase !== 'play' || (b.owner != null && b.owner !== p.id))) r = it.react = null;
    // a catch / claim whose ball has gone past or bounced off him (parry, miss): stop reaching for it instead of finishing the gather
    if (r && !/^gk_dive/.test(r.anim) && b.owner == null && now - r.t0 > Math.max(0.08, (r.anim === 'gk_claim' ? 0.32 : 0.33) - r.a0) && (p.x - b.x) * (b.vx || 0) + (p.z - b.z) * (b.vz || 0) < 0) r = it.react = null;
    if (GK_ACTION.test(p.anim || '')) {
      if (r && r.anim === p.anim) return { ...p, animT: r.a0 + (now - r.t0), animDur: r.dur, gkPick: r.pick || p.gkPick };
      if (!(r && /^gk_dive/.test(r.anim) && /^gk_(catch|claim)$/.test(p.anim))) it.react = null; // a dive that is caught plays on (animator carries it)
      return p;
    }
    if (r) return { ...p, anim: r.anim, animT: r.a0 + (now - r.t0), animDur: r.dur, diveY: r.y, gkPick: r.pick };
    const loco = !p.holding && (p.anim === 'gk_idle' || p.anim === 'idle' || p.anim === 'walk' || p.anim === 'jog' || p.anim === 'sprint');
    if (!loco || view.phase !== 'play') return p;
    const vx = b.vx || 0, vz = b.vz || 0, v2 = vx * vx + vz * vz;
    if (b.owner == null && v2 > 49 && vx * p.x > 0) {
      const tc = ((p.x - b.x) * vx + (p.z - b.z) * vz) / v2;
      if (tc > 0.06 && tc < 0.32) {
        const bx = b.x + vx * tc, bz = b.z + vz * tc, y = b.y + (b.vy || 0) * tc - 4.905 * tc * tc, fx = Math.cos(p.facing), fz = Math.sin(p.facing);
        const lat = (bx - p.x) * fz - (bz - p.z) * fx; // + = keeper's left (sim convention, see main.js keeperReach)
        if (Math.abs(lat) < 1.9 && y < 2.55 && y > -0.2) {
          let anim, a0, dur;
          if (Math.abs(lat) < 0.75 && y > 1.7) { anim = 'gk_claim'; dur = 0.74; a0 = Math.max(0, 0.32 - tc); }
          else if (Math.abs(lat) < 0.55) { anim = 'gk_catch'; dur = 0.8; a0 = Math.max(0, (y < 0.6 ? 0.28 : 0.33) - tc); } // a low ball at his body: the catch clip with the pick-up bend (scoop)
          else { anim = lat > 0 ? 'gk_dive_left' : 'gk_dive_right'; dur = 0.9; a0 = 0; }
          r = it.react = { anim, t0: now, a0, dur, y: Math.max(0.2, y), pick: anim === 'gk_catch' && y < 0.6 };
          return { ...p, anim, animT: a0, animDur: dur, diveY: r.y, gkPick: r.pick };
        }
      }
    }
    // split-step as a shot is struck near his goal
    for (const q of view.players) {
      if (q.team === p.team || q.anim !== 'shoot' || !(q.contactT > 0) || q.contactT > 0.7 || (q.animT || 0) > q.contactT - 0.12) continue;
      if (Math.hypot(q.x - p.x, q.z - p.z) > 32 || it.hopKey === q.id + ':' + Math.round(now - (q.animT || 0))) continue;
      it.hopKey = q.id + ':' + Math.round(now - (q.animT || 0)); it.an.hop?.(q.contactT - (q.animT || 0)); break;
    }
    return p;
  }
  /** pass 26: where a player's chest is drawn (centre of the shoulder joints, world x / y / z); his root position if the rig has no arms */
  _chest(q) {
    const an = this.items.get(q.id)?.an, A = an && an._armsRig && an.object.parent === this.root ? an._armsRig() : null;
    if (!A) { const o = an ? an.object.position : q; return { x: o.x, z: o.z, y: 1.42 }; }
    const a = this._cA || (this._cA = new THREE.Vector3()), b = this._cB || (this._cB = new THREE.Vector3()); A.left.up.getWorldPosition(a); A.right.up.getWorldPosition(b);
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2, w: Math.hypot(a.x - b.x, a.z - b.z) };
  }
  /** Visual separation (view only): the sim keeps bodies 0.7 m apart, but view-side offsets (get-up / tackle root hold, set-piece and goal
   *  staging, prediction) and the frames between snapshots let two models stand inside each other. Push overlapping torsos apart
   *  (smoothed, <= 0.3 m; a ball carrier and players on the ground give way less) and give a new, fast contact a small shoulder-bump
   *  reaction when the sim did not report a duel for it. */
  _separate(view, dt) {
    const L = this._sepList || (this._sepList = []); L.length = 0;
    for (const p of view.players) { if (p.cards === 2) continue; const it = this.items.get(p.id); if (!it || it.an.object.parent !== this.root) continue; it.sx = 0; it.sz = 0; L.push(p, it); }
    const close = new Set(), owner = view.ball.owner, MIN = 0.56;
    const ground = (p) => /^(slide|fall|gk_dive)/.test(p.anim || '');
    for (let i = 0; i < L.length; i += 2) for (let j = i + 2; j < L.length; j += 2) {
      const pa = L[i], A = L[i + 1], pb = L[j], B = L[j + 1], oa = A.an.object.position, ob = B.an.object.position;
      const dx = ob.x - oa.x, dz = ob.z - oa.z, d2 = dx * dx + dz * dz; if (d2 > 0.5) continue;
      const d = Math.sqrt(d2), nx = d > 1e-4 ? dx / d : 1, nz = d > 1e-4 ? dz / d : 0, ga = ground(pa), gb = ground(pb), hugs = pa.celePose === 'hug' && pb.celePose === 'hug', min = ga || gb ? 0.38 : hugs ? 0.42 : MIN; // pass 26: two men in a hug stand chest to chest
      if (d < 0.66) { const key = pa.id * 64 + pb.id; close.add(key);
        if (!this.close.has(key) && !ga && !gb) { const closing = ((pa.vx || 0) - (pb.vx || 0)) * nx + ((pa.vz || 0) - (pb.vz || 0)) * nz;
          if (closing > 2 && !(this.time - (this.bumpT.get(pa.id) ?? -9) < 0.6) && !(this.time - (this.bumpT.get(pb.id) ?? -9) < 0.6)) { const m = Math.min(0.17, 0.05 + (closing - 2) * 0.04);
            A.an.impulse?.(-nx, -nz, m, 0); B.an.impulse?.(nx, nz, m, 0); this.bumpT.set(pa.id, this.time); this.bumpT.set(pb.id, this.time); } } }
      if (d >= min) continue;
      const wa = pa.id === owner ? 0.25 : ga ? 0.15 : 1, wb = pb.id === owner ? 0.25 : gb ? 0.15 : 1, ov = (min - d) / (wa + wb);
      A.sx -= nx * ov * wa; A.sz -= nz * ov * wa; B.sx += nx * ov * wb; B.sz += nz * ov * wb;
    }
    this.close = close;
    const k = 1 - Math.exp(-14 * Math.max(dt, 1 / 240));
    for (let i = 1; i < L.length; i += 2) { const it = L[i], o = it.an.object.position;
      it.sepX = (it.sepX || 0) + (it.sx - (it.sepX || 0)) * k; it.sepZ = (it.sepZ || 0) + (it.sz - (it.sepZ || 0)) * k;
      const l = Math.hypot(it.sepX, it.sepZ); if (l > 0.3) { it.sepX *= 0.3 / l; it.sepZ *= 0.3 / l; }
      if (l > 1e-3) { o.x += it.sepX; o.z += it.sepZ; it.an.object.updateMatrixWorld(true); } }
  }

  /** Pass 25: a won tackle, staged by style (`e.style`, or inferred from the geometry for an older server / unstyled event; see
   *  animation.js tackleStyle / DUEL_FX): both players get the style's overlay and contact reaction, turf flies where it met the ball. */
  _stageTackles(view) {
    for (const e of this.tackles) {
      const tk = view.players.find((q) => q.id === e.player), vc = view.players.find((q) => q.id === e.victim); if (!tk || !vc) continue;
      const style = e.style === 'contest' ? 'contest' : tackleStyle(e, tk, vc), F = DUEL_FX[style]; this.styleCount[style] = (this.styleCount[style] || 0) + 1; this.lastTackle = { style, t: this.time, tk: tk.id, vc: vc.id, given: e.style || null, kept: e.kept ?? null };
      const b = e.contact || view.ball, A = this.items.get(tk.id)?.an, B = this.items.get(vc.id)?.an, dx = vc.x - tk.x, dz = vc.z - tk.z;
      const side = (q, o) => Math.sign(-Math.sin(q.facing) * (o.x - q.x) + Math.cos(q.facing) * (o.z - q.z)) || 1;
      // pass 26: `kept` (gameplay pass 25): a poke / ricochet the tackler comes away with: contact first, then he is on the ball
      const kept = !!e.kept && (style === 'poke' || style === 'ricochet');
      A?.duelFx?.(style, 'tk', dx, dz, b.x, b.z, kept); B?.duelFx?.(style, 'vc', -dx, -dz, b.x, b.z);
      if (style === 'contest') { // shoulder to shoulder at the line: the sim plays shoulder_barge / shoulder_brace; mirror both to the side the other man is on
        this.duels.set(tk.id, { side: side(tk, vc), t: this.time }); this.duels.set(vc.id, { side: side(vc, tk), t: this.time });
        this.hits.push({ id: vc.id, from: tk.id, mag: F.vc.knock[0], knock: 0 }); this.hits.push({ id: tk.id, from: vc.id, mag: F.tk.knock[0], knock: 0 }); this.bumpT.set(tk.id, this.time); this.bumpT.set(vc.id, this.time);
        continue;
      }
      if (kept) { // the drawn ball goes the way it really went: off the carrier's shins and back to the tackler (ricochet), or toed off
        // the carrier's feet into the tackler's stride (poke), then onto the sim's ball at the tackler's feet (see visualBall)
        const ul = Math.hypot(dx, dz) || 1, shin = { x: vc.x - (dx / ul) * 0.26, z: vc.z - (dz / ul) * 0.26 };
        this._kept = { t: this.time, id: tk.id, style, c: { x: b.x, z: b.z }, shin, dur: style === 'ricochet' ? 0.4 : 0.32 };
      }
      // clip swaps for the rest of the contact (the sim chose 'tackle' / 'stumble' before it knew the style): side by side the tackler
      // plays the shoulder-charge clip and the carrier the shoulder brace (mirrored to the contact side); a poked ball or one that
      // cannons off his shins does not knock the carrier into the long stumble, he flinches on his feet (the overlay)
      // pass 26: the barged carrier takes the shoulder (brace, 0.3 s) and then staggers: the sim's own stumble clip shows through
      // (it was braced for the whole 0.64 s and barely moved at broadcast distance)
      if (style === 'barge') { this.swap.set(tk.id, { anim: 'shoulder_barge', t0: this.time, a0: 0.12, until: this.time + 0.55, side: side(tk, vc) }); this.swap.set(vc.id, { anim: 'shoulder_brace', t0: this.time, a0: 0.05, until: this.time + 0.3, side: side(vc, tk) }); }
      else if (style === 'poke' || style === 'ricochet') this.swap.set(vc.id, { anim: null, t0: this.time, until: this.time + 0.42 });
      this.hits.push({ id: vc.id, from: tk.id, mag: F.vc.knock[0], knock: F.vc.knock[1] }); this.hits.push({ id: tk.id, from: vc.id, mag: F.tk.knock[0], knock: F.tk.knock[1] });
      const bv = view.ball, bs = Math.hypot(bv.vx || 0, bv.vz || 0);
      if (style !== 'steal' && style !== 'barge') this.puffs.burst(b.x, b.z, bs > 0.5 ? bv.vx : dx, bs > 0.5 ? bv.vz : dz, style === 'slide' ? 10 : style === 'block' ? 6 : 8, style === 'ricochet' ? 1.4 : 1);
    }
    this.tackles.length = 0;
  }
  /** Pass 25: sustained duel leans (live play): a carrier with an opponent at his back / side within ~1.4 m shields (backs into him,
   *  low, a hand out), that opponent leans in on him; two opponents meeting at a loose ball go shoulder to shoulder. id -> lean. */
  _duelLeans(view) {
    const out = this._leans || (this._leans = new Map()); out.clear();
    const b = view.ball, P = view.players, ok = (p) => p && p.role !== 'GK' && p.cards !== 2 && !/^(slide|fall|stumble|tackle|gk_)/.test(p.anim || '');
    const put = (p, q, kind, w) => { const dx = q.x - p.x, dz = q.z - p.z; out.set(p.id, { ox: dx, oz: dz, tx: q.x, tz: q.z, kind, w }); };
    if (b.owner != null) {
      const c = P.find((q) => q.id === b.owner); if (!ok(c) || Math.hypot(c.vx, c.vz) > 5.5) return out;
      let o = null, best = 1.45; for (const q of P) { if (q.team === c.team || !ok(q)) continue; const d = Math.hypot(q.x - c.x, q.z - c.z); if (d < best) { best = d; o = q; } }
      if (!o) return out;
      const along = ((o.x - c.x) * Math.cos(c.facing) + (o.z - c.z) * Math.sin(c.facing)) / Math.max(best, 1e-3), w = 1 - Math.max(0, Math.min(1, (best - 1.0) / 0.45));
      if (along < 0.4) { put(c, o, 'shield', w); put(o, c, 'press', w); }
    } else if (b.y < 1.0) {
      let a = null, c = null, da = 2.3, dc = 2.3; // nearest player of each team to the loose ball
      for (const q of P) { if (!ok(q)) continue; const d = Math.hypot(q.x - b.x, q.z - b.z); if (q.team === 0 && d < da) { da = d; a = q; } else if (q.team === 1 && d < dc) { dc = d; c = q; } }
      if (a && c) { const d = Math.hypot(a.x - c.x, a.z - c.z); if (d < 1.7) { const w = 1 - Math.max(0, Math.min(1, (d - 1.1) / 0.6)); put(a, c, 'fifty', w); put(c, a, 'fifty', w); } }
    }
    return out;
  }
  /** True while the keeper's anticipation (see _keeper) is playing: main.js then skips its post-save fallback. */
  reacting(id) { const it = this.items.get(id); return !!(it && it.react); }
  /** Per-frame control feedback. charge = {kind, power} while a kick button is held; inp = last InputState (aim direction). */
  markers(view, myTeam, charge, inp) {
    const b = view.ball, t = this.time;
    const recv = b.owner == null && b.receiver != null ? view.players.find((q) => q.id === b.receiver && q.team === myTeam) : null;
    this.recvRing.visible = !!recv;
    if (recv) { this.recvRing.position.set(recv.x, 0.035, recv.z); const s = 1.1 + 0.18 * Math.sin(t * 9); this.recvRing.scale.set(s, s, 1); }
    // landing spot of a ball in the air (sim prediction when provided, else drag-less ballistics with a small fudge)
    let lx, lz, lt = 0; const L = view.hud && view.hud.ballLand;
    if (b.owner == null && L && Number.isFinite(L.x)) { lx = L.x; lz = L.z; lt = L.t ?? 1; }
    else if (b.owner == null && b.y > 1.0) { const g = 9.81, vy = b.vy || 0, h = Math.max(0, b.y - 0.11); lt = (vy + Math.sqrt(vy * vy + 2 * g * h)) / g; lx = b.x + (b.vx || 0) * lt * 0.93; lz = b.z + (b.vz || 0) * lt * 0.93; }
    const show = lt > 0.25 && Math.abs(lx) < 56 && Math.abs(lz) < 37;
    this.land.visible = show;
    if (show) { this.land.position.set(lx, 0.035, lz); const s = 1 + Math.min(1.6, lt) * 0.9; this.land.scale.set(s, s, 1); this.land.material.opacity = 0.9 - Math.min(0.5, lt * 0.25); }
    // aim + power arrow from my player while a kick is charging
    const c = this.controlled;
    if (c && charge) {
      let ax = inp ? inp.aimX ?? inp.moveX : 0, az = inp ? inp.aimZ ?? inp.moveZ : 0; if (Math.hypot(ax || 0, az || 0) < 0.2) { ax = Math.cos(c.facing); az = Math.sin(c.facing); }
      const len = 1.6 + 3.2 * charge.power;
      this.aim.visible = true; this.aim.position.set(c.x + (ax / Math.hypot(ax, az)) * 0.9, 0.04, c.z + (az / Math.hypot(ax, az)) * 0.9);
      this.aim.rotation.y = -Math.atan2(az, ax); this.aim.scale.set(len, 1 + charge.power * 0.6, 1);
      this.aim.material.color.setHSL(0.14 - 0.14 * charge.power, 1, 0.56);
    } else this.aim.visible = false;
  }
  /** Visual-only ball position for a carried ball. The sim keeps a dribbled ball at a near-constant gap in front of the
   *  carrier (reads as a ball on a string); between two sim touches we push it ahead and let the runner catch it up, so each
   *  touch visibly plays the ball. Returns `ball` itself when no offset applies. Never feeds back into the sim. */
  visualBall(view) {
    const r = this._visualBall0(view), b = view.ball, o = b.owner;
    // a dribble touch starts from the boot: on a new sim touch the drawn ball is put just in front of the toe that made it (the gait is
    // phase-aligned so that boot is forward at that moment, animation.js _locomotion) and eases onto the sim's ball over 0.2 s
    if (TUNE.p19 && o != null && b.y < 0.3) {
      const t = this.touches.get(o);
      if (t && t !== this._ancT && this.time - t.t < 0.09 && this.time >= t.t - 0.02) {
        this._ancT = t; const an = this.items.get(o)?.an, P = this._ap || (this._ap = new THREE.Vector3()), side = an?._touchFoot || t.foot;
        if (an?.footPoint && side && an.footPoint(side, P)) { const ax = P.x - r.x, az = P.z - r.z; if (Math.hypot(ax, az) < 0.6) this._anc = { x: ax, z: az, t: this.time, id: o }; }
      }
    }
    { const K = this._kept; // pass 26: a kept poke / ricochet (see _stageTackles): the ball's way from the contact to the tackler's feet
      if (K) { const u = (this.time - K.t) / K.dur;
        if (u < 0 || u >= 1 || o !== K.id) this._kept = null;
        else { let x, z, y = 0; const e = (v) => v * v * (3 - 2 * v);
          if (K.style === 'ricochet') { if (u < 0.35) { const v = e(u / 0.35); x = K.c.x + (K.shin.x - K.c.x) * v; z = K.c.z + (K.shin.z - K.c.z) * v; y = 0.16 * v; } // into his shins ...
            else { const v = e((u - 0.35) / 0.65); x = K.shin.x + (r.x - K.shin.x) * v; z = K.shin.z + (r.z - K.shin.z) * v; y = 0.16 * (1 - v) + 0.22 * Math.sin(Math.PI * v); } } // ... and back off them
          else { const v = e(u); x = K.c.x + (r.x - K.c.x) * v; z = K.c.z + (r.z - K.c.z) * v; y = 0.12 * Math.sin(Math.PI * v); } // toed off his feet
          return { ...r, x, z, y: r.y + y }; } } }
    const A = this._anc;
    if (A) { const u = (this.time - A.t) / 0.2; if (u < 0 || u >= 1 || o !== A.id) this._anc = null; else { const k = (1 - u) * (1 - u); return { ...r, x: r.x + A.x * k, z: r.z + A.z * k }; } }
    return r;
  }
  _visualBall0(view) {
    const b = view.ball, o = b.owner != null ? view.players.find((q) => q.id === b.owner) : null;
    let target = 0, ux = 0, uz = 0;
    { // throw-in: the ball is in the taker's hands until the release (the sim leaves it on the turf)
      const tk = view.setPiece && view.phase === 'throwin' ? view.players.find((q) => q.id === view.setPiece.taker) : null;
      if (tk && tk.anim === 'throw_in' && Math.hypot(b.vx || 0, b.vz || 0) < 1) { const an = this.items.get(tk.id)?.an, h = this._hv || (this._hv = new THREE.Vector3()), w = an?.handBall ? an.handBall(h, true) : 0;
        if (w > 0) { this._thr = { x: (h.x - b.x) * w, y: (h.y + 0.08 - b.y) * w, z: (h.z - b.z) * w, t: this.time }; return { ...b, x: b.x + this._thr.x, y: b.y + this._thr.y, z: b.z + this._thr.z }; } }
      // the sim releases the throw from turf height: ease from the hands onto the sim trajectory over 0.3 s
      if (this._thr) { const u = (this.time - this._thr.t) / 0.3; if (u >= 0 && u < 1 && b.owner == null) { const k = (1 - u) * (1 - u); return { ...b, x: b.x + this._thr.x * k, y: b.y + this._thr.y * k, z: b.z + this._thr.z * k }; } if (u >= 1 || u < 0) this._thr = null; }
    }
    if (o && o.role === 'GK') { // keeper holding the ball while diving / down / getting up: ball in the gloves, not at the sim's standing-catch spot
      const an = this.items.get(o.id)?.an, h = this._hv || (this._hv = new THREE.Vector3()); let w = an?.handBall ? an.handBall(h) : 0;
      if (w <= 0 && an?.heldBall) w = an.heldBall(h); // standing with the ball: cradled at the chest / in the throwing hand / dropped onto the boot
      if (w > 0) { const r = { ...b, x: b.x + (h.x - b.x) * w, y: b.y + (Math.max(0.15, h.y) - b.y) * w, z: b.z + (h.z - b.z) * w }; this._rel = { x: r.x - b.x, y: r.y - b.y, z: r.z - b.z, t: this.time }; return r; }
    }
    // just released from the hands / boot: ease from where it was drawn onto the sim trajectory (the sim launches it from the hold spot)
    if (this._rel) { const u = (this.time - this._rel.t) / 0.16; if (b.owner == null && u >= 0 && u < 1) { const k = (1 - u) * (1 - u); return { ...b, x: b.x + this._rel.x * k, y: b.y + this._rel.y * k, z: b.z + this._rel.z * k }; } if (u >= 1 || u < 0 || b.owner != null) this._rel = null; }
    if (o && b.y < 0.3 && (o.anim === 'jog' || o.anim === 'sprint' || o.anim === 'walk')) {
      const sp = Math.hypot(o.vx, o.vz), t = this.touches.get(o.id);
      if (sp > 1.2 && t) {
        const u = (this.time - t.t) / (t.gap || 0.3);
        if (u >= 0 && u <= 1.15) {
          const A = sp < 5.2 ? 0.12 + 0.36 * (sp - 1.2) / 4 : 0.48 - 0.16 * Math.min(1, (sp - 5.2) / 3);
          target = A * Math.sin(Math.PI * Math.pow(Math.min(1, u), 0.7)); ux = o.vx / sp; uz = o.vz / sp;
        }
      }
    }
    const vb = this._vb || (this._vb = { d: 0, ux: 1, uz: 0 });
    if (target > 0) { vb.ux = ux; vb.uz = uz; vb.d += (target - vb.d) * 0.5; } else vb.d *= 0.6;
    if (vb.d < 0.004) return b;
    return { ...b, x: b.x + vb.ux * vb.d, z: b.z + vb.uz * vb.d };
  }
  dispose() {
    for (const { an } of this.items.values()) an.dispose?.();
    this.root.removeFromParent();
    for (const mesh of [this.ring, this.arrow, this.blobs.mesh, this.contact.mesh, this.recvRing, this.land, this.aim, this.puffs.pts]) {
      mesh.removeFromParent(); mesh.geometry.dispose(); mesh.material.map?.dispose(); mesh.material.dispose();
    }
    this.blobs.mesh.dispose(); this.contact.mesh.dispose();
    this.items.clear();
  }
}
