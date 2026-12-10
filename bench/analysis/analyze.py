#!/usr/bin/env python3
"""Soccer Arena analysis: recordings + results -> tidy tables (data/*.csv), leaderboard, figures (paper/figs/*.pdf),
and a numbers file (paper/numbers.tex) the paper \\input{}s, so every number in the text comes from the data.

Run with the arena venv:  ~/.local/share/football-arena/pyenv/bin/python analyze.py
"""
import difflib, glob, gzip, json, math, os, re, collections
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = (os.environ.get("SOCCERARENA_ROOT") or os.environ.get("FIFABENCH_ROOT")) or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # bench/ (results/, recordings/, prep/, data/, paper/)
VAR = os.environ.get("BENCH_VARIANT", "")  # "" = v1, "prep" = pre-match scrimmage variant
DATA = f"{ROOT}/data" + (f"_{VAR}" if VAR else "")
os.makedirs(DATA, exist_ok=True)
os.makedirs(f"{ROOT}/paper/figs", exist_ok=True)
RNG = np.random.default_rng(7)

MODELS = {  # short name -> (gateway id, lab, display)
    "opus-5.5": ("claude/claude-opus-5-5", "Anthropic", "Claude Opus 5.5"),
    "sonnet-5.5": ("claude/claude-sonnet-5-5", "Anthropic", "Claude Sonnet 5.5"),
    "gpt-6.2-astra": ("codex/gpt-6.2-astra", "OpenAI", "GPT-6.2 Astra"),
    "gpt-6.2-sol": ("codex/gpt-6.2-sol", "OpenAI", "GPT-6.2 Sol"),
    "kimi-k3.1-pro": ("openrouter/moonshotai/kimi-k3.1-pro", "Moonshot", "Kimi K3.1 Pro"),
    "kimi-k3": ("self-hosted/kimi-k3", "Moonshot", "Kimi K3"),
    "baseline": ("baseline", "—", "Static baseline"),
}
BY_ID = {v[0]: k for k, v in MODELS.items()}
LAB_COLOR = {"Anthropic": "#d97757", "OpenAI": "#10a37f", "Moonshot": "#4b6bfb", "—": "#888888"}
DISPLAY = {k: v[2] for k, v in MODELS.items()}


def load_recording(path):
    head, digests, logs, end = None, {0: [], 1: []}, {0: [], 1: []}, None
    ev = {0: collections.Counter(), 1: collections.Counter()}
    import zlib
    raw = zlib.decompressobj(16 + zlib.MAX_WBITS).decompress(open(path, "rb").read())  # tolerant of a truncated gzip (synced every 5 s)
    lines = raw.decode("utf8", "replace").split("\n")
    if lines and not lines[-1].endswith("}"):
        lines = lines[:-1]
    if True:
        for i, line in enumerate(lines):
            if not line.strip():
                continue
            try:
                x = json.loads(line)
            except ValueError:
                continue
            if i == 0:
                head = x
                continue
            k = x.get("k")
            for e in x.get("e") or []:
                if isinstance(e, dict) and e.get("team") in (0, 1) and e.get("type") in ("shot", "pass", "tackle", "foul", "save", "goal"):
                    ev[e["team"]][e["type"]] += 1
            if k == "d":
                digests[x["team"]].append(x["digest"])
            elif k == "l":
                logs[x["team"]].append(x["entry"])
            elif k == "end":
                end = x
    return head, digests, logs, end, ev


# ------------------------------------------------------------------ load
results = {}
for p in glob.glob(f"{ROOT}/{VAR + '/' if VAR else ''}results/*.json"):
    if p.endswith(".brains.json") or ".prep" in os.path.basename(p):
        continue
    r = json.load(open(p))
    results[r["id"]] = r
recs = {}
for p in (glob.glob(f"{ROOT}/prep/recordings/*.arena.gz") if VAR else glob.glob(f"{ROOT}/recordings/*.arena.gz") + glob.glob(f"{ROOT}/recordings/control/*.arena.gz")):
    try:
        with gzip.open(p, "rt") as f:
            h = json.loads(f.readline())
        ag = [a.get("model") or "baseline" for a in h.get("agents", [{}, {}])]
        recs.setdefault((h["seed"], ag[0], ag[1]), p)  # legs A and B share seeds: key on the pairing too
    except Exception:
        pass

rows, versions_rows, rounds_rows, notes_rows, window_rows = [], [], [], [], []
def rkey(r):
    m = lambda x: "baseline" if x == "baseline" else x
    return (r["seed"], m(r["home"]), m(r["away"]))
