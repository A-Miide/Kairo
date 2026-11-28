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
  playlist). With the check off (it comes on late) only a very strong match is offered: eight different lines and a score of 2.
  A pack of thousands of songs also finds look-alikes in preaching, which is why.
- Songs the church already holds (library or playlist) are not offered from the pack; the library's own path offers them.

## Refreshing it

```bash
mkdir -p /tmp/worship && cd /tmp/worship
python3 <repo>/scripts/worship-pack/collect.py <repo>/scripts/worship-pack/artists.txt worship_big.jsonl
python3 <repo>/scripts/worship-pack/collect.py <repo>/scripts/worship-pack/artists2.txt worship_big2.jsonl
node <repo>/scripts/worship-pack/build-pack.js worship_big.jsonl worship_big2.jsonl   # writes src/worship-songs.pack
```

`collect.py` searches LRCLIB, one request at a time and about every 0.6 s, with an identifying User-Agent, as its documentation
asks; an artist list is `Name` or `Name|es` (es, pt, fr, yo for the words to search with). It keeps only songs whose lyrics read as
worship (several worship words in English, Spanish, Portuguese, French, Yoruba, Igbo, Hausa or Swahili). A full run takes hours.

The release build must copy the pack into `src/` before bundling; without it the app simply has no pack and keeps working.

## Measured (27 Nov 2026)

- 2,264 songs: 5.9 MB, 2.6 KB per song; 89% found within four sung lines, 5.5% wrong; 0.5 to 3 ms per line heard.
- The song lists are stored as differences in variable-length bytes (pack format 2): 3,211 songs are 3.2 MB, 1.0 KB per song (2.7 KB before), so 50,000 songs would be about 50 MB, less as a compressed download. The commonest grams dropped (`maxDfFrac`) shrank the file little and lost recall.
- Look-alikes in preaching grow with the pack: on 2,500 songs, 36 moments in 31,444 sermon lines at four lines and a score of
  1.2, from songs with long, speech-like lyrics. Re-measure at each size.
