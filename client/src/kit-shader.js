// Pass 22: player material detail (shader only, no new textures). Each player model is one skinned mesh with one atlas material
// (kit, skin, hair and boots share the texture), so the regions are told apart in the shader: the rest-pose (bind) position of the
// vertex (metres, Y up, T-pose: the head is the only thing above 1.53 m near the centre line, boots are below 0.12 m) and the albedo
// (skin: warm hue with g/r and b/r in skin ranges). Effects:
//  - kit: knit micro-pattern (bind space, so it does not swim; faded out by its own screen-space derivative => no moire at broadcast
//    distance), cloth sheen at grazing angles (soft fabric rim instead of a plastic highlight), a little roughness noise
//  - skin: warm wrap (light bleeding into the terminator), slightly lower specular
//  - hair: darker roots / lighter tips by height, a soft view-dependent sheen
//  - all: a cool rim from the floodlights behind (separates the figure from the grass at broadcast distance)
//  - pass 23: cloth folds. A procedural fold height field in bind space (torso: soft horizontal / diagonal drape + finer creases,
//    sleeves: rings round the arm, shorts: vertical folds) bumps the normal (screen-space derivative bump, no tangents needed) and
//    darkens the valleys (cavity AO). Stronger on light kits (white kits read flat without it). Folds deepen and shift where the
//    skinning compresses the cloth (elbows, hips, knees, waist: measured per vertex from the blended bone matrix, so it animates with
//    the run cycle for free). Each band fades out by its own screen-space frequency (no shimmer at broadcast distance).
// The uniform `uKitFx` scales it (quality: 1 high / medium, 0 low = stock look).
import * as THREE from 'three';

export const KIT_FX = { value: 1 };

const FOLD_GLSL = `
// pass 23 fold height bands (broad, fine) at bind position p (metres, T-pose): torso drape, sleeve rings, vertical folds on the shorts
vec2 pnFoldBF(vec3 p, float ph) {
  float ax = abs(p.x);
  float sl = smoothstep(0.2, 0.26, ax) * smoothstep(1.15, 1.25, p.y);
  float shorts = (1.0 - smoothstep(0.92, 0.98, p.y)) * smoothstep(0.5, 0.56, p.y) * (1.0 - sl);
  float torso = smoothstep(0.92, 0.98, p.y) * (1.0 - sl) * (1.0 - smoothstep(1.46, 1.52, p.y));
  float bT = sin(p.y * 24.0 + 1.6 * sin(p.x * 7.0 + p.z * 5.0) + ph) * (0.6 + 0.4 * sin(p.x * 9.0 - p.y * 4.0));
  float fT = sin(p.y * 62.0 - p.x * 21.0 + 2.0 * sin(p.x * 17.0 + p.z * 13.0) + ph * 2.0) * smoothstep(-0.2, 0.8, sin(p.x * 11.0 + p.y * 9.0));
  float bS = sin(ax * 30.0 + 1.4 * sin(p.y * 26.0 + p.z * 22.0) + ph), fS = sin(ax * 75.0 + 2.0 * sin(p.z * 40.0) + ph * 2.0);
  float bL = sin(p.x * 26.0 + p.z * 19.0 + 1.5 * sin(p.y * 9.0) + ph), fL = sin(p.x * 61.0 - p.z * 47.0 + 2.0 * sin(p.y * 21.0) + ph * 2.0);
  return vec2(torso * bT + sl * bS + shorts * bL, torso * fT + sl * fS + shorts * fL);
}
`;

// The imported GLB atlas includes the original shirts. Keep the source atlas for skin,
 // hair, boots and fabric detail, but give each selected squad its own cloth palette.
