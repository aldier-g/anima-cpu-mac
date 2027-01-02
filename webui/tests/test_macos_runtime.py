"""Mac memory policy and private child lifecycle, without models."""
import asyncio
import os
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import darwin, engine, jobs
from app.config import Config

GUARD = Path(engine.__file__).with_name("engine_guard.py")


def vm_stat(page=16384, free=100, inactive=200, files=150):
    return (f"Mach Virtual Memory Statistics: (page size of {page} bytes)\n"
            f"Pages free: {free}.\nPages inactive: {inactive}.\nFile-backed pages: {files}.\n"
            "Pages wired down: 9000.\nPages speculative: 999.\nPages purgeable: 999.\n")


class Memory(unittest.TestCase):
    def test_parse_vm_stat(self):
        self.assertEqual(darwin.parse_vm_stat(vm_stat()), 250 * 16384)
        self.assertEqual(darwin.parse_vm_stat(vm_stat(page=4096, inactive=75)), 175 * 4096)
        self.assertEqual(darwin.parse_vm_stat(vm_stat(page=1)), 0)
        self.assertEqual(darwin.parse_vm_stat("garbled"), 0)

    def test_query_failure_and_cache(self):
        with patch.object(darwin, "_snapshot", (-1., 0)), patch.object(darwin.subprocess, "check_output", return_value=vm_stat()) as run:
            self.assertEqual(darwin.available_memory(), 250 * 16384)
            self.assertEqual(darwin.available_memory(), 250 * 16384)
            run.assert_called_once()
        with patch.object(darwin, "_snapshot", (-1., 0)), patch.object(darwin.subprocess, "check_output", side_effect=OSError):
            self.assertEqual(darwin.available_memory(), 0)

    def tiled(self, decoder, w, h, *, init="", available=4 << 30, override=None, explicit=False, platform="darwin", model="anima-q4.gguf"):
        p = jobs.normalize(dict(width=w, height=h, init=init))
        q = SimpleNamespace(config={"tiling": explicit, "decoder": decoder, "model": model})
        with patch.object(jobs.sys, "platform", platform), patch.object(jobs, "APPLE_SILICON", True), \
                patch.object(engine, "APPLE_SILICON", True), patch.object(engine, "verified_metal_host", return_value=True), \
                patch.dict(os.environ, override or {}, clear=True), patch.object(jobs, "mem_available", return_value=available):
            return jobs.Queue.tiled(q, p)

    def test_full_vae_and_unknown(self):
        self.assertTrue(self.tiled("vae", 832, 1216))
        self.assertTrue(self.tiled("vae", 832, 1216, available=0))
        self.assertFalse(self.tiled("vae", 512, 512, available=8 << 30))

    def test_banded_profile_preserves_typical_shapes(self):
        for w, h, init in [(512,512,""), (832,1216,""), (1248,1824,"img"), (1824,1248,"img")]:
            self.assertFalse(self.tiled("tae", w,h,init=init))
        self.assertFalse(self.tiled("tae", 1248, 1824, init="img", available=int(2.25 * (1 << 30))))
        self.assertFalse(self.tiled("tae", 1248, 1824, init="img", available=0))
        self.assertFalse(self.tiled("tae", 832, 1216, available=1 << 30))
        self.assertFalse(self.tiled("tae", 1248, 1824, init="img", available=1 << 30))

    def test_kirazuri_banded_profile(self):
        from app.config import KIRAZURI_TURBO_MODEL
        self.assertFalse(self.tiled("tae", 512, 512, model=KIRAZURI_TURBO_MODEL, available=0))
        self.assertFalse(self.tiled("tae", 832, 1216, model=KIRAZURI_TURBO_MODEL, available=0))
        self.assertTrue(self.tiled("tae", 2048, 2048, model=KIRAZURI_TURBO_MODEL))
        self.assertTrue(self.tiled("tae", 832, 1216, model="custom.gguf", available=0))

    def test_large_or_disabled_falls_back(self):
        self.assertTrue(self.tiled("tae", 2048, 2048))
        self.assertTrue(self.tiled("tae", 1248, 1824, init="img", override={"ANIMA_METAL_TAE_ENCODE_BANDS":"0"}))
        self.assertTrue(self.tiled("tae", 832, 1216, override={"ANIMA_METAL_PROFILE":"manual"}, available=int(4.5 * 1e9)))
        self.assertTrue(self.tiled("tae", 1248, 1824, override={"SD_TAE_BAND_MB":"256"}))
        self.assertTrue(self.tiled("tae", 832, 1216, override={"ANIMA_VAE_CPU":"1"}, available=2 << 30))
        self.assertTrue(self.tiled("tae", 512, 512, explicit=True))

    def test_linux_policy_unchanged(self):
        self.assertFalse(self.tiled("tae", 2048, 2048, platform="linux", available=1 << 30))
        self.assertTrue(self.tiled("vae", 832, 1216, platform="linux"))
        self.assertFalse(self.tiled("vae", 832, 1216, platform="linux", available=0))


