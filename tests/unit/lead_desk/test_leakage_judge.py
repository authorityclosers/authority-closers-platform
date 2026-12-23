"""What went wrong on one lead's way, by hand: every reason happened, was done well, or cannot
be judged; and who, if anybody, it is said of."""

from __future__ import annotations

from datetime import UTC, datetime, time
from typing import Any
from uuid import UUID

import pytest

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.leakage.facts import (
    Concern,
    Ended,
    Finding,
    Heard,
    LeadPath,
    Promise,
    Rules,
    Try,
)
from ac_platform.lead_desk.leakage.judge import Judged, first_call_with, judge

IST = work_hours.IST
RULES = Rules(
    hours=work_hours.WorkHours((0, 1, 2, 3, 4, 5), time(10), time(19), pause_leads=False),
    first_call_minutes=20,
    share_minutes=10,
    grace_minutes=60,
    quiet_days=6,
)
ASHA, BILAL = UUID(int=1), UUID(int=2)


def at(day: int, clock: str = "11:00") -> datetime:
    """A day of June 2026 (the 1st is a Monday) in India time."""
    hour, minute = (int(part) for part in clock.split(":"))
    return datetime(2026, 6, day, hour, minute, tzinfo=IST)


CAME = at(2)
NOW = at(30)


def lead(**known: Any) -> LeadPath:
    base: dict[str, Any] = {
        "lead_id": UUID(int=99),
        "arrived_at": CAME,
        "filed_at": CAME,
        "source": "Web",
        "owners": ((CAME, None), (at(2, "11:01"), ASHA)),
    }
    return LeadPath(**{**base, **known})


def look(rules: Rules = RULES, now: datetime = NOW, **known: Any) -> Judged:
    return judge(lead(**known), rules, now)


def said(judged: Judged, reason: str) -> bool | None:
    """True: it happened. False: done well. None: cannot be judged on this lead."""
    finding = judged.found.get(reason)
    return None if finding is None else finding.hit


def call(day: int, clock: str = "11:05", *, answered: bool | None = True, by: UUID = ASHA) -> Try:
    return Try(at(day, clock), by, True, answered)


CLOSED: dict[str, Any] = {"result": "not_paid", "result_at": at(20), "lost_reason": "price"}


# ----- nobody had it --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("known", "happened"),
    [
        ({"owners": ((CAME, None), (at(2, "11:10"), ASHA))}, False),
        ({"owners": ((CAME, None), (at(2, "11:11"), ASHA))}, True),
        ({"owners": ((CAME, None),)}, True),
        ({"owners": ((CAME, None),), "came": "hand"}, None),
        ({"owners": ((CAME, None),), "came": "file"}, None),
        # Closed after five minutes: nobody could have been late.
        ({"owners": ((CAME, None),), "result": "not_paid", "result_at": at(2, "11:05")}, None),
        # At night, and given out a few minutes after opening.
        (
            {
                "arrived_at": at(2, "02:00"),
                "filed_at": at(2, "02:00"),
                "owners": ((at(2, "02:00"), None), (at(2, "10:09"), ASHA)),
            },
            False,
        ),
    ],
)
def test_nobody_had_the_lead(known: dict[str, Any], happened: bool | None) -> None:
    assert said(look(**known), "unassigned") is happened


def test_a_lead_nobody_had_is_said_of_nobody() -> None:
    judged = look(owners=((CAME, None), (at(4), ASHA)), calls=(call(4, "11:03"),))
    assert judged.primary == "unassigned"
    assert judged.found["unassigned"].person is None
    # The first call is late for the lead, and it isn't Asha's: she had it three minutes.
    late = judged.found["late_first_call"]
    assert (late.hit, late.person) == (True, None)


# ----- the first call -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("first", "late", "minutes"),
    [("11:01", False, 1), ("11:20", False, 20), ("11:21", True, 21), ("18:00", True, 420)],
)
def test_the_first_call_is_late_after_the_target_minute(
    first: str, late: bool, minutes: int
) -> None:
    judged = look(calls=(call(2, first),))
    finding = judged.found["late_first_call"]
    assert (finding.hit, finding.figure, finding.person) == (late, minutes, ASHA)
    assert said(judged, "never_called") is False


def test_a_buyer_who_does_not_answer_is_nobody_s_fault() -> None:
    judged = look(calls=(call(2, "11:04", answered=False), call(3, answered=False)), **CLOSED)
    assert said(judged, "late_first_call") is False
    assert said(judged, "never_called") is False
    assert judged.primary is None


