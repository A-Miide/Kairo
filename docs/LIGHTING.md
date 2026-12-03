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
| A lighting program | A look can also name a cue (page and name) in Lightkey. It is sent once, as an OSC message to UDP 21600 at `/live/<Page>/cue/<Cue>/activate` (Output sets the address, default this computer), when the look is called. |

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
- **Output kinds** are a short list (`catalog::outputs`) so USB DMX dongles and console cues (MIDI, OSC) can be added
  later without changing the steps. Only network output exists now.

### Routes the guided setup uses

All checked by `Config::validate` before anything is kept.

| Route | Does |
| --- | --- |
| `GET /api/lighting/types` | The kinds of light and the output kinds. |
| `POST /api/lighting/add-light` | `{type, name?, universe?}` adds a light at the first free address; with `address` and `rdm: {node, uid}` it keeps the address a box reported. |
| `POST /api/lighting/moods` | Makes or remakes the five moods from the placed lights. Refused with no light placed. |
| `POST /api/lighting/discover` | Scans (one at a time). Returns `{boxes: [{name, ip, universes, lists_lights, lights}]}`. |
| `POST /api/lighting/blink` | `{fixture, on?}`. |

### What is not tested on real hardware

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
- A look is a full look (no tracking); effects are the two above, not a chase engine.
- Section looks are the same for every song; a song's own slides can still call their own look.
- Tested with a packet listener, a stand-in box and byte-exact unit tests, not with real lighting hardware (see "What is not tested on real hardware").
- USB DMX dongles and console cues are not built; the output list is ready for them.
- Moving heads have no aim-setting screen yet; the guided setup gives them a starting aim.

The Lights tab (shown once Send lighting is on) opens the workspace; its top row is the live controls: each look as a button, Blackout and the master level.