for rid_, r in sorted(results.items()):
    seed = r["seed"]
    if rkey(r) not in recs:
        print("no recording for", r["id"]);
        continue
    head, digests, logs, end, ev = load_recording(recs[rkey(r)])
    names = [r["home"], r["away"]]
    short = [BY_ID.get(n, n) for n in names]
    rid = re.sub(r"^(pb_|p_|b_)", "", r["id"])
    leg = "B" if re.match(r"^(pb_|b_)", r["id"]) else "A"
    kind = "control" if rid.startswith("ctl_") else ("vs_baseline" if rid.startswith("bl_") else "round_robin")
    brains = None
    bp = f"{ROOT}/{VAR + '/' if VAR else ''}results/{r['id']}.brains.json"
    if os.path.exists(bp):
        brains = json.load(open(bp))
    base_code = brains[0]["versions"][0]["code"] if brains else None
    agents_end = (end or {}).get("agents", [{}, {}])
    for t in (0, 1):
        o = 1 - t
        D = digests[t]
        last = D[-1] if D else None
        W = last["sinceLastDigest"] if False else (last["wholeMatch"] if last else None)
        oppD = digests[o][-1] if digests[o] else None
        my_shape = (oppD or {}).get("opponent", {}).get("wholeMatch", {})  # the OTHER side's digest describes MY shape
        gf, ga = r["score"][t], r["score"][o]
        L = logs[t]
        kinds = collections.Counter(e.get("kind") for e in L)
        rd = [e for e in L if e.get("kind") == "round"]
        ms = [e["ms"] for e in rd if e.get("ms")]
        tok = (agents_end[t] or {}).get("tokens", {}) if t < len(agents_end) else {}
        if not tok:  # truncated recording (no 'end' record): sum the per-round usage instead
            tok = {"input": sum((e.get("usage") or {}).get("input", 0) or 0 for e in rd), "output": sum((e.get("usage") or {}).get("output", 0) or 0 for e in rd),
                   "cacheRead": sum((e.get("usage") or {}).get("cacheRead", 0) or 0 for e in rd)}
        subs = [e for e in L if e.get("kind") == "submitted"]
        first_dep = min((e["clock"] for e in subs), default=np.nan)
        inc = (last or {}).get("incidents", {})
        row = dict(match=r["id"], fixture=rid, leg=leg, kind=kind, seed=seed, team=t, side="home" if t == 0 else "away", model=short[t], opp=short[o],
                   lab=MODELS.get(short[t], ("", "?", ""))[1], gf=gf, ga=ga, pts=3 if gf > ga else (1 if gf == ga else 0),
                   result="W" if gf > ga else ("D" if gf == ga else "L"), ev_shots=ev[t]["shot"], ev_shots_against=ev[o]["shot"], ev_passes=ev[t]["pass"])
        if W:
            me, op = W["me"], W["opp"]
            row.update(xg=me["xg"], xga=op["xg"], shots=me["shots"], shots_on=me["onTarget"], shots_against=op["shots"], poss=me["possessionPct"],
                       territory=me["territoryPct"], final_third=me["finalThirdPct"], passes=me["passes"], pass_pct=me["passPct"],
                       long_share=me["longPasses"] / max(1, me["passes"]), crosses=me["crosses"], tackles_won=me["tacklesWon"], fouls=me["fouls"],
                       to_own=me["turnovers"]["ownThird"], to_mid=me["turnovers"]["middle"], to_final=me["turnovers"]["finalThird"],
                       **{f"created_{k}": v for k, v in W.get("shotsCreatedBy", {}).items()})
        row.update(avgx_in=my_shape.get("avgXInPossession"), avgx_out=my_shape.get("avgXOutOfPossession"), backline=my_shape.get("backLineXOutOfPossession"),
                   width=my_shape.get("widthInPossession"), press_dist=my_shape.get("nearestPresserDistance"))
        row.update(rounds=len(rd), deployed=len(subs), rejected=kinds.get("rejected", 0), analyses=kinds.get("analysis", 0), says=kinds.get("says", 0),
                   round_s=np.median(ms) / 1000 if ms else np.nan, tok_in=tok.get("input", 0), tok_out=tok.get("output", 0), tok_cache=tok.get("cacheRead", 0),
                   first_deploy_min=first_dep, timeouts=inc.get("timeouts", {}).get("count", 0), errors=inc.get("errors", {}).get("count", 0),
                   rollbacks=inc.get("rollbacks", 0), agent_error=(agents_end[t] or {}).get("error") if t < len(agents_end) else None)
        # code metrics from the kept brain versions
        if brains:
            vs = brains[t]["versions"]
            final = vs[-1]["code"]
            sm = difflib.SequenceMatcher(None, base_code.splitlines(), final.splitlines(), autojunk=False)
            row.update(n_versions=len(vs), final_loc=len(final.splitlines()), final_kb=len(final) / 1024, similarity_to_baseline=sm.ratio(),
                       rewrites=sum(1 for i in range(1, len(vs)) if difflib.SequenceMatcher(None, vs[i - 1]["code"].splitlines(), vs[i]["code"].splitlines(), autojunk=False).ratio() < 0.5))
            for v in vs:
                versions_rows.append(dict(match=r["id"], model=short[t], team=t, n=v["n"], source=v["source"], notes=v.get("notes") or "",
                                          live_clock=(v.get("liveAt") or {}).get("clock"), end_clock=(v.get("endedAt") or {}).get("clock"),
                                          loc=len(v["code"].splitlines()), kb=len(v["code"]) / 1024))
        rows.append(row)
        for e in rd:
            u = e.get("usage") or {}
            rounds_rows.append(dict(match=r["id"], model=short[t], clock=e.get("clock"), ms=e.get("ms"), tin=u.get("input"), tout=u.get("output"), cache=u.get("cacheRead")))
        for e in L:
            if e.get("kind") in ("says", "submitted", "rejected"):
                notes_rows.append(dict(match=r["id"], model=short[t], kind=e["kind"], clock=e.get("clock"), text=e.get("text", "")))
        # per-digest windows: who was live, what happened (for the per-version impact analysis)
        for d in D:
            s = d.get("sinceLastDigest") or {}
            if not s or not s.get("playSeconds"):
                continue
            window_rows.append(dict(match=r["id"], model=short[t], clock=d["match"]["clock"], version=d["brain"]["version"], play_s=s["playSeconds"],
                                    xg=s["me"]["xg"], xga=s["opp"]["xg"], poss=s["me"]["possessionPct"], goals=s["me"]["goals"], goals_against=s["opp"]["goals"]))

