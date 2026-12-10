// Arena spectator page: live match in the centre (the game's own renderer, read-only), one panel per agent
// (version, notes, code + diff, sandbox health, agent log), a timeline of code swaps against match time,
// a scoreboard header and the start screen. Talks to server/arena/server.js over /arena-ws and /arena/api.
import { mountModelSelect } from './model-select.js';
import './model-select.css';
import { createSpectatorScene } from './scene.js';
import { buildModelPicker } from './model-picker.js';
import { CLUBS, clubForModel, rosterForModels } from './clubs.js';
import './setup.css';
import { managerIdentity, describeManager } from './manager.js';
import { createCodeTour } from './code-tour.js';
import './manager.css';
import { renderCode, renderDiff } from './code.js';
import { loadRecording, stateFromRecording, createReplayPlayer } from './replay.js';
import { createVideoRecorder, download, pickMime } from './video.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SIDE = ['home', 'away'];
const qs = new URLSearchParams(location.search);

let scene = null, config = null, S = null, roster = null, ws = null, setupStage = 2;
const ui = [{ tab: 'diff', shown: null, pinned: null, version: null, managerKey: null }, { tab: 'diff', shown: null, pinned: null, version: null, managerKey: null }]; // per-team panel state
// Static site (GitHub Pages build, VITE_ARENA_STATIC): no server. The page replays a bundled benchmark recording
// (deploy/pages/build.mjs copies them to assets/arena/). Entry: a model selector (no keys, nothing live); Kick off plays
// one of the bundled recordings at random, with its real model names. ?match=N skips the selector.
const STATIC = import.meta.env.VITE_ARENA_STATIC === '1';
const STATIC_MATCHES = [ // deploy/pages/arena/*.arena.gz (sanitized with deploy/pages/sanitize-recording.mjs)
  { file: '1-opus-vs-astra.arena.gz', label: 'Claude Opus 5.5 1–2 GPT-6.2 Astra' },
  { file: '2-astra-vs-sonnet.arena.gz', label: 'GPT-6.2 Astra 3–2 Claude Sonnet 5.5' },
  { file: '3-sol-vs-kimi31.arena.gz', label: 'GPT-6.2 Sol 3–1 Kimi K3.1 Pro' },
  { file: '4-kimi3-vs-kimi31.arena.gz', label: 'Kimi K3 2–2 Kimi K3.1 Pro' },
];
const NO_KEY = 'No API key found · playing a recorded match';
const STATIC_MODELS = ['Claude Opus 5.5', 'Claude Sonnet 5.5', 'GPT-6.2 Astra', 'GPT-6.2 Sol', 'Kimi K3.1 Pro', 'Kimi K3', 'Baseline'];
const staticChoose = STATIC && !qs.has('match');
let staticPick = Math.max(0, Math.min(STATIC_MATCHES.length - 1, (+qs.get('match') || 1) - 1));
let replayName = STATIC ? (staticChoose ? null : STATIC_MATCHES[staticPick].file) : qs.get('replay');
const exportMode = qs.get('export') === '1';
let sceneResolve; const sceneP = new Promise((r) => { sceneResolve = r; });
let player = null, video = null; // replay player (replay mode) and video recorder
let lastSnap = null, tlDirty = true, clockNow = 0, leftAt = { s: 0, t: 0 }, bannerT = 0;

// ------------------------------------------------------------------ panels
const codeTours = [];
function buildPanel(t) {
  const el = $(SIDE[t]);
  el.innerHTML = `
    <article class="manager-card" id="manager${t}" data-phase="watching" data-club="neutral">
      <div class="manager-heading"><span class="manager-eyebrow" id="manager-family${t}">${t ? 'Visitante' : 'Inicio'} · entrenador</span>
        <h2><span class="chip" id="pc${t}"></span><span id="pn${t}">Esperando un modelo</span><span class="ver" id="pv${t}">v1</span></h2></div>
      <div class="manager-touchline">
        <div class="manager-figure" aria-hidden="true"><div class="manager-skeleton"><i class="manager-coat"></i><i class="manager-arm left"></i><i class="manager-arm right"></i><i class="manager-leg left"></i><i class="manager-leg right"></i></div><div class="manager-face"><img id="manager-face${t}" alt="" hidden><b id="manager-mark${t}">AI</b></div><i class="manager-shadow"></i></div>
        <div class="manager-speech"><div class="manager-phase"><i></i><span id="ps${t}" role="status">Observando el juego</span></div><p id="pt${t}">Esperando la primera instrucción.</p><small id="pl${t}">Táctica inicial</small></div>
      </div>
    </article>
    <div class="code-heading"><span><i></i> brain.js</span><button class="code-tour" id="tour${t}" type="button" aria-pressed="true">Desplazamiento automático</button></div>
    <div class="tabs"><button data-tab="diff" id="tb${t}d">Cambios</button><button data-tab="code" id="tb${t}c">Código</button><span class="delta" id="pd${t}"></span></div>
    <div class="code" id="code${t}" tabindex="0" role="region" aria-label="${t ? 'Visitante' : 'Inicio'} código táctico del entrenador"></div>
    <details class="manager-telemetry"><summary>Detalles técnicos</summary>
      <div class="meta"><span id="pa${t}">–</span><span class="model" id="pm${t}"></span></div>
      <div class="health">
        <div id="h${t}ms"><b>–</b><span>ms/llamada</span></div><div id="h${t}err"><b>0</b><span>errores</span></div>
        <div id="h${t}to"><b>0</b><span>tiempos agotados</span></div><div id="h${t}inv"><b>0</b><span>no válidos</span></div><div id="h${t}kill"><b>0</b><span>reinicios</span></div>
      </div><div class="alog" id="log${t}"></div>
    </details>`;
  for (const button of el.querySelectorAll('.tabs button')) button.onclick = () => { ui[t].tab = button.dataset.tab; ui[t].shown = null; renderPanel(t); };
  codeTours[t] = createCodeTour($(`code${t}`), $(`tour${t}`), {
    suspended: () => exportMode || !S || $('start').classList.contains('on') || !!ui[t].pinned || !!(player && !player.playing),
  });
}

