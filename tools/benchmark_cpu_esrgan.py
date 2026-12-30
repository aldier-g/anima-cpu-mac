#!/usr/bin/env python3
"""Serial, same-binary CPU x4 comparison; outputs synthetic images only."""
import argparse
import hashlib
import json
import os
import platform
import re
import signal
import struct
import subprocess
import tempfile
import time
import zlib
from pathlib import Path

MODEL_SHA = "f872d837d3c90ed2e05227bed711af5671a6fd1c9f7d7e91c911a61f155e99da"
PNG = b"\x89PNG\r\n\x1a\n"
FLAG = "ANIMA_CPU_ESRGAN_BAND_MB"


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def fixture(path, w, h):
    # deterministic, no image, generation history, prompt or externally sourced asset required
    compressor = zlib.compressobj(6)
    with path.open("wb") as f:
        f.write(PNG + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)))
        for y in range(h):
            line = b"\0" + bytes(v for x in range(w) for v in ((x*3+y)%256,(y*3+x)%256,(x+y)%256))
            data = compressor.compress(line)
            if data:
                f.write(chunk(b"IDAT", data))
        f.write(chunk(b"IDAT", compressor.flush()) + chunk(b"IEND", b""))


def pixel_payload_sha(path, size):
    """Same IHDR and complete compressed pixel stream implies identical pixels.
    Ignore metadata and IDAT chunk boundaries. Different hash is NOT proof of
    different pixels; mark the case unverified and investigate before accepting.
    """
    h = hashlib.sha256()
    seen = False
    with path.open("rb") as f:
        if f.read(8) != PNG:
            raise ValueError("not PNG")
        first = True
        while True:
            hdr = f.read(8)
            if len(hdr) != 8:
                raise ValueError("truncated PNG")
            n, kind = struct.unpack(">I4s", hdr)
            if first and (kind != b"IHDR" or n != 13):
                raise ValueError("missing PNG header")
            crc = zlib.crc32(kind)
            left = n
            while left:
                part = f.read(min(left, 1<<20))
                if not part:
                    raise ValueError("truncated PNG chunk")
                if first:
                    w, height, depth, color, _, _, _ = struct.unpack(">IIBBBBB", part)
                    if (w,height) != size:
                        raise ValueError("incorrect dimensions")
                    if depth != 8 or color not in (2, 6):
                        raise ValueError("expected 8-bit truecolor RGB/RGBA PNG")
                if kind == b"tRNS":
                    raise ValueError("unexpected transparency metadata")
                crc = zlib.crc32(part, crc)
                if kind in {b"IHDR", b"IDAT"}:
                    h.update(part)
                left -= len(part)
            if f.read(4) != struct.pack(">I", crc):
                raise ValueError("bad PNG CRC")
            first = False
            seen |= kind == b"IDAT"
            if kind == b"IEND":
                if n or not seen or f.read(1):
                    raise ValueError("invalid PNG end")
                return h.hexdigest()


def meminfo():
    return {k:int(v) for k,v in re.findall(r"^(\w+):\s+(\d+)\s+kB", Path("/proc/meminfo").read_text(), re.M)}