df = pd.DataFrame(rows)
V = pd.DataFrame(versions_rows)
R = pd.DataFrame(rounds_rows)
N = pd.DataFrame(notes_rows)
Wn = pd.DataFrame(window_rows)
for name, t in [("team_matches", df), ("versions", V), ("rounds", R), ("notes", N), ("windows", Wn)]:
    t.to_csv(f"{DATA}/{name}.csv", index=False)
print(df.groupby("kind").size())

# ------------------------------------------------------------------ control: noise floor and roster/side effect
C = df[df.kind == "control"]
ctl = {}
if len(C):
    h = C[C.team == 0]
    ctl = dict(n=len(h), home_win=(h.gf > h.ga).mean(), draw=(h.gf == h.ga).mean(), away_win=(h.gf < h.ga).mean(),
               goals=(h.gf + h.ga).mean(), home_gd=(h.gf - h.ga).mean(), home_gd_se=(h.gf - h.ga).std(ddof=1) / math.sqrt(len(h)),
               shots_total=(h.ev_shots + h.ev_shots_against).mean(), home_shot_share=(h.ev_shots / (h.ev_shots + h.ev_shots_against).clip(lower=1)).mean())
    print("control", ctl)

# ------------------------------------------------------------------ leaderboard
A = df[(df.kind != "control") & (df.model != "baseline")].copy()
A["gd"] = A.gf - A.ga
A["xgd"] = A.xg - A.xga
G = df[df.kind != "control"].copy()
# the static baseline never reads a digest: take its xG from the opposing agent's digest (xG for one side = xG against for the other)
for i, r in G[G.model == "baseline"].iterrows():
    o = G[(G.match == r.match) & (G.team != r.team)].iloc[0]
    G.loc[i, "xg"], G.loc[i, "xga"] = o.xga, o.xg


def bradley_terry(games, players, iters=2000, home_adv=True):
    """games: list of (i, j, s) with s = 1 home win, .5 draw, 0 loss (i is home). Returns log-strengths (mean 0) and home effect.
    MM/gradient ascent on the BT log-likelihood with ties counted as half a win each way and a weak N(0, 1) prior for stability."""
    idx = {p: k for k, p in enumerate(players)}
    th = np.zeros(len(players)); h = 0.0
    for _ in range(iters):
        g = np.zeros(len(players)); gh = 0.0
        for i, j, s in games:
            d = th[idx[i]] - th[idx[j]] + (h if home_adv else 0)
            p = 1 / (1 + math.exp(-d))
            g[idx[i]] += s - p; g[idx[j]] -= s - p; gh += s - p
        g -= th  # prior
        th += 0.05 * g; h += 0.05 * (gh - h) if home_adv else 0
        th -= th.mean()
    return dict(zip(players, th)), h