const patterns = { solid:0, vertical:1, hoops:2, sash:3, centre:4, checks:5, trim:6 };
const variants = new WeakMap();
export function makeClubMaterial(source, kit) {
  if (!source?.isMeshStandardMaterial || !kit) return source;
  const m=source.clone();
  delete m.userData.pnKit;
  delete m.userData.kitCompiled;
  const palette={ primary:kit.primary, secondary:kit.secondary||kit.primary, shorts:kit.shorts, socks:kit.socks,
    pattern:kit.gk?'solid':(kit.pattern||(kit.primary===kit.secondary?'solid':'vertical')) };
  m.userData.clubKit=palette;
  const set=variants.get(source)||new Set();set.add(m);variants.set(source,set);
  patchKitMaterial(m,palette);
  return m;
}
export function releaseClubMaterial(source,m) {
  if(!m||m===source)return;
  variants.get(source)?.delete(m);m.dispose();
}
export function syncClubMaterialTexture(source,key,tex,also) {
  for(const m of variants.get(source)||[]) {m[key]=tex;if(also)m[also]=tex;m.needsUpdate=true;}
}
export function patchKitMaterial(m, kit = null) {
  if (!m || !m.isMeshStandardMaterial || m.userData.pnKit) return;
  m.userData.pnKit = true;
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    sh.uniforms.uKitFx = KIT_FX;
    if(kit) {
      sh.uniforms.uClubPrimary={value:new THREE.Color(kit.primary)};
      sh.uniforms.uClubSecondary={value:new THREE.Color(kit.secondary)};
      sh.uniforms.uClubShorts={value:new THREE.Color(kit.shorts)};
      sh.uniforms.uClubSocks={value:new THREE.Color(kit.socks)};
      sh.uniforms.uClubPattern={value:patterns[kit.pattern]??0};
      m.userData.kitCompiled=true;
    }
    sh.vertexShader = 'varying vec3 vBind; varying float vFoldK;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vBind = position;')
      .replace('#include <skinnormal_vertex>', `vFoldK = 0.0;
#include <skinnormal_vertex>
#ifdef USE_SKINNING
  // linear-blend skinning shrinks the blended matrix where bones bend apart: 0 rigid .. 1 strongly compressed (elbow, knee, hip)
  vFoldK = clamp((1.0 - (length(skinMatrix[0].xyz) + length(skinMatrix[1].xyz) + length(skinMatrix[2].xyz)) / (3.0 * max(length(boneMatX[0].xyz), 1e-6))) * 7.0, 0.0, 1.0);
#endif`);
    const clubDecl=kit?'varying vec3 vClubBind; uniform vec3 uClubPrimary, uClubSecondary, uClubShorts, uClubSocks; uniform float uClubPattern;\n':'';
    if(kit) sh.vertexShader='attribute vec3 clubBind; varying vec3 vClubBind;\n'+sh.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\n  vClubBind = clubBind;');
    const recolor=kit?`
  // Position in the unanimated mesh (metres), not world space. Keep the original skin and boots.
  float kcX=abs(vClubBind.x), kcY=vClubBind.y;
  // Geometry is in normalized metres even when glTF quantization changes the raw mesh units.
  // The original atlas provides skin separation; the normalized rest geometry excludes the head, hands and boots.
  float kcArm=smoothstep(0.18,0.25,kcX);
  float kcCore=(1.0-smoothstep(0.19,0.26,kcX));
  float kcTorso=smoothstep(0.83,0.90,kcY)*(1.0-smoothstep(1.43,1.52,kcY))*(1.0-smoothstep(0.33,0.44,kcX));
  kcTorso*=1.0-max(kcArm,smoothstep(1.38,1.49,kcY))*pnSkin;
  // Saturated blue/red and bright white on the original fabric must never be treated as bare skin.
  float kcShort=smoothstep(0.50,0.57,kcY)*(1.0-smoothstep(0.86,0.93,kcY))*(1.0-smoothstep(0.27,0.36,kcX));
  kcShort*=1.0-pnSkin*(1.0-smoothstep(0.50,0.62,kcY));
  float kcSock=smoothstep(0.10,0.14,kcY)*(1.0-smoothstep(0.44,0.52,kcY))*(1.0-smoothstep(0.25,0.34,kcX));
  kcSock*=1.0-pnSkin;
  float kcBand=0.0;
  if(uClubPattern>0.5 && uClubPattern<1.5) kcBand=step(0.5,fract((vClubBind.x+0.32)*11.5));
  else if(uClubPattern<2.5 && uClubPattern>1.5) kcBand=step(0.5,fract(kcY*12.0));
  else if(uClubPattern<3.5 && uClubPattern>2.5) kcBand=1.0-smoothstep(0.045,0.065,abs(vClubBind.x-(kcY-1.20)*0.76));
  else if(uClubPattern<4.5 && uClubPattern>3.5) kcBand=1.0-smoothstep(0.075,0.085,kcX);
  else if(uClubPattern<5.5 && uClubPattern>4.5) kcBand=mod(floor((vClubBind.x+0.3)*13.0)+floor(kcY*13.0),2.0);
  else if(uClubPattern>5.5) kcBand=smoothstep(0.18,0.25,kcX);
  vec3 kcShirt=mix(uClubPrimary,uClubSecondary,kcBand);
  // Preserve lighting/texture relief without preserving the old club's hue.
  float kcDetail=0.77+0.23*sqrt(clamp(pnLum,0.0,1.0));
  diffuseColor.rgb=mix(diffuseColor.rgb,uClubSocks*kcDetail,kcSock);
  diffuseColor.rgb=mix(diffuseColor.rgb,uClubShorts*kcDetail,kcShort);
  diffuseColor.rgb=mix(diffuseColor.rgb,kcShirt*kcDetail,kcTorso);
  pnCloth=max(kcTorso,max(kcShort,kcSock));
  pnSkin*=1.0-pnCloth;
  pnLum=dot(diffuseColor.rgb,vec3(0.2126,0.7152,0.0722));
`:'';
    sh.fragmentShader = 'varying vec3 vBind; varying float vFoldK; uniform float uKitFx;\n' + clubDecl + FOLD_GLSL + sh.fragmentShader
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  float pnLum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 pnA = diffuseColor.rgb / max(diffuseColor.r, 1e-4);
  float pnSkin = step(diffuseColor.b, diffuseColor.g) * step(diffuseColor.g, diffuseColor.r) * smoothstep(0.25, 0.33, pnA.b) * (1.0 - smoothstep(0.78, 0.86, pnA.b))
    * smoothstep(0.42, 0.52, pnA.g) * (1.0 - smoothstep(0.86, 0.92, pnA.g)) * step(0.025, diffuseColor.r);
  float pnHead = smoothstep(1.53, 1.58, vBind.y) * (1.0 - smoothstep(0.13, 0.18, abs(vBind.x)));
  float pnHair = pnHead * (1.0 - pnSkin) * (1.0 - smoothstep(0.06, 0.16, pnLum));
  float pnCloth = (1.0 - pnSkin) * (1.0 - pnHead) * smoothstep(0.1, 0.14, vBind.y);
  ${recolor}
  // knit: two crossed fine sine gratings (period ~3.5 mm) in bind space, faded by their own derivative
  float pnK = 1800.0, pnU = (vBind.x + vBind.z) * pnK, pnV = vBind.y * pnK;
  float pnW = abs(sin(pnU)) * abs(sin(pnV + 0.5 * sin(pnU * 0.5)));
  float pnFade = 1.0 - smoothstep(0.6, 1.6, max(fwidth(pnU), fwidth(pnV)));
  diffuseColor.rgb *= 1.0 - uKitFx * pnCloth * pnFade * 0.07 * (pnW - 0.5);
  roughnessFactor = clamp(roughnessFactor + uKitFx * (pnCloth * (0.08 + 0.06 * pnFade * pnW) - pnSkin * 0.06), 0.0, 1.0);
  diffuseColor.rgb *= 1.0 - uKitFx * pnHair * 0.25 * (1.0 - smoothstep(1.62, 1.8, vBind.y)); // hair: darker at the roots
  // ---- cloth folds (pass 23): height field in two bands (broad drape, fine creases), each faded by its screen-space frequency.
  // The bump uses the ANALYTIC (finite-difference) bind-space gradient chained with dFdx(vBind): derivatives of the albedo-based
  // masks (number decals, seams) never enter it, so no sparkle on edges.
  float pnPh = 2.2 * vFoldK;
  float pnFw = fwidth(vBind.y) * 24.0 + fwidth(abs(vBind.x)) * 15.0; // rad per pixel of the broad band
  float pnFadeB = 1.0 - smoothstep(0.55, 1.3, pnFw), pnFadeF = 1.0 - smoothstep(0.22, 0.55, pnFw * 2.6);
  float pnLight = smoothstep(0.3, 0.75, pnLum); // white / light kits get the strongest folds
  // pass 24: light kits up close get ~1.45x the relief (the extra rides on the fine band's fade, so it is gone before the broad band
  // starts to alias at mid / broadcast distance)
  float pnClose = pnFadeF * pnLight;
  float pnFoldA = uKitFx * pnCloth * mix(0.45, 1.0, pnLight) * (0.75 + 0.9 * vFoldK) * (1.0 + 0.45 * pnClose);
  vec2 pnAmp = pnFoldA * vec2(pnFadeB * 0.018 * (1.0 + 0.35 * pnClose), pnFadeF * 0.0055 * (0.6 + 0.8 * vFoldK)); // metres of relief
  vec2 pnBF = vec2(0.0); vec3 pnGrad = vec3(0.0);
  if (pnAmp.x + pnAmp.y > 1e-6) { // skipped on Low (uKitFx 0), on skin / hair and once both bands have faded out (no derivatives inside)
    pnBF = pnFoldBF(vBind, pnPh);
    float pnH0 = dot(pnAmp, pnBF), pnE = 0.0025;
    pnGrad = (vec3(dot(pnAmp, pnFoldBF(vBind + vec3(pnE, 0.0, 0.0), pnPh)), dot(pnAmp, pnFoldBF(vBind + vec3(0.0, pnE, 0.0), pnPh)), dot(pnAmp, pnFoldBF(vBind + vec3(0.0, 0.0, pnE), pnPh))) - pnH0) / pnE;
  }
  diffuseColor.rgb *= 1.0 - pnFoldA * (0.16 + (0.2 + 0.1 * pnClose) * pnLight) * (pnFadeB * max(0.0, -pnBF.x) * 0.8 + pnFadeF * max(0.0, -pnBF.y) * 0.5); // cavity AO in the valleys
  // pass 25: light kits under floodlights tone-map to one flat white. Broad (low-frequency, so stable at any distance) bind-space
  // occlusion where cloth is shadowed by the body: armpits, under the shirt hem over the waistband, the crotch / inner thighs, plus a
  // soft top-to-bottom falloff on shirt and shorts; and the albedo is held a little under white so the lighting has room to model it.
  {
    float pnAx = abs(vBind.x);
    float pnPit = smoothstep(0.13, 0.19, pnAx) * (1.0 - smoothstep(0.22, 0.27, pnAx)) * smoothstep(1.2, 1.27, vBind.y) * (1.0 - smoothstep(1.33, 1.39, vBind.y));
    float pnHem = smoothstep(0.88, 0.94, vBind.y) * (1.0 - smoothstep(0.97, 1.02, vBind.y));
    float pnCr = (1.0 - smoothstep(0.05, 0.11, pnAx)) * smoothstep(0.58, 0.66, vBind.y) * (1.0 - smoothstep(0.76, 0.84, vBind.y));
    float pnGrad = (1.0 - smoothstep(0.62, 1.42, vBind.y)) * smoothstep(0.5, 0.56, vBind.y);
    float pnAO = pnPit * 0.32 + pnHem * 0.2 + pnCr * 0.26 + pnGrad * 0.1;
    diffuseColor.rgb *= 1.0 - uKitFx * pnCloth * pnLight * (pnAO + 0.07);
  }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  { // fold bump: three's bumpmap construction with dH/dscreen = grad_bind(H) . dFdx(vBind)
    vec3 pnSx = dFdx(-vViewPosition), pnSy = dFdy(-vViewPosition);
    vec3 pnR1 = cross(pnSy, normal), pnR2 = cross(normal, pnSx); float pnDet = dot(pnSx, pnR1);
    vec3 pnG = sign(pnDet) * (dot(pnGrad, dFdx(vBind)) * pnR1 + dot(pnGrad, dFdy(vBind)) * pnR2);
    normal = normalize(abs(pnDet) * normal - pnG);
  }`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
  {
    float pnNV = saturate(dot(normal, geometryViewDir));
    float pnF = pow(1.0 - pnNV, 3.0);
    vec3 pnDir = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
    // cloth sheen: fabric fibres scatter at grazing angles (tinted by the kit colour)
    reflectedLight.indirectSpecular += uKitFx * pnCloth * pnF * 0.5 * mix(diffuseColor.rgb, vec3(0.55), 0.45) * (0.35 + 0.65 * smoothstep(0.0, 0.3, dot(pnDir, vec3(0.333))));
    // skin: warm wrap into the terminator, a touch of red bounce
    reflectedLight.directDiffuse += uKitFx * pnSkin * diffuseColor.rgb * vec3(0.16, 0.06, 0.03) * (1.0 - pnNV * 0.5);
    // hair sheen
    reflectedLight.indirectSpecular += uKitFx * pnHair * pow(1.0 - pnNV, 2.0) * vec3(0.05, 0.045, 0.04);
    // pass 24: light kits: soft form falloff toward the silhouette (a white shirt otherwise tone-maps to one flat value)
    reflectedLight.directDiffuse *= 1.0 - uKitFx * pnCloth * pnLight * 0.2 * pow(1.0 - pnNV, 1.5);
    // pass 25: light kits: a subtle wrap term (surfaces turned toward the turf lose some key light, those facing up keep it) and a
    // cooler, slightly stronger rim, so a white shirt has a lit top, a shaded underside and an edge against the grass
    { vec3 pnWN = inverseTransformDirection(normal, viewMatrix);
      reflectedLight.directDiffuse *= 1.0 - uKitFx * pnCloth * pnLight * 0.2 * (1.0 - smoothstep(-0.6, 0.5, pnWN.y));
      reflectedLight.indirectDiffuse *= 1.0 - uKitFx * pnCloth * pnLight * 0.25 * (1.0 - smoothstep(-0.8, 0.3, pnWN.y));
      reflectedLight.indirectDiffuse += uKitFx * pnCloth * pnLight * pnF * 0.14 * vec3(0.66, 0.78, 1.0); }
    // cool rim from the floodlights behind (stronger on top surfaces)
    reflectedLight.indirectDiffuse += uKitFx * diffuseColor.rgb * pnF * (0.3 + 0.3 * saturate(normal.y + 0.3)) * vec3(0.75, 0.82, 1.0);
  }`);
  };
  m.customProgramCacheKey = () => kit ? 'pnKitClub27' : 'pnKit25';
  m.needsUpdate = true;
}
