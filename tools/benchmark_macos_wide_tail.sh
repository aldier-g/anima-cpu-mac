#!/usr/bin/env bash
# Same-engine, same-prompt ABBA comparison of only the wide tail flag.
# Optional argument: a trusted, already-Lanczos-resized 1248x1824 PNG
# for a one-step img2img refine; otherwise use the fixed 832x1216 profile.
set -euo pipefail
[[ $# -le 1 ]] || { echo "Usage: $0 [1248x1824-refine-input.png]" >&2; exit 1; }
H="${ANIMA_HOME:-$HOME/anima}"
CLI="${ANIMA_BENCH_CLI:-$H/bin-lowmem/sd-cli}"
D="$(mktemp -d "${TMPDIR:-/tmp}/anima-wide-tail-profile.XXXXXX")"
if [[ $# == 1 ]]; then
  INPUT="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
  [[ -f "$INPUT" ]] || { echo "Missing refine input" >&2; exit 1; }
  workload=(-i "$INPUT" --strength 1 --sigmas 0.35,0 --steps 1 -W 1248 -H 1824)
else
  workload=(-W 416 -H 608 --steps 4 --hires --hires-width 832 --hires-height 1216 --hires-sigmas 0.8,0.0)
fi
cd "$H"
echo "Results: $D"
i=0
for tail in 0 1 1 0; do
  tag="$i-$tail"
  ANIMA_METAL_TAE_ENCODE_BANDS=1 ANIMA_METAL_TAE_BANDS=1 ANIMA_METAL_PHASE_MMAP=1 ANIMA_METAL_WIDE_MM=1 ANIMA_METAL_WIDE_MM_TAIL="$tail" SD_TAE_BAND_MB=64 \
  /usr/bin/time -p "$CLI" --diffusion-model anima-q4.gguf --llm qwen3-q4.gguf --vae vae.safetensors --taesd taew.safetensors \
    --mmap --attn-type flash --backend MTL0 -p 'masterpiece, anime illustration, calico cat sleeping on a soft cushion beside a sunny window, cozy room, warm light' \
    "${workload[@]}" --cfg-scale 1 --sampling-method euler --scheduler beta -t 2 --seed 42 -o "$D/$tag.png" -v > "$D/$tag.log" 2>&1
  echo "$tag"
  grep -E 'sample completed|DGL execution completed|^real ' "$D/$tag.log"
  cmp "$D/0-0.png" "$D/$tag.png"
  i=$((i+1))
done
echo "PASS: all PNG files byte-identical"
