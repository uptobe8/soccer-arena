#!/usr/bin/env python3
"""Paired comparison: Soccer Arena v1 (start from the baseline) vs the prep variant (3-minute scrimmage vs the baseline first).
Same pairings, sides and seeds, so every team-match has a twin. Writes data_prep/paired.csv, paper/figs/prep.pdf and
paper/numbers_prep.tex."""
import json, glob, os, math
import numpy as np, pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from scipy import stats

ROOT = (os.environ.get("SOCCERARENA_ROOT") or os.environ.get("FIFABENCH_ROOT")) or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # bench/ (results/, recordings/, prep/, data/, paper/)
RNG = np.random.default_rng(11)
DISPLAY = {"opus-5.5": "Claude Opus 5.5", "sonnet-5.5": "Claude Sonnet 5.5", "gpt-6.2-astra": "GPT-6.2 Astra", "gpt-6.2-sol": "GPT-6.2 Sol",
           "kimi-k3.1-pro": "Kimi K3.1 Pro", "kimi-k3": "Kimi K3", "baseline": "Static baseline"}
LAB_COLOR = {"opus-5.5": "#d97757", "sonnet-5.5": "#d97757", "gpt-6.2-astra": "#10a37f", "gpt-6.2-sol": "#10a37f", "kimi-k3.1-pro": "#4b6bfb", "kimi-k3": "#4b6bfb"}

a = pd.read_csv(f"{ROOT}/data/team_matches.csv"); a = a[a.kind != "control"]
b = pd.read_csv(f"{ROOT}/data_prep/team_matches.csv")
b["match"] = b.match.str.replace(r"^pb_", "b_", regex=True).str.replace(r"^p_", "", regex=True)
for d in (a, b):
    # the static baseline never reads a digest: its xG is the opponent's xG against
    for i, r in d[d.model == "baseline"].iterrows():
        o = d[(d.match == r.match) & (d.team != r.team)].iloc[0]
        d.loc[i, "xg"], d.loc[i, "xga"] = o.xga, o.xg
    d["xgd"] = d.xg - d.xga; d["gd"] = d.gf - d.ga
P = a.merge(b, on=["match", "team", "model", "opp"], suffixes=("_v1", "_prep"))
P = P[P.model != "baseline"].copy()
P["d_xgd"] = P.xgd_prep - P.xgd_v1; P["d_pts"] = P.pts_prep - P.pts_v1; P["d_gd"] = P.gd_prep - P.gd_v1
P.to_csv(f"{ROOT}/data_prep/paired.csv", index=False)

# early-match effect: xGD per 10 min in the first 30 match minutes (when v1 teams still play the baseline brain)
def early(path, prefix=""):
    W = pd.read_csv(path); W["match"] = W.match.str.replace(r"^pb_", "b_", regex=True).str.replace(r"^p_", "", regex=True)
    W = W[(W.model != "baseline") & (W.clock <= 30)]
    return W.groupby(["match", "model"]).apply(lambda x: 600 * (x.xg - x.xga).sum() / max(1, x.play_s.sum()), include_groups=False).rename("early")
E = pd.concat([early(f"{ROOT}/data/windows.csv").rename("early_v1"), early(f"{ROOT}/data_prep/windows.csv").rename("early_prep")], axis=1).dropna()
E["d"] = E.early_prep - E.early_v1

# scrimmage facts
pr = [json.load(open(p)) for p in glob.glob(f"{ROOT}/prep/results/p*_*.prep?.json")]
PR = pd.DataFrame(pr)
inv = {"claude/claude-opus-5-5": "opus-5.5", "claude/claude-sonnet-5-5": "sonnet-5.5", "codex/gpt-6.2-astra": "gpt-6.2-astra", "codex/gpt-6.2-sol": "gpt-6.2-sol",
       "openrouter/moonshotai/kimi-k3.1-pro": "kimi-k3.1-pro", "self-hosted/kimi-k3": "kimi-k3"}
PR["m"] = PR.model.map(inv)
PR["prep_versions"] = PR.liveVersion.fillna(1) - 1
PR["prep_gd"] = PR.apply(lambda r: r.score[r.team] - r.score[1 - r.team], axis=1)

per = P.groupby("model").agg(n=("d_xgd", "size"), xgd_v1=("xgd_v1", "mean"), xgd_prep=("xgd_prep", "mean"), d_xgd=("d_xgd", "mean"),
                             pts_v1=("pts_v1", "mean"), pts_prep=("pts_prep", "mean"), dep_v1=("deployed_v1", "mean"), dep_prep=("deployed_prep", "mean"))
