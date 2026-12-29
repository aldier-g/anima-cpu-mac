# Fixed 832×1216 Mac benchmark (upstream profile)

<img src="images/macos_profile_832x1216.jpg" width="320" alt="Same synthetic benchmark image from all four Mac runs">

The preview is a reduced JPEG for documentation. The **four original PNGs
are byte-identical**, SHA-256:

`def5033f2c8ab4e6975d9b03502865c2690fd0bb837132f3a8422da39c420cb1`

## Fixed configuration

The [original v1.3 comparison](https://github.com/sepiablue-ai/anima-cpu/blob/bc7a60f26a8b4337e722831337e56ba5a5f032a1/README.en.md#v12-vs-v13-two-stage-8321216-measured-on-muse-2026-12-29)
uses the published Q4_K_M, seed 42, Euler/beta, CFG 1, two CPU threads and
two-stage 832×1216 (416×608 four steps, 832×1216 one step).
The comparison image is cropped and the complete benchmark prompt is not
published. Therefore this fork uses an explicit, fixed synthetic prompt:

```text
masterpiece, anime illustration, calico cat sleeping on a soft cushion beside a sunny window, cozy room, warm light
```

Anima Turbo v1.1 Q4_K_M, Qwen3 Q4_K_S, TAEHV, mmap/flash attention, native
MTL0. The model files and hashes are pinned in the Mac installer. This is
a matching **published settings profile**, not a direct same-prompt
cross-platform comparison. Keep this prompt, seed, model and parameters
unchanged for future Mac comparisons.

## Current result

MacBook Neo, A18 Pro, 8 GB, Dec 30, 2026 JST, same experimental binary,
ABBA (ordinary / combined / combined / ordinary). The combined path
enables wide GEMM, VAE banding and phase mmap.

| Measurement | Ordinary | Combined |
|---|---:|---:|
| CLI wall time | 35.53 / 40.13 s | 37.58 / 38.31 s |
| Mean | **37.83 s** | **37.95 s** |
| VAE decode | 2.07 / 2.30 s | 2.24 / 2.34 s |
| VAE compute workspace | 2223.00 MiB | 391.57 MiB |
| Initial diffusion weight device allocation | 1320.98 MiB | 1105.56 MiB |

Large VAE workspace decreases by **82.4%**. Phase mapping releases
216.31 MiB in the first stage, and 140.78 MiB after recomputing modulation
for the second stage. The displayed allocations are measured per-stage,
not total-system RAM. Runtime is comparable within these small,
overlapping measurement ranges; no speedup is claimed. The original
Muse v1.3 reference is 103.7 s for its t2i profile, but a speed ratio
would not establish a controlled comparison because hardware and prompts
differ.

## Reproduce

```sh
ANIMA_HOME=~/anima bash tools/benchmark_macos_upstream_profile.sh
python3 tools/test_metal_tae_bands.py --home ~/anima --size 832x1216 --seed 42 --threads 2
```

The CLI experimental flags remain off by default. For the tested MacBook
Neo, the WebUI selects a profile based on the generation mode (see
[the Mac guide](macos.md#metal-optimization-profile)). Other hardware remains
unverified. This comparison concerns ordinary text-to-image only.