def test_a_call_before_opening_and_one_the_next_morning() -> None:
    night = {"arrived_at": at(2, "01:00"), "filed_at": at(2, "01:00")}
    owners = ((at(2, "01:00"), ASHA),)
    early = look(**night, owners=owners, calls=(call(2, "09:10"),))
    assert early.found["late_first_call"].figure == 0
    evening = {"arrived_at": at(6, "18:50"), "filed_at": at(6, "18:50")}  # a Saturday
    owners = ((at(6, "18:50"), ASHA),)
    monday = look(**evening, owners=owners, calls=(call(8, "10:10"),))
    assert (monday.found["late_first_call"].hit, monday.found["late_first_call"].figure) == (
        False,
        20,
    )


def test_late_is_said_of_who_had_the_lead_when_the_time_was_over() -> None:
    owners = ((CAME, None), (at(2, "11:01"), ASHA), (at(3), BILAL))
    judged = look(owners=owners, calls=(call(3, "11:02", by=BILAL),))
    assert judged.found["late_first_call"].person == ASHA


def test_never_called() -> None:
    judged = look(**CLOSED)
    finding = judged.found["never_called"]
    assert (finding.hit, finding.person) == (True, ASHA)
    assert judged.primary == "never_called"
    assert "late_first_call" not in judged.found
    # Still inside the time, closed inside the time, worked by message, or in a file.
    assert said(look(now=at(2, "11:15")), "never_called") is None
    assert said(look(result="paid", result_at=at(2, "11:12")), "never_called") is None
    assert said(look(contacts=(at(2, "11:30"),), **CLOSED), "never_called") is None
    assert said(look(came="file", **CLOSED), "never_called") is None
    # A call after the lead was closed is not its first call.
    late = look(calls=(call(25),), **CLOSED)
    assert said(late, "never_called") is True
    assert said(late, "late_first_call") is None


def test_never_called_is_not_said_of_somebody_who_got_it_at_the_end() -> None:
    owners = ((CAME, None), (at(20, "10:55"), BILAL))
    assert look(owners=owners, **CLOSED).found["never_called"].person is None
    owners = ((CAME, None), (at(12), BILAL))
    assert look(owners=owners, **CLOSED).found["never_called"].person == BILAL


def test_the_buyer_s_own_call_ends_the_wait() -> None:
    judged = look(calls=(Try(at(2, "11:12"), ASHA, False, True),))
    assert judged.found["late_first_call"].figure == 12


def test_a_talk_before_the_lead_came_in_has_no_wait() -> None:
    judged = look(calls=(call(1), call(5)))
    assert said(judged, "never_called") is False
    assert said(judged, "late_first_call") is None


# ----- a promised call ------------------------------------------------------------------

DUE = at(4, "15:00")
AGREED = (Promise(at(2, "11:10"), DUE, ASHA),)


@pytest.mark.parametrize(
    ("more", "happened"),
    [
        ((call(4, "15:00"),), False),
        ((call(4, "15:59"),), False),
        ((call(4, "16:00"),), False),
        ((call(4, "16:01"),), True),
        ((call(4, "13:00"),), False),
        # Nobody picked up at the promised time: tried, so kept.
        ((call(4, "15:10", answered=False),), False),
        # Spoke the day before; and only tried the day before.
        ((call(3),), False),
        ((call(3, answered=False),), True),
        ((), True),
    ],
)
def test_a_promised_call(more: tuple[Try, ...], happened: bool) -> None:
    judged = look(calls=(call(2), *more), promises=AGREED)
    assert said(judged, "missed_promise") is happened
    assert judged.found["missed_promise"].person == ASHA


def test_the_buyer_who_writes_at_the_promised_time_was_reached() -> None:
    judged = look(calls=(call(2),), promises=AGREED, from_buyer=(at(4, "14:30"),))
    assert said(judged, "missed_promise") is False


def test_a_promise_moved_before_it_was_due_is_neither() -> None:
    moved = (Promise(at(2, "11:10"), DUE, ASHA, moved_at=at(4, "14:59")),)
    assert said(look(calls=(call(2),), promises=moved), "missed_promise") is None
    # Moved to a later time that was kept; and moved only after it was missed.
    kept = (*moved, Promise(at(4, "14:59"), at(5), ASHA))
    assert said(look(calls=(call(2), call(5)), promises=kept), "missed_promise") is False
    after = (Promise(at(2, "11:10"), DUE, ASHA, moved_at=at(4, "17:00")),)
    assert said(look(calls=(call(2),), promises=after), "missed_promise") is True


