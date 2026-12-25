# A camera that follows a person

A PTZ camera can keep a person in the picture: click them on Preview, or let a part of the service start it. Built on
`docs/VIDEO_CONTROL.md` and its safeguards.

On since 4.9.3, for Macs with Apple silicon. **No real camera has been tried yet.** Nothing shows until Director mode is on, and
nothing connects until a camera is set up. Kairo started with `KAIRO_CAMERA_CONTROL=0` (`video_control.rs`, `switched_on`) has
none of it: the pages load none of its files and `follow` is refused. The same goes for the pages on a computer that can't find
people (Windows, Linux, Intel Macs).

## Using it

1. Turn Director mode on and set the camera up under Inputs, in **Auto framing**.
2. Click the camera, then a person on Preview. A white outline shows whom it follows.
3. **Close**, **Waist up** or **Full length** sets the framing.
4. **Stop following** leaves the camera where it is.

Kairo has no buttons to move, zoom or save shots: the camera's own remote does that, and points it at the stage to begin with.
Stop following first, or the two work against each other. A live camera asks first ("… is live. Move it anyway"). One that
already follows goes on when it goes live.

**From the order of service:** the part's … menu → **Follow the preacher…** picks a camera and a framing. It starts with
the part, live or not, since the part said so beforehand, and ends when another part starts or this one stops. It follows
the person marked **This is the preacher** (kept until Kairo closes, never written to disk), or whoever is nearest the
middle. Director mode must be on, or no picture comes in. The choice stays on this computer, like its cameras: linked
computers don't get it.

## How it works

| Step | Where |
| --- | --- |
| Take a small picture (640 wide, at most ten a second), one at a time | `src/camera_follow.js` |
| Find people in it | `kairo-person-finder`, through `kairo-server/src/person_finder.rs` |
| Which one is ours, how fast to turn, tilt and zoom | `kairo-video-control/src/follow/` |
| Send it to the camera, and stop it when pictures stop | `kairo-video-control/src/control/following.rs` |

`follow::Session` has no clock, camera or network in it: pictures and times go in, orders come out. It is ported with the
same numbers from the program named in `docs/THIRD_PARTY.md`. `tests/follow_original.rs` replays recorded runs of that
program: over 15,000 numbers agree to within 0.0000001. `tests/follow.rs` has its own tests of the same.

Safeguards beside those in `docs/VIDEO_CONTROL.md`: with no new picture for 0.6 seconds the camera stops; if the person is
lost it holds still, then waits for them or a click; if the finder fails three times in a row, following ends with a message.

From the original's stage scan only the sums are ported (`follow/scan.rs`: whose picture is whose, and which shots fit).
Nothing in Kairo turns the cameras to look for people or saves shots by itself.

## API

On `POST /api/video-control/cameras/{id}`:

| Body | |
| --- | --- |
| `{ "action": "follow", "at": [0.4, 0.3], "size": "waist" }` | The person at that place (shares from the top left); without `at`, nearest the middle. `size`: `shoulders`, `waist`, `full`, or left out for the framing as it is. `"known": true`: the remembered person. |
| `{ "action": "follow-size", "size": "full" }` | |
| `{ "action": "remember-person" }`, `{ "action": "stop-following" }` | |

`POST …/cameras/{id}/picture` takes one JPEG (2 MB at most) and answers
`{ "ok": true, "following": true, "seen": { "phase": "following", "size": "waist", "nobody": false, "person": { "x": …, "y": …, "w": …, "h": … } } }`.
`GET /api/video-control` also says `shown` (the switch) and `canFollow` (a finder is here). In the status, a camera's
`following` is null or `phase`, `size` and `nobody`; `personKnown` says someone is remembered. A part keeps
`"follow": { "camera": "left", "size": "waist" }`.

## Finding people

The finder is a program of its own, so its memory is gone when nobody is followed. Kairo looks for `kairo-person-finder` in
`bin/`, or where `KAIRO_PERSON_FINDER` points. What it must do:

- **In:** a picture's length (4 bytes, little end first), then the JPEG. Until its input ends.
- **Out:** one line per picture. `P1 [ … ]` with the people, `[]` for nobody, or `E1 why`. Other lines are skipped.
- **A person** is `follow::Person`: `body` and `core` (head and torso) as `{x, y, w, h}`, `eye` as `[x, y]`, all shares of
  the picture from its top left. `scale` is the drop from eyes to shoulders. `hips` and `ankles`: in the picture or not.
  `facing`: -1 left, 1 right, 0 unknown. `shoulderSpan`: shoulder width over `scale`. `look`: numbers that lie close
  together for the same person. `outline`: true when only a box was found.
- It answers within 3 seconds, the first time within 20.

**Mac:** `scripts/build-person-finder.sh` builds `src-tauri/person-finder/main.swift` (Apple's Vision, nothing to
download). `--check` says whether it works. The release build
makes it, signs it and puts it in `bin/` (`build.yml`, `person-finder`).

**Windows has no finder yet**, so following is refused there with a message. It needs a program as above, with:

- A body-landmark model with eyes, nose, ears, shoulders, hips and ankles, and a licence that allows shipping it, run by
  ONNX Runtime (DirectML, or the processor). Check that it is light beside the speech engine.
- A model that turns a picture of a person into numbers, for `look`. The limits in `follow/identity.rs` (under 0.7 is the
  same person, and so on) were set for Vision's numbers: distances must be scaled to match. Without `look` it follows by
  place alone, and may change person when two cross.
- The same rules for `core`, `scale` and `facing` as `main.swift`, checked against the same pictures.

## Measured

On an 8 GB M1 with other work running, 22 Dec 2026, on drawn figures (Vision takes them for people):

- The finder gives the same people as the original's code: 5 of 5, places within 0.00001, looks within 0.0001.
- One picture (1280×720, three people): 41 ms typical, 84 ms at most. The first takes about half a second.
- Processor: about 1.6 seconds for 64 pictures, so about a quarter of one core at ten a second. Memory: 44 MB.
- In the whole app, with a pretend camera that turns and zooms and a drawn person: 9 pictures a second. The camera kept a
  walking person within 2.5 degrees of the middle, and zoomed in as they went away.

## Not tried

- **A real camera of any make.** Speeds, zoom and delay are the original's numbers for real ones.
- **Zooming out by itself**, as someone comes nearer. The replayed runs only zoom in, and drawn figures lose their landmarks
  close up, when the zoom is left alone. Add a run of it before relying on it.
- Real people, stage light, crowds, and two people crossing in front of a real camera.
- Beside a live service: with the speech engine running, both may want the Neural Engine.
- The Kairo app covered or minimised. In a hidden browser tab the pictures keep coming (`camera_follow_timer.js`), but the
  Mac may still suspend a hidden app window; the camera then stops and waits.
- Windows.
