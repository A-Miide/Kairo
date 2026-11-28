#!/usr/bin/env python3
"""Words one engine heard and the other did not, over the same audio, for the engine acceptance sets.

Neither transcript is the truth, so the count is two-sided: `only A` are words the standard engine has and the candidate lacks
(the candidate's drops, plus the standard engine's inventions), `only B` the reverse. A candidate that drops words shows more
in `only A` than in `only B`; runs of four or more are the chunks a listener would notice.

  python3 -I scripts/eval/dropped_words.py <dir of candidate <fixture>.engine.json> [more dirs...]
"""
import difflib, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def words(inputs, lo, hi):
    out = []
    for i in inputs:
        if i.get("isFinal") and lo <= i["audioMs"] <= hi:
            out += re.findall(r"[a-z0-9']+", i["text"].lower())
    return out


def compare(a, b):
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    only_a, only_b, runs_a, runs_b = 0, 0, 0, 0
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag in ("delete", "replace"):
            only_a += i2 - i1
            runs_a += (i2 - i1) >= 4
        if tag in ("insert", "replace"):
            only_b += j2 - j1
            runs_b += (j2 - j1) >= 4
    return only_a, only_b, runs_a, runs_b


def main(dirs):
    manifest = json.loads((ROOT / "eval/acceptance/manifest.json").read_text())
    tot = [0, 0, 0, 0, 0]
    print(f"{'set':34} {'words':>6} {'only A':>7} {'only B':>7} {'runs>=4 A':>10} {'runs>=4 B':>10}")
    for s in manifest["sets"]:
        cand = next((Path(d) / f"{s['fixture']}.engine.json" for d in dirs if (Path(d) / f"{s['fixture']}.engine.json").exists()), None)
        base = ROOT / "parity/offline" / f"{s['baseline']}.json"
        if not cand or not base.exists():
            continue
        c = json.loads(cand.read_text())["inputs"]
        lo, hi = min(i["audioMs"] for i in c), max(i["audioMs"] for i in c)
        a, b = words(json.loads(base.read_text())["inputs"], lo, hi), words(c, lo, hi)
        r = compare(a, b)
        print(f"{s['name']:34} {len(a):6} {r[0]:7} {r[1]:7} {r[2]:10} {r[3]:10}")
        tot = [tot[0] + len(a), tot[1] + r[0], tot[2] + r[1], tot[3] + r[2], tot[4] + r[3]]
    print(f"{'all':34} {tot[0]:6} {tot[1]:7} {tot[2]:7} {tot[3]:10} {tot[4]:10}")
    print("A = standard engine (baseline), B = candidate")


if __name__ == "__main__":
    main(sys.argv[1:] or [ROOT / "eval/acceptance"])
