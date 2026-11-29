"""A live run of the app, as the detector heard it, saved for the scored replay (`replay --offline <name>`).

The run's speech (every interim and final the server got from the speech engine) is written to
parity/offline/<sermon>.<label>.json on the sermon's audio clock, so it is scored against eval/fixtures/<sermon>.json.

From the app's debug log, between two clock times (ms), the audio starting at a known clock time:
    python3 -I scripts/eval/live_run_to_offline.py log <debug.log> <from_ms> <to_ms> <audio_start_ms> <sermon> <label>
From a saved cut ("<ms> <F|I> <text>" per line, as tests/dev_build_24nov/*.txt), aligned on a phrase:
    python3 -I scripts/eval/live_run_to_offline.py cut <file.txt> <sermon> <label> "<phrase>" <phrase_at_ms>
"phrase" is words first heard at <phrase_at_ms> on the sermon's clock, e.g. "eighty two" 12000 for the identity clip.
"""
import json, sys, os

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def from_log(path, frm, to):
    out = []
    for line in open(path, encoding="utf-8"):
        if '"server:interim"' not in line and '"server:transcript"' not in line:
            continue
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if not frm <= e["t"] <= to:
            continue
        d = e["data"]
        final = e["event"] == "server:transcript"
        out.append((e["t"], final, bool(d.get("speechFinal", final)), bool(d.get("continues", False)), d.get("text", "")))
    return out


def from_cut(path):
    out = []
    for line in open(path, encoding="utf-8"):
        parts = line.rstrip("\n").split(" ", 2)
        if len(parts) < 2 or not parts[0].lstrip("-").isdigit():
            continue
        final = parts[1] == "F"
        out.append((int(parts[0]), final, final, False, parts[2] if len(parts) > 2 else ""))
    return out


def write(events, start_ms, sermon, label):
    inputs, cues = [], []
    for t, final, speech_final, continues, text in events:
        ms = t - start_ms
        if ms < 0:
            continue
        inputs.append({"audioMs": ms, "t": ms, "text": text, "isFinal": final, "speechFinal": speech_final, "continues": continues, "cue": len(cues)})
        if final and text.strip():
            cues.append({"audioMs": ms, "text": text})
    name = f"{sermon}.{label}"
    doc = {"cues": cues, "inputs": inputs, "decoding": "live", "kind": "offline", "offline": True, "model": "live-app",
           "source": name, "interpretation": [], "skips": [], "stable": [], "unstable": []}
    dest = os.path.join(ROOT, "parity", "offline", f"{name}.json")
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=1)
    print(f"{name}: {len(inputs)} inputs, {len(cues)} finals, {inputs[-1]['audioMs'] / 60000:.1f} min" if inputs else f"{name}: empty")


def main(a):
    if a[0] == "log":
        path, frm, to, start, sermon, label = a[1], int(a[2]), int(a[3]), int(a[4]), a[5], a[6]
        write(from_log(path, frm, to), start, sermon, label)
    elif a[0] == "cut":
        path, sermon, label, phrase, at = a[1], a[2], a[3], a[4].lower(), int(a[5])
        events = from_cut(path)
        first = next(t for t, _, _, _, text in events if phrase in text.lower())
        write(events, first - at, sermon, label)
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
