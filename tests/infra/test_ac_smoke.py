"""Standalone smoke evidence is consumed by the real engine's nested read_record."""

import importlib.util
import json
import subprocess
import time

import pytest

from tests.infra.test_ac_release import HEAD, MODULE, ROOT

SPEC = importlib.util.spec_from_file_location("ac_smoke", ROOT / "scripts/ops/ac_smoke.py")
SMOKE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SMOKE)


@pytest.mark.parametrize("outcome", ["pass", "fail", "timeout"])
def test_engine_accepts_fresh_record(tmp_path, monkeypatch, capsys, outcome):
    def checks(environment):
        # A real smoke run takes seconds. File times come from a coarse kernel clock, so an instant
        # fake run can stamp the record a few ms before the engine start time it is compared with.
        time.sleep(0.05)
        if outcome == "timeout":
            raise TimeoutError("secret-password-cookie")
        return [{"check": "fixture", "ok": outcome == "pass"}]

    monkeypatch.setattr(SMOKE, "run_checks", checks)
    engine = MODULE.Engine(paths=MODULE.Paths(state=tmp_path, config=tmp_path / "config"))
    started = time.time()

    def runner(argv, **kwargs):
        code = SMOKE.main(argv[2:])
        return subprocess.CompletedProcess(argv, code)

    engine.run = runner
    evidence = engine.train_smoke("staging", (HEAD, HEAD), ROOT)
    record = json.loads((tmp_path / "smoke/staging" / f"{HEAD}-{HEAD}.json").read_text())
    assert evidence == {
        "result": "pass" if outcome == "pass" else "fail",
        "digest": record["digest"],
    }
    assert record["at"] >= started
    assert (tmp_path / "train-smoke" / (record["digest"][7:] + ".json")).exists()
    assert "secret" not in capsys.readouterr().out + json.dumps(record)
    assert not list((tmp_path / "smoke/staging").glob(".smoke-*"))
    record["result"] = "skipped"
    (tmp_path / "smoke/staging" / f"{HEAD}-{HEAD}.json").write_text(json.dumps(record))
    engine.run = lambda *a, **kw: subprocess.CompletedProcess([], 1)
    assert engine.train_smoke("staging", (HEAD, HEAD), ROOT, reuse=True)["result"] == "fail"


def test_timeout_and_body_errors_are_content_free(tmp_path, monkeypatch, capsys):
    def broken(environment):
        raise ValueError("secret-response-body")

    monkeypatch.setattr(SMOKE, "run_checks", broken)
    args = ["production", "--core", HEAD, "--web", HEAD, "--state-dir", str(tmp_path)]
    assert SMOKE.main(args) == 1
    assert "secret" not in capsys.readouterr().out
    assert "secret" not in next(tmp_path.rglob("*.json")).read_text()


def test_http_status_and_latency(monkeypatch):
    class Response:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def read(self, limit):
            return b"secret-body"

    class Opener:
        def open(self, request, timeout):
            assert request.get_header("User-agent") == "AuthorityClosers-ReleaseSmoke/1.0"
            assert timeout == 8
            return Response()

    ticks = iter([0, 0.1, 0, 9, 0, 0.1])
    monkeypatch.setattr(SMOKE.time, "monotonic", lambda: next(ticks))
    assert SMOKE.probe(Opener(), "https://example.com", 200)["ok"]
    assert not SMOKE.probe(Opener(), "https://example.com", 200)["ok"]
    assert not SMOKE.probe(Opener(), "https://example.com", 404)["ok"]


def test_deadline():
    with pytest.raises(TimeoutError):
        SMOKE.deadline(None, None)


def test_real_alarm_writes_failure_record(tmp_path, monkeypatch):
    def stalled(environment):
        time.sleep(3)

    monkeypatch.setattr(SMOKE, "TOTAL_SECONDS", 1)
    monkeypatch.setattr(SMOKE, "run_checks", stalled)
    started = time.monotonic()
    assert SMOKE.main(["staging", "--core", HEAD, "--web", HEAD, "--state-dir", str(tmp_path)]) == 1
    assert time.monotonic() - started < 2.5
    record = json.loads(next(tmp_path.rglob("*.json")).read_text())
    assert record["checks"][0]["reason"] == "timeout"


def test_request_loop_does_not_swallow_deadline(monkeypatch):
    def expired(*args, **kwargs):
        raise TimeoutError("deadline")

    monkeypatch.setattr(SMOKE, "probe", expired)
    with pytest.raises(TimeoutError):
        SMOKE.run_checks("staging")


@pytest.mark.parametrize(
    "status,locations,expected_ok",
    [
        (307, ["/dashboard"], True),
        (307, ["/login"], False),
        (307, ["https://outside.example/dashboard"], False),
        (307, ["https://salesxray-staging.authorityclosers.com/dashboard"], False),
        (307, ["//outside.example/dashboard"], False),
        (307, ["/other"], False),
        (307, ["/dashboard?next=/login"], False),
        (307, ["/dashboard/"], False),
        (307, [], False),
        (307, ["/dashboard", "/login"], False),
        (302, ["/dashboard"], False),
        (308, ["/dashboard"], False),
        (200, [], False),
    ],
)
def test_root_requires_exact_redirect(monkeypatch, status, locations, expected_ok):
    from email.message import Message
    from urllib.error import HTTPError

    headers = Message()
    for location in locations:
        headers.add_header("Location", location)

    class Opener:
        def open(self, request, timeout):
            assert request.full_url == "https://salesxray-staging.authorityclosers.com/"
            assert request.get_header("User-agent") == "AuthorityClosers-ReleaseSmoke/1.0"
            assert timeout == 8
            raise HTTPError(request.full_url, status, "fixture", headers, None)

    ticks = iter([0, 0.1])
    monkeypatch.setattr(SMOKE.time, "monotonic", lambda: next(ticks))
    result = SMOKE.probe(
        Opener(),
        "https://salesxray-staging.authorityclosers.com/",
        307,
        expected_location="/dashboard",
    )
    assert result["ok"] is expected_ok
    # Only the boolean comparison leaves the probe; no Location/body is recorded.
    assert set(result) == {"status", "elapsed_ms", "ok"}


