"""The API's own line for a request never holds a key that stands in its address."""

from __future__ import annotations

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from ac_platform.http.app import app
from ac_platform.http.request_context import logged_path, request_context_middleware
from ac_platform.http.whole_text import WholeTextMiddleware

KEY = "fictional-key_in.the-address"


def test_every_address_with_a_key_in_it_is_logged_without_it() -> None:
    addresses = sorted(path for path in app.openapi()["paths"] if "{token}" in path)
    # A new address of this kind belongs in logged_path and in the edge's filter as well.
    assert addresses == [
        "/v1/api/leads/imports/upload/{token}",
        "/v1/lead-desk/email/unsubscribe/{token}",
    ]
    for address in addresses:
        assert logged_path(address.replace("{token}", KEY)) == address.replace(
            "{token}", "REDACTED"
        )
    for address in ("/v1/api/leads/imports/uploads", "/v1/api/leads/imports", "/health/live"):
        assert logged_path(address) == address


@pytest.mark.parametrize("fails", [False, True])
def test_the_request_line_holds_no_key_whether_it_ends_well_or_not(fails: bool) -> None:
    small = FastAPI()

    @small.middleware("http")
    async def context(request: Request, call_next):  # type: ignore[no-untyped-def]
        return await request_context_middleware(
            request, call_next, release_id="fictional", environment="test"
        )

    @small.get("/v1/lead-desk/email/unsubscribe/{token}")
    async def leave(token: str) -> dict[str, bool]:
        if fails:
            raise RuntimeError("synthetic failure")
        return {"left": token == KEY}

    with capture_logs() as lines:
        TestClient(small, raise_server_exceptions=False).get(
            f"/v1/lead-desk/email/unsubscribe/{KEY}"
        )
    (line,) = lines
    assert line["event"] == ("request_failed" if fails else "request_completed")
    assert line["path"] == "/v1/lead-desk/email/unsubscribe/REDACTED"
    assert KEY not in str(line)


def test_the_line_about_a_repaired_text_names_its_address_the_same_way() -> None:
    small = FastAPI()
    small.add_middleware(WholeTextMiddleware)

    @small.post("/v1/lead-desk/email/unsubscribe/{token}")
    async def leave(token: str, request: Request) -> dict[str, bool]:
        await request.body()
        return {"left": token == KEY}

    with capture_logs() as lines:
        answer = TestClient(small).post(
            f"/v1/lead-desk/email/unsubscribe/{KEY}",
            content=b'{"why": "half \\ud83d of one"}',
            headers={"content-type": "application/json"},
        )
    assert answer.json() == {"left": True}
    (line,) = lines
    assert line["path"] == "/v1/lead-desk/email/unsubscribe/REDACTED"
    assert KEY not in str(line)
