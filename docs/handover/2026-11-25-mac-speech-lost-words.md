# Handover, 25 Nov 2026: the Mac speech engine losing words

Branch `dev/all-latest` (worktree `kairo-dev-all`), uncommitted. Builds on the 24 Nov detector work.

## The problem

On Apple Silicon Macs Kairo hears speech with Nemotron through Core ML (`src-tauri/coreml-speech`, the
`kairo-coreml-speech` helper). Live, whole phrases went missing, most often a citation said right after a pause:
"…never recognized [whom God created here in Psalm eighty two, verse six] Heaven say…". The same clip played twice could
lose it once and not the next time.

## What was proven

1. **The words reach Kairo.** The server can now save exactly what it gives the engine (`KAIRO_RECORD_INPUT=<file>`,
   `native_audio.rs`, raw 16 kHz 16-bit mono). That recording holds the lost words: cut out and decoded from a fresh start,
   the engine hears "in Psalm eighty two, verse six".
2. **The running decoder scores them as silence.** Mid-stream, after it closes a sentence, the decoder's context leans to
   "nothing said" and emits no words for a few seconds of real speech. It is not dropped audio, slowness or memory: no
   frames dropped, no skips logged, and the same recording loses the same words at full speed and at real speed.
3. **It depends on where the audio falls on the engine's 560 ms grid.** The owner's recordings at 8 starting points
   (0–490 ms): words lost at 4 of 8 and 5 of 8. That is why the same video sometimes does well and sometimes badly.
4. **The ONNX engine (Windows, Intel Macs) does not stall like this**: it restarts its context every few words. It is
   about 3× slower on this Mac and uses about one CPU core throughout, the reason the Mac moved to Core ML on 27–30 Oct.

## Decision: decode stalls again on the side

When the engine has produced no word for 0.8 s while the audio is still speech, a second decoder state starts fresh from
the last word and follows the speech piece by piece; its words go out with the live text as soon as it hears them, so a
recovered citation reaches the detector within about half a second, never after the preacher has moved on. When the
engine's own words resume, that stretch is decoded once more exactly and sent as its own sentence, in order. The running
decoder's state is saved before and restored after every side step, so its context is never thrown away.

- `patches/fluidaudio-snapshot.patch` (applied after `fluidaudio-blank-penalty.patch` by `scripts/build-coreml-speech.sh`):
  `snapshot()` / `restore()` on `StreamingNemotronAsrManager`, a deep copy of the decoder state. One model in memory; the
  second state is the encoder caches and LSTM states.
- `main.swift`: `Transcriber.side`, `startSide`, `decodeFresh`, `speechShare`. On by default; `KAIRO_RECOVER_STALLS=0`
  turns it off for measuring; `KAIRO_DEBUG_GAPS=1` prints each stall and what was found.
- "Still speech" means most 20 ms frames within 12 dB of the speaker's level over the previous 10 s. A fixed -40 dBFS took a
  sermon's music bed for speech at nearly every pause (1,490 side starts in 38 minutes; now 83).

## Rejected, measured

| Option | Why not |
| --- | --- |
| "Nothing said" penalty 2 (from 1) | Enough is Enough 23/30 verses (was 25), 2 wrong (was 1); Shiloh 42/56 (was 44), 1 wrong (was 0) |
| Restart the decoder at every sentence end | Gaps 10→15 and 2→8, verses 25→20 and 44→40 |
| Restart only when speech went on | Verses 25→21 on Enough is Enough |
| Go back to the ONNX engine on Macs | Hears it, but about 3× slower and a full CPU core all the time |

## Measured (offline-transcribe on the owner's recordings and the two eval sermons)

| | Start | Words heard right | Gaps of 4+ words | Missed vs ONNX | Verses | Wrong | Speed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Owner's recordings (26 s, 3 min) | 8 starting points each | | | 0 of 16 runs lose words (before: 9 of 16) | | | |
| Enough is Enough, before | 0 ms | 88.0% | 13 | 14 | 25/30 | 1 | 7× real time |
| Enough is Enough, after | 0 / 280 ms | 88.1% / 88.2% | 10 / 9 | 12 / 11 | 25 / 25 | 1 / 1 | 6× |
| Shiloh Impartation, before | 0 ms | 89.3% | 3 | 4 | 46/56 | 2 | 7× |
| Shiloh Impartation, after | 0 / 280 ms | 89.4% / 89.5% | 2 / 3 | 4 / 7 | 46 / 44 | 2 / 0 | 6× |

"Missed vs ONNX" counts stretches of 3+ words the ONNX engine heard and the Mac engine did not, stutters ("you you you")
left out. What remains is mostly short interjections in a noisy room ("can you hear me", "amen, open your mouth",
"they will be"), where the fresh decode hears nothing either; several reference "gaps" are congregation responses or
junk lines in the YouTube-made answer key.

