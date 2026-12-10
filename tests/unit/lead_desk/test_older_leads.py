"""Older leads are a query over ordinary leads and their repeat events."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, event, insert, select

from ac_platform.lead_desk import older_leads
from ac_platform.lead_desk.contracts import LeadPage, LeadRow
from ac_platform.lead_desk.models import Lead, LeadEvent

NOW = datetime(2026, 12, 10, 12, tzinfo=UTC)
OLD = NOW - timedelta(days=70)


@pytest.fixture
def rows():
    db = create_engine("sqlite://")

    @event.listens_for(db, "connect")
    def greatest(connection, _):
        connection.create_function(
            "greatest", -1, lambda *values: max(value for value in values if value is not None)
        )

    with db.begin() as conn:
        Lead.__table__.create(conn)
        LeadEvent.__table__.create(conn)
        org = uuid4()

        def add(**changes):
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

        def repeat(lead, at):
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

        def get(days=30):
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
def test_old_requires_open_lead_and_no_recent_activity(rows, excluded):
    rows.add(**excluded)
    expected = rows.add()
    assert rows.get() == [expected]


def test_latest_repeat_sort_and_never_keep_leads_unchanged(rows):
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


@pytest.mark.parametrize("days", [14, 30, 60, 90, None])
def test_workspace_setting_accepts_each_choice(days):
    assert older_leads.days({older_leads.KEY: days}) == days


def test_default_setting_and_old_json_shape():
    assert older_leads.days({}) == 30
    assert older_leads.days({older_leads.KEY: "60"}) == 30
    page = LeadPage(leads=(), total=0, next_offset=None)
    assert page.model_dump_json(by_alias=True) == (
        '{"schema":"lead-desk/1","leads":[],"total":0,"next_offset":null,'
        '"stage_counts":{},"step_counts":{},"owner_counts":{},"view_counts":{}}'
    )
    assert page.model_copy(update={"older": 0}).model_dump()["older"] == 0
    row = LeadRow.model_construct()
    assert {"last_activity_at", "last_activity_kind", "owner_left"}.isdisjoint(row.model_dump())
