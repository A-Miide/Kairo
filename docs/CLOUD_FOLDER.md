# Cloud folder ("Received")

Volunteers prepare slides, songs and media at home. The church PC shows what they sent in a
**Received** list, and the operator brings each item in with one click. No server is involved and
nobody connects to the church PC.

## How it works

1. The church PC already runs a file-sync app that keeps a folder in step with other computers
   (for example Google Drive, Dropbox, iCloud Drive or OneDrive for desktop).
2. In Kairo, under **Settings → Integrations → Cloud folder**, the operator clicks **Add cloud folder**
   (top right) to pick that folder and turns on **Receive files**. Once one is chosen the button reads
   **Change folder**, and **Open folder** beside it shows the folder in Finder or File Explorer.
3. Volunteers drop files into the same shared folder on their own computers. The sync app copies
   them to the church PC.
4. Every 10 seconds Kairo lists the folder and the folders directly inside it (one level down, no
   deeper). A file is listed once it has stopped changing between two checks. Until then the sync
   app may still be writing it.
5. New items are listed in **Received**, a view of its own in the main window. A small count on the
   Settings button says how many are new; clicking the count opens Received. It also opens from
   **Import → Cloud folder** and from **Open Received**, beside the count in the Received row under Settings → Integrations.

   Received lists every file in the shared folder, newest first, kept together under their folder's
   name when the shared folder has folders in it, 50 at a time with **Show more**, and a search box
   (names and folder names). A file already brought in says so in green, with where it went
   (**Imported · Sunday Service**, **Imported · Song Library · Worship**), and can be imported again.
   A dismissed file is shown greyed with **Dismissed** at the end of its folder, so it doesn't sit
   among the files still to do but is still there to bring in. Files Kairo can't read are shown with
   **Not supported**. The count on the Settings button counts only new files Kairo can read.

