// Spectator view of an arena match: the game's own snapshot-driven renderer, read-only.
// Broadcast camera, no input, no HUD. Feeds on the same Snapshot objects the online client renders.
import * as Shared from '../../../shared/index.js';
import { createRenderer } from '../renderer.js';
import { buildPitch } from '../pitch.js';
import { buildStadium } from '../stadium.js';
import { BallView } from '../ball.js';
import { Players } from '../players.js';
import { loadAssets, setKickContactDelay } from '../animation.js';
import { CameraRig } from '../camera.js';
import { SnapBuffer } from '../net.js';

if (typeof Shared.KICK_CONTACT_DELAY === 'number') setKickContactDelay(Shared.KICK_CONTACT_DELAY);

export async function createSpectatorScene(canvas, onStatus = () => {}) {
  const R = createRenderer(canvas);
  if (new URLSearchParams(location.search).get('q') === 'low') R.setQuality('low');
  const rig = new CameraRig(R.camera);
  const pitch = buildPitch(R.scene);
  const stadium = buildStadium(R.scene, R.renderer);
  R.listeners.push((q) => stadium.setQuality(q));
  stadium.setQuality(R.quality);
  const ball = new BallView(R.scene);
  const buf = new SnapBuffer(100);
  let assets = null, players = null, roster = null, view = null, last = performance.now(), t = 0, frames = 0;
  onStatus('Loading players…');
  try { assets = await loadAssets(R.renderer.capabilities.getMaxAnisotropy(), false, (l, n) => onStatus(`Loading players… ${Math.round((100 * l) / n)}%`)); }
  catch (e) { console.warn('assets failed, using procedural players', e); assets = null; }
  onStatus('');
  new ResizeObserver(() => R.resize()).observe(canvas);
  R.resize();

  function setRoster(r) {
    roster = r || { teams: [{ name: 'Home', short: 'HOM', colors: { primary: '#2f66e0', secondary: '#c42a4a', shorts: '#14285e', socks: '#8c1c3a', gk: '#e8c21a' }, players: [] }, { name: 'Away', short: 'AWY', colors: { primary: '#f4f4f4', secondary: '#f4f4f4', shorts: '#f4f4f4', socks: '#f4f4f4', gk: '#2c9a5a' }, players: [] }] };
    if (players) players.dispose();
    players = new Players(R.scene, assets, roster);
    stadium.setKit(roster.teams[0].colors.primary, roster.teams[1].colors.primary, roster.teams[0].colors.secondary);
    buf.clear(); view = null;
  }

  // source: optional () => ({ view, events }) replacing the live snapshot buffer (replay); afterRender: called right
  // after each rendered frame (video capture must copy the WebGL canvas in the same task); manual: frames are only
  // rendered by step(dt) (off-line export).
  const hooks = { source: null, afterRender: null, manual: false };
  function render(dt) {
    t += dt; frames++;
    const s = !players ? { view: null, events: [] } : hooks.source ? hooks.source(dt) || { view: null, events: [] } : buf.sample();
    view = s.view;
    if (view && players) {
      for (const e of s.events) {
        players.notify(e);
        if (e.type === 'net' || e.type === 'goal') pitch.netRipple(e.x ?? view.ball.x, e.y ?? Math.min(view.ball.y, 2.3), e.z ?? view.ball.z, e.type === 'goal' ? 0.7 : 0.55);
        if (e.type === 'shot') rig.kick(0.15);
      }
      if (!players.warm) { players.prewarm(() => R.render(), view); last = performance.now(); }
      players.update(view, dt, 0);
      ball.update(players.visualBall(view), dt);
      rig.update(view, dt, null);
      stadium.hideNear(0);
      R.followLight(view.ball.x, view.ball.z);
    } else {
      stadium.hideNear(-1);
      const a = t * 0.08; R.camera.position.set(Math.sin(a) * 70, 22, Math.cos(a) * 60); R.camera.lookAt(0, 0, 0); R.camera.fov = 40; R.camera.updateProjectionMatrix();
      R.followLight(0, 0);
    }
    pitch.update(dt); stadium.update(dt, t);
    R.render();
    if (hooks.afterRender) hooks.afterRender(canvas, view);
  }
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (!hooks.manual) render(dt);
  }
  requestAnimationFrame(frame);
  return { setRoster, hooks, step: render, canvas, push: (snap) => { if (players) buf.push(snap); }, get view() { return view; }, get frames() { return frames; }, get ready() { return !!players; }, R };
}
