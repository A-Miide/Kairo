# Room mood: one colour across screens, lights and PCs

What is on screen sets a shared colour, and the rest of the room follows it.

## How it flows
1. **Palette.** When a slide goes up, the server reads its look (`kairo_lighting::live::screen_palette`): the background colour
   (`primary`), a gradient's second colour (`secondary`) and the first visible text colour (`text`). Colours come from the look, not
   the pixels, so a picture background gives nothing and the room keeps its last colour.
2. **Mood.** `kairo-server/src/mood.rs` keeps the last mood, remembers it for windows that open later (look part `mood`) and tells every
   output page. `GET /api/mood` reads it; `POST /api/mood {primary, secondary?, text?}` sets it (also moves the lights).
3. **Screens follow.** Each screen has Room colour (0 to 100, Screens → a screen → Settings). Its page tints the clips toward the mood
   (`#mood-tint`, colour blend, so light and dark stay). 0 is off, and that is the default. Words and slides are not tinted.
4. **Lights follow.** On the PC that sends the slide, the lights already ease to the screen colour (the Lights tab's follow setting).
5. **Other PCs.** The director's status (link/sync.rs, the "Show what is live" switch per worker) carries the mood. A worker applies it:
   its screens by their own Room colour, its lights only if Settings → Linked PCs → "Lights follow the room's colour" is on.

## Roles
A PC's job is what it is set to follow: the director puts slides and scripture up; a PC with only lights following is the lights PC;
one with Room colour on its screens is a screens PC. A worker never goes live by itself: the mood arrives from the director only.

## Not built / not verified
- Colour from pixels (pictures and video), and tinting words.
- Named roles ("lights PC") as a label; the director never sends a mood unless "Show what is live" is on for that worker.
- Two real PCs on a network, a rebuilt dev server, and Windows were not run. Covered by tests: the palette, mood cleaning, the status
  carrying the mood, a worker applying it, the display tint on an open page.
