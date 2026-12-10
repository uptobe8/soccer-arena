#!/usr/bin/env python3
"""Soccer Arena rigour analyses: is the ranking signal or luck?

  1. test-retest reliability: ratings fitted on leg A vs leg B (mirrored fixtures, same seeds, sides swapped)
  2. variance decomposition: share of team-match variance explained by model identity (ICC), xG vs goals vs points
  3. bootstrap rank distributions and pairwise P(i better than j)
  4. power: matches needed to separate models by results vs by xG
  5. lab-fingerprint permutation test (exact, over all 15 ways to pair 6 models)
  6. Kruskal-Wallis across models
Writes data_rigor/*.csv, paper/figs/{ranks,reliability,power}.pdf and paper/numbers_rigor.tex.
"""
import itertools, math, os, collections
import numpy as np, pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from scipy import stats

ROOT = (os.environ.get("SOCCERARENA_ROOT") or os.environ.get("FIFABENCH_ROOT")) or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # bench/ (results/, recordings/, prep/, data/, paper/)
OUT = f"{ROOT}/data_rigor"; os.makedirs(OUT, exist_ok=True)
RNG = np.random.default_rng(2026)
DISPLAY = {"opus-5.5": "Claude Opus 5.5", "sonnet-5.5": "Claude Sonnet 5.5", "gpt-6.2-astra": "GPT-6.2 Astra", "gpt-6.2-sol": "GPT-6.2 Sol",
           "kimi-k3.1-pro": "Kimi K3.1 Pro", "kimi-k3": "Kimi K3", "baseline": "Static baseline"}
LAB = {"opus-5.5": "Anthropic", "sonnet-5.5": "Anthropic", "gpt-6.2-astra": "OpenAI", "gpt-6.2-sol": "OpenAI", "kimi-k3.1-pro": "Moonshot", "kimi-k3": "Moonshot"}
COL = {"Anthropic": "#d97757", "OpenAI": "#10a37f", "Moonshot": "#4b6bfb"}
MODELS = list(LAB)
num = {}
CAP = lambda v: {'v1': 'VOne', 'prep': 'Prep', 'all': 'All'}[v]
def put(k, v): num[k] = v


def load(path, variant):
    d = pd.read_csv(path); d = d[d.kind != "control"].copy(); d["variant"] = variant
    for i, r in d[d.model == "baseline"].iterrows():  # baseline xG = the opponent's xG against
        o = d[(d.match == r.match) & (d.team != r.team)].iloc[0]
        d.loc[i, "xg"], d.loc[i, "xga"] = o.xga, o.xg
    d["xgd"] = d.xg - d.xga; d["gd"] = d.gf - d.ga
    return d


V1 = load(f"{ROOT}/data/team_matches.csv", "v1")
PR = load(f"{ROOT}/data_prep/team_matches.csv", "prep")
ALL = pd.concat([V1, PR], ignore_index=True)


def xg_rating(D, value="xgd"):
    """least squares: home value = s_home - s_away + h, s_baseline = 0 (one row per match, from the home side)"""
    H = D[D.team == 0]
    X, y = [], []
    for _, r in H.iterrows():
        x = np.zeros(len(MODELS) + 1)
        if r.model != "baseline": x[MODELS.index(r.model)] += 1
        if r.opp != "baseline": x[MODELS.index(r.opp)] -= 1
        x[-1] = 1; X.append(x); y.append(r[value])
    beta = np.linalg.lstsq(np.array(X), np.array(y, dtype=float), rcond=None)[0]
    return pd.Series(beta[:-1], index=MODELS)


# ------------------------------------------------------------------ 1. test-retest reliability (leg A vs leg B)
rel = {}
for var, D in [("v1", V1), ("prep", PR)]:
    if not {"A", "B"} <= set(D.leg.unique()):
        continue
    a, b = xg_rating(D[D.leg == "A"]), xg_rating(D[D.leg == "B"])
    ga, gb = xg_rating(D[D.leg == "A"], "gd"), xg_rating(D[D.leg == "B"], "gd")
    rel[var] = dict(a=a, b=b, rho=stats.spearmanr(a, b)[0], r=stats.pearsonr(a, b)[0], rho_goals=stats.spearmanr(ga, gb)[0], r_goals=stats.pearsonr(ga, gb)[0])
    put(f"rel{CAP(var)}Rho", f"{rel[var]['rho']:+.2f}"); put(f"rel{CAP(var)}R", f"{rel[var]['r']:+.2f}")
    put(f"rel{CAP(var)}GoalsRho", f"{rel[var]['rho_goals']:+.2f}"); put(f"rel{CAP(var)}GoalsR", f"{rel[var]['r_goals']:+.2f}")
