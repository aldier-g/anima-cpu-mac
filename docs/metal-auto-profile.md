# Adaptive Metal profile (A18 Pro / 8 GiB)

PR #6 and #7 introduced separate opt-in kernels for wide quantized GEMM
partial activation tiles and Flash Attention 16-query reuse. The WebUI
now selects an adaptive mode on the measured host, default Anima Q4 and
tiny Metal VAE, with or without a character LoRA. It does not select
these new flags automatically for SnapRef, full/CPU VAE, or other hosts.

`ANIMA_METAL_WIDE_MM_TAIL=auto` and `ANIMA_METAL_FA_Q16=auto` select
their respective existing kernels only for N/query length >= 3952
(the 832×1216 second-pass token count; 1248×1824 is 8892).
Explicit 1 preserves earlier opt-in behavior; 0 or unset on the CLI
uses the old selection. All dtype, alignment, memory, mask and other
guards remain unchanged. No model quantization, accumulation order,
sampling or image settings change. Shape gating happens inside Metal
dispatch, so alternating small/large requests does not require the WebUI
to restart its engine for resolution changes.

## Combined manual flags, before adaptive selection

Same final #7 CLI, default Q4 model, synthetic cat prompt, seed 42,
Euler/beta CFG 1, two threads, with existing wide/phase/TAE banding
enabled. Compared both experimental flags off/on/on/off in sequence.
These are small exploratory ABBA comparisons, not controlled thermal
benchmarks. A prior 832×1216 ordinary test is included separately.
Every same-workload group of four PNGs was byte-identical.
No reference image or private LoRA files are distributed.

| Workload | Both OFF wall seconds | Both ON wall seconds | Mean OFF → ON |
|---|---:|---:|---:|
| 512×512 4 steps | 15.59, 18.52 | 16.72, 17.23 | 17.06 → 16.98 |
| 832×1216 4+1 steps | 33.25, 36.56 | 33.10, 34.46 | 34.91 → 33.78 |
| 1248×1824 1-step refine | 72.53, 75.18 | 68.13, 70.82 | 73.86 → 69.48 |
| 832×1216 LoRA 4+1 steps | 46.65, 59.57 | 45.94, 48.13 | 53.11 → 47.04 |

The small-image timing was effectively unchanged, the high-resolution
observed difference was 5.9%, and the LoRA timings varied substantially
between runs. These are measurements of both explicit flags, not
universal speed guarantees or measurements of adaptive mode. macOS
`/usr/bin/time -l` process memory footprint was broadly similar between
settings; Metal allocations and system-wide compression/swap are not
captured adequately by process footprint alone. No whole-system memory
reduction is claimed.

## Verification

```sh
bash tools/test_metal_fa_q16.sh /path/to/build.XXXXXX --auto
bash tools/test_metal_wide_mm.sh /path/to/build.XXXXXX --auto
python3 -m unittest discover -s webui/tests
```

The auto tests exercise the threshold and fallback under Metal Shader
Validation, confirming both exact F32 output and actual kernel selection.

The final adaptive build generated all four real workloads again:
512×512, 832×1216, 1248×1824 refine and 832×1216 with the existing
validation LoRA. All PNGs matched the corresponding earlier OFF PNG
byte-for-byte. The 512×512 run selected neither new kernel, while each
of the three higher-resolution jobs selected both existing specializations.
The single adaptive runs took 34.64, 46.19, 78.04 and 45.63 s,
respectively, under different system/thermal conditions than the earlier
ABBA runs; these are functional checks, **not** a direct speed comparison.

Four FA threshold/mask and six GEMM threshold/type tests passed with
exact F32 outputs, actual expected kernel selection and GEMM sentinel
checks; all 40 WebUI tests passed. The environment variable checks occur
only once each in the respective dispatch selection paths, and existing
pipeline names continue to separate the different kernel variants.

The repaired explicit `--tail` test launcher also passed all 34
Shader Validation cases and nine padded full-tile reference comparisons.
A temporary local integration with the independent Mac runtime-safety
PR #8 was merge-conflict-free and passed 53/53 WebUI tests. Actual
localhost WebUI generation at 832×1216 on that integration completed
with an exact matching decoded PNG and generated WebP thumbnail.
