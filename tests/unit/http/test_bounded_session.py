"""A report over a whole period ends in its time and says that Sales XRay is busy."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from fastapi import HTTPException

from ac_platform.http.bounded_session import BUSY, REPORT_SECONDS, in_time

WEB = Path(__file__).parents[3] / "apps/sales-xray-web/app/leads/leads-client.ts"


async def test_a_report_ends_in_its_time() -> None:
    async with in_time(1):
        done = True
    assert done
    ended = False
    with pytest.raises(HTTPException) as said:
        async with in_time(0.01):
            try:
                await asyncio.sleep(5)
            finally:
                ended = True
    assert ended and (said.value.status_code, said.value.detail) == (503, BUSY)
    assert said.value.headers is not None and said.value.headers["Retry-After"] == "30"


async def test_a_fault_inside_stays_what_it_is() -> None:
    with pytest.raises(ValueError, match="fictional"):
        async with in_time(1):
            raise ValueError("fictional")


def test_the_server_gives_up_before_the_web_does() -> None:
    line = next(
        line for line in WEB.read_text(encoding="utf-8").splitlines() if "REPORT_WAIT_MS =" in line
    )
    web = int(line.split("=")[1].strip(" ;").replace("_", "")) / 1000
    assert 0 < web - REPORT_SECONDS <= 10
