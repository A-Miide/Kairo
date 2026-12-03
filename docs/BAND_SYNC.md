# Band sync

Kairo can follow a band's track: a multitrack's spoken guide ("Chorus, two, three, four") and a
track app's MIDI markers and clock put the right section of the open song on screen at the right
moment.

| Part | File |
| --- | --- |
| Spoken calls to "section X starts at time T", live tracking, word times | `src-tauri/crates/kairo-detect/src/guide_calls.rs` |
| Audio, speech engine and firing | `src-tauri/crates/kairo-server/src/guide.rs` |
| MIDI message meanings, section marker table, note map, clock tempo | `src-tauri/crates/kairo-server/src/midi_rules.rs` |
| MIDI ports and settings | `src-tauri/crates/kairo-server/src/midi.rs` |
| Which slide a called section means | `src/section_cues.js` |

## Not tested on the real thing

None of the values below has been tested on real guide-track audio or on a real MIDI rig. Nobody
on this project has either. They come from reasoning about tempo and about how a streaming speech
engine behaves, and the tests use made-up words with made-up times. Expect to tune them with a
real guide. Every one is a named constant at the top of its file, so tuning is a one-line change.

## How a call becomes a slide

1. The guide says the next section, with or without a count-in. The speech engine's words (guesses
   first, settled words later) go into `Tracker`.
2. `calls` reads the words: a section name, its own number ("Verse two"), and a count-in
   ("two, three, four") that may be split by stray words.
3. `fire_time` says when the section starts, by the Timing setting: at the call, a number of
   seconds after, a number of bars after (at the MIDI clock tempo), or from the count (the downbeat
   after the bar's last beat; the default).
4. `section_cues.js` finds that section in the open song. A name called twice means the next one
   after the section on screen. A name the song lacks tries church wording (refrain for chorus,
   channel for pre-chorus, interlude or instrumental for turnaround, ending or tag for outro, and so on).
   A call with no name means the section after the one on screen.

## Tunables: `guide_calls.rs`

| Constant | Value | Why |
| --- | --- | --- |
| `COUNT_GAP` | 2.2 s | Longest gap between count words. The slowest tempo played is about 40 bpm (1.5 s a beat), plus a few tenths for the engine's word-time wobble. |
| `MERGE_WINDOW` | 4 s | Same name this close is one call heard twice, not two sections. |
| `BARE_COUNT_AFTER` | 6 s | A count starting above 2 and not continuing a call is believed only this long after the previous call; closer, it is a fragment of that call. |
| `FULL_COUNT_RUN` | 4 | A run counting up from one this long is a whole bar, not a section number plus a count. |
| `MIN_BAR_BEATS` | 4 | A bar is never taken as shorter than four beats. |
| `MIN_BPM` | 30 | Below this a clock tempo is not believed; Bars timing falls back to seconds. |
| `MIN_BEAT` | 0.15 s | Counted words closer than this are not a count (guesses share one time). |
| `GUESS_LAG` | 0.6 s | A streaming engine shows a word a little after it is said; guesses are stamped this far back. |
| `WORD_WINDOW` | 30 s | Settled words kept for re-parsing: a call and the one before it. |
| `RECENT_CALL` | 12 s | A settled call older than this is not added as new; stops a re-parse re-adding a dropped call. |
| `MATCH_WINDOW` | 4 s | A guess or settled call matches a pending one within this. |
| `REVISE_NEAR`, `REVISE_WITHIN` | 1.5 s, 1.5 s | A guess may rename a pending call only if it is this close in time and was heard this recently (the engine changing its mind). |
| `NUMBERS_AFTER` | 4 s | A guess of only numbers counts for a pending call heard this recently. |
| `LEARN_SETTLE` | 3 s | "This guide doesn't count" is learned only this long after a name settled with no count, so the count had time to arrive. |
| `KEEP_AFTER` | 20 s | A pending call is kept this long past its fire time so a repeat does not fire it twice. |
| `DEFAULT_BPM` | 90 | Tempo assumed for the safety wait when none is known. |
| `SAFETY_BARS`, `SAFETY_MIN` | 1.5 bars, 3 s | In a guide known to count, a call without its count waits this long for it before firing anyway. |

## Tunables: `midi_rules.rs`

| Constant | Value | Why |
| --- | --- | --- |
| `TICKS_PER_BEAT` | 24 | Fixed by the MIDI standard. |
| `WINDOW_TICKS` | 49 | Two beats of ticks plus one: follows a tempo change in about two beats, averages out jitter. |
| `MIN_TICKS` | 25 | A beat of spacing before any tempo is given. |
| `RESTART_GAP` | 0.5 s | A longer gap between ticks restarts the window. The slowest tempo (about 30 bpm) has 83 ms between ticks. |
| `QUIET_AFTER` | 0.5 s | No tempo once the last tick is older than this. |

`DEFAULT_SECTIONS` follows the marker layout track apps use for sections, and `MapFn::default_note`
follows the layout show controllers publish for a note map; both exist so a rig set up for them
works unchanged. Section markers default to channel 16 and the note map to channel 2.

## Choices the rules left open

- A run of numbers starting at one after a section name is that section's number unless it is a
  whole bar long ("Chorus one two three four" is a count; "Verse one two three" is Verse 1 and a count of two, three).
- A count that arrives after a plain name, with a stray word between them, belongs to that name.
- When the same name is heard twice, or a "Breakdown" is dropped, a count on the dropped one is kept
  if the surviving call has none.
- In a guide known to count, a call that settles with no count yet waits for it (the safety time)
  instead of firing at once.

## Tests

`cargo test -p kairo-detect -p kairo-server` and `node --test src/*.test.js`.
