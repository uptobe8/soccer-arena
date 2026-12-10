import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const loader = new GLTFLoader();
const portraits = new Map();
const bodies = new WeakMap();

export function showPlayerPortrait(image, id) {
  const next = id || '';
  if (image.dataset.portrait === next) return;
  image.dataset.portrait = next;
  image.hidden = true;
  if (!id) { image.removeAttribute('src'); return; }
  image.onload = () => { if (image.dataset.portrait === id) image.hidden = false; };
  image.onerror = () => { image.hidden = true; };
  image.src = '/assets/portraits/' + encodeURIComponent(id) + '.webp';
}

// Exhibition players share the same kit buffers as their teammates. Only the index
// changes so the original face can be removed while its neck keeps deforming.
function bodyBelowHead(geometry, chin) {
  if (bodies.has(geometry)) return bodies.get(geometry);
  const position = geometry.attributes.position, original = geometry.index;
  const kept = [];
  const body = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(geometry.attributes)) body.setAttribute(name, attribute);
  body.morphAttributes = geometry.morphAttributes;
  body.morphTargetsRelative = geometry.morphTargetsRelative;
  const groups = geometry.groups.length ? geometry.groups : [{ start: 0, count: original?.count ?? position.count, materialIndex: 0 }];
  for (const group of groups) {
    const start = kept.length;
    for (let i = group.start; i < group.start + group.count; i += 3) {
      const a = original ? original.getX(i) : i, b = original ? original.getX(i+1) : i+1, c = original ? original.getX(i+2) : i+2;
      if ((position.getY(a) + position.getY(b) + position.getY(c)) / 3 > chin.y &&
          Math.abs((position.getX(a) + position.getX(b) + position.getX(c)) / 3 - chin.x) < chin.radius) continue;
      kept.push(a, b, c);
    }
    body.addGroup(start, kept.length - start, group.materialIndex);
  }
  body.setIndex(kept);
  body.boundingBox = geometry.boundingBox?.clone() ?? null;
  body.boundingSphere = geometry.boundingSphere?.clone() ?? null;
  bodies.set(geometry, body);
  return body;
}

// Build the mount from the bind pose, before the asynchronous model download.
// The head then inherits the existing rig's look, jumps, falls and celebrations.
export function attachPortrait(model, head, id) {
  if (!head || !/^[a-z]+(?:-[a-z]+)+$/.test(id)) return;
  const tip = head.children.find(child => /head.?end/i.test(child.name));
  if (!tip) return;
  model.updateWorldMatrix(true, true);
  const anchor = head.getWorldPosition(new THREE.Vector3());
  const crown = tip.getWorldPosition(new THREE.Vector3());
  const height = (crown.y - anchor.y) * 1.16;
  if (!(height > 0)) return;
  anchor.z += (crown.z - anchor.z) * .16;
  anchor.y -= height * .05;
  const pose = new THREE.Matrix4().makeScale(height, height, height).setPosition(anchor);
  const mount = new THREE.Group();
  mount.name = 'Portrait-' + id;
  mount.matrix.copy(head.matrixWorld).invert().multiply(pose).decompose(mount.position, mount.quaternion, mount.scale);
  head.add(mount);
  const cuts = [];
  model.traverse(mesh => {
    if (!mesh.isSkinnedMesh) return;
    const local = mesh.worldToLocal(anchor.clone());
    const side = mesh.worldToLocal(anchor.clone().add(new THREE.Vector3(height * .75, 0, 0)));
    cuts.push({ mesh, chin: { x: local.x, y: local.y + Math.abs(side.x-local.x)*.06, radius: Math.abs(side.x-local.x) } });
  });
  if (!portraits.has(id)) {
    portraits.set(id, loader.loadAsync('/assets/players/exhibition/' + id + '.glb').then(gltf => gltf.scene)
      .catch(error => { portraits.delete(id); console.warn('Could not load exhibition portrait', id, error); return null; }));
  }
  portraits.get(id).then(source => {
    if (!source || !model.parent) return;
    const portrait = source.clone();
    portrait.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    for (const { mesh, chin } of cuts) mesh.geometry = bodyBelowHead(mesh.geometry, chin);
    mount.add(portrait);
  });
}
