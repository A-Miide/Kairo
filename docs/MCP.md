# Working with an AI assistant (MCP)

Kairo can let an AI assistant on the same computer (Claude Desktop, Claude Code, or any
[Model Context Protocol](https://modelcontextprotocol.io) client) help **prepare** a service and, as far
as the operator allows, **follow and help run** it.

## Access: what it may do

**Settings → Integrations → AI assistant → What it may do** (setting `mcpAccess`):

| Access | Adds |
| --- | --- |
| **Prepare only** (`prepare`, the default) | The preparation tools below. Nothing on screen. |
| **Watch and suggest** (`suggest`) | Reads what is live and what was just said; offers verses in Possible Matches. |
| **Run the service** (`control`) | Puts scripture and playlist items on screen, clears layers, presses controls, calls lights and cues, sets the mood, messages the stage. |

At every level it never starts or stops listening, streaming or recording, never changes settings or
outputs, and never deletes. Each live change shows in the status dot's list as "Assistant: …" and in the log. A tool
beyond the access given answers with what it needs, and changes nothing.

## Preparing (every level)

| Tool | What it does |
| --- | --- |
| `search_songs` | Finds songs in the church's library and Kairo's hymn bank by title, author or words |
| `get_song` | A song's lyrics by section |
| `add_song` | Saves a new song (title, sections, author, copyright, category) to the song library |
| `search_bible` | A reference gives those verses; other words find verses that contain them |
| `get_passage` | The verses of one reference (verse, range or chapter) |
| `list_bible_translations` | The translations on this computer and the church's chosen one |
| `list_playlists` / `get_playlist` | The playlists and what is in them |
| `create_playlist` | A new, empty playlist |
| `add_to_playlist` | Adds a song, scripture (one item per verse, up to 40) or a copy of a slide deck to the end of a playlist |
| `create_slides_deck` | A slide deck from an outline: one slide per point, each point's scripture after it |
| `get_received_folder` | The cloud folder Kairo watches: a deck, document, song file, theme or picture saved there shows under Received for the operator to bring in |

## Watching and suggesting (Watch and suggest, Run the service)

| Tool | What it does |
| --- | --- |
| `get_live_state` | Each screen layer (scripture, slide or song line, media, timer), the stage message, the Live Queue, listening, the open playlist and the slide up from it, the lights, the mood, and the last lines heard (up to 40) with how long ago |
| `list_lights` | Lighting looks, cues, and the controls `run_action` takes |
| `offer_scripture` | Up to 5 verses into Possible Matches; nothing goes on screen |

## Running the service (Run the service)

| Tool | What it does |
| --- | --- |
| `show_scripture` | One verse on screen in the church's translation, on the Bible layer, as the detector would send it |
| `show_playlist_item` | One slide of an item in the playlist open in Kairo, as if pressed (in Video director mode it waits in Preview). Items of another playlist are refused, so the operator's view never changes under them |
| `clear_screen` | Clears the bible, slide, media or timer layer, or all |
| `run_action` | A remote-control action (`osc.rs` `ACTIONS`) other than listening, streaming, recording and Auto-send |
| `set_lights` | Calls a lighting look by id or name (optional fade), or blackout on/off |
| `fire_cue` | Runs a Screens cue by name: its layers and lights |
| `set_mood` | The room's colours: lights that follow the screen ease to the primary; linked PCs share it |
| `stage_message` | A message on the stage monitors, the audience screens or both; empty takes it down |

Scripture comes from Kairo's own Bible data in the church's translation (Settings → Bible), or a
translation the assistant names. Additions only ever go at the end; nothing already in a playlist is
changed, moved or removed.

## Turning it on

It is off until someone turns on **Let an AI assistant help** under **Settings → Integrations → AI
assistant**. Turning it on makes an assistant key. **Copy setup** then copies the set-up to paste into
the assistant (**Copy command** copies the command-line version). The status line says when an
assistant last connected.

### Claude Desktop

1. In Kairo, open **Settings → Integrations**, turn on **Let an AI assistant help** and click **Copy setup**.
2. In Claude Desktop, open **Settings → Developer → Edit Config**. This opens `claude_desktop_config.json`.
3. Paste the set-up so the file looks like this (the copy has the paths for your computer):

   ```json
   {
     "mcpServers": {
       "kairo": {
         "command": "/Applications/Kairo.app/Contents/MacOS/Kairo",
         "args": ["--mcp-stdio", "--data-dir", "/Users/you/Library/Application Support/com.kairo.scripture"]
       }
     }
   }
   ```

4. Quit and reopen Claude Desktop. "kairo" shows in its list of connectors.

Kairo must be open while the assistant works. If it isn't, or access is off, the assistant is told so.

### Claude Code

Click **Copy command** in Settings → Integrations and run it, for example:

```sh
claude mcp add kairo -- "/Applications/Kairo.app/Contents/MacOS/Kairo" --mcp-stdio --data-dir "/Users/you/Library/Application Support/com.kairo.scripture"
```

### Other clients

- **Command (stdio):** run Kairo's program with `--mcp-stdio`, and `--data-dir <folder>` when Kairo's
  data isn't in its usual place (macOS `~/Library/Application Support/com.kairo.scripture`, Windows
  `%APPDATA%\com.kairo.scripture`, Linux `~/.local/share/com.kairo.scripture`). It reads one JSON-RPC
  message per line and writes one answer per line.
- **Streamable HTTP:** `POST http://127.0.0.1:<port>/mcp` with `Authorization: Bearer <key>`. The port is
  in `mcp-server.json` and the key in `mcp-key`, both in the data folder. Answers are plain JSON; there
  is no event stream (`GET /mcp` answers 405).

## Security

- **Off by default.** While off, `/mcp` answers 403 to everyone.
- **Its own key.** 64 random hex characters in `mcp-key` in Kairo's data folder, readable only by the
  computer's user (permissions 600 on macOS and Linux). It is not the token Kairo's own windows use, and
  it is never shown in Kairo, sent to the page, or written to a log. **Settings → Integrations → Advanced → Reset access** replaces it
  at once (after a confirm); the command set-up reads the new one by itself.
- **This computer only.** The server listens on 127.0.0.1, answers only requests addressed to this
  computer, and refuses any request that comes from a web page (an `Origin` other than this computer).
- **Access by level, in one place.** Every call goes through `needs` in `mcp_live.rs` before anything
  runs: a tool needing more access than given is refused and changes nothing. An unknown setting counts
  as Prepare only. No tool listens, streams, records, changes settings or outputs, or deletes. Every input
  is checked (lengths, allowed fields, translation codes, references, the action list) and the assistant
  is told plainly what was wrong.
- **The operator sees it.** Each live change is a row in the status dot's list ("Assistant: put John 3:16 on screen")
  and in the server log. Back undoes a send as it does any other.
- **The page stays in charge of playlists.** Kairo keeps playlists in `playlists.json`. An assistant's
  addition is written under the same lock as Kairo's own saves, with a newer revision, and Kairo's windows
  are told to read the file again. A window merges the addition into its own playlists, keeping its
  unsaved edits (`mergeAddedPlaylists` in `src/service_logic.js`), and each of its saves is numbered one
  past the last revision it has read, so a save that would overwrite an addition it hasn't read yet is
  refused and it merges first. Before Kairo has saved playlists on this computer for the first time,
  the assistant can't change them.

## For developers

- Code: `src-tauri/crates/kairo-server/src/mcp.rs` (endpoint, preparation tools, stdio bridge) and
  `mcp_live.rs` (access levels, live tools); playlist writes go through `playlists::update`. The main
  window's `state-report` carries the open playlist, the slide up and the cues (`reportMainState` in
  `src/app.js`); the last lines heard are kept in `hub.rs` (`Live::heard`).
- Settings routes (behind the page's token): `GET /api/mcp` status (on/off, port, whether a key exists,
  assistants seen recently), `POST /api/mcp {"enabled": true|false, "access": "prepare"|"suggest"|"control"}` (either or both), `POST /api/mcp/key` (new key),
  `GET /api/mcp/client-config` (the set-up to paste; no key in it).
- After an addition every window gets
  `{"type":"playlists-changed","by":"assistant","revision":<n>,"playlistId":"…","itemIds":["…"]}` or, for a
  new library song, `{"type":"songs-changed","by":"assistant","songId":"…"}`.
- Protocol versions spoken: 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05.