Memory the helper owns (`footprint`, model file mappings excluded), every 3 s over 10 minutes of sermon at live pace: today
179 MB average, 342 MB peak; with the fix 252 MB average, 345 MB peak. The peak, what matters on an 8 GB Mac, is unchanged.

Recovered words arrive live: in the 26 s recording at its worst starting point, "eighty two verse six" appeared within
0.2 s of the ONNX engine hearing it.

## Not done / not verified

- Not tested live in the app by the owner yet (the dev build has it).
- Windows and Intel Macs are unaffected (ONNX engine).
- The remaining short-phrase misses above.
- `src-tauri/bin/kairo-coreml-speech` must be rebuilt by `scripts/build-coreml-speech.sh` (FORCE=1) before a release.

## How to measure again

`offline-transcribe <wav> <name> --coreml <helper>` (add `--realtime` for live pacing), then score with
`scripts/speech/word_score.py` (word recall and gaps against `eval/fixtures/<sermon>.json`) and
`scripts/speech/missed_vs_referee.py` (missed stretches against an ONNX referee transcription: `offline-transcribe <wav>
<name>.onnx` with `KAIRO_OFFLINE_MODEL` pointing at the sherpa-onnx Nemotron folder). Always at several starting points
(pad the start with 0–490 ms of silence). Verses: `replay --offline <name>`.

## Live checks and two more fixes (25 Nov, afternoon)

**Live, through the app** (the clip and 58 min of Enough is Enough played into BlackHole, side decoder on): every run heard
"Psalm eighty two, verse six"; 88.0% of words right and 8 gaps of 4+ words over 58 min, the same as offline. The missed and
slow verses were the detector's, not lost words.

**Helper memory leak, fixed** (`main.swift`, `readExactly`): the reader thread read each piece of audio into autoreleased
memory and had no pool to free it, so the helper grew about 15 MB a minute while listening, with the side decoder on or off
(heap: 5,946 `NSConcreteData` of about 8 KB each per minute at full speed). Each read is now in its own `autoreleasepool`.
The same minute of decoding: before 99 → 171 MB, after 73 → 36 MB. Not yet confirmed by a 15-minute live run.

**Quotes said without a reference** (`decide.rs`, `paths.rs`):
- A partial quote on distinctive wording counts as a second opinion from two fifths of the verse (was half). Replays: dev
  243 → 247 of 276, held-out 309 → 313 of 356, offline 80 of 100 unchanged; wrong sends unchanged (3, 8, 0). A version
  without the distinctive-wording condition put Luke 22:20 up for Matthew 26:28.
- The in-order (search-box) quote match also runs on live words. Same found and wrong; offers 24 → 26 an hour; the
  detector's CPU on the dev replay 30.0 → 33.3 s. On the live run John 11:40 went up 5 s sooner.
- Not reached: Romans 4:20 ("did not stagger the promise of God", 8.5 s: its words fit several verses until the sentence
  ends) and loose quotes like John 1:5 (need the meaning model, off in the dev build: tokenizer file missing).

**Meaning model in the dev build**: it was off because the dev copy of `databases/bibles` lacked `model/`, `reranker_model/`
and `verse_index.bge-small.kvx` (copied from the installed app; the shipped app has them). Replays with it on
(`--meaning bge-small.json`): dev 247 → 251, held-out 313 → 321, offline 80 → 82, wrong sends unchanged, offers 26 → 33 an
hour. Live (Enough is Enough, 62 min, meaning on, memory fix in): helper average 144 MB, peak 189 MB, no climb; server
425–462 MB. Verses 20/35 against 23/35 on the earlier live run, but every verse lost was heard differently that run
("no respecter" → "knowledge", "affliction" → "appreciation"); median 2.6 s from citation to screen, worst 10.7 s (was
3.4 s, 32.9 s). Windows Sunday 22 Nov log replayed with today's detector: the same 78 screen sends at the same times.

**Owner's live test of the clip (25 Nov, evening), two misses fixed** (`citations.rs`, `paths.rs`, `twins.rs`; tests in
`dev_build_24nov.rs` on `identity-in-christ-25nov.txt`):
- "Genesis one" heard as "genes six one from verse twenty six" put Genesis 6:1 up and Genesis 1:26 was only offered. A
  citation ending "…from" / "…from verse" waits; a bare citation is the last in the sentence and takes its chapter
  just before "from verse"; a stream match whose book and verse number were just said (the book even misheard) counts as
  pointed at and isn't held as all-everyday-words. Now Genesis 1:26 goes up 4.5 s after "genes", nothing for 6:1.
- "Proverbs eighteen… a righteous run to me and they are safe" went up 14 s late, after the Deuteronomy verse that
  followed, on its "be strong". A named chapter's verse is now picked from the live words too, and only from words said
  before the next book. Now 6.5 s, before Deuteronomy.
- Replays unchanged (247, 313, 80 found; 3, 8, 0 wrong); the Windows Sunday log gives the same 78 sends; 202 tests pass.
