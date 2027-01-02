# A mood sets the whole room: plan

Status (18 Dec 2026): **steps 1 (all screens) and 2 (colours) are built, uncommitted, in one mood window built around the order of service (below); the assistant is a plan.** Builds on `SCREENS_MOODS_PLAN.md`, `ROOM_MOOD.md` and `LIGHTING.md`.

## The Moods tab

A mood is the room's look for a part of the service: the background on the screens, its colours, the room lighting (and sound).
It never changes how words, verses or lyrics look: that is the theme, and a screen's own style (Room → the screen → Style this
screen). Moods have no text and no overlays.

In the left, middle and right columns of Screens (`mood_window.js`, rules in `mood_logic.js`), opened by Room → Screens → **Moods** or a part's **Mood** cell in the order of service editor:

- **Creating is not editing:** a mood is made in a window of its own (`mood_new.js`): every screen in a grid, its background, colours,
  lights and sound on the right, locked until a screen is picked. Nothing exists until **Create mood**. A part with none shows only
  that button; the controls in Moods are for a mood that exists.
- **Left:** **General moods**, the ones no part uses, with **New mood** (the hand, a macro or a MIDI note puts them up, with or without an
  order of service); under it the order of service, one row per part with its mood's colours and name.
- **Several screens at once:** press **Change**, then tick the screens in the room, as many as wanted, until **Done**; the controls then set them all (`withParts`,
  `setParts` in `mood_logic.js`), and the rest keep what all screens have.
- **Right:** the picked part's mood (its own, or shared with Worship: moods are named and shared; "Give it its own copy" splits
  them), the background (all screens, and per screen: same, its own, or keeps what it has), colours, lights, sound.
- **Middle:** each screen as it will look with that background and the light colours. When the theme's words would be hard to read
  on the background (contrast under 3:1, `mood_logic.js` `readability`) the screen says "Words may be hard to read on this
  background." Nothing is changed for the operator.

Every part start changes the room through one path: Next part, Start service and the timed start (Start each part on its time) all end in
`startSegmentNow` → `POST /api/segments/:id/start` → the server sets the lights and broadcasts `column-call` → the main window
puts the mood up (`show_studio.js` `fire`). The timed trigger (`service_strip.js` `clockTick`) and the screens part run in the main
window; the server alone does the lights and MIDI.

### Own style

A screen whose own settings change how words look shows an **Own style** tag in Settings → Outputs, Room → Screens and the routing
view; hover says what it does ("Smaller words, reference only"), a click opens that screen's settings. Theme Studio's "Used by"
names it ("Lobby (own style)"). Text (`screens_logic.js` `ownStyleText`) and the tag (`own_style_tag.js`).

## The goal

A mood is a set of colours and pictures that the whole room takes at once: every screen except Monitors, and the lights.
The order of service starts it. The operator, or an assistant, can make one from a sentence ("warm and quiet for prayer").

## Today

| | Today | Gap |
|---|---|---|
| Screens | Every screen but the Monitors, with exceptions (step 1) | NDI, Syphon and DeckLink do not draw moving backgrounds yet (`SCREENS_MOODS_PLAN.md`, step 6) |
| Lights | The mood calls a saved look; each group takes one of the mood's colours or keeps its own | Not run on real lights |
| Video colour | As filmed, or in the mood's three colours | |
| Blends | Three suggested from the background, each colour then changed by hand | |
| Assistant | `fire_cue` starts a mood; `set_mood` only eases the lights that follow the screen | Cannot list, make or edit a mood, or recolour the screens |

## The model

