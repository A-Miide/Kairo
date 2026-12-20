# Screens: gap analysis and plan

Status (3 Dec 2026): **plan approved; phases 1 and 2 built; phase 3 slice 1 (cues send MIDI and sound) built, the rest of phase 3 and later phases not.** See "Phase 1: what is built" and "Phase 2: what is built". It replaces the "Where it
lives" and "Order of work" parts of `docs/CLIP_GRID_AND_LED_SCREENS.md`; that doc stays as the record of what was built.

## The goal

Kairo runs the whole room: every screen, the lights and the sound cues, from one order of service, on one PC or several.
Every church's room is different (one projector; three side screens; a confidence monitor; an LED wall of an odd shape
and pixel size; lobby TVs; a stream), so the room is something the church **describes once**, and everything else
(looks, cues, the network) works from that description.

## What Kairo has today (audited 3 Dec 2026)

**Outputs** (`src/app_outputs.js`, `display.html`, `src-tauri/src/*`)
- Five kinds of output in five settings lists (main display, extra displays and the Monitor, NDI, Syphon/Spout,
  DeckLink) plus OBS text, and more than ten per-output maps (theme, layers, text-only, keying, fit, frames, monitor look,
  layout, mode), some in settings, some in localStorage.
- A display output is a full-screen page window on a monitor, matched by **its position**, not a stable hardware id.
- NDI, Syphon and DeckLink get **snapshots of that page** (redrawn on change, about 64 ms at 1080p) with one ffmpeg video
  and one camera laid under them on the GPU (`video_bg.rs`, `kairo-compositor`: layers with rect, crop, opacity, fade).
- Per-output routing of layers works well and is Kairo's strength (the order of service plus routing).
- Not there: a shared canvas sliced across outputs, spanning, edge blending, masks for odd shapes, rotation, test
  patterns, per-screen brightness; theme positions are fixed to a 1920×1080 design.

**Cues** (`routes_library.rs`, `service_*.js`, `lighting.rs`, `midi*.rs`, `osc.rs`, `macros.js`)
- A **segment** can call a lights look and a Show moment (on the server). An **item or slide** can call a look and a
  MIDI-out cue (on the page). A **song section** (guide track, MIDI marker) moves the slide and so fires those too.
- MIDI clock gives one tempo, used by the guide timing and the lights' pulse.
- OSC and macros reach about 40 actions; numbered ones (look, moment, Layout, macro 1–9) go **by position**.
- Not there: MIDI or sound on a segment; a moment's MIDI is never sent; no "play this track" anywhere; no
  next-segment action for OSC/MIDI; MIDI learn only for light faders; Alt+N loads a Layout without its lights; a
  moment's layers need Director mode on; remote actions and most cue firing need the main page open.

**Director, Layouts and the Show tab**
- Director Layouts (input, layers, overlays, theme) act on display outputs only, with Preview and Program iframes.
- The Show tab (built this week) has moments × layers, a page clip player (Media Bin videos and pictures with opacity,
  blend, speed, loop; not on NDI, Syphon or DeckLink), Preview/Program monitors, a placeholder for LED walls.

**Linked PCs** (branch `feat/linked-pcs`, worktree `kairo-link`, unmerged)
- Pairing by code over the local network (SPAKE2, signed messages, replay guard, one central guard). One director goes
  live; workers only prepare. Order of service, lights looks and setlists sync; slides and themes are stubs.
- No live events cross the link (only a read-only status once a second), no picture goes from one Kairo to another
  (NDI send only, no receive), traffic is signed but not encrypted, roles are only director/worker.
- Built on the same base as `feat/lighting-round2`; seven shared files, `lighting.rs` will conflict.

## The gaps, in one list

| # | Gap | Why it matters |
|---|---|---|
| 1 | No single model of "a screen" | Every feature reinvents outputs; settings are scattered and fragile |
| 2 | Displays matched by position | Re-arranging or swapping monitors can put the wrong picture on the wrong screen |
| 3 | No canvas, slices, spanning, masks, edge blend, rotation, test pattern | LED walls of odd shapes and two-projector blends cannot be done |
| 4 | Native outputs are page snapshots plus one video | LED processors and streams on NDI/DeckLink miss clips, cameras and smooth motion |
| 5 | Three things called "look" for screens (Layout, moment, output theme) | The operator cannot tell which one wins |
| 6 | A moment in the service needs settings in three places | Segment light, item light/MIDI, section look: the last one called wins |
| 7 | Sound has no cues | Walk-in music, stingers and tracks cannot follow the service |
| 8 | MIDI/OSC by position, learn only for faders | Reordering a list changes what a button does |
| 9 | Cue firing lives in the page | If the main window is closed or reloading, cues stop |
| 10 | PCs cannot share live events or pictures; no roles | A lights PC or an LED-wall PC cannot follow the presentation PC |
| 11 | No shared tempo | Clips and lights do not beat together |
| 12 | The Show tab is built around moments | The owner's point: the room's screens are the main thing, not moments |