# pooled over variants: 12 model-variant ratings, leg A vs leg B
if len(rel) == 2:
    xa = np.concatenate([rel[v]["a"].values for v in rel]); xb = np.concatenate([rel[v]["b"].values for v in rel])
    put("relPooledR", f"{stats.pearsonr(xa, xb)[0]:+.2f}"); put("relPooledRho", f"{stats.spearmanr(xa, xb)[0]:+.2f}")
    put("relPooledP", f"{stats.pearsonr(xa, xb)[1]:.3f}")
    # Spearman-Brown: reliability of the full (A+B) rating from the split-half correlation
    r_half = stats.pearsonr(xa, xb)[0]; put("relSB", f"{2 * r_half / (1 + r_half):.2f}")
    fig, ax = plt.subplots(figsize=(3.3, 3.0))
    for v, mk in [("v1", "o"), ("prep", "s")]:
        for m in MODELS:
            ax.scatter(rel[v]["a"][m], rel[v]["b"][m], marker=mk, color=COL[LAB[m]], s=36, edgecolor="k", lw=.4, alpha=.9 if v == "prep" else .55)
    lo, hi = min(xa.min(), xb.min()) - .1, max(xa.max(), xb.max()) + .1
    ax.plot([lo, hi], [lo, hi], color="#bbb", ls="--", lw=.8)
    ax.set_xlabel("xG rating, leg A"); ax.set_ylabel("xG rating, leg B (sides swapped)")
    ax.set_title(f"r = {stats.pearsonr(xa, xb)[0]:.2f}  (o v1, ■ prep)", fontsize=8)
    fig.tight_layout(); fig.savefig(f"{ROOT}/paper/figs/reliability.pdf"); plt.close(fig)

# ------------------------------------------------------------------ 2. variance decomposition (one-way random effects ICC)
def icc1(D, col):
    g = D[D.model != "baseline"].groupby("model")[col]
    k = g.size().mean(); grand = D[D.model != "baseline"][col].mean()
    msb = (g.size() * (g.mean() - grand) ** 2).sum() / (g.ngroups - 1)
    msw = ((D[D.model != "baseline"][col] - D[D.model != "baseline"].model.map(g.mean())) ** 2).sum() / (len(D[D.model != "baseline"]) - g.ngroups)
    return max(0.0, (msb - msw) / (msb + (k - 1) * msw)), stats.f.sf(msb / msw, g.ngroups - 1, len(D[D.model != "baseline"]) - g.ngroups)
for var, D in [("v1", V1), ("prep", PR), ("all", ALL)]:
    for col in ["xgd", "gd", "pts", "xg"]:
        ic, p = icc1(D, col)
        put(f"icc{CAP(var)}{col.capitalize()}", f"{ic:.2f}"); put(f"iccP{CAP(var)}{col.capitalize()}", f"{p:.3f}" if p >= 0.001 else "<0.001")
kw = stats.kruskal(*[ALL[ALL.model == m].xgd for m in MODELS]); put("kwH", f"{kw.statistic:.1f}"); put("kwP", f"{kw.pvalue:.3f}" if kw.pvalue >= .001 else "<0.001")
kwg = stats.kruskal(*[ALL[ALL.model == m].gd for m in MODELS]); put("kwGoalsP", f"{kwg.pvalue:.2f}")

# ------------------------------------------------------------------ 3. bootstrap ranks and pairwise superiority (fixtures resampled, both legs kept together)
rank_rows, sup = [], collections.defaultdict(list)
for var, D in [("v1", V1), ("prep", PR)]:
    fx = D.fixture.unique()
    ranks = []
    for _ in range(2000):
        pick = RNG.choice(fx, len(fx))
        Dm = pd.concat([D[D.fixture == f] for f in pick])
        s = xg_rating(Dm)
        ranks.append(s.rank(ascending=False).values)
        if var == "prep" or var == "v1":
            for i, j in itertools.permutations(MODELS, 2):
                sup[(var, i, j)].append(s[i] > s[j])
    R = pd.DataFrame(ranks, columns=MODELS)
    for m in MODELS:
        rank_rows.append(dict(variant=var, model=m, **{f"p_rank{k}": (R[m] == k).mean() for k in range(1, 7)}, median_rank=R[m].median()))
