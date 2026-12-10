import { FORMATIONS, INSTRUCTIONS, RATING_NAMES, SUB_LIMIT } from '../../shared/team.js';
import { showPlayerPortrait } from './portraits.js';
import './team-sheet.css';

function element(tag, text, cls) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function option(value, label) { return new Option(label, String(value)); }
function field(label, id) {
  const wrapper = element('label', label, 'sheet-field');
  const select = element('select'); select.id = id;
  wrapper.append(select);
  return { wrapper, select };
}

export class TeamSheet {
  constructor(root, club, squad, team, submit, close) {
    this.team = team;
    this.portraits = new Map(club.players.filter(p => p.portraitId).map(p => [p.num, p.portraitId]));
    this.squad = new Map(squad.map(a => [a.num, a]));
    this.submit = submit;
    this.panel = element('section', null, 'overlay team-sheet');
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-label', 'Gestión del equipo');
    this.panel.innerHTML = `<div class="sheet-frame">
      <header class="sheet-head"><div><span class="sheet-club"></span><h1>Gestión del equipo</h1></div><button class="sheet-close" type="button">Volver al partido</button></header>
      <div class="sheet-body"><div><div class="sheet-tactics"></div><div class="sheet-pitch" aria-label="Once titular"><i class="sheet-half"></i><i class="sheet-box"></i><i class="sheet-box top"></i></div></div>
      <div class="sheet-subs"><h2>Cambios</h2><div class="sheet-remaining"></div><div class="sheet-athlete"><img class="sheet-portrait" alt="" hidden><p class="sheet-selected"></p></div><div class="sheet-in"></div>
        <table><caption>Player ratings</caption><thead><tr><th>Attribute</th><th>Desactivadas</th><th>On</th></tr></thead><tbody></tbody></table>
        <button class="sheet-confirm" type="button"></button><div class="sheet-pending"></div><div class="sheet-notice" role="status"></div></div></div></div>`;
    this.$ = s => this.panel.querySelector(s);
    this.$('.sheet-club').textContent = club.name;
    this.$('.sheet-close').onclick = close;
    this.panel.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.code === 'Escape' || event.code === 'KeyP') { event.preventDefault(); close(); }
    });
    this.panel.addEventListener('keyup', event => event.stopPropagation());
    const formation = field('Formación', 'team-formation');
    for (const key of Object.keys(FORMATIONS)) formation.select.add(option(key, key));
    const instruction = field('Planteamiento defensivo', 'team-instruction');
    for (const [key, name] of Object.entries(INSTRUCTIONS)) instruction.select.add(option(key, name));
    this.$('.sheet-tactics').append(formation.wrapper, instruction.wrapper);
    this.formation = formation.select;
    this.instruction = instruction.select;
    this.formation.onchange = () => this.command({ formation: this.formation.value });
    this.instruction.onchange = () => this.command({ instruction: this.instruction.value });
    const incoming = field('Jugador suplente', 'team-incoming');
    this.bench = incoming.select;
    this.$('.sheet-in').append(incoming.wrapper);
    this.bench.onchange = () => this.comparison();
    this.$('.sheet-confirm').onclick = () => this.command({ sub: { out: this.out, in: Number(this.bench.value) } });
    root.replaceChildren(this.panel);
    this.$('.sheet-close').focus();
  }
  get open() { return this.panel.isConnected; }
  command(request) {
    this.notice('');
    this.submit(request);
  }
  notice(text) { this.$('.sheet-notice').textContent = text; }
  update({ phase, players, sheet, controlled }) {
    if (!sheet || !this.open) return;
    this.phase = phase;
    this.sheet = sheet;
    this.players = players.filter(p => p.team === this.team);
    const key = JSON.stringify([phase === 'play', sheet, this.players.map(p => [p.num, p.cards, p.role])]);
    if (this.key === key) {
      this.updateFitness();
      return;
    }
    this.key = key;
    this.formation.value = sheet.formation; this.instruction.value = sheet.instruction;
    if (!this.players.some(p => p.num === this.out && p.cards !== 2)) {
      this.out = (this.players.find(p => p.id === this.slotId && p.cards !== 2) || this.players.find(p => (p.controlled || p.id === controlled) && p.role !== 'GK' && p.cards !== 2) || this.players.find(p => p.role === 'FW' && p.cards !== 2) || this.players[0]).num;
    }
    this.renderPitch();
    this.$('.sheet-remaining').textContent = `${sheet.used} de ${SUB_LIMIT} utilizados${sheet.pending.length ? ' · ' + sheet.pending.length + ' pendientes' : ''}`;
    const pending = this.$('.sheet-pending');
    pending.replaceChildren();
    for (const change of sheet.pending) {
      const line = element('div', `Próxima interrupción · sale #${change.out} / entra #${change.in} `);
      const cancel = element('button', 'Cancelar', 'sheet-cancel');
      cancel.onclick = () => this.command({ cancel: change.out });
      line.append(cancel); pending.append(line);
    }
    this.selectPlayer(this.out);
  }
  renderPitch() {
    const pitch = this.$('.sheet-pitch');
    for (const el of pitch.querySelectorAll('button')) el.remove();
    for (const player of this.players) {
      const [, depth, width] = FORMATIONS[this.sheet.formation][player.id % 11];
      const athlete = this.squad.get(player.num);
      const name = athlete?.name || `#${player.num}`;
      const btn = element('button', null, 'sheet-player');
      btn.type = 'button'; btn.dataset.number = player.num; btn.disabled = player.cards === 2;
      btn.setAttribute('aria-label', `Seleccionar ${name}, ${player.role}, dorsal ${player.num}`);
      btn.style.left = (50 + width * 1.44) + '%';
      btn.style.top = (89 - depth * 1.21) + '%';
      btn.append(element('b', player.num), element('span', name.split(' ').pop()));
      btn.onclick = () => this.selectPlayer(player.num);
      pitch.append(btn);
    }
  }
  selectPlayer(num) {
    const oldBench = this.out === num ? this.bench.value : '';
    this.out = num;
    for (const el of this.panel.querySelectorAll('.sheet-player')) el.setAttribute('aria-pressed', String(+el.dataset.number === num));
    const p = this.players.find(p => p.num === num);
    this.slotId = p.id;
    showPlayerPortrait(this.$('.sheet-portrait'), this.portraits.get(num));
    this.updateFitness();
    this.bench.replaceChildren();
    const available = this.sheet.bench.map(n => this.squad.get(n)).filter(choice =>
      choice && (p.role === 'GK') === (choice.role === 'GK') && !this.sheet.pending.some(s => s.in === choice.num));
    available.sort((a, b) => Number(b.role === p.role) - Number(a.role === p.role));
    for (const choice of available) {
      this.bench.add(option(choice.num, `#${choice.num} ${choice.name} · ${choice.role}`));
    }
    if ([...this.bench.options].some(o => o.value === oldBench)) this.bench.value = oldBench;
    this.comparison();
  }
  updateFitness() {
    const p = this.players.find(p => p.num === this.out);
    if (!p) return;
    const name = this.squad.get(p.num)?.name || '';
    const text = `#${p.num} ${name} · ${p.role} · ${Math.round(p.stamina * 100)}% resistencia`;
    if (this.selectedText !== text) this.$('.sheet-selected').textContent = this.selectedText = text;
  }
  comparison() {
    const body = this.$('tbody'), outgoing = this.squad.get(this.out), incoming = this.squad.get(Number(this.bench.value));
    body.replaceChildren();
    for (const key of RATING_NAMES) {
      const row = element('tr'), old = outgoing?.attributes[key], next = incoming?.attributes[key];
      row.append(element('th', ({pace:'Velocidad',shooting:'Tiro',strength:'Fuerza',dribbling:'Regate'})[key]||key), element('td', old ?? '–'), element('td', next ?? '–', next > old ? 'sheet-up' : ''));
      body.append(row);
    }
    const reserved = this.sheet.pending.some(s => s.out === this.out);
    const button = this.$('.sheet-confirm');
    button.disabled = !incoming || reserved || this.sheet.used + this.sheet.pending.length >= SUB_LIMIT;
    button.textContent = reserved ? 'Cambio pendiente' : this.phase === 'play' ? 'Programar para la próxima interrupción' : 'Realizar cambio';
  }
}
