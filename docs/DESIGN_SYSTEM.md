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
- No yellow, amber, blue or extra badge colours; no tinted note boxes. Notices are white (`--notice`).

## Type, space, shape
- Manrope (`--font`). Sizes only from `--fs-xs` 11 … `--fs-2xl` 26; typed values use `--fw-field` (600).
- Spacing on the 4 px scale: `--space-1` 4 … `--space-10` 40.
- Radius: `--radius-sm` 5 (fields, buttons), `--radius` 8 (rows, panels), `--radius-lg` 12 (popovers, empty states).

## Components
- **Buttons** `.modal-btn.primary` (solid brand, one per panel) and `.modal-btn.secondary` (outline). Small row button: `.set-btn`.
- **Fields** `.setting-input` (inputs and selects), named by `.setting-label`, explained by `.setting-hint`, grouped in `.setting-group`.
- **Switch** `KairoUI.toggle()` (the pill, `.output-toggle`). Checkboxes only for lists of options.
- **Popover** `KairoUI.popover()`; elements with `KairoUI.el()`.
- **Section** `.settings-section` with a heading `.settings-section-label` (brand caps). A section's main action goes top right in
  `.settings-section-head`.
- **Rows** `.set-rows` > `.set-row` (`.set-row-text` with `.set-row-title`/`.set-row-sub`, `.set-row-side` for the control): label left,
  control right, one row each, one border around the group. `.set-ok` for a green "done".
- **Workspaces** (Lights, Screens) use the Lights shell `ls-*`: left list column, centre stage, right properties (`ls-props`),
  `ls-title` headings, `ls-look` list rows, `ls-live` for on-air.

## Rules the owner has set
- Everything needing input on a screen sits in one titled group; no box inside a box inside a box.
- Primary button top right of its section; a label sits close to its field.
- Short words: one label, a tooltip for more, no help paragraphs. Sentence case.
- Thumbnails of slides and media are 16:9. Things that matter (screens, the stage) get the space.
- Match a reference 1:1 when one is given: measure it, do not eyeball.
- Never name other products in the interface.
