# Linked PCs: handover (3 Dec 2026)

Branch `feat/linked-pcs` (local only, not pushed), based on `e15979a` (`feat/show-control` tip). Full design: `docs/LINKED_PCS.md`.

## What it is

One director goes live. Workers prepare changes (order of service, lights, setlists) that land in the director's data only, never on screen. Director sets Accept per worker per area (default off). Worker sets Send per area. Version numbers detect conflicts; the director's edit wins and the worker is told. Live items are held until not live. The director can read a changes log and undo the last change per item.

## Done and wired

- Roles, explicit director, two directors impossible, link drop leaves both working.
- Pairing (SPAKE2 with a 6-digit code), mDNS discovery plus typed address, one central guard.
- Areas: order of service, lights, setlists. Live status (read-only) to workers.
- Settings, Linked PCs pane (`src/link.js`).
- Tests: 37 link tests, full server suite 236 passed, JS suite 324 passed.

## Stubbed

- Slides and decks, themes and setup: switch exists, "Not built yet".

## Other findings

- The base commit did not compile: `Segments::get` was missing (called in `routes_library.rs`). Added it. `Segments::add` also takes an optional id now so a worker's id survives.
- Lighting engine state is process-global, so the two-servers test uses the service area; the lights adapter is tested alone.

## Not verified

- Windows (compiles by design, never run).
- A real two-PC network. Checked only with two processes on one Mac (mDNS found the director; pairing and switches worked in the UI).

## Owner questions

1. Should a worker be able to pull the director's current copy?
2. Should deletions and reordering sync?
3. Is hold-until-not-live right for live items?
4. How should the director role be handed over (today: unlink all workers first)?
5. Is signed-but-not-encrypted enough on the LAN, or add encryption?
6. Is "Send everything" an acceptable first-sync story?
