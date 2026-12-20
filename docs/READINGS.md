# Call and response

A doxology, creed or call and response is an ordinary slide deck.

- **On one slide.** Lines starting "Leader:", "People:" or "All:" (also Caller/Minister, Responder/Congregation,
  Both/Everyone) are drawn in that voice's colour with its name small above (the words layer's `roles`; `rolesHtml` in
  `src/layer_geometry.js`, used by the output, the previews and Theme Studio).
- **Themes.** "Call and response" Lake, Ridge, Emerald and Clear are no longer offered (4.9.2). A deck already using one
  keeps it, with the deck's title as the header (`isRetiredTheme` in `src/theme_studio_looks_data.js`).
- **From 4.9.1.** The separate Doxology section is now a normal playlist named Doxology (`showDoxologyPlaylist` in
  `src/service_state.js`). Its decks keep their title as the header (`titleHeader`).
- **Heard automatically.** An Auto-Deploy deck comes up when its opening line is said, while its playlist is open.
