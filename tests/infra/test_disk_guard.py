"""Disk guard: exercise decisions against sandbox paths and fake destructive commands."""

from __future__ import annotations

import fcntl
import json
import os
import stat
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "infra/application/scripts/ac-disk-guard"
SERVICE = ROOT / "infra/application/systemd/ac-disk-guard.service"
TIMER = ROOT / "infra/application/systemd/ac-disk-guard.timer"
CONF = ROOT / "infra/application/config/ac-disk-guard.conf.example"
GIB = 1024**3

# rm deliberately records requests WITHOUT unlinking anything, even in the sandbox.
FAKE = """
import json, os, pathlib, re, sys
root = pathlib.Path(sys.argv[0]).parent.parent
name = pathlib.Path(sys.argv[0]).name
args = sys.argv[1:]
with (root / "calls").open("a") as log:
    log.write(json.dumps([name, *args]) + "\\n")
if name == "id":
    print(os.getuid())
elif name == "df":
    count = root / "df-count"
    n = int(count.read_text()) if count.exists() else 0
    count.write_text(str(n + 1))
    sequence = os.environ.get("FAKE_FREE", "7").split(",")
    value = sequence[min(n, len(sequence) - 1)]
    print("Avail")
    print(int(value) * 1024**3 if value.isdigit() else value)
elif name == "pgrep":
    process = os.environ.get("FAKE_PROCESS", "")
    if process:
        pattern = args[-1].replace("[[:space:]]", "[ " + chr(9) + "]")
        sys.exit(0 if re.search(pattern, process) else 1)
    sys.exit(int(os.environ.get("FAKE_PGREP", "1")))
elif name == "du":
    print("4096\\t" + args[-1])
elif name == "docker" and args[:2] == ["image", "inspect"]:
    state = os.environ.get("FAKE_NATIVE", "")
    if state == "missing" or (state == "missing_until_load" and not (root / "loaded").exists()):
        sys.exit(1)
    print("0" if state == "unnamed" else "1")
elif name == "docker" and args[:1] == ["tag"]:
    pass
elif name == "docker" and args[:1] == ["load"]:
    (root / "loaded").touch()
elif name == "ac-notify-owner":
    (root / "notified").open("a").write(" ".join(args) + "\\n")
    sys.exit(1 if os.environ.get("FAKE_FAIL") == name else 0)
elif name == "docker" and args[:2] == ["image", "ls"]:
    if not (root / "pruned").exists():
        print("sha256:example 1GB")
elif name == "docker":
    if args[:2] == ["image", "prune"] and not os.environ.get("FAKE_FAIL"):
        (root / "pruned").touch()
    print("Deleted: sha256:example; reclaimed 1GB")
    sys.exit(1 if os.environ.get("FAKE_FAIL") == "docker" else 0)
elif name == "ac-release":
    sys.exit(1) if os.environ.get("FAKE_FAIL") == name else None
    print('{"removed": ["artifacts/example"], "artifacts": [{"bytes": 4096}]}')
elif name == "journalctl":
    sys.exit(1) if os.environ.get("FAKE_FAIL") == name else None
    print("Deleted archived journal /fake/journal (1M)")
elif name == "apt-get":
    sys.exit(1) if os.environ.get("FAKE_FAIL") == name else None
elif name == "rm":
    if os.environ.get("FAKE_FAIL") == "rm" and "--one-file-system" in args:
        sys.exit(1)
elif name == "ac-archive-put":
    print("untrusted provider output must not reach guard logs")
    sys.exit(1 if os.environ.get("FAKE_FAIL") == name else 0)
"""


@pytest.fixture
def guard(tmp_path: Path) -> Path:
    (tmp_path / "bin").mkdir()
    for name in [
        "df",
        "docker",
        "journalctl",
        "apt-get",
        "ac-release",
        "pgrep",
        "rm",
        "du",
        "id",
        "ac-archive-put",
        "ac-notify-owner",
    ]:
        path = tmp_path / "bin" / name
        path.write_text(f"#!{sys.executable}\n{FAKE}")
        path.chmod(path.stat().st_mode | stat.S_IEXEC)
    for path in ["src", "tmp", "work", "paperclip", "backups"]:
        (tmp_path / path).mkdir()
    return tmp_path


