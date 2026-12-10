import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

// Broadcast colour grade (display-referred, after tone mapping): vignette, gentle S-curve, split tone (cool shadows / warm
// highlights), mild global saturation and a selective pull-back of the over-saturated turf green (the old grade boosted every
// colour by 18%, which made the grass read as a flat cartoon green). Shared by the fused output pass and the ?post=stock chain.
const GRADE_GLSL = `
vec3 pnGrade( vec3 c, vec2 uv, float darkness ) {
  vec2 d = uv - 0.5; float v = smoothstep( 0.85, 0.2, length( d * vec2( 1.1, 1.0 ) ) );
  c *= mix( 1.0 - darkness, 1.0, v );
  c = clamp( c, 0.0, 1.0 );
  c = mix( c, c * c * ( 3.0 - 2.0 * c ), 0.1 );
  c = c * 1.06 + 0.005;
  float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
  c *= mix( vec3( 0.975, 1.0, 1.035 ), vec3( 1.035, 1.0, 0.955 ), smoothstep( 0.15, 0.75, l ) );
  float green = clamp( ( c.g - max( c.r, c.b ) ) * 2.2, 0.0, 1.0 );
  c = mix( vec3( l ), c, 1.1 - 0.16 * green );
  return c;
}`;
const VignetteGrade = {
  uniforms: { tDiffuse: { value: null }, darkness: { value: 0.12 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float darkness; varying vec2 vUv;${GRADE_GLSL}
    void main(){ vec4 c=texture2D(tDiffuse,vUv); c.rgb=pnGrade(c.rgb,vUv,darkness); gl_FragColor=c; }`,
};
/** quality presets: low = no post / 1x / small shadow map / thin crowd; medium = post at 1x, 2k shadows; high = device resolution, 4k shadows */
export const QUALITY_LEVELS = ['low', 'medium', 'high'];

export function createRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  // PCFSoft costs ~10 ms/frame at retina resolution on an M-series GPU (measured: 18 ms -> 8 ms with plain PCF); it was the reason High fell to ~30 fps
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x03050a);
  scene.fog = new THREE.FogExp2(0x0a0e1a, 0.0034); // a touch more haze: depth falloff on the stands
  const camera = new THREE.PerspectiveCamera(20, 1, 0.5, 700);
  camera.position.set(0, 12, 57);
  scene.userData.playerCamera = camera;

  // environment: dark night sky with four bright floodlight panels (gives grass a soft specular sheen; stays dim elsewhere)
  const envScene = new THREE.Scene();
  const dome = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), new THREE.MeshBasicMaterial({ side: THREE.BackSide, vertexColors: true }));
  { const pos = dome.geometry.attributes.position, col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) { const y = pos.getY(i) / 50, t = Math.max(0, y); col[i * 3] = 0.02 + 0.03 * (1 - t); col[i * 3 + 1] = 0.035 + 0.04 * (1 - t); col[i * 3 + 2] = 0.07 + 0.08 * (1 - t); }
    dome.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3)); }
  envScene.add(dome);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(14, 9), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.95, 0.82).multiplyScalar(14), side: THREE.DoubleSide }));
    p.position.set(sx * 34, 22, sz * 28); p.lookAt(0, 0, 0); envScene.add(p);
  }
  // the environment map is GPU-rendered (PMREM render target): it is regenerated after a WebGL context loss (api.restore)
  let envRT = null;
  const buildEnv = () => { const pm = new THREE.PMREMGenerator(renderer); const old = envRT; envRT = pm.fromScene(envScene, 0.04); scene.environment = envRT.texture; pm.dispose(); if (old) old.dispose(); };
  buildEnv();
  scene.environmentIntensity = 0.12;

  const hemi = new THREE.HemisphereLight(0x5a6c98, 0x14201a, 0.82);
  scene.add(hemi);
  // key light: shadow-casting floodlight that follows the ball (offset like a corner tower); other floodlights are shadowless + fake blob shadows
  const key = new THREE.SpotLight(0xfff0dc, 1.9, 0, 0.22, 0.7, 0);
  key.castShadow = true;
  key.shadow.camera.near = 40; key.shadow.camera.far = 260;
  key.shadow.bias = -0.0002; key.shadow.normalBias = 0.03; key.shadow.radius = 3;
  scene.add(key, key.target);
  const keyOffset = new THREE.Vector3(-78, 46, -58);

  // composer
  const size = new THREE.Vector2();
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.4, 0.8, 0.95);
  composer.addPass(bloom);
  // Post chain in ONE full-screen pass to the canvas: scene + bloom -> tone map -> sRGB -> vignette/grade. The stock chain blended the
  // bloom back into the multisampled half-float scene target (a second MSAA resolve), ran OutputPass into another multisampled
  // target (third resolve) and then a separate vignette pass: ~2.5 ms of GPU time per frame at retina resolution for the same image.
  // ?post=stock keeps the old chain (debug / pixel comparison).
  if (new URLSearchParams(typeof location !== 'undefined' ? location.search : '').get('post') === 'stock') {
    composer.addPass(new OutputPass());
    composer.addPass(new ShaderPass(VignetteGrade));
  } else {
    const quadRender = bloom.fsQuad.render.bind(bloom.fsQuad);
    bloom.fsQuad.render = (r) => { if (bloom.fsQuad.material !== bloom.blendMaterial) quadRender(r); }; // skip the additive blend into the scene target
    const out = new OutputPass(), fs = out.material.fragmentShader, m0 = 'gl_FragColor = texture2D( tDiffuse, vUv );', end = fs.lastIndexOf('}');
    if (fs.includes(m0) && end > 0) {
      out.uniforms.tBloom = { value: bloom.renderTargetsHorizontal[0].texture }; out.uniforms.bloomOn = { value: 1 }; out.uniforms.darkness = { value: VignetteGrade.uniforms.darkness.value };
      out.material.fragmentShader = fs.slice(0, end).replace('uniform sampler2D tDiffuse;', 'uniform sampler2D tDiffuse; uniform sampler2D tBloom; uniform float bloomOn; uniform float darkness;' + GRADE_GLSL)
        .replace(m0, m0 + ' { vec4 b = texture2D( tBloom, vUv ); gl_FragColor.rgb += b.rgb * b.a * bloomOn; }') // = AdditiveBlending (SRC_ALPHA, ONE) of the bloom composite
        + ' gl_FragColor.rgb = pnGrade( gl_FragColor.rgb, vUv, darkness );\n}';
      const outRender = out.render.bind(out);
      out.render = (...a) => { out.uniforms.tBloom.value = bloom.renderTargetsHorizontal[0].texture; out.uniforms.bloomOn.value = bloom.enabled ? 1 : 0; outRender(...a); };
      composer.addPass(out);
    } else { bloom.fsQuad.render = quadRender; composer.addPass(new OutputPass()); composer.addPass(new ShaderPass(VignetteGrade)); }
  }

  const api = {
    renderer, scene, camera, composer, key, quality: 'high', scale: 1, listeners: [],
    resize() {
      const w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight;
      // pixel budget: High renders at device resolution up to ~3.8 MP (a 2560x1440 retina window is native; larger windows scale slightly), Low at 1x
      const dpr = Math.min(window.devicePixelRatio || 1, 2), budget = Math.sqrt(3.2e6 / Math.max(1, w * h));
      renderer.setPixelRatio(api.quality === 'high' ? Math.max(1, Math.min(dpr, budget) * api.scale) : api.quality === 'medium' ? Math.max(1, Math.min(dpr, budget, 1.25) * api.scale) : 1); // api.scale: dynamic resolution (main.js lowers it if High cannot hold 60 fps)
      renderer.setSize(w, h, false);
      // 4x MSAA on a half-float target is the largest per-pixel cost; at high pixel density 2x is visually equivalent
      // (decided on the unscaled ratio: a dynamic-resolution step must not switch 2x -> 4x, that cancelled the whole saving)
      const samples = (api.quality === 'high' ? Math.min(dpr, budget) : api.quality === 'medium' ? 1.5 : 1) >= 1.5 ? 2 : 4;
      for (const t of [composer.renderTarget1, composer.renderTarget2]) if (t.samples !== samples) { t.samples = samples; t.dispose(); }
      composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h);
      camera.aspect = w / h; camera.updateProjectionMatrix();
    },
    setQuality(q) {
      if (!QUALITY_LEVELS.includes(q)) q = 'high';
      api.quality = q;
      const s = q === 'high' ? 4096 : q === 'medium' ? 2048 : 1024;
      key.shadow.mapSize.set(s, s);
      if (key.shadow.map) { key.shadow.map.dispose(); key.shadow.map = null; }
      api.resize();
      for (const f of api.listeners) f(q);
    },
    /** Move key light + shadow frustum to follow the action. */
    followLight(x, z) {
      key.position.set(x + keyOffset.x, keyOffset.y, z + keyOffset.z);
      key.target.position.set(x, 0, z); key.target.updateMatrixWorld(); key.updateMatrixWorld();
    },
    render() { if (api.quality !== 'low') composer.render(); else renderer.render(scene, camera); },
    /** pass 24: after 'webglcontextrestored' (three re-uploads textures / buffers by itself; GPU-rendered content is gone). */
    restore() {
      // three's own restore handler starts a fresh resource table, so every texture / buffer / render target is re-created lazily on
      // its next use; the old GPU handles belong to the lost context and must not be deleted (that only logs INVALID_OPERATION).
      // What has to be redone is GPU-rendered content: the environment map (and the shadow map, re-rendered each frame anyway).
      envRT = null; buildEnv();
      key.shadow.map = null; key.shadow.needsUpdate = true;
      api.resize();
    },
  };
  window.addEventListener('resize', api.resize);
  api.setQuality('high');
  return api;
}
