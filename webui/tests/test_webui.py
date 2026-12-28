#!/usr/bin/env python3
"""Tests of the WebUI server that need neither the models nor the engine.

usage: python3 webui/tests/test_webui.py
"""
import asyncio
import json
import os
import random
import struct
import sys
import tempfile
import time
import unittest
import zlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server  # noqa: E402  (also puts tools/ on the path)
import convert_lora  # noqa: E402
from app import meta  # noqa: E402
from app.jobs import FIELDS, expand, first_pass, normalize  # noqa: E402


def png(w=64, h=96, color=(10, 200, 30), text=None) -> bytes:
    raw = (b"\0" + bytes(color) * w) * h
    data = meta.PNG + meta._chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
    return meta.png_with_text(data + meta._chunk(b"IDAT", zlib.compress(raw)) + meta._chunk(b"IEND", b""), text or {})


def lora(path, keys, seed=1, md=None):
    rng, header, blobs, at = random.Random(seed), {}, [], 0
    for k in keys:
        blob = rng.randbytes(4 if k.endswith("alpha") else 64)
        header[k] = {"dtype": "F32", "shape": [] if len(blob) == 4 else [4, 4], "data_offsets": [at, at + len(blob)]}
        blobs.append(blob)
        at += len(blob)
    if md:
        header["__metadata__"] = md
    head = json.dumps(header).encode()
    Path(path).write_bytes(struct.pack("<Q", len(head)) + head + b"".join(blobs))


KOHYA = ["lora_unet_blocks_0_self_attn_q_proj.lora_down.weight", "lora_unet_blocks_0_self_attn_q_proj.lora_up.weight",
         "lora_unet_blocks_0_self_attn_q_proj.alpha", "lora_te_layers_3_mlp_up_proj.lora_down.weight"]
COMFY = ["diffusion_model.blocks.0.self_attn.q_proj.lora_A.weight", "diffusion_model.blocks.0.self_attn.q_proj.lora_B.weight",
         "diffusion_model.blocks.0.self_attn.q_proj.alpha", "text_encoders.qwen3_06b.transformer.model.layers.3.mlp.up_proj.lora_A.weight"]
SDCPP = ["diffusion_model.blocks.0.self_attn.q_proj.lora_down.weight", "diffusion_model.blocks.0.self_attn.q_proj.lora_up.weight",
         "diffusion_model.blocks.0.self_attn.q_proj.alpha", "text_encoders.llm.model.layers.3.mlp.up_proj.lora_down.weight"]


class Folder(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self._tmp.name).resolve()

    def tearDown(self):
        self._tmp.cleanup()


