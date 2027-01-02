# Optional Kirazuri Anima v4 Turbo (4-step) on Apple Silicon and Linux CPU

This is a **non-official local conversion recipe**, not an official Kirazuri or CircleStone Labs release. Model weights are **not distributed** here. [Kirazuri Anima](https://huggingface.co/motimalu/kirazuri-anima) by motimalu derives from [Anima](https://huggingface.co/circlestone-labs/Anima) by CircleStone Labs. Models and derivatives are governed by the [CircleStone Labs Non-Commercial License](https://huggingface.co/circlestone-labs/Anima/blob/main/LICENSE.md) and applicable source terms. Review them before downloading or redistributing; no endorsement is implied. The code in this repository is MIT; that does not change the model terms.

## Prepare the checkpoint

Keep the existing `anima-q4.gguf`. The converter matches the 685 tensor shapes and quantization types of the installer-pinned Anima Turbo v1.1 checkpoint (386 Q4_K, 124 Q6_K, 169 F32, 6 BF16). It applies the 280 published 4-step adapter matrices at multiplier 1, then quantizes the merged weights; it does not merge character LoRAs. It streams a tensor/chunk at a time and needs approximately 14 GB of free scratch space including source downloads and the intermediate file. It will not replace an existing output. Use the Mac fork's sd-cli built by `install-macos.sh` or the Linux x86_64 v1.6 sd-cli installed by `install.sh`. The normal WebUI and original checkpoint remain untouched. Python 3.9+ with NumPy is required only for this optional conversion (tested with Python 3.12 and NumPy 2.4.6 on Mac / 2.6.0 on Linux).

From the repo root, after reviewing the license and using the appropriate installer (`install-macos.sh` on Apple Silicon; `install.sh` on Linux x86_64 / WSL2 Ubuntu 24.04):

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

The script checks the exact upstream SHA-256 hashes before conversion and verifies the resulting tensor layout against the installer-pinned checkpoint. Source files: base 4.18GB, adapter 367MB, output approximately 1.38GB. Scratch files made by the script are removed after completion. Use a local filesystem that supports hard links (e.g. APFS on macOS or ext4 inside WSL/Linux) for the output directory. Existing input downloads and the original checkpoint remain intact. Output byte hashes can differ across engine versions/platforms and numerical libraries; the format and tensor profile are verified. The separately prepared 2027-01-02 Mac test checkpoint was 1,384,424,992 bytes (SHA-256 `627e799600b5760534869536a21448b6f40e56e343875173befabfec50868749`).

Restart or reload the WebUI after placing the model (do not interrupt queued jobs). In **Settings → Engine → Model**, choose **Kirazuri v4 Turbo (4 steps)**; set 4 steps, CFG 1, Euler, beta. The original Anima Turbo v1.1 stays selectable. Switching is blocked while work is queued, running, or saving. On the tested Apple Silicon configuration, the existing Metal profile applies to both known checkpoint filenames; arbitrary custom model names remain outside the measured profile. If the selected checkpoint is removed, choose an installed model in Settings and the UI will reload; do not silently substitute a model. Only use the reserved filename for the verified conversion. Other Apple Silicon hardware is not verified.

## Initial MacBook Neo measurements

A18 Pro, 8 GB, 4 steps, CFG 1, Euler/beta, TAE on Metal, mmap. Each directly matched condition was run once; this is not a statistically conclusive speed claim. Times are wall clock per fresh CLI process including loading and decoding. Same prompt/seed and same character adapter when used. No model weights or personal character media are distributed.

| Size | Anima Turbo v1.1 | Kirazuri Turbo | Prior run of the same Kirazuri checkpoint |
|---|---:|---:|---:|
| 512×512 (no character LoRA) | 14.88 s | 15.66 s | 14.81 s |
| 832×1216 (character LoRA 0.8) | 81.10 s | 86.58 s | 78.31 s |

Peak process physical footprint at 832×1216 was 335.74 vs 343.53 MiB; this does **not** include all mapped/shared Metal resources, so it is not a total-memory claim. The largest Metal weight mapping was 1,104.85 MiB and TAE work buffer 391.57 MB (engine log units) in both conditions. Most time was spent in diffusion, not image decoding. Both yielded valid images with normal generation and a character LoRA. This does not establish exact pixel equivalence between different models, or support for every possible LoRA/reference. These Mac measurements do not establish x86 or cloud-VM performance. The table does not benchmark SnapRef, img2img or two-pass high-resolution generation. The profile is shared based on the measured identical Anima tensor structure, not claimed pixel equivalence. The converter output has the exact `model.diffusion_model.net.` prefix expected from the pinned engine, and independent repeated conversion produced the byte-identical GGUF SHA-256 above. The engine detects model family from checkpoint tensors; its converter does not emit a `general.architecture` field.

## Compatibility smoke checks

A separate local WebUI instance generated six distinct character-LoRA test images, two SnapRef images (reference cache created and reused), a 512→2048 RealESRGAN 4× image, and a v1.1 fallback image (10/10). Model switching was blocked during a queued job and accepted when idle. This verifies completion and compatibility, not perfect character identity or all prompts. No personal images, LoRAs, credentials, or private integration code are included. The local conversion was repeated and yielded the same SHA-256.

## Linux x86_64 CPU compatibility (upstream v1.6)

The Linux installer uses upstream **anima-lowmem-9** (commit `38c71b9`), with its own engine optimizations and optional Steppe model. A separate native build now ports the Mac Metal optimizations to the same source revision; it must be rebuilt independently. The model choice is supported in the existing WebUI on Linux. Keep the existing Anima Turbo as fallback. No model weights are included in this repository.

Tested on Ubuntu 24.04.5 under Windows WSL2, Ryzen 9 7900X with AVX-512, 15 GiB VM RAM total. The same conversion recipe independently produced 1,384,424,992 bytes, all 685 tensor shapes/types matching the same reference, SHA-256 `c509b9f5da53df9229cbd06c0ce452fefc5080150becbd6173144fac04807e2f`. This is not byte-identical to the Mac output. Tested only on this AVX-512 WSL2 configuration; non-AVX-512 CPUs, native Linux configurations other than WSL2 Ubuntu 24.04, and native Windows have not been independently tested. The upstream executable requires its Linux runtime dependencies, such as libgomp1.

Actual CPU-only fresh CLI processes, 3 threads, same prompt/seed, CFG 1, Euler/beta, mmap and TAE. The 512² measurements each use three alternating trials; 832×1216 measurements are a single trial per condition. RSS (including file-backed pages) was sampled at 0.5 s intervals; it is not a minimum RAM requirement. The two 512² time ranges overlap (Anima 13.326–13.685 s, Kirazuri 12.823–15.224 s); no meaningful relative speed difference is established. The normal large-image mode used 416×608 and `--hires --hires-width 832 --hires-height 1216 --hires-sigmas 0.8,0.0` with no face redraw:

| Condition | Anima Turbo v1.1 | Kirazuri Turbo |
|---|---:|---:|
| 512×512, 4 steps (mean) | 13.46 s | 13.85 s |
| 512×512, max sampled RSS (range) | 1443.13–1444.00 MiB | 1443.51–1448.07 MiB |
| 832×1216, normal two-pass (4+1 steps) | 30.05 s | 29.54 s |
| 832×1216, Steppe fast (4 half-size steps, no face fix) | 15.65 s | 16.42 s |

All ten images were valid. The fast route reduces time in this example, but it changes image details and is not an identical-pixel optimization. There is no low-RAM Muse compatibility or performance claim. The isolated Linux WebUI generated both models (512×512, four steps) with switching at idle. A follow-up with the final code also generated six valid PNGs: Kirazuri 832×1216 two-pass, a character LoRA, initial/repeated SnapRef (one cache file), img2img, and Anima fallback. Switching models while a job was active was rejected; all six output PNGs recorded engine baseline v1.6. Inpainting, the high-quality mode, and the full range of LoRAs and prompts are not revalidated. RealESRGAN 4× in this fork is Mac-only. Steppe remains CLI-only.

Example, explicitly choosing CPU:

```sh
cd "${ANIMA_HOME:-$HOME/anima}"
mkdir -p outputs
bin-lowmem/sd-cli --diffusion-model kirazuri-v4-turbo4-q4km.gguf \
  --llm qwen3-q4.gguf --vae vae.safetensors --taesd taew.safetensors \
  --backend cpu --mmap --attn-type flash --cfg-scale 1 \
  --sampling-method euler --scheduler beta --steps 4 -t 3 \
  -W 832 -H 1216 --fast --no-face-fix -s 42 \
  -p "1girl, anime coloring, sitting at a cafe" -o outputs/kirazuri-fast.png
```

The `--fast` example requires the Steppe model from the Linux installer ([TensorForger/Steppe-Wan2.1, pinned model card and MIT license](https://huggingface.co/TensorForger/Steppe-Wan2.1/tree/8dab912655c383d835647f488aaba4bec45aefe1)). If it is missing, the engine falls back to normal mode; inspect the CLI output. The separately rebuilt Mac Metal engine also supports the CLI fast path; see [Mac instructions and limitations](macos.md#optional-steppe-cli-test). On the MacBook Neo, a separate CPU-only CLI check with the existing Mac binary (not the v1.6 Linux engine) at 512×512, four steps, mmap/flash, matched settings and three threads yielded 102.27 s (Anima) and 98.32 s (Kirazuri), both valid images (one run each). Metal remains the recommended Mac path.

### Linux upgrade and rollback

Stop the WebUI and wait for all generation/saving to finish before changing binaries. Back up your `ANIMA_HOME` settings, models and images. From the new checkout, run `bash install.sh` with the same `ANIMA_HOME`; the upstream installer replaces `bin-lowmem`, keeps existing matching model files, and downloads Steppe (about 39 MB). Check `"$ANIMA_HOME/bin-lowmem/sd-cli" --version` (set `ANIMA_HOME=${ANIMA_HOME:-$HOME/anima}` first): expected `anima-lowmem-9+` / `38c71b9`. The WebUI version uses the installed engine marker rather than assuming git pull upgraded the binary.

For rollback, stop the WebUI and generation, use the previous fork commit [b9f46e5](https://github.com/aldier-g/anima-cpu-mac/tree/b9f46e5b5707782d5d651025a2cc9466cbc213f1)'s `install.sh` with the same `ANIMA_HOME`, and use that checkout to launch the WebUI. The pinned previous Linux engine is `anima-lowmem-7`. Keep the backup until the new setup works. Upstream installer cache pruning still applies; it is not a gallery deletion operation. In an isolated WSL2 installation, the v1.3 → v1.6 → v1.3 sequence completed with the expected binary tags; SHA-256 of five checkpoint/encoder/decoder files, a WebUI settings file and a preexisting PNG stayed identical on upgrade and rollback.
