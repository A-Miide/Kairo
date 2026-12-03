# Lighting

Kairo can drive stage lights. Settings → Lighting holds the setup (where to send, the lights and their
groups); looks are made in the **Lights workspace** (the Lights tab in the top bar). A look comes
up when a song section goes live (Verse, Chorus …), or when a slide or an item goes live. Code:
`src-tauri/crates/kairo-lighting` (packets, patch, looks, fades and effects: no network code) and
`kairo-server/src/lighting.rs` (sockets, clock, routes); UI in `src/lighting.js` (setup, top-bar menu,
what calls a look) and `src/lights_studio.js` (the workspace). In the code and API a look is a `scene`.

## What the reference app does

Churchfront Screens (Swift, Apache 2.0; read in a local clone) has **no lighting engine of its own**.
Everything it does for lights is hand-off:

| Piece | Where | What it does |
| --- | --- | --- |
| Lightkey cue | `Control/Lightkey.swift`, `UI/ActionEditor.swift` | An action "Lightkey cue" is an ordinary OSC send to UDP 21600 with the address `/live/<Page>/cue/<Cue>/activate` and no arguments. The editor asks for the page and cue names. |
| Triggers | `Model/Models.swift` (`Action`), `Engine/ScreensEngine.swift` | Actions sit on a slide (fired when it goes live) or in a macro (run by hand, MIDI, OSC, a web remote). A "Lights: …" macro name or a send to port 21600 is shown as a **Lights** step in the run sheet (`UI/StepList.swift`). |
| Other apps | `Output/LightsShare.swift`, `Sync/SongLoudness.swift`, `Control/CueStackLink.swift` | A screen's picture is handed to their separate lighting product through shared memory; song loudness is analysed for it; a cue-list app is controlled over a local HTTP link. None of that is DMX. |
| Protocols | grep | No DMX, Art-Net or sACN anywhere. MIDI in, OSC and UDP/TCP/HTTP out are general, not lighting-specific. |

So their lighting is: **a Lightkey cue, fired by a slide, a macro, or the outside world.**

## What Kairo does

Everything above, plus its own DMX output, so a church without a lighting program can still light the stage.

| | Reference app | Kairo |
| --- | --- | --- |
| Lightkey cue by page and name over OSC | yes | yes: a scene can name a cue (page and name); sent once when the scene is called, to the address in Output (default this computer, port 21600) |
| Fires from a slide going live | yes (slide action) | yes: right-click a slide → Lights |
| Fires when an item comes up | no (slide actions only) | yes: right-click an item → Lights; called once when the item goes live, not on every slide |
| Fires from a macro | yes | yes: the macro step "Lights: <scene>" (the actions list has Lights 1 to 9, blackout on and off) |
| Fires from OSC / a control surface | yes | yes: `/kairo/light-1` … `/kairo/light-9`, `/kairo/blackout-on`, `/kairo/blackout-off` |
| Fixtures, patch, scenes, fades | no | yes (below) |
| Art-Net, sACN | no | yes |
| Master and blackout | no | yes |

Differences to know: Kairo's lighting is off until turned on; a scene fades every fixture from where it is
(a fixture left out of a scene goes dark); a slide's own scene wins over its item's.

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
- Tested with a packet listener and by byte-exact unit tests, not with real lighting hardware.

The Lights tab (shown once Send lighting is on) opens the workspace; its top row is the live controls: each look as a button, Blackout and the master level.
