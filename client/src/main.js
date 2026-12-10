import { chooseRoster, STADIUMS } from './club-catalog.js';
import * as THREE from 'three';
import * as Shared from '../../shared/index.js';
import { createRenderer } from './renderer.js';
import { buildPitch } from './pitch.js';
import { buildStadium } from './stadium.js';
import { BallView } from './ball.js';
import { Players } from './players.js';
import { loadAssets, setKickContactDelay, TUNE } from './animation.js';
import { CameraRig } from './camera.js';
import { SetPieceView, restartInputBasis } from './setpieces.js';
import { Input, stripEdges, attackingControls } from './input.js';
import { TouchControls } from './touch.js';
import { NetClient, SnapBuffer, lerpSnap } from './net.js';
import { Hud } from './hud.js';
import { GameAudio } from './audio.js';
import { Menu, CONTROLS_KEYS_HTML } from './menu.js';
import './touch.css'; // after menu.js (setup.css): the phone overrides must win
import { MatchStats, statsHtml } from './stats.js';
import { saveSettings } from './settings.js';
import { TeamSheet } from './team-sheet.js';
import { exhibitionRoster } from '../../shared/exhibition.js';
import { makeSquad } from '../../shared/team.js';
import { Predictor } from './predict.js';
import { settings } from './settings.js';
import { GoalDirector } from './goal-director.js';
import { SetPieceDirector } from './setpiece-director.js';
import { FoulHold } from './foul-hold.js';
import { KIT_FX } from './kit-shader.js';
import { planFor, speedAt, normMode, THIRD_PRE, THIRD_POST, THIRD_SPEED, END_HOLD } from './replay-plan.js';
import { setupDribblingPractice, preparePracticeStep, startsPractice } from './practice.js';

if (typeof Shared.KICK_CONTACT_DELAY === 'number') setKickContactDelay(Shared.KICK_CONTACT_DELAY);

const STEP = 1 / 60;
const SHOW_DEBUG = (() => { try { const q = new URLSearchParams(location.search); return q.has('debug') || q.has('fps'); } catch { return false; } })(); // fps counter / perf toasts only with ?debug or ?fps
const canvas = document.getElementById('game');
const R = createRenderer(canvas);
// pass 24: WebGL context loss (GPU reset, driver update, tab under memory pressure). preventDefault keeps the context restorable; while
// it is lost a local match is held (nothing can be seen), online keeps sampling + sending input. On restore: environment map, shadow
// and post targets rebuilt (R.restore), player shaders re-warmed, the frame clock reset, and a toast says what happened.
let glLost = false;
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); glLost = true; console.warn('WebGL context lost'); hud.toast('Reiniciando gráficos…', 30); }, false);
canvas.addEventListener('webglcontextrestored', () => {
  glLost = false; try { R.restore(); } catch (err) { console.warn('restore failed, reloading', err); location.reload(); return; }
  if (players) players.warm = false; last = performance.now(); if (mode === 'local') { prev = curr; acc = 0; }
  hud.toast('Gráficos reiniciados', 2.2);
}, false);
const hud = new Hud(document.getElementById('hud'));
const audio = new GameAudio();
const input = new Input();
audio.st = settings;
const rig = new CameraRig(R.camera);
const restartView = new SetPieceView(R.scene, hud.root);
const pitch = buildPitch(R.scene);
const stadium = buildStadium(R.scene, R.renderer);
const ball = new BallView(R.scene);
R.listeners.push((q) => stadium.setQuality(q));
R.listeners.push((q) => { KIT_FX.value = q === 'low' ? 0 : 1; });
stadium.setQuality(R.quality);
input.onCamera = () => { rig.toggle(); settings.camMode = rig.mode; saveSettings(); hud.toast(rig.mode === 'broadcast' ? 'Cámara: retransmisión' : 'Cámara: Pro', 1.4); };
const stats = new MatchStats();

const _ndc = new THREE.Vector3();
const dbg = { tune: TUNE }; // debug/test hooks (window.__game.dbg)
let roster = null, originalRoster = null, assets = null, players = null;
let teamPanel = null, onlineSquad = null;
let practice = false, practiceReady = false, practiceVisualOffset = 0;
const practiceHint = document.createElement('div');
practiceHint.setAttribute('role', 'status');
practiceHint.style.cssText = 'position:fixed;top:72px;left:50%;transform:translateX(-50%);z-index:20;background:rgba(8,16,29,.9);color:white;padding:7px 10px;border-radius:6px;font:13px/1.35 sans-serif;text-align:center;pointer-events:none;display:none;width:max-content;max-width:calc(100vw - 32px);box-sizing:border-box';
practiceHint.textContent = 'Entrenamiento de regates · WASD o joystick izquierdo para moverte · Shift / RT para correr · Ctrl / LT para proteger · E o joystick derecho para regatear · Retroceso para reiniciar';
document.body.appendChild(practiceHint);
let mode = 'menu', match = null, prev = null, curr = null, acc = 0, carry = null;
let net = null, myTeam = 0, buf = new SnapBuffer(100), view = null;
const pred = new Predictor(); let probe = null, lastSendT = 0, sendCarry = null, inputSeqSent = 0, pingT = 0;
let lastInp = null;
// ---- goal replay (ring buffer of recent frames)
const ring = []; let replay = null, replayPending = null, replayCamLook = new THREE.Vector3();
// pass 24: pacing per settings.replays ('full' | 'short' default | 'off'), see replay-plan.js. tail: keep rolling after the ball crosses the line
const spDirector = new SetPieceDirector(); // set-piece run-up re-timing + wall jump (view only)
const foulHold = new FoulHold(); let foulCard = false; // pass 28: broadcast beat on the incident before the set-piece camera (view only)
const fadeEl = document.createElement('div'); fadeEl.style.cssText = 'position:fixed;inset:0;background:#000;opacity:0;pointer-events:none;z-index:5'; document.body.appendChild(fadeEl); let fadeK = 0, fadeShown = '0';
const director = new GoalDirector(); director.cam = R.camera; dbg.director = director; let frameNow = performance.now(), lastGoalEvent = null, goalCard = null; // goal-pause staging (view only; pass 25: the director checks what is in shot when it brings joiners in)
function startReplay(nowMs) {
  const P = replayPending, tg = P.goalT, plan = P.plan, scorer = P.scorer ?? null, set = P.set || 'a', card = P.card || null; replayPending = null;
  if (plan.off) { cutToKickoff(); return; } // pass 24: replays off: the wipe at the end of the celebration cuts straight to the kick-off set-up
  const frames = ring.filter((f) => f.t >= tg - plan.span && f.t <= tg + Math.max(plan.tail, plan.third ? THIRD_POST : 0));
  if (frames.length < 20) { cutToKickoff(); return; }
  const last = frames[frames.length - 1].v.ball; const side = Math.sign(last.x) || 1;
  const tEnd = Math.min(frames[frames.length - 1].t, tg + plan.tail);
  replay = { frames, t0: nowMs / 1000, tStart: frames[0].t, tEnd, side, tg, scorer, set, plan, third: !!plan.third, tt: frames[0].t, online: mode === 'online' }; replayCamLook.set(last.x, 1, last.z);
  hud.hideBanner(); hud.hideGoal(); hud.replayTag(true); hud.replayCard(card); // pass 23: scorer lower third while the replay runs
  director.reset(); // hand-over: the replay is the cut between the staged celebration and the sim's own walk-back to the kick-off positions
}
// pass 21 / 24: locally the sim waits for the replay. Run the rest of its goal pause (players walking back) at once, behind the closing
// wipe, so the cut goes straight to the kick-off set-up. Online the server's pause governs (nothing to run).
function cutToKickoff() {
  if (mode !== 'local') return;
  if (match && match.phase === 'goal') { const idle = { moveX: 0, moveZ: 0, sprint: false }; let n = 0;
    while (match.phase === 'goal' && n++ < 60 * 12) { Shared.stepMatch(match, { [myTeam]: stripEdges(idle), [1 - myTeam]: null }, STEP); Shared.getSnapshot(match); }
    curr = Shared.getSnapshot(match); director.reset(); }
  prev = curr; acc = 0;
}
function endReplay() {
  if (!replay) return; if (!replay.wipedOut) hud.wipe(''); replay = null; hud.replayTag(false); hud.replayCard(null);
  cutToKickoff();
}
function replaySpeed(tt) {
  const base = replay.inThird ? THIRD_SPEED : speedAt(replay.plan, tt, replay.tg);
  // pass 24: online the server's goal pause is the hard limit. The plan is fitted to it at the goal, but slow frames (dt is capped at
  // 0.1 s) or a late-seen goal can still push the end past the kick-off: drop a pending 3rd angle, then play faster so the replay (and its
  // closing wipe) is over ~0.35 s before the server sets the kick-off, instead of being cut off by the phase change.
  if (replay.online && replay.liveResetIn != null) {
    const left = Math.max(0.05, replay.liveResetIn - 0.35), rem = (replayStop() - tt) / base;
    if (replay.third && !replay.inThird && rem + 2.4 > left) replay.third = false;
    if (rem > left) return (replayStop() - tt) / left;
  }
  return base;
}
// end of what is playing now (match time): the main replay, or the 3rd angle of a spectacular finish
function replayStop() { return replay.inThird ? replay.tg + THIRD_POST : replay.tEnd + END_HOLD; }
function replayView(nowMs, dt) {
  replay.tt += Math.min(0.1, dt) * replaySpeed(replay.tt);
  if (replay.tt > replayStop()) {
    if (!replay.third || replay.inThird) return null;
    replay.inThird = true; replay.tt = Math.max(replay.tStart, replay.tg - THIRD_PRE); replay.fov = undefined; // pass 24: hard cut to the 3rd angle of the finish
  }
  const tt = replay.tt;
  if (!replay.wipedOut && (!replay.third || replay.inThird) && (replayStop() - tt) / replaySpeed(tt) < 0.36) { replay.wipedOut = true; hud.wipe(''); } // sting covers the cut back to live
  const fr = replay.frames; let i = 0; while (i < fr.length - 1 && fr[i + 1].t <= tt) i++;
  return fr[i].v;
}
// pass 24: skipping. A key / click / pad pass-or-shoot during the replay ends it (as before); during the celebration (from 0.8 s after
// the goal, a fresh key press, not an auto-repeat of a key held from play) it skips the whole presentation: locally straight to the
// kick-off set-up, online the pending replay is dropped (the server's goal pause governs; the live walk-back runs to its kick-off).
function skipPresentation() {
  if (replay) { endReplay(); return; }
  if (!replayPending || frameNow - replayPending.goalT * 1000 < 800 || paused || mode === 'menu') return;
  replayPending = null; hud.hideGoal(); hud.wipe(''); hud.cine(false);
  if (mode === 'local') { director.reset(); cutToKickoff(); }
  dbg.skips = (dbg.skips || 0) + 1;
}
window.addEventListener('keydown', (e) => { if (!e.repeat && (replay || replayPending)) skipPresentation(); }); window.addEventListener('pointerdown', () => { if (replay || replayPending) skipPresentation(); });
let lastScore = [0, 0], lastPhase = '', goalCool = 0, rematchSent = false, ended = false;

