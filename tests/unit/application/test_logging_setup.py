"""Each service process writes the app's own lines once, and never a library's addresses.

Every case runs in its own process, so the test runner's loggers stay as they are.
"""

from __future__ import annotations

import re
import subprocess
import sys

import pytest

# What the app's code does while a service runs: a line of its own, a warning, a structured
# line, and a request whose address carries a token.
_WORK = """
import logging, httpx, structlog

def work():
    log = logging.getLogger("ac_platform.example")
    log.debug("a detail for a developer")
    log.info("moved %d leads", 2)
    log.warning("a pass failed")
    structlog.get_logger().info("structured_line", count=3)
    answer = httpx.MockTransport(lambda request: httpx.Response(200))
    with httpx.Client(transport=answer) as client:
        client.get("https://graph.example/me?access_token=fictional-token")
"""

_HELPER = """
from ac_platform.application.logging_setup import configure_logging
configure_logging("INFO")
configure_logging("info ")
work()
"""

_API = """
import asyncio
from ac_platform.http import app as entry

async def nothing(*_args, **_kwargs):
    return None

async def main():
    entry.settings.environment = "development"
    entry.warmup, entry.settle_startup_heap = nothing, lambda: 0
    async with entry.lifespan(entry.app):
        work()

asyncio.run(main())
"""

_WORKER = """
import ac_platform.worker as entry

async def run():
    work()

entry.run = run
entry.main()
"""

_CALL_WORKER = """
import types
from ac_platform.conversation_intelligence import service as entry

async def serve(*_args, **_kwargs):
    work()

entry.load_service_config = lambda *_: types.SimpleNamespace(
    bootstrap_only=False, environment="development", provider_consumers=1
)
entry.verify_installed_release = entry.validate_service_environment = lambda *_: None
entry.configured_launchers = lambda *_: {}
entry.serve, entry.sys = serve, types.SimpleNamespace(platform="linux", stderr=entry.sys.stderr)
raise SystemExit(entry.main(["--config", "/fictional", "--sha256", "0"]))
"""


def _run(script: str) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(  # noqa: S603 - this interpreter, scripts from this file
        [sys.executable, "-c", _WORK + script],
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr[-2000:]
    return result


@pytest.mark.parametrize("script", [_HELPER, _API, _WORKER, _CALL_WORKER])
def test_a_service_writes_its_own_lines_once(script: str) -> None:
    result = _run(script)
    lines = [line for line in result.stdout.splitlines() if "moved 2 leads" in line]
    assert len(lines) == 1
    assert re.fullmatch(
        r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ INFO ac_platform\.example moved 2 leads", lines[0]
    )
    problems = [line for line in result.stderr.splitlines() if "a pass failed" in line]
    assert len(problems) == 1 and " WARNING ac_platform.example " in problems[0]
    assert result.stdout.count("structured_line") == 1
    output = result.stdout + result.stderr
    assert "a pass failed" not in result.stdout
    assert "a detail for a developer" not in output
    for hidden in ("fictional-token", "graph.example", "HTTP Request"):
        assert hidden not in output


def test_a_wrong_level_name_never_stops_a_service() -> None:
    result = _run(
        "from ac_platform.application.logging_setup import configure_logging\n"
        'configure_logging("loud")\nwork()\n'
    )
    assert result.stdout.count("moved 2 leads") == 1