per["prep_versions"] = PR.groupby("m").prep_versions.mean()
per.to_csv(f"{ROOT}/data_prep/per_model.csv")
print(per.round(2))

w = stats.wilcoxon(P.d_xgd) if (P.d_xgd != 0).any() else None
boot = [P.d_xgd.sample(len(P), replace=True, random_state=int(RNG.integers(1e9))).mean() for _ in range(2000)]
ew = stats.wilcoxon(E.d) if len(E) and (E.d != 0).any() else None
print("paired d_xgd mean", P.d_xgd.mean(), "CI", np.percentile(boot, [5, 95]), "wilcoxon p", w.pvalue if w else None)
print("early d", E.d.mean(), "p", ew.pvalue if ew else None, "n", len(E))
print("pts", P.pts_v1.mean(), "->", P.pts_prep.mean(), " goals/match", (a.gf.sum()) / a.match.nunique(), "->", b.gf.sum() / b.match.nunique())

# figure: per-model xGD per match, v1 vs prep
order = per.sort_values("xgd_prep", ascending=False).index.tolist()
plt.rcParams.update({"font.size": 9, "axes.spines.top": False, "axes.spines.right": False, "font.family": "serif"})
fig, ax = plt.subplots(figsize=(5.4, 2.6))
y = np.arange(len(order))[::-1]
for yy, m in zip(y, order):
    r = per.loc[m]; c = LAB_COLOR[m]
    ax.annotate("", xy=(r.xgd_prep, yy), xytext=(r.xgd_v1, yy), arrowprops=dict(arrowstyle="->", color=c, lw=1.6))
    ax.plot(r.xgd_v1, yy, "o", mfc="white", mec=c, ms=6); ax.plot(r.xgd_prep, yy, "o", color=c, ms=6)
ax.axvline(0, color="#999", lw=.8, ls=":")
ax.set_yticks(y, [DISPLAY[m] for m in order]); ax.set_xlabel("xG difference per match: v1 (open) → with 3-min prep (filled)")
fig.tight_layout(); fig.savefig(f"{ROOT}/paper/figs/prep.pdf"); plt.close(fig)

num = {
    "prepN": len(P), "prepDxgd": f"{P.d_xgd.mean():+.2f}", "prepDxgdLo": f"{np.percentile(boot, 5):+.2f}", "prepDxgdHi": f"{np.percentile(boot, 95):+.2f}",
    "prepWilcoxP": f"{w.pvalue:.2f}" if w else "--", "prepPosShare": f"{100 * (P.d_xgd > 0).mean():.0f}",
    "prepPtsVone": f"{P.pts_v1.mean():.2f}", "prepPtsPrep": f"{P.pts_prep.mean():.2f}",
    "prepEarlyD": f"{E.d.mean():+.2f}", "prepEarlyP": f"{ew.pvalue:.2f}" if ew else "--", "prepEarlyN": len(E),
    "prepEarlyVone": f"{E.early_v1.mean():+.2f}", "prepEarlyPrep": f"{E.early_prep.mean():+.2f}",
    "prepVersions": f"{PR.prep_versions.mean():.1f}", "prepDepVone": f"{P.deployed_v1.mean():.1f}", "prepDepPrep": f"{P.deployed_prep.mean():.1f}",
    "prepGoalsVone": f"{a.gf.sum() / a.match.nunique():.2f}", "prepGoalsPrep": f"{b.gf.sum() / b.match.nunique():.2f}",
}
blp = b[(b.opp == "baseline")]
num["prepBlW"] = int((blp.gf > blp.ga).sum()); num["prepBlD"] = int((blp.gf == blp.ga).sum()); num["prepBlL"] = int((blp.gf < blp.ga).sum())
num["prepBlXg"] = f"{blp.xg.mean():.2f}"; num["prepBlXga"] = f"{blp.xga.mean():.2f}"
for m in per.index:
    k = {"opus-5.5": "Opus", "sonnet-5.5": "Sonnet", "gpt-6.2-astra": "Astra", "gpt-6.2-sol": "Sol", "kimi-k3.1-pro": "KimiPro", "kimi-k3": "KimiK"}[m]
    num[f"prepD{k}"] = f"{per.loc[m].d_xgd:+.2f}"
