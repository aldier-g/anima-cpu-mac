#!/usr/bin/env python3
"""Prepare the unofficial Kirazuri v4 Turbo (4-step) GGUF using a bounded-memory merge.

Downloads are deliberately not automatic. See docs/kirazuri.md for the pinned inputs.
The original model is never modified. Requires NumPy and the Mac fork's sd-cli.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import struct
import subprocess
import tempfile
from pathlib import Path

import numpy as np

BASE_SHA = "4beecddce25245d94d4ec7dbd179cf06f334d4a97fd0a6b6435fe8aab3b875af"
LORA_SHA = "adc948c8117b44ce827099a259ce7830711481ffdc63707d128a84cbdc2ca362"
REFERENCE_SHA = "709fceeec6b4f0eb155330c83fd2539406e86c01e431407276a1f31095484782"
OUT_NAME = "kirazuri-v4-turbo4-q4km.gguf"
CANDIDATE_PREFIX = "model.diffusion_model.net."
COUNTS = {12: 386, 14: 124, 0: 169, 30: 6}  # Q4_K, Q6_K, F32, BF16


def sha256(path: Path) -> str:
    with path.open("rb") as f:
        h = hashlib.sha256()
        for block in iter(lambda: f.read(4 << 20), b""):
            h.update(block)
    return h.hexdigest()


def verify(path: Path, expected: str) -> None:
    if sha256(path) != expected:
        raise ValueError(f"SHA-256 mismatch: {path}")


def read_at(f, offset: int, size: int) -> bytes:
    f.seek(offset)
    data = f.read(size)
    if len(data) != size:
        raise ValueError("truncated tensor data")
    return data


def safe_header(f):
    n = struct.unpack("<Q", f.read(8))[0]
    if not 0 < n < 16 << 20:
        raise ValueError("invalid safetensors header size")
    header = json.loads(f.read(n))
    header.pop("__metadata__", None)
    return header, 8 + n


def tensor_layout(path: Path, *, prefix: str = "", counts: dict | None = None) -> dict:
    """Read only the GGUF header, not the multi-gigabyte tensors."""
    counts = COUNTS if counts is None else counts
    with path.open("rb") as f:
        def get(fmt): return struct.unpack("<" + fmt, f.read(struct.calcsize("<" + fmt)))[0]
        def string():
            size = get("Q")
            if size > 16 << 20: raise ValueError("oversized GGUF string")
            return f.read(size).decode()
        def skip(kind):
            if kind == 8: string()
            elif kind == 9:
                subtype, count = get("I"), get("Q")
                if count > 1_000_000: raise ValueError("oversized GGUF array")
                for _ in range(count): skip(subtype)
            else: get({0:"B",1:"b",2:"H",3:"h",4:"I",5:"i",6:"f",7:"?",10:"Q",11:"q",12:"d"}[kind])
        if f.read(4) != b"GGUF" or get("I") != 3: raise ValueError("expected GGUF v3")
        n, kv = get("Q"), get("Q")
        if n != sum(counts.values()) or kv > 1000: raise ValueError("unexpected checkpoint layout")
        for _ in range(kv): string(); skip(get("I"))
        tensors = {}
        for _ in range(n):
            key = string(); dims = get("I")
            if not 1 <= dims <= 4: raise ValueError("invalid tensor rank")
            shape = [get("Q") for _ in range(dims)][::-1]; typ = get("I"); get("Q")
            if prefix and not key.startswith(prefix): raise ValueError("unexpected GGUF tensor prefix")
            if not prefix and key.startswith(("net.", "model.diffusion_model.")): raise ValueError("unexpected reference tensor prefix")
            key = key.removeprefix(prefix)
            if key in tensors: raise ValueError("duplicate tensor")
            tensors[key] = (shape, typ)
        from collections import Counter
        if Counter(t for _, t in tensors.values()) != counts: raise ValueError("unexpected quantization profile")
        return tensors


def bf16_to_f32(data: bytes):
    return (np.frombuffer(data, dtype="<u2").astype("<u4") << 16).view("<f4")


def merge(base: Path, adapter: Path, dest: Path, reference: dict, *, adapter_count: int = 280) -> None:
    with base.open("rb") as b, adapter.open("rb") as l:
        tensors, bo = safe_header(b); loras, lo = safe_header(l)
        if len(tensors) != len(reference) or len(loras) != 3*adapter_count: raise ValueError("unexpected tensor count")
        names = {"lora_unet_" + k.removeprefix("net.").removesuffix(".weight").replace(".", "_"): k
                 for k in tensors if k.endswith(".weight")}
        if len(names) != sum(k.endswith(".weight") for k in tensors): raise ValueError("ambiguous adapter names")
        mapping, used = {}, set()
        for key, v in loras.items():
            if not key.endswith(".lora_down.weight"): continue
            stem = key.removesuffix(".lora_down.weight"); k = names[stem]
            up, alpha = stem + ".lora_up.weight", stem + ".alpha"
            d, u = v["shape"], loras[up]["shape"]
            if (len(d) != 2 or len(u) != 2 or tensors[k]["shape"] != [u[0], d[1]] or u[1] != d[0] or k in mapping or
                    reference[k.removeprefix("net.")][1] not in (12, 14) or
                    any(loras[i]["dtype"] != "BF16" for i in (key, up, alpha))):
                raise ValueError(f"invalid adapter: {stem}")
            mapping[k] = (key, up, alpha); used.update((key, up, alpha))
        if len(mapping) != adapter_count or used != set(loras): raise ValueError("incomplete adapter mapping")
        output, offset = {}, 0
        for k, v in tensors.items():
            shape, typ = reference[k.removeprefix("net.")]
            if v["dtype"] != "BF16" or v["shape"] != shape: raise ValueError(f"mismatched tensor: {k}")
            dtype = "F32" if k in mapping or typ == 0 else "BF16"
            size = math.prod(shape) * (4 if dtype == "F32" else 2)
            output[k] = {"dtype": dtype, "shape": shape, "data_offsets": [offset, offset + size]}; offset += size
        raw = json.dumps({"__metadata__":{"format":"pt"}, **output}, separators=(",", ":")).encode()
        raw += b" " * (-len(raw) % 8)
        with dest.open("xb") as o:
            o.write(struct.pack("<Q", len(raw))); o.write(raw)
            for i, (k, v) in enumerate(tensors.items()):
                a, z = v["data_offsets"]; loc, n = bo + a, z - a
                if n != math.prod(v["shape"]) * 2: raise ValueError(f"incorrect tensor size: {k}")
                if k in mapping:
                    def arr(key):
                        meta = loras[key]; aa, zz = meta["data_offsets"]
                        return bf16_to_f32(read_at(l, lo + aa, zz-aa)).reshape(meta["shape"])
                    d, u, alpha = map(arr, mapping[k])
                    if alpha.size != 1: raise ValueError(f"unexpected alpha shape: {k}")
                    scale = float(alpha.item()) / d.shape[0]
                    if scale != 2.0: raise ValueError(f"unexpected alpha/rank: {k}")
                    rows, cols = v["shape"]
                    for row in range(0, rows, 128):
                        end = min(row + 128, rows)
                        orig = bf16_to_f32(read_at(b, loc + row * cols * 2, (end-row)*cols*2)).reshape(end-row, cols)
                        orig += (u[row:end] @ d) * np.float32(scale)
                        if not np.isfinite(orig).all(): raise ValueError(f"non-finite merged tensor: {k}")
                        o.write(orig.astype("<f4", copy=False).tobytes())
                else:
                    for j in range(0, n, 4 << 20):
                        data = read_at(b, loc+j, min(4 << 20, n-j))
                        o.write(bf16_to_f32(data).tobytes() if output[k]["dtype"] == "F32" else data)
                if (i+1)%100 == 0: print(f"Merged {i+1}/{len(tensors)} tensors", flush=True)
        if dest.stat().st_size != 8 + len(raw) + offset: raise ValueError("incomplete merged model")


def quant_rules(reference: dict) -> str:
    groups = []
    for typ, name in ((14,"q6_K"), (0,"f32"), (30,"bf16")):
        keys = [re.escape(k) for k, (_, t) in reference.items() if t == typ]
        groups.append(r"(?:^|\.)(?:" + "|".join(keys) + ")$=" + name)
    return ",".join(groups)


def check_output(out: Path) -> None:
    if out.name != OUT_NAME or out.exists() or out.is_symlink():
        raise ValueError(f"Use a new {OUT_NAME} output path; existing files are never overwritten.")
    if not out.parent.is_dir(): raise ValueError("output directory does not exist")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("base", "turbo-lora", "reference", "sd-cli", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    out = args.output.absolute()
    try: check_output(out)
    except ValueError as exc: parser.error(str(exc))
    if not args.sd_cli.is_file() or not os.access(args.sd_cli, os.X_OK): parser.error("sd-cli must be an executable file")
    for path, digest in ((args.base,BASE_SHA),(args.turbo_lora,LORA_SHA),(args.reference,REFERENCE_SHA)):
        print(f"Verifying {path.name}", flush=True); verify(path,digest)
    reference = tensor_layout(args.reference)
    with tempfile.TemporaryDirectory(prefix=".kirazuri-", dir=out.parent) as tmp:
        tmp = Path(tmp); merged = tmp/"merged.safetensors"; candidate = tmp/OUT_NAME
        merge(args.base,args.turbo_lora,merged,reference)
        subprocess.run([str(args.sd_cli.resolve()),"-M","convert","--diffusion-model",str(merged),"--type","q4_K",
                        "--tensor-type-rules",quant_rules(reference),"--convert-name","-t","2","-o",str(candidate)],check=True)
        if tensor_layout(candidate, prefix=CANDIDATE_PREFIX) != reference: raise ValueError("converted checkpoint layout differs from reference")
        # Link atomically, without replacing an existing model or a symlink.
        os.link(candidate,out)
        print(f"Prepared {out} ({out.stat().st_size} bytes); SHA-256 {sha256(out)}",flush=True)

if __name__ == "__main__": main()
