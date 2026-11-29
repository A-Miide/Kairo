# Judging a speech engine

A new speech engine, or the same model on a new kind of computer, ships only if it does as well as the standard engine on the
same sermons. This is the check.

```bash
(cd src-tauri && cargo build --release -p kairo-eval --bin replay)   # once
scripts/eval/engine_acceptance.py <engine> [--dir DIR]
```

`<engine>` names the candidate. For each set in `eval/acceptance/manifest.json` its transcript is
`DIR/<fixture>.<engine>.json` (default `parity/offline`), in the offline format `replay` reads. The standard engine's own
transcript (`baseline` in the manifest) is replayed beside it through the same detector, cut to the stretch of audio the
candidate's transcript covers (the detector remembers what it has heard, so both must start at the same place), and only the
set's window of minutes is scored against the answer key in `eval/fixtures`. `--explain` prints each set's misses and wrong
sends under its row, each line naming the set.

A set **passes** when the candidate finds at least as many verses as the baseline and sends no more wrong ones. Delay is
checked against `rules` in the manifest (on the verses both engines put on screen, a median no more than 2 s slower than the baseline for any kind: only verses both found are compared, so an engine that also finds, late, verses the other missed isn't penalised for finding them). A set with no
transcript counts as not passing. The exit status is 0 only when every set passes.

## Sets

An accented speaker (the Identity in Christ clip), a fast preacher with long runs of scripture (Oyedepo, the window of
"Enough is Enough"), a slow clear one (Adeboye), dense quoting (Begg) and a rhythmic one (Jakes). Add a set by adding its
answer key to `eval/fixtures` and a line to the manifest.

## Why it exists

The detector is the same code on every computer, but what it is fed differs by engine, and an engine can differ by runtime:
the same model compressed for a graphics card can hear a little differently from the one on the Neural Engine. The Core ML
move for the standard engine was accepted the same way (same model, same or better results on the eval sermons, see
`offline.rs`). Run this for each engine and each kind of computer before it ships.

The engine for a computer is chosen from what it has (`capability.rs`); this check is what says each choice is safe.

## When a set fails, or a wrong verse goes up

Every miss and every wrong send is investigated, with `--explain`, and fixed at the stage that caused it, for every set, never for
one clip:

1. **The model heard it wrong** ("verse 31" heard as "verse 3"): change how the engine is used (settling numbers, the buffer policy).
2. **The engine's policy lost it** (a held number, a cut sentence, a dropped segment): change the policy.
3. **The detector mishandled correct text:** a general rule, replayed on the whole scorecard. No rule names a verse or a clip.

After a fix, run the check again on every set, and the scorecard, so a gain in one place is not a loss in another.
