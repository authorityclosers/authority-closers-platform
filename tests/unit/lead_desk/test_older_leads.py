"""Older leads are a query over ordinary leads and their repeat events."""

from collections.abc import Iterator, Sequence
from datetime import UTC, datetime, timedelta
from sqlite3 import Connection
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, Mock
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import Table, create_engine, event, insert, select

from ac_platform.admin_actions import REGISTRY, workspaces
from ac_platform.admin_actions.core import Caller, Ctx
from ac_platform.lead_desk import older_leads
from ac_platform.lead_desk.contracts import LeadPage, LeadRow
from ac_platform.lead_desk.models import Lead, LeadEvent

NOW = datetime(2026, 12, 10, 12, tzinfo=UTC)
OLD = NOW - timedelta(days=70)


@pytest.fixture
def rows() -> Iterator[SimpleNamespace]:
    db = create_engine("sqlite://")

    @event.listens_for(db, "connect")
    def greatest(connection: Connection, _: Any) -> None:
        connection.create_function(
            "greatest", -1, lambda *values: max(value for value in values if value is not None)
        )

    with db.begin() as conn:
        cast(Table, Lead.__table__).create(conn)
        cast(Table, LeadEvent.__table__).create(conn)
        org = uuid4()

        def add(**changes: Any) -> UUID:
            lead = uuid4()
            conn.execute(
                insert(Lead).values(
                    **{
                        "id": lead,
                        "tenant_id": org,
                        "revision": 7,
                        "source": "manual",
                        "payload": {},
                        "name": "Example",
                        "stage": "new",
                        "attempts": 0,
                        "calls": 0,
                        "repeats": 0,
                        "test_data": False,
                        "created_at": OLD,
                        "updated_at": NOW,
                        "pipeline": None,
                        **changes,
                    }
                )
            )
            return lead

        def repeat(lead: UUID, at: datetime) -> None:
            conn.execute(
                insert(LeadEvent).values(
                    id=uuid4(),
                    tenant_id=org,
                    lead_id=lead,
                    kind="repeat",
                    data={},
                    created_at=at,
                )
            )

        def get(days: older_leads.OlderDays | None = 30) -> Sequence[UUID]:
            return conn.scalars(
                select(Lead.id)
                .where(Lead.tenant_id == org, older_leads.predicate(NOW, days))
                .order_by(older_leads.last_touched(), Lead.id)
            ).all()

        yield SimpleNamespace(add=add, repeat=repeat, get=get, conn=conn)


@pytest.mark.parametrize(
    "excluded",
    [
        {"stage": "won"},
        {"stage": "lost"},
        {"stage": "junk"},
        {"test_data": True},
        {"name": "<test lead: example>"},
        {"pipeline": "history"},
        {"archived_at": OLD},
        {"binned_at": OLD},
        {"merged_at": OLD},
        {"merged_into_id": uuid4()},
        {"created_at": NOW},
        {"received_at": NOW},
        {"last_contact_at": NOW},
        {"stage_at": NOW},
        {"owner_person_id": uuid4(), "assigned_at": NOW},
        {"next_action_at": NOW},
        {"next_action_at": NOW + timedelta(days=3)},
        {"created_at": NOW - timedelta(days=30)},
    ],
)
def test_old_requires_open_lead_and_no_recent_activity(
    rows: SimpleNamespace, excluded: dict[str, Any]
) -> None:
    rows.add(**excluded)
    expected = rows.add()
    assert rows.get() == [expected]


def test_latest_repeat_sort_and_never_keep_leads_unchanged(rows: SimpleNamespace) -> None:
    repeat = rows.add()
    inactive = rows.add(next_action_at=NOW - timedelta(minutes=1))
    imported = rows.add(received_at=OLD - timedelta(days=1), created_at=NOW, pipeline="cold")
    rows.repeat(repeat, NOW - timedelta(days=45))
    assert rows.get() == [imported, inactive, repeat]
    assert rows.get(60) == [imported, inactive]
    assert rows.get(90) == []
    assert rows.get(None) == []
    rows.repeat(repeat, NOW)
    assert rows.get() == [imported, inactive]
    for revision, updated in rows.conn.execute(select(Lead.revision, Lead.updated_at)):
        assert revision == 7
        assert updated.replace(tzinfo=UTC) == NOW


def test_age_filters_use_the_same_activity_date_as_the_older_rule(rows: SimpleNamespace) -> None:
    eleven_weeks = rows.add(
        last_contact_at=NOW - timedelta(days=77), created_at=NOW - timedelta(days=100)
    )
    two_months = rows.add(created_at=NOW - timedelta(days=60))
    repeat = rows.add(created_at=NOW - timedelta(days=100))
    rows.repeat(repeat, NOW - timedelta(days=20))
    assert rows.get() == [eleven_weeks, two_months]
    for band, expected in (("30-60", [two_months]), ("60-90", [eleven_weeks])):
        at = older_leads.last_touched()
        assert (
            rows.conn.scalars(
                select(Lead.id).where(
                    older_leads.predicate(NOW, 30),
                    older_leads.age_band(NOW, cast(older_leads.AgeBand, band), at),
                )
            ).all()
            == expected
        )


