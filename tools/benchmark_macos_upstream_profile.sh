#!/usr/bin/env bash
# Published upstream 832x1216 profile; the original prompt was not published.
# Our reproducible fixed prompt matches the existing Mac benchmark.
set -euo pipefail
HOME_DIR="${ANIMA_HOME:-$HOME/anima}"
CLI="${ANIMA_BENCH_CLI:-$HOME_DIR/bin-lowmem/sd-cli}"
D="$(mktemp -d "${TMPDIR:-/tmp}/anima-macos-profile.XXXXXX")"
cd "$HOME_DIR"
echo "Results: $D"
for switch in 0 1 1 0; do
  i=$(find "$D" -name "run-$switch-*.log" | wc -l | tr -d ' ')
  tag="run-$switch-$i"
  ANIMA_METAL_WIDE_MM=$switch ANIMA_METAL_TAE_BANDS=$switch ANIMA_METAL_PHASE_MMAP=$switch SD_TAE_BAND_MB=64 \
  /usr/bin/time -p "$CLI" --diffusion-model anima-q4.gguf --llm qwen3-q4.gguf \
    --vae vae.safetensors --taesd taew.safetensors --mmap --attn-type flash --backend MTL0 \
    -p 'masterpiece, anime illustration, calico cat sleeping on a soft cushion beside a sunny window, cozy room, warm light' \
    -W 416 -H 608 --steps 4 --hires --hires-width 832 --hires-height 1216 --hires-sigmas 0.8,0.0 \
    --cfg-scale 1 --sampling-method euler --scheduler beta -t 2 --seed 42 \
    -o "$D/$tag.png" -v > "$D/$tag.log" 2>&1
  echo "$tag"
  grep -E 'sample completed|taehv compute buffer size|vae_decode completed|DGL execution completed|^real ' "$D/$tag.log"
  shasum -a 256 "$D/$tag.png"
done
for f in "$D"/run-*.png; do cmp "$D/run-0-0.png" "$f"; done
echo "All PNG files byte-identical."
