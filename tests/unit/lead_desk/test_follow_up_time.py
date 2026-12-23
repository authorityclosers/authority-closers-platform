"""A follow-up time a person picks: still ahead, and within the next year, wherever it is
picked. Made-up times only."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.lead_desk.contracts import BulkLeads
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.journey import model
from ac_platform.lead_desk.store import LeadDesk, Viewer

NOW = datetime(2026, 12, 23, 6, 30, tzinfo=UTC)


def desk() -> LeadDesk:
    viewer = Viewer(person_id=uuid4(), tenant_id=uuid4(), role="member", name="Fictional Seller")
    return LeadDesk(SimpleNamespace(), viewer, now=NOW)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "ahead",
    (timedelta(minutes=-5), timedelta(0), timedelta(days=1), timedelta(days=366)),
)
def test_a_time_within_the_next_year_is_taken(ahead: timedelta) -> None:
    desk()._check_follow_up(NOW + ahead)


def test_no_time_is_fine() -> None:
    desk()._check_follow_up(None)


@pytest.mark.parametrize(
    "at",
    (
        NOW - timedelta(minutes=6),
        NOW + timedelta(days=366, seconds=1),
        datetime(9999, 12, 31, 23, 59, tzinfo=UTC),
    ),
)
def test_a_time_gone_by_or_past_the_next_year_is_refused_in_plain_words(at: datetime) -> None:
    with pytest.raises(DeskError) as refused:
        desk()._check_follow_up(at)
    assert refused.value.status == 422
    assert str(refused.value) == "Pick a follow-up time in the next year that's still ahead."


@pytest.mark.parametrize(
    ("ahead", "moved"), ((timedelta(days=2), 2), (timedelta(days=400), 0), (timedelta(days=-1), 0))
)
@pytest.mark.asyncio
async def test_many_leads_moved_at_once_take_the_same_times(
    monkeypatch: pytest.MonkeyPatch, ahead: timedelta, moved: int
) -> None:
    """One time given for all of them: a time out of reach moves none, and says why."""
    many = desk()
    many.viewer = Viewer(
        person_id=many.viewer.person_id,
        tenant_id=many.viewer.tenant_id,
        role="owner",
        name="Fictional Owner",
    )
    stage = SimpleNamespace(key="visit", label="Site visit", kind="active", archived=False)
    journey = SimpleNamespace(stage_for=lambda key: stage, resolve=lambda stage, step: None)
    given: list[datetime] = []

    async def nothing(*args: Any, **more: Any) -> None:
        return None

    async def a_lead(lead_id: Any, *, lock: bool) -> Any:
        return SimpleNamespace(id=lead_id, stage="new", step=None, pipeline=None)

    async def the_stages(*args: Any) -> Any:
        return journey

    def move(*args: Any, next_action_at: datetime, **more: Any) -> None:
        given.append(next_action_at)

    many.db = SimpleNamespace(flush=nothing)  # type: ignore[assignment]
    monkeypatch.setattr(many, "hold", nothing)
    monkeypatch.setattr(many, "_command_seen", nothing)
    monkeypatch.setattr(many, "_lead", a_lead)
    monkeypatch.setattr(many, "_labels", the_stages)
    monkeypatch.setattr(many, "to_stage", move)
    monkeypatch.setattr(model, "pipeline_of", lambda lead: "main")

    result = await many.bulk(
        BulkLeads.model_construct(
            command_id=uuid4(),
            lead_ids=(uuid4(), uuid4()),
            action="stage",
            person_id=None,
            step="visit",
            pipeline=None,
            outcome_reason=None,
            reason_note=None,
            next_action_at=NOW + ahead,
        )
    )

    assert (result.done, len(given)) == (moved, moved)
    assert ("2 not moved: Pick a follow-up time in the next year" in result.words) is (moved == 0)