A mood gains **colours**: `main`, `second` and `light` (#rrggbb, all optional). Everything in the mood can use them.

- **Screens.** A mood has one background for **all screens**, and any screen or canvas can have its own, or be left as it is.
  Monitors are never part of it. A screen added to the room later takes the "all screens" background.
- **Backgrounds.** Each has a switch, **Use the mood's colours**. Off: the file plays as it is. On: its dark parts take
  `main`, its mid parts `second`, its bright parts `light`. The file itself is not changed.
  It is off by default: tinting every screen automatically was built and cut on 4 Dec because it recoloured pictures
  chosen on purpose.
- **Lights.** A mood uses a saved look as it is, or the look's levels and aim with the mood's colours. Each light group is
  set once to take `main`, take `second`, or **keep its own colour** (front light on faces stays white).
- **Changing a colour** while the mood is up moves the screens and lights together, over the same fade.

## How step 1 works

It follows the reference app's structure: a moment is steps, "every screen plays X" on the main media layer, then the
exceptions; a screen a look does not name gets the default; stage screens are a separate kind.

- `mood.every` `{ layers }` says the mood covers every screen. Its picture is the cue's background clip, the
  main background each screen follows. `null` is a mood made before this: it sets only the screens it names.
- `mood.screens[id]` or `mood.canvases[id]` is an exception: its own settings, or `{ leave: true }`. One with its own settings
  and no picture takes the shared one.
- The rule is in one place, `screens_logic.js` `everyRow`, `moodRow`, `moodCanvas`, `canvasPlay`; the mood window's
  "All screens" row and the mood editor write it. Tests: `mood_every_screen.test.js`.
- The shared background goes to all outputs as `clips["*"]`; a screen left as it is gets its own entry with what it had. After
  Kairo's window is reloaded that is no longer known: a screen that is open keeps its picture, one opened later shows its theme.
- While the shared background is up, a theme's background is left out, as with a screen's own picture (`display.html`
  `pictureUp`). "Theme's background" (`{ kind: 'none' }`) takes it down.

## How step 2 works

- `mood.colors` `{ main, second, light }`; a background with `tint: true` is drawn in them (`src/mood_colors.js`, one WebGL
  context per page). Changing a colour while the mood is up eases over the same fade and keeps the same video playing.
- The server works out the lights from the same colours (`lighting.rs`); Lights → Controls → Colours says which colour each
  group takes. The editor reads the background to suggest blends.

## Backgrounds that come with Kairo

The 25 looping 4K videos are optional downloads, not part of the app. The app carries a still picture of each (`backgrounds/stills/<Name>.jpg`)
and a list with each video's size and SHA-256 (`kairo-server/data/background_catalog.json`). A video is fetched once, the first time it is
wanted, from the GitHub release `backgrounds-v1`, and kept in `backgrounds/` in the app data folder; that folder is looked in first, then
the one beside `src` (a development checkout still has the files there). They are drawn in grey, light and dark only, so the three colours
land exactly where they should. `GET /api/media/built-in` lists them with `here`, `bytes` and `still`; their files are served as the
read-only folder `kairo` (`/api/media/folders/kairo/file/…`), the address saved slides, themes, moods and screens already hold, so lighter
copies, posters and the app's own player work as for any other video. The folder can't be renamed in, uploaded to or unlinked, and is not
listed with the operator's folders.

How a download works (`kairo-server/src/backgrounds.rs`):
- Asking for one that isn't here (its file, its poster, `/api/media/prepare`) starts the download at once and answers with its still
  (`?poster=` and `?w=` get the still; the video itself is `202`; `prepare` says `downloading`). Downloads run one at a time, each into a
  `.part` file that is checked against the SHA-256 and renamed, so a half-fetched file is never served; an interrupted one resumes.
- `GET /api/backgrounds` (list, progress), `POST /api/backgrounds/{name}/download`, `POST /api/backgrounds/download-all`,
  `GET /api/backgrounds/stills/<Name>.jpg`. Only names in the list are accepted. The hub sends `backgrounds-changed` as one comes down.
- Never blank: the screens, previews and moods show the still (in the mood's colours) and swap to the video when it is here
  (`video_copies.js` `mayWait`, display.html `playSized`). Tiles of ones not here have a download mark and show the percent
  (`background_downloads.js`); **Download all** shows in the Kairo backgrounds folder while any are missing.
- After an update from 4.9.2 the videos are gone: twenty seconds after start, any that saved data (settings, playlists, segments…) already
  uses are fetched quietly, again later with no internet (up to 30 minutes apart) and at the next launch.
- To try it without the release: serve a folder of the videos from 127.0.0.1 (`python3 -m http.server 8099 --bind 127.0.0.1`) and start
  Kairo with `KAIRO_BACKGROUNDS_URL=http://127.0.0.1:8099` (only local addresses are accepted).

`WEARS` in `mood_colors.js` gives each its starting colours; a test fails if a video has none, or no still. Picked for a mood with no
colours, it gives the mood its own, and the lights follow. A mood that has colours keeps them. To add one: put the file in a folder, run
`node scripts/make-background-stills.js <folder>` (stills and the list), add its name to `WEARS`, and upload the file to the release
`backgrounds-v1` (`scripts/check-downloads.sh` checks every file in the list is there).

They have a folder of their own, **Kairo backgrounds**, in the Media tab, the Media Bin and the background picker, kept out of
All media and closed to uploads and renaming. Cards show them in their colours. Sent from the Media tab or Media Bin, they carry
those colours (`tint` on `POST /api/service/send-media`, checked to three `#rrggbb` codes by the server): the output draws them on a
canvas over the video (display.html `tintMedia`), and the operator preview does the same.

### Choosing colours

One field shows the colours in use and their name. A click opens every way to choose them: **Your colour** (one colour, the
other two made from it: `fromOne`), **Slide looks** (the slide creator's looks: `fromLook`, the one last used for slides first),
the blends read from the background, and **Fine-tune** (Main, Second, Light one by one), plus No colours.

What takes them is opt-in. Under the field in Background: **This background** (draw this background in them; Kairo's own
backgrounds always are). For the lights it is the mood's **Take the colours** switch under Lights (`lightsTake` on
the mood). The server sends a mood's colours to the lights only when it is on
(`lighting.rs colors_of`), and the page does the same when a mood is fired by hand, a macro, MIDI or the Director
(`lightColors`), and then only to light groups set to follow the mood in Lights → Controls → Colours.

The Lights section has the saved look and, when no light
group follows the mood, **Make all lights follow this mood** (every group takes the main colour, saved as Controls → Colours
saves it). With no lights set up it offers **Set up lights**, which opens Lights.

### What a mood changes

Background, colours, lights, sound. The window shows Lights and Sound sections only where they apply (no lights set up: a button
to set them up). Moods made earlier lose any words, overlay or shade they had when they are loaded (`clip_grid_logic.js` cleaning).

## Video: what it costs

Every screen and every preview decodes its own video. `src/video_copies.js` and `video.rs` (`Copy`) keep that small:

- Previews in the app play a silent 640 px copy and pause when out of sight or when the window is hidden.
- An output plays a copy of 1920 or 3840 px when the file is at least half as big again as the screen (or canvas). Until the
  copy is made it plays the original, then changes over at the same moment in the clip. The original is never changed.
- Copies are made when a background is chosen, one at a time, at low priority, in `media-cache` (12 GB at most, the ones unused
  for longest go first; none is made with under 1.5 GB of disk free).

Measured 16–17 Dec on the 8 GB M1, one background on 3 outputs and 4 previews, debug server, in a browser:

| | Frames dropped | Video memory (decoder + GPU process) | Memory left |
|---|---|---|---|
| 4K, no copies | about 43% | 5.3 GB | 11% |
| 4K, with copies (outputs 3840 px) | under 1% | 1.8 GB | 44% |
| 8K, with copies | about 1% | 1.5 GB | 33% |

After 24 mood changes the page held the same 4 videos and the same memory; leaving Screens left none.

## The assistant

| Tool | Does | Access |
|---|---|---|
| `get_room` | Screens, canvases, light groups, media, moods, what is up | Watch and suggest |
| `save_mood` | Makes or edits a mood: colours, backgrounds, lights look | Prepare |
| `start_mood` | Puts a mood up everywhere | Run the service |
| `set_mood` | Changes the colours of the mood that is up, screens as well as lights | Run the service |

A mood that is on screen is not edited by `save_mood`. Everything an assistant makes is an ordinary mood, editable by hand.

From the reference app: its assistant has palettes (named, or three colours), draws seamless loops in them, changes several
things as one undo step, and is told how the app fits together before it starts. It hands each screen's picture to a separate
lights app, which follows the colours. That lights app is not in the code we have, so how it picks colours is not known.

## Order of work

1. **All screens.** Built, see above.
2. **Colours.** Built, see above. The three colours, recoloured backgrounds, lights taking them. One place works out the result for each
   screen and light, so the order of service, a click and an assistant give the same room.
3. **Assistant.** The four tools, one undo per request.
4. **Later.** Loops drawn by Kairo in the mood's colours.

## To prove

- Video on several outputs holds its frame rate on the church PC (Windows) and in the app's own windows (measured in a browser on the Mac).
- Words stay readable over any three colours.
- Screens and lights change together on real lights. Nothing here has been run on real fixtures.

17 Dec, in a browser on the same Mac: twelve thumbnails of a 4K video took 1,168 ms and twelve video decoders, now 96 ms and none
(a still picture each). The Lights page, 24 lights, while colours ease: 8.4 ms and every button rebuilt five times a second, now
0.1 ms with only the stage's dots painted.
