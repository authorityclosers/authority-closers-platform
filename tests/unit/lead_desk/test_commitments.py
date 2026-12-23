"""Promises become proposals (work-memory engine, section 4; acceptance 1-7). Times are
India time; a promise is never in the past."""

from __future__ import annotations

import random
from collections.abc import Callable
from datetime import UTC, datetime, time, timedelta

import pytest

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.commitments import IST, Proposal, propose, settle, when_said

# Friday 23 Oct 2026.
FRIDAY = datetime(2026, 10, 23, tzinfo=IST)


def at(hour: int, minute: int = 0, days: int = 0) -> datetime:
    return FRIDAY.replace(hour=hour, minute=minute) + timedelta(days=days)


def one(
    text: str,
    written: datetime,
    after_call: bool = False,
    inside: Callable[[datetime], bool] | None = None,
) -> Proposal:
    found = propose(text, written, lead_name="Asha Fictional", after_call=after_call, inside=inside)
    assert len(found) == 1, found
    return found[0]


def test_at01_call_back_at_5_30_after_a_call() -> None:
    proposal = one("Busy now. Call back at 5:30", at(16, 10), after_call=True)
    assert proposal.kind == "call_back"
    assert proposal.starts_at == at(17, 30)
    assert proposal.title == "Call back Asha Fictional"
    assert proposal.confidence == 0.9


def test_at02_tomorrow_evening_typed_at_night() -> None:
    proposal = one("Call tomorrow evening", at(21, 0))
    assert (proposal.kind, proposal.starts_at) == ("call_back", at(18, 0, days=1))
    assert proposal.confidence == 0.75


def test_at03_marathi_tomorrow_morning_11() -> None:
    proposal = one("उद्या सकाळी 11 वाजता फोन करा", at(16, 0))
    assert (proposal.kind, proposal.starts_at) == ("call_back", at(11, 0, days=1))


def test_at03_devanagari_digits_are_read() -> None:
    proposal = one("उद्या ११ वाजता फोन करा", at(16, 0))
    assert proposal.starts_at == at(11, 0, days=1)


def test_at04_hinglish_whatsapp_tomorrow_evening_6() -> None:
    proposal = one("kal shaam 6 baje whatsapp bhejna", at(12, 0))
    assert (proposal.kind, proposal.starts_at) == ("whatsapp", at(18, 0, days=1))


def test_at05_meeting_thursday_4pm_at_an_office() -> None:
    proposal = one("Meeting Thursday 4pm at Baner office", at(12, 0))
    assert proposal.kind == "meeting"
    # Friday's next Thursday.
    assert proposal.starts_at == at(16, 0, days=6)
    assert proposal.ends_at == at(17, 0, days=6)
    assert proposal.location == "Baner Office"


def test_at06_send_brochure_with_no_time_is_in_an_hour() -> None:
    proposal = one("Send brochure", at(15, 0))
    assert (proposal.kind, proposal.starts_at) == ("send_file", at(16, 0))
    assert proposal.confidence == 0.6


def test_at07_a_note_with_no_promise_proposes_nothing() -> None:
    assert propose("Spoke to her husband, interested in 2 BHK", at(15, 0)) == []
    # A time alone counts only after a call.
    assert propose("5:30", at(15, 0)) == []
    assert [item.kind for item in propose("5:30", at(15, 0), after_call=True)] == ["call_back"]


def test_a_time_already_gone_today_means_tomorrow() -> None:
    proposal = one("call at 11", at(15, 0))
    assert proposal.starts_at == at(11, 0, days=1)


def test_relative_times_and_two_promises_in_one_note() -> None:
    found = propose(
        "Call me in 2 hours. Also send the price list on email tomorrow",
        at(10, 0),
        lead_name="Rohan Sample",
    )
    assert [(item.kind, item.starts_at) for item in found] == [
        ("call_back", at(12, 0)),
        ("email", at(10, 0, days=1)),
    ]


def test_the_same_promise_twice_is_one_proposal() -> None:
    found = propose("call back at 5. ok call at 5:15", at(12, 0))
    assert len(found) == 1 and found[0].starts_at == at(17, 0)


def test_a_promise_outside_work_hours_stays_and_is_marked() -> None:
    hours = work_hours.WorkHours((0, 1, 2, 3, 4, 5), time(10, 0), time(19, 0), False)
    proposal = one(
        "call at 9pm",
        at(12, 0),
        inside=lambda moment: work_hours.inside(hours, moment),
    )
    assert proposal.starts_at == at(21, 0) and proposal.outside_hours


def test_today_with_no_time_is_still_today() -> None:
    assert one("Send the brochure today", at(15, 0)).starts_at == at(16, 0)
    assert one("Send the brochure today", at(9, 0)).starts_at == at(10, 0)
    assert one("aaj call karna", at(23, 30)).starts_at == at(23, 59)


