#!/usr/bin/env python3
"""Compare two successive, synthetic Anima prompts with scoped Metal mappings."""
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
    out1 = "out1.npy"
    out2 = "out2.npy"
}
fn gen(model, text, vae, prompt, seed) {
    base = tensor::zeros(latent_shape(vae, width = 256, height = 256))
    positive = encode_prompt(text, prompt, width = 256, height = 256)
    negative = encode_prompt(text, "", width = 256, height = 256)
    pos = predictor(model, positive)
    neg = predictor(model, negative)
    guided = cfg(pos, neg, scale = 1.0)
    sigmas = make_sigmas(guided, latent = base, steps = 2, scheduler = "beta")
    rng = make_rng("cpu", seed = seed)
    start = add_noise(guided, base, tensor::randn_like(base, rng = rng), sigma = sigmas[0])
    return sample(start, sigmas, predict = guided, method = "euler", rng = rng)
}
fn main() {
    model = load_dit("anima-q4.gguf", family = "anima", backend = "MTL0")
    text = load_text_encoder("qwen3-q4.gguf", family = "anima", backend = "MTL0")
    vae = load_tae("taew.safetensors", family = "anima", backend = "MTL0", decode_only = true)
    a = gen(model, text, vae, "a small orange cat under a tree", 123)
    tensor::save(out1, a)
    b = gen(model, text, vae, "a white rabbit in a sunny garden", 456)
    return tensor::save(out2, b)
}
'''

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", default=os.environ.get("ANIMA_HOME", "~/anima"))
    parser.add_argument("--binary", help="optional native sd-cli path")
    args = parser.parse_args()
    home = Path(args.home).expanduser().resolve()
    cli = Path(args.binary).expanduser().resolve() if args.binary else home / "bin-lowmem/sd-cli"
    with tempfile.TemporaryDirectory(prefix="anima-phase-mmap-") as temp:
        root = Path(temp)
        script = root / "reload.dgl"
        script.write_text(SCRIPT)
        hashes = {}
        for mode in (0, 1):
            paths = [root / f"{mode}-{i}.npy" for i in (1, 2)]
            env = dict(os.environ, ANIMA_METAL_PHASE_MMAP=str(mode),
                       ANIMA_METAL_WIDE_MM="0", ANIMA_METAL_TAE_BANDS="1")
            run = subprocess.run([str(cli), "-M", "dgl", "--script", str(script),
                                  "--dgl-arg", f"out1={paths[0]}", "--dgl-arg", f"out2={paths[1]}",
                                  "--mmap", "--attn-type", "flash", "--backend", "MTL0", "-t", "4", "-v"],
                                 cwd=home, env=env, check=True, stdout=subprocess.PIPE,
                                 stderr=subprocess.STDOUT, text=True)
            releases = [float(m) for m in re.findall(r"Anima Metal once weights released ([0-9.]+) MiB", run.stdout)]
            hashes[mode] = [hashlib.sha256(path.read_bytes()).hexdigest() for path in paths]
            print(f"mode={mode} releases={releases} hashes={hashes[mode]}")
            if mode == 1 and (len(releases) < 2 or releases[0] < 200 or releases[1] < 70):
                raise SystemExit("FAIL: expected initial and repeated-prompt releases for the pinned Q4 model")
        if hashes[0] != hashes[1]:
            raise SystemExit("FAIL: successive latent outputs differ")
        print("PASS: two successive prompt outputs match; phase weights released and reloaded")

if __name__ == "__main__":
    main()
