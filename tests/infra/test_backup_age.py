"""ac-backup-age: a note when the newest good backup or restore check is too old, one per
streak, by whichever way still works; and each backup job's own alarm."""

from __future__ import annotations

import os
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest

FOUNDATION = Path(__file__).resolve().parents[2] / "infra" / "vps-foundation"
UNITS = FOUNDATION / "config" / "systemd"
SCRIPT = FOUNDATION / "scripts" / "ac-backup-age"
NOW = 1_800_000_000.0  # 2027-01-15 08:00 UTC
HOUR = 3600
DAY = 24 * HOUR
FIVE_MINUTE, DAILY, WEEKLY = "ac-postgres-backup", "ac-restic-backup", "ac-restic-restore-check"
PROOF = "ac-restic-postgres-restore-proof@production"


class Host:
    """The server as the check sees it: times, timers, and the two ways to tell."""

    def __init__(self, age: ModuleType, root: Path) -> None:
        self.age, self.root = age, root
        self.enabled: set[str] = set()
        self.failed: set[str] = set()
        self.notes: list[tuple[str, str]] = []  # left by ac-backup-alert
        self.owner: list[str] = []  # through ac-notify-owner
        self.outbox = True
        self.owner_answers = "sent\n"
        age.GOOD, age.STATE, age.COPIES = root / "good", root / "state", root / "copies"
        age.GOOD.mkdir()

    def good(self, unit: str, ago: float) -> None:
        path = self.age.GOOD / unit
        path.touch()
        os.utime(path, (NOW - ago, NOW - ago))

    def all_good(self) -> None:
        for unit in (FIVE_MINUTE, DAILY, WEEKLY, PROOF):
            self.enabled.add(f"{unit}.timer")
            self.good(unit, 60)

    def run(self, command: list[str], **options: object) -> SimpleNamespace:
        name = Path(command[0]).name
        if name == "systemctl":
            known = self.enabled if command[1] == "is-enabled" else self.failed
            return SimpleNamespace(returncode=0 if command[-1] in known else 1)
        if name == "ac-backup-alert":
            if not self.outbox:
                return SimpleNamespace(returncode=1)
            env = options["env"]
            assert isinstance(env, dict)
            self.notes.append((command[1], env["AC_BACKUP_ALERT_RESULT"]))
            (self.age.STATE / f"{command[1]}.alerted").touch()
            return SimpleNamespace(returncode=0)
        assert name == "ac-notify-owner"
        self.owner.append(command[1])
        return SimpleNamespace(returncode=0, stdout=self.owner_answers)

    def check(self, later: float = 0) -> int:
        return int(self.age.check(NOW + later))


