// Client-side match stats for the half-time / full-time screens. Works from the rendered snapshots + events only (online the
// snapshot carries no stats), so it is available in both modes; the local match passes the sim's own counters in `simStats`,
// which then take precedence for shots / passes / tackles / fouls / saves.
export class MatchStats {
  constructor() { this.reset(); }
  reset() {
    this.poss = [0, 0]; this.shots = [0, 0]; this.on = [0, 0]; this.passes = [0, 0]; this.tackles = [0, 0]; this.fouls = [0, 0];
    this.saves = [0, 0]; this.corners = [0, 0]; this.cards = [0, 0]; this.goals = []; this._phase = ''; this._lastShot = null;
  }
  frame(view, dt) {
    if (!view) return;
    if (view.phase === 'play' && view.ball && view.ball.owner != null) { const o = view.players.find((p) => p.id === view.ball.owner); if (o) this.poss[o.team] += dt; }
    if (view.phase !== this._phase) { if (view.phase === 'corner' && view.setPiece && view.setPiece.team != null) this.corners[view.setPiece.team]++; this._phase = view.phase; }
  }
  event(e, view) {
    const team = e.team ?? (view && e.player != null ? view.players.find((p) => p.id === e.player)?.team : undefined);
    switch (e.type) {
      case 'shot': if (team != null) { this.shots[team]++; this._lastShot = team; this._shotOnCounted = false; } break;
      // every save is a shot on target; a goal from that same shot (parried in) must not count it a second time
      // header shots arrive as a kick event flagged shot: true (no separate shot event)
      case 'kick': if (e.shot === true && team != null) { this.shots[team]++; this._lastShot = team; this._shotOnCounted = false; } break;
      // a keeper touch on a shot going wide is not a save (sim pass 21 flags onTarget; older servers omit it)
      case 'save': if (team != null && e.onTarget !== false) { this.saves[team]++; this.on[1 - team]++; if (this._lastShot === 1 - team) this._shotOnCounted = true; } break;
      case 'pass': if (team != null) this.passes[team]++; break;
      case 'tackle': { const t = view && view.players.find((p) => p.id === e.player)?.team; if (t != null && e.success !== false) this.tackles[t]++; break; }
      case 'foul': if (team != null) this.fouls[team]++; break;
      case 'card': if (team != null) this.cards[team]++; break;
    }
  }
  goal(team, scorerName, minute, own) { this.goals.push({ team, name: scorerName, minute, own }); if (!own) { // every non-own goal is a shot on target (and a shot, even when no shot event preceded it)
      if (this._lastShot !== team) this.shots[team]++;
      if (this._lastShot !== team || !this._shotOnCounted) this.on[team]++;
    } this._lastShot = null; this._shotOnCounted = false; }
  /** rows for the stats panel; simStats = match.stats from the local sim (optional) */
  rows(simStats) {
    const tot = this.poss[0] + this.poss[1], pos0 = tot > 1 ? Math.round(100 * this.poss[0] / tot) : 50;
    const S = simStats;
    const pick = (k, mine) => (S ? [S[0][k] ?? 0, S[1][k] ?? 0] : mine);
    // The sim's counters win where they exist (no client re-tally on top of them). They are only reconciled so the panel can never
    // contradict itself: on target >= the opponent keeper's saves + that side's non-own goals, and shots >= on target.
    // (Playtest: CPU "on target 3" next to 3 saves + 1 goal: the sim counts on-target at the strike, so deflected-on shots were missing.)
    const saves = pick('saves', this.saves), goalsBy = [0, 1].map((t) => this.goals.filter((g) => g.team === t && !g.own).length);
    const on = pick('shotsOn', this.on).map((v, t) => Math.max(v, saves[1 - t] + goalsBy[t]));
    const shots = pick('shots', this.shots).map((v, t) => Math.max(v, on[t]));
    const rows = [['Posesión', [pos0, 100 - pos0], '%'], ['Tiros', shots], ['A puerta', on], ['Pases', pick('passes', this.passes)]];
    if (S) rows.push(['Precisión de pase', [0, 1].map((t) => (S[t].passes ? Math.round(100 * S[t].passesOk / S[t].passes) : 0)), '%']);
    rows.push(['Entradas', pick('tackles', this.tackles)], ['Paradas', saves], ['Córneres', this.corners], ['Faltas', pick('fouls', this.fouls)]);
    return rows;
  }
}

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/** HTML for the stats panel (scoreline is rendered by the caller) */
export function statsHtml(stats, simStats, roster) {
  const c = [roster?.teams[0].colors.primary || '#2f66e0', roster?.teams[1].colors.primary || '#f4f4f4'];
  const sc = [0, 1].map((t) => stats.goals.filter((g) => g.team === t).map((g) => `${esc(g.name)} ${g.minute}'${g.own ? ' (OG)' : ''}`));
  const n = Math.max(sc[0].length, sc[1].length);
  let scorers = ''; for (let i = 0; i < n; i++) scorers += `<div>${sc[0][i] ? '&#9917; ' + sc[0][i] : ''}</div><div>${sc[1][i] ? sc[1][i] + ' &#9917;' : ''}</div>`;
  const rows = stats.rows(simStats).map(([label, [a, b], unit = '']) => {
    const sum = a + b, fa = sum ? a / sum : 0.5;
    return `<div class="r"><span class="a">${a}${unit}</span><span class="mid"><span class="l">${label}</span><span class="bar"><span style="flex:${fa.toFixed(3)};background:${c[0]}"></span><span style="flex:${(1 - fa).toFixed(3)};background:${c[1]}"></span></span></span><span class="b">${b}${unit}</span></div>`;
  }).join('');
  return `<div class="stats">${scorers ? `<div class="scorers">${scorers}</div>` : ''}${rows}</div>`;
}
