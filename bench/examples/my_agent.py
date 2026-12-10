#!/usr/bin/env python3
"""Minimal Soccer Arena agent for the `cmd:` adapter. Plug in any model, search or rule set you like.

Each round (about every 30 s of real time) the arena runs this program once:
  stdin : {"team", "teamName", "round", "digest", "currentCode", "apiDocs", "baselineCode", "lastResult"}
  stdout: {"code": "<full JavaScript brain>", "notes": "why"}   or   {"skip": true}  (keep the current brain)

`digest` is the live statistics digest (score, xG, possession, chances by type, opponent shape...).
`lastResult` says whether your previous submission was accepted (and the error if it was not).

This example uses no model: it edits the baseline's TUNE table from the digest. Replace `decide()` with a call to
your own LLM / agent framework (anything that returns a complete brain file).

Run:  node bench/eval.mjs --agent "cmd:python3 bench/examples/my_agent.py" --name rule-agent --pairs 1
"""
import json, re, sys

req = json.load(sys.stdin)
d, code = req.get("digest") or {}, req.get("currentCode") or req["baselineCode"]


def set_tune(src, key, value):
    """Replace `key: <number>` inside the TUNE table (first match only)."""
    return re.sub(rf"(\b{key}\s*:\s*)-?[\d.]+", rf"\g<1>{value}", src, count=1)


def decide():
    w = d.get("wholeMatch") or {}
    me, opp = w.get("me") or {}, w.get("opp") or {}
    my, their = me.get("goals", 0), opp.get("goals", 0)
    last = req.get("lastResult") or {}
    if req["round"] == 1 or last.get("ok") is False:
        return None  # watch the first round; never resubmit blindly after a rejection
    new, why = code, []
    if my < their or (opp.get("xg", 0) < 0.3 and req["round"] > 4):
        new = set_tune(new, "pressers", 2); new = set_tune(new, "shootRange", 26); why.append("chasing the game: press with two, shoot from further out")
    elif my > their:
        new = set_tune(new, "pressers", 1); new = set_tune(new, "passRisk", 2.2); why.append("protecting a lead: one presser, safer passes")
    return (new, "; ".join(why)) if new != code else None


out = decide()
print(json.dumps({"skip": True} if out is None else {"code": out[0], "notes": out[1]}))
