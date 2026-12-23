"""The leakage report's settings: the company's own rules, its days off, and what a save
leaves alone. Made-up numbers only."""

from __future__ import annotations

from datetime import date, time

import pytest
from pydantic import ValidationError

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk.contracts import WorkHoursCommand
from ac_platform.lead_desk.leakage import settings
from ac_platform.lead_desk.leakage.contracts import LeakageSettingsCommand

HOURS = {"days": [0, 1, 2, 3, 4], "start": "10:00", "end": "18:00", "pause_leads": True}


def command(**given: object) -> LeakageSettingsCommand:
    return LeakageSettingsCommand.model_validate({"expected_revision": 0, **given})


def test_a_company_that_set_nothing_is_judged_by_the_usual_rules() -> None:
    rules = settings.rules_of({})
    assert (rules.window_days, rules.grace_minutes, rules.quiet_days) == (45, 60, 7)
    assert rules.routine_tries is None and rules.typical_deal is None
    assert rules.first_call_minutes == 15 and not rules.first_call_set
    assert not rules.hours_set
    assert (rules.hours.days, rules.hours.start) == ((0, 1, 2, 3, 4, 5), time(9, 30))


def test_its_own_rules_win_and_come_from_where_they_are_set() -> None:
    rules = settings.rules_of(
        {
            "work_hours": {**HOURS, "days_off": ["2026-12-25"]},
            "sla": {"on": True, "minutes": 30},
            "revenue": {"typical_deal": 40_000, "sellers_set_own": True},
            "leakage": {"outcome_days": 30, "grace_minutes": 90, "quiet_days": 5},
        },
        cut=True,
    )
    assert rules.hours_set and rules.hours.days_off == (date(2026, 12, 25),)
    assert (rules.first_call_minutes, rules.first_call_set) == (30, True)
    assert (rules.window_days, rules.grace_minutes, rules.quiet_days) == (30, 90, 5)
    assert rules.typical_deal == 40_000 and rules.cut


def test_the_first_response_ladder_names_the_first_call_time() -> None:
    rules = settings.rules_of({"response_ladder": {"on": True, "manager_minutes": 20}})
    assert (rules.first_call_minutes, rules.first_call_set) == (20, True)


@pytest.mark.parametrize(
    "kept",
    (
        "no",
        {"outcome_days": 44, "grace_minutes": 5, "quiet_days": 900, "routine_tries": -1},
        {"outcome_days": "30", "grace_minutes": None, "quiet_days": True, "days_off": "today"},
    ),
)
def test_what_nobody_could_have_picked_reads_as_not_set(kept: object) -> None:
    assert settings.read({"leakage": kept}) == settings.Kept()


def test_a_save_changes_only_what_was_sent() -> None:
    before = {
        "auto_reassign": True,
        "revenue": {"typical_deal": 25_000, "sellers_set_own": True},
        "leakage": {"outcome_days": 60, "routine_tries": 5},
    }
    after = settings.changed(before, command(quiet_days=10))
    assert after == {
        **before,
        "leakage": {"outcome_days": 60, "routine_tries": 5, "quiet_days": 10},
    }
    assert before["leakage"] == {"outcome_days": 60, "routine_tries": 5}


def test_nought_clears_the_routine_and_the_usual_sale() -> None:
    after = settings.changed(
        {
            "revenue": {"typical_deal": 25_000, "sellers_set_own": True},
            "leakage": {"routine_tries": 5},
        },
        command(routine_tries=0, typical_deal=0),
    )
    rules = settings.rules_of(after)
    assert rules.routine_tries is None and rules.typical_deal is None
    assert after["revenue"]["sellers_set_own"] is True


def test_days_off_go_with_the_work_hours_and_nothing_else_there_changes() -> None:
    before = {"work_hours": {**HOURS, "breaks": [{"start": "13:00", "end": "14:00"}]}}
    after = settings.changed(before, command(days_off=("2027-01-26", "2026-12-25", "2026-12-25")))
    hours = work_hours.parse(after)
    assert hours is not None
    assert hours.days_off == (date(2026, 12, 25), date(2027, 1, 26))
    assert hours.breaks == ((time(13), time(14)),) and hours.pause_leads
    assert "days_off" not in after["leakage"]


