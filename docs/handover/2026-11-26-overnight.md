# Overnight, 25–26 Nov 2026

Worktree `kairo-dev-all` (branch `dev/all-latest`), all uncommitted. Dev server rebuilt and running with everything
below; the dev app's page copy synced. Tests: 268 app, 200 detector, 6 ProPresenter, all passing.

## Church-PC reports (25 Nov midweek service)

| # | Report | Now |
| --- | --- | --- |
| 1 | Theme change put a slide over the verse | Fixed: a refresh restyles the slide under the verse |
| 2 | Flicker while editing a theme | Fixed: a restyle changes in place, no fade |
| 3 | Dragging a slide only dims it | Likely fixed: redraws wait for the drop (a live service redraws every few seconds); not tried by hand |
| 4 | A clicked slide replaced the verse | Fixed: slides go under a verse (layer order); checked on the dev output |
| 5 | Duplicate: quick edit ≠ full edit | Fixed: a deck slide's edits are stored on the slide |
| 6 | Imported ProPresenter layout merged under a theme | Fixed: imported boxes are Kairo's own; a theme restyles them in place; checked with Prayer 4 |
| 7 | Outline points missing | Fixed: 51 → 55 points from the November outline |
| 8 | Footer reference moves | Fixed: references keep their place; "Follows the verse" only by choice |
| 9 | Imported text can't be double-clicked | Should work (imported boxes are Kairo text boxes); not tried by hand |
| + | Backgrounds missing from Windows bundles | Fixed (backslash paths, ProPresenter's numbered copies); only pictures really absent from the bundle stay missing |
| + | Missing fonts | Fall back to Manrope |

Details: `docs/SLIDES_OUTPUT_FOUNDATIONS.md` (progress sections).

## Not done

- **One place per output layer** (Bible and slide drawn as separate layers): rewrites how the output page draws; needs the
  owner watching the live output and the operator window while it is tested.
- **Nothing tried in the operator window**: the dev window can't be driven from here. To try: change a theme with a verse
  up; drag a slide mid-listening; duplicate a slide and open quick edit and full edit; import the Prayers bundle, change
  its theme, double-click a box; import the November outline.

## Detector foundations

- **Answer keys for other preachers**: 15 recordings, 419 entries (four church services, eleven YouTube sermons),
  drafted from Whisper transcripts independently of Kairo, read through (decisions in `eval/answer_key_reviews.json`).
  Kairo finds 95–97% of their verses with none after the preacher moved on; its "wrong" count there (56, 68) is still
  part key gaps, part real.
- **Rule audit** (`eval/scorecard/rule-audit-2026-11-26.txt`): 9 of 17 holds and 2 of 8 matchers change nothing on any
  set; QuoteBehindReading costs 21 verses to prevent 2 wrong sends; direct-partial and fingerprint send more wrong
  verses than they find. Nothing removed: see `docs/DETECTOR_FOUNDATIONS.md`, "Stage 1 results", for the proposed order.

## Wanted from the owner

1. Spot-check one answer-key sheet (`eval/reference_tx/church-service-2.review.txt`).
2. Decide on the audit's proposals (remove the inert rules after a meaning-on check; rework QuoteBehindReading).
3. A time to do the layer rebuild together.
