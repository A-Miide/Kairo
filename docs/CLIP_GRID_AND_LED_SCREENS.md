# Clip grid and LED screens: plan

Status (3 Dec 2026): plan approved. **Steps 1 to 3 and the page clip player (part of step 4) are built; the rest of step 4, and steps 5 and 6, are not**, see "What is built".

## What is built

- **Model** (`src/clip_grid_logic.js`, tested): columns, rows, clips, Layout conversion both ways, the normal screen plus optional walls.
- **Show tab** (`src/show_studio.js`): the grid, a moment inspector, a live dock with GO and Blackout. Rows offered today: Background (no video, first input, a named input), Words (Bible, Slide, Media, Timer) and Overlay.
- **Layouts:** the grid starts as the saved Layouts. "Use these as my Layouts" (off by default) makes the grid the master and keeps `settings.directorLooks` equal to its columns in order, so **Alt+1 to 9, the `director-layout-N` OSC addresses and macros load moment N** with no other change.
- **Triggers:** `column-1` to `column-9` over OSC and as macro steps fire a whole moment (layers and lights). A segment in the order of service can name a moment (tick it in the Show inspector); on start the **server** calls the moment's lights look (unless the segment has its own) and tells the page to put the layers up, so Next and Auto-Start work.
- **Page clip player:** Background and Motion cells can be a video or picture from the Media Bin, with opacity, blend (normal, add, multiply, screen), speed and loop. A moment sends them to the output page (`clips` part of `/api/look/apply`, remembered so a window opened later gets them); editing a live cell updates that row only, and "Clear this layer" removes it. Checked on screen with a real output page. **Not played on NDI, Syphon or DeckLink** until the GPU backend exists. Motion is Media Bin clips only, with no code-drawn set.
- **Preview and Program:** two small screens above the grid. Clicking a moment stages it in Preview (nothing is sent); "Send to Program" or GO puts it on the screens and calls its lights look. Program shows the moment that is live. Both draw the moment's clips; words and overlays show as labels, not as drawn text.
- Not built: MIDI on a moment, the LED tab's dock inside the Lights tab.

## Clip player: how steps 4 and 5 become buildable

Found by reading the code (3 Dec 2026):

- Ordinary screens (projectors, TVs, any output window) draw through the output page, `src/display.html`. It already plays a theme's background video in a real `<video>` (loop, muted) and has a slot for a live input (`src/display_video.js`). Several layered `<video>` and `<img>` elements with CSS opacity, blend mode and `playbackRate` need **no new engine**.
- NDI, Syphon and DeckLink get snapshots of that page plus, for a full-frame video background, one ffmpeg-decoded video laid under them on the GPU (`src-tauri/src/video_bg.rs`, `crates/kairo-compositor`: layers already have rect, crop, opacity and a fade). That path plays **one** video per output today.

So the clip player has two backends behind one clip model, built in this order:

1. **Page backend (first).** The output page keeps a small stack of clip layers (Background, Motion), each a `<video>` or `<img>` with opacity, blend (normal, add, multiply, screen), speed and loop. A column's clips are sent to the page the way a Layout's layers are today. Works on every screen type, runs in the browser pane, so it can be checked on screen with real input.
2. **GPU backend (second).** `video_bg.rs` generalises from one video to a few layers, so NDI, Syphon and DeckLink get the same clips. It has to be built and run on a Mac and a Windows PC with a GPU; that cannot be tested here.
3. **Wall mapping (third).** Slices of the canvas to regions of a screen: on the page backend by cropping and positioning the canvas per output window, on the GPU backend with the compositor's rect and crop.

Memory rules: only the clips of the column that is up are loaded; at most two moving clips and one picture at once; a clip that fails is skipped and logged, never fatal. The built-in motion set is five short loops drawn in code (no video files shipped), so there is nothing to license.

What the grid gets in step 4: opacity, blend, speed and loop per cell, plus the shared tempo (a clip's speed can follow the show's beat). Effects (colour shift, blur, mirror, brightness) are CSS filters on the page backend and shaders on the GPU backend.

## What is not built, and why

- **Step 4, layer controls and tempo.** Opacity, blend, speed and effects act on clips, and the Director cannot play file, picture or motion clips yet: its layers are the Kairo layers and the video input. A **clip player** has to come first; see "Clip player" above. Its page backend can be built and checked on screen; its GPU backend cannot be tested here.
- **Step 5, wall mapping.** Slicing the picture onto a wall needs the compositor to render per-screen canvases. Until then a mapping editor would send nothing.
- **Step 6.** Needs a real service on a real Director before Layouts are retired.


## Why

Kairo's pieces work alone and do not yet share one idea of "a moment in the service". Today:

- Director mode has **Layouts** (`src/video_looks.js`, saved in `settings.directorLooks`): which layers are on, the video input, the overlays and a screen theme. Nothing says what the lights do, and nothing maps a picture onto an LED wall.
- Lights have **looks** and a **cue grid** (`src/lights_studio.js`), called by segments, song sections, slides, macros and OSC.
- The **order of service** can call a look per segment (`src/service_strip.js`).
- **Linked PCs** (branch `feat/linked-pcs`, `docs/LINKED_PCS.md`) share the order of service and looks between a director and workers.

