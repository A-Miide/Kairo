# Handover, 24 Nov 2026: review fixes, cleanup and file split, Integrations page

One long session. Everything is in **local commits in the `kairo-requests` worktree**; nothing is pushed and no PR is open. Kairo 4.7.5 (`32c437c`) is the last release.

---

## Branches (stacked, oldest first)

| Branch | Tip | What it holds |
|---|---|---|
| `fix/owner-requests` | `d27bda3` | Owner requests (layer lights, Bible over timer, ProPresenter file → playlist, pictures on disk, "also delete from Default") and the whole-codebase review fixes |
| `refactor/cleanup-and-errors` | `099b12d` | Error handling, duplicate code, CSS merge, and the split of the three big files |
| `feat/integrations` | latest | Cloud folder, AI assistant (MCP), Settings → Integrations, Received view, background-delay fix, settings spacing |

Each branch builds on the one above, so they merge in that order. PR #44 (`fix/follow-delay`) is separate and still waits for the owner.

---

## 1. Review fixes (`fix/owner-requests`)

- **Saves:** playlist saves never give up; each save carries a `revision` and the server refuses an older one (409); songs, overlays, media folders, playlists, settings, learned words and vocabulary are written atomically with a `.bak`, and a damaged file loads its backup (`util::write_atomic` / `util::read_store`).
- **Follower:** stops when its item is deleted; follows edits to the live deck.
- **Detector:** cross-chapter ranges (`Citation.through`), "eight verse twenty eight, sorry, eight verse twenty nine", a missing verse goes to Possible Matches, German Genesis 32:1, "next verse" rolls into the next chapter and book (tests in `kairo-detect/tests/review_findings.rs`).
- **Security:** Host check (localhost only), page security header, token only to Kairo's own server, OSC limited to this computer plus listed IPs, window permissions granted at runtime to this run's port, entitlements trimmed (kept `disable-library-validation` for NDI/DeckLink), safer `scripts/setup-release.sh`. The updater key is **kept** (owner: never leaked; no leftover copy found).
- **CI:** `checks.yml` runs JS and Rust tests on pull requests and before releases; actions pinned to SHAs; Tauri CLI pinned to 2.12.6; Mac release fails if unsigned.

## 2. Cleanup and split (`refactor/cleanup-and-errors`)

- **Errors:** every server error is `{error, message}` (`util::error`). The page recovers quietly; only service-breaking problems light a small dot by Live Status (owner rule: no error alerts). Output windows report problems to the main window.
- **Duplicates:** shared helpers merged (`cssUrl`, escape, element builder, ids). 197 dead CSS declarations removed, computed styles identical before and after.
- **Split:** `service.js`, `app.js` and `app_theme_studio.js` became 48 files sharing one global scope. `src/script_globals.test.js` fails on a name declared twice or a load-order problem. File map in `docs/ARCHITECTURE.md`.

## 3. Integrations (`feat/integrations`)

- **Settings → Integrations:** Cloud folder, AI assistant, Remote control (OSC, moved from Shortcuts).
- **Cloud folder** (`inbox.rs`, `received.js`, `app_integrations.js`, `docs/CLOUD_FOLDER.md`): Kairo watches a folder a sync app keeps on the PC (it never talks to Google or any cloud, never writes to the folder). Received view: search, folder groups, multi-select, bulk Add to… / Dismiss, choose a playlist or media folder. Head buttons: **Add cloud folder / Change folder** (primary) and **Open folder** (secondary). Access control = who the folder is shared with + the operator's Import click; "trusted senders" (signed decks) was offered and deferred.
- **AI assistant / MCP** (`mcp.rs`, `docs/MCP.md`): preparation only (songs, Bible, playlists, sermon decks), no live or delete tools; off by default; own key in the data folder (0600); stdio bridge `--mcp-stdio`. Tested end to end through the bridge. The open page merges the assistant's additions (`mergeAddedPlaylists`).
- **Background delay fixed:** built-in backgrounds were `no-store`, so the Mac app re-downloaded them on every slide; now cached, identical layers are kept, and a picture decodes before it shows.
- **Settings spacing:** fixed 156px name column, 16px gap (Audio, Integrations, Streaming).

## Received import step (finished at the end of the session)

Import (one file) and Add to… (a selection) open a step: **Import as** Slides / Song / Media / Audio (best guess preselected, last choice remembered), then **Goes to** a playlist or new playlist, the song library with a category plus an optional playlist, the Media Bin or a linked folder, or the audio library. A selection shows one row per kind. Received lists every file in the folder; imported ones say "Imported · <destination>" (stored in `inbox.json`), dismissed ones are greyed at the end of their group, any file can be imported again, and the badge counts only new files. The kind chips and "Show imported" are gone. Not tested: a PowerPoint dropped in the folder (no .pptx available); ProPresenter is offered as Slides only.

## Owner decisions still open

- AI assistant redesign: may the button say **"Connect Claude"** (one-click, Kairo writes Claude's config file), or stay generic copy-paste? Also wanted: an activity list with Undo, a marker on assistant-added items, per-area switches.
- Push the branches and open PRs (owner merges).
- Slide-templates session waits for an answer on reworking the other three designs.

## Not verified

- Windows (everything today), the first CI run, the first signed Mac release with the new signing step, NDI/DeckLink/camera after the entitlement change.
- In the real app: Copy setup (clipboard), the folder picker, Open folder, `.kairo`/theme/audio imports from the cloud folder, the picture fade in a real output window, a real Claude Desktop connection.
- Fixed 25 Nov: quitting within half a second of an assistant addition (with an edit not saved yet) lost it; the page's own copy now records what it knew of the disk, and the next start brings the addition in.

## How to run the dev build

The pane and background processes can't read `~/Downloads`, so the dev copy runs from the session scratchpad: `sync-requests.sh` copies `src/`, `databases/` and the server binary; `run-requests.sh` (port 7793) and `run-app-server.sh` (port 7777, for the desktop app) start the server with a separate test data folder. Build with `CARGO_TARGET_DIR=…/kairo-outputs/src-tauri/target nice -n 10 cargo build -j 2` (one build at a time on the 8 GB Mac). The desktop app crate needs `TAURI_CONFIG='{"bundle":{"resources":null}}'` in this worktree because the bundled model folders are missing. Copy binaries with `rm` then `cp`; overwriting a running binary in place gets it killed by macOS.
