#!/usr/bin/env bash
# Builds the text reader for macOS (src-tauri/text-reader: Apple’s Vision framework, for an order of service that is a
# picture) into src-tauri/bin/kairo-text-reader.
#
#   scripts/build-text-reader.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/src-tauri/text-reader/main.swift"
OUT="$ROOT/src-tauri/bin"

if [[ -x "$OUT/kairo-text-reader" && -z "${FORCE:-}" && "$OUT/kairo-text-reader" -nt "$SRC" ]]; then
  echo "kairo-text-reader already at $OUT (FORCE=1 to rebuild)"; exit 0
fi

mkdir -p "$OUT"
swiftc -O -target arm64-apple-macos14.0 "$SRC" -o "$OUT/kairo-text-reader"
strip -x "$OUT/kairo-text-reader" 2>/dev/null || true
echo "built $OUT/kairo-text-reader"