def test_a_promise_the_lead_did_not_live_to_see_is_neither() -> None:
    bought = {"result": "paid", "result_at": at(3)}
    assert said(look(calls=(call(2),), promises=AGREED, **bought), "missed_promise") is None
    # Spoken to before the time and bought before it: there was nothing left to miss.
    judged = look(calls=(call(2), call(3, "10:30")), promises=AGREED, **bought)
    assert said(judged, "missed_promise") is None
    assert said(look(now=at(4, "15:30"), promises=AGREED), "missed_promise") is None


def test_in_money_only_the_first_promise_counts() -> None:
    two = (*AGREED, Promise(at(4, "15:05"), at(9), ASHA))
    judged = look(calls=(call(2), call(4, "15:02")), promises=two)
    assert said(judged, "missed_promise") is True
    assert judged.first["missed_promise"].hit is False
    assert judged.primary is None


# ----- after a talk ---------------------------------------------------------------------


def heard(day: int = 2, **known: Any) -> Heard:
    return Heard(**{"at": at(day, "11:05"), "by": ASHA, "next_step": True, **known})


@pytest.mark.parametrize(
    ("known", "happened"),
    [
        ({}, True),
        ({"promises": (Promise(at(3, "10:30"), at(6), ASHA),)}, False),
        ({"steps": ((at(2, "11:20"), at(5)),)}, False),
        ({"steps": ((at(2, "11:20"), None),)}, False),
        ({"contacts": (at(3, "10:10"),)}, False),
        ({"promises": (Promise(at(5), at(6), ASHA),)}, True),
        # Bought the same evening: no next step was needed.
        ({"result": "paid", "result_at": at(2, "20:00")}, None),
    ],
)
def test_nothing_planned_after_a_talk(known: dict[str, Any], happened: bool | None) -> None:
    judged = look(calls=(call(2),), heard=(heard(),), **known)
    assert said(judged, "no_next_step") is happened


def test_without_an_agreed_step_it_is_the_talk_s_matter() -> None:
    judged = look(calls=(call(2),), heard=(heard(next_step=False, skills={"D18": 2}),))
    assert said(judged, "no_next_step") is None
    assert judged.primary == "skill_18"


def test_a_talk_nobody_heard_is_shown_and_never_in_money() -> None:
    judged = look(calls=(call(2),), now=at(5))
    assert said(judged, "no_next_step") is True
    assert "no_next_step" not in judged.first
    assert judged.primary is None


# ----- gone quiet -----------------------------------------------------------------------


def test_an_interested_lead_left_alone_for_days() -> None:
    quiet = look(calls=(call(2),), result="not_paid", result_at=at(20), lost_reason="price")
    finding = quiet.first["gone_quiet"]
    assert (finding.hit, finding.person, finding.at) == (True, ASHA, at(8, "11:05"))
    touched = look(calls=(call(2), call(7), call(12), call(17)), **CLOSED)
    assert said(touched, "gone_quiet") is False
    # Closed within the days it takes: it never had the chance to go quiet.
    assert said(look(calls=(call(2),), result="paid", result_at=at(8)), "gone_quiet") is None
    # Never reached and never warm: not an interested lead.
    assert said(look(calls=(call(2, answered=False),), **CLOSED), "gone_quiet") is None


def test_an_agreed_later_call_is_not_quiet() -> None:
    later = (Promise(at(2, "11:10"), at(16), ASHA),)
    judged = look(calls=(call(2), call(16)), promises=later, **CLOSED)
    assert said(judged, "gone_quiet") is None


@pytest.mark.parametrize("zone", [IST, UTC])
def test_a_call_agreed_for_the_last_day_there_is(zone: Any) -> None:
    def agreed(due: datetime) -> Judged:
        return look(calls=(call(2),), promises=(Promise(at(2, "11:10"), due, ASHA),), **CLOSED)

    judged = agreed(datetime(9999, 12, 31, 23, 45, tzinfo=zone))
    assert said(judged, "gone_quiet") is None
    # As with any other day after the lead was closed.
    later = agreed(at(29))
    assert (judged.found, judged.first, judged.primary) == (
        later.found,
        later.first,
        later.primary,
    )


def test_in_money_only_the_first_days_count() -> None:
    judged = look(calls=(call(2), call(6)), **CLOSED)
    assert said(judged, "gone_quiet") is True
    assert judged.first["gone_quiet"].hit is False


