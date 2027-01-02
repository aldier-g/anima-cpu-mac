"""Runs sd-server, the drawing engine, only while there is something to draw, and talks to it over a private socket.

sd-server keeps the model loaded between pictures, which sd-cli cannot. It is started for the first picture, restarted
when a setting it only reads at start changes or install.sh has put another release in place, and stopped after a while
without work so that the memory is free again.
"""
from __future__ import annotations

import asyncio
import ctypes
import functools
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from collections import deque
from pathlib import Path

from .config import APPLE_SILICON, Config, METAL_PROFILE_MODELS
from . import darwin
from .httpd import log

_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
try:
    _prctl = ctypes.CDLL(None, use_errno=True).prctl
except (OSError, AttributeError, TypeError):
    _prctl = None


class EngineError(Exception):
    """A drawing failed; the message is for the user."""


class Cancelled(Exception):
    pass


LOOK = 0.12  # seconds between two looks at how far the engine is
CRASHED = "エンジンが途中で終了しました(メモリ不足の可能性があります)"


def child_setup(nice: int, idle: bool = False):
    """What a child process does before it starts: die with the server, and give way to other programs."""
    if os.name == "nt":  # Windows does not support preexec_fn.
        return None

    if sys.platform == "darwin":
        return None

    def setup():
        if _prctl:
            _prctl(1, signal.SIGTERM)  # PR_SET_PDEATHSIG
        if nice:
            os.nice(nice)
        if idle and hasattr(os, "SCHED_IDLE"):
            try:
                os.sched_setscheduler(0, os.SCHED_IDLE, os.sched_param(0))
            except OSError:
                pass
    return setup


def child_command(command, nice: int = 0) -> tuple:
    """On Darwin, set nice without unsafe post-fork Python hooks."""
    return ("/usr/bin/nice", "-n", str(nice), *command) if sys.platform == "darwin" and nice else tuple(command)


def mem_available() -> int:
    if sys.platform == "darwin":
        return darwin.available_memory()
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) << 10
    except (OSError, ValueError, IndexError):
        pass
    return 0


@functools.lru_cache(maxsize=1)
def verified_metal_host() -> bool:
    """Default to the measured profile only on the tested A18 Pro, 8 GiB host."""
    try:
        brand = subprocess.check_output(
            ["/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"], text=True, timeout=2, stderr=subprocess.DEVNULL).strip()
        memory = subprocess.check_output(
            ["/usr/sbin/sysctl", "-n", "hw.memsize"], text=True, timeout=2, stderr=subprocess.DEVNULL).strip()
        return brand == "Apple A18 Pro" and memory == str(8 << 30)
    except (OSError, subprocess.SubprocessError):
        return False


def metal_profile(snapref: bool, tiny_metal: bool, model: str) -> dict:
    """Resolve experimental flags at engine startup; explicit overrides win."""
    if not APPLE_SILICON or model not in METAL_PROFILE_MODELS:
        return {}
    profile = os.environ.get("ANIMA_METAL_PROFILE")
    if not (profile == "auto" or (profile is None and verified_metal_host())):
        return {}
    fast_auto = "auto" if tiny_metal and not snapref and verified_metal_host() else "0"
    defaults = {
        "ANIMA_METAL_FA_Q16": fast_auto,
        "ANIMA_METAL_WIDE_MM_TAIL": fast_auto,
        "ANIMA_METAL_TAE_BANDS": "1" if tiny_metal else "0",
        "ANIMA_METAL_TAE_ENCODE_BANDS": "1" if tiny_metal else "0",
        "ANIMA_METAL_WIDE_MM": "0" if snapref else "1",
        "ANIMA_METAL_PHASE_MMAP": "0" if snapref else "1",
    }
    return {name: os.environ.get(name, value) for name, value in defaults.items()}


