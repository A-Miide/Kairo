# Third-party software shipped with Kairo

## FFmpeg

Kairo carries a small build of [FFmpeg](https://ffmpeg.org) (LGPL 2.1 or later)
and runs it as a separate program, only to turn a video its web view can't play
(mkv, avi, wmv, flv, mpg, ts, 3gp, ProRes …) into a standard MP4 the first time
it's used. The original file is never touched; the converted copy is kept in
the app's `media-cache` folder.

It is also the encoder for **live streaming** (Settings → Streaming,
`src-tauri/src/stream.rs`): Kairo's graphics, the Director's camera
(AVFoundation on macOS, DirectShow on Windows) and the audio input, encoded once
to H.264 and AAC and sent over RTMP or RTMPS to every destination (the `flv` and
`tee` muxers; TLS by the operating system: Secure Transport on macOS, Schannel
on Windows). The Linux build has no LGPL H.264 encoder and no TLS, so streaming
there needs an FFmpeg with H.264 set with `KAIRO_FFMPEG`.

- **Version:** 9.0.2, built from the official source
  (`ffmpeg-9.0.2.tar.xz`, SHA-256 `8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e`),
  unmodified. Source: <https://ffmpeg.org/releases/>.
- **Builds (LGPL components only — no GPL, no x264):**
  - macOS: `scripts/build-ffmpeg-macos.sh` — universal; H.264 by macOS's
    VideoToolbox.
  - Windows: `scripts/build-ffmpeg-linux.sh windows` (mingw-w64 cross-build) —
    H.264 by Media Foundation, VP9 as the fallback.
  - Linux: `scripts/build-ffmpeg-linux.sh linux` — VP9 (no LGPL H.264 encoder).
  The exact configure line is printed by `ffmpeg -version`. CI builds all three
  (the `ffmpeg` job in `.github/workflows/build.yml`) and the app bundles the one
  for its OS in `bin/` beside the UI files.
- **libvpx 1.17.0** (BSD-3-Clause) is linked into the Windows and Linux builds
  for the VP9 encoder; source: <https://github.com/webmproject/libvpx>.
- A different `ffmpeg` can be used by setting `KAIRO_FFMPEG`; with none bundled
  the app uses one on the PATH. For streaming, when the bundled one cannot
  stream (an older build without RTMP), the app looks for one on the PATH that
  can, and uses its hardware H.264 encoder where there is one (libx264 only as a
  last resort, from an FFmpeg the user installed, never shipped).

## NDI® runtime

NDI® is a registered trademark of Vizrt NDI AB (<https://ndi.video>).

Kairo does **not** ship NDI's files. The first time an NDI output is turned
on and no NDI runtime is present, Kairo offers to fetch NDI's own free
redistributable from NDI (`https://ndi.link/NDIRedistV6Apple`,
`https://ndi.link/NDIRedistV6`), after the operator accepts NDI's licence
(`kairo-server/src/ndi_runtime.rs`):

- **macOS:** the package must be signed by NewTek (team `W8U66ET244`) and
  notarized by Apple, and `libndi.dylib` inside it signed by the same team;
  only that library and NDI's `libndi_licenses.txt` are kept, in the app's
  data folder (`ndi/`). Nothing is installed system-wide; no password.
- **Windows:** the installer must carry a valid NewTek/NDI Authenticode
  signature; it then runs silently (Windows asks for permission once).
- **Linux:** NDI publishes no runtime download; the user installs NDI.

The sender (`src-tauri/src/ndi.rs`) loads Kairo's fetched copy first, then any
installed NDI runtime. Settings → About carries NDI's trademark notice.
Because NDI is fetched from NDI rather than shipped, Kairo's own licence
(open source or not) is unaffected.

## Blackmagic Design DeckLink

Kairo is compatible with Blackmagic Design DeckLink. The DeckLink API headers
(`/Mac/Include`, `/Win/Include`, `/Linux/Include` of the Desktop Video SDK)
are distributed under Blackmagic's permissive header licence (kept intact in
each file). The DeckLink driver library itself is not bundled: it comes with
Blackmagic Desktop Video, which DeckLink owners already have installed.

## Meaning models

Bundled for meaning-based detection, fetched at pinned revisions and checked by
checksum (`src-tauri/crates/kairo-eval/src/bin/bundle-data.rs`):

- **bge-small-en-v1.5** by BAAI (MIT), as the int8 ONNX export
  [`Xenova/bge-small-en-v1.5`](https://huggingface.co/Xenova/bge-small-en-v1.5)
  — the sentence embedder, and the verse index built from it.
- **ms-marco-MiniLM-L-6-v2** (Apache 2.0), as the int8 ONNX export
  [`Xenova/ms-marco-MiniLM-L-6-v2`](https://huggingface.co/Xenova/ms-marco-MiniLM-L-6-v2)
  — the cross-encoder that rereads the shortlist.
- **MobileSAM** by Chaoning Zhang et al. (Apache 2.0), built on Segment Anything by Meta (Apache 2.0), as the ONNX
  export [`Acly/MobileSAM`](https://huggingface.co/Acly/MobileSAM) (MIT) — object selection in Screens → Photo setup.
- **PP-OCRv6 small** by the PaddleOCR authors / Baidu (Apache 2.0), as their own ONNX files
  [`PP-OCRv6_small_det_onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx) and
  [`PP-OCRv6_small_rec_onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx), unmodified — the words in a photo or
  scan of an order of service (`kairo-server/src/text_reader.rs`, whose code is Kairo's own).

Downloaded on demand for services in other languages (not bundled), from Kairo's
`meaning-pack` release; it replaces the English meaning model for those services:

- **multilingual-e5-small** by the intfloat authors / Microsoft (MIT), as the int8 ONNX export
  [`Xenova/multilingual-e5-small`](https://huggingface.co/Xenova/multilingual-e5-small),
  with its word list cut from 250,000 to the 50,556 words Kairo's Bibles and sermons use
  (the transformer is untouched) — the sentence embedder, and the KJV verse index built from it.

## Related verses (`kairo-server/src/related.bin`)

- **Bible cross references** by [openbible.info](https://www.openbible.info/labs/cross-references/), licensed under a
  [Creative Commons Attribution License](https://creativecommons.org/licenses/by/4.0/); mostly from the public-domain
  *Treasury of Scripture Knowledge*. File dated 2026-12-21, reduced by `scripts/make-related-verses.py` to the three
  references readers found most helpful for each verse. It has no Bible text.

## Speech engine chosen by the computer (switched off, `docs/ENGINE_BY_HARDWARE.md`)

- **Parakeet Ultra**, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): the Core ML build by
  FluidInference (<https://huggingface.co/FluidInference/parakeet-ultra-coreml>) of
  [moondream/parakeet-ultra](https://huggingface.co/moondream/parakeet-ultra), which is trained further from NVIDIA's
  `parakeet-tdt-0.6b-v3`. Downloaded unmodified, only when the choice is switched on. Before it is switched on for
  everyone, the same credit goes in Settings → About.

## Sound models (`databases/vad`)

- **Silero VAD** (`silero_vad.onnx`, MIT, <https://github.com/snakers4/silero-vad>):
  tells speech from silence for the interpreter check (`kairo-server/src/interpretation.rs`).
- **YAMNet** (`yamnet.onnx`, Apache 2.0, Copyright 2022 Google LLC; AudioSet labels CC BY 4.0):
  tells singing from preaching (`kairo-server/src/music.rs`). It is Google's YAMNet v1 as converted
  to ONNX by <https://huggingface.co/audiomagic/yamnet-onnx> (`yamnet.onnx`, SHA-256
  `d3835ffbbd4a1bb3e777f0ca217b5007907f5171dd5d17c4236b95b2af8f908e`), with its weights stored
  as 8-bit integers (onnxruntime dynamic quantisation, 16.1 → 5.0 MB; shipped file SHA-256
  `c0ff18ff08a7c90a657832c0c868b31c75c1608d504c5c5ba2b68b3a34af312f`). On eight service recordings
  it switched singing on and off at the same moments as the original, give or take a few short spans.

## Lighting design (`kairo-lighting`, `src/lighting.js`)

- **Cues to another lighting program:** only that program's published OSC cue address,
  `/live/<Page>/cue/<Cue>/activate` on UDP 21600 with no arguments, is used. No code was taken. Kairo's Art-Net, sACN, RDM, patch and look code is its own, written from the Art-Net 4,
  ANSI E1.31 and ANSI E1.20 specifications.
- **serialport** (the Rust crate, MPL-2.0; <https://github.com/serialport/serialport-rs>): opens the serial port a
  USB DMX adapter appears as, and lists ports with their USB ids. Used unmodified, as a dependency of
  `kairo-server` (without its `libudev` feature, so Linux needs no extra system library). The adapter
  framing (`kairo-lighting/src/usb.rs`) is Kairo's own, written from the adapters' published serial
  interface descriptions (the common Pro message framing, and the open type's plain
  serial break and 250000 baud DMX signal).
- **Open Fixture Library** (<https://open-fixture-library.org>, source <https://github.com/OpenLightingProject/open-fixture-library>):
  Kairo reads fixture definitions in its JSON format (`kairo-lighting/src/ofl.rs`). **None of it is bundled.**
  What was found (3 Dec 2026): the repository's `LICENSE` is the MIT License (copyright Florian and Felix
  Edelmann), and the site's About page says "the full code of the Open Fixture Library is open source (licensed
  under the MIT License)". The fixture files under `fixtures/` carry no separate licence of their own, and
  no statement anywhere in the repository or site says that the fixture *data* is released under MIT or any
  other licence (the statements are about the code; the data comes from many contributors and from manufacturers'
  manuals). That is not clear enough to redistribute the data, so Kairo ships none of it. The volunteer
  downloads what they want from the library and gives Kairo a definition file, a folder of them, or the
  library's zip (Lights, Find, Add from the library); the server keeps what it reads in the app's data folder,
  on that computer only. If the library's maintainers later state a data licence that allows redistribution,
  a starter set could be bundled with the notice that licence asks for.

## Video switcher and camera control (`kairo-video-control`)

- **Churchfront Video**, Copyright 2026 Churchfront LLC, licensed under the Apache License, Version 2.0
  (a copy is in `src-tauri/crates/kairo-video-control/LICENSE-APACHE`). `kairo-video-control` ports its switcher and camera code
  (`Sources/CueATEM/ATEM.swift`, `Sources/CueATEM/PTZ.swift`, `Sources/CueVideo/DeviceFinder.swift`, parts of
  `Sources/CueVideo/ShotDeck.swift`), its following of a person (`Sources/CueVideo/Tracker.swift`, `Identity.swift`, and
  the sums of `StageScan.swift`) and its tests (`Tests/CueVideoTests/StageTests.swift` among them) from Swift to Rust.
  `src-tauri/person-finder/main.swift` is taken from `Tracker.swift` and `Identity.swift`. **Changed**: each ported file says at its top
  what differs. The recordings in `tests/original/` were made by running that code against pretend devices and people. None of
  its name, logo, typeface or pictures is used; the licence doesn't grant the use of its trademark.
- **socket2** (MIT or Apache 2.0): keeps the connection to a camera alive. **if-addrs** (MIT or BSD-3-Clause): lists
  this computer's own addresses for the device search. Both unmodified.
- ATEM is a trademark of Blackmagic Design. Canon and PTZOptics are trademarks of their owners. Kairo is not
  affiliated with or endorsed by any of them.

## PDF.js

[PDF.js](https://mozilla.github.io/pdf.js/) (Apache License 2.0, Mozilla Foundation) reads PDFs in Kairo's own page
(`src/pdf_read.js`). It is loaded only when a PDF is imported and nothing is sent anywhere.

- **Version:** `pdfjs-dist` 6.5.438 from npm, the `legacy` build, unmodified, in `src/vendor/pdfjs/` with its licence.
- `wasm/` holds its plain JavaScript decoders for scanned pages (JBIG2, JPEG 2000), with their licences.
- Scripts inside a PDF never run: `isEvalSupported` is off and the scripting build is not shipped.

## Single instance plugin (macOS and Windows)

[tauri-plugin-single-instance](https://github.com/tauri-apps/plugins-workspace) 2.4.5 (Apache 2.0 or MIT, Tauri Programme) is in
`src-tauri/vendor/tauri-plugin-single-instance/` with its licences and without its Linux half; the README there says why.

## Rhema

The way Kairo turns a song's slide early (`src/lyrics_follow.js`, `_tellEnding`: the words left on the slide against
the singers' pace) is taken from [Rhema](https://github.com/openbezal/rhema), rewritten; none of its code is included.
MIT License, © 2025 OpenBezal.
