# CPU ESRGAN x4 memory experiment (Linux x86_64)

**Experimental / not adopted.** This branch is based on robustonian/anima-cpu
`4e7b0ecc1bb00568366b839134a150376c7e26d0`, not the Mac branch.
It ports only the row-band idea from the Mac ESRGAN experiment, with a
separate CPU-only opt-in. Normal CLI/WebUI and the installer are unchanged.

The x4 anime 6-block model's final 2× stage uses three 3×3 convolutions.
Compute spatial row bands with two input-row halo, discard only the halo's
output and concatenate. Outer tile geometry and blending are unchanged.
This is an hypothesis for x86: v1.3 already has optimized CPU convolution
kernels and could allocate little im2col workspace on AVX-512, so the Mac
results do NOT predict CPU results. Banding can also affect CPU kernel
selection or reduce throughput. Neither is assumed acceptable.

## Prepare a standalone candidate

- Linux x86_64; git, CMake, C/C++ compiler, Python 3.9+; no GitHub Actions,
  no administrator install or changes to an existing Anima installation.
- Prefer a quiet VM with at least 2 GiB of available RAM to compile and a
  few GiB of disk free. With insufficient RAM, stop and report before
  building; do not disable safeguards or buy resources. Native compilation
  may take time even with enough RAM.
- The build script fetches the **v1.3 release commit** of sd.cpp and its
  pinned ggml, applies the three upstream ggml patches, then the scoped CPU
  ESRGAN patch, and builds one native CPU sd-cli in a fresh temporary folder.
  Default compile parallelism is one. It does not touch `ANIMA_HOME`.
- The resulting binary supports both OFF and ON. This avoids comparing
  two differently compiled executables. It is not the upstream release ZIP.

```sh
bash tools/build_x86_esrgan_candidate.sh --prepare-only # checkout/patch checks, no compile
CLI=$(bash tools/build_x86_esrgan_candidate.sh)         # compile only with free resources
```

Use the trusted exact `RealESRGAN_x4plus_anime_6B.pth` model already on hand.
The benchmark checks SHA-256
`f872d837d3c90ed2e05227bed711af5671a6fd1c9f7d7e91c911a61f155e99da`.
Do not substitute weights. If missing, obtain only the original model
from the official Real-ESRGAN project, and verify the checksum, or report
the blocker. No weight download occurs automatically.

## Run on the same Muse VM

Do not change the installed service or run another image job concurrently.
First run the smaller input at the conservative outer tile 128, two CPU
threads. This runs the same executable and fixture OFF / ON / ON / OFF
with only ANIMA_CPU_ESRGAN_BAND_MB changed. It creates a disposable
procedural RGB PNG, no user image or prompt.

```sh
MODEL=/absolute/path/to/RealESRGAN_x4plus_anime_6B.pth
python3 tools/benchmark_cpu_esrgan.py --cli "$CLI" --model "$MODEL" --size 512x512
```

If the first comparison passes exactly, the CPU selection is verified and
RAM savings look useful, then in the **same VM** test the second input:

```sh
python3 tools/benchmark_cpu_esrgan.py --cli "$CLI" --model "$MODEL" --size 832x1216
```

The test stops on insufficient available memory, a failed child, unexpected
band selection or timeout. Do not force a large baseline after an OOM.
A 192-pixel tile is deliberately not the default in the low-memory VM.
The start/stop RAM checks use Linux MemAvailable and readable cgroup v2
limits; they are best-effort, not a guarantee that an allocation cannot fail.

## Results to relay

Send the printed `report.json` only, after checking it contains no
unnecessary identifiers. It includes CPU model/selected instruction flags,
threads, tile, model and executable hashes, wall times, maximum RSS from
wait4, sampled anonymous/RSS peak, minimum available memory and engine
reported compute workspace. It intentionally omits hostname, account name,
image paths, prompts and source material. Do not publish raw logs. If the
test fails, report the error category, CPU and available memory with only
sanitized relevant errors; no personal paths or credentials.

Exact compressed pixel payload hashes (IHDR + concatenated IDAT chunks)
must match in all four runs; metadata is ignored. Different hashes mean
pixel equality is unverified, not permission to declare quality equivalent.
Check the actual CPU band marker for ON and its absence for OFF.
Prefer a repeatable reduction in anonymous/RSS peak and workspace, with
similar or improved wall time. Keep the candidate opt-in if memory gains
come at a material speed cost; reject it if equality fails. Distinguish
RSS, sampled anonymous RAM, engine workspace and system-wide memory.

Local checks prior to Muse: the patch applies to clean v1.3 release with
the three ggml patches; standalone C++ header syntax, shell syntax, PNG
fixture generation, metadata-independent payload hash and truncated-PNG
self-test passed. No x86 native build or performance result has been
claimed yet.
