"""Owner order, 5 Dec 2026: a retired sister-product code name never returns to this repository.

The name has no meaning in our code. Features keep their Sales X-Ray names. The name is spelled
here by code points so this guard does not trip on itself. Devanagari words are not affected.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

RETIRED = "".join(chr(c) for c in (110, 101, 101, 116, 105))
ROOT = Path(__file__).resolve().parents[2]
SKIP_DIRS = {".git", "node_modules", ".venv", "__pycache__", ".next", "dist", "build"}


def _tracked() -> list[str]:
    git = shutil.which("git")
    if git:
        try:
            out = subprocess.run(  # noqa: S603 - fixed git command on this checkout
                [git, "ls-files", "-z"], cwd=ROOT, capture_output=True, check=True
            ).stdout.decode()
            files = [p for p in out.split("\0") if p]
            if files:
                return files
        except (OSError, subprocess.CalledProcessError):
            pass
    found = []
    for base, dirs, names in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        found += [os.path.relpath(os.path.join(base, n), ROOT) for n in names]
    return found


def test_no_retired_name_in_paths() -> None:
    bad = [p for p in _tracked() if RETIRED in p.lower()]
    assert not bad, f"retired name in file paths (rename them): {bad[:20]}"


def test_no_retired_name_in_text() -> None:
    bad = []
    for rel in _tracked():
        path = ROOT / rel
        try:
            data = path.read_bytes()
        except OSError:
            continue
        if b"\0" in data[:8192]:
            continue  # binary
        if RETIRED.encode() in data.lower():
            bad.append(rel)
    assert not bad, f"retired name in file text (use the Sales X-Ray feature name): {bad[:20]}"


def test_no_retired_name_in_branch() -> None:
    names = [os.environ.get(k, "") for k in ("GITHUB_HEAD_REF", "GITHUB_REF_NAME")]
    bad = [n for n in names if RETIRED in n.lower()]
    assert not bad, f"retired name in branch name: {bad}"
