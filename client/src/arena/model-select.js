// Static-site model chooser in the style of a console football team-select screen.
// Presentation only: OVR and the stat bars are taken from the published Soccer Arena results (bench/data/leaderboard.csv,
// LEADERBOARD.md); nothing here affects which recording plays.
import { clubForModel } from './clubs.js';

export const MODELS = [
  // name, lab, OVR (70 + 25 x prep xG rating), xG for / against per match (v1), brain versions deployed per match (v1)
  { name: 'GPT-6.2 Astra', lab: 'OpenAI', ovr: 94, xg: 0.69, xga: 0.33, edits: 3.6, tag: 'Rewrites the playbook' },
  { name: 'GPT-6.2 Sol', lab: 'OpenAI', ovr: 83, xg: 0.52, xga: 0.34, edits: 5.6, tag: 'Rewrites, then presses' },
  { name: 'Kimi K3.1 Pro', lab: 'Moonshot', ovr: 81, xg: 0.40, xga: 0.39, edits: 9.1, tag: 'Constant tinkerer' },
  { name: 'Kimi K3', lab: 'Moonshot', ovr: 78, xg: 0.31, xga: 0.42, edits: 4.7, tag: 'Refines the baseline' },
  { name: 'Claude Sonnet 5.5', lab: 'Anthropic', ovr: 75, xg: 0.40, xga: 0.43, edits: 2.4, tag: 'Fewest edits in the field' },
  { name: 'Claude Opus 5.5', lab: 'Anthropic', ovr: 74, xg: 0.34, xga: 0.46, edits: 6.5, tag: 'Careful refiner' },
  { name: 'Baseline', lab: 'No agent', ovr: 70, xg: 0.28, xga: 0.57, edits: 0, tag: 'The 173-line starting brain' },
];
const LAB = { OpenAI: ['#10a37f', '#0b3d30'], Anthropic: ['#d9734e', '#4a2418'], Moonshot: ['#4a6cf7', '#16204d'], 'No agent': ['#7b8794', '#20262e'] };
const pct = (v, lo, hi) => Math.max(4, Math.min(100, ((v - lo) / (hi - lo)) * 100));