@unittest.skipUnless(sys.platform == "darwin", "real macOS process lifecycle")
class Guard(unittest.TestCase):
    def ready(self, proc):
        self.assertTrue(select.select([proc.stdout], [], [], 5)[0], "child not ready")
        return int(proc.stdout.readline())

    def gone(self, pid):
        until = time.monotonic() + 5
        while time.monotonic() < until:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return
            time.sleep(.05)
        self.fail("supervised synthetic engine remained alive")

    def test_eof_kills_even_unresponsive_child(self):
        code = "import os,signal,time; signal.signal(signal.SIGTERM,signal.SIG_IGN); print(os.getpid(),flush=True); time.sleep(60)"
        with subprocess.Popen([sys.executable,str(GUARD),"0",sys.executable,"-c",code],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
            pid = self.ready(proc)
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=5),0)
            self.gone(pid)

    def test_abrupt_parent_death(self):
        # Intentionally kill only a freshly spawned test parent, never live WebUI.
        child = "import os,time; print(os.getpid(),flush=True); time.sleep(60)"
        launch = ('import subprocess,sys,time; p=subprocess.Popen(sys.argv[1:],stdin=subprocess.PIPE); '
                  'time.sleep(60)')
        with subprocess.Popen([sys.executable,"-c",launch,sys.executable,str(GUARD),"0",sys.executable,"-c",child],
                              stdout=subprocess.PIPE) as parent:
            pid = self.ready(parent)
            parent.kill()
            parent.wait(timeout=5)
            self.gone(pid)
            self.assertTrue(select.select([parent.stdout],[],[],5)[0])
            self.assertEqual(parent.stdout.read(),b"")

    def test_engine_exit_status(self):
        with subprocess.Popen([sys.executable,str(GUARD),"0",sys.executable,"-c","raise SystemExit(7)"],
                              stdin=subprocess.PIPE) as proc:
            self.assertEqual(proc.wait(timeout=5),7)


@unittest.skipUnless(sys.platform == "darwin", "real macOS Unix socket")
class EngineLifecycle(unittest.IsolatedAsyncioTestCase):
    async def test_start_stop_recreate_and_idle_epoch(self):
        with tempfile.TemporaryDirectory() as home:
            c = Config(Path(home))
            c.values["nice"] = 0
            c.bin.mkdir()
            script = c.bin / "sd-server"
            script.write_text(f"#!{sys.executable}\n" + """
import socket,sys
path=sys.argv[sys.argv.index('--listen-ip')+1]
with socket.socket(socket.AF_UNIX) as s:
    s.bind(path)
    s.listen()
    while True:
        client,_=s.accept()
        with client:
            client.recv(4096)
            client.sendall(b'HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\n{}')
""")
            script.chmod(0o700)
            e = engine.Engine(c, lambda: None)
            try:
                await e.ensure(None)
                self.assertEqual(e.state,"ready")
                self.assertLess(len(e.socket.encode()),104)
                self.assertIsNotNone(e.proc.stdin)
                self.assertEqual(e.dir.stat().st_mode & 0o777, 0o700)
                epoch = e._idle_epoch
                e.hold()
                await e._expire(epoch)
                self.assertEqual(e.state,"ready")
                old = e.dir
                await e.stop()
                self.assertEqual(e.state,"off")
                shutil.rmtree(old)
                await e.ensure(None)
                self.assertNotEqual(e.dir,old)
                self.assertEqual(e.state,"ready")
                # A new ensure while stopping cannot race the old socket cleanup.
                stopping = asyncio.create_task(e.stop())
                await asyncio.sleep(0)
                await e.ensure(None)
                await stopping
                self.assertEqual(e.state,"ready")
                self.assertTrue(Path(e.socket).exists())
            finally:
                await e.close()

    async def test_stop_interrupts_startup(self):
        with tempfile.TemporaryDirectory() as home:
            c = Config(Path(home))
            c.values["nice"] = 0
            c.bin.mkdir()
            script = c.bin / "sd-server"
            script.write_text(f"#!{sys.executable}\nimport time\ntime.sleep(60)\n")
            script.chmod(0o700)
            e = engine.Engine(c, lambda: None)
            try:
                starting = asyncio.create_task(e.ensure(None))
                await asyncio.sleep(.2)
                await asyncio.wait_for(e.stop(), 5)
                with self.assertRaises(engine.Cancelled):
                    await starting
                self.assertEqual(e.state,"off")
            finally:
                await e.close()

    async def test_stalled_guard_final_fallback_reaps_engine(self):
        with tempfile.TemporaryDirectory() as home:
            c = Config(Path(home))
            c.values["nice"] = 0
            c.bin.mkdir()
            script = c.bin / "sd-server"
            script.write_text(f"#!{sys.executable}\n" + """
import os,socket,sys
from pathlib import Path
Path('synthetic-engine.pid').write_text(str(os.getpid()))
with socket.socket(socket.AF_UNIX) as s:
    s.bind(sys.argv[sys.argv.index('--listen-ip')+1])
    s.listen()
    while True:
        client,_=s.accept()
        with client:
            client.recv(4096)
            client.sendall(b'HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\n{}')
""")
            script.chmod(0o700)
            e = engine.Engine(c, lambda: None)
            try:
                await e.ensure(None)
                child = int((Path(home)/"synthetic-engine.pid").read_text())
                guard = e.proc.pid
                self.assertEqual(os.getpgid(child), guard)
                os.kill(guard, signal.SIGSTOP)
                await asyncio.wait_for(e.stop(), 8)
                until = time.monotonic() + 5
                while time.monotonic() < until:
                    try:
                        os.kill(child,0)
                    except ProcessLookupError:
                        break
                    await asyncio.sleep(.05)
                else:
                    self.fail("synthetic engine survived forced group stop")
                self.assertEqual(e.state,"off")
            finally:
                await e.close()

    async def test_early_engine_exit_is_handled(self):
        with tempfile.TemporaryDirectory() as home:
            c = Config(Path(home))
            c.values["nice"] = 0
            c.bin.mkdir()
            script = c.bin / "sd-server"
            script.write_text(f"#!{sys.executable}\nraise SystemExit(3)\n")
            script.chmod(0o700)
            e = engine.Engine(c, lambda: None)
            try:
                with self.assertRaises(engine.EngineError):
                    await asyncio.wait_for(e.ensure(None), 5)
                self.assertEqual(e.state, "off")
            finally:
                await e.close()


if __name__ == "__main__":
    unittest.main()