players = sorted(set(G.model))
games = []
for mid, gm in G.groupby("match"):
    hrow = gm[gm.team == 0].iloc[0]
    games.append((hrow.model, hrow.opp, 1.0 if hrow.gf > hrow.ga else (0.5 if hrow.gf == hrow.ga else 0.0)))
bt, home_eff = bradley_terry(games, players)
# bootstrap over games for CIs
boot = collections.defaultdict(list)
for b in range(300):
    sample = [games[k] for k in RNG.integers(0, len(games), len(games))]
    th, _ = bradley_terry(sample, players, iters=600)
    for p in players:
        boot[p].append(th[p] - th.get("baseline", 0))


def xg_rating(rows, players):
    # least squares: xGD(home) = s_home - s_away + h, with s_baseline = 0
    P = [p for p in players if p != "baseline"]
    X, y = [], []
    for hm, aw, v in rows:
        x = np.zeros(len(P) + 1)
        if hm != "baseline": x[P.index(hm)] += 1
        if aw != "baseline": x[P.index(aw)] -= 1
        x[-1] = 1; X.append(x); y.append(v)
    beta = np.linalg.lstsq(np.array(X), np.array(y), rcond=None)[0]
    return dict(zip(P, beta[:-1]), baseline=0.0)


xrows = []
for mid, gm in G.groupby("match"):
    hrow = gm[gm.team == 0].iloc[0]
    xrows.append((hrow.model, hrow.opp, hrow.xg - hrow.xga))
xr = xg_rating(xrows, players)
xboot = collections.defaultdict(list)
for b in range(1000):
    smp = [xrows[k] for k in RNG.integers(0, len(xrows), len(xrows))]
    try:
        rr = xg_rating(smp, players)
        for p in players: xboot[p].append(rr[p])
    except Exception:
        pass


def elo_from_bt(x):
    return 1500 + 400 / math.log(10) * x


lb = []
for m in players:
    g = G[G.model == m]
    a = A[A.model == m]
    lb.append(dict(model=m, display=DISPLAY.get(m, m), lab=MODELS.get(m, ("", "?"))[1], games=len(g), W=(g.result == "W").sum(), D=(g.result == "D").sum(), L=(g.result == "L").sum(),
                   ppg=g.pts.mean(), gf=g.gf.sum(), ga=g.ga.sum(), gd=(g.gf - g.ga).sum(), xgd_pg=(g.xg - g.xga).mean(), xg_pg=g.xg.mean(), xga_pg=g.xga.mean(),
                   elo=elo_from_bt(bt[m] - bt.get("baseline", 0)), elo_lo=elo_from_bt(np.percentile(boot[m], 5)), elo_hi=elo_from_bt(np.percentile(boot[m], 95)),
                   xgr=xr[m], xgr_lo=np.percentile(xboot[m], 5) if m != "baseline" else 0, xgr_hi=np.percentile(xboot[m], 95) if m != "baseline" else 0,
                   p_better_than_baseline_xg=np.mean(np.array(xboot[m]) > 0) if m != "baseline" else np.nan,
                   vs_baseline=(lambda x: f"{int((x.gf > x.ga).sum())}-{int((x.gf == x.ga).sum())}-{int((x.gf < x.ga).sum())}" if len(x) else "")(g[g.opp == "baseline"]),
                   deployed=a.deployed.mean() if len(a) else np.nan, rounds=a.rounds.mean() if len(a) else np.nan, round_s=a.round_s.median() if len(a) else np.nan,
                   tok_in_k=a.tok_in.mean() / 1000 if len(a) else np.nan, tok_out_k=a.tok_out.mean() / 1000 if len(a) else np.nan,
                   analyses=a.analyses.mean() if len(a) else np.nan, rejected=a.rejected.mean() if len(a) else np.nan,
                   timeouts=a.timeouts.mean() if len(a) else np.nan, final_loc=a.final_loc.mean() if "final_loc" in a and len(a) else np.nan,
                   sim=a.similarity_to_baseline.mean() if "similarity_to_baseline" in a and len(a) else np.nan))
LB = pd.DataFrame(lb).sort_values(["elo"], ascending=False)
LB.to_csv(f"{DATA}/leaderboard.csv", index=False)
print(LB[["display", "games", "W", "D", "L", "ppg", "gd", "xgd_pg", "elo", "elo_lo", "elo_hi", "vs_baseline", "deployed", "round_s", "tok_in_k", "tok_out_k"]].to_string())

if VAR:
    print(f"variant {VAR}: wrote {DATA}/ (no figures or paper numbers)")
    raise SystemExit(0)
