#!/usr/bin/env python3
"""Where the time goes when a verse is quoted with no reference: for each quote of the answer keys, when its first words were
heard, when the words heard could be from that verse alone, and when it went up.

  DECISIONS_LOG=/tmp/sends.jsonl replay --offline <recordings>
  scripts/eval/quote_timing.py /tmp/sends.jsonl [-v]

"Enough" is the first moment a run of heard words is in that verse and no other (KJV and BSB, one run word for word, four words or
more): no detector could name the verse surely much sooner, and the time after it is Kairo's own. Prints references and times, and with
-v the words heard."""
import collections, json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BIBLES = os.path.join(ROOT, 'databases', 'bibles')
RUN = 4                             # words in a row that name a verse, when only one has them
BEFORE, AFTER = 12_000, 45_000      # around the key's time, which is that of the caption it falls in


def words(t):
    return re.findall(r"[a-z]+", t.lower().replace("'", '').replace('\u2019', ''))


def load_bibles():
    verses = collections.defaultdict(list)   # "John 3:16" -> [words of each version]
    kjv = json.load(open(os.path.join(BIBLES, 'kjv.json'), encoding='utf-8-sig'))
    for b in kjv:
        for c, chapter in enumerate(b['chapters'], 1):
            for v, text in enumerate(chapter, 1):
                verses[f"{b['name']} {c}:{v}"].append(words(re.sub(r'\{[^}]*:[^}]*\}', '', text)))
    for v in json.load(open(os.path.join(BIBLES, 'translations', 'BSB.json'), encoding='utf-8-sig'))['verses']:
        verses[v['reference'].replace('Psalm ', 'Psalms ')].append(words(v['text']))
    return verses


def heard_words(run):
    """Every word with the moment it was first heard, by its place in the sentence: the live words change as more is heard."""
    out, first, last = [], {}, []
    for x in run['inputs']:
        ws = words(x['text'])
        for i in range(len(ws)):
            if i >= len(last) or ws[i] != last[i]:
                first[i] = x['audioMs']
        last = ws
        if x['isFinal']:
            out += [(first[i], w) for i, w in enumerate(ws)]
            first, last = {}, []
    return out


def main():
    verbose = '-v' in sys.argv
    sends = collections.defaultdict(list)
    for line in open(sys.argv[1]):
        d = json.loads(line)
        sends[d['recording']].append(d)
    verses = load_bibles()
    holds = collections.defaultdict(set)   # run of RUN words -> the verses with it
    for name, versions in verses.items():
        for ws in versions:
            for i in range(len(ws) - RUN + 1):
                holds[tuple(ws[i:i + RUN])].add(name)
    longer = lambda gram: {n for n in holds[gram[:RUN]] if any(gram == tuple(ws[i:i + len(gram)]) for ws in verses[n] for i in range(len(ws) - len(gram) + 1))}
    rows = []
    for rec, ds in sends.items():
        sermon = rec.split('.')[0]   # "enough-is-enough.live-...": another transcription of it
        run = json.load(open(os.path.join(ROOT, 'parity', 'offline', rec + '.json')))
        key = json.load(open(os.path.join(ROOT, 'eval', 'fixtures', sermon + '.json')))
        heard = heard_words(run)
        for g in key.get('groundTruth', []):
            if g.get('kind') != 'quote' or not g.get('verse'):
                continue
            name = f"{g['book']} {g['chapter']}:{g['verse']}".replace('Psalm ', 'Psalms ')
            if name not in verses:
                continue
            near = [(t, w) for t, w in heard if g['startMs'] - BEFORE <= t <= g['startMs'] + AFTER]
            first = enough = None
            n = 0
            for i in range(len(near)):
                for size in range(RUN, 9):
                    if i + 1 < size:
                        break
                    gram = tuple(w for _, w in near[i + 1 - size:i + 1])
                    if gram[:RUN] not in holds:
                        continue
                    who = longer(gram)
                    if name in who:
                        first = near[i + 1 - size][0] if first is None else first
                        if len(who) == 1:
                            enough, n = near[i][0], size
                            break
                if enough is not None:
                    break
            mine = [d for d in ds if name in d['verses'] and abs(d['t'] - g['startMs']) <= 60_000]
            sent = min((d for d in mine if d['target'] == 'Screen'), key=lambda d: d['t'], default=None)
            offered = min((d['t'] for d in mine if d['target'] == 'Suggestions'), default=None)
            rows.append(dict(rec=rec, name=name, key=g['startMs'], first=first, enough=enough, size=n, sent=sent and sent['t'], method=sent and sent['method'], offered=offered,
                             said=' '.join(w for t, w in near if (first or 0) <= t <= (sent['t'] if sent else (first or 0) + 15000))))
    got = [r for r in rows if r['sent'] and r['enough'] is not None]
    pct = lambda xs, q: sorted(xs)[min(len(xs) - 1, int(len(xs) * q))] / 1000 if xs else 0
    line = lambda label, xs: print(f"{label:<46} median {pct(xs, .5):5.1f} s   90th {pct(xs, .9):5.1f} s   ({len(xs)})")
    print(f"{len(rows)} quotes; {sum(1 for r in rows if r['sent'])} went up; {len(got)} of those said four words in a row that are only that verse's")
    line('first words heard -> on screen', [r['sent'] - r['first'] for r in got])
    line('  first words heard -> enough words heard', [r['enough'] - r['first'] for r in got])
    line('  enough words heard -> on screen', [r['sent'] - r['enough'] for r in got])
    print('on screen before enough was heard:', sum(1 for r in got if r['sent'] < r['enough']))
    late = [r for r in got if r['sent'] - r['enough'] > 1000]
    print(f"held more than 1 s after enough: {len(late)}, by method: {dict(collections.Counter(r['method'] for r in late))}")
    never = [r for r in rows if not r['sent']]
    print(f"never went up: {len(never)}, of which enough was heard for {sum(1 for r in never if r['enough'] is not None)}")
    if verbose:
        for r in sorted(late, key=lambda r: r['enough'] - r['sent']) + [r for r in never if r['enough'] is not None]:
            wait = f"{(r['sent'] - r['enough']) / 1000:5.1f} s" if r['sent'] else 'never  '
            print(f"  {wait} {r['name']:<20} {r['method'] or '-':<16} {r['rec'][:34]:<34} at {(r['enough']) / 1000:.1f}s offered {'-' if r['offered'] is None else round((r['offered'] - r['enough']) / 1000, 1)}  | {r['said'][:230]}")


main()