def cgroup_remaining():
    # cgroup v2, including a parent limit when readable.
    try:
        rel = next(line.split(":",2)[2] for line in Path("/proc/self/cgroup").read_text().splitlines() if line.startswith("0::"))
        base = Path("/sys/fs/cgroup")
        p = base / rel.lstrip("/")
        remaining = []
        for d in (p,*p.parents):
            if d != base and base not in d.parents:
                break
            try:
                limit = (d/"memory.max").read_text().strip()
                if limit != "max":
                    remaining.append(max(0,int(limit)-int((d/"memory.current").read_text()))//1024)
            except (OSError,ValueError):
                pass
        return min(remaining, default=None)
    except (OSError, StopIteration, ValueError):
        return None


def available():
    host = meminfo().get("MemAvailable",0)
    group = cgroup_remaining()
    return min(host,group) if group is not None else host


def memory_snapshot():
    info = meminfo()
    return {"mem_available_mib": round(info.get("MemAvailable", 0)/1024, 2),
            "swap_used_mib": round((info.get("SwapTotal", 0)-info.get("SwapFree", 0))/1024, 2)}


def run(cli, model, source, out, log, mode, tile, threads, timeout, expect_fallback=False):
    env = {**os.environ, FLAG:str(mode)}
    cmd = [str(cli),"-M","upscale","-i",str(source),"--upscale-model",str(model),
           "--backend","CPU","--upscale-tile-size",str(tile),"-t",str(threads),"-v","-o",str(out)]
    start = time.monotonic()
    peak_anon = peak_sampled_rss = 0
    min_avail = available()
    before = memory_snapshot()
    with log.open("wb") as f:
        p = subprocess.Popen(cmd,env=env,stdout=f,stderr=subprocess.STDOUT,start_new_session=True)
        try:
            while True:
                pid,status,usage = os.wait4(p.pid,os.WNOHANG)
                if pid:
                    p.returncode = os.waitstatus_to_exitcode(status)
                    break
                try:
                    stats = Path(f"/proc/{p.pid}/status").read_text()
                    values = {k:int(v) for k,v in re.findall(r"^(RssAnon|VmRSS):\s+(\d+)\s+kB",stats,re.M)}
                    peak_anon=max(peak_anon,values.get("RssAnon",0))
                    peak_sampled_rss=max(peak_sampled_rss,values.get("VmRSS",0))
                except (OSError, ValueError):
                    pass
                min_avail=min(min_avail,available())
                if time.monotonic()-start > timeout or min_avail < 128*1024:
                    raise RuntimeError("timeout or available RAM below 128 MiB; stopped the experiment process only")
                time.sleep(.25)
        except BaseException:
            if p.returncode is None:
                try:
                    os.killpg(p.pid,signal.SIGTERM)
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(p.pid,signal.SIGKILL)
                    p.wait()
                except ProcessLookupError:
                    p.wait()
            raise
    data=log.read_text(errors="replace")
    if p.returncode:
        raise RuntimeError(f"CLI failed (exit {p.returncode}); see isolated local log")
    bands="ESRGAN CPU final stage:" in data
    if bands != (bool(mode) and not expect_fallback):
        raise RuntimeError(f"unexpected band selection: flag={mode}; see log")
    works=[float(x) for x in re.findall(r"esrgan compute buffer size:\s*([\d.]+)\s*MB\(RAM\)",data)]
    if not works:
        raise RuntimeError("missing ESRGAN workspace measurement; see log")
    return {"seconds":round(time.monotonic()-start,2),"max_rss_mib":round(usage.ru_maxrss/1024,2),
            "sampled_anon_peak_mib":round(peak_anon/1024,2),"sampled_rss_peak_mib":round(peak_sampled_rss/1024,2),
            "min_available_mib":round(min_avail/1024,2),"workspace_mib":max(works) if works else None,
            "banded":bands,"memory_before":before,"memory_after":memory_snapshot()}


def self_test():
    with tempfile.TemporaryDirectory() as d:
        a=Path(d)/"a.png"; b=Path(d)/"b.png"
        fixture(a,17,19)
        raw=a.read_bytes()
        b.write_bytes(raw[:33]+chunk(b"tEXt",b"note\0sample")+raw[33:])
        assert pixel_payload_sha(a,(17,19))==pixel_payload_sha(b,(17,19))
        b.write_bytes(raw[:33]+chunk(b"tRNS",b"\0"*6)+raw[33:])
        try:
            pixel_payload_sha(b,(17,19))
        except ValueError:
            pass
        else:
            raise AssertionError("unexpected transparency accepted")
        b.write_bytes(raw[:-12])
        try:
            pixel_payload_sha(b,(17,19))
        except ValueError:
            pass
        else:
            raise AssertionError("truncated PNG accepted")
    print("fixture and metadata-independent exact payload checks passed")


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--self-test",action="store_true")
    ap.add_argument("--cli",type=Path)
    ap.add_argument("--model",type=Path)
    ap.add_argument("--size",choices=["16x16","97x113","512x512","513x519","832x1216"],default="512x512")
    ap.add_argument("--tile",choices=[128,192],type=int,default=128)
    ap.add_argument("--band-mb",choices=[64,128],type=int,default=128)
    ap.add_argument("--expect-fallback",action="store_true",help="Require unchanged unbanded path even when opt-in is set")
    ap.add_argument("--threads",type=int,choices=[1,2,4],default=2)
    ap.add_argument("--timeout",type=int,default=1800)
    ap.add_argument("--min-start-mib",type=int,default=800,help="Benchmark-only gate; 0 uses the 128 MiB safety floor for tile 128")
    args=ap.parse_args()
    if args.self_test:
        self_test();return
    if platform.system()!="Linux" or platform.machine()!="x86_64":
        ap.error("Linux x86_64 only (self-test is portable)")
    if not args.cli or not args.model:
        ap.error("--cli and --model required")
    cli=args.cli.resolve();model=args.model.resolve()
    if sha(model)!=MODEL_SHA:
        ap.error("unexpected model SHA-256; use the exact trusted RealESRGAN anime x4 6B model")
    if args.min_start_mib<0 or (args.tile==192 and args.min_start_mib<1400):
        ap.error("unsafe start threshold for the chosen tile")
    start_threshold = max(128,args.min_start_mib)*1024
    if available()<start_threshold:
        ap.error("insufficient available memory; no benchmark started")
    size=tuple(map(int,args.size.split("x")))
    folder=Path(tempfile.mkdtemp(prefix="anima-x86-esrgan-bench-"))
    source=folder/"fixture.png";fixture(source,*size)
    cpuinfo=Path("/proc/cpuinfo").read_text()
    cpu=re.search(r"^model name\s*:\s*(.+)$",cpuinfo,re.M)
    flags=re.search(r"^flags\s*:\s*(.+)$",cpuinfo,re.M)
    fset=set(flags.group(1).split()) if flags else set()
    report={"cpu":cpu.group(1) if cpu else "unknown","flags":sorted(fset & {"avx","avx2","avx512f","avx512_vnni","avx512_bf16","avx_vnni","f16c","fma"}),
            "threads":args.threads,"tile":args.tile,"band_mb":args.band_mb,"min_start_mib":args.min_start_mib,"expect_fallback":args.expect_fallback,"input":args.size,
            "output":f"{size[0]*4}x{size[1]*4}","cli_sha256":sha(cli),"model_sha256":MODEL_SHA,"runs":[]}
    print("Isolated results:",folder,flush=True)
    try:
        for i, mode in enumerate([0,args.band_mb,args.band_mb,0]):
            if available()<start_threshold:
                raise RuntimeError("remaining RAM below start threshold; stop rather than force OOM")
            out=folder/f"{i}.png";log=folder/f"{i}.log"
            r=run(cli,model,source,out,log,mode,args.tile,args.threads,args.timeout,args.expect_fallback)
            r["mode"]=mode;r["pixel_payload_sha256"]=pixel_payload_sha(out,(size[0]*4,size[1]*4))
            report["runs"].append(r);print(json.dumps(r),flush=True)
        report["exact_payload"]=len({r["pixel_payload_sha256"] for r in report["runs"]})==1
    except Exception as e:
        report["error"]=str(e)
    finally:
        (folder/"report.json").write_text(json.dumps(report,indent=2)+"\n")
        print(json.dumps(report,indent=2),flush=True)
    if report.get("error") or not report.get("exact_payload"):
        raise SystemExit(1)


if __name__=="__main__":
    main()