export function mountModelSelect({ noKey, onKickoff, onBack, defaults = [5, 0] }) {
  if (!document.getElementById('fsel-font')) {
    const l = document.createElement('link'); l.id = 'fsel-font'; l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=Barlow+Condensed:ital,wght@0,600;0,700;1,700;1,800;1,900&display=swap';
    document.head.appendChild(l);
  }
  const pick = [...defaults];
  let side = 0;
  const root = document.createElement('div'); root.id = 'fsel';
  root.innerHTML = `
    <div class="fs-bg"></div>
    <div class="fs-top">
      <button class="fs-back" type="button" aria-label="Back">‹ BACK</button>
      <div class="fs-title"><span>KICK OFF</span><em>AGENT VS AGENT</em></div>
      <div class="fs-nokey">${noKey}</div>
    </div>
    <div class="fs-main">
      ${[0, 1].map((t) => `
      <div class="fs-team" data-t="${t}" tabindex="0" aria-label="${t ? 'Away' : 'Home'} model">
        <div class="fs-side">${t ? 'AWAY' : 'HOME'}</div>
        <div class="fs-card">
          <button class="fs-arrow l" type="button" aria-label="Previous model">◀</button>
          <div class="fs-crest"><img alt=""><b></b></div>
          <button class="fs-arrow r" type="button" aria-label="Next model">▶</button>
          <div class="fs-ovr"><b></b><span>OVR</span></div>
          <div class="fs-name"></div>
          <div class="fs-lab"></div>
          <div class="fs-tagline"></div>
          <div class="fs-stats">
            <div><span>ATTACK</span><i><s></s></i><b class="a"></b></div>
            <div><span>DEFENCE</span><i><s></s></i><b class="d"></b></div>
            <div><span>EDITS</span><i><s></s></i><b class="e"></b></div>
          </div>
          <div class="fs-dots">${MODELS.map(() => '<i></i>').join('')}</div>
        </div>
      </div>${t ? '' : '<div class="fs-vs"><span>VS</span></div>'}`).join('')}
    </div>
    <div class="fs-bar">
      <div class="fs-hints"><span><kbd>◀</kbd><kbd>▶</kbd> Change model</span><span><kbd>Tab</kbd> Switch side</span><span><kbd>Enter</kbd> Kick off</span></div>
      <div class="fs-note">OVR and stats from Soccer Arena results · xG per match</div>
      <button class="fs-go" type="button">KICK OFF <span>▶</span></button>
    </div>`;
  document.body.appendChild(root);
  const teams = [...root.querySelectorAll('.fs-team')];

  function render(t, dir = 0) {
    const m = MODELS[pick[t]], el = teams[t], club = clubForModel(m.name), [c1, c2] = LAB[m.lab];
    el.style.setProperty('--c1', c1); el.style.setProperty('--c2', c2);
    const img = el.querySelector('.fs-crest img'), mono = el.querySelector('.fs-crest b');
    img.hidden = !club; if (club) img.src = club.logo;
    mono.hidden = !!club; mono.textContent = m.lab === 'Moonshot' ? 'K' : m.lab === 'No agent' ? 'B' : m.name[0];
    el.querySelector('.fs-ovr b').textContent = m.ovr;
    el.querySelector('.fs-name').textContent = m.name;
    el.querySelector('.fs-lab').textContent = m.lab;
    el.querySelector('.fs-tagline').textContent = m.tag;
    const bars = el.querySelectorAll('.fs-stats s');
    bars[0].style.width = pct(m.xg, 0.2, 0.75) + '%'; bars[1].style.width = pct(-m.xga, -0.6, -0.3) + '%'; bars[2].style.width = pct(m.edits, 0, 10) + '%';
    el.querySelector('.fs-stats .a').textContent = m.xg.toFixed(2);
    el.querySelector('.fs-stats .d').textContent = m.xga.toFixed(2);
    el.querySelector('.fs-stats .e').textContent = m.edits ? m.edits.toFixed(1) : '—';
    el.querySelectorAll('.fs-dots i').forEach((d, i) => d.classList.toggle('on', i === pick[t]));
    if (dir) { const card = el.querySelector('.fs-card'); card.classList.remove('swl', 'swr'); void card.offsetWidth; card.classList.add(dir < 0 ? 'swl' : 'swr'); }
  }
  const step = (t, d) => { pick[t] = (pick[t] + d + MODELS.length) % MODELS.length; render(t, d); };
  const focus = (t) => { side = t; teams.forEach((el, i) => el.classList.toggle('focus', i === t)); };
  teams.forEach((el, t) => {
    el.querySelector('.fs-arrow.l').onclick = (e) => { e.stopPropagation(); focus(t); step(t, -1); };
    el.querySelector('.fs-arrow.r').onclick = (e) => { e.stopPropagation(); focus(t); step(t, 1); };
    el.onclick = () => focus(t);
    let x0 = null; // swipe on touch screens
    el.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    el.addEventListener('touchend', (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 40) step(t, dx < 0 ? 1 : -1); x0 = null; });
    render(t);
  });
  focus(0);
  const go = () => { cleanup(); root.classList.add('out'); setTimeout(() => root.remove(), 450); onKickoff(pick.map((i) => MODELS[i].name)); };
  const key = (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'a') step(side, -1);
    else if (e.key === 'ArrowRight' || e.key === 'd') step(side, 1);
    else if (e.key === 'Tab' || e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); focus(1 - side); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
    else if (e.key === 'Escape') onBack();
  };
  const cleanup = () => window.removeEventListener('keydown', key);
  window.addEventListener('keydown', key);
  root.querySelector('.fs-go').onclick = go;
  root.querySelector('.fs-back').onclick = onBack;
}