def test_a_weekday_of_next_week_is_not_this_week() -> None:
    wednesday = at(12, 0, days=5)
    assert when_said("Friday next week at 4 pm", wednesday) == at(16, 0, days=14)
    assert when_said("next week Monday", wednesday) == at(10, 0, days=10)
    assert when_said("Friday at 4 pm", wednesday) == at(16, 0, days=7)


# The words a call said, the day the AI gave (days after the call, Friday 23 Oct 2026 at
# 13:00) and the day they mean.
@pytest.mark.parametrize(
    ("words", "given", "meant"),
    [
        ("Tomorrow at 10", 3, 1),
        ("day after tomorrow", 1, 2),
        ("kal subah", 0, 1),
        ("परसों शाम", 3, 2),
        ("today at 5 PM", 1, 0),
        ("Monday at 11 AM", 4, 3),
        ("by Thursday", 5, 6),
        ("Friday 4 PM", 1, 7),
        ("next week Tuesday", 5, 4),
        ("next week", 1, 7),
        ("in 3 days", 2, 3),
        ("5 din baad", 6, 5),
        ("in 2 hours", 1, 0),
        ("in two days", 5, 2),
        ("after three days", 1, 3),
        ("do din baad", 5, 2),
        ("teen din ke baad", 1, 3),
        ("don divas nantar", 4, 2),
        ("दो दिन बाद", 5, 2),
        ("ek ghante baad", 1, 0),
        ("the day after", 5, 2),
    ],
)
def test_the_day_the_ai_gave_is_checked_against_its_words(
    words: str, given: int, meant: int
) -> None:
    said = at(13, 0)
    heard = {"text": words, "date": f"{at(0, days=given):%Y-%m-%d}", "time": "11:30"}
    assert settle(heard, said) == {**heard, "date": f"{at(0, days=meant):%Y-%m-%d}"}
    right = {**heard, "date": f"{at(0, days=meant):%Y-%m-%d}"}
    assert settle(right, said) == right


@pytest.mark.parametrize(
    ("words", "given"),
    [
        ("27 December", 65),
        ("Monday the 9th", 17),
        ("Friday 27/11", 35),
        ("20 tarikh ko", 28),
        ("2-3 din baad", 2),
        ("after Diwali", 20),
        ("next month", 30),
        ("4 PM", 2),
        ("Friday", 14 - 7),
        ("Friday 4 PM", 0),
        ("Monday", 10),
        ("before Monday", 2),
        ("Friday se pehle", 6),
        ("after Monday", 4),
        ("tomorrow or the day after", 2),
        ("kal ya parso", 1),
        ("next week", 5),
        ("aaj ya kal", 0),
        ("if not today, tomorrow", 0),
        ("aaj nahi toh kal", 0),
        ("kal nahi to parso", 1),
        ("Sunday chhod ke kabhi bhi", 1),
        ("any day except Sunday", 3),
        ("रविवार छोड़ के", 1),
        ("do teen din baad", 2),
        ("two or three days", 3),
        ("in two or three days", 2),
        ("kal se do din baad", 3),
        ("ek din baat karenge", 9),
    ],
)
def test_a_day_the_words_allow_stays(words: str, given: int) -> None:
    heard = {"text": words, "date": f"{at(0, days=given):%Y-%m-%d}", "time": "16:00"}
    assert settle(heard, at(13, 0)) == heard


# A day counted from something else, or one they rule out: the AI heard the whole call, so a
# date its words allow stays. The call was on Wednesday 23 Dec 2026 at 17:05.
@pytest.mark.parametrize(
    ("words", "day"),
    [
        ("10 days from today", "2027-01-02"),
        ("within 10 days from today", "2027-01-02"),
        ("5 days after today", "2026-12-28"),
        ("3 days from tomorrow", "2026-12-27"),
        ("a week from today", "2026-12-30"),
        ("a week from tomorrow", "2026-12-31"),
        ("one month from today", "2027-01-23"),
        ("two weeks from Monday", "2027-01-11"),
        ("today is busy, call after a week", "2026-12-30"),
        ("the week after next week", "2027-01-07"),
        ("next month, on a Monday", "2027-01-04"),
        ("after a month, on a Monday", "2027-01-25"),
        ("Monday after two weeks", "2027-01-11"),
        ("Monday after 15 days", "2027-01-11"),
        ("third Saturday", "2027-01-16"),
        ("next to next Friday", "2027-01-08"),
        ("two days before Monday", "2026-12-26"),
        ("day after Christmas", "2026-12-26"),
        ("the day after the site visit", "2026-12-28"),
        ("one day after the demo", "2026-12-26"),
        ("Sankranti ke baad", "2027-01-15"),
        ("agle mahine", "2027-01-22"),
        ("do hafte baad", "2027-01-06"),
        ("after Friday", "2026-12-26"),
        ("Monday or Tuesday", "2026-12-29"),
        ("end of next week", "2027-01-01"),
        ("not today, next week", "2026-12-29"),
        ("aaj nahi, Friday", "2026-12-25"),
        ("kal nahi, Somvar ko", "2026-12-28"),
        ("आज नहीं, सोमवार को", "2026-12-28"),
    ],
)
def test_a_day_counted_from_something_else_stays(words: str, day: str) -> None:
    said = datetime(2026, 12, 23, 17, 5, tzinfo=IST)
    heard = {"text": words, "date": day, "time": "11:30"}
    assert settle(heard, said) == heard