6. Clicking **Import** on an item opens a small step under the button with two parts:
   - **Import as**: only what that file can become, with Kairo's guess picked:

     | File | Choices (guess first) |
     | --- | --- |
     | Text that reads like lyrics (song parts named, or short lines in stanzas) | Song, Slides |
     | Other text, Word | Slides, Song |
     | Picture | Media, Slides (a picture item of its own, as the add menu's Picture makes) |
     | Video | Media |
     | Sound | Audio |
     | PowerPoint, ProPresenter, `.kairo` deck | Slides |
     | EasyWorship | Slides, Song |
     | Theme | Theme (opens in Theme Studio) |

   - **Goes to** follows that choice: Slides go to a playlist (Default first, then the app's order)
     or **New playlist** (named after the file; the name can be changed). A Song goes to the Song
     Library under **Worship**, **Praise** or **Hymn**, and **Also add to** can put it in a playlist
     too (none unless picked). Media goes to the Media Bin or a linked media folder. Audio goes to
     the audio library.

   **Import** (bottom right) goes on; **Cancel** or Escape leaves the file as it was. Slides from one
   file then open Kairo's normal import step with that playlist chosen, a song opens the Song
   Library's add step with the category chosen, and a picture as slides opens the add step. As with
   any import, a copy of what lands in a playlist also goes into Default.

   Kairo remembers the last answer for each kind of file on this computer and picks it next time.
   If that playlist or folder is gone, the first one is picked. A ProPresenter file that has never
   been asked about starts on **New playlist**; other files start on the open playlist.

7. To bring in several at once, tick them (shift-click ticks everything in between) and click
   **Add to…**. The step shows one row per kind of file ("3 lyrics files", "4 pictures"), each with
   its own **Import as** and **Goes to**, and one **Import** for all. In a batch everything goes
   straight in with the usual settings (laid-out slides kept as they are, text in slides of two
   lines, songs stanza by stanza), without opening a step for each one. Themes and files Kairo can't
   read are left out. **Dismiss** hides the ticked new items.

   An item is marked **imported** once it is in (a picture, video or sound: once it is copied;
   slides or a song from one file: once **Add** is clicked in the import step). Cancelling the step
   or closing the import step without adding leaves it as it was.

Kairo never talks to the sync service. It only reads files that are already on the PC, and it never
writes, moves or deletes anything in the shared folder. What it remembers (which items were
imported or dismissed) is kept in Kairo's own data folder, in `inbox.json`, so the shared folder
stays exactly as the volunteers left it.

### What gets listed

| Kind | Files |
| --- | --- |
| Kairo deck | `.kairo` |
| ProPresenter | `.pro`, `.pro6`, `.pro7`, `.probundle`, `.proplaylist` |
| PowerPoint | `.pptx` |
| Word | `.docx` |
| PDF | `.pdf` |
| Text / lyrics | `.txt`, `.md`, `.rtf` |
| EasyWorship schedule | `.ews`, `.ewsx` |
| Theme | `.protheme`, `.kairotheme` |
| Picture, video, sound | the types the Media Bin and audio library take |

Anything else (a spreadsheet, for instance) is listed under **Not supported**, so nobody wonders where it went.
Those files are left out of **All**, the count on the Settings button and the count in Settings.

These are left out: hidden files (names starting with `.`), Office lock files (`~$…`), files a sync
app or browser is still writing (`.tmp`, `.part`, `.partial`, `.crdownload`, `.download`), online-only
placeholders such as `.gdoc`, empty files, `Thumbs.db` and `desktop.ini`. A file whose size or date
changes between two checks waits until it stops changing.

A file replaced with a new version (new size or date) shows up as new again.

### When the folder can't be reached

If the drive is unplugged or the sync app isn't running, Kairo shows **Not reachable** under the folder and
keeps checking. There is no pop-up, and the list comes back by itself once the folder is there again.

## Setting it up at a church

1. On the church PC, install the sync app the church already uses and sign in with the church's
   account. Make a folder for Kairo, for example `Kairo Received`.
2. Set that folder to stay downloaded on the PC ("Available offline", "Always keep on this device"
   or similar). Online-only files are left out of the list until they are downloaded.
3. Share the folder with the volunteers, with permission to add files.
4. In Kairo, open **Settings → Integrations**, click **Add cloud folder** in the Cloud folder section, pick
   the folder and turn on **Receive files**. Kairo refuses a drive's root, the
   home folder and system folders, the same as for media folders.
5. Ask a volunteer to drop a test file in. It shows up in Received within about 20 seconds of the
   sync app finishing. Volunteers can put each Sunday's files in a folder of its own; Received keeps
   them together under that name.

## Privacy

- Nothing is uploaded by Kairo and Kairo has no account with any sync service. Whoever can add files
  to the shared folder can offer items to the operator, so share it only with people you trust.
- Nothing runs on its own: a file is only imported when the operator clicks **Import**.
- Imported media is copied, so deleting or changing the original later doesn't affect what is in
  Kairo. A picture saved to a linked media folder is written there under a new name; a file already
  in that folder is never replaced.

## For developers

Server side: `src-tauri/crates/kairo-server/src/inbox.rs`; the Received view and its import step:
`src/received.js`; the setup in Settings: `src/app_integrations.js`. Settings `inboxEnabled` (bool) and
`inboxFolder` (full path, checked with `media::linkable`). The last choice per kind (what it came in as, and
where) is kept in the page's `localStorage` (`kairo-received-choices`), a convenience for this computer only.

| Route | Body | Answer |
| --- | --- | --- |
| `GET /api/inbox` | query: `kind`, `q`, `status`, `offset`, `limit` (all optional) | `{ ok, enabled, folder, reachable, message, arriving, newCount, total, offset, counts: { all, groups }, hasFolders, items: [{ id, name, path, folder, kind, group, supported, size, modified, author, status, to }] }` |
| `POST /api/inbox/folder` | `{ path }` (empty to forget) | the listing, or `422 bad_folder` |
| `POST /api/inbox/enable` | `{ on }` | the listing |
| `POST /api/inbox/rescan` | | the listing, after checking now |
| `POST /api/inbox/reveal` | | `{ ok }` after opening the folder in Finder / File Explorer; `400 bad_request` when none is chosen, `404 not_found` when it isn't there, `500 open_failed` when the file manager couldn't start |
| `POST /api/inbox/{id}/import` | optional `{ folderId }` | media: `{ ok, kind, name, url }` (with `folderId` when saved to a linked folder); decks and songs: what `/api/service/import` answers; `.kairo` and themes: `{ ok, format, name, fileUrl }`. Marks nothing. |
| `POST /api/inbox/{id}/done` | optional `{ to }` | `{ ok }`: marks it imported, with where it went (`to`, at most 120 characters; `400 bad_request` otherwise). The page calls it once the operator added the item (media: after the copy). Calling it again replaces `to`. |
| `POST /api/inbox/{id}/dismiss` | | `{ ok }` |
| `POST /api/inbox/dismiss` | `{ ids: [...] }` | `{ ok, dismissed }`: several at once, one save; ids no longer listed are skipped |
| `GET /api/inbox/{id}/file` | | the file itself |

Listing query: `kind` is a group (`slides`, `media`, `audio`, `unsupported`; `slides` includes themes);
`q` matches the name, folder or author, ignoring case; `status` is `new`, `imported` or `dismissed`; `limit` is
1–500. Left out, each lists everything (at most 500 files are listed, newest first). Items come gathered
by folder (the folder with the newest file first; `folder` is `""` at the top level), newest first
inside each. `total` is how many match; `counts` are per group with the same `status` and `q`, for the
filter labels. A value that can't be used is `400 bad_request`.

`folderId` on import puts a picture or video in that linked media folder instead of the Media Bin. An
unknown folder is `404 not_found`; a folder given for anything else (sounds have no folders, songs go to
a playlist) is `400 bad_request`.

`status` is `new`, `imported` or `dismissed`; `to` is where an imported item went, or `null`. Received
asks for every status and no `kind`; the count asks for `status=new`. `modified` is in milliseconds since 1970. `author` is who last saved a Word or PowerPoint file, or `null`: other kinds of file carry no name, and a file the sync app keeps online only is not opened to find out (`file_author.rs`). `arriving` is the
number of files seen but not listed yet. Errors use the usual `{ error, message }` shape. When the count
of new items changes, every window gets `{ "type": "inbox-changed", "newCount": n }` over the WebSocket.