RK = pd.DataFrame(rank_rows); RK.to_csv(f"{OUT}/rank_distribution.csv", index=False)
SUP = pd.DataFrame([dict(variant=v, i=i, j=j, p=np.mean(x)) for (v, i, j), x in sup.items()]); SUP.to_csv(f"{OUT}/superiority.csv", index=False)
for var in ["v1", "prep"]:
    rk = RK[RK.variant == var].set_index("model")
    top = rk.p_rank1.idxmax(); put(f"top{CAP(var)}", DISPLAY[top]); put(f"topP{CAP(var)}", f"{100 * rk.loc[top].p_rank1:.0f}")
    s = SUP[(SUP.variant == var) & (SUP.i == top)]; put(f"topBeatsAll{CAP(var)}", f"{100 * s.p.min():.0f}")
fig, axs = plt.subplots(1, 2, figsize=(6.8, 2.6))
for ax, var in zip(axs, ["v1", "prep"]):
    rk = RK[RK.variant == var].set_index("model").sort_values("median_rank")
    M = rk[[f"p_rank{k}" for k in range(1, 7)]].values
    ax.imshow(M, cmap="Blues", vmin=0, vmax=1, aspect="auto")
    for i in range(M.shape[0]):
        for j in range(M.shape[1]):
            if M[i, j] >= .05: ax.text(j, i, f"{100 * M[i, j]:.0f}", ha="center", va="center", fontsize=6.5, color="white" if M[i, j] > .5 else "black")
    ax.set_xticks(range(6), [str(k) for k in range(1, 7)]); ax.set_xlabel("rank (%-of-bootstraps)")
    ax.set_yticks(range(len(rk)), [DISPLAY[m] for m in rk.index] if var == "v1" else [DISPLAY[m] for m in rk.index], fontsize=7)
    ax.set_title("Soccer Arena v1" if var == "v1" else "Soccer Arena-Prep", fontsize=8)
fig.tight_layout(); fig.savefig(f"{ROOT}/paper/figs/ranks.pdf"); plt.close(fig)

# ------------------------------------------------------------------ 4. power: matches per model needed to separate the top model from the median, by results vs xG
def sd_resid(D, col):
    g = D[D.model != "baseline"]
    return (g[col] - g.model.map(g.groupby("model")[col].mean())).std(ddof=1)
sd_x, sd_g = sd_resid(ALL, "xgd"), sd_resid(ALL, "gd")
xr = xg_rating(ALL); gr = xg_rating(ALL, "gd")
delta_x = xr.max() - xr.median(); delta_g = gr.max() - gr.median()
z = stats.norm.ppf(0.975) + stats.norm.ppf(0.80)
n_x = math.ceil(2 * (z * sd_x / delta_x) ** 2); n_g = math.ceil(2 * (z * sd_g / delta_g) ** 2) if delta_g > 0 else float("inf")
put("sdX", f"{sd_x:.2f}"); put("sdG", f"{sd_g:.2f}"); put("deltaX", f"{delta_x:.2f}"); put("deltaG", f"{delta_g:.2f}"); put("nX", n_x); put("nG", n_g)
put("snrX", f"{delta_x / sd_x:.2f}"); put("snrG", f"{delta_g / sd_g:.2f}")
ns = np.arange(2, 81)
fig, ax = plt.subplots(figsize=(3.3, 2.6))
for sd, d, lbl, c in [(sd_x, delta_x, "xG difference", "#10a37f"), (sd_g, delta_g, "goal difference", "#d97757")]:
    pw = stats.norm.cdf(d / (sd * np.sqrt(2 / ns)) - stats.norm.ppf(0.975))
    ax.plot(ns, pw, color=c, label=lbl)
ax.axhline(.8, color="#999", ls=":", lw=.8); ax.axvline(12, color="#999", ls="--", lw=.8)
ax.set_xlabel("matches per model"); ax.set_ylabel("power (top vs median model)"); ax.legend(fontsize=7, frameon=False)
fig.tight_layout(); fig.savefig(f"{ROOT}/paper/figs/power.pdf"); plt.close(fig)

