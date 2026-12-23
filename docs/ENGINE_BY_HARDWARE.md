# The speech engine chosen by the computer

Kairo can choose the English speech engine from the computer's hardware: Parakeet Ultra where the graphics hardware runs
it, Nemotron everywhere else. The operator never chooses, and a computer never downloads an engine it can't run.

**It is off.** Ultra has not been shown to beat Nemotron, so every computer uses Nemotron, exactly as before.

- **Switch it on (developers):** start Kairo with `KAIRO_ENGINE_BY_HARDWARE=1`. It is the only switch (`engine_choice::on`).
- **Make it the default one day:** change `on()` in `kairo-server/src/engine_choice.rs`, after the acceptance run below.
- Kairo Lab's engine picker is separate and not affected.

## What it does when it is on

| Computer (`capability::tier`) | Engine |
| --- | --- |
| Apple Silicon Mac (`Neural`) | Ultra |
| A real graphics card (`Gpu`) | Nemotron, until an Ultra for graphics cards exists |
| Everything else (`Standard`), Intel Macs included | Nemotron |

1. **A new computer** downloads only its own engine when the operator presses Download.
2. **A computer that has Nemotron** keeps using it. Between services Kairo downloads Ultra beside it (about 630 MB), if the
   disk keeps the free space macOS needs. The files are pinned to one published version and checked by size and SHA-256.
3. **The check.** Kairo times Ultra on 20 seconds of made-up sound. It must run at twice the speed of speech or more, once
   in three tries. Start goes first: pressing it stops the check, which runs again later. The answer is kept in
   `engine-check.json` beside the models. On an 8 GB M1 busy with other work it measured 1.4 to 2.0, just too slow, so such
   a Mac may well stay with Nemotron. Measure an idle one before trusting the limit (`MIN_PACE`).
4. **Too slow or broken:** that computer keeps Nemotron and doesn't ask again for this version of Ultra. If it had no
   Nemotron, Ultra is removed and Nemotron downloaded.

During a service Nemotron takes over by itself, with the last seconds of sound heard again, when Ultra

- doesn't start, can't restart, or stops three times in a minute: for good, on this computer;
- says nothing through 30 seconds of speech: for this service only.

Nothing is said on screen about the choice. The log has it under `server:engine-choice` and `server:listening-with`.

Code: `engine_choice.rs` (the rules, the check), `capability.rs` (what the computer is), `installer.rs` (the downloads),
`offline.rs` (`try_launch`, `take_over`).

## What Ultra on a Windows graphics card needs

It doesn't exist yet. On the processor alone Ultra takes about 3.7 cores, too much beside a service. To build it:

1. **A model for it.** The Mac one is Core ML and runs only on a Mac. Windows needs the same network as ONNX, in half
   precision, exported from the original and compared word for word with the Mac's output on the same recordings.
2. **A runtime that uses the card.** ONNX Runtime with DirectML (any maker's card) or CUDA (NVIDIA only, much larger files).
   DirectML is the one to try first. Its DLLs have to be shipped, signed with the app and listed in `THIRD_PARTY.md`.
3. **A helper program** that speaks what `kairo-coreml-speech` speaks (sound in on stdin, `K1` lines out, `KAIRO_SPEECH_ACK`
   for the check), with the same sentence-by-sentence decoding. `time_engine` and `supervise` then work unchanged.
4. **A download entry** in `installer.rs` for that model, and `suited(Tier::Gpu)` returning Ultra.
5. **Real computers.** `tier` asks for 2 GB on the card and 8 GB in the computer. Those numbers were never tried: check them
   on an older card, on a laptop with two graphics chips, and while Kairo is drawing four screens on the same card.

## Before it is switched on for anyone

- Ultra clearly better than Nemotron on the test sermons and songs, on the Mac and on Windows. On 22 December 2026 it was level
  on scripture and behind on songs.
- A two-hour live run on an 8 GB Mac, watching memory.
- The owner's word on point 2 above: today nothing downloads without being asked for.
