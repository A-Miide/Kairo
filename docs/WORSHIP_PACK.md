# The worship song pack

Kairo names a song being sung from a few words, even one it has never seen, by matching what was heard against a pack of
worship songs. The pack is `src/worship-songs.pack`. It is built from lyrics collected from LRCLIB and is **ignored by git**.

## What it is, and what it is not

- For every distinct lyric line of every song: the song it belongs to and the line's character 3-grams as 32-bit hashes.
  For every gram: which lines hold it, and how rare it is across the pack. For every song: its title, artist and LRCLIB id.
- It holds **no lyric text**. But an index that can be searched by lyric content encodes that content: a song has only
  about 6,000 distinct 3-grams, so the hashes can be reversed and the overlapping grams of a line put back together.
  **Treat the file as lyrics for rights purposes.** A sparser sample would not hold that (a third of the grams finds 60% of
  what all of them find); this was weighed and the full set was chosen. The owner decided, on 27 Nov 2026, to ship it by
  default in the next update, as an optional download is not wanted.
- The words of a song are never shipped. When someone taps Add, the lyrics are fetched from LRCLIB by id.

## How it is used

The detection engine does the matching, the same engine that finds verses (`kairo-detect/src/songs.rs`), so the same audio gives
the same songs on every device and a recorded service replays to the same offers. The server reads the pack from the UI folder
at start (`detect::load_song_pack`); the page sends the church's songs when listening starts (`POST /api/detect/songs`) and
shows the engine's `song-heard` events as cards (`src/service_follower.js`). `src/song_pack.js` only builds and reads the file for
the pack builder and its tests; `parity/dump_songs.js` + `kairo-detect/tests/songs_vs_node.rs` hold the Rust matcher to the same
answers as the JavaScript one.

- Every final heard is scored against the pack with the same matcher as the library.
- While the singing check is on, a match is offered in Possible Matches (a globe card, one button: Add to library and
  playlist). With the check off (it comes on late) only a very strong match is offered: eight different lines and a score of 2, because a pack of thousands of songs also finds look-alikes in preaching.
  A pack song matched on fewer than four lines must also have been among the suggestions in the last 20 seconds
  (`AGREED_MS`): on the 7 Nov recording that took offers outside songs from 45 to 13 on Ultra and 13 to 10 on Nemotron, and
  wrong ones during songs from 27 to 11 and 22 to 14, for one right offer fewer on each (it stays in the suggestions).
- The one song the page shows comes from the suggestions below (`src/song_choice.js`). `scripts/eval/song_answers.js` lists what it
  would have shown for a recording.
- Songs the church already holds (library or playlist) are not offered from the pack; the library's own path offers them.

### Likely songs, from about three sung words

Besides the one song offered, `song-heard` carries up to three `suggestions`: the songs it could be, for the operator to pick
from (the Likely songs card, `KairoSongList`). The last 4, 7 and 12 words are each tried against single lines; a song's best
lines add up and fade over 45 s. Only while singing. They never count as a match: they don't hold scripture back.

Measured on 35 sung songs (a 23-song church service and 12 online videos, 17 Dec 2026), time from the song's start:

| | Right song shown | Median | Sung words |
|---|---|---|---|
| Suggestions, church service | 23 of 23 | 13.6 s | 12 |
| The one song offered, same service | 20 of 23 | 32.6 s | 21 |
| Suggestions, online videos | 9 of 12 | 23.9 s | 18 |
| The one song offered, same videos | 9 of 12 | 27.2 s | 24 |

- The right song is on 78% of the lists shown during a church song, 68% for the videos. Improvised singing also gets lists
  (142 of 462 finals heard there). 2,947 finals of four sermons, with the singing check off, gave none.
- With the pack in use since 30 Nov (75,994 songs): 19 of 23 and 9 of 12, the same medians.
- Looking through the pack takes about 13 ms for each stretch of speech, sermon or song (110 ms before, the same results), and about
  23 ms while singing, with the suggestions. Peak memory for a whole service went from 379 to 320 MB, with the suggestions.
- `worship-pack-2` (71,269 songs, 25 Dec 2026): the engine takes 453 MB with it and 294 MB with the 9,685 songs of 4.9.2, measured on
  an 8 GB M1 after start, English only, no speech model. A typed search takes about 0.1 s.
- Scoring by how many of the last words a song holds, in any order, was far worse: 13 to 19 of 23, at 34 s and later.

## Refreshing it

