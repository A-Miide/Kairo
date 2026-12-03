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
- If the director drops, workers keep their data and keep working. Nothing goes live from a worker. They reconnect with 1 s to 30 s backoff and re-send what is pending.

## What a worker can prepare (areas)

| Area | State |
|---|---|
| Order of service | wired (segments) |
| Lights | wired (scenes) |
| Setlists | wired (playlists; the director reloads the page to see them) |
| Slides and decks | stub: switch exists, "Not built yet" |
| Themes and setup | stub: switch exists, "Not built yet" |

Each item id must match `[A-Za-z0-9._-]{1,64}`. Content is at most 200 KB.

## Switches (default all off)

- Director, per worker, per area: **Accept**. Off means the change is refused with a plain reason.
- Worker, per area: **Send**. Off means nothing leaves.
- Director, per worker: **Show what is live**. Off means the worker gets no status.

The director's guard enforces Accept. A worker's Send switch is only a convenience.

## Changes, versions, staging

Rule: **workers stage; nothing replaces the director's items silently.**

The director keeps a version per `area/item` (`v`, content fingerprint, origin PC, time). If the director edits an item itself, the next look sees the fingerprint differ and bumps the version, so no edit route needs hooking. A worker's change carries `base`, the version it last saw. What happens to a change:

| The item on the director | What happens |
|---|---|
| Not there (a new item) | Goes in at once, marked **ready** with who made it. |
| An empty slot (nothing set in it yet: no songs in a worship section, no items in a setlist) and its segment not reached | Goes in at once, marked **ready** with who made it. No approval. |
| Exists, its segment not reached, and `base` is the director's current version | The worker updates it directly (a last-minute note to a segment still to come). Logged with the origin PC, undoable. |
| Exists, and the director edited it meanwhile (`base` is old) | Kept as a **newer version** beside the director's. |
| Exists, and its segment is live or already over | Kept as a **newer version**. |
| Same content as now | Nothing happens. |
| Removed on the director, worker's `base` above 0 | Not brought back; the worker is told, and can send it again. |

A segment is **reached** when it has started (status live) or passed (done). It is frozen for workers: no worker change touches it directly, whatever its version. Segments not yet reached stay editable. Nobody edits the past. Only the order of service has a timeline; a look is reached while it is the one lit; setlists have no time, so they are never reached.

### Newer versions

A worker's edit that is not applied is kept as a newer version (the worker's second edit replaces its first; at most 5 per item, 200 in all). The director sees:

- a **Newer version** flag on the item (on a segment's card in Timer; other lists can read `link.newer` from the item flags),
- a **Newer versions** panel in Settings, Linked PCs, with a Compare view of the director's copy and the new one (only the fields that differ),
- **Use newer** (asks twice; it goes in as the next version, from the worker's name, undoable) or **Keep mine** (nothing changes; the worker is told).

The pick is the director's own act, so it is allowed for a segment that is live or over; it never starts or stops anything. Undo is refused while the item is live. The worker sees "Waiting for the director" for items sent as newer versions, and learns the new version number when the director uses one.

### Ready

An item a worker made, or an empty slot it filled, shows **Ready** with the worker's name (card flag and Settings panel) until the director taps Seen or edits the item itself.

### Review and undo

The director sees a recent-changes log (300 kept) with the origin PC name, and can undo the last applied change per item.

## Live status (read-only)

Once a second the director sends workers a snapshot (segment, screen, message, lights) if that worker's status switch is on. Workers store it and show it. They never apply it.

## Protocol

- Transport: WebSocket on the director's link port, path `/link/ws`. Frames are `{"b": body, "m": mac}`, body `{"q": seq, "t": type, "d": data}`.
- Session key is HMAC(secret, "kairo-link-session-v1|" + dialer nonce). The MAC covers a direction byte plus the body. Sequence numbers strictly increase (replays refused). Max frame 320 KiB.
- A worker's `change` is answered `ack` (state `applied`, optionally `ready: true`, or `staged`) or `nack` (`conflict` for an item the director removed, `invalid`, `off`, `paused`, `unsupported`, `declined` when the director kept its own).
- Message types. Worker to director: `hello`, `ping`, `unlink`, `change`. Director to worker: `hello`, `ping`, `unlink`, `policy`, `ack`, `nack`, `status`. Anything else is refused. A live-looking type from a worker is logged as "a live action ... Workers can't go live."
- 15 s app ping, 50 s idle timeout.

## Security model

One central guard (`guard.rs`) wraps the whole link router:

1. Private addresses only (RFC 1918, link-local, loopback, IPv6 unique-local and link-local, IPv4-mapped).
2. A PC that is not a director answers 404.
3. Only `/link/pair/start` and `/link/pair/finish` are unsigned.
4. Everything else needs `x-kairo-peer`, `x-kairo-ts` (within 5 min), `x-kairo-nonce` and `x-kairo-sig` = HMAC-SHA256(secret, "kairo-link-v1\nMETHOD\nPATH\nts\nnonce"). Constant-time compare. Nonces are cached for 10 min. Every refusal gives the same "Not allowed."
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

An area is a list of items with plain JSON content: list, get, put, remove, reach, empty. The sync layer knows nothing about what is inside. Lights carry whole looks (scenes) as content, so a new output protocol (USB DMX, console cues over MIDI or OSC, next to Art-Net and sACN) changes only how the director's lighting engine plays a look, never what a worker sends. The lighting protocols are not started here.

## Defaults picked (owner can change)

- **Worker pull of the director's copy: not built.** Data flows worker to director only. A worker starts with its own items.
- **Deletions and reordering: do not sync.** A worker can never delete or reorder the director's items. The director's removal wins.
- **Director handover: unlink every worker, then make the other PC the director.** Explicit, confirmed on both sides.
- **Traffic: signed, not encrypted.** Fine on a church network the team controls; encryption would be a separate step.
- **First sync: baseline plus "Send everything".** What a worker has when sending is first switched on is not sent. "Send everything" sends every item: new ones arrive ready, existing ones arrive as newer versions, none replaces anything.

## Not built

- Deletions and reordering are not synced.
- Slides and decks, themes and setup: stubs. Versions and staging are in the sync layer, so they apply the day those areas are wired.
- A worker cannot pull the director's copy.
- The director role cannot be handed over without unlinking every worker.
- No encryption.
- The "Newer version" and "Ready" flags are drawn on segment cards only; lights and setlists show them in Settings.

## Run two instances on one machine

Start from outside `~/Downloads` (the dev server hangs there). In two shells, give each its own ports and folders:

```
KAIRO_SERVER_PORT=7791 KAIRO_LINK_PORT=7795 KAIRO_UI_DIR=<repo>/src KAIRO_DB_DIR=<dir A> KAIRO_APP_DATA_DIR=<dir A> kairo-server
KAIRO_SERVER_PORT=7792 KAIRO_LINK_PORT=7796 KAIRO_UI_DIR=<repo>/src KAIRO_DB_DIR=<dir B> KAIRO_APP_DATA_DIR=<dir B> kairo-server
```

Then Settings, Linked PCs on A: make it the director, show a code. On B: scan or type the address, enter the code.

## Tests

`cargo test -p kairo-server --lib link::` covers the guard, roles, two-directors rule, default-off switches, Accept enforcement, bad changes, staging, frozen segments, ready slots, undo, workers refused live actions, and an integration test with two servers in one process (pair, wrong and reused code, connect, switches, create/edit/newer version/use/keep/undo, live rejection, status, drop and reconnect, role mismatch, unlink on both sides).
