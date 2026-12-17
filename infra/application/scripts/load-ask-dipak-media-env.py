#!/usr/bin/env python3
"""Run a command with the Ask Dipak media bucket's token, read from its own Infisical folder.

Owner, 17 Dec 2026: Dipak's OB03 clip is served from a private Cloudflare R2 bucket in the
Authority Closers org only. The bucket-scoped token lives in the ``/ask-dipak-media`` folder,
never at the root, where ``R2_*`` are the backup credentials. This loader, started inside the
release's ``infisical run`` (install-application-release.sh, ``with_release_secrets``):

- reads only ``/ask-dipak-media`` of the same project and environment, with the same
  short-lived machine token, and never the root or any other folder;
- keeps only the four media values, named ``AC_ASK_DIPAK_MEDIA_R2_*`` (the folder may hold
  them under those names or as ``R2_ENDPOINT``, ``R2_OBJECT_BUCKET``/``R2_BUCKET``,
  ``R2_ACCESS_KEY_ID``, ``R2_SECRET_ACCESS_KEY``), all four or none;
- drops any ``AC_ASK_DIPAK_MEDIA_R2_*`` inherited from elsewhere, so they come from the folder
  or not at all;
- fails closed: a missing or unreadable folder, or an incomplete one, sets none of them and the
  command still runs (answer clips stay off; the API's own check refuses delivery).

Values never go to arguments, files or output; only the API service maps these names
(infra/application/compose.yaml).
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from collections.abc import Mapping

FOLDER = "/ask-dipak-media"
SOURCES: dict[str, tuple[str, ...]] = {
    "AC_ASK_DIPAK_MEDIA_R2_ENDPOINT": ("AC_ASK_DIPAK_MEDIA_R2_ENDPOINT", "R2_ENDPOINT"),
    "AC_ASK_DIPAK_MEDIA_R2_BUCKET": (
        "AC_ASK_DIPAK_MEDIA_R2_BUCKET",
        "R2_OBJECT_BUCKET",
        "R2_BUCKET",
    ),
    "AC_ASK_DIPAK_MEDIA_R2_ACCESS_KEY_ID": (
        "AC_ASK_DIPAK_MEDIA_R2_ACCESS_KEY_ID",
        "R2_ACCESS_KEY_ID",
    ),
    "AC_ASK_DIPAK_MEDIA_R2_SECRET_ACCESS_KEY": (
        "AC_ASK_DIPAK_MEDIA_R2_SECRET_ACCESS_KEY",
        "R2_SECRET_ACCESS_KEY",
    ),
}
OFF = "Ask Dipak media credentials not loaded from /ask-dipak-media; answer clips stay off."


def read_folder(env: Mapping[str, str]) -> dict[str, str] | None:
    """The folder's key/value pairs, or None when it can't be read."""
    project = env.get("INFISICAL_PROJECT_ID", "")
    environment = env.get("AC_INFISICAL_ENVIRONMENT", "")
    if (
        not project
        or environment not in {"dev", "staging", "prod"}
        or not env.get("INFISICAL_TOKEN")
    ):
        return None
    executable = shutil.which("infisical", path=env.get("PATH"))
    if executable is None:
        return None
    try:
        done = subprocess.run(  # noqa: S603 - fixed executable and arguments, token via env
            [
                executable,
                "export",
                f"--projectId={project}",
                f"--env={environment}",
                f"--path={FOLDER}",
                "--format=json",
            ],
            env=dict(env),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=60,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if done.returncode != 0:
        return None
    try:
        rows = json.loads(done.stdout)
    except ValueError:
        return None
    if not isinstance(rows, list):
        return None
    found: dict[str, str] = {}
    for row in rows:
        if isinstance(row, dict):
            key, value = row.get("key"), row.get("value")
            if isinstance(key, str) and isinstance(value, str):
                found[key] = value
    return found


def media_values(found: Mapping[str, str]) -> dict[str, str]:
    """The four media values, or none when any is missing or malformed."""
    out: dict[str, str] = {}
    for name, sources in SOURCES.items():
        value = next((found[source] for source in sources if found.get(source)), "")
        if not value or value != value.strip() or "\n" in value or "\0" in value:
            return {}
        out[name] = value
    return out


def main(argv: list[str]) -> int:
    if not argv:
        print("usage: load-ask-dipak-media-env.py COMMAND [ARG ...]", file=sys.stderr)
        return 2
    env = {key: value for key, value in os.environ.items() if key not in SOURCES}
    found = read_folder(env)
    loaded = media_values(found) if found is not None else {}
    if not loaded:
        print(OFF, file=sys.stderr)
    env.update(loaded)
    os.execvpe(argv[0], argv, env)  # noqa: S606 - the release's own command
    return 1  # pragma: no cover - execvpe does not return


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
