#!/usr/bin/env bash
# Builds the Whisper speech engine for Windows and Intel Macs (src-tauri/whisper-ggml: Whisper large-v3-turbo on whisper.cpp, on
# the graphics card) into src-tauri/bin/kairo-whisper-ggml[.exe], which ships inside the app. The streaming rules are checked
# first (the same cases as the Mac engine's policy-check); a build whose rules fail is not made.
#
#   scripts/build-whisper-ggml.sh            # this computer: Vulkan on Windows, Metal on a Mac
#   TARGET=x86_64-apple-darwin scripts/build-whisper-ggml.sh   # an Intel Mac build from an Apple Silicon one (CI)
#
# Windows needs the Vulkan SDK (VULKAN_SDK set); the program then needs only the graphics driver's Vulkan, which every current
# driver installs. The processor code is built for any x86-64 with AVX2 (2013 on), not for the build machine.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PKG="$ROOT/src-tauri/whisper-ggml"
OUT="$ROOT/src-tauri/bin"
export GGML_NATIVE=OFF

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*|Windows_NT) FEATURE=vulkan; EXE=.exe
    # One file with its C runtime inside, so nothing else has to be installed.
    export RUSTFLAGS="${RUSTFLAGS:-} -C target-feature=+crt-static"
    # whisper.cpp's Vulkan shaders are built many folders deep; Visual Studio's tools stop at 260 characters of path.
    export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-C:/kt}"
    # whisper.cpp's C types are laid out differently on Windows, so its bindings are made here (LLVM's libclang) and not
    # taken ready-made from the crate, which are a Mac's and Linux's.
    [[ -z "${LIBCLANG_PATH:-}" && -d "/c/Program Files/LLVM/bin" ]] && export LIBCLANG_PATH="C:\\Program Files\\LLVM\\bin" ;;
  Darwin) FEATURE=metal; EXE=; export WHISPER_DONT_GENERATE_BINDINGS=1 ;;
  *) FEATURE=vulkan; EXE=; export WHISPER_DONT_GENERATE_BINDINGS=1 ;;
esac

cargo test --release --manifest-path "$PKG/Cargo.toml" --lib

ARGS=(build --release --manifest-path "$PKG/Cargo.toml" --features "$FEATURE" --bin kairo-whisper-ggml)
DIR="${CARGO_TARGET_DIR:-$PKG/target}"
BIN="$DIR/release/kairo-whisper-ggml$EXE"
if [[ -n "${TARGET:-}" ]]; then
  ARGS+=(--target "$TARGET")
  BIN="$DIR/$TARGET/release/kairo-whisper-ggml$EXE"
fi
cargo "${ARGS[@]}"
mkdir -p "$OUT"
cp "$BIN" "$OUT/kairo-whisper-ggml$EXE"
[[ -z "$EXE" ]] && { strip -x "$OUT/kairo-whisper-ggml" 2>/dev/null || true; }
echo "built $OUT/kairo-whisper-ggml$EXE"