# ----- given up, closed too early -------------------------------------------------------


def test_given_up_before_the_company_s_own_number_of_tries() -> None:
    routine = Rules(hours=RULES.hours, routine_tries=3)
    unreached = {"result": "not_paid", "result_at": at(9), "lost_reason": "no_response"}
    tries = tuple(call(day, answered=False) for day in (2, 3, 4))
    early = look(routine, calls=tries[:2], **unreached)
    assert (early.found["routine_incomplete"].hit, early.found["routine_incomplete"].figure) == (
        True,
        2,
    )
    assert early.primary is None
    assert said(look(routine, calls=tries, **unreached), "routine_incomplete") is False
    # The buyer said no, or the company has no routine.
    declined = {**unreached, "lost_reason": "not_interested"}
    assert said(look(routine, calls=tries[:1], **declined), "routine_incomplete") is None
    assert said(look(calls=tries[:1], **unreached), "routine_incomplete") is None


def test_closed_without_a_word_with_the_buyer() -> None:
    assert said(look(calls=(call(2, answered=False),), **CLOSED), "rejected_early") is True
    assert said(look(calls=(call(2),), **CLOSED), "rejected_early") is False
    gone = {**CLOSED, "lost_reason": "no_response"}
    assert said(look(calls=(call(2, answered=False),), **gone), "rejected_early") is None
    # Both agreed on a next step, and the lead was closed the same day.
    same_day = {**CLOSED, "result_at": at(2, "18:00")}
    judged = look(calls=(call(2),), heard=(heard(),), **same_day)
    assert said(judged, "rejected_early") is True


# ----- closed, and back again -----------------------------------------------------------


def away(start: datetime, until: datetime) -> dict[str, Any]:
    return {"ended": (Ended(start, until, "not_paid", "not_interested"),)}


def test_nobody_waits_while_the_lead_is_closed() -> None:
    # Closed three minutes in, back nine days later and called ten minutes after that.
    closed = away(at(2, "11:03"), at(11, "11:00"))
    judged = look(calls=(call(11, "11:10"),), **closed)
    assert (said(judged, "late_first_call"), judged.found["late_first_call"].figure) == (False, 13)
    # Forty minutes after it: late, and only the minutes it was open count.
    judged = look(calls=(call(11, "11:40"),), **closed)
    late = judged.found["late_first_call"]
    assert (late.hit, late.at, late.figure) == (True, at(11, "11:40"), 43)
    # Never called: from the minute the time was over, all in all.
    never = look(now=at(12), **closed).found["never_called"]
    assert (never.hit, never.at) == (True, at(11, "11:17"))
    # Not given to anybody either, and nobody could have been late while it was closed.
    nobody = {"owners": ((CAME, None),)}
    judged = look(now=at(11, "11:06"), **nobody, **closed)
    assert said(judged, "unassigned") is None
    judged = look(now=at(11, "11:08"), **nobody, **closed)
    assert judged.found["unassigned"].at == at(11, "11:07")


def test_a_call_agreed_before_the_lead_was_closed_was_not_missed() -> None:
    promise = Promise(at(2, "11:10"), at(5), ASHA)
    known: dict[str, Any] = {"calls": (call(2), call(16)), "promises": (promise,)}
    assert said(look(**known), "missed_promise") is True
    assert said(look(**known, **away(at(4), at(15))), "missed_promise") is None
    # Closed only after the time had passed: missed all the same.
    assert said(look(**known, **away(at(6), at(15))), "missed_promise") is True
    # Agreed after it came back.
    later = {**known, "promises": (Promise(at(16, "11:10"), at(18), ASHA),)}
    assert said(look(**later, **away(at(4), at(15))), "missed_promise") is True


def test_a_talk_that_ended_in_a_close_needed_no_next_step() -> None:
    known: dict[str, Any] = {"calls": (call(2),)}
    assert said(look(**known), "no_next_step") is True
    assert said(look(**known, **away(at(2, "11:20"), at(20))), "no_next_step") is None
    # The next one, after it came back, did.
    again = {"calls": (call(2), call(20, "11:30"))}
    judged = look(**again, **away(at(2, "11:20"), at(20)))
    assert judged.found["no_next_step"].at == at(20, "11:30")


