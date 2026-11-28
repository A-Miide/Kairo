# Handover, 28 Nov 2026: Whisper turbo becomes the default speech engine

Worktree `kairo-dev-all`, branch `dev/all-latest`. Everything below is **committed locally and not pushed**. Nothing is
released or tagged; the church PC runs 4.7.5. The owner wants the update out on 29 Nov and will send logs on Sunday (30 Nov).
Read first: `docs/ENGINE_ACCEPTANCE.md`, `docs/DETECTOR_FOUNDATIONS.md`, and the memory file
`project-whisper-switch-evaluation.md`.

## Owner decisions in force

- Whisper large-v3-turbo is the default offline speech engine on Apple Silicon Macs with 8 GB or more. Nemotron stays for
  every other computer (Windows, Intel Macs, Macs under 8 GB) and for languages other than English.
- **One speech model per device.** A suited Mac never keeps Nemotron's English model beside Whisper: it is deleted once
  Whisper is ready. No second download on first run, whatever the wait.
- A new install waits once (about 5 minutes) while macOS prepares the model; Kairo prepares by itself, nobody has to press
  Start. Feedback sits in **Settings → Audio**, in the Whisper row, where the model downloads. Start pressed while it is
  still preparing (and nothing else can listen) opens that row, then listens by itself.
- Languages other than English are pinned; the owner only wants the basics locked: speed to screen, performance and memory,
  accuracy, echoes (uncited verse words said in passing go on screen), and other detection scenarios.
- No remote tuning on one clip: foundations first (`feedback-foundations-over-patches`). Held-out sermons are never used to
  tune. Fix root causes that cut across sermons.
- Nothing pushed to `main` or `backup/dev-all-latest-before-scrub`. The owner allowed CI runs from a non-main branch, but
  releases and tags stay theirs.
- No competitor names in the repo, code, comments or commits, and none mentioned outside the team. Say "Nemotron", not
  "standard engine", to the owner. Keep replies short and plain.

## Everything done (this stretch of work, oldest first)

Detector and parser
- `569727e` Parser: words naming the kind of book may sit between "chapter of" and the book.
- `e393520` Answer key: Jakes echoes marked correct; Jakes moved from held-out to dev (`WIDE_DEV` in `scorecard.sh`).
- `3e69f54` Detector: "called together" counts words from where a held citation was said, not from when it went up
  (`screen.cited_heard`, `decide.rs`, `citations.rs`). Accent clip 11 → 12 of 14. Scorecard unchanged on every other set.
- Tried and reverted (no gain or harm): three engine rules, a `fillOpacity` field, an `echo_keeps_the_passage` test.

Hardware check
- `96bed06` `capability.rs`: chip, RAM, graphics card → tier (Neural: Apple Silicon ≥ 7.5 GB; Gpu: discrete card ≥ 2 GB and
  8 GB RAM; else Standard). Logged at start. Only `Neural` uses Whisper today; `Gpu` is detected but has no engine.

The Whisper engine
- `d5fb7c1` `src-tauri/whisper-speech/` (Swift, WhisperKit pinned at 0.18.0): `StreamPolicy` (a pass every 1.5 s, two passes
  agreeing confirm words and become the forced decoder prefix, numbers held until agreed, cuts after a sentence end or 14 s,
  hard cut 25 s, quiet final after 2.5 s), the live program, `policy-check` (all checks pass), `scripts/build-whisper-speech.sh`,
  CI job `whisper-speech` in `.github/workflows/build.yml` (cached by source hash, codesigned in the build job).
- `941d114` Server: `offline.rs` (`whisper_worker`, `prepare_whisper`, `pick_whisper`, fallback to Nemotron if Whisper does not
  start in 45 s, a log line a minute with passes, memory, shrunk passes redone, prepare time), `installer.rs` (pinned
  download of the Core ML model and tokenizer, `migrate_to_whisper`), `routes_misc.rs` (`/api/offline/engine`).
- `98963c8` Settings: on a suited Mac one Whisper row and one download; no model or language rows.
- `89ef732` Whisper stream: after a quiet, read again from where the words stopped changing (before: the next buffer started
  at "now" and lost 4–5 s of speech). Begg 19 → 21 of 22.
- `f685fe2` Whisper stream: when a pass comes back shorter than the last (the model stopped right after the forced prefix),
  decode again from a prefix four words shorter and keep the longer result. Begg 22 of 22, runs of 4+ missing words 9 → 2.
- `eda32d0` One speech model per device: `retire_nemotron` deletes Nemotron's English model when Whisper is ready on a suited
  Mac (not when `KAIRO_KEEP_NEMOTRON` or `KAIRO_OFFLINE_MODEL` is set); Start waits for Whisper when Nemotron is absent, and
  retries once after a failed start; `whisper.since` for the timer.
- `55e9a24` The Whisper program runs from a stable copy in `models/engine/`, replaced only when its code identity (CDHash)
  changes. Reason: macOS keys the prepared model to the file; replacing the file (every app update) rebuilt it for 5 minutes.
- `499007b` Preparation feedback in Settings (percent while downloading, then "Preparing · 2:14 of ~5 min" with a bar); Start
  while preparing opens Settings → Audio.