```bash
mkdir -p /tmp/worship && cd /tmp/worship
python3 <repo>/scripts/worship-pack/collect.py <repo>/scripts/worship-pack/artists.txt worship_big.jsonl
python3 <repo>/scripts/worship-pack/collect.py <repo>/scripts/worship-pack/artists2.txt worship_big2.jsonl
python3 <repo>/scripts/worship-pack/collect.py <repo>/scripts/worship-pack/artists3.txt worship_big3.jsonl
python3 <repo>/scripts/worship-pack/collect.py <repo>/scripts/worship-pack/hymns.txt worship_hymns.jsonl --titles
node <repo>/scripts/worship-pack/build-pack.js worship_*.jsonl   # writes src/worship-songs.pack
node <repo>/scripts/worship-pack/measure.js <repo>/src/worship-songs.pack worship_*.jsonl
```

`collect.py` searches LRCLIB, one request at a time and about every 0.6 s, with an identifying User-Agent, as its documentation
asks. It resumes where it stopped (the `.done` file beside each output); a search that could not be made is asked again on the
next run. A full run takes about two hours. Keep the collected files outside the repo and never commit them. It keeps only
songs whose lyrics read as worship (several worship words in English, Spanish, Portuguese, French, Yoruba, Igbo, Hausa,
Swahili, Zulu, Xhosa, Sotho or Twi).

- An artist line is `Name` or `Name|es` (es, pt, fr, yo for the words to search with).
- `Name|af|all` keeps every song credited to that artist, whatever its words: afro-gospel songs often say few worship words
  (`artists-afrogospel.txt`). Such an artist is also searched by each of their albums, since a search returns 20 songs at most.
  Only for artists who sing nothing else.
- **Hymns** are collected by title (`--titles`), as many artists record them. Each listed hymn becomes one song, under the
  listed title: of the recordings found, the words most artists agree on. `Title = Other title` is the same hymn under another
  name, and `Title ~ words from the hymn` keeps only recordings holding those words, for a title other songs share. Older hymn
  English (thee, shepherd, sinner and the like) counts as worship words here only. The titles not found are listed in the
  `.missed` file. Read the first line of each new pick before building: a title alone can bring the wrong song.
- The build drops another recording of a listed hymn unless much of it is the recording's own (a new chorus, say).
- Medleys and whole services are left out. The Hallelujah Challenge is left out altogether, one song or many, by its name in
  the title or artist (and, when collecting and in the online lookup, the album).

### Fixing a built pack (21 Dec 2026)

`fix-pack.js <in.pack> <out.pack> <remove.json> [fuller.json]` changes a pack without rebuilding it. The 21 Dec audit (lists in
`kairo-train/worship-2026-12-21/`, outside the repo) removed about 1,230 songs that are not gospel: artists judged by hand
with their albums. Most were name collisions (an R&B "Chris Brown"), musicals and rap. It also pointed 1,521 songs, 113 of them
hymns, at a fuller upload of the same song: the one kept had been a chorus or a short live take, so Add fetched part of the
words. Matching is unchanged, and the song test set scores exactly as before.

### Adding songs to a built pack (24 Dec 2026)

```bash
python3 <repo>/scripts/worship-pack/collect.py <repo>/scripts/worship-pack/artists-afrogospel.txt afro.jsonl
PACK_OUT=afro.pack node <repo>/scripts/worship-pack/build-pack.js afro.jsonl
node <repo>/scripts/worship-pack/add-pack.js worship-songs.pack afro.pack bigger.pack
```

`add-pack.js` merges two built packs, so the first one's lyrics aren't needed. A song already there (its id, or its title with
most of the same words) isn't added twice. Read the artists before merging: a search for "Sound of Salem" also finds rock bands,
so keep only songs credited to the artists listed.

The matcher compares songs on half of their grams, chosen by the gram itself, so a larger list doesn't change what is found of the songs
already in it: 303 songs added on 25 Dec 2026 gave the same answers on all 35 test songs.

The release build must copy the pack into `src/` before bundling; without it the app simply has no pack and keeps working. CI takes it from the `worship-pack-2` release (71,269 songs, 75 MB, 25 Dec 2026; its own release, never marked Latest) and checks its SHA-256 in `.github/workflows/build.yml`; a new pack goes up as `worship-pack-3` with the workflow pointing at it and `BUNDLED_PACK_VERSION` (`kairo-server/src/detect.rs`) raised to match.
A copy kept for comparison belongs outside `src/` and the repo: only `src/worship-songs.pack` is ignored by git.

## Measured (28 Nov 2026)