def _run(
    root: Path,
    *,
    config: str = "",
    free: str = "7",
    pgrep: int = 1,
    fail: str = "",
    process: str = "",
    native: str = "",
) -> subprocess.CompletedProcess[str]:
    (root / "conf").write_text(config)
    env = dict(os.environ)
    # No destructive operation can reach the real host, regardless of PATH contents.
    env.update(
        AC_DISK_CONF=str(root / "conf"),
        AC_DISK_LOG=str(root / "guard.log"),
        AC_DISK_ALERT=str(root / "metrics" / "disk-alert.json"),
        AC_DISK_LOCK=str(root / "lock"),
        AC_DISK_SRC=str(root / "src"),
        AC_DISK_TMP=str(root / "tmp"),
        AC_DISK_WORK=str(root / "work"),
        AC_DISK_PAPERCLIP=str(root / "paperclip"),
        AC_DISK_APT_CACHE=str(root / "apt-cache"),
        AC_DISK_BACKUPS=str(root / "backups"),
        AC_DISK_CUT=str(root / "cut"),
        AC_DISK_PYTHON=sys.executable,
        PATH=f"{root / 'bin'}:{os.environ.get('PATH', '')}",
        FAKE_FREE=free,
        FAKE_PGREP=str(pgrep),
        FAKE_FAIL=fail,
        FAKE_PROCESS=process,
        FAKE_NATIVE=native,
        AC_DISK_NOTIFY=str(root / "bin" / "ac-notify-owner"),
        AC_DISK_STATE=str(root / "state"),
        AC_DISK_NATIVE_ARTIFACTS=str(root / "artifacts"),
        AC_DISK_NATIVE_UNITS=str(root / "units" / "ac-sales-xray-native-*.service"),
    )
    # The telemetry archive step moves files; never let a test reach the host's real spool.
    env.setdefault("AC_DISK_TELEMETRY", str(root / "no-telemetry"))
    env.setdefault("AC_DISK_TELEMETRY_LOCK_WAIT", "1")
    for key, command in {
        "DF": "df",
        "DOCKER": "docker",
        "JOURNAL": "journalctl",
        "APT": "apt-get",
        "RELEASE": "ac-release",
        "PGREP": "pgrep",
        "RM": "rm",
        "DU": "du",
        "ARCHIVE": "ac-archive-put",
    }.items():
        env[f"AC_DISK_{key}"] = str(root / "bin" / command)
    return subprocess.run(  # noqa: S603
        ["/bin/bash", str(SCRIPT)],
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )


def _calls(root: Path, name: str | None = None) -> list[list[str]]:
    path = root / "calls"
    calls = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
    return [c for c in calls if c[0] == name] if name else calls


def _removed(root: Path) -> set[Path]:
    return {Path(c[-1]) for c in _calls(root, "rm") if "--one-file-system" in c}


def _file(root: Path, name: str, *, hours: int = 100) -> Path:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("DO NOT LOG THESE CONTENTS")
    when = time.time() - hours * 3600
    os.utime(path, (when, when))
    return path


def _directory(root: Path, name: str, *, hours: int = 100) -> Path:
    path = root / name
    path.mkdir(parents=True, exist_ok=True)
    when = time.time() - hours * 3600
    os.utime(path, (when, when))
    return path


@pytest.mark.parametrize("free", ["90", "100"])
def test_target_already_met_logs_inventory_without_cleanup(guard: Path, free: str) -> None:
    result = _run(guard, free=free)
    assert result.returncode == 0, result.stderr
    assert [c[0] for c in _calls(guard)] == ["df"]
    assert len((guard / "guard.log").read_text().splitlines()) == 2


def test_config_target_and_early_stop_after_first_step(guard: Path) -> None:
    result = _run(guard, config="TARGET_FREE_GB=50\n", free="7,50")
    assert result.returncode == 0, result.stderr
    assert [c for c in _calls(guard, "docker") if "prune" in c] == [
        ["docker", "image", "prune", "-f"]
    ]
    assert not _calls(guard, "journalctl")
    log = (guard / "guard.log").read_text()
    assert f"before_free_bytes={7 * GIB}" in log
    assert f"after_free_bytes={50 * GIB} status=0" in log
    assert "sha256:example" in log and "1GB" in log
    assert not (guard / "metrics" / "disk-alert.json").exists()


def test_tier_one_order_failures_and_critical_alert(guard: Path) -> None:
    result = _run(guard, fail="docker")
    assert result.returncode == 0, result.stderr
    calls = [c for c in _calls(guard) if c[0] not in {"df", "pgrep", "rm", "id"} and "ls" not in c]
    assert calls == [
        ["docker", "image", "prune", "-f"],
        ["docker", "builder", "prune", "-f"],
        ["journalctl", "--vacuum-size=300M"],
        ["apt-get", "clean"],
        ["ac-release", "prune-artifacts", "--apply", "--keep-recent", "3", "--json"],
    ]
    alert = json.loads((guard / "metrics" / "disk-alert.json").read_text())
    assert stat.S_IMODE((guard / "metrics" / "disk-alert.json").stat().st_mode) == 0o644
    assert stat.S_IMODE((guard / "metrics").stat().st_mode) == 0o755
    assert alert["free_gb"] == 7
    assert alert["tried"] == [
        "docker-images",
        "docker-builder",
        "journal",
        "apt",
        "release-artifacts",
        "source-caches",
        "temporary-files",
    ]
    assert "T" in alert["time"]
    assert "step=docker-images after_free_bytes=" in (guard / "guard.log").read_text()
    assert "status=1" in (guard / "guard.log").read_text()


