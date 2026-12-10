// `scripted` adapter: a deterministic fake agent for tests and demos. No network, no model.
// opts.script: [{ afterSec, code | edit(currentCode) -> code, notes }] — afterSec is match-clock seconds after
// the previous step. Without a script it plays DEMO_SCRIPT: a few edits of the baseline's TUNE table, one of
// them deliberately broken so the rejection path is visible.
const tune = (key, value) => (code) => code.replace(new RegExp(`(${key}: )[\\d.]+`), `$1${value}`);

export const DEMO_SCRIPT = [
  { afterSec: 35, notes: 'Press with two players instead of one: we are too passive without the ball.', edit: tune('pressers', 2) },
  { afterSec: 50, notes: 'Shoot from a little further out (26 m): too few shots so far.', edit: tune('shootRange', 26) },
  { afterSec: 45, notes: 'Experimental rewrite of the passing score (this one has a typo and should be rejected).', edit: (code) => code.replace('function bestPass(view, c, pressure) {', 'function bestPass(view, c, pressure) {{') },
  { afterSec: 20, notes: 'Accept slightly tighter passing lanes (1.3 m) to move the ball forward sooner.', edit: tune('passRisk', 1.3) },
  { afterSec: 60, notes: 'Release the ball a bit earlier (hold 3 decisions) to keep the tempo up.', edit: tune('holdTicks', 3) },
];

export async function start(ctx) {
  const script = ctx.opts?.script || DEMO_SCRIPT.map((s, i) => ({ ...s, afterSec: s.afterSec + (ctx.team ? 12 : 0) + (i === 0 ? 0 : 0) }));
  let step = 0;
  for (const s of script) {
    await ctx.sleep(s.afterSec);
    if (ctx.isOver()) return;
    step++;
    const t0 = Date.now();
    ctx.getDigest(); // a real agent reads the digest every round; keep the windows moving the same way
    const code = typeof s.edit === 'function' ? s.edit(ctx.getCurrentCode()) : s.code;
    const r = await ctx.submitCode(code, s.notes);
    ctx.log({ kind: r.ok ? 'submitted' : 'rejected', round: step, ms: Date.now() - t0, text: r.ok ? `v${r.version} live: ${s.notes}` : `rejected: ${String(r.error).slice(0, 300)}` });
    if (typeof s.onResult === 'function') s.onResult(r);
  }
  ctx.log({ kind: 'stopped', text: 'script finished; the current brain keeps playing' });
}