class ConvertLora(Folder):
    def test_formats_lead_to_the_same_file(self):
        for keys, name in ((KOHYA, "sd-scripts"), (COMFY, "comfyui"), (SDCPP, "sdcpp")):
            lora(self.dir / "a.safetensors", keys)
            self.assertEqual(convert_lora.detect_format(convert_lora.read_header(self.dir / "a.safetensors")[0]), name)
            self.assertEqual(convert_lora.convert(self.dir / "a.safetensors", self.dir / "b.safetensors"), (3, 1, []))
            header, md, start = convert_lora.read_header(self.dir / "b.safetensors")
            self.assertEqual(list(header), SDCPP)
            src, dst = (self.dir / "a.safetensors").read_bytes(), (self.dir / "b.safetensors").read_bytes()
            self.assertEqual(src[convert_lora.read_header(self.dir / "a.safetensors")[2]:], dst[start:])
            self.assertEqual(start % 8, 0)

    def test_unknown_keys_are_left_out_without_holes(self):
        lora(self.dir / "a.safetensors", [KOHYA[0], "lora_unet_blocks_0_mystery.lora_down.weight", *KOHYA[1:]])
        self.assertEqual(convert_lora.convert(self.dir / "a.safetensors", self.dir / "b.safetensors")[2], ["lora_unet_blocks_0_mystery.lora_down.weight"])
        header, _, start = convert_lora.read_header(self.dir / "b.safetensors")
        at = 0
        for info in header.values():
            self.assertEqual(info["data_offsets"][0], at)
            at = info["data_offsets"][1]
        self.assertEqual((self.dir / "b.safetensors").stat().st_size, start + at)

    def test_converted_once_then_found(self):
        lora(self.dir / "x.safetensors", COMFY)
        first, fmt, skipped = convert_lora.ensure(str(self.dir / "x.safetensors"), str(self.dir / "loras"))
        self.assertEqual((fmt, skipped), ("comfyui", []))
        os.rename(first, self.dir / "loras" / "renamed.safetensors")
        again = convert_lora.ensure(str(self.dir / "x.safetensors"), str(self.dir / "loras"))
        self.assertEqual((again[0], again[2]), (str(self.dir / "loras" / "renamed.safetensors"), None))
        lora(self.dir / "x.safetensors", COMFY, seed=2)  # trained again under the same name: a new conversion
        self.assertEqual(convert_lora.ensure(str(self.dir / "x.safetensors"), str(self.dir / "loras"))[2], [])

    def test_not_a_lora(self):
        for content in (b"", b"hello", struct.pack("<Q", 1 << 40) + b"{}", struct.pack("<Q", 5) + b"{abc}"):
            (self.dir / "bad.safetensors").write_bytes(content)
            with self.assertRaises(ValueError):
                convert_lora.read_header(self.dir / "bad.safetensors")
        lora(self.dir / "other.safetensors", ["lora_unet_down_blocks_0_attentions_0_proj_in.lora_down.weight"])
        with self.assertRaises(ValueError):
            convert_lora.ensure(str(self.dir / "other.safetensors"), str(self.dir / "loras"))


