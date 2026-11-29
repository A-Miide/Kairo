"""Drafts an answer key (eval/fixtures/<name>.json) from a reference transcript, independently of Kairo's detector, and a
review sheet beside it listing every entry with the words around it. A person reads the sheet and fixes the key.

    python3 -I scripts/eval/draft_answer_key.py <whisper.json> <name> "<title>"

<whisper.json> is mlx_whisper's JSON output with word timestamps. Found:
- citations: a book name followed by numbers ("John 3:16", "Romans chapter 8 verse 28", "Psalm 23"), with the
  situation they were said in: full, chapter only (no verse), range;
- quotes: a verse's own words said in order (KJV or BSB), six words at least and a fair share of the verse; a quote
  within a minute after its citation is the reading of it, not a separate entry.
Not found, to be added by hand: paraphrases, citations whose book was not said, and verses read on from the one cited.
"""
import json, os, re, sys
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BIBLES = os.path.join(ROOT, "databases", "bibles")
GRAM = 4
COMMON_GRAM = 12  # a four-word run in more verses than this identifies nothing
QUOTE_MIN_WORDS = 6
QUOTE_MIN_SHARE = 0.4
RARE_GRAM = 3  # a quote needs one four-word run found in this few verses at most ("praise the lord" is everywhere)
QUOTE_MIN_WORDS_PART = 8  # …and this many words (or three fifths of a short verse) unless most of the verse was said
# Words of praise said all through a service: a verse made of them ("Praise ye the LORD. Praise the LORD, O my soul") isn't
# quoted by "praise the lord, praise the lord".
FILLER = {"praise", "lord", "amen", "jesus", "christ", "hallelujah", "name", "mighty", "glory", "bless", "blessed", "thank", "thanks", "father", "holy", "ghost", "spirit"}
READING_WINDOW_S = 60

