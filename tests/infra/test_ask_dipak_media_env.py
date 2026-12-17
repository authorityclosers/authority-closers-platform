"""The Ask Dipak media token comes from its own Infisical folder only, and reaches the API only
(owner, 17 Dec 2026: OB03 live in the Authority Closers org; root R2_* are the backups')."""

from __future__ import annotations

import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LOADER = ROOT / "infra/application/scripts/load-ask-dipak-media-env.py"
INSTALLER = (ROOT / "infra/application/scripts/install-application-release.sh").read_text(
    encoding="utf-8"
)
COMPOSE = (ROOT / "infra/application/compose.yaml").read_text(encoding="utf-8")
MEDIA = (
    "AC_ASK_DIPAK_MEDIA_R2_ENDPOINT",
    "AC_ASK_DIPAK_MEDIA_R2_BUCKET",
    "AC_ASK_DIPAK_MEDIA_R2_ACCESS_KEY_ID",
    "AC_ASK_DIPAK_MEDIA_R2_SECRET_ACCESS_KEY",
)
FOLDER = {
    "R2_ENDPOINT": f"https://{'0' * 32}.r2.cloudflarestorage.com",
    "R2_OBJECT_BUCKET": "ac-ask-dipak-media",
    "R2_ACCESS_KEY_ID": "media-key-id",
    "R2_SECRET_ACCESS_KEY": "media-secret-value",
}
BACKUP = {
    "R2_ENDPOINT": "https://backup.r2.cloudflarestorage.com",
    "R2_ACCESS_KEY_ID": "backup-key-id",
    "R2_SECRET_ACCESS_KEY": "backup-secret-value",
}


def _run(
    tmp_path: Path, folder: dict[str, str] | None, **extra: str
) -> tuple[dict[str, str], str, list[str]]:
    """Run the loader with a fake `infisical`; return the child's environment, stderr, calls."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    calls = tmp_path / "calls.txt"
    reply = tmp_path / "reply.json"
    if folder is not None:
        reply.write_text(json.dumps([{"key": k, "value": v} for k, v in folder.items()]))
    fake = bin_dir / "infisical"
    fake.write_text(
        "#!/bin/sh\n"
        f'printf "%s\\n" "$*" >> {calls}\n'
        f'[ -f {reply} ] || {{ echo "Folder not found" >&2; exit 1; }}\n'
        f"cat {reply}\n"
    )
    fake.chmod(fake.stat().st_mode | stat.S_IXUSR)
    env = {
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        "INFISICAL_TOKEN": "short-lived-machine-token",
        "INFISICAL_PROJECT_ID": "b421c44e-4599-4394-8df6-758ed8aedfed",
        "AC_INFISICAL_ENVIRONMENT": "prod",
        **BACKUP,
        **extra,
    }
    done = subprocess.run(  # noqa: S603 - test-controlled loader and child
        [
            sys.executable,
            str(LOADER),
            sys.executable,
            "-c",
            "import json, os; print(json.dumps(dict(os.environ)))",
        ],
        env=env,
        capture_output=True,
        text=True,
        check=True,
    )
    lines = calls.read_text().splitlines() if calls.exists() else []
    return json.loads(done.stdout), done.stderr, lines


def test_reads_only_its_folder_and_renames_the_four_values(tmp_path: Path) -> None:
    child, stderr, calls = _run(tmp_path, FOLDER)
    assert child["AC_ASK_DIPAK_MEDIA_R2_ENDPOINT"] == FOLDER["R2_ENDPOINT"]
    assert child["AC_ASK_DIPAK_MEDIA_R2_BUCKET"] == "ac-ask-dipak-media"
    assert child["AC_ASK_DIPAK_MEDIA_R2_ACCESS_KEY_ID"] == "media-key-id"
    assert child["AC_ASK_DIPAK_MEDIA_R2_SECRET_ACCESS_KEY"] == FOLDER["R2_SECRET_ACCESS_KEY"]
    # The inherited backup credentials are untouched and never become media values.
    assert child["R2_ACCESS_KEY_ID"] == "backup-key-id"
    assert "backup" not in "".join(child[name] for name in MEDIA)
    assert calls == [
        "export --projectId=b421c44e-4599-4394-8df6-758ed8aedfed --env=prod "
        "--path=/ask-dipak-media --format=json"
    ]
    assert stderr == ""


def test_a_missing_folder_sets_nothing_and_never_falls_back_to_backup_keys(tmp_path: Path) -> None:
    child, stderr, calls = _run(tmp_path, None)
    assert not any(name in child for name in MEDIA)
    assert child["R2_SECRET_ACCESS_KEY"] == BACKUP["R2_SECRET_ACCESS_KEY"]
    assert "answer clips stay off" in stderr
    assert "secret" not in stderr and "backup" not in stderr
    assert len(calls) == 1


def test_an_incomplete_folder_sets_none(tmp_path: Path) -> None:
    partial = {k: v for k, v in FOLDER.items() if k != "R2_SECRET_ACCESS_KEY"}
    child, stderr, _ = _run(tmp_path, partial)
    assert not any(name in child for name in MEDIA)
    assert "answer clips stay off" in stderr


def test_media_names_from_anywhere_else_are_dropped(tmp_path: Path) -> None:
    child, _, _ = _run(
        tmp_path, None, AC_ASK_DIPAK_MEDIA_R2_ACCESS_KEY_ID="from-application-folder"
    )
    assert "AC_ASK_DIPAK_MEDIA_R2_ACCESS_KEY_ID" not in child


def test_dedicated_names_in_the_folder_also_work(tmp_path: Path) -> None:
    dedicated = {f"AC_ASK_DIPAK_MEDIA_{k.replace('OBJECT_', '')}": v for k, v in FOLDER.items()}
    child, _, _ = _run(tmp_path, dedicated)
    assert child["AC_ASK_DIPAK_MEDIA_R2_BUCKET"] == "ac-ask-dipak-media"
    assert child["AC_ASK_DIPAK_MEDIA_R2_SECRET_ACCESS_KEY"] == FOLDER["R2_SECRET_ACCESS_KEY"]


def test_the_release_wrapper_runs_the_loader_inside_its_secrets() -> None:
    wrapper = INSTALLER.split("with_release_secrets() {", maxsplit=1)[1].split("\n}", maxsplit=1)[0]
    assert 'ask_dipak_media=(python3 "$release_dir/scripts/load-ask-dipak-media-env.py")' in wrapper
    assert '\' sh "${ask_dipak_media[@]}" "$@"' in wrapper
    # The loader is optional so an older rollback target still installs.
    assert (
        '[[ -n "${release_dir:-}" && -f "$release_dir/scripts/load-ask-dipak-media-env.py" ]]'
        in wrapper
    )


def _service_blocks() -> dict[str, str]:
    services = COMPOSE.split("\nservices:\n", maxsplit=1)[1]
    blocks: dict[str, str] = {}
    for match in re.finditer(
        r"^  ([a-z][a-z0-9-]*):\n((?:(?:    .*)?\n)*)", services, re.MULTILINE
    ):
        blocks[match[1]] = match[2]
    return blocks


def test_only_the_api_maps_the_media_token_and_no_service_maps_backup_r2() -> None:
    blocks = _service_blocks()
    assert "api" in blocks
    for service, block in blocks.items():
        for name in MEDIA:
            assert (f"{name}: ${{{name}:-}}" in block) == (service == "api"), (service, name)
        for name in BACKUP:
            assert not re.search(rf"^\s+{name}:", block, re.MULTILINE), (service, name)