@pytest.mark.parametrize(
    ("words", "day"),
    [
        ("coming month, on a Monday", "2027-01-04"),
        ("Monday at the end of the month", "2026-12-28"),
        ("Friday of the last week of the month", "2026-12-25"),
    ],
)
def test_a_day_counted_in_the_month_stays(words: str, day: str) -> None:
    heard = {"text": words, "date": day, "time": "11:30"}
    assert settle(heard, datetime(2026, 12, 3, 17, 5, tzinfo=IST)) == heard


@pytest.mark.parametrize(
    ("words", "given", "meant"),
    [
        ("tomorrow after his meeting", 0, 1),
        ("kal office ke baad", 3, 1),
        ("Friday after namaz", 1, 7),
        ("tomorrow after 5", 0, 1),
        ("kal nahi parso", 1, 2),
        ("aaj nahi, kal", 0, 1),
        ("not tomorrow, Monday", 1, 3),
        ("tomorrow, after lunch", 0, 1),
        ("tomorrow evening, after office hours", 0, 1),
        ("isi hafte Saturday", 3, 1),
        ("coming week Monday", 5, 3),
        ("Saturday, end of the week", 4, 1),
    ],
)
def test_a_wrong_day_is_still_put_right(words: str, given: int, meant: int) -> None:
    heard = {"text": words, "date": f"{at(0, days=given):%Y-%m-%d}", "time": "11:30"}
    right = {**heard, "date": f"{at(0, days=meant):%Y-%m-%d}"}
    assert settle(heard, at(13, 0)) == right


def test_days_from_now_keep_the_time_they_said() -> None:
    assert when_said("in two days at 5 pm", at(13, 0)) == at(17, 0, days=2)
    assert when_said("after 2 days in the evening", at(13, 0)) == at(18, 0, days=2)
    assert when_said("do din baad", at(13, 0)) == at(13, 0, days=2)
    assert when_said("in two hours", at(13, 0)) == at(15, 0)
    assert settle({"text": "do din baad shaam ko"}, at(13, 0)) == {
        "text": "do din baad shaam ko",
        "date": at(18, 0, days=2).date().isoformat(),
        "time": "18:00",
    }


def test_a_day_they_rule_out_is_never_the_day() -> None:
    assert settle({"text": "Sunday chhod ke kabhi bhi"}, at(13, 0)) == {
        "text": "Sunday chhod ke kabhi bhi"
    }


def test_a_day_without_a_clock_time_takes_the_one_its_words_say() -> None:
    said = at(13, 0)
    monday = f"{at(0, days=3):%Y-%m-%d}"
    assert settle({"text": "7 PM on Monday", "date": monday}, said)["time"] == "19:00"
    assert settle({"text": "Monday evening", "date": monday}, said)["time"] == "18:00"
    assert "time" not in settle({"text": "Monday", "date": monday}, said)
    # Later today, not ten this morning.
    assert settle({"text": "today", "date": "2026-10-23"}, said)["time"] == "14:00"
    # Nothing to read: left as it is.
    for kept in (
        {"text": "soon"},
        {"text": "27 December at 5 PM"},
        {"text": "Monday", "date": "not a date"},
        {"date": monday},
    ):
        assert settle(kept, said) == kept


def test_property_a_promise_is_never_in_the_past() -> None:
    """Any of these phrases, written at any minute of any day of a month, resolves after
    the moment it was written (2,000 seeded cases)."""
    phrases = [
        "call back at {h}:{m:02d}",
        "call at {h}",
        "kal {h} baje phone karna",
        "today {h}pm whatsapp",
        "aaj shaam call",
        "उद्या सकाळी फोन करा",
        "meeting {day} at {h} at Kothrud office",
        "send brochure",
        "email in {n} hours",
        "call tonight",
        "parso subah call",
        "next week call",
    ]
    days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    chooser = random.Random(20261024)  # noqa: S311 (seeded test cases, not security)
    for _ in range(2000):
        written = datetime(2026, 10, 1, tzinfo=UTC) + timedelta(
            minutes=chooser.randrange(0, 31 * 24 * 60)
        )
        text = chooser.choice(phrases).format(
            h=chooser.randrange(1, 13),
            m=chooser.randrange(0, 60),
            day=chooser.choice(days),
            n=chooser.randrange(1, 9),
        )
        for proposal in propose(text, written, after_call=True):
            assert proposal.starts_at > written, (text, written, proposal)
            if proposal.ends_at is not None:
                assert proposal.ends_at > proposal.starts_at
