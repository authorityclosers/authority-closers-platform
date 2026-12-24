"""Why an automatic WhatsApp message didn't go, in words people understand (whatsapp/reach.py)."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from ac_platform.lead_desk.models import LeadWhatsAppMessage
from ac_platform.lead_desk.whatsapp import cloud, dispatch, inbox, reach

NOW = datetime(2027, 1, 18, 6, 0, tzinfo=UTC)
PHONE = "+12025550123"


@pytest.fixture(autouse=True)
def settings(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "1")
    monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "0")
    monkeypatch.setenv("AC_WHATSAPP_STOP_FILE", str(tmp_path / "stop"))


def config(mode: str, *, paused: bool = False) -> dict:
    return {dispatch.KEY: {"mode": mode, "paused": paused, "allowlist": [PHONE]}}


@pytest.mark.parametrize(
    ("stored", "key"),
    [
        (config("LIVE"), None),
        (config("LIVE", paused=True), "paused"),
        (config("ALLOWLIST_ONLY"), "test_phones"),
        (config("MANUAL_ONLY"), "people_only"),
        (config("DRY_RUN"), "dry_run"),
        ({}, "paused"),  # a number connected later, with no choice made yet
    ],
)
def test_the_screen_says_what_the_guard_does(stored: dict, key: str | None) -> None:
    assert reach.policy_key(stored) == key
    lead = {"to": "12025550199", "automatic": True}
    if key is None:
        dispatch.check(stored, **lead)
        return
    with pytest.raises(cloud.WhatsAppError) as refused:
        dispatch.check(stored, **lead)
    # The words kept on the message lead back to the same cause.
    assert reach.cause("refused", str(refused.value)) == key


def test_the_stop_for_everyone_comes_first(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "1")
    assert reach.policy_key(config("LIVE")) == "stopped"
    monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "0")
    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "0")
    assert reach.policy_key(config("DRY_RUN")) is None  # the controls are not switched on


def failed(code: str | None, title: str | None) -> LeadWhatsAppMessage:
    return LeadWhatsAppMessage(status="failed", error_code=code, error_title=title)


def test_failures_are_said_in_plain_words() -> None:
    held = reach.plain(failed("refused", dispatch.TEST_PHONES))
    assert held is not None and "test phones" in held and "owner or admin" in held
    payment = reach.plain(failed("131042", "Business eligibility payment issue"))
    assert payment is not None and "payment method" in payment
    assert reach.plain(failed("131049", "Unhealthy ecosystem")) != "Unhealthy ecosystem"
    assert reach.plain(failed(inbox.INTERRUPTED, inbox.NOT_CONFIRMED)) == inbox.NOT_CONFIRMED
    assert reach.plain(failed(None, None)) == "WhatsApp couldn't send the message."
    assert reach.plain(LeadWhatsAppMessage(status="sent")) is None


@pytest.mark.parametrize(
    ("code", "key"),
    [
        ("131042", "payment"),
        ("190", "connection"),
        ("131026", "not_on_whatsapp"),
        ("130429", "limited"),
        ("132015", "template"),
        ("131000", "refused"),
        (inbox.INTERRUPTED, "not_confirmed"),
    ],
)
def test_causes(code: str, key: str) -> None:
    assert reach.cause(code, "whatever Meta said") == key
    assert key == "not_confirmed" or key in reach.REASONS


def test_a_lead_from_before_the_switch_on_missed_nothing() -> None:
    week = NOW - timedelta(days=reach.MISSED_DAYS)
    on = NOW - timedelta(days=2)
    assert reach._since({"on_since": on.isoformat()}, NOW) == (on, True)
    assert reach._since({"on_since": (NOW - timedelta(days=30)).isoformat()}, NOW) == (week, True)
    # Switched on before the moment was kept: the manager's own word dates it.
    every = {"who": "every_lead", "agreed_at": on.isoformat()}
    assert reach._since(every, NOW) == (on, True)
    assert reach._since({"who": "form_yes", "on_since": None}, NOW) == (week, False)