A church running an LED wall needs one grid that fires everything for a moment together, and a way to lay the picture out on the wall.

## The idea

**A column is a moment.** A **row is a layer.** A **cell is a clip.** Firing a column puts every layer's clip on screen, calls the moment's lights look, and sends its MIDI. Firing one cell changes one layer.

| Layer (row) | A clip can be |
|---|---|
| Background | a video loop, a picture, a motion graphic, or a live input |
| Motion | a loop laid over the background (particles, light leaks), with its own opacity |
| Words | a Kairo layer: slide, scripture, lyrics, timer |
| Overlay | lower third, alert, logo |

A column also carries the lights look and optional MIDI. Cells are optional; an empty cell leaves that layer as it was.

## Three parts

### 1. Clip grid (replaces Layouts)

- Each saved Layout converts to a column on first open: same layers, same theme, same video input. Nothing is lost. Alt+1 to 9 keep firing the first nine columns.
- Fire a cell or a whole column. Preview and Program work as in Director today: staged first, sent on a second action.
- The same grid serves the order of service (a segment names a column), MIDI, OSC (`/kairo/column-N`), macros and, later, linked PCs.
- Built behind a switch beside Layouts first; Layouts are removed only after a real service test.

### 2. Layer controls

- Per layer: opacity, blend (normal, add, multiply, screen), speed, loop or once.
- A few effects only, on the GPU: colour shift, blur, mirror, brightness. No effect chain editor.
- One **tempo** for the show, from MIDI clock or tapped, used by clip speed and by the lights' pulse effect, so screens and lights beat together.

### 3. LED wall mapping (optional)

- A **screen** is a to-scale canvas: pixel size, plus its place on the wall.
- A **slice** is a rectangle of the picture sent to a rectangle of a screen, with crop, rotate, flip and brightness. Several slices make one wall out of several processors or outputs.
- A test pattern (grid and corner marks) per screen, so the wall can be checked before service.
- The setup page reads left to right: screen, then which column or layer it shows, then which output it goes to. One page, three questions kept apart (decided 2 Dec 2026).

## Where it lives

- A **Show tab in the top bar** (not "LED": most churches have projectors or TVs), beside Lights and Theme Studio, opens the grid as a workspace of its own (the same overlay pattern the Lights tab uses). The grid is the middle, layer controls on the right, screens and wall mapping on the left.
- A **live dock** floats at the bottom of that workspace, like the Lights dock: GO, the column that is up, Blackout (screens to black), and a master brightness for the wall. The dock also shows when Lights is open, so one moment can be fired from either tab.
- Director mode keeps working as it does today until the grid replaces its Layouts.

## A church with no LED wall

Most churches have a projector, a TV or one screen. The grid is for all of them; only wall mapping is LED-specific.

- Out of the box there is one screen: the app's normal outputs, shown as they are today. No slices, no mapping, no extra setup.
- The wall tools (slices, to-scale canvas, test pattern) stay out of sight until someone chooses **Add an LED wall** in the screens list. Nothing about them appears otherwise.
- A column still fires layers, a lights look and MIDI on a plain projector. A church with only lights can use a column for the lights look alone.
- A church with several ordinary screens (stage monitor, lobby TV) uses the same list: each is a screen with its own column cells, and none needs mapping.

## How it connects

- A column fires the screens **and** its lights look. The look is an ordinary lighting look, so everything that calls looks keeps working.
- The order of service names a column, not a layout and a look separately.
- **Linked PCs** get designated roles: the presentation PC is the director and fires columns; the lights PC reacts to the column's lights look. Version 1 roles: presentation and lights. Designating roles is a separate piece of work on `feat/linked-pcs`.
- Lights keep following the screen's colour (existing feature), so a screen change still moves the lights.

## Rules this has to respect

- **Memory:** no growth on Windows. Clips stay as GPU textures from the compositor; no extra decoders held for unlit cells; frames pooled.
- **Free and on-device:** no hosted service. Clip content is the church's own files plus a small built-in set of generated motion.
- **No new run-time risk:** the old Layouts path stays until the grid has been used in a real service. A GPU or clip error is logged and the layer is skipped; it never stops the output.
- **Authorisation on the server** for every fire request, through the one guard that exists today.
- **Real footage and clean design:** built-in motion is code-drawn or generated by Kairo, with no faces and no stock mock-ups; the palette is the brand's.

## Order of work

1. **Data and conversion.** A column/row/cell model and a converter from `directorLooks`, with tests, fires nothing yet.
2. **Grid view.** Beside Layouts, behind a switch. Fire a cell, fire a column, Preview and Program.
3. **Triggers.** Order of service, MIDI, OSC, macros name a column. Column calls its lights look.
4. **Layer controls and tempo.** Opacity, blend, speed, the four effects, shared tempo.
5. **Wall mapping.** Screens, slices, test pattern, the one-page setup.
6. **Service test, then switch default and retire Layouts.**

Each step ships on its own and keeps the app working.

## Not decided

- Whether a column can hold more than one lights look (for example front wash and stage colour at once). Default: one look per column.
- Which built-in motion clips to include. Default: five, drawn in code.
- How wall mapping talks to hardware. Default: native output windows and NDI first; processors that need their own protocol later.
- Nothing here has been tested on a real LED wall, real lights or Windows.
