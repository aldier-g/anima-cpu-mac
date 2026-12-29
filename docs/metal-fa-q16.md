# Experimental 16-query Flash Attention tile (Metal)

An opt-in, separate F16 K/V, F32 Q kernel for unmasked attention with
128-wide K/V heads. It evaluates two 8-query blocks per threadgroup and
reuses the same K and V matrix tiles. Each output retains the original
KV-block order, softmax reductions and sequence of MMA accumulations.
The per-threadgroup shared workspace rises from 10 to 20 KiB; this is
not a memory-reduction feature.

Set `ANIMA_METAL_FA_Q16=1` to experiment. Defaults are unchanged. The
non-tensor half8x8 path selects this only for contiguous query/key/value
tensors, batch 1, at least 512 queries, F16 K/V, head dimension 128,
equal query and K/V head counts, sufficient shared memory,
and no mask, bias, sinks, logit softcap or row lists. All other paths use
their previous selection. There is no automatic WebUI enablement.

## Measurements: MacBook Neo (A18 Pro, 8 GiB)

Synthetic tensors match traced Anima DiT shapes (16 heads).
Adjacent pairs alternate AB/BA; after warming both kernels for 60 s
(high-resolution) or 10 s (other workloads), 30 paired graph-compute
wall-times per condition exclude tensor transfers and pipeline compilation.
These are not hardware-counter timings. All output floats were identical.

| Queries / K/V tokens | Median baseline → Q16 | Median paired reduction | 95% bootstrap interval of paired reduction |
|---|---:|---:|---:|
| 8892 / 8892 | 825.22 → 686.46 ms | 16.9% | 15.4–18.9% |
| 3952 / 3952 | 161.46 → 149.32 ms | 6.5% | 4.7–9.9% |
| 8892 / 512 | 45.00 → 42.75 ms | 5.3% | 4.8–6.2% |

A high-resolution fixed-seed Anima refine (1248×1824, 1 step, same
engine/model/settings with the wide-GEMM tail flag disabled) in ABBA order:

| | Baseline | Q16 |
|---|---:|---:|
| Total CLI wall time (two runs each) | 68.43, 65.29 s | 61.07, 61.34 s |
| Mean | 66.86 s | 61.21 s |
| Sampling mean | 56.47 s | 50.98 s |

Wall time dropped 8.5%; all four PNGs were byte-identical, including
the previously tested baseline from the preceding experiment. After
review-driven guard tightening, an additional final-image run was also
byte-identical (59.62 s, not included in the ABBA average).
Results apply to this device/workload only; other devices are untested.
Thermal variation remains. No claim of universal improvement.

## Reproduction

- `bash tools/test_metal_fa_q16.sh /path/to/build.XXXXXX` checks 22
  shader-validation cases (full and partial query/KV tiles, masked,
  small-input, grouped-query and multi-batch fallback), including adversarial input distributions.
- Add `--bench` for the paired timing protocol above.
- For image generation, compare the same installed engine with the flag
  off/on/on/off and fixed seed, prompt, input, model and sampling settings.