function renderManager(t) {
  const version = ui[t].version;
  if (!S || !version) return;
  const agent = S.agents?.[t];
  const identity = managerIdentity(agent, t);
  const activity = describeManager(agent, version, {
    atClock: player ? player.clockAt(player.T) : Infinity,
    atTime: player ? player.T : Infinity,
    over: player ? player.ended : S.over,
    pinned: !!ui[t].pinned,
  });
  if (!ui[t].pinned && S.teams[t].health?.validating && !(player ? player.ended : S.over)) { activity.phase = 'analysing'; activity.label = 'Checking new tactics'; }
  const key = JSON.stringify([identity, activity, version.n]);
  if (ui[t].managerKey === key) return;
  ui[t].managerKey = key;
  const card = $(`manager${t}`);
  card.dataset.phase = activity.phase; card.dataset.club = identity.club;
  $(`manager-family${t}`).textContent = `${t ? 'Visitante' : 'Inicio'} · ${identity.family} · entrenador`;
  const face = $(`manager-face${t}`); face.hidden = !identity.logo; if (identity.logo && face.getAttribute('src') !== identity.logo) face.src = identity.logo;
  $(`manager-mark${t}`).hidden = !!identity.logo;
  $(`ps${t}`).textContent = activity.label;
  $(`ps${t}`).title = agent?.error || '';
  $(`pt${t}`).textContent = activity.message;
  $(`pl${t}`).textContent = version.n === 1 ? 'Táctica inicial' : `Táctica v${version.n} · ${ui[t].pinned ? 'visualizando' : 'desde'} ${Math.floor(version.liveAt.clock)}′`;
}

function renderPanel(t) {
  if (!S) return;
  const T = S.teams[t], ag = S.agents?.[t], vs = T.versions, U = ui[t];
  // live: the newest version (or the one picked in the timeline); replay: the version that was live at the playhead
  const atHead = player ? [...vs].reverse().find((x) => x.liveAt.simT <= player.T + 0.05) || vs[0] : vs[vs.length - 1];
  const v = (!player && U.pinned && vs.find((x) => x.n === U.pinned)) || atHead;
  if (!v) return;
  const prev = vs[vs.indexOf(v) - 1] || null;
  U.version = v;
  $(`pv${t}`).textContent = `v${v.n}${U.pinned ? ' · past' : ''}`;
  $(`pa${t}`).textContent = ag ? ag.label : '–';
  $(`pm${t}`).textContent = ag?.model ? `· ${ag.model}` : '';
  const key = `${v.n}|${U.tab}`;
  if (U.shown !== key) {
    U.shown = key;
    const box = $(`code${t}`);
    const tab = prev ? U.tab : 'code';
    $(`tb${t}d`).classList.toggle('on', tab === 'diff'); $(`tb${t}c`).classList.toggle('on', tab === 'code');
    $(`tb${t}d`).disabled = !prev;
    if (tab === 'diff') { const d = renderDiff(prev.code, v.code); box.innerHTML = d.html; $(`pd${t}`).innerHTML = `v${prev.n} → v${v.n} <span class="a">+${d.added}</span> <span class="d">−${d.removed}</span>`; }
    else { box.innerHTML = renderCode(v.code, prev ? prev.code : null); $(`pd${t}`).textContent = `${v.code.split('\n').length} líneas`; }
    box.scrollTop = 0;
    if (tab === 'code' && prev) { const first = box.querySelector('.ln.add'); if (first) box.scrollTop = Math.max(0, first.offsetTop - 40); }
    codeTours[t]?.reset();
  }
  renderManager(t);
  renderHealth(t);
}

function renderHealth(t) {
  const h = S?.teams[t].health;
  if (!h) {
    for (const suffix of ['ms', 'err', 'to', 'inv', 'kill']) { const el = $(`h${t}${suffix}`); el.firstChild.textContent = '–'; el.className = ''; el.title = ''; }
    return;
  }
  const set = (id, val, cls) => { const el = $(id); el.firstChild.textContent = val; el.className = cls || ''; };
  const lim = S.limits || { avgMs: 4 };
  set(`h${t}ms`, h.calls ? h.msAvg.toFixed(2) : '–', h.msAvg > lim.avgMs ? 'hot' : h.msAvg > lim.avgMs / 2 ? 'warm' : '');
  set(`h${t}err`, h.errors, h.errors ? 'hot' : ''); set(`h${t}to`, h.timeouts, h.timeouts ? 'hot' : '');
  set(`h${t}inv`, h.invalid, h.invalid ? 'warm' : ''); set(`h${t}kill`, h.kills + (h.rollbacks ? ` · ${h.rollbacks}↩` : ''), h.kills ? 'warm' : '');
  $(`h${t}ms`).title = `max ${h.msMax} ms · budget ${lim.avgMs} ms average, ${lim.hardMs} ms hard`; $(`h${t}err`).title = h.lastError || '';
}