- `e235f02` First run on a suited Mac downloads Whisper, not Nemotron (`app_startup.js`).

Measuring (all runnable by a stranger)
- `8d2f7d5`, `6e77e14`, `9ba0ddc` `scripts/eval/engine_acceptance.py` + `eval/acceptance/manifest.json` (13 sets) +
  `docs/ENGINE_ACCEPTANCE.md`: judge an engine against the baseline on verses found, wrong sends, and delay on verses **both**
  engines found. `offline-transcribe` takes `--start/--length` and `--coreml <helper>`.
- `scripts/eval/whisper_style_scenarios.py`: the 80 scripted scenarios re-run with Whisper-style text (punctuation,
  capitals, numbers as digits): unchanged.
- `scripts/eval/dropped_words.py`: two-sided count of words one engine heard and the other did not, over the same audio.

Other
- `702f835` Theme and slide editors: a text layer's fill opacity beside its colour, bound to the existing `layer.opacity`.
- `93ef337` One Kairo folder in Documents: `~/Documents/Kairo/Exports` and `~/Documents/Kairo/Media/<name>`
  (`documents.rs`; the old `Kairo Exports` and `Kairo Media` are moved in at first start, linked media paths are rewritten,
  a remembered export folder is repointed). Working files stay in `~/Library/Application Support/com.kairo.scripture`;
  screen recordings stay in `~/Movies/Kairo` (owner confirmed).
- Settings search box (`142231a`) is from the earlier part of this session.

## Results (real Whisper helper vs Nemotron, same audio, 13 acceptance sets)

Scored with `engine_acceptance.py engine` (helper from `f685fe2`; Oyedepo, accent and Adeboye were run with the helper from
before the two stream fixes and not re-run).

| Set | Group | Found (Nemotron → Whisper) | Wrong sends | Result |
|---|---|---|---|---|
| Oyedepo | held-out | 7 → 9 of 10 | 0 → 0 | pass |
| Adeboye | held-out | 11 → 11 of 11 | 0 → 0 | pass |
| Begg | held-out | 22 → 22 of 22 | 0 → 0 | pass |
| Baucham | held-out | 10 → 10 of 10 | 5 → 5 | pass |
| Keller | held-out | 8 → 8 of 8 | 4 → 3 | pass |
| Evans | held-out | 4 → 4 of 4 | 0 → 0 | **fail**: Proverbs 14:12 sent 6.7 s after it was said, Nemotron 2.2 s (median of 3 verses 6.7 s vs 3.6 s, gate is 2.0 s) |
| Iren | held-out | 4 → 4 of 4 | 0 → 1 | **fail**: John 9:7 sent while the passage is read aloud; Nemotron hears the same words |
| Accent | dev | 14 → 12 of 14 | 0 → 1 | advisory fail |
| Jakes | dev | 12 → 12 of 12 | 0 → 0 | advisory fail: citations 5.6 s vs 2.9 s over 2 verses |
| Bolaji, Furtick, Rogers, Stanley | dev | 6/4/13/3 → 6/4/12/2 | Furtick 0 → 2, others lower or equal | advisory fail (delays or one miss) |

Words one engine heard and the other did not (`dropped_words.py`, 11,253 words): runs of 4 or more words Nemotron has and
Whisper lacks went from 89 to 51; the reverse is 21. Total unmatched words, Nemotron-only 1,859 → 1,179, Whisper-only 1,115.
Detector scorecard (`scorecard.sh`) is identical to the last card before the Whisper work; 80 Whisper-style scenarios unchanged.
Helper: median pass about 1.0 s, 38–39 passes a minute, resident memory 90–180 MB.

Reading: accuracy is at or near Nemotron on held-out sets; the open risks are slower citations on a few sets, occasional
dropped chunks (fewer than before the fixes, still more than Nemotron), and nothing yet tested live.

## The failing sets: what was found, what was not (start here)

**Correction, 28 Nov (later):** the wrong sends below, and in the results table, were put on the wrong sermons
(`--explain` printed them above each set's row). John 9:7, 9:37 and 9:13 are **Keller**'s (Nemotron sends them too; the passage
is read aloud and the key leaves it out). **Iren**'s one wrong send is Mark 8:24. **Furtick**'s two were 2 Corinthians 9:14 and
Jeremiah 45:2, both fixed since, with a third fix for words fed twice when a recogniser's guess gets shorter. The check now
also cuts Nemotron's transcript to the same stretch of audio; on equal terms Rogers passes. Evans (delay) and Iren (Mark 8:24)
still fail.

Held-out (these block the engine gate):
- **Evans**, Proverbs 14:12: sent 6.7 s after it was said, Nemotron 2.2 s. Whisper's interims: "there is a way that" (+1.4 s),
  "… seems right to man" (+3.0 s), "… man proverb" (+4.5 s), then the next pass dropped "proverb" (+6.1 s); the send came at 6.7 s.
  Nemotron sent it from the quote words alone. **Open:** why the quote words did not send it on Whisper's text (pass spacing of
  1.5 s, the number held until two passes agree, or the matcher needing more words). Trace with `replay yt-evans-distract.engine
  --offline --trace <cues around 2710 s>` after copying the `.engine.json` into `parity/offline/` (remove it afterwards).
