"""The plain -> encrypted migration never deletes a plain folder without a verified copy of that dump."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "ops" / "ac-db-snapshot-plain-migrate"

RCLONE = r"""#!/usr/bin/env python3
import os, shutil, sys, hashlib
args = [a for a in sys.argv[1:] if not a.startswith("-")]
flags = [a for a in sys.argv[1:] if a.startswith("-")]
log = open(os.environ["STUB_LOG"], "a"); log.write("rclone " + " ".join(sys.argv[1:]) + "\n"); log.close()
drive = os.environ["FAKE_DRIVE"]
def local(remote):
    return os.path.join(drive, remote.split("acdrive:AC Backups/postgres/", 1)[1])
cmd = args[0]
if cmd == "lsf":
    path = local(args[1])
    if not os.path.isdir(path): sys.exit(3)
    if "--dirs-only" in flags:
        for name in sorted(os.listdir(path)): print(name + "/")
    sys.exit(0)
if cmd == "hashsum":
    path = local(args[2])
    data = open(os.path.join(path, "backup.dump"), "rb").read()
    print(hashlib.sha256(data).hexdigest() + "  backup.dump"); sys.exit(0)
if cmd == "copy":
    shutil.copytree(local(args[1]), args[2], dirs_exist_ok=True); sys.exit(0)
if cmd == "purge":
    assert "--drive-use-trash=false" in flags
    shutil.rmtree(local(args[1])); sys.exit(0)
sys.exit(1)
"""

RESTIC = r"""#!/usr/bin/env python3
import hashlib, json, os, shutil, sys
argv = sys.argv[1:]
log = open(os.environ["STUB_LOG"], "a"); log.write("restic " + " ".join(argv) + "\n"); log.close()
repo = os.environ["FAKE_REPO"]; index = os.path.join(repo, "index.json")
snaps = json.load(open(index)) if os.path.exists(index) else []
while argv and argv[0].startswith("--"):
    argv = argv[2:] if argv[0] == "--retry-lock" else argv[1:]
cmd, rest = argv[0], argv[1:]
if cmd == "snapshots":
    print(json.dumps([{"id": s["id"], "paths": s["paths"]} for s in snaps])); sys.exit(0)
if cmd == "backup":
    files = [a for a in rest if a.startswith("/")]
    sid = hashlib.sha256(("%d" % len(snaps)).encode()).hexdigest()
    store = os.path.join(repo, sid)
    for f in files:
        os.makedirs(store + os.path.dirname(f), exist_ok=True); shutil.copy(f, store + f)
    snaps.append({"id": sid, "paths": files}); json.dump(snaps, open(index, "w"))
    # restic prints compact JSON lines
    print(json.dumps({"message_type": "summary", "snapshot_id": sid}, separators=(",", ":"))); sys.exit(0)
if cmd == "forget":
    sys.exit(0)
if cmd == "ls":
    s = next(s for s in snaps if s["id"] == rest[-1])
    for p in s["paths"]:
        print(json.dumps({"struct_type": "node", "name": os.path.basename(p), "path": p}))
    sys.exit(0)
if cmd == "restore":
    sid = rest[0]; target = rest[rest.index("--target") + 1]; inc = rest[rest.index("--include") + 1]
    src = os.path.join(repo, sid) + inc
    os.makedirs(target + os.path.dirname(inc), exist_ok=True); shutil.copy(src, target + inc)
    if os.path.exists(os.environ["STUB_CORRUPT"]):
        open(target + inc, "ab").write(b"corrupt")
    sys.exit(0)
