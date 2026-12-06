# English under native-language songs

Igbo, Yoruba and Hausa worship songs show an English line under each line of the original, on the lyric slides. The English is
written ahead of time and shipped as data; nothing is translated on the computer or by a service at church.

## The file

`src/song-translations.json` (with `song-translations.manifest.json`) is built by `scripts/worship-pack/build-translations.js`
and is **ignored by git**, like the worship pack. It is separate from the pack and keyed by LRCLIB id:

```json
{ "format": 1, "version": 1, "songs": { "<lrclib id>": { "l": "yo", "t": [[<line hash>, "English"], ...] } }, "a": { "<copy id>": "<id>" } }
```

- It holds **no original lyric text**: each English line sits under a 32-bit FNV-1a hash of the original line (letters and digits,
  lower case), as the worship pack hashes lines. The words are fetched from LRCLIB by id when a song is added, as before.
- Lines already in English (a song that mixes English with the local language) have no entry and show no second line.
- `a` lists copies of one song filed under other ids; they share the English.
- The manifest carries `{ format, version, count, size, sha256 }`. The page reads the file only when its SHA-256 matches.

**Rights.** The English lines are translations of copyrighted lyrics, so derived works. The data stays out of git and out of any
release until the owner decides to ship it.

## How it reaches a slide

1. When a song is added from the worship pack, a lookup or a typed search, `KairoSongTranslations.tag` keeps its LRCLIB id on the
   song's first block (`blocks[0].transId`) if the file holds the song. The library keeps blocks as they are, so the server needs
   no change.
2. `slidesFor` (service_slides_model.js) looks each line of such a song up by hash and gives the slide `sub`, an English line
   per original line (`''` where none). A line the church has edited has a new hash, so it simply loses its English; a song the
   file lacks, or one whose lines mostly do not match, gets nothing and behaves exactly as before.
3. The shown text is each original line followed by its English, marked with an invisible character (`song_translations.js`
   `MARK`). Thumbnails, the live send (`slideSendBody`) and the display draw the marked lines smaller and softer
   (`subHtml`). Lyric looks with a per-word animation draw the English as plain extra lines.
4. `item.showEnglish = false` turns it off for a song. The follower, search and editing read the original lines, never the
   English.

## Building it

```bash
# work folder: done/<lrclib id>.json per song, aliases.json (see the script's header); review.csv is written there
node scripts/worship-pack/build-translations.js <work folder>
```

`review.csv` (language, song, original line, English, flag high/check) is what a native speaker reviews. The flag is the
translator's own: `check` marks a line it is unsure of.

## Not done

- The file is not downloaded in the background like the pack (that is Rust, `detect.rs`); only a copy placed in the UI folder is read.
- CI does not fetch it. A release that ships it needs a `build.yml` step like the pack's, with its checksum.
- Per-slide English from the Theme Studio, and a control on the song card, are not built.