@pytest.mark.parametrize("days", [14, 30, 60, 90, None])
def test_workspace_setting_accepts_each_choice(days: older_leads.OlderDays | None) -> None:
    assert older_leads.days({older_leads.KEY: days}) == days


def test_default_setting_and_old_json_shape() -> None:
    assert older_leads.days({}) == 30
    assert older_leads.days({older_leads.KEY: "60"}) == 30
    page = LeadPage(leads=(), total=0, next_offset=None)
    assert page.model_dump_json(by_alias=True) == (
        '{"schema":"lead-desk/1","leads":[],"total":0,"next_offset":null,'
        '"stage_counts":{},"step_counts":{},"owner_counts":{},"view_counts":{}}'
    )
    assert page.model_copy(update={"older": 0}).model_dump()["older"] == 0
    row = LeadRow(
        lead_id=uuid4(),
        revision=1,
        name="Example",
        company=None,
        city=None,
        language=None,
        interest=None,
        phone_last4=None,
        stage="new",
        stage_label="New",
        source="manual",
        source_label="Manual",
        owner_person_id=None,
        owner_name=None,
        why="New",
        why_kind="new",
        next_action_at=None,
        created_at=OLD,
        attempts=0,
        calls=0,
        last_result=None,
        last_result_label=None,
        test_data=False,
    )
    assert {"last_activity_at", "last_activity_kind", "owner_left"}.isdisjoint(row.model_dump())


@pytest.mark.parametrize("owner_kind", ["active", "left", "none"])
async def test_bring_back_requires_explicit_pick_only_if_owner_is_missing(owner_kind: str) -> None:
    from ac_platform.lead_desk.contracts import BringBack
    from ac_platform.lead_desk.errors import DeskError
    from ac_platform.lead_desk.store import LeadDesk, Viewer

    viewer = Viewer(uuid4(), uuid4(), "admin", "Example")
    owner = None if owner_kind == "none" else uuid4()
    lead = Lead(id=uuid4(), owner_person_id=owner, revision=2)
    db = Mock(scalar=AsyncMock(return_value=lead.id))
    desk: Any = LeadDesk(db, viewer, now=NOW)
    desk._lead = AsyncMock(return_value=lead)
    desk._command_seen = AsyncMock(return_value=None)
    desk._on_team = AsyncMock(return_value=owner_kind == "active")
    desk.older_predicate = AsyncMock(return_value=older_leads.predicate(NOW, 30))
    desk._require_seller = AsyncMock()
    desk._set_owner = AsyncMock()
    desk._set_follow_up = AsyncMock()

    command = BringBack(command_id=uuid4(), expected_revision=2)
    if owner_kind != "active":
        with pytest.raises(DeskError, match="Choose who should call"):
            await desk.bring_back(lead.id, command)
        desk._set_follow_up.assert_not_awaited()
        desk._set_owner.assert_not_awaited()
        person = uuid4()
        desk.viewer = Viewer(viewer.person_id, viewer.tenant_id, "manager", viewer.name)
        with pytest.raises(DeskError, match="Only owners and admins"):
            await desk.bring_back(lead.id, command.model_copy(update={"person_id": person}))
        desk._set_owner.assert_not_awaited()
        desk.viewer = viewer
        command = command.model_copy(update={"person_id": person})
        await desk.bring_back(lead.id, command)
        desk._require_seller.assert_awaited_once_with(person)
        assert desk._set_owner.await_args.args[:2] == (lead, person)
    else:
        await desk.bring_back(lead.id, command)
        desk._set_owner.assert_not_awaited()
        desk._require_seller.assert_not_awaited()
    desk._set_follow_up.assert_awaited_once_with(
        lead, desk._day_start() + timedelta(days=1, microseconds=-1), command.command_id
    )


async def test_older_after_action_restores_never(monkeypatch: pytest.MonkeyPatch) -> None:
    item = REGISTRY["org.set_older_after"]
    assert item.writes and item.tier == "org_admin" and item.org_scope == "org:manage"

    class OlderDesk:
        async def set_older_after(self, days: int) -> None:
            assert days == 60

    monkeypatch.setattr(workspaces, "desk", lambda ctx: OlderDesk())
    ctx = Ctx(
        db=Mock(),
        caller=Caller(person_id=uuid4(), tier="operator", channel="cli"),
        tenant_id=uuid4(),
        settings=None,
        apply=True,
        command_id=uuid4(),
        reason="Fictional test",
    )
    data = workspaces.OlderAfterInput(older_after_days=60)
    outcome = await workspaces.org_set_older_after(ctx, data)
    assert outcome.before == {"older_after_days": None}
    assert outcome.after == {"older_after_days": 60}
    assert outcome.undo == {
        "action": "org.set_older_after",
        "input": {"tenant_id": str(ctx.tenant_id), "older_after_days": None},
    }
    for bad in (0, 7, "30", True):
        with pytest.raises(ValidationError):
            item.input.model_validate({"older_after_days": bad})