# ------------------------------------------------------------------ strategy themes (transparent keyword taxonomy over deployed-version notes)
THEMES = {
    "pressing": r"press|counter-?press|harass|close down|hunt",
    "defensive block": r"compact|deep|low block|drop|sit back|protect|defend|park|block",
    "safe passing": r"safer|safe pass|short pass|keep (the )?ball|retain|possession|recycle|clear lane|wider lane",
    "direct play": r"direct|long ball|over the top|vertical|forward pass|through ball|through-ball|in behind|switch",
    "shooting": r"shoot|shot|strike|finish",
    "dribbling": r"dribbl|carry|run with|take on",
    "width & crosses": r"wide|width|cross|flank|wing|overlap",
    "keeper & set pieces": r"keeper|goal ?kick|corner|free kick|throw",
    "game management": r"lead|protect the lead|time|run down|keep v|chasing|equali",
    "bug fix / perf": r"fix|bug|timeout|ms|budget|perf|faster|crash|rollback",
}
if len(V):
    Va = V[V.source == "agent"].copy()
    for th, rx in THEMES.items():
        Va[th] = Va.notes.str.contains(rx, case=False, regex=True)
    theme_tbl = Va.groupby("model")[list(THEMES)].mean()
    theme_tbl.to_csv(f"{DATA}/themes.csv")
    lab_theme = Va.assign(lab=Va.model.map(lambda m: MODELS[m][1])).groupby("lab")[list(THEMES)].mean()
    lab_theme.to_csv(f"{DATA}/themes_by_lab.csv")
else:
    theme_tbl = lab_theme = pd.DataFrame()

# ------------------------------------------------------------------ per-version impact: xG difference rate in windows under v_k vs v_{k-1}
impact = []
if len(Wn):
    for (mid, m), g in Wn[Wn.model != "baseline"].groupby(["match", "model"]):
        g = g.sort_values("clock")
        byv = g.groupby("version").apply(lambda x: pd.Series(dict(play=x.play_s.sum(), xgd=(x.xg - x.xga).sum(), clock=x.clock.min())), include_groups=False).sort_index()
        prev = None
        for v, rr in byv.iterrows():
            if prev is not None and rr.play >= 25 and prev[1].play >= 25:
                impact.append(dict(match=mid, model=m, version=v, clock=rr.clock, d_xgd_per_10min=600 * (rr.xgd / rr.play - prev[1].xgd / prev[1].play)))
            prev = (v, rr)
IMP = pd.DataFrame(impact)
IMP.to_csv(f"{DATA}/version_impact.csv", index=False)

# ------------------------------------------------------------------ figures
order = [m for m in LB.model]
plt.rcParams.update({"font.size": 9, "axes.spines.top": False, "axes.spines.right": False, "font.family": "serif"})

# 1 leaderboard
LBx = LB.sort_values("xgr", ascending=False)
fig, axs = plt.subplots(1, 2, figsize=(6.8, 2.7), sharey=False)
for ax, col, lo, hi, ref, xl, T in [(axs[0], "xgr", "xgr_lo", "xgr_hi", 0, "xG rating (xG diff. per match vs. baseline)", LBx), (axs[1], "elo", "elo_lo", "elo_hi", 1500, "results Elo (baseline = 1500)", LBx)]:
    y = np.arange(len(T))[::-1]
    for yy, (_, r) in zip(y, T.iterrows()):
        c = LAB_COLOR.get(r.lab, "#888")
        ax.plot([r[lo], r[hi]], [yy, yy], color=c, lw=2.2, alpha=.45)
        ax.plot(r[col], yy, "o", color=c, ms=6.5)
    ax.axvline(ref, color="#999", ls=":", lw=1); ax.set_xlabel(xl, fontsize=8)
    ax.set_yticks(y, T.display if ax is axs[0] else [""] * len(T))
fig.tight_layout(); fig.savefig(f"{ROOT}/paper/figs/leaderboard.pdf"); plt.close(fig)

# 2 xG for vs against
fig, ax = plt.subplots(figsize=(3.4, 3.1))
for m, g in A.groupby("model"):
    c = LAB_COLOR[MODELS[m][1]]
    ax.scatter(g.xga, g.xg, color=c, alpha=.35, s=14)
    ax.scatter(g.xga.mean(), g.xg.mean(), color=c, s=70, edgecolor="k", lw=.6)
    ax.annotate(DISPLAY[m].replace("Claude ", ""), (g.xga.mean(), g.xg.mean()), fontsize=7, xytext=(4, 3), textcoords="offset points")
lim = max(A.xg.max(), A.xga.max()) * 1.05
ax.plot([0, lim], [0, lim], color="#bbb", lw=.8, ls="--")
ax.set_xlabel("xG conceded per match"); ax.set_ylabel("xG created per match")
fig.tight_layout(); fig.savefig(f"{ROOT}/paper/figs/xg_scatter.pdf"); plt.close(fig)

