"""The queue: takes requests, draws them one after another, and stores the pictures."""
from __future__ import annotations

import asyncio
import base64
import itertools
import json
import os
import random
import re
import secrets
import signal
import struct
import tempfile
import sys
import time
from collections import deque
from datetime import datetime
from pathlib import Path

from . import meta
from .config import APPLE_SILICON, Config, METAL_PROFILE_MODELS, version
from .engine import LOOK, Cancelled, Engine, EngineError, child_setup, mem_available, metal_profile
from .httpd import log
from .library import Library
from .loras import Loras
from .thumbs import Thumbs
from .timing import Clock, Timing, first_pass

SAMPLERS = ("euler", "euler_a", "heun", "dpm2", "dpm++2s_a", "dpm++2m", "dpm++2mv2", "ipndm", "ipndm_v", "lcm",
            "ddim_trailing", "tcd", "res_multistep", "res_2s", "er_sde", "euler_cfg_pp", "euler_a_cfg_pp", "euler_ge",
            "dpm++2m_sde", "dpm++2m_sde_bt", "lms")
SCHEDULERS = ("beta", "simple", "sgm_uniform", "discrete", "karras", "exponential", "gits", "smoothstep",
              "kl_optimal", "lcm", "bong_tangent", "logit_normal", "flux", "flux2")
UPSCALERS = ("Latent", "Latent (bicubic)", "Latent (nearest-exact)", "Latent (antialiased)", "Lanczos", "Nearest")
SEED_MAX = 2 ** 32 - 1
ESRGAN_MODEL = "RealESRGAN_x4plus_anime_6B.pth"
ESRGAN_MAX_PIXELS = 832 * 1216
ESRGAN_MAX_SIDE = 1216
ESRGAN_MAX_FILE = 32 << 20


def esrgan_model(c: Config) -> Path:
    return c.home / "upscalers" / ESRGAN_MODEL


def esrgan_available(c: Config) -> bool:
    # Start with Apple Silicon and the specific measured anime model.
    return APPLE_SILICON and esrgan_model(c).is_file() and (c.bin / "sd-cli").is_file()


def esrgan_size(path: Path) -> tuple[int, int]:
    # Bound the native x4 allocation, including for images larger than their
    # stale catalog entry. Do not accept arbitrary input paths from clients.
    try:
        length = path.stat().st_size
    except OSError:
        raise ValueError("元のPNG画像が見つかりません") from None
    if length > ESRGAN_MAX_FILE:
        raise ValueError("元のPNG画像は32MiBまでです")
    try:
        with path.open("rb") as f:
            header = f.read(24)
        if header[:16] != meta.PNG + b"\x00\x00\x00\x0dIHDR":
            raise ValueError
        w, h = struct.unpack(">II", header[16:24])
    except (OSError, ValueError, struct.error):
        raise ValueError("PNG画像を選んでください") from None
    if not (0 < w <= ESRGAN_MAX_SIDE and 0 < h <= ESRGAN_MAX_SIDE and w * h <= ESRGAN_MAX_PIXELS):
        raise ValueError("4倍拡大は最大832×1216相当（長辺1216）までです")
    return w, h

# name: (type, default, minimum, maximum) or (type, default, choices)
FIELDS = {
    "prompt": (str, "", 0, 8000), "prefix": (str, "", 0, 1000), "negative": (str, "", 0, 8000),
    "width": (int, 512, 256, 2048), "height": (int, 512, 256, 2048),
    "steps": (int, 4, 1, 60), "cfg": (float, 1.0, 1.0, 15.0), "seed": (int, -1, -1, SEED_MAX),
    "sampler": (str, "euler", SAMPLERS), "scheduler": (str, "beta", SCHEDULERS),
    "hires": (str, "auto", ("auto", "on", "off")), "hires_sigma": (float, 0.8, 0.1, 1.0),
    "hires_steps": (int, 1, 1, 20), "hires_ratio": (float, 0.5, 0.35, 0.9), "hires_upscaler": (str, "Latent", UPSCALERS),
    "ref": (str, "", 0, 200), "ref_strength": (float, 1.0, 0.0, 2.0), "ref_mode": (str, "cs", ("cs", "char")),
    "ref_mp": (float, 0.25, 0.1, 1.0),
    "init": (str, "", 0, 200), "init_strength": (float, 0.6, 0.05, 1.0), "mask": (str, "", 0, 200),
    "eta": (float, -1.0, -1.0, 2.0), "flow_shift": (float, 0.0, 0.0, 12.0),
    "cache": (str, "off", ("off", "easycache", "dbcache", "taylorseer", "spectrum")),
    "cache_threshold": (float, 0.2, 0.01, 2.0),
    "sigmas": (str, "", 0, 400), "sample_args": (str, "", 0, 400),
    "column": (str, "", 0, 200), "line": (str, "", 0, 200),  # its place in a comparison table
}


async def _finish_guard(proc, wait) -> None:
    if proc.returncode is not None:
        return
    proc.stdin.close()
    try:
        await asyncio.wait_for(asyncio.shield(wait), 2)
    except asyncio.TimeoutError:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        await wait