function addLog(t, e) {
  const box = $(`log${t}`), row = document.createElement('div');
  row.className = `k-${e.kind}`; row.title = e.text;
  row.innerHTML = `<time>${Number(e.clock ?? 0).toFixed(0).padStart(2, ' ')}'</time>${esc(e.text)}`;
  const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
  box.appendChild(row); while (box.children.length > 80) box.removeChild(box.firstChild);
  if (stick) box.scrollTop = box.scrollHeight;
}

// ------------------------------------------------------------------ header
const fmtLeft = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function renderHeader() {
  if (!S) return;
  const sc = lastSnap ? lastSnap.score : S.score, clock = lastSnap ? lastSnap.matchClock : S.clock, phase = lastSnap ? lastSnap.phase : S.phase;
  clockNow = clock;
  $('score').textContent = `${sc[0]} – ${sc[1]}`;
  $('clock').textContent = `${Math.floor(clock)}'`;
  $('phase').textContent = player ? '' : S.over ? 'final' : phase === 'halftime' ? 'descanso' : lastSnap ? (lastSnap.half === 1 ? '1.ª parte' : '2.ª parte') : '';
  const left = S.over ? 0 : Math.max(0, leftAt.s - (phase === 'halftime' || phase === 'goal' ? 0 : (performance.now() - leftAt.t) / 1000));
  $('left').textContent = player ? `${fmtLeft(player.T - player.t0)} / ${fmtLeft(player.duration)}` : fmtLeft(left);
}

function applyTeams() {
  const info = S?.teamsInfo || config?.teams; if (!info) return;
  info.forEach((tm, t) => {
    const col = tm.colors?.primary || (t ? '#f2f2f2' : '#4f86ff');
    document.documentElement.style.setProperty(t ? '--away' : '--home', col);
    for (const id of [`c${t}`, `pc${t}`]) { const el = $(id); if (el) el.style.background = col; }
    const identity = S ? managerIdentity(S.agents?.[t], t) : null;
    for (const id of [`n${t}`, `pn${t}`]) { const el = $(id); if (el) { el.textContent = identity?.name || tm.name; el.title = identity?.model || tm.name; } }
    const crest = $(`bc${t}`), logo = identity?.logo || tm.crest; crest.hidden = !logo; if (logo) { if (crest.getAttribute('src') !== logo) crest.src = logo; crest.alt = identity?.family || ''; }
  });
}

function banner(text, ms = 3500) { const b = $('banner'); b.textContent = text; b.classList.add('on'); clearTimeout(bannerT); bannerT = setTimeout(() => b.classList.remove('on'), ms); }

function showFinal() {
  if (!S?.over || !S.result || player) { $('final').classList.remove('on'); return; }
  const r = S.result, names = [0, 1].map(t => managerIdentity(S.agents?.[t], t).name);
  $('finalscore').textContent = `${names[0]} ${r.score[0]} – ${r.score[1]} ${names[1]}`;
  $('finalline').textContent = r.reason !== 'fulltime' ? 'Partido detenido' : r.winner < 0 ? 'Empate' : `${names[r.winner]} gana`;
  $('finalsub').textContent = `${S.teams[0].versions.length} planes tácticos · ${S.teams[1].versions.length} planes tácticos`;
  $('final').classList.add('on');
}

