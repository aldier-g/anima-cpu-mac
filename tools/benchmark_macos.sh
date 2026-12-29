#!/usr/bin/env bash
# Synthetic benchmark. Only creates files under a fresh temporary directory.
set -euo pipefail
HOME_DIR="${ANIMA_HOME:-$HOME/anima}"
N="${1:-3}"
[[ "$N" =~ ^[1-9][0-9]*$ ]] || { echo "Specify a positive iteration count" >&2; exit 1; }
D="$(mktemp -d "${TMPDIR:-/tmp}/anima-benchmark.XXXXXX")"
cd "$HOME_DIR"
printf 'Results: %s\n' "$D"
for ((i=1; i<=N; i++)); do
  /usr/bin/time -p ./bin-lowmem/sd-cli \
    --diffusion-model anima-q4.gguf --llm qwen3-q4.gguf --vae vae.safetensors --taesd taew.safetensors \
    --mmap --attn-type flash --backend MTL0 -t 4 \
    -p 'masterpiece, anime illustration, calico cat sleeping on a soft cushion beside a sunny window, cozy room, warm light' \
    -W 512 -H 512 --steps 4 --cfg-scale 1 --sampling-method euler --scheduler beta --seed 12345 \
    -o "$D/run-$i.png" > "$D/run-$i.log" 2>&1
  printf 'Run %s/%s\n' "$i" "$N"
  grep -E 'sample completed|vae_decode completed|DGL execution completed|^real ' "$D/run-$i.log"
  shasum -a 256 "$D/run-$i.png"
done
