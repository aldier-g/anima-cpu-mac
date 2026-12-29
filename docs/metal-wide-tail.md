# Experimental Metal wide GEMM for partial N tiles

The existing 64x64 Q4_K/Q6_K × F32 Metal kernel only handles shapes
whose activation row count N is divisible by 64. An actual 1248×1824
Anima refine trace contains 224 quantized matrix multiplications with
N=8892 (140 Q4_K 2048×2048, 28 Q6_K 2048×2048, 28 Q4_K 2048×8192,
28 Q6_K 8192×2048). These account for about 99.5% of the traced
quantized MUL_MAT MAC count, **not** of total sampling time.

This change adds a separate compiled tail specialization. It keeps
the existing M multiple-of-64, K-block, single-batch and alignment
guards, and uses the same K traversal and accumulation order. The final
N tile clamps invalid input rows to the last valid row. Complete 8-row
output strips are stored directly; each simdgroup stages at most one
partial 32×8 strip in its disjoint scratch region and writes only valid
rows. The uniform threadgroup barrier precedes scratch reuse, and
simdgroup barriers cover its reads. Complete tiles retain the original
specialization. Both flags are required to select the experimental
partial-tile path:

```sh
ANIMA_METAL_WIDE_MM=1 ANIMA_METAL_WIDE_MM_TAIL=1 bash webui.sh
```

No default changes. The ordinary WebUI profile enables wide GEMM only
where previously selected; the tail flag is explicit and does not
override the existing SnapRef wide-GEMM selection.

## Measurements (A18 Pro, 8 GiB)

Synthetic representative 2048×2048 GEMMs, N=8892, five timed executions
per run (median), without shader validation:

| Type | Original kernel (two runs) | Wide tail | Reduction vs baseline mean |
|---|---:|---:|---:|
| Q4_K | 62.185 / 64.425 ms | 58.258 ms | 8.0% |
| Q6_K | 64.120 / 66.941 ms | 59.799 ms | 8.7% |

The full generation impact is smaller. Same model, prompt, seed,
resolution, existing wide GEMM and other Metal options, only the tail
flag changed. ABBA CLI comparisons:

| Workload | Tail off wall time | Tail on wall time | Reduction vs mean |
|---|---:|---:|---:|
| 1248×1824 refine, 1 sampling step | 64.25 / 66.37 s | 63.73 / 63.95 s | 2.3% |
| 832×1216 ordinary, 4+1 steps | 38.19 / 37.25 s | 36.86 / 35.93 s | 3.5% |

The high-resolution sampling portions were 53.45/56.14 vs
53.51/53.86 seconds. All four PNGs in each comparison were
byte-identical. These limited runs have thermal and background-load
variation; a substantial application-wide speedup is not established.
Attention and other operations remain unchanged. This is an opt-in
experiment, not a recommendation to change defaults on untested GPUs.

## Validation and reproducibility

- 34 synthetic Q4_K/Q6_K cases (including full tiles, N tails with
  different remainders, batch and misalignment fallback) matched float
  bytes and preserved the trailing output sentinel under Metal shader
  validation.
- Nine of the eligible shapes also matched the original full-tile
  kernel with activation rows padded to the next multiple of 64.
- The full-kernel and tail kernel use separate pipeline names, including
  the output-boundary function constant, allowing safe opt-in A/B testing.
- Claude and Gemini independently reviewed input bounds, stride/alignment,
  disjoint scratch, barrier uniformity, and kernel selection.

Run from an experimental native build:

```sh
MTL_SHADER_VALIDATION=1 bash tools/test_metal_wide_mm.sh /path/to/build.XXXXXX --tail
bash tools/test_metal_wide_mm.sh /path/to/build.XXXXXX --tail
```

For either fixed profile, the following script toggles only the tail
flag in ABBA order while holding the other Metal optimizations on.
The optional high-resolution input is the already-Lanczos-resized
1248×1824 image (one-step refine):

```sh
bash tools/benchmark_macos_wide_tail.sh
bash tools/benchmark_macos_wide_tail.sh /path/to/1248x1824-input.png
```