def test_days_off_wait_for_work_hours_that_are_not_set_yet() -> None:
    after = settings.changed({}, command(days_off=("2026-12-25",)))
    rules = settings.rules_of(after)
    assert not rules.hours_set and rules.hours.days_off == (date(2026, 12, 25),)
    assert work_hours.parse(after) is None


REPUBLIC_DAY, CHRISTMAS, DIWALI = date(2027, 1, 26), date(2026, 12, 25), date(2027, 10, 29)


def with_hours(*days_off: date, **kept: object) -> dict[str, object]:
    hours = {**HOURS, "days_off": [day.isoformat() for day in days_off]}
    return {"work_hours": hours, "leakage": kept}


def cleared(before: dict[str, object], sent: tuple[date, ...] | None = None) -> dict[str, object]:
    """The settings after the work hours are cleared, as the desk saves them."""
    off = settings.days_off_after(before, sent, hours=False)
    return settings.keep_days_off({**before, "work_hours": None}, off)


def test_clearing_the_work_hours_keeps_the_days_off_and_setting_them_brings_them_back() -> None:
    # An older list from before the work hours were first set is still there.
    after = cleared(with_hours(CHRISTMAS, REPUBLIC_DAY, quiet_days=5, days_off=["2026-10-02"]))
    assert after["leakage"] == {"quiet_days": 5, "days_off": ["2026-12-25", "2027-01-26"]}
    rules = settings.rules_of(after)
    assert not rules.hours_set and rules.hours.days_off == (CHRISTMAS, REPUBLIC_DAY)
    # Cleared once more, or set by an app that sends none: the same list.
    assert cleared(after) == after
    assert settings.days_off_after(after, None, hours=True) == (CHRISTMAS, REPUBLIC_DAY)


def test_a_day_off_that_was_removed_does_not_come_back() -> None:
    before = with_hours(CHRISTMAS, REPUBLIC_DAY, days_off=["2026-12-25", "2027-01-26"])
    # Removed in the same save that clears the hours.
    after = cleared(before, (REPUBLIC_DAY,))
    assert settings.days_off_after(after, None, hours=True) == (REPUBLIC_DAY,)
    assert settings.days_off_after(cleared(before, ()), None, hours=True) == ()
    # Removed while the hours were set: the older list has no say.
    fewer = with_hours(CHRISTMAS, days_off=["2026-12-25", "2027-01-26"])
    assert settings.days_off_after(cleared(fewer), None, hours=True) == (CHRISTMAS,)
    # Removed in the report's own settings while there are no hours.
    alone = settings.changed(cleared(before), command(days_off=("2026-12-25",)))
    assert settings.days_off_after(alone, None, hours=True) == (CHRISTMAS,)


def test_days_off_kept_for_the_report_join_the_first_work_hours() -> None:
    waiting = {"leakage": {"days_off": ["2026-12-25", "2027-01-26"]}}
    joined = settings.days_off_after(waiting, (DIWALI, CHRISTMAS), hours=True)
    assert joined == (CHRISTMAS, REPUBLIC_DAY, DIWALI)
    # From then on the list sent is the whole list.
    assert settings.days_off_after(with_hours(*joined), (DIWALI,), hours=True) == (DIWALI,)
    assert settings.days_off_after(with_hours(*joined), (), hours=True) == ()


def test_a_company_without_days_off_keeps_its_settings_to_the_letter() -> None:
    for config in ({"auto_reassign": True}, {"leakage": {"quiet_days": 5}}, {"leakage": None}):
        assert cleared({**config, "work_hours": HOURS}) == {**config, "work_hours": None}
        assert settings.days_off_after({**config, "work_hours": None}, None, hours=True) == ()


@pytest.mark.parametrize(
    "given",
    (
        {"outcome_days": 44},
        {"grace_minutes": 5},
        {"quiet_days": 1},
        {"routine_tries": 21},
        {"typical_deal": -1},
        {"days_off": ["2026-01-01"] * 61},
    ),
)
def test_what_the_report_cannot_count_with_is_refused(given: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        command(**given)


def test_a_phone_that_does_not_know_days_off_leaves_them_out() -> None:
    sent = WorkHoursCommand.model_validate({"expected_revision": 3, "days": [0]})
    assert sent.days_off is None
    assert WorkHoursCommand.model_validate(
        {"expected_revision": 3, "days": [0], "days_off": ["2026-12-25"]}
    ).days_off == (date(2026, 12, 25),)