// ------------------------------------------------------------------ timeline
const NS = 'http://www.w3.org/2000/svg';
function renderTimeline() {
  tlDirty = false;
  const svg = $('tl'), W = svg.clientWidth, H = svg.clientHeight;
  if (!W || !H) return;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const L = 132, Rm = 14, x = (c) => L + ((W - L - Rm) * Math.max(0, Math.min(90, c))) / 90;
  const css = getComputedStyle(document.documentElement), col = [css.getPropertyValue('--home').trim(), css.getPropertyValue('--away').trim()];
  const yLane = [15, H - 33], yP = [32, 32 + (H - 84) * 0.46], ySh = [yP[1] + 10, H - 50], yAxis = H - 14;
  let h = '';
  const text = (tx, ty, s, extra = '') => `<text x="${tx}" y="${ty}" ${extra}>${esc(s)}</text>`;
  // frame, labels, axis
  h += `<rect x="${L}" y="${yP[0]}" width="${W - L - Rm}" height="${yP[1] - yP[0]}" fill="#0d111a"/><rect x="${L}" y="${ySh[0]}" width="${W - L - Rm}" height="${ySh[1] - ySh[0]}" fill="#0d111a"/>`;
  h += text(6, yLane[0] + 4, managerIdentity(S?.agents?.[0], 0).name) + text(6, yLane[1] + 4, managerIdentity(S?.agents?.[1], 1).name);
  h += text(6, (yP[0] + yP[1]) / 2 + 3, 'possession %') + text(6, (ySh[0] + ySh[1]) / 2 + 3, 'shots (total)');
  for (const c of [0, 15, 30, 45, 60, 75, 90]) h += `<line x1="${x(c)}" x2="${x(c)}" y1="${yP[0]}" y2="${ySh[1]}" stroke="${c === 45 ? '#3a455e' : '#1b2233'}"/>` + text(x(c), yAxis, c === 45 ? "45' HT" : `${c}'`, 'text-anchor="middle"');
  for (const y of yLane) h += `<line x1="${L}" x2="${W - Rm}" y1="${y}" y2="${y}" stroke="#252d40"/>`;
  if (S) {
    const tl = S.timeline || [];
    // possession: home share per 5 s window, smoothed over 6 samples; 50% reference
    const ym = (yP[0] + yP[1]) / 2;
    h += `<line x1="${L}" x2="${W - Rm}" y1="${ym}" y2="${ym}" stroke="#2c3550" stroke-dasharray="3 3"/>`;
    if (tl.length > 1) {
      const sm = tl.map((_, i) => { let a = 0, n = 0; for (let k = Math.max(0, i - 5); k <= i; k++) { a += tl[k].poss; n++; } return a / n; });
      const py = (p) => yP[1] - ((yP[1] - yP[0]) * Math.max(15, Math.min(85, p)) - 15 * (yP[1] - yP[0])) / 70;
      const pts = tl.map((s, i) => `${x(s.clock).toFixed(1)},${py(sm[i]).toFixed(1)}`).join(' ');
      h += `<polygon points="${x(tl[0].clock)},${ym} ${pts} ${x(tl[tl.length - 1].clock)},${ym}" fill="${col[0]}" opacity=".16"/><polyline points="${pts}" fill="none" stroke="${col[0]}" stroke-width="1.6"/>`;
      h += text(W - Rm - 4, yP[0] + 10, `${Math.round(sm[sm.length - 1])}% ${managerIdentity(S.agents?.[0], 0).name}`, 'text-anchor="end"');
      // shots: cumulative step lines
      const maxS = Math.max(4, ...tl.map((s) => Math.max(s.shots[0], s.shots[1])));
      for (const t of [0, 1]) {
        let d = `M${x(0)},${ySh[1]}`;
        for (const s of tl) { const yy = ySh[1] - ((ySh[1] - ySh[0] - 4) * s.shots[t]) / maxS; d += ` H${x(s.clock).toFixed(1)} V${yy.toFixed(1)}`; }
        h += `<path d="${d}" fill="none" stroke="${col[t]}" stroke-width="1.6" ${t ? 'stroke-dasharray="4 2"' : ''}/>`;
      }
      const lastS = tl[tl.length - 1].shots;
      h += text(W - Rm - 4, ySh[0] + 10, `${lastS[0]} : ${lastS[1]}`, 'text-anchor="end"');
    }
    // goals
    for (const g of S.scoreLog || []) h += `<line x1="${x(g.clock)}" x2="${x(g.clock)}" y1="${yLane[0] + 10}" y2="${yLane[1] - 10}" stroke="#ffd23f" stroke-width="1.5"/><rect x="${x(g.clock) - 15}" y="${yP[1] - 3}" width="30" height="15" rx="3" fill="#ffd23f"/>` + text(x(g.clock), yP[1] + 8, `${g.score[0]}–${g.score[1]}`, 'text-anchor="middle" style="fill:#151515;font-weight:700"');
    // swaps, rollbacks, rejections
    S.teams.forEach((T, t) => {
      for (const r of T.rejections || []) if (!/removed while live/.test(r.error)) h += `<g class="mk" data-tip="${esc(`<b>Submission rejected · ${r.atMinute}'</b>${esc(r.error)}`)}"><circle cx="${x(r.atMinute)}" cy="${yLane[t]}" r="6" fill="#121722" stroke="#ff5d5d"/><path d="M${x(r.atMinute) - 3},${yLane[t] - 3} l6,6 m0,-6 l-6,6" stroke="#ff5d5d" stroke-width="1.5"/></g>`;
      for (const v of T.versions) {
        if (v.n === 1) continue;
        const cx = x(v.liveAt.clock), rb = v.source === 'rollback', sel = ui[t].pinned === v.n;
        const tip = `<b>${esc(S.teamsInfo?.[t]?.name)} v${v.n} · ${v.liveAt.clock.toFixed(1)}' · ${v.liveAt.score[0]}–${v.liveAt.score[1]}</b>${esc(v.notes)}${v.summary ? `<br><i>${esc(v.summary)}</i>` : ''}`;
        h += `<g class="mk" data-team="${t}" data-n="${v.n}" data-tip="${esc(tip)}" style="cursor:pointer"><circle cx="${cx}" cy="${yLane[t]}" r="9" fill="${rb ? '#121722' : col[t]}" stroke="${rb ? '#ff5d5d' : sel ? '#ffd23f' : '#0a0d14'}" stroke-width="${sel ? 2.5 : 1.5}"/>` + text(cx, yLane[t] + 3.5, rb ? '↩' : v.n, `text-anchor="middle" style="fill:${rb ? '#ff5d5d' : t ? '#151515' : '#fff'};font-weight:700;pointer-events:none"`) + '</g>';
      }
    });
    h += `<line x1="${x(clockNow)}" x2="${x(clockNow)}" y1="4" y2="${H - 24}" stroke="#e9edf5" stroke-width="1" opacity=".7"/>`;
  }
  svg.innerHTML = h;
}
function wireTimeline() {
  const svg = $('tl'), tip = $('tip');
  svg.addEventListener('mousemove', (e) => {
    const g = e.target.closest?.('.mk');
    if (!g) { tip.style.display = 'none'; return; }
    tip.innerHTML = g.dataset.tip; tip.style.display = 'block';
    tip.style.left = `${Math.min(window.innerWidth - 340, e.clientX + 12)}px`; tip.style.top = `${e.clientY - tip.offsetHeight - 12}px`;
  });
  svg.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
  svg.addEventListener('click', (e) => {
    if (player) { const r = svg.getBoundingClientRect(), c = ((e.clientX - r.left - 132) / (r.width - 132 - 14)) * 90; player.seek(player.timeAtClock(Math.max(0, Math.min(90, c)))); syncReplay(true); return; } // replay: the timeline is a scrub bar
    const g = e.target.closest?.('.mk[data-n]'); if (!g) return;
    const t = +g.dataset.team, n = +g.dataset.n, latest = S.teams[t].versions.at(-1).n;
    ui[t].pinned = ui[t].pinned === n || n === latest ? null : n; ui[t].shown = null;
    renderPanel(t); tlDirty = true;
  });
  new ResizeObserver(() => { tlDirty = true; }).observe(svg);
}

