#!/usr/bin/env python3
"""Test Anima Metal TAE encoding and decoding, including the 1.5x refine size."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile

ENCODE = '''
# version: 0.0.0
var {
    source = "input.jpg"
    out = "latent.npy"
    width = 832
    height = 1216
}
fn main() {
    vae = load_tae("taew.safetensors", family = "anima", backend = "MTL0", decode_only = false, conv_direct_mode = "off")
    image = image::load(source, channels = 3)
    pixels = image::to_f32(tensor::interpolate(image, size = [width, height], axes = [1, 2], mode = "lanczos", antialias = true))
    rng = make_rng("cpu", seed = 42)
    return tensor::save(out, vae_encode(vae, pixels, rng = rng, posterior = "mode"))
}
'''
DECODE = '''
# version: 0.0.0
var {
    out = "image.npy"
    width = 832
    height = 1216
}
fn main() {
    vae = load_tae("taew.safetensors", family = "anima", backend = "MTL0", decode_only = true, conv_direct_mode = "off")
    rng = make_rng("cpu", seed = 42)
    latent = tensor::randn_like(tensor::zeros(latent_shape(vae, width = width, height = height)), rng = rng)
    return tensor::save(out, vae_decode(vae, latent, dtype = "f32"))
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", default=os.environ.get("ANIMA_HOME", "~/anima"))
    parser.add_argument("--binary")
    parser.add_argument("--image", default=str(Path(__file__).resolve().parents[1] / "docs/images/macos_profile_832x1216.jpg"))
    parser.add_argument("--size", nargs="+", default=["512x512", "528x768", "832x1216", "1024x1536", "1248x1824"])
    parser.add_argument("--threads", type=int, default=2)
    args = parser.parse_args()
    home = Path(args.home).expanduser().resolve()
    cli = Path(args.binary).expanduser().resolve() if args.binary else home / "bin-lowmem/sd-cli"
    image = Path(args.image).expanduser().resolve()
    if not image.is_file():
        parser.error("missing input image")
    with tempfile.TemporaryDirectory(prefix="anima-tae-hires-") as temp:
        root = Path(temp)
        for stage, script in (("encode", ENCODE), ("decode", DECODE)):
            (root / f"{stage}.dgl").write_text(script)
        for size in args.size:
            match = re.fullmatch(r"(\d+)x(\d+)", size)
            if not match:
                parser.error("use WIDTHxHEIGHT")
            width, height = map(int, match.groups())
            if min(width, height) < 64 or max(width, height) > 1824 or width % 16 or height % 16 or width * height > 1248 * 1824:
                parser.error("dimensions must be multiples of 16, 64..1824, area <=1248x1824")
            # A monolithic reference beyond this limit could allocate ~5 GiB
            # on the 8 GiB test Mac. Compare two guarded budgets instead.
            large = width * height > 1024 * 1536
            modes = [(1, 64), (1, 128)] if large else [(0, 64), (1, 64)]
            for stage in ("encode", "decode"):
                hashes, buffers = [], []
                for mode, budget in modes:
                    out = root / f"{size}-{stage}-{mode}-{budget}.npy"
                    env = dict(os.environ, ANIMA_METAL_TAE_ENCODE_BANDS=str(mode), ANIMA_METAL_TAE_BANDS=str(mode),
                               SD_TAE_BAND_MB=str(budget), ANIMA_METAL_WIDE_MM="0")
                    cmd = [str(cli), "-M", "dgl", "--script", str(root / f"{stage}.dgl"), "--dgl-arg", f"width={width}",
                           "--dgl-arg", f"height={height}", "--dgl-arg", f"out={out}", "--mmap", "-t", str(args.threads), "-v"]
                    if stage == "encode":
                        cmd += ["--dgl-arg", f"source={image}"]
                    run = subprocess.run(cmd, cwd=home, env=env, check=True, timeout=180, stdout=subprocess.PIPE,
                                         stderr=subprocess.STDOUT, text=True)
                    m = re.search(r"taehv compute buffer size: ([0-9.]+) MB\(VRAM\) on MTL0", run.stdout)
                    t = re.search(rf"vae_{stage} completed in ([0-9.]+) (ms|s)", run.stdout)
                    if not m or not t:
                        raise RuntimeError("expected Metal buffer and timing diagnostics")
                    buffers.append(float(m[1]))
                    hashes.append(hashlib.sha256(out.read_bytes()).hexdigest())
                    print(f"{size} {stage} mode={mode} budget={budget} buffer={m[1]} MiB time={t[1]} {t[2]} hash={hashes[-1]}")
                    out.unlink()
                if hashes[0] != hashes[1]:
                    raise SystemExit(f"FAIL: differing {stage} output at {size}")
                if not large and width * height >= 512 * 512 and buffers[1] >= buffers[0]:
                    raise SystemExit(f"FAIL: banded {stage} workspace not lower at {size}")
                print(f"PASS: {stage} at {size} exact ({'two guarded budgets' if large else 'ordinary vs banded'})")


if __name__ == "__main__":
    main()
