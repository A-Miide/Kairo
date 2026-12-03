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

## Changes, versions, conflicts

- The director keeps a version per `area/item` (`v`, content fingerprint, origin PC, time). If the director edits an item itself, the next look sees the fingerprint differ and bumps the version. No edit route needs hooking.
- A worker change carries `base`, the version it last saw. It applies only if `base` equals the director's current version (for a new item: the item is absent and base is 0). Otherwise the director answers `nack: conflict`. The director's edit wins. The worker is told and chooses "Use mine" (rebase) or "Keep theirs".
- Same content again is a no-op ack.
- A worker's first scan of an area only records a baseline; existing items are not sent. Use "Send everything" for a first sync.
- Changes touch only the director's stored data, never what is on screen.

### Live items

A change to the live item (live segment, live scene) is **held**. It applies as soon as the item is not live. The director can also choose "Apply now" or "Decline". Held changes are checked every 2 s.

### Review and undo

The director sees a recent-changes log (300 kept) with the origin PC name, and can undo the last applied change per item. Undo is refused while the item is live.

## Live status (read-only)

Once a second the director sends workers a snapshot (segment, screen, message, lights) if that worker's status switch is on. Workers store it and show it. They never apply it.

## Protocol

- Transport: WebSocket on the director's link port, path `/link/ws`. Frames are `{"b": body, "m": mac}`, body `{"q": seq, "t": type, "d": data}`.
- Session key is HMAC(secret, "kairo-link-session-v1|" + dialer nonce). The MAC covers a direction byte plus the body. Sequence numbers strictly increase (replays refused). Max frame 320 KiB.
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

## Not built

- Deletions and reordering are not synced.
- Slides and decks, themes and setup: stubs.
- A worker cannot pull the director's copy. "Send everything" is the first-sync path.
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

`cargo test -p kairo-server --lib link::` covers the guard, roles, two-directors rule, default-off switches, Accept enforcement, bad changes, version conflicts, held live items, undo, workers refused live actions, and an integration test with two servers in one process (pair, wrong and reused code, connect, switches, create/edit/conflict/held/undo, live rejection, status, drop and reconnect, role mismatch, unlink on both sides).
