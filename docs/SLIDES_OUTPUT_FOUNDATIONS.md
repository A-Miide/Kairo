# Slides and output foundations: plan

Owner, 25 Nov 2026, after the midweek service on the church PC (Windows, installed build): "It's so finicky." Nine
reports in one evening came from four design faults, not nine bugs. As with the detector
(`DETECTOR_FOUNDATIONS.md`), fix the faults once; no one-off patches per report.

## Four rules

1. **Only the operator or the detector changes what is on screen.** Refreshing a look restyles what is already there;
   it never sends something else or brings a slide back.
2. **The design's positions are kept.** Every box sits where its theme or slide puts it. The only thing changed on
   screen is text shrinking to fit its own box. "Follows the verse" is chosen per theme, never on by default.
3. **One kind of box.** An imported box (ProPresenter, PowerPoint) becomes Kairo's own box on import, with its
   position, size, font, colour and words: edited, fitted, themed and double-clicked like any other.
4. **A slide owns its edits.** Full-edit changes are stored with the slide, not by its position in the deck, so
   duplicating, pasting, deleting or moving slides keeps every slide's own edits.

## The reports, by rule

| # | Report (church PC, 25 Nov) | Evidence | Rule |
| --- | --- | --- | --- |
| 1 | Changing a theme put a slide up over the verse | Log: Proverbs 9:10 up 19:07:59, slide 58 re-sent by "auto" 19:08:05; Ephesians 3:5 up 19:11:48, re-sent 19:12:16. `resendLiveForThemeEdit` re-sends the last slide, under the verse or not | 1 |
| 2 | The screen flickered while a theme was edited | Log: slide 58 re-sent 4 times in 17 s and 6 times in 25 s; each re-send faded out and in | 1 |
| 4 | Clicking a slide while a verse is up replaced the verse | Log: sends by "operator". Owner, 25 Nov: "should be under because of the layer order". Done in the dev code: `sendSlide` sends under the verse unless the slide follower says the preacher moved on; checked on the dev output (Psalm 23:1 stayed up, the slide showed when the verse was cleared) | 1 |
| 6 | An imported ProPresenter deck lost its layout | The import keeps every box (`Template - Prayers`: title y 16, prayer y 50, reference y 905). Choosing a theme for an imported slide pours all its words into the theme's one text box (`service_slides_model.js`, rule of 18 Oct) | 2, 3 |
| 8 | A footer reference moves | Built-in themes ship the reference "Follows the verse" (`stackFollowers`, `layer_geometry.js`): it is moved to sit under the verse's last line | 2 |
| 9 | Imported text can't be double-clicked to edit | Imported boxes are a separate type (`pp`); double-click editing is wired only for Kairo's text boxes | 3 |
| 5 | A duplicated slide shows other content in the full editor | `item.slideStyles[index]`: duplicate, paste, delete and reorder move slides but not their edits | 4 |
| 3 | Drag to reposition a slide | Reorder by drag exists in the flow view (grip), not the list view. To confirm with the owner | – |
| 7 | Not every point of the outline became a slide | Needs the document | – |

Also found (fixed in the dev code, `propresenter.rs` `Archive::find`, with a test): bundles made on Windows lost every
background. ProPresenter on Windows writes a picture's path with backslashes (`C:\Users\…\Media\Assets\November.png`);
the import split paths on `/` only, so it never matched the picture inside the bundle's `Media/` folder and warned
that it "isn't inside the file". Paths are now read with either slash.

## Rule 1, made structural: one place per layer (owner, 25 Nov 2026: "Other layers should obey the same structure")

The output is a stack, bottom to top: media, slide, timer, Bible, overlays, messages. Each layer holds its own content;
a send changes its own layer only; clearing a layer shows what is under it. The timer keeps its place unless that would
cost the words: it stays back while its own background would cover them, or while the two would overlap (`timerStaysBack`,
16 Dec 2026; before, any verse or slide hid it). Today:

- **Bible and slide share one layer.** `#slide-layer` in `display.html` is relabelled `is-bible` (z-index 3) or not
  (z-index 1), and the server keeps one `slide` slot with `bible_on_top` and an `underneath` side slot (`hub.rs`). So
  only one of them can be drawn: a lower-third verse over a slide is impossible, and "under the verse" is the server
  remembering the slide, not a layer.
