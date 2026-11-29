# Preparing services with an AI assistant (MCP)

Kairo can let an AI assistant on the same computer (Claude Desktop, Claude Code, or any
[Model Context Protocol](https://modelcontextprotocol.io) client) help **prepare** a service.
It can find songs, look up scripture in the church's translation, build playlists, and turn a sermon
outline into slides.

It is preparation only. The assistant cannot put anything on screen, clear a screen, start listening,
change outputs or settings, or delete anything. The operator reviews what it prepared and presents it
in Kairo as usual.

## What it can do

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
- **Preparation only.** The tools are the whole list above. None sends, shows, clears, listens, changes
  settings or outputs, or deletes. Every input is checked (lengths, allowed fields, translation codes,
  references) and the assistant is told plainly what was wrong.
- **The page stays in charge of playlists.** Kairo keeps playlists in `playlists.json`. An assistant's
  addition is written under the same lock as Kairo's own saves, with a newer revision, and Kairo's windows
  are told to read the file again. A window merges the addition into its own playlists, keeping its
  unsaved edits (`mergeAddedPlaylists` in `src/service_logic.js`), and each of its saves is numbered one
  past the last revision it has read, so a save that would overwrite an addition it hasn't read yet is
  refused and it merges first. Before Kairo has saved playlists on this computer for the first time,
  the assistant can't change them.

## For developers

- Code: `src-tauri/crates/kairo-server/src/mcp.rs` (endpoint, tools, stdio bridge); playlist writes go
  through `playlists::update`.
- Settings routes (behind the page's token): `GET /api/mcp` status (on/off, port, whether a key exists,
  assistants seen recently), `POST /api/mcp {"enabled": true|false}`, `POST /api/mcp/key` (new key),
  `GET /api/mcp/client-config` (the set-up to paste; no key in it).
- After an addition every window gets
  `{"type":"playlists-changed","by":"assistant","revision":<n>,"playlistId":"…","itemIds":["…"]}` or, for a
  new library song, `{"type":"songs-changed","by":"assistant","songId":"…"}`.
- Protocol versions spoken: 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05.
