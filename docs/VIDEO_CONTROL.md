# Video switcher and camera control

Kairo can control an ATEM video switcher and PTZ cameras over the network: cut and fade, see what is live, move a
camera, keep shots by name and go back to them. This is the engine and its API.

Code: `src-tauri/crates/kairo-video-control` (connections, protocols, safety rules),
`kairo-server/src/video_control.rs` (saved setup, telling the pages, device search) and
`kairo-server/src/routes_video_control.rs` (routes). Where the code comes from: `docs/THIRD_PARTY.md`.

| Device | How | Usual port |
| --- | --- | --- |
| ATEM switcher | UDP | 9910 |
| `visca-udp`: Sony, BirdDog, newer PTZOptics, Panasonic in VISCA mode | VISCA over IP | 52381 |
| `visca-tcp`: PTZOptics and most budget cameras | VISCA over TCP | 5678 |
| `canon`: CR-N and other Canon PTZ cameras | HTTP | 80 |

The only page for it is auto framing in Director mode, under Inputs (`docs/CAMERA_FOLLOW.md`, which has the switch too). Moving a
camera by hand, its shots and the ATEM switcher have no page: they are here for whoever builds on the API.

Nothing connects, and nothing is searched, until a device is set up or a search is asked for.

## Safeguards

- **A move ends by itself.** A camera moves for one second after the last `move` or `zoom`. A page repeats the call
  about every 300 ms while the stick is held. If the page closes, hangs or loses the server, the camera stops.
