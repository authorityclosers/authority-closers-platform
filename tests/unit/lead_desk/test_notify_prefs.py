"""Each person's notification choices (competitor teardown 26, 1 Nov 2026): every type is on
and on time, and quiet hours off, until the person changes it; quiet hours follow the team's
working hours, except a follow-up the person set themselves; a follow-up can come 15 minutes
or an hour early."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4
from zoneinfo import ZoneInfo

from ac_platform.lead_desk import notify_prefs

IST = ZoneInfo("Asia/Kolkata")
HOURS = {"days": [0, 1, 2, 3, 4, 5], "start": "10:30", "end": "19:00"}
MONDAY_NOON = datetime(2026, 11, 2, 12, 0, tzinfo=IST)
MONDAY_NIGHT = datetime(2026, 11, 2, 22, 0, tzinfo=IST)


def test_everything_on_and_on_time_by_default() -> None:
    person = uuid4()
    prefs = notify_prefs.read({}, person)
    assert all(prefs.on.values())
    assert prefs.due_lead_minutes == 0 and prefs.quiet is False
    assert notify_prefs.due_lead({}, person) == timedelta(0)
    # No working hours: every hour counts, so nothing is quiet.
    assert notify_prefs.allows({}, person, "new_enquiry", MONDAY_NIGHT)


def test_quiet_hours_follow_working_hours_but_not_a_follow_up() -> None:
    person = uuid4()
    # Off by default: outside working hours everything still reaches the phone.
    assert notify_prefs.allows({"work_hours": HOURS}, person, "new_enquiry", MONDAY_NIGHT)
    config = {"work_hours": HOURS, "notify": {str(person): {"quiet": True}}}
    assert notify_prefs.allows(config, person, "new_enquiry", MONDAY_NOON)
    assert not notify_prefs.allows(config, person, "new_enquiry", MONDAY_NIGHT)
    assert not notify_prefs.allows(config, person, "team_alerts", MONDAY_NIGHT)
    assert notify_prefs.allows(config, person, "follow_up_due", MONDAY_NIGHT)
    loud = {"work_hours": HOURS, "notify": {str(person): {"quiet": False}}}
    assert notify_prefs.allows(loud, person, "new_enquiry", MONDAY_NIGHT)


def test_the_computer_app_hears_what_the_phone_hears_now() -> None:
    person = uuid4()

    def now(at: datetime, days_off: tuple[str, ...] = (), **mine: bool) -> bool:
        async def settings() -> tuple[int, dict[str, Any]]:
            hours = {**HOURS, "days_off": list(days_off)}
            return 1, {"work_hours": hours, "notify": {str(person): mine}}

        async def none(*_: Any) -> int:
            return 0

        desk = SimpleNamespace(
            settings=settings,
            now=at,
            tenant_id=uuid4(),
            db=SimpleNamespace(scalar=none),
            viewer=SimpleNamespace(person_id=person, can_manage=False),
        )
        return asyncio.run(notify_prefs.view(cast(Any, desk))).chats_now

    assert now(MONDAY_NOON, quiet=True)
    assert not now(MONDAY_NIGHT, quiet=True)
    assert now(MONDAY_NIGHT, quiet=False)
    # A day off on a working weekday is quiet too, only for who asked for quiet.
    assert not now(MONDAY_NOON, ("2026-11-02",), quiet=True)
    assert now(MONDAY_NOON, ("2026-11-02",), quiet=False)
    assert not now(MONDAY_NOON, quiet=False, chats=False)


def test_a_person_turns_a_type_off_and_hears_follow_ups_early() -> None:
    person, other = uuid4(), uuid4()
    config = {
        "notify": {
            str(person): {"missed_follow_up": False, "due_lead_minutes": 60},
            str(other): {"due_lead_minutes": 7},
        }
    }
    assert not notify_prefs.allows(config, person, "missed_follow_up", MONDAY_NOON)
    assert notify_prefs.allows(config, other, "missed_follow_up", MONDAY_NOON)
    assert notify_prefs.due_lead(config, person) == timedelta(hours=1)
    # Only at the time, 15 minutes or an hour count.
    assert notify_prefs.due_lead(config, other) == timedelta(0)


def test_working_hours_in_words() -> None:
    assert notify_prefs.hours_words({"work_hours": HOURS}) == "10:30 am–7:00 pm, Mon–Sat"
    assert notify_prefs.hours_words({}) is None


def test_what_the_ai_does_is_on_and_follows_chats_until_the_person_chooses() -> None:
    person = uuid4()

    def on(**mine: bool) -> bool:
        config = {"notify": {str(person): mine}}
        return notify_prefs.allows(config, person, "ai_chats", MONDAY_NOON)

    assert on() and on(chats=True)
    # Who wants to hear of no chat hears of none the AI has either, until they ask for it.
    assert not on(chats=False) and not on(new_enquiry=False)
    assert on(chats=False, ai_chats=True)
    assert not on(chats=True, ai_chats=False)
    quiet = {"work_hours": HOURS, "notify": {str(person): {"quiet": True}}}
    assert not notify_prefs.allows(quiet, person, "ai_chats", MONDAY_NIGHT)


def test_payments_stay_off_for_who_had_switched_everything_off() -> None:
    one = uuid4()
    names = ("new_enquiry", "follow_up_due", "missed_follow_up", "team_alerts")
    off = dict.fromkeys(names, False)
    assert not any(notify_prefs.read({"notify": {str(one): off}}, one).on.values())
    for chosen in ({**off, "team_alerts": True}, {**off, "payments": True}):
        assert notify_prefs.read({"notify": {str(one): chosen}}, one).on["payments"]
