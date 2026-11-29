# Detector foundations: plan

Owner decision, 25 Nov 2026: fix the foundations before any more patches. No new clip-by-clip rules in the detector
while this runs; misses found in live tests become test cases for the new design, not new rules.

## What is wrong with the current design

1. **The detector sees one guess of the words.** Each engine hands over its single best text (`Segment { text, … }`).
   Where it was unsure ("Genesis one" / "genes six one"), that is lost, and the detector rebuilds it with rules:
   sound-alike books and numbers, "wait if the number may grow", "wait on 'from'".
2. **Seven matchers joined by exceptions.** Citation, running words (stream), word-for-word (verbatim), fingerprint,
   chapter keywords, bare numbers and meaning each make candidates with their own bars and timing; `decide.rs` joins
   them through 19 kinds of hold and their exceptions. 9,800 lines, 251 tuned constants. Fixing one case breaks another.
3. **Decided word by word, then corrected.** Every path runs on each live update and each final with its own
   throttles, sends early and retracts later. The Mac engine sends few finals, which kept adding "on live words too"
   variants. There is no one rule for when a verse is sure enough to show.

## Target: four layers (owner, 25 Nov 2026)

**Speech → Detector engine → Decision → Output / Possible Matches.** Each layer has one job and hands the next a
defined thing; none reaches into another.

| Layer | Its one job | Hands on | Today |
| --- | --- | --- | --- |
| Speech | Audio to words | Words with times, confidence, and close alternatives where unsure; Bible words favoured while decoding | Plain text only |
| Detector engine | Which verses the words point to, and why | Candidate verses, each with its evidence ("cited 3:31, heard 'thirteen' at 70%", "quote: 6 of 9 words in order", "chapter in play", "meaning agrees") | Matchers also set holds, pick screen or offer, send corrections |
| Decision | Sure enough to show, worth offering, or nothing; never once the preacher has moved on | One verdict per verse, with its reason | Spread over `decide.rs` and the matchers: 19 holds and their exceptions |
| Output | Screen or Possible Matches, nothing else | Effects | Some matchers emit screen effects themselves |

Each layer is tested alone: Speech on audio (references heard right), the Detector on its evidence lists, the Decision
on the scorecard. The Decision's weights are fitted on the dev sermons, never the held-out ones.

## Stages (each one measured before the next starts)

| Stage | Work | Done when |
| --- | --- | --- |
| 0 | **Scorecard**: one command over every set (dev, held-out, Mac transcripts, the Windows Sunday log, the owner's clip runs): found, wrong, offers an hour, seconds to screen (median, slowest tenth) for citations and quotes, and sends after the preacher moved on | Baseline written down here |
| 1 | **Rule audit**: switch each path, hold and rule off in turn; delete those that don't reduce misses or wrong sends | Detector smaller, scorecard no worse |
| 2 | **Speech output**: word times, confidence, alternatives; biasing toward Bible words. Windows engine first (sherpa-onnx has beam search and hotwords), then the Mac helper (a small beam search over the same model) | References heard better on the sermon audio, word accuracy and speed no worse, no invented book names |
| 3 | **Decision layer**: the candidate list and one scorer, beside the old engine, fed the same input | Same or better on the scorecard |
| 4 | **Detector engine layer**: move matchers onto it one at a time (evidence only, no holds, no sends), then retire the old decision code | Old `decide.rs` holds gone, scorecard no worse |

Rules for the whole plan: the held-out sermons are never used to tune or fit anything; every stage is replayed on the
Windows log as well as the Mac sets; memory and CPU are measured where the speech engine changes.

## Today's patches (25 Nov), and what happens to them

- **Keep** (engine foundations, not detector rules): the Mac side decoder for lost words, the helper memory leak fix, the
  meaning model files in the dev build.
- **Park, don't ship**: the detector patches of 25 Nov (partial-quote coverage, in-order quotes on live words,
  "from verse" wait, book-and-number pointing, chapter keywords on live words). Their cases (Genesis 1:26, Proverbs
  18:10, Galatians 3:13, Romans 4:20) go into the stage 0 scorecard instead.

## Stage 0 baseline (25 Nov 2026, today's detector patches parked)

`scripts/eval/scorecard.sh [--meaning]`; cards in `eval/scorecard/`. The live set is 12 real runs of the app (the owner's
identity-clip runs of 24 and 25 Nov, BlackHole runs of the clip and of Enough is Enough), converted with
`scripts/eval/live_run_to_offline.py`. Dev and held-out are timed by utterance only, so their seconds are rough.