la = pd.read_csv(f"{ROOT}/data/leaderboard.csv").set_index("model"); lb = pd.read_csv(f"{ROOT}/data_prep/leaderboard.csv").set_index("model")
num["xgrMeanVone"] = f"{la.drop('baseline').xgr.mean():+.2f}"; num["xgrMeanPrep"] = f"{lb.drop('baseline').xgr.mean():+.2f}"
bla = a[a.opp == "baseline"]; num["vOneBlXgd"] = f"{(bla.xg - bla.xga).mean():+.2f}"; num["prepBlXgd"] = f"{(blp.xg - blp.xga).mean():+.2f}"
num["vOneBlW"] = int((bla.gf > bla.ga).sum()); num["vOneBlD"] = int((bla.gf == bla.ga).sum()); num["vOneBlL"] = int((bla.gf < bla.ga).sum())
LABS = {"opus-5.5": "Anthropic", "sonnet-5.5": "Anthropic", "gpt-6.2-astra": "OpenAI", "gpt-6.2-sol": "OpenAI", "kimi-k3.1-pro": "Moonshot", "kimi-k3": "Moonshot"}
P["lab"] = P.model.map(LABS)
for l, g in P.groupby("lab"):
    bb = [g.d_xgd.sample(len(g), replace=True, random_state=int(RNG.integers(1e9))).mean() for _ in range(2000)]
    k = {"Anthropic": "Ant", "OpenAI": "Oai", "Moonshot": "Moon"}[l]
    num[f"lab{k}D"] = f"{g.d_xgd.mean():+.2f}"; num[f"lab{k}Lo"] = f"{np.percentile(bb, 5):+.2f}"; num[f"lab{k}Hi"] = f"{np.percentile(bb, 95):+.2f}"
for m in lb.index:
    k = {"opus-5.5": "Opus", "sonnet-5.5": "Sonnet", "gpt-6.2-astra": "Astra", "gpt-6.2-sol": "Sol", "kimi-k3.1-pro": "KimiPro", "kimi-k3": "KimiK", "baseline": "Base"}[m]
    num[f"xgrPrep{k}"] = f"{lb.loc[m].xgr:+.2f}"; num[f"eloPrep{k}"] = f"{lb.loc[m].elo:.0f}"
with open(f"{ROOT}/paper/prep_table.tex", "w") as f:
    for m in lb.drop("baseline").sort_values("xgr", ascending=False).index:
        r = per.loc[m]
        f.write(f"{DISPLAY[m]} & {r.prep_versions:.1f} & {la.loc[m].xgr:+.2f} & {lb.loc[m].xgr:+.2f} [{lb.loc[m].xgr_lo:+.2f}, {lb.loc[m].xgr_hi:+.2f}] & {r.d_xgd:+.2f} & {la.loc[m].elo:.0f} & {lb.loc[m].elo:.0f} \\\\\n")
with open(f"{ROOT}/paper/numbers_prep.tex", "w") as f:
    for k, v in num.items():
        f.write(f"\\newcommand{{\\{k}}}{{{v}}}\n")
print("wrote data_prep/paired.csv, paper/figs/prep.pdf, paper/numbers_prep.tex")

# early (<= 30') vs late xGD rate per model, and how far the prepared brain moved from the baseline
import difflib
def phase_rates(path):
    W = pd.read_csv(path); W = W[W.model != "baseline"].copy(); W["ph"] = np.where(W.clock <= 30, "early", "late")
    return W.groupby(["model", "ph"]).apply(lambda x: 600 * (x.xg - x.xga).sum() / x.play_s.sum(), include_groups=False).unstack()
ea, eb = phase_rates(f"{ROOT}/data/windows.csv"), phase_rates(f"{ROOT}/data_prep/windows.csv")
base = open(f"{ROOT}/sim/shared/brains/baseline.js").read().splitlines()
simrows = []
for pth in glob.glob(f"{ROOT}/prep/results/p*_*.prep?.json"):
    r = json.load(open(pth)); bb = json.load(open(pth.replace(".json", ".brains.json"))); vs = bb[r["team"]]["versions"]
    simrows.append(dict(model=inv[r["model"]], sim=difflib.SequenceMatcher(None, base, vs[-1]["code"].splitlines(), autojunk=False).ratio()))
SIM = pd.DataFrame(simrows).groupby("model").sim.mean()
extra = {}
for m in per.index:
    k = {"opus-5.5": "Opus", "sonnet-5.5": "Sonnet", "gpt-6.2-astra": "Astra", "gpt-6.2-sol": "Sol", "kimi-k3.1-pro": "KimiPro", "kimi-k3": "KimiK"}[m]
    extra[f"earlyVone{k}"] = f"{ea.loc[m, 'early']:+.2f}"; extra[f"earlyPrep{k}"] = f"{eb.loc[m, 'early']:+.2f}"; extra[f"prepSim{k}"] = f"{SIM[m]:.2f}"
with open(f"{ROOT}/paper/numbers_prep.tex", "a") as f:
    for k, v in extra.items():
        f.write(f"\\newcommand{{\\{k}}}{{{v}}}\n")
