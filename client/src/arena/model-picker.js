import { CLUBS, clubForModel, cosmeticRatings, modelName } from './clubs.js';
import '../setup.css';

const esc = value => String(value ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const connections = { scripted: 'Built-in demo', claude: 'Anthropic API', 'gateway-anthropic': 'Gateway · Anthropic', 'openai-compatible': 'Gateway · OpenAI', command: 'External agent', http: 'HTTP agent' };

export function buildModelPicker(box, config, team, keep, onChange) {
  const side = team ? 'away' : 'home', server = config.serverDefaults?.[team] || {};
  const catalog = config.gateway?.[team]?.models || [];
  let club = CLUBS.find(c => c.id === keep?.club) || clubForModel(server.model) || CLUBS[team];
  let models = [];
  box.innerHTML = `<div class="club-header"><span>${side}</span><span class="club-kind">Club</span></div>
    <div class="club-switch"><button type="button" class="club-prev" aria-label="Previous ${side} club">‹</button><h2 class="club-name"></h2><button type="button" class="club-next" aria-label="Next ${side} club">›</button></div>
    <div class="club-crest"><img class="club-logo" width="132" height="132" alt=""></div>
    <div class="team-switch"><button type="button" class="model-prev" aria-label="Previous ${side} model">‹</button><div class="model-select-wrap"><label class="sr-only" for="team-model${team}">${side} model</label><select id="team-model${team}" class="team-model"></select></div><button type="button" class="model-next" aria-label="Next ${side} model">›</button></div>
    <div class="club-ratings" aria-label="Cosmetic match ratings"><div><span>ATT</span><b data-rating="0">–</b></div><div><span>MID</span><b data-rating="1">–</b></div><div><span>DEF</span><b data-rating="2">–</b></div></div>
    <p class="picker-status" role="status"></p>
    <details class="setup-advanced model-connection"><summary>Connection options</summary><div class="setup-fields">
      <div class="setup-field"><label for="ad${team}">Connection</label><select id="ad${team}">${config.adapters.map(a => `<option value="${a.name}">${esc(connections[a.name] || a.label)}</option>`).join('')}</select></div>
      <div class="setup-field" id="mw${team}"><label for="mc${team}">Model ID</label><input id="mc${team}" type="text" autocomplete="off" spellcheck="false" placeholder="Exact model ID"></div>
      <div class="setup-field" id="ew${team}"><label for="ef${team}">Thinking effort</label><select id="ef${team}">${config.efforts.map(e => `<option>${esc(e)}</option>`).join('')}</select></div>
      <div class="setup-field" id="iw${team}"><label for="iv${team}">Seconds between updates</label><input id="iv${team}" type="number" min="5" max="900" value="30"></div>
    </div></details><input type="hidden" id="mo${team}">`;
  const get = id => box.querySelector(`#${id}${team}`);
  const ad = get('ad'), mo = get('mo'), custom = get('mc'), effort = get('ef'), interval = get('iv');
  const select = get('team-model');
  const wanted = (keep?.model === '__custom' ? keep.custom : keep?.model) || server.model || '';
  const gatewayAdapter = () => club.id === 'claude' ? 'gateway-anthropic' : 'openai-compatible';
  ad.value = keep?.adapter || server.adapter || gatewayAdapter();
  if (!config.adapters.some(a => a.name === ad.value)) ad.value = gatewayAdapter();
  effort.value = keep?.effort || config.uiDefaults?.[side]?.effort || 'medium'; interval.value = keep?.iv || 30;
  function sync() {
    const adapter = config.adapters.find(a => a.name === ad.value);
    const model = adapter.needsModel && mo.value !== '__custom' ? mo.value : custom.value.trim();
    const options = models.includes(model) || !model ? models : [...models, model];
    if (ad.value === 'scripted') {
      select.innerHTML = '<option value="">Demo coach</option>';
    } else if (options.length) {
      select.innerHTML = options.map(id => `<option value="${esc(id)}">${esc(modelName(id))}${models.includes(id) ? '' : ' · custom'}</option>`).join('');
    } else {
      select.innerHTML = '<option value="">No models yet</option>';
    }
    select.value = ad.value === 'scripted' ? '' : model;
    select.disabled = !options.length || ad.value === 'scripted';
    box.querySelector('.model-prev').disabled = models.length < 2 || ad.value === 'scripted';
    box.querySelector('.model-next').disabled = models.length < 2 || ad.value === 'scripted';
    box.dataset.club = club.id;
    box.dataset.modelTitle = ad.value === 'scripted' ? 'Demo coach' : modelName(model) || 'Choose a model';
    get('mw').hidden = !adapter.fields.includes('model'); get('ew').hidden = !adapter.fields.includes('effort'); get('iw').hidden = !adapter.fields.includes('minIntervalSec');
    const status = box.querySelector('.picker-status'), unavailable = adapter.unavailable[team];
    status.textContent = unavailable ? 'Gateway connection needed' : adapter.needsModel && !models.length ? 'No models returned by the gateway' : '';
    status.title = unavailable || '';
    const ratings = model && ad.value !== 'scripted' ? cosmeticRatings(model) : ['–', '–', '–'];
    for (const el of box.querySelectorAll('[data-rating]')) el.textContent = ratings[Number(el.dataset.rating)];
    onChange();
  }
  function chooseModel(model) {
    select.value = model;
    mo.value = models.includes(model) ? model : '__custom'; custom.value = model;
    sync();
  }
  function renderClub(model = '') {
    box.className = `club-card club-${club.id}`;
    box.querySelector('.club-name').textContent = club.name;
    const image = box.querySelector('.club-logo'); image.src = club.logo; image.alt = `${club.name} logo`;
    models = catalog.filter(id => clubForModel(id)?.id === club.id);
    chooseModel(clubForModel(model)?.id === club.id ? model : models[0] || '');
  }
  function switchClub() {
    club = CLUBS.find(c => c.id !== club.id);
    ad.value = gatewayAdapter(); renderClub();
  }
  box.querySelector('.club-prev').onclick = switchClub; box.querySelector('.club-next').onclick = switchClub;
  select.onchange = () => chooseModel(select.value);
  function cycleModel(direction) {
    const index = models.indexOf(select.value);
    chooseModel(models[index < 0 ? (direction > 0 ? 0 : models.length - 1) : (index + direction + models.length) % models.length]);
  }
  box.querySelector('.model-prev').onclick = () => cycleModel(-1); box.querySelector('.model-next').onclick = () => cycleModel(1);
  ad.onchange = () => {
    const adapter = config.adapters.find(a => a.name === ad.value);
    if (ad.value === 'claude') { club = CLUBS[1]; renderClub(adapter.defaults.model || ''); }
    else sync();
  };
  custom.oninput = () => {
    mo.value = '__custom';
    const match = clubForModel(custom.value);
    if (match && match.id !== club.id) {
      club = match;
      if (ad.value === 'claude') ad.value = gatewayAdapter();
      renderClub(custom.value);
    } else sync();
  };
  renderClub(wanted);
}