## The plan

### Four ideas that hold it together

1. **The room.** One list of **screens**, each with what it is: name, kind (projector, LED wall, TV, stage monitor,
   stream, recording), pixel size, shape (crop, mask, rounded corners, edge blend), place on the stage plan (the same
   plan the Lights tab uses, so the set is built once), and where it goes (a display by hardware id, NDI, Syphon/Spout,
   DeckLink, a group of DeckLink tiles for an LED processor, or another Kairo PC). A new screen goes nowhere until it is
   patched, so it never takes over a display by surprise. **Three questions stay apart: what a screen is, what it
   shows, where it goes.**
2. **Screen looks.** One kind of look for screens, the same idea as a lights look: for each screen, which layers are on,
   its theme, its clips. Edited as a grid (a row per look, a column per screen, a small sketch in each cell). A screen
   a look does not mention shows everything, so one projector needs no setup at all. This replaces Director Layouts,
   moments and the per-output layer maps, converted on first open with nothing lost.
3. **Cues.** One cue = a screen look + a lights look + MIDI out + a sound (play, stop or fade a named track) + optional
   wait. The order of service calls cues (a segment, an item, a slide, a song section); so do OSC, MIDI notes (by
   learn), macros and buttons, **by name, not position**. Cues run on the **server**, so they keep working when a window
   closes, and they travel over the network to other PCs.
4. **Roles.** Each Kairo PC on the network has a role: **Presentation** (runs the order of service and sends cues),
   **Lights** (follows cues, drives the lights), **Screens** (follows cues, renders LED walls and extra outputs), **Stage**
   (confidence monitors), **Stream** (stream and recording). One PC can hold several roles; a church with one PC has them
   all. Every PC keeps working alone if another drops.

Canvases: background media can **span** several screens through a canvas (each screen takes a slice). The theme, words and
overlays go across it too (owner, 16 Dec 2026: a canvas is one display); **Words across them** turns that off for screens
that stand apart.

### The Screens tab (replaces Show)

- **Left: the room.** The screens list, grouped by kind, with "Add a screen". The stage plan button shows where each
  screen sits next to the lights.
- **Middle: every screen, stacked.** Each at its true shape and resolution, showing what it shows now, with a red edge
  while live. Preview and Program at the top. In Setup mode the middle becomes the canvas and slice map and the patch bay
  (each output, what feeds it, whether it has signal, a test pattern button).
