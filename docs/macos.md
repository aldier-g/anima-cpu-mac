# Apple Silicon / Metal (experimental)

This fork adds a native arm64 build of anima-cpu and the existing browser UI. The base is
[robustonian/anima-cpu](https://github.com/robustonian/anima-cpu), itself a fork of
[sepiablue-ai/anima-cpu](https://github.com/sepiablue-ai/anima-cpu). Thanks to both authors.
The WebUI derives from the upstream v1.3 fork. The current native build ports the existing Mac optimizations to the upstream v1.6 engine source (anima-lowmem-9). The Linux installer remains separate. Previously installed Mac binaries retain their old engine version until rebuilt.

## Installation

Requirements: Apple Silicon macOS, Xcode Command Line Tools, Git, CMake, Python 3.9+,
and disk space for the compilation and approximately 2 GB of downloaded model weights.
The native build has been tested on a MacBook Neo (Apple A18 Pro, 8 GB unified RAM);
M-series machines and other macOS versions still need validation.

```sh
bash install-macos.sh
bash webui.sh
```

No administrator installation is needed. The build uses two compiler jobs by default
(to limit memory pressure), and the engine source and ggml submodule are pinned.
If CMake is not on PATH, set `CMAKE_BIN` to the executable. For a different data
directory, set `ANIMA_HOME` for both installation and launch. Use
`bash install-macos.sh --build-only` to rebuild without model downloads, or
`--models-only` to verify/download just the models. `--snapref` downloads the optional
reference adapter (CLI and localhost WebUI generation verified). The additional
`--steppe` option downloads the pinned 39 MB Steppe model; otherwise it is not downloaded.
Use the same `ANIMA_HOME` as the existing installation. Neither option replaces existing matching files or user settings.

Stop the WebUI before reinstalling binaries. The installer verifies SHA-256 for every model, retains existing mismatching files rather than
overwriting them, and preserves previous binaries during an engine upgrade. Model weights and
generated media are **not** included in this repository. Each model's original license and terms
apply. The code retains the upstream license notices.

The native build includes pinned libwebp (for WebUI thumbnails and WebP output) and excludes WebM and the C++ server's bundled frontend. PNG and WebP are available; the Python WebUI needs no third-party Python packages.
On a fresh installation the Linux-specific resource monitor is disabled, CPU threads are set to
four, and models unload when the queue becomes idle. Existing user setting files are preserved.

## Optional Steppe CLI test

After stopping generation and the WebUI, rebuild with `bash install-macos.sh --build-only`
and download the model with `bash install-macos.sh --models-only --steppe`.
Choose a new output filename and run from the model directory. The following
profile flags reproduce the tested A18 Pro / 8 GiB configuration; other Apple
Silicon configurations are not validated with these flags.

```sh
cd "${ANIMA_HOME:-$HOME/anima}"
mkdir -p outputs
ANIMA_METAL_FA_Q16=auto ANIMA_METAL_WIDE_MM_TAIL=auto \
ANIMA_METAL_TAE_BANDS=1 ANIMA_METAL_TAE_ENCODE_BANDS=1 \
ANIMA_METAL_WIDE_MM=1 ANIMA_METAL_PHASE_MMAP=1 \
bin-lowmem/sd-cli --diffusion-model anima-q4.gguf \
  --llm qwen3-q4.gguf --vae vae.safetensors --taesd taew.safetensors \
  --backend MTL0 --mmap --attn-type flash --cfg-scale 1 --sampling-method euler \
  --scheduler beta --steps 4 -t 3 -W 832 -H 1216 --fast --no-face-fix \
  -s 42 -p "1girl, anime coloring, sitting at a cafe" -o outputs/steppe-test.png
```

At 832×1216 the four-step fast path without face fix was verified for both
Anima Turbo v1.1 and Kirazuri Turbo on A18 Pro Metal. High-quality mode was
smoke-tested for Kirazuri at this size: replace the size and fast flags with
`-W 416 -H 608 --hires --hires-width 832 --hires-height 1216 --hires-upscaler steppe-wan21 --hires-upscalers-dir . --hires-sigmas 0.8,0.6,0.4,0.2,0.0`.
The Steppe upscaler doubles the latent size; do not assume arbitrary
upscale ratios or other dimensions are tested. The existing Metal TAE banding
limits are unchanged (maximum side 1824 px, area up to 1248×1824 px, within
its existing shape/backend gates); outside those gates the regular path can
require more memory. Face fix, additional Steppe sizes, and other hardware
remain unvalidated. Fast mode changes image details. Inspect the CLI output for the
Steppe path rather than assuming it ran: if the optional model is missing, the
engine may fall back to normal generation. No Steppe mode is added to the WebUI.
The model is subject to the [original MIT license and model card](https://huggingface.co/TensorForger/Steppe-Wan2.1/tree/8dab912655c383d835647f488aaba4bec45aefe1).
The build installs the upstream Steppe and LFFD third-party license notices.

For rollback, stop the WebUI and generation, retain the failed `bin-lowmem`
directory separately and restore the previous `bin-lowmem.backup.*` directory
created by the build script. The WebUI reports the version from the installed
binary directory markers, not just the checkout.

## Mac v1.6 validation (Kirazuri / A18 Pro)

The following are fresh CLI processes using the same locally prepared Kirazuri
GGUF, same prompt/seed, Euler/beta, CFG 1, three threads, mmap/flash, TAE on
Metal and the profile flags above. Normal generation uses 416×608 with four
steps, then one full-size refinement step for 832×1216.

| Mode (832×1216) | Wall time | Notes |
|---|---:|---|
| Previous Mac engine, normal | 36.68 s | One trial |
| v1.6 Mac engine, normal | 35.95 s | Mean of 35.67, 35.45, 36.72 s |
| v1.6 Mac engine, Steppe fast | 19.59 s | Mean of 19.78, 18.23, 20.77 s |
| v1.6 Mac engine, Steppe high quality | 90.01 s | One trial; four full-size refinement steps |

The old and new normal PNG pixels are identical at 512×512 and 832×1216 in
the matched test. Each of the three new normal and fast repetitions is
pixel-identical within its own mode, but fast and normal are not identical
to one another. Fast reduces wall time by 45.5% versus new normal in this
example, with simplified image details. No statistically conclusive old/new
normal speed improvement is claimed. Anima Turbo v1.1 Steppe fast completed
at 832×1216 in 17.96 s (one trial).

The engine logs the normal Metal TAE work buffer as 391.57 MB in the old
build and 364.56 MB in the new build (engine log units); the new Steppe
upscaler uses a separate 160.42 MB Metal work buffer. Process physical
footprint samples in the three new normal trials ranged 171.72–201.77 MiB,
versus 215.05–233.64 MiB in fast mode. These are OS process charges, not
total unified memory, and do not prove a reduction in peak system RAM.

Matched old/new normal-path checks (512×512 unless noted) also produced
pixel-identical outputs for SnapRef initial and repeated reference (canonical
cache file SHA-256 identical), character LoRA, img2img, and 4× RealESRGAN
(to 2048×2048). The isolated WebUI generated two consecutive Kirazuri jobs
using the same server process and switched to Anima only at idle; all three
PNGs recorded the installed v1.6 engine baseline. Busy model switching was
rejected. The optional installer verified all four existing pinned model
files and Steppe in the isolated data directory; no production files were
changed by the tests. These checks cover the tested paths, not every model,
resolution, LoRA or failure mode. The upstream active-reference cache failure
guard ([PR #14](https://github.com/sepiablue-ai/anima-cpu/pull/14)) is not
included in this engine port; cache error recovery is a separate change.

## Memory and process safety

The Mac WebUI uses a short-cached, best-effort estimate of available memory
from `vm_stat` rather than Linux's `/proc/meminfo`. The estimate is not a
guarantee of allocatable unified memory. Full VAE and tiny VAE outside the
verified banded Metal size/budget use conservative automatic tile selection
when memory is short or unavailable. For the verified Anima Q4 / tiny Metal /
64 MiB band profile, outer tiling is not selected automatically: the banded
conversion limits workspace, while outer tiling can change image pixels
and slow the job. This preserves the tested profile even if memory estimates
fluctuate. For other paths, automatic outer tiling under pressure can change
image pixels. The explicit tiling setting always takes precedence.
If the verified profile still runs out of memory, reduce the resolution or
explicitly enable tiling; large diffusion workloads may exceed memory either way.

The default Mac installation still unloads the engine after the queue becomes
idle (`keep_alive=0`). The automatic setting now has a Mac memory estimate.
A private supervisor runs sd-server on macOS and closes it if the WebUI's
parent pipe closes, including an abrupt WebUI exit. Only that specific
engine is managed, not other processes or independent installations.
A stalled supervisor is terminated with its own dedicated process group.
The private Unix socket uses a short path, and a missing idle directory is
recreated. Other platforms retain their existing engine launch routes.

## Phone access

The default binds localhost only. On a trusted home Wi-Fi network, explicitly select the Mac's
local IPv4 address (substitute your own address):

```sh
ANIMA_LAN_BIND=192.168.1.100 bash webui.sh --lan
```

For devices on both the home network and a private tailnet, a comma-separated
list of the Mac's own IPv4 interface addresses is also supported. Replace both
example addresses with addresses actually assigned to your Mac:

```sh
ANIMA_LAN_BIND=192.168.1.100,100.64.0.100 bash webui.sh --lan
```

The server also listens on localhost and retains the same token requirement
for other interfaces; it does not fall back to a wildcard listener on error.

Open the secret URL printed in the terminal on the phone once, then bookmark the normal URL.
This is plain HTTP with an access token, not an Internet-facing service. Do not forward its port
to the public Internet or share the token. The address above is an example, not a required IP.

## What changed

- Stable-diffusion.cpp built natively as arm64 with Metal. Pinned engine commit
  `38c71b9c8664349479c1d4187e51ae44b9a0d07d` and ggml
  `5db9ef67837ac4595b7d1470ef8070bf6c69b0f3`. The common engine patches are already
  upstream; the native build applies the combined Mac-specific engine patch and
  seven ggml patches, including the ARM stubs from the fast ggml patch.
- Safetensors offsets may not satisfy the GPU buffer's advertised alignment. The mmap loader
  now falls back to copying just those misaligned tensors into normally allocated buffers.
  This fixed corrupted TAE images on Metal while keeping the diffusion/text weights mapped.
- Default tiny VAE runs on Metal. Normal VAE retains the CPU route for the larger memory
  requirement; `ANIMA_VAE_CPU=1 bash webui.sh` selects the old decoder route as a fallback.
- Ported the **architecture-independent** weight-loading progress polling improvement from
  upstream anima-cpu v1.3 (the AVX-512 VNNI kernels are not part of this Mac build).
- Added Darwin compile support to the SnapRef cache guards, based on
  [upstream issue #1](https://github.com/sepiablue-ai/anima-cpu/issues/1).
  CLI generation with LoRA and SnapRef (cold/cache hit) has been checked on A18 Pro.

## Metal optimization profile

On the tested Apple A18 Pro with 8 GiB RAM, the Python WebUI automatically
selects the following experimental flags when using the default Anima Q4
model. Tiny Metal VAE banding is enabled for both paths (encode eligibility begins at 512²); the original
kernel and whole-file weight mapping are retained for SnapRef because
the reference path cannot release its one-time weight mappings.

| Generation | Wide GEMM | Banded TAE decode | Banded TAE encode | Phase mmap |
|---|---|---|---|---|
| Text to image or LoRA | On | On | On | On |
| SnapRef (with or without LoRA) | Off | On | On | Off |

The full or CPU VAE route does not enable Metal TAE banding. On the verified
A18 Pro 8 GiB host only, ordinary and LoRA jobs using the tiny Metal VAE also
select `auto` for Q16 Flash Attention and partial-tile wide GEMM. The
individual GPU operations use the faster kernels only at query/activation
lengths of 3952 or greater, subject to all existing guards. Small images
and small first passes retain their previous kernels. SnapRef and the CPU
or full VAE route retain the previous selection. See
[adaptive profile measurements](metal-auto-profile.md).

Explicit individual environment flags take precedence; `1` retains the
previous experimental behavior, `0` disables it, and CLI defaults when
unset are unchanged. Changing reference mode starts a new engine with
the resolved environment (as before); image size does not require an
engine restart.

On other Apple Silicon hosts this profile is opt-in using
`ANIMA_METAL_PROFILE=auto bash webui.sh`. To use only explicitly selected
flags on any Mac, set `ANIMA_METAL_PROFILE=manual`. For example, to disable
all generation experiments:

```sh
ANIMA_METAL_PROFILE=manual ANIMA_METAL_WIDE_MM=0 ANIMA_METAL_TAE_BANDS=0 ANIMA_METAL_TAE_ENCODE_BANDS=0 ANIMA_METAL_PHASE_MMAP=0 ANIMA_METAL_FA_Q16=0 ANIMA_METAL_WIDE_MM_TAIL=0 bash webui.sh
```

Linux and non-default model names retain their existing settings. Hardware
detection fails closed if macOS does not expose the CPU or memory value.
The profiles are conservative selections based on measured output equality
and workspace savings, not a guarantee of faster generation.

### SnapRef CLI ablation on A18 Pro

Same reference and prompt within each comparison, 832×1216 two-stage,
4+1 steps, Euler/beta, CFG 1, seed 42, Q8_0 reference adapter. Reference
and generated images are not distributed; these are exploratory local
measurements, not a public reproducibility fixture.

| Flags (wide / bands / phase) | Cold (s) | Cached (s) |
|---|---:|---:|
| 0 / 0 / 0 | 45.07, 50.26 | 42.87, 43.29 |
| 0 / 1 / 0 | 48.68, 47.20 | 44.11, 40.34 |
| 1 / 1 / 0 | 48.63 | 45.62 |
| 0 / 1 / 1 | 47.89 | 43.49 |
| 1 / 1 / 1 | 47.83 | 43.27 |

All 14 PNGs and all seven adapter cache files were byte-identical.
Banded TAE reduced decode workspace from 2223 to 391.57 MiB (82.4%).
The ordinary and band-only timing ranges overlap: cold averages 47.67
vs 47.94 s, cached averages 43.08 vs 42.23 s. No repeatable speedup is
claimed for wide or phase in this SnapRef profile. Two independent AI
reviews agreed that the phase release is disabled for reference use and
that the timing differences warrant conservative flag selection rather
than speculative changes to matrix kernel tails.

## Experimental partial-tile GEMM

The explicit `ANIMA_METAL_WIDE_MM_TAIL=1` flag, together with
`ANIMA_METAL_WIDE_MM=1`, extends the wide matrix kernel to non-multiple
N shapes. Same-machine ABBA runs showed a small CLI improvement
(about 2–4%) with byte-identical images. See
[partial N tile experiment](metal-wide-tail.md). The verified A18 Pro
WebUI profile selects the narrower `auto` mode described above.

## High-resolution Anima refine

The existing 1.5x redraw path can use banded Metal TAE encoding and
extended decoder bounds up to 1248×1824. A real local two-step refine
completed at that resolution, using less than 1 GiB of workspace in each
VAE conversion. See [high-resolution TAE](metal-tae-hires.md) for raw
tensor equality checks, timing and the safety limits.

The optional `ANIMA_METAL_TAE_STEM_ONCE=1` (requires the banded Metal
encoder) reuses the repeated still-image frame through the first spatial
and temporal-pair operations, without skipping the temporal MemBlock
calculations. On A18 Pro, this reduced 1248×1824 encode time by about 20%
and GPU compute workspace by about 12% in local comparisons, with exact
F32 latents. See [single-frame stem reuse](metal-tae-stem-once.md).
The existing default profile is unchanged.

## Experimental image upscaling

The separate RealESRGAN x4 upscaling path, available from the WebUI as well as the CLI, can use Metal row bands for
the final stage. At the fixed 192-pixel tile size, local tests measured a
936→238 MiB compute-workspace reduction with matching PNGs and comparable
timing. See [ESRGAN row bands](metal-esrgan-bands.md) for opt-in and
reproduction instructions.

## Reproducing the measurements

```sh
python3 tools/check_metal_vae.py --size 512
bash tools/benchmark_macos.sh 3
python3 -m unittest discover -s webui/tests
```

Benchmarks use a synthetic cat illustration prompt, 512×512, 4 steps, Euler/beta,
CFG 1, seed 12345, Anima Turbo v1.1 Q4_K_M and Qwen3 Q4_K_S.
Times below are **CLI wall time**, not all-inclusive browser latency. Cold model-loading
and thermal/memory conditions can vary. These are separate same-machine experiments, not
directly comparable with the upstream Linux/EPYC 832×1216 two-stage benchmark.

| Experiment | Before | After | Result |
|---|---:|---:|---|
| CPU TAE (4 threads) to Metal TAE, single run each | 23.52 s | 17.75 s | ~25% shorter |
| TAE decoding portion | 4.78 s | 0.73 s | ~6.5× faster |
| Progress polling (one baseline, two changed runs) | 19.12 s | 18.20 s mean (17.67, 18.72) | identical PNG files |

The independent 512×512 synthetic-latent TAE test measured CPU–Metal mean absolute error
0.0000873 after the alignment fix versus 0.2254 with broken GPU mmap. At 768×768 the corrected
MAE was 0.0000881. These are numeric tensor deviations, not a subjective image quality score.
Normal images were visually inspected as well. A separate clean rebuild from the pinned sources reproduced the same PNG SHA-256 and generated the 512×512 benchmark in 18.21 s; the v1.3 WebUI's 38 tests all passed, and localhost plus token-authenticated LAN generation were verified.

Tested: native build, local WebUI, authenticated home-LAN access, standard 512×512 generation,
TAE decode up to 1024×1024. The last is **decode-only**, not a 1024×1024 generation benchmark.
The fixed 832×1216 two-stage TAE profile is now tested in the experimental
integration branch; see [the upstream-settings benchmark](macos-upstream-profile.md).
Additional LoRA and SnapRef CLI checks on A18 Pro reproduced identical PNGs with and without the experimental optimizations. Other Mac configurations remain unverified. No claim is made to be the fastest Mac implementation.

The subsequent integrated clean build with pinned libwebp verified all five
model checksums and passed 40 WebUI regression tests. Six real localhost
WebUI jobs completed: ordinary 832×1216 two-stage generation, LoRA (840/840
tensors applied), cold and warm SnapRef, return to ordinary generation,
and WebP output. All six gallery thumbnails were generated and retrieved.
Mode-specific phase mapping was observed for ordinary/LoRA and absent
for SnapRef. Wide GEMM shader-validation, 832×1216 TAE raw-tensor equality,
phase weight reload, and the separate ESRGAN CLI regression also passed.
The existing user installation was not used for these tests.
