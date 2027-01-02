#!/usr/bin/env python3
"""Tests of the WebUI server that need neither the models nor the engine.

usage: python3 webui/tests/test_webui.py
"""
import asyncio
import base64
import json
import os
import random
import shutil
import subprocess
import struct
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import zlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server  # noqa: E402  (also puts tools/ on the path)
import convert_lora  # noqa: E402
from app import meta, engine, config  # noqa: E402
from app.jobs import FIELDS, expand, first_pass, normalize  # noqa: E402
from app.timing import Timing, left  # noqa: E402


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


class PlatformVersion(unittest.TestCase):
    def test_linux_and_mac_baselines_are_distinct(self):
        with tempfile.TemporaryDirectory() as d:
            home = Path(d)
            marker = home / "bin-lowmem" / ".sd-tag"
            marker.parent.mkdir()
            with patch.object(config, "APPLE_SILICON", False):
                self.assertEqual(config.version(home), "?")
                for tag, expected in (("anima-lowmem-6", "1.2"), ("anima-lowmem-7", "1.3"),
                                      ("anima-lowmem-8", "1.5"), ("anima-lowmem-9", "1.6"), ("unknown", "?")):
                    marker.write_text(tag + "\n", encoding="utf-8")
                    self.assertEqual(config.version(home), expected)
            with patch.object(config, "APPLE_SILICON", True):
                self.assertEqual(config.version(home), "1.3")

    def test_mac_installed_revision(self):
        with tempfile.TemporaryDirectory() as d:
            home = Path(d)
            binary_dir = home / "bin-lowmem"
            binary_dir.mkdir()
            tag = binary_dir / ".sd-tag"
            revision = binary_dir / ".source-revision"
            new_revision = "38c71b9c8664349479c1d4187e51ae44b9a0d07d"
            with patch.object(config, "APPLE_SILICON", True):
                self.assertEqual(config.version(home), "1.3")
                for value, expected in (("mac-metal-c449be7456c9-20261231120000", "1.3"),
                                        ("anima-lowmem-9", "1.3"),
                                        ("mac-metal-38c71b9c8664-20270102120000", "1.6")):
                    tag.write_text(value + "\n", encoding="utf-8")
                    self.assertEqual(config.version(home), expected)
                revision.write_text("c449be7456c99cf9799ea38de7a3931758d34505", encoding="utf-8")
                self.assertEqual(config.version(home), "1.3")
                tag.unlink()
                revision.write_text(new_revision, encoding="utf-8")
                self.assertEqual(config.version(home), "1.6")


class Folder(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self._tmp.name).resolve()

    def tearDown(self):
        self._tmp.cleanup()


