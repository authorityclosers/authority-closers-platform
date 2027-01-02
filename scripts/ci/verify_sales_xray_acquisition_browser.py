#!/usr/bin/env python3
"""Run the required Sales Xray acquisition browser proof against a production build.

The proof is deliberately opt-in from the test's point of view, but this wrapper
sets every opt-in value and fails closed when the named case is missing, skipped,
or unable to produce its bounded receipt. The browser talks to the real local
ASGI application and disposable loopback PostgreSQL database; only the challenge,
native media runtime, and provider broker are synthetic test adapters.
"""

from __future__ import annotations

import argparse
import ast
import json
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "apps/sales-xray-web"
TEST_FILE = ROOT / "tests/e2e/test_sales_xray_acquisition_browser.py"
TEST_NAME = "test_compiled_account_required_upload_profile_otp_report_relogin_and_deletion"
TEST_PATH = TEST_FILE.relative_to(ROOT).as_posix()
TEST_NODE = f"{TEST_PATH}::{TEST_NAME}"
COMPANY_NAME = "test_compiled_company_member_call_and_account"
VISITOR_NAME = "test_compiled_visitor_report"
NO_COMPANY_NAME = "test_compiled_first_sign_in_without_company_stops_before_upload"
REQUIRED_TESTS = (TEST_NAME, COMPANY_NAME, NO_COMPANY_NAME, VISITOR_NAME)
REQUIRED_CASES = (
    TEST_NAME,
    COMPANY_NAME,
    NO_COMPANY_NAME,
    f"{VISITOR_NAME}[personal]",
    f"{VISITOR_NAME}[company]",
)
API_ORIGIN = "http://127.0.0.1:18116"

REQUIRED_ASSERTIONS = {
    "selected audio remains browser-local before authentication",
    "pre-auth requests contain no source upload or processing plan",
    "email OTP delivered through local outbox and verified",
    "new canonical account exists before profile completion",
    "required account name and mobile profile completed",
    "no source transfer until authenticated profile is complete",
    "originally selected audio bytes upload only after profile completion",
    "selected filename stays visible through email OTP and profile",
    "uploaded source hash matches originally selected audio bytes",
    "inline upload consent",
    "native C1",
    "explicit provider plan after profile and upload consent",
    "C6 overview",
    "acquisition allowance settled exactly once",
    "private range playback",
    "reload without retranscription",
    "390px reflow",
    "print",
    "new browser context signs in again with email OTP",
    "new browser context discovers call in canonical account library",
    "library row opens retained report and actual audio plays",
    "rendered Sign out button returns204 and private endpoints401",
    "stranger denied",
    "deletion accepted",
    "account closed from settings",
}


class GateError(RuntimeError):
    """A bounded diagnostic safe to expose in CI logs."""


def _redact_failure_summary(value: str) -> str:
    """Remove common credentials and personal details from a one-line diagnostic."""
    value = " ".join(value.split())
    value = re.sub(
        r"(?i)\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|sqlite|mssql|sqlserver)"
        r"(?:\+[\w.-]+)?://[^\s\"'<>]+",
        "[redacted database URL]",
        value,
    )
    value = re.sub(
        r"(?i)\b(?:set-cookie|cookie)\s*[:=]\s*[^\r\n]+",
        "[redacted cookie]",
        value,
    )
    value = re.sub(
        r"(?i)\b(?:otp|one[- ]time(?:\s+(?:code|password))?|verification(?:\s+code)?|"
        r"email\s+code|sign[- ]in\s+code|code)\b\s*(?:[:=]\s*)?#?\s*\d{4,10}\b",
        "[redacted code]",
        value,
    )
    value = re.sub(r"(?<=['\"])\d{4,10}(?=['\"])", "[redacted code]", value)
    value = re.sub(
        r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]+=*",
        "Bearer [redacted token]",
        value,
    )
    value = re.sub(r"\?[^\s]*", "?[redacted query]", value)
    value = re.sub(
        r"(?i)\b[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?"
        r"(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+\b",
        "[redacted email]",
        value,
    )
    return value[:300]


def _failure_location(value: str) -> str:
    locations = list(re.finditer(r"(?P<path>(?:[A-Za-z]:)?[\w./\\-]+\.py):(?P<line>\d+)", value))
    locations.extend(
        re.finditer(
            r"File\s+[\"'](?P<path>[^\"']+\.py)[\"'],\s*line\s+(?P<line>\d+)",
            value,
        )
    )
    expected_path = TEST_FILE.relative_to(ROOT).as_posix()
    expected = [
        location
        for location in locations
        if location.group("path").replace("\\", "/").endswith(expected_path)
    ]
    if expected:
        match = expected[-1]
    elif locations:
        test_paths = [
            location
            for location in locations
            if "/tests/" in location.group("path").replace("\\", "/")
        ]
        match = test_paths[-1] if test_paths else locations[0]
    else:
        return "unknown"
    path = match.group("path").replace("\\", "/")
    parts = [part for part in path.split("/") if part]
    if "tests" in parts:
        path = "/".join(parts[parts.index("tests") :])
    else:
        path = parts[-1] if parts else "unknown"
    return f"{path}:{match.group('line')}"


