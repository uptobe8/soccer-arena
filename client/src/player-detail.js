// Small bind-space deformations on the original one-piece skinned kits.
// Morph buffers are shared by all clones of a rig. Only the weights are per player.
import * as THREE from 'three';

const band = (x, center, radius) => Math.max(0, 1 - ((x - center) / radius) ** 2);
const fade = THREE.MathUtils.smoothstep;
const names = ['shirtFold', 'shirtFlutter', 'hairSway', 'faceEffort', 'faceSmile', 'shirtTugLeft', 'shirtTugRight'];

export function preparePlayerDetails(root) {
  root.traverse(mesh => {
    if (!mesh.isSkinnedMesh || mesh.geometry.morphAttributes.position?.length) return;
    const geo = mesh.geometry, { position: pos, normal, skinIndex, skinWeight } = geo.attributes;
    if (!normal || !skinIndex || !skinWeight) return;
    geo.computeBoundingBox();
    const box = geo.boundingBox, height = box.max.y - box.min.y;
    if (height <= 0) return;
    const targets = names.map(() => new Float32Array(pos.count * 3));
    const head = mesh.skeleton.bones.findIndex(b => /^(mixamorig[:_]?)?head$/i.test(b.name));
    for (let i = 0; i < pos.count; i++) {
      const y = (pos.getY(i) - box.min.y) / height, x = pos.getX(i) / height, z = pos.getZ(i) / height;
      const seam = band(y, .626, .093) * band(x, 0, .136);
      const phi = y * 109 + x * 47 + z * 18;
      for (let k = 0; k < 2; k++) {
        const wave = (k ? Math.cos(phi) : Math.sin(phi)) * seam * height * .006;
        targets[k][3*i] = normal.getX(i) * wave;
        targets[k][3*i+1] = wave * .30;
        targets[k][3*i+2] = normal.getZ(i) * wave;
      }
      for (let k = 0; k < 2; k++) {
        const side = k ? -1 : 1;
        const grip = band(y,.68,.082) * band(x,side*.070,.08) * fade(-normal.getZ(i),-.20,.60);
        targets[5+k][3*i] = side * grip * height * .013;
        targets[5+k][3*i+1] = grip * height * .009;
        targets[5+k][3*i+2] = -grip * height * .043;
      }
      if (y < .83 || head < 0) continue;
      let mask = 0;
      for (let k = 0; k < 4; k++) if (skinIndex.getComponent(i,k) === head) mask += skinWeight.getComponent(i,k);
      const crown = fade(y, .945, .993) * mask;
      targets[2][3*i] = crown * height * .0045;
      targets[2][3*i+2] = -crown * height * .006;
      const front = mask * fade(normal.getZ(i), .05, .55);
      const mouth = front * band(y,.886,.016) * band(x,0,.036);
      const brow = front * band(y,.934,.012) * band(Math.abs(x),.020,.019);
      targets[3][3*i+1] = -height*(.0038*mouth + .0022*brow);
      targets[3][3*i+2] = height*.0017*mouth;
      const corner = mouth * fade(Math.abs(x), .004, .026);
      targets[4][3*i] = Math.sign(x)*corner*height*.0028;
      targets[4][3*i+1] = corner*height*.004;
    }
    geo.morphTargetsRelative = true;
    geo.morphAttributes.position = targets.map((array,i) => {
      const attr = new THREE.BufferAttribute(array,3); attr.name = names[i]; return attr;
    });
    mesh.updateMorphTargets();
  });
}

export function animatePlayerDetails(meshes, time, speed, accel, bank, effort, celebrating, tug = 0) {
  const movement = Math.min(1, .16 + speed / 7.6);
  for (const mesh of meshes) {
    const w = mesh.morphTargetInfluences;
    w[0] = movement * Math.sin(time*12);
    w[1] = movement * Math.cos(time*12);
    w[2] = THREE.MathUtils.clamp(.12*accel + bank + movement*.28*Math.sin(time*11), -1, 1);
    w[3] = effort;
    w[4] = celebrating ? 1 : 0;
    w[5] = Math.max(0, -tug);
    w[6] = Math.max(0, tug);
  }
}

// Local foot guide for a carry. Contact coordinates stay in world space while the ball departs.
export function dribbleGuide(s) {
  const recent = s.touch, age = recent ? Math.max(0, s.time - recent.t) : Infinity;
  if (recent && age < .23) {
    const t = age / .23, pulse = Math.sin(Math.PI*t);
    const v = Math.hypot(recent.vx, recent.vz), dx = v > .1 ? recent.vx/v : Math.cos(s.facing), dz = v > .1 ? recent.vz/v : Math.sin(s.facing);
    const trick = ['cut','stepover','roll','dragback','knock'].includes(recent.kind);
    const sweep = recent.kind === 'stepover' || recent.kind === 'roll' ? .17*pulse*(recent.foot==='R' ? 1 : -1) : 0;
    return { foot: recent.foot, x: recent.x + dx*(.20*pulse-.10) - dz*sweep,
      y: Math.min(.55, Math.max(.1, recent.y)) + pulse*(trick ? .16 : .072), z: recent.z + dz*(.20*pulse-.10) + dx*sweep,
      weight: 1 - fade(t,.18,1), lean: trick ? pulse*.16*(recent.foot==='R' ? -1 : 1) : 0 };
  }
  if (!s.carrying || !s.ball || s.ball.y > .45 || Math.hypot(s.vx,s.vz) < .6) return null;
  const dx = s.ball.x - s.x, dz = s.ball.z - s.z, d = Math.hypot(dx,dz);
  if (d > 1.05 || dx*Math.cos(s.facing) + dz*Math.sin(s.facing) < -.12) return null;
  const side = dz*Math.cos(s.facing)-dx*Math.sin(s.facing);
  return { foot: Math.abs(side) > .10 ? (side > 0 ? 'R' : 'L') : (recent?.foot === 'R' ? 'L' : 'R'),
    x:s.ball.x-.10*Math.cos(s.facing), y:.13, z:s.ball.z-.10*Math.sin(s.facing), weight:.65*(1-fade(d,.55,1.05)), lean:0 };
}
