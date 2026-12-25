# Linked PCs

Several Kairo PCs on one local network, with one **director** and any number of **workers**.

- The **director** is the only PC that goes live. It runs the service.
- A **worker** prepares changes (a person with no distractions builds the order of service, lights, setlists). Nothing a worker does goes on screen.
- The speech engine and the microphone are never shared.

Code: `src-tauri/crates/kairo-server/src/link/`. UI: `src/link.js` (Settings, Linked PCs).

## Roles

| Role | Listens | Peers | Goes live |
|---|---|---|---|
| Standalone | no | none | yes (its own) |
| Director | yes, own port (default 7788, `KAIRO_LINK_PORT`, tries 10 ports) | many workers | yes |
| Worker | no | exactly one director | never |

- "Make this PC the director" is explicit and confirmed on the PC itself. A worker joins by typing the director's pairing code, so both sides confirm.
- Two directors are impossible: only a standalone PC can join; the joiner must send role `standalone`, the answer must say `director`; the `hello` frame re-checks roles on every connect; `normalize()` cuts any stored setup that breaks the rule back to standalone.
- A worker refuses to start a segment or fire a trigger on its own PC (`Link::live_refusal`, 409 with a plain reason).
- If the director drops, workers keep their data and keep working. Nothing goes live from a worker. They reconnect with 1 s to 5 s backoff and re-send what they prepared.

## What a worker can prepare (areas)

| Area | State |
|---|---|
| Order of service | wired (segments) |
| Lights | wired (scenes) |
| Setlists | wired (playlists; the director reloads the page to see them) |
| Moods | wired (the saved mood list, settings `clipGrid`; the page takes a change up at once) |

**Moods** travel as the mood window keeps them: name, theme, lights look, sound, colours, and what each screen and canvas does. A copy never puts anything up and never touches a screen's setup: a mood that names screens a PC doesn't have is kept, and those lines do nothing there. Which mood each part uses travels with the order of service. Media files, themes and MIDI cues don't travel, so a mood that uses one the other PC lacks can't play it there. The mood that is up on the director can't be changed from a worker. A PC that has never saved its mood list sends none.

Each item id must match `[A-Za-z0-9._-]{1,64}`. Content is at most 200 KB.

## Switches (default all off)

- Director, per worker, per area: **Accept**. Off means the change is refused with a plain reason.
- Worker, per area: **Send**. Off means nothing leaves.
- Director, per worker: **Show what is live**. Off means the worker gets no status.
- Director, per worker, per area: **Send my copy** (see below). Off by default.

The director's guard enforces Accept. A worker's Send switch is only a convenience.

## Changes and versions

Rule: **a worker's change goes in at once or is refused with a plain reason. Nothing waits for the director to pick.**

The director keeps a version per `area/item` (`v`, content fingerprint, origin PC, time). If the director edits an item itself, the next look sees the fingerprint differ and bumps the version, so no edit route needs hooking. A worker's change carries `base`, the version it last saw. What happens to a change:

| The item on the director | What happens |
|---|---|
| Not there (a new item) | Goes in. |
| Not there, but another item is exactly the same apart from its id | Nothing is added; logged "already here". Each PC makes its own starter order of service and setlist, so "Send everything" would otherwise copy them in twice. |
| An empty slot (nothing set in it yet: no songs in a worship section, no items in a setlist) and its segment not reached | Goes in, whatever version the worker saw. |
| Exists, its segment not reached, and `base` is the director's current version | Goes in (a last-minute note to a segment still to come). |
| Exists, and the director changed it meanwhile (`base` is old) | Refused: "it was changed on the director". |
| Exists, and its segment is live or already over | Refused: "it is live now" / "its segment is over". |
| Same content as now | Nothing happens. |
| Removed on the director, worker's `base` above 0 | Refused: "it was removed on the director". |

A refused change is not sent again until the item changes on the worker. The worker sees why in the status dot's list, and with "Send my copy" on it gets the director's version back.

A segment is **reached** when it has started (status live) or passed (done). Nobody edits the past or what is live. Only the order of service has a timeline; a look is reached while it is the one lit; setlists have no time, so they are never reached.

**Cut 4 Dec 2026:** newer versions with Compare / Use newer / Keep mine, Ready / Seen, undo, the changes list and "Differs from the director". The owner's call: nobody prepares the service on a second PC, so the review step had no user. Linking is for a PC that runs a part of the service (Lights).

