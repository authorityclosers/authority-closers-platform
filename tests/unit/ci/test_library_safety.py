"""The weekly library check: what counts, what may wait and until when, and no silent pass."""

from __future__ import annotations

import importlib.util
import json
import re
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location(
    "library_safety", ROOT / "scripts/ops/library_safety.py"
)
assert spec is not None and spec.loader is not None
safety = importlib.util.module_from_spec(spec)
sys.modules["library_safety"] = safety
spec.loader.exec_module(safety)

CLEAN_PYTHON = {"dependencies": [{"name": "example-http", "version": "1.0", "vulns": []}]}
CLEAN_WEB: dict[str, Any] = {"advisories": {}, "metadata": {"dependencies": 3}}


def _python(*aliases: str) -> dict[str, Any]:
    hole = {"id": "PYSEC-2099-1", "aliases": list(aliases), "fix_versions": ["1.1"]}
    return {"dependencies": [{"name": "example-http", "version": "1.0", "vulns": [hole]}]}


def _web(severity: str) -> dict[str, Any]:
    advisory = {
        "module_name": "example-view",
        "severity": severity,
        "github_advisory_id": "GHSA-aaaa-bbbb-cccc",
        "patched_versions": ">=2.0.1",
        "findings": [{"version": "2.0.0", "paths": ["apps__example>example-view"]}],
    }
    return {"advisories": {"1000001": advisory}, "metadata": {"dependencies": 3}}


@pytest.fixture
def judge(tmp_path: Path):
    def run(python: object, web: object, *exceptions: dict[str, str]) -> int:
        paths = {}
        for name, answer in (("python", python), ("web", web)):
            paths[name] = tmp_path / f"{name}.json"
            paths[name].write_text(answer if isinstance(answer, str) else json.dumps(answer))
        listed = tmp_path / "exceptions.json"
        listed.write_text(json.dumps({"exceptions": list(exceptions)}))
        argv = [f"--python={paths['python']}", f"--web={paths['web']}"]
        return safety.main([*argv, f"--exceptions={listed}", "--today=2099-06-15"])

    return run


@pytest.mark.parametrize(
    ("python", "web", "code"),
    [
        (CLEAN_PYTHON, CLEAN_WEB, 0),
        (CLEAN_PYTHON, _web("moderate"), 0),
        (CLEAN_PYTHON, _web("high"), 1),
        (CLEAN_PYTHON, _web("critical"), 1),
        # This audit names no severity, so each of its findings counts.
        (_python(), CLEAN_WEB, 1),
    ],
)
def test_high_and_critical_findings_need_an_update(judge, python, web, code) -> None:
    assert judge(python, web) == code


def test_the_answer_names_the_library_and_the_version_to_take(judge, capsys) -> None:
    assert judge(_python("GHSA-dddd-eeee-ffff"), _web("high")) == 1
    assert capsys.readouterr().out.splitlines() == [
        "update example-http 1.0: PYSEC-2099-1, fixed in 1.1",
        "update example-view 2.0.0: GHSA-aaaa-bbbb-cccc, fixed in >=2.0.1",
        "library safety: 2 to update, 0 may still wait",
    ]


@pytest.mark.parametrize(("until", "code"), [("2099-06-15", 0), ("2099-06-14", 1)])
def test_an_exception_holds_until_its_last_day(judge, until, code) -> None:
    waits = {
        "library": "example-http",
        "id": "GHSA-dddd-eeee-ffff",
        "reason": "The app never calls the part concerned.",
        "until": until,
    }
    assert judge(_python("GHSA-dddd-eeee-ffff"), CLEAN_WEB, waits) == code
    # It speaks for this one library only.
    assert judge(_python("GHSA-other"), CLEAN_WEB, waits) == 1
    assert judge(CLEAN_PYTHON, CLEAN_WEB, {**waits, "reason": " "}) == 2


@pytest.mark.parametrize(
    ("python", "web"),
    [
        ("", CLEAN_WEB),
        (CLEAN_PYTHON, ""),
        (CLEAN_PYTHON, {"error": {"code": "ERR_PNPM_AUDIT_BAD_RESPONSE"}}),
        (CLEAN_PYTHON, "[]"),
        ({"dependencies": []}, CLEAN_WEB),
        ({"dependencies": [{"name": "example-http", "skip_reason": "not found"}]}, CLEAN_WEB),
        # Another shape than the one this script knows.
        ({"dependencies": [{"name": "example-http", "vulns": [{}]}]}, CLEAN_WEB),
        ({"dependencies": ["example-http"]}, CLEAN_WEB),
        (CLEAN_PYTHON, {"advisories": {"1": {"title": "example"}}, "metadata": {}}),
    ],
)
def test_a_missing_answer_is_never_a_pass(judge, python, web) -> None:
    assert judge(python, web) == 2


def test_the_workflow_runs_weekly_and_holds_up_no_merge() -> None:
    text = (ROOT / ".github/workflows/library-safety.yml").read_text()
    workflow = yaml.safe_load(text)
    triggers = workflow[True]  # YAML reads the key "on" as a boolean
    assert set(triggers) == {"schedule", "push", "workflow_dispatch"}
    assert triggers["push"]["branches"] == ["main"]
    assert {"uv.lock", "pnpm-lock.yaml"} <= set(triggers["push"]["paths"])
    assert workflow["permissions"] == {"contents": "read"} and "secrets." not in text
    steps = workflow["jobs"]["library-safety"]["steps"]
    assert all(re.search(r"@[0-9a-f]{40}$", step["uses"]) for step in steps if "uses" in step)
    # Only the last step decides; it may never be skipped or forgiven.
    assert "library_safety.py" in steps[-1]["run"] and "|| true" not in steps[-1]["run"]
    assert not any("if" in step or "continue-on-error" in step for step in steps)


def test_every_listed_exception_has_a_reason_and_ends_within_half_a_year() -> None:
    listed = json.loads(safety.EXCEPTIONS.read_text())["exceptions"]
    for entry in listed:
        assert set(entry) == {"library", "id", "reason", "until"} and len(entry["reason"]) > 20
        assert date.fromisoformat(entry["until"]) <= date.today() + timedelta(days=183)
    assert len({(entry["library"], entry["id"]) for entry in listed}) == len(listed)
