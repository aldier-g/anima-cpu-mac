# Experimental Metal wide matrix multiplication

**Opt-in only.** The ordinary Metal kernels remain the default. Enable this experiment
with `ANIMA_METAL_WIDE_MM=1` before launching the WebUI or CLI; unset the variable or
set it to `0` for the ordinary path. Other Apple GPU models remain untested.

## Motivation and implementation

A graph trace for Anima Turbo Q4 on Apple A18 Pro (8 GB, 512×512, one denoising step)
showed that the three main matrix shapes (2048×2048, 2048×8192, 8192×2048, with
1024 activation rows) account for most of the estimated model matrix computation.
Simply converting quantized weights to F16 ahead of a GEMM, or converting F32
activations in a separate pass, was slower in synthetic testing and was not adopted.

The existing non-tensor Metal matrix kernel computes a 64×32 output tile. This
experiment computes 64×64, reuses quantized-weight decoding across the two adjacent
activation tiles, and preserves the same K traversal and accumulation order. Its
scratch memory is 8192 bytes per threadgroup instead of 6144 for full tiles.

It applies only to eligible Q4_K/Q6_K × F32 operations with 64-aligned output
dimensions, K divisible by the quantization block, batch 1, aligned activation
pointer/rows, contiguous weight/output and enough threadgroup memory, on the
non-tensor path. The kernel has a uniform defensive tile/batch guard. Other
operations use the normal dispatch. The host dispatch uses the returned tile
sizes and exactly covers the output. No changes to model weights are needed.

## Measurements

MacBook Neo A18 Pro, 8 GB unified memory. CLI wall times, same local models,
Euler/beta, CFG1, 4 steps. Baseline and experimental runs were interleaved in
opposite orders; temperatures and background load were not controlled. SHA-256
of the PNG matched across each set. These are exploratory measurements, not
a guarantee for all resolutions or Mac models.

| Resolution | Normal (two runs) | Wide (two runs) | Mean wall-time change |
|---|---:|---:|---:|
| 512×512 | 18.48 / 19.06 s | 17.23 / 17.12 s | about -8.5% |
| 512×768 | 26.04 / 28.62 s | 26.82 / 25.59 s | about -4.1% |

After tightening the safety guards, the 512×512 run selected both wide Q4_K and
Q6_K pipelines and produced a byte-identical PNG (17.54 s). A 528×528 one-step
comparison also produced identical images. The largest measured process memory
footprint reported by macOS was 193 MB (normal) and 191 MB (wide) in the portrait
tests. This OS metric **does not account for all Metal unified-memory use**;
it is not a total GPU allocation measurement.

Representative 1024-row synthetic GEMMs improved by around 7–10% on average.
The full portrait runs had overlapping performance ranges, so this remains an
experiment. Some small cases can be slower.

## Independent review / regression validation

An independent Claude review found the kernel layout and math consistent, and
highlighted the need to verify dispatch dimensions, compile guards, alignment,
threadgroup limits and out-of-bounds writes. Those checks were tightened.
The exact-M/N, edge K and M, N tail, batch-broadcast and 4-byte-offset view
tests passed with Metal shader validation on A18 Pro. A sentinel after the output
was preserved by every tested operation. The public test uses only random
synthetic matrices.

Run from the repository after building the experimental engine. Substitute the
build directory printed by the installer:

```sh
MTL_SHADER_VALIDATION=1 bash tools/test_metal_wide_mm.sh ~/Library/Caches/anima-cpu-macos/build.XXXXXX
ANIMA_METAL_WIDE_MM=1 bash tools/benchmark_macos.sh 3
ANIMA_METAL_WIDE_MM=0 bash tools/benchmark_macos.sh 3
```

For reproducible timing do not enable Metal shader validation. To use the
experiment in the UI, stop the existing server and restart with
`ANIMA_METAL_WIDE_MM=1 bash webui.sh` (add the usual LAN options if desired).

A separate opt-in [partial N tile experiment](metal-wide-tail.md) extends coverage to
high-resolution shapes like N=8892 while preserving the original full-tile specialization.