class MetalEngine(Folder):
    def test_tiny_vae_uses_metal_and_has_cpu_fallback(self):
        cfg = server.cfg.Config(self.dir)
        with patch.object(engine, "APPLE_SILICON", True), patch.dict(os.environ, {"ANIMA_VAE_CPU": "0"}):
            e = engine.Engine(cfg, lambda: None)
            self.assertNotIn("--backend", e._key(None)[0])
            self.assertIn("--taesd", e._key(None)[0])
            cfg.values["decoder"] = "vae"
            self.assertIn("vae=cpu", e._key(None)[0])
            cfg.values["decoder"] = "tae"
            with patch.dict(os.environ, {"ANIMA_VAE_CPU": "1"}):
                self.assertIn("vae=cpu", e._key(None)[0])


    def test_metal_profile_switches_snapref_and_respects_overrides(self):
        cfg = server.cfg.Config(self.dir)
        e = engine.Engine(cfg, lambda: None)
        ref = (1.0, "cs", 1)
        with patch.object(engine, "APPLE_SILICON", True), patch.object(engine, "verified_metal_host", return_value=True), patch.dict(os.environ, {}, clear=True):
            regular = dict(e._key(None)[1])
            snap = dict(e._key(ref)[1])
            self.assertEqual([regular[k] for k in ("ANIMA_METAL_TAE_BANDS", "ANIMA_METAL_WIDE_MM", "ANIMA_METAL_PHASE_MMAP")], ["1", "1", "1"])
            self.assertEqual([snap[k] for k in ("ANIMA_METAL_TAE_BANDS", "ANIMA_METAL_WIDE_MM", "ANIMA_METAL_PHASE_MMAP")], ["1", "0", "0"])
            self.assertEqual(regular["ANIMA_METAL_TAE_ENCODE_BANDS"], "1")
            self.assertEqual(snap["ANIMA_METAL_TAE_ENCODE_BANDS"], "1")
            for name in ("ANIMA_METAL_FA_Q16", "ANIMA_METAL_WIDE_MM_TAIL"):
                self.assertEqual(regular[name], "auto")
                self.assertEqual(snap[name], "0")
                with patch.dict(os.environ, {name: "1"}):
                    self.assertEqual(dict(e._key(ref)[1])[name], "1")
                with patch.dict(os.environ, {name: "0"}):
                    self.assertEqual(dict(e._key(None)[1])[name], "0")
            self.assertNotEqual(e._key(None), e._key(ref))
            with patch.dict(os.environ, {"ANIMA_METAL_WIDE_MM": "1", "ANIMA_METAL_TAE_BANDS": "0"}):
                snap = dict(e._key(ref)[1])
                self.assertEqual(snap["ANIMA_METAL_WIDE_MM"], "1")
                self.assertEqual(snap["ANIMA_METAL_TAE_BANDS"], "0")
            with patch.dict(os.environ, {"ANIMA_VAE_CPU": "1"}):
                self.assertEqual(dict(e._key(ref)[1])["ANIMA_METAL_TAE_BANDS"], "0")
                self.assertEqual(dict(e._key(ref)[1])["ANIMA_METAL_TAE_ENCODE_BANDS"], "0")
                self.assertEqual(dict(e._key(None)[1])["ANIMA_METAL_FA_Q16"], "0")
                self.assertEqual(dict(e._key(None)[1])["ANIMA_METAL_WIDE_MM_TAIL"], "0")
            with patch.dict(os.environ, {"ANIMA_METAL_TAE_ENCODE_BANDS": "0"}):
                self.assertEqual(dict(e._key(None)[1])["ANIMA_METAL_TAE_ENCODE_BANDS"], "0")
            with patch.dict(os.environ, {"ANIMA_METAL_PROFILE": "manual"}):
                self.assertNotIn("ANIMA_METAL_WIDE_MM", dict(e._key(None)[1]))
                self.assertNotIn("ANIMA_METAL_FA_Q16", dict(e._key(None)[1]))
                self.assertNotIn("ANIMA_METAL_WIDE_MM_TAIL", dict(e._key(None)[1]))
            cfg.values["model"] = "custom.gguf"
            self.assertNotIn("ANIMA_METAL_WIDE_MM", dict(e._key(None)[1]))

    def test_kirazuri_profile_matches_reference_and_restarts_engine(self):
        cfg = server.cfg.Config(self.dir)
        e = engine.Engine(cfg, lambda: None)
        with patch.object(engine, "APPLE_SILICON", True), patch.object(engine, "verified_metal_host", return_value=True), patch.dict(os.environ, {}, clear=True):
            regular = e._key(None)
            ref = e._key((1.0, "cs", .25))
            cfg.values["model"] = server.cfg.KIRAZURI_TURBO_MODEL
            other = e._key(None)
            self.assertNotEqual(regular[0], other[0])
            self.assertEqual(regular[1], other[1])
            self.assertEqual(ref[1], e._key((1.0, "cs", .25))[1])
            cfg.values["model"] = "unverified.gguf"
            self.assertNotIn("ANIMA_METAL_WIDE_MM", dict(e._key(None)[1]))

    def test_metal_profile_other_hosts_are_opt_in(self):
        cfg = server.cfg.Config(self.dir)
        e = engine.Engine(cfg, lambda: None)
        with patch.object(engine, "APPLE_SILICON", True), patch.object(engine, "verified_metal_host", return_value=False), patch.dict(os.environ, {}, clear=True):
            self.assertNotIn("ANIMA_METAL_WIDE_MM", dict(e._key(None)[1]))
            with patch.dict(os.environ, {"ANIMA_METAL_PROFILE": "auto"}):
                self.assertEqual(dict(e._key(None)[1])["ANIMA_METAL_WIDE_MM"], "1")
                for name in ("ANIMA_METAL_FA_Q16", "ANIMA_METAL_WIDE_MM_TAIL"):
                    self.assertEqual(dict(e._key(None)[1])[name], "0")
        with patch.object(engine, "APPLE_SILICON", False), patch.dict(os.environ, {"ANIMA_METAL_PROFILE": "auto"}, clear=True):
            self.assertNotIn("ANIMA_METAL_WIDE_MM", dict(e._key(None)[1]))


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

    def test_lineage_columns_are_explicit_without_schema_change(self):
        parent = "abc123abc123"
        for i, made in enumerate([
            {"source_uid": parent, "source_operation": "again"},
            {"source_uid": parent, "kind": "upscale", "scale": 4},
            {"source_uid": parent, "source_operation": "edit"},
            {"source_uid": parent, "kind": "ref"},
            {"source_uid": "not-uid", "source_operation": "again"},
        ]):
            uid = f"{i + 1:012x}"
            path = self.put(f"lineage-{i}.png")
            self.lib.add(uid, path, 32, 48, made, 1)
        data = self.lib.rows()
        rows = {r[0]: dict(zip(data["columns"], r)) for r in data["rows"]}
        self.assertEqual([(rows[f"{i+1:012x}"]["source_uid"], rows[f"{i+1:012x}"]["source_operation"]) for i in range(5)],
                         [(parent,"again"),(parent,"esrgan"),(parent,"edit"),(None,None),(None,None)])
        self.assertEqual(len({r["created"] for r in rows.values()}), 5)

    def test_lineage_root_survives_removed_intermediate(self):
        a,b,c = "abc111abc111","abc222abc222","abc333abc333"
        self.lib.add(a,self.put("root.png"),32,48,{},1)
        self.lib.add(b,self.put("child.png"),32,48,{"source_uid":a,"source_operation":"again","source_root":a},1)
        self.assertEqual(self.lib.lineage_root(b),a)
        self.lib.add(c,self.put("grandchild.png"),32,48,{"source_uid":b,"source_operation":"edit","source_root":self.lib.lineage_root(b)},1)
        self.lib._forget([b])
        self.assertEqual(self.lib.lineage_root(c),a)
        data=self.lib.rows()
        row=next(dict(zip(data["columns"],r)) for r in data["rows"] if r[0]==c)
        self.assertEqual(row["source_root"],a)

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

    def test_a_copy_without_dates_keeps_favourites(self):
        path = self.put("a.png")
        self.lib.scan()
        old = self.rows()["a.png"]
        self.lib.set_fav([old["uid"]], True)
        album = self.lib.album("create", [old["uid"]], name="x")
        os.utime(path, ns=(2 * 10 ** 18, 2 * 10 ** 18))  # as after cp -r
        self.assertEqual((self.lib.scan(), self.lib.scan()), (1, 0))
        new = self.rows()["a.png"]
        self.assertEqual((new["uid"], new["fav"], new["created"], new["albums"]), (old["uid"], 1, old["created"], [album]))
        self.put("a.png", prompt="another picture")
        self.lib.scan()
        new = self.rows()["another picture"]
        self.assertEqual((new["uid"] == old["uid"], new["fav"], new["albums"]), (False, 0, 0))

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

    def test_two_changes_with_the_same_date(self):
        folder, now = self.dir / "outputs", time.time_ns()
        self.put("a.png")
        os.utime(folder, ns=(now, now))
        self.assertEqual(self.lib.scan(), 1)
        self.put("b.png")
        os.utime(folder, ns=(now, now))  # as on a disk, or with a kernel, that keeps coarse dates
        self.assertEqual(self.lib.scan(full=False), 1)
        os.utime(folder, ns=(now - 10 ** 10, now - 10 ** 10))
        self.assertEqual((self.lib.scan(full=False), self.lib._dirs[str(folder)]), (0, now - 10 ** 10))  # and then it rests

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

    def test_purge_refuses_replacement_in_trash(self):
        path = self.put("trash.png")
        self.lib.scan()
        uid = self.rows()["trash.png"]["uid"]
        self.lib.trash([uid])
        trashed = self.lib.path(uid)
        trashed.write_bytes(png(128, 128))
        self.assertEqual(self.lib.purge([uid]), 0)
        self.assertTrue(trashed.exists())
        self.assertFalse(path.exists())

    def test_direct_purge_preserves_unselected_files_and_cleans_index(self):
        first, other = self.put("first.png"), self.put("other.png")
        self.lib.scan()
        uid = self.rows()["first.png"]["uid"]
        self.lib.album("create", [uid], name="sample")
        thumb = self.app.thumbs.path(uid)
        thumb.parent.mkdir(exist_ok=True)
        thumb.write_bytes(b"thumbnail")
        rev = self.lib.rev
        self.assertEqual(self.lib.purge([uid, uid], True), 1)
        self.assertFalse(first.exists())
        self.assertFalse(thumb.exists())
        self.assertTrue(other.exists())
        self.assertIsNone(self.lib.path(uid))
        self.assertEqual(self.lib.rows(rev)["gone"], [uid])
        self.assertEqual(self.lib.db.execute("SELECT count(*) FROM album_images").fetchone()[0], 0)
        self.assertEqual(self.lib.restore([uid]), [])
        self.assertEqual(self.lib.scan(), 0)

    def test_direct_purge_refuses_stale_and_escaping_paths(self):
        path = self.put("a.png")
        self.lib.scan()
        uid = self.rows()["a.png"]["uid"]
        path.write_bytes(png(128, 128))
        self.assertEqual(self.lib.purge([uid], True), 0)
        self.assertTrue(path.exists())
        outside = self.dir / "outside.png"
        outside.write_bytes(png())
        path.unlink()
        path.symlink_to(outside)
        self.assertEqual(self.lib.purge([uid], True), 0)
        self.assertTrue(outside.exists())
        with self.lib.db:
            self.lib.db.execute("UPDATE images SET path=? WHERE uid=?", (str(outside), uid))
        self.assertEqual(self.lib.purge([uid], True), 0)
        self.assertEqual(self.lib.purge(["../outside"], True), 0)
        self.assertTrue(outside.exists())
        self.assertIsNotNone(self.lib.path(uid))

    def test_purge_partial_io_failure_preserves_other_results(self):
        a,b,c=(self.put(name) for name in ("a.png","b.png","c.png"))
        self.lib.scan()
        ids=[self.rows()[path.name]["uid"] for path in (a,b,c)]
        rev=self.lib.rev
        thumb=self.app.thumbs.path(ids[0])
        thumb.parent.mkdir(exist_ok=True)
        thumb.write_bytes(b"cache")
        real_unlink=Path.unlink
        def unlink(path,*args,**kwargs):
            if path in (b,thumb):
                raise PermissionError("fixture failure")
            return real_unlink(path,*args,**kwargs)
        with patch.object(Path,"unlink",unlink):
            self.assertEqual(self.lib.purge(ids,True),2)
        self.assertFalse(a.exists())
        self.assertTrue(b.exists())
        self.assertFalse(c.exists())
        self.assertIsNone(self.lib.path(ids[0]))
        self.assertIsNotNone(self.lib.path(ids[1]))
        self.assertIsNone(self.lib.path(ids[2]))
        self.assertEqual(set(self.lib.rows(rev)["gone"]),{ids[0],ids[2]})

    def test_nested_folder_stays_watched_after_direct_purge(self):
        a,b=self.put("nested/a.png"),self.put("nested/b.png")
        old=time.time_ns()-10**10
        os.utime(a.parent,ns=(old,old))
        os.utime(a.parent.parent,ns=(old,old))
        self.lib.scan()
        uid=self.rows()["nested/a.png"]["uid"]
        self.assertEqual(self.lib.purge([uid],True),1)
        self.put("nested/c.png")
        os.utime(a.parent,ns=(old,old))
        self.assertEqual(self.lib.scan(full=False),1)
        self.assertIn("nested/c.png",self.rows())
        self.assertTrue(b.exists())

    def test_scan_retries_file_changed_while_metadata_read(self):
        path=self.put("changed.png")
        old=time.time_ns()-10**10
        os.utime(path.parent,ns=(old,old))
        real_read=meta.read
        def changed(p):
            info=real_read(p)
            if Path(p)==path:
                path.write_bytes(png(128,128,text={"parameters":"new fixture"}))
                os.utime(path,ns=(old+100_000,old+100_000))
            return info
        with patch.object(meta,"read",changed):
            self.assertEqual(self.lib.scan(),0)
        self.assertEqual(self.lib._dirs[str(path.parent)],0)
        self.assertEqual(self.lib.scan(full=False),1)
        self.assertEqual(self.rows()["new fixture"]["w"],128)

    def test_purge_trash_never_scans_remaining_trash(self):
        a,b=self.put("a.png"),self.put("b.png")
        self.lib.scan()
        u,v=(self.rows()[name]["uid"] for name in ("a.png","b.png"))
        self.assertEqual(self.lib.trash([u,v]),[u,v])
        self.assertEqual(self.lib.purge([u]),1)
        self.assertNotIn(str(self.app.config.trash),self.lib._dirs)
        self.lib._dirs[str(self.app.config.trash)]=0  # stale stamp from an older run
        self.assertEqual(self.lib.scan(full=False),0)
        self.assertEqual(len(self.lib.rows()["rows"]),1)
        self.assertTrue(self.rows()["b.png"]["trashed"])
        self.assertEqual(self.lib.path(v).parent,self.app.config.trash)

    def test_missing_source_cannot_be_trashed_or_restored_as_ghost(self):
        source=self.put("missing.png")
        self.lib.scan()
        uid=self.rows()["missing.png"]["uid"]
        away=self.dir/"away.png"
        source.rename(away)
        self.assertEqual(self.lib.trash([uid]),[])
        self.assertFalse(self.rows()["missing.png"]["trashed"])
        away.rename(source)
        self.lib.scan()
        self.assertEqual(self.lib.trash([uid]),[uid])
        self.lib.path(uid).rename(away)
        self.assertEqual(self.lib.restore([uid]),[])
        self.assertTrue(self.rows()["missing.png"]["trashed"])

    def test_trash_restore_partial_move_failure_commits_successful_items(self):
        paths=[self.put(name) for name in ("a.png","b.png","c.png")]
        self.lib.scan()
        ids=[self.rows()[p.name]["uid"] for p in paths]
        original=shutil.move
        def move(source,target,*args,**kwargs):
            if source == paths[1]:
                raise PermissionError("fixture move")
            return original(source,target,*args,**kwargs)
        with patch.object(shutil,"move",move):
            self.assertEqual(self.lib.trash(ids),[ids[0],ids[2]])
        self.assertTrue(paths[1].is_file())
        self.assertTrue(self.rows()["a.png"]["trashed"])
        self.assertFalse(self.rows()["b.png"]["trashed"])
        self.assertTrue(self.rows()["c.png"]["trashed"])
        denied=self.lib.path(ids[2])
        def restore(source,target,*args,**kwargs):
            if source == denied:
                raise PermissionError("fixture restore")
            return original(source,target,*args,**kwargs)
        with patch.object(shutil,"move",restore):
            self.assertEqual(self.lib.restore([ids[0],ids[2]]),[ids[0]])
        self.assertTrue(paths[0].is_file())
        self.assertFalse(self.rows()["a.png"]["trashed"])
        self.assertTrue(self.rows()["c.png"]["trashed"])

    def test_inaccessible_folder_keeps_index_and_retries(self):
        source=self.put("nested/a.png")
        self.lib.scan()
        uid=self.rows()["nested/a.png"]["uid"]
        old=time.time_ns()-10**10
        os.utime(source.parent,ns=(old,old))
        self.lib._dirs[str(source.parent)]=0
        scandir=os.scandir
        def blocked(path):
            if str(path)==str(source.parent):
                raise PermissionError("fixture directory")
            return scandir(path)
        with patch.object(os,"scandir",blocked):
            self.assertEqual(self.lib.scan(full=False),0)
            self.assertEqual(self.lib.scan(full=True),0)
        self.assertEqual(self.lib.path(uid),source)
        self.assertEqual(self.lib._dirs[str(source.parent)],0)
        self.put("nested/b.png")
        self.assertEqual(self.lib.scan(full=False),1)
        self.assertTrue(self.lib.path(uid).is_file())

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

    def test_model_switch_rejects_busy_queue_and_missing_model(self):
        from app.config import ANIMA_TURBO_MODEL, KIRAZURI_TURBO_MODEL
        for name in (ANIMA_TURBO_MODEL, KIRAZURI_TURBO_MODEL):
            with (self.dir / name).open("wb") as f: f.truncate(300_000_001)
        (self.dir / "bin-lowmem").mkdir()
        for name in ("bin-lowmem/sd-cli", "bin-lowmem/sd-server", "qwen3-q4.gguf", "vae.safetensors", "taew.safetensors"):
            (self.dir / name).touch()
        def post(path, value): return ("POST", path, {"X-Anima":"1"}, json.dumps(value).encode())
        answers = self.talk(post("/api/settings", {"model":"missing.gguf"}),
            post("/api/settings", {"model":KIRAZURI_TURBO_MODEL}),
            post("/api/generate", {"params":{"prompt":"fixture","width":512,"height":512}}),
            post("/api/settings", {"model":ANIMA_TURBO_MODEL}),
            post("/api/queue", {"action":"clear"}),
            post("/api/settings", {"model":ANIMA_TURBO_MODEL}))
        self.assertEqual([x[0] for x in answers], [400,200,200,400,200,200])
        self.assertEqual(json.loads(answers[-1][2])["settings"]["model"], ANIMA_TURBO_MODEL)

    def test_model_switch_blocked_for_running_and_saving_jobs(self):
        from app.config import KIRAZURI_TURBO_MODEL
        with (self.dir / KIRAZURI_TURBO_MODEL).open("wb") as f: f.truncate(300_000_001)
        make = server.App
        for state in ("current", "saving"):
            def active(*args, **kw):
                app = make(*args, **kw)
                if state == "current": app.queue.current = object()
                else: app.queue.saving.add(object())
                return app
            with patch.object(server, "App", side_effect=active):
                response = self.talk(("POST", "/api/settings", {"X-Anima":"1"}, json.dumps({"model": KIRAZURI_TURBO_MODEL}).encode()))
            self.assertEqual(response[0][0], 400)

    def test_recover_missing_selected_checkpoint(self):
        from app.config import ANIMA_TURBO_MODEL, KIRAZURI_TURBO_MODEL
        with (self.dir / ANIMA_TURBO_MODEL).open("wb") as f: f.truncate(300_000_001)
        config = server.cfg.Config(self.dir)
        server.cfg.write_json(config.data / "settings.json", {"model":KIRAZURI_TURBO_MODEL})
        config = server.cfg.Config(self.dir)
        self.assertIn(KIRAZURI_TURBO_MODEL, config.missing())
        config.update({"model":ANIMA_TURBO_MODEL})
        self.assertNotIn(KIRAZURI_TURBO_MODEL, config.missing())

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

    def test_lora_cover(self):
        folder = self.dir / "loras"
        folder.mkdir()
        model = folder / "sample.safetensors"
        lora(model, COMFY)
        cover = model.with_suffix(".png")
        cover.write_bytes(png())
        key = convert_lora.fingerprint(model, convert_lora.read_header(model)[2])
        scan = ("GET", "/api/loras", {}, None)
        get = ("GET", f"/lora-cover/{key}", {}, None)
        listing, image, unknown = self.talk(scan, get, ("GET", "/lora-cover/../sample.png", {}, None))
        self.assertIs(json.loads(listing[2])["loras"][0]["cover"], True)
        self.assertEqual((image[0], image[2], unknown[0]), (200, png(), 404))
        cover.rename(self.dir / "other.png")
        cover.symlink_to(self.dir / "other.png")
        listing, missing = self.talk(scan, get)
        self.assertIs(json.loads(listing[2])["loras"][0]["cover"], False)
        self.assertEqual(missing[0], 404)

    def test_other_sites_are_kept_out(self):
        post = {"X-Anima": "1"}
        codes = [r[0] for r in self.talk(
            ("GET", "/api/state", {"Host": "evil.example"}, None), ("POST", "/api/scan", {}, b"{}"), ("POST", "/api/scan", {**post, "Origin": "http://evil.example"}, b"{}"),
            ("POST", "/api/scan", post, b"{}"), ("POST", "/api/settings", post, b"[1]"), ("POST", "/api/settings", post, b'{"threads": 9999}'), ("POST", "/api/upload/ref", post, b"not a picture"), ("GET", "/api/scan", {}, None))]
        self.assertEqual(codes, [403, 403, 403, 200, 400, 400, 415, 405])

    def test_estimate(self):
        def ask(params):
            return "POST", "/api/estimate", {"X-Anima": "1"}, json.dumps({"params": params}).encode()
        wide = {"width": 832, "height": 1216}
        self.assertEqual(json.loads(self.talk(ask([wide]))[0][2]), {"seconds": [None]})
        app = server.App(self.dir)
        Computer(app.queue.timing).draw(**wide)
        app.library.close()
        good, bad = self.talk(ask([wide, {**wide, "steps": 8}, {**wide, "steps": 0}, {"width": "x"}]), ask("x"))
        seconds = json.loads(good[2])["seconds"]
        self.assertLess(seconds[0], seconds[1])
        self.assertEqual((seconds[2:], bad[0]), ([None, None], 400))

    def test_direct_purge_http_and_thumbnail(self):
        (self.dir / "outputs").mkdir()
        path = self.dir / "outputs" / "a.png"
        path.write_bytes(png())
        app = server.App(self.dir)
        app.library.scan()
        uid = app.library.rows()["rows"][0][0]
        thumb = app.thumbs.path(uid)
        thumb.parent.mkdir(exist_ok=True)
        thumb.write_bytes(b"thumbnail")
        app.library.close()
        def purge(direct=None, headers=None):
            body = {"uids": [uid]}
            if direct is not None:
                body["direct"] = direct
            return ("POST", "/api/images/purge", {"X-Anima": "1"} if headers is None else headers, json.dumps(body).encode())
        legacy, truthy, unauthorized, good, after, cached = self.talk(
            purge(), purge("true"), purge(True, {}), purge(True),
            ("GET", f"/img/{uid}", {}, None), ("GET", f"/thumb/{uid}", {}, None))
        self.assertEqual((json.loads(legacy[2])["done"], json.loads(truthy[2])["done"], unauthorized[0]), (0, 0, 403))
        self.assertEqual((good[0], json.loads(good[2])["done"], after[0], cached[0]), (200, 1, 404, 404))
        self.assertFalse(path.exists())
        self.assertFalse(thumb.exists())

    def test_cached_thumbnail_for_offline_indexed_drive(self):
        app=server.App(self.dir)
        drive=self.dir/"drive"
        drive.mkdir()
        source=drive/"sample.png"
        source.write_bytes(png())
        app.config.values["library_dirs"]=[str(drive)]
        app.library.scan()
        uid=app.library.rows()["rows"][0][0]
        thumb=app.thumbs.path(uid)
        thumb.parent.mkdir(exist_ok=True)
        thumb.write_bytes(b"fixture thumbnail")
        app.library.close()
        drive.rename(self.dir/"offline")
        cached=self.talk(("GET",f"/thumb/{uid}",{},None))[0]
        self.assertEqual((cached[0],cached[2]),(200,b"fixture thumbnail"))
        thumb.unlink()
        missing=self.talk(("GET",f"/thumb/{uid}",{},None))[0]
        self.assertEqual(missing[0],404)

    def test_images_cache_tag_includes_schema_and_server_epoch(self):
        app=server.App(self.dir)
        old_tag=f'"{app.library.rev}"'
        app.library.close()
        first=self.talk(("GET","/api/images",{"If-None-Match":old_tag},None))[0]
        self.assertEqual(first[0],200)
        tag=next(line.split(":",1)[1].strip() for line in first[1].splitlines() if line.lower().startswith("etag:"))
        self.assertNotEqual(tag,old_tag)
        second=self.talk(("GET","/api/images",{"If-None-Match":tag},None))[0]
        self.assertEqual(second[0],200)  # restarted process, even if the DB revision is unchanged

    def test_edit_source_reverified_after_restart_and_rejects_mismatch(self):
        app=server.App(self.dir)
        source=self.dir/"outputs"/"source.png"
        source.write_bytes(png(text={"parameters":"fixture source"}))
        other=self.dir/"outputs"/"other.png"
        other.write_bytes(png(color=(11,22,33)))
        uid,wrong="abc123abc123","abc123abc124"
        app.library.add(uid,source,64,96,{},1)
        app.library.add(wrong,other,64,96,{},1)
        name=app._store(app.config.inputs,source.read_bytes())
        mask=app._store(app.config.inputs,png(color=(255,255,255)))
        target=app.config.inputs/name
        app.library.close()
        def ask(src):
            return ("POST","/api/generate",{"X-Anima":"1"},json.dumps({"params":{"prompt":"fixture","init":name,"mask":mask},"edit_source":src}).encode())
        with patch.object(server.cfg.Config,"missing",return_value=[]):
            ok,bad=self.talk(ask(uid),ask(wrong))
            self.assertEqual(ok[0],200)
            self.assertEqual(bad[0],409)
            self.assertEqual(json.loads(bad[2])["error"],"edit_source_unverified")
            target.write_bytes(png(color=(99,99,99)))
            self.assertEqual(self.talk(ask(uid))[0][0],409)

    def test_upscale_route(self):
        from app import jobs
        app = server.App(self.dir)
        source = self.dir / "outputs" / "sample.png"
        source.write_bytes(png(832, 1216))
        uid = "abc123abc123"
        app.library.add(uid, source, 832, 1216, {}, 1)
        rows = app.library.rows()
        self.assertEqual(rows["rows"][0][rows["columns"].index("png")], 1)
        app.library.close()
        def ask(uid):
            return "POST", "/api/upscale", {"X-Anima": "1"}, json.dumps({"uid": uid}).encode()
        self.assertEqual(self.talk(ask(uid))[0][0], 400)
        (self.dir / "upscalers").mkdir()
        (self.dir / "upscalers" / jobs.ESRGAN_MODEL).touch()
        (self.dir / "bin-lowmem").mkdir()
        (self.dir / "bin-lowmem" / "sd-cli").touch()
        with patch.object(jobs, "APPLE_SILICON", True):
            self.assertEqual([x[0] for x in self.talk(ask(uid), ask("../outside"), ask("000000000000"))],
                             [200, 400, 400])
            source.write_bytes(png(1217, 32))
            self.assertEqual(self.talk(ask(uid))[0][0], 400)

    def test_upscale_authentication(self):
        body = json.dumps({"uid": "abc123abc123"}).encode()
        result = self.talk(("POST", "/api/upscale", {"Host": "192.168.0.9:7860", "X-Anima": "1"}, body), token="secret")
        self.assertEqual(result[0][0], 403)

    def test_token(self):
        ok, cookie, wrong, none = self.talk(
            ("GET", "/?token=s3cret", {"Host": "192.168.0.9:7860"}, None), ("GET", "/api/loras", {"Host": "192.168.0.9:7860", "Cookie": "anima=s3cret"}, None),
            ("GET", "/api/loras", {"Host": "192.168.0.9:7860", "Cookie": "anima=nope"}, None), ("GET", "/", {"Host": "192.168.0.9:7860"}, None), token="s3cret")
        self.assertEqual([r[0] for r in (ok, cookie, wrong, none)], [303, 200, 403, 403])
        self.assertIn("HttpOnly; SameSite=Strict", ok[1])

    def test_explicit_lan_interface_list(self):
        self.assertEqual(server.lan_bind_addresses("192.0.2.100"), ["192.0.2.100"])
        self.assertEqual(server.lan_bind_addresses("192.0.2.100, 100.64.0.100,192.0.2.100"),
                         ["192.0.2.100", "100.64.0.100"])
        for bad in ("0.0.0.0", "192.0.2.100,0.0.0.0", "127.0.0.1", "224.0.0.1",
                    "192.0.2.100,", "::1", "192.0.2.100,not-an-ip"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                server.lan_bind_addresses(bad)

    def test_personal_tags_are_optional_and_authenticated(self):
        folder = self.dir / "webui"
        folder.mkdir(exist_ok=True)
        tag = folder / "personal-tags.txt"
        request = ("GET", "/personal-tags.txt", {}, None)
        self.assertEqual(self.talk(request)[0][0], 404)
        payload = "# Test\nexample tag|example name\n".encode()
        tag.write_bytes(payload)
        host = {"Host": "192.0.2.100:7860"}
        denied, allowed = self.talk(
            ("GET", "/personal-tags.txt", host, None),
            ("GET", "/personal-tags.txt", {**host, "Cookie": "anima=fixture-token"}, None),
            token="fixture-token")
        self.assertEqual(denied[0], 403)
        self.assertEqual((allowed[0], allowed[2]), (200, payload))
        self.assertIn("Cache-Control: no-store", allowed[1])
        private = folder / "fixture.txt"
        tag.rename(private)
        try:
            tag.symlink_to(private)
        except OSError:
            self.skipTest("symlinks unavailable")
        self.assertEqual(self.talk(request)[0][0], 404)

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


class WaitingCancel(Folder):
    def test_waiting_cancel_never_stops_active(self):
        async def run():
            app = server.App(self.dir)
            try:
                app.queue.submit({"prompt": "fixture"}, 3)
                active = app.queue.current = app.queue.waiting.popleft()
                pending = app.queue.waiting[0]
                app.queue.act("cancel_waiting", active.id)
                self.assertIs(app.queue.current, active)
                self.assertFalse(active.cancel.is_set())
                self.assertEqual(len(app.queue.waiting), 2)
                app.queue.act("cancel_waiting", pending.id)
                self.assertEqual(len(app.queue.waiting), 1)
                self.assertFalse(active.cancel.is_set())
                app.queue.act("cancel_waiting", None)
                self.assertEqual(len(app.queue.waiting), 1)
                app.queue.act("cancel", active.id)
                self.assertTrue(active.cancel.is_set())
            finally:
                app.library.close()
        asyncio.run(run())

    def test_cancelling_operation_allows_new_submission(self):
        async def run():
            app=server.App(self.dir)
            q=app.queue
            try:
                key="abc123abc123:again:1"
                first=q.submit({"prompt":"fixture"},origin=key)
                q.current=q.waiting.popleft()
                q.act("cancel",q.current.id)
                self.assertNotIn(key,q.operations())
                second=q.submit({"prompt":"fixture"},origin=key)
                self.assertNotEqual(second,first)
                self.assertEqual(q.operations()[key],second)
            finally:
                app.library.close()
        asyncio.run(run())

    def test_origin_dedup_until_waiting_drawing_and_saving_end(self):
        async def run():
            app = server.App(self.dir)
            q = app.queue
            key = "abc123abc123:again:1"
            try:
                first = q.submit({"prompt": "fixture"}, origin=key)
                self.assertEqual(q.submit({"prompt": "fixture"}, origin=key), first)
                self.assertEqual(q.status()["operations"][key], first)
                self.assertEqual(len(q.waiting), 1)
                other = q.submit({"prompt": "fixture"}, origin="abc123abc123:vary:1")
                self.assertNotEqual(other, first)
                q.current = q.waiting.popleft()
                self.assertEqual(q.submit({"prompt": "fixture"}, origin=key), first)
                q.saving_jobs[q.current.id] = q.current
                q.current = None
                self.assertEqual(q.submit({"prompt": "fixture"}, origin=key), first)
                saved = q.saving_jobs.pop(first[0])
                q.result(saved, "abc123abc124")
                self.assertEqual(q.status()["results"][key]["uid"], "abc123abc124")
                next_ids = q.submit({"prompt": "fixture"}, origin=key)
                self.assertNotEqual(next_ids, first)
                q.act("cancel_waiting", next_ids[0])
                self.assertNotIn(key, q.status()["operations"])
                with self.assertRaises(ValueError):
                    q.submit({"prompt": "fixture"}, origin="invalid")
                with self.assertRaises(ValueError):
                    q.submit({"prompt": "fixture"}, origin=key, repeat=True)
            finally:
                app.library.close()
        asyncio.run(run())


class Upscale(Folder):
    def prepare(self):
        from app import jobs
        app = server.App(self.dir)
        source = self.dir / "outputs" / "source.png"
        source.write_bytes(png(32, 48))
        uid = "abc123abc123"
        app.library.add(uid, source, 32, 48, {}, 1)
        model = self.dir / "upscalers" / jobs.ESRGAN_MODEL
        model.parent.mkdir()
        model.touch()
        cli = self.dir / "bin-lowmem" / "sd-cli"
        cli.parent.mkdir()
        return app, source, uid, cli

    def test_saved_as_separate_png(self):
        from app import jobs
        async def run():
            app, source, uid, cli = self.prepare()
            cli.write_text(f"#!{sys.executable}\nimport sys, pathlib, base64\npathlib.Path(sys.argv[sys.argv.index('-o')+1]).write_bytes(base64.b64decode({base64.b64encode(png(128,192)).decode()!r}))\n")
            cli.chmod(0o700)
            async def thumb(*_):
                pass
            app.thumbs.get = thumb
            app.config.values["nice"] = 0
            app.config.values["format"] = "jpeg"
            try:
                before = source.read_bytes()
                app.queue.submit_upscale(uid)
                job = app.queue.waiting.pop()
                self.assertIsNone(app.queue.estimate([job.params])[0])
                await app.queue._upscale(job)
                self.assertEqual(source.read_bytes(), before)
                files = list(app.config.outputs.rglob("upscale-*.png"))
                self.assertEqual(len(files), 1)
                info = meta.read(files[0])
                self.assertEqual((info["w"], info["h"]), (128,192))
                self.assertEqual(json.loads(info["text"][meta.OWN])["source_uid"], uid)
            finally:
                await app.engine.close()
                app.library.close()
        with patch.object(jobs, "APPLE_SILICON", True):
            asyncio.run(run())

    def test_real_tile_progress_parser(self):
        from app.jobs import esrgan_tile_progress
        log = self.dir / "progress.log"
        log.write_bytes(b"  |########| 1/100 - 100MB/s\rnoise 90/100 - 1s/it\n")
        self.assertEqual(esrgan_tile_progress(log), (0, 0))
        log.write_bytes(b"x"*17000 + b"\r  |=====>  | 1/9 -   1.26s/it\x1b[K\r  |>  |  2/9 -   1.67it/s - ETA 00:56\x1b[K")
        self.assertEqual(esrgan_tile_progress(log), (2, 9))
        log.write_bytes(b"  |==> | 1/9 - 1.00s/it\r  |==> | 7/8 - 1.00s/it\r  |===| 10/9 - 1.00s/it")
        self.assertEqual(esrgan_tile_progress(log, (2, 9)), (2, 9))

    def test_upscale_progress_success_and_failure(self):
        from app import jobs
        async def run(fail):
            app, source, uid, cli = self.prepare()
            payload = base64.b64encode(png(128,192)).decode()
            cli.write_text(f"#!{sys.executable}\nimport sys, pathlib, base64, time\n"
                           "print('  |====> | 1/2 - 0.50s/it', end='\\r', flush=True)\ntime.sleep(.5)\n"
                           "print('  |=====| 2/2 - 0.50s/it', flush=True)\ntime.sleep(.3)\n"
                           + ("sys.exit(1)\n" if fail else f"pathlib.Path(sys.argv[sys.argv.index('-o')+1]).write_bytes(base64.b64decode({payload!r}))\n"))
            cli.chmod(0o700)
            events = []
            app.queue.publish = lambda name, value: events.append((name, dict(value)))
            async def thumb(*_): pass
            app.thumbs.get = thumb
            app.config.values["nice"] = 0
            try:
                app.queue.submit_upscale(uid)
                job = app.queue.waiting.pop()
                if fail:
                    with self.assertRaises(engine.EngineError):
                        await app.queue._upscale(job)
                else:
                    await app.queue._upscale(job)
                p = [value for name, value in events if name == "progress"]
                self.assertEqual(p[0]["total"], 0)
                self.assertIn((1,2), [(v["step"],v["total"]) for v in p])
                self.assertIn((2,2), [(v["step"],v["total"]) for v in p])
                self.assertEqual(any(v["stage"] == "upscale_done" for v in p), not fail)
                self.assertEqual(any(name == "done" for name, _ in events), not fail)
                self.assertEqual(len(list(app.config.outputs.rglob("upscale-*.png"))), int(not fail))
            finally:
                await app.engine.close()
                app.library.close()
        with patch.object(jobs, "APPLE_SILICON", True):
            asyncio.run(run(False))
            shutil.rmtree(self.dir / "webui")
            shutil.rmtree(self.dir / "outputs")
            shutil.rmtree(self.dir / "upscalers")
            shutil.rmtree(self.dir / "bin-lowmem")
            asyncio.run(run(True))

    def test_streamed_output_strips_metadata_and_rejects_invalid_png(self):
        source = self.dir / "source.png"
        target = self.dir / "target.png"
        image = png(128, 192, text={"dgl": "/local/private/path"})
        source.write_bytes(image)
        meta.copy_png_with_text(source, target, {}, (128, 192))
        self.assertEqual(target.read_bytes(), meta.png_with_text(image, {}))
        for broken in (image[:-12], image[:-1], image[:-13] + b"X" + image[-12:]):
            source.write_bytes(broken)
            with self.assertRaises(ValueError):
                meta.copy_png_with_text(source, target, {}, (128, 192))
        source.write_bytes(image)
        with self.assertRaises(ValueError):
            meta.copy_png_with_text(source, target, {}, (128, 193))

    def test_cancel_reaps_guard_and_publishes_nothing(self):
        from app import jobs
        async def run():
            app, source, uid, cli = self.prepare()
            marker = self.dir / "pid"
            cli.write_text(f"#!{sys.executable}\nimport os, pathlib, signal, time\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\npathlib.Path({str(marker)!r}).write_text(str(os.getpid()))\ntime.sleep(60)\n")
            cli.chmod(0o700)
            app.config.values["nice"] = 0
            try:
                app.queue.submit_upscale(uid)
                job = app.queue.waiting.pop()
                task = asyncio.create_task(app.queue._upscale(job))
                for _ in range(100):
                    if marker.exists():
                        break
                    await asyncio.sleep(.02)
                self.assertTrue(marker.exists())
                job.cancel.set()
                with self.assertRaises(engine.Cancelled):
                    await asyncio.wait_for(task, 5)
                self.assertFalse(list(app.config.outputs.rglob("upscale-*.png")))
                with self.assertRaises(ProcessLookupError):
                    os.kill(int(marker.read_text()), 0)
                self.assertFalse(list(app.config.data.glob("anima-upscale-*")))
            finally:
                await app.engine.close()
                app.library.close()
        with patch.object(jobs, "APPLE_SILICON", True):
            asyncio.run(run())


class Drawing(Folder):
    """The whole way of a picture, with programs in place of sd-server and sd-cli that draw nothing."""
    SERVER = """#!{python}
import base64, json, socketserver, sys
from http.server import BaseHTTPRequestHandler


class Handler(BaseHTTPRequestHandler):
    def answer(self, status, value):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self.answer(202, {{"id": "1"}})

    def do_GET(self):
        self.answer(200, {{"status": "completed", "result": {{"images": [{{"b64_json": "{picture}"}}]}}}})

    def log_message(self, *args):
        pass


socketserver.UnixStreamServer(sys.argv[sys.argv.index("--listen-ip") + 1], Handler).serve_forever()
"""

    def install(self, release):
        """What install.sh does."""
        folder = self.dir / "bin-lowmem"
        folder.mkdir(exist_ok=True)
        (folder / ".sd-tag").write_text(release + "\n")
        for name, text in (("sd-server", self.SERVER.format(python=sys.executable, picture=base64.b64encode(png()).decode())), ("sd-cli", "#!/bin/sh\n")):
            (folder / name).write_text(text)
            (folder / name).chmod(0o755)

    def test_a_new_release_draws_the_next_picture(self):
        async def run():
            app = server.App(self.dir)
            worker = asyncio.ensure_future(app.queue.run())
            engines, wanted = [], normalize({"prompt": "x"})

            async def draw():
                n = len(app.library.rows()["rows"])
                known = app.queue.timing.total(wanted) is not None
                app.queue.submit({"prompt": "x", "seed": n})
                for _ in range(500):
                    if len(app.library.rows()["rows"]) > n and not app.queue.current:
                        break
                    await asyncio.sleep(0.01)
                engines.append((app.engine.proc and app.engine.proc.pid, known))
            try:
                self.install("one")
                await draw()
                await draw()
                self.install("two")
                await draw()
                await draw()
                while app.thumbs.workers:
                    await asyncio.sleep(0.01)
            finally:
                worker.cancel()
                await app.engine.close()
                app.library.close()
            return engines
        pids, known = zip(*asyncio.run(run()))
        self.assertTrue(pids[0] == pids[1] != pids[2] == pids[3] and all(pids), pids)
        self.assertEqual(known, (False, True, False, True))  # how long it takes is measured anew, too
        made = sorted((self.dir / "outputs").rglob("*.png"))
        self.assertEqual([meta.settings(meta.read(f))["seed"] for f in made], [0, 1, 2, 3])


class Computer:
    """One that does not exist: draws in no time and reports its steps as sd-server does.

    A run of the model takes power * megapixels ** curve seconds, the finish decode seconds for every megapixel."""

    def __init__(self, timing, power=9.0, curve=1.15, decode=3.0, start=0.5, disk=0.0, noise=0.03, tiles=0):
        self.timing, self.power, self.curve, self.decode, self.start, self.disk = timing, power, curve, decode, start, disk
        self.noise, self.tiles, self.rng, self.cold, self.slower = noise, tiles, random.Random(4), True, 1.0

    def draw(self, look=0.12, whole=True, **settings):
        """Returns (seconds it took, seconds promised beforehand, [(seconds shown to be left, seconds really left), ...])."""
        p = normalize({"prompt": "x", **settings})
        tiled = bool(self.tiles)
        promised, clock = self.timing.total(p, tiled), self.timing.clock(p, 0.0, cold=self.cold, tiled=tiled)
        t, reports = self.start if self.cold else 0.05, []

        def takes(seconds):
            return seconds * self.slower * (1 + self.rng.uniform(-self.noise, self.noise))
        for n, stage in enumerate(clock.stages, 1):
            reports.append((t, "preparing", n, None, None))
            for i, (_, size, _) in enumerate(stage, 1):
                t += takes(self.power * size ** self.curve * (1.25 if p["loras"] else 1)) + (self.disk if self.cold else 0)
                self.cold = False
                reports.append((t, "sampling", n, i, len(stage)))
        reports.append((t, "vae_decode", n, None, None))
        finish = takes(self.decode * p["width"] * p["height"] / 1e6)
        for i in range(self.tiles):
            t += finish / self.tiles
            reports.append((t, "tiling", n, i + 1, self.tiles))
        end = t if self.tiles else t + finish
        shown, k, number = [], 0, clock.time(0.0)
        at = now = look
        while now < end:
            while k < len(reports) and reports[k][0] <= now:
                k += 1
            if k:
                _, what, n, done, count = reports[k - 1]
                clock.see({"stage": what, "pass": n, "completed": done, "total": count}, now - look / 2)
                number, at = clock.time(now), now
            for later in (0, look / 2):  # the page counts on between two looks
                if number and now + later < end:
                    shown.append((left(number[0] + now + later - at, *number[1:]), end - now - later))
            now += look
        clock.learn(end, whole)
        return end, promised, shown


def off(drawn) -> float:
    """How far the number shown was from the truth, on average, as a share of the whole time."""
    end, _, shown = drawn
    return sum(abs(a - b) for a, b in shown) / len(shown) / end


class Times(Folder):
    """The time left: it has to be right on computers that are nothing like the one it was written on."""
    WIDE, SMALL = {"width": 832, "height": 1216}, {"width": 512, "height": 512}
    LORA = {"loras": [{"id": "a", "name": "a", "weight": 1}]}

    def setUp(self):
        super().setUp()
        self.config = server.cfg.Config(self.dir)
        self.library = server.Library(self.config)
        self.timing = Timing(self.library, self.config)

    def tearDown(self):
        self.library.close()
        super().tearDown()

    def test_every_computer(self):
        for name, how in {"fast": {"power": 0.9, "decode": 0.3}, "slow": {"power": 40, "decode": 15, "start": 6}, "as here": {"power": 2.9, "decode": 0.8},
                          "large pictures are hard": {"curve": 1.5}, "and easy": {"curve": 1.0}, "a slow finish": {"decode": 15}, "a quick one": {"decode": 0.4},
                          "a slow disk": {"disk": 15}, "uneven": {"noise": 0.2}}.items():
            with self.subTest(name):
                self.timing.known = []
                pc = Computer(self.timing, **how)
                end, promised, shown = pc.draw(**self.WIDE)
                self.assertIsNone(promised)
                self.assertGreater(end - shown[0][1], end * 0.05)  # no number before there is something to go by
                pc.draw(**self.WIDE)
                for settings in (self.WIDE, self.SMALL, {**self.WIDE, "steps": 12}, {**self.WIDE, **self.LORA}, {**self.WIDE, **self.LORA}, self.WIDE):
                    drawn = pc.draw(**settings)
                    self.assertLess(abs(drawn[1] / drawn[0] - 1), 0.25, settings)
                    self.assertLess(off(drawn), 0.12, settings)
                self.assertLess(abs(drawn[1] / drawn[0] - 1), 0.12)

    def test_the_finish_is_learned_though_the_last_step_is_never_seen(self):
        # the engine goes from the last step to the finish between two looks: once, nothing was learned from that,
        # and a made-up 17 seconds were promised for it ever after
        pc = Computer(self.timing, power=2.9, decode=0.8)
        for _ in range(3):
            end, promised, shown = pc.draw(**self.WIDE, **self.LORA)
        self.assertLess(abs(promised - end), 0.5)
        self.assertLess(max(abs(a - b) for a, b in shown), 1.0)
        rate = {e[0]: e[4] for e in self.timing.known if e[0] == "end"}
        self.assertAlmostEqual(rate["end"], 0.8, delta=0.15)

    def test_slower_all_at_once(self):
        pc = Computer(self.timing)
        for _ in range(3):
            pc.draw(**self.WIDE)
        pc.slower = 2.0  # a laptop goes from its charger to the battery
        first, second, third = (pc.draw(**self.WIDE, steps=8) for _ in range(3))
        self.assertLess(off(first), 0.3)  # put right while it is drawn
        self.assertLess(abs(second[1] / second[0] - 1), 0.2)
        self.assertLess(abs(third[1] / third[0] - 1), 0.1)
        self.assertLess(abs(pc.draw(**self.SMALL)[1] / pc.draw(**self.SMALL)[0] - 1), 0.25)  # what was not drawn since, too

    def test_other_settings_are_measured_anew(self):
        pc = Computer(self.timing)
        for _ in range(2):
            pc.draw(**self.WIDE)
        before = self.timing.total(normalize({"prompt": "x", **self.WIDE}))
        self.config.values["threads"] = 2
        pc.power, pc.decode = 60, 20
        end, promised, shown = pc.draw(**self.WIDE)
        self.assertIsNone(promised)
        self.assertLess(abs(shown[-1][0] - shown[-1][1]), end * 0.05)
        self.assertLess(abs(self.timing.total(normalize({"prompt": "x", **self.WIDE})) / end - 1), 0.1)
        self.config.values["threads"] = 0
        self.assertAlmostEqual(self.timing.total(normalize({"prompt": "x", **self.WIDE})), before)

    def test_kept_for_this_computer_only(self):
        Computer(self.timing).draw(**self.WIDE)
        again = Timing(self.library, self.config)
        p = normalize({"prompt": "x", **self.WIDE})
        self.assertAlmostEqual(again.total(p), self.timing.total(p), places=2)
        self.library.set_kv("timing", {**self.library.kv("timing"), "computer": 1})
        self.assertIsNone(Timing(self.library, self.config).total(p))

    def test_a_disk_that_has_to_be_read(self):
        pc = Computer(self.timing)
        for _ in range(3):
            end = pc.draw(**self.SMALL)[0]
        pc.cold, pc.disk = True, 30.0
        self.assertGreater(pc.draw(**self.SMALL)[0], 30)
        self.assertLess(abs(pc.draw(**self.SMALL)[1] / end - 1), 0.1)
        pc.cold = True
        pc.draw(**self.SMALL, steps=1)  # nothing but the first step: it is left out
        self.assertLess(abs(pc.draw(**self.SMALL)[1] / end - 1), 0.1)

    def test_a_finish_in_tiles(self):
        self.config.values["decoder"] = "vae"
        pc = Computer(self.timing, power=2.9, decode=45, tiles=40)
        first, second = pc.draw(**self.WIDE), pc.draw(**self.WIDE)
        self.assertLess(off(first), 0.3)
        self.assertLess(off(second), 0.05)
        clock = self.timing.clock(normalize({"prompt": "x", **self.WIDE}))
        self.assertEqual(clock.see({"stage": "tiling", "pass": 2, "completed": 12, "total": 40}, 9.0), ("decode", 2, 12, 40))

    def test_cancelled(self):
        pc = Computer(self.timing)
        pc.draw(**self.WIDE)
        clock = self.timing.clock(normalize({"prompt": "x", **self.WIDE, "steps": 12}), 0.0)
        for i in range(1, 5):
            clock.see({"stage": "sampling", "pass": 1, "completed": i, "total": 12}, i * 4.0)
        known = len(self.timing.known)
        clock.learn(17.0, whole=False)
        self.assertEqual(len(self.timing.known), known)
        small = next(e for e in self.timing.known if e[0] == "step" and e[3] < 0.3)
        self.assertAlmostEqual(small[4] * small[3] * (1 + small[3] / 3), 4.0, delta=0.8)  # the four steps count

    def test_work_of_the_steps(self):
        def units(**settings):
            stages = self.timing.steps(normalize({"prompt": "x", **settings}))
            return [[round(u / stage[0][2], 2) for _, _, u in stage] for stage in stages]
        self.assertEqual(units(**self.SMALL), [[1, 1, 1, 1]])
        self.assertEqual(units(**self.SMALL, sampler="heun"), [[1, 1, 1, 0.5]])  # the last step runs the model once
        self.assertEqual(units(**self.SMALL, sampler="dpm++2s_a"), [[1, 2, 2, 1]])
        self.assertEqual([len(s) for s in units(**self.WIDE, steps=12, hires_steps=2)], [12, 2])
        self.assertEqual(units(**self.SMALL, sigmas="1.0, 0.6, 0.2, 0"), [[1, 1, 1]])

    def test_any_report_at_any_time(self):
        rng = random.Random(3)
        for _ in range(300):
            p = normalize({"prompt": "x", **rng.choice((self.WIDE, self.SMALL)), "steps": rng.randint(1, 5), "hires_steps": rng.randint(1, 3)})
            clock, now = self.timing.clock(p, 0.0, cold=rng.random() < 0.5), 0.0
            for _ in range(rng.randint(0, 12)):
                now += rng.random()
                count = rng.choice((None, 0, 1, 4, 7, 64))
                clock.see({"stage": rng.choice(("waiting", "loading", "preparing", "sampling", "vae_encode", "vae_decode", "tiling", "encoding", "news")),
                           "pass": rng.choice((None, 0, 1, 2, 3)), "completed": count and rng.randint(0, count), "total": count}, now)
                number = clock.time(now)
                self.assertTrue(number is None or left(*number) >= 0)
            clock.learn(now, rng.random() < 0.7)
            clock.time(now + 0.1)
        self.assertTrue(all(0 < e[4] < 1e4 for e in self.timing.known))
        self.assertLessEqual(len(self.timing.known), 80)


class TagEditor(unittest.TestCase):
    def test_node_regressions(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("Node 22.7+ is required for the tag editor tests")
        version = subprocess.check_output([node, "--version"], text=True, timeout=5).strip().lstrip("v")
        if tuple(int(part) for part in version.split(".")[:2]) < (22, 7):
            self.skipTest("Node 22.7+ is required for ES module detection")
        result = subprocess.run([node, "--test", str(Path(__file__).with_name("test_tags.mjs"))],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout)


if __name__ == "__main__":
    unittest.main()
