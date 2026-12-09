"""Scoped lead exports, audit evidence, source filters and note follow-ups."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.lead_desk.capture import read_file, suggest_mapping
from ac_platform.lead_desk.list_tools import number_candidates
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadEvent, LeadTask
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, later, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


@pytest.mark.parametrize("source", ["csv", "meta"])
def test_catalogue_choices_and_results_include_normalized_intake_interest(
    postgres_harness: Any, tmp_path: Path, source: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            if source == "csv":
                file = read_file(
                    "leads.csv",
                    b"Full Name,Phone,Project\nFictional Course,+12025550125,Evening course\n",
                )
                imported = await here.client.post(
                    f"{BASE}/imports",
                    headers=WRITE,
                    json={
                        "command_id": str(uuid4()),
                        "file_name": "leads.csv",
                        "mapping": suggest_mapping(file.headers),
                        "rows": list(file.rows),
                        "assign": "none",
                        "duplicates": "skip",
                    },
                )
                assert imported.status_code == 200, imported.text
                assert imported.json()["created"] == 1
            else:
                owner = Viewer(
                    person_id=here.setup.state.person_id,
                    tenant_id=here.tenant_id,
                    role="owner",
                    name="Fictional",
                )
                async with here.setup.sessions() as db, db.begin():
                    lead, outcome = await LeadDesk(db, owner).ingest(
                        {
                            "field_data": [
                                {"name": "full_name", "values": ["Fictional Course"]},
                                {"name": "phone_number", "values": ["+12025550125"]},
                                {"name": "project", "values": ["Evening course"]},
                            ]
                        },
                        source="meta",
                        assign="none",
                    )
                    assert outcome == "created" and lead is not None
                    assert lead.interest == "Evening course"
            choices = await here.client.get(f"{BASE}/leads/source-options")
            assert choices.status_code == 200, choices.text
            assert {"value": "Evening course", "label": "Evening course"} in choices.json()[
                "catalogue"
            ]
            found = await here.client.get(
                f"{BASE}/leads", params={"scope": "team", "catalogue": "Evening course"}
            )
            assert found.status_code == 200, found.text
            assert found.json()["total"] == 1
            assert found.json()["leads"][0]["name"] == "Fictional Course"
            missing = await here.client.get(
                f"{BASE}/leads", params={"scope": "team", "catalogue": "Other course"}
            )
            assert missing.status_code == 200 and missing.json()["total"] == 0

    run(exercise())


def test_filters_export_audit_and_note_task_are_scoped_and_idempotent(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Fictional Export", "+12025550123")
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead_id))
                    .values(
                        payload={
                            "campaign_name": "Spring",
                            "ad_id": "ad-one",
                            "form_id": "form-one",
                            "phone_numbers": ["9123456780"],
                        }
                    )
                )
            here.as_admin()
            found = await here.client.get(
                f"{BASE}/leads?scope=team&campaign=Spring&ad=ad-one&form=form-one"
            )
            assert found.status_code == 200, found.text
            assert found.json()["total"] == 1
            assert (await here.client.get(f"{BASE}/leads?scope=team&campaign=Other")).json()[
                "total"
            ] == 0
            for format in ("csv", "xlsx"):
                exported = await here.client.post(
                    f"{BASE}/leads/export",
                    headers=WRITE,
                    json={"filter": {"scope": "team", "campaign": "Spring"}, "format": format},
                )
                assert exported.status_code == 200, exported.text
                assert "no-store" in exported.headers["cache-control"]
                rows = read_file(f"leads.{format}", exported.content).rows
                assert len(rows) == 1
                assert rows[0]["name"] == "Fictional Export"
                imported = await here.client.post(
                    f"{BASE}/imports",
                    headers=WRITE,
                    json={
                        "command_id": str(uuid4()),
                        "file_name": f"leads.{format}",
                        "mapping": {key: key for key in rows[0]},
                        "rows": list(rows),
                        "assign": "none",
                        "duplicates": "skip",
                    },
                )
                assert imported.status_code == 200, imported.text
                assert imported.json()["created"] == 0
            async with here.setup.sessions() as db:
                audits = (
                    await db.scalars(
                        select(AuditEvent).where(
                            AuditEvent.tenant_id == here.tenant_id,
                            AuditEvent.action == "lead_desk.leads.exported",
                        )
                    )
                ).all()
                assert len(audits) == 2
                assert all(
                    event.payload["count"] == 1 and "phone" not in event.payload for event in audits
                )
            details = await here.client.post(
                f"{BASE}/leads/export",
                headers=WRITE,
                json={"filter": {"scope": "team", "campaign": "Spring"}, "preset": "details"},
            )
            assert details.status_code == 200, details.text
            details_row = read_file("leads.csv", details.content).rows[0]
            assert details_row["source"] == "manual"
            assert details_row["source_label"] == "Added by hand"
            here.as_seller()
            denied = await here.client.post(
                f"{BASE}/leads/export", headers=WRITE, json={"filter": {"scope": "team"}}
            )
            assert denied.status_code == 403
            own = await here.client.post(
                f"{BASE}/leads/export", headers=WRITE, json={"filter": {"scope": "mine"}}
            )
            assert own.status_code == 200
            command = {
                "command_id": str(uuid4()),
                "note": "**Call tomorrow**",
                "follow_up_at": later(hours=1),
            }
            for _ in range(2):
                note = await here.client.post(
                    f"{BASE}/leads/{lead_id}/notes", headers=WRITE, json=command
                )
                assert note.status_code == 200, note.text
            async with here.setup.sessions() as db:
                assert (
                    await db.scalar(
                        select(func.count())
                        .select_from(LeadTask)
                        .where(LeadTask.lead_id == UUID(lead_id))
                    )
                    == 1
                )
            detail = await here.detail(lead_id)
            assert len(detail["phone_numbers"]) == 2
            assert detail["attribution"]["campaign"] == "Spring"
            here.as_admin()
            preview = await here.client.post(
                f"{BASE}/leads/removal-impact", headers=WRITE, json={"lead_ids": [lead_id]}
            )
            assert preview.status_code == 200
            assert preview.json()["notes"] == 1 and preview.json()["tasks"] == 1
            starter = {
                "command_id": str(uuid4()),
                "name": "Starter follow-up",
                "starter_pack": "services",
                "starter_version": 1,
            }
            tag = await here.client.post(f"{BASE}/tags", headers=WRITE, json=starter)
            assert tag.status_code == 201, tag.text
            tag_id = tag.json()["tag_id"]
            renamed = await here.client.put(
                f"{BASE}/tags/{tag_id}",
                headers=WRITE,
                json={"expected_revision": tag.json()["revision"], "name": "My follow-up"},
            )
            assert renamed.status_code == 200, renamed.text
            again = await here.client.post(f"{BASE}/tags", headers=WRITE, json=starter)
            assert again.status_code == 201 and again.json()["name"] == "My follow-up"
            async with here.setup.sessions() as db:
                recorded = await db.scalar(
                    select(AuditEvent).where(
                        AuditEvent.tenant_id == here.tenant_id,
                        AuditEvent.resource_id == tag_id,
                        AuditEvent.action == "lead_desk.tag.created",
                    )
                )
                assert recorded is not None and recorded.payload["origin"] == {
                    "kind": "starter_tags",
                    "pack": "services",
                    "version": 1,
                }

    run(exercise())


def test_alternate_number_tracks_pins_recordings_history_and_outcomes(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional Several Numbers", "+12025550123")
            now = datetime.now(UTC)
            alternate = "+12025550124"
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead))
                    .values(
                        created_at=now - timedelta(days=2),
                        payload={"phone_numbers": ["+1 (202) 555-0124"]},
                    )
                )
            book = await here.client.get(f"{BASE}/phone-book")
            assert book.status_code == 200, book.text
            assert {"+12025550123", alternate} <= set(book.json()["numbers"])

            # Native pin: exact lead/number binding and stable retries.
            pinned = {
                "log_id": "alt-pin",
                "number": alternate,
                "started_at": (now - timedelta(hours=1)).isoformat(),
                "duration_seconds": 22,
                "direction": "outgoing",
                "in_app": True,
                "app_call_id": str(uuid4()),
                "lead_id": lead,
            }
            body = {"device_id": str(uuid4()), "calls": [pinned]}
            first = await here.client.post(f"{BASE}/phone-log", headers=WRITE, json=body)
            assert first.status_code == 200, first.text
            assert first.json()["logged"] == 1 and first.json()["calls"][0]["lead_id"] == lead
            replay = await here.client.post(f"{BASE}/phone-log", headers=WRITE, json=body)
            assert replay.status_code == 200 and replay.json()["already"] == 1

            # Legacy history and recording-only capture use the same number set.
            history = {
                **pinned,
                "log_id": "alt-history",
                "in_app": False,
                "app_call_id": None,
                "lead_id": None,
                "started_at": (now - timedelta(minutes=30)).isoformat(),
            }
            logged = await here.client.post(
                f"{BASE}/phone-log", headers=WRITE, json={**body, "calls": [history]}
            )
            assert logged.status_code == 200 and logged.json()["logged"] == 1, logged.text
            recording = {
                "command_id": str(uuid4()),
                "number": alternate,
                "started_at": (now - timedelta(minutes=15)).isoformat(),
                "duration_seconds": 35,
            }
            captured = await here.client.post(
                f"{BASE}/recording-call", headers=WRITE, json=recording
            )
            assert captured.status_code == 200 and captured.json()["lead_id"] == lead, captured.text

            dial_command = uuid4()
            dialled = await here.client.post(
                f"{BASE}/leads/{lead}/calls/phone",
                headers=WRITE,
                json={"command_id": str(dial_command)},
            )
            assert dialled.status_code == 200, dialled.text
            async with here.setup.sessions() as db:
                dial = await db.scalar(
                    select(LeadEvent.id).where(
                        LeadEvent.tenant_id == here.tenant_id, LeadEvent.command_id == dial_command
                    )
                )
            assert dial is not None
            at = now - timedelta(minutes=5)
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadEvent).where(LeadEvent.id == dial).values(created_at=at)
                )
            outcome = {
                "device_id": str(uuid4()),
                "source": "recording",
                "calls": [
                    {
                        "key": "alt-outcome",
                        "number": alternate,
                        "started_at": at.isoformat(),
                        "duration_seconds": 44,
                    }
                ],
            }
            filled = await here.client.post(f"{BASE}/call-outcomes", headers=WRITE, json=outcome)
            assert filled.status_code == 200 and filled.json()["filled"] == 1, filled.text
            assert filled.json()["calls"][0]["event_id"] == str(dial)

            # A shared number cannot silently pick one lead for unpinned evidence.
            other = await here.add("Fictional Shared Number", alternate)
            here.as_admin()
            ambiguous = await here.client.post(
                f"{BASE}/recording-call",
                headers=WRITE,
                json={**recording, "command_id": str(uuid4())},
            )
            assert ambiguous.status_code == 409
            skipped = await here.client.post(
                f"{BASE}/phone-log",
                headers=WRITE,
                json={"device_id": str(uuid4()), "calls": [history]},
            )
            assert skipped.status_code == 200 and skipped.json()["skipped"] == 1, skipped.text
            # A lead on another seller's desk cannot accept the native pin.
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id.in_([UUID(lead), UUID(other)]))
                    .values(owner_person_id=here.setup.state.person_id)
                )
            here.as_seller()
            denied = await here.client.post(
                f"{BASE}/phone-log",
                headers=WRITE,
                json={
                    **body,
                    "calls": [{**pinned, "log_id": "moved", "app_call_id": str(uuid4())}],
                },
            )
            assert denied.status_code == 200 and denied.json()["skipped"] == 1, denied.text

    run(exercise())


def test_number_candidates_execute_for_json_arrays_and_legacy_payloads(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = UUID(await here.add("Fictional Number Lookup", "+919876549001"))
            alternate = "+919123456780"
            cases: list[tuple[dict[str, Any], bool]] = [
                ({"phone_numbers": ["91234 56780"]}, True),
                ({"phone_numbers": "9123456780"}, False),
                ({"phone_numbers": None}, False),
                ({"phone_numbers": {"value": "9123456780"}}, False),
                ({}, False),
                ({"alternate_phone": "91234 56780"}, True),
            ]
            async with here.setup.sessions() as db, db.begin():
                for payload, expected in cases:
                    await db.execute(update(Lead).where(Lead.id == lead_id).values(payload=payload))
                    found = await db.scalar(
                        select(Lead.id).where(
                            Lead.tenant_id == here.tenant_id,
                            Lead.id == lead_id,
                            number_candidates({alternate}),
                        )
                    )
                    assert (found == lead_id) is expected, payload

    run(exercise())


def test_national_alternate_intake_and_edit_use_workspace_country(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            async with here.setup.sessions() as db, db.begin():
                settings = await db.get(LeadDeskSettings, here.tenant_id)
                if settings is None:
                    db.add(
                        LeadDeskSettings(
                            tenant_id=here.tenant_id,
                            revision=1,
                            config={"default_country": "1"},
                            updated_at=datetime.now(UTC),
                        )
                    )
                else:
                    settings.config = {**settings.config, "default_country": "1"}
            here.as_admin()
            added = await here.client.post(
                f"{BASE}/leads",
                headers=WRITE,
                json={
                    "command_id": str(uuid4()),
                    "name": "Fictional Workspace Country",
                    "phone": "2025550123",
                    "phone_numbers": ["(202) 555-0124"],
                    "assign": "me",
                },
            )
            assert added.status_code == 201, added.text
            lead_id = added.json()["lead"]["lead_id"]
            assert added.json()["phone_numbers"] == ["+12025550123", "+12025550124"]

            async def matches_numbers(expected: list[str]) -> None:
                detail = await here.detail(lead_id)
                assert detail["phone_numbers"] == expected
                book = await here.client.get(f"{BASE}/phone-book")
                assert book.status_code == 200, book.text
                assert set(book.json()["numbers"]) == set(expected)
                matched = await here.client.post(
                    f"{BASE}/recording-call",
                    headers=WRITE,
                    json={
                        "command_id": str(uuid4()),
                        "number": expected[1],
                        "started_at": datetime.now(UTC).isoformat(),
                        "duration_seconds": 15,
                    },
                )
                assert matched.status_code == 200, matched.text
                assert matched.json()["lead_id"] == lead_id

            await matches_numbers(["+12025550123", "+12025550124"])
            revision = (await here.detail(lead_id))["lead"]["revision"]
            edit = {
                "command_id": str(uuid4()),
                "expected_revision": revision,
                "phone_numbers": ["202 555 0125", "+44 20 7946 0958"],
            }
            for _ in range(2):
                saved = await here.client.patch(f"{BASE}/leads/{lead_id}", headers=WRITE, json=edit)
                assert saved.status_code == 200, saved.text
                assert saved.json()["lead"]["revision"] == revision + 1
            stored = await here.stored(lead_id)
            assert stored.payload["phone_numbers"] == ["+12025550125", "+442079460958"]
            await matches_numbers(["+12025550123", "+12025550125", "+442079460958"])

    run(exercise())


@pytest.mark.parametrize(
    "payload",
    [
        {"phone_numbers": None},
        {"phone_numbers": False},
        {"phone_numbers": 123},
        {"phone_numbers": "2025550124"},
        {"phone_numbers": {"number": "2025550124"}},
        {},
        {"alternate_phone": "+12025550124"},
    ],
    ids=["null", "boolean", "integer", "string", "object", "missing", "legacy"],
)
def test_alternate_edit_replaces_or_clears_non_array_intake(
    postgres_harness: Any, tmp_path: Path, payload: dict[str, Any]
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Fictional Imported Numbers", "+12025550123")
            for numbers in ([], ["+12025550125"]):
                async with here.setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Lead).where(Lead.id == UUID(lead_id)).values(payload=payload)
                    )
                revision = (await here.detail(lead_id))["lead"]["revision"]
                command = {
                    "command_id": str(uuid4()),
                    "expected_revision": revision,
                    "phone_numbers": numbers,
                }
                for _ in range(2):
                    saved = await here.client.patch(
                        f"{BASE}/leads/{lead_id}", headers=WRITE, json=command
                    )
                    assert saved.status_code == 200, saved.text
                    assert saved.json()["phone_numbers"] == ["+12025550123", *numbers]
                    assert saved.json()["lead"]["revision"] == revision + 1
                assert (await here.stored(lead_id)).payload["phone_numbers"] == numbers

    run(exercise())


def test_saved_view_counts_apply_every_source_and_import_filter(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Fictional Chosen Source", "+12025550123")
            await here.add("Fictional Other Source", "+12025550124")
            batch = str(uuid4())
            values = {
                "catalogue": "Evening course",
                "campaign": "Spring",
                "ad_set": "Course interests",
                "ad": "Evening classes",
                "form": "Request a call",
                "page": "Course page",
                "import_batch": batch,
            }
            async with here.setup.sessions() as db, db.begin():
                await db.execute(
                    update(Lead)
                    .where(Lead.id == UUID(lead_id))
                    .values(
                        payload={
                            key: value for key, value in values.items() if key != "import_batch"
                        }
                    )
                )
                captured = await db.scalar(
                    select(LeadEvent).where(
                        LeadEvent.lead_id == UUID(lead_id), LeadEvent.kind == "captured"
                    )
                )
                assert captured is not None
                captured.data = {**captured.data, "import": batch}
            here.as_admin()
            expected = {}
            for field, value in values.items():
                query = {"scope": "team", field: value}
                page = await here.client.get(f"{BASE}/leads", params=query)
                assert page.status_code == 200, page.text
                assert page.json()["total"] == 1
                created = await here.client.post(
                    f"{BASE}/views",
                    headers=WRITE,
                    json={
                        "command_id": str(uuid4()),
                        "name": f"Source {field}",
                        "visibility": "team",
                        "filter": query,
                    },
                )
                assert created.status_code == 201, created.text
                expected[created.json()["view_id"]] = page.json()["total"]
            views = await here.client.get(f"{BASE}/views?counts=true")
            assert views.status_code == 200, views.text
            assert {view["view_id"]: view["count"] for view in views.json()["views"]} == expected
            # A saved team filter still cannot reveal team counts to a seller.
            here.as_seller()
            denied = await here.client.get(f"{BASE}/views?counts=true")
            assert denied.status_code == 200, denied.text
            assert all(view["count"] is None for view in denied.json()["views"])

    run(exercise())


def test_meta_campaign_ad_set_ad_and_form_choices_show_names_and_filter_by_id(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Owner, 8 Dec 2026: Campaign / Ad set / Ad held only "All" and Form showed raw ids."""
    from ac_platform.lead_desk.models import LeadSource

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            owner = Viewer(
                person_id=here.setup.state.person_id,
                tenant_id=here.tenant_id,
                role="owner",
                name="Fictional",
            )
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    LeadSource(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        kind="meta",
                        label="Meta · Fictional Homes",
                        token_sha256=None,
                        config={"form_list": [{"id": "F1", "name": "1 Dec", "status": "ACTIVE"}]},
                        active=True,
                        received=0,
                        created_by_person_id=here.setup.state.person_id,
                        created_at=datetime.now(UTC),
                        updated_at=datetime.now(UTC),
                    )
                )
                desk = LeadDesk(db, owner)
                for number, meta_part in enumerate(
                    (
                        {
                            "form_id": "F1",
                            "campaign_id": "C1",
                            "campaign_name": "AI Video | 08 Dec",
                            "adset_id": "S1",
                            "adset_name": "Set one",
                            "ad_id": "A1",
                            "ad_name": "Clip",
                        },
                        {"form_id": "F9", "campaign_id": "C2"},  # ids only
                    )
                ):
                    _, outcome = await desk.ingest(
                        {
                            "field_data": [
                                {"name": "full_name", "values": [f"Lead {number}"]},
                                {"name": "phone_number", "values": [f"+1202555020{number}"]},
                            ],
                            "leadgen_id": f"L{number}",
                            "meta": meta_part,
                        },
                        source="meta",
                        source_ref=f"L{number}",
                        assign="none",
                    )
                    assert outcome == "created"
            choices = (await here.client.get(f"{BASE}/leads/source-options")).json()
            assert {"value": "C1", "label": "AI Video | 08 Dec"} in choices["campaign"]
            assert {"value": "C2", "label": "C2"} in choices["campaign"]
            assert choices["ad_set"] == [{"value": "S1", "label": "Set one"}]
            assert choices["ad"] == [{"value": "A1", "label": "Clip"}]
            assert {"value": "F1", "label": "1 Dec"} in choices["form"]
            assert {"value": "F9", "label": "F9"} in choices["form"]
            found = await here.client.get(
                f"{BASE}/leads", params={"scope": "team", "campaign": "C1"}
            )
            assert found.status_code == 200, found.text
            assert found.json()["total"] == 1

    run(exercise())
