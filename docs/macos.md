# Apple Silicon / Metal (experimental)

This fork adds a native arm64 build of anima-cpu and the existing browser UI. The base is
[robustonian/anima-cpu](https://github.com/robustonian/anima-cpu), itself a fork of
[sepiablue-ai/anima-cpu](https://github.com/sepiablue-ai/anima-cpu). Thanks to both authors.
The WebUI and Linux installer track the upstream v1.3 fork; the Mac engine is pinned to the tested v1.2 patch series plus the portable v1.3 loader improvement. The existing Linux installer and AVX-512 fast engine remain unchanged.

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
reference adapter, whose complete Mac workflow remains unverified.

Stop the WebUI before reinstalling binaries. The installer verifies SHA-256 for every model, retains existing mismatching files rather than
overwriting them, and preserves previous binaries during an engine upgrade. Model weights and
generated media are **not** included in this repository. Each model's original license and terms
apply. The code retains the upstream license notices.

The native build excludes WebP/WebM and the C++ server's bundled frontend. PNG is the tested
image output; the Python WebUI needs no third-party Python packages.
On a fresh installation the Linux-specific resource monitor is disabled, CPU threads are set to
four, and models unload when the queue becomes idle. Existing user setting files are preserved.

## Phone access

The default binds localhost only. On a trusted home Wi-Fi network, explicitly select the Mac's
local IPv4 address (substitute your own address):

```sh
ANIMA_LAN_BIND=192.168.1.100 bash webui.sh --lan
```

Open the secret URL printed in the terminal on the phone once, then bookmark the normal URL.
This is plain HTTP with an access token, not an Internet-facing service. Do not forward its port
to the public Internet or share the token. The address above is an example, not a required IP.

## What changed

- Stable-diffusion.cpp built natively as arm64 with Metal. Pinned engine commit
  `c449be7456c99cf9799ea38de7a3931758d34505` and ggml
  `5db9ef67837ac4595b7d1470ef8070bf6c69b0f3`, with the eight original patches.
- Safetensors offsets may not satisfy the GPU buffer's advertised alignment. The mmap loader
  now falls back to copying just those misaligned tensors into normally allocated buffers.
  This fixed corrupted TAE images on Metal while keeping the diffusion/text weights mapped.
- Default tiny VAE runs on Metal. Normal VAE retains the CPU route for the larger memory
  requirement; `ANIMA_VAE_CPU=1 bash webui.sh` selects the old decoder route as a fallback.
- Ported the **architecture-independent** weight-loading progress polling improvement from
  upstream anima-cpu v1.3 (the AVX-512 VNNI kernels are not part of this Mac build).
- Added Darwin compile support to the SnapRef cache guards, based on
  [upstream issue #1](https://github.com/sepiablue-ai/anima-cpu/issues/1).
  End-to-end SnapRef/LoRA validation is still outstanding.

## Reproducing the measurements

```sh
python3 tools/check_metal_vae.py --size 512
bash tools/benchmark_macos.sh 3
python3 webui/tests/test_webui.py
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
SnapRef, LoRA and other Mac configurations need separate testing. No claim is made to be the fastest Mac implementation.
