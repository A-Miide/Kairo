# Band sync

How Kairo follows a band playing to tracks: the guide track's spoken calls, or MIDI from the
tracks app. Each source says only which section starts; the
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

## MIDI

A track app (or a keyboard, a controller) sends MIDI to this computer. `midi.rs` listens to every
MIDI input, or the one chosen, and finds inputs plugged in later. (Sending is MIDI out, below.)
`midi_rules.rs` says what each message means, with no ports, so it is tested alone.

- **Section markers.** A note on (velocity above 0) or a program change on the markers' channel
  (16 by default) names a section by its number: 0 Intro, 1-4 Verse 1-4, 5 Pre-Chorus, 6 Chorus ...
  20 Next (the song's next section). The operator can rename any number. A marker becomes the same
  `section-call` the guide track sends (`source: "midi"`), so the same slide picking and the same
  Auto-Deploy rule apply.
- **Clock.** MIDI clock's tempo (24 ticks a beat, the mean over two beats, gone half a second after
  it stops) is the guide track's tempo for "bars after the call". Start and Stop reset it.
- **Note map.** On its own channel (2 by default), each action has a note, which the operator can
  move or turn off. The numbers are the published layout show controllers use, as in the original:
  clear all 100, slide 101, media 102, overlays off 104, stop audio 106, choose playlist 117, choose
  item 118, put up slide 119, run macro 127. The layout's functions Kairo has no part for are left
  unused (announcements 103, messages 105, logo 107, timers 108-110, media 121, audio playlists
  122-123, overlay and macro collections 124-126); Kairo's own sit on notes the layout leaves free:
  Clear Bible 111, next slide 112, previous 113, clear timer 114. For the numbered ones the velocity
  is the number (1-based). Choose notes only choose: choose playlist 2, choose item 4, then put up
  slide 1 puts up that item's first slide; with no item chosen it acts on the item open. The clears
  arrive as the same `remote` actions OSC sends; the numbered ones as `midi-map`, run by `onMidiMap`
  (`service_live.js`) as the operator's own click. `midi_rules.rs` carries the original's own
  note-map checks as a test.
- **Settings:** `midiSource` (empty for all), `midiSectionsEnabled`, `midiSectionChannel` (0 for
  any), `midiSectionNames`, `midiMapEnabled`, `midiMapChannel`, `midiMapNotes` (`{action: note|null}`).
  Read every 2 s. **Status:** `GET /api/midi/status`, `GET /api/midi/inputs`; each marker is logged as
  `server:midi-section`, each note as `server:midi-map`.

Tests: `cargo test -p kairo-detect guide_calls`, `cargo test -p kairo-server midi_rules`,
`node --test src/section_cues.test.js`.

The section and MIDI marker logic is ported under the Apache License 2.0; see `docs/THIRD_PARTY.md`.

## MIDI out

Kairo can also send MIDI: named cues (a note, a program change or a control change on a channel) go
to one output when a slide or an item goes live. An item's cue goes once, when the item goes live,
which starts that song's tracks in a tracks app; a slide's cue goes each time that slide goes live,
for a keyboard's sound on the bridge or a lighting desk's cue. `midi_out.rs` keeps the output open
(and opens it again if the device was unplugged); a note is held 80 ms, then its note off.

- **Settings:** `midiOutput` (the port's name, empty for off), `midiCues`
  (`[{ id, name, kind: note|program|control, channel 1-16, number, value }]`).
- **On a service item:** `item.midiCue` and `item.slideMidi` (`{ slideIndex: cueId }`), set from the
  right-click menu's MIDI submenu.
- **API:** `GET /api/midi/outputs`, `POST /api/midi/send` (a cue; checked, 400 if out of range, 409 if
  the output isn't there). Each cue sent is logged as `server:midi-out`.
- To reach an app on the same Mac, turn on the IAC Driver in Audio MIDI Setup.
