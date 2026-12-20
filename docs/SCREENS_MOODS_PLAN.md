# Screens: room, moods, service

> 18 Dec 2026: the Service tab was removed. Screens has Room and Moods; the parts, Start service and Next part are the order of service card and its
> editor, which also shows each part's mood (`ROOM_MOOD.md`, "Where the order of service lives"). Read the Service sections below as history.

Status (16 Dec 2026): **plan, not built**; UX rules and walkthrough added the same day beyond what "Already there" lists. It changes the screen-facing part of
`SCREENS_ECOSYSTEM_PLAN.md` (rooms, looks, cues). That document's render engine and linked-PC phases still stand.

## The goal

The operator chooses a mood, not screens. The room is set up once; the service then runs screens, lights and content
together. Someone new can start a midweek service in three clicks, and can walk away from the computer.

## Three things

**1. Room (set once).** Each screen as the computer sees it, with **areas** drawn on it. An area is a named rectangle
that says what it takes: the mood's picture, words (scripture, songs, slides, timer), or both. One idea covers both
cases: an LED panel inside the processor's picture, and a zone such as the headroom above the preacher. A screen with
no areas behaves as it does today.

**2. Mood (reusable).** A name and a picture of the whole room: the video or picture on each screen or area, the
lights look, and the theme. MIDI and sound are optional. Examples: Welcome, Worship, Word, Offering.

**3. Service.** Each part of the order of service picks one mood. Content goes to the areas that take it. A service is
saved by name (Sunday, Midweek).

## A full stage (the owner's example, 16 Dec)

Tall panels either side of a wide centre, more screens further out, light bars and outlines around them, moving lights
above. It adds two things to the model.

**Two views of the room.** *Stage* is the front view, each panel where it stands, which is what the operator looks at
and what lets one video flow across panels in the right places. *Output* is where each panel sits in the picture the
computer sends to the LED processor. A simple room never needs the second view.

**Three ways a mood fills panels.** One video across the whole stage; the same video on each panel; or each panel its
own (tall artwork on the tall panels).

**Light bars and outlines** are lights, not screens, when they are wired as DMX pixel strips. In the Stage view they
are drawn as lines, and a mood gives them a fixed colour or lets them take their colour from the video beneath them
(pixel mapping), through Kairo's lighting output. Strips driven by the video processor are simply more areas.

## One owner for each thing

| What | Owner |
|---|---|
| Where words go and how big | The area (with no areas, the theme, as today) |
| Font, colour, text effects | The theme |
| Which theme | The mood; else the screen's own; else the main one |
| What is behind the words | The mood; else the theme's background |
| Lights | The mood |

A change made by hand holds until the next part starts. A part with no mood keeps the last one.

## The first room to get right

An LED wall of 10 × 7 ft (to be confirmed), its bottom edge 3 ft above the floor, on a 2 ft stage. A 6 ft 3 in
minister's head reaches 8 ft 3 in, so the top 1.75 ft stays clear: about the **top quarter**. That is an area that
takes scripture and songs, so people in front read without looking away. The whole wall is a second area that takes
the mood's picture. Side screens take words full size.

## Already there, to build on

| Piece | Where | Becomes |
|---|---|---|
| Screens list, kinds, shapes, masks, edge blend | `screens_logic.js` | The room |
| Canvases (one picture across several screens) | ported from an open-source reference (Apache 2.0) | Kept, for walls fed by several outputs |
| Cues (canvas video, per-screen layers and video, lights, MIDI, sound) | `clip_grid_logic.js` | A mood is a named cue |
| A segment calling a cue, fired by the server | `routes_library.rs`, `segment.column` | A part picking a mood |
| Service table, media picker | `service_table_logic.js`, `show_studio.js` | The Service tab |
| Fit lines (fits words to any box) | `lyric_layout.js` | How words fill an area |
| Saved service presets | `service_strip.js` | Sunday, Midweek |

The reference has no areas or moods: its theme holds one text box and its looks set layers and a theme per
screen. Areas and moods are Kairo's own.

## Why it is hard today (walkthrough, 16 Dec)

Opening Screens shows at once: Screens, Canvases, Looks, "Cues are my looks", an order-of-service table, Cues, On air /
Preview, a Look menu and Go live. Picking a screen adds Kind, Canvas, Background, Shape, Edge blend, Mask, seven Shows
switches, Theme, Keying, Scaling, a Looks list, Goes to, Resolution, Identify and Test pattern.

- **Too many words for one idea.** Look, cue, moment, canvas plays, background and theme all decide part of what a
  screen shows. A newcomer cannot tell them apart; nor which wins.
- **One thing, several places.** A screen's background can be set under Background, by its canvas, by a cue and by its
  theme. What it shows can be set by the Shows switches, its Looks rows, a cue, and Settings → Outputs.