const menu = new Menu(document.getElementById('menu'), {
  onMenu: () => input.reset(),
  onQuality: (q) => R.setQuality(q),
  onLocal: () => { audio.init(); startLocal(); },
  onPractice: () => { audio.init(); startPractice(); },
  onCreate: () => { audio.init(); goOnline('create'); },
  onJoin: (code) => { audio.init(); goOnline('join', code); },
  onBack: () => toMenu(),
  onRematch: () => rematch(),
  onResume: () => setPaused(false),
  onManagement: () => openTeamSheet(),
  onAudio: () => audio.applySettings(settings),
  onCam: () => applyCamSettings(),
});

function simStats() { return mode === 'local' && match && match.stats && !practice ? match.stats : null; }
function names() { return roster ? [roster.teams[0].name, roster.teams[1].name] : ['Local', 'Visitante']; }
function toMenu() {
  paused = false; pausedUI = false; controlsOpen = false;
  if (net) { net.close(); net = null; }
  teamPanel = null; onlineSquad = null;
  practice = false; practiceHint.style.display = 'none';
  fadeK = 0; fadeEl.style.opacity = '0'; fadeShown = '0';
  mode = 'menu'; view = null; match = null; roster = originalRoster; hud.setRoster(roster); hud.show(false); hud.setPower(null); menu.main(names());
}
function resetPlayers() {
  if (players) players.dispose();
  players = new Players(R.scene, assets, roster);
  const preset=STADIUMS.find(x=>x.id===settings.stadium)||STADIUMS[0]; stadium.setPreset(preset); R.key.intensity=1.9*preset.light; audio.applySettings(settings);
  stadium.setKit(roster.teams[0].colors.primary, roster.teams[1].colors.primary, roster.teams[0].colors.secondary, roster.teams[1].colors.secondary);
}
function beginPlay() { stats.reset(); hud.cine(false); hud.hideGoal(); director.reset(); spDirector.reset(); foulHold.reset(); replay = null; replayPending = null; ring.length = 0; hud.replayTag(false); /* a goal replay still pending from the previous match used to play over the new one */ hud.firstHints(input.usingPad); teamPanel = null; paused = false; pausedUI = false; controlsOpen = false; menu.clear(); hud.show(true); lastScore = [0, 0]; lastPhase = ''; ended = false; rematchSent = false; goalCool = 0; }

function applyCamSettings() { rig.heightMul = settings.camH; rig.zoomMul = settings.zoom; rig.mode = settings.camMode === 'behind' ? 'behind' : 'broadcast'; }
function startLocal() {
  practice = false; practiceHint.style.display = 'none';
  const seed = (Math.random() * 1e9) | 0;
  roster = chooseRoster(originalRoster, settings.homeClub, settings.awayClub); hud.setRoster(roster);
  mode = 'local'; myTeam = settings.side === 'away' ? 1 : 0; resetPlayers(); applyCamSettings();
  const tactics = { [myTeam]: { formation: menu.formation, instruction: menu.instruction } };
  match = Shared.createMatch({ halfLengthSec: settings.half * 60, humanTeams: [myTeam], seed, difficulty: menu.difficulty, assist: menu.assist, roster, tactics });
  curr = prev = Shared.getSnapshot(match); acc = 0; carry = null; rig.setFlip(false); beginPlay();
  hud.lowerThird(`Saque inicial · Partido de ${settings.half * 2} minutos`); audio.say('Comienza el partido. '+roster.teams[0].name+' contra '+roster.teams[1].name);
}


function startPractice(reset = false) {
  if (!reset) { roster = chooseRoster(originalRoster, settings.homeClub, settings.awayClub); hud.setRoster(roster); resetPlayers(); }
  myTeam = 0; mode = 'local'; applyCamSettings();
  if (reset) { players.touches.clear(); players.duels.clear(); players.swap?.clear(); }
  match = Shared.createMatch({ humanTeams: [0], halfLengthSec: 36000, seed: 771, difficulty: menu.difficulty, assist: menu.assist, roster });
  setupDribblingPractice(match);
  curr = prev = Shared.getSnapshot(match); acc = 0; carry = null; rig.setFlip(false);
  replay = null; replayPending = null; ring.length = 0; hud.replayTag(false);
  beginPlay(); practice = true; practiceReady = true; practiceVisualOffset = players.time || 0; practiceHint.style.display = 'block';
}