async def _finish_io(fn):
    """On shutdown let the bounded file operation finish before removing its directory."""
    task = asyncio.create_task(asyncio.to_thread(fn))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await asyncio.gather(task, return_exceptions=True)
        raise


def _clean(name: str, value):
    kind, default, *limits = FIELDS[name]
    if value is None:
        return default
    if kind in (int, float):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            raise ValueError(f"{name}: 数値を指定してください")
        value = kind(value)
        if not limits[0] <= value <= limits[1]:
            raise ValueError(f"{name}: {limits[0]}〜{limits[1]} の範囲で指定してください")
        return round(value, 4) if kind is float else value
    if not isinstance(value, str):
        raise ValueError(f"{name}: 文字列を指定してください")
    if len(limits) == 1:
        if value not in limits[0]:
            raise ValueError(f"{name}: 使えない値です({value[:40]})")
    elif len(value) > limits[1]:
        raise ValueError(f"{name}: 長すぎます")
    return value


def normalize(raw: dict) -> dict:
    """Check everything a browser sends; what is left out gets its default."""
    p = {name: _clean(name, raw.get(name)) for name in FIELDS}
    p["width"], p["height"] = (int(p[k]) // 16 * 16 for k in ("width", "height"))
    if p["width"] * p["height"] < 256 * 256 or p["width"] * p["height"] > 4_200_000:
        raise ValueError("大きさは 256×256 から約 4 メガピクセルまでです")
    if p["sigmas"]:
        try:
            sigmas = [float(x) for x in p["sigmas"].replace(" ", "").split(",") if x]
            if not 2 <= len(sigmas) <= 100 or any(not 0 <= s <= 1 for s in sigmas):
                raise ValueError
        except ValueError:
            raise ValueError("シグマは 0〜1 の数をコンマ区切りで 2 つ以上並べてください(例: 1.0, 0.7, 0.3, 0)") from None
    loras = raw.get("loras") or []
    if not isinstance(loras, list) or len(loras) > 8:
        raise ValueError("LoRA は 8 個までです")
    p["loras"] = []
    for x in loras:
        weight = x.get("weight", 1.0) if isinstance(x, dict) else None
        if not isinstance(weight, (int, float)) or not -4 <= weight <= 4 or not isinstance(x.get("id", x.get("name")), str):
            raise ValueError("LoRA の指定が正しくありません")
        p["loras"].append({"id": str(x.get("id") or x["name"]), "name": str(x.get("name") or ""), "weight": round(weight, 3)})
    return p


def expand(text: str, rng: random.Random, folder: Path) -> str:
    """{a|b|c} becomes one of them, __name__ a line of wildcards/name.txt."""
    def line(m):
        path = (folder / f"{m.group(1)}.txt").resolve()
        if folder.resolve() not in path.parents or not path.is_file():
            return m.group(0)
        rows = [r.strip() for r in path.read_text(encoding="utf-8", errors="replace").splitlines()]
        rows = [r for r in rows if r and not r.startswith("#")]
        return rng.choice(rows) if rows else ""
    for _ in range(8):
        new = re.sub(r"__([\w\-/]+?)__", line, text)
        new = re.sub(r"\{([^{}]*\|[^{}]*)\}", lambda m: rng.choice(m.group(1).split("|")).strip(), new)
        if new == text:
            break
        text = new
    return text


# sd-cli's upscale tile progress is emitted as a console line, unlike model loading (#, MB/s).
_ESRGAN_TILE = re.compile(rb"\|[=> ]+\|\s*(\d+)/([1-9]\d*)\s*-\s*\d+(?:\.\d+)?(?:s/it|it/s)")

def esrgan_tile_progress(path: Path, prior: tuple[int, int] = (0, 0)) -> tuple[int, int]:
    """Read only the latest 16 KiB, and accept monotonic, consistent tile counts."""
    try:
        with path.open("rb") as f:
            f.seek(max(0, f.seek(0, os.SEEK_END) - 16384))
            tail = f.read(16384)
    except OSError:
        return prior
    step, total = prior
    for match in _ESRGAN_TILE.finditer(tail):
        done, count = map(int, match.groups())
        if 0 < count <= 4096 and 0 <= done <= count and (not total or count == total) and done >= step:
            step, total = done, count
    return step, total


class Job:
    ids = itertools.count(1)

    def __init__(self, params: dict, batch: str, template: str = "", repeat: bool = False):
        self.id = next(Job.ids)
        self.params, self.batch, self.template, self.repeat = params, batch, template, repeat
        self.cancel = asyncio.Event()
        self.started = self.begun = 0.0
        self.clock: Clock | None = None  # while it is being drawn
        self.at = {"stage": "wait", "pass": 0, "passes": 1, "step": 0, "total": 0, "preview": 0}
        self.preview = b""
        self.origin = None
        self.edit_source = None
        self.source_root = None

    def progress(self) -> dict:
        now = time.monotonic()
        left = self.clock and self.clock.time(now)
        return {"id": self.id, **self.at, "elapsed": round(now - self.begun, 2) if self.begun else 0.0,
                "time": left and [round(x, 2) for x in left], "pace": round(self.clock.pace, 3) if left else 1.0}

    def public(self) -> dict:
        p = self.params
        return {"id": self.id, "batch": self.batch, "prompt": p["prompt"][:240], "w": p["width"], "h": p["height"],
                "seed": p["seed"], "repeat": self.repeat, "origin": self.origin, "canceling": self.cancel.is_set()}


class Queue:
    def __init__(self, config: Config, engine: Engine, library: Library, loras: Loras, thumbs: Thumbs, publish):
        self.config, self.engine, self.library, self.loras, self.thumbs = config, engine, library, loras, thumbs
        self.publish = publish
        self.timing = Timing(library, config)
        self.waiting: deque[Job] = deque()
        self.current: Job | None = None
        self.paused = False
        self.wake: asyncio.Event | None = None  # made by run(), in the event loop
        self.failures = 0
        self.saving: set[asyncio.Task] = set()
        self.saving_jobs: dict[int, Job] = {}
        self.results: dict[str, dict] = {}
        self.epoch = secrets.token_hex(8)
        self.last_ref, self.last_loras = None, []

    # --- asking for pictures ---
    def submit(self, raw: dict, count: int = 1, repeat: bool = False, variants: list | None = None, front=False, origin=None, edit_source=None) -> list[int]:
        if not isinstance(count, int) or not 1 <= count <= 100:
            raise ValueError("枚数は 1〜100 です")
        if edit_source is not None and (origin is not None or not isinstance(edit_source, str) or not re.fullmatch(r"[0-9a-f]{12}", edit_source)):
            raise ValueError("edit_source")
        origin = self.origin_key(origin, count)
        if origin and (repeat or variants):
            raise ValueError("origin")
        if origin:
            existing = self.in_operation(origin)
            if existing:
                return existing
        variants = variants or [{}]
        if len(variants) * count + len(self.waiting) > 500:
            raise ValueError("待ち列は 500 枚までです")
        made = []
        batch = ("t" if len(variants) > 1 else "") + secrets.token_hex(4)  # t: a comparison table
        for change in variants:
            base = normalize({**raw, **change})
            if not base["prompt"].strip() and not base["init"] and not base["ref"]:
                raise ValueError("描きたいものをプロンプトに書いてください")
            for x in base["loras"]:
                item = self.loras.find(x["id"]) or self.loras.find(x["name"])
                if not item:
                    raise ValueError(f"LoRA が見つかりません: {x['name'] or x['id']}")
                x["id"], x["name"] = item["id"], item["name"]
            for key, folder in (("ref", self.config.refs), ("init", self.config.inputs), ("mask", self.config.inputs)):
                if base[key] and self.input(folder, base[key]) is None:
                    raise ValueError(f"画像が見つかりません: {base[key]}")
            if base["ref"] and not self.config.snapref.is_file():
                raise ValueError("参照画像を使うには、先に install.sh --snapref でアダプタを入れてください")
            made.append(base)
        jobs = []
        start = raw.get("seed", -1)
        shared = random.randint(0, SEED_MAX) if len(variants) > 1 and start in (-1, None) else None
        for base in made:
            for i in range(count):
                p = {**base, "loras": [dict(x) for x in base["loras"]]}
                if p["seed"] < 0:
                    p["seed"] = (shared + i) % (SEED_MAX + 1) if shared is not None else random.randint(0, SEED_MAX)
                else:
                    p["seed"] = (p["seed"] + i) % (SEED_MAX + 1)
                template = p["prompt"]
                p["prompt"] = expand(template, random.Random(p["seed"]), self.config.wildcards)
                jobs.append(Job(p, batch, template if template != p["prompt"] else "", repeat and i == count - 1))
        for job in jobs:
            job.origin = origin
            if origin:
                job.source_root = self.library.lineage_root(origin.split(":")[0])
            if edit_source and job.params["init"] and job.params["mask"] and job.params["init"] == raw.get("init"):
                job.edit_source = edit_source
                job.source_root = self.library.lineage_root(edit_source)
        if front:
            self.waiting.extendleft(reversed(jobs))
        else:
            self.waiting.extend(jobs)
        self.failures = 0
        self._wake()
        self.changed()
        return [j.id for j in jobs]

    def upscale_source(self, uid: str) -> Path:
        path = self.library.path(uid)
        if not path or not path.is_file() or path.suffix.lower() != ".png":
            raise ValueError("元のPNG画像が見つかりません")
        # A trashed image is not an eligible source.
        if self.config.trash in path.parents:
            raise ValueError("元の画像はゴミ箱にあります")
        return path

    @staticmethod
    def origin_key(origin, count):
        if origin is None:
            return None
        if (not isinstance(origin, str) or
                not re.fullmatch(r"[0-9a-f]{12}:(again|vary|upscale|esrgan):[1-9][0-9]{0,2}", origin)
                or int(origin.rsplit(":", 1)[1]) != count):
            raise ValueError("origin")
        return origin

    def operations(self):
        active = {}
        for job in (*self.waiting, self.current, *self.saving_jobs.values()):
            if job and not job.cancel.is_set() and job.origin and job.id not in active.setdefault(job.origin, []):
                active[job.origin].append(job.id)
        return active

    def in_operation(self, origin):
        return self.operations().get(origin, [])

    def result(self, job, uid):
        if job.origin:
            self.results.pop(job.origin, None)
            self.results[job.origin] = {"id": job.id, "uid": uid, "rev": self.library.rev}
            while len(self.results) > 64:
                self.results.pop(next(iter(self.results)))

    def submit_upscale(self, uid: str) -> list[int]:
        if not esrgan_available(self.config):
            raise ValueError("RealESRGANモデルがありません")
        if not isinstance(uid, str) or not re.fullmatch(r"[0-9a-f]{12}", uid):
            raise ValueError("uid")
        origin = self.origin_key(f"{uid}:esrgan:1", 1)
        if existing := self.in_operation(origin):
            return existing
        if len(self.waiting) >= 500:
            raise ValueError("待ち列は 500 枚までです")
        w, h = esrgan_size(self.upscale_source(uid))
        p = normalize({})
        p.update(prompt="RealESRGAN 4×", width=w * 4, height=h * 4,
                 upscale_uid=uid, seed=-1)
        job = Job(p, secrets.token_hex(4))
        job.origin = origin
        job.source_root = self.library.lineage_root(uid)
        self.waiting.append(job)
        self.failures = 0
        self._wake()
        self.changed()
        return [job.id]

    def _wake(self) -> None:
        if self.wake:
            self.wake.set()

    @staticmethod
    def input(folder: Path, name: str) -> Path | None:
        path = folder / name
        return path if name == os.path.basename(name) and not name.startswith(".") and path.is_file() else None

    def act(self, action: str, job: int | None = None) -> None:
        mine = [j for j in (self.current, *self.waiting) if j and (job is None or j.id == job)]
        if action == "cancel":  # one picture; with a repeating request, that ends too
            for j in mine if job is not None else [self.current] if self.current else []:
                j.repeat = False
                if j is self.current:
                    j.cancel.set()
                else:
                    self.waiting.remove(j)
        elif action == "cancel_waiting":
            # The waiting-list X must never stop a job that started after the browser rendered the row.
            if job is not None:
                for j in mine:
                    if j is not self.current and j in self.waiting:
                        self.waiting.remove(j)
        elif action == "clear":
            self.waiting.clear()
            if self.current:
                self.current.repeat = False
        elif action == "stop":
            self.act("clear")
            self.act("cancel")
        elif action == "norepeat":
            for j in mine:
                j.repeat = False
        elif action == "first":
            for j in mine:
                if j is not self.current:
                    self.waiting.remove(j)
                    self.waiting.appendleft(j)
        elif action in ("pause", "resume"):
            self.paused = action == "pause"
            self.failures = 0
            self._wake()
        else:
            raise ValueError("unknown action")
        self.changed()

    def status(self) -> dict:
        left = self.estimate(j.params for j in self.waiting)
        return {"paused": self.paused, "current": self.current and {**self.current.public(), "progress": self.current.progress()},
                "waiting": [j.public() for j in itertools.islice(self.waiting, 60)], "count": len(self.waiting),
                "left": None if None in left else round(sum(left), 1),
                "operations": self.operations(), "results": self.results.copy(), "epoch": self.epoch}

    def changed(self) -> None:
        self.publish("queue", self.status())

    def estimate(self, pictures) -> list[float | None]:
        """Seconds for each of these pictures; None where this computer has not shown it yet."""
        known: dict[str, float | None] = {}  # most differ only in what is drawn
        out = []
        for p in pictures:
            key = p and repr([v for k, v in p.items() if k not in ("prompt", "prefix", "negative", "seed", "column", "line")])
            if key not in known:
                seconds = self.timing.total(p, self.tiled(p)) if p and not p.get("upscale_uid") else None
                known[key] = seconds and round(seconds, 2)
            out.append(known[key])
        return out

    def tiled(self, p: dict) -> bool:
        """Whether the picture is converted in pieces: slower, but the full VAE takes 7 GB for every megapixel it writes,
        and the tiny one 2.3 GB for every megapixel it reads."""
        c = self.config
        if c["tiling"]:
            return True
        w, h = p["width"], p["height"]
        need = w * h / 1e6 * ((2.3 if p["init"] else 0) if c["decoder"] == "tae" else 7.5)
        if sys.platform != "darwin":
            return bool(need) and need * 1.2 + 1.2 > mem_available() / 1e9 > 0
        # On macOS tiny Metal decode also has a large unbanded workspace.
        # Preserve the tested 64 MiB band profile rather than apply Linux's
        # unbanded coefficient to every image (which changes image pixels).
        tiny = APPLE_SILICON and c["decoder"] == "tae" and os.environ.get("ANIMA_VAE_CPU") != "1"
        env = {**os.environ, **metal_profile(bool(p["ref"]), tiny, c["model"])}
        tested_shape = w <= 1824 and h <= 1824 and w * h <= 1248 * 1824
        bounded = (tiny and c["model"] in METAL_PROFILE_MODELS and tested_shape
                   and env.get("ANIMA_METAL_TAE_BANDS") == "1"
                   and env.get("SD_TAE_BAND_MB", "64") == "64"
                   and (not p["init"] or (w * h >= 512 * 512 and env.get("ANIMA_METAL_TAE_ENCODE_BANDS") == "1")))
        if bounded:
            # Banded conversion already limits workspace. A fluctuating
            # memory estimate must not silently change pixels for this path.
            # Users can still explicitly enable outer VAE tiling.
            return False
        if c["decoder"] == "tae":
            # An unbanded tiny decode uses ~2.3 GB/MP on A18 Pro.
            need = w * h / 1e6 * 2.5
        available = mem_available()
        if not available:
            return bool(need)
        # Decisions are made before engine startup. For unbounded paths,
        # reserve roughly 2 GB for the pinned models and loading overhead
        # in addition to the original 1.2 GB margin.
        return bool(need) and need * 1.2 + 3.2 > available / 1e9

    # --- drawing them ---
    async def run(self) -> None:
        self.wake = asyncio.Event()
        while True:
            while self.paused or not self.waiting:
                self.wake.clear()
                if not self.waiting:
                    self.engine.release()
                await self.wake.wait()
            job = self.current = self.waiting.popleft()
            self.changed()
            try:
                if job.params.get("upscale_uid"):
                    await self._upscale(job)
                else:
                    await self._draw(job)
                if not self.waiting and self.saving:  # nothing to hurry for: the picture is announced before the end of its job
                    await asyncio.wait(self.saving)
                self.failures = 0
                if job.repeat:
                    again = {**job.params, "seed": random.randint(0, SEED_MAX), "prompt": job.template or job.params["prompt"]}
                    again["prompt"] = expand(again["prompt"], random.Random(again["seed"]), self.config.wildcards)
                    repeated = Job(again, job.batch, job.template, True)
                    repeated.edit_source = job.edit_source
                    repeated.source_root = job.source_root
                    self.waiting.append(repeated)
            except Cancelled:
                self.publish("cancelled", {"id": job.id})
            except (EngineError, OSError, ValueError) as e:
                log(f"job {job.id}: {e}")
                self.failures += 1
                if self.failures > 1 and self.waiting:
                    self.paused = True  # the rest would most likely fail the same way
                self.publish("failed", {"id": job.id, "message": str(e), "paused": self.paused, "log": list(self.engine.lines)[-30:]})
            except Exception as e:  # a mistake in here must not end the queue
                log(f"job {job.id}: {type(e).__name__}: {e}")
                self.publish("failed", {"id": job.id, "message": f"{type(e).__name__}: {e}", "paused": False, "log": []})
            finally:
                self.current = None
                if self.paused or not self.waiting:  # otherwise the next one starts now, and that is news enough
                    self.changed()

    async def _prepare(self, source: Path, w: int, h: int, mask=False) -> str:
        """A picture cropped and resized to the size to draw, as base64. (The engine alone would do it coarsely.)"""
        out = self.engine.dir / f"in-{secrets.token_hex(4)}.png"
        script = out.with_suffix(".dgl")
        script.write_text(f"""# version: 0.0.0
fn main() {{
    image = image::load({json.dumps(str(source))}, channels = {1 if mask else 3})
    shape = tensor::shape(image)
    cw = math::min(shape[1], math::floor(shape[2] * {w} / {h}))
    ch = math::min(shape[2], math::floor(shape[1] * {h} / {w}))
    cut = tensor::crop(image, axes = [1, 2], start = [math::floor((shape[1] - cw) / 2), math::floor((shape[2] - ch) / 2)], size = [cw, ch])
    return image::save({json.dumps(str(out))}, tensor::interpolate(cut, size = [{w}, {h}], axes = [1, 2], mode = "{'bilinear' if mask else 'lanczos'}", antialias = true))
}}
""", encoding="utf-8")
        try:
            await self._script(script)
            return base64.b64encode(out.read_bytes()).decode()
        except OSError:
            raise EngineError("元の画像を読み込めませんでした") from None
        finally:
            script.unlink(missing_ok=True)
            out.unlink(missing_ok=True)

    async def _script(self, script: Path) -> None:
        proc = await asyncio.create_subprocess_exec(
            str(self.config.bin / "sd-cli"), "-M", "dgl", "--script", str(script), "--log-level", "error",
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
            preexec_fn=child_setup(0))
        err = (await proc.communicate())[1]
        if proc.returncode:
            log(f"script: {err.decode(errors='replace').strip()[-300:]}")

    async def _merge(self, drawn: bytes, before: str, mask: str) -> bytes:
        """Put the redrawn part into the picture it came from, so that not a pixel changes outside of it."""
        base = self.engine.dir / f"merge-{secrets.token_hex(4)}"
        files = {name: base.with_name(f"{base.name}-{name}") for name in ("a.png", "b.png", "m.png", "out.png", "x.dgl")}
        path = {k: json.dumps(str(v)) for k, v in files.items()}
        try:
            files["a.png"].write_bytes(base64.b64decode(before))
            files["b.png"].write_bytes(drawn)
            files["m.png"].write_bytes(base64.b64decode(mask))
            files["x.dgl"].write_text(f"""# version: 0.0.0
fn main() {{
    a = image::to_f32(image::load({path["a.png"]}, channels = 3))
    b = image::to_f32(image::load({path["b.png"]}, channels = 3))
    m = image::to_f32(image::load({path["m.png"]}, channels = 1))
    soft = tensor::gaussian_blur(m, sigma = 5, radius = 12, axes = [0, 1])
    return image::save({path["out.png"]}, image::to_u8(tensor::lerp(a, b, soft)))
}}
""", encoding="utf-8")
            await self._script(files["x.dgl"])
            return files["out.png"].read_bytes()
        except OSError:
            return drawn  # better the engine's own result than none
        finally:
            for f in files.values():
                f.unlink(missing_ok=True)

    async def request(self, p: dict, tiled: bool | None = None) -> dict:
        """The settings in the words of sd-server."""
        c = self.config
        loop = asyncio.get_running_loop()
        text = ", ".join(t for t in (p["prefix"].strip(" ,\n"), p["prompt"].strip(" ,\n")) if t)
        sample = {"sample_steps": p["steps"], "sample_method": p["sampler"], "scheduler": p["scheduler"],
                  "guidance": {"txt_cfg": p["cfg"]}}
        if p["eta"] >= 0:
            sample["eta"] = p["eta"]
        if p["flow_shift"]:
            sample["flow_shift"] = p["flow_shift"]
        if p["sample_args"]:
            sample["extra_sample_args"] = p["sample_args"]
        r = {"prompt": text, "negative_prompt": p["negative"] if p["cfg"] > 1 else "", "seed": p["seed"], "batch_count": 1,
             "width": p["width"], "height": p["height"], "sample_params": sample, "preview": c["preview"],
             "output_format": "png" if p["mask"] else c["format"], "output_compression": c["quality"],
             "embed_image_metadata": c["embed"] and c["format"] != "png" and not p["mask"]}
        if p["cache"] != "off":
            r["cache_mode"] = p["cache"]
            r["cache_option"] = f"threshold={p['cache_threshold']}" if p["cache"] != "spectrum" else ""
        if p["sigmas"]:
            sample["custom_sigmas"] = [float(x) for x in p["sigmas"].split(",") if x.strip()]
        small = first_pass(p)
        if small:
            n, s = p["hires_steps"], p["hires_sigma"]
            r["width"], r["height"] = small
            r["hires"] = {"enabled": True, "target_width": p["width"], "target_height": p["height"],
                          "upscaler": p["hires_upscaler"], "custom_sigmas": [round(s * (n - i) / n, 4) for i in range(n + 1)]}
        if p["init"]:
            source = self.input(c.inputs, p["init"])
            if not source:
                raise EngineError("元の画像が見つかりません")
            r["init_image"] = await self._prepare(source, p["width"], p["height"])
            r["strength"] = 1.0
            if not p["sigmas"]:  # noise up to exactly the chosen strength, whatever the number of steps
                n, s = p["steps"], p["init_strength"]
                sample["custom_sigmas"] = [round(s * (n - i) / n, 4) for i in range(n + 1)]
            if p["mask"]:
                mask = self.input(c.inputs, p["mask"])
                if not mask:
                    raise EngineError("塗った範囲の画像が見つかりません")
                r["mask_image"] = await self._prepare(mask, p["width"], p["height"], mask=True)
        if (self.tiled(p) if tiled is None else tiled):
            r["vae_tiling_params"] = {"enabled": True}
        if p["ref"]:
            ref = self.input(c.refs, p["ref"])
            if not ref:
                raise EngineError("参照画像が見つかりません")
            r["ref_images"] = [base64.b64encode(await loop.run_in_executor(None, ref.read_bytes)).decode()]
        r["lora"] = []
        for x in p["loras"]:
            item = self.loras.find(x["id"]) or self.loras.find(x["name"])
            if not item:
                raise EngineError(f"LoRA が見つかりません: {x['name']}")
            path, converted = await loop.run_in_executor(None, self.loras.ready, item)
            if converted:
                self.publish("notice", {"text": f"LoRA「{item['name']}」を変換して保存しました。次回からそのまま使います"})
            r["lora"].append({"path": path, "multiplier": x["weight"]})
        return r

    async def _upscale(self, job: Job) -> None:
        c, p = self.config, job.params
        job.begun = time.monotonic()
        job.at["stage"] = "upscale"
        self.publish("progress", job.progress())
        await self.engine.stop()  # do not hold diffusion weights during ESRGAN
        self.engine.lines.clear()
        if job.cancel.is_set():
            raise Cancelled
        if not esrgan_available(c):
            raise EngineError("RealESRGANモデルがありません")
        with tempfile.TemporaryDirectory(prefix="anima-upscale-", dir=c.data) as tmp:
            source = Path(tmp) / "source.png"
            out = Path(tmp) / "result.png"
            # Snapshot the source, revalidate the copied dimensions before
            # native decoding. The original in the library is never changed.
            def snapshot():
                path = self.upscale_source(p["upscale_uid"])
                esrgan_size(path)
                total = 0
                with path.open("rb") as src, source.open("wb") as dst:
                    while chunk := src.read(1 << 20):
                        total += len(chunk)
                        if total > ESRGAN_MAX_FILE:
                            raise EngineError("元のPNG画像は32MiBまでです")
                        dst.write(chunk)
                return esrgan_size(source)
            w, h = await _finish_io(snapshot)
            if (w * 4, h * 4) != (p["width"], p["height"]):
                raise EngineError("元の画像の大きさが変わりました")
            if job.cancel.is_set():
                raise Cancelled
            command = (str(c.bin / "sd-cli"), "-M", "upscale", "-i", str(source),
                       "--upscale-model", str(esrgan_model(c)), "--backend", "MTL0",
                       "--upscale-tile-size", "128", "-t", "2", "-o", str(out))
            # Use the same parent-death guard as sd-server on Mac. Logging to
            # disk avoids retaining unbounded CLI progress in WebUI memory.
            guard = str(Path(__file__).with_name("engine_guard.py"))
            env = {**os.environ, "ANIMA_METAL_ESRGAN_BAND_MB": "128"}
            with (Path(tmp) / "cli.log").open("wb") as output:
                spawn = asyncio.create_task(asyncio.create_subprocess_exec(
                    sys.executable, guard, str(c["nice"]), *command, cwd=c.home, env=env,
                    stdin=asyncio.subprocess.PIPE, stdout=output, stderr=asyncio.subprocess.STDOUT,
                    start_new_session=True))
                try:
                    proc = await asyncio.shield(spawn)
                except asyncio.CancelledError:
                    proc = await spawn
                    await _finish_guard(proc, asyncio.create_task(proc.wait()))
                    raise
                wait = asyncio.create_task(proc.wait())
                cancel = asyncio.create_task(job.cancel.wait())
                try:
                    deadline = time.monotonic() + 900
                    tiles = (0, 0)
                    while True:
                        done, _ = await asyncio.wait((wait, cancel), timeout=max(0, min(0.25, deadline - time.monotonic())),
                                                     return_when=asyncio.FIRST_COMPLETED)
                        if job.cancel.is_set():
                            raise Cancelled
                        seen = await _finish_io(lambda: esrgan_tile_progress(Path(tmp) / "cli.log", tiles))
                        if seen != tiles:
                            tiles = seen
                            job.at.update(step=tiles[0], total=tiles[1])
                            self.publish("progress", job.progress())
                        if wait in done:
                            break
                        if time.monotonic() >= deadline:
                            raise EngineError("アップスケールが時間内に終わりませんでした")
                    if wait.result():
                        def tail():
                            with (Path(tmp) / "cli.log").open("rb") as f:
                                f.seek(max(0, f.seek(0, os.SEEK_END) - 8192))
                                return f.read().decode(errors="replace").replace("\r", "\n").splitlines()
                        self.engine.lines.extend((await _finish_io(tail))[-30:])
                        raise EngineError("アップスケールに失敗しました（モデルとメモリを確認してください）")
                finally:
                    cancel.cancel()
                    await _finish_guard(proc, wait)
                    await asyncio.gather(wait, cancel, return_exceptions=True)
            if job.cancel.is_set():
                raise Cancelled
            job.at["stage"] = "upscale_save"
            self.publish("progress", job.progress())
            seconds = round(time.monotonic() - job.begun, 2)
            kept = {"kind": "upscale", "model": ESRGAN_MODEL, "scale": 4,
                    "source_uid": p["upscale_uid"], "source_operation": "esrgan", "source_root": job.source_root, "seconds": seconds}
            uid = secrets.token_hex(6)
            folder = c.outputs / datetime.now().strftime("%Y-%m-%d")
            target = folder / f"upscale-{uid}.png"
            # Keep lossless PNG independent of the diffusion output format.
            # Strip CLI metadata even when embedding is disabled; copy pixels
            # without decoding and never expose a truncated file.
            def store():
                folder.mkdir(exist_ok=True)
                part = target.with_name(f".{target.name}.part")
                try:
                    meta.copy_png_with_text(out, part, {meta.OWN: json.dumps(kept)} if c["embed"] else {}, (w * 4, h * 4))
                    os.replace(part, target)
                    self.library.add(uid, target, w * 4, h * 4, kept, seconds)
                finally:
                    part.unlink(missing_ok=True)
            await _finish_io(store)
        job.at.update(stage="upscale_done", step=job.at["total"])
        self.publish("progress", job.progress())
        self.result(job, uid)
        self.publish("done", {"id": job.id, "uid": uid, "seconds": seconds, "origin": job.origin})
        self.publish("library", {"rev": self.library.rev})
        self.changed()
        # On small RAM devices finish this larger thumbnail before starting
        # another Metal job. A thumbnail failure does not undo a saved image.
        try:
            await self.thumbs.get(uid, target)
        except Exception as e:
            log(f"upscale thumbnail: {type(e).__name__}")

    async def _draw(self, job: Job) -> None:
        p, c = job.params, self.config
        job.started, job.begun = time.time(), time.monotonic()
        snapref = (p["ref_strength"], p["ref_mode"], p["ref_mp"]) if p["ref"] else None
        cold = self.engine.proc is None or self.engine.key != self.engine._key(snapref)
        ref, loras = (p["ref"], p["ref_mp"], p["ref_mode"]), [x["id"] for x in p["loras"]]
        tiled = self.tiled(p)
        clock = job.clock = self.timing.clock(
            p, job.begun, cold, "" if not p["ref"] else "known" if ref == self.last_ref else "new",
            loras != ([] if cold else self.last_loras), tiled)

        def show(stage, passed=0, step=0, count=0, preview=None):
            at = {"stage": stage, "pass": passed, "passes": len(clock.stages), "step": step, "total": count,
                  "preview": job.at["preview"] if preview is None else preview}
            if at != job.at:
                job.at = at
                self.publish("progress", job.progress())

        def seen(state: dict) -> None:
            shown = None
            if state.get("preview"):
                v = state["preview"]
                shown = v["pass"] * 1000 + v["step"]
                if shown != job.at["preview"]:
                    job.preview = base64.b64decode(v["b64_json"])
            at = clock.see(state["progress"], time.monotonic() - LOOK / 2)  # it happened since the last look
            if at:
                show(*at, shown)

        show("load")
        body = await self.request(p, tiled)
        if job.cancel.is_set():
            raise Cancelled
        await self.engine.ensure(snapref)
        if job.cancel.is_set():
            raise Cancelled
        try:
            answer = await self.engine.draw(body, seen, job.cancel)
        except Cancelled:
            clock.learn(time.monotonic(), whole=False)
            raise
        self.last_ref, self.last_loras = ref if p["ref"] else self.last_ref, loras
        seconds = time.monotonic() - job.begun
        data = base64.b64decode(answer["result"]["images"][0]["b64_json"])
        if p["mask"]:
            data = await self._merge(data, body["init_image"], body["mask_image"])
        end = time.monotonic()
        task = asyncio.ensure_future(self._save(job, data, round(seconds, 2)))  # the next picture need not wait for this
        self.saving.add(task)
        self.saving_jobs[job.id] = job
        def saved(t):
            self.saving.discard(t)
            self.saving_jobs.pop(job.id, None)
            self.changed()
        task.add_done_callback(saved)
        clock.learn(end)

    async def _save(self, job: Job, data: bytes, seconds: float) -> None:
        c, p = self.config, job.params
        kept = {k: v for k, v in p.items() if v != FIELDS.get(k, (0, None))[1] or k in ("prompt", "width", "height", "steps", "cfg", "seed", "sampler", "scheduler")}
        if job.edit_source:
            kept.update(source_uid=job.edit_source, source_operation="edit")
        elif job.origin:
            source_uid, operation, _ = job.origin.split(":")
            kept.update(source_uid=source_uid, source_operation=operation)
        if job.source_root:
            kept["source_root"] = job.source_root
        kept.update(model=re.sub(r"\.(gguf|safetensors)$", "", c["model"]), batch=job.batch, seconds=seconds)
        if c["decoder"] != "tae":
            kept["decoder"] = c["decoder"]
        if job.template:
            kept["template"] = job.template
        kept["kind"] = "ref" if p["ref"] else "edit" if p["mask"] else "init" if p["init"] else ""
        full = {**p, "prompt": ", ".join(t for t in (p["prefix"].strip(" ,"), p["prompt"]) if t)}

        def store():
            now = datetime.now()
            folder = c.outputs / now.strftime("%Y-%m-%d")
            folder.mkdir(exist_ok=True)
            body = data
            kind = "png" if p["mask"] else c["format"]
            if kind == "png":
                body = meta.png_with_text(data, {"parameters": meta.to_a1111(full, c["model"], version(c.home)),
                                                 meta.OWN: json.dumps(kept, ensure_ascii=False)} if c["embed"] else {})
            path = folder / f"{now:%H%M%S}-{p['seed']}.{kind}"
            n = 1
            while path.exists():
                n += 1
                path = folder / f"{now:%H%M%S}-{p['seed']}-{n}.{kind}"
            part = path.with_name(f".{path.name}.part")
            part.write_bytes(body)
            os.replace(part, path)
            uid = secrets.token_hex(6)
            self.library.add(uid, path, p["width"], p["height"], kept, seconds)
            if p["ref"]:
                self._prune_references()
            return uid, path
        try:
            uid, path = await asyncio.get_running_loop().run_in_executor(None, store)
        except OSError as e:
            self.publish("failed", {"id": job.id, "message": f"画像を保存できませんでした: {e.strerror}", "paused": False, "log": []})
            return
        self.result(job, uid)
        self.publish("done", {"id": job.id, "uid": uid, "seconds": seconds, "origin": job.origin})
        self.publish("library", {"rev": self.library.rev})
        asyncio.ensure_future(self.thumbs.get(uid, path))

    def _prune_references(self) -> None:
        """What SnapRef read from the reference pictures is about 235 MB each: keep the ones used last."""
        files = sorted((self.config.refs / "cache").glob("*.snapref"), key=lambda f: max(f.stat().st_atime, f.stat().st_mtime))
        for old in files[:-self.config["snapref_keep"]]:
            old.unlink(missing_ok=True)