- *(Fixed 26 Nov 2026)* A timer scene's background used to borrow the media layer (`sceneOwnsMedia`); it is now drawn in the
  timer layer, see the end of this file.
- The render code keeps one set of "what is on screen" variables (`currentVerseText`, `activeLook`, …) for both.

Target: a slot per layer on the server (`Live.layers`), a drawn layer per slot on the output (the slide renderer made
per-layer, used for slide and Bible), the layer-state message and the clear buttons reading the same slots. The
"under the verse" behaviour of 25 Nov becomes the stack itself.

## Stages

| Stage | Work | Done when |
| --- | --- | --- |
| 1 | Rule 1: refreshes restyle in place, keep the verse on top, no transition (done in the dev code for #1 and #2, untested) | Theme edits and slide edits during a verse change nothing but the look; checked in the app with a verse up |
| 2 | Rule 4: a slide's edits stored on the slide, a one-time move of `slideStyles` on load | Duplicate, paste, delete, reorder and split keep each slide's edits; tests for each |
| 3 | Rule 3: imported boxes become Kairo text, picture and shape boxes; the `pp` renderer kept only for what Kairo boxes can't draw yet | Both bundles of 25 Nov look as in ProPresenter, edit by double-click, and keep their layout under a theme (the theme gives background and fonts, the boxes keep their places) |
| 4 | Rule 2: no box moves on screen; "Follows the verse" off unless chosen | A footer reference stays put on short and long verses |

Each stage is checked in the app with real input, on the owner's decks, and the Windows check list goes to the owner.

## Progress (25 Nov 2026, dev code, uncommitted)

- **Stage 3, first part done.** `src/pp_boxes.js` turns every worded ProPresenter element into a Kairo text box (same
  place, size, words, exact font face, colour, alignment, vertical alignment, shadow, outline; the element kept as
  `imported` for export; a filled or outlined element keeps its shape under the words). Run on import
  (`toBlocksItem`) and once on load for saved decks (`service_state.js`). An imported slide's words are its main box's
  (quick edit edits that box, `sceneBlockWithText`). A theme on an imported slide (`themedSceneLayers`,
  `service_slides_model.js`) gives the theme's background and text style; every box keeps its place and words.
  Vertical alignment (`valign`) and exact font faces (`font.ps`) come from one helper in `layer_geometry.js`, used by
  all three text renderers. Tests: `src/pp_boxes.test.js`; all 264 app tests pass.
- Checked on the output renderer with "Template - Prayers", Prayer 4 (`docs/handover/img/2026-11-25-prayer4-themed.jpg`):
  as imported, converted, and under the Aurora theme, the title, prayer and reference stay at top, middle and footer.
- Not yet: the operator window (import, theme change, double-click editing) not driven by hand: the dev build's window
  can't be driven from here, the owner to check; full-edit changes to an imported slide *under a theme* are not kept
  (the themed layers are made fresh each time), stage 2 (edits stored with the slide) is the fix; ProPresenter
  `.protheme` imports still use `pp` layers.

## Progress, night of 25–26 Nov 2026 (dev code, uncommitted, all 268 app tests pass)

- **#5, a slide owns its edits (stage 2): done.** For a deck, `item.slideStyles` is a view onto the slides themselves
  (`bindDeckSlideStyles`, `service_slides_model.js`): each slide's full-edit changes are stored on it (`block.style`),
  so duplicate, paste, delete and drag carry them with the slide. Everything that reads or writes `slideStyles` (full
  editor, undo, sending) is unchanged; saved decks move over the first time they are drawn. Tests:
  `src/deck_slide_styles.test.js`.
- **#8, boxes keep their place (stage 4): done.** "Follows the verse" is off in every built-in theme and switched off
  once in saved ones (`kairo-migrated-reference-keeps-place`); the switch stays in Theme Studio for anyone who wants it.
  The full-screen built-ins' verse box now ends above the reference (y 190, h 610; it was 700 and ran under the
  reference, hidden by the following). Checked on the dev output with Esther 8:9 in Aurora.