@pytest.mark.parametrize("status", [302, 307, 401, 403, 500])
def test_unhealthy_dashboard_fails(status):
    from email.message import Message
    from urllib.error import HTTPError

    class Opener:
        def open(self, request, timeout):
            raise HTTPError(request.full_url, status, "fixture", Message(), None)

    assert not SMOKE.probe(Opener(), "https://example.com/dashboard", 200)["ok"]


def test_redirect_handler_refuses_to_follow():
    assert SMOKE.NoRedirect().redirect_request(None, None, 307, "", {}, "/login") is None
    assert SMOKE.NoRedirect().redirect_request(None, None, 307, "", {}, "/dashboard") is None


@pytest.mark.parametrize("environment,suffix", [("staging", "-staging"), ("production", "")])
def test_entry_contract_preserves_all_other_targets(monkeypatch, environment, suffix):
    from urllib.request import OpenerDirector

    seen = []

    def probe(opener, url, expected, expected_location=None):
        assert isinstance(opener, OpenerDirector)
        assert any(isinstance(handler, SMOKE.NoRedirect) for handler in opener.handlers)
        seen.append((url, expected, expected_location))
        return {"ok": True}

    monkeypatch.setattr(SMOKE, "probe", probe)
    results = SMOKE.run_checks(environment)
    domain = ".authorityclosers.com"
    assert seen == [
        (f"https://learner{suffix}{domain}/", 200, None),
        (f"https://learner{suffix}{domain}/healthz", 200, None),
        (f"https://coach{suffix}{domain}/login", 200, None),
        (f"https://app{suffix}.salesxray.in/", 307, "/dashboard"),
        (f"https://app{suffix}.salesxray.in/dashboard", 200, None),
        (f"https://app{suffix}.salesxray.in/health", 200, None),
        (
            f"https://salesxray{suffix}{domain}/dashboard?from=release&path=a%2Fb",
            301,
            f"https://app{suffix}.salesxray.in/dashboard?from=release&path=a%2Fb",
        ),
        (f"https://api{suffix}{domain}/health/live", 200, None),
        (f"https://api{suffix}{domain}/health/ready", 200, None),
        (f"https://api{suffix}{domain}/v1/programs", 200, None),
        (f"https://api{suffix}{domain}/docs", 404, None),
        (f"https://api{suffix}{domain}/openapi.json", 404, None),
    ]
    assert len(results) == 12
    assert all(result["ok"] for result in results)
    assert SMOKE.REQUEST_MS == 8000
    assert SMOKE.TOTAL_SECONDS == 110


def test_legitimate_redirect_still_obeys_request_deadline(monkeypatch):
    from email.message import Message
    from urllib.error import HTTPError

    headers = Message()
    headers["Location"] = "/dashboard"

    class Opener:
        def open(self, request, timeout):
            raise HTTPError(request.full_url, 307, "fixture", headers, None)

    ticks = iter([0, 9])
    monkeypatch.setattr(SMOKE.time, "monotonic", lambda: next(ticks))
    assert not SMOKE.probe(
        Opener(),
        "https://example.com/",
        307,
        expected_location="/dashboard",
    )["ok"]


def test_staging_dns_fallback_keeps_the_new_host_path_query_and_status_checks():
    class Opener:
        def open(self, request, timeout):
            return request, timeout

    edge = SMOKE.StagingEdge(Opener(), "http://127.0.0.1:8080")
    from urllib.request import Request

    request, timeout = edge.open(Request("https://app-staging.salesxray.in/dashboard?x=a%2Fb"), 8)
    assert request.full_url == "http://127.0.0.1:8080/dashboard?x=a%2Fb"
    assert request.get_header("Host") == "app-staging.salesxray.in"
    assert timeout == 8
    public, _ = edge.open(Request("https://api-staging.authorityclosers.com/health/ready"), 8)
    assert public.full_url == "https://api-staging.authorityclosers.com/health/ready"


@pytest.mark.parametrize(
    "environment,edge",
    [
        ("production", "http://127.0.0.1:8080"),
        ("staging", "http://evil.example:8080"),
        ("staging", "http://127.0.0.1:8080/path"),
    ],
)
def test_dns_fallback_cannot_override_production_or_select_an_external_origin(
    tmp_path, environment, edge
):
    with pytest.raises(SystemExit):
        SMOKE.main(
            [
                environment,
                "--core",
                "a" * 40,
                "--web",
                "b" * 40,
                "--state-dir",
                str(tmp_path),
                "--sales-xray-edge",
                edge,
            ]
        )