async function goOnline(kind, code) {
  mode = 'menu'; menu.loading('Conectando…');
  if (net) net.close();
  net = new NetClient();
  net.on('room', (m) => { myTeam = m.team ?? 0; menu.waiting(m.code); })
    .on('waiting', () => { if (net.code) menu.waiting(net.code); })
    .on('start', (msg) => { onlineSquad = msg.squad; roster = msg.roster || originalRoster; hud.setRoster(roster); resetPlayers(); buf.clear(); pred.reset(); myTeam = net.team; mode = 'online'; view = null; rig.setFlip(false); beginPlay(); hud.lowerThird('Partido online · Saque inicial'); })
    .on('teamError', (msg) => { if (teamPanel?.open) teamPanel.notice(msg); else hud.toast(msg); })
    .on('snap', (s) => { buf.push(s); pred.onSnapshot(s, net.rtt, myTeam); onNetSnap(s); })
    .on('opponent_left', () => { mode = 'menu'; hud.show(false); menu.message('RIVAL DESCONECTADO', 'Tu rival se ha desconectado'); })
    .on('error', (msg) => menu.online(msg || 'Error'))
    .on('close', () => { if (mode === 'online' || mode === 'menu' && net) { /* keep message if already shown */ if (mode === 'online') { mode = 'menu'; hud.show(false); menu.message('DESCONECTADO', 'Conexión con el servidor perdida'); } } });
  try { await net.connect(); } catch (e) { net = null; menu.online('Servidor no disponible'); return; }
  const tactics = { formation: menu.formation, instruction: menu.instruction };
  if (kind === 'create') net.create({ difficulty: menu.difficulty, assist: menu.assist, tactics, exhibition: !!settings.exhibition }); else net.join(code, tactics);
}
function rematch() {
  if (mode === 'local') { startLocal(); return; }
  if (net && !rematchSent) { net.rematch(); rematchSent = true; menu.fulltime(view.score, names(), true, true, statsHtml(stats, simStats(), roster)); }
}

let lastMoveMag = 0;
function onNetSnap(s) {
  // RTT without a server pong: time from a stick push until a snapshot shows my player starting to move. The old test (speed > 1 m/s) counted
  // ~80 ms of acceleration as latency (HUD said "ping 100-140 ms" on localhost and the predictor replayed that much input). Now: first velocity
  // CHANGE of 0.3 m/s, minus the fixed pipeline share that is not network (one sim tick to latch + half a 30 Hz snapshot interval + ~1 tick to reach 0.3 m/s).
  if (probe) { const me = s.players.find((p) => p.controlled && p.team === myTeam);
    if (me && probe.id === undefined) { probe.id = me.id; probe.vx = me.vx; probe.vz = me.vz; }
    else if (me && me.id === probe.id && Math.hypot(me.vx - probe.vx, me.vz - probe.vz) > 0.3) { if (!net.havePong) net.rttSample(Math.max(0.004, (performance.now() - probe.t) / 1000 - 0.05)); probe = null; }
    else if (!me || me.id !== probe.id || performance.now() - probe.t > 1200) probe = null; }
}
/** render my controlled player from the predicted state; keep the ball glued to my feet when I own it */
function applyPrediction(v) {
  const pv = pred.visual(); if (!pv) return v;
  const idx = v.players.findIndex((p) => p.id === pred.id); if (idx < 0) return v;
  const me = v.players[idx], dx = pv.x - me.x, dz = pv.z - me.z;
  if (Math.hypot(dx, dz) > 4) return v;
  const out = { ...v, players: v.players.slice() };
  out.players[idx] = { ...me, x: pv.x, z: pv.z, vx: pv.vx, vz: pv.vz, facing: pv.facing };
  if (v.ball.owner === pred.id) out.ball = { ...v.ball, x: v.ball.x + dx, z: v.ball.z + dz };
  return out;
}

