# Lighting

Kairo can drive stage lights: patch fixtures, make scenes, and have a scene come up when a slide or
an order-of-service item goes live. Settings → Lighting. Code: `src-tauri/crates/kairo-lighting`
(packets, patch, scenes, fades: no network code) and `kairo-server/src/lighting.rs` (sockets, clock,
routes); UI in `src/lighting.js`.

## What can call a look

A look (a `scene` in the code) is called by the same things that already run a service. Kairo also
drives the lights itself, so a church without a lighting program can still light the stage.

| Called from | How |
| --- | --- |
| A lighting program's cue | A scene can name a cue (page and name); it is sent once when the scene is called, as an OSC message to the address in Output (default this computer, UDP 21600) at `/live/<Page>/cue/<Cue>/activate`, with no arguments |
| A slide going live | right-click a slide → Lights |
| An item coming up | right-click an item → Lights; called once when the item goes live, not on every slide |
| A macro | the macro step "Lights: <scene>" (the actions list has Lights 1 to 9, blackout on and off) |
| OSC or a control surface | `/kairo/light-1` … `/kairo/light-9`, `/kairo/blackout-on`, `/kairo/blackout-off` |

Things to know: Kairo's lighting is off until turned on; a scene fades every fixture from where it is
(a fixture left out of a scene goes dark); a slide's own scene wins over its item's.

### Patch and scenes

- **Fixtures:** name, kind (dimmer 1 channel, RGB 3, RGBW 4), universe (counted from 1) and first channel.
  Overlapping channels in a universe are refused.
- **Scenes:** a level 0 to 100 and a colour per fixture, a fade of 0 to 60 s, optionally a lighting-program
  cue. RGBW takes the white part of the colour on the white channel.
- **Output:** Art-Net (UDP 6454) or sACN E1.31 (UDP 5568), to one IPv4 address (a node, or
  255.255.255.255), or for sACN `multicast` (239.255.x.y per universe). Art-Net sends universe − 1 (a
  console's "universe 1" is Art-Net 0). No names are looked up: addresses are IPs, checked before they are kept.
- **Sending:** 30 times a second during a fade, once a second otherwise (nodes drop a universe they stop
  hearing). Only universes that have a fixture are sent.

### Where each thing is called from

`POST /api/lighting/go {scene, fade?}` is the single entry. The page calls it for a slide or item
(`KairoLighting.onSlide`, from `sendSlide`), a macro step, an OSC remote action, or the Go button.
Saved: `settings.lighting` (the setup), `item.light` and `item.slideLights[index]` on service items.

### Not done

- A slide's scene is keyed by its position, so reordering a deck's slides doesn't move it.
- A scene is a full look; there is no tracking, chase or effect engine.
- Tested with a packet listener and by byte-exact unit tests, not with real lighting hardware.
