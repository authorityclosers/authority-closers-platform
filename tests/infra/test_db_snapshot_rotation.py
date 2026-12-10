from __future__ import annotations

import os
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
        if stripped.startswith("#") or 'rclone --config "$RCLONE_CONF"' not in stripped:
            continue
        command = stripped[stripped.index("rclone --config") :]
        command = command.split(" | ")[0].split(" || ")[0].rstrip(")")
        calls.append(shlex.split(command))
    return calls


def _subcommand(call: list[str]) -> str:
    assert call[:3] == ["rclone", "--config", "$RCLONE_CONF"]
    return call[3]


def test_script_is_valid_bash() -> None:
    subprocess.run(["bash", "-n", str(SCRIPT)], check=True)
    assert "RCLONE_CONF=/root/ac-drive/rclone.conf" in SCRIPT.read_text(encoding="utf-8")


@pytest.mark.skipif(shutil.which("shellcheck") is None, reason="shellcheck is not installed")
def test_script_passes_shellcheck_errors() -> None:
    subprocess.run(["shellcheck", "--severity=error", str(SCRIPT)], check=True)


def test_rotation_deletes_on_drive_are_permanent() -> None:
    rotation = [c for c in _rclone_calls() if _subcommand(c) in {"delete", "rmdirs", "purge"}]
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
    assert "--keep-within 14d" in text


def test_only_deletes_skip_the_trash() -> None:
    for call in _rclone_calls():
        if _subcommand(call) in {"copy", "size"}:
            assert not any(arg.startswith("--drive-use-trash") for arg in call)
    text = SCRIPT.read_text(encoding="utf-8")
    assert len(re.findall(r"--drive-use-trash=false", text)) == 2
    # Restic prunes on Drive also skip the Trash, and only inside the encrypted child.
    assert text.count("RCLONE_DRIVE_USE_TRASH=false") == 1
    assert text.index("RCLONE_DRIVE_USE_TRASH=false") < text.index("\nenv=")


def test_password_comes_only_from_the_backup_wrapper() -> None:
    text = SCRIPT.read_text(encoding="utf-8")
    assert "RESTIC_PASSWORD=" not in text and "password-file" not in text
    assert ': "${RESTIC_PASSWORD:?' in text
    assert "/usr/local/sbin/ac-infisical-run-backup" in text


# ---- functional runs with stub commands ------------------------------------------------


