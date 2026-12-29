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
    size = 512
}
fn main() {
    vae = load_tae("taew.safetensors", family = "anima", backend = "MTL0", decode_only = true, conv_direct_mode = "off")
    rng = make_rng("cpu", seed = 12345)
    latent = tensor::randn_like(tensor::zeros(latent_shape(vae, width = size, height = size)), rng = rng)
    image = vae_decode(vae, latent, dtype = "f32")
    return tensor::save(out, image)
}
'''

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", default=os.environ.get("ANIMA_HOME", "~/anima"))
    parser.add_argument("--binary", help="optional native sd-cli path")
    parser.add_argument("--size", type=int, nargs="+", default=[512, 528, 768])
    args = parser.parse_args()
    if any(size < 64 or size > 768 or size % 16 for size in args.size):
        parser.error("sizes must be multiples of 16 from 64 to 768")
    home = Path(args.home).expanduser().resolve()
    cli = Path(args.binary).expanduser().resolve() if args.binary else home / "bin-lowmem/sd-cli"
    with tempfile.TemporaryDirectory(prefix="anima-metal-tae-bands-") as temp:
        root = Path(temp)
        script = root / "decode.dgl"
        script.write_text(SCRIPT)
        for size in args.size:
            hashes = []
            buffer_sizes = {}
            for i, mode in enumerate([0, 1, 1, 0]):
                out = root / f"{size}-{i}.npy"
                env = dict(os.environ, ANIMA_METAL_TAE_BANDS=str(mode), SD_TAE_BAND_MB="64", ANIMA_METAL_WIDE_MM="0")
                run = subprocess.run([str(cli), "-M", "dgl", "--script", str(script),
                                      "--dgl-arg", f"size={size}", "--dgl-arg", f"out={out}",
                                      "--mmap", "-t", "4", "-v"], cwd=home, env=env,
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
            if size >= 512 and max(buffer_sizes[1]) >= min(buffer_sizes[0]):
                raise SystemExit(f"FAIL: banded buffer not smaller at {size}")
        print("PASS: identical outputs and reduced large-image workspace")

if __name__ == "__main__":
    main()