- **Iren**, John 9:7, 9:37, 9:13 sent while the passage is read aloud and not in the answer key. Nemotron's transcript has the
  same words and produced no wrong sends. **Open and most worth doing:** diff the two engines' detector notes cue by cue
  (`replay ... --offline --trace`) to see what differs (punctuation, segment breaks, timing). A read passage is common in sermons.

Dev sets (advisory):
- **Accent clip**: the run-on citation bug was fixed (`3e69f54`, 11 → 12 of 14). Still 2 missed and 1 wrong: not investigated.
- **Jakes** (citations 5.6 s vs 2.9 s over 2 verses) and **Bolaji** (6.9 s vs 0.8 s over 3): not investigated; may be noise at this
  count.
- **Furtick**: 2 wrong sends (Mark 8:24 from a passage retold in the sermon): not investigated.
- **Rogers** and **Stanley**: one miss each: not investigated.

Rule for all of them (`feedback-foundations-over-patches`): find the cause that would affect other sermons, fix that, and re-run
the scorecard and the held-out sets; no rule for one clip.

## Measurements worth knowing

- Fresh Neural Engine build of a new helper file on an M1 8 GB: 293–300 s. The same file and path again: 4 s. A byte-identical
  copy at a new path: 300 s. The same bytes replaced at the same path: 293 s. So every update that replaces the file costs
  5 minutes unless the stable copy (`55e9a24`) is kept. The stable copy is compared by CDHash because every release is signed
  again with a new timestamp. **Not yet checked on a real signed release.**
- Passes: median about 1.0–1.1 s, about 38–39 a minute, helper memory about 180 MB resident.
- Compute option `KAIRO_WHISPER_COMPUTE=gpu`: loads in ~75–80 s, then crashes on the first pass (an Apple graph error about a
  tensor shape in this converted model). Not usable as a "start instantly" bridge. CPU only: 7.5–16 s a pass, too slow.
- Low free disk (< ~3 GB) makes macOS drop prepared models; Start then waits for a rebuild.

## What is NOT done or not verified

1. **Never run end to end in the real app.** Test with `KAIRO_KEEP_NEMOTRON=1`, or the dev machine's Nemotron model is
   deleted when Whisper is ready. Check: new install (Whisper only, Settings row timer, Start opens Settings and listens by
   itself), update from Nemotron (keeps listening, Whisper prepares, Nemotron removed), update with an unchanged helper
   (no rebuild), update with a changed helper.
2. CI: push a non-main branch and run `gh workflow run build.yml --ref <branch>`; confirm the `whisper-speech` job, signing,
   and the helper inside the app. Releases and tags are the owner's.
3. Windows and Intel: no hardware here. They keep Nemotron. A GPU Whisper path would be a whisper.cpp (Vulkan/CUDA) build via
   CI plus a forced-prefix patch and a port of `StreamPolicy`; the shared test vectors are the policy-check cases. Unverified.
4. Memory and CPU compared with Nemotron over a full sermon; singing; paraphrase speed with the meaning model; a transcript
   quality number.
5. Iren's "wrong" sends (John 9:7, 9:37, 9:13) are the passage read aloud and not in the answer key; Nemotron hears the same
   words. Decide whether the key or the detector should change.
6. Citation delay on a few sets is 3–6 s slower than Nemotron (Jakes, Bolaji; 2–3 verses each): noise or real, unknown.
7. First install waits about 5 minutes with nothing to listen with (owner's choice). If a macOS update drops the prepared model
   on a Mac without Nemotron, Start waits again.
8. Other languages: still Nemotron's "multi" model, untouched.

## How to run things

- Build the helper: `FORCE=1 scripts/build-whisper-speech.sh` (runs `policy-check` first). Any change to its bytes costs ~5 min of
  macOS preparation on first load, so batch changes.
- One sermon window through the real helper: `export KAIRO_OFFLINE_MODEL=<kairo-train/whisper-model>`;
  `offline-transcribe <audio> <fixture>.engine --coreml <helper> --start S --length 390 < /dev/null`, then move
  `parity/offline/<fixture>.engine.json` out; **always `< /dev/null`** (it reads stdin). Score:
  `python3 -I scripts/eval/engine_acceptance.py engine --dir <dir> [--explain]`; drops:
  `python3 -I scripts/eval/dropped_words.py <dir>`.
- Detector regressions: `scripts/eval/scorecard.sh` (about 2 minutes) against the last card in `eval/scorecard/`.
- Rust: `cargo test -p kairo-detect`, `cargo test -p kairo-server` (186 pass). Swift: `swift run policy-check`.
- One heavy job at a time on the 8 GB Mac (three transcriptions plus a build froze it).

## Leftovers in the worktree (not mine, left alone)

`parity/offline/odukoya-trem.json`, `src-tauri/crates/kairo-semantic/bench/*.json`, and older untracked scorecards in
`eval/scorecard/`. Temporary files in `/tmp` (`/tmp/real*`, helper copies) can be deleted.