@pytest.fixture
def host(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Host:
    loader = SourceFileLoader("ac_backup_age", str(SCRIPT))
    spec = spec_from_loader(loader.name, loader)
    assert spec is not None
    age = module_from_spec(spec)
    monkeypatch.setattr("sys.dont_write_bytecode", True)
    loader.exec_module(age)
    found = Host(age, tmp_path)
    monkeypatch.setattr(age.subprocess, "run", found.run)
    return found


def test_good_backups_say_nothing(host: Host) -> None:
    host.all_good()
    assert host.check() == 0
    assert host.notes == [] and host.owner == []


@pytest.mark.parametrize(
    ("unit", "fine", "late"),
    [
        (FIVE_MINUTE, 50 * 60, 61 * 60),
        (DAILY, 29 * HOUR, 31 * HOUR),
        (WEEKLY, 7.5 * DAY, 8.1 * DAY),
        (PROOF, 7.5 * DAY, 8.1 * DAY),
    ],
)
def test_each_job_has_its_own_limit_and_one_note(
    host: Host, unit: str, fine: float, late: float
) -> None:
    host.all_good()
    host.good(unit, fine)
    assert host.check() == 0 and host.notes == []
    host.good(unit, late)
    assert host.check() == 0
    [(told, why)] = host.notes
    assert told == unit and why.startswith("no good run for ")
    host.check()
    assert len(host.notes) == 1  # one per streak


def test_a_job_that_stopped_running_is_told_also_with_its_timer_off(host: Host) -> None:
    host.all_good()
    host.good(FIVE_MINUTE, 2 * DAY)
    host.enabled.clear()
    host.check()
    assert [unit for unit, _ in host.notes] == [FIVE_MINUTE]


def test_a_job_that_never_finished_well_counts_from_the_first_look(host: Host) -> None:
    host.enabled.add(f"{DAILY}.timer")
    host.check()
    host.check(29 * HOUR)
    assert host.notes == []
    host.check(31 * HOUR)
    assert [unit for unit, _ in host.notes] == [DAILY]


def test_a_failed_run_whose_own_note_did_not_leave_is_told(host: Host) -> None:
    host.all_good()
    host.failed |= {f"{DAILY}.service", f"{FIVE_MINUTE}.service"}
    host.check()
    # The five-minute backup goes again by itself: only its age is told.
    assert host.notes == [(DAILY, "the last run failed")]


def _copy(host: Host, name: str, *, whole: bool = True) -> None:
    folder = host.age.COPIES / name
    folder.mkdir(parents=True)
    if whole:
        (folder / "metadata.json").touch()


def test_the_newest_production_copy_is_looked_at_too(host: Host) -> None:
    host.all_good()
    host.age.COPIES.mkdir()
    host.check()
    assert host.notes == [
        (host.age.COPY, "production database copies on the server: none is there")
    ]
    # A new copy ends the streak; staging's and an unfinished one don't count.
    _copy(host, "20270115T075500.000001Z-12-production")
    host.check()
    assert len(host.notes) == 1
    _copy(host, "20270115T100000.000001Z-13-staging")
    _copy(host, "20270115T100000.000001Z-14-production", whole=False)
    host.good(FIVE_MINUTE, -3 * HOUR)
    host.check(3 * HOUR)
    assert host.notes[1:] == [
        (host.age.COPY, "production database copies on the server: the newest is 3 hours old")
    ]


def test_without_the_outbox_the_owner_is_told_once_and_a_lost_note_is_due_again(host: Host) -> None:
    host.all_good()
    host.good(DAILY, 4 * DAY)
    host.outbox, host.owner_answers = False, "not sent\n"
    assert host.check() == 1
    host.owner_answers = "sent\n"
    assert host.check() == 0
    assert host.check() == 0
    assert len(host.owner) == 2
    assert "ac-restic-backup: no good run for 4 days" in host.owner[-1]


def _lines(unit: str) -> list[str]:
    return (UNITS / unit).read_text(encoding="utf-8").splitlines()


@pytest.mark.parametrize(
    "unit",
    [
        "ac-restic-backup.service",
        "ac-restic-restore-check.service",
        "ac-restic-postgres-restore-proof@.service",
    ],
)
def test_daily_and_weekly_jobs_tell_of_the_first_failure(unit: str) -> None:
    assert "OnFailure=ac-backup-alert@%N.service" in _lines(unit)
    assert "OnSuccess=ac-backup-alert@%N.service" in _lines(unit)


def test_every_backup_job_keeps_when_it_finished_well(host: Host) -> None:
    for unit in host.age.LIMITS:
        name, at, _ = unit.partition("@")
        lines = _lines(f"{name}{at}.service")
        assert "StateDirectory=authority-closers/backup-good" in lines, unit
        assert "ExecStartPost=-/usr/bin/touch /var/lib/authority-closers/backup-good/%N" in lines
        assert "OnSuccess=ac-backup-alert@%N.service" in lines, unit
    assert "OnFailure=ac-backup-alert@%N.service" not in _lines("ac-postgres-backup.service")


def test_the_check_is_installed_and_switched_on_with_the_backups() -> None:
    release = FOUNDATION / "config" / "release"
    scope = (release / "install-scope-backup.txt").read_text(encoding="utf-8").split()
    manifest = (release / "install-manifest.tsv").read_text(encoding="utf-8")
    for target in (
        "/usr/local/sbin/ac-backup-age",
        "/etc/systemd/system/ac-backup-age.service",
        "/etc/systemd/system/ac-backup-age.timer",
    ):
        assert target in scope and f"\t{target}\t" in manifest
    bootstrap = (FOUNDATION / "scripts" / "bootstrap-host.sh").read_text(encoding="utf-8")
    assert bootstrap.count("ac-backup-age.timer") == 2
    assert "OnCalendar=*:7/15" in _lines("ac-backup-age.timer")
    assert os.access(SCRIPT, os.X_OK)
    compile(SCRIPT.read_text(encoding="utf-8"), str(SCRIPT), "exec")


def test_the_two_alarms_agree_on_where_a_streak_is_kept() -> None:
    handler = (FOUNDATION / "scripts" / "ac-backup-alert").read_text(encoding="utf-8")
    kept = "/var/lib/authority-closers/backup-alerts"
    assert kept in handler and kept in SCRIPT.read_text(encoding="utf-8")
    assert 'state="$state_dir/$unit.alerted"' in handler


def test_losing_the_production_directory_is_not_a_healthy_backup(host: Host) -> None:
    host.all_good()
    _copy(host, "20270115T075500.000001Z-12-production")
    host.check()
    host.age.COPIES.rename(host.root / "unmounted")
    host.check()
    host.check()
    assert host.notes == [
        (host.age.COPY, "production database copies on the server: none is there")
    ]


def test_malformed_and_future_copies_cannot_hide_a_stale_copy(host: Host) -> None:
    host.all_good()
    for name in ("20270115T060000", "20271380T000000", "20300115T000000"):
        _copy(host, f"{name}.000001Z-12-production")
    host.check()
    assert host.notes == [
        (host.age.COPY, "production database copies on the server: the newest is 2 hours old")
    ]