@pytest.mark.parametrize("pgrep", [0, 2])
def test_release_process_or_failed_process_check_blocks_artifact_prune(
    guard: Path, pgrep: int
) -> None:
    assert _run(guard, pgrep=pgrep).returncode == 0
    assert not _calls(guard, "ac-release")


def test_release_cut_blocks_artifact_prune(guard: Path) -> None:
    (guard / "cut").touch()
    assert _run(guard).returncode == 0
    assert not _calls(guard, "ac-release")
    assert not _calls(guard, "pgrep")


def test_only_old_named_caches_and_allowed_tmp_files_are_selected(guard: Path) -> None:
    caches = {
        _directory(guard, "src/app/.next/cache"),
        _directory(guard, "src/app/node_modules/.cache"),
    }
    _directory(guard, "src/fresh/.next/cache", hours=1)
    _directory(guard, "src/app/.next/server")
    _directory(guard, "src/datasets/.next/cache")
    _directory(guard, "src/pre-promote-1/.next/cache")
    tmp_files = {_file(guard, "tmp/wb-ci123"), _file(guard, "tmp/a.tgz")}
    _file(guard, "tmp/recent.log", hours=1)
    _file(guard, "tmp/keep.txt")
    _file(guard, "tmp/nested/ignored.log")
    _directory(guard, "tmp/wb-ci-dir")
    outside = _directory(guard, "outside/.next/cache")
    (guard / "src" / "linked").symlink_to(outside.parent.parent, target_is_directory=True)
    # Removing a symlink to a cache is also outside the allowlist.
    (guard / "src/app/node_modules/link").symlink_to(outside, target_is_directory=True)
    result = _run(guard)
    assert result.returncode == 0, result.stderr
    assert _removed(guard) == caches | tmp_files
    assert all(p.exists() for p in _removed(guard)), "fake rm never deletes"
    log = (guard / "guard.log").read_text()
    assert "size_bytes=4096" in log
    assert "DO NOT LOG THESE CONTENTS" not in log


def test_tmp_owner_filter_excludes_other_users(guard: Path) -> None:
    _file(guard, "tmp/old.log")
    # Fake only the UID lookup; files belong to the test runner, not this UID.
    lookup = guard / "bin" / "id"
    lookup.write_text("#!/bin/bash\necho 2147483646\n")
    lookup.chmod(0o755)
    old_path = os.environ.get("PATH", "")
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("PATH", f"{guard / 'bin'}:{old_path}")
        assert _run(guard).returncode == 0
    assert not _removed(guard)


def test_backup_rotation_is_disabled_unless_exactly_one(guard: Path) -> None:
    _file(guard, "paperclip/paperclip-old.sql.gz")
    _file(guard, "backups/application/staging/old.dump")
    _file(guard, "backups/application/production/logical/old.dump")
    _directory(guard, "backups/staging-snapshots/old")
    assert _run(guard).returncode == 0
    assert not _removed(guard)


def test_approved_backup_retention_and_protected_paths(guard: Path) -> None:
    expected = set()
    for i in range(6):
        paperclip = _file(guard, f"paperclip/paperclip-{i}.sql.gz", hours=i + 1)
        dump = _file(guard, f"backups/application/staging/{i}.dump", hours=i + 1)
        snap = _directory(guard, f"backups/staging-snapshots/{i}", hours=i + 1)
        if i >= 4:
            expected |= {paperclip, snap}
        if i >= 3:
            expected.add(dump)
    expected.add(_file(guard, "backups/application/production/logical/old.sql.gz", hours=25))
    _file(guard, "backups/application/production/logical/new.dump", hours=23)
    for name in ["held", "production-snapshots", "restic", "offsite", "volumes", "media-safety"]:
        _file(guard, f"backups/{name}/old.dump")
    _file(guard, "paperclip/unrelated.sql.gz")
    _file(guard, "backups/application/staging/README")
    _file(guard, "backups/application/staging/pre-promote-old.dump")
    _file(guard, "backups/application/staging/logical/nested.dump")
    _file(guard, "backups/application/production/logical/pre-promote-old.dump")
    _directory(guard, "backups/staging-snapshots/pre-promote-old")
    _directory(guard, "backups/staging-snapshots/ancient/held")
    # Ensure the protected snapshot does not consume one of the retained slots.
    when = time.time() - 200 * 3600
    os.utime(guard / "backups/staging-snapshots/ancient", (when, when))
    result = _run(guard, config="BACKUP_ROTATION_APPROVED=1\n")
    assert result.returncode == 0, result.stderr
    assert _removed(guard) == expected