## Live status (read-only)

Once a second the director sends workers a snapshot (segment, screen and its words, message, lights) if that worker's status switch is on. Workers store it and show it. They never apply it. On the main screen it takes the place of the worker's own order of service card (`service_strip.js`), whose buttons a worker can't use: the part, what is up, and whether the link is up (or why not: paused, or the clocks differ). Switching it off or pausing takes the last picture down.

## Protocol

- Transport: WebSocket on the director's link port, path `/link/ws`. Frames are `{"b": body, "m": mac}`, body `{"q": seq, "t": type, "d": data}`.
- Session key is HMAC(secret, "kairo-link-session-v1|" + dialer nonce). The MAC covers a direction byte plus the body. Sequence numbers strictly increase (replays refused). Max frame 320 KiB.
- A worker's `change` is answered `ack` (with the new `version`) or `nack` (`refused` with a reason, `invalid`, `off`, `paused`).
- Message types. Worker to director: `hello`, `ping`, `unlink`, `change`, `state`, `done`. Director to worker: `hello`, `ping`, `unlink`, `policy`, `ack`, `nack`, `status`, `copy`, `cue`. Anything else is refused. A live-looking type from a worker is logged as "a live action ... Workers can't go live."
- A ping every second, 3 s without one ends the connection (50 s for a Kairo from 4.9.1 or older).

## Security model

One central guard (`guard.rs`) wraps the whole link router:

1. Private addresses only (RFC 1918, link-local, loopback, IPv6 unique-local and link-local, IPv4-mapped).
2. A PC that is not a director answers 404.
3. Only `/link/pair/start` and `/link/pair/finish` are unsigned.
4. Everything else needs `x-kairo-peer`, `x-kairo-ts` (within 5 min), `x-kairo-nonce` and `x-kairo-sig` = HMAC-SHA256(secret, "kairo-link-v1\nMETHOD\nPATH\nts\nnonce"). Constant-time compare. Nonces are cached for 10 min. Every refusal gives the same "Not allowed.", with one exception: a PC that signed with the right secret but whose clock is more than 5 min off is told so (`x-kairo-why: clock`), and both PCs show it.
5. After the guard, `admit(role, type)` decides which message types each side accepts.

The main server stays on 127.0.0.1. Only the link listener is on the network.

### Pairing

The director shows a 6-digit code (120 s, single use, killed after 5 wrong tries, 8 starts per minute, 1 s lockout after a failure). SPAKE2 turns the code into a shared key without sending it. The worker proves first, then the director proves back. The long-term secret is derived from the transcript and never travels. It is stored in `app data/link/peers.json` (folder mode 0700 on Unix), not in settings.

### Discovery

The director advertises `_kairo._tcp` over mDNS. A standalone PC scans on request. A typed `address:port` always works. Only private IPv4 addresses from adverts are accepted.

### Limits

- Frames are signed, not encrypted. Anyone on the LAN can read the traffic (not forge it). Do not use on an untrusted network.
- Unlink tells the other PC if it is online. If it is offline, unlink it there too.
- The link listener accepts loopback connections (needed for tests and one-machine use).

## Sync layer is protocol-agnostic

An area is a list of items with plain JSON content: list, get, put, reach, empty. The sync layer knows nothing about what is inside. Lights carry whole looks (scenes) as content, so a new output protocol (USB DMX, console cues over MIDI or OSC, next to Art-Net and sACN) changes only how the director's lighting engine plays a look, never what a worker sends. The lighting protocols are not started here.

## The director's copy (worker pull, read-only)

A worker edits from the director's current version, so the director can send its items to a worker. The Lights PC uses this to get the director's looks.

- **Switch:** on the director, per worker and per area, "Send my copy". Off by default.
- **What flows:** every item of the area, with its version, as read-only `copy` frames, once and again whenever the item changes. Only the director can send one; a worker's `copy` is refused, and a PC that is not a worker ignores one. Nothing goes live and nothing is sent back by it.
- **What the worker does with it:** the director's copy wins. The item is made or brought up to the director's version, and the worker's next edit starts from it. A deletion or a move on a worker doesn't reach the director, and the next copy brings the item back.
- Worker pull is not a request: the director decides what is sent, by switch.

