#!/usr/bin/env bash
# Compile against the native engine build produced by tools/build_macos.sh.
# Usage: bash tools/test_metal_wide_mm.sh /path/to/build.XXXXXX [--tail|--auto]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ $# == 1 || ( $# == 2 && ( "$2" == "--tail" || "$2" == "--auto" ) ) ]] || { echo "Usage: $0 /path/to/build.XXXXXX [--tail|--auto]" >&2; exit 1; }
WORK="$(cd "$1" && pwd)"
G="$WORK/build/ggml/src"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/anima-wide-mm.XXXXXX")"
trap 'rm -f "$TMP/test_metal_wide_mm" "$TMP"/auto-*.log; rmdir "$TMP"' EXIT
clang++ -O3 -std=c++17 -arch arm64 -I"$WORK/src/ggml/include" \
  "$ROOT/tools/test_metal_wide_mm.cpp" \
  "$G/libggml.a" "$G/libggml-cpu.a" "$G/ggml-blas/libggml-blas.a" \
  "$G/ggml-metal/libggml-metal.a" "$G/libggml-base.a" \
  -framework Accelerate -framework Foundation -framework Metal -framework MetalKit -o "$TMP/test_metal_wide_mm"
if [[ "${2:-}" == "--auto" ]]; then
  for n in 3951 3952 3953; do
    f="$TMP/auto-$n.log"
    MTL_SHADER_VALIDATION=1 MTL_SHADER_VALIDATION_REPORT_TO_STDERR=1 "$TMP/test_metal_wide_mm" --auto "$n" >"$f" 2>&1 || { cat "$f"; exit 1; }
    grep '^PASS ' "$f"
    if [[ "$n" -ge 3952 ]]; then
      grep -q 'base =.*kernel_mul_mm_wide_tail' "$f" || { echo "Expected auto tail"; exit 1; }
    else
      if grep -q 'base =.*kernel_mul_mm_wide_tail' "$f"; then echo "Unexpected auto tail"; exit 1; fi
    fi
  done
else
  "$TMP/test_metal_wide_mm" "${@:2}"
fi
