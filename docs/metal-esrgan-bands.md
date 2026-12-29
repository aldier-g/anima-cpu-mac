# Experimental Metal ESRGAN final-stage row bands

The native engine already runs ESRGAN on Metal, using full-size convolution
workspaces inside overlapping outer image tiles. For the 6-block,
64-feature RGB RealESRGAN x4 anime model, a 192×192 outer tile takes
936 MiB of Metal compute workspace.

This opt-in change splits only the final 2x stage (nearest upsample,
conv_up2, leaky ReLU, conv_hr, leaky ReLU, conv_last). Each band includes two
rows of input halo and crops the output to its original interval before
joining the bands. The nearest-neighbor factor is an integer and the
three convolutions each reach one output row, so this preserves every
required input row. The existing outer tile blend is untouched.

Opt in using `ANIMA_METAL_ESRGAN_BAND_MB=128` on the CLI. Values 64–256
are im2col budget targets, **not** total workspace/RAM caps. Unset, zero,
or invalid values leave the existing implementation unchanged. The
guard limits the experiment to Metal, the tested model architecture,
single-batch F32 features, outer tiles up to 256 pixels, normal
convolution, no circular padding, no weight adapter and no custom
convolution scale. Very short images use the ordinary path. The Linux
installer and existing WebUI defaults are unchanged.

## Measurements on MacBook Neo (A18 Pro / 8 GiB)

Same 512×512 synthetic image, RealESRGAN_x4plus_anime_6B, 4x output
2048×2048, two threads, CLI. Existing outer tile comparison
(note: different outer tile sizes can produce small pixel differences):

| Outer tile | CLI wall time | Metal workspace |
|---|---:|---:|
| 128 (standard) | 12.92 / 13.44 s | 416.00 MiB |
| 160 | 13.45 / 13.64 s | 650.00 MiB |
| 192 | 10.95 / 10.21 s | 936.00 MiB |
| 256 | 19.64 s | 1664.00 MiB |

Fixing the outer tile at **192**, the banded implementation reproduced
byte-identical PNGs; the 128 MiB target was best in workspace terms:

| Im2col target | Upscale time (engine timer) | Metal workspace |
|---|---:|---:|
| Off | 9.97 / 10.66 s | 936.00 MiB |
| 128 MiB | 10.46 / 9.54 s | **237.75 MiB** |
| 192 MiB | 10.74 s | 315.75 MiB |
| 256 MiB | 10.80 s | 393.75 MiB |

A final clean (non-instrumented) binary ABBA run using the reproducible
script below measured 11.11 / 11.34 s ordinary and 10.99 / 11.16 s banded
(CLI wall times); all four PNGs matched. The direct-convolution route
and an invalid budget value on an otherwise eligible shape also produced
identical raw outputs with the flag on or off.

The 128 MiB target reduces the measured Metal compute workspace by
**74.6%** while retaining comparable speed versus ordinary tile 192.
Separate 512×768 portrait inputs finished in 18.07 vs 18.26 s, with
identical PNGs and the same workspace reduction. Odd 157×191 input under
Metal shader validation also matched byte-for-byte (761.39→195.18 MiB).
Temporary, local instrumentation confirmed the raw F32 outputs before
8-bit image conversion were byte-identical for square, odd rectangular
and small fallback inputs. That instrumentation is not part of the patch.

The smaller working buffer is an engine measurement, not a whole-system
memory reduction. Startup and temperature vary; these are local
exploratory measurements, not a speed guarantee. Other upscalers, GPU
models, and pressure-triggered segmented execution remain unverified.
Claude and Gemini independently reviewed the halo and workspace model;
both favored a 128 MiB im2col target. Gemini's review timed out after
providing its main technical conclusions.

## Larger input (832×1216 → 3328×4864)

The fixed synthetic cat image from the upstream-settings benchmark was
upscaled at three outer tile sizes. Each cell is one sequential run,
not a thermally controlled or randomized speed ranking.

| Tile | Number of tiles | Ordinary wall | Banded (128 MiB) wall | Ordinary → banded Metal workspace |
|---|---:|---:|---:|---:|
| 128 | 96 | 46.61 s | 50.76 s | 416.00 → 176.62 MiB |
| 192 | 48 | 54.79 s | 60.06 s | 936.00 → 237.75 MiB |
| 256 | 24 | 49.27 s | 48.51 s | 1664.00 → 404.12 MiB |

All three same-tile PNG pairs were byte-identical. Workspace dropped by
57.5%, 74.6%, and 75.7% respectively. Larger tiles reduced the number of
launches, but geometry and overlap changed total processed pixel area;
the 192 tile was not fastest for this input. The 256 banded path was
fastest among the banded settings in this single comparison, while
128 banded required the least workspace. For a new resolution, measure
or choose a conservative tile size rather than assuming 192 is optimal.

## Reproduce

Supply a trusted local copy of the 6-block RealESRGAN anime model and
a 512×512 test image. No weights or private reference images are
distributed here.

```sh
bash tools/test_metal_esrgan_bands.sh ~/anima/bin-lowmem/sd-cli \
  /path/to/RealESRGAN_x4plus_anime_6B.pth /path/to/test.png
```

This runs two ordinary and two 128 MiB banded comparisons, checks that
the intended code paths were selected, and compares the PNG bytes.
The CLI flag can also be used for a single upscale:

```sh
ANIMA_METAL_ESRGAN_BAND_MB=128 ~/anima/bin-lowmem/sd-cli -M upscale \
  -i test.png --upscale-model /path/to/RealESRGAN_x4plus_anime_6B.pth \
  --backend MTL0 --upscale-tile-size 192 -t 2 -o upscaled.png
```

The original CLI-only patch did not change the WebUI.

## WebUI integration (Apple Silicon)

With a Mac build containing the banded ESRGAN patch, place a trusted local
copy of the exact anime x4 model in:

```text
ANIMA_HOME/upscalers/RealESRGAN_x4plus_anime_6B.pth
```

Reload the WebUI. The image detail panel and the picture menu show
**RealESRGAN 4× upscale · PNG** when the model is present and the image size
is eligible. This is a separate non-diffusion job, not the existing 1.5×
redraw, which remains unchanged. Input is PNG only, up to 1,011,712 pixels
(832×1216 or equivalent) and a longest side of 1216, with a 32 MiB file
limit. Output is always a new lossless PNG; the source stays intact.
The conservative 128-pixel outer tile and 128 MiB band budget are fixed
for the first Mac integration. The normal generation engine is released
before the job and the queue waits for the large thumbnail before
starting another generation. The queue's usual cancel and stop actions
apply. No model is installed or downloaded by the WebUI.

A real isolated WebUI HTTP request on the A18 Pro / 8 GiB Mac processed a
synthetic 832×1216 PNG into 3328×4864 in **52.59 s** through queue completion
(including saving and thumbnail generation). An ordinary tile-128 CLI run
on the same source took 53.42 s wall time. After removing metadata, the
entire PNG was byte-identical (SHA-256
`753ffa03940b677be15c7d116683a9fded6b663771bf5c613d62a517cea18d4c`).
These are different end-to-end routes, so they do not establish a speed
ranking. The previous same-CLI comparison above established the workspace
reduction at tile 128 (416.00→176.62 MiB); WebUI process/whole-system peak
memory is not inferred from that engine workspace.
The source used here is an anonymous RGB pattern:
`((x*3+y)%256, (y*3+x)%256, (x+y)%256)`.
