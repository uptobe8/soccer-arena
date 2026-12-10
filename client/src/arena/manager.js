import { clubForModel, modelName } from './clubs.js';

export function managerIdentity(agent, team) {
  const model = agent?.model || '';
  const club = clubForModel(model);
  const name = model ? modelName(model)
    .replace(/^Claude\s+/i, '')
    .replace(/[-_]\d{8}$/, '')
    .replace(/(\d+)-(\d{1,2})$/, '$1.$2')
    .replace(/-([a-z][a-z\d]*)/gi, (_, part) => ` ${part[0].toUpperCase()}${part.slice(1)}`)
    : `${team ? 'Away' : 'Home'} ${agent?.adapter === 'scripted' ? 'demo' : 'manager'}`;
  return { name, model, logo: club?.logo || '', family: club?.name || 'AI manager', club: club?.id || 'neutral' };
}

const LABELS = {
  watching: 'Watching play', thinking: 'Reading the match', analysing: 'Checking match data',
  briefing: 'Touchline instructions', updating: 'Sending instructions', issue: 'Keeping the last plan', finished: 'Full time',
};

export function describeManager(agent, version, { now = Date.now(), atClock = Infinity, atTime = Infinity, over = false, pinned = false } = {}) {
  const note = version?.notes || 'The starting tactics are in play.';
  if (pinned) return { phase: 'history', label: `Instruction from ${Math.floor(version?.liveAt?.clock || 0)}′`, message: note };
  let phase = 'watching', message = note, changedAt = 0, changedReplayT = null;
  for (const entry of agent?.log || []) {
    const timedReplay = Number.isFinite(atTime) && Number.isFinite(entry.replayT);
    if (timedReplay ? entry.replayT > atTime : (entry.clock || 0) > atClock) continue;
    if (!timedReplay && Number.isFinite(atClock) && entry.t > now) continue;
    const beforeVersion = Number.isFinite(version?.liveAt?.wallMs) && Number.isFinite(entry.t)
      ? entry.t < version.liveAt.wallMs
      : (entry.clock || 0) + .051 < (version?.liveAt?.clock || 0);
    if (beforeVersion) continue;
    switch (entry.kind) {
      case 'thinking': phase = 'thinking'; break;
      case 'analysis': phase = 'analysing'; break;
      case 'says': phase = 'briefing'; message = entry.text || note; changedAt = entry.t || 0; changedReplayT = entry.replayT ?? null; break;
      case 'submitted': phase = 'updating'; message = note; changedAt = entry.t || 0; changedReplayT = entry.replayT ?? null; break;
      case 'round': if (!['updating', 'briefing'].includes(phase)) phase = 'watching'; break;
      case 'rejected': case 'error': case 'failed': phase = 'issue'; message = note; break;
      case 'stopped': phase = 'watching'; break;
    }
  }
  // Gestures briefly acknowledge a real event. The instruction stays visible afterward.
  const gestureAge = Number.isFinite(atTime) && changedReplayT !== null ? (atTime - changedReplayT) * 1000 : now - changedAt;
  if (['briefing', 'updating'].includes(phase) && gestureAge > 6500) phase = 'watching';
  if (agent?.status === 'failed') phase = 'issue';
  if (agent?.status === 'finished' && !over) return { phase: 'watching', label: 'Following the last plan', message };
  if (over) phase = 'finished';
  return { phase, label: LABELS[phase], message };
}