def _failure_exception(failure: ET.Element) -> tuple[str, str]:
    message = failure.attrib.get("message", "")
    text = failure.text or ""
    lines = [message, *text.splitlines()]
    for line in lines:
        candidate = re.sub(r"^\s*E\s+", "", line.strip())
        match = re.match(
            r"(?:(?:[A-Za-z_]\w*\.)+)?"
            r"(?P<type>[A-Za-z_]\w*(?:Error|Exception|Failure))"
            r"(?::\s*(?P<message>.*))?$",
            candidate,
        )
        if match is not None:
            return match.group("type"), (match.group("message") or "")
    exception_type = failure.attrib.get("type", "unknown").rsplit(".", 1)[-1]
    first_line = next((line.strip() for line in lines if line.strip()), "unknown")
    prefix = f"{exception_type}:"
    if first_line.startswith(prefix):
        first_line = first_line[len(prefix) :].strip()
    return exception_type, first_line


def _pytest_failure_summary(path: Path) -> str:
    """Extract a bounded, redacted summary from pytest's JUnit failure receipt."""
    fallback = (
        f"node={TEST_NODE} location=unknown exception=unknown "
        "message=pytest failed without a readable JUnit failure"
    )
    try:
        raw = path.read_bytes()
        if len(raw) > 1_000_000:
            return _redact_failure_summary(fallback)
        text = raw.decode("utf-8")
        if "<!DOCTYPE" in text.upper() or "<!ENTITY" in text.upper():
            return _redact_failure_summary(fallback)
        root = ET.fromstring(text)  # noqa: S314 - bounded local JUnit; DTD refused above
    except (OSError, UnicodeError, ET.ParseError):
        return _redact_failure_summary(fallback)
    testcase = next(
        (
            case
            for case in root.iter("testcase")
            if case.attrib.get("name") in REQUIRED_CASES
            and (case.find("failure") is not None or case.find("error") is not None)
        ),
        None,
    )
    if testcase is None:
        return _redact_failure_summary(fallback)
    failure = testcase.find("failure")
    if failure is None:
        failure = testcase.find("error")
    if failure is None:
        return _redact_failure_summary(fallback)
    details = "\n".join((failure.attrib.get("message", ""), failure.text or ""))
    exception_type, first_line = _failure_exception(failure)
    summary = (
        f"node={TEST_PATH}::{testcase.attrib['name']} location={_failure_location(details)} "
        f"exception={exception_type} message={first_line}"
    )
    return _redact_failure_summary(summary)


def _record_failure_summary(proof: dict[str, Any], summary: str) -> None:
    summary = _redact_failure_summary(summary)
    proof["failure_summary"] = summary
    print(f"Sales Xray browser failure: {summary}", file=sys.stderr, flush=True)


def _require_test_source() -> None:
    if not TEST_FILE.is_file():
        raise GateError("The required Sales Xray acquisition browser test file is missing")
    try:
        tree = ast.parse(TEST_FILE.read_text(encoding="utf-8"))
    except (OSError, SyntaxError) as error:
        raise GateError("The required Sales Xray acquisition browser test is unreadable") from error
    functions = {node.name for node in tree.body if isinstance(node, ast.FunctionDef)}
    if not functions.issuperset(REQUIRED_TESTS):
        raise GateError("The required Sales Xray acquisition browser test case is missing")


def _require_compiled_build() -> str:
    build_id_path = WEB / ".next/BUILD_ID"
    standalone_server = WEB / ".next/standalone/apps/sales-xray-web/server.js"
    if not build_id_path.is_file() or not standalone_server.is_file():
        raise GateError(
            "A production Sales Xray standalone build is required; static preview is invalid"
        )
    build_id = build_id_path.read_text(encoding="utf-8").strip()
    if not build_id or any(character.isspace() for character in build_id):
        raise GateError("The compiled Sales Xray build id is missing or malformed")
    return build_id


