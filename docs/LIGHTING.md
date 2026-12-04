# Lighting

Kairo can drive stage lights. Settings → Lighting holds the setup (where to send, the lights and their
groups); looks are made in the **Lights workspace** (the Lights tab in the top bar). A look comes
up when a song section goes live (Verse, Chorus …), or when a slide or an item goes live. Code:
`src-tauri/crates/kairo-lighting` (packets, patch, looks, fades and effects: no network code) and
`kairo-server/src/lighting.rs` (sockets, clock, routes); UI in `src/lighting.js` (setup, top-bar menu,
what calls a look), `src/lights_setup.js` with `src/lights_setup_logic.js` (the guided setup) and
`src/lights_studio.js` (the Lights view and the workspace). In the code and API a look is a `scene`.
New to lights? Start at **Guided setup** below.

## What can call a look

A look (a `scene`) is called by any of these. Each ends in the same call, `lighting::call` on the server.

| What | How |
| --- | --- |
| A button | The Lights view's top row: each look as a button, Blackout and the master level. |
| A slide going live | Right-click a slide → Lights. Called each time the slide goes live. |
| An item coming up | Right-click an item → Lights. Called once, when the item goes live, not on every slide. |
| A song section | Verse, Chorus … each has one look for every song (the workspace's Song sections). |
| An order-of-service segment | The segment's Lights column. Called when it starts, by hand, Next or Auto-Start. |
| A macro | The macro step "Lights: <look>" (Lights 1 to 9, blackout on and off). |
| OSC or a control surface | `/kairo/light-1` … `/kairo/light-9`, `/kairo/blackout-on`, `/kairo/blackout-off`. |
| A Show moment | `column-1` … `column-9` over OSC and as macro steps fire a moment from the Show tab: its layers and its lights look together. A segment can also name a moment; the server then calls the moment's look (see `docs/CLIP_GRID_AND_LED_SCREENS.md`). |
| A lighting program | A look can also name a cue (page and name) in a lighting program that takes OSC. It is sent once, as an OSC message to UDP 21600 at `/live/<Page>/cue/<Cue>/activate` (Output sets the address, default this computer), when the look is called. |

Things to know: lighting is off until turned on (Practice, below); a look fades every light from where it is,
and a light left out of a look goes dark; a slide's own look wins over its item's.

## Guided setup

Lights view → **Guided setup** (also Settings → Lighting → Set up my lights). For someone who has never set up
stage lights. Five steps, each reachable from the row at the top: **Find, Place, Pick moods, Try in practice, Go live.**
Plain words throughout; "universe", "channel" and "DMX" appear only under **Advanced** (Go live). The
**Workspace** button in the same view is the original editor for people who know lights.

1. **Find.** *Find my lights* looks on the network (Art-Net, below) and lists the boxes that answer. Lights a
   box lists are added with one click. Everything else is added by hand from a short list of kinds
   (`catalog.rs`: single-colour light, colour wash, colour wash with white, three moving heads), each with a
   picture. Every light gets the first free address, so two lights never share a channel (the overlap check in
   `Config::validate` stays as the last word). *Blink* makes a light flash so it can be told apart.
2. **Place.** A top-down stage, back of stage at the top and the audience at the bottom. Drag a light from the
   list onto the stage; drag it again to move it, or off the stage to take it down. Arrow keys move a focused
   light; Enter puts a listed light in the middle. *Line them up* spreads the rest in a row. The place is the
   fixture's `x`, `y` and `placed`. No 3D, no camera.
3. **Pick moods.** *Make my moods* builds Welcome, Worship, Prayer, Preaching and Off from the placed lights,
   by type: colour washes get a colour and level, single-colour lights a level, moving heads a spot to aim at
   (Worship aims level with where each hangs, Preaching at the middle of the stage, Prayer leaves them dark).
   They are ordinary looks with ids `mood-welcome` … `mood-off`, so the order of service, slides, macros and
   OSC call them like any other. Making them again replaces only these five.
4. **Try in practice.** Click a mood and the lights on the stage picture take its colours and levels.
5. **Go live.** A checklist, then *Turn lights on*. *Back to practice* turns it off again.

### Practice

Practice is on until lights are turned on for real. It is not a second setting: it is `enabled` being off. While
off, the server still tracks the look that is up (so the picture can show it) but sends nothing to the network
and sends no lighting-program cue (`outgoing` in `kairo-server/src/lighting.rs`; a test holds this). A banner
on every step says "Practice: nothing is sent to the lights". Exactly two things reach the network in Practice,
each only when its button is pressed: **Find my lights** (a poll) and **Blink**. A blink in Practice sends the
one light's own channels alone, on its universe, for six seconds, and nothing else.

### Finding lights (Art-Net)

`kairo-server/src/lighting_discovery.rs`, with the packets in `kairo-lighting` (`discovery.rs`, `rdm.rs`).

- **Boxes.** An ArtPoll goes to the network's broadcast address on UDP 6454 and the replies are read (name, address,
  the universes each box outputs to). Kairo listens on Art-Net's port when it can share it, otherwise on any free
  port (replies sent straight back still arrive; replies broadcast to 6454 would be missed).
