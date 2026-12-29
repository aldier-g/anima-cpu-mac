# Experimental high-resolution Anima TAE encoding and decoding on Metal

The WebUI's existing **Refine** action uses a Lanczos 1.5x resize followed
by two Anima img2img steps (init strength 0.35). This is distinct from
model-backed ESRGAN upscaling. The new work targets the TAE input and
output conversions without modifying the diffusion calculation or
the refine settings.

## Implementation

Single-frame Anima TAEHV encoding pads the image to four temporal frames.
The stem and first temporal pool / stride-2 convolution are evaluated
in row bands aligned to the output row grid. Each band takes an
additional output row (two input rows) of halo on each side and crops
its result before concatenation. Each following MemBlock is likewise
processed per frame in row bands with its three-row halo and original
previous-frame input (zero before the first frame). No convolution
weight, accumulation order, outer image tiling, stride phase or temporal
predecessor is changed.

The encoder uses its own `ANIMA_METAL_TAE_ENCODE_BANDS=1` opt-in.
It is restricted to single original image frames, Anima's non-wide TAE,
Metal F32 features, non-circular/non-direct convolution, no adapter or
custom convolution scale, sizes aligned to 16 pixels, each side at most
1824 and area 512² through 1248×1824. Small and ineligible images retain
the ordinary path. The graph node limit is expanded only for eligible
Anima Metal encoder flag use. Existing decoder banding is extended to
latent edges up to 228 and area up to 156×228 (the same target image
extent), still using its existing opt-in and guards.

The 64 MiB setting is an im2col/band sizing target, not a total memory
cap. Full intermediate feature maps and output concatenation remain.
The tested MacBook Neo WebUI profile automatically enables the encoder
flag for the tiny Metal VAE; other Macs can opt in. Explicit flag values
still take precedence. CPU and CLI default behavior is unchanged.

## Measurements on MacBook Neo (8 GiB / A18 Pro)

Isolated VAE tests, fixed synthetic input / seeded latent, F32 tensors.
Times are VAE operation timers (not full CLI wall time).

| Input/output dimensions | Encode workspace ordinary → banded | Encode seconds ordinary → banded | Decode workspace ordinary → banded | Decode seconds ordinary → banded |
|---|---:|---:|---:|---:|
| 512×512 | 599.00→158.44 MiB | 0.479→0.419 | 576.00→158.19 MiB | 0.446→0.468 |
| 832×1216 | 2311.77→400.87 MiB | 2.27→1.80 | 2223.00→391.57 MiB | 2.02→1.96 |
| 1024×1536 | 3594.00→646.00 MiB | 4.77→2.79 | 3456.00→569.00 MiB | 3.72→3.23 |
| 1248×1824 | not run → 870.95 MiB | not run → 4.11 | not run → 745.46 MiB | not run → 4.64 |

The ordinary path would allocate approximately 5 GiB at the largest
size by extrapolation from measured workspace, so it was not attempted
on the 8 GiB machine with other applications running. The larger target
was checked for identical raw F32 tensors across 64 and 128 MiB band
budgets, not against a monolithic target-sized reference. At the three
smaller resolutions, ordinary and banded F32 tensors were byte-identical.
The 256×256 fallback, odd-to-32-grid 528×768 (Metal shader validation),
1824×512 and 512×1824 cases also matched. The large 1824×1248 landscape
variant matched across the two budgets.

A real 832×1216 → 1248×1824 refine (Lanczos resize, two steps, sigma
0.35, 0.175, 0, fixed seed, synthetic cat input) completed in 126.35 s
on the candidate CLI. Of this, the sampling stage took 115.65 s; VAE
encode 3.99 s and decode 5.71 s. The resulting image was 1248×1824.
The main remaining speed bottleneck is high-resolution diffusion
sampling, not image conversion. An isolated real WebUI run through
the normal image-library/refine workflow completed in 134.96 s,
automatically selected the encoder band path, generated its WebP
thumbnail, and produced the same decoded RGB pixels as the candidate
CLI image. The 40 WebUI regression tests and all five resolution
comparisons in the reproducible script below passed. The original and
new binaries also produced identical CPU encode/decode F32 outputs at
256×256 with the Metal flags set.

Workspace values are specific Metal allocations, not system RAM/swap.
Measurements are exploratory and not a guarantee of a universal speedup.
The 1.5x action is a redraw and can change image details; F32 equality
here concerns the VAE implementation, not identity to the input image.

Claude reviewed halo geometry, stride alignment, temporal handling and
graph allocation; Gemini identified the edge-shape and type guards that
were subsequently tested. More aggressive optimizations, such as
deduplicating the repeated stem frames, remain outside this experiment.

## Reproduce

Use the merged project's synthetic cat fixture or supply a local image,
with the pinned models in ANIMA_HOME:

```sh
python3 tools/test_metal_tae_hires.py --home ~/anima
MTL_SHADER_VALIDATION=1 python3 tools/test_metal_tae_hires.py --home ~/anima --size 528x768
python3 tools/test_metal_tae_hires.py --home ~/anima --size 1824x512 512x1824 1824x1248
```

The script checks raw F32 hashes and prints workspace and operation time.
For resolutions above 1024×1536 area it deliberately compares two banded
budgets instead of allocating a potentially unsafe full baseline.