- **Cut to live stops it.** A camera being moved by hand is stopped when it goes live, whoever made the cut (Kairo, the
  switcher's own panel, another program).
- **A live camera isn't moved** unless the call says `"allowLive": true`. Stop always works. "Live" means the
  switcher shows the camera's `switcherInput` on program, keys included. Without a switcher connection Kairo goes by the
  last thing it said, and a camera with no `switcherInput` never counts as live.
- **A stop gets there.** Over UDP it is sent until the camera acknowledges it (four times at most). One the camera had
  no room for is sent again. A camera that was moving when its connection dropped is stopped as soon as it is back.
- **Taking a camera out of the setup, or quitting Kairo, stops it.** Quitting waits up to 1.5 seconds for that.
- **Nothing is kept for later.** A command for a switcher that isn't connected is refused, not sent when it returns.
  Waiting orders are limited, and a newer move replaces an older one.
- **Only local addresses.** Hosts are private or loopback addresses, or plain names that resolve to one. No links, and no
  redirects are followed.
- **No passwords.** Kairo has no place to keep one safely yet, so a camera that asks for a login can't be used. A
  password sent here is dropped, not saved.

A crash or a power cut can't send a stop: a camera then moves until it reaches its end or someone stops it.

## API

Every route needs the page token, like the rest of `/api`. Errors are
`{ "error": "<code>", "message": "<sentence to show>" }`:

| Status | `error` | When |
| --- | --- | --- |
| 400 | `bad_request` | The call or the setup isn't valid. |
| 404 | `not_found` | No such camera or shot, or no switcher is set up. |
| 409 | `live` | The camera is live. Ask the operator, then repeat with `allowLive`. |
| 409 | `searching` | A search is already running. |
| 503 | `unreachable` | The device isn't answering, or another controller has it. |
| 503 | `busy` | Too many orders at once. |

`{ "ok": true }` means the order was accepted, not that the device has done it. What the switcher did shows in the status.

### Status

`GET /api/video-control`

```json
{
  "ok": true,
  "config": {
    "switcher": { "host": "192.168.1.10", "port": 9910 },
    "cameras": [{
      "id": "left", "name": "Left", "kind": "visca-udp", "host": "192.168.1.21", "port": 52381,
      "switcherInput": 2, "firstPreset": 0, "presetNames": {},
      "shots": [{ "id": "7f0c", "name": "Pulpit", "pan": 291, "tilt": -292, "zoom": 8192 }]
    }]
  },
  "status": {
    "switcher": {
      "link": "online", "problem": null, "product": "ATEM Mini Extreme ISO", "version": "2.30",
      "inputs": [{ "id": 2, "name": "Left", "short": "LEFT", "bus": true }],
      "mixEffects": [{
        "program": 1, "preview": 2,
        "transition": { "active": false, "position": 0.0, "style": 0, "frames": 25, "selection": 1, "barAtTop": false },
        "keys": [{ "onAir": false, "fill": 3, "cut": 3 }],
        "black": false, "fadingToBlack": false
      }],
      "dsks": [{ "onAir": false, "fill": 4, "cut": 4, "active": false, "tie": false }],
      "aux": [1], "macros": [{ "index": 0, "name": "Walk in" }], "macroRunning": null,
      "tally": { "program": [1], "preview": [2] },
      "recording": false, "streaming": "off"
    },
    "cameras": [{
      "id": "left", "name": "Left", "online": true, "control": true, "model": "",
      "live": false, "next": true, "moving": false, "storesPresets": true,
      "places": [{ "type": "shot", "id": "7f0c", "name": "Pulpit" }],
      "lastUsed": "shot:7f0c"
    }]
  }
}
```

- `link`: `off` (none set up), `connecting`, `online`, `offline` (`problem` says why; Kairo keeps trying).
- `online`: the camera answers. `control`: it takes orders. A Canon another controller has is online without control.
- `bus`: the input can go on program and preview.
- `recording`, `streaming` are `null` on a switcher without them. `streaming` is `off`, `connecting` or `on`.
- `places`: buttons in order. `preset` places are ones the camera keeps: `{ "type": "preset", "preset": 1, "name": "…" }`.

Changes arrive on the websocket as `{ "type": "video-control", "status": { … } }` with the same `status`, at most ten a
second. They go to the operator's pages, not to output or OBS pages. Read the GET once when the page opens. The `config`
isn't in the message.

### Set up

`POST /api/video-control/config` with what changes. Answers as the GET does.

```json
{ "switcher": { "host": "192.168.1.10" },
  "cameras": [{ "id": "left", "name": "Pulpit cam" }, { "name": "Right", "kind": "canon", "host": "192.168.1.22", "switcherInput": 3 }] }
```

- A part left out (`switcher` or `cameras`) stays as it was. `{ "switcher": { "host": "" } }` takes the switcher out.
- `cameras` is the whole list: one left out of it is stopped and taken out.
- For a camera whose `id` is known, a field left out stays as it was, shots included; `null` clears it. A new camera
  needs no `id`; it gets one. A new `kind` takes its usual port unless the call gives one.
- `firstPreset` is 0 or 1: how the camera numbers its presets. If preset 1 brings up the wrong place, try the other.
- `presetNames`, `{ "1": "Pulpit" }`, gives a VISCA camera's own presets buttons. A Canon says its own.
- Limits: 16 cameras, 100 shots each, names up to 60 characters.

A name, a shot or an input number changes without reconnecting. `POST /api/settings` ignores `videoControl`.

### The switcher

`POST /api/video-control/switcher`. `me` (0 to 3) picks the M/E and may be left out for the first.

| Body | |
| --- | --- |
| `{ "action": "preview", "input": 2 }`, `{ "action": "program", "input": 2 }` | |
| `{ "action": "cut" }`, `{ "action": "auto" }`, `{ "action": "fade-to-black" }` | Fade to black again brings the picture back. |
| `{ "action": "transition-position", "position": 0.5 }` | The T-bar, 0 to 1. |
| `{ "action": "transition-style", "style": 0 }` | 0 mix, 1 dip, 2 wipe, 3 DVE, 4 stinger. |
| `{ "action": "transition-rate", "frames": 25 }` | 1 to 250. |
| `{ "action": "next-transition", "selection": 1 }` | Added up: 1 background, 2 key 1, 4 key 2, 8 key 3, 16 key 4. |
| `{ "action": "key", "key": 0, "on": true }` | Counted from 0. |
| `{ "action": "dsk", "dsk": 0, "on": true }`, `{ "action": "dsk-tie", … }`, `{ "action": "dsk-auto", "dsk": 0 }` | |
| `{ "action": "aux", "aux": 0, "input": 2 }` | |
| `{ "action": "macro", "index": 0 }`, `{ "action": "stop-macro" }` | |
| `{ "action": "record", "on": true }`, `{ "action": "stream", "on": true }` | Streaming goes out to the public: ask first. |

### A camera

`POST /api/video-control/cameras/{id}`. Add `"allowLive": true` to move one that is live.

| Body | |
| --- | --- |
| `{ "action": "move", "x": 0.5, "y": 0, "speed": 1 }` | -1 to 1 each way; right and up are positive. `speed` 0.25 to 2. Repeat while held; `x` 0 and `y` 0 on letting go. |
| `{ "action": "zoom", "z": 0.5, "speed": 1 }` | -1 wide to 1 tight. Repeat while held; 0 on letting go. |
| either, with `"durationMs": 200` | Moves that long and stops (50 to 5000), with no repeating: for a nudge button. |
| `{ "action": "stop" }` | Pan, tilt and zoom. |
| `{ "action": "focus-once" }`, `{ "action": "auto-focus", "on": true }`, `{ "action": "home" }` | |
| `{ "action": "shot", "shot": "7f0c" }` | A shot by id or name. |
| `{ "action": "preset", "preset": 1 }`, `{ "action": "store-preset", "preset": 1 }` | Kept on the camera, 1 to 255. A Canon can't store one from here. |

`POST /api/video-control/stop` stops every camera being moved by hand or following a person.

`GET /api/video-control/cameras/{id}/position` answers
`{ "ok": true, "reading": { "position": { "pan": 291, "tilt": -292, "zoom": 8192 }, "panDegrees": 20.21, "tiltDegrees": -20.28, "viewDegrees": 12.97 } }`.
The degrees assume a common camera of its kind and may be off on others. `position` is the camera's own count.

### Shots

A shot is an exact place, kept by Kairo and not on the camera.

- `POST /api/video-control/cameras/{id}/shots` with `{ "name": "Pulpit" }` keeps where the camera points now. Without a
  name it is "Shot 1", "Shot 2" and so on. With `"shot": "<id>"` it saves over that one.
- `POST /api/video-control/cameras/{id}/shots/{shot}` with `{ "name": "Choir" }` renames it.
- `DELETE /api/video-control/cameras/{id}/shots/{shot}`

Each answers `{ "ok": true, "shot": { "id": …, "name": …, "pan": …, "tilt": …, "zoom": … } }`.

### Finding devices

`POST /api/video-control/discover` takes about four seconds, changes nothing, and answers
`{ "ok": true, "found": [{ "kind": "switcher", "host": "192.168.1.10", "name": "ATEM switcher" }] }`.
It asks every address on the /24 networks this computer is on for a switcher and a Canon camera, and listens for what
announces itself. `kind` is `switcher`, `canon-camera`, `ndi-source` (often a PTZ camera, which then usually takes
VISCA), `blackmagic-device` or `web-page`. VISCA cameras that announce nothing are not found: their address is typed in.

## A shot for a part of the service (not built)

A part can have a camera follow the preacher (`docs/CAMERA_FOLLOW.md`). Going to a shot is not built.

The smallest hook, so that a part of the order of service can choose a shot and an input:

1. **The part keeps** one optional field, `"video": { "camera": "left", "shot": "7f0c", "input": 2 }`. Each is optional;
   without `input`, the camera's `switcherInput` is used.
2. **`library.rs`, `Segments::update`**: add `"video"` to the list of kept fields, beside `"follow"`.
3. **`routes_library.rs`, `start_segment`**: after the `look` block and beside its `serviceMoods` check, not inside
   it, when `start` gave no error:

   ```rust
   if let Some(v) = app.segments.get(&id).map(|s| s["video"].clone()).filter(Value::is_object) {
       crate::video_control::call(&app, &v);
   }
   ```

4. **`video_control::call`** (to write): send the shot with `allow_live` false, then put the input on **preview**. It never
   cuts. A failure is logged and doesn't stop the part from starting.

A camera already live isn't moved, so a part should name one that isn't on screen as it starts. Cutting by itself would be a
separate, later choice of the operator, and has to wait until the camera has arrived.

## Tests

`cargo test -p kairo-video-control` from `src-tauri`; everything runs against pretend devices on this computer.

- `tests/against_original.rs`: the same list of calls gives the same bytes and requests, in the same order, as the program
  this was ported from (`tests/original/commands.txt`), for the switcher and all three kinds of camera.
- `atem.rs`: the switcher state after each of 26 steps of a recorded session matches the original's.
- `tests/follow.rs`, `tests/follow_original.rs`, `tests/follow_camera.rs`: following a person (`docs/CAMERA_FOLLOW.md`).
- `tests/safeguards.rs`: the original's camera safety tests, and one for each safeguard above.

## Not tested on real devices

Everything above was checked against pretend devices only. Before a service relies on it, try on the real ones:

- The ATEM: connecting, names, cut and auto, and picking up again after its power is off and on.
- Each camera: direction, speed, stopping (also by closing Kairo mid-move), going back to a shot, and `firstPreset`.
- How firmly a real camera acknowledges a stop over UDP.
- A camera with a login; Canon models other than the CR-N.
- The device search on a church network, and all of it on Windows, where the firewall may ask first.

Left out of this round: exposure and white balance, deleting a camera's presets, and camera pictures.
