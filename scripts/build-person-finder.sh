#!/usr/bin/env bash
# Builds the person finder for macOS (src-tauri/person-finder: Apple's Vision framework, for a camera that follows a
# person) into src-tauri/bin/kairo-person-finder. docs/CAMERA_FOLLOW.md.
#
#   scripts/build-person-finder.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/src-tauri/person-finder/main.swift"
OUT="$ROOT/src-tauri/bin"

if [[ -x "$OUT/kairo-person-finder" && -z "${FORCE:-}" && "$OUT/kairo-person-finder" -nt "$SRC" ]]; then
  echo "kairo-person-finder already at $OUT (FORCE=1 to rebuild)"; exit 0
fi

mkdir -p "$OUT"
swiftc -O -target arm64-apple-macos14.0 "$SRC" -o "$OUT/kairo-person-finder"
strip -x "$OUT/kairo-person-finder" 2>/dev/null || true
echo "built $OUT/kairo-person-finder"
