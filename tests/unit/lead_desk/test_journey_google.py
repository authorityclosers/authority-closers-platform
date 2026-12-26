"""Lead stages to Google Ads through its Data Manager API: which stages Google hears, what
one event says, what is never sent, and how Google's answers are read."""

from __future__ import annotations

import asyncio
import json
import time
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID

import httpx

from ac_platform.lead_desk.journey import mapping
from ac_platform.lead_desk.journey.model import Journey, default_journey, from_template
from ac_platform.lead_desk.journey.providers import google_ads, refused, sha256

LEAD = UUID("00000000-0000-4000-8000-0000000000aa")


def journey(template: str) -> Journey:
    return Journey(1, template, from_template(template, default_journey(), {}))


def lead(**extra: Any) -> Any:
    values = {"id": LEAD, "payload": {}, "email": None, "phone": None, **extra}
    return SimpleNamespace(**values)


def test_google_hears_the_moments_that_matter_by_meaning() -> None:
    names = mapping.suggestions("google_ads", journey("real_estate"))
    assert names["new"] is None  # Google counts the form itself
    assert names["contacted"] is None  # a first talk isn't a qualified lead yet
    assert names["site_visit_booked"] == "booked_appointment"
    # One stage per Google moment: the visit that happened adds nothing new.
    assert names["site_visit_done"] is None
    assert names["booked"] == "converted_lead"
    assert names["lost"] is None and names["not_connected"] is None
    b2b = mapping.suggestions("google_ads", journey("b2b_services"))
    assert b2b["qualified"] == "qualified_lead"
    insurance = mapping.suggestions("google_ads", journey("insurance"))
    assert insurance["quote_shared"] == "requested_quote"
    assert insurance["policy_issued"] == "converted_lead"


def test_only_googles_own_moments_can_be_confirmed() -> None:
    plan = journey("real_estate")
    assert mapping.clean_events("google_ads", plan, {"booked": "converted_lead"}) == {
        "booked": "converted_lead"
    }
    try:
        mapping.clean_events("google_ads", plan, {"booked": "Booked"})
    except ValueError as error:
        assert "Google Ads" in str(error)
    else:
        raise AssertionError("a free name was taken for Google")


def test_a_lead_goes_with_its_click_id_and_or_hashed_contact() -> None:
    assert google_ads.identity(lead()) is None
    from_form = google_ads.identity(lead(payload={"gcl_id": "Cj0KCQjwFictional123"}))
    assert from_form == {"lead_ref": str(LEAD), "gclid": "Cj0KCQjwFictional123"}
    by_contact = google_ads.identity(lead(email=" Asha@Example.test ", phone="+91 98765 43210"))
    assert by_contact is not None
    assert by_contact["em"] == sha256("asha@example.test")
    assert by_contact["ph"] == sha256("+919876543210")


ACTION = "customers/1234567890/conversionActions/55"
AT = datetime(2026, 10, 20, 9, 30, tzinfo=UTC)
SETTINGS = SimpleNamespace(extra={"actions": {"converted_lead": ACTION}})


def test_one_event_says_only_what_google_matches_on() -> None:
    who = {"lead_ref": str(LEAD), "gclid": "Cj0KCQjwFictional123", "em": "e" * 64, "ph": "f" * 64}
    body = google_ads.body(who, event_name="converted_lead", at=AT, settings=SETTINGS)
    assert body == {
        "action": ACTION,
        "event": {
            "eventTimestamp": "2026-10-20T09:30:00Z",
            "transactionId": body["event"]["transactionId"],
            "eventSource": "OTHER",
            "adIdentifiers": {"gclid": "Cj0KCQjwFictional123"},
            "userData": {
                "userIdentifiers": [{"emailAddress": "e" * 64}, {"phoneNumber": "f" * 64}]
            },
        },
    }
    # The same stage of the same lead is the same event, however often it is made.
    again = google_ads.body(who, event_name="converted_lead", at=AT, settings=SETTINGS)
    assert again["event"]["transactionId"] == body["event"]["transactionId"]


def test_an_iphone_click_goes_without_contact_details() -> None:
    who = {"lead_ref": str(LEAD), "gbraid": "0AAAAA_fictional", "em": "e" * 64}
    event = google_ads.body(who, event_name="converted_lead", at=AT, settings=SETTINGS)["event"]
    assert event["adIdentifiers"] == {"gbraid": "0AAAAA_fictional"} and "userData" not in event


def test_an_event_kept_in_googles_older_words_still_goes() -> None:
    action, event = google_ads.as_event(
        {
            "conversionAction": ACTION,
            "conversionDateTime": "2026-10-20 09:30:00+00:00",
            "orderId": "o" * 40,
            "gclid": "Cj0KCQjwFictional123",
            "userIdentifiers": [{"hashedEmail": "e" * 64, "userIdentifierSource": "FIRST_PARTY"}],
        }
    )
    assert action == "55"
    assert event == {
        "eventTimestamp": "2026-10-20T09:30:00Z",
        "transactionId": "o" * 40,
        "eventSource": "OTHER",
        "adIdentifiers": {"gclid": "Cj0KCQjwFictional123"},
        "userData": {"userIdentifiers": [{"emailAddress": "e" * 64}]},
    }


