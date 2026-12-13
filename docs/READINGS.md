# Doxology

The church's own doxology, creed or call and response, kept apart from the service. Built 6 Dec 2026 on `feat/readings`.

- **Where it lives.** One line in the left sidebar between the playlist and the Live Transcript Log, with a brand-colour icon
  and the usual LIVE pill while one of its slides is up. Pressing it opens the stack (the middle section) on the Doxology's
  decks, the same way a playlist's slides open; the stack's header reads "Doxology" and its button "+ New doxology".
- **Storage.** A hidden playlist named Doxology (`doxologyPlaylist()` in `src/service_state.js`). The stack shows it in place
  of the open playlist while `stackPlaylist` is set; `findItem(id)` looks in both, so sending, stepping, following, editing
  and the live outline treat Doxology slides as any slides.
- **Editing.** Exactly like slides: Quick edit (text: a blank line starts a slide), Full-scale edit, themes from the item's
  Actions. Nothing is bundled; a church adds its own. A new one opens in the text view with Auto-Deploy on.
- **Themes.** A Doxology group in Theme Studio: Lake, Ridge and Emerald (bundled photographs under a dark wash) and Clear
  (transparent, for keying). The deck's title is the header. A call and response goes on one slide: lines starting
  "Leader:", "People:", "All:" (also Caller/Minister, Responder/Congregation, Both/Everyone…) are drawn in that voice's
  colour with its name small above (the words layer's `roles`; `rolesHtml` in `src/layer_geometry.js`, used by the output,
  the previews and Theme Studio). A new doxology starts on Emerald. Changing the theme of a live deck re-sends its slide.
- **Pinning.** With more than one, Actions → Pin as the Doxology marks the one the sidebar line opens and ⇧⌘E sends; it
  moves to the top and shows "Pinned" (`doxologyPlaylist().pinnedId`).
- **Going up.** Press a slide, or ⇧⌘E (shows the pinned Doxology, or clears it if it is up). The slide finder looks in every
  playlist, the Doxology included, and an Auto-Deploy doxology's opening line brings it up when it is said
  (`kairo-detect/tests/readings_found.rs`).
- **Theme picking (all content).** Theme Studio lists every theme. Picking one for an item lists only its section's
  groups (`themeSectionsFor` in `src/service_look_paint.js`: Doxology, Slides + Announcements, Lyrics, Bible, Timer) and
  the church's ungrouped themes, then "Show more themes". An item already on a theme from elsewhere shows everything.
- **Not built.** A confidence-monitor reading view.