def test_the_quiet_days_begin_again_when_the_lead_is_back() -> None:
    known: dict[str, Any] = {"calls": (call(2),), "now": at(20)}
    assert look(**known).found["gone_quiet"].at == at(8, "11:05")
    judged = look(**known, **away(at(4), at(18)))
    assert said(judged, "gone_quiet") is None
    judged = look(**{**known, "now": at(26)}, **away(at(4), at(18)))
    quiet = judged.found["gone_quiet"]
    assert (quiet.hit, quiet.at, quiet.figure) == (True, at(24), 8)
    # Gone quiet before it was closed.
    judged = look(**known, **away(at(12), at(18)))
    assert judged.found["gone_quiet"].at == at(8, "11:05")


# ----- the talk itself ------------------------------------------------------------------


def test_a_skill_counts_from_the_first_call_that_asked_for_it() -> None:
    weak, middle, good = ({"D05": score} for score in (2, 3, 4))
    assert said(look(heard=(heard(skills=weak),)), "skill_05") is True
    assert said(look(heard=(heard(skills=good),)), "skill_05") is False
    assert said(look(heard=(heard(skills=middle),)), "skill_05") is None
    assert said(look(heard=(heard(),)), "skill_05") is None
    judged = look(heard=(heard(3, skills=weak), heard(2, skills=middle)))
    assert said(judged, "skill_05") is None
    first = first_call_with(judged.path, "skill_05")
    assert first == Finding(False, ASHA, at(2, "11:05"), 3, judged.path.heard[1])


def test_the_weakest_skill_is_the_cause_and_tone_never_is() -> None:
    skills = {"D03": 1, "D05": 2, "D09": 1, "D17": 1}
    planned = {"steps": ((at(2, "11:20"), at(5)),)}
    judged = look(calls=(call(2),), heard=(heard(skills=skills),), now=at(5), **planned)
    assert judged.primary == "skill_09"
    tone = look(calls=(call(2),), heard=(heard(skills={"D03": 1}),), now=at(5), **planned)
    assert said(tone, "skill_03") is True
    assert tone.primary is None


@pytest.mark.parametrize(
    ("resolved", "next_step", "score", "seller", "business"),
    [
        (True, False, None, False, False),
        (False, False, None, True, None),
        (False, True, None, False, True),
        (False, False, 4, False, True),
        (False, True, 2, True, None),
        (True, False, 1, False, False),
    ],
)
def test_what_a_buyer_holds_against_it(
    resolved: bool,
    next_step: bool,
    score: int | None,
    seller: bool,
    business: bool | None,
) -> None:
    """Left open: the salesperson's. Handled and still standing: the business's."""
    skills = {} if score is None else {"D16": score}
    concern = Concern("budget", resolved, "In parts?", 1000, 2000)
    judged = look(heard=(heard(concerns=(concern,), next_step=next_step, skills=skills),))
    assert said(judged, "objection_budget") is seller
    assert said(judged, "payment_options") is business
    if business:
        assert judged.found["payment_options"].person is None
    assert judged.found["objection_budget"].concern == concern


def test_a_concern_is_judged_in_the_call_it_first_came_up() -> None:
    open_, solved = Concern("trust", False), Concern("trust", True)
    judged = look(
        heard=(heard(2, concerns=(open_,), next_step=False), heard(5, concerns=(solved,)))
    )
    assert said(judged, "objection_trust") is True
    # For the business the last word counts: it was solved.
    assert said(judged, "proof") is False


def test_one_lead_counts_under_the_first_thing_that_went_wrong() -> None:
    judged = look(
        calls=(call(3),),
        promises=(Promise(at(3, "11:10"), at(5), ASHA),),
        heard=(Heard(at(3, "11:05"), ASHA, None, {"D05": 1}, (Concern("price", False),), False),),
        **CLOSED,
    )
    happened = {reason for reason, finding in judged.found.items() if finding.hit}
    assert {"late_first_call", "missed_promise", "objection_price", "skill_05"} <= happened
    assert judged.primary == "late_first_call"


def test_the_order_of_a_lead_s_facts_changes_nothing() -> None:
    calls = (call(2), call(5, answered=False), call(9), call(15))
    known: dict[str, Any] = {
        "promises": (Promise(at(2, "11:10"), at(5), ASHA), Promise(at(9), at(13), ASHA)),
        "heard": (heard(2, skills={"D05": 2}), heard(9, skills={"D05": 5, "D09": 1})),
        **CLOSED,
    }
    one = look(calls=calls, **known)
    other = look(calls=calls[::-1], **{**known, "promises": known["promises"][::-1]})
    assert one.found == other.found
    assert one.primary == other.primary