class Engine:
    def __init__(self, config: Config, on_change):
        self.config, self.on_change = config, on_change
        self.state = "off"  # off, starting, ready, busy
        self.proc: asyncio.subprocess.Process | None = None
        self.key = None
        self._dir: Path | None = None
        self.lines: deque[str] = deque(maxlen=300)
        self._reader = None
        self._idle = None
        self._idle_epoch = 0
        self._stop_epoch = 0
        self._lifecycle = None
        self.since = 0.0

    @property
    def dir(self) -> Path:
        """For the socket and for pictures on their way: private (0700), so that nobody else reaches the engine."""
        if not self._dir or not self._dir.is_dir() or self._dir.is_symlink():
            # Keep Unix socket paths short on macOS (sun_path is 104 bytes);
            # recreate a fresh private directory if an idle temp dir vanished.
            self._dir = Path(tempfile.mkdtemp(prefix="anima-webui-", dir="/tmp" if sys.platform == "darwin" else None))
        return self._dir

    @property
    def socket(self) -> str:
        return str(self.dir / "engine.sock")

    def status(self) -> dict:
        return {"state": self.state, "pid": self.proc.pid if self.proc else None}

    def _set(self, state: str) -> None:
        if state != self.state:
            self.state = state
            self.on_change()

    # --- process ---
    def _lock(self):
        # Python 3.9 binds locks to the event loop at construction.
        if self._lifecycle is None:
            self._lifecycle = asyncio.Lock()
        return self._lifecycle

    def _key(self, snapref: tuple | None) -> tuple:
        c = self.config
        env = {"SD_SNAPREF_CACHE": str(c.refs / "cache")}
        if not c["lowmem"]:
            env["SD_ANIMA_LOWMEM"] = "0"
        if c["ram_mb"]:
            env["SD_ANIMA_RAM_MB"] = str(c["ram_mb"])
        if not c["bf16"]:
            env["SD_FA_BF16"] = "0"
        if not c["trim_text"]:
            env["SD_ANIMA_TRIM_TEXT"] = "0"
        args = ["--diffusion-model", c["model"], "--llm", "qwen3-q4.gguf", "--vae", "vae.safetensors",
                "--lora-model-dir", "loras", "--mmap", "--attn-type", "flash"]
        # Aligned mmap weights allow the tiny VAE to decode correctly on Metal.
        # Keep the full VAE's prior CPU path (higher memory use) and a fallback.
        if APPLE_SILICON:
            tiny_metal = c["decoder"] == "tae" and os.environ.get("ANIMA_VAE_CPU") != "1"
            if not tiny_metal:
                args += ["--backend", "vae=cpu"]
            env.update(metal_profile(bool(snapref), tiny_metal, c["model"]))
        if c["decoder"] == "tae":
            args += ["--taesd", "taew.safetensors"]
        if c["threads"]:
            args += ["-t", str(c["threads"])]
        if snapref:
            strength, mode, mp = snapref
            args += ["--snapref", c.snapref.name, "--snapref-strength", str(strength), "--snapref-mode", mode,
                     "--snapref-mp", str(mp)]
        return tuple(args), tuple(sorted(env.items())), c["nice"], c.release

    async def ensure(self, snapref: tuple | None) -> None:
        """Have an engine running with the settings of the next picture."""
        self.hold()
        epoch = self._stop_epoch
        async with self._lock():
            await self._ensure(snapref, epoch)

    async def _ensure(self, snapref: tuple | None, epoch: int) -> None:
        if epoch != self._stop_epoch:
            raise Cancelled
        key = self._key(snapref)
        socket_ready = (sys.platform != "darwin" or
                        (self._dir and self._dir.is_dir() and not self._dir.is_symlink() and Path(self.socket).exists()))
        if self.proc and self.proc.returncode is None and self.key == key and socket_ready:
            return
        await self._stop()
        if epoch != self._stop_epoch:
            raise Cancelled
        self._set("starting")
        (self.config.refs / "cache").mkdir(parents=True, exist_ok=True)
        args, env, nice, _ = key
        self.lines.clear()
        self.key = key
        command = (str(self.config.bin / "sd-server"), "--listen-ip", self.socket, "--output-dir", str(self.dir),
                   "--dgl-dir", str(self.dir), "--no-media-view", "--completed-ttl-seconds", "60", *args)
        guarded = sys.platform == "darwin"
        if guarded:
            command = (sys.executable, str(Path(__file__).with_name("engine_guard.py")), str(nice), *command)
        try:
            proc = self.proc = await asyncio.create_subprocess_exec(
                *command, cwd=self.config.home, env={**os.environ, **dict(env)},
                stdin=asyncio.subprocess.PIPE if guarded else asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                preexec_fn=child_setup(nice), start_new_session=guarded)
        except OSError:
            self.key = None
            self._set("off")
            raise
        self.since = time.time()
        self._reader = asyncio.ensure_future(self._read(proc))
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            if epoch != self._stop_epoch:
                await self._stop()
                raise Cancelled
            if self.proc is not proc or proc.returncode is not None:
                break
            if os.path.exists(self.socket):
                try:
                    if (await asyncio.wait_for(self.call("GET", "/sdcpp/v1/models/status"), 0.5))[0] == 200:
                        if epoch == self._stop_epoch:
                            self._set("ready")
                            return
                except (OSError, EngineError, asyncio.TimeoutError):
                    pass
            await asyncio.sleep(0.03)
        reason = self.reason("エンジンを起動できませんでした")
        await self._stop()
        raise EngineError(reason)

    async def _read(self, proc) -> None:
        """Keep the last lines of the log; the engine redraws its progress bar with carriage returns."""
        pending = b""
        while True:
            chunk = await proc.stdout.read(8192)
            if not chunk:
                break
            *done, pending = (pending + chunk).replace(b"\r", b"\n").split(b"\n")
            for raw in done:
                line = _ANSI.sub("", raw.decode("utf-8", "replace")).strip()
                if proc is self.proc and line and not line.startswith("|"):
                    self.lines.append(line)
            pending = pending[-4096:]
        code = await proc.wait()
        if proc is self.proc:  # it went away by itself
            log(f"engine: exited with {code}")
            self.proc = None
            self._set("off")

    def reason(self, fallback: str) -> str:
        errors = [re.sub(r"^\[E\]\s*|\s*--- [\w.]+:\d+$", "", ln) for ln in self.lines if ln.startswith("[E]")]
        return errors[-1] if errors else fallback

    async def stop(self) -> None:
        # Interrupt an in-flight start before waiting for the lifecycle lock.
        self._stop_epoch += 1
        self.hold()
        async with self._lock():
            await self._stop()

    async def _stop(self) -> None:
        self.hold()
        proc, self.proc, self.key = self.proc, None, None
        if proc and proc.returncode is None:
            try:
                if sys.platform == "darwin" and proc.stdin is not None:
                    proc.stdin.close()  # supervisor terminates/reaps the engine
                else:
                    proc.terminate()
                await asyncio.wait_for(proc.wait(), 1.5)
            except asyncio.TimeoutError:
                try:
                    if sys.platform == "darwin":
                        proc.terminate()
                    else:
                        proc.kill()
                except ProcessLookupError:
                    pass
                try:
                    await asyncio.wait_for(proc.wait(), 1.5)
                except asyncio.TimeoutError:
                    try:
                        if sys.platform == "darwin":
                            # This group was created solely for this guard and
                            # its engine. A stalled guard cannot leave the
                            # actual engine alive after the final fallback.
                            os.killpg(proc.pid, signal.SIGKILL)
                        else:
                            proc.kill()
                    except ProcessLookupError:
                        pass
                    await proc.wait()
            except ProcessLookupError:
                await proc.wait()
        if self._dir and self._dir.is_dir() and not self._dir.is_symlink():
            Path(self.socket).unlink(missing_ok=True)
        self._set("off")

    async def close(self) -> None:
        await self.stop()
        if self._dir:
            shutil.rmtree(self._dir, ignore_errors=True)

    # --- freeing the memory when idle ---
    def hold(self) -> None:
        self._idle_epoch += 1
        if self._idle:
            self._idle.cancel()
            self._idle = None

    def release(self) -> None:
        """Nothing left to draw: stop after the time in the settings (at once where memory is short)."""
        self.hold()
        if not self.proc:
            return
        minutes = self.config["keep_alive"]
        if minutes < 0:
            minutes = 10 if mem_available() > 4 << 30 else 0
        loop = asyncio.get_running_loop()
        epoch = self._idle_epoch
        self._idle = loop.call_later(minutes * 60 + 0.2, lambda: asyncio.ensure_future(self._expire(epoch)))

    async def _expire(self, epoch: int) -> None:
        async with self._lock():
            if epoch == self._idle_epoch and self.state != "busy":
                await self._stop()

    # --- talking to it ---
    async def call(self, method: str, path: str, body=None) -> tuple[int, bytes]:
        try:
            reader, writer = await asyncio.open_unix_connection(self.socket, limit=1 << 20)
        except OSError as e:
            gone = self.state == "busy" or not self.proc or self.proc.returncode is not None
            raise EngineError(self.reason(CRASHED) if gone else "エンジンに接続できませんでした") from e
        try:
            data = b"" if body is None else json.dumps(body).encode()
            writer.write((f"{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n"
                          f"Content-Type: application/json\r\nContent-Length: {len(data)}\r\n\r\n").encode() + data)
            await writer.drain()
            head = await reader.readuntil(b"\r\n\r\n")
            status = int(head.split(b" ", 2)[1])
            m = re.search(rb"content-length: *(\d+)", head, re.I)
            return status, await (reader.readexactly(int(m.group(1))) if m else reader.read())
        except (OSError, asyncio.IncompleteReadError, ValueError) as e:
            raise EngineError(self.reason(CRASHED)) from e
        finally:
            writer.close()

    async def draw(self, request: dict, on_progress, cancelled: asyncio.Event) -> dict:
        """Draw one picture: returns the finished job of sd-server. on_progress(job) is called as it goes on."""
        status, raw = await self.call("POST", "/sdcpp/v1/img_gen", request)
        answer = json.loads(raw)
        if status != 202:
            raise EngineError(self.reason(str(answer.get("error") or answer.get("message") or status)))
        url = f"/sdcpp/v1/jobs/{answer['id']}"
        self._set("busy")
        asked = 0.0
        try:
            while True:
                try:
                    await asyncio.wait_for(cancelled.wait(), 0.05 if asked else LOOK)
                except asyncio.TimeoutError:
                    pass
                if cancelled.is_set() and not asked:
                    asked = time.monotonic()
                    await self.call("POST", url + "/cancel", {})
                if asked and time.monotonic() - asked > 0.8:
                    await self.stop()  # it only looks at the end of a step, seconds away for a large picture
                    raise Cancelled
                if asked:
                    await asyncio.sleep(0.05)
                job = json.loads((await self.call("GET", url))[1])
                if job["status"] == "completed" and not asked:
                    return job
                if job["status"] in ("completed", "cancelled"):
                    raise Cancelled
                if job["status"] == "failed":
                    raise EngineError((job.get("error") or {}).get("message") or self.reason("生成に失敗しました"))
                on_progress(job)
        finally:
            if self.state == "busy":
                self._set("ready")