// ------------------------------------------------------------------ state from the server
function adopt(state) {
  S = state; lastSnap = null;
  document.body.classList.toggle('has-match', !!S);
  if (S?.teamsInfo) S = { ...S, teamsInfo: rosterForModels({ teams: S.teamsInfo }, S.agents?.map(a => a.model)).teams };
  for (const t of [0, 1]) { ui[t].shown = null; ui[t].pinned = null; ui[t].managerKey = null; ui[t].version = null; $(`log${t}`).innerHTML = ''; }
  if (!S) { showStart(true); renderTimeline(); return; }
  leftAt = { s: S.realSecondsLeft, t: performance.now() };
  applyTeams();
  S.agents?.forEach((ag, t) => (ag.log || []).forEach((e) => addLog(t, e)));
  renderPanel(0); renderPanel(1); renderHeader(); showFinal(); tlDirty = true;
  if (!qs.has('setup')) showStart(false);
}

function onArena(e) {
  if (!S) return;
  const T = e.team != null ? S.teams[e.team] : null;
  switch (e.type) {
    case 'swap': {
      if (e.previous) { const p = T.versions.find((v) => v.n === e.previous.n); if (p) { const w = e.previous.summary.whileLive; p.summary = `while live (${Math.round(w.playSeconds)} s of play): goals ${w.goalsFor}–${w.goalsAgainst}, shots ${w.shots}–${w.shotsAgainst}, possession ${w.possessionPct}%`; } }
      if (!T.versions.some((v) => v.n === e.version.n)) T.versions.push(e.version);
      ui[e.team].shown = null; renderPanel(e.team);
      if (e.version.n > 1) { banner(`${managerIdentity(S.agents?.[e.team], e.team).name} · ${e.version.source === 'rollback' ? 'Earlier tactics restored' : 'New instructions on the pitch'}`); if (e.version.source === 'rollback') addLog(e.team, { kind: 'incident', clock: e.version.liveAt.clock, text: e.version.notes }); }
      tlDirty = true; break;
    }
    case 'reject': T.rejections.push({ atMinute: e.clock, error: e.error }); tlDirty = true; break; // (the agent's own log line reports it)
    case 'incident': addLog(e.team, { kind: 'incident', clock: e.clock, text: `sandbox ${e.kind}: ${e.detail}` }); break;
    case 'restart': addLog(e.team, { kind: 'incident', clock: e.clock, text: `sandbox worker restarted after ${e.kind}` }); break;
    case 'health': e.teams.forEach((h, t) => { S.teams[t].health = h; renderHealth(t); renderManager(t); }); leftAt = { s: e.realSecondsLeft, t: performance.now() }; break;
    case 'timeline': S.timeline.push(e.sample); tlDirty = true; break;
    case 'score': S.scoreLog.push({ score: e.score, clock: e.clock }); S.score = e.score; tlDirty = true; break;
    case 'end': S.over = true; S.result = e.result; showFinal(); renderHeader(); tlDirty = true; break;
  }
}

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/arena-ws`);
  ws.onopen = () => $('conn').classList.add('on');
  ws.onclose = () => { $('conn').classList.remove('on'); setTimeout(connect, 1500); };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.type === 'snap') { lastSnap = m.s; scene?.push(m.s); }
    else if (m.type === 'arena') onArena(m.e);
    else if (m.type === 'agent') {
      if (!S?.agents?.[m.team]) return;
      const agent = S.agents[m.team], previousModel = agent.model;
      Object.assign(agent, m.agent);
      if (m.entry) { (agent.log ||= []).push(m.entry); if (agent.log.length > 200) agent.log.shift(); addLog(m.team, m.entry); }
      if (previousModel !== agent.model) { applyTeams(); showFinal(); }
      renderPanel(m.team);
    }
    else if (m.type === 'hello') { if (m.config) config = m.config; roster = m.roster || roster; adopt(m.state); scene?.setRoster(rosterForModels(roster, S?.agents?.map(a => a.model))); buildStart(); }
  };
}

// ------------------------------------------------------------------ start screen
function buildStart() {
  if (!config) return;
  for (const t of [0, 1]) {
    const box = $(`cfg${t}`);
    const keep = box.dataset.built ? { club: box.dataset.club, adapter: $(`ad${t}`).value, model: $(`mo${t}`).value, custom: $(`mc${t}`).value, effort: $(`ef${t}`).value, iv: $(`iv${t}`).value } : null;
    buildModelPicker(box, config, t, keep, () => { $('starterr').textContent = ''; });
    box.dataset.built = '1';
  }
  if (!$('minutes').dataset.touched) $('minutes').value = config.minutes.default;
  $('arena-next').disabled = false;
  if (setupStage === 3) renderReview();
  applyTeams();
}
function startProblem() {
  if (!config) return 'Esperando al servidor local.';
  for (const t of [0, 1]) {
    const adapter = config.adapters.find(a => a.name === $(`ad${t}`).value);
    if (adapter.unavailable[t]) return 'A model gateway connection is needed before kickoff.';
    const model = adapter.needsModel && $(`mo${t}`).value !== '__custom' ? $(`mo${t}`).value : $(`mc${t}`).value.trim();
    if (adapter.fields.includes('model') && !model) return `Choose a model for the ${t ? 'away' : 'home'} side.`;
    if (model && adapter.fields.includes('model') && !clubForModel(model)) return 'Choose an OpenAI or Claude model for this match.';
    if (adapter.fields.includes('minIntervalSec') && !$(`iv${t}`).checkValidity()) return 'Update intervals must be between 5 and 900 seconds.';
  }
  return '';
}
function renderReview() {
  $('model-review').innerHTML = [0, 1].map(t => {
    const club = CLUBS.find(c => c.id === $(`cfg${t}`).dataset.club);
    return `<article><img src="${club.logo}" alt="${club.name} logo"><span>${club.name}</span><strong>${esc($(`cfg${t}`).dataset.modelTitle)}</strong></article>`;
  }).join('<span class="versus" aria-hidden="true">VS</span>');
  const problem = startProblem(); $('startnotice').textContent = problem; $('go').disabled = !!problem;
}
function setSetupStage(stage) {
  setupStage = stage;
  $('arena-picks').hidden = stage !== 2; $('arena-ready').hidden = stage !== 3; $('path-ready').hidden = stage !== 3;
  $('path-pick').toggleAttribute('aria-current', stage === 2);
  $('path-ready').toggleAttribute('aria-current', stage === 3);
  $('starterr').textContent = '';
  if (stage === 3) renderReview();
  document.querySelector(`#${stage === 2 ? 'arena-picks' : 'arena-ready'} h1`).focus({ preventScroll: true });
}
function showStart(on) {
  $('start').classList.toggle('on', on); $('starterr').textContent = ''; document.body.classList.toggle('is-setting-up', on);
  if (!on) return;
  setSetupStage(2);
  fetch('/arena/api/config').then(r => { if (!r.ok) throw new Error(); return r.json(); }).then(c => { config = c; buildStart(); })
    .catch(() => { $('starterr').textContent = 'Could not load model choices. Use New match to try again.'; });
}
async function kickOff() {
  const problem = startProblem();
  if (problem) { $('starterr').textContent = problem; return; }
  if (!$('minutes').reportValidity()) return;
  const side = (t) => {
    const a = config.adapters.find((z) => z.name === $(`ad${t}`).value), o = { adapter: a.name };
    if (a.fields.includes('model')) o.model = a.needsModel && $(`mo${t}`).value !== '__custom' ? $(`mo${t}`).value : $(`mc${t}`).value.trim();
    if (a.fields.includes('effort')) o.effort = $(`ef${t}`).value;
    if (a.fields.includes('minIntervalSec')) o.minIntervalSec = +$(`iv${t}`).value;
    return o;
  };
  $('go').disabled = true; $('starterr').textContent = 'Iniciando… (comprobando agentes)';
  try {
    const res = await fetch('/arena/api/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ home: side(0), away: side(1), minutes: +$('minutes').value, seed: $('seed').value.trim() }) });
    const out = await res.json();
    if (!out.ok) throw new Error(out.error || 'could not start');
    showStart(false);
  } catch (e) { $('starterr').textContent = e.message; }
  $('go').disabled = false;
}

// ------------------------------------------------------------------ recordings list
async function showRecordings() {
  $('reclist').classList.add('on'); $('recrows').textContent = 'Cargando…';
  try {
    const { recordings } = await (await fetch('/arena/api/recordings')).json();
    if (!recordings.length) { $('recrows').textContent = 'Todavía no hay grabaciones. Aparecerán cuando se dispute un partido.'; return; }
    $('recrows').innerHTML = `<table><tr><th>Fecha</th><th>Partido</th><th>Agentes</th><th>Duración</th><th>Tamaño</th></tr>${recordings.map((r) => `<tr class="r" data-name="${esc(r.name)}" title="${esc(r.name)}"><td>${esc((r.createdAt || '').replace('T', ' ').slice(0, 16))}${r.live ? ' · live' : ''}</td><td>${esc(r.teams.join(' v '))}</td><td>${esc(r.agents.join(' v '))}</td><td>${r.minutes ?? '?'} min</td><td>${(r.bytes / 1048576).toFixed(2)} MB</td></tr>`).join('')}</table>`;
    for (const tr of $('recrows').querySelectorAll('tr.r')) tr.onclick = () => { location.href = `/arena?replay=${encodeURIComponent(tr.dataset.name)}`; };
  } catch (e) { $('recrows').textContent = `Could not list recordings: ${e.message}`; }
}

// ------------------------------------------------------------------ replay
let lastShown = [0, 0], lastHealthIdx = -1;
function syncReplay(force) { // panels, header and scrub bar follow the playhead
  if (!player || !S) return;
  for (const t of [0, 1]) {
    const vs = S.teams[t].versions, v = [...vs].reverse().find((x) => x.liveAt.simT <= player.T + 0.05) || vs[0];
    if (force || v.n !== lastShown[t]) { lastShown[t] = v.n; ui[t].shown = null; renderPanel(t); }
  }
  const clock = player.clockAt(player.T);
  const hi = S.healthLog.findLastIndex(h => h.replayT === undefined ? h.clock <= clock : h.replayT <= player.T);
  if (hi !== lastHealthIdx) {
    lastHealthIdx = hi;
    for (const t of [0, 1]) { S.teams[t].health = hi >= 0 ? S.healthLog[hi].teams[t] : null; renderHealth(t); }
  }
  if (document.activeElement !== $('scrub') || force) $('scrub').value = Math.round((1000 * (player.T - player.t0)) / Math.max(1e-6, player.duration));
  $('rpplay').textContent = player.playing ? '❚❚' : '▶';
  $('rptime').textContent = `${fmtLeft(player.T - player.t0)} / ${fmtLeft(player.duration)} · ${Math.floor(clock)}'`;
}
async function startReplay(sc) {
  $('newmatch').classList.add('hide'); $('conn').classList.add('on'); document.querySelector('.brand span:last-child').innerHTML = '<b>Soccer Arena</b> · REPETICIÓN';
  if (STATIC) staticChrome();
  else { const live = document.createElement('a'); live.className = 'btn'; live.href = '/arena'; live.textContent = 'Partido en directo'; $('recs').after(live); }
  $('loading').textContent = 'Cargando grabación…';
  const rec = await loadRecording(STATIC ? `${import.meta.env.BASE_URL}assets/arena/${replayName}` : `/arena/recordings/${encodeURIComponent(replayName)}`);
  player = createReplayPlayer(rec);
  roster = rec.header.roster || null;
  S = stateFromRecording(rec); S.over = true; document.body.classList.add('has-match');
  S.teamsInfo = rosterForModels({ teams: S.teamsInfo }, S.agents?.map(a => a.model)).teams;
  sc.setRoster(rosterForModels(roster, S.agents?.map(a => a.model)));
  applyTeams(); S.agents.forEach((ag, t) => ag.log.forEach((e) => addLog(t, e)));
  sc.hooks.source = (dt) => { const r = player.sample(dt); if (r) lastSnap = r.view; return r; };
  $('rp').classList.remove('hide'); $('vexp').classList.remove('hide'); $('bar').classList.add('keep'); $('loading').textContent = '';
  const frac = (T) => (100 * (T - player.t0)) / Math.max(1e-6, player.duration);
  const css = getComputedStyle(document.documentElement);
  $('marks').innerHTML = S.scoreLog.map((g) => `<i style="left:${frac(player.timeAtClock(g.clock))}%;background:#ffd23f" title="goal"></i>`).join('')
    + S.teams.map((T, t) => T.versions.filter((v) => v.n > 1).map((v) => `<i style="left:${frac(v.liveAt.simT)}%;background:${css.getPropertyValue(t ? '--away' : '--home')};top:${t ? 3 : -3}px" title="v${v.n}"></i>`).join('')).join('');
  $('rpplay').onclick = () => { if (player.ended) player.seek(player.t0); player.playing = !player.playing; syncReplay(); };
  $('rpspeed').onchange = () => { player.speed = +$('rpspeed').value; };
  $('scrub').oninput = () => { player.seek(player.t0 + (player.duration * $('scrub').value) / 1000); syncReplay(); };
  window.addEventListener('keydown', event => {
    const interactive = event.target.closest?.('button, a, input, select, textarea, summary, [contenteditable], .code');
    if (event.code === 'Space' && !interactive) { event.preventDefault(); $('rpplay').click(); }
  });
  shotInfo(); tlDirty = true; syncReplay(true);
  if (!exportMode && qs.get('autoplay') !== '0') player.playing = true;
}

function staticSelector() { // static entry page: console-style model chooser; kick off plays one of the bundled recordings
  $('start').classList.remove('on'); document.body.classList.remove('is-setting-up');
  mountModelSelect({
    noKey: NO_KEY,
    onBack: () => { location.href = import.meta.env.BASE_URL; },
    onKickoff: async () => {
      staticPick = Math.floor(Math.random() * STATIC_MATCHES.length); replayName = STATIC_MATCHES[staticPick].file;
      const pk = $('legpick'); if (pk) pk.value = String(staticPick + 1);
      try { await startReplay(await sceneP); } catch (e) { $('loading').textContent = `Could not start: ${e.message}`; console.error(e); }
    },
  });
}

function staticChrome() { // static site: match picker, the "what is this" note, home link to the game
  document.body.classList.add('static-site');
  $('recs').classList.add('hide'); $('back').href = import.meta.env.BASE_URL;
  const pick = document.createElement('select'); pick.id = 'legpick'; pick.title = 'Choose a match'; pick.style.width = 'auto';
  pick.innerHTML = STATIC_MATCHES.map((m, i) => `<option value="${i + 1}"${i === staticPick ? ' selected' : ''}>${esc(m.label)}</option>`).join('');
  pick.onchange = () => { location.search = `?match=${pick.value}`; };
  document.querySelector('.hright').prepend(pick);
  const note = document.createElement('div'); note.id = 'staticnote';
  note.style.cssText = 'position:absolute;left:12px;top:12px;max-width:min(420px,60%);background:rgba(8,12,22,.82);border:1px solid var(--line);border-radius:8px;padding:6px 10px;font-size:12px;color:var(--muted);z-index:2';
  note.innerHTML = 'Replay of a Soccer Arena match: two LLMs live-coding their teams. <a href="/soccer-arena/" style="color:var(--accent)">Paper</a>';
  $('pitch').appendChild(note);
  if (staticChoose) { // started from the selector (not a ?match= deep link)
    const line = document.createElement('div'); line.id = 'nokey'; line.textContent = NO_KEY;
    line.style.cssText = 'position:absolute;left:50%;top:6px;transform:translateX(-50%);font-size:11px;color:var(--muted);opacity:.75;white-space:nowrap;pointer-events:none;z-index:2';
    $('pitch').appendChild(line);
    note.style.top = '28px';
  }
}

// ------------------------------------------------------------------ video
function shotInfo() { // what the video overlay shows
  const css = getComputedStyle(document.documentElement), info = S?.teamsInfo || config?.teams || [{ name: 'Local' }, { name: 'Visitante' }];
  return {
    names: [0, 1].map(t => managerIdentity(S?.agents?.[t], t).name), colors: [css.getPropertyValue('--home').trim() || '#4f86ff', css.getPropertyValue('--away').trim() || '#f2f2f2'],
    score: lastSnap ? lastSnap.score : [0, 0], clock: lastSnap ? lastSnap.matchClock : 0,
    versions: [0, 1].map((t) => { if (!S) return ''; const vs = S.teams[t].versions, v = player ? [...vs].reverse().find((x) => x.liveAt.simT <= player.T + 0.05) || vs[0] : vs.at(-1); const m = S.agents?.[t]?.model || S.agents?.[t]?.adapter || ''; return v ? `brain v${v.n}${m ? ' · ' + m.split('/').pop() : ''}` : ''; }),
    label: player ? 'replay' : '',
  };
}
function videoName() { const n = (replayName || S?.recording || 'arena-match').replace(/\.arena\.gz$/, ''); return `${n}.webm`; }
async function toggleRecord() {
  const b = $('vrec');
  try {
    if (!video.active) { const q = video.start($('vq').value, $('vov').checked); b.classList.add('on'); b.textContent = '■ Save'; banner(`Recording ${q.w}×${q.h} (${q.mime.replace('video/', '')})`); return; }
    const out = await video.stop(); b.classList.remove('on'); b.textContent = '● Grabar';
    if (out) { download(out.blob, videoName()); banner(`Saved ${(out.blob.size / 1048576).toFixed(1)} MB · ${out.seconds.toFixed(0)} s (${((out.blob.size / 1048576) / (out.seconds / 60)).toFixed(1)} MB per minute)`, 6000); window.__lastVideo = { bytes: out.blob.size, seconds: out.seconds, mime: out.mime, url: qs.has('test') ? URL.createObjectURL(out.blob) : null }; }
  } catch (e) { banner(e.message, 5000); }
}
async function exportVideo() { // replay: play the whole recording from the start at 1× into a video file
  if (!player || video.active) return;
  player.seek(player.t0); player.speed = 1; $('rpspeed').value = '1'; player.playing = true;
  player.onEnd = async () => { player.onEnd = null; if (video.active) await toggleRecord(); };
  await toggleRecord(); syncReplay(true);
}

// ------------------------------------------------------------------ boot
buildPanel(0); buildPanel(1); wireTimeline();
$('newmatch').onclick = () => showStart(true);
$('cancelstart').onclick = () => {
  if (setupStage === 3) setSetupStage(2);
  else if (S) showStart(false);
  else location.href = STATIC ? import.meta.env.BASE_URL : '/';
};
$('arena-next').onclick = () => { if (config) setSetupStage(3); };
$('analysis').onclick = () => {
  const on = document.body.classList.toggle('analysis'); $('analysis').setAttribute('aria-pressed', String(on));
  for (const details of document.querySelectorAll('.manager-telemetry')) details.open = on;
  tlDirty = true;
};
$('start').addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); $('cancelstart').click(); } });
$('go').onclick = kickOff;
$('minutes').oninput = () => { $('minutes').dataset.touched = '1'; };
$('recs').onclick = showRecordings; $('recclose').onclick = () => $('reclist').classList.remove('on');
$('vrec').onclick = toggleRecord; $('vexp').onclick = exportVideo;
if (!pickMime()) { $('vrec').disabled = true; $('vrec').title = 'This browser cannot record video'; }
if (exportMode) document.body.classList.add('export');
if (staticChoose) staticSelector();
else if (!replayName) connect(); else showStart(false);
window.addEventListener('pagehide', event => { if (!event.persisted) codeTours.forEach(tour => tour.destroy()); });
setInterval(() => { renderHeader(); for (const t of [0, 1]) renderManager(t); if (player) syncReplay(); if (tlDirty || (S && !S.over) || player) renderTimeline(); }, 250);
if (qs.get('gl') !== '0') createSpectatorScene($('game'), (s) => { $('loading').textContent = s; }).then(async (sc) => {
  scene = sc; video = createVideoRecorder(sc, shotInfo);
  window.__arena = { scene, get state() { return S; }, get player() { return player; }, get video() { return video; } };
  sceneResolve(sc);
  if (!replayName) { scene.setRoster(rosterForModels(roster, S?.agents?.map(a => a.model))); return; }
  await startReplay(sc);
  if (exportMode) { // off-line export (server/arena/export_video.js): frames are rendered one by one on request
    const { drawFrame } = await import('./video.js');
    sc.hooks.manual = true; player.playing = false;
    const comp = document.createElement('canvas'), W = +qs.get('w') || 1280, H = +qs.get('h') || 720; comp.width = W; comp.height = H; const ctx = comp.getContext('2d');
    const overlay = qs.get('overlay') !== '0';
    window.__export = { duration: player.duration, frame(tSec, dt) { player.seek(player.t0 + tSec); sc.step(dt); drawFrame(ctx, W, H, sc.canvas, shotInfo(), overlay); return comp.toDataURL('image/jpeg', 0.92); } };
  }
}).catch((e) => { $('loading').textContent = `Could not start: ${e.message}`; console.error(e); });
else if (replayName) $('loading').textContent = 'Replay needs the 3D view (remove gl=0)';
window.__arenaUi = { get state() { return S; }, get config() { return config; } };