// ---- events
function onEvent(e) {
  const b = view && view.ball;
  if (players) players.notify(e);
  stats.event(e, view);
  if (e.player != null && /^(touch|kick|pass|shot|deflect|save|tackle)$/.test(e.type)) lastToucher = e.player; // for own goals (the sim's goal event has no scorer then)
  spDirector.notify(e, view);
  switch (e.type) {
    case 'kick': case 'pass': audio.kick(Math.min(1, (e.speed ?? 12) / 30) * (e.chip ? 0.6 : 1));
      if (e.kind === 'header' && e.shot) { lastShotAt = frameNow; lastShotPos = b ? { x: b.x, y: Math.max(1.35, b.y), z: b.z } : null; } // pass 24: a header at goal sends no 'shot' event (its replay / celebration used to miss it)
      break;
    case 'substitution': {
      const club = roster.teams[e.team];
      const name = num => club.players.find(p => p.num === num)?.name || '#' + num;
      hud.toast(`${club.short} · ${name(e.in)} entra / ${name(e.out)} sale`); break;
    }
    case 'shot': audio.kick(Math.min(1, (e.speed ?? 25) / 32)); audio.rise(); rig.kick(0.15); rig.onShot(); stadium.react('shot'); lastShotAt = frameNow; lastShotPos = b ? { x: b.x, y: b.y, z: b.z, volley: b.y > 0.45 && b.y <= 1.3 && b.owner == null } : null; break;
    case 'touch': audio.touch(e.kind === 'trap' ? 0.7 : 0.35); break;
    case 'bounce': if ((e.speed ?? 0) > 3) audio.thud(Math.min(1, e.speed / 15) * 0.5); break;
    case 'card': hud.card(e.color === 'red' || e.color === 2 ? 'red' : 'yellow', cardName(e), 3); break;
    case 'net': audio.swish(); if (b) pitch.netRipple(e.x ?? b.x, e.y ?? Math.min(b.y, 2.3), e.z ?? b.z, 0.55); break;
    case 'goal': lastGoalEvent = e; if (b) pitch.netRipple(e.x ?? b.x, e.y ?? Math.min(b.y, 2.3), e.z ?? b.z, 0.7); break;
    case 'save': audio.save(); audio.nearMiss(); stadium.react('chance'); if (e.punch) audio.thud(0.9); keeperReach(e); break;
    case 'post': audio.post(); audio.nearMiss(); stadium.react('chance'); rig.kick(0.2); break;
    case 'tackle': audio.thud(0.7); break;
    case 'foul': audio.thud(0.7); audio.whistle('foul'); break;
    case 'whistle': if (e.reason !== 'foul') audio.whistle(e.reason === 'kickoff' ? 'kickoff' : undefined); if (e.reason === 'offside') hud.banner('FUERA DE JUEGO', '', 1.6); break;
    case 'advantage': hud.advantage(2.5); break;
  }
}
// A save must never resolve visually with an upright, idle keeper. Normally players.js anticipates the shot (catch / claim / dive timed
// onto the ball's arrival); only if that did not fire (deflection, late change of path) and the sim reports a save while the keeper's anim is not a
// keeper action, the VIEW plays a dive toward the ball's side (or a catch when it is at his body) for 0.9 s, started 0.22 s into
// the clip so the hands are already out at contact.
let gkReach = null, lastToucher = null, lastShotAt = -1e9, lastShotPos = null;
const GK_ACTION = /^gk_(dive|catch|claim|tip|punch|spread|pickup|parry)/;
function keeperReach(e) {
  if (!view || e.player == null || (players && players.reacting(e.player))) return; // the keeper anticipated this shot (players.js _keeper): nothing to patch up
  const g = view.players.find((p) => p.id === e.player); if (!g || GK_ACTION.test(g.anim || '')) return;
  const b = view.ball, dx = b.x - g.x, dz = b.z - g.z, fx = Math.cos(g.facing), fz = Math.sin(g.facing), lat = dx * fz - dz * fx; // + = keeper's left
  const anim = Math.abs(lat) < 0.6 && b.y < 1.9 ? 'gk_catch' : lat > 0 ? 'gk_dive_left' : 'gk_dive_right';
  gkReach = { id: g.id, anim, t0: view.t };
}
function applyKeeperReach(v) {
  if (!gkReach) return v; const el = v.t - gkReach.t0;
  if (el < -0.05 || el > 0.9 || v.phase === 'kickoff') { gkReach = null; return v; }
  const i = v.players.findIndex((p) => p.id === gkReach.id); if (i < 0 || GK_ACTION.test(v.players[i].anim || '')) return v;
  const players = v.players.slice(); players[i] = { ...players[i], anim: gkReach.anim, animT: Math.max(0, el) + 0.22, reachNow: 1 }; return { ...v, players };
}
function cardName(e) { const p = view && view.players.find((q) => q.id === e.player); const tm = roster.teams[e.team ?? (p ? p.team : 0)]; const rp = p && tm.players.find((r) => r.num === p.num); return rp ? rp.name : (p ? '#' + p.num : ''); }
function goalScored(scoring) {
  if (goalCool > 0) return; goalCool = 4;
  audio.goalFor(scoring === myTeam); audio.say('¡Gol de '+roster.teams[scoring].name+'!'); stadium.excite(1); stadium.react('goal', scoring); rig.kick(0.5);
  { const ge = lastGoalEvent && lastGoalEvent.team === scoring ? lastGoalEvent : null, sp = ge && ge.scorer != null && view ? view.players.find((q) => q.id === ge.scorer) : null;
    const og = !!(ge && ge.ownGoal), op = og && lastToucher != null && view ? view.players.find((q) => q.id === lastToucher && q.team !== scoring) : null, who0 = sp || op;
    const club = who0 ? roster.teams[who0.team] : null, rp = who0 && club ? club.players.find((q) => q.num === who0.num) || club.bench?.find((q) => q.num === who0.num) : null;
    const surname = rp ? rp.name.split(' ').pop() : who0 ? '#' + who0.num : null;
    const who = og ? `${surname || 'Gol en propia puerta'} (PP)` : surname || roster.teams[scoring].name;
    const minute = view ? Math.min(view.half === 1 ? 45 : 90, Math.floor(view.matchClock) + 1) : null, sc = view ? view.score : [0, 0];
    hud.goal({ color: roster.teams[scoring].colors.primary, scorer: who, minute, line: `${roster.teams[0].short} ${sc[0]}-${sc[1]} ${roster.teams[1].short}` });
    stats.goal(scoring, og ? surname || 'Gol en propia puerta' : who, minute, og);
    goalCard = { name: rp ? rp.name : who, num: who0 ? who0.num : null, color: (club || roster.teams[scoring]).colors.primary, club: (club || roster.teams[scoring]).name, minute, og }; }
  // the celebration plays first (scorer's run + knee slide, team-mates arriving), then the replay. Online the server's goal pause keeps
  // running during the replay. Measured in a two-browser match (pass 21): with a fixed timing the replay ran until 6.5 s after the goal
  // while the server kicked off at 5.0 s, so the kick-off happened behind the replay. The online plan is therefore fitted into the
  // server's own pause (`resetIn`, replay-plan.js fitOnline): it is over 0.35 s before the kick-off positions are set, and the replay is
  // also ended the moment the live phase leaves 'goal' (tick). Pass 24: the pacing comes from settings.replays (Full / Short / Off).
  const online = mode === 'online';
  // pass 22: presentation variety. The finish decides the replay angle set and the celebration: a long-range strike (> 22 m) gets the
  // high behind-the-goal finish angle and the arms-out airplane run; a header the reverse-angle crane build-up and the point to the
  // sky; otherwise the angle set alternates per goal and the celebration is picked per scorer (+ goal count), with a late equaliser /
  // winner always the knee slide.
  const scorerId = lastGoalEvent && lastGoalEvent.team === scoring ? lastGoalEvent.scorer ?? null : null;
  const recent = lastShotPos && frameNow - lastShotAt < 5000, shotDist = recent ? Math.hypot(Math.abs(lastShotPos.x) - 52.5, lastShotPos.z) : 0, header = recent && lastShotPos.y > 1.3;
  const shot = recent ? { dist: shotDist, header, volley: !!lastShotPos.volley, depth: 52.5 - Math.abs(lastShotPos.x) + (Math.abs(lastShotPos.z) > 9.16 ? 6 : 0) } : null; // depth: > 5.5 = outside the six-yard box
  const plan = planFor(dbg.replays || settings.replays, shot, online, view && view.resetIn != null ? view.resetIn : null);
  const nGoals = view ? view.score[0] + view.score[1] : 0, minute = view ? Math.floor(view.matchClock) + 1 : 0, diff = view ? view.score[scoring] - view.score[1 - scoring] : 1;
  let style = ['knee', 'airplane', 'sky'][(((scorerId ?? 5) * 7 + nGoals) % 3 + 3) % 3];
  if (shotDist > 22) style = 'airplane'; else if (header) style = 'sky';
  if (minute >= 80 && (diff === 0 || diff === 1)) style = 'knee';
  const set = shotDist > 22 ? 'b' : header ? 'c' : nGoals % 2 ? 'c' : 'a';
  if (goalCard) goalCard.how = goalCard.og ? 'Gol en propia puerta' : header ? 'Remate de cabeza' : shotDist > 22 ? `${Math.round(shotDist)} m de distancia` : shotDist > 0 ? 'Remate desde ' + Math.max(1, Math.round(shotDist)) + ' m' : '';
  replayPending = { at: frameNow + plan.cele * 1000, goalT: frameNow / 1000, plan, scorer: scorerId, set, card: goalCard }; goalCard = null;
  if (plan.off && online) replayPending = null; // online + replays off: the live goal pause (celebration, walk back) runs to the server's kick-off
  hud.goalDur(Math.min(3.6, plan.cele + 0.5)); // the GOAL graphic is gone by the cut
  if (view) director.start(view, scoring, scorerId, Math.sign(R.camera.position.z) || 1, style, plan.cele);
  dbg.lastPresentation = { style, set, shotDist: +shotDist.toFixed(1), header, volley: !!(shot && shot.volley), scorer: scorerId, mode: normMode(dbg.replays || settings.replays), cele: +plan.cele.toFixed(2), span: +(plan.span || 0).toFixed(2), third: !!plan.third };
  lastGoalEvent = null;
}

