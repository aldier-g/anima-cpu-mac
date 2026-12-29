#!/usr/bin/env python3
"""Measure Anima's opt-in single-frame Metal TAE stem reuse."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import zlib

from test_metal_tae_hires import ENCODE


def pattern(path):
    # Deliberately sharp and varied RGB values; no external asset.
    w, h = 127, 173
    rows = bytearray()
    for y in range(h):
        rows.append(0)
        for x in range(w):
            rows.extend(((x * 71 + y * 37) & 255, (x * y * 17) & 255,
                         255 if (x // 5 + y // 7) % 2 else 0))
    def chunk(kind, data):
        return struct.pack(">I",len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind+data) & 0xffffffff)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR",struct.pack(">IIBBBBB",w,h,8,2,0,0,0))
                     + chunk(b"IDAT",zlib.compress(rows)) + chunk(b"IEND",b""))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", default=os.environ.get("ANIMA_HOME","~/anima"))
    parser.add_argument("--binary")
    parser.add_argument("--image", default=str(Path(__file__).resolve().parents[1]/"docs/images/macos_profile_832x1216.jpg"))
    parser.add_argument("--size",nargs="+",default=["256x256","512x512","528x768","832x1216","1024x1536","1248x1824","1824x1248","1824x512"])
    parser.add_argument("--budget",type=int,choices=[64,128,512],default=64)
    parser.add_argument("--threads",type=int,default=2)
    parser.add_argument("--pattern",action="store_true")
    parser.add_argument("--cropped",action="store_true")
    parser.add_argument("--cpu",action="store_true")
    parser.add_argument("--unbanded",action="store_true")
    parser.add_argument("--pair-only",action="store_true")
    parser.add_argument("--log-dir",type=Path,default=None)
    args=parser.parse_args()
    if args.log_dir:
        args.log_dir.mkdir(parents=True,exist_ok=True)
    home=Path(args.home).expanduser().resolve()
    cli=Path(args.binary).expanduser().resolve() if args.binary else home/"bin-lowmem/sd-cli"
    image=Path(args.image).expanduser().resolve()
    with tempfile.TemporaryDirectory(prefix="anima-tae-stem-") as temp:
        root=Path(temp)
        if args.pattern:
            image=root/"pattern.png";pattern(image)
        if not image.is_file():
            parser.error("missing image")
        script=root/"encode.dgl"
        body=ENCODE.replace('backend = "MTL0"', 'backend = "CPU"') if args.cpu else ENCODE
        if args.cropped:
            body=body.replace('size = [width, height]', 'size = [width + 16, height + 16]',1).replace(
                '    rng = make_rng', '    cropped = tensor::crop(pixels, axes = [0, 1], start = [8, 8], size = [width, height])\n    rng = make_rng',1).replace('vae_encode(vae, pixels,','vae_encode(vae, cropped,')
        script.write_text(body)
        for size in args.size:
            m=re.fullmatch(r"(\d+)x(\d+)",size)
            if not m: parser.error("use WIDTHxHEIGHT")
            w,h=map(int,m.groups())
            if min(w,h)<64 or max(w,h)>1824 or w%16 or h%16 or w*h>1248*1824:
                parser.error("dimensions must be multiples of 16, 64..1824, area <=1248x1824")
            if (args.cpu or args.unbanded or args.budget==512) and w*h>512*512:
                parser.error("fallback / 512 MiB budget checks are restricted to <=512x512 area")
            selected=not args.cpu and not args.unbanded and w*h>=512*512
            hashes=[]; results={0:[],1:[]}
            for i, mode in enumerate((0,1) if args.pair_only else (0,1,1,0)):
                out=root/f"{size}-{i}.npy"
                env=dict(os.environ,ANIMA_METAL_TAE_ENCODE_BANDS="0" if args.unbanded else "1",
                         ANIMA_METAL_TAE_STEM_ONCE=str(mode),SD_TAE_BAND_MB=str(args.budget),
                         ANIMA_METAL_WIDE_MM="0",ANIMA_METAL_WIDE_MM_TAIL="0",ANIMA_METAL_FA_Q16="0")
                cmd=["/usr/bin/time","-l","-p",str(cli),"-M","dgl","--script",str(script),
                     "--dgl-arg",f"width={w}","--dgl-arg",f"height={h}","--dgl-arg",f"out={out}",
                     "--dgl-arg",f"source={image}","--mmap","-t",str(args.threads),"-v"]
                run=subprocess.run(cmd,cwd=home,env=env,check=False,timeout=180,stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT,text=True)
                if args.log_dir:
                    (args.log_dir/f"{size}-{i}-{mode}.log").write_text(run.stdout)
                if run.returncode:
                    raise RuntimeError(f"encoder failed at {size} mode={mode}: {run.stdout[-4000:]}")
                used="Anima Metal TAE encoder stem-once enabled" in run.stdout
                if used!=(selected and bool(mode)):
                    raise RuntimeError(f"unexpected stem selection {size} {mode}\n{run.stdout}")
                timing=re.search(r"vae_encode completed in ([0-9.]+) (ms|s)",run.stdout)
                buffer=re.search(r"taehv compute buffer size: ([0-9.]+) MB\(VRAM\) on MTL0",run.stdout)
                peak=re.search(r"(\d+)\s+peak memory footprint",run.stdout)
                cpu_buffer=re.search(r"taehv compute buffer size: ([0-9.]+) MB\(RAM\) on CPU",run.stdout)
                if not timing or (not args.cpu and not buffer):
                    raise RuntimeError(f"missing diagnostics\n{run.stdout}")
                seconds=float(timing[1])/(1000 if timing[2]=="ms" else 1)
                workspace=float(buffer[1]) if buffer else 0
                physical=int(peak[1])/1048576 if peak else 0
                results[mode].append((seconds,workspace,physical))
                hashes.append(hashlib.sha256(out.read_bytes()).hexdigest())
                out.unlink()
                print(f"{size} mode={mode} selected={used} seconds={seconds:.4f} workspace_MiB={workspace:.2f} CPU_MiB={cpu_buffer[1] if cpu_buffer else 'unknown'} process_footprint_MiB={physical:.1f} sha={hashes[-1]}",flush=True)
            if len(set(hashes))!=1:
                raise SystemExit(f"FAIL: raw F32 latent differs at {size}")
            mean=lambda a:sum(a)/len(a)
            print(f"PASS {size}: exact, encode_seconds {mean([x[0] for x in results[0]]):.4f} -> {mean([x[0] for x in results[1]]):.4f}, workspace_MiB {results[0][0][1]:.2f} -> {results[1][0][1]:.2f}",flush=True)


if __name__=="__main__":
    main()
