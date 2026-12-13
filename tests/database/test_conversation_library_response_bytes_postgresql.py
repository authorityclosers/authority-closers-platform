"""The list and summary return the same JSON bytes with the original and optimized queries."""

from uuid import uuid4

import httpx
from sqlalchemy import case, func, or_, select

from ac_platform.conversation_intelligence import acquisition_library as library
from ac_platform.http import conversation_submissions
from ac_platform.tenancy.models import Membership, Organisation
from tests.database.test_conversation_account_library_postgresql import (
    postgres_harness,  # noqa: F401 - shared disposable PostgreSQL fixture
)
from tests.database.test_conversation_library_call_leads_postgresql import _lead
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_retained_c5_recovery_postgresql import (
    _seed_guest_retained_case,
)
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, PREFIX
from tests.database.test_conversation_submission_summary_postgresql import COUNTS, _mixed_library


def test_library_query_changes_preserve_response_bytes(postgres_harness, tmp_path, monkeypatch):  # noqa: F811
    def previous_started():
        has_report, latest_plan = library._report_columns()
        return case((or_(has_report, latest_plan.is_not(None)), 1), else_=0)

    async def previous_summary(ownership, actor, *, shared_identity_locks=False):
        now = await ownership.sessions._admit()
        await ownership.sessions._owner(
            None, actor, now, shared_identity_locks=shared_identity_locks
        )
        every_owner = await ownership.organisation_call_reader(actor)
        has_report, latest_plan = library._report_columns()
        rows = (
            library._account_library_query(actor, now, every_owner=every_owner)
            .with_only_columns(
                has_report.label("has_report"),
                latest_plan.label("state"),
                maintain_column_froms=True,
            )
            .subquery()
        )
        counts = await ownership.database.execute(
            select(
                func.count().label("total"),
                func.count().filter(rows.c.has_report).label("completed"),
                func.count()
                .filter(~rows.c.has_report, rows.c.state == "active")
                .label("processing"),
                func.count()
                .filter(~rows.c.has_report, rows.c.state == "held")
                .label("needs_attention"),
            ).select_from(rows)
        )
        return dict(counts.one()._mapping)

    async def exercise():
        retained = await _seed_guest_retained_case(postgres_harness, tmp_path)
        setup = retained["setup"]
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set("ac_session", setup.token)
                await _mixed_library(retained, client, postgres_harness, tmp_path)
                tenant_id, person_id = setup.state.tenant_id, setup.state.person_id
                async with setup.sessions() as db, db.begin():
                    membership = await db.get(Membership, (tenant_id, person_id))
                    assert membership is not None
                    membership.role = "owner"
                    db.add(
                        Organisation(
                            tenant_id=tenant_id,
                            created_by_person_id=person_id,
                            creation_command_id=uuid4(),
                            domain_verification_token=uuid4().hex * 2,
                        )
                    )
                    db.add(
                        _lead(
                            tenant_id,
                            "Synthetic linked lead",
                            submission_id=str(retained["submission_id"]),
                            updated=setup.clock[0],
                        )
                    )

                async def read():
                    params = {
                        "include_owners": "true",
                        "order": "reports_first",
                        "include_summary": "true",
                        "include_leads": "true",
                    }
                    first = await client.get(PREFIX + "/submissions", params=params)
                    summary = await client.get(PREFIX + "/submissions/summary")
                    assert first.status_code == summary.status_code == 200
                    page = first.json()
                    assert page["next_cursor"]
                    second = await client.get(
                        PREFIX + "/submissions", params={**params, "before": page["next_cursor"]}
                    )
                    assert second.status_code == 200
                    assert second.json()["next_cursor"] is None
                    rows = page["submissions"] + second.json()["submissions"]
                    assert all(row.get("owner_name") for row in rows)
                    assert any(
                        row.get("lead", {}).get("name") == "Synthetic linked lead" for row in rows
                    )
                    assert any(row.get("summary") for row in rows)
                    assert sum(row["has_report"] for row in rows) == 2
                    assert summary.json() == {**COUNTS, "total": len(rows)}
                    return first.content, second.content, summary.content

                with monkeypatch.context() as patch:
                    patch.setattr(library, "_analysis_started", previous_started)
                    patch.setattr(
                        conversation_submissions, "account_library_summary", previous_summary
                    )
                    before = await read()
                assert await read() == before
        finally:
            await setup.engine.dispose()

    run(exercise())