function hasBall() {
  if (!view || !view.ball || view.ball.owner == null) return false;
  const o = view.players.find((p) => p.id === view.ball.owner); return !!o && o.team === myTeam;
}
function pollInput(dt) {
  const state = view || curr, restart = state?.setPiece;
  const attacking = attackingControls(state, myTeam);
  if (dbg.input) { const r = typeof dbg.input === 'function' ? dbg.input(dt) : dbg.input; if (r) { lastInp = r; return r; } }
  const r = input.poll(dt, restartInputBasis(restart, myTeam, rig.basis()), { hasBall: attacking, restart: !!restart?.aim });
  if (foulHold.active) { if (r.pass || r.shoot || r.lob || r.through) foulHold.skip(); lastInp = { moveX: 0, moveZ: 0 }; return lastInp; } // pass 28: a button skips the beat; nothing reaches the sim meanwhile
  lastInp = r; return r;
}
let paused = false, controlsOpen = false;
const CONTROLS_HTML = CONTROLS_KEYS_HTML;
function refreshTeamSheet() {
  if (!teamPanel?.open) return;
  const state = mode === 'local' ? match : view;
  const sheet = mode === 'local' ? match?.teams[myTeam].sheet : state?.teams?.[myTeam];
  if (state && sheet) teamPanel.update({ phase: state.phase, players: state.players, sheet, controlled: state.controlled?.[myTeam] });
}
function openTeamSheet() {
  if (mode === 'menu' || !view || view.phase === 'fulltime') return;
  pausedUI = true; paused = mode === 'local'; carry = null; sendCarry = null;
  const club = roster.teams[myTeam];
  const squad = mode === 'local' ? match.teams[myTeam].squad : onlineSquad || makeSquad(club);
  teamPanel = new TeamSheet(menu.root, club, squad, myTeam, request => {
    if (mode === 'local') {
      const err = Shared.manageTeam(match, myTeam, request);
      if (err) teamPanel.notice(err);
      refreshTeamSheet();
    } else net.manage(request);
  }, () => setPaused(false));
  refreshTeamSheet();
}
function setPaused(v) {
  if (mode === 'menu') return; paused = v && mode === 'local' ? true : false;
  teamPanel = null;
  if (v) menu.pause(mode === 'local', CONTROLS_HTML, view ? statsHtml(stats, simStats(), roster) : '');
  else if (view?.phase === 'halftime') menu.halftime(view.score, names(), statsHtml(stats, simStats(), roster));
  else if (view?.phase !== 'fulltime') menu.clear();
  pausedUI = v;
}
let pausedUI = false;
function togglePause() { setPaused(!pausedUI); }
function toggleControls() { if (mode === 'menu') { return; } if (pausedUI) { setPaused(false); return; } controlsOpen = !controlsOpen; if (controlsOpen) menu.controls(CONTROLS_HTML); else menu.clear(); }
input.onPause = togglePause; input.onControls = toggleControls;
const touch = new TouchControls(input, document.getElementById('app'), { onPause: () => { if (!pausedUI) setPaused(true); },
  onEnable: () => { practiceHint.textContent = 'Entrenamiento de regates · pulgar izquierdo para moverte (al borde para correr) · pausa para abrir el menú'; } });

// ---- frame
// Debug instrumentation (window.__game.dbg.poss): per-sim-tick possession accounting for the local match.
// ticks: play = open play; own = [mine, theirs] ticks with an owner; flight = [mine, theirs] ticks while that side's
// pass/shot is travelling; loose = contested. lost = how my side's spells ended. summary() gives percentages.
function newPoss() { return { play: 0, own: [0, 0], flight: [0, 0], loose: 0, dead: 0, spells: 0, lost: {}, passes: 0, passesOk: 0, shots: 0, shotsAgainst: 0, tackles: 0, tacklesWon: 0, switches: 0, _last: null, _ctl: null, _m: null,
  summary() { const o = this.own[0] + this.own[1], withMe = this.own[0] + this.flight[0], withThem = this.own[1] + this.flight[1];
    return { possessionOfOwned: o ? Math.round(100 * this.own[0] / o) : 0, possessionInclPassesInFlight: withMe + withThem ? Math.round(100 * withMe / (withMe + withThem)) : 0, ownerTicksShareOfAllTicks: Math.round(100 * this.own[0] / Math.max(1, this.play + this.dead)), ballInFlightOrLooseShareOfPlay: Math.round(100 * (this.play - o) / Math.max(1, this.play)), passes: this.passes, passCompletion: this.passes ? Math.round(100 * this.passesOk / this.passes) : 0, shots: this.shots, shotsAgainst: this.shotsAgainst, tackles: this.tackles, tacklesWon: this.tacklesWon, spells: this.spells, lost: this.lost, autoSwitches: this.switches, playSeconds: Math.round(this.play / 60) }; } }; }
