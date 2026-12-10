import * as THREE from 'three';
import { deliveryKind, deliveryTarget, deliveryVelocity } from '../../shared/setpieces.js';
import { BALL_R, createBall, setTopspin, stepBallPhysics } from '../../shared/ball.js';
import './setpieces.css';

const pose = new THREE.PerspectiveCamera();
const at = new THREE.Vector3(), desired = new THREE.Vector3();
const _f = new THREE.Vector3(), _h = new THREE.Vector3(), _t = new THREE.Vector3(), _d1 = new THREE.Vector3(), _d2 = new THREE.Vector3(), _p1 = new THREE.Vector3(), _p2 = new THREE.Vector3(), _p3 = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _UPV = new THREE.Vector3(0, 1, 0);
const LIMIT = 76;

export function restartInputBasis(r, team, standard) {
  if (!r?.aim || (r.team !== team && !r.penalty && !r.wallCount)) return standard;
  return { right: { x: 0, z: r.penalty && team !== r.team ? -r.dir : r.dir }, up: { x: r.dir, z: 0 } };
}

function targetSprite() {
  const c = document.createElement('canvas'); c.width = c.height = 96;
  const g = c.getContext('2d');
  g.strokeStyle = '#101b1f'; g.lineWidth = 9; g.beginPath(); g.arc(48, 48, 27, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = '#f7ed98'; g.lineWidth = 4; g.stroke();
  g.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI * 0.5;
    g.moveTo(48 + Math.cos(a) * 16, 48 + Math.sin(a) * 16); g.lineTo(48 + Math.cos(a) * 40, 48 + Math.sin(a) * 40);
  }
  g.stroke();
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
  sprite.renderOrder = 19;
  return sprite;
}

