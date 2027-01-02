# Room mood: one colour across lights and PCs

What is on screen sets a shared colour, and the lights follow it.

## How it flows
1. **Palette.** When a slide goes up, the server reads its look (`kairo_lighting::live::screen_palette`): the background colour
   (`primary`), a gradient's second colour (`secondary`) and the first visible text colour (`text`). Colours come from the look, not
   the pixels, so a picture background gives nothing and the room keeps its last colour.
2. **Mood.** `kairo-server/src/mood.rs` keeps the last mood.
3. **Lights follow.** On the PC that sends the slide, the lights ease to the screen colour (Lights → Controls → Colours).
4. **Other PCs.** The director's status (link/sync.rs, the "Show what is live" switch per worker) carries the mood. A worker's lights
   follow it only if Settings → Linked PCs → "Lights follow the room's colour" is on.

Screens do not follow this colour. A mood can have its own three colours, which its backgrounds and the lights take (MOOD_COLOURS_PLAN.md). Tinting each screen's clips toward it was built and cut on 4 Dec 2026: it recoloured
backgrounds that were chosen on purpose, and no one asked for it.

## Not built / not verified
- Colour from pixels (pictures and video).
- Two real PCs on a network and Windows were not run. Covered by tests: the palette, mood cleaning, the status carrying the mood,
  a worker applying it.

## Where the order of service lives

- **The card** at the top of the left column is the only place the service is started and moved on (Start service, Next part,
  Finish); Add time opens the editor at the running part (`service_add_time.js`), where the change shows before Apply, for this service only. Its body, and Plan it, open the **order of service editor** (`service_strip.js`, the same one as the Timer tab's Order of
  service button): the start time, each part's length, its **Mood**, its lights, and "Start each part on its time".
- **Mood** in each editor row shows the mood's main colour and name, or None. Pressing it opens Moods at that part
  (`KairoShow.openMoods`, which opens Screens when it is not open); the editor steps aside and comes back with its edits on **Back to order of
  service**, over the list, or when Screens is closed. A row not saved yet has no part, so its Mood waits for Save.
- **On and off** (Moods tab): one switch beside "Order of service" lets the parts put their moods up as they start, and each mood
  made on its own has a switch. Only one can be on. Turning a mood on turns the others off: the parts' moods wait while it is
  up (`moodUp.paused`) and carry on once it is turned off, the live part's at once. Turning a mood off gives every screen back
  the picture and content it had. A part's mood goes up with its part. Off, a part still starts and moves the service on, but changes
  no screen, light or MIDI cue. Both are kept after a restart (`settings.moodUp`, `settings.serviceMoods`).
- **A general mood given to a part** is copied: the part gets its own, and the general one stays under General moods. Share
  uses another part's mood itself, so a change shows in both.
- **The screens ticked** are the ones the mood goes on. New mood starts with the ticks; a mood already made shows its screens as
  they will look, and **Change**, beside the count, brings the ticks back until Done. One without a tick stays as it is. With none
  ticked a mood can still change the lights and the sound. What a mood gets first goes up at once when it is on; after that, changes
  wait for Save.
- **Turning a mood off** has one control: a general mood's own switch, or the Order of service switch for a part's mood. Turning
  a general mood off lets the order of service carry on; the Order of service switch stops its parts putting any up.
- **One screen's own style**: **Style** on the screen in the mood's grid, or a double-click on it, while the ticks are away.
- **A background of its own**: Background → For picks one of the mood's screens; what is chosen then is that screen's alone, until
  its × gives it the one the others have.
- **Room → Screens** has three tabs that change the same page in place: Room (the screens), Moods and Stage setup. A part's background on each screen, its
  colours, lights and sound are set in Moods, per part. There is no Run panel and no Undo/Redo buttons there: ⌘Z / ⇧⌘Z
  (Ctrl+Z / Ctrl+Y on Windows) still undo and redo what was changed in Screens.

## A screen's own style

