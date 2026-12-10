import * as A from "./animation.js";
import * as THREE from "three";
import assert from "node:assert";
const { readFile } = await import("node:fs/promises");
const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
const manifest = JSON.parse(
  await readFile(
    new URL("../public/assets/manifest.json", import.meta.url),
    "utf8",
  ),
);
const meta = manifest.players[0].anims;
// Decode geometry and skin in Node; placeholder images avoid requiring a DOM.
globalThis.self = globalThis;
globalThis.Image = class {
  width = 1;
  height = 1;
  set src(_) {
    queueMicrotask(() => this.onload?.());
  }
  addEventListener(n, fn) {
    this["on" + n] = fn;
  }
  removeEventListener() {}
};
const playerBytes = await readFile(
  new URL("../public/" + manifest.players[0].model, import.meta.url),
);
const warn = console.warn,
  error = console.error;
console.warn = () => {};
console.error = () => {};
const player = await new GLTFLoader().parseAsync(
  playerBytes.buffer.slice(
    playerBytes.byteOffset,
    playerBytes.byteOffset + playerBytes.byteLength,
  ),
  "",
);
console.warn = warn;
console.error = error;
const scene = player.scene,
  box = new THREE.Box3().setFromObject(scene);
const baseScale = manifest.players[0].height / (box.max.y - box.min.y);
let hips;
scene.traverse((o) => {
  if (!hips && o.isBone && !(o.parent && o.parent.isBone)) hips = o;
});
assert(
  hips && scene.getObjectByProperty("isSkinnedMesh", true),
  "real skinned player loaded",
);
const entry = {
  scene,
  baseScale,
  hipsY: hips.position.y,
  role: "fw",
  clips: {},
  processed: new Map(),
};
for (const name of ["idle", "walk", "jog", "run", "sprint"]) {
  const m = meta[name],
    data = await readFile(new URL("../public/" + m.file, import.meta.url));
  const src = await new GLTFLoader().parseAsync(
    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    "",
  );
  entry.clips[name] = {
    ...m,
    clip: src.animations[m.clip || 0],
    v: m.speed,
    off: m.footContacts?.L?.[0],
  };
}
const assets = {
  getClip(e, name, fallback, mirror) {
    const c = e.clips[name];
    if (!c) return null;
    const id = name + (mirror ? ":mirror" : "");
    if (!e.processed.has(id)) {
      let clip = A.prepareClip(c.clip, e.scene, {
        yScale: c.srcHipsY ? e.hipsY / c.srcHipsY : 1,
        removeYaw: true,
      });
      if (mirror) clip = A.mirrorClip(clip);
      const measured =
        name === "idle"
          ? null
          : A.measureStanceSpeed(e.scene, clip, e.baseScale, c.cycles || 1);
      const v =
        measured && Math.abs(measured) > 0.3 && Math.abs(measured) < 14
          ? Math.abs(measured)
          : c.v;
      e.processed.set(id, {
        ...c,
        v,
        clip,
        foot: mirror ? (c.foot === "R" ? "L" : "R") : c.foot,
      });
    }
    return e.processed.get(id);
  },
};

