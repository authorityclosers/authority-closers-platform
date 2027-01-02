"""Only anonymous, in-memory fixtures exercise the workspace inventory."""

import json
from uuid import uuid4

import pytest
from sqlalchemy import Column, MetaData, String, Table, create_engine, text

from ac_platform.db.models import model_metadata
from scripts.ops.company_workspace_counts import counts, report


@pytest.fixture
def inventory():
    # Use the real column names, with no deployment credentials or customer data.
    schema = MetaData()
    for source in model_metadata().tables.values():
        Table(source.name, schema, *(Column(c.name, String) for c in source.columns))
    engine = create_engine("sqlite://")
    public, operations, team, second, unknown, a, b, c = (uuid4() for _ in range(8))
    with engine.begin() as db:
        schema.create_all(db)
        db.execute(
            text("INSERT INTO tenants (id, status) VALUES (:id, 'active')"),
            [{"id": str(key)} for key in (public, operations, team, second, unknown)],
        )
        db.execute(
            text("INSERT INTO persons (id, status) VALUES (:id, 'active')"),
            [{"id": str(key)} for key in (a, b, c)],
        )
        db.execute(
            text("INSERT INTO organisations (tenant_id) VALUES (:id)"),
            [{"id": str(key)} for key in (team, second)],
        )
        db.execute(
            text(
                "INSERT INTO memberships (tenant_id, person_id, role, status) "
                "VALUES (:team, :person, 'member', :status)"
            ),
            [
                {"team": str(key), "person": str(person), "status": status}
                for key, person, status in [
                    (team, a, "inactive"),
                    (team, b, "active"),
                    (team, c, "active"),
                    (second, c, "active"),
                    (public, a, "active"),
                ]
            ],
        )
        yield db, public, operations, unknown, a, b
    engine.dispose()


def test_counts_are_disjoint_and_no_person_is_counted_twice(inventory, capsys):
    db, public, operations, _, a, _ = inventory
    for table in ("practice_attempts", "sales_xray_ask_dipak_conversations"):
        db.execute(
            text(f"INSERT INTO {table} (tenant_id, person_id) VALUES (:t, :p)"),  # noqa: S608
            {"t": str(public), "p": str(a)},
        )
    db.exec_driver_sql("PRAGMA query_only=ON")
    summary = counts(db, public, operations)
    assert report(summary) == 0
    output = json.loads(capsys.readouterr().out)
    assert all(type(n) is int for n in output.values())
    assert output == {
        "company_workspaces": 2,
        "operations_workspaces": 1,
        "personal_workspaces": 1,
        "other_workspaces": 1,
        "active_people_without_company": 1,
        "active_people_with_one_company": 1,
        "active_people_with_several_companies": 1,
        "people_with_personal_data": 1,
        "reserved_organisations": 0,
        "active_unregistered_with_activity": 0,
        "reserved_with_activity": 0,
        "other_with_activity": 0,
    }


@pytest.mark.parametrize(
    "reason", ["public", "operations", "leads", "calls", "team", "reserved_call"]
)
def test_review_required_without_identifiers(inventory, capsys, reason):
    db, public, operations, unknown, a, b = inventory
    if reason in ("public", "operations"):
        db.execute(
            text("INSERT INTO organisations (tenant_id) VALUES (:t)"),
            {"t": str(public if reason == "public" else operations)},
        )
    elif reason == "leads":
        db.execute(text("INSERT INTO lead_desk_leads (tenant_id) VALUES (:t)"), {"t": str(unknown)})
    elif reason == "team":
        db.execute(
            text("INSERT INTO memberships (tenant_id,person_id,status) VALUES (:t,:p,'active')"),
            [{"t": str(unknown), "p": str(p)} for p in (a, b)],
        )
    else:
        db.execute(
            text("INSERT INTO app_call_uploads (tenant_id, person_id) VALUES (:t,:p)"),
            {"t": str(public if reason == "reserved_call" else unknown), "p": str(a)},
        )
    db.exec_driver_sql("PRAGMA query_only=ON")
    summary = counts(db, public, operations)
    assert summary["reserved_organisations"] == int(reason in ("public", "operations"))
    assert summary["active_unregistered_with_activity"] == int(
        reason not in ("public", "operations")
    )
    assert summary["reserved_with_activity"] == int(reason == "reserved_call")
    assert report(summary) == 2
    output = capsys.readouterr()
    assert "do not switch on" in output.err.lower()
    assert all(str(value) not in output.out + output.err for value in inventory[1:])


def test_guest_analysis_counts_only_the_person_who_claimed_it(inventory):
    db, public, operations, unknown, a, b = inventory
    service = str(uuid4())
    db.execute(text("INSERT INTO persons (id, status) VALUES (:id, 'active')"), {"id": service})
    db.execute(
        text(
            "INSERT INTO conversation_processing_principals (tenant_id, person_id) VALUES (:t,:p)"
        ),
        {"t": str(public), "p": service},
    )
    db.execute(
        text("INSERT INTO conversation_guest_submissions (tenant_id, person_id) VALUES (:t,:p)"),
        {"t": str(public), "p": service},
    )
    visitor = str(uuid4())
    db.execute(
        text("INSERT INTO conversation_acquisition_usage (tenant_id, visitor_id) VALUES (:t,:v)"),
        {"t": str(public), "v": visitor},
    )
    db.execute(
        text(
            "INSERT INTO conversation_visitor_claims (tenant_id, visitor_id, person_id) "
            "VALUES (:t,:v,:p)"
        ),
        {"t": str(unknown), "v": str(uuid4()), "p": str(b)},
    )
    unclaimed = counts(db, public, operations)
    assert unclaimed["active_people_without_company"] == 1
    assert unclaimed["people_with_personal_data"] == 0
    assert unclaimed["reserved_with_activity"] == 1
    db.execute(
        text(
            "INSERT INTO conversation_visitor_claims (tenant_id, visitor_id, person_id) "
            "VALUES (:t,:v,:p)"
        ),
        {"t": str(public), "v": visitor, "p": str(a)},
    )
    db.exec_driver_sql("PRAGMA query_only=ON")
    assert counts(db, public, operations)["people_with_personal_data"] == 1
