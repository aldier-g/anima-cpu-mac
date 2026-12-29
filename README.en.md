# anima-cpu

[日本語](README.md) | English

**Version: v1.2** ([changes](#changes); not related to the number of the model, Anima Turbo v1.1)

> This repository is a **fork** of [sepiablue-ai/anima-cpu](https://github.com/sepiablue-ai/anima-cpu) ("the original" below). It adds a WebUI, a fast engine and more to v1.2 of the original → [What this fork adds](#what-this-fork-adds)

Steps and scripts for generating Anima illustrations on a CPU-only machine without a GPU (such as a Muse VM with about 1.1 GB of free memory).

This is an unofficial project, not affiliated with Anima's developer (CircleStone Labs), stable-diffusion.cpp or SnapRef.

## What it does

- Generates Anima illustrations on the CPU alone with stable-diffusion.cpp (sd-cli) and a minimal set of models
- Measured on a Muse VM (the current Q4 model, AMD EPYC 9D25 / `zen4`). Muse's CPUs are shared, so times vary by nearly 2× with the load and free memory:

  | Setting | v1.2 (CPU idle) | v1.1 reference |
  |---|---|---|
  | 512×512, 4 steps | 1 min 16 s (low free RAM: 1 min 32 s) | 1 min 31 s |
  | 832×1216, two stages (t2i) | 2 min 09 s to 2 min 19 s | 2 min 58 s to 3 min 15 s (busy: 5 min 10 s) |
  | 832×1216, two stages (character LoRA) | 3 min 05 s | 3 min 20 s |
  | 832×1216, two stages (SnapRef, cache hit) | 3 min 11 s (first: 3 min 45 s) | 3 min 47 s |
  | 512×512, character LoRA | not measured | 2 min 38 s (busy) |
  | 512×512, SnapRef, first / next image | not measured | 3 min 15 s to 3 min 28 s / 2 min 38 s (busy) |

  The v1.2 figures were measured with `anima-lowmem-6` (2026-12-27, EPYC 9D25). See the comparison below and [docs/benchmarks.md](docs/benchmarks.md) for the same-host comparison and details.
  - Large images such as 832×1216 take about 40% of the time in two stages: drawn at half size, then enlarged and finished (measured on Muse: about 7 min in one stage → 2 min 58 s to 3 min 15 s in v1.1 → 2 min 09 s to 2 min 19 s in v1.2). In v1.2 `--vae-tiling` is no longer needed. The composition differs from one stage for the same seed
  - A character LoRA used to make it about 1.3 times longer (Q3); on WSL2 (512×512) it adds almost nothing, and on Muse (two-stage 832×1216) it went from 200.4 s in v1.1 to 184.7 s in v1.2 (-8%)
- **A WebUI to draw, browse and search in the browser** (`bash webui.sh`; nothing more to install, see [docs/webui.en.md](docs/webui.en.md))
- **A fast engine: the same images, to the last pixel, in less time** (for CPUs with AVX-512 VNNI; at 832×1216, 15 to 24% less on Muse and about 50% less on a Ryzen AI Max+ 395; `bash tools/build_fast.sh` builds it once, see [below](#the-fast-engine-avx-512))
- Converts character LoRAs in sd-scripts or ComfyUI format to the sd.cpp format so they can be applied (`tools/convert_lora.py`; see SKILL.md. The WebUI does it by itself)
- **Draws the character of one reference picture, without a LoRA** ([SnapRef](https://github.com/ArcAnima/SnapRef) v3, ported to sd.cpp: `-r picture --snapref snapref_v3.safetensors`). From the second image of the same picture on, what was read from it is reused, which takes less time (measured on Muse: 3 min 45 s → 3 min 11 s at two-stage 832×1216 in v1.2; 3 min 15 s → 2 min 38 s at 512×512 busy in v1.1)

## v1.1 vs v1.2 (two-stage 832×1216, measured on Muse, 2026-12-27)

<img src="docs/images/muse_v11_vs_v12_832x1216.jpg" width="560" alt="v1.1 vs v1.2 832x1216 comparison">

Measured on the same Muse VM host (AMD EPYC 9D25, `libggml-cpu-zen4.so`, published Q4_K_M, 4 + 1 steps, `--cfg-scale 1`, euler/beta, `-t 2`), using each version's standard settings (v1.1 with `--vae-tiling`, v1.2 without `--vae-tiling`):

| Condition (two-stage 832×1216) | v1.1 (`anima-lowmem-5`) | v1.2 (`anima-lowmem-6`) | Speedup |
|---|---:|---:|---:|
| t2i (seed 42) | 177.5 s | **139.1 s** | **-22%** |
| Character LoRA (seed 45) | 200.4 s | **184.7 s** | **-8%** |
| SnapRef (seed 42, cache hit) | 227.4 s | **190.5 s** | **-16%** |

- VAE decoding dropped from about 24 s to about 14 s in all three cases while cutting peak anonymous memory from 2316 MiB to 477 MiB without `--vae-tiling`.
- Composition matches across all three cases with no breakdown (small details shift slightly due to `trim_text.patch` and AVX-512 BF16 flash-attention rounding).
- A SnapRef cache saved under v1.1 with `--vae-tiling` is recreated once when `--vae-tiling` is removed in v1.2 (later runs reuse the new cache and produce byte-identical images).

## From Q3 to Q4 (measured on WSL2, 2026-12-22)

**The Q4 figures in this section are from our own Q4 build (1316 MB).** install.sh fetches the published Q4_K_M (1384 MB), which is quantized differently; the items in this table have not been measured for it (for its time on Muse, see the table above).

| | Before (Q3) | Now (Q4 + low-memory sd-cli) |
|---|---|---|
| Closeness to the unquantized model (PSNR, mean of 6 prompts) | 12.3 dB | 16.7 dB |
| Peak memory | 1876 MiB | about 1140 MiB (while sampling; about 250 MiB while decoding) |
| Sampling (memory limit 1000 MB / 800 MB) | 83.7 s / 84.7 s | 86.6 s / 84.4 s |

- The model is about 290 MB larger (the published one about 360 MB), but weights needed only once are released first and only what does not fit in free memory is streamed from the disk, so sampling memory and time stay about the same.
- Decoding skips the frames it would throw away and takes about 30% less time (7.8 s → 5.4 s on WSL2). The images do not change.
- Arms and hands can still break. The unquantized model does it too.
- The pixels are exactly as sd-cli wrote them; only the generation info embedded in the PNG was removed.

## Examples (earlier Q3, measured on Muse, 2026-12-13)

<img src="docs/images/muse_512x512_4step.png" width="384" alt="An example">

- 512×512, 4 steps, `--cfg-scale 1`, euler, `-t 2`: 149.9 s (sampling 122.6 s, decode 24.4 s), while Muse's CPU was busy.
- With a character LoRA under the same conditions: 198.1 s (sampling 168.0 s, decode 24.6 s), about 1.3 times longer.
- The pixels are exactly as sd-cli wrote them (no resizing or retouching); only the generation info sd-cli embeds in the PNG (the prompt and so on) was removed.

## A character from a reference picture (SnapRef, earlier Q3, measured on WSL2, 2026-12-17)

<img src="docs/images/snapref_reference.png" width="256" alt="Reference picture"> <img src="docs/images/wsl_snapref_512x512_4step.png" width="256" alt="With SnapRef"> <img src="docs/images/wsl_nosnapref_512x512_4step.png" width="256" alt="Without SnapRef">

From left: the reference picture, with SnapRef, without SnapRef (same prompt and seed). The prompt names no hair, eyes or clothes, only the scene (`1girl, solo, upper body, sitting at a cafe table, holding a coffee cup, ...`).

- 512×512, 4 steps, `--cfg-scale 1`, euler, `-t 2` (Intel Core i3-12100F, WSL2): 78.7 s without SnapRef, 115.6 s with it (23.9 s of which is the reference pass).
- sd-cli shrinks the reference picture to about 512×512 (0.25 megapixels, aspect kept, never enlarged).
- The port gives the same results as the official SnapRef node for ComfyUI: with the same model and seed, ComfyUI and sd.cpp differ as little as they do without SnapRef (PSNR 35.1 dB). Details in [docs/benchmarks.md](docs/benchmarks.md).
- The pixels are exactly as sd-cli wrote them; only the generation info embedded in the PNG was removed.

## What this fork adds

| | The original, v1.2 | This fork |
|---|---|---|
| Drawing on the command line (`install.sh`, models, the released sd-cli) | yes | the same |
| [WebUI](#webui) | – | yes |
| [The fast engine](#the-fast-engine-avx-512), for CPUs with AVX-512 VNNI | – | yes |
| Converting LoRAs in the ComfyUI format | – | yes |

- Without using what was added, everything works as in the original. `install.sh` is the original's, and fetches the same models and the same sd-cli. An `~/anima/` installed with the original can be used as it is.
- What was added is mainly in `webui/`, `tools/build_fast.sh` and `patches/fast_*.patch`. It was not made by the author of the original, so please do not ask there about it.
- The fast engine and the ComfyUI LoRA format have been proposed to the original as well ([PR #2](https://github.com/sepiablue-ai/anima-cpu/pull/2)).
- The measurements on Muse and WSL2 in this document are the original's.

## Installation

For Linux x86_64. Requires `curl`, `sha256sum`, and either `unzip` or `python3` to extract the zip. The released sd-cli runs with glibc 2.38 or later (Ubuntu 24.04, Debian 13 and others); it does not start on Ubuntu 22.04 or Debian 12 (the same as with the original).

```sh
git clone --depth 1 https://github.com/robustonian/anima-cpu ~/anima-cpu
bash ~/anima-cpu/install.sh
```

- If the original is already cloned in `~/anima-cpu`, clone this one into another folder (`~/anima/`, where the models are, can be shared).

- Puts sd-cli (in `bin-lowmem/`) and the models in `~/anima/` (change with the `ANIMA_HOME` environment variable). About 2 GB in total. An earlier `bin/`, `bin-snapref/` and `anima-q3.gguf` are left alone.
- Files in the repository's `assets/` are used instead of being downloaded (with the same SHA256 check).
- Checks the SHA256 of every file. Safe to run any number of times: files already in place are not downloaded again, and an interrupted download resumes where it stopped.
- sd-cli needs `libgomp.so.1`. Where it is missing, install.sh stops; install it with `sudo apt install libgomp1` or similar.
- To draw a character from a reference picture (SnapRef), run `bash ~/anima-cpu/install.sh --snapref` once: it adds the SnapRef v3 adapter (764 MB). Without `--snapref` nothing is added and everything stays as before.

### What install.sh does

So that you can check it before running it:

- **Downloads:** the release of the sd.cpp fork (the sd-cli zip), three Hugging Face repositories (Q4 model, text encoder and VAE), and madebyollin/taehv on GitHub (the tiny VAE). With `--snapref`, also SnapRef v3 on Hugging Face. See the Contents table below.
- **Checks:** every file is compared with the SHA256 written in install.sh before it is put in place, and is not put in place if it does not match.
- **Writes to:** `~/anima/` only (change it with `ANIMA_HOME`). It does not use sudo.
- **Runs:** the extracted sd-cli once with `--version`, to check that it starts.

## WebUI

<img src="docs/images/webui.jpg" width="720" alt="The WebUI">

```sh
bash ~/anima-cpu/webui.sh
```

The browser opens `http://127.0.0.1:7860/`. It runs on Python's standard library alone, so there is nothing to install after `install.sh`.

- A prompt field with suggestions, live previews, a queue, LoRAs, reference pictures, redrawing of whole pictures or painted parts, refining, comparison tables
- Searching, filtering and comparing what you drew (also with `sd-cli` or ComfyUI); a search takes a few milliseconds even among 10,000 pictures
- CPU, memory and temperature, measured only while you look
- Lets go of the model when idle, so that the memory is free

How to use it, and measurements: [docs/webui.en.md](docs/webui.en.md).

### From other devices

```sh
bash ~/anima-cpu/webui.sh --lan
```

Open the address with a key that is printed at the start (`http://…:7860/?token=…`) once on a computer or phone in the same network; from then on it opens without `?token=…`, too. The computer that runs the WebUI does the drawing, so nothing has to be installed on the device. Without `--lan`, only that computer can open the page. More: [docs/webui.en.md](docs/webui.en.md#from-other-devices).

## The fast engine (AVX-512)

```sh
bash ~/anima-cpu/tools/build_fast.sh
```

For CPUs with AVX-512 VNNI (AMD Zen 4 / Zen 5, Intel Ice Lake, Cascade Lake and later server CPUs, among others). The images are **the same as those of the released sd-cli, to the last pixel**. How much time it saves depends on the CPU and on how busy it is.

Measured on 2026-12-29 (on Muse by the author of the original):

| | Released (`bin-lowmem`) | Fast (`bin-fast`) | Change |
|---|---:|---:|---:|
| Muse, 832×1216, t2i | 154.5 s | **116.8 s** | -24% |
| Muse, 832×1216, character LoRA | 151.5 s | **128.7 s** | -15% |
| Muse, 832×1216, SnapRef | 218.7 s | **167.1 s** | -24% |
| Ryzen, 512×512, 4 steps | 5.09 s | **2.52 s** | -50% |
| Ryzen, 832×1216, two stages | 11.14 s | **5.52 s** | -50% |
| Ryzen, 512×512, character LoRA | 7.47 s | **3.24 s** | -57% |
| Ryzen, 832×1216, two stages, character LoRA | 13.86 s | **6.74 s** | -51% |
| Ryzen, 512×512, SnapRef (second image on) | 6.97 s | **3.10 s** | -56% |

Muse's CPU is shared, so its times change from run to run. The Ryzen is an AI Max+ 395 (16 cores, set to 54 W): `sd-cli` from start to saved file, the two in turn, 3 runs each after a rest of 8 s, medians.

On the Ryzen, the peak anonymous memory went from 219 to 172 MB at 512×512, from 518 to 495 MB at 832×1216 and from 725 to 194 MB with SnapRef. CPUs without AVX-512 BF16 (Ice Lake, Cascade Lake and others) gain less: about 30% less time in virtual machines on this Ryzen.

- The WebUI uses it by itself (Settings → Engine → Drawing engine switches back to the released one). On the command line, use `bin-fast/sd-cli` in place of `bin-lowmem/sd-cli`; the options are the same.
- It is built once, in 2 to 15 minutes (2 min 40 s on the Ryzen above). Needs `git`, `cmake`, `g++`, 3.5 GB of free memory and about 1 GB of disk (`~/.cache/anima-cpu/fast`, which can be deleted afterwards). The source comes from fixed commits on GitHub. No sudo. On a CPU without the instructions it says so and installs nothing.
- At the end it draws the same image with both engines, compares them and tells you the result. `bin-lowmem/` is left alone; to remove the fast engine, delete `~/anima/bin-fast`.
- Checked: every pixel is the same in 55 combinations of size, steps, CFG, LoRAs, init images, SnapRef and other options. How it works and how it was measured: [docs/benchmarks.md](docs/benchmarks.md#the-fast-engine-bin-fast-2026-12-29).

### Can it stop anima-cpu from working on another machine?

No. The fast engine is **added** to the released one and does not replace it. Unless you run `build_fast.sh`, images are drawn by the released sd-cli, the same as in the original.

- **CPUs without AVX-512 VNNI:** `build_fast.sh` stops without installing anything, and the released engine goes on working.
- **`~/anima/` copied to another machine:** the WebUI checks that the CPU has what the fast engine needs and that it starts, and otherwise draws with the released one by itself. On the command line, `bin-fast/sd-cli` ends with `failed to initialize backend` on a CPU without the instructions: use `bin-lowmem/sd-cli`, or run `build_fast.sh` on that machine.
- **Little memory:** drawing takes about as much as with the released engine. Only building needs 3.5 GB of free memory, which Muse's VM (about 1.1 GB) does not have.
- **If the build fails:** nothing changes, and the released engine goes on working.

Checked on 2026-12-29:

| Where | Result |
|---|---|
| CPUs with AVX-512 VNNI: Zen 4, Cooper Lake, Ice Lake, Cascade Lake | builds there, and every pixel is the same as with the released engine |
| A CPU without AVX-512: Zen 3 | the build stops without installing anything, and the WebUI draws with the released engine |
| GCC 11 to 15 (Ubuntu 22.04 / 24.04, Debian 12 / 13, Fedora 43) | builds with each, and every pixel is the same in six kinds of images, LoRA and SnapRef among them |
| Busy computers, containers limited to a few cores, VMs on a busy host | still faster than the released engine (50 to 70 % of its time) |
| Muse's VM (checked by the author of the original) | the same images, 15 to 24% less time at 832×1216 |

The kinds of CPUs are virtual machines on a Ryzen AI Max+ 395. Machines other than Muse's and the Ryzen AI Max+ 395 have not been tried yet.

## Generating (command line)

After installing, the steps are in [skills/anima-cpu/SKILL.md](skills/anima-cpu/SKILL.md): command examples and converting LoRAs. It is also in the format of a skill for agents such as Claude.

## Notes for Muse

- **Muse's chat replies slow down while installing and while generating.** Muse's VM has shared CPUs (worth about 1.5 cores), and the agent itself runs on the same VM's CPU and memory. Installing takes a few minutes and each image about 1.5 to 3.5 minutes (longer when busy or depending on settings and host CPU); expect the chat to respond sluggishly meanwhile.
- Generate one image at a time, in the foreground (two at once run out of memory and get killed).

## Contents (models are not bundled)

The model files are not part of this repository. install.sh fetches them from the sources below (Anima and Qwen3 are GGUF quantizations by third parties).

| Saved as | What | Source |
|---|---|---|
| `anima-q4.gguf` | Anima Turbo v1.1 Q4_K_M (about 1.4 GB) | vanes430/Anima-Turbo-V1.1-GGUF |
| `qwen3-q4.gguf` | Qwen3-0.6B-Base Q4_K_S (about 366 MB, text encoder) | mradermacher/Qwen3-0.6B-Base-GGUF |
| `vae.safetensors` | qwen_image_vae (243 MB) | Comfy-Org/Qwen-Image |
| `taew.safetensors` | TAEHV taew2_1 (22 MB, tiny VAE; full VAE 179 s → 27 s initially, ~4 s at 512×512 and ~14 s at 832×1216 in v1.2) | madebyollin/taehv (GitHub) |
| `snapref_v3.safetensors` | SnapRef v3 adapter (764 MB, only with `--snapref`) | 0ppxnhximxr/snapref-v3 |
| `bin-lowmem/` | stable-diffusion.cpp `master-1239-786ac39` with SnapRef and the low-memory change, Linux x86_64 CPU build (below) | sepiablue-ai/stable-diffusion.cpp (fork) |
| `bin-fast/` | the same sd-cli with its hot spots rewritten for AVX-512 VNNI (only after `tools/build_fast.sh`) | built on your computer |

### The sd-cli in bin-lowmem/

[sepiablue-ai/stable-diffusion.cpp](https://github.com/sepiablue-ai/stable-diffusion.cpp/tree/anima-snapref) (branch `anima-snapref`, c449be7), which has SnapRef ported to it, with [patches/anima_lowmem.patch](patches/anima_lowmem.patch) (low memory), [patches/tae_skip_frames.patch](patches/tae_skip_frames.patch) (less work in decoding), [patches/modulate_simd.patch](patches/modulate_simd.patch) and [patches/ggml_attention.patch](patches/ggml_attention.patch) (less work in sampling; apply the latter inside `ggml`), [patches/snapref_cache.patch](patches/snapref_cache.patch) (saves and reuses what SnapRef reads from the picture), [patches/tae_bands.patch](patches/tae_bands.patch) (decodes in bands of rows, with less memory), [patches/trim_text.patch](patches/trim_text.patch) (leaves out the padding of the text) and [patches/ggml_cpu_opt.patch](patches/ggml_cpu_opt.patch) (row-parallel sequential `im2col`, AVX-512/AVX2 `quantize_row_q8_K`, AVX-512 BF16 flash attention, and hoisted SoftMax reduction; apply inside `ggml` after `ggml_attention.patch`) applied in this order and built with the CMake options of the upstream Linux release plus `GGML_LLAMAFILE=ON` (faster LoRAs and decoding; the rounding order changes, so images differ very slightly from earlier builds). `trim_text.patch` and AVX-512 BF16 flash attention change the rounding very slightly, and with 4 steps the details of an image differ from v1.1 for the same seed (no loss of quality was seen). `SD_ANIMA_LOWMEM=0` turns the low-memory change off, and `SD_ANIMA_RAM_MB=N` sets the memory for the weights (default: available memory − 300 MB). `SD_ANIMA_TRIM_TEXT=0` keeps the text padding, `SD_TAE_BAND_MB=0` turns off banded decoding, and `SD_FA_BF16=0` turns off AVX-512 BF16 flash attention. With SnapRef the peak memory is 2034 MiB for the first image of a picture and 1389 MiB for later ones (512×512, WSL2).

### The sd-cli in bin-fast/

The source of the release (commit `007deba` of the fork, with the same two patches to `ggml`) plus [patches/fast_ggml.patch](patches/fast_ggml.patch) (applied last, inside `ggml`) and [patches/fast_engine.patch](patches/fast_engine.patch). Matrix products, self-attention, cross-attention, feed-forward (LoRAs and SnapRef included) and convolutions are each computed as one operation, without writing the values in between to memory. The order of additions and roundings is that of the original code, so the result does not change. `SD_FAST_BLOCK=0`, `SD_FAST_CONV=0` and `SD_FAST_MATMUL=0` go back to the original code for each of them (the image is the same).

## License

The files in this repository (scripts and documentation) are under the [MIT License](LICENSE). It covers only the files in this repository: the models and stable-diffusion.cpp that install.sh downloads are under the licenses of their own sources.

The sd-cli in `bin-lowmem/` is a fork of stable-diffusion.cpp (MIT License) that includes code ported from SnapRef (Apache-2.0); the license notices are in the fork and in its zip. The SnapRef v3 adapter is under the same CircleStone Labs Non-Commercial License as Anima.

`anima-q4.gguf` is a version of Anima Turbo v1.1 modified (quantized) by a third party and not an official product.

Anima is under the CircleStone Labs Non-Commercial License. The model and its derivatives (including LoRAs) are for non-commercial use only. A LoRA converted with `tools/convert_lora.py` is a derivative of the original LoRA, so it is also for non-commercial use only. The generated images (Outputs) themselves are stated to be usable commercially. See the official model card and LICENSE for details.

## Status

- **Muse's VM (2026-12-27, v1.2, the published Q4_K_M):** fresh install (`install.sh --snapref`), 512×512 (1 min 16 s, peak anonymous memory 205 MiB), and two-stage 832×1216 (t2i 2 min 09 s to 2 min 19 s, peak anonymous memory 477 MiB; character LoRA 3 min 05 s; SnapRef cache hit 3 min 11 s) were checked on AMD EPYC 9D25 (`zen4`). Two-stage 832×1216, character LoRA, and SnapRef were also verified to complete on an Intel Xeon Platinum 8321HC (`cooperlake`) host.
- **Muse's VM (2026-12-29, the fast engine, checked by the author of the original):** 832×1216 with t2i, a character LoRA and SnapRef: the same images as with the released sd-cli, in 15 to 24% less time.
- **AMD Ryzen AI Max+ 395 (Ubuntu 24.04, 2026-12-29):** the WebUI and the fast engine were checked.
- **WSL2 (Ubuntu 24.04, v1.2):** 512×512, 832×1216 in two stages, a character LoRA, SnapRef, and offline install were checked with a Q4 of Anima base.

## Changes

### Unreleased

- Added a WebUI (`webui.sh`, [docs/webui.en.md](docs/webui.en.md))
- Added the fast engine (`tools/build_fast.sh`): on CPUs with AVX-512 VNNI the same images, to the last pixel, in less time (at 832×1216, 15 to 24% less on Muse and about 50% less on a Ryzen AI Max+ 395)
- `tools/convert_lora.py` also reads LoRAs in the ComfyUI format. With `--auto` it converts only when needed and finds a file converted earlier by itself. It needs less memory (142 → 17 MB for a 132 MB LoRA)

### v1.2 (2026-12-27)

- Less memory for decoding (measured on Muse: anonymous memory 624 → 205 MiB at 512×512, 2316 → 477 MiB at 832×1216). The images do not change, and 832×1216 no longer needs `--vae-tiling`
- Faster decoding via row-parallel sequential `im2col` (measured on Muse: 6.54 → 3.76 s at 512×512, ~24 s tiled / 38.69 s untiled → ~14 s at 832×1216)
- Faster sampling via trimmed text padding, AVX-512/AVX2 `quantize_row_q8_K`, and AVX-512 BF16 flash attention (same-host Muse two-stage 832×1216: t2i 177.5 → 139.1 s [-22%], character LoRA 200.4 → 184.7 s [-8%], SnapRef 227.4 → 190.5 s [-16%]; 512×512 91.3 → 75.7 s). Rounding differs, so the details of an image differ from v1.1 for the same seed (`SD_FA_BF16=0` turns off BF16 flash attention)
- When removing `--vae-tiling`, an existing SnapRef cache is recreated once (later runs reuse the new cache)

### v1.1 (2026-12-23)

- Q4 model instead of Q3
- A low-memory sd-cli that adapts to the free memory
- Faster sampling, decoding and LoRAs
- Two-stage generation for large images such as 832×1216 in less time
- SnapRef saves what it reads from a reference picture and reuses it (the 5 used last are kept)

### v1.0 (2026-12-17)

- Generation with the Q3 model, converting and applying character LoRAs, SnapRef (the character of a reference picture without a LoRA)
