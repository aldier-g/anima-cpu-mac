# Experimental single-frame TAE encoder reuse (Metal)

Anima's tiny video encoder pads one still image to four identical frames.
The existing banded Metal encoder spatial stem, first temporal pool
(stride 2) and following spatial downsample operate twice or four times on
equivalent inputs. This experiment computes the stem once, supplies two
copies to the original pool and computes the first spatial downsample
once per band. It retains one downsampled input and performs the first
MemBlock **twice**, with zero past and then with the original frame as
past. All subsequent temporal computations are unchanged. No weight
folding, precision change, image settings or halo/band geometry changes.

The explicit flag is `ANIMA_METAL_TAE_STEM_ONCE=1`, and it also requires
`ANIMA_METAL_TAE_ENCODE_BANDS=1`. The prior tiny Metal encoder eligibility
guards remain: Anima single still frame, not wide, first TPool stride 2,
at least one block, contiguous F32 RGB input, Metal non-direct convolution, no circular
padding, adapter or custom scale, multiples of 16, sizes from 512² pixels
to the tested maximum 1248×1824 area (each edge <=1824). The normal,
CPU and multi-frame paths remain unchanged. The default WebUI profile
and CLI behavior are unchanged.

A contiguous copy of the single input is deliberate: the initial direct
view variant reduced Metal workspace but increased the measured process
footprint substantially. Copying before band slicing gave the better
tradeoff on the A18 Pro; this may depend on allocator/backend behavior.
No other Apple GPU or different TAE weight file has been validated.

## A18 Pro / 8 GiB, fixed public fixture

Same binary with flag off/on/on/off, pinned Anima TAE weights, 64 MiB
band target and 2 threads. Encode timer only. All raw F32 latent output
files matched byte-for-byte. Process footprint is the per-process peak
reported by macOS `time -l`, not a measurement of total unified memory.
CPU workspaces did not change.

| Resolution | Encode mean, seconds OFF → ON | GPU workspace MiB OFF → ON | Process footprint MiB approximate mean OFF → ON |
|---|---:|---:|---:|
| 512×512 | 0.377 → 0.288 | 158.44 → 147.19 | 120.8 → 118.1 |
| 528×768 | 0.606 → 0.470 | 225.71 → 208.70 | 131.9 → 128.0 |
| 832×1216 | 1.540 → 1.195 | 400.87 → 387.77 | 192.8 → 179.8 |
| 1024×1536 | 2.535 → 1.980 | 646.00 → 612.00 | 243.3 → 225.3 |
| 1248×1824 | 3.950 → 3.175 | 870.95 → 769.34 | 280.9 → 255.2 |
| 1824×1248 | 4.140 → 3.290 | 980.36 → 842.75 | 281.8 → 255.3 |
| 1824×512 | 1.660 → 1.310 | 445.31 → 359.14 | 189.4 → 178.9 |

The 256×256 fallback remained identical with the flag enabled but
unselected. These are two runs per setting under ordinary local thermal
and memory conditions, not a guarantee of end-to-end speed or RAM savings.
The measured benefit applies to tiny VAE encoding (img2img/refine), not ordinary text-to-image sampling. SnapRef/reference jobs and other model files have not been independently benchmarked for this experiment.

Rejected variants: direct views could increase process footprint by
hundreds of MiB; materializing all four stem frames could increase high
resolution compute workspace. The retained explicit contiguous-input,
shared read-only first-stage design avoided those regressions on the
tested shapes. No additional device-wide memory reduction is claimed.

## Reproduce

```sh
python3 tools/test_metal_tae_stem_once.py --home ~/anima
MTL_SHADER_VALIDATION=1 python3 tools/test_metal_tae_stem_once.py --home ~/anima --size 528x768 1824x512 --pattern --pair-only
python3 tools/test_metal_tae_stem_once.py --home ~/anima --size 512x512 --budget 512 --pair-only
python3 tools/test_metal_tae_stem_once.py --home ~/anima --size 512x512 --unbanded --pair-only
python3 tools/test_metal_tae_stem_once.py --home ~/anima --size 512x512 --cpu --pair-only
MTL_SHADER_VALIDATION=1 python3 tools/test_metal_tae_stem_once.py --home ~/anima --size 1824x144 144x1824 --pattern --pair-only
python3 tools/test_metal_tae_stem_once.py --home ~/anima --size 832x1216 --pattern --cropped --pair-only
```

The test prints exact SHA-256 of raw latent NPY, eligibility, encode time,
CPU/GPU workspace and process footprint. A 512 MiB target and fallback
checks are restricted to <=512² area to avoid attempting unsafe
monolithic encodes on a low-memory Mac.

Additional final guard checks matched the raw F32 baseline: 512×512,
832×1216 and 1248×1824; extreme 1824×144 and 144×1824 patterns under
Metal Shader Validation. The latter's GPU compute workspace was
141.66→142.89 MiB, so savings are not universal for every aspect ratio.
The cropped synthetic input also matched. Direct non-contiguous graph
inputs are deliberately excluded by the eligibility guard.

The final guarded binary also produced a 1248×1824 one-step Anima refine
PNG byte-identical to the earlier fixed OFF baseline (same prompt,
synthetic input, seed, model and sampler). It selected stem-once; encode
took 3.20 s, whole CLI 70.58 s in that single run. No end-to-end
speedup is claimed from the single run. The integrated #4/#8/#9 WebUI
suite passed 55/55 tests. All pinned SD source patches apply cleanly
in installer order. Claude and Gemini independently reviewed the
algorithm; the final guard checks the first pool/block configuration
and contiguous input, shares read-only MemBlock inputs explicitly,
and uses the same encoder exit as the ordinary path.