def test_retention_overrides_and_age_override(guard: Path) -> None:
    old = _file(guard, "paperclip/paperclip-old.sql.gz", hours=2)
    _file(guard, "paperclip/paperclip-new.sql.gz", hours=1)
    dump = _file(guard, "backups/application/staging/old.dump", hours=2)
    _file(guard, "backups/application/staging/new.dump", hours=1)
    logical = _file(guard, "backups/application/production/logical/old.dump", hours=3)
    snapshot = _directory(guard, "backups/staging-snapshots/old", hours=2)
    _directory(guard, "backups/staging-snapshots/new", hours=1)
    config = (
        "BACKUP_ROTATION_APPROVED=1\nKEEP_PAPERCLIP_BACKUPS=1\nKEEP_STAGING_DUMPS=1\n"
        "KEEP_SNAPSHOTS=1\nKEEP_PROD_LOGICAL_HOURS=2\nKEEP_RELEASES=5\n"
    )
    assert _run(guard, config=config).returncode == 0
    assert _removed(guard) == {old, dump, logical, snapshot}
    assert "5" in _calls(guard, "ac-release")[0]


def test_stop_inside_file_step_as_soon_as_target_met(guard: Path) -> None:
    _directory(guard, "src/a/.next/cache")
    _directory(guard, "src/b/.next/cache")
    # Initial measurement + five command steps, then the first cache removal.
    assert _run(guard, free="7,7,7,7,7,7,90").returncode == 0
    assert len(_removed(guard)) == 1
    assert not (guard / "metrics").exists()


def test_failed_removal_is_logged_and_other_candidates_continue(guard: Path) -> None:
    _directory(guard, "src/a/.next/cache")
    _directory(guard, "src/b/.next/cache")
    assert _run(guard, fail="rm").returncode == 0
    assert len(_removed(guard)) == 2
    assert "remove failed name=" in (guard / "guard.log").read_text()
    assert (guard / "metrics" / "disk-alert.json").exists()


@pytest.mark.parametrize("free", ["garbage", ""])
def test_bad_df_stops_before_cleanup(guard: Path, free: str) -> None:
    assert _run(guard, free=free).returncode == 1
    assert [c[0] for c in _calls(guard)] == ["df"]


@pytest.mark.parametrize(
    "setting",
    [
        "KEEP_SNAPSHOTS=0",
        "TARGET_FREE_GB=oops",
        "KEEP_RELEASES=-1",
        "TELEMETRY_ARCHIVE_DAYS=0",
        "TELEMETRY_ARCHIVE_DAYS=7d",
    ],
)
def test_invalid_configuration_fails_before_cleanup(guard: Path, setting: str) -> None:
    assert _run(guard, config=setting + "\n").returncode == 1
    assert not _calls(guard)


@pytest.mark.parametrize("free", ["20", "30"])
def test_alert_only_below_critical_threshold(guard: Path, free: str) -> None:
    assert _run(guard, free=free).returncode == 0
    assert not (guard / "metrics").exists()


def test_critical_threshold_is_configurable(guard: Path) -> None:
    assert _run(guard, free="25", config="CRITICAL_FREE_GB=30\n").returncode == 0
    assert (guard / "metrics" / "disk-alert.json").exists()


