"""The staff email about renewals a provider hasn't confirmed as stopped."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI

from ac_platform.billing import renewal_stop_email, renewal_stops
from ac_platform.providers.ports import PermanentProviderError
from ac_platform.providers.resend_email import render_email

SETTINGS = SimpleNamespace(admin_app_url="https://admin.example.test/")


def message(**changes: Any):
    payload = {"day": "2026-10-03", "waiting": 2, "since": "2026-10-01", **changes}
    job: Any = SimpleNamespace(kind=renewal_stop_email.JOB, payload=payload)
    return renewal_stop_email.resolve_message(SETTINGS, job, provider_key="stops:2026-10-03")


def test_it_says_how_many_since_when_and_where_to_look() -> None:
    mail = message()
    assert mail.to == "admin@authorityclosers.com"
    rendered = render_email(mail)
    assert rendered.subject == "Renewals to stop by hand: 2 ended plans"
    assert "oldest since 1 Oct 2026" in rendered.text
    assert "Stop not confirmed yet" in rendered.text
    assert "https://admin.example.test/platform" in rendered.html
    assert "1 ended plan," in render_email(message(waiting=1)).text


@pytest.mark.parametrize("changes", [{"waiting": 0}, {"waiting": "2"}, {"since": "<b>"}])
def test_other_facts_are_refused(changes: dict[str, Any]) -> None:
    with pytest.raises(PermanentProviderError):
        message(**changes)


@pytest.mark.parametrize(
    ("environment", "runs"),
    [("local", False), ("test", False), ("staging", True), ("production", True)],
)
def test_the_api_asks_again_only_where_it_is_deployed(environment: str, runs: bool) -> None:
    app = FastAPI()
    before = app.router.lifespan_context
    service: Any = object()
    sessions: Any = object()
    renewal_stops.attach(app, sessions, environment, service)
    assert (app.router.lifespan_context is not before) is runs
