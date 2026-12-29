#!/usr/bin/env bash
# Compile against the native engine build produced by tools/build_macos.sh.
# Usage: bash tools/test_metal_wide_mm.sh /path/to/build.XXXXXX [--tail]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ $# == 1 || ( $# == 2 && "$2" == "--tail" ) ]] || { echo "Usage: $0 /path/to/build.XXXXXX [--tail]" >&2; exit 1; }
WORK="$(cd "$1" && pwd)"
G="$WORK/build/ggml/src"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/anima-wide-mm.XXXXXX")"
trap 'rm -f "$TMP/test_metal_wide_mm"; rmdir "$TMP"' EXIT
clang++ -O3 -std=c++17 -arch arm64 -I"$WORK/src/ggml/include" \
  "$ROOT/tools/test_metal_wide_mm.cpp" \
  "$G/libggml.a" "$G/libggml-cpu.a" "$G/ggml-blas/libggml-blas.a" \
  "$G/ggml-metal/libggml-metal.a" "$G/libggml-base.a" \
  -framework Accelerate -framework Foundation -framework Metal -framework MetalKit -o "$TMP/test_metal_wide_mm" "${@:2}"
"$TMP/test_metal_wide_mm"
