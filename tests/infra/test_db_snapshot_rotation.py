from __future__ import annotations

import re
import shlex
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "ops" / "ac-db-snapshot"


def _rclone_calls() -> list[list[str]]:
    calls = []
    for line in SCRIPT.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if stripped.startswith("#") or "rclone --config" not in stripped:
            continue
        command = stripped[stripped.index("rclone --config") :]
        command = command.split(" | ")[0].split(" || ")[0].rstrip(")")
        calls.append(shlex.split(command))
    return calls


def _subcommand(call: list[str]) -> str:
    assert call[:3] == ["rclone", "--config", "/root/ac-drive/rclone.conf"]
    return call[3]


def test_script_is_valid_bash() -> None:
    subprocess.run(["bash", "-n", str(SCRIPT)], check=True)


@pytest.mark.skipif(shutil.which("shellcheck") is None, reason="shellcheck is not installed")
def test_script_passes_shellcheck_errors() -> None:
    subprocess.run(["shellcheck", "--severity=error", str(SCRIPT)], check=True)


def test_rotation_deletes_on_drive_are_permanent() -> None:
    calls = _rclone_calls()
    rotation = [call for call in calls if _subcommand(call) in {"delete", "rmdirs", "purge"}]
    assert [_subcommand(call) for call in rotation] == ["delete", "rmdirs"]
    for call in rotation:
        # Owner decision 11 Dec 2026: rotated copies skip the Drive Trash.
        assert "--drive-use-trash=false" in call
        assert call[4] == "acdrive:AC Backups/postgres/$env"


def test_rotation_keeps_the_existing_retention() -> None:
    text = SCRIPT.read_text(encoding="utf-8")
    delete = next(call for call in _rclone_calls() if _subcommand(call) == "delete")
    assert delete[delete.index("--min-age") + 1] == "14d"
    assert 'ls -1dt "$root"/*/ 2>/dev/null | tail -n +25 | xargs -r rm -rf' in text


def test_only_rotation_changes_trash_behaviour() -> None:
    for call in _rclone_calls():
        if _subcommand(call) in {"copy", "size"}:
            assert not any(arg.startswith("--drive-use-trash") for arg in call)
    # No other path may disable the Trash (for example a global flag or env var).
    text = SCRIPT.read_text(encoding="utf-8")
    assert "RCLONE_DRIVE_USE_TRASH" not in text
    assert len(re.findall(r"--drive-use-trash=false", text)) == 2


def test_stdout_contract_is_only_the_snapshot_directory() -> None:
    # ac-ship reads `ac-db-snapshot production ... | tail -1` as the directory.
    lines = [
        line.strip()
        for line in SCRIPT.read_text(encoding="utf-8").splitlines()
        if line.strip().startswith("echo ")
    ]
    assert lines[-1] == 'echo "$dir"'
    assert all(line.endswith(">&2") for line in lines[:-1] if "rotation" in line)