# ------------------------------------------------------------------ 5. lab fingerprint: exact permutation test over all 15 pairings of 6 models
feat = ["similarity_to_baseline", "round_s", "analyses", "deployed", "rounds", "tok_out", "long_share", "poss", "avgx_out", "pass_pct"]
F = ALL[ALL.model != "baseline"].groupby("model")[feat].mean()
Z = (F - F.mean()) / F.std(ddof=0)
Dm = pd.DataFrame(np.sqrt(((Z.values[:, None, :] - Z.values[None, :, :]) ** 2).sum(-1)), index=Z.index, columns=Z.index)
def pairings(items):
    if not items: yield []; return
    a = items[0]
    for k in range(1, len(items)):
        b = items[k]; rest = items[1:k] + items[k + 1:]
        for p in pairings(rest): yield [(a, b)] + p
alls = list(pairings(MODELS))
true = [("opus-5.5", "sonnet-5.5"), ("gpt-6.2-astra", "gpt-6.2-sol"), ("kimi-k3.1-pro", "kimi-k3")]
score = lambda P: np.mean([Dm.loc[a, b] for a, b in P])
sc = sorted(score(P) for P in alls); t = score(true)
put("fpWithin", f"{t:.2f}"); put("fpMeanAll", f"{np.mean(sc):.2f}"); put("fpRank", 1 + sum(s < t - 1e-12 for s in sc)); put("fpN", len(alls))
put("fpP", f"{(1 + sum(s < t - 1e-12 for s in sc)) / len(alls):.3f}")
# also per-team-match: nearest-neighbour lab classification accuracy (leave-one-out, 1-NN on the same features)
TM = ALL[ALL.model != "baseline"][["model"] + feat].dropna()
Zt = (TM[feat] - TM[feat].mean()) / TM[feat].std(ddof=0)
X = Zt.values; labs = TM.model.map(LAB).values; mods = TM.model.values
d2 = ((X[:, None, :] - X[None, :, :]) ** 2).sum(-1); np.fill_diagonal(d2, np.inf)
# exclude the same model's own matches so the classifier must use the SIBLING model to get the lab right
for i in range(len(X)): d2[i, mods == mods[i]] = np.inf
nn = d2.argmin(1); acc = (labs[nn] == labs).mean()
put("nnLabAcc", f"{100 * acc:.0f}"); put("nnN", len(X))
perm = []
for _ in range(5000):
    sh = RNG.permutation(list(LAB.values()))  # shuffle lab labels across the 6 models
    mp = dict(zip(MODELS, sh)); L2 = np.array([mp[m] for m in mods]); perm.append((L2[nn] == L2).mean())
put("nnLabP", f"{(1 + sum(np.array(perm) >= acc)) / (1 + len(perm)):.3f}"); put("nnChance", f"{100 * np.mean(perm):.0f}")
Dm.to_csv(f"{OUT}/style_distance.csv")
# per-feature exact test: rank of the true lab pairing among all 15 pairings by within-pair |difference|
FEAT_LBL = {"similarity_to_baseline": "code similarity to baseline", "round_s": "seconds per round", "analyses": "Python analyses", "deployed": "versions deployed",
            "rounds": "rounds", "tok_out": "output tokens", "long_share": "long-pass share", "poss": "possession", "avgx_out": "block height", "pass_pct": "pass completion"}
pf = []
for ft in feat:
    v = F[ft]
    sc_f = sorted(np.mean([abs(v[a] - v[b]) for a, b in P]) for P in alls)
    t_f = np.mean([abs(v[a] - v[b]) for a, b in true])
    rk_f = 1 + sum(x < t_f - 1e-12 for x in sc_f)
    pf.append(dict(feature=ft, label=FEAT_LBL[ft], rank=rk_f, p=rk_f / len(alls), **{m: v[m] for m in MODELS}))
PF = pd.DataFrame(pf).sort_values("rank"); PF.to_csv(f"{OUT}/fingerprint_per_feature.csv", index=False)
put("fpSigFeatures", int((PF.p <= 1 / 15 + 1e-9).sum()))
with open(f"{ROOT}/paper/fingerprint_table.tex", "w") as f:
    for _, r in PF.iterrows():
        fmt = (lambda x: f"{x:.2f}") if r.feature in ("similarity_to_baseline", "long_share") else (lambda x: f"{x:.0f}") if r.feature in ("tok_out",) else (lambda x: f"{x:.1f}")
        vals = " & ".join(fmt(r[m] / (1000 if r.feature == "tok_out" else 1)) for m in MODELS)
        f.write(f"{r.label}{' (k)' if r.feature == 'tok_out' else ''} & {vals} & {int(r['rank'])}/15 \\\\\n")
print(PF[["label", "rank", "p"]].to_string())