def test_a_visitor_who_said_no_is_never_sent() -> None:
    assert refused({"website": {"ads_consent": "denied"}})
    assert not refused({"website": {"host": "clinic.example.com"}})
    assert not refused({"ads_consent": "denied"}) and not refused(None)


def sent(extra: dict[str, Any], *, test_code: str | None = None) -> tuple[Any, list[Any]]:
    """What ``send`` answers with these settings, and what it asked Google."""
    asked: list[Any] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append((str(request.url), json.loads(request.content)))
        return httpx.Response(200, json={"requestId": "req-1"})

    async def exercise() -> Any:
        async def access(*args: Any) -> tuple[str, str | None]:
            return "access-1", "999"

        original, google_ads._access = google_ads._access, access  # type: ignore[assignment]
        try:
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                return await google_ads.send(
                    client,
                    config={
                        mapping.KEY: {"providers": {"google_ads": {"on": True, "extra": extra}}}
                    },
                    tenant_id=LEAD,
                    destination="1234567890",
                    payload=google_ads.body(
                        {"lead_ref": str(LEAD), "em": "e" * 64},
                        event_name="converted_lead",
                        at=AT,
                        settings=SETTINGS,
                    ),
                    test_code=test_code,
                    db=cast(Any, object()),
                )
        finally:
            google_ads._access = original

    return asyncio.run(exercise()), asked


SAID = {"consent": {"at": 1_700_000_000, "by": "someone"}}


def test_nothing_goes_before_the_company_says_people_are_told() -> None:
    answer, asked = sent({"made_at": 1})
    assert (answer.error_code, answer.wait, asked) == ("google_consent", "customer", [])


def test_a_conversion_action_made_just_now_waits_but_can_be_checked() -> None:
    new = {**SAID, "made_at": int(time.time()) - 60}
    answer, asked = sent(new)
    assert (answer.error_code, asked) == ("google_new_action", [])
    answer, asked = sent(new, test_code="check")
    assert answer.delivered and asked[0][1]["validateOnly"] is True


def test_what_google_is_asked() -> None:
    answer, asked = sent({**SAID, "made_at": 1})
    assert answer.delivered and answer.trace_id == "req-1"
    [(url, body)] = asked
    assert url == "https://datamanager.googleapis.com/v1/events:ingest"
    assert body["consent"] == {"adUserData": "CONSENT_GRANTED"}
    assert body["validateOnly"] is False and body["encoding"] == "HEX"
    assert body["destinations"] == [
        {
            "operatingAccount": {"accountType": "GOOGLE_ADS", "accountId": "1234567890"},
            "loginAccount": {"accountType": "GOOGLE_ADS", "accountId": "999"},
            "productDestinationId": "55",
        }
    ]
    assert len(body["events"]) == 1


def test_googles_answers() -> None:
    assert google_ads.read_answer(200, {"requestId": "r"}, 5).delivered
    terms = google_ads.read_answer(
        400,
        {
            "error": {
                "status": "INVALID_ARGUMENT",
                "details": [
                    {
                        "fieldViolations": [
                            {"reason": "DESTINATION_ACCOUNT_ENHANCED_CONVERSIONS_TERMS_NOT_SIGNED"}
                        ]
                    }
                ],
            }
        },
        5,
    )
    assert (terms.delivered, terms.wait) == (False, "customer")
    assert "terms_not_signed" in str(terms.error_code)
    bad = google_ads.read_answer(
        400,
        {"error": {"details": [{"fieldViolations": [{"reason": "INVALID_GCLID"}]}]}},
        5,
    )
    assert (bad.wait, bad.error_code) == ("never", "google_invalid_gclid")
    assert google_ads.read_answer(503, {}, 5).wait == "retry"
    assert google_ads.read_answer(429, {}, 5).wait == "retry"
    assert google_ads.read_answer(401, {}, 5).wait == "customer"


def test_what_google_did_with_an_event_it_accepted() -> None:
    def receipt(status: str, *reasons: str) -> Any:
        return google_ads.read_receipt(
            {
                "requestStatusPerDestination": [
                    {
                        "requestStatus": status,
                        "errorInfo": {"errorCounts": [{"reason": reason} for reason in reasons]},
                    }
                ]
            }
        )

    assert receipt("SUCCESS").delivered
    assert receipt("PROCESSING") is None and google_ads.read_receipt({}) is None
    gone = receipt("FAILED", "PROCESSING_ERROR_REASON_EXPIRED_CLICK")
    assert (gone.delivered, gone.wait, gone.error_code) == (False, "never", "google_expired_click")
    # Google holding it already is an event that arrived.
    assert receipt("FAILED", "PROCESSING_ERROR_REASON_DUPLICATE_TRANSACTION_ID").delivered
    young = receipt("FAILED", "PROCESSING_ERROR_REASON_CONVERSION_ACTION_TOO_RECENTLY_CREATED")
    assert young.wait == "retry"
