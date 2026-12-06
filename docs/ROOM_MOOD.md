# Room mood: one colour across lights and PCs

What is on screen sets a shared colour, and the lights follow it.

## How it flows
1. **Palette.** When a slide goes up, the server reads its look (`kairo_lighting::live::screen_palette`): the background colour
   (`primary`), a gradient's second colour (`secondary`) and the first visible text colour (`text`). Colours come from the look, not
   the pixels, so a picture background gives nothing and the room keeps its last colour.
2. **Mood.** `kairo-server/src/mood.rs` keeps the last mood.
3. **Lights follow.** On the PC that sends the slide, the lights ease to the screen colour (the Lights tab's Follow the screen).
4. **Other PCs.** The director's status (link/sync.rs, the "Show what is live" switch per worker) carries the mood. A worker's lights
   follow it only if Settings → Linked PCs → "Lights follow the room's colour" is on.

Screens do not follow the mood. Tinting each screen's clips toward it was built and cut on 4 Dec 2026: it recoloured
backgrounds that were chosen on purpose, and no one asked for it.

## Not built / not verified
- Colour from pixels (pictures and video).
- Two real PCs on a network and Windows were not run. Covered by tests: the palette, mood cleaning, the status carrying the mood,
  a worker applying it.