# ------------------------------------------------------------------ 6. prep effect with both legs
P = V1.merge(PR, on=["match", "team", "model", "opp"], suffixes=("_v1", "_prep")) if False else None
v1k = V1.assign(key=V1.fixture + "|" + V1.leg + "|" + V1.team.astype(str)); prk = PR.assign(key=PR.fixture + "|" + PR.leg + "|" + PR.team.astype(str))
PP = v1k.merge(prk, on=["key", "model", "opp"], suffixes=("_v1", "_prep")); PP = PP[PP.model != "baseline"]
PP["d"] = PP.xgd_prep - PP.xgd_v1
put("ppN", len(PP))
for lab in ["Anthropic", "OpenAI", "Moonshot"]:
    g = PP[PP.model.map(LAB) == lab].d
    bb = [g.sample(len(g), replace=True, random_state=int(RNG.integers(1e9))).mean() for _ in range(4000)]
    k = {"Anthropic": "Ant", "OpenAI": "Oai", "Moonshot": "Moon"}[lab]
    put(f"pp{k}D", f"{g.mean():+.2f}"); put(f"pp{k}Lo", f"{np.percentile(bb, 2.5):+.2f}"); put(f"pp{k}Hi", f"{np.percentile(bb, 97.5):+.2f}"); put(f"pp{k}N", len(g))
# absolute effect: xG rating (anchored to the baseline) v1 vs prep, both legs, bootstrap over fixtures
xa1, xp1 = xg_rating(V1), xg_rating(PR)
put("absVOne", f"{xa1.mean():+.2f}"); put("absPrep", f"{xp1.mean():+.2f}")
diffs = []
fx = V1.fixture.unique()
for _ in range(2000):
    pick = RNG.choice(fx, len(fx))
    diffs.append(xg_rating(pd.concat([PR[PR.fixture == f] for f in pick])).mean() - xg_rating(pd.concat([V1[V1.fixture == f] for f in pick])).mean())
put("absDLo", f"{np.percentile(diffs, 2.5):+.2f}"); put("absDHi", f"{np.percentile(diffs, 97.5):+.2f}"); put("absPpos", f"{100 * np.mean(np.array(diffs) > 0):.0f}")
# final ratings with 95% CIs (both legs) for the leaderboard
lbrows = []
for var, D in [("v1", V1), ("prep", PR)]:
    base = xg_rating(D); fx = D.fixture.unique(); bs = []
    for _ in range(2000):
        pick = RNG.choice(fx, len(fx)); bs.append(xg_rating(pd.concat([D[D.fixture == f] for f in pick])).values)
    bs = np.array(bs)
    for k, m in enumerate(MODELS):
        g = D[D.model == m]
        lbrows.append(dict(variant=var, model=m, display=DISPLAY[m], lab=LAB[m], games=len(g), W=int((g.gf > g.ga).sum()), D=int((g.gf == g.ga).sum()), L=int((g.gf < g.ga).sum()),
                           gd=int(g.gd.sum()), xgr=base[m], lo=np.percentile(bs[:, k], 2.5), hi=np.percentile(bs[:, k], 97.5)))
LBR = pd.DataFrame(lbrows); LBR.to_csv(f"{OUT}/leaderboard_both_legs.csv", index=False)
with open(f"{ROOT}/paper/leaderboard2_table.tex", "w") as f:
    a = LBR[LBR.variant == "v1"].set_index("model"); b = LBR[LBR.variant == "prep"].set_index("model")
    rk = RK[RK.variant == "prep"].set_index("model")
    for k, m in enumerate(b.sort_values("xgr", ascending=False).index):
        f.write(f"{k + 1} & {DISPLAY[m]} & {LAB[m]} & {b.loc[m].xgr:+.2f} [{b.loc[m].lo:+.2f}, {b.loc[m].hi:+.2f}] & {100 * rk.loc[m].p_rank1:.0f}\\% & "
                f"{a.loc[m].xgr:+.2f} [{a.loc[m].lo:+.2f}, {a.loc[m].hi:+.2f}] & {b.loc[m].W}-{b.loc[m].D}-{b.loc[m].L} & {a.loc[m].W}-{a.loc[m].D}-{a.loc[m].L} \\\\\n")
put("nGamesPerModel", int(LBR[LBR.variant == "v1"].games.iloc[0])); put("nMatchesTotal", ALL.match.nunique())
with open(f"{ROOT}/paper/numbers_rigor.tex", "w") as f:
    for k, v in num.items():
        f.write(f"\\newcommand{{\\{k}}}{{{v}}}\n")
for k, v in num.items(): print(k, v)
