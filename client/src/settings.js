// Persistent user settings (localStorage, always guarded).
const KEY = 'fifabench.settings.v1';
const DEFAULTS = { exhibition: false, homeClub: 'original-home', awayClub: 'original-away', stadium: 'original', crowdMode: 'normal', crowdVolume: 0.8, fxVolume: 0.85, commentary: false, quality: 'high', difficulty: 'normal', assist: 'assisted', formation: '4-3-3', instruction: 'balanced', half: 3, side: 'home', camH: 1, zoom: 1, camMode: 'broadcast', replays: 'short', volume: 0.8, mute: false };
// Phones / small touch screens / low-memory devices start on Low (no post chain, 1x pixels, small shadow map, thin crowd), tablets
// on Medium; the user can still pick any preset (and main.js still steps down further if the frame rate cannot hold).
export function autoQuality(env = typeof window !== 'undefined' ? window : null) {
  try {
    if (!env) return 'high';
    const coarse = !!(env.matchMedia && env.matchMedia('(pointer: coarse)').matches), nav = env.navigator || {}, mem = nav.deviceMemory;
    const small = Math.min(env.screen?.width || env.innerWidth || 1e4, env.screen?.height || env.innerHeight || 1e4) < 600;
    if ((coarse && small) || (mem && mem <= 2)) return 'low';
    if (coarse || (mem && mem <= 4) || /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent || '')) return 'medium';
  } catch { /* ignore */ }
  return 'high';
}
DEFAULTS.quality = autoQuality();
export const settings = { ...DEFAULTS };
try { const raw = localStorage.getItem(KEY) || localStorage.getItem('pitchnight.settings.v1'); if (raw) { Object.assign(settings, JSON.parse(raw)); localStorage.setItem(KEY, JSON.stringify(settings)); } } catch { /* storage unavailable */ }
if (!settings.easyDefaultsV1) { settings.easyDefaultsV1 = true; settings.assist = 'assisted'; if (settings.difficulty !== 'easy') settings.difficulty = 'normal'; } // one-time: easiest-to-play defaults
if (!settings.autoQualityV1) { settings.autoQualityV1 = true; if (DEFAULTS.quality !== 'high' && settings.quality === 'high') settings.quality = DEFAULTS.quality; } // one-time: phones that stored the old 'high' default
export function saveSettings() { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* ignore */ } }
