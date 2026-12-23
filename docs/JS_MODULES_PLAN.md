# Moving the pages to JavaScript modules

`index.html` loads 172 script files and `display.html` 20, plus a long inline script. They share one global scope, so what a
file needs is known only from the order of the tags. This plan moves them to `import` / `export` in small steps, each of
which can ship. No bundler is needed: the local server already sends `.js` with the type modules require.

`src/script_globals.test.js` guards the order until then: it runs both pages' scripts in order and fails when one needs, as
it loads, something from a later one.

## What makes it hard

Counted on 22 Dec 2026 by reading names in the code, so the numbers are close, not exact.

| | `index.html` | `display.html` |
|---|---|---|
| Files that need nothing from another | 38 | 5 |
| Largest group that need each other in a circle | 67 scripts (`service_*`, `app*`, `theme_studio_*`, `client_common.js` and others) | `client_common.js`, `layer_geometry.js`, `look_layer.js` and the inline scripts |
| Variables one file declares and another assigns | about 45 (`liveSlideKey`, `activeLayer`, `rangeRefs` …) | none |

- **An imported variable can't be assigned.** Each of the 45 needs a setter in the file that owns it, or a shared state
  object, before its file becomes a module.
- **Modules run late.** They wait for the whole page, after every ordinary script. An ordinary script that needs a converted
  file as it loads breaks. `document.readyState` is then `interactive`, not `loading`: every
  `if (document.readyState === 'loading')` takes its other branch.
- **Modules are always strict.** About 90 of the scripts don't start with `'use strict'`. A slip that passes quietly today
  (an undeclared variable, say) throws.
- **A missing import stops the file and everything that imports it**, where a missing global stops one feature.
- **The output must not show a gap.** `display.html` puts things on a church's screen; it goes last.

## Order

Each step is one pull request. A converted file keeps its `window.KairoX = …` line until nothing reads it, so converted and
unconverted files work side by side.

1. **Strict everywhere.** Add `'use strict'` to the files without it, about 20 at a time. No other change.
2. **Setters for shared variables.** Service first (`service_state.js`, `service_playlists.js`, `service_add_confirm.js`),
   then `app.js` / `app_range.js`, then `theme_studio_state.js`. Still ordinary scripts.
3. **One entry file.** Add `<script type="module" src="main.js">` last in `index.html`, empty but for a log line. This proves
   modules load in the packaged windows on macOS and Windows before anything depends on them.
4. **Files only called later, needing nothing.** `undo_steps.js`, `keyed_list.js`, `queue_order.js`, `shortcuts_logic.js`,
   `monitor_logic.js`, `settings_logic.js`, `service_plan.js`, `kairo_deck.js`, `export_pptx.js`, `export_propresenter.js`.
   For each: take its tag out, import it in `main.js`, and run the order test. If the test names a script that needs it at
   load, leave it for step 6. Files both pages load (`design_space.js`, `color_utils.js`, `layer_geometry.js`,
   `look_layer.js`, `motion_graphics.js`) wait for step 7.
5. **Self-contained panels**, from the end of the page backwards, so nothing after them is left behind: `lab.js`,
   `listening_stats.js`, `settings_language.js`, `bible_import.js`, `global_search.js`, `received.js`, `import_hub.js`, then
   the lights, mood and screens files.
6. **The circle, one family at a time, in one pull request each:** `theme_studio_*`, then `app*`, then `service_*` with
   `client_common.js`. Inside a family, circular imports are fine as long as nothing uses another file while loading: work
   done at load moves into an `init()` that `main.js` calls in today's order.
7. **`display.html`.** First move its inline scripts to files, unchanged and in order. Convert the shared files next, then
   the page. Not in a week with a service the change has not been rehearsed for.
8. **Remove the `window.KairoX` lines** nothing reads, and the order test once no ordinary script is left.

## Checking each step

1. `node --test src/*.test.js` and the guards in `scripts/guards`. Tests that load a file with `require` or `vm` need it
   importable: change them in the same pull request.
2. Open both pages from `kairo-server`. The console shows no error that was not there before the step.
3. For the part converted, use it with a real mouse and keyboard, then quit, reopen and look again.
4. For anything `display.html` loads: the same looks before and after, compared by computed styles (text, picture, shape,
   motion, video zone, imported slide), and one output window, one NDI or Syphon output and the Monitor each showing a slide.
5. In a packaged build on macOS and on Windows: the app opens, sends a slide, and the start-up time is not worse. Many small
   module files load one after another when they import each other in a chain, so measure it at steps 3 and 6.

Each step is undone by reverting its pull request. If one can't be, it was too large.
