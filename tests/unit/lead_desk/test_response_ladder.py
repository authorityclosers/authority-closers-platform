"""Ladder rules: thresholds, business-time pauses and answered-call evidence."""

from datetime import UTC, datetime, time, timedelta
from uuid import uuid4

import pytest
from pydantic import ValidationError

from ac_platform.lead_desk.hours import WorkHours
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.response_ladder import PRESETS, Settings, clock_state, summarize

NOW = datetime(2026, 12, 7, 6, 0, tzinfo=UTC)  # Monday, 11:30 India


def test_presets_and_strict_ordering() -> None:
    assert PRESETS == {"Fast": (5, 10, 15), "Standard": (15, 30, 60), "Relaxed": (30, 60, 120)}
    for key, value in [
        ("manager_minutes", 4),
        ("final_minutes", 9),
        ("agent_minutes", True),
        ("agent_minutes", 121),
    ]:
        with pytest.raises(ValidationError):
            Settings(**{key: value})
    with pytest.raises(ValidationError):
        Settings(on=True, mode="pool")


def test_clock_pauses_at_nights_weekends_and_breaks() -> None:
    work = WorkHours((0, 1, 2, 3, 4), time(9), time(18), False, ((time(13), time(14)),))
    assert clock_state(work, NOW) == (False, NOW.replace(hour=7, minute=30))
    assert clock_state(work, NOW.replace(hour=8)) == (True, NOW.replace(hour=8, minute=30))
    assert clock_state(work, NOW.replace(hour=15))[0]
    assert clock_state(work, NOW - timedelta(days=1))[0]
    assert clock_state(None, NOW) == (False, None)


@pytest.mark.parametrize(
    "kind,data,stops",
    [
        ("call", {"via": "phone", "connected": True}, True),
        ("call", {"via": "phone", "connected": False}, False),
        ("call", {"via": "button", "connected": True}, False),
        ("message", {"channel": "whatsapp"}, False),
        ("result", {"to_kind": "follow_up"}, True),
        ("stage", {"to_kind": "interested"}, True),
    ],
)
def test_only_answered_mobile_call_or_leaving_new_stops_clock(
    kind: str, data: dict, stops: bool
) -> None:
    lead = Lead(id=uuid4(), stage="new", source="webhook", pipeline="live", created_at=NOW)
    event = LeadEvent(id=uuid4(), kind=kind, data=data, created_at=NOW + timedelta(minutes=2))
    signal = summarize(lead, [event], {"response_ladder": {"on": True}}, NOW + timedelta(minutes=3))
    assert (signal.sla is None) is stops


def test_repeat_count_source_history_and_reopened_cycle() -> None:
    lead = Lead(id=uuid4(), stage="new", source="webhook", pipeline="live", created_at=NOW)
    events = [
        LeadEvent(
            id=uuid4(),
            kind="repeat",
            data={"source": "meta", "source_label": "Fictional ad", "reopened": True},
            created_at=NOW + timedelta(minutes=5),
        ),
        LeadEvent(
            id=uuid4(), kind="repeat", data={"source": "csv"}, created_at=NOW + timedelta(minutes=6)
        ),
    ]
    summary = summarize(lead, events, {"response_ladder": {"on": True}}, NOW + timedelta(minutes=7))
    assert summary.re_enquiry_count == 1
    assert summary.latest_source == "Fictional ad"
    assert summary.sla is not None and summary.sla.elapsed_minutes == 2


def test_badges_exclude_old_leads_until_a_new_inbound_cycle() -> None:
    lead = Lead(id=uuid4(), stage="new", source="webhook", pipeline="live", created_at=NOW)
    config = {
        "response_ladder": {"on": True, "enabled_at": (NOW + timedelta(minutes=1)).isoformat()}
    }
    assert summarize(lead, [], config, NOW + timedelta(minutes=3)).sla is None
    repeat = LeadEvent(
        id=uuid4(),
        kind="repeat",
        data={"source": "webhook", "reopened": True},
        created_at=NOW + timedelta(minutes=2),
    )
    signal = summarize(lead, [repeat], config, NOW + timedelta(minutes=3)).sla
    assert signal is not None and signal.elapsed_minutes == 1
