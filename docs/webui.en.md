# WebUI

[日本語](webui.md) | English

A page for drawing, looking and searching in the browser. It runs on Python's standard library alone, so there is nothing to install after `install.sh` (no `pip`, no `npm`). This fork supports desktop and phone layouts. See the [README](../README.en.md#webui-enhancements-in-this-fork) for the enhancements.

<img src="images/webui.jpg" width="860" alt="The WebUI">

## Start

```sh
bash ~/anima-cpu/install.sh --snapref   # if not done yet (--snapref only for reference pictures)
bash ~/anima-cpu/webui.sh
```

The browser opens `http://127.0.0.1:7860/`. You need Python 3.9 or later and a recent browser (Chrome, Edge, Safari or Firefox).

- In WSL2, open `http://localhost:7860/` in the browser of Windows (not tried yet).
- After updating with `git pull` and `install.sh`, start the WebUI again.

| Option | Meaning |
|---|---|
| `--port N` | another port (the next free one is used when it is taken) |
| `--lan` | reachable from phones and other devices in the same network ([below](#from-other-devices)) |
| `--no-open` | do not open the browser |
| `--home DIR` | where `install.sh` put everything (`~/anima`, or `ANIMA_HOME`) |
| `--allow-host NAME` | also answer to another host name, such as that of a reverse proxy |

## From other devices

```sh
bash ~/anima-cpu/webui.sh --lan
```

1. Open the address printed after "other devices" at the start (`http://…:7860/?token=…`) on a computer or phone in the same network.
2. The device remembers the key: from then on, `http://…:7860/` is enough. The key stays the same when the WebUI is started again.

- What follows `?token=` is the key. Whoever knows it can draw, and see and delete the pictures. To change it, stop the WebUI and delete `~/anima/webui/token`; the next start with `--lan` makes a new one.
- The connection is not encrypted. Use it in networks you trust, and do not open it to the internet. From elsewhere, a VPN is the safe way: with Tailscale, for example, put the VPN address or name of the computer that runs the WebUI in place of the address in the URL.
- If the page does not open, see whether a firewall closes port 7860.
- Copying a picture to the clipboard is something browsers do not allow on unencrypted pages, so it does not work on other devices. Saving does.

## Workflow and mobile improvements

- Primary touch actions have at least 44px targets. Settings has a fixed size with stationary tabs and a close button; only the content scrolls. Tap a question mark to open its explanation.
- The Tags, History, Presets and header Engine panels close when their opener is pressed again, via the explicit × button, or with Escape. An outside dismissal gesture is consumed rather than activating a control behind the panel. On the full-screen phone tag sheet, use ×.
- On supported browsers, these panels and Settings use a 13% translucent background and an 8px backdrop blur. Fields and standard button surfaces have a subtle matching translucency, while text, focus and selected-state colors remain legible. The wide tag dock stays opaque. Unsupported browsers and reduced-transparency preferences retain opaque surfaces.
- **Group related pictures** is a shared display preference for Home, Library and Viewer. Known derivatives (another picture, variation, partial edit, refine or 4× upscale) form stacks with counts and operation labels. Older pictures without recorded ancestry are not guessed into groups. Selection and deletion act only on explicitly selected individual pictures.
- The Viewer shows active and waiting jobs; finished pictures appear in the filmstrip without leaving the Viewer. Cancelling a waiting job never stops one already running. The same operation cannot be submitted repeatedly while waiting, running or saving. The 4× upscale displays its actual tile progress (it has no intermediate image).
- Side-by-side and curtain comparisons support synchronized zoom and pan. Gallery rows are consistently aligned, and the Viewer switches images after the next image loads.
- Permanent deletion is a separate confirmed action from moving to the trash; it cannot be undone.
- Keyboard: **M** toggles grouped / individual display (not in selection mode or trash); **Enter** expands the current stack in the Viewer; **B** closes the related list in Home / Viewer; **Q** opens or closes the queue. These new keys do not fire while editing fields, composing text or interacting with another dialog. See Settings → Keys for the complete list.
- As before, personal tags belong in `webui/personal-tags.txt` in the installation's data directory, not in the public dictionary or source code.

## Draw

- Write the **prompt** as tags. **Tags** supports Japanese/English search and category selection; the selected count and tags can also be viewed or removed at the bottom of the mobile screen.
- **Finish** shows how long a picture will take on this computer. That is learned only from the pictures drawn on it, and the time left is put right with every step. For the first picture, and the first one after an update of `sd-cli` or a change of the number of threads, the numbers appear when the first step is done.
- The picture appears while it is drawn. More can wait in the queue; ∞ keeps drawing until you stop it.
- **All settings** has everything: sampler, CFG, two-stage drawing, sigmas and so on. What differs from the standard is marked; click the mark to put it back.
- `(smile:1.2)` for emphasis (or Ctrl+Up/Down), `{morning|night}` for a random choice, and `__name__` for a random line of `~/anima/wildcards/name.txt`.

| | |
|---|---|
| **LoRA** | Found in `~/anima/loras/`, in `loras/` of this repository and in folders added in the settings; or drop a file on the page. The trigger word is guessed from the tags it was trained with |
| **Reference** | Draws the character of one picture in another scene (SnapRef) |
| **Base image** | Redraws a picture, or only the part you paint; outside of it not a pixel changes |
| **Refine** | Works out the details of a finished picture at 1.5 times the size |
| **4× upscale · PNG** | Apple Silicon only. Uses the RealESRGAN anime x4 model to save a separate image. See [model setup and size limits](metal-esrgan-bands.md#webui-integration-apple-silicon) |
| **Comparison table** | Varies one or two settings and shows the results side by side; can be saved as one picture |

### LoRA formats

LoRAs in the sd-scripts format (`lora_unet_*`) and in the ComfyUI format (`diffusion_model.*`) both work as they are. Where needed they are converted automatically, kept in `~/anima/loras/converted/`, and read from there the next time.

- Converting a 132 MB LoRA took about 0.1 s and 17 MB of memory.
- Whether a LoRA is converted already is told by its weights, not its name: files converted by hand earlier are found too, and a LoRA trained again is converted again.
- A LoRA present in two formats is listed once.
- A PNG/JPG/JPEG/WebP with the same base name in the same folder (e.g. `sample.safetensors` and `sample.png`) is displayed as the LoRA cover.

The same on the command line; it prints the path of a file sd-cli can use:

```sh
python3 ~/anima-cpu/tools/convert_lora.py --auto <LoRA>.safetensors
```

## Browse and search

<img src="images/webui_library.jpg" width="860" alt="The library">

Everything in `~/anima/outputs/` is there, including what `sd-cli` drew, with its settings. Add the output folders of ComfyUI or AUTOMATIC1111 under “More folders to browse” to search them the same way (their files are not moved).

| Type | To find |
|---|---|
| `night city` | pictures with both words |
| `"long hair"` | pictures with exactly this |
| `夕焼け` | Japanese works too (pictures with `sunset`) |
| `-glasses` | pictures without glasses |
| `lora:name` `seed:42` `size:832x1216` `steps:>=8` | by settings |

There are filters for time, shape and how a picture was made, favourites, albums, a comparison of two pictures, and saving many as a ZIP. Deleted pictures go to the trash and can be put back until it is emptied. The settings are kept inside the picture files; they can be left out when saving.

## How light it is

Measured on 2026-12-29 with v1.3 on an AMD Ryzen AI Max+ 395 (16 cores) with 128 GB of memory, Ubuntu 24.04. How long drawing takes depends very much on the CPU.

| | Measured |
|---|---|
| 512×512, 4 steps | `sd-cli` 2.67 s, WebUI **2.44 s** |
| 832×1216 in two stages (4 + 1 steps) | `sd-cli` 5.80 s, WebUI **5.72 s** |
| What having the page open costs (832×1216) | nothing (5.67 s with it, 5.72 s without) |
| CPU when idle (of one core) | page in view: server 0.1 to 0.3%, browser 0.4 to 0.5%; no page: 0.0% |
| Memory of the server | about 31 MB (about 60 MB with 10,000 pictures) |
| Searching 10,000 pictures | 1 to 3 ms, 3 to 10 ms including the update of the page |
| Scrolling through 10,000 pictures | 60 fps (16.8 ms for the slowest frame) |
| Reading 10,000 pictures the first time | about 2 s (after that the wall appears in about 0.2 s) |

Drawing times are medians of 4 runs each, alternating, each after a rest of 8 s (one picture right after the other is a little slower: this computer then reaches its power limit). Those of the WebUI include previews and saving. The 10,000 pictures are a test library of small PNGs.

- The bundled `sd-server` draws instead of sd-cli: it keeps the model loaded, so that from the second picture on there is no loading to wait for. When idle it is stopped and the memory is free again (after 10 minutes where there is plenty of memory, at once where there is little).
- CPU, memory and temperature are read from a few small files, and only while the page is in view. Slow sensors (SSDs, Wi-Fi) are left alone.
- Searching and filtering happen in the browser; the server is not asked.
- A gentler “Use of the CPU” in the settings keeps other programs responsive while drawing.

## Keys

| | |
|---|---|
| `Ctrl+Enter` | draw, or add to the queue |
| `Ctrl+K` | find anything: actions, tags, LoRAs, pictures |
| `1` `2` `/` | draw, browse, search |
| `F` `R` `G` `C` `S` `Del` | favourite, load the settings, another one, compare, save, trash |
| `?` | the whole list |

## Files and safety

- Pictures go to `~/anima/outputs/<date>/`, everything else (index, thumbnails, settings, trash) to `~/anima/webui/`. If `library.db` is deleted, pictures and settings are read back from the files; favourites and albums are lost.
- Nothing is sent anywhere.
- Normally only this computer can open the page, and other web sites cannot act on it. With `--lan`, only devices that know the key can. The connection is not encrypted: use it in networks you trust.

## How it is made

`webui/server.py` is the entry point, `app/` the server (Python's standard library only), `static/` the page (JavaScript without a build step). Thumbnails are made by the bundled `sd-cli` as well.

```sh
python3 webui/tests/test_webui.py   # tests that need no model
```
