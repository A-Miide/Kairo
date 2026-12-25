#!/usr/bin/env python3
"""Fits the evidence judge (kairo-detect engine/judge.rs) on recorded sermons.

  JUDGE_LOG=log.jsonl replay --judge watch <tuning recordings>
  scripts/eval/fit_judge.py log.jsonl eval/judge/judge.json [--screen 0.9] [--offer 0.5]
  replay --judge eval/judge/judge.json <recordings>

Small decision trees added up (gradient boosting). Needs numpy. Refuses held-out recordings
(docs/DETECTOR_FOUNDATIONS.md): they may be scored, never fitted. Prints how the judge does on each tuning sermon
when fitted on the others, all transcriptions of a sermon together.
"""
import argparse
import json
from collections import Counter
from multiprocessing import get_context

import numpy as np

HELD_OUT = {
    "oyedepo-meditation", "shiloh2025-love-mystery", "church-service-3", "church-service-4", "yt-evans-distract",
    "yt-begg-compassion", "yt-adeboye-holy-ghost-oct2026", "yt-baucham-forgiveness", "yt-iren-prevailing-prayer", "scripture-mix",
}
SAME_MOMENT_MS = 30_000
TREES, STEP, DEPTH = 45, 0.15, 3
STEADY = 3.0  # keeps a branch with few examples near zero
FEWEST = 8.0  # moments a question needs before it is asked
CUTS = np.linspace(0.05, 0.95, 12)


def sermon(recording):
    return recording.split(".")[0]


def load(path):
    rows = [json.loads(line) for line in open(path)]
    held_out = sorted({r["recording"] for r in rows if sermon(r["recording"]) in HELD_OUT})
    if held_out:
        raise SystemExit(f"held out, never fitted: {', '.join(held_out)}")
    return [r for r in rows if r["label"] != "neither" and not r["alreadyUp"]]


def moment(r):
    return r["recording"], r["verse"], r["t"] // SAME_MOMENT_MS


class Examples:
    def __init__(self, rows):
        self.names = sorted(rows[0]["evidence"])
        self.x = np.array([[r["evidence"][k] for k in self.names] for r in rows], np.float32)
        self.right = np.array([r["label"] == "right" for r in rows], float)
        # The same verse weighed again and again in one moment is one example, shared between its sightings.
        sightings = Counter(map(moment, rows))
        self.weight = np.array([1 / sightings[moment(r)] for r in rows])
        self.cuts = [np.unique(np.quantile(self.x[:, j], CUTS)) for j in range(len(self.names))]


def grow(ex, keep, slope, curve, depth):
    """A tree as (value, None) or (value, (evidence, at most, yes, no))."""
    g, h = slope[keep].sum(), curve[keep].sum()
    value = STEP * g / (h + STEADY)
    if depth == 0 or ex.weight[keep].sum() < FEWEST:
        return value, None
    best, gain = None, 1e-3
    for j, cuts in enumerate(ex.cuts):
        for cut in cuts:
            yes = keep & (ex.x[:, j] <= cut)
            gy, hy = slope[yes].sum(), curve[yes].sum()
            if hy < 0.5 or h - hy < 0.5:
                continue
            better = gy**2 / (hy + STEADY) + (g - gy) ** 2 / (h - hy + STEADY) - g**2 / (h + STEADY)
            if better > gain:
                best, gain = (j, cut, yes), better
    if best is None:
        return value, None
    j, cut, yes = best
    return value, (j, cut, grow(ex, yes, slope, curve, depth - 1), grow(ex, keep & ~yes, slope, curve, depth - 1))


def answer(tree, x):
    value, ask = tree
    if ask is None:
        return np.full(len(x), value)
    j, cut, yes, no = ask
    return np.where(x[:, j] <= cut, answer(yes, x), answer(no, x))


def fit(ex, keep):
    total, trees = np.zeros(len(ex.x)), []
    for _ in range(TREES):
        p = 1 / (1 + np.exp(-total))
        trees.append(grow(ex, keep, ex.weight * (ex.right - p), ex.weight * p * (1 - p), DEPTH))
        total += answer(trees[-1], ex.x)
    return trees, 1 / (1 + np.exp(-total))


def left_out(job):
    ex, out = job
    return fit(ex, ~out)[1][out]


def as_json(ex, tree):
    value, ask = tree
    if ask is None:
        return {"value": float(value)}
    j, cut, yes, no = ask
    return {"value": float(value), "ask": {"evidence": ex.names[j], "at_most": float(cut), "yes": as_json(ex, yes), "no": as_json(ex, no)}}


def main():
    args = argparse.ArgumentParser()
    args.add_argument("log")
    args.add_argument("out")
    args.add_argument("--screen", type=float, default=0.9)
    args.add_argument("--offer", type=float, default=0.5)
    args = args.parse_args()
    rows = load(args.log)
    ex = Examples(rows)
    of = np.array([sermon(r["recording"]) for r in rows])
    p = np.zeros(len(rows))
    folds = [of == s for s in sorted(set(of))]
    with get_context("fork").Pool(4) as pool:
        for out, ps in zip(folds, pool.imap(left_out, [(ex, out) for out in folds])):
            p[out] = ps
    print(f"{len(rows)} sightings, {len(folds)} sermons. Each sermon judged by a fit on the others:\n  bar   right  wrong")
    for bar in (0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95):
        up = Counter(label for _, label in {(moment(r), r["label"]) for r, sure in zip(rows, p) if sure >= bar})
        print(f"  {bar:.2f}  {up['right']:5d}  {up['wrong']:5d}")
    trees, _ = fit(ex, np.ones(len(rows), bool))
    with open(args.out, "w") as f:
        json.dump({"screen": args.screen, "offer": args.offer, "trees": [as_json(ex, t) for t in trees]}, f, indent=1)


if __name__ == "__main__":
    main()