- **Lights behind a box (RDM).** Each box is asked to look for its lights again and for its table of them
  (ArtTodControl, ArtTodRequest). A box that answers is asked about each light (ArtRdm: device info, model name,
  label): its size, its address and its name. A light is added with the address it has; if that overlaps another,
  Kairo says so and asks for the light's own address to be changed (Kairo never writes an address to a light).
  A box that stays silent is shown as "can't list its lights" and the volunteer adds lights by hand.
- **Blink.** A light found through RDM is blinked with RDM's identify (on, then off by itself after eight
  seconds). Any other light blinks by its own channels (full white; a head's shutter opens).
- **sACN** has no discovery. It is only an output choice, under Advanced.
- **Output kinds** are a short list (`catalog::outputs`): network boxes (Art-Net, sACN) and USB adapters (below).

### USB DMX adapters

For churches whose desk and lights are on a DMX cable only: a small USB adapter on this computer
sends the lights. Output kind **USB adapter** (`protocol: "usb"`; `Config.usb` holds `port`, `family` and the one
`universe` it sends). Code: `kairo-lighting/src/usb.rs` (recognising adapters, the bytes of each family; no
serial port) and `kairo-server/src/lighting_usb.rs` (the port, the output logic, a `Link` trait the tests fake).

- **Finding.** The Find step lists serial ports with their USB ids (`GET /api/lighting/usb`) and shows
  "USB DMX adapter found" for a recognised one; *Use it* (`POST /api/lighting/usb/use`) makes it the output.
  The port named must be one the system lists, and the family is the recognised one unless Advanced sets it.
  An adapter can't list the lights behind it: lights are added from the picker and told apart with *Blink*
  (Practice still sends a blink, alone, so it reaches an adapter too).
- **Open type** (a plain serial chip): 250000 baud, 8 data bits, 2 stop bits. Kairo holds the line low for
  120 microseconds (the break), releases it for 20, then writes the start code 0 and 512 levels. It has no
  chip to repeat the frame, so Kairo sends all the time (every 33 ms) while this kind is in use.
  It cannot receive.
- **Pro type** (the adapter's own chip): framed messages, `0x7E`, label, length (low byte first), data,
  `0xE7`. Label 6 sends a frame (start code 0, then the levels, at least 25 bytes of data). The adapter
  repeats the last frame itself, so Kairo sends on a change and once a second. It can receive (step
  "Learn from my desk" below: label 8 asks it to report, label 5 is the frame it reports).
- **Recognising.** The common adapters share one chip maker's ids, so the product name decides: a name that says
  Pro ("DMX USB PRO", "ultraDMX", "DMXking") is Pro; "OPEN DMX", or the bare FTDI serial chip's own name, is
  Open; anything else is not offered. If an adapter is not recognised, nothing is offered and the output is not
  chosen for it (the family can be set by hand under Advanced once a port is in use).
- **One adapter, one universe.** Lights on another universe are not sent. A second port on a two-port model is
  not used.
- **Windows.** The adapter must show up as a COM port. Chip-maker drivers (the USB serial driver for the
  adapter's chip) make it one; if it doesn't appear, install that driver and replug. The open type needs a
  precise break; Windows timers are coarse, and the break is made by waiting in a tight loop, which has not
  been tried there. If lights flicker with an open type on Windows, a pro type is the fix.
- **macOS.** Both `/dev/tty.*` and `/dev/cu.*` names exist for one adapter; Kairo uses `cu`.
  Recent macOS versions include the chip maker's driver.
- **Linux.** Ports are listed without USB ids (the crate is built without `libudev`), so an adapter is not recognised
  on Linux until that is added.

### The light library (imported fixture definitions)

Find, *Add from the library*. For lights not in the short list of kinds. **Nothing is bundled**: the Open Fixture
Library's data has no clear licence for redistribution (finding in `docs/THIRD_PARTY.md`), so the volunteer brings
the definitions: the library's zip, a folder of its `.json` files, or single files. Code: `kairo-lighting/src/ofl.rs`
(reads one definition) and `kairo-server/src/lighting_library.rs` (import, storage, search).

- **Reading.** `fixtures/<maker>/<model>.json` is understood, with `manufacturers.json` giving makers' names (without
  it the folder name is tidied: `american-dj` becomes "American Dj"). A single file has no maker. Each *mode* (a channel
  layout the light can be set to) becomes a choice in the picker. Roles are read from the channel's capabilities:
  pan, tilt (and the first fine channel of each), intensity (dimmer), red, green, blue, white. Every other channel
  is held at a fixed value: the channel's own default, else where its shutter/strobe range is "open". A mode of
  only one dimmer, RGB or RGBW is the built-in kind; any other is a profile. Pixel-matrix modes and lights with nothing
  Kairo can set (smoke, fog) are passed over, with the reason shown.
- **A par with a strobe channel** is treated as a colour wash in moods, not a moving head: a light with no pan or tilt is.
- **Storing.** `lighting-fixtures.json` in the app's data folder (atomic save with a backup); at most 10000 lights;
  importing a light again replaces it. `POST /api/lighting/library/clear` empties it.
- **Routes.** `GET /api/lighting/library?q=` (up to 40 matches, each word in the maker or model; also the count),
  `POST .../library/import {files: [{path, text}]}`, `POST .../library/import-zip` (the zip as the body; only its
  `.json` members are unpacked), `POST /api/lighting/add-light {library, mode, name?, universe?}`.
- **Limits.** Files over 1 MB are skipped; bodies up to 64 MB.

### Physical sliders (MIDI faders)

*Try in practice*, *Physical sliders*. A MIDI controller with sliders (control changes) sets the level of a light or
the master level of a mood (any look). Click **Learn** on a mood or a light, move a slider, and that slider is
assigned (`POST /api/lighting/fader/learn {kind, id}`; it waits 20 s, `{cancel: true}` stops; `.../fader/clear {kind, id}`).
The mapping is saved in the setup (`faders`: MIDI channel, controller number, target) and checked by `Config::validate`
(a light or look that exists, no control or target twice). Code: `Config::assign_fader`, `Engine::set_light_gain`
and `set_scene_gain`, `lighting::on_control` (fed by `midi.rs`, which now also parses control changes).

- A slider scales only the level channels (a head's dimmer, or its colours if it has no dimmer; never pan, tilt,
  shutter or held values). A look's slider applies while that look is up and multiplies the light's own.
- Levels set by sliders are not saved; they start at full. Taking a slider off puts its light or look back to full.
  Levels are sent to the page (`status.gains`), so the stage picture in Practice follows the sliders.
- **Does not fight Practice or live.** A slider only changes levels. Whether anything is sent is still the one
  setting (`enabled`); with Practice on a moved slider sends nothing (a test holds this). Sliders do not
  turn lights on, change the look, or touch blackout or the master.
- The MIDI input is opened while any slider is mapped or one is being learned (Settings → Integrations → MIDI's
  "listen to" choice still picks the input). A slider's first move jumps the level to where the slider is.
- Trying Learn with no controller: debug builds have `POST /api/lighting/fader/test-input {channel, controller, value}`,
  a stand-in controller.

### Learn from my desk

*Pick moods*, *Learn from my desk*. With a **Pro-type USB adapter** in use, **Capture** listens to the
hardware desk for up to 3 seconds and saves what its lights are showing as a look with the name typed. Code:
`Output::capture` (`lighting_usb.rs`: asks the adapter to report what arrives on its input, label 8, and reads the
first good frame, label 5), `kairo_lighting::capture::look_from_levels` (turns 512 levels into a look) and
`POST /api/lighting/capture {name}`.

- Each placed or unplaced light reads its own channels, by its address in the adapter's universe: a single-colour
  light gives a level; a colour light a colour (scaled up to full) and a level (its brightest part; RGBW adds its white back);
  a moving head the same, with its dimmer as the level when it has one, and where it points (worked back from pan and
  tilt through its two set aim spots; none until those are set). Lights that are out are left out, so they go dark
  when the look is called, like any look. Lights in other universes are not in it.
- The look fades in 2 s, has the typed name (up to 40 characters) and appears with the other looks; the page shows it on the stage.
- Capture sends **no levels to the lights**. It sends the adapter one command, to report what it hears.
- If the adapter in use is an Open type (or none is chosen) the line under the heading says so in plain words:
  "This adapter can only send, not listen. A Pro-type adapter can."
- Connect the desk's DMX out to the adapter's **input** socket. The adapter should not also be the thing sending to the same lights.
- Debug builds have a stand-in desk: set the output to a USB adapter on the port `kairo-test-desk` and Capture
  answers with a canned frame (blue, orange, one single-colour light at 200).

### Chases (looks one after another)

Audit of what was there: the effects (Still, Slow fade, Pulse, Wave, Chase, Breathe, Sparkle) all run inside one look.
The existing "Chase" effect steps through the lights of a look, it never moves from one look to the next. So a chase
of looks is new.

- A chase is an ordered list of steps; each step is a look, how long to fade in to it, and how long to stay on it.
  "Start again at the end" loops it; without that it stops on the last look.
- Start, Stop and Next (tap to step now) are in the Lights step of setup and in the workspace. A chase works in
  practice too: the stage preview follows it and nothing is sent.
- Any other call of a look (a slide, a segment, a button, MIDI) stops a running chase, so a chase never fights
  the rest of Kairo. The chase does not survive a restart; it starts only when asked.
- Limits (checked by `Config::validate`): 20 chases, 32 steps each, stay up to 600 s, fade up to 60 s, every step
  naming a look that exists. Deleting a look removes its steps.
- The pure logic is `kairo-lighting/src/chase.rs` (`Player`: start, stop, tap, tick); the server ticks it in `run()`.

### Follow the screen

Lights in the groups you tick (Moods step, "Follow the screen") take the colour of what is up on the output.
Off for every group until ticked (`config.follow.groups`; the unnamed group is `""`, shown as "Lights").

- The colour is the background of the slide's look: a solid background's colour, or the middle of a gradient's two
  colours (`kairo-lighting/src/live.rs`, `screen_color`). No pixels are read, so a picture background, a clear
  background or a look with no background leaves the lights on the colour they had.
- The server reads it when a slide goes up (`send_service_slide`). Followed lights ease to a new colour over about
  two seconds, and in and out of following over about a second, so a change never snaps or flickers.
- A light follows only while the live look has it lit; a light the look leaves dark stays dark. A head keeps its aim.
  The look's effect does not run on a followed light.
- In Practice the stage picture shows the colour (the server tells the page about five times a second while it
  moves, `lighting-live`) and nothing is sent.
- Checked by `Config::validate`: at most 64 groups, names up to 40 characters, no control characters.

### Pulse with the music

Lights in the groups you tick (Moods step, "Pulse with the music") get brighter and dimmer with the sound coming in.
Off for every group until ticked (`config.pulse`: `groups`, `floor`, `ceiling`, `songsOnly`).

- The level is the peak of each audio frame Kairo already reads (`audio_stats::note_frame`, which both the page's audio
  and the server's own capture pass through, after its level control). The lighting loop takes the loudest since it last looked.
- The brightness is a share of the look's own level, between the dimmest (`floor`, default 40%) and the brightest
  (`ceiling`, default 100%). Quiet is the floor, never dark: the floor can't be set below 10%. Checked by
  `Config::validate` (10 to 100, dimmest not above brightest).
- It rises in about a tenth of a second and falls over about a second, so it moves with the music without flicker.
- "Only while there is singing" (on by default): the pulse moves only while the sound classifier hears singing
  (`music::SINGING`) or a song slide is up; speaking leaves the lights at the floor. Untick it to pulse to anything heard.
- A fader still scales a pulsing light; a light outside the ticked groups is untouched.
- In Practice the stage picture shows it and nothing is sent.

### Slide words out (UDP text)

When a slide goes up on the output, its words can be sent as plain text to a screen or app on the network.
Go live step, "Send slide words". Off by default (`config.slideText`: `enabled`, `address`, `port`; default `127.0.0.1:9000`).

- One UDP datagram of UTF-8 text per slide: the slide's own text with tags removed, lines kept, blank runs
  and trailing spaces trimmed, cut on a letter boundary at 1400 bytes so it never splits. A slide with no words sends nothing.
- It uses the same "sending on" setting as the lights: with the lights off (Practice) nothing is sent.
- The address must be an IPv4 address (255.255.255.255 reaches the whole network) and the port 1 to 65535;
  `Config::validate` refuses anything else before it is kept.
- It goes out from `send_service_slide`, so every slide put up (by hand, by Next, by the follower) sends it. Verses the
  Bible detector puts up do not go through this path and send nothing.

### Routes the guided setup uses

All checked by `Config::validate` before anything is kept.

| Route | Does |
| --- | --- |
| `GET /api/lighting/types` | The kinds of light and the output kinds. |
| `POST /api/lighting/add-light` | `{type, name?, universe?}` adds a light at the first free address; with `address` and `rdm: {node, uid}` it keeps the address a box reported. |
| `POST /api/lighting/moods` | Makes or remakes the five moods from the placed lights. Refused with no light placed. |
| `POST /api/lighting/discover` | Scans (one at a time). Returns `{boxes: [{name, ip, universes, lists_lights, lights}]}`. |
| `POST /api/lighting/blink` | `{fixture, on?}`. |
| `GET /api/lighting/usb` | `{adapters: [{port, name, family}], current}`: USB adapters seen. |
| `POST /api/lighting/capture` | `{name}` saves what the desk shows, as a look. Returns `{..., scene}`. |
| `POST /api/lighting/chase` | `{id, action: start\|stop\|tap}` runs a chase from `config.chases`. |
| `POST /api/lighting/usb/use` | `{port, family?, universe?}` sends the lights through that adapter. |

### Untested on real hardware

There is no lighting hardware in the test setup. Discovery is tested against a stand-in box written in the tests
(`lighting_discovery.rs`) that answers a poll, and optionally RDM, as the specifications describe; packet layouts
are held by byte-level tests. Not tried on a real box or light:

- That real boxes answer the poll and the table request in the timings used (1.5 s to answer, 2.5 s for a box to
  search again and to answer; a slow box may need a second press of *Find my lights*).
- RDM through real boxes (device info, model name, label, identify), and the broadcast address on a network with
  several adapters.
- The moving-head kinds. Their channel orders are common layouts, not any one product's, and their starting aim
  (pan 0.25 to 0.75, tilt 0.30 to 0.70 across the stage) is a guess; a head may point somewhere else until its
  aim is set in the workspace's data. Treat head moods as unverified.
- USB adapters, both families (open and pro): the break timing (especially on Windows), driver
  names in the Find step, the refresh rates, and receiving on a pro adapter. Only byte-level tests and a fake port.
- Imported fixture definitions from real Open Fixture Library files and zips of the whole library.
- MIDI faders and Learn with a real controller (tested with a fake source); the jump on a fader's first move.
- Learn from my desk with a real desk and adapter.
- Chases timing over a long run on a real rig.
- Slide words out: a real receiving screen or app on the network (tested with a loopback listener only).
- Pulse with the music on real audio and lights: the feel of the rise and fall, and how the singing gate behaves in a real service.
- Follow the screen: how a real light looks in the screen's colour, and the two-second ease on a real rig.
- The colour of a mood on a real light (the colours are chosen for the picture; a real wash may look different).

## The workspace and the patch

For people who know lights. Everything the guided setup makes shows up here too.

### Patch and looks

- **Fixtures:** name, group (Front wash, Stage …; empty is "Lights"), kind (dimmer 1 channel, RGB 3,
  RGBW 4), universe (counted from 1) and first channel. Overlapping channels in a universe are refused.
- **Looks** (the workspace): the stage shows each group; click groups, then a colour (the church's saved
  colours first, then whites and common colours, or any colour) and a brightness. Every light in a group
  takes the same setting. A fade of 0 to 60 s, optionally a lighting-program cue. RGBW takes the white
  part of the colour on the white channel.
- **Effects:** Still; Slow fade (each light drifts to its second colour and back once a period, easing at
  each end); Pulse (full on the beat, falling to 30% before the next; the beat is MIDI
  clock's tempo when it arrives, otherwise the look's own period). An effect starts once the look has
  faded in (it is scaled by how far the fade has got).
- **Song sections:** one look each for Intro, Verse, Pre-Chorus, Chorus (and Refrain), Bridge, Tag, Solo,
  Outro, for every song (`lighting.sections`). When a song slide whose label is that section goes live
  (clicked, followed, called by the guide track or MIDI markers), its look comes up unless it is already
  up. A slide's own look wins, then the item's look when the item first goes live, then the section's.
- **Order of service:** each segment can hold a look (`segment.light`, set in the order-of-service editor's
  Lights column or the workspace's Order of service list). The server calls it in `POST /api/segments/{id}/start`,
  so a segment started by hand, by Next or by Auto-Start brings its look up the same way. A song's slides
  going live afterwards still call their own looks.
- **Output:** Art-Net (UDP 6454) or sACN E1.31 (UDP 5568), to one IPv4 address (a node, or
  255.255.255.255), or for sACN `multicast` (239.255.x.y per universe). Art-Net sends universe − 1 (a
  console's "universe 1" is Art-Net 0). No names are looked up: addresses are IPs, checked before they are kept.
- **Sending:** 30 times a second during a fade or an effect, once a second otherwise (nodes drop a universe they stop
  hearing). Only universes that have a fixture are sent.

### Where each thing is called from

`POST /api/lighting/go {scene, fade?}` is the single entry from the page (`lighting::call` on the server, which a
segment start also uses). The page calls it for a slide or item
(`KairoLighting.onSlide`, from `sendSlide`: a slide's, an item's or a section's look), a macro step, an
OSC remote action, the top bar's Lights menu or the workspace's Go live.
Saved: `settings.lighting` (the setup, looks, `sections` and `swatches`), `item.light` and
`item.slideLights[index]` on service items. Editing a look that is live changes the lights at once.

### Not done

- A slide's scene is keyed by its position, so reordering a deck's slides doesn't move it.
- A look is a full look (no tracking); effects are the ones above, and chases of looks are in "Chases".
- Section looks are the same for every song; a song's own slides can still call their own look.
- Tested with a packet listener, a stand-in box and byte-exact unit tests, not with real lighting hardware (see "What is not tested on real hardware").
- Console cues (MIDI, OSC) as an output kind are not built.
- Moving heads have no aim-setting screen yet; the guided setup gives them a starting aim.

The Lights tab (shown once Send lighting is on) opens the workspace; its top row is the live controls: each look as a button, Blackout and the master level.