| Set | Meaning | Found | Wrong | Offers/h | Citation s (med/90th) | Quote s (med/90th) | After moved on |
| --- | --- | --- | --- | --- | --- | --- | --- |
| dev | off / on | 243 / 249 of 276 | 3 / 3 | 24 / 30 | 0.0/18.0 | 0.0/17.0 | 12 / 12 |
| held-out | off / on | 309 / 319 of 356 | 8 / 8 | 24 / 31 | 0.0/18.0 | 0.0/16.0 | 16 / 17 |
| Mac transcripts | off / on | 82 / 84 of 100 | 0 / 0 | 22 / 25 | 2.6/5.1 | 3.0/12.0 · 3.1/12.3 | 4 / 5 |
| live runs | off / on | 169 / 172 of 200 | 13 / 17 | 4 / 6 | 2.4/5.3 | 3.1/10.6 · 3.5/10.6 | 8 / 8 |
| scenarios (typed) | off | 52 of 52 | 8 | – | – | – | – |
| Windows 22 Nov | off | 78 sends, saved in `eval/scorecard/windows-22nov.txt` | | | | | |

Scenario "wrong" sends: 5 are sung scripture (stopped live by the music detector, absent from typed text), 3 are the
misspoken-citation scenarios' first send before the correction. Replay change in this stage: offline and live
recordings are now scored at the moment a verse went up, not at the start of its utterance (Mac-engine sentences run
on for 30 s; sends looked that late).

Only one preacher (Oyedepo) has English answer keys. Next: reference transcripts (Whisper large-v3-turbo) and answer keys
for four church services in ~/Downloads/Audio, then other preachers from YouTube; answer-key entries tagged by
situation (full citation, misheard book, chapter only, bare numbers, range, quote, paraphrase, reading on).

## Answer keys for other preachers (26 Nov 2026)

15 recordings, 419 entries: the owner's four church services (`~/Downloads/Audio/1-4.mp3`) and 11 YouTube sermons
(Evans, Rogers, Begg, Keller, Adeboye, Jakes, Stanley, Baucham, Iren, Bolaji Idowu, Furtick; audio in
`~/Downloads/Audio/youtube/`, kept off the repo). Reference transcripts by Whisper large-v3-turbo
(`eval/reference_tx/`, ignored), keys drafted by `scripts/eval/draft_answer_key.py` independently of Kairo's detector,
each entry tagged by situation (full, range, chapter only, number differs, quote), then read through: decisions in
`eval/answer_key_reviews.json`, applied by the script. Kairo's own Mac-engine transcriptions in `parity/offline/`.
Scorecard rows `wide-dev` (7) and `wide-held` (8). The owner to spot-check a sheet.

First scores (today's detector, meaning off): found 165/171 and 189/200, none sent after the preacher moved on, but
56 and 68 sends outside the keys. Some are real (Matthew 19:20 for the Mark 10 being read: a parallel passage);
some are verses read on past a citation that a key lists only by its range start. To read sermon by sermon before
trusting the wrong count.

## Stage 1 tooling

`scripts/eval/rule_audit.sh`: each of the 17 holds and 8 matchers switched off in turn (`KAIRO_AUDIT_OFF`, read by the
replay tools only; `Config::audit_off`, empty in the app), every set scored, the change against nothing off.

## Stage 1 results (26 Nov 2026, meaning off; full table `eval/scorecard/rule-audit-2026-11-26.txt`)

Totals over all sets (dev and held-out overlap, so a sermon in both counts twice): with nothing off, found 243 · 309 ·
82 · 169 · 363 and wrong 3 · 8 · 0 · 13 · 116 (dev · held-out · Mac · live · other preachers).

| Rule | Switched off | Reading |
| --- | --- | --- |
| ThinStream (hold) | +11 found, +16 wrong | earns its keep |
| ChapterPickUnsure, VerseNumberAfterLapse, NamedPassage (holds) | +1/+0/+0 found, +6/+6/+2 wrong | earn their keep |
| QuoteBelowBar, QuoteUncorroborated (holds) | +9 and +12 found, +6 and +6 wrong | close: a better quote test (stage 3 scorer) should replace them |
| **QuoteBehindReading (hold)** | **+21 found, +2 wrong** | costs ten verses per wrong send it prevents: first to rework |
| **direct-partial (matcher)** | −12 found, **−17 wrong** | sends more wrong verses than it finds |
| **fingerprint (matcher)** | −2 found, −3 wrong | sends more wrong than it finds |
| stream, verbatim, chapter-keyword, context-citation (matchers) | −246, −45, −23, −12 found | the core; keep |
| AmbiguousCitation, OtherReading, ParaphraseUnsure, QuoteExplainedElsewhere, StrayVerseNumber, RangeNotReadOnYet, NumberReadInPassage, QuoteTie, BareNumbersDisagree (holds); continuation, named-passage (matchers) | no change on any set, scenarios included | candidates for removal; ParaphraseUnsure, named-passage and the quote holds may only act with meaning on: check one meaning-on run first |

Nothing removed yet: the owner decides. Proposed order: (1) a meaning-on audit of the 11 no-change rules, then remove
the ones still inert; (2) rework or drop QuoteBehindReading; (3) direct-partial and fingerprint looked at for what their
wrong sends have in common.

## QuoteBehindReading, first look (26 Nov 2026, meaning off)

What the hold blocks, dev and held-out: Deuteronomy 28:59, Numbers 23:23, Isaiah 60:22, 2 Timothy 1:9, Acts 2:38,
Proverbs 3:6, 1 Corinthians 5:7 and Matthew 13:11, each offered in Possible Matches and not sent. They are mostly partial
quotes of a verse earlier than the one on screen (for example "he cannot | receive", "shall | a small one become a thousand").

**Tried and dropped:** exempting a quote whose newest utterance is nearly word for word that verse (`said_whole`). Over every
set it changed only the other-preachers set: found 364 → 367 of 381, wrong sends 116 → 116, sends after the preacher moved
on 0 → 1. Three verses back for one late send is not worth it, and 18 of the 21 are partial quotes the test never sees.
Reverted. The blocked quotes need evidence that their words are new since the verse on screen went up (a candidate with its
evidence, stage 3), not a stricter whole-verse test.

## Church PC, 25 Nov 2026 (Wednesday service): what the replay found, and what was done

Replayed with `replay-log` from the app's own log (41 minutes, 69 detections). Citations were followed in order (Haggai 1,
2 Chronicles 15, John 14:26, 1 Corinthians 2:9, Psalm 42, Proverbs 9:10, Genesis 41, Ephesians 3, John 16, Isaiah 60).