# 3 style fingerprint (z-scored team-shape and play-style metrics)
style_cols = ["poss", "pass_pct", "long_share", "avgx_out", "backline", "width", "press_dist", "shots", "fouls"]
style_lbl = ["possession", "pass %", "long-pass share", "avg x (out of poss.)", "back line x", "width in poss.", "presser dist.", "shots", "fouls"]
S = A.groupby("model")[style_cols].mean().loc[[m for m in order if m in A.model.unique()]]
Z = (S - S.mean()) / S.std(ddof=0).replace(0, 1)
fig, ax = plt.subplots(figsize=(5.4, 2.6))
im = ax.imshow(Z.values, cmap="RdBu_r", vmin=-2, vmax=2, aspect="auto")
ax.set_yticks(range(len(Z)), [DISPLAY[m] for m in Z.index]); ax.set_xticks(range(len(style_lbl)), style_lbl, rotation=35, ha="right")
for i in range(Z.shape[0]):
    for j in range(Z.shape[1]):
        ax.text(j, i, f"{S.values[i, j]:.0f}" if abs(S.values[i, j]) >= 2 else f"{S.values[i, j]:.2f}", ha="center", va="center", fontsize=6.5)
fig.colorbar(im, ax=ax, fraction=.03, label="z-score")
fig.tight_layout(); fig.savefig(f"{ROOT}/paper/figs/style.pdf"); plt.close(fig)

# 4 edit timeline: when versions went live, per model (all its matches)
if len(V):
    fig, ax = plt.subplots(figsize=(5.4, 2.6))
    for k, m in enumerate([m for m in order if m != "baseline"]):
        vv = V[(V.model == m) & (V.source == "agent")]
        ax.scatter(vv.live_clock, np.full(len(vv), k) + RNG.uniform(-.25, .25, len(vv)), s=9, color=LAB_COLOR[MODELS[m][1]], alpha=.7)
    ax.set_yticks(range(len([m for m in order if m != "baseline"])), [DISPLAY[m] for m in order if m != "baseline"])
    ax.set_xlabel("match minute a new brain version went live"); ax.set_xlim(0, 90); ax.axvline(45, color="#ccc", lw=.8)
    fig.tight_layout(); fig.savefig(f"{ROOT}/paper/figs/timeline.pdf"); plt.close(fig)

# 5 cost vs strength
fig, ax = plt.subplots(figsize=(3.4, 2.8))
for _, r in LB[LB.model != "baseline"].iterrows():
    c = LAB_COLOR[r.lab]
    ax.scatter(r.tok_out_k, r.elo, color=c, s=50, edgecolor="k", lw=.5)
    ax.annotate(r.display.replace("Claude ", ""), (r.tok_out_k, r.elo), fontsize=7, xytext=(4, 2), textcoords="offset points")
ax.set_xlabel("output tokens per match (k)"); ax.set_ylabel("Elo")
fig.tight_layout(); fig.savefig(f"{ROOT}/paper/figs/cost.pdf"); plt.close(fig)

# 6 themes heatmap
if len(theme_tbl):
    T2 = theme_tbl.loc[[m for m in order if m in theme_tbl.index]]
    fig, ax = plt.subplots(figsize=(5.4, 2.5))
    im = ax.imshow(T2.values * 100, cmap="Greens", vmin=0, vmax=max(60, T2.values.max() * 100), aspect="auto")
    ax.set_yticks(range(len(T2)), [DISPLAY[m] for m in T2.index]); ax.set_xticks(range(T2.shape[1]), T2.columns, rotation=35, ha="right")
    for i in range(T2.shape[0]):
        for j in range(T2.shape[1]):
            ax.text(j, i, f"{100 * T2.values[i, j]:.0f}", ha="center", va="center", fontsize=6.5)
    fig.colorbar(im, ax=ax, fraction=.03, label="% of deployed versions")
    fig.tight_layout(); fig.savefig(f"{ROOT}/paper/figs/themes.pdf"); plt.close(fig)

# 7 version impact distribution
if len(IMP):
    fig, ax = plt.subplots(figsize=(3.4, 2.6))
    ms_ = [m for m in order if m in IMP.model.unique()]
    ax.boxplot([IMP[IMP.model == m].d_xgd_per_10min for m in ms_], vert=False, widths=.5, showfliers=False)
    for k, m in enumerate(ms_):
        x = IMP[IMP.model == m].d_xgd_per_10min
        ax.scatter(x, np.full(len(x), k + 1) + RNG.uniform(-.15, .15, len(x)), s=8, color=LAB_COLOR[MODELS[m][1]], alpha=.6)
    ax.set_yticks(range(1, len(ms_) + 1), [DISPLAY[m].replace("Claude ", "") for m in ms_]); ax.axvline(0, color="#999", lw=.8)
    ax.set_xlabel("Δ xGD per 10 min after a swap"); fig.subplots_adjust(bottom=0.2)
    fig.tight_layout(); fig.savefig(f"{ROOT}/paper/figs/impact.pdf"); plt.close(fig)

