#!/usr/bin/env bash
# Builds the Whisper speech engine for Apple Silicon (src-tauri/whisper-speech: Whisper large-v3-turbo as Core ML on the
# Neural Engine, WhisperKit) into src-tauri/bin/kairo-whisper-speech, which ships inside the app beside kairo-coreml-speech.
# The streaming rules are checked first (`swift run policy-check`); a build whose rules fail is not made.
#
#   scripts/build-whisper-speech.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PKG="$ROOT/src-tauri/whisper-speech"
OUT="$ROOT/src-tauri/bin"

if [[ -x "$OUT/kairo-whisper-speech" && -z "${FORCE:-}" && "$OUT/kairo-whisper-speech" -nt "$PKG/Sources/kairo-whisper-speech/main.swift" && "$OUT/kairo-whisper-speech" -nt "$PKG/Sources/StreamPolicy/StreamPolicy.swift" && "$OUT/kairo-whisper-speech" -nt "$PKG/Package.swift" ]]; then
  echo "kairo-whisper-speech already at $OUT (FORCE=1 to rebuild)"; exit 0
fi

swift package resolve --package-path "$PKG"
swift run --package-path "$PKG" policy-check

swift build -c release --package-path "$PKG" --arch arm64 --product kairo-whisper-speech
BIN="$(swift build -c release --package-path "$PKG" --arch arm64 --show-bin-path)"
mkdir -p "$OUT"
cp "$BIN/kairo-whisper-speech" "$OUT/kairo-whisper-speech"
strip -x "$OUT/kairo-whisper-speech" 2>/dev/null || true
echo "built $OUT/kairo-whisper-speech"
