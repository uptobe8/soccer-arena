import assert from 'node:assert/strict';
import * as THREE from 'three';
import {makeClubMaterial,releaseClubMaterial,syncClubMaterialTexture,KIT_FX} from './kit-shader.js';
const src=new THREE.MeshStandardMaterial({map:new THREE.Texture()});
const a=makeClubMaterial(src,{primary:'#e72a36',secondary:'#ffffff',shorts:'#182e66',socks:'#e72a36',pattern:'vertical'});
const b=makeClubMaterial(src,{primary:'#f8df23',secondary:'#f8df23',shorts:'#f8df23',socks:'#f8df23',pattern:'solid'});
assert.notEqual(a,b);assert.equal(a.map,src.map);assert.equal(b.map,src.map);assert.equal(a.customProgramCacheKey(),b.customProgramCacheKey());
const compile=m=>{const sh={uniforms:{},vertexShader:THREE.ShaderLib.standard.vertexShader,fragmentShader:THREE.ShaderLib.standard.fragmentShader};m.onBeforeCompile(sh);return sh;};
const x=compile(a),y=compile(b);assert.equal(x.uniforms.uClubPrimary.value.getHexString(),'e72a36');assert.equal(y.uniforms.uClubPrimary.value.getHexString(),'f8df23');assert.equal(x.uniforms.uClubPattern.value,1);assert.equal(y.uniforms.uClubPattern.value,0);assert.equal(x.uniforms.uKitFx,KIT_FX);assert.ok(x.fragmentShader.includes('kcShirt*kcDetail'));assert.ok(x.fragmentShader.includes('uClubSocks*kcDetail'));assert.ok(x.fragmentShader.includes('uClubShorts*kcDetail'));const tex=new THREE.Texture();syncClubMaterialTexture(src,'map',tex);assert.equal(a.map,tex);assert.equal(b.map,tex);releaseClubMaterial(src,a);releaseClubMaterial(src,b);console.log('Equipaciones GLB: paletas independientes, shader y actualización HQ correctos');