export class SetPieceView {
  constructor(scene, hud) {
    this.group = new THREE.Group(); scene.add(this.group); this.group.visible = false;
    this.reticle = targetSprite(); this.group.add(this.reticle);
    const geo = new THREE.BufferGeometry();
    this.path = new THREE.BufferAttribute(new Float32Array(LIMIT * 3), 3);
    geo.setAttribute('position', this.path); geo.setDrawRange(0, 0);
    this.guide = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xfdf3a6, size: 0.15, transparent: true, opacity: 0.95, depthWrite: false, toneMapped: false }));
    this.guide.frustumCulled = false; this.group.add(this.guide);
    this.panel = document.createElement('div'); this.panel.id = 'set-piece'; this.panel.hidden = true;
    this.panel.innerHTML = '<b></b><span></span><div class="delivery-power"><i></i></div>';
    hud.append(this.panel);
    this.label = this.panel.querySelector('b'); this.hint = this.panel.querySelector('span'); this.power = this.panel.querySelector('i');
    this.cameraPose = null; this.weight = 0; this.hold = 0; this.lastPath = ''; this.look = new THREE.Vector3();
  }

  /** a staged set-piece camera currently owns (most of) the frame */
  get camActive() { return !!this.cameraPose && this.weight > 0.3; }

  reset() {
    this.group.visible = false; this.panel.hidden = true; this.cameraPose = null; this.weight = 0; this.hold = 0; this.lastPath = ''; this.hideSide = null; this.box = null; this.cornerOn = false;
  }

  update(view, team, camera, charge, dt, usingPad = false) {
    const r = view.setPiece, own = r?.team === team;
    const shown = r?.aim && (own || r.penalty || r.wallCount > 0);
    // pass 21: the CPU's corners use the corner camera too (taker + box). On the broadcast camera the taker and the ball sat
    // off-screen for ~3 s; only the aiming panel / guide stay human-only.
    const camOn = !!(shown || (r?.aim && r.type === 'corner'));
    this.panel.hidden = !shown;
    this.group.visible = !!(shown && own && !r.humanTimeout);
    if (camOn) {
     if (shown) {
      const preview = r.delivery || charge;
      const kind = deliveryKind(r, preview?.kind), target = deliveryTarget(r, kind);
      const title = r.penalty ? 'Penalti' : r.type === 'corner' ? 'Saque de esquina' : r.indirect ? 'Tiro libre indirecto' : 'Tiro libre';
      const action = kind === 'shoot' ? 'Tiro' : kind === 'lob' ? 'Centro' : 'Pase raso';
      this.label.textContent = own ? title + '  /  ' + action : r.penalty ? 'Defiende el penalti' : 'Barrera defensiva';
      const tch = usingPad === 'touch'; // touch.js: on-screen stick + buttons
      const stick = tch ? 'Joystick' : usingPad ? 'Joystick izquierdo' : 'Flechas / WASD';
      if (own) {
        const shot = (tch ? 'Tiro' : usingPad ? 'B' : 'K') + ' para tirar';
        const pass = tch ? 'Centro para centrar o Pase para pasar' : usingPad ? 'Y para centrar o A para pasar' : 'I para centrar o Espacio para pasar';
        let buttons = shot + ', ' + pass;
        if (r.penalty) buttons = shot;
        else if (r.type === 'corner' || r.indirect) buttons = pass;
        this.hint.textContent = r.humanTimeout ? 'Un compañero reanuda el juego' : stick + ' para apuntar. Mantén y suelta ' + buttons + '.';
      } else if (r.penalty) {
        this.hint.textContent = r.dive ? 'Estirada iniciada' : (tch ? 'Joystick para mover · Entrada para estirarse' : usingPad ? 'Joystick izquierdo para mover · B para estirarse' : '← → para mover · H para estirarse');
      } else this.hint.textContent = tch ? 'Joystick para mover la barrera' : usingPad ? 'Joystick izquierdo para mover la barrera' : '← → para mover la barrera';
      this.power.style.transform = `scaleX(${preview?.power || 0})`;
      this.power.parentElement.hidden = !own || !preview;
      if (this.group.visible) {
        this.reticle.position.set(target.x, Math.max(target.y, 0.17), target.z);
        this.reticle.scale.setScalar(kind === 'shoot' ? 0.75 : 1.45);
        const power = preview?.power ?? 0.55;
        const key = [r.x, r.z, r.dir, kind, r.aim.side, r.aim.depth, Math.round(power * 30)].join('/');
        if (this.lastPath !== key) { this.drawPath(r, target, kind, power); this.lastPath = key; }
      }
     }
      const kind = deliveryKind(r, (r.delivery || charge)?.kind);
      this.cameraPose = this.stageCamera(r, own, camera.aspect || 16 / 9);
      // after the strike the shot stays on this camera and pans with the ball (a shot or cross: 1.3 s, a ground pass: 0.5 s), then eases back
      this.hold = kind === 'shoot' ? 1.3 : kind === 'lob' ? 0.7 : 0.5; this.look.copy(at);
      this.cornerOn = r.type === 'corner'; this.box = null;
    } else {
      // pass 23: a corner has just been delivered. Holding the low corner camera (it stands in the side stand behind the flag) and
      // panning it after the ball put the far stand in ~45% of the frame and swung through the hidden stand; instead CUT to a high
      // box angle from the broadcast side (19 m up, level with the edge of the area) that frames the whole box and the goal, hold it
      // while the ball is in / around the box, then ease back to the broadcast camera as usual.
      if (this.cornerOn && this.cameraPose && view.ball) { this.cornerOn = false; this.boxWait = 1.0; }
      // pass 25: the box angle is solved on the delivery's flight (landing zone), so wait (<= 1 s, on the corner camera) for the ball to be struck
      if (this.boxWait > 0 && view.ball) { this.boxWait -= dt; const b = view.ball; if (Math.hypot(b.vx || 0, b.vz || 0) > 4 || this.boxWait <= 0 || b.owner != null) { this.boxWait = 0; this.boxCam(b, camera, view.hud && view.hud.ballLand); } else this.hold = Math.max(this.hold, 0.1); }
      if (this.box) {
        const b = view.ball, B = this.box; B.t += dt; B.own = b && b.owner != null ? B.own + dt : 0;
        const out = !b || B.sx * b.x < 52.5 - 30 || Math.abs(b.z) > 36 || B.own > 0.6 || B.t > 4.5 || view.phase !== 'play';
        if (out) { this.box = null; this.hold = 0; }
        else {
          // pass 24: the solved lens fits the whole box (players ~15-30 px). After the first contact (the ball changes course or
          // somebody has it) once the ball drops below 2.6 m after its apex, or 0.8 s after the delivery, tighten ~22% (eased, ~0.8 s) and aim further toward the ball; the lens
          // re-opens just enough if the ball would leave the inner 80% of the frame.
          if (!B.tight && B.t > 0.12) {
            const h0 = Math.hypot(B.pvx, B.pvz), h1 = Math.hypot(b.vx || 0, b.vz || 0), turn = h0 > 1 && h1 > 1 ? ((B.pvx * b.vx + B.pvz * b.vz) / (h0 * h1)) : 1;
            if (b.owner != null || turn < 0.9 || Math.abs(h1 - h0) > 3.5 || (B.apex && b.y < 2.6) || B.t > 0.8) B.tight = true;
          }
          if ((b.vy || 0) < 0 && b.y > 1.6) B.apex = true;
          B.pvx = b.vx || 0; B.pvz = b.vz || 0;
          B.k += ((B.tight ? 1 : 0) - B.k) * (1 - Math.exp(-dt * 3.6));
          this.hold = 1; at.copy(B.T).lerp(_p3.set(b.x, Math.min(2.5, b.y * 0.4), b.z), 0.3 + 0.3 * B.k); this.look.lerp(at, 1 - Math.exp(-dt * 3)); pose.lookAt(this.look);
          let f = B.fov0 * (1 - (B.land ? 0.08 : 0.22) * B.k); pose.fov = f; pose.updateProjectionMatrix(); pose.updateMatrixWorld();
          _p1.set(b.x, Math.max(0.1, b.y), b.z).project(pose); const e = Math.max(Math.abs(_p1.x), Math.abs(_p1.y)), lim = B.land ? 0.86 : 0.8;
          if (e > lim && _p1.z < 1) f = Math.min(B.land ? B.fov0 * 1.4 : B.fov0, (Math.atan(Math.tan((f * Math.PI) / 360) * (e / lim)) * 360) / Math.PI);
          B.fov = B.fov === undefined ? f : B.fov + (f - B.fov) * Math.min(1, dt * (f > B.fov ? 8 : 5)); // opens quickly (ball near the edge), closes eased
          pose.fov = B.fov; pose.updateProjectionMatrix();
        }
      }
      this.hold = Math.max(0, this.hold - dt);
      if (this.hold > 0 && view.ball?.owner != null && !this.box) this.hold = Math.min(this.hold, 0.15); // somebody has it: hand back
      if (this.cameraPose && this.hold > 0 && view.ball && !this.box) {
        at.set(view.ball.x, Math.min(2.2, 0.5 + view.ball.y * 0.35), view.ball.z); // never tilt up into the roof after a lofted ball
        this.look.lerp(at, 1 - Math.exp(-dt * 4)); pose.lookAt(this.look);
      }
    }
    if (this.cameraPose) {
      this.weight = THREE.MathUtils.damp(this.weight, camOn || this.hold > 0 ? 1 : 0, camOn ? 12 : 3.2, dt);
      if (this.weight < 0.005) { this.cameraPose = null; return; }
      const rigQ = _q.copy(camera.quaternion);
      camera.position.lerp(this.cameraPose.position, this.weight);
      if (!camOn && this.hold <= 0 && view.ball) {
        // blending back to the gameplay camera: slerp between the gameplay orientation and a look AT THE BALL from the blended position
        // (slerping toward the set-piece pose swept the view through frames with neither the ball nor the controlled player in them)
        camera.lookAt(view.ball.x, Math.min(2.2, 0.5 + view.ball.y * 0.35), view.ball.z); _q2.copy(camera.quaternion);
        camera.quaternion.copy(rigQ).slerp(_q2, this.weight);
      } else camera.quaternion.slerp(this.cameraPose.quaternion, this.weight);
      camera.fov = THREE.MathUtils.lerp(camera.fov, this.cameraPose.fov, this.weight);
      camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    }
  }

  /** pass 23: high box camera after a corner delivery (see update). Stands on the broadcast side (the side the gameplay camera is on,
   *  whose stand is hidden anyway), lens and aim solved so both box corners, the goal and the ball fit inside 90% of the frame. */
  boxCam(b, camera, land = null) {
    const sx = Math.sign(b.x) || 1, gx = sx * 52.5, sc = Math.sign(camera.position.z) || 1, aspect = camera.aspect || 16 / 9;
    const nearC = Math.sign(b.z) === sc ? 1 : 0; // a corner on the camera's side: stand further from that flag (the ball there forced a wide lens)
    pose.position.set(gx - sx * (27 + 7 * nearC), 19 + 2 * nearC, sc * 44); pose.aspect = aspect; pose.fov = 40; pose.up.set(0, 1, 0);
    const T = _t.set(gx - sx * 10, 0, 0); pose.lookAt(T);
    // pass 25: frame the LANDING ZONE at the delivery, not the whole box (players were ~15 px there until the first contact). Where the
    // ball comes down: the sim's hud.ballLand when the snapshot has it, else drag-less ballistics (horizontal x0.93 for the drag). The fit
    // takes a ~6 x 7 m zone round it (+ the near goal frame for context) and the ball's flight from ~0.3 of the way, so the ball is in
    // frame for nearly all of the flight; the per-frame lens re-opens if the ball would leave the frame (update).
    const vx = b.vx || 0, vz = b.vz || 0, vy = b.vy || 0, g = 9.81, ft = land && Number.isFinite(land.t) && land.t > 0.2 ? land.t : (vy + Math.sqrt(vy * vy + 2 * g * Math.max(0, b.y - 0.2))) / g;
    const L = land && Number.isFinite(land.x) ? { x: land.x, z: land.z } : { x: b.x + vx * ft * 0.93, z: b.z + vz * ft * 0.93 };
    const ok = Number.isFinite(L.x) && Math.abs(L.x - gx) < 24 && Math.abs(L.z) < 24 && ft > 0.35 && ft < 3.5;
    let pts;
    if (ok) {
      const zx = Math.max(gx * sx - 1.0, Math.min(gx * sx - 3.5, L.x * sx)) * sx; // keep the zone off the goal line
      pts = [[L.x - sx * 3.5, 0, L.z - 3.5], [L.x - sx * 3.5, 0, L.z + 3.5], [zx + sx * 0.5, 0, L.z - 3.5], [zx + sx * 0.5, 0, L.z + 3.5], [L.x, 1.9, L.z], [gx, 2.44, Math.max(-3.66, Math.min(3.66, L.z))]];
      for (const u of [0.18, 0.4, 0.65, 0.85]) { const t = ft * u; pts.push([b.x + vx * t * (1 - 0.07 * u), Math.max(0.1, b.y + vy * t - 0.5 * g * t * t), b.z + vz * t * (1 - 0.07 * u)]); }
      this.boxLand = { x: L.x, z: L.z, t: ft };
    } else { pts = [[gx, 0, 20.2], [gx, 0, -20.2], [gx - sx * 16.5, 0, 20.2], [gx - sx * 16.5, 0, -20.2], [gx + sx * 1.5, 2.44, 3.66], [gx + sx * 1.5, 2.44, -3.66], [b.x, Math.max(0.1, b.y), b.z]]; this.boxLand = null; }
    for (let i = 0; i < 8; i++) {
      pose.updateProjectionMatrix(); pose.updateMatrixWorld();
      let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
      for (const p of pts) { _p1.set(p[0], p[1], p[2]).project(pose); x0 = Math.min(x0, _p1.x); x1 = Math.max(x1, _p1.x); y0 = Math.min(y0, _p1.y); y1 = Math.max(y1, _p1.y); }
      const th = Math.tan((pose.fov * Math.PI) / 360), tw = th * aspect;
      pose.rotateOnWorldAxis(_UPV, -Math.atan(((x0 + x1) / 2) * tw)); pose.rotateX(Math.atan(((y0 + y1) / 2) * th));
      const e = Math.max((x1 - x0) / 2, (y1 - y0) / 2);
      pose.fov = THREE.MathUtils.clamp((Math.atan((th * e) / 0.9) * 360) / Math.PI, ok ? 11 : 20, 62);
    }
    pose.updateProjectionMatrix(); pose.updateMatrixWorld();
    const d = pose.position.distanceTo(T);
    this.box = { t: 0, own: 0, sx, k: 0, tight: false, land: ok, apex: false, pvx: b.vx || 0, pvz: b.vz || 0, fov0: pose.fov, T: new THREE.Vector3().copy(pose.position).add(_d2.set(0, 0, -1).applyQuaternion(pose.quaternion).multiplyScalar(d)) };
    this.look.copy(this.box.T); this.cameraPose = pose; this.weight = 1; this.hideSide = sc > 0 ? 0 : 1;
  }

  stageCamera(r, own, aspect = 16 / 9) {
    const target = deliveryTarget({ ...r, aim: { side: 0, depth: 0 } }, deliveryKind(r));
    const dx = target.x - r.x, dz = target.z - r.z, len = Math.hypot(dx, dz) || 1;
    if (r.type === 'corner') {
      // pass 22: aim at the BOX, taker low in the frame (both teams). The pass-21 pose framed the line from the taker to the far side of
      // the delivery zone: the corner arc sat in the middle, the box and goal were squeezed into the top-left with empty grass between.
      // The taker and the box only line up on the line from the penalty area through the flag, and inside the boards' surround the
      // camera could stand just ~6 m behind the flag, where the taker and a box 45 m away cannot share a sane lens. So the camera now
      // stands ~14 m back on that line, 7 m up, in the side stand behind that flag, and main.js hides that stand (deck, crowd, its
      // corner and board, via hideSide) while this camera is up. Aim and lens are solved so the area between the penalty spot and the
      // six-yard box sits just above the centre, the taker's head at ~13% of the frame height (his back at the bottom of the frame).
      const gx = Math.sign(r.x) * 52.5, sx = Math.sign(r.x), sz = Math.sign(r.z) || 1;
      const T = _t.set(gx - sx * 9, 0.4, 0);
      const ox = r.x - T.x, oz = r.z - T.z, ol = Math.hypot(ox, oz) || 1, ux = ox / ol, uz = oz / ol;
      const back = Math.min(14, (sz * 48 - r.z) / uz);
      desired.set(r.x + ux * back, 7, r.z + uz * back);
      desired.x = THREE.MathUtils.clamp(desired.x, -57.5, 57.5); desired.z = THREE.MathUtils.clamp(desired.z, -48, 48);
      this.hideSide = sz > 0 ? 0 : 1;
      pose.position.copy(desired); pose.aspect = aspect; pose.fov = 30;
      const H = _h.set(r.x - (dx / len) * 1.4, 1.75, r.z - (dz / len) * 1.4);
      pose.lookAt(T);
      for (let i = 0; i < 16; i++) {
        pose.updateProjectionMatrix(); pose.updateMatrixWorld();
        const hh = _p1.copy(H).project(pose), t = _p2.copy(T).project(pose), th = Math.tan((pose.fov * Math.PI) / 360);
        const span = Math.max(0.05, t.y - hh.y);
        pose.fov = THREE.MathUtils.clamp((Math.atan(th * span / 0.88) * 360) / Math.PI, 22, 46);
        const sh = ((hh.y + 0.74) + (t.y - 0.14)) / 2; pose.rotateX(Math.atan(sh * th));
        pose.rotateOnWorldAxis(_UPV, -Math.atan(t.x * th * aspect) * 0.9);
      }
      pose.updateProjectionMatrix(); pose.updateMatrixWorld();
      at.copy(pose.position).add(_d2.set(0, 0, -1).applyQuaternion(pose.quaternion).multiplyScalar(30));
      return pose;
    }
    this.hideSide = null;
    if (r.penalty && !own) {
      desired.set(target.x + r.dir * 6.6, 4.1, 0);
      at.set(r.x, 0.6, r.z);
    } else {
      const corner = r.type === 'corner';
      // free kick: raised (6.8 m) and further back so ball, taker, wall and goal are framed together over the wall; the old 3.45 m camera
      // hid the goal behind the wall and the crowd filled half the frame. Corner: a little higher too (5.2 m, was 3.6).
      const back = corner ? 13 : 11;
      const shoulder = corner ? 1 : 1.6;
      desired.set(r.x - (dx * back - dz * shoulder) / len, corner ? 5.2 : 6.8, r.z - (dz * back + dx * shoulder) / len);
      const ahead = corner ? 0.4 : Math.min(0.42, 7.5 / len);
      at.set(r.x + dx * ahead, corner ? 0.75 : 0.6, r.z + dz * ahead); // corner: higher and aimed into the box (the old low shot looked along the goal line; the box was a strip at the edge)
    }
    // stay inside the advertising boards' surround: a camera placed in the stand rendered the crowd at point-blank range (the tab stalled / crashed)
    desired.x = THREE.MathUtils.clamp(desired.x, -58.5, 58.5); desired.z = THREE.MathUtils.clamp(desired.z, -39.5, 39.5);
    pose.position.copy(desired); pose.lookAt(at);
    pose.fov = r.type === 'corner' ? 50 : r.penalty && !own ? 44 : 36;
    return pose;
  }

  drawPath(r, target, kind, power) {
    const launch = deliveryVelocity(r, target, kind, power);
    const b = Object.assign(createBall(), { x: r.x, z: r.z, vx: launch.vx, vy: launch.vy, vz: launch.vz });
    const length = Math.hypot(target.x - r.x, target.z - r.z);
    const speed = Math.hypot(b.vx, b.vz);
    setTopspin(b, b.vx / speed, b.vz / speed, launch.top);
    let n = 0;
    while (n < LIMIT) {
      this.path.setXYZ(n++, b.x, Math.max(0.16, b.y), b.z);
      stepBallPhysics(b, 1 / 30);
      if ((kind === 'lob' && n > 3 && b.y <= BALL_R + 0.07) || Math.hypot(b.x - r.x, b.z - r.z) >= length || Math.hypot(b.vx, b.vz) < 0.7) break;
    }
    this.path.needsUpdate = true; this.guide.geometry.setDrawRange(0, n);
  }
}
