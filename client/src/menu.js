import { CLUBS, STADIUMS } from './club-catalog.js';
import { FORMATIONS, INSTRUCTIONS } from '../../shared/team.js';

// Main menu / lobby / end-of-match overlays (DOM).
import { settings, saveSettings } from './settings.js';
import './setup.css';

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const scoreline = (score, names) => `<div class="scoreline"><span class="tn">${esc(names[0])}</span><span class="sbox">${score[0]}</span><span class="sbox">${score[1]}</span><span class="tn">${esc(names[1])}</span></div>`;
const displayOpts = () => `<label for="q">Calidad</label><select id="q"><option value="high">Alta</option><option value="medium">Media</option><option value="low">Baja</option></select>
  <label for="rp">Repeticiones</label><select id="rp"><option value="short">Cortas</option><option value="full">Completas</option><option value="off">Desactivadas</option></select>
  <label for="cm">Cámara</label><select id="cm"><option value="broadcast">Retransmisión</option><option value="behind">Pro (detrás del jugador)</option></select>
  <label for="ch">Altura de cámara</label><input type="range" id="ch" min="0.7" max="1.5" step="0.05"><label for="zm">Zoom</label><input type="range" id="zm" min="0.8" max="1.3" step="0.05">`;
const K = (keys, what) => `<div><span>${what}</span><span>${keys.map((k) => `<kbd>${k}</kbd>`).join(' ')}</span></div>`;
export const CONTROLS_KEYS_HTML = `<div class="keys">
  <h4>TECLADO &middot; ATAQUE</h4><h4>TECLADO &middot; DEFENSA</h4>
  ${K(['WASD', 'Flechas'], 'Mover')}${K(['H'], 'Entrada de pie')}
  ${K(['Shift'], 'Correr')}${K(['Shift+H', 'G'], 'Entrada deslizante')}
  ${K(['Espacio', 'J'], 'Pase (mantener para más potencia)')}${K(['Ctrl', 'M'], 'Contener')}
  ${K(['K'], 'Tirar (mantener)')}${K(['F'], 'Presión de equipo (mantener)')}
  ${K(['L'], 'Pase al hueco')}${K(['T'], 'Salida del portero (mantener)')}
  ${K(['I'], 'Pase elevado / centro')}${K(['Q'], 'Cambiar jugador')}
  ${K(['U'], 'Tiro colocado')}${K(['O'], 'Tiro / pase potente')}
  ${K(['Alt', 'N'], 'Vaselina')}${K(['E'], 'Regate (+ dirección)')}
  ${K(['Ctrl', 'M'], 'Control cercano / proteger')}${K(['R'], 'Pedir pase corto')}
  <h4>MANDO &middot; ATAQUE</h4><h4>MANDO &middot; DEFENSA</h4>
  ${K(['Joystick izq.'], 'Mover')}${K(['B'], 'Entrada')}
  ${K(['RT'], 'Correr')}${K(['X'], 'Deslizar')}
  ${K(['A'], 'Pase')}${K(['LT'], 'Contener')}
  ${K(['B'], 'Tiro')}${K(['A'], 'Presión de equipo (mantener)')}
  ${K(['X'], 'Pase al hueco')}${K(['Y'], 'Salida del portero (mantener)')}
  ${K(['Y'], 'Pase elevado / centro')}${K(['LB', 'Joystick der.'], 'Cambiar jugador')}
  ${K(['RB'], 'Colocado')}${K(['LB'], 'Vaselina')}
  ${K(['LT'], 'Control cercano / proteger')}${K(['Joystick der.', 'R3'], 'Regate')}
  <h4>GENERAL</h4><h4>&nbsp;</h4>
  ${K(['C', 'Cruceta arriba'], 'Cambiar cámara')}${K(['P', 'Start'], 'Pausa')}
  ${K(['Tab', 'Atrás'], 'Controles')}${K(['Esc'], 'Salir al menú')}
</div>`;

