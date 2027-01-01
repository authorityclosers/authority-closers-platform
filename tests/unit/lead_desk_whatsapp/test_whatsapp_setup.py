"""Connecting a number step by step: what comes next, what Meta's answers mean, the test line.
Every number, account and answer here is made up."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest

from ac_platform.lead_desk.whatsapp import cloud, hello, setup
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import TOKEN, _api

NOW = datetime(2027, 1, 15, 10, 0, tzinfo=UTC)
ONE = UUID("00000000-0000-4000-8000-000000000001")


def _setup(**steps: dict[str, Any]) -> dict[str, Any]:
    return {"from": NOW.isoformat(), "steps": steps}


DONE = {"is": "done"}


def test_who_may_connect_by_themselves() -> None:
    assert not setup.open_for(ONE, {})
    assert not setup.open_for(ONE, {"AC_WHATSAPP_SIGNUP_OPEN": "0"})
    assert setup.open_for(ONE, {"AC_WHATSAPP_SIGNUP_OPEN": "all"})
    only = {"AC_WHATSAPP_SIGNUP_OPEN": f"{ONE}, 00000000-0000-4000-8000-000000000009"}
    assert setup.open_for(ONE, only)
    assert not setup.open_for(UUID("00000000-0000-4000-8000-000000000002"), only)


def test_the_next_step_is_the_first_one_not_done() -> None:
    assert setup.next_step(_setup(), NOW) == ("number", NOW)
    assert setup.next_step(_setup(number=DONE), NOW) == ("messages", NOW)
    assert setup.next_step(_setup(number=DONE, messages=DONE), NOW) == ("templates", NOW)
    all_done = _setup(number=DONE, messages=DONE, templates=DONE, payment=DONE)
    assert setup.next_step(all_done, NOW) is None and setup.is_ready(all_done)


def test_a_stuck_step_holds_up_no_other_but_payment_waits_for_the_number() -> None:
    stuck = _setup(number={"is": "stuck", "why": "pin"})
    assert setup.next_step(stuck, NOW) == ("messages", NOW)
    others = _setup(number={"is": "stuck", "why": "pin"}, messages=DONE, templates=DONE)
    assert setup.next_step(others, NOW) is None  # the person's turn
    assert not setup.is_ready(others)


def test_a_wait_ends_by_itself() -> None:
    until = NOW + timedelta(minutes=5)
    waits = _setup(
        number={"is": "stuck", "why": "deleted", "until": until.isoformat()},
        messages=DONE,
        templates=DONE,
    )
    assert setup.next_step(waits, NOW) == ("number", until)
    assert setup.next_step(waits, until) == ("number", until)


def _health(can: str, *errors: dict[str, Any], kind: str = "WABA") -> dict[str, Any]:
    entity: dict[str, Any] = {"entity_type": kind, "id": "20001", "can_send_message": can}
    if errors:
        entity["errors"] = list(errors)
    return {"can_send_message": can, "entities": [entity]}


@pytest.mark.parametrize(
    ("found", "key"),
    [
        ({}, None),
        (_health("AVAILABLE"), None),
        (_health("LIMITED"), None),
        (
            _health(
                "BLOCKED",
                {
                    "error_code": 141006,
                    "error_description": "There is an error with the payment method.",
                    "possible_solution": "Add a valid payment method.",
                },
            ),
            "payment",
        ),
        (_health("BLOCKED", {"error_code": 131042}), "payment"),
        (_health("BLOCKED", {"error_description": "The account is restricted."}), "blocked"),
        (_health("BLOCKED", {"error_description": "Not possible."}, kind="APP"), "ours"),
        (_health("BLOCKED", {"error_description": "Not registered."}), "health"),
    ],
)
def test_what_meta_says_about_sending(found: dict[str, Any], key: str | None) -> None:
    assert setup.health_says(found)[0] == key


def test_health_and_facts_are_read_from_the_number() -> None:
    import asyncio

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["fields"] == "health_status":
            return httpx.Response(200, json={"health_status": _health("AVAILABLE"), "id": "10001"})
        return httpx.Response(
            200,
            json={
                "display_phone_number": "+91 80000 00000",
                "verified_name": "Fictional Homes",
                "status": "CONNECTED",
                "platform_type": "CLOUD_API",
                "code_verification_status": "EXPIRED",
            },
        )

    assert asyncio.run(_api(handler).health("10001", TOKEN))["can_send_message"] == "AVAILABLE"
    facts = asyncio.run(_api(handler).number("10001", TOKEN))
    assert facts["live"] == "yes" and not facts["on_app"] and not facts["unverified"]


def test_only_the_numbers_own_line_is_the_test() -> None:
    config = {hello.KEY: {"figures": "4821", "from": NOW.isoformat(), "heard": []}}
    for words in ("Hi, test 4821", "hi test 4821.", " Hi,  test 4821 "):
        assert hello.is_it(config, words, NOW)
    for words in ("Hi", "Hi, test 1111", "Hi, test 48211", "Is flat 4821 free? Hi, test", None):
        assert not hello.is_it(config, words, NOW)
    assert not hello.is_it(config, "Hi, test 4821", NOW + timedelta(days=8))
    assert not hello.is_it({}, "Hi, test 4821", NOW)
    link = hello.link("+91 80000 00000", "4821")
    assert link == "https://wa.me/918000000000?text=Hi%2C%20test%204821"
    assert hello.link("10001", "4821") is None


def _notice(value: dict[str, Any]) -> list[cloud.AccountNews]:
    entry = {"id": "20001", "changes": [{"field": "account_update", "value": value}]}
    payload = {"object": "whatsapp_business_account", "entry": [entry]}
    return cloud.parse(payload).accounts


def test_news_of_the_account_itself() -> None:
    for event in ("ACCOUNT_OFFBOARDED", "ACCOUNT_RECONNECTED", "ACCOUNT_DELETED"):
        [news] = _notice({"event": event})
        assert (news.waba_id, news.state) == ("20001", "moved")
    # About a partner: the entry is our business, the account stands inside.
    for event in ("PARTNER_REMOVED", "PARTNER_ADDED", "PARTNER_APP_UNINSTALLED"):
        about = {"waba_id": "20002", "owner_business_id": "30001"}
        [news] = _notice({"event": event, "waba_info": about})
        assert (news.waba_id, news.state) == ("20002", "moved")
    assert _notice({"event": "PARTNER_REMOVED", "waba_info": {"waba_id": "not one"}}) == []
    [banned] = _notice({"event": "DISABLED_UPDATE", "ban_info": {"waba_ban_state": "DISABLE"}})
    assert banned.state == "restricted" and banned.until is None
    [back] = _notice({"event": "DISABLED_UPDATE", "ban_info": {"waba_ban_state": "REINSTATE"}})
    assert back.state == "free"
    until = int((NOW + timedelta(days=1)).timestamp())
    [held] = _notice(
        {
            "event": "ACCOUNT_RESTRICTION",
            "restriction_info": [
                {"restriction_type": "RESTRICTED_ADD_PHONE_NUMBER_ACTION", "expiration": until},
                {"restriction_type": "RESTRICTED_BIZ_INITIATED_MESSAGING", "expiration": until},
            ],
        }
    )
    assert held.state == "restricted" and held.until == NOW + timedelta(days=1)
    calls = {"restriction_type": "RESTRICTED_USER_INITIATED_CALLING", "expiration": until}
    assert _notice({"event": "ACCOUNT_RESTRICTION", "restriction_info": [calls]}) == []
    assert _notice({"event": "VOLUME_BASED_PRICING_TIER_UPDATE"}) == []
