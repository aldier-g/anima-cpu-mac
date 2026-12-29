# Experimental Metal TAE row banding

Opt-in only: set `ANIMA_METAL_TAE_BANDS=1` when launching the Mac engine.
The ordinary Metal path and existing CPU behavior remain unchanged by default.
This reuses the upstream CPU-only row-band algorithm (including its convolution
halos and cropping), rather than changing model weights or skipping pixels.
The experimental Metal path is restricted to ordinary Anima image decoding
(non-wide, single latent frame, no circular axes or direct convolution, latent
width and height at most 152, with total latent area at most 104×152). It uses the existing `SD_TAE_BAND_MB` target,
default 64 MiB; values below 64 MiB fall back to the ordinary Metal path.
The target is **not a hard limit** on the whole compute buffer.

## Synthetic decode measurements

MacBook Neo A18 Pro (8 GB), fixed seeded latent, F32 output, same tiny VAE,
four runs per size in ABBA order (banding disabled/enabled/enabled/disabled).
Every NPY output was byte-identical within its size. Times are the reported
decoder operation (not full generation). No thermal/background control.

| Square size | Normal compute buffer | Banded compute buffer | Normal times | Banded times |
|---|---:|---:|---:|---:|
| 512 | 576.00 MiB | 158.19 MiB (-72.5%) | 504 / 429 ms | 439 / 437 ms |
| 528 | 612.56 MiB | 168.23 MiB (-72.5%) | 491 / 474 ms | 486 / 490 ms |
| 768 | 1296.00 MiB | 243.94 MiB (-81.2%) | 1160 / 1060 ms | 1090 / 1040 ms |
| 832×1216 (rectangular) | 2223.00 MiB | 391.57 MiB (-82.4%) | 2250 / 2020 ms | 2030 / 1960 ms |

Metal shader validation was enabled for additional 768 and 832×1216 tests; output
matched the ordinary decoder. The rectangular reproducibility test also repeated all four matching outputs. These are the engine's recorded peak
compute workspace sizes for the VAE stage, not total unified-memory peaks
or system swap savings; the diffusion weights remain a separate bottleneck.

An alternative existing direct convolution path reduced the 512 workspace to
256 MiB but took 8.95 s vs 0.69 s and did not produce identical float output.
It was rejected.

## Full image generation

512×768, same synthetic cat prompt and model as the Mac benchmark, same seed,
Euler/beta, CFG 1, four steps. Wide GEMM disabled, two runs per condition
in ABBA order. All four PNG SHA-256 hashes matched.

| Metric | Normal | Banded |
|---|---:|---:|
| VAE workspace | 864.00 MiB | 198.50 MiB (-77.0%) |
| VAE decode, each run | 0.759 / 0.789 s | 0.800 / 0.765 s |
| CLI wall time, each run | 25.91 / 27.06 s | 27.17 / 25.51 s |
| Mean CLI wall time | 26.49 s | 26.34 s |

Within the limited repeat count, full image speed was comparable; measured
ranges overlap and this is not a throughput guarantee. Activation memory in
the diffusion stage has not yet been optimized, and total system RAM savings
cannot be inferred from this VAE workspace reduction alone.

## Reproduction

After building the native engine:

```sh
python3 tools/test_metal_tae_bands.py --home ~/anima
MTL_SHADER_VALIDATION=1 python3 tools/test_metal_tae_bands.py --home ~/anima --size 768
python3 tools/test_metal_tae_bands.py --home ~/anima --size 832x1216 --seed 42 --threads 2
```

Do not enable shader validation when comparing speed. The test generates only
synthetic latent tensors. Claude's independent code review identified no blockers for the opt-in
experiment. The observed backend match is the existing MTL device substring
lookup; all banding calls use the guarded argument. Other model families, video, wider latent sizes,
SnapRef, LoRA and other Apple GPU models are not validated for this feature.