- **Right: the picked screen**, its three questions as three groups: what it is (kind, size, shape), what it shows (the
  current look's cell for this screen), where it goes (the patch).
- **Bottom: the looks strip** (the grid). No GO / Blackout / master dock (removed 3 Dec at the owner's request): Preview's
  "Send to Program" fires the cue, and Blackout and master live in the Lights tab.
- Two modes, **Live** and **Setup**, so volunteers do not see the patch bay during a service; the church can lock parts
  of the live view, but Next, Previous and Clear always work.

### Order of work

Each phase ships on its own, keeps the app working, and comes with tests. Phases 1–3 can be built and checked here; 4
and 5 need real hardware and a second PC.

| Phase | What | Fixes gaps | Can be checked here |
|---|---|---|---|
| **1. One screen model** | `screens` list in settings, migrated from the five output lists and the per-output maps; displays by hardware id; pure logic + Node tests + Rust validation | 1, 2 | Yes |
| **2. Screens tab** | Rename Show → Screens; left room list, middle stacked screens with resolutions, right three questions; Live/Setup modes | 12 | Yes, in the browser |
| **3. Screen looks + cues** | Looks grid replacing Layouts/moments/per-output maps (converted, nothing lost); one cue model; segments/items/sections/OSC/MIDI/macros call cues by name; cue runner on the server; sound cues for the audio lane; next-segment action; MIDI learn for notes | 5, 6, 7, 8, 9 | Yes, except real MIDI gear |
| **4. Render engine** | Fixed-rate GPU compositor per output (the planned Director phase 3): clips, cameras and canvases on NDI/Syphon/DeckLink; canvas slices; shapes (crop, mask, corners, edge blend); DeckLink tile groups for LED processors; test patterns; shared tempo for clips and lights | 3, 4, 11 | Partly: needs a GPU PC on Windows and real LED/DeckLink gear |
| **5. Roles on the network** | On `feat/linked-pcs`: named roles, signed live cue events pushed in real time (not the 3 s sync), slides/themes/media sync, NDI receive so one Kairo can show another's output, encryption | 10 | Needs two PCs on one network |
| **6. Later** | Warping/corner-pin, per-screen colour and brightness matching, timecode, a separate output process that holds the screens if the app crashes | — | — |

### Phase 1: what is built

- `src/screens_logic.js` (tested, `src/screens_logic.test.js`): one list of screens read from today's settings, **without changing
  them**. A screen keeps the id its output already has, so every per-output setting (theme, layers, text only, keying, fit, frame,
  monitor look, layout) still finds it. Each screen answers three questions apart: what it is (kind, size, shape, place on the plan),
  what it shows (the output's own switches), where it goes (nowhere yet, a display, NDI, Syphon/Spout, DeckLink).
- The new fields live in `settings.screenSetup[id]` (kind, shape, place); nothing else in settings moved.
- **Displays are recognised by name and size**, not by position: swapping two different monitors keeps each picture on its own
  monitor; two identical monitors fall back to the nearest saved position; screens saved before names were kept still work as
  they did. With a name saved and no such display connected, the screen is "not connected" and no other display is guessed.
  The app now saves the display's name when a screen is pointed at it (`app_outputs.js`), and `liveScreenFor` uses the name when it has one.
- `check()` reports a display that is not connected, two screens on one display, and repeated names.
- Not done in phase 1: the OS gives no serial number, so two identical monitors cannot be told apart beyond position; shape, kind and
  place are stored and tested but nothing edits or uses them until phase 2 (the Screens tab) and phase 4 (the render engine).

### Phase 2: what is built (first part)

- The top-bar tab is **Screens** (was Show). Same overlay and design system as Lights.
- **Left:** the room's screens grouped by kind (Audience screen, LED wall, Stage monitor, Stream or recording) with their pixel
  size, and "Set up outputs" (opens Settings → Outputs, where screens are added, renamed and patched). Moments and the Layouts
  switch sit below, smaller.
- **Middle, top to bottom:** Preview, Program, then **every screen stacked**, each drawn at its own shape at one common height so a
  32:9 wall, a 9:16 banner and a 16:9 projector compare at a glance, with its resolution, ratio, where it goes, whether it is on air and
  how many layers it shows. Then the moments grid. No video plays inside the screen cards (a decoder per screen would grow memory).
- **Right:** the picked screen as three groups: what it is (name, kind you can change, size), what it shows, where it goes, plus a
  warning when a display is not connected or two screens share one. Picking a moment or a grid cell switches the right panel to the
  moment's settings, as before.
- Checked in the browser with real clicks, including a wide wall and a portrait banner added in memory.
- **Editing is in the tab now.** "Add a screen" (Display, Stage monitor, NDI, Syphon or Spout, DeckLink) uses the same menu items as
  Settings → Outputs, so a screen is made the same way. The right panel has the layer switches (Scripture, Slides and songs, Timer,
  Media, Overlays, Alerts, Video input) and, below, the screen's own editor (name, physical display, source name, resolution, theme,
  keying, fit, remove). It is the same editor Settings → Outputs shows, rendered in this panel, so nothing is edited two ways.
  Checked with real input: renamed a screen, added an NDI screen, set it to 3840 × 1080 (the stack redrew it 32:9), switched Alerts
  on and off, and removed it. OBS and the rest stayed under Settings → Outputs then; since 16 Dec 2026 Screens has them too. Settings → Outputs stays as the everyday page (same saved outputs, same editors), with a link here for canvases, moods and the room.
- **What a screen shows follows the app's own defaults** (Video input off, Alerts on only for a stage monitor), tested in
  `screens_logic.test.js`; the first version said "All layers" where the app really sent five of seven.
- **Not built yet in phase 2:** Live and Setup modes; the editor split into the three questions (it is still the Outputs editor
  under them); a to-scale canvas and slices; the screen cards showing the real picture; the "screens look" grid (phase 3).

### Phase 3, slice 1: what is built

- **A moment is now a cue**, and the word changed everywhere in the tab (list, grid, dock, messages). Saved moments keep their ids,
  names, clips and segment links; nothing was migrated away.
- **A cue carries MIDI and sound.** MIDI: one of the MIDI out cues from Settings → Integrations (the old unused `midi` field is
  gone from the model). Sound: play a named track from the audio lane, or fade the music out, or no change. Both are picked in
  the cue's right panel, with hints when MIDI out or the audio library is not set up.
- **One way to fire.** GO, a segment starting the cue, OSC `column-N`, macros and Alt+N all go through the same function, so all of
  them now send the cue's MIDI and sound. When a segment starts a cue the server still calls the lights; the page sends the MIDI and
  the sound (sound plays in the page, so it cannot move to the server).
- Checked in the browser: the cue's MIDI and sound were chosen in the tab, GO fired both with a real click, and OSC-style `fireAt`
  fired both too, plus "fade the music out". MIDI send and the track player were stubbed to record calls (no MIDI port or music files
  here), so a real port and real tracks are untested.
- **Still to do in phase 3:** per-screen looks (which layers each screen shows for a cue, as a grid of cues by screens; today a cue
  puts the same layers on every screen); cues called by name instead of position (OSC, MIDI notes with learn, macros); a
  next-segment action; the cue's MIDI sent from the server when no page is open; Alt+N and the Director's Layouts calling the cue's
  lights; retiring Layouts after a real service.

### Phase 3, slice 2: what is built (per-screen looks)

- A cue can name single screens (`screens: { <screen id>: { layers: { bible, slide, timer, media, overlay, message, video } } }`).
  Each layer is on, off, or not set. A screen not named, or a layer not set, is left as it is, the same rule an empty cell follows.
- Firing writes only the layers that really change, through the same call as the Outputs settings, so the screen keeps them until
  another cue or the operator changes them. They are not put back when Director mode ends.
- The Screens tab grid has a row per screen under the layer rows. Picking a cell opens that screen's seven switches in the cue's
  settings. A screen that was removed is said so, not dropped silently.
- Screen shapes and the Preview/Program pair are drawn about twice as large (shapes 200 px high, to scale).
- A small container across the top of the middle has one toggle per screen (name, and "On air" when live). A toggle that is on shows
  that screen's card in the middle; off hides it (the screen itself is untouched). Which are off is remembered on this computer.


### Phase 3, slice 3: what is built (cues by name)

- A cue answers to its name: letters and digits, one hyphen between words, at most 40 characters (`Sunday Worship!` is
  `sunday-worship`). Two cues with the same slug: the first in the list answers. A cue whose name has no letters or digits cannot be called by name.
- **OSC:** `/kairo/cue/sunday-worship` or `/kairo/cue-sunday-worship`. The server checks only the shape of the name; the page
  looks the cue up. An unknown name shows a problem line ("No cue is called ...") instead of doing nothing.
- **Macros:** a macro step can pick any cue by name (listed as "Cue: name"). A step keeps the cue's id-by-name, so renaming a cue
  breaks the steps that call it by the old name; they say so when they run.
- Settings → Integrations lists every cue's address next to the fixed ones.
- `column-1` to `column-9` and Alt+1 to 9 still call cues by position.

### Phase 3, slice 4: what is built (a MIDI note starts a cue)

- A cue can listen for one MIDI note (`midiTrigger`: channel 0 for any, or 1 to 16; note 0 to 127). The server (`midi.rs`) matches a
  note-on with velocity against every cue's note and tells the page to fire that cue, lights included. A release (velocity 0)
  starts nothing. A cue's note wins over the note map and section markers. Two cues on one note: the first in the list answers,
  and the cue settings say so.
- **Learn:** the button in the cue settings asks the server to listen for 30 seconds, then takes the next note played (the server
  keeps the last note heard, which the page reads from the MIDI status). No input plugged in, or no note: it says which.
- Kairo only opens the MIDI input while something needs it: a cue with a note, the note map, markers, a mapped fader, or a Learn.
- Checked: the matching rule (Rust tests), the saved note and the Learn flow on screen with a stand-in server answer. Not checked:
  a real MIDI device and the rebuilt server running together.

### Phase 3, slice 5: what is built (next segment)

- One action, `segment-next` ("Order of service: next segment"), does what the Next button in the service strip does: the segment
  after the live one starts, with its cue and lights, and the one before is finished with its real length recorded. At the last
  segment the service finishes. With nothing running or left it says so.
- It is in the page's action list, so a **macro** step can use it; **OSC** `/kairo/segment-next`; and the **MIDI note map** has
  "Next segment" on note 115 (move it in Settings → MIDI like the others).
- There is no "previous segment": the plan has no meaning for going back to a segment already marked done.

### Phase 3, slice 6: what is built (server-side MIDI)

- When an order-of-service segment starts a cue, the **server** sends the cue's MIDI cue (like the lights), so it goes out with no
  Kairo window open. A window that is open no longer sends it a second time for a segment start; a cue fired from the tab, OSC, a
  macro or a MIDI note still sends it from the page, as before.
- A MIDI cue that was deleted, or a failed send (no output chosen, device gone), is logged and shown as a problem line in any open window.
- **Sound** still plays in the page (the audio lane is a page player), so with no window open the cue's lights and MIDI go out and its sound does not.
- Not yet: sound with no window open.

### Phase 3, slice 7: what is built (Director Layouts do the whole cue)

- While "Use these as my Layouts" is on, a Layout the Director sends (Alt+1 to 9 stages one in Preview; Space or Send puts it up;
  choosing one in Settings) is a cue, so it now also does the rest of the cue: lights, MIDI, sound, clips and per-screen switches.
  Before, only the layers went up.
- The cue's own GO, segment start, OSC, macros and MIDI notes already did everything; a guard stops the Director's report that
  a Layout was sent from firing the cue a second time. Checked with a stand-in Director: lights once from the Director's send,
  once from the cue's own fire, none when the cues are not the Layouts.
- Alt+N itself still only stages the Layout in Preview; nothing goes out until it is sent.
- Still open: retiring Layouts once a real service has run on cues.

### Top bar: Room

- Lights and Screens sit under one **Room** button (a dropdown) after Theme Studio, so the bar has two fewer buttons (owner, 3 Dec: "too
  busy"). The two buttons keep their ids and behaviour; `src/room_menu.js` only opens and closes the menu and lights Room while one
  of them is open.

### What happens to what was built this week

- **Clip grid model** (`clip_grid_logic.js`) becomes the looks grid: rows (layers) stay, columns become looks, and the
  conversion from Layouts is reused.
- **Page clip player** stays as the clip layer of display outputs until phase 4 gives native outputs the same clips.
- **Preview/Program monitors** move into the stacked middle.
- **Show moments in the order of service** (`segment.column`) become cue calls; the migration keeps every link.

### Rules this keeps

- Free and on-device, local network only, no hosted service.
- One central guard for every request, and for every peer message on the network.
- No memory growth on Windows; only the clips of the look on screen are loaded.
- The old paths (Layouts, per-output maps) stay until the new ones have run a real service.
- No other product names in the app or docs.

## Phase 4 plan: the render engine

What exists (read 3 Dec): `kairo-compositor` (wgpu: Metal, Direct3D 12, Vulkan) draws a list of layers (source, rect, crop, opacity,
fade) into one canvas per output and reads it back asynchronously; `video_bg.rs` plays **one** ffmpeg video under an output's page
snapshots; NDI, Syphon/Spout and DeckLink senders take the bytes (`senders.rs`, `decklink.rs`: BGRA frames to a card, one card per
output). Display outputs are page windows, which is where the cue clip player lives today.

What is missing for LED walls and odd shapes: more than one clip per output, blend modes, a canvas bigger than one screen with
slices, shapes (rounded corners, masks, edge blend), rotation, brightness, test patterns, and one render tick that feeds several
DeckLink tiles together.

### Design

- **Scene per canvas.** A canvas is a surface of any size (a wall's full pixels, or one screen). A scene is an ordered list of layers;
  each layer is a source (clip, camera, page snapshot, test pattern) with rect, crop, opacity, blend mode and speed.
- **Slices.** A screen takes a rectangle of a canvas (`screen.canvas = { id, rect }`). Background media can span several screens
  through one canvas; words stay per screen, drawn at that screen's own size, so a lyric is never cut by a panel seam or a projector overlap.
- **Shape is a post step on the screen's own picture:** crop, rounded corners, a mask picture from the Media Bin, edge-blend ramps
  (with a gamma setting), rotation in 90° steps first, then brightness. These are the fields `screen.shape` already stores.
- **One tick per canvas.** All outputs fed by one canvas (the tiles of a wall, an NDI copy, a preview) are rendered on the same
  tick and read back from the same frame, so tiles never drift apart.
- **Pure geometry stays testable on any computer:** slice to crop rectangle, blend ramps, corner masks, fit modes, a tile grid
  numbering. GPU drawing is checked by rendering to a picture and reading pixels back (skipped where there is no GPU).
- **Memory stays flat on Windows:** only the clips of the cue on air are decoded; one ffmpeg per playing clip, capped; frames are
  pooled; canvases are capped in size and the cap is said in the UI.
- The old paths (page clip player, one background video, CPU mixing) stay as the fallback until the new one has run a real service.

### Slices, in order

| Slice | What | Needs hardware | Checked here |
|---|---|---|---|
| **4.1 Test patterns** | A pattern per screen from the Screens tab (grid with the screen's pixel size, colour bars, a numbered tile grid, full white/black). Rendered by the compositor to NDI/Syphon/DeckLink, and by the page for display outputs. | No | Yes, by reading the canvas back |
| **4.2 Shape step** | Rounded corners, mask picture, edge-blend ramps, brightness, 90° rotation, set from the screen's "What it is" group; the geometry in pure code with tests; shader pass on the canvas. | No | Yes, pixel checks |
| **4.3 Clips on native outputs** | Cue cells (background, motion, overlay clips) with opacity, blend, speed, loop on NDI, Syphon and DeckLink, through the compositor; page clip player kept for display outputs. Several ffmpeg sources, capped, closed when off air. | No | Yes, on NDI/Syphon readback |
| **4.4 Canvas and slices** | `settings.canvases`, a Setup mode in the Screens tab where each screen's slice is dragged over the canvas (true proportions), spanning media, words per screen. | No | Yes, readback per screen |
| **4.5 DeckLink tile groups** | A group of DeckLink outputs each taking a slice of one canvas on one tick, for an LED processor fed by several SDI or HDMI inputs; per-tile test numbering. | **Yes**: a DeckLink card and a processor or tile display | Geometry and timing only |
| **4.6 Shared tempo** | One clock (MIDI clock, tap, or a cue's bpm) that clip speed, loop points and the lights' pulse can lock to; shown as one number in the Screens and Lights tabs. | No | Timing tests |

**Order and why:** 4.1 first: it is what an installer needs on day one of a wall, it needs no media, and it proves the pipeline
(scene, canvas, readback, a sender) end to end. 4.2 and 4.3 then make odd shapes and moving media real on the senders that exist.
4.4 builds on both. 4.5 waits for gear, and 4.6 can happen any time after 4.3.

### Risks and how the plan handles them

- **The GPU on Windows (Direct3D 12) is the target and is not tested here.** Each slice has its GPU check as a test that runs on
  any machine with a GPU, and the first Windows run is on the list for the owner's church PC. The CPU path stays.
- **Page snapshots take about 64 ms at 1080p**, so words on native outputs do not move as smoothly as clips. Unchanged by this
  phase; native word drawing is a later option, not a requirement.
- **Syphon and Spout still copy through the CPU.** A shared texture is the real fix; it comes after 4.4 and only if a wall needs it.
- **A wall bigger than 4K** costs memory and readback time (a 7680×1080 canvas is about 33 MB per frame). 4.4 sets a size cap and
  says it; going beyond means a second canvas, not a larger one.
- **No signal feedback from an LED processor:** Kairo can show that a card is open and frames are going out, not that the wall lit up.
  The test pattern is how an installer checks.

### Decisions (owner, 3 Dec 2026)

1. **LED walls are fed both ways:** HDMI/DisplayPort to a processor (a display output) and DeckLink SDI/HDMI. So slices work on display
   outputs first (4.4 reaches display windows, not only native senders), DeckLink tile groups (4.5) follow when gear is at hand.
2. **One canvas up to 4K wide is enough for version 1.** The size cap is 3840 wide (and 2160 high), said in the UI; more means
   a second canvas, not a bigger one.
3. **The first Windows GPU run is on the church PC, with the old path one switch away** (`KAIRO_GPU_COMPOSITOR=0` today; a
   setting in the Screens tab's Setup mode before the first run, so no one edits an environment variable on a Sunday).
4. **Starts with 4.1 (test patterns).** 4.1 is built (3 Dec 2026): the output page draws the pattern over everything at its real pixel size (`src/test_patterns.js` geometry, `patterns` look part in `/api/look/apply`, kept by the hub), so display, NDI, Syphon and DeckLink all carry it through page snapshots. Picked per screen in the Screens tab inspector; never saved, cleared when the tab closes. Rest of phase 4 is not built.

### The Screens tab as built (3 Dec 2026)

Same shell and proportions as Lights. Left: screens by kind (dot = on air), canvases, "Join N screens into one picture" when two or
more audience screens are on no canvas. Middle: [On air | Preview] and **Send to screens** on top; the stage (every screen to scale
in room order, a canvas drawn as one wall with its screens in it); cue buttons below (click picks and previews, double-click sends).
Right: the picked screen, canvas or cue.

Canvases are the reference app's (`screens_logic.js`: `cleanCanvas`, `slice`, `split`, `partFrame`, `roomOrder`). Ours on top:
**Join** and ticking a screen on or off a canvas pack its screens side by side at their own pixel sizes (`sideBySide`) and size
the canvas to fit, so a portrait side screen is never squashed; **Split equally** stays as in the reference. Each output page
crops its own copy of the cue's background (`placeClips` in `display.html`), so the canvas size is only proportions today and
the 4K cap above applies once the compositor renders a canvas.

One picture, words included (`acrossMap`): the leftmost screen gives the theme, and the words style and shade are shared.
Every output page lays out the whole canvas and moves it so its own part is in view (`drawArea`, `placeAcross` in
`display.html`), so both halves of a line meet. A screen with its own background or panels stands on its own.
A mood holds such a canvas as one entry (`mood.canvases[id]`, `built`): picture, shade, words style and content switches, given
to whichever screens are on it when the mood goes up (`moodRows`). A mood's words style lasts as long as the picture that was
up with it (`liveMoodStyles`).

Ported 4 Dec 2026:
- **A canvas's own media** (the reference's `canvasMedia`): a canvas plays the cue's background, nothing, or its own Media Bin
  video or picture (canvas inspector, **Plays**). A cue can change it (a row per canvas under **What it changes**); it is kept
  in `settings.screenCanvases`, so it survives a restart. Each output page puts it in place of the background (`applyCanvasPart`).
- **Screen shapes** (the reference's `ScreenShape`): rounded corners, a mask picture from the Media Bin (white shows, black or
  clear hides) and edge blends with the projectors' gamma (screen inspector, **Shape**). `maskLayers` turns a shape into CSS
  mask layers multiplied together; the output page masks itself (`applyShape`, sent as the `shapes` look part), the Preview
  on the stage uses the same mask. The reference's "region" is the canvas part here.
- **Overlapping projectors**: a canvas's **Overlap** (0 to 50 % of a screen) lays its screens out in a row sharing that much
  and blends the shared edges (`blendRow`), for any number of projectors (the reference offers left and right of two).

- **In step without a shared player**: each output page plays its own copy of a canvas video, so a new video carries the
  time it started and every page on a canvas holds its copy to it (`phaseAt`, checked every 5 s, corrected past 80 ms).

Not ported: the `canvas`/`span` text commands (Kairo has no slide command language) and DeckLink tile groups (phase 4).

The stage is built once per opening and updated in place: a frame taken out of the page reloads, so a rebuild on every click
had reloaded every live copy (7 page loads per click with 7 screens; now none).

Open design point that answer 1 raises, to settle at slice 4.4: a **display** output is a page window, and the compositor does not draw
into windows yet (its phase 3, "screens as native windows"). Two ways for a display to show a slice of a canvas: the page crops a shared
video (simple, but two windows playing one file can drift apart), or a native window presents the canvas itself (in step, more
work). 4.4 starts with a measured drift test of the first, and builds the second if the drift is visible.

## Decisions for the owner

1. Names: the tab is **Screens**; screen setups are **looks** (as in Lights); the combined thing the order of service
   calls is a **cue**. Moments go away as a word.
2. Start with phases 1–3 here, phase 4 when a Windows GPU PC and LED or DeckLink gear can be tested, phase 5 after
   `feat/linked-pcs` and `feat/lighting-round2` are merged (they conflict in `lighting.rs`).
3. Roles for version 1: Presentation, Lights, Screens. Stage and Stream later.