sys.exit(1)
"""


def _folder(drive: Path, env: str, name: str, data: bytes, sha_file: bytes | None = None) -> Path:
    path = drive / env / name
    path.mkdir(parents=True)
    (path / "backup.dump").write_bytes(data)
    digest = hashlib.sha256(sha_file if sha_file is not None else data).hexdigest()
    (path / "backup.dump.sha256").write_text(f"{digest}  backup.dump\n")
    (path / "receipt.json").write_text("{}")
    return path


@pytest.fixture
def box(tmp_path: Path) -> dict:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for name, body in (("rclone", RCLONE), ("restic", RESTIC)):
        (bin_dir / name).write_text(body)
        (bin_dir / name).chmod(0o755)
    (bin_dir / "nice").write_text('#!/bin/bash\nshift 2; exec "$@"\n')
    (bin_dir / "nice").chmod(0o755)
    drive, repo = tmp_path / "drive", tmp_path / "repo"
    (drive / "staging").mkdir(parents=True)
    (drive / "production").mkdir(parents=True)
    repo.mkdir()
    env = dict(
        os.environ,
        PATH=f"{bin_dir}:{os.environ['PATH']}",
        RESTIC_PASSWORD="test-only",
        FAKE_DRIVE=str(drive),
        FAKE_REPO=str(repo),
        STUB_LOG=str(tmp_path / "calls.log"),
        STUB_CORRUPT=str(tmp_path / "corrupt"),
        AC_PLAIN_MIGRATE_STATE_DIR=str(tmp_path / "state"),
        AC_PLAIN_MIGRATE_SCRATCH=str(tmp_path / "scratch"),
        AC_DB_SNAPSHOT_CONF=str(tmp_path / "absent.conf"),
        AC_PLAIN_MIGRATE_MAX_LOAD="10000",
        PAUSE_S="0",
    )
    return {"tmp": tmp_path, "drive": drive, "repo": repo, "env": env}


def _stamp(hours_ago: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(hours=hours_ago)).strftime("%Y%m%dT%H%M%SZ")


def _run(box: dict) -> str:
    subprocess.run(["bash", str(SCRIPT)], env=box["env"], check=True, timeout=120)
    return (box["tmp"] / "state" / "plain-migrate.log").read_text()


def _calls(box: dict, word: str) -> list[str]:
    return [l for l in (box["tmp"] / "calls.log").read_text().splitlines() if l.startswith(word)]


def test_without_an_encrypted_copy_one_is_made_from_the_plain_folder_then_verified(box: dict) -> None:
    name = f"{_stamp(30)}-scheduled"
    folder = _folder(box["drive"], "production", name, b"dump-bytes-1")
    log = _run(box)
    assert not folder.exists()
    assert f"DELETED production/{name} plain (permanent)" in log and "(new)" in log
    backup = [c for c in _calls(box, "restic") if " backup " in c]
    assert len(backup) == 1 and "migrated-from-plain" in backup[0]
    # The copy holds exactly the plain dump.
    stored = list(box["repo"].rglob("backup.dump"))
    assert [p.read_bytes() for p in stored] == [b"dump-bytes-1"]


def test_an_existing_copy_of_a_different_dump_is_never_used_to_delete(box: dict) -> None:
    name = f"{_stamp(5)}-scheduled"
    other = box["tmp"] / "other" / "production-snapshots" / name
    other.mkdir(parents=True)
    (other / "backup.dump").write_bytes(b"a different dump with the same folder name")
    subprocess.run(["restic", "backup", str(other / "backup.dump")], env=box["env"], check=True,
                   capture_output=True)
    folder = _folder(box["drive"], "production", name, b"the real plain dump")
    log = _run(box)
    assert "is not this dump" in log
    # It deleted only after a NEW copy made from the plain folder verified.
    assert f"DELETED production/{name}" in log and "(new)" in log
    assert not folder.exists()
    assert sum(1 for p in box["repo"].rglob("backup.dump") if p.read_bytes() == b"the real plain dump") == 1


def test_an_existing_matching_copy_is_reused(box: dict) -> None:
    name = f"{_stamp(2)}-scheduled"
    local = box["tmp"] / "srv" / "production-snapshots" / name
    local.mkdir(parents=True)
    (local / "backup.dump").write_bytes(b"same dump")
    subprocess.run(["restic", "backup", str(local / "backup.dump")], env=box["env"], check=True,
                   capture_output=True)
    folder = _folder(box["drive"], "production", name, b"same dump")
    log = _run(box)
    assert "(existing)" in log and not folder.exists()
    assert len([c for c in _calls(box, "restic") if " backup " in c]) == 1


def test_a_copy_that_does_not_decrypt_to_the_plain_dump_keeps_the_plain_folder(box: dict) -> None:
    name = f"{_stamp(3)}-scheduled"
    folder = _folder(box["drive"], "staging", name, b"dump")
    (box["tmp"] / "corrupt").touch()
    log = _run(box)
    assert folder.exists()
    assert f"FAIL staging/{name}: decrypt check" in log and "plain kept" in log
    assert not [c for c in _calls(box, "rclone") if c.startswith("rclone purge")]


def test_an_inconsistent_plain_folder_is_kept_and_never_copied(box: dict) -> None:
    name = f"{_stamp(3)}-scheduled"
    folder = _folder(box["drive"], "staging", name, b"dump", sha_file=b"something else")
    log = _run(box)
    assert folder.exists() and "plain copy inconsistent" in log
    assert not [c for c in _calls(box, "restic") if " backup " in c]


def test_old_folders_are_left_to_the_rotation(box: dict) -> None:
    name = f"{_stamp(330)}-scheduled"
    folder = _folder(box["drive"], "production", name, b"old")
    log = _run(box)
    assert folder.exists() and f"LEAVE production/{name}" in log


def test_refuses_without_the_wrapper_password(box: dict) -> None:
    env = dict(box["env"])
    env.pop("RESTIC_PASSWORD")
    out = subprocess.run(["bash", str(SCRIPT)], env=env, capture_output=True, text=True)
    assert out.returncode != 0 and "ac-infisical-run-backup" in out.stderr


def test_every_delete_is_preceded_by_a_passing_decrypt_check_in_the_code() -> None:
    text = SCRIPT.read_text()
    purge = text.index("C purge ")
    guard = text.rindex('if [[ "$dec" != "$plain_sha" ]]; then', 0, purge)
    assert "continue" in text[guard:purge]
    assert text.count("C purge ") == 1 and "--drive-use-trash=false" in text[purge : purge + 80]


# ---- ac-predeploy-dumps -----------------------------------------------------------------

PREDEPLOY = SCRIPT.parent / "ac-predeploy-dumps"


def _predeploy(box: dict) -> subprocess.CompletedProcess[str]:
    env = dict(
        box["env"],
        AC_PREDEPLOY_ROOT=str(box["tmp"] / "app"),
        AC_PREDEPLOY_STATE=str(box["tmp"] / "pstate"),
        AC_PREDEPLOY_CACHE=str(box["tmp"] / "pcache"),
        TMPDIR=str(box["tmp"]),
    )
    return subprocess.run(["bash", str(PREDEPLOY), "--inner"], env=env, capture_output=True, text=True,
                          timeout=120)


def _dumps(box: dict, count: int) -> list[Path]:
    folder = box["tmp"] / "app" / "production"
    folder.mkdir(parents=True, exist_ok=True)
    paths = []
    for i in range(count):
        path = folder / f"2026121{i}T120000Z-pre-{'%040x' % (i + 1)}.Ab{i}cDe.dump"
        path.write_bytes(f"pre-deploy dump {i}".encode())
        paths.append(path)
    (folder / "20261201T000000Z-held-before-promote.dump").write_bytes(b"held")
    return paths


def test_predeploy_dumps_are_encrypted_and_verified_before_any_local_removal(box: dict) -> None:
    paths = _dumps(box, 5)
    out = _predeploy(box)
    assert out.returncode == 0, out.stderr
    verified = (box["tmp"] / "pstate" / "verified.tsv").read_text().splitlines()
    assert len(verified) == 5
    left = sorted(p.name for p in (box["tmp"] / "app" / "production").iterdir())
    assert left == sorted([p.name for p in paths[-3:]] + ["20261201T000000Z-held-before-promote.dump"])
    stored = sorted(p.read_bytes() for p in box["repo"].rglob("*.dump"))
    assert stored == sorted(f"pre-deploy dump {i}".encode() for i in range(5))
    # A second run makes no new copies.
    before = len([c for c in _calls(box, "restic") if " backup " in c])
    assert _predeploy(box).returncode == 0
    assert len([c for c in _calls(box, "restic") if " backup " in c]) == before


def test_an_unverified_predeploy_dump_is_never_removed(box: dict) -> None:
    paths = _dumps(box, 5)
    (box["tmp"] / "corrupt").touch()
    out = _predeploy(box)
    assert out.returncode == 1
    assert "PRE-DEPLOY DUMP NOT ENCRYPTED" in out.stderr
    assert all(p.exists() for p in paths)
    assert (box["tmp"] / "pstate" / "verified.tsv").read_text() == ""
