#!/usr/bin/env python3
"""Judge a speech engine against the standard one on the same stretches of sermon.

    scripts/eval/engine_acceptance.py <engine> [--dir DIR] [--explain]

<engine> names the candidate: for each set in eval/acceptance/manifest.json its transcript is DIR/<set transcript>.<engine>.json
(default DIR = parity/offline), in the offline format `replay` reads. The standard engine's transcript is the baseline.
Both go through the same detector (`replay --offline`) over the same
stretch of audio (the baseline is cut to what the candidate covers), and only the set's window is scored. A candidate passes a set when it
finds at least as many verses and sends no more wrong ones. Sets are tuned-on or held-out (manifest 'group'): every held-out set must pass,
and a failing tuned-on set is reported but does not block, since the standard engine was fitted to those; delay is checked against the budget in the manifest and reported
as a warning. Exit status 0 when every held-out set passes. --explain prints, for every miss and wrong send in a window, what the candidate and the
baseline heard there, so the stage that lost it (the model, the engine's policy, or the detector) can be named. Fix the stage, for every set,
never for one clip.
"""
import json, os, re, shutil, subprocess, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OFFLINE = os.path.join(ROOT, 'parity', 'offline')
REPLAY = os.environ.get('REPLAY', os.path.join(ROOT, 'src-tauri', 'target', 'release', 'replay'))
STRETCH_SLACK_MS = 3000


def replay(name, sends_dir=None):
    env = dict(os.environ, SENDS_JSON=sends_dir) if sends_dir else None
    out = subprocess.run([REPLAY, name, '--offline', '--verbose'], capture_output=True, text=True, cwd=ROOT, timeout=900, env=env)
    return out.stdout + out.stderr


def window_score(text, lo, hi, marked):
    miss = wrong = 0
    for line in text.splitlines():
        m = re.match(r'\s+(missed|wrong)\s+([\d.]+)m\s', line)
        if m and lo <= float(m.group(2)) <= hi:
            if m.group(1) == 'missed':
                miss += 1
            else:
                wrong += 1
    return marked - miss, wrong


def window_items(text, lo, hi):
    """The misses and wrong sends in a window, as (kind, minute, reference)."""
    out = []
    for line in text.splitlines():
        m = re.match(r'\s+(missed|wrong)\s+([\d.]+)m\s+(.+?)(\s+\(.*)?$', line)
        if m and lo <= float(m.group(2)) <= hi:
            out.append((m.group(1), float(m.group(2)), m.group(3).strip()))
    return out


def heard(path, minute, before=0.15, after=0.25):
    """What an engine's transcript says around a minute of the sermon (finished lines only)."""
    d = json.load(open(path))
    return ' | '.join(i['text'] for i in d['inputs'] if i.get('isFinal') and minute - before <= i['audioMs'] / 60000 <= minute + after)[:320]


def same_stretch(baseline, candidate):
    """The baseline's transcript cut to the audio the candidate's covers. The detector remembers what it has heard (the passage
    announced, the chapter being read), so a candidate transcribed from the middle of a sermon is judged against a baseline that
    starts there too, never one that has heard the whole sermon."""
    d = json.load(open(os.path.join(OFFLINE, baseline + '.json')))
    times = [x['audioMs'] for x in json.load(open(candidate))['inputs']]
    # a few seconds' slack: the two engines put out their first and last words at slightly different moments
    keep = [x for x in d['inputs'] if min(times) - STRETCH_SLACK_MS <= x['audioMs'] <= max(times) + STRETCH_SLACK_MS]
    # a cue is an utterance, named by its place in the cue list: renumber from the first one kept
    first, last = min(x['cue'] for x in keep), max(x['cue'] for x in keep)
    d['inputs'] = [dict(x, cue=x['cue'] - first) for x in keep]
    d['cues'] = d['cues'][first:last + 1]
    return d


