#!/usr/bin/env python3
"""Builds app/src/data/benchmarks.json from the raw benchmark logs in docs/benchmarks/raw.

The Performance page computes every figure from this file, so its numbers always come from a committed raw run.
Usage: python3 script/bench-data.py
"""
import json, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SETS = {
    "fast": "docs/benchmarks/raw/2026-11-30T19-41-24Z/runs.json",
    "first": "docs/benchmarks/raw/2026-11-30T19-23-21Z/runs.json",
    # 5 orders in flight at once. "Order confirmed → filled" is left out: the solver often filled an order
    # before the benchmark's own receipt poll saw it opened, which gives negative times (see the report).
    "burst": "docs/benchmarks/raw/2026-12-02T20-13-04Z/runs.json",
}
NO_OPEN_TO_FILL = {"burst"}


def d(a, b):
    return b - a if a is not None and b is not None else None


out = {}
for name, path in SETS.items():
    raw = json.load(open(os.path.join(ROOT, path)))
    runs = []
    for r in raw["runs"]:
        if not r.get("ok"):
            continue
        g = r.get
        runs.append({
            "i": r["i"],
            "fillToRepaid": d(g("fillConfirmedAt"), g("settleSeenAt")),
            "fillToRequest": d(g("fillConfirmedAt"), g("reactSeenAt")),
            "requestToRepaid": d(g("reactSeenAt"), g("settleSeenAt")),
            "openToFill": None if name in NO_OPEN_TO_FILL else d(g("openConfirmedAt"), g("fillConfirmedAt")),
            "whole": d(g("openSentAt"), g("settleSeenAt")),
            # Whole seconds between the fill block on Unichain and the repayment block on Base (block timestamps).
            "blockGap": d(g("fillBlockTs"), g("settleBlockTs")),
            "openTx": r["openTx"],
            "fillTx": r["fillTx"],
            "reactTx": g("reactTx"),
            "settleTx": r["settleTx"],
        })
    out[name] = {"source": path, "opened": len(raw["runs"]), "meta": raw.get("meta", {}), "runs": runs}

dest = os.path.join(ROOT, "app/src/data/benchmarks.json")
json.dump(out, open(dest, "w"), indent=1)
open(dest, "a").write("\n")
print("wrote", dest, {k: len(v["runs"]) for k, v in out.items()})
