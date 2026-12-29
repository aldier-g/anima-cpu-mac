#!/usr/bin/env bash
# Same-tile equality, workspace and timing comparison using a supplied test image.
# Usage: bash tools/test_metal_esrgan_bands.sh /path/to/sd-cli /path/to/RealESRGAN_x4plus_anime_6B.pth /path/to/512x512.png
set -euo pipefail
[[ $# == 3 ]] || { echo "Usage: $0 sd-cli esrgan-model test-image" >&2; exit 1; }
CLI="$1"; MODEL="$2"; IMAGE="$3"
[[ -x "$CLI" && -f "$MODEL" && -f "$IMAGE" ]] || { echo "Missing binary, model or image" >&2; exit 1; }
D="$(mktemp -d "${TMPDIR:-/tmp}/anima-esrgan-bands.XXXXXX")"
echo "Results: $D"
i=0
for mode in 0 128 128 0; do
  tag="$i-$mode"
  ANIMA_METAL_ESRGAN_BAND_MB="$mode" /usr/bin/time -p "$CLI" -M upscale -i "$IMAGE" \
    --upscale-model "$MODEL" --backend MTL0 --upscale-tile-size 192 -t 2 -v \
    -o "$D/$tag.png" >"$D/$tag.log" 2>&1
  echo "$tag"
  grep -E 'esrgan compute buffer size.*MTL0|upscale completed|^real ' "$D/$tag.log"
  if [[ "$mode" == 128 ]]; then
    grep -q 'ESRGAN Metal final stage:' "$D/$tag.log" || { echo "Banded path not selected; use the validated model and 512x512 input" >&2; exit 1; }
  elif grep -q 'ESRGAN Metal final stage:' "$D/$tag.log"; then
    echo "Unexpected banded path" >&2; exit 1
  fi
  cmp "$D/0-0.png" "$D/$tag.png"
  i=$((i+1))
done
echo "PASS: all four output PNGs byte-identical"
