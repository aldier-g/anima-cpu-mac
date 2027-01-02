#!/usr/bin/env bash
# Apple Silicon installer; model weights are downloaded, not redistributed.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export ANIMA_HOME="${ANIMA_HOME:-$HOME/anima}"
[[ "$(uname -s)" = Darwin && "$(uname -m)" = arm64 ]] || { echo "Requires Apple Silicon macOS" >&2; exit 1; }
MODE=all; SNAPREF=0; STEPPE=0
for arg in "$@"; do
  case "$arg" in
    --models-only) MODE=models ;;
    --build-only) MODE=build ;;
    --snapref) SNAPREF=1 ;;
    --steppe) STEPPE=1 ;;
    *) echo "Usage: bash install-macos.sh [--models-only|--build-only] [--snapref] [--steppe]" >&2; exit 1 ;;
  esac
done
mkdir -p "$ANIMA_HOME" "$ANIMA_HOME/loras" "$ANIMA_HOME/outputs" "$ANIMA_HOME/webui"
# The original resource monitor reads Linux /proc. Do not overwrite existing choices.
if [[ ! -e "$ANIMA_HOME/webui/settings.json" ]]; then
  (umask 077; set -o noclobber; printf '%s\n' '{"monitor":false,"threads":4,"keep_alive":0,"format":"png"}' > "$ANIMA_HOME/webui/settings.json")
fi
if [[ "$MODE" == build ]]; then exec bash "$ROOT/tools/build_macos.sh"; fi
if [[ "$MODE" != models ]]; then bash "$ROOT/tools/build_macos.sh"; fi
command -v curl >/dev/null && command -v shasum >/dev/null || { echo "curl and shasum are required" >&2; exit 1; }
fetch() {
  local name="$1" bytes="$2" sha="$3" url="$4"
  local target="$ANIMA_HOME/$name"
  local actual
  if [[ -f "$target" ]]; then
    actual="$(shasum -a 256 "$target" | awk '{print $1}')"
    [[ "$actual" = "$sha" ]] || { echo "Hash mismatch: $name. Existing file left untouched; move it aside before retrying." >&2; exit 1; }
    printf 'Verified: %s\n' "$name"; return
  fi
  local part="$target.part"
  if [[ ! -f "$part" || "$(wc -c < "$part" | tr -d ' ')" != "$bytes" ]]; then
    curl --fail --location --retry 3 --continue-at - --output "$part" "$url"
  fi
  actual="$(shasum -a 256 "$part" | awk '{print $1}')"
  [[ "$actual" = "$sha" ]] || { echo "Hash mismatch: $name; partial file retained, not installed." >&2; exit 1; }
  mv "$part" "$target"
}
while IFS='|' read -r name size sha url; do
  [[ -n "$name" ]] || continue
  fetch "$name" "$size" "$sha" "$url"
done <<'MODELS'
anima-q4.gguf|1384407168|709fceeec6b4f0eb155330c83fd2539406e86c01e431407276a1f31095484782|https://huggingface.co/vanes430/Anima-Turbo-V1.1-GGUF/resolve/main/anima-turbo-v1.1-Q4_K_M.gguf
qwen3-q4.gguf|383270080|7ba759e9ce54b7d059d19a64aa6f6365ac07cc522fdd33c34ccec4487f37b798|https://huggingface.co/mradermacher/Qwen3-0.6B-Base-GGUF/resolve/main/Qwen3-0.6B-Base.Q4_K_S.gguf
vae.safetensors|253806246|a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f|https://huggingface.co/Comfy-Org/Qwen-Image/resolve/main/split_files/vae/qwen_image_vae.safetensors
taew.safetensors|22642902|04766eac0221b5390b985ae3fdcca652cbb4b1e8b82b28ea7ff89dfad1b1a93f|https://raw.githubusercontent.com/madebyollin/taehv/0ad83bb8fdc48e9e94138704e939d500a3b43660/safetensors/taew2_1.safetensors
MODELS
if [[ "$SNAPREF" == 1 ]]; then
  IFS='|' read -r name size sha url <<'SNAPREF'
snapref_v3.safetensors|763737160|bb386052eb97e8339c26711c05d297fbd5e7e555dedf29ab2f01542b62bbc655|https://huggingface.co/0ppxnhximxr/snapref-v3/resolve/main/snapref_v3.safetensors
SNAPREF
  fetch "$name" "$size" "$sha" "$url"
fi
if [[ "$STEPPE" == 1 ]]; then
  IFS='|' read -r name size sha url <<'STEPPE_MODEL'
steppe-wan21.safetensors|39064216|5fc67dd2515788637010f42bf5436152295a240cc9840c86bdc746fb1e61a779|https://huggingface.co/TensorForger/Steppe-Wan2.1/resolve/8dab912655c383d835647f488aaba4bec45aefe1/steppe_wan_2_1_20M_1step.safetensors
STEPPE_MODEL
  fetch "$name" "$size" "$sha" "$url"
fi
printf 'Ready: %s\nStart with the same ANIMA_HOME: bash webui.sh\n' "$ANIMA_HOME"
