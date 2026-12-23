#!/usr/bin/env python3
"""Whether the libraries the app ships are free of known holes, from two audit tools' answers.

    pip-audit ... --format json --output python.json
    pnpm audit --prod --json > web.json
    python3 scripts/ops/library_safety.py --python python.json --web web.json

Exit code 0: nothing to do. 1: at least one library needs an update. 2: an answer is missing
or not understood, so nothing was proved. The web tool names a severity, and only high and
critical count; the Python tool names none, so each of its findings counts.

``library-safety-exceptions.json`` beside this file holds what may wait: the advisory's id,
the library, the reason and the last day. After that day the finding counts again.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

EXCEPTIONS = Path(__file__).with_name("library-safety-exceptions.json")
COUNTS = {"high", "critical"}


class NoAnswer(ValueError):
    """An audit's answer is missing or has another shape than this script knows."""


@dataclass(frozen=True)
class Finding:
    library: str
    version: str
    ids: tuple[str, ...]
    fixed_in: str


def read(path: Path, name: str) -> dict[str, Any]:
    try:
        answer = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise NoAnswer(f"the {name} audit gave no answer ({type(error).__name__})") from None
    if not isinstance(answer, dict):
        raise NoAnswer(f"the {name} audit's answer is not understood")
    return answer


def python_findings(answer: dict[str, Any]) -> list[Finding]:
    libraries = answer.get("dependencies")
    if not isinstance(libraries, list) or not libraries:
        raise NoAnswer("the Python audit checked no library")
    findings = []
    for library in libraries:
        if "vulns" not in library:
            raise NoAnswer(f"the Python audit could not check {library.get('name')}")
        for hole in library["vulns"]:
            findings.append(
                Finding(
                    library["name"],
                    library["version"],
                    (hole["id"], *hole.get("aliases", ())),
                    ", ".join(hole.get("fix_versions", ())),
                )
            )
    return findings


def web_findings(answer: dict[str, Any]) -> list[Finding]:
    advisories = answer.get("advisories")
    if not isinstance(advisories, dict) or not isinstance(answer.get("metadata"), dict):
        raise NoAnswer("the web audit's answer is not understood")
    findings = []
    for number, advisory in advisories.items():
        if advisory["severity"] not in COUNTS:
            continue
        versions = {found["version"] for found in advisory.get("findings", ())}
        findings.append(
            Finding(
                advisory["module_name"],
                ", ".join(sorted(versions)),
                (str(advisory.get("github_advisory_id") or number),),
                str(advisory.get("patched_versions") or ""),
            )
        )
    return findings


def allowed(path: Path, today: date) -> set[tuple[str, str]]:
    """The (library, advisory) pairs that may still wait today; each needs a reason."""
    pairs = set()
    for entry in json.loads(path.read_text(encoding="utf-8"))["exceptions"]:
        if not entry["reason"].strip():
            raise NoAnswer(f"the exception for {entry['library']} gives no reason")
        if date.fromisoformat(entry["until"]) >= today:
            pairs.add((entry["library"], entry["id"]))
    return pairs


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--python", type=Path, required=True, help="pip-audit's JSON answer")
    parser.add_argument("--web", type=Path, required=True, help="pnpm audit's JSON answer")
    parser.add_argument("--exceptions", type=Path, default=EXCEPTIONS)
    parser.add_argument("--today", type=date.fromisoformat, default=datetime.now(UTC).date())
    args = parser.parse_args(argv)
    try:
        waiting = allowed(args.exceptions, args.today)
        findings = [
            *python_findings(read(args.python, "Python")),
            *web_findings(read(args.web, "web")),
        ]
    except NoAnswer as error:
        print(f"library safety: {error}", file=sys.stderr)
        return 2
    except (AttributeError, KeyError, TypeError) as error:
        print(f"library safety: an answer is not understood ({error!r})", file=sys.stderr)
        return 2
    due = [f for f in findings if not any((f.library, name) in waiting for name in f.ids)]
    for finding in due:
        print(
            f"update {finding.library} {finding.version}: {finding.ids[0]}, "
            f"fixed in {finding.fixed_in or 'no version yet'}"
        )
    print(f"library safety: {len(due)} to update, {len(findings) - len(due)} may still wait")
    return 1 if due else 0


if __name__ == "__main__":
    raise SystemExit(main())
