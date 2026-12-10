import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CLUBS,STADIUMS,chooseRoster } from './club-catalog.js';
const original=JSON.parse(fs.readFileSync(new URL('../public/roster.json',import.meta.url),'utf8'));
assert.equal(new Set(CLUBS.map(c=>c.id)).size,CLUBS.length);assert.ok(CLUBS.length>=80);assert.equal(STADIUMS.length,8);
for(const c of CLUBS){const r=chooseRoster(original,c.id,'original-away');assert.equal(r.teams[0].name,c.name);assert.equal(r.teams[0].players.length,18);for(const p of r.teams[0].players)for(const v of Object.values(p.attributes))assert.ok(v>=1&&v<=99);}
assert.notEqual(chooseRoster(original,'ATM','ATM').teams[0].colors.primary,chooseRoster(original,'ATM','ATM').teams[1].colors.primary);assert.deepEqual(chooseRoster(original,'original-home','original-away'),original);
console.log(CLUBS.length+' equipos y '+STADIUMS.length+' estadios: pruebas de catálogo superadas');

assert.equal(chooseRoster(original,'ATM','RMA').teams[0].colors.pattern,'vertical');
assert.equal(chooseRoster(original,'BET','VIL').teams[0].colors.pattern,'hoops');
assert.equal(chooseRoster(original,'VIL','BRA').teams[1].colors.pattern,'solid');
assert.notEqual(chooseRoster(original,'VIL','BRA').teams[0].colors.primary,chooseRoster(original,'VIL','BRA').teams[1].colors.primary);
assert.notEqual(chooseRoster(original,'ATM','RMA').teams[0].colors.gk,chooseRoster(original,'ATM','RMA').teams[1].colors.gk);