const T = (what, how) => `<div><span>${what}</span><span><kbd>${how}</kbd></span></div>`;
export const CONTROLS_TOUCH_HTML = `<div class="keys">
  <h4>TÁCTIL &middot; ATAQUE</h4><h4>TÁCTIL &middot; DEFENSA</h4>
  ${T('Mover (pulgar izquierdo)', 'Joystick')}${T('Entrada de pie', 'Entrada')}
  ${T('Correr', 'Joystick al borde / correr')}${T('Entrada deslizante', 'Deslizar')}
  ${T('Pase (mantener para más potencia)', 'Pase')}${T('Cambiar jugador', 'Cambiar')}
  ${T('Tirar (mantener para potencia)', 'Tiro')}${T('Presión de equipo (mantener)', 'Presión')}
  ${T('Pase al hueco', 'Al hueco')}${T('Correr', 'Correr')}
  ${T('Pase elevado / centro', 'Centro')}${T('Pausa', 'II')}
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
      <nav class="setup-nav" aria-label="Configurar partido"><button class="setup-back" id="setup-back">Atrás</button>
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
    this.root.innerHTML = `<section class="setup-screen setup-home" aria-label="Menú principal de Soccer Arena"><div class="setup-wrap">
      <h1>Soccer<span>Arena</span></h1><p class="setup-note">Edición española ampliada · 94 clubes y selecciones · 8 estadios</p>
      <div class="setup-choices setup-three">
        <button class="setup-choice" id="b-arena"><strong>IA contra IA</strong><span>Repeticiones de partidos de IA</span></button>
        <button class="setup-choice" id="b-human"><strong>Jugador contra jugador</strong><span>Partido online con un amigo</span></button>
        <button class="setup-choice" id="b-computer"><strong>Jugador contra CPU</strong><span>Partidos y entrenamiento</span></button>
      </div></div></section>`;
    this.root.querySelector('#b-computer').onclick = () => this.computerModes();
    this.root.querySelector('#b-human').onclick = () => this.online();
    this.root.querySelector('#b-arena').onclick = () => { location.href = '/arena.html?setup=1'; };
    this.root.querySelector('#b-arena').focus({ preventScroll: true });
  }
  computerModes() {
    const page = this._page('Sal al campo', ['Inicio', 'Jugador contra CPU'], `<div class="setup-choices setup-three">
      <button class="setup-choice" id="choose-cpu"><strong>Jugar contra CPU</strong><span>Configura tu partido</span></button>
      <button class="setup-choice" id="choose-quick"><strong>Partido rápido</strong><span>Rival fácil. Juego asistido.</span></button>
      <button class="setup-choice" id="choose-practice"><strong>Entrenamiento de regates</strong><span>Practica en el campo</span></button>
    </div>`, () => this.main());
    page.querySelector('#choose-cpu').onclick = () => this.matchSetup('match');
    page.querySelector('#choose-quick').onclick = () => this.matchSetup('quick');
    page.querySelector('#choose-practice').onclick = () => this.matchSetup('practice');
  }
  _clubOptions() {
    const groups = [...new Set(CLUBS.map(c=>c.league))];
    const opts = '<optgroup label="Originales"><option value="original-home">Blaugrana FC</option><option value="original-away">Los Blancos CF</option></optgroup>' + groups.map(g=>'<optgroup label="'+esc(g)+'">'+CLUBS.filter(c=>c.league===g).map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+'</option>').join('')+'</optgroup>').join('');
    return `<div class="setup-field"><label for="club-home">Equipo local</label><select id="club-home">${opts}</select></div><div class="setup-field"><label for="club-away">Equipo visitante</label><select id="club-away">${opts}</select></div><div class="setup-field"><label for="stadium-choice">Estadio</label><select id="stadium-choice">${STADIUMS.map(x=>'<option value="'+x.id+'">'+esc(x.name)+'</option>').join('')}</select></div><div class="setup-field"><label for="crowd-mode">Ambiente</label><select id="crowd-mode"><option value="normal">Estadio lleno</option><option value="derby">Derbi intenso</option><option value="quiet">Entrenamiento tranquilo</option></select></div><p class="setup-note" style="grid-column:1/-1">Clubes y selecciones: equipaciones aproximadas, escudos genéricos y plantillas ficticias. Estadios procedurales.</p>`;
  }
  _bindClubs(page) {
    const bind=this._binder(page); bind('#club-home','homeClub'); bind('#club-away','awayClub'); bind('#stadium-choice','stadium'); bind('#crowd-mode','crowdMode');
  }
  _matchOptions() {
    return `<div class="setup-field"><label for="match-mode">Plantillas</label><select id="match-mode"><option value="original">Plantillas originales</option><option value="exhibition">Once de directivos de IA</option></select></div>`;
  }
  _bindSquads(page) {
    const select = page.querySelector('#match-mode');
    select.value = settings.exhibition ? 'exhibition' : 'original';
    select.onchange = () => { settings.exhibition = select.value === 'exhibition'; saveSettings(); };
  }
  matchSetup(mode = 'match') {
    if (mode === 'practice') { this.practiceSetup(); return; }
    const page = this._page('Configura tu partido', ['Inicio', 'Jugador contra CPU', mode === 'quick' ? 'Partido rápido' : 'Jugar contra CPU'], `<div class="setup-panel">
      <div class="setup-fields">
        <div class="setup-field"><label for="df">Dificultad</label><select id="df"><option value="easy">Fácil</option><option value="normal">Normal</option><option value="hard">Difícil</option><option value="legend">Leyenda</option></select></div>
        <div class="setup-field"><label for="hl">Minutos por parte</label><select id="hl"><option value="2">2 minutos</option><option value="3">3 minutos</option><option value="5">5 minutos</option><option value="8">8 minutos</option><option value="10">10 minutos</option><option value="15">15 minutos</option><option value="20">20 minutos</option><option value="45">45 minutos</option></select></div>
        <div class="setup-field"><label for="sd">Controlas</label><select id="sd"><option value="home">Equipo local</option><option value="away">Equipo visitante</option></select></div>
        ${this._clubOptions()}
      </div>
      <details class="setup-advanced"><summary>Más opciones de partido</summary><div class="setup-fields">
        <div class="setup-field"><label for="as">Asistencia</label><select id="as"><option value="assisted">Asistida</option><option value="semi">Semiasistida</option><option value="manual">Manual</option></select></div>
        <div class="setup-field"><label for="pre-formation">Formación</label><select id="pre-formation"></select></div>
        <div class="setup-field"><label for="pre-instruction">Planteamiento defensivo</label><select id="pre-instruction"></select></div>
        <div class="setup-field"><label for="pre-replays">Repeticiones de goles</label><select id="pre-replays"><option value="short">Cortas</option><option value="full">Completas</option><option value="off">Desactivadas</option></select></div>
      </div></details>
    </div><div class="setup-actions"><button class="setup-primary" id="b-cpu">Empezar partido</button></div>`, () => this.computerModes());
    const formation = page.querySelector('#pre-formation'), instruction = page.querySelector('#pre-instruction');
    for (const key of Object.keys(FORMATIONS)) formation.add(new Option(key, key));
    for (const [key, name] of Object.entries(INSTRUCTIONS)) instruction.add(new Option(name, key));
    settings.exhibition = false;
    this._bindClubs(page);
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
    const page = this._page('Entrena tu técnica', ['Inicio', 'Jugador contra CPU', 'Entrenamiento de regates'], `<div class="setup-panel"><div class="setup-fields">${this._clubOptions()}</div></div>
      <div class="setup-actions"><button class="setup-primary" id="b-practice">Iniciar entrenamiento</button></div>`, () => this.computerModes());
    settings.exhibition = false;
    this._bindClubs(page);
    page.querySelector('#b-practice').onclick = () => this.cb.onPractice();
  }
  _binder(o) { return (id, key, conv = (v) => v) => { const el = o.querySelector(id); if (!el) return; el.value = settings[key]; el.onchange = el.oninput = (e) => { settings[key] = conv(e.target.value); saveSettings(); if (key === 'quality') this.cb.onQuality(settings.quality); if (key === 'camH' || key === 'zoom' || key === 'camMode') this.cb.onCam && this.cb.onCam(); }; }; }
  _bindDisplay(o) { const bind = this._binder(o); bind('#q', 'quality'); bind('#cm', 'camMode'); bind('#rp', 'replays'); bind('#ch', 'camH', Number); bind('#zm', 'zoom', Number); for (const s of o.querySelectorAll('select')) s.onkeydown = s.onkeyup = e => e.stopPropagation(); }
  online(msg = '') {
    const join = this.onlineAction === 'join';
    const page = this._page('Invita a un amigo', ['Inicio', 'Jugador contra jugador', join ? 'Unirse a un partido' : 'Organizar partido'], `<div class="setup-panel">
      <div class="setup-switch" role="tablist" aria-label="Partido online">
        <button id="host-tab" role="tab" aria-selected="${!join}" aria-controls="host-room">Organizar partido</button>
        <button id="join-tab" role="tab" aria-selected="${join}" aria-controls="join-room">Unirse a un partido</button>
      </div>
      <div id="host-room" role="tabpanel" aria-labelledby="host-tab" ${join ? 'hidden' : ''}>
        <p class="setup-note">Crea una sala y comparte su código de cuatro letras con tu rival.</p>
        <div class="setup-fields">${this._matchOptions()}</div>
        <div class="setup-actions"><button class="setup-primary" id="b-create">Crear sala</button></div>
      </div>
      <form id="join-room" role="tabpanel" aria-labelledby="join-tab" ${join ? '' : 'hidden'}>
        <label for="code">Código de sala</label><input class="room-input" id="code" type="text" maxlength="4" minlength="4" pattern="[A-Za-z]{4}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD" value="${esc(this.roomCode)}" required>
        <div class="setup-actions"><button class="setup-primary" id="b-join" type="submit">Unirse al partido</button></div>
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
    this._page('El campo está preparado', ['Inicio', 'Jugador contra jugador', 'Sala preparada'], `<div class="setup-panel">
      <p class="setup-note">Comparte este código con tu rival.</p><div class="setup-room-code">${esc(code || '····')}</div>
      <p class="setup-note" role="status">Esperando a tu rival…</p>
    </div>`, () => this.cb.onBack());
  }
  pause(isLocal, controlsHtml, statsHtml = '') {
    const o = this._ov(`<h1>PAUSA</h1><h2>${isLocal ? 'Partido en pausa' : 'El partido online continúa'}</h2>
      <div class="tabs"><button data-t="match" class="on">Partido</button><button data-t="controls">Controles</button><button data-t="settings">Ajustes</button></div>
      <div class="tabpane" data-p="match">${statsHtml}<div class="row"><button class="btn" id="b-res">Continuar</button><button class="btn alt" id="b-team">Gestión del equipo</button><button class="btn alt" id="b-quit">Salir al menú</button></div></div>
      <div class="tabpane hidden" data-p="controls">${ctrlHtml()}</div>
      <div class="tabpane hidden" data-p="settings"><div class="card" style="text-align:left"><div class="opts">${displayOpts()}
        <label for="crowd-vol">Público</label><input type="range" id="crowd-vol" min="0" max="1" step="0.05"><label for="fx-vol">Efectos</label><input type="range" id="fx-vol" min="0" max="1" step="0.05"><label for="voice">Locución en español</label><input type="checkbox" id="voice"><label for="vol">Volumen general</label><input type="range" id="vol" min="0" max="1" step="0.05"><label for="mute">Silenciar</label><input type="checkbox" id="mute" style="justify-self:start"></div></div></div>`);
    const tabs = [...o.querySelectorAll('.tabs button')], panes = [...o.querySelectorAll('.tabpane')];
    const pick = (t) => { tabs.forEach((b) => b.classList.toggle('on', b.dataset.t === t)); panes.forEach((p) => p.classList.toggle('hidden', p.dataset.p !== t)); };
    tabs.forEach((b) => { b.onclick = () => pick(b.dataset.t); });
    this._bindDisplay(o);
    for(const [id,key] of [['crowd-vol','crowdVolume'],['fx-vol','fxVolume']]) { const el=o.querySelector('#'+id); el.value=settings[key]; el.oninput=()=>{settings[key]=+el.value;saveSettings();this.cb.onAudio?.();}; }
    const voice=o.querySelector('#voice');voice.checked=settings.commentary;voice.onchange=()=>{settings.commentary=voice.checked;saveSettings();this.cb.onAudio?.();};
    const vol = o.querySelector('#vol'), mute = o.querySelector('#mute'); vol.value = settings.volume; mute.checked = settings.mute;
    vol.oninput = () => { settings.volume = +vol.value; saveSettings(); this.cb.onAudio && this.cb.onAudio(); }; mute.onchange = () => { settings.mute = mute.checked; saveSettings(); this.cb.onAudio && this.cb.onAudio(); };
    o.querySelector('#b-team').onclick = this.cb.onManagement;
    o.querySelector('#b-res').onclick = () => this.cb.onResume(); o.querySelector('#b-quit').onclick = () => this.cb.onBack();
    setTimeout(() => o.querySelector('#b-res')?.focus({ preventScroll: true }), 0);
  }
  controls() { this._ov(`<h1>CONTROLES</h1><h2>Pulsa Tab para cerrar</h2>${ctrlHtml()}`); this.root.firstChild.style.background = 'rgba(2,4,10,.88)'; }
  loading(msg) {
    this.back = null;
    this.root.innerHTML = `<section class="setup-screen"><div class="setup-wrap setup-loading"><h1>Soccer Arena</h1><p role="status">${esc(msg)}</p><div id="loadbar"><i></i></div></div></section>`;
  }
  progress(f) { const b = this.root.querySelector('#loadbar i'); if (b) b.style.width = Math.round(Math.max(0, Math.min(1, f)) * 100) + '%'; }
  message(title, sub, btn = 'Menú principal') {
    const o = this._ov(`<h1>${title}</h1><h2>${sub}</h2><div class="row"><button class="btn" id="b-ok">${btn}</button></div>`);
    o.querySelector('#b-ok').onclick = () => this.cb.onBack();
  }
  halftime(score, names, statsHtml = '') {
    const o = this._ov(`<h1>DESCANSO</h1>${scoreline(score, names)}${statsHtml}<button class="btn" id="b-team">Gestión del equipo</button>`);
    o.style.background = 'radial-gradient(ellipse at center, rgba(6,10,24,.72), rgba(2,4,10,.9))'; o.querySelector('#b-team').onclick = this.cb.onManagement;
  }
  fulltime(score, names, online, waitingRematch, statsHtml = '') {
    const win = score[0] === score[1] ? 'EMPATE' : (score[0] > score[1] ? names[0] : names[1]) + ' GANA';
    const o = this._ov(`<h1>FINAL DEL PARTIDO</h1><h2>${esc(win)}</h2>${scoreline(score, names)}${statsHtml}
      <div class="row"><button class="btn" id="b-re">${waitingRematch ? 'Esperando al rival…' : 'Revancha'}</button><button class="btn alt" id="b-menu">Menú principal</button></div>`);
    o.querySelector('#b-re').onclick = () => this.cb.onRematch();
    o.querySelector('#b-menu').onclick = () => this.cb.onBack();
    this.root.firstChild.style.background = 'radial-gradient(ellipse at center, rgba(6,10,24,.78), rgba(2,4,10,.94))';
  }
}