- **#3, dragging a slide only dimmed it: likely fixed, not tried by hand.** The playlist redraws from scratch on every
  send, and a live service sends every few seconds; a redraw during a drag threw away the card being held. Redraws now
  wait for the drop (`service_stack.js`), released also by any ordinary mouse movement.
- **#7, outline points missing: fixed.** A line shaped like a point ("words – references") with its verses under it is
  a point whatever Word's numbering says (indent level 9 from copy and paste, a point left out of the list). The owner's
  November outline: 51 → 55 points, nothing set aside (`sermon_slides.js`, test in `sermon_slides.test.js`).
- **Pictures ProPresenter renamed** ("Electronic Giving1.jpeg" for "Electronic Giving.jpeg") are found
  (`propresenter.rs`, test). The two bundles now miss only pictures that really aren't in them: Service Presentation 2,
  Prayers 6 (from 37 and 223 warnings before the backslash fix).
- **Missing fonts** fall back to Manrope (shipped with Kairo) in every text box.
- **Not done: the one-place-per-layer rebuild.** It rewrites how the output page draws (the slide renderer made
  per-layer); the live output and the operator window must be watched while it is tested, so it waits for the owner.

## Progress, 26 Nov 2026: the layer rebuild (dev code, uncommitted)

Every output element owns its layer (owner, 26 Nov: "Slide, Bible, media, timer, overlay"), with no exceptions: a layer
changes only on its own sends and clears, and the slide follower only updates the slide layer.

| Stage | Work | State |
| --- | --- | --- |
| A | **Server slots.** `Live.slide` and `Live.bible` are each a layer's own slot (`hub.rs`); `underneath` and `bible_on_top` are gone. | Done. |
| B | **Output page: a drawn layer per slot.** `display.html` has `#bible-layer` (z-index 3) beside `#slide-layer` (1). The drawing code is the same; each layer has its own state (`layerState`, `slideCtx`, `bibleCtx`), the state names read and write the layer being worked on (`L`, `withLayer`, `eachLayer`), a delayed callback keeps its layer with `bound()`, and the word lookups are scoped to the layer. A Bible layer with no words is empty (it never paints a theme over the slide). Layout zones treat both as the slide's area. | Done; checked on the output page with real sends (below). |
| C | **Remove the workaround.** The server no longer clears a verse when a slide is sent, nor re-sends the slide when a verse clears; clears take a layer each (`slide`, `bible`, `media`, `timer`, `all`); a window that connects is sent the slide, then the verse; Back restores each slot and sends each layer again. The follower's `keepBible`, 4 s "young verse" wait and `pendingTakeover` are gone. The operator window keeps the preview and verse bar on the verse while a slide sits beneath it, and shows the slide again when the verse clears. | Done. |

**Checked (dev server, output page in the browser pane, 26 Nov):** slide up; verse over it (both drawn); a different slide
sent with the verse up (slide updates beneath, verse stays); Clear Bible (slide untouched, no re-send); verse again and
Clear Slide (verse stays); Back after slide A, verse, slide B (slide A and the verse return); reload of the output page
(both layers come back). Operator window: the same sequence through `handleServerMessage` (preview, verse bar and the
slide kept beneath the verse behave as above). 175 server tests and 273 app tests pass (`layer_slot_tests` in `hub.rs`).

**Done later the same day:** a countdown scene's picture or video backdrop is drawn in the timer layer (the timer layer already
drew image and video layers). The operator's own media replaces the backdrop while it is up and the backdrop comes back when the
media is cleared (`repaintSceneForMedia`). Checked on the output page with a real video: the scene up (video in the timer layer,
media layer empty), operator media sent (media layer, backdrop dropped, countdown words kept), media cleared (backdrop back), timer
cleared (both empty). Overlays already are their own layer (`#overlay-layer`).
**Not tried on a real output:** a lower-third verse over a full slide, keyed (alpha) outputs with both layers, and the
Windows church PC; the owner's check list below.

Owner's check on the dev build: a verse up, then click slides (the verse stays, the slide changes beneath); Clear Bible
(slide shows); Clear Slide with a verse up (verse stays); Back; a keyed or lower-third theme for the verse over a slide.

