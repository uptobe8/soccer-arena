import { FORMATIONS, INSTRUCTIONS } from '../../shared/team.js';

// Main menu / lobby / end-of-match overlays (DOM).
import { settings, saveSettings } from './settings.js';
import './setup.css';

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const scoreline = (score, names) => `<div class="scoreline"><span class="tn">${esc(names[0])}</span><span class="sbox">${score[0]}</span><span class="sbox">${score[1]}</span><span class="tn">${esc(names[1])}</span></div>`;
const displayOpts = () => `<label for="q">Quality</label><select id="q"><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select>
  <label for="rp">Replays</label><select id="rp"><option value="short">Short</option><option value="full">Full</option><option value="off">Off</option></select>
  <label for="cm">Camera</label><select id="cm"><option value="broadcast">Broadcast</option><option value="behind">Pro (behind play)</option></select>
  <label for="ch">Camera height</label><input type="range" id="ch" min="0.7" max="1.5" step="0.05"><label for="zm">Zoom</label><input type="range" id="zm" min="0.8" max="1.3" step="0.05">`;
const K = (keys, what) => `<div><span>${what}</span><span>${keys.map((k) => `<kbd>${k}</kbd>`).join(' ')}</span></div>`;
export const CONTROLS_KEYS_HTML = `<div class="keys">
  <h4>KEYBOARD &middot; ATTACK</h4><h4>KEYBOARD &middot; DEFEND</h4>
  ${K(['WASD', 'Arrows'], 'Move')}${K(['H'], 'Standing tackle')}
  ${K(['Shift'], 'Sprint')}${K(['Shift+H', 'G'], 'Slide tackle')}
  ${K(['Space', 'J'], 'Pass (hold = harder)')}${K(['Ctrl', 'M'], 'Jockey')}
  ${K(['K'], 'Shoot (hold)')}${K(['F'], 'Team press (hold)')}
  ${K(['L'], 'Through ball')}${K(['T'], 'Rush keeper (hold)')}
  ${K(['I'], 'Lob / cross')}${K(['Q'], 'Switch player')}
  ${K(['U'], 'Finesse shot')}${K(['O'], 'Driven shot / pass')}
  ${K(['Alt', 'N'], 'Chip modifier')}${K(['E'], 'Skill move (+ direction)')}
  ${K(['Ctrl', 'M'], 'Close control / shield')}${K(['R'], 'Call for short pass')}
  <h4>GAMEPAD &middot; ATTACK</h4><h4>GAMEPAD &middot; DEFEND</h4>
  ${K(['L-stick'], 'Move')}${K(['B'], 'Tackle')}
  ${K(['RT'], 'Sprint')}${K(['X'], 'Slide')}
  ${K(['A'], 'Pass')}${K(['LT'], 'Jockey')}
  ${K(['B'], 'Shoot')}${K(['A'], 'Team press (hold)')}
  ${K(['X'], 'Through ball')}${K(['Y'], 'Rush keeper (hold)')}
  ${K(['Y'], 'Lob / cross')}${K(['LB', 'R-stick flick'], 'Switch player')}
  ${K(['RB'], 'Finesse')}${K(['LB'], 'Chip')}
  ${K(['LT'], 'Close control / shield')}${K(['R-stick', 'R3'], 'Skill move')}
  <h4>GENERAL</h4><h4>&nbsp;</h4>
  ${K(['C', 'D-pad up'], 'Change camera')}${K(['P', 'Start'], 'Pause')}
  ${K(['Tab', 'Back'], 'Controls')}${K(['Esc'], 'Quit to menu')}
</div>`;