class Metadata(Folder):
    def read(self, text):
        (self.dir / "p.png").write_bytes(png(text=text))
        info = meta.read(self.dir / "p.png")
        self.assertEqual((info["w"], info["h"]), (64, 96))
        return meta.settings(info)

    def test_own_settings_survive(self):
        made = normalize({"prompt": "夕焼け, 1girl", "seed": 7, "loras": [{"id": "x", "name": "n", "weight": 0.5}]})
        got = self.read({"parameters": meta.to_a1111(made, "anima-q4.gguf", "1.2"), meta.OWN: json.dumps(made)})
        self.assertTrue(got.pop("own"))
        self.assertEqual(got, made)

    def test_a1111(self):
        got = self.read({"parameters": "a cat, <lora:foo:0.8>\nNegative prompt: dog\nSteps: 28, Sampler: DPM++ 2M, Schedule type: Karras, CFG scale: 5.5, Seed: 123, Size: 832x1216, Model: x.safetensors"})
        self.assertEqual((got["prompt"], got["negative"], got["steps"], got["seed"], got["cfg"], got["width"]), ("a cat", "dog", 28, 123, 5.5, 832))
        self.assertEqual((got["loras"], got["sampler"], got["model"]), ([{"name": "foo", "weight": 0.8}], "dpm++_2m", "x"))

    def test_comfyui(self):
        graph = {"3": {"class_type": "KSampler", "inputs": {"seed": 5, "steps": 9, "cfg": 1.0, "sampler_name": "euler", "scheduler": "beta", "positive": ["6", 0], "negative": ["7", 0], "model": ["4", 0]}},
                 "4": {"class_type": "UNETLoader", "inputs": {"unet_name": "sub/anima.safetensors"}}, "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "a girl", "clip": ["4", 1]}}, "7": {"class_type": "CLIPTextEncode", "inputs": {"text": "bad"}}}
        got = self.read({"prompt": json.dumps(graph)})
        self.assertEqual((got["prompt"], got["negative"], got["seed"], got["steps"], got["model"]), ("a girl", "bad", 5, 9, "anima"))

    def test_garbage_is_no_settings(self):
        self.assertEqual(self.read({"parameters": "", "prompt": "{", meta.OWN: "[1]"}), {})

    def test_clean_copy(self):
        self.assertEqual(meta.png_with_text(png(text={"parameters": "secret"}), {}), png())
        self.assertNotIn(b"secret", meta.png_with_text(png(text={"parameters": "secret"}), {}))
        self.assertEqual(meta.average_color(png(1, 1)), "0ac81e")


class Requests(unittest.TestCase):
    def test_defaults_and_limits(self):
        p = normalize({"prompt": "x", "width": 833, "height": 1217.0, "unknown": 1})
        self.assertEqual((p["width"], p["height"], p["steps"], p["sampler"]), (832, 1216, 4, "euler"))
        self.assertNotIn("unknown", p)
        for bad in ({"steps": 0}, {"steps": "4"}, {"steps": True}, {"width": 5000}, {"sampler": "nope"}, {"prompt": 5}, {"cfg": float("nan")}, {"sigmas": "1, x"}, {"sigmas": "2, 0"},
                    {"loras": [{"id": "a", "weight": "1"}]}, {"loras": "a"}, {"prompt": "a" * 9000}, {"width": 2048, "height": 2048, "steps": 4, "hires_ratio": 2}):
            with self.assertRaises(ValueError, msg=str(bad)[:60]):
                normalize(bad)
        self.assertEqual(set(FIELDS) - set(p), set())

    def test_two_stages(self):
        of = lambda **k: first_pass(normalize(k))  # noqa: E731
        self.assertEqual(of(width=832, height=1216), (416, 608))
        self.assertIsNone(of(width=512, height=512))
        self.assertIsNone(of(width=832, height=1216, hires="off"))
        self.assertIsNone(of(width=832, height=1216, init="a.png"))
        w, h = of(width=640, height=960)
        self.assertGreaterEqual(w * h, 240_000)

    def test_wildcards(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "hair.txt").write_text("# comment\nred hair\nred hair\n")
            Path(d).parent.joinpath("outside.txt").write_text("secret")
            text = expand("{a|b}, __hair__, __none__, __../outside__, {x}", random.Random(1), Path(d))
            Path(d).parent.joinpath("outside.txt").unlink()
        self.assertRegex(text, r"^[ab], red hair, __none__, __\.\./outside__, \{x\}$")
        self.assertEqual(expand("{a|{b|c}}", random.Random(3), Path("/nonexistent")), expand("{a|{b|c}}", random.Random(3), Path("/nonexistent")))


class Library(Folder):
    def setUp(self):
        super().setUp()
        (self.dir / "outputs").mkdir()
        self.app = server.App(self.dir)
        self.lib = self.app.library

    def tearDown(self):
        self.lib.close()
        super().tearDown()

    def put(self, name, **text):
        path = self.dir / "outputs" / name
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(png(text={"parameters": text.get("prompt", name) + "\nSteps: 4, Seed: 1"}))
        old = time.time_ns() - 10 ** 10 + len(name) * 1000 + sum(name.encode())
        os.utime(path, ns=(old, old))
        return path

    def rows(self):
        data = self.lib.rows()
        return {data["shared"]["prompt"] and list(data["shared"]["prompt"])[r[5]]: dict(zip(data["columns"], r)) for r in data["rows"]}

    def test_scan_move_and_forget(self):
        a, _ = self.put("a.png"), self.put("sub/b.png")
        (self.dir / "outputs" / "broken.png").write_bytes(b"no")
        self.assertEqual((self.lib.scan(), self.lib.scan()), (2, 0))
        uid = self.rows()["a.png"]["uid"]
        self.lib.set_fav([uid], True)
        a.rename(a.with_name("c.png"))
        self.assertEqual(self.lib.scan(), 1)
        self.assertEqual((self.rows()["a.png"]["uid"], self.rows()["a.png"]["fav"]), (uid, 1))
        rev = self.lib.rev
        a.with_name("c.png").unlink()
        self.lib.scan(full=False)
        self.assertEqual((self.lib.rows(rev)["gone"], len(self.rows())), ([uid], 1))

    def test_quick_scan_sees_new_and_deleted_folders(self):
        self.put("a.png")
        self.assertEqual((self.lib.scan(), self.lib.scan(full=False)), (1, 0))
        self.put("new/b.png")
        self.assertEqual((self.lib.scan(full=False), self.lib.scan(full=False)), (1, 0))
        self.put("new/c.png")
        self.assertEqual((self.lib.scan(full=False), sorted(self.rows())), (1, ["a.png", "new/b.png", "new/c.png"]))
        import shutil
        shutil.rmtree(self.dir / "outputs" / "new")
        self.assertEqual((self.lib.scan(full=False), list(self.rows())), (2, ["a.png"]))

    def test_a_missing_drive_keeps_its_pictures(self):
        extra = self.dir / "drive"
        extra.mkdir()
        (extra / "x.png").write_bytes(png(text={"parameters": "far\nSteps: 1, Seed: 1"}))
        self.app.config.values["library_dirs"] = [str(extra)]
        self.lib.scan()
        extra.rename(self.dir / "unplugged")
        self.lib.scan()
        self.assertIn("far", self.rows())

    def test_trash(self):
        path = self.put("a.png")
        self.lib.scan()
        uid = self.rows()["a.png"]["uid"]
        self.assertEqual(self.lib.purge([uid]), 0)  # only from the trash
        self.assertTrue(path.exists())
        self.assertEqual(self.lib.trash([uid]), [uid])
        self.assertFalse(path.exists())
        self.assertEqual(self.lib.scan(), 0)
        self.put("a.png", prompt="newer")            # its old place is taken
        self.lib.restore([uid])
        self.assertTrue(path.with_name("a-r.png").exists())
        self.lib.trash([uid])
        self.assertEqual(self.lib.purge([uid]), 1)
        self.assertEqual(list((self.dir / "webui" / "trash").iterdir()), [])
        self.assertTrue(path.exists())

    def test_albums(self):
        self.put("a.png")
        self.lib.scan()
        uid = self.rows()["a.png"]["uid"]
        album = self.lib.album("create", [uid], name=" 夜 ")
        self.assertEqual(self.lib.rows()["albums"], [{"id": album, "name": "夜"}])
        self.assertEqual(self.rows()["a.png"]["albums"], [album])
        with self.assertRaises(ValueError):
            self.lib.album("create", [], name="  ")
        self.lib.album("delete", [], album)
        self.assertEqual((self.rows()["a.png"]["albums"], self.lib.rows()["albums"]), (0, []))

    def test_loras_in_two_formats_and_a_link_in_a_circle(self):
        extra = self.dir / "comfy"
        extra.mkdir()
        lora(extra / "hero.safetensors", COMFY, md={"ss_tag_frequency": json.dumps({"a": {"hero_x": 20, "solo": 19, "1girl": 20}}), "ss_network_dim": "4"})
        (extra / "loop").symlink_to(extra)
        (extra / "other.safetensors").write_bytes(b"not one")
        self.app.config.values["lora_dirs"] = [str(extra)]
        item, = [x for x in self.app.loras.scan() if x["name"] == "hero"]
        self.assertEqual((item["trigger"], item["format"], item["rank"]), ("hero_x", "comfyui", "4"))
        path, converted = self.app.loras.ready(self.app.loras.items[item["id"]])
        self.assertEqual((path, converted, self.app.loras.ready(self.app.loras.items[item["id"]])[1]), ("converted/hero.safetensors", True, False))
        self.assertEqual(len([x for x in self.app.loras.scan() if x["id"] == item["id"]]), 1)
        self.assertEqual(self.app.loras.find("hero")["id"], item["id"])
        lora(extra / "ready.safetensors", SDCPP, seed=5)  # readable as it is, but outside the engine's folder
        self.app.loras.scan()
        path, converted = self.app.loras.ready(self.app.loras.find("ready"))
        self.assertTrue((self.dir / "loras" / path).is_file() and path.startswith("converted/") and not converted)

    def test_settings(self):
        c = self.app.config
        for bad in ({"threads": -1}, {"preview": "x"}, {"model": "../x"}, {"library_dirs": ["relative"]}, {"library_dirs": ["/nonexistent"]}, {"nope": 1}, {"embed": 1}):
            with self.assertRaises(ValueError, msg=str(bad)):
                c.update(bad)
        c.update({"threads": 4, "preview": "tae"})
        self.assertEqual(json.loads((self.dir / "webui" / "settings.json").read_text()), {"threads": 4, "preview": "tae"})


class Http(Folder):
    """The guards of the server, over a real connection."""

    def talk(self, *requests, token=None):
        async def run():
            app = server.App(self.dir, token)
            srv = await app.server.listen("127.0.0.1", 0)
            port = srv.sockets[0].getsockname()[1]
            out = []
            for method, path, headers, body in requests:
                reader, writer = await asyncio.open_connection("127.0.0.1", port)
                lines = {"Host": f"127.0.0.1:{port}", "Connection": "close", **headers}
                if body is not None:
                    lines["Content-Length"] = str(len(body))
                writer.write((f"{method} {path} HTTP/1.1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in lines.items()) + "\r\n").encode() + (body or b""))
                raw = await asyncio.wait_for(reader.read(), 5)
                head, _, rest = raw.partition(b"\r\n\r\n")
                out.append((int(head.split(b" ")[1]), head.decode("latin-1"), rest))
                writer.close()
            srv.close()
            await app.engine.close()
            app.library.close()
            return out
        return asyncio.run(run())

    def test_page_and_files(self):
        (self.dir / "outputs").mkdir()
        (self.dir / "outputs" / "a.png").write_bytes(png())
        lib = server.App(self.dir)
        lib.library.scan()
        uid = lib.library.rows()["rows"][0][0]
        lib.library.close()
        page, gz, whole, part, gone, up = self.talk(
            ("GET", "/", {}, None), ("GET", "/app.css", {"Accept-Encoding": "gzip"}, None), ("GET", f"/img/{uid}", {}, None),
            ("GET", f"/img/{uid}", {"Range": "bytes=0-7"}, None), ("GET", "/img/000000000000", {}, None), ("GET", "/../server.py", {}, None))
        self.assertEqual((page[0], gone[0], up[0]), (200, 404, 404))
        self.assertIn("Content-Security-Policy", page[1])
        self.assertIn("Content-Encoding: gzip", gz[1])
        self.assertEqual((whole[0], whole[2]), (200, png()))
        self.assertEqual((part[0], part[2]), (206, meta.PNG))

    def test_other_sites_are_kept_out(self):
        post = {"X-Anima": "1"}
        codes = [r[0] for r in self.talk(
            ("GET", "/api/state", {"Host": "evil.example"}, None), ("POST", "/api/scan", {}, b"{}"), ("POST", "/api/scan", {**post, "Origin": "http://evil.example"}, b"{}"),
            ("POST", "/api/scan", post, b"{}"), ("POST", "/api/settings", post, b"[1]"), ("POST", "/api/settings", post, b'{"threads": 9999}'), ("POST", "/api/upload/ref", post, b"not a picture"), ("GET", "/api/scan", {}, None))]
        self.assertEqual(codes, [403, 403, 403, 200, 400, 400, 415, 405])

    def test_token(self):
        ok, cookie, wrong, none = self.talk(
            ("GET", "/?token=s3cret", {"Host": "192.168.0.9:7860"}, None), ("GET", "/api/loras", {"Host": "192.168.0.9:7860", "Cookie": "anima=s3cret"}, None),
            ("GET", "/api/loras", {"Host": "192.168.0.9:7860", "Cookie": "anima=nope"}, None), ("GET", "/", {"Host": "192.168.0.9:7860"}, None), token="s3cret")
        self.assertEqual([r[0] for r in (ok, cookie, wrong, none)], [303, 200, 403, 403])
        self.assertIn("HttpOnly; SameSite=Strict", ok[1])

    def test_uploads(self):
        post = {"X-Anima": "1", "X-Name": "..%2F..%2Fmy lora.safetensors"}
        lora(self.dir / "src", COMFY)
        one, twice, bad, named = self.talk(
            ("POST", "/api/upload/lora", post, (self.dir / "src").read_bytes()), ("POST", "/api/upload/lora", post, (self.dir / "src").read_bytes()),
            ("POST", "/api/upload/lora", post, b"x" * 100), ("POST", "/api/upload/ref", post, png(text={"parameters": "secret"})))
        self.assertEqual([r[0] for r in (one, twice, bad, named)], [200, 200, 415, 200])
        self.assertEqual([p.name for p in (self.dir / "loras").iterdir()], ["my lora.safetensors"])
        name = json.loads(named[2])["name"]
        self.assertRegex(name, r"^[0-9a-f]{12}\.png$")
        self.assertEqual((self.dir / "refs" / name).read_bytes(), png())


class FastEngine(Folder):
    """The WebUI takes the engine of tools/build_fast.sh where it is installed and this CPU can run it."""

    def config(self, flags="avx512f avx512bw avx512dq avx512vl avx512_vnni avx512_bf16", fast=True, needs=None):
        for name in ["bin-lowmem"] + ["bin-fast"] * fast:
            (self.dir / name).mkdir(exist_ok=True)
            for program in ("sd-server", "sd-cli"):
                (self.dir / name / program).touch()
        if needs:
            (self.dir / "bin-fast" / ".cpu").write_text(needs)
        c = server.cfg.Config(self.dir)
        c.flags = set(flags.split())
        return c

    def test_choice(self):
        c = self.config()
        self.assertEqual((c.fast, c.bin.name), ("ready", "bin-fast"))
        c.update({"engine": "standard"})
        self.assertEqual(c.bin.name, "bin-lowmem")
        c.update({"engine": "auto"})
        self.assertEqual(c.bin.name, "bin-fast")

    def test_other_cpu(self):
        self.assertEqual(self.config("avx2").bin.name, "bin-lowmem")
        c = self.config(needs="avx512f avx512_made_up")
        self.assertEqual((c.fast, c.bin.name), ("possible", "bin-lowmem"))

    def test_not_installed(self):
        c = self.config(fast=False)
        self.assertEqual((c.fast, c.bin.name), ("possible", "bin-lowmem"))
        c.flags = {"avx2"}
        self.assertEqual(c.fast, "no")

    def test_only_fast_installed(self):
        c = self.config()
        (self.dir / "bin-lowmem" / "sd-cli").unlink()
        self.assertFalse([m for m in c.missing() if m.startswith("bin-")])

    def test_speeds_are_kept_apart(self):
        from app.jobs import Speed
        from app.library import Library
        c = self.config()
        lib = Library(c)
        lib.set_kv("speed", {"": 10.0, "decode:tae": 2.0})
        speed = Speed(lib, c)
        self.assertAlmostEqual(speed.rates[""], 5.5)  # a guess until the fast engine has drawn something
        speed.learn("", 4.0)
        self.assertEqual(speed.rates, {"": 4.0})
        c.update({"engine": "standard"})
        self.assertEqual(speed.rates[""], 10.0)
        self.assertEqual(Speed(lib, c).known["bin-fast"], {"": 4.0})


if __name__ == "__main__":
    unittest.main()
