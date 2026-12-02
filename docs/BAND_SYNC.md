# Band sync

How Kairo follows a band playing to tracks. Each source says only which section starts; the
operator window puts that section of the current song up.

## Guide track

The tracks' guide speaks each section a bar or so before it ("Chorus, two, three, four"). The
church routes the guide output into the computer on its own channel.

```
 input channel ─► guide.rs ─► speech engine (2nd process) ─► guide_calls.rs ─► "section-call"
 (cpal, one channel,          Kairo's English model,         calls, timing,        │ WebSocket
  16 kHz, fed only while      the engine this computer       the live Tracker      ▼
  the guide has sound)        uses (Core ML or ONNX)                       service_follower.js
                                                                            onSectionCall
                                                                              └ section_cues.js
                                                                                picks the slide
```

- **Settings** (`settings.json`): `guideEnabled`, `guideDevice` (input name, empty for the default),
  `guideChannel` (1-based, 0 mixes all), `guideTiming` (`count`, `bars`, `seconds`, `call`),
  `guideBars`, `guideSeconds`. `guide.rs` looks at them every second and restarts only when the
  input or channel changes.
- **Engine.** A second copy of the speech engine, on the guide alone, so the guide works with or
  without Start Listening and never mixes with the preacher. It is fed only while the guide has
  sound and 2.5 s after (so it hears the pause that ends a sentence). Memory: about 100 MB more
  with Core ML (Apple Silicon); with the ONNX engine the model's pages are shared on macOS, while
  on Windows the model is loaded again (about 700 MB) for as long as the guide is on.
- **Word times.** The engine's words carry no times. A guess is put the engine's lag before now
  (`GUESS_LAG`, 1.5 s, the original's measured value; Kairo's engine is not measured yet), and
  `WordClock` gives settled words the moment they first appeared, less the same lag.
- **Timing.** `After the count` fires on the beat after the count's last number, the beat measured
  from the count itself. A guide that only names the section fires after the set seconds, or bars
  once the tempo is known.
- **Which slide.** The song open in the playlist, else the song on screen. Same name and number
  first, then the same name (the next one after the slide on screen), then a church's other name
  for it (Refrain for Chorus). An unnamed call (a bare count) is the next section. The Bible tab's
  master Auto-Deploy rules it.
- **Status.** `GET /api/guide/status`, `guide-state` and `guide-level` messages; the panel lists
  the last calls and what each did. Each call is logged as `server:guide-call`.

### Checked against the original

The section rules are ported from an open-source app (see `docs/THIRD_PARTY.md`), which its authors
tested in use. To keep Kairo's port the same, the original Swift file was compiled on its own and run
side by side with `guide_calls.rs` and `section_cues.js` on one set of cases (calls, name keys, fire
times, section matching, and the live tracker fed guesses and settled words). On 2 Dec 2026 every
case gave the same result. Two things the original does that Kairo keeps on purpose, because the
guide is heard on its own channel: a count heard well after "Verse 1" is still taken as its count,
and spoken words such as "turn to chapter two, verse four" read as calls.

Tests: `cargo test -p kairo-detect guide_calls`, `node --test src/section_cues.test.js`.

The section logic is ported under the Apache License 2.0; see `docs/THIRD_PARTY.md`.
