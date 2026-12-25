"""When each ready message may be put before a seller: only while it is true."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.lead_desk.whatsapp import moments

READY = json.loads(
    (Path(__file__).parents[2] / "fixtures" / "whatsapp_ready_made.json").read_text("utf-8")
)


@pytest.mark.parametrize("made", READY, ids=lambda made: f"{made['key']}-{made['language']}")
def test_each_ready_message_says_what_must_be_so(made: dict) -> None:
    assert moments.needs(made["key"], made["text"]) == made["needs"]
    assert moments.needs(f"{made['key']}_2", made["text"]) == made["needs"]
    # Its words never claim something else, whatever it is called.
    assert moments.needs("a_name", made["text"]) in (None, made["needs"])


@pytest.mark.parametrize(
    ("text", "what"),
    [
        ("Hi {{1}}, sorry, we missed your call this morning.", "missed_call"),
        ("Hi {{1}}, we tried calling you today.", "tried_calling"),
        ("Hi {{1}}, a reminder: your visit is on {{2}}.", "meeting"),
        ("Hi {{1}}, here is the brochure you asked for.", "asked"),
        ("Hi {{1}}, just checking whether you had more questions.", None),
        ("Hi {{1}}, thank you for your enquiry with {{2}}.", "new"),
        ("Hi {{1}}, happy Diwali from all of us.", "by_hand"),
        ("Hi {{1}}, a 10% discount for you, valid till {{2}}.", "by_hand"),
    ],
)
def test_a_message_made_elsewhere_is_known_by_its_words(text: str, what: str | None) -> None:
    assert moments.needs("some_name", text) == what


@pytest.mark.parametrize(
    ("said", "file", "call"),
    [
        ("please send brochure", True, False),
        ("Brochure?", True, False),
        ("brochure bhejo", True, False),
        ("ब्रोशर पाठवा", True, False),
        ("I am busy, call me next week", False, True),
        ("kal call karo", False, True),
        ("don't call me", False, False),
        ("2 BHK, what is the price?", False, False),
        ("I saw the photos at your office already", False, False),
        ("Nice photos", False, False),
        ("details received", False, False),
        ("I'll send you my details tomorrow", False, False),
        ("Thanks, please send location", True, False),
        ("Not now, call me later", False, True),
        ("baad me call karna", False, True),
        ("उद्या कॉल करा", False, True),
        ("I will call back later", False, False),
        ("main baad mein call karunga", False, False),
        ("मी कॉल करतो", False, False),
        ("why did you call me", False, False),
        ("I missed your call on Sunday", False, False),
        ("call mat karo", False, False),
    ],
)
def test_what_they_asked_for(said: str, file: bool, call: bool) -> None:
    assert (moments.asks_file(said), moments.asks_call(said)) == (file, call)


def test_only_what_is_true_fits_and_a_reminder_comes_shortly_before() -> None:
    at = datetime(2026, 12, 26, 5, 30, tzinfo=UTC)
    nothing = moments.Now()
    assert nothing.fit("checking_in", "Hi {{1}}, still interested?") == 0
    assert nothing.fit("missed_call", "Hi {{1}}") is None
    assert nothing.when is None
    soon = moments.Now(frozenset({moments.MEETING}), at, soon=True)
    later = moments.Now(frozenset({moments.MEETING}), at)
    remind, booked = ("meeting_reminder", "a reminder"), ("meeting_confirmed", "is booked for")
    assert (soon.fit(*remind) or 0) > (soon.fit(*booked) or 0) > 0
    assert (later.fit(*booked) or 0) > (later.fit(*remind) or 0) > 0
    assert soon.when == "Saturday 26 December, 11:00 am"


TALKS = json.loads(
    (Path(__file__).parents[2] / "fixtures" / "whatsapp_talks.json").read_text("utf-8")
)


@pytest.mark.parametrize("talk", TALKS, ids=lambda talk: talk["talk"])
def test_what_is_true_in_each_talk(talk: dict) -> None:
    """The same talks are read by the chat (template-parts.test.ts): which message is first."""
    now = datetime(2026, 12, 25, 6, tzinfo=UTC)

    def ago(hours: float) -> datetime:
        return now - timedelta(hours=hours)

    class Rows(list):
        def all(self) -> "Rows":
            return self

        tuples = all

    class Database:
        async def execute(self, query: Any) -> Rows:
            if "lead_desk_meetings" in str(query):
                one = talk.get("meeting")
                return Rows([(one["status"], ago(-one["hours"]), one["mode"])] if one else [])
            calls = sorted(talk.get("calls", []), key=lambda call: -call["hours"])
            return Rows((uuid4(), "call", {"via": "phone", **c}, ago(c["hours"])) for c in calls)

        async def scalar(self, query: Any) -> Any:
            return uuid4() if talk.get("task") else None

    async def none(*_: Any, **__: Any) -> tuple[()]:
        return ()

    messages = [
        SimpleNamespace(
            direction=one["way"],
            body=one["text"],
            kind=one.get("kind", "text"),
            template_name=one.get("template"),
            status="received" if one["way"] == "in" else "delivered",
            media=None,
            meta_time=ago(one["hours"]),
            created_at=ago(one["hours"]),
        )
        for one in talk["messages"]
    ]
    lead = SimpleNamespace(id=uuid4(), source=talk["source"], created_at=ago(talk["days"] * 24))
    desk: Any = SimpleNamespace(db=Database(), tenant_id=uuid4(), now=now, _private_calls=none)
    found = asyncio.run(moments.now_for(desk, lead, messages))  # type: ignore[arg-type]
    assert sorted(found.true) == talk["true"]
    fits = {
        made["key"]: found.fit(made["key"], made["text"])
        for made in READY
        if made["language"] == "en"
    }
    assert {key: fit for key, fit in fits.items() if fit is not None} == talk["fits"]
