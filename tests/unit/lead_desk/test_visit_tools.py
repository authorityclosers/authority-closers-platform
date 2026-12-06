"""Calendar interoperates with UTF-8, folding and timezone boundaries."""

from datetime import UTC, datetime
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from ac_platform.lead_desk.models import LeadMeeting
from ac_platform.lead_desk.visit_tools import calendar, window


def test_calendar_utc_uid_escaping_folding_and_google_link() -> None:
    row = LeadMeeting(
        id=uuid4(),
        revision=3,
        status="scheduled",
        starts_at=datetime(2026, 12, 8, 9, 30, tzinfo=UTC),
        duration_minutes=45,
        mode="in_person",
        location="Fictional office; Block A, Pune",
        agenda="Feedback\r\nBEGIN:INJECTED " + "मराठी" * 50,
        link=None,
    )
    result = calendar(row, "Fictional Priya", datetime(2026, 12, 6, tzinfo=UTC))
    lines = result["ics"].split("\r\n")
    assert all(len(line.encode("utf-8")) <= 75 for line in lines)
    unfolded = result["ics"].replace("\r\n ", "")
    assert "DTSTART:20261208T093000Z\r\nDTEND:20261208T101500Z" in unfolded
    assert f"UID:{row.id}@salesxray.in" in unfolded
    assert "SEQUENCE:3" in unfolded
    assert "LOCATION:Fictional office\\; Block A\\, Pune" in unfolded
    assert "Feedback\\nBEGIN:INJECTED" in unfolded
    assert "\r\nBEGIN:INJECTED" not in unfolded
    params = parse_qs(urlsplit(result["google_url"]).query)
    assert params["dates"] == ["20261208T093000Z/20261208T101500Z"]
    assert params["location"] == [row.location]
    assert params["text"] == ["Visit with Fictional Priya"]
    row.status = "cancelled"
    assert "STATUS:CANCELLED" in calendar(row, "Fictional Priya", row.starts_at)["ics"]


def test_calendar_months_follow_india_and_year_boundary() -> None:
    now = datetime(2026, 12, 31, 20, 0, tzinfo=UTC)  # 1 Jan locally
    start, end = window(now, "this_month")
    assert start == datetime(2026, 12, 31, 18, 30, tzinfo=UTC) and end == now
    start, end = window(now, "last_month")
    assert start == datetime(2026, 11, 30, 18, 30, tzinfo=UTC)
    assert end == datetime(2026, 12, 31, 18, 30, tzinfo=UTC)
    assert (now - window(now, "7")[0]).days == 7


def test_outcome_label_preserves_all_accepted_feedback() -> None:
    from types import SimpleNamespace
    from typing import Any, cast

    from ac_platform.lead_desk.meetings import close
    from ac_platform.lead_desk.models import Lead
    from ac_platform.lead_desk.store import LeadDesk

    events: list[dict[str, Any]] = []
    now = datetime(2026, 12, 6, tzinfo=UTC)
    desk = SimpleNamespace(
        now=now,
        viewer=SimpleNamespace(person_id=uuid4()),
        _event=lambda lead, kind, data, **kwargs: events.append(data),
    )
    row = LeadMeeting(id=uuid4(), revision=1, mode="in_person", starts_at=now)
    feedback = "F" * 1000
    close(cast(LeadDesk, desk), Lead(id=uuid4()), row, "done", note=feedback, outcome="needs_time")
    assert row.outcome_note == "Needs time: " + feedback
    assert events[0]["note"] == row.outcome_note
    assert events[0]["outcome"] == "needs_time"
