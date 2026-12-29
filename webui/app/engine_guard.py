"""Supervise only our own sd-server on macOS.

The WebUI owns the write end of stdin; EOF is also delivered if it is killed.
Keep the engine's stdin separate and forward its stdout/stderr untouched.
No PID-file matching or process-wide termination is needed.
"""
from __future__ import annotations

import os
import select
import signal
import subprocess
import sys


def main(argv: list[str]) -> int:
    nice, *cmd = argv
    stopping = False

    def stop(_signum, _frame):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGHUP, stop)
    if int(nice):
        os.nice(int(nice))
    # Do not launch after a parent death during startup.
    if stopping or (select.select([0], [], [], 0)[0] and not os.read(0, 1)):
        return 0
    child = subprocess.Popen(cmd, stdin=subprocess.DEVNULL)
    try:
        while not stopping:
            if child.poll() is not None:
                return child.returncode
            if select.select([0], [], [], 0.1)[0] and not os.read(0, 4096):
                break
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=0.65)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
    return 0


if __name__ == "__main__":
    code = main(sys.argv[1:])
    # Retain the engine's signal exit status for the WebUI.
    if code < 0:
        sig = -code
        if sig not in (signal.SIGKILL, signal.SIGSTOP):
            signal.signal(sig, signal.SIG_DFL)
        os.kill(os.getpid(), sig)
    sys.exit(code)
