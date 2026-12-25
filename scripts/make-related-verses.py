#!/usr/bin/env python3
"""Builds the verses offered under Possible Matches as related to the one on screen (kairo-server/src/related.rs).

    python3 scripts/make-related-verses.py <cross_references.txt>

The input is openbible.info's cross references (CC BY, https://www.openbible.info/labs/cross-references/): a verse, another
verse, and how many readers found the pair helpful. Kept for each verse: the best three, each from a different chapter and
none from its own, found helpful at least MIN_VOTES times. A reference to several verses is kept as its first.

Written: three little-endian 16-bit numbers for each verse of the KJV in order, a verse's place in it, NONE for no verse.
"""
import collections
import json
import pathlib
import struct
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "src-tauri/crates/kairo-server/src/related.bin"
KEEP, MIN_VOTES, NONE = 3, 5, 0xFFFF
BOOKS = """Gen Exod Lev Num Deut Josh Judg Ruth 1Sam 2Sam 1Kgs 2Kgs 1Chr 2Chr Ezra Neh Esth Job Ps Prov Eccl Song Isa Jer Lam
Ezek Dan Hos Joel Amos Obad Jonah Mic Nah Hab Zeph Hag Zech Mal Matt Mark Luke John Acts Rom 1Cor 2Cor Gal Eph Phil Col
1Thess 2Thess 1Tim 2Tim Titus Phlm Heb Jas 1Pet 2Pet 1John 2John 3John Jude Rev""".split()


def main(path):
    kjv = json.loads((ROOT / "databases/bibles/kjv.json").read_text(encoding="utf-8-sig"))
    assert len(kjv) == len(BOOKS)
    place = {}
    for book, b in zip(BOOKS, kjv):
        for c, verses in enumerate(b["chapters"], 1):
            for v in range(1, len(verses) + 1):
                place[book, c, v] = len(place)

    def parse(ref):
        book, c, v = ref.split("-")[0].split(".")
        return book, int(c), int(v)

    found, unknown = collections.defaultdict(list), 0
    with open(path, encoding="utf-8") as f:
        next(f)
        for line in f:
            of, other, votes = line.rstrip("\n").split("\t")[:3]
            of, other, votes = parse(of), parse(other), int(votes)
            if of not in place or other not in place:
                unknown += 1
            elif votes >= MIN_VOTES and of[:2] != other[:2]:
                found[of].append((-votes, place[other], other))
    out, having = bytearray(), 0
    for ref in place:
        kept, chapters = [], set()
        for _, at, other in sorted(found[ref]):
            if other[:2] not in chapters and len(kept) < KEEP:
                chapters.add(other[:2])
                kept.append(at)
        having += bool(kept)
        out += struct.pack(f"<{KEEP}H", *kept, *[NONE] * (KEEP - len(kept)))
    OUT.write_bytes(out)
    print(f"{having} of {len(place)} verses have related ones; {unknown} references not in the KJV left out; {len(out)} bytes")


if __name__ == "__main__":
    main(sys.argv[1])