for (const speed of [1, 5, 7]) {
  const a = A.createAnimator({ assets, entry, kit: {} });
  a.phases.f = 0;
  a.idleT = 0;
  const dt = 1 / 120;
  let prev = {},
    ds = 0,
    n = 0,
    commonDist = 0,
    commonN = 0,
    commonMaxHeight = 0;
  for (let i = 0; i < 600; i++) {
    a.update(dt, {
      x: speed * i * dt,
      z: 0,
      vx: speed,
      vz: 0,
      facing: 0,
      anim: "run",
      animT: i * dt,
      time: i * dt,
      phase: "play",
      stamina: 1,
    });
    a.object.updateMatrixWorld(true);
    for (const side of ["left", "right"]) {
      const p = new THREE.Vector3();
      a.legs[side].foot.getWorldPosition(p);
      const leg = a.legs[side];
      if (i > 120 && leg.stance && prev[side]) {
        ds += Math.hypot(p.x - prev[side].x, p.z - prev[side].z);
        n++;
      }
      // Same central heel-down interval for both implementations; do not use
      // either implementation's stance flag to select measurement frames.
      const heelPhase = (a.phase + (side === "right" ? 0.5 : 0)) % 1;
      if (
        speed === 1 &&
        i > 120 &&
        heelPhase >= 0.75 &&
        heelPhase < 0.9 &&
        prev[side]
      ) {
        commonDist += Math.hypot(p.x - prev[side].x, p.z - prev[side].z);
        commonMaxHeight = Math.max(commonMaxHeight, p.y);
        commonN++;
      }
      prev[side] = p;
    }
  }
  if (speed === 1) {
    console.log(
      `common heel window: ${(commonDist / commonN / dt).toFixed(3)} m/s (${commonN} frames, max ankle height ${commonMaxHeight.toFixed(3)} m)`,
    );
    assert(commonN === 150 && commonMaxHeight < 0.15);
    assert(
      commonDist / commonN / dt < 0.35,
      "supported heel drift exceeded bound",
    );
  }
  const drift = ds / n / dt;
  console.log(
    `speed ${speed}: stance speed ${drift.toFixed(3)} m/s (${n} frames)`,
  );
  assert(
    drift < (speed === 1 ? 0.35 : speed === 5 ? 0.8 : 0.55),
    "stance drift exceeded measured bound",
  );
  a.dispose();
}
{
  const a = A.createAnimator({ assets, entry, kit: {} });
  const dt = 1 / 120;
  const s = {
    x: 0,
    z: 0,
    vx: 2,
    vz: 0,
    facing: 0,
    anim: "jog",
    animT: 0,
    time: 0,
    phase: "play",
    stamina: 1,
    carrying: true,
    ball: { x: 0.6, y: 0.11, z: 0.12 },
  };
  for (let i = 0; i < 120; i++)
    a.update(dt, {
      ...s,
      x: i * dt * 2,
      time: i * dt,
      ball: { x: i * dt * 2 + 0.6, y: 0.11, z: 0.12 },
    });
  assert.equal(
    a.guide,
    null,
    "no foot correction between authoritative touches",
  );
  const t = 1,
    ball = { x: 2.6, y: 0.11, z: 0.12 };
  a.update(dt, {
    ...s,
    x: 2,
    time: t,
    ball,
    touch: {
      t,
      x: ball.x,
      y: ball.y,
      z: ball.z,
      vx: 2,
      vz: 0,
      foot: "R",
      kind: "dribble",
    },
  });
  assert.equal(a.guide.foot, "R", "authoritative foot");
  assert(
    Number.isFinite(a.legs.right.foot.getWorldPosition(new THREE.Vector3()).x),
  );
  a.dispose();
}

// Rapid turn / stop transitions must not teleport the boot across a frame.
{
  const a = A.createAnimator({ assets, entry, kit: {} });
  a.phases.f = 0;
  a.idleT = 0;
  const dt = 1 / 120;
  let x = 0,
    z = 0,
    prev = {},
    maxStep = 0;
  for (let i = 0; i < 480; i++) {
    const part = Math.floor(i / 60) % 4,
      vx = part === 0 ? 1 : part === 2 ? -1 : 0,
      vz = part === 1 ? 1 : part === 3 ? -1 : 0;
    x += vx * dt;
    z += vz * dt;
    a.update(dt, {
      x,
      z,
      vx,
      vz,
      facing: Math.atan2(vz, vx),
      anim: "walk",
      animT: i * dt,
      time: i * dt,
      phase: "play",
      stamina: 1,
    });
    a.object.updateMatrixWorld(true);
    for (const side of ["left", "right"]) {
      const p = new THREE.Vector3();
      a.legs[side].foot.getWorldPosition(p);
      if (prev[side] && i > 10)
        maxStep = Math.max(maxStep, p.distanceTo(prev[side]));
      prev[side] = p;
    }
  }
  console.log(`turn maximum boot step ${(maxStep * 100).toFixed(1)} cm/frame`);
  assert(maxStep < 0.12, "turn foot must not snap");
  a.dispose();
}