# ------------------------------------------------------------------ numbers for the paper
num = {}
def put(k, v, fmt="{}"):
    num[k] = fmt.format(v) if not isinstance(v, str) else v
put("nMatches", G.match.nunique()); put("nRR", G[G.kind == "round_robin"].match.nunique()); put("nBL", G[G.kind == "vs_baseline"].match.nunique())
put("nControl", ctl.get("n", 0)); put("nModels", len([m for m in players if m != "baseline"]))
put("nVersions", int((V.source == "agent").sum()) if len(V) else 0)
put("nRounds", int(A.rounds.sum())); put("tokInM", A.tok_in.sum() / 1e6, "{:.1f}"); put("tokOutM", A.tok_out.sum() / 1e6, "{:.2f}")
if ctl:
    put("ctlHomeWin", 100 * ctl["home_win"], "{:.0f}"); put("ctlDraw", 100 * ctl["draw"], "{:.0f}"); put("ctlAwayWin", 100 * ctl["away_win"], "{:.0f}")
    put("ctlGoals", ctl["goals"], "{:.2f}"); put("ctlHomeGD", ctl["home_gd"], "{:+.2f}"); put("ctlHomeGDse", ctl["home_gd_se"], "{:.2f}"); put("ctlShots", ctl["shots_total"], "{:.1f}")
put("homeEffect", home_eff, "{:+.2f}")
top = LB[LB.model != "baseline"].iloc[0]; put("topModel", top.display); put("topElo", top.elo, "{:.0f}")
bl_beaten = int(sum(1 for _, r in G[(G.opp == "baseline")].iterrows() if r.gf > r.ga)); put("blBeaten", bl_beaten)
bl_lost = int(sum(1 for _, r in G[(G.opp == "baseline")].iterrows() if r.gf < r.ga)); put("blLost", bl_lost)
if len(A):
    from scipy import stats
    rho, pval = stats.spearmanr(A.groupby("model").deployed.mean(), A.groupby("model").pts.mean()); put("rhoDeployPts", rho, "{:+.2f}"); put("pDeployPts", pval, "{:.2f}")
    r2, p2 = stats.pearsonr(A.xg - A.xga, A.gf - A.ga); put("rXgGd", r2, "{:.2f}")
    put("medianRound", A.round_s.median(), "{:.0f}"); put("analysesPct", 100 * (A.analyses > 0).mean(), "{:.0f}")
    put("rejectPct", 100 * A.rejected.sum() / max(1, (A.rejected.sum() + A.deployed.sum())), "{:.0f}")
if len(IMP):
    put("nSwaps", len(IMP)); put("swapPosPct", 100 * (IMP.d_xgd_per_10min > 0).mean(), "{:.0f}"); put("swapMean", IMP.d_xgd_per_10min.mean(), "{:+.2f}")
    put("swapSe", IMP.d_xgd_per_10min.std(ddof=1) / math.sqrt(len(IMP)), "{:.2f}")
BLm = G[(G.opp == "baseline")]
put("blXgFor", BLm.xg.mean(), "{:.2f}"); put("blXgAgainst", BLm.xga.mean(), "{:.2f}"); put("blXgWins", int((BLm.xg > BLm.xga).sum()))
xtop = LB[LB.model != "baseline"].sort_values("xgr", ascending=False).iloc[0]; put("xgTopModel", xtop.display); put("xgTopR", xtop.xgr, "{:+.2f}")
for _, r in LB.iterrows():
    key = re.sub(r"[^A-Za-z]", "", r.model.replace("6.2", "").replace("5.5", "").replace("3.1", "ThreeOne").replace("k3", "KThree"))
    put(f"elo{key}", r.elo, "{:.0f}"); put(f"xgr{key}", r.xgr, "{:+.2f}")
    if r.model != "baseline":
        put(f"sim{key}", r.sim, "{:.2f}"); put(f"loc{key}", r.final_loc, "{:.0f}"); put(f"round{key}", r.round_s, "{:.0f}"); put(f"dep{key}", r.deployed, "{:.1f}")
        put(f"ana{key}", r.analyses, "{:.1f}"); put(f"pbl{key}", 100 * r.p_better_than_baseline_xg, "{:.0f}")