@pytest.fixture
def box(tmp_path: Path) -> dict:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "calls.log"

    def stub(name: str, body: str) -> None:
        path = bin_dir / name
        path.write_text("#!/bin/bash\n" + body, encoding="utf-8")
        path.chmod(0o755)

    stub("install", f'echo "install $*" >> {log}\nargs=()\nfor a in "$@"; do case "$a" in -o|-g|-m) skip=1; continue;; esac\n'
         '[[ -n "${skip:-}" ]] && { skip=; continue; }; [[ "$a" == -d ]] && continue; args+=("$a"); done\nmkdir -p "${args[@]}"\n')
    stub("chgrp", "exit 0\n")
    stub("nice", 'shift 2; exec "$@"\n')
    stub(
        "docker",
        f'echo "docker $*" >> {log}\n'
        'case "$*" in\n'
        '  *pg_dump*) head -c 200000 /dev/zero | tr "\\0" "x";;\n'
        '  *"pg_restore --list"*) cat >/dev/null; for i in $(seq 1 150); do echo "$i; 0 0 TABLE x"; done;;\n'
        '  *alembic_version*) echo 20261210_0136;;\n'
        "esac\n",
    )
    stub("rclone", f'echo "rclone $* tps=${{RCLONE_TPSLIMIT:-}} lls=${{RCLONE_LOW_LEVEL_RETRIES:-}}" >> {log}\ncase "$*" in *" size "*) echo \'{{"bytes": 999999999}}\';; esac\n')
    stub(
        "restic",
        f'echo "restic $* repo=$RESTIC_REPOSITORY trash=$RCLONE_DRIVE_USE_TRASH tps=${{RCLONE_TPSLIMIT:-}}" >> {log}\n'
        'while [[ "$1" == --* ]]; do [[ "$1" == --retry-lock ]] && shift; shift; done\n'
        'case "$1" in\n'
        '  cat) [[ -e "$STUB_REPO_MISSING" ]] && exit 1; exit 0;;\n'
        '  init) rm -f "$STUB_REPO_MISSING"; exit 0;;\n'
        '  backup) [[ -e "$STUB_BACKUP_FAIL" ]] && exit 1\n'
        '    echo \'{"message_type":"summary","snapshot_id":"' + "a" * 64 + '"}\'; exit 0;;\n'
        '  restore) shift; target=""; inc=""; while [[ $# -gt 0 ]]; do case "$1" in --target) target=$2; shift;; --include) inc=$2; shift;; esac; shift; done\n'
        '    mkdir -p "$target$(dirname "$inc")"; cp "$inc" "$target$inc"\n'
        '    [[ -e "$STUB_CORRUPT" ]] && echo corrupt >> "$target$inc"; exit 0;;\n'
        "  forget) [[ -e \"$STUB_FORGET_FAIL\" ]] && exit 1; exit 0;;\n"
        "esac\nexit 0\n",
    )
    wrapper = bin_dir / "wrapper"
    wrapper.write_text('#!/bin/bash\n[[ "$1" == -- ]] && shift\nRESTIC_PASSWORD=test-only exec "$@"\n')
    wrapper.chmod(0o755)
    conf = tmp_path / "ac-db-snapshot.conf"
    env = dict(
        os.environ,
        PATH=f"{bin_dir}:{os.environ['PATH']}",
        AC_DB_SNAPSHOT_ROOT=str(tmp_path / "backups"),
        AC_DB_SNAPSHOT_BACKUP_WRAPPER=str(wrapper),
        AC_DB_SNAPSHOT_CACHE=str(tmp_path / "cache"),
        AC_DB_SNAPSHOT_CONF=str(conf),
        AC_BACKUP_ALERT_BIN=str(tmp_path / "no-alert"),
        TMPDIR=str(tmp_path),
        STUB_REPO_MISSING=str(tmp_path / "repo-missing"),
        STUB_BACKUP_FAIL=str(tmp_path / "backup-fail"),
        STUB_CORRUPT=str(tmp_path / "corrupt"),
        STUB_FORGET_FAIL=str(tmp_path / "forget-fail"),
    )
    env.pop("RESTIC_PASSWORD", None)
    return {"tmp": tmp_path, "log": log, "env": env, "conf": conf}