- **Genesis 41:27 instead of 41:37** ("forty one from verse thirty seven"): the citation check counted the spoken number "seven"
  as evidence for the sound-alike verse whose text has "seven". Fixed in `check.rs` (`without_citation_tail`): the citation's own
  numbers are not evidence.
- **Isaiah 60: 60:8 pulled back to 60:3.** "…one to three", then "verse eight" put 60:8 up; the open range (1–3) then took "they
  light comes" as 60:3's words. Fixed in `ranges.rs` (`can_advance`): a range does not advance once another verse of its own
  chapter went up. A quote from another book does not end it (Joel 2 / Zechariah 8:23 in the Mac set).
- **1 Chronicles 27:4** ("in the course of the month"): a 6-word confirmed stream match with 3 weighty words and one rare word.
  A bar of 4 weighty words stops it but loses 10 found verses (dev 243 to 240, held-out 309 to 302), so the bar stays. The case
  is as strong as the correct finds; the fix is the evidence stage (new words since the verse on screen), not a threshold.
- **Genesis 41:18** ("verse eighteen" in the chapter in play, the preacher meant 42:18) no longer fires after the 41:37–44 fix.
- **"Back to the called verse after a digression"** (`detour.rs`) put Genesis 41:37 back up on "this love for God", 38 s after a
  digression, with no word of the verse said. The preacher had said "I'll just paraphrase it": he never meant to read it. The
  rule stays (the owner designed it from a live test: Ezekiel 12:21, then Matthew 5:45), but a verse announced as paraphrased or
  summarised is no longer waited for (`PARAPHRASE_CUE`). With the rule switched off (`KAIRO_AUDIT_OFF=Detour`) all five sets
  score exactly the same, so it neither helps nor hurts there; its case is not in them.

**Rules the audit calls inert are not removed.** Across all five sets (meaning off) AmbiguousCitation, OtherReading,
QuoteExplainedElsewhere, StrayVerseNumber, RangeNotReadOnYet and NumberReadInPassage change nothing. That says the sets do not
contain their cases, not that the cases do not happen: several of these keep a candidate in Possible Matches whatever its score
(`decide.rs`, step 5), so removing one would let that case reach the screen. They stay until each has a test of its own case.

Scores of the final code, meaning off: dev 243/276 (3 wrong), held-out 309/356 (8), Mac 82/100 (0), live 169/200 (13), other
preachers 365/381 (116).

**28 Nov 2026:** `yt-jakes-discerning-moment` moved from held-out to dev. Its wrong sends were read to find four general rules (an echo does not become the passage being read, a stated chapter followed by "chapter N through M" reads N to M as verses, a verse whose words were just matched wins a blend, and a better tie-break for twin verses). A set that was used that way can no longer be a fair test.