from scipy import stats as _st
if len(IMP):
    f1, fl = IMP[IMP.version == 2].d_xgd_per_10min, IMP[IMP.version > 2].d_xgd_per_10min
    put("firstSwapN", len(f1)); put("firstSwapMean", f1.mean(), "{:+.2f}"); put("firstSwapSe", f1.sem(), "{:.2f}")
    put("laterSwapN", len(fl)); put("laterSwapMean", fl.mean(), "{:+.2f}"); put("laterSwapSe", fl.sem(), "{:.2f}")
Wl = Wn[Wn.model != "baseline"]
v1, ed = Wl[Wl.version == 1], Wl[Wl.version > 1]
put("vOneXgd", 600 * (v1.xg - v1.xga).sum() / v1.play_s.sum(), "{:+.2f}"); put("editedXgd", 600 * (ed.xg - ed.xga).sum() / ed.play_s.sum(), "{:+.2f}")
put("vOneMin", v1.play_s.sum() / 60, "{:.0f}"); put("editedMin", ed.play_s.sum() / 60, "{:.0f}")
for nm, col in [("Latency", "round_s"), ("Deploy", "deployed"), ("Analyses", "analyses"), ("Sim", "similarity_to_baseline")]:
    rr_, pp_ = _st.spearmanr(A[col], A.xg - A.xga, nan_policy="omit"); put(f"rho{nm}", rr_, "{:+.2f}"); put(f"p{nm}", pp_, "{:.2f}")
put("nTeamMatches", len(A))
with open(f"{ROOT}/paper/numbers.tex", "w") as f:
    for k, v in num.items():
        f.write(f"\\newcommand{{\\{k}}}{{{v}}}\n")

# leaderboard table for LaTeX
def tex(s):
    return str(s).replace("&", "\\&").replace("%", "\\%").replace("_", "\\_").replace("#", "\\#").replace("$", "\\$")
with open(f"{ROOT}/paper/leaderboard_table.tex", "w") as f:
    for k, (_, r) in enumerate(LB.iterrows()):
        f.write(f"{k + 1} & {tex(r.display)} & {tex(r.lab)} & {r.games} & {r.W}-{r.D}-{r.L} & {r.ppg:.2f} & {int(r.gd):+d} & {r.xgd_pg:+.2f} & "
                f"{r.elo:.0f} [{r.elo_lo:.0f}, {r.elo_hi:.0f}] & {r.xgr:+.2f} & {tex(r.vs_baseline) or '--'} \\\\\n")
with open(f"{ROOT}/paper/process_table.tex", "w") as f:
    for _, r in LB[LB.model != "baseline"].iterrows():
        f.write(f"{tex(r.display)} & {r.rounds:.1f} & {r.deployed:.1f} & {r.rejected:.1f} & {r.round_s:.0f} & {r.analyses:.1f} & {r.tok_in_k:.0f} & {r.tok_out_k:.1f} & {r.final_loc:.0f} & {r.sim:.2f} \\\\\n")
print("wrote data/, paper/figs/, paper/numbers.tex")

# ------------------------------------------------------------------ appendix tables
with open(f"{ROOT}/paper/matches_table.tex", "w") as f:
    for mid, gm in G.sort_values("match").groupby("match", sort=False):
        h = gm[gm.team == 0].iloc[0]; a = gm[gm.team == 1].iloc[0]
        f.write(f"\\texttt{{{tex(mid)}}} & {tex(DISPLAY[h.model])} & {int(h.gf)}--{int(h.ga)} & {tex(DISPLAY[a.model])} & {h.xg:.2f}--{h.xga:.2f} & {int(h.seed)} \\\\\n")
jp = f"{DATA}/judge.json"
if os.path.exists(jp):
    J = json.load(open(jp)); JR = pd.DataFrame(J["results"])
    RT = pd.DataFrame(JR.ratings.tolist()); RT["model"] = JR.model
    M = RT.groupby("model").mean()
    M.to_csv(f"{DATA}/judge_means.csv")
    with open(f"{ROOT}/paper/judge_table.tex", "w") as f:
        for m in [x for x in order if x in M.index]:
            f.write(f"{tex(DISPLAY[m])} & " + " & ".join(f"{v:.1f}" for v in M.loc[m].values) + " \\\\\n")
    with open(f"{ROOT}/paper/judge_quotes.tex", "w") as f:
        for m in [x for x in order if x in M.index]:
            q = JR[JR.model == m].iloc[0]
            f.write(f"\\item[{tex(DISPLAY[m])}] \\emph{{{tex(q.philosophy)}}} Habit: {tex(q.habit)}\n")