def _run(box: dict, conf: str, *flags: str) -> subprocess.CompletedProcess[str]:
    box["conf"].write_text(conf, encoding="utf-8")
    for flag in flags:
        (box["tmp"] / flag).touch()
    box["log"].write_text("")
    return subprocess.run(
        ["bash", str(SCRIPT), "staging", "scheduled"],
        env=box["env"],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


BOTH = "ENCRYPTED_COPY_STAGING=yes\nPLAIN_COPY_STAGING=yes\n"
ENCRYPTED_ONLY = "ENCRYPTED_COPY_STAGING=yes\nPLAIN_COPY_STAGING=no\n"


def _calls(box: dict, word: str) -> list[str]:
    return [line for line in box["log"].read_text().splitlines() if line.startswith(word)]


def test_encrypted_copy_is_uploaded_read_back_and_verified(box: dict) -> None:
    out = _run(box, BOTH)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip().splitlines()[-1].startswith(str(box["tmp"] / "backups/staging-snapshots/"))
    assert len(out.stdout.strip().splitlines()) == 1
    assert "uploaded, downloaded, decrypted, sha256" in out.stderr
    backup = [c for c in _calls(box, "restic") if " backup " in c][0]
    assert "repo=rclone:acdrive:AC Backups/postgres-restic" in backup
    assert "--tag environment=staging" in backup and "trash=false" in backup
    assert any(" restore " in c for c in _calls(box, "restic"))
    assert any(" copy " in c for c in _calls(box, "rclone"))
    assert not list(box["tmp"].glob("ac-db-snapshot-verify.*"))


def test_encrypted_failure_is_loud_but_plain_copy_carries_the_run(box: dict) -> None:
    out = _run(box, BOTH, "backup-fail")
    assert out.returncode == 0
    assert "ENCRYPTED DRIVE COPY FAILED for staging" in out.stderr
    assert any(" copy " in c for c in _calls(box, "rclone"))


def test_encrypted_failure_fails_the_run_once_plain_is_retired(box: dict) -> None:
    out = _run(box, ENCRYPTED_ONLY, "backup-fail")
    assert out.returncode == 1
    assert "ENCRYPTED DRIVE COPY FAILED" in out.stderr
    assert not any(" copy " in c for c in _calls(box, "rclone"))
    assert out.stdout == ""


def test_read_back_mismatch_fails(box: dict) -> None:
    out = _run(box, ENCRYPTED_ONLY, "corrupt")
    assert out.returncode == 1
    assert "read-back sha256 mismatch" in out.stderr


def test_encrypted_only_success_skips_the_plain_copy_but_still_rotates(box: dict) -> None:
    out = _run(box, ENCRYPTED_ONLY)
    assert out.returncode == 0, out.stderr
    rclone = _calls(box, "rclone")
    assert not any(" copy " in c for c in rclone)
    assert any(" delete " in c and "--drive-use-trash=false" in c for c in rclone)


def test_missing_repository_is_never_created_implicitly(box: dict) -> None:
    out = _run(box, ENCRYPTED_ONLY, "repo-missing")
    assert out.returncode == 1
    assert "repository is missing" in out.stderr
    assert not any(" init" in c for c in _calls(box, "restic"))
    box["env"]["AC_DB_SNAPSHOT_INIT_REPOSITORY"] = "1"
    out = _run(box, ENCRYPTED_ONLY, "repo-missing")
    assert out.returncode == 0, out.stderr
    assert any(c.startswith("restic --retry-lock 10m --quiet init") for c in _calls(box, "restic"))


def test_without_a_config_file_the_old_plain_path_runs(box: dict) -> None:
    box["env"]["AC_DB_SNAPSHOT_CONF"] = str(box["tmp"] / "absent.conf")
    box["log"].write_text("")
    out = subprocess.run(
        ["bash", str(SCRIPT), "staging"], env=box["env"], capture_output=True, text=True, check=False
    )
    assert out.returncode == 0, out.stderr
    assert not _calls(box, "restic")
    assert any(" copy " in c for c in _calls(box, "rclone"))


@pytest.mark.parametrize("conf", ["ENCRYPTED_COPY_STAGING=maybe\n", "OTHER=yes\n",
                                  "ENCRYPTED_COPY_STAGING=no\nPLAIN_COPY_STAGING=no\n"])
def test_bad_or_empty_configuration_refuses(box: dict, conf: str) -> None:
    out = _run(box, conf)
    assert out.returncode == 2


def test_encrypted_child_refuses_without_the_wrapper_password(box: dict) -> None:
    out = subprocess.run(
        ["bash", str(SCRIPT), "--encrypted-copy", "staging", "/nonexistent", "x", "2026-12-11 00:00:00"],
        env=box["env"], capture_output=True, text=True, check=False,
    )
    assert out.returncode != 0
    assert "must run inside ac-infisical-run-backup" in out.stderr


def test_retention_failure_never_fails_a_verified_copy(box: dict) -> None:
    out = _run(box, ENCRYPTED_ONLY, "forget-fail")
    assert out.returncode == 0, out.stderr
    assert "retention (forget/prune) did not complete" in out.stderr
    assert "uploaded, downloaded, decrypted" in out.stderr


PACING = (
    "RCLONE_TPSLIMIT=4\nRCLONE_TPSLIMIT_BURST=4\nRCLONE_DRIVE_PACER_MIN_SLEEP=200ms\n"
    "RCLONE_DRIVE_PACER_BURST=50\nRCLONE_RETRIES=6\nRCLONE_LOW_LEVEL_RETRIES=20\nRCLONE_RETRIES_SLEEP=30s\n"
)


def test_rclone_pacing_reaches_every_drive_call(box: dict) -> None:
    out = _run(box, ENCRYPTED_ONLY + PACING)
    assert out.returncode == 0, out.stderr
    rclone = _calls(box, "rclone")
    assert rclone and all("tps=4 lls=20" in c for c in rclone)
    # The encrypted child re-reads the config (systemd-run drops the caller's environment).
    restic = _calls(box, "restic")
    assert restic and all("tps=4" in c for c in restic)


@pytest.mark.parametrize(
    "line", ["RCLONE_TPSLIMIT=4; rm -rf /\n", "RCLONE_CONFIG=/tmp/x\n", "RCLONE_RETRIES=-1\n"]
)
def test_rclone_pacing_hook_is_allow_listed(box: dict, line: str) -> None:
    out = _run(box, ENCRYPTED_ONLY + line)
    assert out.returncode == 2
    assert "invalid rclone pacing line" in out.stderr


def test_without_pacing_lines_nothing_is_exported(box: dict) -> None:
    out = _run(box, ENCRYPTED_ONLY)
    assert out.returncode == 0, out.stderr
    assert all("tps= lls=" in c for c in _calls(box, "rclone"))
