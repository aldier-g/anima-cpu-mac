#!/usr/bin/env python3
"""Compare normal and banded Metal TAE with a seeded synthetic latent."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile

SCRIPT = '''
# version: 0.0.0
var {
    out = "out.npy"
    width = 512
    height = 512
    seed = 12345
}
fn main() {
    vae = load_tae("taew.safetensors", family = "anima", backend = "MTL0", decode_only = true, conv_direct_mode = "off")
    rng = make_rng("cpu", seed = seed)
    latent = tensor::randn_like(tensor::zeros(latent_shape(vae, width = width, height = height)), rng = rng)
    image = vae_decode(vae, latent, dtype = "f32")
    return tensor::save(out, image)
}
'''

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", default=os.environ.get("ANIMA_HOME", "~/anima"))
    parser.add_argument("--binary", help="optional native sd-cli path")
    parser.add_argument("--size", nargs="+", default=["512", "528", "768"], help="square size or WIDTHxHEIGHT")
    parser.add_argument("--seed", type=int, default=12345)
    parser.add_argument("--threads", type=int, default=4)
    args = parser.parse_args()
    sizes = []
    for size in args.size:
        m = re.fullmatch(r"(\d+)(?:x(\d+))?", size.lower())
        if not m:
            parser.error("use square size or WIDTHxHEIGHT")
        w, h = int(m[1]), int(m[2] or m[1])
        if min(w, h) < 64 or max(w, h) > 1216 or w % 16 or h % 16 or w * h > 832 * 1216:
            parser.error("dimensions must be multiples of 16, 64..1216, area <=832x1216")
        sizes.append((w, h))
    home = Path(args.home).expanduser().resolve()
    cli = Path(args.binary).expanduser().resolve() if args.binary else home / "bin-lowmem/sd-cli"
    with tempfile.TemporaryDirectory(prefix="anima-metal-tae-bands-") as temp:
        root = Path(temp)
        script = root / "decode.dgl"
        script.write_text(SCRIPT)
        for width, height in sizes:
            size = f"{width}x{height}"
            hashes = []
            buffer_sizes = {}
            for i, mode in enumerate([0, 1, 1, 0]):
                out = root / f"{size}-{i}.npy"
                env = dict(os.environ, ANIMA_METAL_TAE_BANDS=str(mode), SD_TAE_BAND_MB="64", ANIMA_METAL_WIDE_MM="0")
                run = subprocess.run([str(cli), "-M", "dgl", "--script", str(script),
                                      "--dgl-arg", f"width={width}", "--dgl-arg", f"height={height}",
                                      "--dgl-arg", f"seed={args.seed}", "--dgl-arg", f"out={out}",
                                      "--mmap", "-t", str(args.threads), "-v"], cwd=home, env=env,
                                     check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
                m = re.search(r"taehv compute buffer size: ([0-9.]+) MB\(VRAM\) on MTL0", run.stdout)
                t = re.search(r"vae_decode completed in ([0-9.]+) (ms|s)", run.stdout)
                if not (m and t):
                    raise RuntimeError("expected Metal buffer and timing diagnostics")
                buffer_sizes.setdefault(mode, []).append(float(m[1]))
                hashes.append(hashlib.sha256(out.read_bytes()).hexdigest())
                print(f"{size} mode={mode} buffer={m[1]} MiB decode={t[1]} {t[2]} {hashes[-1]}")
            if len(set(hashes)) != 1:
                raise SystemExit(f"FAIL: differing latent-decode output at {size}")
            if width * height >= 512 * 512 and max(buffer_sizes[1]) >= min(buffer_sizes[0]):
                raise SystemExit(f"FAIL: banded buffer not smaller at {size}")
        print("PASS: identical outputs and reduced large-image workspace")

if __name__ == "__main__":
    main()