const T = (what, how) => `<div><span>${what}</span><span><kbd>${how}</kbd></span></div>`;
export const CONTROLS_TOUCH_HTML = `<div class="keys">
  <h4>TOUCH &middot; ATTACK</h4><h4>TOUCH &middot; DEFEND</h4>
  ${T('Move (left thumb, anywhere)', 'Stick')}${T('Standing tackle', 'Tackle')}
  ${T('Sprint', 'Stick to edge / Sprint')}${T('Slide tackle', 'Slide')}
  ${T('Pass (hold = harder)', 'Pass')}${T('Switch player', 'Switch')}
  ${T('Shoot (hold for power)', 'Shoot')}${T('Team press (hold)', 'Press')}
  ${T('Through ball', 'Through')}${T('Sprint', 'Sprint')}
  ${T('Lob / cross', 'Lob')}${T('Pause', 'II')}
</div>`;
const ctrlHtml = () => (typeof document !== 'undefined' && document.documentElement.classList.contains('touch') ? CONTROLS_TOUCH_HTML : CONTROLS_KEYS_HTML);

export class Menu {
  constructor(root, cb) {
    this.root = root; this.cb = cb; this.back = null; this.onlineAction = 'host'; this.roomCode = '';
    root.addEventListener('keydown', (event) => {
      if (!root.querySelector('.setup-screen')) return;
      event.stopPropagation();
      if (event.key === 'Escape' && this.back) { event.preventDefault(); this.back(); }
    });
    root.addEventListener('keyup', (event) => { if (root.querySelector('.setup-screen')) event.stopPropagation(); });
  }
  get quality() { return settings.quality; } set quality(v) { settings.quality = v; saveSettings(); }
  get formation() { return settings.formation; } get instruction() { return settings.instruction; }
  get difficulty() { return settings.difficulty; } get assist() { return settings.assist; }
  clear() { this.back = null; this.root.innerHTML = ''; }
  _ov(html) { this.back = null; this.root.innerHTML = `<div class="overlay">${html}</div>`; return this.root.firstChild; }
  _page(title, trail, html, back) {
    this.back = back;
    this.root.innerHTML = `<section class="setup-screen"><div class="setup-wrap">
      <nav class="setup-nav" aria-label="Match setup"><button class="setup-back" id="setup-back">Back</button>
      <ol class="setup-trail">${trail.map((name, i) => `<li ${i === trail.length - 1 ? 'aria-current="page"' : ''}>${esc(name)}</li>`).join('')}</ol></nav>
      <h1>${title}</h1>${html}</div></section>`;
    const page = this.root.firstChild;
    page.querySelector('#setup-back').onclick = back;
    page.querySelector('h1').tabIndex = -1;
    page.querySelector('h1').focus({ preventScroll: true });
    return page;
  }
  main(rosterNames) {
    this.cb.onMenu?.();
    this.rosterNames = rosterNames || this.rosterNames;
    this.back = null;
    this.root.innerHTML = `<section class="setup-screen setup-home" aria-label="Soccer Arena main menu"><div class="setup-wrap">
      <h1>Soccer<span>Arena</span></h1>
      <div class="setup-choices setup-three">
        <button class="setup-choice" id="b-arena"><strong>Agent vs Agent</strong><span>Pick your clubs and models</span></button>
        <button class="setup-choice" id="b-human"><strong>Human vs Human</strong><span>Online 1v1 with a friend</span></button>
        <button class="setup-choice" id="b-computer"><strong>Human vs Computer</strong><span>Matches and training</span></button>
      </div></div></section>`;
    this.root.querySelector('#b-computer').onclick = () => this.computerModes();
    this.root.querySelector('#b-human').onclick = () => this.online();
    this.root.querySelector('#b-arena').onclick = () => { location.href = '/arena.html?setup=1'; };
    this.root.querySelector('#b-arena').focus({ preventScroll: true });
  }
  computerModes() {
    const page = this._page('Take the pitch.', ['Home', 'Human vs Computer'], `<div class="setup-choices setup-three">
      <button class="setup-choice" id="choose-cpu"><strong>Play vs CPU</strong><span>Choose your match settings</span></button>
      <button class="setup-choice" id="choose-quick"><strong>Quick Match</strong><span>Easy opponent. Assisted play.</span></button>
      <button class="setup-choice" id="choose-practice"><strong>Dribbling Practice</strong><span>Time on the training ground</span></button>
    </div>`, () => this.main());
    page.querySelector('#choose-cpu').onclick = () => this.matchSetup('match');
    page.querySelector('#choose-quick').onclick = () => this.matchSetup('quick');
    page.querySelector('#choose-practice').onclick = () => this.matchSetup('practice');
  }
  _matchOptions() {
    return `<div class="setup-field"><label for="match-mode">Squads</label><select id="match-mode"><option value="original">Original squads</option><option value="exhibition">AI CEO XI</option></select></div>`;
  }
  _bindSquads(page) {
    const select = page.querySelector('#match-mode');
    select.value = settings.exhibition ? 'exhibition' : 'original';
    select.onchange = () => { settings.exhibition = select.value === 'exhibition'; saveSettings(); };
  }
  matchSetup(mode = 'match') {
    if (mode === 'practice') { this.practiceSetup(); return; }
    const page = this._page('Make it your match.', ['Home', 'Human vs Computer', mode === 'quick' ? 'Quick Match' : 'Play vs CPU'], `<div class="setup-panel">
      <div class="setup-fields">
        <div class="setup-field"><label for="df">Difficulty</label><select id="df"><option value="easy">Easy</option><option value="normal">Normal</option><option value="hard">Hard</option><option value="legend">Legend</option></select></div>
        <div class="setup-field"><label for="hl">Minutes per half</label><select id="hl"><option value="2">2 minutes</option><option value="3">3 minutes</option><option value="5">5 minutes</option></select></div>
        <div class="setup-field"><label for="sd">Your team</label><select id="sd"><option value="home">${esc(this.rosterNames?.[0] || 'Home')}</option><option value="away">${esc(this.rosterNames?.[1] || 'Away')}</option></select></div>
        ${this._matchOptions()}
      </div>
      <details class="setup-advanced"><summary>More match options</summary><div class="setup-fields">
        <div class="setup-field"><label for="as">Assistance</label><select id="as"><option value="assisted">Assisted</option><option value="semi">Semi-assisted</option><option value="manual">Manual</option></select></div>
        <div class="setup-field"><label for="pre-formation">Formation</label><select id="pre-formation"></select></div>
        <div class="setup-field"><label for="pre-instruction">Defensive approach</label><select id="pre-instruction"></select></div>
        <div class="setup-field"><label for="pre-replays">Goal replays</label><select id="pre-replays"><option value="short">Short</option><option value="full">Full</option><option value="off">Off</option></select></div>
      </div></details>
    </div><div class="setup-actions"><button class="setup-primary" id="b-cpu">Kick off</button></div>`, () => this.computerModes());
    const formation = page.querySelector('#pre-formation'), instruction = page.querySelector('#pre-instruction');
    for (const key of Object.keys(FORMATIONS)) formation.add(new Option(key, key));
    for (const [key, name] of Object.entries(INSTRUCTIONS)) instruction.add(new Option(name, key));
    this._bindSquads(page);
    const bind = this._binder(page);
    bind('#df', 'difficulty'); bind('#hl', 'half', Number); bind('#sd', 'side'); bind('#as', 'assist');
    bind('#pre-formation', 'formation'); bind('#pre-instruction', 'instruction'); bind('#pre-replays', 'replays');
    if (mode === 'quick') {
      page.querySelector('#df').value = 'easy'; page.querySelector('#as').value = 'assisted';
    }
    page.querySelector('#b-cpu').onclick = () => {
      settings.difficulty = page.querySelector('#df').value; settings.assist = page.querySelector('#as').value; saveSettings();
      this.cb.onLocal();
    };
  }
  practiceSetup() {
    const page = this._page('Find your touch.', ['Home', 'Human vs Computer', 'Dribbling Practice'], `<div class="setup-panel"><div class="setup-fields">${this._matchOptions()}</div></div>
      <div class="setup-actions"><button class="setup-primary" id="b-practice">Start practice</button></div>`, () => this.computerModes());
    this._bindSquads(page);
    page.querySelector('#b-practice').onclick = () => this.cb.onPractice();
  }
  _binder(o) { return (id, key, conv = (v) => v) => { const el = o.querySelector(id); if (!el) return; el.value = settings[key]; el.onchange = el.oninput = (e) => { settings[key] = conv(e.target.value); saveSettings(); if (key === 'quality') this.cb.onQuality(settings.quality); if (key === 'camH' || key === 'zoom' || key === 'camMode') this.cb.onCam && this.cb.onCam(); }; }; }
  _bindDisplay(o) { const bind = this._binder(o); bind('#q', 'quality'); bind('#cm', 'camMode'); bind('#rp', 'replays'); bind('#ch', 'camH', Number); bind('#zm', 'zoom', Number); for (const s of o.querySelectorAll('select')) s.onkeydown = s.onkeyup = e => e.stopPropagation(); }
  online(msg = '') {
    const join = this.onlineAction === 'join';
    const page = this._page('Bring a friend.', ['Home', 'Human vs Human', join ? 'Join a match' : 'Host a match'], `<div class="setup-panel">
      <div class="setup-switch" role="tablist" aria-label="Online match">
        <button id="host-tab" role="tab" aria-selected="${!join}" aria-controls="host-room">Host a match</button>
        <button id="join-tab" role="tab" aria-selected="${join}" aria-controls="join-room">Join a match</button>
      </div>
      <div id="host-room" role="tabpanel" aria-labelledby="host-tab" ${join ? 'hidden' : ''}>
        <p class="setup-note">Create a room, then share its four-letter code with your opponent.</p>
        <div class="setup-fields">${this._matchOptions()}</div>
        <div class="setup-actions"><button class="setup-primary" id="b-create">Create room</button></div>
      </div>
      <form id="join-room" role="tabpanel" aria-labelledby="join-tab" ${join ? '' : 'hidden'}>
        <label for="code">Room code</label><input class="room-input" id="code" type="text" maxlength="4" minlength="4" pattern="[A-Za-z]{4}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD" value="${esc(this.roomCode)}" required>
        <div class="setup-actions"><button class="setup-primary" id="b-join" type="submit">Join match</button></div>
      </form><p class="setup-error" role="alert">${esc(msg)}</p>
    </div>`, () => this.main());
    this._bindSquads(page);
    const pick = (action) => { this.roomCode = page.querySelector('#code').value; this.onlineAction = action; this.online(); };
    page.querySelector('#host-tab').onclick = () => pick('host');
    page.querySelector('#join-tab').onclick = () => pick('join');
    page.querySelector('#b-create').onclick = () => { this.onlineAction = 'host'; this.cb.onCreate(); };
    page.querySelector('#join-room').onsubmit = (event) => {
      event.preventDefault(); this.roomCode = page.querySelector('#code').value.trim().toUpperCase();
      if (/^[A-Z]{4}$/.test(this.roomCode)) { this.onlineAction = 'join'; this.cb.onJoin(this.roomCode); }
    };
    page.querySelector('#code').oninput = (event) => { this.roomCode = event.target.value; };
  }
  waiting(code) {
    this._page('Your pitch is ready.', ['Home', 'Human vs Human', 'Room ready'], `<div class="setup-panel">
      <p class="setup-note">Share this code with your opponent.</p><div class="setup-room-code">${esc(code || '····')}</div>
      <p class="setup-note" role="status">Waiting for your opponent to join…</p>
    </div>`, () => this.cb.onBack());
  }
  pause(isLocal, controlsHtml, statsHtml = '') {
    const o = this._ov(`<h1>PAUSED</h1><h2>${isLocal ? 'Match paused' : 'Online match keeps running'}</h2>
      <div class="tabs"><button data-t="match" class="on">Match</button><button data-t="controls">Controls</button><button data-t="settings">Settings</button></div>
      <div class="tabpane" data-p="match">${statsHtml}<div class="row"><button class="btn" id="b-res">Resume</button><button class="btn alt" id="b-team">Team management</button><button class="btn alt" id="b-quit">Quit to menu</button></div></div>
      <div class="tabpane hidden" data-p="controls">${ctrlHtml()}</div>
      <div class="tabpane hidden" data-p="settings"><div class="card" style="text-align:left"><div class="opts">${displayOpts()}
        <label for="vol">Volume</label><input type="range" id="vol" min="0" max="1" step="0.05"><label for="mute">Mute</label><input type="checkbox" id="mute" style="justify-self:start"></div></div></div>`);
    const tabs = [...o.querySelectorAll('.tabs button')], panes = [...o.querySelectorAll('.tabpane')];
    const pick = (t) => { tabs.forEach((b) => b.classList.toggle('on', b.dataset.t === t)); panes.forEach((p) => p.classList.toggle('hidden', p.dataset.p !== t)); };
    tabs.forEach((b) => { b.onclick = () => pick(b.dataset.t); });
    this._bindDisplay(o);
    const vol = o.querySelector('#vol'), mute = o.querySelector('#mute'); vol.value = settings.volume; mute.checked = settings.mute;
    vol.oninput = () => { settings.volume = +vol.value; saveSettings(); this.cb.onAudio && this.cb.onAudio(); }; mute.onchange = () => { settings.mute = mute.checked; saveSettings(); this.cb.onAudio && this.cb.onAudio(); };
    o.querySelector('#b-team').onclick = this.cb.onManagement;
    o.querySelector('#b-res').onclick = () => this.cb.onResume(); o.querySelector('#b-quit').onclick = () => this.cb.onBack();
    setTimeout(() => o.querySelector('#b-res')?.focus({ preventScroll: true }), 0);
  }
  controls() { this._ov(`<h1>CONTROLS</h1><h2>Tab to close</h2>${ctrlHtml()}`); this.root.firstChild.style.background = 'rgba(2,4,10,.88)'; }
  loading(msg) {
    this.back = null;
    this.root.innerHTML = `<section class="setup-screen"><div class="setup-wrap setup-loading"><h1>Soccer Arena</h1><p role="status">${esc(msg)}</p><div id="loadbar"><i></i></div></div></section>`;
  }
  progress(f) { const b = this.root.querySelector('#loadbar i'); if (b) b.style.width = Math.round(Math.max(0, Math.min(1, f)) * 100) + '%'; }
  message(title, sub, btn = 'Main menu') {
    const o = this._ov(`<h1>${title}</h1><h2>${sub}</h2><div class="row"><button class="btn" id="b-ok">${btn}</button></div>`);
    o.querySelector('#b-ok').onclick = () => this.cb.onBack();
  }
  halftime(score, names, statsHtml = '') {
    const o = this._ov(`<h1>HALF TIME</h1>${scoreline(score, names)}${statsHtml}<button class="btn" id="b-team">Team management</button>`);
    o.style.background = 'radial-gradient(ellipse at center, rgba(6,10,24,.72), rgba(2,4,10,.9))'; o.querySelector('#b-team').onclick = this.cb.onManagement;
  }
  fulltime(score, names, online, waitingRematch, statsHtml = '') {
    const win = score[0] === score[1] ? 'DRAW' : (score[0] > score[1] ? names[0] : names[1]) + ' WIN';
    const o = this._ov(`<h1>FULL TIME</h1><h2>${esc(win)}</h2>${scoreline(score, names)}${statsHtml}
      <div class="row"><button class="btn" id="b-re">${waitingRematch ? 'Waiting for opponent...' : 'Rematch'}</button><button class="btn alt" id="b-menu">Main menu</button></div>`);
    o.querySelector('#b-re').onclick = () => this.cb.onRematch();
    o.querySelector('#b-menu').onclick = () => this.cb.onBack();
    this.root.firstChild.style.background = 'radial-gradient(ellipse at center, rgba(6,10,24,.78), rgba(2,4,10,.94))';
  }
}
