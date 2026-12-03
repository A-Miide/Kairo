# Linked PCs: handover (3 Dec 2026)

Branch `feat/linked-pcs` (local only, not pushed), based on `e15979a` (`feat/show-control` tip). Full design: `docs/LINKED_PCS.md`.

## What it is

One director goes live. Workers prepare changes (order of service, lights, setlists) that land in the director's data only, never on screen. Director sets Accept per worker per area (default off). Worker sets Send per area.

Round 2 rule (owner): workers stage; nothing replaces the director's items silently.

- New item or empty slot: applies at once, marked Ready with who made it.
- Segment not yet reached and the worker started from the director's version: updated directly (last-minute notes).
- Director edited it meanwhile, or the segment is live or over: kept as a newer version. The director sees a "Newer version" flag, compares old and new, picks one.
- A segment that has started or passed is frozen for workers. The director's own pick is still allowed.
- Round 1's "held until not live" is gone; staging replaces it.

## Done and wired

- Roles, explicit director, two directors impossible, link drop leaves both working.
- Pairing (SPAKE2 with a 6-digit code), mDNS discovery plus typed address, one central guard.
- Areas: order of service, lights, setlists. Live status (read-only) to workers.
- Settings, Linked PCs pane (`src/link.js`).
- Segment cards (Timer) carry the Newer version and Ready flags (`link` field on `GET /api/segments`, director only).
- Tests: see the report; the link tests cover staging, frozen segments and ready slots.

## Stubbed

- Slides and decks, themes and setup: switch exists, "Not built yet".

## Defaults picked (owner can change)

Worker pull of the director's copy: not built. Deletions and reordering: do not sync. Director handover: unlink all workers, then make the other PC director. Traffic: signed, not encrypted. First sync: baseline plus "Send everything" (existing items arrive as newer versions, never replacing). Lights protocols (Art-Net and sACN exist; USB DMX, MIDI/OSC console cues later) are not started; the sync layer carries looks as plain content and does not care.

## Other findings

- The base commit did not compile: `Segments::get` was missing (called in `routes_library.rs`). Added it. `Segments::add` also takes an optional id now so a worker's id survives.
- Lighting engine state is process-global, so the two-servers test uses the service area; the lights adapter is tested alone.

## Not verified

- Windows (compiles by design, never run).
- A real two-PC network. Checked only with two processes on one Mac (mDNS found the director; pairing and switches worked in the UI).

## Owner questions

1. Should a worker be able to pull the director's current copy?
2. Should deletions and reordering sync?
3. May the director pick a newer version for a segment that is live or over (today yes, undo refused while live)?
4. Is "empty slot" right as "nothing set in it" (no look, theme, scenes or template; no setlist items; no lights levels or effect)?
5. Which hardware for lights, so the protocol order can start?
