#!/usr/bin/env python3
"""Compare tiny VAE results on CPU and Metal with a synthetic, seeded latent."""
import argparse
import array
import ast
import math
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

SCRIPT = '''
# version: 0.0.0
var {
    out = "out.npy"
    dev = "cpu"
    size = 512
}
fn main() {
    vae = load_tae("taew.safetensors", family = "anima", backend = dev, decode_only = true)
    rng = make_rng("cpu", seed = 12345)
    latent = tensor::randn_like(tensor::zeros(latent_shape(vae, width = size, height = size)), rng = rng)
    image = vae_decode(vae, latent, dtype = "f32")
    return tensor::save(out, image)
}
'''

def read_f32(path):
    data = path.read_bytes()
    if data[:6] != b"\x93NUMPY" or tuple(data[6:8]) != (1, 0):
        raise ValueError("expected NPY v1")
    n = struct.unpack_from("<H", data, 8)[0]
    header = ast.literal_eval(data[10:10+n].decode("ascii"))
    if header["descr"] != "<f4" or header["fortran_order"]:
        raise ValueError("expected contiguous little-endian float32")
    values = array.array("f")
    values.frombytes(data[10+n:])
    if sys.byteorder != "little":
        values.byteswap()
    if len(values) != math.prod(header["shape"]) or not all(map(math.isfinite, values)):
        raise ValueError("invalid tensor")
    return header["shape"], values

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", default=os.environ.get("ANIMA_HOME", "~/anima"))
    parser.add_argument("--size", type=int, default=512)
    parser.add_argument("--metal-device", default="MTL0")
    args = parser.parse_args()
    if args.size < 64 or args.size % 16 or args.size > 1024:
        parser.error("size must be a multiple of 16 between 64 and 1024")
    home = Path(args.home).expanduser().resolve()
    binary = home / "bin-lowmem/sd-cli"
    with tempfile.TemporaryDirectory(prefix="anima-vae-check-") as tmp:
        root = Path(tmp)
        script = root / "decode.dgl"
        script.write_text(SCRIPT)
        for label, dev in [("cpu", "cpu"), ("metal", args.metal_device)]:
            subprocess.run([str(binary), "-M", "dgl", "--script", str(script),
                            "--dgl-arg", f"size={args.size}", "--dgl-arg", f"dev={dev}",
                            "--dgl-arg", f"out={root / (label + '.npy')}",
                            "--mmap", "-t", "4"], cwd=home, check=True)
        cpu_shape, cpu = read_f32(root / "cpu.npy")
        metal_shape, metal = read_f32(root / "metal.npy")
        if cpu_shape != metal_shape:
            raise ValueError(f"shape mismatch: {cpu_shape} != {metal_shape}")
        mae = sum(abs(x-y) for x, y in zip(cpu, metal)) / len(cpu)
        print(f"Resolution: {args.size}x{args.size}; CPU–Metal MAE {mae:.8f}")
        if mae > 0.001:
            raise SystemExit("FAIL: Metal VAE output differs unexpectedly")
        print("PASS")

if __name__ == "__main__":
    main()