Room → a screen → **Style this screen** (also on right-click or a double-click on the screen; **Style this canvas** for screens sharing one picture) opens
an editor on that screen alone: background, colours, shade, which overlays it may show, what it shows, and its text with
the box to drag. Changes go to the screen at once. Monitors have their own themes and no style. A mood never changes any of
this (MOOD_COLOURS_PLAN.md, "The Moods tab"); a screen with a style of its own wears an **Own style** tag wherever screens are listed.

- Kept in `settings.screenStyles[id]` `{ words, overlay (the shade), overlays (ids, or none for all) }`; the background and its
  colours stay in `screenSetup[id].media` (a canvas's in `screenCanvases`).
- Order on the output: the theme, then the screen's own text style (`screens_logic.js` `outputStyle`, sent as `moods`, a name
  kept for the wire and the `kairo-output-moods` key).
- Ticked overlays are a filter: they show while they are on in Settings → Overlays, and the rest never do.
- A background chosen by hand is also kept in `screenStyles[id].media` (a canvas's under the canvas's id). A mood's background
  replaces it; it comes back when the next mood leaves that screen's background alone, or when a part with no mood starts
  (`ownBack`). A screen that was never given one keeps what it has. The lights keep their last look.
- **Text areas** (`words.areas`, up to 6): the countdown, the time, the reference and lines of your own text, each in its own
  box beside the verse or song, on a screen (`cleanAreas`; drawn by `screen_areas.js`). A countdown with an area
  shows only there, not in its design.

- Over a picture in a mood's colours the theme's words are white (`whiteWords`). A text colour picked for the screen
  wins, words on a panel of the theme's own keep their colour, and countdown designs are left alone.

## A picture from the Media Bin on a canvas

Fit Mode is Contain unless another is picked (right-click), so a flyer on a wide canvas is shown whole. Its sides are filled with
its own colours, spread until nothing can be read and dimmed (`softCopy` in screens_logic.js, placed by `fillSides` in
display.html). Colourful and dark parts lead over white, or a mostly white flyer would give a grey wall. It is worked out once on
a copy 96 pixels wide, so it costs the screens almost nothing. Not for videos (it would be redrawn every frame), pictures with
see-through parts, or a wide screen that is not on a canvas; a tall screen gets it above and below. Cover fills and crops, Stretch
fills out of shape, and Repeat on each screen (offered while there is a canvas) shows the whole picture or video on every screen of
it. The Fit Mode picked for a file is kept after a restart (`kairo-media-fits`).

## A camera over a mood's background

A sent camera covers the background, and the background is there again when the camera comes off (it plays on underneath).

- Behind a lower third the camera fills the screen; in a split it shows in its place, with the background round it.
- A screen in panels shows the camera in the same pieces as the background.
- Videos and pictures sent to an LED wall in pieces play on the piece with the words, or on the whole wall: Room, Content,
  Plays on (`screenSetup[id].mediaAcross`, off unless chosen). A verse or slide still takes only its own piece.
- The live stream leaves the background out where its camera is: FFmpeg puts the camera under the page (`updateStreamHole`).
- NDI, Syphon and DeckLink carry no camera yet, so they keep the background.

## Mood pictures on NDI, Syphon and DeckLink (Mac)

The hidden page behind these outputs draws a mood's picture, and the screen's own shade and text areas, into its snapshots. A video it hands to the
app (`display.html` `wholeClip`, `output_video`, `video_bg.rs`), which plays it at 30 frames a second in the mood's colours and
cut to the output's part of its canvas, starting at the moment the canvas is at. Words go on top.

- The video stays in the snapshots (about 14 a second at best) when it is see-through or blended, has a Motion clip over it, or
  the output has panels, rounded corners or a mask.
- A keyed output (Transparent, Chroma, Luma) shows no mood picture.
- Two outputs sharing a canvas start together to a fraction of a second, not to the frame.
- **Windows:** these outputs draw plain words themselves there (`capture::supported`), so they get no theme and no mood picture.
  Screens on a display cable are not affected.