def paired_delays(fixture, base_sends, cand_sends, lo, hi):
    """For each verse of the answer key in the window that BOTH engines put on screen: how long after it was said each did.
    {kind: (candidate median s, baseline median s, how many verses)}. Only verses both found are compared: an engine that also finds
    late the verses the other missed would otherwise look slower."""
    fx = json.load(open(os.path.join(ROOT, 'eval', 'fixtures', fixture + '.json')))

    def first(sends, ref, after):
        c = [x['atMs'] for x in sends if ref in x['verses'] and x['atMs'] >= after - 5000]
        return min(c) if c else None

    by_kind = {}
    for g in fx['groundTruth']:
        t = g.get('startMs', 0)
        if not lo * 60000 <= t <= hi * 60000:
            continue
        ref = f"{g['book']} {g['chapter']}:{g.get('verse') or g.get('verseStart')}"
        b, c = first(base_sends, ref, t), first(cand_sends, ref, t)
        if b is not None and c is not None:
            by_kind.setdefault(g.get('kind', 'citation'), []).append(((c - t) / 1000, (b - t) / 1000))
    med = lambda xs: sorted(xs)[len(xs) // 2]
    return {k: (med([c for c, _ in v]), med([b for _, b in v]), len(v)) for k, v in by_kind.items()}


def delays(text):
    """Median seconds after the verse was said, by kind: {'citation': 2.6, 'quote': 4.0, ...}."""
    line = next((l for l in text.splitlines() if l.startswith('Rust delay after said:')), '')
    return {k: float(v) for k, v in re.findall(r'(citation|quote|paraphrase) ([\d.]+)s', line)}


def main(argv):
    if not argv or argv[0].startswith('-'):
        print(__doc__)
        return 2
    engine = argv[0]
    explain = '--explain' in argv
    src = os.path.abspath(argv[argv.index('--dir') + 1]) if '--dir' in argv else OFFLINE
    manifest = json.load(open(os.path.join(ROOT, 'eval', 'acceptance', 'manifest.json')))
    rules = manifest['rules']
    if not os.path.isfile(REPLAY):
        print(f'Build the replay tool first: (cd src-tauri && cargo build --release -p kairo-eval --bin replay). Looked for {REPLAY}')
        return 2
    ok_all = True
    advisory_fail = False
    print(f'{"set":32s} {"marked":>6s} | {"baseline found/wrong":>20s} | {"{} found/wrong".format(engine):>24s} | delay on verses both found (Nemotron, n) | result')
    slack = rules.get('delay_over_baseline_s', 2.0)
    for s in manifest['sets']:
        fixture = json.load(open(os.path.join(ROOT, 'eval', 'fixtures', s['fixture'] + '.json')))
        marked = sum(1 for g in fixture['groundTruth'] if s['from'] <= g.get('startMs', 0) / 60000 <= s['to'])
        cand_file = os.path.join(src, f"{s['fixture']}.{engine}.json")
        if not os.path.isfile(cand_file):
            print(f"{s['name']:32s} no transcript at {cand_file}")
            ok_all = False
            continue
        import tempfile
        sends = tempfile.mkdtemp()
        # replay finds the answer key by the part of the name before the first dot
        base_name = s['fixture'] + '.basewin'
        base_staged = os.path.join(OFFLINE, base_name + '.json')
        with open(base_staged, 'w') as out:
            json.dump(same_stretch(s['baseline'], cand_file), out)
        try:
            base_text = replay(base_name, sends)
        finally:
            os.remove(base_staged)
        base_found, base_wrong = window_score(base_text, s['from'], s['to'], marked)
        # the candidate sits beside the baseline, where replay looks for it
        staged = os.path.join(OFFLINE, os.path.basename(cand_file))
        copied = os.path.abspath(cand_file) != os.path.abspath(staged)
        if copied:
            shutil.copyfile(cand_file, staged)
        try:
            cand_text = replay(os.path.basename(cand_file)[:-5], sends)
        finally:
            if copied:
                os.remove(staged)
        found, wrong = window_score(cand_text, s['from'], s['to'], marked)
        paired = paired_delays(s['fixture'], json.load(open(os.path.join(sends, base_name + '.json'))), json.load(open(os.path.join(sends, os.path.basename(cand_file)[:-5] + '.json'))), s['from'], s['to'])
        late = [f'{k} {c:.1f}s vs {b:.1f}s over {n}' for k, (c, b, n) in paired.items() if c > b + slack]
        passed = found >= base_found and wrong <= base_wrong and not late
        if s.get('group') == 'tuned-on':
            advisory_fail |= not passed
        else:
            ok_all &= passed
        shown = '  '.join(f"{k[:3]} {c:.1f}s ({b:.1f}s, {n})" for k, (c, b, n) in sorted(paired.items())) or '-'
        verdict = 'PASS' if passed else ('FAIL (tuned-on, advisory)' if s.get('group') == 'tuned-on' else 'FAIL')
        why = f" (slower than the baseline by over {slack:.1f}s: " + '; '.join(late) + ')' if late else ''
        print(f"{s['name']:32s} {marked:6d} | {base_found:>10d} / {base_wrong:<7d} | {found:>13d} / {wrong:<8d} | {shown:30s} | {verdict}{why}")
        if explain:
            # under the set's own row, and naming it: items printed above the row were once read as the previous set's
            for kind, minute, ref in window_items(cand_text, s['from'], s['to']):
                print(f"    {s['name']}: {kind:6s} {minute:6.2f} min  {ref}")
                print(f"        {engine:10s}: {heard(cand_file, minute) or '(nothing heard)'}")
                print(f"        {'baseline':10s}: {heard(os.path.join(OFFLINE, s['baseline'] + '.json'), minute) or '(nothing heard)'}")
    print(('\nAll held-out sets pass' + (' (a tuned-on set did not: advisory only).' if advisory_fail else ', and so do the tuned-on sets.')) if ok_all else '\nNot every held-out set passes.')
    return 0 if ok_all else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