**Pinned (owner, 26 Nov 2026): slide auto-follow.** It needs work to behave consistently and is parked. The follower now only
sends the slide to the slide layer; nothing else about how it decides to move was changed. Reopen with real-service cases in the
scorecard first.

## Slide auto-follow: the rules (owner, 26 Nov 2026; decided, not built)

How a slide reaches the screen has two separate jobs, and the rules below cover the first.

- **Navigation:** which slide is up (a click, Next/Previous, following the speaker, a slide found from speech).
- **Refresh:** the slide already up is sent again after an edit or a label change. It never changes which slide is up, so it
  needs no policy. On 25 Nov (church PC) all 20 sends marked `auto` were refreshes of the slide already up.

The rules for navigation:

1. **A deck's switch is its only control.** Off is the default. On makes the deck a candidate for auto-follow: nothing has to be
   put up by hand first (no jump start).
2. **Entry from speech needs a higher bar than staying on a deck.** A slide is entered only when it is the one clear match across
   all switched-on decks, on more than a few common words. The same line in several decks (a repeated chorus, "Amen") goes to
   suggestions, not the screen.
3. **Once a deck is live, it follows the speaker inside itself** and is sticky: another deck takes over only on a clearly strong
   match, and never within a cooldown of the last move. The operator's own action always wins.
4. **Auto-follow moves the slide layer only.** It never touches the Bible, media, timer or overlay layers.
5. **Only switched-on decks are searched.** The switch is the scale control: a deck left off costs nothing and cannot send a
   wrong slide, whatever its size.
6. **Every send goes through one function with a source** (click, next, follow, find, refresh), so there is one place for the
   rules and one source to read in a log.

A deck whose switch is Off never follows and is never entered from speech, even after a slide of it is put up by hand (owner,
26 Nov 2026: "Off means off").

**Built (26 Nov 2026, dev branch).** The deck's Auto-Advance setting (`followMode`) is gone: `followModeOf` is the
switch (`item.auto`). Entering from speech: a different deck is left only for a match of 0.85 or more and not within 20 s of the
last slide move (now in `src/auto_show.js`, below); an ambiguous match was already never auto (the engine's slide finder, kairo-detect `slides.rs`). Every send carries a `source`
(click, next, follow, find, refresh) in the log and in `sendSlide`.
An audit of every route that sends a slide found one that ignored the switch: content lookup (the opening slide of any deck in the
playlist). It now searches only switched-on decks and uses the same entry checks (master, cooldown, verse just up, sticky).
The other automatic routes were already gated: the song and deck followers (started only for a switched-on file), the slide
finder (`auto` per file), and refreshes (the slide already up). Manual routes (click, Next/Previous, Flow view, Video
Director) and the external send API (an assistant's explicit request) are not speech-driven and are left as they are. Checked in the page: an Off deck does not follow, a deck
just moved is not left, a weak match does not take over, a strong one after a pause does. Not checked: a live service.

**One decider (22 Dec 2026).** Every way a slide or song can go up with no click hands its evidence to `src/auto_show.js`, which
answers show, offer or ignore: the followed deck or song moving on, a called section, a slide found, a deck's opening, a song named
from its lines, a title said. `autoShow` in `service_follower.js` is the only caller that sends (`src/auto_show.test.js` checks that no
other code does). Gone with it: the 15 s wait after a verse (a verse has its own layer, the slide goes up beneath it) and the 4 s wait
after any entry. New: nothing replaces what the operator put up in the last 10 s, except the live deck's own next slide.
Verses are weighed in the detection engine (`decide.rs`), which holds the passage, the range and the words they need.

**A verse and a slide or song in the same moment:** both go up, each on its own layer, and the verse is the one seen, being on top
(`hub.rs` tests). Clearing the verse shows the slide. The one place they met on the same layer: a scripture slide reached by its words is
shown through the Bible, and it no longer replaces a verse cited or picked in the last 10 s (`src/verse_and_slide.test.js`).

Still unscored: the church logs have slide numbers, not slide text. On 25 Nov the follower moved 54, 55, 56, 57, 58 in order, with
no skips or steps back; whether each matched the speech needs the deck.