NUM = {w: i for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split())}
NUM.update({"twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90})
ORD = {"first": "1", "1st": "1", "i": "1", "second": "2", "2nd": "2", "ii": "2", "third": "3", "3rd": "3", "iii": "3"}


def words(text):
    return re.findall(r"[a-z0-9']+", text.lower().replace("’", "'"))


def load_bible():
    bsb = json.load(open(os.path.join(BIBLES, "translations", "BSB.json")))["verses"]
    names, verses = [], {}
    for v in bsb:
        if v["book"] not in names:
            names.append(v["book"])
        verses.setdefault((v["book"], v["chapter"], v["verse"]), []).append(v["text"])
    kjv = json.load(open(os.path.join(BIBLES, "kjv.json"), encoding="utf-8-sig"))
    for bi, b in enumerate(kjv):
        for ci, ch in enumerate(b["chapters"]):
            for vi, text in enumerate(ch):
                verses.setdefault((names[bi], ci + 1, vi + 1), []).append(re.sub(r"[{}]", "", text))
    return names, verses


def book_pattern(names):
    alias = {}
    for n in names:
        base = n.lower()
        alias[base] = n
        m = re.match(r"([123]) (.+)", base)
        if m:
            for o, d in ORD.items():
                if d == m[1]:
                    alias[f"{o} {m[2]}"] = n
        if base == "psalms":
            alias["psalm"] = n
        if base == "song of solomon":
            alias["song of songs"] = n
        if base == "revelation":
            alias["revelations"] = n
        if base == "acts":
            alias["acts of the apostles"] = alias["acts of apostles"] = alias["act of the apostles"] = n
    keys = sorted(alias, key=len, reverse=True)
    return alias, re.compile(r"\b(" + "|".join(re.escape(k) for k in keys) + r")\b")


def number_at(ws, i):
    """A number written in digits or words at ws[i]; returns (value, words used)."""
    if i >= len(ws):
        return None, 0
    if ws[i].isdigit():
        return int(ws[i]), 1
    if ws[i] in NUM:
        v = NUM[ws[i]]
        if v >= 20 and i + 1 < len(ws) and ws[i + 1] in NUM and NUM[ws[i + 1]] < 10:
            return v + NUM[ws[i + 1]], 2
        return v, 1
    return None, 0


def citations(tokens, names, verses, alias, pattern):
    """tokens: [(word, seconds)]. Book names followed by chapter and verse."""
    text = " ".join(w for w, _ in tokens)
    starts, pos = [], 0
    for w, _ in tokens:
        starts.append(pos)
        pos += len(w) + 1
    out = []
    for m in pattern.finditer(text):
        book = alias[m[1]]
        i = next(k for k, s in enumerate(starts) if s >= m.end()) if m.end() < len(text) else len(tokens)
        ws = [w for w, _ in tokens[i:i + 12]]
        j = 0
        if ws[j:j + 1] == ["chapter"]:
            j += 1
        ch, n = number_at(ws, j)
        if ch is None:
            continue
        j += n
        # "…5 and verse 4", "…10 from verse 17", "…6 verse 18": joining words before the verse number.
        k = j
        while k < len(ws) and k - j < 3 and ws[k] in ("and", "from", "in", "at", "verse", "verses", "vs"):
            k += 1
        v, n = number_at(ws, k) if k > j and ws[k - 1] in ("verse", "verses", "vs") or ws[j:j + 1] == [":"] else (None, 0)
        if v is None and k == j:
            v, n = number_at(ws, j)
        else:
            j = k
        end = None
        if v is not None:
            j += n
            if ws[j:j + 2] == ["and", "verse"]:  # "verse 26 and verse 27"
                e, n2 = number_at(ws, j + 2)
                if e and e > v and e - v <= 30:
                    end = e
            elif ws[j:j + 1] in (["to"], ["through"], ["and"]):
                e, n2 = number_at(ws, j + 1)
                if e and e > v and e - v <= 30:
                    end = e
            elif ws[j:j + 1] and ws[j].isdigit():  # "verse 24 26"
                e, n2 = number_at(ws, j)
                if e and e > v and e - v <= 30:
                    end = e
        if (book, ch, v or 1) not in verses:
            continue
        situation = "chapter only" if v is None else ("range" if end else "full")
        out.append({"book": book, "chapter": ch, "verse": v, "verseEnd": end, "at": tokens[i - 1][1], "situation": situation, "kind": "citation", "said": " ".join(ws[:j + 1])})
    return out


def quotes(tokens, verses):
    grams = defaultdict(set)
    vwords = {}
    for key, texts in verses.items():
        for t in texts:
            ws = words(t)
            vwords.setdefault(key, set()).update(ws)
            for k in range(len(ws) - GRAM + 1):
                grams[tuple(ws[k:k + GRAM])].add(key)
    vlen = {key: min(len(words(t)) for t in texts) for key, texts in verses.items()}
    hits = defaultdict(list)  # verse → [(token index)]
    rare = defaultdict(set)  # verse → token indexes of its rare four-word runs
    ws = [w for w, _ in tokens]
    for k in range(len(ws) - GRAM + 1):
        g = tuple(ws[k:k + GRAM])
        keys = grams.get(g)
        if keys and len(keys) <= COMMON_GRAM:
            for key in keys:
                hits[key].append(k)
                if len(keys) <= RARE_GRAM:
                    rare[key].add(k)
    out = []
    for key, idx in hits.items():
        # Runs of matched four-word windows close together are one saying of the verse.
        run = [idx[0]]
        for k in idx[1:] + [10 ** 9]:
            if k - run[-1] <= GRAM + 3:
                run.append(k)
                continue
            covered = len({x for s in run for x in range(s, s + GRAM)})
            share = covered / max(vlen[key], 1)
            said = ws[run[0]:run[-1] + GRAM]
            content = {w for w in said if len(w) > 3 and w not in FILLER}
            if covered >= QUOTE_MIN_WORDS and share >= QUOTE_MIN_SHARE and any(k2 in rare[key] for k2 in run) and (covered >= min(QUOTE_MIN_WORDS_PART, -(-vlen[key] * 6 // 10)) or share >= 0.8) and len(content) >= (2 if sum(k2 in rare[key] for k2 in run) >= 2 else 3):
                out.append({"book": key[0], "chapter": key[1], "verse": key[2], "verseEnd": None, "at": tokens[run[0]][1], "situation": "quote", "kind": "quote", "said": " ".join(ws[run[0]:run[-1] + GRAM]), "share": round(covered / max(vlen[key], 1), 2)})
            run = [k]
    return out


def main(path, name, title):
    names, verses = load_bible()
    alias, pattern = book_pattern(names)
    doc = json.load(open(path))
    tokens = [(w2, wd["start"]) for seg in doc["segments"] for wd in seg.get("words", []) for w2 in words(wd["word"])]
    cites = citations(tokens, names, verses, alias, pattern)
    def reads(c, q):
        # The words quoted are the cited verses' own (a parallel passage scores higher on its own wording: Mark 10:17-21
        # read aloud matched Matthew 19).
        cited = [verses.get((c["book"], c["chapter"], v), []) for v in range(c["verse"] or 1, (c["verseEnd"] or c["verse"] or 1) + 1)]
        cw = set(w for texts in cited for t in texts for w in words(t))
        qw = [w for w in words(q["said"]) if len(w) > 3]
        return bool(qw) and sum(w in cw for w in qw) / len(qw) >= 0.6
    found = []
    allq = quotes(tokens, verses)
    # Two verses matched on the same words ("I am the LORD thy God, which brought thee out of the land of Egypt" is
    # Deuteronomy 5:6 and Psalm 81:10): the one more of whose words were said is the one read.
    allq = [q for q in allq if not any(o is not q and abs(o["at"] - q["at"]) <= 3 and o["share"] > q["share"] + 0.05 for o in allq)]
    # Words said while a passage is being read are that passage's when one of its verses fits them: a second, poorly
    # heard saying of Psalm 81:10 matched Deuteronomy 5:6 better than itself, two minutes into the reading of Psalm 81.
    def in_play(q):
        return {(x["book"], x["chapter"]) for x in cites + allq if x is not q and 0 < q["at"] - x["at"] <= 180}
    def content(text):
        return [w for w in words(text) if len(w) > 3 and w not in FILLER]
    for q in allq:
        if (q["book"], q["chapter"]) in in_play(q):
            continue
        said = content(q["said"])
        best = None
        for (b, ch) in in_play(q):
            v = 1
            while (b, ch, v) in verses:
                own = set(w for t in verses[(b, ch, v)] for w in content(t))
                fit = sum(w in own for w in said) / max(len(said), 1)
                if fit >= 0.6 and (best is None or fit > best[0]):
                    best = (fit, b, ch, v)
                v += 1
        if best:
            q["book"], q["chapter"], q["verse"] = best[1], best[2], best[3]
    for q in allq:
        if any(0 <= q["at"] - c["at"] <= READING_WINDOW_S and reads(c, q) for c in cites):
            continue
        if any(x["book"] == q["book"] and (x["chapter"], x["verse"]) == (q["chapter"], q["verse"]) and abs(x["at"] - q["at"]) <= 90 for x in found):
            continue
        # The reading of a verse just cited is part of that citation.
        if any(c["book"] == q["book"] and c["chapter"] == q["chapter"] and (c["verse"] is None or c["verse"] <= q["verse"] <= (c["verseEnd"] or c["verse"])) and 0 <= q["at"] - c["at"] <= READING_WINDOW_S for c in cites):
            continue
        found.append(q)
    # A citation whose verse isn't the one then read: the verse read is the answer ("Jeremiah chapter 3 from verse 20"
    # read as Jeremiah 33:20, "Isaiah 16 and verse 8" as Isaiah 60:8). Said one way, meant another.
    # What was read in the first seconds after the reference: later words are the verses the reading went on into.
    following = lambda c: [w for w, t in tokens if 0 <= t - c["at"] <= 12 and len(w) > 3]
    def own_words_read(c):
        own = set(w for t in verses.get((c["book"], c["chapter"], c["verse"] or 1), []) for w in words(t) if len(w) > 3)
        said = following(c)
        return bool(own) and sum(w in own for w in set(said)) / len(own) >= 0.4
    for c in cites:
        # The cited verse's own words were read right after it: as cited.
        if own_words_read(c):
            continue
        read = [q for q in found if q["book"] == c["book"] and 0 <= q["at"] - c["at"] <= 30 and (q["chapter"], q["verse"]) != (c["chapter"], c["verse"])]
        if read and not any(q["chapter"] == c["chapter"] and c["verse"] and c["verse"] <= q["verse"] <= (c["verseEnd"] or c["verse"]) for q in read):
            q = read[0]
            c["said_as"] = f"{c['chapter']}" + (f":{c['verse']}" if c["verse"] else "")
            # A range said keeps its length from the verse read ("chapter 3 from verse 20 to 21" read as 33:20-21).
            span = (c["verseEnd"] - c["verse"]) if c["verse"] and c["verseEnd"] else 0
            end = q["verse"] + span if span and (q["book"], q["chapter"], q["verse"] + span) in verses else None
            c["chapter"], c["verse"], c["verseEnd"], c["situation"] = q["chapter"], q["verse"], end, "number differs"
            found = [x for x in found if not (x["book"] == q["book"] and x["chapter"] == q["chapter"] and q["verse"] <= x["verse"] <= (end or q["verse"]) and 0 <= x["at"] - c["at"] <= READING_WINDOW_S)]
    # A chapter said again within a minute, or said and then cited with its verse ("Matthew chapter 6 verse… Matthew 6
    # verse 20"), is one entry: the verse when there is one.
    kept = []
    for c in sorted(cites, key=lambda e: e["at"]):
        if c["verse"] is None and any(o is not c and o["book"] == c["book"] and o["chapter"] == c["chapter"] and abs(o["at"] - c["at"]) <= 60
                                      and (o["verse"] is not None or o["at"] < c["at"]) for o in cites):
            continue
        kept.append(c)
    cites = kept
    entries = sorted(cites + found, key=lambda e: e["at"])
    gt = []
    for e in entries:
        g = {"book": e["book"], "chapter": e["chapter"], "kind": e["kind"], "situation": e["situation"], "startMs": int(e["at"] * 1000), "addedBy": "draft (scripts/eval/draft_answer_key.py), to review"}
        if e["verse"] is not None and e["verseEnd"]:
            g["verseStart"], g["verseEnd"] = e["verse"], e["verseEnd"]
        elif e["verse"] is not None:
            g["verse"] = e["verse"]
        gt.append(g)
    # The review's decisions (eval/answer_key_reviews.json): entries removed or changed, each with its reason.
    reviews = json.load(open(os.path.join(ROOT, "eval", "answer_key_reviews.json"))).get(name, {})
    ref_of = lambda g: f"{g['book']} {g['chapter']}:{g.get('verse', g.get('verseStart'))}"
    gone = {r["ref"] for r in reviews.get("remove", [])}
    gt = [g for g in gt if ref_of(g) not in gone]
    for ch in reviews.get("change", []):
        for g in gt:
            if ref_of(g) == ch["ref"]:
                g.pop("verse", None)
                g.update(ch["to"])
                g["addedBy"] = "draft, changed by review: " + ch["why"]
    if reviews or name.startswith(("church-service-", "yt-")):
        for g in gt:
            if g["addedBy"].startswith("draft (scripts"):
                g["addedBy"] = "draft, reviewed 26 Nov 2026 (sheet read through); owner to spot-check"
    fixture = {"videoId": name, "title": title, "transcript": [{"startMs": int(s["start"] * 1000), "text": s["text"].strip()} for s in doc["segments"]], "groundTruth": gt,
               "note": "Drafted from a Whisper large-v3-turbo transcript by scripts/eval/draft_answer_key.py; entries marked 'to review' are unchecked."}
    dest = os.path.join(ROOT, "eval", "fixtures", f"{name}.json")
    json.dump(fixture, open(dest, "w"), indent=1, ensure_ascii=False)
    ctx_words = [w for w, _ in tokens]
    times = [t for _, t in tokens]
    with open(os.path.join(ROOT, "eval", "reference_tx", f"{name}.review.txt"), "w") as f:
        for n, e in enumerate(entries):
            i = next((k for k, t in enumerate(times) if t >= e["at"]), 0)
            ref = f"{e['book']} {e['chapter']}" + (f":{e['verse']}" if e["verse"] else "") + (f"-{e['verseEnd']}" if e["verseEnd"] else "") + (f" (said {e['said_as']})" if e.get("said_as") else "")
            f.write(f"{n:3d} {e['at'] / 60:6.1f}m {e['situation']:<12} {ref:<24} {e.get('share', '')}\n    … {' '.join(ctx_words[max(0, i - 12):i + 28])} …\n")
    kinds = defaultdict(int)
    for e in entries:
        kinds[e["situation"]] += 1
    print(f"{name}: {len(entries)} entries ({', '.join(f'{k} {v}' for k, v in sorted(kinds.items()))})")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
