# Optional Kirazuri Anima v4 Turbo (4-step) on Apple Silicon

This is a **non-official local conversion recipe**, not an official Kirazuri or CircleStone Labs release. Model weights are **not distributed** here. [Kirazuri Anima](https://huggingface.co/motimalu/kirazuri-anima) by motimalu derives from [Anima](https://huggingface.co/circlestone-labs/Anima) by CircleStone Labs. Models and derivatives are governed by the [CircleStone Labs Non-Commercial License](https://huggingface.co/circlestone-labs/Anima/blob/main/LICENSE.md) and applicable source terms. Review them before downloading or redistributing; no endorsement is implied. The code in this repository is MIT; that does not change the model terms.

## Prepare the checkpoint

Keep the existing `anima-q4.gguf`. The converter matches the 685 tensor shapes and quantization types of the installer-pinned Anima Turbo v1.1 checkpoint (386 Q4_K, 124 Q6_K, 169 F32, 6 BF16). It applies the 280 published 4-step adapter matrices at multiplier 1, then quantizes the merged weights; it does not merge character LoRAs. It streams a tensor/chunk at a time and needs approximately 14 GB of free scratch space including source downloads and the intermediate file. It will not replace an existing output. Use the Mac fork's sd-cli built by `install-macos.sh`; the normal WebUI and original checkpoint remain untouched. Python 3.9+ with NumPy is required only for this optional conversion (tested with Python 3.12 and NumPy 2.4.6).

From the repo root, after reviewing the license and installing the original Mac model:

```sh
export ANIMA_HOME="${ANIMA_HOME:-$HOME/anima}"
mkdir -p "$HOME/kirazuri-inputs"
rev=764c089e845f070008bb5481c9ffb42150450f1c
url="https://huggingface.co/motimalu/kirazuri-anima/resolve/$rev/split_files/diffusion_models"
curl --fail --location --retry 3 -o "$HOME/kirazuri-inputs/anima-kirazuri-v4.safetensors" "$url/anima-kirazuri-v4.safetensors"
curl --fail --location --retry 3 -o "$HOME/kirazuri-inputs/kirazuri-anima-turbo-v4.safetensors" "$url/kirazuri-anima-turbo-v4.safetensors"
python3 -m venv "$HOME/kirazuri-inputs/venv"
"$HOME/kirazuri-inputs/venv/bin/python" -m pip install numpy
VECLIB_MAXIMUM_THREADS=2 OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=2 \
"$HOME/kirazuri-inputs/venv/bin/python" tools/prepare_kirazuri.py \
  --base "$HOME/kirazuri-inputs/anima-kirazuri-v4.safetensors" \
  --turbo-lora "$HOME/kirazuri-inputs/kirazuri-anima-turbo-v4.safetensors" \
  --reference "$ANIMA_HOME/anima-q4.gguf" \
  --sd-cli "$ANIMA_HOME/bin-lowmem/sd-cli" \
  --output "$ANIMA_HOME/kirazuri-v4-turbo4-q4km.gguf"
```

The script checks the exact upstream SHA-256 hashes before conversion and verifies the resulting tensor layout against the installer-pinned checkpoint. Source files: base 4.18GB, adapter 367MB, output approximately 1.38GB. Scratch files made by the script are removed after completion. Use an APFS volume that supports hard links for the output directory. Existing input downloads and the original checkpoint remain intact. Output byte hashes can differ between engine versions; the format and tensor profile are verified. The separately prepared 2027-01-02 test checkpoint was 1,384,424,992 bytes (SHA-256 `627e799600b5760534869536a21448b6f40e56e343875173befabfec50868749`).

Restart or reload the WebUI after placing the model (do not interrupt queued jobs). In **Settings → Engine → Model**, choose **Kirazuri v4 Turbo (4 steps)**; set 4 steps, CFG 1, Euler, beta. The original Anima Turbo v1.1 stays selectable. Switching is blocked while work is queued, running, or saving. The existing Metal profile applies to both known checkpoint filenames; arbitrary custom model names remain outside the measured profile. If the selected checkpoint is removed, choose an installed model in Settings and the UI will reload; do not silently substitute a model. Only use the reserved filename for the verified conversion. Other Apple Silicon hardware is not verified.

## Initial MacBook Neo measurements

A18 Pro, 8 GB, 4 steps, CFG 1, Euler/beta, TAE on Metal, mmap. Each directly matched condition was run once; this is not a statistically conclusive speed claim. Times are wall clock per fresh CLI process including loading and decoding. Same prompt/seed and same character adapter when used. No model weights or personal character media are distributed.

| Size | Anima Turbo v1.1 | Kirazuri Turbo | Prior run of the same Kirazuri checkpoint |
|---|---:|---:|---:|
| 512×512 (no character LoRA) | 14.88 s | 15.66 s | 14.81 s |
| 832×1216 (character LoRA 0.8) | 81.10 s | 86.58 s | 78.31 s |

Peak process physical footprint at 832×1216 was 335.74 vs 343.53 MiB; this does **not** include all mapped/shared Metal resources, so it is not a total-memory claim. The largest Metal weight mapping was 1,104.85 MiB and TAE work buffer 391.57 MB (engine log units) in both conditions. Most time was spent in diffusion, not image decoding. Both yielded valid images with normal generation and a character LoRA. This does not establish exact pixel equivalence between different models, or support for every possible LoRA/reference. No x86 or cloud-VM performance claim. The table does not benchmark SnapRef, img2img or two-pass high-resolution generation. The profile is shared based on the measured identical Anima tensor structure, not claimed pixel equivalence. The converter output has the exact `model.diffusion_model.net.` prefix expected from the pinned engine, and independent repeated conversion produced the byte-identical GGUF SHA-256 above. The engine detects model family from checkpoint tensors; its converter does not emit a `general.architecture` field.

## Compatibility smoke checks

A separate local WebUI instance generated six distinct character-LoRA test images, two SnapRef images (reference cache created and reused), a 512→2048 RealESRGAN 4× image, and a v1.1 fallback image (10/10). Model switching was blocked during a queued job and accepted when idle. This verifies completion and compatibility, not perfect character identity or all prompts. No personal images, LoRAs, credentials, or private integration code are included. The local conversion was repeated and yielded the same SHA-256.
