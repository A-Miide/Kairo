#!/usr/bin/env python3
"""Replays the scripted scenarios (eval/scenarios) as Whisper would deliver them, and checks each one gets the result it has now.

    scripts/eval/whisper_style_scenarios.py [name ...]

Whisper hears a stretch at a time and only confirms a number once two passes agree on it (src-tauri/whisper-speech, StreamPolicy), so
in its live text a chapter or verse number shows one update later than the words around it. This rewrites every scenario's
interim text that way (a number, and what follows it in the same update, waits for an update that already has it), keeps the
finals, replays both versions through the detector, and reports every scenario whose result changed: found, wrong sends, offered.
Exit status 0 when none changed.
"""
import json, os, re, shutil, subprocess, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
GOLDEN = os.path.join(ROOT, 'parity', 'golden')
REPLAY = os.environ.get('REPLAY', os.path.join(ROOT, 'src-tauri', 'target', 'release', 'replay'))
NUMBER_WORDS = set('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred first second third fourth fifth'.split())


def is_number(word):
    w = re.sub(r"[^a-z0-9']", '', word.lower())
    return any(c.isdigit() for c in word) or w in NUMBER_WORDS


def hold_numbers(text, earlier):
    """`text` with its first unsettled number (and what follows it) cut off: a number is settled when the update before had it too."""
    words = text.split()
    prev = earlier.split()
    for i, w in enumerate(words):
        if is_number(w) and not (i < len(prev) and prev[i].lower() == w.lower()):
            return ' '.join(words[:i])
    return text


def whisper_style(golden):
    out = dict(golden)
    inputs, last = [], {}
    for item in golden['inputs']:
        item = dict(item)
        if not item['isFinal']:
            before = last.get(item['cue'], '')
            last[item['cue']] = item['text']
            held = hold_numbers(item['text'], before)
            if not held:
                continue
            item['text'] = held
        inputs.append(item)
    out['inputs'] = inputs
    return out


def run(name):
    o = subprocess.run([REPLAY, name], capture_output=True, text=True, cwd=ROOT, timeout=300).stdout
    m = re.search(r'Rust: found (\d+)/(\d+) .*?\((\d+) wrong of (\d+) sent\), missed but offered (\d+)/(\d+)', o)
    return tuple(int(x) for x in m.groups()) if m else None


def main(names):
    if not os.path.isfile(REPLAY):
        print(f'Build the replay tool first: (cd src-tauri && cargo build --release -p kairo-eval --bin replay). Looked for {REPLAY}')
        return 2
    names = names or sorted(f[:-5] for f in os.listdir(GOLDEN) if f.startswith('scn-') and f.endswith('.json') and '.' not in f[:-5])
    changed = 0
    for n in names:
        golden = json.load(open(os.path.join(GOLDEN, n + '.json')))
        staged = os.path.join(GOLDEN, f'{n}.whisper.json')
        json.dump(whisper_style(golden), open(staged, 'w'))
        try:
            before, after = run(n), run(f'{n}.whisper')
        finally:
            os.remove(staged)
        if before != after:
            changed += 1
            print(f'CHANGED {n}: found/total/wrong/sent/offered {before} -> {after}')
    print(f'{len(names)} scenarios, {changed} changed' + ('' if changed else ': every one gets the result it has now'))
    return 1 if changed else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
