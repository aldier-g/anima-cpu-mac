#!/usr/bin/env bash
# Usage: bash tools/test_metal_fa_q16.sh /path/to/build.XXXXXX [--bench|--auto]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ $# == 1 || ( $# == 2 && ( "$2" == "--bench" || "$2" == "--auto" ) ) ]] || { echo "Usage: $0 /path/to/build.XXXXXX [--bench|--auto]" >&2; exit 1; }
WORK="$(cd "$1" && pwd)"
G="$WORK/build/ggml/src"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/anima-fa-q16.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
clang++ -O3 -std=c++17 -arch arm64 -I"$WORK/src/ggml/include" \
  "$ROOT/tools/test_metal_fa_q16.cpp" \
  "$G/libggml.a" "$G/libggml-cpu.a" "$G/ggml-blas/libggml-blas.a" \
  "$G/ggml-metal/libggml-metal.a" "$G/libggml-base.a" \
  -framework Accelerate -framework Foundation -framework Metal -framework MetalKit -o "$TMP/test"
if [[ "${2:-}" == "--bench" ]]; then
  "$TMP/test" 8892 8892 30 60 16 0
  "$TMP/test" 3952 3952 30 10 16 0
  "$TMP/test" 8892 512 30 10 16 0
  "$TMP/test" 8892 8892 1 0 16 1
elif [[ "${2:-}" == "--auto" ]]; then
  for tuple in '3951 64 0 0' '3952 64 0 1' '3953 65 0 1' '3952 64 1 0'; do
    read -r n k m expected <<< "$tuple"
    f="$TMP/auto-$n-$k-$m.log"
    MTL_SHADER_VALIDATION=1 MTL_SHADER_VALIDATION_REPORT_TO_STDERR=1 "$TMP/test" "$n" "$k" 1 0 2 1 "$m" 2 1 auto >"$f" 2>&1 || { cat "$f"; exit 1; }
    grep 'EXACT' "$f"
    if [[ "$expected" == 1 ]]; then
      grep -q 'base =.*q16' "$f" || { echo "Expected auto q16"; exit 1; }
    else
      if grep -q 'base =.*q16' "$f"; then echo "Unexpected auto q16"; exit 1; fi
    fi
  done
else
  for tuple in '511 512 0' '512 512 0' '513 513 0' '527 519 0' '528 576 1' '544 575 0' '576 512 0' '1024 64 0'; do
    read -r n k m <<< "$tuple"
    f="$TMP/$n-$k-$m.log"
    MTL_SHADER_VALIDATION=1 MTL_SHADER_VALIDATION_REPORT_TO_STDERR=1 "$TMP/test" "$n" "$k" 1 0 2 1 "$m" >"$f" 2>&1 || { cat "$f"; exit 1; }
    grep 'EXACT' "$f"
    if [[ "$n" -lt 512 || "$m" == 1 ]]; then
      if grep -q 'base =.*q16' "$f"; then echo "Unexpected q16 selection"; exit 1; fi
    else
      grep -q 'base =.*q16' "$f" || { echo "Expected q16 selection"; exit 1; }
    fi
  done
  for n in 513 520 521; do
    for k in 1 63 65 513; do
      f="$TMP/edge-$n-$k.log"
      MTL_SHADER_VALIDATION=1 MTL_SHADER_VALIDATION_REPORT_TO_STDERR=1 "$TMP/test" "$n" "$k" 1 0 2 1 0 >"$f" 2>&1 || { cat "$f"; exit 1; }
      grep 'EXACT' "$f"
      grep -q 'base =.*q16' "$f" || { echo "Expected q16 selection"; exit 1; }
    done
  done
  for tuple in '1 1' '2 2'; do
    read -r hk batch <<< "$tuple"
    f="$TMP/fallback-$hk-$batch.log"
    MTL_SHADER_VALIDATION=1 MTL_SHADER_VALIDATION_REPORT_TO_STDERR=1 "$TMP/test" 513 65 1 0 2 1 0 "$hk" "$batch" >"$f" 2>&1 || { cat "$f"; exit 1; }
    grep 'EXACT' "$f"
    if grep -q 'base =.*q16' "$f"; then echo "Unexpected q16 selection"; exit 1; fi
  done
fi