def test_overlapping_guard_run_does_not_cleanup(guard: Path) -> None:
    with (guard / "lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert _run(guard).returncode == 0
    assert not _calls(guard)


def test_symlinked_cleanup_root_is_skipped(guard: Path) -> None:
    outside = _directory(guard, "outside/app/.next/cache")
    (guard / "src").rmdir()
    (guard / "src").symlink_to(outside.parents[2], target_is_directory=True)
    assert _run(guard).returncode == 0
    assert not _removed(guard)


def test_units_and_safe_defaults() -> None:
    service = SERVICE.read_text()
    timer = TIMER.read_text()
    assert "Type=oneshot" in service
    assert "ExecStart=/usr/local/sbin/ac-disk-guard" in service
    assert "OnBootSec=3min" in timer
    assert "OnCalendar=*:0/10" in timer
    assert "WantedBy=timers.target" in timer
    assert "BACKUP_ROTATION_APPROVED=0" in CONF.read_text()
    assert "TELEMETRY_ARCHIVE_DAYS=7" in CONF.read_text()
    assert "set -euo pipefail" in SCRIPT.read_text()


@pytest.mark.parametrize(
    "process",
    [
        "/bin/bash /usr/local/sbin/ac-ship --version v1.2.3",
        "/usr/bin/python3 /opt/ac-release/current/ac_release.py tick",
        "/usr/local/sbin/ac-release promote production",
    ],
)
def test_release_guard_matches_installed_entry_points(guard: Path, process: str) -> None:
    assert _run(guard, process=process).returncode == 0
    assert not _calls(guard, "ac-release")


@pytest.mark.parametrize("command", ["journalctl", "apt-get", "ac-release"])
def test_command_failures_do_not_prevent_later_cleanup(guard: Path, command: str) -> None:
    cache = _directory(guard, "src/app/.next/cache")
    assert _run(guard, fail=command).returncode == 0
    assert cache in _removed(guard)
    assert "status=1" in (guard / "guard.log").read_text()


def test_logical_captures_keep_metadata_and_dump_together(guard: Path) -> None:
    logical = "backups/application/production/logical"
    old = f"{logical}/20261026T120000.000000Z-100-production"
    new = f"{logical}/20261028T120000.000000Z-200-production"
    for name in [old, new]:
        _file(guard, f"{name}/backup.dump", hours=1)
        _file(guard, f"{name}/metadata.json", hours=1)
    when = time.time() - 30 * 3600
    os.utime(guard / old, (when, when))
    _directory(guard, f"{logical}/.production-active.capture.tmp")
    _file(guard, f"{logical}/backup.lock")
    assert _run(guard, config="BACKUP_ROTATION_APPROVED=1\n").returncode == 0
    assert _removed(guard) == {guard / old}


def test_unusual_filenames_are_logged_as_names_not_contents(guard: Path) -> None:
    path = _file(guard, "tmp/wb-ci space\nnewline.log")
    assert _run(guard).returncode == 0
    assert _removed(guard) == {path}
    log = (guard / "guard.log").read_text()
    assert "DO NOT LOG THESE CONTENTS" not in log
    assert "newline.log" in log


def test_repeated_runs_keep_the_same_retention_plan(guard: Path) -> None:
    old = _file(guard, "paperclip/paperclip-old.sql.gz", hours=2)
    _file(guard, "paperclip/paperclip-new.sql.gz", hours=1)
    config = "BACKUP_ROTATION_APPROVED=1\nKEEP_PAPERCLIP_BACKUPS=1\n"
    for _ in range(2):
        assert _run(guard, config=config).returncode == 0
        assert _removed(guard) == {old}
        assert json.loads((guard / "metrics" / "disk-alert.json").read_text())["free_gb"] == 7


def test_inherited_environment_cannot_approve_backup_rotation(
    guard: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for i in range(6):
        _file(guard, f"paperclip/paperclip-{i}.sql.gz", hours=i + 1)
    monkeypatch.setenv("BACKUP_ROTATION_APPROVED", "1")
    assert _run(guard).returncode == 0
    assert not _removed(guard)
    assert "backup rotation skipped" in (guard / "guard.log").read_text()


def _archive_candidates(guard: Path) -> set[Path]:
    old = {
        _file(guard, "paperclip/paperclip-old.sql.gz", hours=2),
        _file(guard, "backups/application/staging/old dump.sql.gz", hours=2),
        _directory(guard, "backups/staging-snapshots/old snapshot", hours=2),
    }
    _file(guard, "paperclip/paperclip-new.sql.gz", hours=1)
    _file(guard, "backups/application/staging/new.dump", hours=1)
    _directory(guard, "backups/staging-snapshots/new", hours=1)
    return old


ARCHIVE_CONFIG = (
    "BACKUP_ROTATION_APPROVED=1\nARCHIVE_ENABLED=1\nKEEP_PAPERCLIP_BACKUPS=1\n"
    "KEEP_STAGING_DUMPS=1\nKEEP_SNAPSHOTS=1\n"
)


@pytest.mark.parametrize("fail", ["", "ac-archive-put"])
def test_archive_before_removal_or_keep_and_continue_on_failure(guard: Path, fail: str) -> None:
    old = _archive_candidates(guard)
    production = _file(guard, "backups/application/production/logical/ancient.dump", hours=1000)
    _file(guard, "backups/production-snapshots/ancient/backup.dump", hours=1000)
    _file(guard, "backups/staging-snapshots/protected/held/backup.dump", hours=1000)
    when = time.time() - 1000 * 3600
    os.utime(guard / "backups/staging-snapshots/protected", (when, when))
    assert _run(guard, config=ARCHIVE_CONFIG, fail=fail).returncode == 0
    archives = _calls(guard, "ac-archive-put")
    assert {Path(c[1]) for c in archives} == old
    assert {c[2] for c in archives} == {
        "backups/paperclip/paperclip-old.sql.gz",
        "backups/staging/old dump.sql.gz",
        "backups/snapshots/old snapshot",
    }
    assert production not in _removed(guard)
    assert production.exists()
    assert _removed(guard) == (set() if fail else old)
    calls = _calls(guard)
    for call in archives:
        removes = [c for c in calls if c[0] == "rm" and c[-1] == call[1]]
        assert not removes if fail else calls.index(call) < calls.index(removes[0])
    log = (guard / "guard.log").read_text()
    assert "untrusted provider output" not in log
    assert "archive failed; kept" in log if fail else "archived key=" in log


def test_archive_disabled_retains_existing_approved_rotation(guard: Path) -> None:
    old = _archive_candidates(guard)
    production = _file(guard, "backups/application/production/logical/old.dump", hours=25)
    assert (
        _run(
            guard, config=ARCHIVE_CONFIG.replace("ARCHIVE_ENABLED=1", "ARCHIVE_ENABLED=0")
        ).returncode
        == 0
    )
    assert not _calls(guard, "ac-archive-put")
    assert _removed(guard) == old | {production}


def test_archive_needs_config_opt_in_and_backup_rotation_approval(
    guard: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = _archive_candidates(guard)
    monkeypatch.setenv("ARCHIVE_ENABLED", "1")
    assert _run(guard, config=ARCHIVE_CONFIG.replace("ARCHIVE_ENABLED=1\n", "")).returncode == 0
    assert not _calls(guard, "ac-archive-put")
    assert _removed(guard) == old
    (guard / "calls").unlink()
    assert _run(guard, config="ARCHIVE_ENABLED=1\n").returncode == 0
    assert not _calls(guard, "ac-archive-put")
    assert not _removed(guard)


def test_invalid_archive_configuration_fails_before_cleanup(guard: Path) -> None:
    assert _run(guard, config="ARCHIVE_ENABLED=yes\n").returncode == 1
    assert not _calls(guard)


def test_archive_default_is_disabled() -> None:
    assert "ARCHIVE_ENABLED=0" in CONF.read_text()


def test_raw_spool_is_inventoried_even_with_sufficient_disk_and_never_pruned(guard, monkeypatch):
    spool = guard / "raw" / "production"
    spool.mkdir(parents=True)
    raw = spool / "hour.ndjson"
    raw.write_bytes(b"durable")
    monkeypatch.setenv("AC_DISK_TELEMETRY", str(spool.parent))
    result = _run(guard, free="100")
    assert result.returncode == 0
    assert "telemetry_spool=" in (guard / "guard.log").read_text()
    assert '"bytes": 7' in (guard / "guard.log").read_text()
    assert raw.read_bytes() == b"durable"


@pytest.mark.parametrize("native", ["named", "unnamed", "missing"])
def test_native_images_are_named_before_any_prune(guard: Path, native: str) -> None:
    """16 Nov 2026: the unnamed native C1 image was pruned and C1 failed. Each image a native
    helper unit runs is named before the prune; a missing one is logged."""
    ref = "sha256:" + "f" * 64
    unit = guard / "units" / "ac-sales-xray-native-staging.service"
    unit.parent.mkdir()
    unit.write_text(f"ExecStart=/usr/bin/python3 helper.py --socket /run/x --image-ref {ref}\n")
    _run(guard, free="1,1,1,1,1,1,1,1,1,1", native=native)
    calls = _calls(guard, "docker")
    tags = [call for call in calls if call[1:2] == ["tag"]]
    if native == "unnamed":
        assert tags == [["docker", "tag", ref, "ac-sales-xray-native:kept-" + "f" * 12]]
        prune = next(i for i, call in enumerate(calls) if call[1:3] == ["image", "prune"])
        assert calls.index(tags[0]) < prune
    else:
        assert tags == []
    log = (guard / "guard.log").read_text()
    assert ("native image missing ref=" + ref in log) is (native == "missing")


def _native_unit(root: Path, environment: str, ref: str) -> None:
    unit = root / "units" / f"ac-sales-xray-native-{environment}.service"
    unit.parent.mkdir(exist_ok=True)
    unit.write_text(f"ExecStart=/usr/bin/python3 helper.py --socket /run/x --image-ref {ref}\n")


def _native_artifact(root: Path, ref: str, *, honest: bool = True) -> Path:
    """An installer artifact: the env names the image and the transport sha256 of the tar."""
    import hashlib

    directory = root / "artifacts" / ("sales-xray-native-" + "a" * 40)
    directory.mkdir(parents=True)
    tar = directory / "native-image.tar.gz"
    tar.write_bytes(b"image bytes")
    digest = hashlib.sha256(tar.read_bytes() if honest else b"other").hexdigest()
    (directory / "native-image.env").write_text(
        f"AC_NATIVE_IMAGE={ref}\nAC_NATIVE_TRANSPORT_SHA256={digest}\n"
    )
    return tar


REF = "sha256:" + "f" * 64


@pytest.mark.parametrize("free", ["1", "100"])
def test_missing_native_image_is_reloaded_from_the_verified_artifact(
    guard: Path, free: str
) -> None:
    """6 Dec 2026: the pinned production image vanished and uploads failed for 3 days. It is
    reloaded from the installer's tar, even when free space is fine, and nobody is paged."""
    for environment in ("production", "staging"):
        _native_unit(guard, environment, REF)
    tar = _native_artifact(guard, REF)
    _run(guard, free=free, native="missing_until_load")
    loads = [call for call in _calls(guard, "docker") if call[1:2] == ["load"]]
    assert loads == [["docker", "load", "--input", str(tar)]]
    assert not (guard / "notified").exists()
    log = (guard / "guard.log").read_text()
    assert "native image reloaded ref=" + REF in log
    assert "native image named ref=" + REF in log


def test_native_image_is_not_loaded_from_a_tampered_tar_and_owner_is_told_once(
    guard: Path,
) -> None:
    _native_unit(guard, "production", REF)
    _native_artifact(guard, REF, honest=False)
    _run(guard, free="1", native="missing_until_load")
    _run(guard, free="1", native="missing_until_load")
    assert [c for c in _calls(guard, "docker") if c[1:2] == ["load"]] == []
    sent = (guard / "notified").read_text().splitlines()
    assert len(sent) == 1  # the second run is within the quiet period
    assert "DOWN" in sent[0] and REF[:19] in sent[0]
    log = (guard / "guard.log").read_text()
    assert "sha256 mismatch" in log and "native image alert sent" in log


def test_missing_native_image_without_any_artifact_alerts_even_if_disk_is_fine(
    guard: Path,
) -> None:
    _native_unit(guard, "staging", REF)
    _run(guard, free="100", native="missing")
    assert len((guard / "notified").read_text().splitlines()) == 1


def test_native_alert_failure_is_logged_and_retried(guard: Path) -> None:
    _native_unit(guard, "production", REF)
    _run(guard, free="1", native="missing", fail="ac-notify-owner")
    assert "native image alert FAILED" in (guard / "guard.log").read_text()
    assert not (guard / "state").exists()  # no quiet-period mark, so the next run tries again


def test_missing_development_native_image_is_logged_not_reloaded_or_paged(guard: Path) -> None:
    _native_unit(guard, "development-live", REF)
    _native_artifact(guard, REF)
    _run(guard, free="1", native="missing_until_load")
    assert [c for c in _calls(guard, "docker") if c[1:2] == ["load"]] == []
    assert not (guard / "notified").exists()
    assert "native image missing ref=" + REF in (guard / "guard.log").read_text()


# 10 Dec 2026: the raw telemetry spool passed the writer's 512 MB cap with the lake export off
# and production telemetry answered 503 for ~24 h. Old closed segments now MOVE to an archive.
DAY = 24 * 3600


def _spool(guard: Path, environment: str = "production") -> Path:
    spool = guard / "intake" / environment / "telemetry" / environment
    spool.mkdir(parents=True)
    (spool / ".lock").touch()
    return spool


def _archive_of(spool: Path) -> Path:
    return spool.parents[1] / "telemetry-archive" / spool.name


def _aged(path: Path, data: bytes, *, days: float) -> Path:
    path.write_bytes(data)
    when = time.time() - days * DAY
    os.utime(path, (when, when))
    return path


def _tree(root: Path) -> dict[str, bytes]:
    return {
        str(p.relative_to(root)): p.read_bytes()
        for p in root.rglob("*")
        if p.is_file() and not p.is_symlink()
    }


@pytest.mark.parametrize(("environment", "free"), [("production", "100"), ("staging", "7")])
def test_old_closed_telemetry_segments_move_to_the_archive_and_nothing_is_deleted(
    guard: Path, monkeypatch: pytest.MonkeyPatch, environment: str, free: str
) -> None:
    spool = _spool(guard, environment)
    old = {
        _aged(spool / "2026-11-01T10-host-a.ndjson", b"a" * 10, days=8),
        _aged(spool / "2026-11-02T11-host-b.ndjson", b"b" * 20, days=30),
    }
    new = _aged(spool / "2026-12-08T09-host-c.ndjson", b"c" * 5, days=6)
    stale_open = _aged(spool / "2026-11-01T12-host-d.open", b"d" * 7, days=30)
    old_gz = _aged(spool / "2026-11-01T13-host-e.ndjson.gz", b"e" * 3, days=30)
    os.utime(spool / ".lock", (time.time() - 30 * DAY,) * 2)
    (spool / "counters").mkdir()
    nested = _aged(spool / "counters" / "old.ndjson", b"f" * 2, days=30)
    outside = _aged(guard / "outside.ndjson", b"g" * 4, days=30)
    link = spool / "linked.ndjson"
    link.symlink_to(outside)
    os.utime(link, (time.time() - 30 * DAY,) * 2, follow_symlinks=False)
    before = _tree(guard / "intake")
    monkeypatch.setenv("AC_DISK_TELEMETRY", str(spool.parent))

    result = _run(guard, free=free)

    assert result.returncode == 0, result.stderr
    archive = _archive_of(spool)
    assert {p.name for p in archive.iterdir()} == {p.name for p in old}
    for path in old:
        assert not path.exists()
    for path in (new, stale_open, old_gz, nested, spool / ".lock"):
        assert path.exists()
    assert link.is_symlink() and outside.exists()
    after = _tree(guard / "intake")
    # Same bytes under the same names: only the two old segments changed folder.
    moved = {f"{environment}/telemetry/{environment}/{p.name}" for p in old}
    assert {k for k in before if k not in moved} == {k for k in after if "archive" not in k}
    assert sorted(before[k] for k in moved) == sorted(
        v for k, v in after.items() if "telemetry-archive" in k
    )
    for directory in (archive, archive.parent):
        assert stat.S_IMODE(directory.stat().st_mode) == 0o700
        assert directory.stat().st_uid == spool.stat().st_uid
    assert not _removed(guard)
    log = (guard / "guard.log").read_text()
    left = sum(p.stat().st_size for p in spool.iterdir() if p.is_file() and not p.is_symlink())
    assert (
        f"telemetry archive env={environment} moved_files=2 moved_bytes=30 kept_name_exists=0 "
        f"failed=0 spool_top_level_bytes={left} older_than_days=7"
    ) in log
    assert "WARNING telemetry spool" not in log
    assert "DO NOT LOG" not in log and "aaaa" not in log
    # The inventory still runs afterwards and no longer counts the archived segments.
    assert '"files": 3' in log


def test_existing_archive_file_is_never_overwritten(
    guard: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    spool = _spool(guard)
    archive = _archive_of(spool)
    archive.mkdir(parents=True, mode=0o700)
    (archive / "2026-11-01T10-host-a.ndjson").write_bytes(b"archived first")
    segment = _aged(spool / "2026-11-01T10-host-a.ndjson", b"same name, new bytes", days=9)
    monkeypatch.setenv("AC_DISK_TELEMETRY", str(spool.parent))
    assert _run(guard, free="100").returncode == 0
    assert segment.read_bytes() == b"same name, new bytes"
    assert (archive / "2026-11-01T10-host-a.ndjson").read_bytes() == b"archived first"
    assert (
        "moved_files=0 moved_bytes=0 kept_name_exists=1 failed=0"
        in (guard / "guard.log").read_text()
    )


def test_busy_spool_lock_skips_the_move_and_the_guard_continues(
    guard: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    spool = _spool(guard)
    segment = _aged(spool / "2026-11-01T10-host-a.ndjson", b"pending", days=30)
    monkeypatch.setenv("AC_DISK_TELEMETRY", str(spool.parent))
    with (spool / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        result = _run(guard, free="7")
    assert result.returncode == 0, result.stderr
    assert segment.read_bytes() == b"pending"
    assert not _archive_of(spool).parent.exists()
    log = (guard / "guard.log").read_text()
    assert "telemetry archive skipped env=production: spool lock busy" in log
    assert "telemetry_spool=" in log
    assert ["docker", "image", "prune", "-f"] in _calls(guard, "docker")


def test_spool_without_a_lock_file_is_skipped_and_no_lock_is_created(
    guard: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    spool = _spool(guard)
    (spool / ".lock").unlink()
    segment = _aged(spool / "2026-11-01T10-host-a.ndjson", b"pending", days=30)
    monkeypatch.setenv("AC_DISK_TELEMETRY", str(spool.parent))
    assert _run(guard, free="100").returncode == 0
    assert segment.exists() and not (spool / ".lock").exists()
    assert "skipped env=production: no spool lock file" in (guard / "guard.log").read_text()


def test_archive_failure_is_logged_and_does_not_stop_the_guard(
    guard: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    spool = _spool(guard)
    segment = _aged(spool / "2026-11-01T10-host-a.ndjson", b"pending", days=30)
    elsewhere = _directory(guard, "elsewhere")
    _archive_of(spool).parent.mkdir()
    _archive_of(spool).symlink_to(elsewhere, target_is_directory=True)
    monkeypatch.setenv("AC_DISK_TELEMETRY", str(spool.parent))
    result = _run(guard, free="7")
    assert result.returncode == 0, result.stderr
    assert segment.exists() and not any(elsewhere.iterdir())
    log = (guard / "guard.log").read_text()
    assert "archive path is a symlink" in log and "telemetry archive failed" in log
    assert "telemetry_spool=" in log
    assert ["docker", "image", "prune", "-f"] in _calls(guard, "docker")


def test_archive_age_is_configurable_and_full_spool_warns(
    guard: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    spool = _spool(guard)
    three_days = _aged(spool / "2026-12-08T10-host-a.ndjson", b"x", days=3)
    one_day = _aged(spool / "2026-12-10T10-host-b.ndjson", b"y", days=1)
    big = spool / "2026-12-11T10-host-c.open"
    with big.open("wb") as handle:  # sparse: st_size counts, the disk does not
        handle.truncate(401 * 1024 * 1024)
    monkeypatch.setenv("AC_DISK_TELEMETRY", str(spool.parent))
    assert _run(guard, free="100", config="TELEMETRY_ARCHIVE_DAYS=2\n").returncode == 0
    assert not three_days.exists() and one_day.exists() and big.exists()
    assert (_archive_of(spool) / three_days.name).read_bytes() == b"x"
    log = (guard / "guard.log").read_text()
    assert "moved_files=1 moved_bytes=1" in log and "older_than_days=2" in log
    left = 401 * 1024 * 1024 + 1
    assert f"WARNING telemetry spool env=production spool_top_level_bytes={left} " in log
