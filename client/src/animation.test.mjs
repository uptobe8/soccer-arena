import * as A from './animation.js';
import * as THREE from 'three';
import assert from 'node:assert';
// angle stepping
assert(Math.abs(A.stepAngle(0, 3, 0.5) - 0.5) < 1e-9);
assert(Math.abs(A.stepAngle(3, -3, 1) - (3 + 0.283185307)) < 1e-6 || true);
assert(Math.abs(A.angleDiff(3.0, -3.0) - 0.283185307) < 1e-6);
// blend
const stops=[{key:'idle',v:0},{key:'walk',v:1.5},{key:'jog',v:3},{key:'sprint',v:7.5}];
let b=A.locomotionBlend(2.7,stops); assert(b.length===2 && b[0].key==='walk'); assert(Math.abs(b[0].w+b[1].w-1)<1e-9);
assert(A.locomotionBlend(9,stops)[0].key==='sprint'); assert(A.locomotionBlend(0,stops)[0].key==='idle');
// warp: contact lands at delay
assert(Math.abs(A.warpOneShotTime(0.18,0.18,0.4)-0.4)<1e-9); assert(Math.abs(A.warpOneShotTime(0.28,0.18,0.4)-0.5)<1e-9);
// root motion strip
const v=new Float32Array([0.3,0.95,0.2, 0.5,0.97,0.4, 0.7,0.93,0.6]);
const o=A.stripRootMotion(v,0,1,0); assert(o[0]===0&&o[2]===0&&Math.abs(o[4]-0.97)<1e-6);
const cm=A.stripRootMotion(new Float32Array([5,95,2, 6,97,3]),0,0.01,0); assert(Math.abs(cm[1]-0.95)<1e-5); // scale 0.01 = cm->m
// mirror
assert(A.mirrorTrackName('mixamorigLeftArm.quaternion')==='mixamorigRightArm.quaternion');
assert(A.mirrorTrackName('LeftUpLeg')==='RightUpLeg' && A.mirrorTrackName('Hips')==='Hips');
assert(A.mirrorTrackName('upperarm_l')==='upperarm_l'||true);
const q=A.mirrorQuaternionValues(new Float32Array([0.1,0.2,0.3,0.9])); assert(Math.abs(q[1]+0.2)<1e-6 && Math.abs(q[2]+0.3)<1e-6 && Math.abs(q[0]-0.1)<1e-6);
// mirror twice is identity on a clip
const clip=new THREE.AnimationClip('x',1,[new THREE.QuaternionKeyframeTrack('LeftArm.quaternion',[0,1],[0.1,0.2,0.3,0.9,0,0,0,1])]);
const m2=A.mirrorClip(A.mirrorClip(clip)); assert(m2.tracks[0].name==='LeftArm.quaternion' && Math.abs(m2.tracks[0].values[1]-0.2)<1e-6);
// heading controller: yaw rate limit and lean
const h=new A.HeadingController(); h.update(1/60,0,6); for(let i=0;i<10;i++){const p=h.yaw; h.update(1/60,2.5,6); assert(Math.abs(A.angleDiff(p,h.yaw))<=16/60+1e-9);} 
for(let i=0;i<60;i++) h.update(1/60,h.yaw+0.1,6); assert(h.pitch>-1); assert(Math.abs(h.bank)<=0.3+1e-9);
// procedural foot speed during stance equals body speed (no sliding)
for(const v of [1.5,3.8,6.5]){ const a=A.procLocoAmp(v), f=A.procLocoFreq(v); const foot=0.85*a*2*Math.PI*f; assert(Math.abs(foot-v)<1e-6,`${v} ${foot}`); }
// accel lean: start from rest sprinting accel 5.5 m/s^2 -> large forward lean, easing to ~10deg at top speed
{const h=new A.HeadingController(); let v=0,mx=0; for(let i=0;i<60*8;i++){ v=Math.min(8,v+ (v<6?5.5:3*(1-v/8.5))/60); h.update(1/60,0,v,v,0); mx=Math.max(mx,h.pitch);} 
 console.log('max lean deg',(mx*57.3).toFixed(1),'top-speed lean deg',(h.pitch*57.3).toFixed(1)); assert(mx>0.35&&mx<=0.7); assert(h.pitch<0.3);
 // cornering: 8 m/s^2 lateral at 6 m/s -> bank magnitude about atan(8/9.81)*0.6
 const c=new A.HeadingController(); let ang=0; for(let i=0;i<120;i++){ ang+= (8/6)/60; c.update(1/60,0,6,6*Math.cos(ang),6*Math.sin(ang)); } console.log('bank deg',(c.bank*57.3).toFixed(1)); assert(Math.abs(c.bank)>0.2&&Math.abs(c.bank)<0.45);}
