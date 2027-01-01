from __future__ import annotations

import os
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

FOUNDATION = Path(__file__).resolve().parents[2] / "infra" / "vps-foundation"
SCRIPT = FOUNDATION / "scripts" / "ac-backup-alert"
UNIT = "ac-restic-postgres-restore-proof@production"
# nivi's ac-janitor-relay accepts these names (ALERT-<host>-backup added 11 Dec 2026).
RELAY_NAME = re.compile(
    r"(steward-[a-z0-9]+|ALERT-[a-z0-9]+-(?:disk|backup))-[0-9]{8}-[0-9]{4}(-[0-9]+)?\.md"
)


def _alert(tmp_path: Path, result: str, unit: str = UNIT) -> subprocess.CompletedProcess[str]:
    outbox = tmp_path / "outbox"
    outbox.mkdir(exist_ok=True)
    env = dict(
        os.environ,
        AC_BACKUP_ALERT_STATE_DIR=str(tmp_path / "state"),
        AC_BACKUP_ALERT_OUTBOX=str(outbox),
        AC_BACKUP_ALERT_RESULT=result,
    )
    return subprocess.run(  # noqa: S603 - the reviewed script, fixed arguments
        ["bash", str(SCRIPT), unit],  # noqa: S607
        env=env,
        check=True,
        capture_output=True,
        text=True,
    )


def _alerts(tmp_path: Path) -> list[Path]:
    return sorted(p for p in (tmp_path / "outbox").iterdir() if not p.name.startswith("."))


def test_one_alert_per_failure_streak(tmp_path: Path) -> None:
    _alert(tmp_path, "exit-code")
    first = _alerts(tmp_path)
    assert len(first) == 1
    assert RELAY_NAME.fullmatch(first[0].name)
    assert first[0].name.startswith("ALERT-ac-backup-")
    text = first[0].read_text(encoding="utf-8")
    assert text.startswith("# ALERT ")
    assert f"{UNIT}.service" in text
    # The same failure streak stays silent.
    _alert(tmp_path, "exit-code")
    _alert(tmp_path, "timeout")
    assert len(_alerts(tmp_path)) == 1
    # A success clears the streak; the next failure alerts again.
    _alert(tmp_path, "success")
    assert not (tmp_path / "state" / f"{UNIT}.alerted").exists()
    _alert(tmp_path, "exit-code")
    assert len(_alerts(tmp_path)) == 2


def test_success_without_a_streak_writes_nothing(tmp_path: Path) -> None:
    _alert(tmp_path, "success")
    assert _alerts(tmp_path) == []


def test_invalid_unit_name_is_refused(tmp_path: Path) -> None:
    result = subprocess.run(  # noqa: S603 - the reviewed script, a fixed bad name
        ["bash", str(SCRIPT), "../etc/passwd"],  # noqa: S607
        capture_output=True,
    )
    assert result.returncode == 2


def test_restore_proof_unit_alerts_on_failure_and_clears_on_success() -> None:
    unit = (FOUNDATION / "config/systemd/ac-restic-postgres-restore-proof@.service").read_text()
    assert "OnFailure=ac-backup-alert@%N.service" in unit
    assert "OnSuccess=ac-backup-alert@%N.service" in unit
    handler = (FOUNDATION / "config/systemd/ac-backup-alert@.service").read_text()
    assert "ExecStart=/usr/local/sbin/ac-backup-alert %i" in handler
    scope = (FOUNDATION / "config/release/install-scope-backup.txt").read_text().split()
    assert "/usr/local/sbin/ac-backup-alert" in scope
    assert "/etc/systemd/system/ac-backup-alert@.service" in scope


def test_simultaneous_failures_keep_one_private_note_per_unit(tmp_path: Path) -> None:
    units = [UNIT, "ac-restic-backup", "ac-restic-restore-check"]
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda unit: _alert(tmp_path, "exit-code", unit), units * 2))
    notes = _alerts(tmp_path)
    assert len(notes) == len(units)
    for unit in units:
        assert sum(f"{unit}.service" in note.read_text() for note in notes) == 1
    assert "journalctl -u" in notes[0].read_text()
    assert "$(journalctl" not in SCRIPT.read_text()
