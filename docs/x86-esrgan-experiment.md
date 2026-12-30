# CPU ESRGAN x4 memory experiment (Linux x86_64)

**Opt-in experimental patch; not a release or installer change.** Based on
anima-cpu v1.4 main (`b7a00c732fbdfd6d32e341a7ab33fcd1ddb1a687`).
The v1.4 installer retains the v1.3 engine (`anima-lowmem-7`, sd.cpp
`8ce5f18e5bd9626f727bb475fcc5f75c1526f948`) and pinned ggml; all three
CPU ggml patches are unchanged from the tested experiment.

The x4 anime 6-block model's final 2× stage has three 3×3 convolutions.
Row bands with two input-row halo preserve the full tile's result: three
output rows of dependency need at most two rows before the nearest-neighbour
2× expansion. Crop only the halo and keep outer tile blending unchanged.
The patch is CPU-only, opt-in and falls back to the original graph outside
its narrow model, tensor and backend guards. `ANIMA_CPU_ESRGAN_BAND_MB`
is an im2col **target**, not a hard cap on workspace, process RSS or host RAM.
Unsetting it or setting it to 0 leaves the original graph unchanged.

## Measurements before this v1.4 port

Same executable on each host (SHA-256
`4326d217c822f3538e2b9cdebef9a0f9a2c4c44f66922e09cc59c6f44df8df7a`),
Real-ESRGAN x4plus anime 6B, CPU, 2 threads, tile 128, ABBA (2 runs each).
Average peak RSS and wall time; reported ESRGAN workspace.

| Host / input | Workspace OFF → ON | Peak RSS OFF → ON | Wall time OFF → ON |
|---|---:|---:|---:|
| Linux EPYC 9V74 / 512×512 | 168.63 → 85.13 MiB | 261.42 → 176.84 MiB (−32.4%) | 36.24 → 35.40 s |
| Linux EPYC 9V74 / 832×1216 | 168.63 → 85.13 MiB | 419.69 → 335.97 MiB (−20.0%) | 128.55 → 132.50 s |
| Muse EPYC 9D25 / 512×512 | 168.63 → 85.13 MiB | 263.52 → 179.29 MiB (−32.0%) | 49.66 → 49.49 s |

Identical PNG pixel payload (IHDR and concatenated IDAT) across all four
runs for each reported row. The initial larger Muse comparison was stopped
after its OFF run because of the conservative benchmark start threshold.

## Muse 832×1216 follow-up (2026-12-31 JST)

Same binary, model, procedural input, 2 threads, tile 128, 128 MiB target.
The fixed 800 MiB benchmark start gate was removed for this follow-up;
the experiment still stopped its own process when available RAM fell
below 128 MiB. The installed Anima and VM settings were not changed.

| Mode | Wall time | Peak RSS | Workspace | Available RAM before → after | Swap used before → after | Minimum available RAM |
|---|---:|---:|---:|---:|---:|---:|
| OFF | 186.90 s | 421.57 MiB | 168.63 MiB | 682.37 → 573.60 MiB | 35.15 → 284.33 MiB | 200.28 MiB |
| ON | 184.22 s | 337.80 MiB | 85.13 MiB | 573.60 → 431.40 MiB | 284.33 → 311.07 MiB | 182.13 MiB |
| ON | 184.02 s | 337.07 MiB | 85.13 MiB | 431.40 → 454.04 MiB | 311.07 → 360.29 MiB | 169.73 MiB |
| OFF | stopped | — | — | — | — | <128 MiB |

All three completed outputs had the same payload SHA-256
`81d40a80eea3827737acf79edd134fb402b06c50bc0f35717a7bb89057bdf268`.
The two ON runs averaged 337.44 MiB peak RSS (−20.0% vs the completed
OFF run), 85.13 MiB workspace (−49.5%) and 184.12 s. The final OFF
run was intentionally stopped, so timing is not a balanced comparison
and there is no claim that the optimization alone prevented an OOM
or sped up execution. The VM remained operational.

These are separate upscaling runs, **not** end-to-end Anima generation savings, and
small time differences do not establish a speedup. Other CPU architectures,
models and parameters have not been qualified. The binary built with
`GGML_NATIVE=ON` is host-specific; don't distribute it as a universal x86
binary or replace an installed engine. A release needs engine-side changes
and portability validation separately.

## Isolated reproduction

Linux x86_64, git, CMake, C/C++ compiler, Python 3.9+; at least 2 GiB
available RAM to compile and several GiB disk. No administrator privileges,
GitHub Actions, or changes to an existing installation.

```sh
bash tools/build_x86_esrgan_candidate.sh --prepare-only
CLI=$(bash tools/build_x86_esrgan_candidate.sh)
MODEL=/absolute/path/to/RealESRGAN_x4plus_anime_6B.pth
python3 tools/benchmark_cpu_esrgan.py --cli "$CLI" --model "$MODEL" --size 512x512
python3 tools/benchmark_cpu_esrgan.py --cli "$CLI" --model "$MODEL" --size 832x1216
```

The benchmark checks the model SHA-256
`f872d837d3c90ed2e05227bed711af5671a6fd1c9f7d7e91c911a61f155e99da`.
Only use the trusted original model, no automatic model download. Each
run uses a deterministic procedural RGB image and a single executable with
only the opt-in flag changed. Check the CPU band marker, workspace, peak
RSS/anonymous memory, and wall time. The harness checks PNG CRC and 8-bit
truecolor payload; different hashes require investigation, not a claim of
pixel equality. The harness checks MemAvailable and readable
cgroup v2 limits, records system swap and memory before/after each run, and stops only the experiment
process below 128 MiB available or on timeout. By default it also requires
800 MiB before starting each tile-128 run; `--min-start-mib 0` skips that
conservative gate (the 128 MiB safety floor remains). These are benchmark
guards, not part of the engine or its runtime policy. Only consider that
option for a supervised, single-job test with known VM limits; do not
force retries when memory pressure is severe. Tile 192 retains the more
conservative start gate.

Additional regression checks (not default workload): odd input dimensions,
64 MiB target and a tiny image whose graph should fall back unbanded.
For tile 192 use at least 1400 MiB start headroom. Check AVX2-only hardware
separately before generalising the Zen 4 result.

```sh
python3 tools/benchmark_cpu_esrgan.py --self-test
python3 tools/benchmark_cpu_esrgan.py --cli "$CLI" --model "$MODEL" --size 97x113 --band-mb 64
python3 tools/benchmark_cpu_esrgan.py --cli "$CLI" --model "$MODEL" --size 16x16 --band-mb 64 --expect-fallback
```

## v1.4 port regression results

Rebuilt pinned native CPU engine successfully on EPYC 9V74. Separate
ABBA comparisons (same fresh native executable, tile 128, target 64 MiB):
97×113 input → 388×452 output, all four truecolor PNG payloads identical,
workspace 115.91 → 57.70 MiB and mean peak RSS 149.80 → 92.19 MiB.
16×16 input → 64×64 output, all four payloads identical; all four retained
unbanded path and 3.07 MiB workspace, including explicit opt-in.
No universal speed guarantee; the odd-size runs were only ~2 seconds each.
Independent source review found no blocking issue for default-off opt-in;
AVX2-only native and tile 192 qualification remain outstanding.