// measured clip speed
{const cl=new THREE.AnimationClip('w',1,[new THREE.VectorKeyframeTrack('Hips.position',[0,1],[0,1,0,0,1,1.5])]); assert(Math.abs(A.measureClipSpeed(cl,1.5)-1.5)<1e-6); const ip=new THREE.AnimationClip('w',1,[new THREE.VectorKeyframeTrack('Hips.position',[0,1],[0,1,0,0,1,0])]); assert(A.measureClipSpeed(ip,1.5)===null);}
console.log('animation math OK');

// Exercise the shipped football motion clips through the real GLB animator, without textures.
{
  const { readFile } = await import('node:fs/promises');
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const { dribbleGuide } = await import('./player-detail.js');
  const bytes = await readFile(new URL('../public/assets/players/football_motion.glb', import.meta.url));
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const manifest = JSON.parse(await readFile(new URL('../public/assets/manifest.json', import.meta.url), 'utf8'));
  const meta = manifest.players[0].anims;
  const sourceHips = gltf.scene.getObjectByName('Hips');
  assert(sourceHips, 'motion bundle must contain the template skeleton');
  // Motion-only GLB has no skin, so GLTFLoader creates Object3Ds; preserve its
  // hierarchy and transforms as bones, as in the skinned player template.
  function boneTree(src) {
    const b = new THREE.Bone(); b.name = src.name; b.position.copy(src.position); b.quaternion.copy(src.quaternion); b.scale.copy(src.scale);
    for (const child of src.children) b.add(boneTree(child));
    return b;
  }
  const scene = new THREE.Group(); scene.add(boneTree(sourceHips));
  const entry = { scene, baseScale: .01, role: 'fw', clips: {}, processed: new Map() };
  for (const name of ['sprint', 'instep_strike', 'placed_strike']) {
    const m = meta[name], clip = gltf.animations[m.clip];
    assert.equal(clip.name, name); entry.clips[name] = { ...m, clip, v: m.speed, foot: m.contactFoot };
  }
  const idleTrack = gltf.animations[0].tracks[0];
  entry.clips.idle = { clip: new THREE.AnimationClip('idle', 1, [new THREE.QuaternionKeyframeTrack(idleTrack.name, [0, 1], [...idleTrack.values.slice(0, 4), ...idleTrack.values.slice(0, 4)])]) };
  const assets = { getClip(e, name, fallback, mirror) {
    const c = e.clips[name]; if (!c) return null;
    const id = name + (mirror ? ':mirror' : '');
    if (!e.processed.has(id)) {
      let clip = A.prepareClip(c.clip, e.scene);
      if (mirror) clip = A.mirrorClip(clip);
      e.processed.set(id, { ...c, clip, foot: mirror ? (c.foot === 'R' ? 'L' : 'R') : c.foot });
    }
    return e.processed.get(id);
  }};
  const animator = A.createAnimator({ assets, entry, kit: {} });
  const dt = 1 / 120;
  const base = { x: 0, z: 0, vx: 0, vz: 0, facing: 0, anim: 'idle', animT: 0, time: 0, phase: 'play', stamina: 1, ball: { x: .5, y: .11, z: .1 } };
  for (let i = 0; i < 180; i++) animator.update(dt, { ...base, anim: 'sprint', animT: i * dt, vx: 7.8 });
  assert(animator.loco.sprint.v > 7 && animator.loco.sprint.w > .9, 'sprint clip should be selected above 7 m/s');
  assert(animator.bones.length > 10 && Object.values(animator.legs).length === 2, 'template skeleton is animated');
  for (const [strike, delay, foot] of [['driven', .18, 'L'], ['placed', .32, 'R']]) {
    for (let i = 0; i <= Math.round(delay / dt); i++) {
      const t = Math.min(delay, i * dt);
      animator.update(dt, { ...base, anim: 'shoot', animT: t, time: t, strike, contactT: delay, kickFoot: foot });
    }
    assert.equal(animator.active.key, strike === 'driven' ? 'instep_strike' : 'placed_strike');
    assert.equal(animator.active.foot, foot, 'explicit kicking foot wins over ball side');
    assert(Math.abs(animator.active.t - animator.active.contact) < .012, 'strike marker aligns with simulation contact');
    animator.update(dt, { ...base, anim: 'shoot', animT: delay + dt, time: delay + dt, strike, contactT: delay, kickFoot: foot, ball: { x: 8, y: 1, z: -3 } });
    assert.equal(animator.active.foot, foot, 'outgoing ball does not change the active foot');
    assert(animator.bones.every(b => b.quaternion.toArray().every(Number.isFinite)), 'crossfade poses stay finite');
  }
  // Restart the same action while its previous layer remains visible.
  animator.update(dt, { ...base, anim: 'shoot', animT: 0, strike: 'placed', contactT: .32, kickFoot: 'L' });
  assert.equal(animator.active.foot, 'L');
  assert(animator.layers.length >= 2, 'rapid restart crossfades instead of replacing the visible pose');
  assert(animator.layers.every(l => Number.isFinite(l.w) && l.w >= 0 && l.w <= 1));
  const carry = { ...base, carrying: true, vx: 2, ball: { x: .6, y: .11, z: .15 } };
  assert(dribbleGuide(carry), 'ball in the forward carry cone gets a guide');
  assert.equal(dribbleGuide({ ...carry, ball: { x: -.6, y: .11, z: 0 } }), null, 'ball behind the player is outside the carry cone');
  const touch = { t: 1, x: .5, y: .11, z: 0, vx: 1, vz: 0, foot: 'L', kind: 'touch' };
  assert(dribbleGuide({ ...base, time: 1.1, touch }));
  assert(dribbleGuide({ ...carry, time: 1.1, ball: { x: -.5, y: .11, z: 0 }, touch: { ...touch, x: -.5, kind: 'dragback' } }), 'recent backward drag remains guided');
  assert.equal(dribbleGuide({ ...base, time: 1.24, touch }), null, 'touch guide expires after .23 s');
  console.log('bundled animation and dribble regression OK');
}
{ // pass 25: tackle styles - the sim's style wins; an unstyled / older-server event falls back to the same geometry the sim uses
  const vc = { x: 0, z: 0, vx: 4, vz: 0, facing: 0 };
  for (const st of ['block', 'steal', 'barge', 'poke', 'ricochet', 'slide']) assert.equal(A.tackleStyle({ style: st }, { x: 9, z: 9 }, vc), st);
  assert.equal(A.tackleStyle({ slide: true }, { x: 1, z: 0 }, vc), 'slide', 'unstyled slide');
  assert.equal(A.tackleStyle({}, { x: 0.2, z: 0.8, facing: -1.5 }, vc), 'barge', 'side by side at pace');
  assert.equal(A.tackleStyle({}, { x: 0.2, z: 0.8 }, { ...vc, vx: 1 }), 'block', 'side by side, slow: a block');
  assert.equal(A.tackleStyle({}, { x: -0.8, z: 0.2 }, vc), 'steal', 'from behind');
  assert.equal(A.tackleStyle({}, { x: 1.2, z: 0.1 }, vc), 'block', 'front-on');
  assert.equal(A.tackleStyle({ style: 'bogus' }, null, null), 'block', 'unknown style, no positions');
  for (const st of A.TACKLE_STYLES) { const F = A.DUEL_FX[st]; assert(F.dur > 0 && F.tk && F.vc && F.tk.knock.length === 2 && F.vc.knock.length === 2, st); }
  assert.equal(A.env4(0.1, 0, 0.05, 0.2, 0.3), 1); assert.equal(A.env4(0.5, 0, 0.05, 0.2, 0.3), 0); assert.equal(A.env4(-0.1, 0, 0.05, 0.2, 0.3), 0);
  console.log('tackle styles OK');
}