- **Nothing says why.** A card shows the picture but not where it came from, so a surprise cannot be traced.
- **Setup and show-time are mixed.** Edge blend sits beside Go live; a volunteer can change the rig by accident.

The engine underneath (canvases, parts and shapes, ported from the reference) is sound. The fix is in what the page asks.

## Setting up the room: three ways, all optional

The Stage view (screens dragged to where they stand, 16 Dec) is the base every way below fills in.

1. **From a photo.** Kairo lights every screen in its own colour; one photo from the back of the room, front and
   centre, shows where each screen stands, its real shape (a "[" bracket is a "["), and the gaps. The photo stays
   behind the Stage view, so moods are seen on the real stage. Later: a coded pattern per screen also finds which part
   of an LED processor's picture lands on which piece.
2. **From a model.** A stage someone has already drawn: a front-view render is used like a photo (screens picked on
   it); a 3D file with named screen surfaces, or a mapping file from another video tool, places the screens and their
   pieces directly. Which formats depends on what churches use (to ask).
3. **By hand.** Drag and size screens; pick a shape (rectangle, bracket, arch, frame) without drawing a mask.

Nobody has to do any of them: screens not placed are arranged in rows, as before.

## UX rules

1. **Four words.** Screen, area, mood, theme. Look, cue, canvas, moment and keying leave the interface (they stay in
   the code). Joined screens replace canvases; "transparent background for a video mixer" replaces keying.
2. **One place for each control.** Every setting has one home; anywhere else only links to it. Settings → Outputs
   opens Screens.
3. **Ask in order.** The page has three tabs, left to right, each usable only once the one before makes sense: Room,
   Moods, Service. An empty tab says the one thing to do next, with the button for it.
4. **Click what you see.** Click a screen's picture to change its video; its words to change the area or theme.
   The right panel shows only what was clicked.
5. **Every card says why.** Under each screen: "Worship · waves.mp4 · Scripture in Headroom". A hand change says
   "changed by hand until The Word".
6. **Setup cannot break the show.** Room and Moods edit a preview. Only the Service tab changes what is live, and
   Room locks while a service runs (one click to unlock, with a note).
7. **Advanced folds away.** Edge blend, masks, corners, scaling and outputs for video mixers sit under "More", closed.
8. **Undo, not confirm.** Every change can be undone with Cmd/Ctrl+Z; only deleting a screen asks.

## The Screens page

Same layout and controls as Lights (`DESIGN_SYSTEM.md`): list left, picture middle, what is picked right.

- **Room.** Left: screens, "Add a screen". Middle: the Stage view (panels as the audience sees them; drag them
  together to join them into one picture). Pick a screen and its areas show on it, to draw and size. Right: name,
  where it goes, its areas and what each takes, then "More". "Show on the real screens" puts names and outlines on
  them.
- **Moods.** Left: mood tiles, "New mood". Middle: the room as it will look. Click a screen or area for its video
  (the picker), and set lights and theme on the right. "Also send" holds MIDI and sound.
- **Service.** Left: saved services (Sunday, Midweek). Middle: the parts, each with its mood as a small picture, the
  live one marked; big Now and Next cards above. One **Start**, then **Next**. Clicking a part's mood opens the mood
  picker. This replaces On air / Preview / Go live and the table built on 16 Dec.

Screen cards draw at once from what the main window knows, then swap in the live page.

## Order of work

Each step leaves the app working, keeps every setting, and is tried with real clicks before the next.

| Step | What | Done when |
|---|---|---|
| 1 | **Reorganise** today's controls into Room, Moods, Service with the four words, "why" lines on cards, More folded, instant cards. No new features; looks and cues are shown as moods | Every control from the walkthrough has one home; cards appear at once in the installed app |
| 2 | **Areas** on a screen; words go to the areas that take them | On the church wall, a verse and a song sit in the top quarter over a video, clear of the preacher |
| 3 | **Moods** with one video per screen or area, lights, theme | Picking Worship or Word changes wall and lights in one click |
| 4 | **Service**: saved services, Start, Next, auto-advance on time | The test below passes |
| 5 | **Complex sets**: Stage and Output views, many areas, odd shapes, the three ways to fill panels, light strips that follow the video, parts of multi-box slides | The photographed stage can be mapped and run |
| 6 | **NDI, Syphon, DeckLink video** (render engine) | Mood videos reach those outputs |

## The test

Someone who has never used Kairo, given no help, on a copy of the church's setup:

1. Find out what the LED wall is showing and why.
2. Make a "Prayer" mood with a calm video on the wall.
3. Give the Prayer part that mood.
4. Start Midweek and go to the next part.

Pass: all four, without a wrong turn that changes the live screens, in under five minutes. Run after steps 1 and 4.

## Open

- How the strips on such a stage are wired (DMX or video), and how many DMX universes they need.
- The wall's real size and the resolution its processor shows the computer.
- Whether side screens show the mood's video behind their words or a plain background.