function trackPossession(m, me, events) {
  if (dbg.poss?._m !== m) { dbg.poss = newPoss(); dbg.poss._m = m; }
  const P = dbg.poss, b = m.ball, st = m.stats;
  P.passes = st[me].passes; P.passesOk = st[me].passesOk; P.shots = st[me].shots; P.shotsAgainst = st[1 - me].shots;
  for (const e of events || []) if (e.type === 'tackle' && m.players[e.player]?.team === me) { P.tackles++; if (e.success) P.tacklesWon++; }
  if (P._ctl != null && m.controlled[me] !== P._ctl && b.owner !== m.controlled[me] && !(b.pass && b.pass.to === m.controlled[me])) P.switches++;
  P._ctl = m.controlled[me];
  if (m.phase !== 'play') { P.dead++; return; }
  P.play++;
  const o = b.owner != null ? m.players[b.owner] : null;
  if (o) {
    const k = o.team === me ? 0 : 1; P.own[k]++;
    if (P._last === 0 && k === 1) { const c = P._cause || 'loose ball'; P.lost[c] = (P.lost[c] || 0) + 1; }
    if (k === 0 && P._last !== 0) P.spells++;
    P._last = k; P._cause = null; P._tk = m.dbg.tackle || 0; P._pk = m.dbg.poke || 0;
  } else {
    const fl = b.shot ? b.shot.team : b.pass && !b.pass.resolved ? b.pass.team : null;
    if (fl != null) P.flight[fl === me ? 0 : 1]++; else P.loose++;
    if (P._last === 0 && !P._cause) P._cause = (m.dbg.tackle || 0) > (P._tk || 0) ? 'tackled' : (m.dbg.poke || 0) > (P._pk || 0) ? 'poked away' : b.shot ? 'shot' : b.pass ? 'pass not completed' : 'loose ball';
  }
}
const mergeInput = (a, b) => (!a ? b : { ...b, callShort: a.callShort || b.callShort, pass: a.pass || b.pass, through: a.through || b.through, lob: a.lob || b.lob, shoot: a.shoot || b.shoot, tackle: a.tackle || b.tackle, slide: a.slide || b.slide, switchPlayer: a.switchPlayer || b.switchPlayer, skill: a.skill || b.skill, skillX: b.skill ? b.skillX : a.skillX, skillZ: b.skill ? b.skillZ : a.skillZ });
let drsT = 0, drsN = 0, drsSlow = 0, hqT = 0, drsHold = 6;
let last = performance.now(), fpsAcc = 0, fpsN = 0, fpsShown = 0, slowWins = 0, t = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (dbg.paused) { last = now; return; } // debug step mode: dbg.step(dt) drives the loop
  if (glLost && mode !== 'online') { last = now; return; } // pass 24: hold a local match while the GPU context is gone
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  // dynamic resolution on High: three consecutive 1 s windows under ~56 fps => render 12% fewer pixels per axis (floor 1x device-independent)
  if (R.quality === 'high' && mode !== 'menu' && !paused && !dbg.noAutoQuality && document.visibilityState === 'visible') {
    drsHold -= dt; if (drsHold < 0) { drsT += dt; drsN++; }
    if (drsT >= 1) { const f = drsN / drsT; drsT = 0; drsN = 0; if (f < 56 && R.scale > 0.56) { if (++drsSlow >= 3) { drsHold = 4; /* a resize itself costs ~0.3 s: only after 3 slow seconds in a row, then settle */ R.scale *= 0.88; R.resize(); drsSlow = 0; } } else drsSlow = 0; }
  }
  tick(now, dt);
}
function tick(now, dt) {
  t += dt; frameNow = now;
  fpsAcc += dt; fpsN++;
  if (fpsAcc >= 2) { fpsShown = fpsN / fpsAcc; if (!dbg.paused && !dbg.noAutoQuality && R.quality !== 'low' && fpsShown < 38 && mode !== 'menu') { if (++slowWins >= 2) { R.setQuality(R.quality === 'high' ? 'medium' : 'low'); if (SHOW_DEBUG) hud.toast(`Performance mode: quality ${R.quality}`); slowWins = 0; } } else slowWins = 0; fpsAcc = 0; fpsN = 0; }
  const events = [];
  if (mode === 'local' && match) {
    let inp = mergeInput(carry, pollInput(dt)); carry = null;
    if (inp && (replay || replayPending) && input.usingPad && (inp.pass || inp.shoot)) skipPresentation(); // pass 24: pad skip
    if (paused || replay) { inp = null; acc = 0; }
    if (practice && practiceReady && inp) {
      if (startsPractice(inp)) {
        practiceReady = false;
        players.time = curr.t; // Contact events use match time from the first input onward.
      }
      else { practiceVisualOffset += dt; inp = null; acc = 0; }
    }
    acc += dt; let stepped = false;
    while (inp && acc >= STEP) {
      if (practice) preparePracticeStep(match);
      prev = curr; Shared.stepMatch(match, { [myTeam]: stepped ? stripEdges(inp) : inp, [1 - myTeam]: null }, STEP); curr = Shared.getSnapshot(match);
      trackPossession(match, myTeam, curr.events);
      if (curr.events) events.push(...curr.events); stepped = true; acc -= STEP;
    }
    if (!stepped && inp) carry = inp;
    if (dbg.events) { events.push(...dbg.events); dbg.events = null; } // test hook: inject sim events (capture scripts)
    view = lerpSnap(prev, curr, acc / STEP);
    if (practice && practiceReady && view) view = { ...view, t: view.t + practiceVisualOffset };
  } else if (mode === 'online' && net) {
    const inp = teamPanel?.open ? { moveX: 0, moveZ: 0 } : mergeInput(sendCarry, pollInput(dt)); sendCarry = null;
    if ((replay || replayPending) && input.usingPad && (inp.pass || inp.shoot)) skipPresentation(); // pass 24: pad skip
    pred.step(dt, inp, view && view.phase);
    if (!probe && Math.hypot(inp.moveX, inp.moveZ) > 0.6 && lastMoveMag < 0.1) { probe = { t: performance.now() }; const ls = buf.snaps.length ? buf.snaps[buf.snaps.length - 1].s : null, me = ls && ls.players.find((p) => p.controlled && p.team === myTeam); if (me) { probe.id = me.id; probe.vx = me.vx; probe.vz = me.vz; } }
    lastMoveMag = Math.hypot(inp.moveX, inp.moveZ);
    if (now - lastSendT >= 15) { inp.seq = ++inputSeqSent; net.sendInput(inp); lastSendT = now; } else sendCarry = inp; // 60 Hz input send, edges merged
    if (now - pingT > 2000) { net.ping(); pingT = now; }
    const s = buf.sample(); view = s.view; events.push(...s.events);
    if (view) view = applyPrediction(view);
  }
  if (view && mode !== 'menu' && !replay) { ring.push({ t: now / 1000, v: view }); while (ring.length && ring[0].t < now / 1000 - 10) ring.shift(); }
  if (replayPending && !replayPending.wiped && now >= replayPending.at - 380 && mode !== 'menu' && !paused) { replayPending.wiped = true; hud.wipe(replayPending.plan.off ? '' : 'REPETICIÓN'); } // sting covers the cut into the replay
  if (replayPending && now >= replayPending.at && mode !== 'menu' && !paused) startReplay(now);
  const liveView = view;
  if (replay && mode === 'online' && liveView && liveView.phase !== 'goal') endReplay(); // never let a replay cover live play
  if (replay && liveView) replay.liveResetIn = liveView.phase === 'goal' && liveView.resetIn != null ? liveView.resetIn : null; // pass 24: online pacing guard (replaySpeed)
  if (replay && view) { const rv = replayView(now, dt); if (rv) { view = { ...rv, score: liveView.score, matchClock: liveView.matchClock, half: liveView.half }; events.length = 0; } else { endReplay(); } } // scoreboard keeps the live score (it showed 0-0 during the replay of the 1-0 goal)
  if (view && mode !== 'menu') {
    if (teamPanel?.open) refreshTeamSheet();
    if (dbg.viewHook) view = dbg.viewHook(view, dt) || view;
    if (!replay && !dbg.noFoulHold) { view = foulHold.apply(view, events, dt); const st = foulHold.started; // pass 28: hold the broadcast camera on a foul before the set piece
      if (st?.foul) { const by = view.players.find((q) => q.id === st.foul.by), tm = by && roster.teams[by.team], rp = tm && [...(tm.players || []), ...(tm.bench || [])].find((q) => q.num === by.num);
        if (by && tm) { hud.replayCard({ color: tm.colors.primary, num: by.num, name: rp ? rp.name : '#' + by.num, club: tm.name, how: st.reason === 'penalty' ? 'Falta · penalti' : 'Falta' }); foulCard = true; } }
      if (foulCard && !foulHold.active) { foulCard = false; hud.replayCard(null); } }
    if (!replay && director.active) view = director.apply(view); // goal pause: staged celebration (view only)
    if (!replay && !dbg.noStage) view = spDirector.apply(view);
    for (const e of events) onEvent(e);
    // score change => goal
    if (!replay && (view.score[0] !== lastScore[0] || view.score[1] !== lastScore[1])) { goalScored(view.score[0] > lastScore[0] ? 0 : 1); lastScore = [...view.score]; }
    goalCool -= dt;
    if (!replay && view.phase !== lastPhase) {
      if (view.phase === 'halftime') { if (!teamPanel?.open) menu.halftime(view.score, names(), statsHtml(stats, simStats(), roster)); audio.whistle('end'); }
      else if (lastPhase === 'halftime') { if (!teamPanel?.open) menu.clear(); hud.lowerThird(`Segunda parte · ${view.score[0]}-${view.score[1]}`); }
      if (view.phase === 'fulltime' && !ended) { ended = true; audio.whistle('end'); audio.say('Final del partido'); menu.fulltime(view.score, names(), mode === 'online', false, statsHtml(stats, simStats(), roster)); }
      if (view.phase === 'kickoff' && lastPhase === 'fulltime') { ended = false; menu.clear(); }
      if (view.phase === 'freekick' && view.setPiece && view.setPiece.indirect) hud.toast('TIRO LIBRE INDIRECTO', 2.5);
      if ((view.phase === 'goalkick' || view.phase === 'corner') && frameNow - lastShotAt < 2500) { stadium.react('chance'); audio.nearMiss(); } // a shot just wide / turned round the post: the crowd rises (pass 22: and swells)
      // the sim PLACES players at a set piece and at the kick-off after a goal (no walk): hide the jump behind a short dip to black
      if (lastPhase && ((view.phase === 'kickoff' && lastPhase === 'goal') || ((view.phase === 'freekick' || view.phase === 'corner') && view.setPiece?.aim) || (view.phase === 'throwin' && view.setPiece?.snap))) fadeK = view.phase === 'kickoff' ? 1 : view.phase === 'throwin' ? 0.6 : 0.9; // pass 22: a far throw-in taker is placed at the ball
      lastPhase = view.phase;
    }
    { const up = !replay && view.phase === 'goal' && view.resetIn != null && view.resetIn < 0.26; // `resetIn`: seconds until the kick-off positions are set
      fadeK = up ? Math.min(1, fadeK + dt / 0.2) : Math.max(0, fadeK - dt / 0.4); const o = fadeK < 0.01 ? '0' : fadeK.toFixed(2); if (o !== fadeShown) { fadeEl.style.opacity = o; fadeShown = o; } }
    // camera flip so my team always attacks to the right
    const gk = view.players.find((p) => p.team === myTeam && p.role === 'GK');
    if (gk && Math.abs(gk.x) > 20 && mode === 'online') rig.setFlip(gk.x > 0);
    else if (gk && Math.abs(gk.x) > 20) rig.setFlip(gk.x > 0);
    if (!players.warm || players.warmQ !== R.quality) { players.warmQ = R.quality; players.prewarm(() => R.render(), view); last = performance.now(); drsT = drsN = drsSlow = 0; drsHold = 6; }
    if (!replay) view = applyKeeperReach(view);
    players.update(view, dt, myTeam);
    // High: stream the 4k textures after kick-off; they are swapped in while a pause / half-time / full-time overlay is up
    if (assets && R.quality === 'high' && !dbg.paused) { if (assets.hqState === 'idle') assets.loadHQ(); hqT += dt; if (assets.hqQueue.length && hqT > 0.5 && (view.phase === 'halftime' || view.phase === 'fulltime' || pausedUI)) { hqT = 0; assets.pumpHQ(R.renderer); } } // a 4k upload stalls ~350 ms: only behind a menu overlay
    ball.update(replay ? view.ball : players.visualBall(view), dt);
    if (dbg.beforeCam) dbg.beforeCam(view, dt);
    rig.focusHold = foulHold.focus; rig.update(view, dt, foulHold.active ? null : players.controlled);
    if (!replay && director.active) director.camera(R.camera, dt);
    if (replay) { // two angles: a tight side-on tracking shot of the build-up, then a hard cut to a low behind-the-goal camera for the finish
      const b = view.ball; let lx = b.x, lz = b.z, wantFov = 36;
      const angleA = !replay.inThird && replay.tt < replay.tg - 0.75 && replay.tg - replay.tStart > 1.4; // pass 24: online too (the plan is fitted to the server pause)
      if (replay.inThird) { // pass 24: 3rd angle (spectacular finish only): the strike again from a new position
        if (!replay.p3) { const hb = replay.set !== 'b'; // high behind the goal; set b already used it, so a low side-on from the ball's own touchline instead
          const s3 = b.z >= 0 ? 1 : -1; replay.p3 = hb ? new THREE.Vector3(replay.side * 58, 7.5, Math.max(-5, Math.min(5, -b.z * 0.3))) : new THREE.Vector3(Math.max(-56, Math.min(56, b.x - replay.side * 3)), 1.7, Math.max(-38, Math.min(38, b.z + s3 * 16)));
          replay.hb3 = hb; replayCamLook.set(b.x, 1, b.z); }
        lx = b.x; lz = b.z;
        wantFov = replay.hb3 ? Math.max(16, Math.min(40, 700 / Math.max(10, Math.hypot(b.x - replay.side * 58, b.z)))) : 30;
        if (replay.tt >= replay.tg) wantFov = replay.hb3 ? 20 : 24;
        replay.fov = replay.fov === undefined ? wantFov : replay.fov + (wantFov - replay.fov) * Math.min(1, dt * 2.5);
        replayCamLook.x += (lx - replayCamLook.x) * Math.min(1, dt * 6); replayCamLook.z += (lz - replayCamLook.z) * Math.min(1, dt * 6); replayCamLook.y = 0.9 + b.y * 0.6;
        R.camera.position.copy(replay.p3); R.camera.lookAt(replayCamLook); R.camera.fov = replay.fov; R.camera.updateProjectionMatrix();
      } else if (angleA) { // tracking telephoto from the camera-side touchline, slightly behind the ball so the goal sits in the background
        const csz = replay.csz ?? (replay.csz = (rig.flip ? -1 : 1) * (replay.set === 'c' ? -1 : 1)); // set c: the reverse angle from the far touchline
        const tx = Math.max(-58, Math.min(58, b.x - replay.side * 9)), tz = Math.max(-39, Math.min(39, Math.max(-34, Math.min(34, b.z)) + csz * 17)); // stays inside the board surround (a camera in the stand renders the crowd point-blank)
        if (!replay.aPos) replay.aPos = new THREE.Vector3(tx, replay.set === 'c' ? 8.5 : 4.2, tz); // set c: a crane height, looking down on the move
        replay.aPos.x += (tx - replay.aPos.x) * Math.min(1, dt * 2.2); replay.aPos.z += (tz - replay.aPos.z) * Math.min(1, dt * 2.2);
        replayCamLook.x += (b.x + replay.side * 2 - replayCamLook.x) * Math.min(1, dt * 4); replayCamLook.z += (b.z - replayCamLook.z) * Math.min(1, dt * 4); replayCamLook.y = 1.0 + b.y * 0.4;
        R.camera.position.copy(replay.aPos); R.camera.lookAt(replayCamLook); R.camera.fov = replay.set === 'c' ? 26 : 22; R.camera.updateProjectionMatrix();
      } else {
      if (replay.aPos && !replay.cutB) { replay.cutB = true; replayCamLook.set(b.x, 1, b.z); replay.fov = undefined; }
      // frame the finish, not just the ball: look between ball and scorer until the ball is in, then settle on the ball in the net; the lens opens enough to keep both
      const sc = replay.scorer != null ? view.players.find((q) => q.id === replay.scorer) : null;
      if (sc && replay.camZ !== undefined) { const w = 0.5; lx = b.x + (sc.x - b.x) * w; lz = b.z + (sc.z - b.z) * w;
        const cx = replay.side * 41, cz = replay.camZ, a1 = Math.atan2(b.z - cz, b.x - cx), a2 = Math.atan2(sc.z - cz, sc.x - cx); let da = Math.abs(a1 - a2); if (da > Math.PI) da = 2 * Math.PI - da;
        wantFov = Math.max(34, Math.min(50, da * 180 / Math.PI * 0.95 / (window.innerWidth / window.innerHeight) + 14)); }
      if (replay.set === 'b' && replay.tt < replay.tg) { lx = b.x; lz = b.z; wantFov = Math.max(16, Math.min(40, 700 / Math.max(10, Math.hypot(b.x - replay.side * 58, b.z)))); } // set b: on the ball as it comes at the lens (tightens as it nears)
      if (replay.tt >= replay.tg) { lx = b.x; lz = b.z; wantFov = 20; } // it is in: push in on the ball in the net (the hold used to be a wide, empty goal mouth)
      replay.fov = replay.fov === undefined ? wantFov : replay.fov + (wantFov - replay.fov) * Math.min(1, dt * 2.5);
      replayCamLook.x += (lx - replayCamLook.x) * Math.min(1, dt * 5); replayCamLook.z += (lz - replayCamLook.z) * Math.min(1, dt * 5); replayCamLook.y = 0.9 + b.y * 0.5;
      // low three-quarter angle ~16 m from the goal mouth (was 27 m out at 1.7 m height: the ball was a speck behind players' legs)
      if (replay.camZ === undefined) replay.camZ = replayCamLook.z >= 0 ? -15 : 15;
      if (replay.set === 'b') { // pass 22, long-range strike: high behind the goal, the shot comes at the lens; then the net bulges below it
        R.camera.position.set(replay.side * 58, 7.5, Math.max(-5, Math.min(5, replay.camZ * -0.2)));
      } else R.camera.position.set(replay.side * 41, 2.8, replay.camZ);
      R.camera.lookAt(replayCamLook); R.camera.fov = replay.fov; R.camera.updateProjectionMatrix();
      }
      if (!replay.rippled && replay.tt >= replay.tg) { replay.rippled = true; pitch.netRipple(b.x, Math.min(b.y, 2.3), b.z, 0.7); } // the net moves in the replay too
      if (replay.inThird && !replay.rippled3 && replay.tt >= replay.tg) { replay.rippled3 = true; pitch.netRipple(b.x, Math.min(b.y, 2.3), b.z, 0.7); }
    }
    hud.cine(!!replay || (director.active && view.phase === 'goal') || !!replayPending);
    if (!replay) stats.frame(view, dt);
    if (replay) restartView.reset();
    else restartView.update(view, myTeam, R.camera, input.charge(), dt, input.usingTouch && !input.usingPad ? 'touch' : input.usingPad);
    if (!replay && !director.active && view.phase === 'play' && !dbg.follow && !dbg.cam) rig.guard(view.ball); // pass 21: the ball keeps a ~14% margin in live play whatever camera is up (incl. the set-piece hold)
    players.markers(view, myTeam, replay ? null : input.charge(), lastInp);
    if (director.active && !replay) players.ring.visible = players.arrow.visible = false;
    if (!restartView.panel.hidden || replay) players.ring.visible = players.arrow.visible = players.recvRing.visible = players.land.visible = players.aim.visible = false;
    stadium.hideNear(!replay && director.close ? -1 // pass 27: the celebration close camera stands at the touchline: the stand behind / beside it must be there
      : !replay && restartView.camActive && restartView.hideSide != null && !dbg.follow && !dbg.cam ? restartView.hideSide // pass 22: the corner camera stands in the stand behind its flag
      : rig.mode === 'broadcast' && !replay && restartView.panel.hidden && !restartView.camActive && !dbg.follow && !dbg.cam ? (rig.flip ? 1 : 0) : -1);
    if (dbg.follow) { // debug close-up: track one player from a fixed world azimuth (az) at dist/height
      const f = dbg.follow, q = view.players.find((pp) => pp.id === f.id);
      if (q) { const d = f.dist ?? 6, az = f.az ?? 0; dbg.cam = { x: q.x + Math.cos(az) * d, y: f.h ?? 1.3, z: q.z + Math.sin(az) * d, tx: q.x, ty: f.ty ?? 0.95, tz: q.z, fov: f.fov ?? 30 }; }
    }
    if (dbg.cam) { const c = dbg.cam; R.camera.position.set(c.x, c.y, c.z); R.camera.lookAt(c.tx, c.ty ?? 0.9, c.tz); R.camera.fov = c.fov ?? 30; R.camera.updateProjectionMatrix(); }
    if (!replay && director.close) R.followLight(director.focus.x, director.focus.z); else R.followLight(view.ball.x, view.ball.z); // pass 27: shadows (shadow map) on the celebrating group in the close shot
    stadium.setBall(view.ball.x, view.ball.y, view.ball.z);
    if (!replay) { const bx = Math.abs(view.ball.x), bz = Math.abs(view.ball.z); audio.setDanger(view.phase === 'play' ? Math.max(0, Math.min(1, (bx - 30) / 18)) * (bz < 24 ? 1 : 0.5) : 0); } // pass 22: the bed rises as play nears either box
        let ls = null;
    if (players.controlled) { const v = players.labelPos.clone().project(R.camera); if (v.z < 1) ls = { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight }; }
    let pt = null; const pid = view.hud && view.hud.passTarget && view.hud.passTarget[myTeam];
    const rcv = view.ball.owner == null && view.ball.receiver != null ? view.players.find((p) => p.id === view.ball.receiver && p.team === myTeam) : null; // pass in flight: marker stays over the receiver
    if (rcv) { const v = new THREE.Vector3(rcv.x, 2.3, rcv.z).project(R.camera); if (v.z < 1) pt = { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight }; }
    else if (pid != null && hasBall()) { const q = view.players.find((p) => p.id === pid); if (q) { const v = new THREE.Vector3(q.x, 2.3, q.z).project(R.camera); if (v.z < 1) pt = { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight }; } }
    hud.passMarker(pt);
    { // off-screen pointers to my player and the ball
      const ndc = (x, y, z) => { const v = _ndc.set(x, y, z).project(R.camera); return { x: v.x, y: v.y, z: v.z }; };
      const live = !replay && view.phase === 'play' && !dbg.follow;
      hud.edgeArrow('player', live && players.controlled ? ndc(players.controlled.x, 1, players.controlled.z) : null);
      hud.edgeArrow('ball', live ? ndc(view.ball.x, Math.max(0.2, view.ball.y), view.ball.z) : null);
      if (!replay && !paused) hud.hintProgress(lastInp, dt);
      hud.$('firsthint').style.visibility = restartView.panel.hidden && !replay ? '' : 'hidden'; // set-piece panel owns the bottom of the screen
    }
    const ch = input.charge(); hud.setPower(ch ? ch.power : null, ls);
    hud.minimap(view, rig.flip, myTeam);
    touch.update(!pausedUI && !controlsOpen && !replay && !teamPanel?.open && view.phase !== 'halftime' && view.phase !== 'fulltime', attackingControls(view, myTeam));
    hud.update(view, players.controlled, ls, dt, SHOW_DEBUG ? fpsShown : 0);
    hud.setNet(mode === 'online' && net ? `ping ${(net.rtt * 1000) | 0} ms · buf ${buf.delay | 0} ms · jit ${buf.jitter.toFixed(0)}${pred.stats.n ? ' · pred err ' + (pred.stats.last * 100).toFixed(0) + ' cm' : ''}` : '')
  } else {
    restartView.reset(); touch.update(false, true);
    // menu backdrop: slow orbit over the pitch
    stadium.hideNear(-1);
    const a = t * 0.08; R.camera.position.set(Math.sin(a) * 70, 22, Math.cos(a) * 60); R.camera.lookAt(0, 0, 0); R.camera.fov = 40; R.camera.updateProjectionMatrix();
    R.followLight(0, 0);
  }
  view = liveView;
  pitch.update(dt); stadium.update(dt, t); audio.update(dt);
  R.render();
}

