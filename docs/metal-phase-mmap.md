# Experimental Metal phase-scoped weight mappings

Opt in with `ANIMA_METAL_PHASE_MMAP=1`. The default whole-file mapping
remains unchanged. With a suitable read-only Anima GGUF on Metal, each
weight preparation maps only the required page-aligned file ranges;
the weight storage block owns the mappings, not the loader. This allows
the prompt adapter, timestep embedding and modulation-table weights to be
released after precomputation, and to reload normally for another prompt.
No model file is rewritten. CPU, non-Anima models and writable mappings
retain their ordinary path; ineligible tensors or failed range mappings
are read via the existing copy path. Release is limited to whole idle,
unshared phase mapping blocks without staged or LoRA weights.

## Results on A18 Pro (8 GB)

Pinned Anima Turbo Q4_K_M, Qwen3 Q4_K_S, seed 12345, Euler/beta, CFG 1,
512×512, four steps, banded TAE enabled, wide GEMM disabled.

| Metric | Ordinary mmap | Phase mmap |
|---|---:|---:|
| Metal device allocation observed after mapping denoising weights | 1320.98 MiB | 1105.56 MiB |
| CLI wall times (ABBA, two runs each) | 17.72 / 18.91 s | 18.39 / 19.08 s |
| Mean wall time | 18.315 s | 18.735 s |

The one-time ranges (75.53 + 140.78 MiB) were released after preparation.
The observed device allocation dropped from 223.02 to 6.70 MiB at that
boundary; recurrent ranges were then mapped. This is a **Metal allocation
measurement, not a total system RAM or swap reduction**. All four output
PNG hashes matched. The limited timing ranges overlap, but the phase
mean was ~2.3% slower; do not claim a speedup or change the default.

Two distinct 256×256 prompts in one DGL process, two sampling steps each,
produced byte-identical latent NPYs on normal vs phase mapping; the
first pass released 216.31 MiB and the second remapped and released
75.53 MiB (reused the modulation cache). The same two-prompt test also
matched with Metal shader validation enabled in both conditions.
Shader-validation mode changes floating-point results relative to
ordinary mode, so always compare within the same mode.

Claude and Gemini reviews informed bounds/alignment/fallback and storage
ownership checks; the final script tests reload and ordinary/validation
output equivalence. Not tested: concurrent model requests, LoRA/SnapRef,
higher-resolution/refine workflows, other GPUs, or measured system-wide
RAM under controlled pressure. Experimental opt-in only.

## Reproduce

```sh
python3 tools/test_metal_phase_mmap.py --home ~/anima
MTL_SHADER_VALIDATION=1 python3 tools/test_metal_phase_mmap.py --home ~/anima
```

The test uses two synthetic prompts, no personal files or reference images.