## Sync layer is protocol-agnostic

An area is a list of items with plain JSON content: list, get, put, reach, empty. The sync layer knows nothing about what is inside. Lights carry whole looks (scenes) as content, so a new output protocol (USB DMX, console cues over MIDI or OSC, next to Art-Net and sACN) changes only how the director's lighting engine plays a look, never what a worker sends. No lighting protocol work has started; it waits on the owner naming hardware.

## Decisions (owner: make the best decisions)

- Empty slot: nothing set in it (no look, theme, scenes or template; no setlist items; no light levels or effect).
- Worker pull: yes, read-only, behind the director's per-worker, per-area "Send my copy" switch, off by default.
- Deletions and reordering: do not sync; the director's copy wins.
- Director handover: unlink every worker, then make the other PC the director.
- Traffic: signed, not encrypted.
- First sync: baseline plus "Send everything" (new items go in; existing ones go in only by the rule above). With the director's copy on, a worker also gets the director's items.

## Live areas with owners (agreed 4 Dec 2026; Lights built, Screens planned)

Only Lights is in the code and the Live areas pane. Screens below is the plan; it gets a row in `LIVE_AREAS` the day it is built, not before.

Director and worker say who owns the **plan**. Live areas say who **runs** each part of the service. They replace "a worker never goes live" (`Link::live_refusal` becomes the case of a PC that owns no live area).

**Areas and owners.** Two live areas: **Screens** and **Lights** (the countdown stays with the director; see Timer below). Each has exactly one owner PC, the director by default. The director gives an area to a linked PC with one switch per area. Ownership is per area, so one PC may own any mix (lights and screens on one PC, or everything on the director as today).

**What an owner does in its area.**
- Screens: puts content up on its own outputs and clears it (slide, media, verse, message), and sets layout, mapping, scaling and LED walls.
- Lights: looks, chases, blackout, master.

**How screens get the picture.** No video crosses the network. The director sends the same small display messages its own output pages draw from (`output_links` uses them for OBS), and the Screens PC draws every frame itself at each screen's own resolution and frame rate, on the director's clock. Media files are copied ahead of time by the link and started in step. Outside feeds (cameras, other apps) would need real video sharing; later.

**Balance.**
1. The order of service leads. When the director starts a segment, every owner follows by itself: the countdown starts, the look fires, the screens change.
2. An owner may step in at any time. A manual change stays until the next cue, then the area follows the plan again.
3. No Hold switch (cut 4 Dec 2026): the next cue simply takes over, which keeps the owner's controls simple.
4. Everyone sees each area's state ("Lights: Warm").
5. The director has the final say: **Take back** per area; Clear all and Blackout on the director reach every PC.
6. An owner PC that drops keeps its area: its lights hold their look until it is back or someone on the director presses **Take over** (changed 17 Dec 2026; before, the director started driving them by itself).
7. Starting and ending segments stays with the director: one clock for everyone.

**Built: Lights** (`link/live.rs`, `lighting.rs` `elsewhere`/`run_cue`).
- The director gives Lights to a connected worker: `PUT /api/link/owner {area, peer}`; `peer` null takes it back. Kept in `peers.json` (`owners`). The worker learns it from `policy.runs` and keeps it (`runs`), so it still runs the lights after a restart with the director away.
- What is on the lights goes along when they change hands (`hand`), so the room doesn't change.
- **Only the PC that runs the lights sends them levels** (`lights_here`, checked in the sending loop). Two PCs sending to the same lights would fight.
- On the director, every live lighting action (a segment's look, a look pressed by hand, blackout, master, a chase, a mood's colours) goes to that worker as a `cue`. The page's answer says `runsOn`.
- The worker takes a `cue` only for an area it runs. A look or chase is found by id, then by name. Its operator may change the lights by hand at any time; the next cue takes over.
- The worker reports a `state` (look, chase, blackout, master, mood colours, whether sending is on) when it changes; the director takes it only from the PC that runs Lights.
- A worker that doesn't run Lights refuses live lighting actions with sending on (409); in Practice it may still try its looks.
- Unlinked by its director, a worker's sending goes off: the director has the lights again.

### What goes along with Lights

Giving Lights to a PC is one step. No switch is turned on for it; it follows from who owns Lights (`Store::gave_lights`), so taking Lights back ends it.