`measure.js`: 2,000 passages of four sung lines, with words dropped and misspelt, and the 31,444 sermon lines in
`eval/fixtures`. "Before" is the pack in use that morning. Each pack's passages come from its own songs.

| | before | after |
| --- | --- | --- |
| songs (from the hymn list) | 6,079 (0) | 9,685 (290) |
| file size | 5.93 MB | 9.38 MB (0.97 KB per song) |
| found within four sung lines | 84.7% | 84.3% |
| wrong song offered | 10.3% | 10.9% |
| time per line heard (Node, an 8 GB Mac) | 6.4 ms | 10.8 ms |
| look-alike moments in preaching (4 lines, score 1.2) | 136 | 132 |

- The same passages asked of both packs, all from the songs of the old one: found 84.7% before and 84.3% after, wrong 10.1%
  both times. The added songs cost the old ones little.
- Passages from the 290 hymns: the old pack found 18.9% (wrong 18.4%), the new one 93.0% (wrong 5.0%). The passages come from
  the recordings the new pack holds, so this flatters it where another church sings other verses or words.
- The matcher parity tests (`parity/dump_songs.js`, `songs_vs_node`) and `cargo test -p kairo-detect` pass (220 tests, 2
  ignored).
- Look-alikes did not grow with these songs. Most come from a few songs: two give 27 moments each, and the first six about
  100 of the 132. They were already this many before: the 36 recorded on 27 Nov were on a pack of about 2,500 songs. The offer
  thresholds are unchanged.
- Of the 398 titles in `hymns.txt`, 290 were found. Of the other 108, 91 had no recording with lyrics under that title on
  LRCLIB (with the words asked for, where the list asks), 16 had recordings the worship words rejected, and one was another
  name for a hymn already found. The Yoruba, Igbo, Hausa, South African and Ghanaian titles and most Swahili ones are among
  those not found.

## Measured (27 Nov 2026)

These used 300 to 400 passages and earlier, smaller packs, so compare the table above with itself, not with them.

- 2,264 songs: 5.9 MB, 2.6 KB per song; 89% found within four sung lines, 5.5% wrong; 0.5 to 3 ms per line heard.
- The song lists are stored as differences in variable-length bytes (pack format 2): 3,211 songs are 3.2 MB, 1.0 KB per song (2.7 KB before), so 50,000 songs would be about 50 MB, less as a compressed download. The commonest grams dropped (`maxDfFrac`) shrank the file little and lost recall.
- Look-alikes in preaching grow with the pack: on 2,500 songs, 36 moments in 31,444 sermon lines at four lines and a score of
  1.2, from songs with long, speech-like lyrics. Re-measure at each size.

## Who is never suggested

`kairo-detect/data/not_worship_artists.txt` lists artists whose songs are never suggested, whatever the words say: their songs are
left out when the pack is read. A song found online must be in the pack, or have an artist the pack holds three songs of, or match
one of its songs by title and artist (`Pack::holds`). A title alone is not enough: "Arise" by a pop group once came up that way.

## Typed searches

`Pack::search` answers the Songs tab's search box: a title, any part of one, or one with the artist or some of its words typed beside
it (`by_title`), a whole line, a phrase inside a line or running into the next
(`holds_phrase`: 78% of its letter-runs, or 58% when nothing holds that much, for a misspelt word), or words from here and there when they
single out a few songs. Marks on letters don't matter. Songs that match equally come best known first. The server gives the page
20 songs; it shows 8 and the rest on request.

LRCLIB is asked as well, by title and artist only, as it can't be searched by lyrics: one search once typing stops, and the words
of a song only when it is pointed at or added (`src/song_lookup.js`). It refuses quick requests, so a refusal is waited out, and
words fetched once are kept on the computer.

Measure with `tests/pack_search_check.rs` (`KAIRO_PACK`, `KAIRO_CASES`). 92 well-known songs, each typed eight ways (24 Dec 2026):

| Typed | 9,685 songs, 6 listed | 70,966 songs, 6 listed | 70,966 songs, 20 listed |
| --- | --- | --- | --- |
| a whole line | 22 | 90 | 91 |
| the first line | 23 | 91 | 91 |
| four words in a row | 18 | 73 | 83 |
| three words in a row | 14 | 44 | 59 |
| words from the middle of a line | 19 | 77 | 86 |
| across two lines | 23 | 74 | 80 |
| a line with a word misspelt | 23 | 88 | 91 |
| a line with a word wrong | 20 | 76 | 87 |

What is still missed is mostly a phrase dozens of songs have.