window.addEventListener('keydown', (e) => {
  if (e.code === 'Backspace' && practice && mode === 'local') { e.preventDefault(); startPractice(true); }
  else if (e.code === 'Escape' && mode !== 'menu') toMenu();
});
window.addEventListener('pointerdown', (e) => { audio.init(); if (e.target.closest && e.target.closest('.btn')) audio.click(); });

(async function boot() {
  menu.loading('Cargando…');
  const qs = new URLSearchParams(location.search);
  if (qs.get('squads') === 'ceo') settings.exhibition = true;
  if (qs.get('replays')) dbg.replays = normMode(qs.get('replays')); // test hook (pass 24); the menu setting is settings.replays
  const initialQuality = qs.get('q') || settings.quality;
  if (initialQuality === 'low' || initialQuality === 'medium' || initialQuality === 'high') R.setQuality(initialQuality);
  roster = await fetch('/roster.json', { signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined }).then((r) => r.json()).catch(() => null); // pass 21: a stalled request falls back to the built-in teams instead of holding the boot
  if (!roster) roster = { teams: [{ name: 'Local', short: 'HOM', colors: { primary: '#1b3f94', secondary: '#8c1c3a', shorts: '#14285e', socks: '#8c1c3a', gk: '#e8c21a' }, players: [] }, { name: 'Visitante', short: 'AWY', colors: { primary: '#f4f4f4', secondary: '#f4f4f4', shorts: '#f4f4f4', socks: '#f4f4f4', gk: '#2c9a5a' }, players: [] }] };
  originalRoster = roster;
  await hud.setRoster(roster);
  try { assets = await loadAssets(R.renderer.capabilities.getMaxAnisotropy(), false, (l, t) => menu.progress && menu.progress(l / t)); } catch (e) { console.warn('assets failed, using procedural players', e); assets = null; }
  applyCamSettings(); audio.applySettings(settings);
  R.resize(); hud.show(false); menu.main(names()); requestAnimationFrame(frame);
  if (qs.get('practice') === 'dribbling') startPractice();
  else if (qs.has('auto')) startLocal();
  // ---- deterministic capture harness: dbg.pause(), dbg.step(dt) advances sim+animation by dt and renders exactly once
  let vnow = performance.now();
  dbg.pause = (v = true) => { dbg.paused = v; vnow = performance.now(); };
  dbg.step = (dt = 1 / 60) => { vnow += dt * 1000; tick(vnow, dt); };
  if (qs.get('debug') === 'step') dbg.pause(true);
  window.__game = { ring, get replay() { return replay; }, get replayPending() { return replayPending; }, pred, buf, get net() { return net; }, dbg, R, pitch, stadium, ball, assets, get match() { return match; }, get players() { return players; }, Shared, rig, get view() { return view; }, get lastInp() { return lastInp; }, get sp() { return restartView; }, startLocal };
})();
