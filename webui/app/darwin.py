"""Small macOS-only resource and child-process helpers.

The memory estimate is deliberately conservative, not an Activity Monitor
measurement of physical footprint or a guarantee of allocatable GPU memory.
"""
from __future__ import annotations

import os
import re
import subprocess
import time

_snapshot: tuple[float, int] = (-1.0, 0)


def parse_vm_stat(output: str) -> int:
    size = re.search(r"page size of (\d+) bytes", output)
    free = re.search(r"^Pages free:\s+(\d+)\.", output, re.M)
    inactive = re.search(r"^Pages inactive:\s+(\d+)\.", output, re.M)
    file_backed = re.search(r"^File-backed pages:\s+(\d+)\.", output, re.M)
    if not all((size, free, inactive, file_backed)):
        return 0
    page = int(size.group(1))
    if page not in (4096, 16384, 65536):
        return 0
    # Inactive pages are not all reclaimable. Cap the contribution by
    # file-backed pages, and don't count compressed/wired/active or add
    # speculative/purgeable counters which may overlap other categories.
    # A valid zero estimate is severe pressure, not an unavailable reading.
    return max(1, page * (int(free.group(1)) + min(int(inactive.group(1)), int(file_backed.group(1)))))


def available_memory() -> int:
    """Best-effort byte estimate; 0 means unknown. Cache brief queue bursts."""
    global _snapshot
    now = time.monotonic()
    stamp, value = _snapshot
    if stamp >= 0 and now - stamp < 0.5:
        return value
    try:
        output = subprocess.check_output(
            ["/usr/bin/vm_stat"], text=True, timeout=0.5, stderr=subprocess.DEVNULL,
            env={**os.environ, "LC_ALL": "C"},
        )
        value = parse_vm_stat(output)
    except (OSError, subprocess.SubprocessError, ValueError):
        value = 0
    _snapshot = (now, value)
    return value
