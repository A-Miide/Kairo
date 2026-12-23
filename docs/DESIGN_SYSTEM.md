# Kairo design system

Read this before building or changing any panel. The design system is the tokens in `src/styles.css` (`:root`),
the shared pieces in `src/ui_kit.js`, and the Settings patterns below. Reuse them; never restyle one instance.

## Colour (tokens in `:root`)
- Dark only. Surfaces: `--bg` (#161618) everywhere, `--bg-hover` for hover and raised rows, `--bg-input` for fields.
- Lines: `--border` (quiet), `--border-md` (fields, secondary buttons).
- Text: `--text` (white, anything clicked or read first), `--text-2` (secondary), `--text-3` (captions, hints).
- **Brand** `--brand` (#F5421A): primary buttons, live/on-air state, section headings. The only colour in the interface.
- **Green** `--green`: done, connected, ready. **Red** `--red`: errors and delete only.
- Selected state is neutral: `--selected`, `--selected-solid`, `--selected-border`. Never brand for "selected".
  A chosen row, in a panel or a menu, is the soft `--selected-dim` tint and bold; Settings alone keeps its brand highlight.
- No yellow, amber, blue or extra badge colours; no tinted note boxes. Notices are white (`--notice`).

## Type, space, shape
- Manrope (`--font`). Sizes only from `--fs-xs` 11 … `--fs-2xl` 26; typed values use `--fw-field` (600).
- Spacing on the 4 px scale: `--space-1` 4 … `--space-10` 40.
- Radius: `--radius-sm` 5 (fields, buttons), `--radius` 8 (rows, panels), `--radius-lg` 12 (popovers, empty states).

## Components
- **Buttons** `.modal-btn.primary` (solid brand, one per panel) and `.modal-btn.secondary` (outline). Small row button: `.set-btn`.
- **Fields** `.setting-input` (inputs and selects), named by `.setting-label`, explained by `.setting-hint`, grouped in `.setting-group`.
- **Dropdowns** are always Kairo's own, never the system menu. `KairoUI.ownSelects` (ui_kit.js) turns every `<select>` in the
  app into one (`buildCustomSelect`, app_settings.js), including ones drawn later. A select with its own small class (the
  toolbar's translation) keeps that size; hidden value-holder selects are left alone. Just write a `<select>`.
- **Switch** `KairoUI.toggle()` (the pill, `.output-toggle`). Checkboxes only for lists of options.
- **Popover** `KairoUI.popover()`; elements with `KairoUI.el()`.
- **Section** `.settings-section` with a heading `.settings-section-label` (brand caps). A section's main action goes top right in
  `.settings-section-head`.
- **Rows** `.set-rows` > `.set-row` (`.set-row-text` with `.set-row-title`/`.set-row-sub`, `.set-row-side` for the control): label left,
  control right, one row each, one border around the group. `.set-ok` for a green "done".
- **Workspaces** (Lights, Screens) use the Lights shell `ls-*`: left list column, centre stage, right properties (`ls-props`),
  `ls-title` headings, `ls-look` list rows, `ls-live` for on-air.

- **Inspector panels** (the right column in Screens, Lights, Theme Studio, the mood editor): collapsible sections with `ts-props-section`, labelled rows
  `ts-prop-row`, fields `ts-field`, selects `ts-select`, small buttons `ts-field-btn`. No bare caps headings.
  A field's name sits outside its box. Fields are 30 px high with a 6 px radius. Numbers use `numBox` (drag or type, unit inside);
  values that belong together have a link button. Lists of options are ticks. Hints go inside their section.
- **Round switch** `ss-tabs`: views of one workspace, centred in the bar on top. Lights puts undo and redo on its left; Screens uses ⌘Z / ⇧⌘Z only.
- **Live** is one badge everywhere: `.svc-live-tag`. In a row, set it `position: static`.
- **Undo** `KairoUndoSteps.track` with `KairoUI.undoButtons` and `KairoUI.undoKeys`. Something going live is never an undo step.
- **Right-click** uses the app's `openContextMenu`.
- **Escape** closes the dialog on top, as its Cancel does, and **Enter** keeps what was typed in a properties field: one guard each in
  `ui_kit.js`. A new dialog in index.html is added to `DIALOG_CANCEL` there.
- **A workspace with nothing in it yet** shows one line and a primary button in the middle, nothing else.
- **Video in a preview** goes through `KairoVideoCopies.preview(video, src)`, never straight to the file.
  A thumbnail is a still: `KairoVideoCopies.still(src)`, a small picture, not a `<video>`.
- The colour wheel and quick colours in Lights stay as they are (owner); everywhere else uses the app's colour picker.
- **Layer colours**: a layer is always drawn in its `ROUTE_COLORS` colour (output_routing.js), the colours of the home screen's
  Clear buttons. A filled box = that layer is on. Use them for layer boxes and chips, not for anything else.
- **Looks** (the Director's Looks window, `video_looks.js`; Room → Screens shows the same list as its row of looks): a window of look cards, one per look: name, layer chips, optional theme, then a sketch and a
  choice for each screen. A look decides which layers show; its optional theme overrides the screens' own while it is live, and
  clears when it has none. While the cues are the looks, the window is read-only.

## Motion (`src/motion.css`, loaded last)
- One place for hover, press, menus, pop-ups, windows and page changes. A new button, menu or window gets it by using the shared
  classes; don't write a new transition for one control.
- Only transform, opacity, clip-path and colour move. Under 0.3 s, `--ease-out` for things that appear, `--ease-move` for things that
  travel. Pressing uses `scale`, never `transform`.
- The highlight that slides between tabs is `KairoGlide.attach` (tab_glide.js). A click slides it; a keyboard shortcut puts it there.
- The church's screens (display.html) never load this file.

## Corners
- Whatever touches a rounded edge is rounded too, or clipped by it: the last part of a window, a picture in a card, a bar along the bottom.
- A box that clips (`overflow`) leaves room inside for what sticks out: a focus or on-air ring, a card that lifts under the pointer.
- Look at the four corners at 200% before showing a screen.

## Rules the owner has set
- Everything needing input on a screen sits in one titled group; no box inside a box inside a box.
- Primary button top right of its section; a label sits close to its field.
- Short words: one label, a tooltip for more, no help paragraphs. Sentence case.
- Settings has no Save or Cancel: every setting saves the moment it changes and says "Saved" beside itself (`settings_saved.js`); × , Escape and a click outside close it.
- A setting has one home (`settings_logic.js` HOMES). Anywhere else shows its value and a "Change" link: `KairoSettingsHome.homeLine(kind, value)`.
- Thumbnails of slides and media are 16:9. Things that matter (screens, the stage) get the space.
- Match a reference 1:1 when one is given: measure it, do not eyeball.
- Never name other products in the interface.