def _require_node() -> tuple[str, str]:
    node = os.environ.get("AC_SALES_XRAY_TEST_NODE") or ""
    node_path = node or _which_node()
    if not node_path:
        raise GateError("The pinned Node runtime is missing")
    try:
        result = subprocess.run(  # noqa: S603 - fixed Node executable and version argument
            [node_path, "--version"],
            check=True,
            capture_output=True,
            text=True,
            timeout=10,
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise GateError("The pinned Node runtime could not be queried") from error
    version = result.stdout.strip()
    if version != "v24.19.0":
        raise GateError("The Sales Xray browser gate requires Node 24.19.0")
    return node_path, version


def _which_node() -> str:
    path = os.environ.get("PATH", "")
    for directory in path.split(os.pathsep):
        candidate = Path(directory) / ("node.exe" if os.name == "nt" else "node")
        if candidate.is_file():
            return str(candidate)
    return ""


def _parse_junit(path: Path) -> None:
    if not path.is_file() or path.is_symlink():
        raise GateError("The required browser JUnit receipt is missing")
    try:
        raw = path.read_bytes()
        if len(raw) > 1_000_000:
            raise GateError("The browser JUnit receipt exceeds its bound")
        text = raw.decode("utf-8")
        if "<!DOCTYPE" in text.upper() or "<!ENTITY" in text.upper():
            raise GateError("The browser JUnit receipt must not declare entities")
        root = ET.fromstring(text)  # noqa: S314 - bounded local pytest XML, DTD refused above
    except GateError:
        raise
    except (OSError, UnicodeError, ET.ParseError) as error:
        raise GateError("The browser JUnit receipt is malformed") from error
    cases = list(root.iter("testcase"))
    names = [case.attrib.get("name") for case in cases]
    problems = any(list(root.iter(tag)) for tag in ("failure", "error", "skipped"))
    bad_counts = any(
        int(suite.attrib.get(key, "0")) != 0
        for suite in root.iter("testsuite")
        for key in ("failures", "errors", "skipped")
    )
    if names != list(REQUIRED_CASES) or problems or bad_counts:
        raise GateError("Exactly the required Sales Xray browser case must pass without skips")


def _load_browser_receipt(path: Path, build_id: str, *, company: bool = False) -> dict[str, Any]:
    if not path.is_file() or path.is_symlink():
        raise GateError("The required browser-network receipt is missing")
    try:
        raw = path.read_bytes()
        if len(raw) > 1_000_000:
            raise GateError("The browser-network receipt exceeds its bound")
        value = json.loads(raw.decode("utf-8"))
    except GateError:
        raise
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise GateError("The browser-network receipt is malformed") from error
    if not isinstance(value, dict):
        raise GateError("The browser-network receipt must be a JSON object")
    if value.get("compiled_build_id") != build_id:
        raise GateError("The browser receipt does not identify the compiled build")
    if value.get("route") != "/":
        raise GateError("The browser receipt has an unexpected route")
    if value.get("api_interceptions") != 0 or value.get("provider_network_calls") != 0:
        raise GateError("The browser proof must use the real local API and synthetic provider only")
    if (
        value.get("native_socket_simulated") is not True
        or value.get("challenge_simulated") is not True
    ):
        raise GateError("The browser proof must declare its bounded synthetic adapters")
    if value.get("page_errors") != []:
        raise GateError("The browser proof reported a page error")
    journey = value.get("journey_checks")
    required_journey = {
        "pre_auth_source_or_plan_writes": 0,
        "pre_auth_provider_calls": 0,
        "pre_auth_external_mutations": 0,
        "email_otp_verified": True,
        "account_created_before_profile": not company,
        "pre_profile_source_or_plan_writes": 0,
        "profile_complete_before_upload": True,
        "selected_filename_in_auth_modal": True,
        "selected_filename_through_profile": True,
        "selected_filename_visible_before_upload": True,
        "uploaded_source_request_hash_matches_selected_bytes": True,
        "acquisition_usage_count": 1,
        "settlement_count": 1,
        "charged_seconds": 1,
        "relogin_existing_account": True,
        "external_mutations": 0,
        "account_closed": True,
    }
    if not isinstance(journey, dict) or any(
        journey.get(key) != expected for key, expected in required_journey.items()
    ):
        raise GateError("The browser proof did not establish account-first and one-charge evidence")
    passed = value.get("passed")
    assertions = REQUIRED_ASSERTIONS
    if company:
        assertions = (assertions - {"new canonical account exists before profile completion"}) | {
            "existing member signs in before profile completion"
        }
    if not isinstance(passed, list) or not assertions.issubset(passed):
        raise GateError("The browser receipt is missing one or more required journey assertions")
    receipts = value.get("http_receipts")
    if not isinstance(receipts, list) or not receipts:
        raise GateError("The browser proof did not record local HTTP receipts")
    return value


def _write_sanitized_receipt(path: Path, source: dict[str, Any], build_id: str) -> None:
    statuses = sorted(
        int(item["status"])
        for item in source["http_receipts"]
        if isinstance(item, dict) and isinstance(item.get("status"), int)
    )
    sanitized = {
        "schema": "ac.sales_xray.acquisition-browser-gate.v1",
        "status": "passed",
        "compiled_build_id": build_id,
        "route": "/",
        "http_receipt_count": len(source["http_receipts"]),
        "http_statuses": statuses,
        "api_interceptions": 0,
        "provider_network_calls": 0,
        "native_socket_simulated": True,
        "challenge_simulated": True,
        "page_errors": [],
        "account_first_checks": {
            key: source["journey_checks"][key]
            for key in (
                "pre_auth_source_or_plan_writes",
                "pre_auth_external_mutations",
                "email_otp_verified",
                "account_created_before_profile",
                "pre_profile_source_or_plan_writes",
                "profile_complete_before_upload",
                "selected_filename_visible_before_upload",
                "uploaded_source_request_hash_matches_selected_bytes",
                "acquisition_usage_count",
                "settlement_count",
                "charged_seconds",
                "relogin_existing_account",
                "account_closed",
            )
        },
        "passed": sorted(REQUIRED_ASSERTIONS),
        "browser_cases": list(REQUIRED_CASES),
        "synthetic_only": True,
    }
    path.write_text(json.dumps(sanitized, indent=2) + "\n", encoding="utf-8")


def _write_failure_receipt(path: Path, proof: dict[str, Any]) -> None:
    """Leave a bounded artifact even when setup fails before browser execution."""
    summary = proof.get("failure_summary")
    if isinstance(summary, str):
        summary = _redact_failure_summary(summary)
    path.write_text(
        json.dumps(
            {
                "schema": "ac.sales_xray.acquisition-browser-gate.v1",
                "status": "failed",
                "reason": proof.get("reason", "The browser gate did not complete"),
                "failure_summary": summary,
                "provider_acceptance": False,
                "synthetic_only": True,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence-dir", type=Path, required=True)
    args = parser.parse_args()
    evidence = args.evidence_dir.resolve()
    evidence.mkdir(parents=True, exist_ok=False)
    proof: dict[str, Any] = {
        "schema": "ac.sales_xray.acquisition-browser-gate-proof.v1",
        "status": "failed",
        "test": TEST_NODE,
        "provider_acceptance": False,
    }
    try:
        _require_test_source()
        build_id = _require_compiled_build()
        node, node_version = _require_node()
        proof["node_version"] = node_version
        environment = os.environ.copy()
        environment.update(
            {
                "AC_CONVERSATION_API_ORIGIN": API_ORIGIN,
                "AC_SALES_XRAY_ACQUISITION_BROWSER_EVIDENCE_DIR": str(evidence),
                "AC_SALES_XRAY_TEST_NODE": node,
                "NEXT_TELEMETRY_DISABLED": "1",
                "NODE_ENV": "production",
                "PYTHONDONTWRITEBYTECODE": "1",
            }
        )
        junit = evidence / "acquisition-browser.junit.xml"
        log = evidence / "pytest.log"
        command = [
            sys.executable,
            "-m",
            "pytest",
            *(f"{TEST_PATH}::{name}" for name in REQUIRED_TESTS),
            "-p",
            "no:cacheprovider",
            "--basetemp",
            str(evidence / "pytest-basetemp"),
            "--junitxml",
            str(junit),
        ]
        with log.open("xb") as output:
            result = subprocess.run(  # noqa: S603 - fixed pytest module and repository-local test node
                command,
                cwd=ROOT,
                env=environment,
                stdout=output,
                stderr=subprocess.STDOUT,
                timeout=900,
                check=False,
            )
        if result.returncode:
            _record_failure_summary(proof, _pytest_failure_summary(junit))
            raise GateError("The required Sales Xray browser case failed")
        _parse_junit(junit)
        source = _load_browser_receipt(evidence / "browser-network.json", build_id)
        _load_browser_receipt(evidence / "company" / "browser-network.json", build_id, company=True)
        _write_sanitized_receipt(
            evidence / "sales-xray-acquisition-browser-receipt.json", source, build_id
        )
        proof.update(
            status="passed", provider_acceptance=False, assertions=len(REQUIRED_ASSERTIONS)
        )
        return 0
    except subprocess.TimeoutExpired:
        _record_failure_summary(
            proof,
            f"node={TEST_NODE} location=unknown exception=TimeoutExpired "
            "message=pytest exceeded the gate time limit",
        )
        proof["reason"] = "The required Sales Xray browser case timed out"
        return 1
    except GateError as error:
        proof["reason"] = str(error)
        return 1
    except Exception:
        proof["reason"] = "The required Sales Xray browser gate failed unexpectedly"
        return 1
    finally:
        receipt = evidence / "sales-xray-acquisition-browser-receipt.json"
        if not receipt.exists():
            _write_failure_receipt(receipt, proof)
        (evidence / "proof.json").write_text(json.dumps(proof, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(proof))


if __name__ == "__main__":
    raise SystemExit(main())