- **The looks**, with the lights they use, before the PC is told to put anything up (`send_looks`, then `policy`). Later changes follow within 3 seconds, and a look made a moment ago goes ahead of its own cue. These copies carry `keep`: a look changed on the lights PC stays as it is there, and a look the director has under a name that PC already uses isn't added twice.
- **The same light set up on both PCs** (same kind, universe and channel) is taken as one light. Any other clash refuses the look: the worker reports it in `state.refused`, the director shows it, and it is tried again every 3 seconds.
- **The order of service**, as `plan` in `status`: each part, its look and how far it has got. To look at only (Lights, Triggers); it is never written into that PC's own order of service.
- **What is live**, as with "Show what is live".
- Not sent: chases, cue buttons, which lights take the mood's colours, and how the PC is connected to the lights. Sending is switched on at the lights PC.
- Edits made on the lights PC don't come back to the director unless "Accept" is on for Lights.
- A Kairo from 4.9.1 or older would put the copies over its own edits, so it isn't sent the looks; the director says so.

### When the network fails (17 Dec 2026)

| What happens | What Kairo does |
|---|---|
| The other PC goes quiet | Each side pings every second; 3 seconds without a word and it is gone. |
| A cue isn't answered | Every cue carries a number and is answered `done`. None in 2 seconds: shown as missed, with **Send now** and **Leave it**. Never sent again by itself. |
| A cue is held up on the way | Older than 2 seconds on arrival, it is refused. The age comes from comparing with the quickest recent ping, so the two clocks needn't agree. |
| The PC slept, or everything arrives late | The connection is closed and made again. |
| The lights PC drops | Its lights hold. The director shows it on the status dot and in Lights, with **Take over**. Cues meanwhile are listed as not sent. |
| It comes back | Old cues aren't played. The director shows what is up there now. |
| It comes back with nothing up (Kairo restarted) | The look, brightness and colours the room had are put back. |
| The director drops | The lights PC carries on by hand. |
| The director's address changed | The lights PC looks for it on the network and tries every address it gives, then keeps the one that worked. |

Take over while the other PC is still on but unreachable: both may send until the link is back, when the lights PC stops by itself. Switch its sending off if the lights flicker.

A Kairo from 4.9.1 or older says nothing about pings in its `hello`: it gets the old 50 second limit and its cues aren't waited for.

**Timer: not built on purpose** (4 Dec 2026). A stage countdown is one more output on the director's PC (monitor outputs, Alerts to monitors), and once Screens exists the countdown goes wherever the screens are. A separate Timer area was built, judged not worth its weight, and removed. Revisit only if a church needs a stage manager to add time from their own PC.

**Before building Screens:** the screens, LED and show-control logic is ported from an open-source reference (Apache 2.0); our work is the UX.

## Not built

- Live areas: Screens (above). Timer stays with the director (see above).
- Slides and decks, themes and setup: not carried, and no switch is shown for them (cut 4 Dec 2026: switches that did nothing). Versions are in the sync layer, so adding an area is a new `Area` in `areas.rs`.
- The director role cannot be handed over without unlinking every worker.
- No encryption.

## Run two instances on one machine

Start from outside `~/Downloads` (the dev server hangs there). In two shells, give each its own ports and folders:

```
KAIRO_SERVER_PORT=7791 KAIRO_LINK_PORT=7795 KAIRO_UI_DIR=<repo>/src KAIRO_DB_DIR=<dir A> KAIRO_APP_DATA_DIR=<dir A> kairo-server
KAIRO_SERVER_PORT=7792 KAIRO_LINK_PORT=7796 KAIRO_UI_DIR=<repo>/src KAIRO_DB_DIR=<dir B> KAIRO_APP_DATA_DIR=<dir B> kairo-server
```

Then Settings, Linked PCs on A: make it the director, show a code. On B: scan or type the address, enter the code.

## Tests

`cargo test -p kairo-server --lib link::` covers the guard, roles, two-directors rule, default-off switches, Accept enforcement, bad changes, changes taken or refused, frozen segments, empty slots, the director's copy, workers refused live actions, and an integration test with two servers in one process (pair, wrong and reused code, connect, switches, create/edit/refused edit, live rejection, status, drop and reconnect, role mismatch, unlink on both sides).
