"""Real API/database acceptance for explicit choices, protected fields and history."""

from __future__ import annotations

import asyncio
import importlib.util
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Engine, func, inspect, select

from ac_platform.audit.models import AuditEvent
from ac_platform.db.models import model_metadata
from ac_platform.lead_desk.packs.models import (
    FieldDefinitionVersion,
    FieldValueVersion,
    PackSetting,
)
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def choose(here: Any, industry: str | None, subtype: str | None, **more: Any) -> Any:
    here.as_admin()
    old = (await here.client.get(BASE + "/industry-pack")).json()
    return await here.client.put(
        BASE + "/industry-pack",
        json={
            "command_id": str(uuid4()),
            "expected_revision": old["revision"],
            "tenant_id": str(here.tenant_id),
            "pack_id": industry,
            "subtype": subtype,
            **more,
        },
        headers=WRITE,
    )


async def put_fields(here: Any, lead: str, values: dict[str, Any], **more: Any) -> Any:
    old = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
    return await here.client.put(
        BASE + f"/leads/{lead}/fields",
        json={
            "command_id": str(uuid4()),
            "expected_revision": old["revision"],
            "expected_lead_revision": old["lead_revision"],
            "catalog_token": old["catalog_token"],
            "values": values,
            **more,
        },
        headers=WRITE,
    )


def test_migration_matches_models_and_unused_downgrade_is_additive(
    postgres_harness: Engine,
) -> None:
    from scripts.ops.migration_safety import classify_source

    path = ROOT / "db/migrations/versions/20261204_0172_industry_packs.py"
    spec = importlib.util.spec_from_file_location("industry_migration", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert classify_source(path.read_text(), str(path)).verdict == "additive"
    with postgres_harness.begin() as connection:
        with Operations.context(MigrationContext.configure(connection)):
            module.downgrade()
            assert "lead_desk_field_values" not in inspect(connection).get_table_names()
            module.upgrade()
        assert compare_metadata(MigrationContext.configure(connection), model_metadata()) == []


def test_no_industry_is_no_change_and_dismissal_is_permanent(
    postgres_harness: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ac_platform.lead_desk import store

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            # Keep live timers/report windows fixed for exact response comparisons.
            fixed = store.utcnow()
            monkeypatch.setattr(store, "utcnow", lambda: fixed)
            lead = await here.add("Fictional baseline", "+919800008101")
            here.as_admin()
            detail = (await here.client.get(BASE + f"/leads/{lead}")).json()
            stages = (await here.client.get(BASE + "/journey")).json()
            unchanged_surfaces = (
                "/leads?scope=team",
                "/reports/performance?days=7",
                "/reports/pipeline?days=30",
                "/performance/sellers?days=1",
            )
            before = {}
            for surface in unchanged_surfaces:
                response = await here.client.get(BASE + surface)
                assert response.status_code == 200, response.text
                before[surface] = response.content
            empty = (await here.client.get(BASE + "/industry-pack")).json()
            assert (
                empty["choice"]["pack_id"] is None
                and empty["features"] is None
                and empty["words"] is None
            )
            assert empty["offer_choice"] is True
            fields = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            assert fields["values"] == {} and fields["fields"] == []
            saved = await choose(here, None, None, prompt_dismissed=True)
            assert saved.status_code == 200, saved.text
            assert not saved.json()["offer_choice"]
            assert (await here.client.get(BASE + f"/leads/{lead}")).json() == detail
            assert (await here.client.get(BASE + "/journey")).json() == stages
            for surface in unchanged_surfaces:
                response = await here.client.get(BASE + surface)
                assert response.status_code == 200, response.text
                assert response.content == before[surface], surface
            here.as_seller()
            assert not (await here.client.get(BASE + "/industry-pack")).json()["offer_choice"]

    run(exercise())


def test_mapping_edit_does_not_hold_the_catalog_while_waiting_for_an_active_source(
    postgres_harness: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ac_platform.lead_desk.models import LeadSource
    from ac_platform.lead_desk.packs import source_mapping
    from ac_platform.tenancy.models import Organisation

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            await choose(here, "other", "general")
            source = (
                await here.client.post(
                    BASE + "/sources",
                    json={"kind": "webhook", "label": "Fictional concurrent mapping"},
                    headers=WRITE,
                )
            ).json()
            path = BASE + f"/sources/{source['source_id']}/fields"
            old = (await here.client.get(path)).json()
            reached_source = asyncio.Event()
            original = source_mapping.read

            async def observed(*args: Any, **kwargs: Any) -> Any:
                if kwargs.get("lock"):
                    reached_source.set()
                return await original(*args, **kwargs)

            monkeypatch.setattr(source_mapping, "read", observed)
            pending = None
            try:
                async with here.setup.sessions() as db, db.begin():
                    # This transaction is the capture already holding its source.
                    await db.scalar(
                        select(LeadSource)
                        .where(LeadSource.id == UUID(source["source_id"]))
                        .with_for_update()
                    )
                    pending = asyncio.create_task(
                        here.client.put(
                            path,
                            json={
                                "tenant_id": str(here.tenant_id),
                                "command_id": str(uuid4()),
                                "expected_token": old["token"],
                                "mapping": {},
                            },
                            headers=WRITE,
                        )
                    )
                    await asyncio.wait_for(reached_source.wait(), timeout=10)
                    # Mapping must wait without holding the organisation that intake needs.
                    assert await db.scalar(
                        select(Organisation)
                        .where(Organisation.tenant_id == here.tenant_id)
                        .with_for_update(nowait=True)
                    )
            finally:
                if pending is not None:
                    result = await asyncio.wait_for(pending, timeout=10)
                    assert result.status_code == 200, result.text

    run(exercise())


def test_selection_switches_fields_features_but_retains_all_values_and_stages(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional buyer", "+919800008102")
            here.as_admin()
            before = (await here.client.get(BASE + "/journey")).json()
            selected = await choose(here, "real_estate", "developer")
            assert selected.status_code == 200, selected.text
            assert selected.json()["features"]["projects"] is True
            saved = await put_fields(
                here,
                lead,
                {
                    "pack.real_estate.budget_min": "80 lakh",
                    "pack.real_estate.configuration": ["2 BHK"],
                },
            )
            assert saved.status_code == 200, saved.text
            assert saved.json()["values"]["pack.real_estate.budget_min"] == "8000000"
            switched = await choose(here, "education", "coaching")
            assert switched.status_code == 200
            assert switched.json()["features"]["projects"] is False
            hidden = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            assert hidden["values"] == {} and all(
                x["definition"]["key"].startswith("pack.education.") for x in hidden["fields"]
            )
            on = await choose(here, "education", "coaching", features={"projects": True})
            assert on.json()["features"]["projects"] is True
            await choose(here, "real_estate", "developer")
            restored = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            assert restored["values"]["pack.real_estate.configuration"] == ["2 BHK"]
            assert (await here.client.get(BASE + "/journey")).json() == before
            async with here.setup.sessions() as db:
                assert (
                    await db.scalar(
                        select(func.count())
                        .select_from(PackSetting)
                        .where(PackSetting.tenant_id == here.tenant_id)
                    )
                    == 4
                )
                assert (
                    await db.scalar(
                        select(func.count())
                        .select_from(FieldValueVersion)
                        .where(FieldValueVersion.tenant_id == here.tenant_id)
                    )
                    == 1
                )

    run(exercise())


def test_sensitive_fields_have_no_timeline_audit_or_export_value_and_hidden_role_cannot_write(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional private profile", "+919800008103")
            here.as_admin()
            await choose(here, "loans", "dsa")
            definition = {
                "key": "pack.loans.cibil_band",
                "label": "Credit band",
                "type": "select",
                "options": ["Below 650", "650-699", "700-749", "750+", "Don't know"],
                "group": "Profile",
                "sensitive": True,
                "visible_to": ["owner", "admin"],
            }
            response = await here.client.put(
                BASE + "/field-definitions",
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": 0,
                    "tenant_id": str(here.tenant_id),
                    "definition": definition,
                },
                headers=WRITE,
            )
            assert response.status_code == 200, response.text
            saved = await put_fields(here, lead, {"pack.loans.cibil_band": "750+"})
            assert saved.status_code == 200, saved.text
            exported = await here.client.post(BASE + f"/leads/{lead}/fields/export", headers=WRITE)
            assert (
                exported.status_code == 200
                and "pack.loans.cibil_band" not in exported.json()["fields"]
            )
            detail = (await here.client.get(BASE + f"/leads/{lead}")).json()
            assert "750+" not in str(detail)
            here.as_seller()
            visible = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            assert "pack.loans.cibil_band" not in visible["values"]
            assert all(x["definition"]["key"] != "pack.loans.cibil_band" for x in visible["fields"])
            denied = await put_fields(here, lead, {"pack.loans.cibil_band": "Below 650"})
            assert denied.status_code == 403
            async with here.setup.sessions() as db:
                payloads = (
                    await db.scalars(
                        select(AuditEvent.payload).where(AuditEvent.tenant_id == here.tenant_id)
                    )
                ).all()
                assert "750+" not in str(payloads)

    run(exercise())


def test_stale_catalog_concurrent_edits_exact_retry_and_foreign_ids_fail_closed(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional concurrent", "+919800008104")
            here.as_admin()
            await choose(here, "real_estate", "developer")
            old = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            command = {
                "command_id": str(uuid4()),
                "expected_revision": old["revision"],
                "expected_lead_revision": old["lead_revision"],
                "catalog_token": old["catalog_token"],
                "values": {"pack.real_estate.budget_min": "1 crore"},
            }
            first = await here.client.put(
                BASE + f"/leads/{lead}/fields", json=command, headers=WRITE
            )
            assert first.status_code == 200, first.text
            retry = await here.client.put(
                BASE + f"/leads/{lead}/fields", json=command, headers=WRITE
            )
            assert retry.status_code == 200
            changed = await here.client.put(
                BASE + f"/leads/{lead}/fields",
                json={**command, "values": {"pack.real_estate.budget_min": "2 crore"}},
                headers=WRITE,
            )
            assert changed.status_code == 409
            foreign = await here.client.put(
                BASE + f"/leads/{uuid4()}/fields", json=command, headers=WRITE
            )
            assert foreign.status_code == 404
            fresh = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            patch = {
                **command,
                "command_id": str(uuid4()),
                "expected_revision": fresh["revision"],
                "expected_lead_revision": fresh["lead_revision"],
                "catalog_token": fresh["catalog_token"],
            }
            replies = await asyncio.gather(
                *[
                    here.client.put(
                        BASE + f"/leads/{lead}/fields",
                        json={**patch, "command_id": str(uuid4())},
                        headers=WRITE,
                    )
                    for _ in range(2)
                ]
            )
            assert sorted(r.status_code for r in replies) == [200, 409]
            fresh = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            await choose(here, "education", "coaching")
            stale = await here.client.put(
                BASE + f"/leads/{lead}/fields",
                json={
                    **patch,
                    "command_id": str(uuid4()),
                    "expected_revision": fresh["revision"],
                    "expected_lead_revision": fresh["lead_revision"],
                    "catalog_token": fresh["catalog_token"],
                },
                headers=WRITE,
            )
            assert stale.status_code == 409

    run(exercise())


def test_only_admins_configure_fields_unsafe_origins_refused_and_archive_keeps_values(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional custom", "+919800008105")
            here.as_admin()
            command = {
                "command_id": str(uuid4()),
                "expected_revision": 0,
                "tenant_id": str(here.tenant_id),
                "definition": {"key": "custom.renewal", "label": "Renewal", "type": "date"},
            }
            unsafe = await here.client.put(
                BASE + "/field-definitions",
                json=command,
                headers={"Origin": "https://untrusted.example"},
            )
            assert unsafe.status_code == 403
            here.as_seller()
            denied = await here.client.put(BASE + "/field-definitions", json=command, headers=WRITE)
            assert denied.status_code == 403
            here.as_admin()
            created = await here.client.put(
                BASE + "/field-definitions", json=command, headers=WRITE
            )
            assert created.status_code == 200, created.text
            saved = await put_fields(here, lead, {"custom.renewal": "2028-02-29"})
            assert saved.status_code == 200, saved.text
            archived = {
                **command,
                "command_id": str(uuid4()),
                "expected_revision": 1,
                "definition": {**command["definition"], "archived": True},
            }
            assert (
                await here.client.put(BASE + "/field-definitions", json=archived, headers=WRITE)
            ).status_code == 200
            visible = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            assert visible["values"] == {}
            async with here.setup.sessions() as db:
                rows = (
                    await db.scalars(
                        select(FieldValueVersion).where(
                            FieldValueVersion.tenant_id == here.tenant_id
                        )
                    )
                ).all()
                assert rows[0].values["custom.renewal"] == "2028-02-29"
                assert (
                    await db.scalar(
                        select(func.count())
                        .select_from(FieldDefinitionVersion)
                        .where(FieldDefinitionVersion.tenant_id == here.tenant_id)
                    )
                    == 2
                )

    run(exercise())


def test_atomic_add_fields_and_context_binding_roll_back_bad_or_duplicate_requests(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            assert (await choose(here, "real_estate", "developer")).status_code == 200
            catalog = (await here.client.get(BASE + "/field-catalog")).json()
            command = {
                "command_id": str(uuid4()),
                "name": "Fictional atomic buyer",
                "phone": "+919800008106",
                "assign": "me",
                "catalog_token": catalog["token"],
                "field_tenant_id": str(here.tenant_id),
                "custom_fields": {"pack.real_estate.budget_min": "80 lakh"},
            }
            wrong = await here.client.post(
                BASE + "/leads", json={**command, "field_tenant_id": str(uuid4())}, headers=WRITE
            )
            assert wrong.status_code == 409
            invalid = await here.client.post(
                BASE + "/leads",
                json={
                    **command,
                    "custom_fields": {"pack.real_estate.budget_min": "unknown amount"},
                },
                headers=WRITE,
            )
            assert invalid.status_code == 422
            added = await here.client.post(BASE + "/leads", json=command, headers=WRITE)
            assert added.status_code == 201, added.text
            lead = added.json()["lead"]["lead_id"]
            assert (await here.client.get(BASE + f"/leads/{lead}/fields")).json()["values"][
                "pack.real_estate.budget_min"
            ] == "8000000"
            retry = await here.client.post(BASE + "/leads", json=command, headers=WRITE)
            assert retry.status_code == 201 and retry.json()["lead"]["lead_id"] == lead
            changed = await here.client.post(
                BASE + "/leads",
                json={**command, "custom_fields": {"pack.real_estate.budget_min": "90 lakh"}},
                headers=WRITE,
            )
            assert changed.status_code == 409
            duplicate = await here.client.post(
                BASE + "/leads", json={**command, "command_id": str(uuid4())}, headers=WRITE
            )
            assert duplicate.status_code == 409

    run(exercise())


def test_typed_filters_cover_money_lists_and_booleans_without_hidden_field_probing(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional filtered", "+919800008107")
            here.as_admin()
            await choose(here, "education", "overseas")
            saved = await put_fields(
                here,
                lead,
                {
                    "pack.education.budget": "2 lakh",
                    "pack.education.loan_needed": True,
                    "pack.education.countries": ["Canada"],
                },
            )
            assert saved.status_code == 200, saved.text
            for field, operation, value, count in [
                ("pack.education.budget", "gte", "1 lakh", 1),
                ("pack.education.budget", "gte", "3 lakh", 0),
                ("pack.education.loan_needed", "eq", "true", 1),
                ("pack.education.countries", "contains", "Canada", 1),
            ]:
                response = await here.client.get(
                    BASE + "/leads",
                    params={
                        "scope": "team",
                        "field": field,
                        "field_op": operation,
                        "field_value": value,
                    },
                )
                assert response.status_code == 200, response.text
                assert response.json()["total"] == count
            assert (
                await put_fields(here, lead, {"pack.education.countries": []})
            ).status_code == 200
            for operation, count in [("is_set", 0), ("is_empty", 1)]:
                empty = await here.client.get(
                    BASE + "/leads",
                    params={
                        "scope": "team",
                        "field": "pack.education.countries",
                        "field_op": operation,
                    },
                )
                assert empty.status_code == 200 and empty.json()["total"] == count
            unknown = await here.client.get(
                BASE + "/leads", params={"field": "custom.hidden", "field_value": "secret"}
            )
            assert unknown.status_code == 403

    run(exercise())


def test_source_mapping_strips_sensitive_meta_and_webhook_payloads_and_retains_inactive_pack_values(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        from ac_platform.lead_desk.models import Lead

        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            await choose(here, "loans", "dsa")
            made = await here.client.post(
                BASE + "/sources",
                json={"kind": "webhook", "label": "Fictional private mapped source"},
                headers=WRITE,
            )
            assert made.status_code == 201
            source = made.json()
            path = BASE + f"/sources/{source['source_id']}/fields"
            old = (await here.client.get(path)).json()
            mapped = await here.client.put(
                path,
                json={
                    "tenant_id": str(here.tenant_id),
                    "command_id": str(uuid4()),
                    "expected_token": old["token"],
                    "mapping": {"pack.loans.cibil_band": "credit_answer"},
                },
                headers=WRITE,
            )
            assert mapped.status_code == 200, mapped.text
            # A source's declaration remains valid after the workspace selects another pack.
            await choose(here, "education", "coaching")
            record = {
                "id": "fictional-mapped-1",
                "name": "Fictional mapped loan",
                "phone": "+919800008108",
                "field_data": [{"name": "credit_answer", "values": ["750+"]}],
            }
            captured = await here.client.post(
                BASE + f"/capture/{source['source_id']}",
                json=record,
                headers={"x-lead-desk-key": source["token"]},
            )
            assert captured.status_code == 202
            lead = captured.json()["lead_id"]
            current = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            assert current["values"] == {}
            async with here.setup.sessions() as db:
                row = await db.get(Lead, __import__("uuid").UUID(lead))
                assert "750+" not in str(row.payload)
            await choose(here, "loans", "dsa")
            current = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            assert current["values"]["pack.loans.cibil_band"] == "750+"
            assert "750+" not in str((await here.client.get(BASE + f"/leads/{lead}")).json())
            again = await here.client.post(
                BASE + f"/capture/{source['source_id']}",
                json=record,
                headers={"x-lead-desk-key": source["token"]},
            )
            assert again.status_code == 202
            assert (await here.client.get(BASE + f"/leads/{lead}/fields")).json()["revision"] == 1

    run(exercise())


def test_csv_mapping_uses_shared_types_and_keeps_private_cells_out_of_generic_payload(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        from ac_platform.lead_desk.models import Lead

        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            await choose(here, "loans", "dsa")
            response = await here.client.post(
                BASE + "/imports",
                json={
                    "command_id": str(uuid4()),
                    "file_name": "fictional.csv",
                    "field_tenant_id": str(here.tenant_id),
                    "assign": "me",
                    "mapping": {
                        "name": "Name",
                        "phone": "Phone",
                        "pack.loans.cibil_band": "Credit",
                    },
                    "rows": [
                        {"Name": "Fictional imported", "Phone": "+919800008109", "Credit": "750+"}
                    ],
                },
                headers=WRITE,
            )
            assert response.status_code == 200, response.text
            listed = (
                await here.client.get(
                    BASE + "/leads", params={"scope": "team", "search": "Fictional imported"}
                )
            ).json()
            lead = listed["leads"][0]["lead_id"]
            fields = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            assert fields["values"]["pack.loans.cibil_band"] == "750+"
            async with here.setup.sessions() as db:
                row = await db.get(Lead, __import__("uuid").UUID(lead))
                assert "750+" not in str(row.payload)

    run(exercise())


def test_batched_columns_and_csv_export_respect_roles_sensitive_fields_and_foreign_leads(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        import csv
        import io

        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("=Fictional export", "+919800008110")
            here.as_admin()
            await choose(here, "loans", "dsa")
            saved = await put_fields(here, lead, {"pack.loans.cibil_band": "750+"})
            assert saved.status_code == 200, saved.text
            batch = await here.client.get(BASE + "/lead-fields", params={"lead": lead})
            assert batch.status_code == 200, batch.text
            assert batch.json()["values"][lead]["pack.loans.cibil_band"] == "750+"
            exported = await here.client.post(
                BASE + "/lead-fields/export", json={"lead_ids": [lead]}, headers=WRITE
            )
            assert exported.status_code == 200, exported.text
            rows = list(csv.reader(io.StringIO(exported.content.decode("utf-8-sig"))))
            assert rows[1][:2] == [lead, "'=Fictional export"]
            assert "pack.loans.cibil_band" not in rows[0] and "750+" not in exported.text
            foreign = await here.client.get(
                BASE + "/lead-fields", params=[("lead", lead), ("lead", str(uuid4()))]
            )
            assert foreign.status_code == 404
            duplicate = await here.client.get(
                BASE + "/lead-fields", params=[("lead", lead), ("lead", lead)]
            )
            assert duplicate.status_code == 422
            unsafe = await here.client.post(
                BASE + "/lead-fields/export",
                json={"lead_ids": [lead]},
                headers={"origin": "https://untrusted.example"},
            )
            assert unsafe.status_code == 403

    run(exercise())


def test_sheet_mapping_keeps_credit_answer_out_of_generic_record_and_archival_refuses_new_values(
    postgres_harness: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def sheet(_url: str) -> bytes:
        return b"Name,Phone,Credit\nFictional sheet,9800008111,750+\n"

    from ac_platform.lead_desk.intake import Intake

    monkeypatch.setattr(Intake, "_fetch_sheet", staticmethod(sheet))

    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            await choose(here, "loans", "dsa")
            made = await here.client.post(
                BASE + "/sources",
                json={
                    "kind": "sheet",
                    "label": "Fictional loan sheet",
                    "sheet_url": "https://docs.google.com/spreadsheets/d/fictional-industry-worksheet/edit#gid=0",
                },
                headers=WRITE,
            )
            assert made.status_code == 201, made.text
            source = made.json()
            path = BASE + f"/sources/{source['source_id']}/fields"
            old = (await here.client.get(path)).json()
            mapped = await here.client.put(
                path,
                json={
                    "tenant_id": str(here.tenant_id),
                    "command_id": str(uuid4()),
                    "expected_token": old["token"],
                    "mapping": {"pack.loans.cibil_band": "Credit"},
                },
                headers=WRITE,
            )
            assert mapped.status_code == 200, mapped.text
            synced = await here.client.post(
                BASE + f"/sources/{source['source_id']}/sync", headers=WRITE
            )
            assert synced.status_code == 200, synced.text
            found = (
                await here.client.get(
                    BASE + "/leads", params={"scope": "team", "search": "Fictional sheet"}
                )
            ).json()["leads"][0]
            lead = found["lead_id"]
            assert (await here.client.get(BASE + f"/leads/{lead}/fields")).json()["values"][
                "pack.loans.cibil_band"
            ] == "750+"
            assert "750+" not in str((await here.stored(lead)).payload)
            catalog = (await here.client.get(BASE + "/field-catalog")).json()
            item = next(
                f for f in catalog["fields"] if f["definition"]["key"] == "pack.loans.cibil_band"
            )
            archived = await here.client.put(
                BASE + "/field-definitions",
                json={
                    "tenant_id": str(here.tenant_id),
                    "command_id": str(uuid4()),
                    "expected_revision": item["revision"],
                    "definition": {**item["definition"], "archived": True},
                },
                headers=WRITE,
            )
            assert archived.status_code == 200, archived.text
            # Archived targets remain protected even when an old source retains its mapping.
            from ac_platform.lead_desk.errors import DeskError
            from ac_platform.lead_desk.packs.service import Fields
            from ac_platform.lead_desk.store import LeadDesk, Viewer

            async with here.setup.sessions() as db, db.begin():
                from uuid import UUID

                desk = LeadDesk(
                    db,
                    Viewer(here.setup.state.person_id, here.tenant_id, "admin", "Fictional admin"),
                )
                with pytest.raises(DeskError, match="known fields"):
                    await Fields(desk).capture_values(
                        await desk._lead(UUID(lead)),
                        {"pack.loans.cibil_band": "700-749"},
                        uuid4(),
                        allow_inactive=True,
                    )

    run(exercise())


def test_actual_meta_intake_and_mapping_source_discovery_preserve_private_projection(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        from ac_platform.lead_desk.connectors.meta_backfill import file_lead
        from ac_platform.lead_desk.models import LeadSource
        from ac_platform.lead_desk.store import LeadDesk, Viewer

        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            await choose(here, "loans", "dsa")
            source_id = uuid4()
            lead_id = None
            async with here.setup.sessions() as db, db.begin():
                desk = LeadDesk(
                    db,
                    Viewer(here.setup.state.person_id, here.tenant_id, "system", "Fictional Meta"),
                )
                source = LeadSource(
                    id=source_id,
                    tenant_id=here.tenant_id,
                    kind="meta",
                    label="Fictional connected Meta Page",
                    active=True,
                    received=0,
                    created_by_person_id=here.setup.state.person_id,
                    config={
                        "connector": "meta",
                        "custom_field_mapping": {"pack.loans.cibil_band": "Credit answer"},
                    },
                    created_at=desk.now,
                    updated_at=desk.now,
                )
                db.add(source)
                await db.flush()
                made: list[UUID] = []
                outcome = await file_lead(
                    desk,
                    source,
                    {
                        "id": "fictional-industry-meta-1",
                        "created_time": desk.now.isoformat(),
                        "field_data": [
                            {"name": "full_name", "values": ["Fictional Meta borrower"]},
                            {"name": "phone_number", "values": ["+919800008112"]},
                            {"name": "Credit answer", "values": ["750+"]},
                        ],
                    },
                    page_name="Fictional Page",
                    made=made,
                )
                assert outcome == "created" and len(made) == 1
                lead_id = str(made[0])
            assert (await here.client.get(BASE + f"/leads/{lead_id}/fields")).json()["values"][
                "pack.loans.cibil_band"
            ] == "750+"
            assert "750+" not in str((await here.stored(lead_id)).payload)
            listed = await here.client.get(BASE + "/field-mapping-sources")
            assert listed.status_code == 200, listed.text
            assert any(row["source_id"] == str(source_id) for row in listed.json()["sources"])
            assert all(
                set(row) == {"source_id", "label", "kind", "active"}
                for row in listed.json()["sources"]
            )
            here.as_seller()
            assert (await here.client.get(BASE + "/field-mapping-sources")).status_code == 403

    run(exercise())


def test_saved_field_views_hide_private_predicates_and_bulk_freezes_only_matches(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            first = await here.add("Fictional selected", "+919800008113")
            second = await here.add("Fictional excluded", "+919800008114")
            here.as_admin()
            await choose(here, "education", "coaching")
            definition = {
                "key": "custom.qualification",
                "label": "Private qualification",
                "type": "text",
                "visible_to": ["admin"],
            }
            made = await here.client.put(
                BASE + "/field-definitions",
                json={
                    "tenant_id": str(here.tenant_id),
                    "command_id": str(uuid4()),
                    "expected_revision": 0,
                    "definition": definition,
                },
                headers=WRITE,
            )
            assert made.status_code == 200, made.text
            assert (
                await put_fields(here, first, {"custom.qualification": "Fictional qualified"})
            ).status_code == 200
            matching = {
                "scope": "team",
                "side": "inbound",
                "field": "custom.qualification",
                "field_op": "is_set",
            }
            view = await here.client.post(
                BASE + "/views",
                json={
                    "command_id": str(uuid4()),
                    "name": "Private custom qualification",
                    "visibility": "team",
                    "filter": matching,
                },
                headers=WRITE,
            )
            assert view.status_code == 201, view.text
            view_id = view.json()["view_id"]
            listed = await here.client.get(BASE + "/views", params={"counts": "true"})
            assert (
                next(row for row in listed.json()["views"] if row["view_id"] == view_id)["count"]
                == 1
            )
            shared = await here.client.post(
                BASE + "/views",
                json={
                    "command_id": str(uuid4()),
                    "name": "Shared layout",
                    "visibility": "team",
                    "filter": {"scope": "team"},
                    "display": {"columns": ["name", "field:custom.qualification"]},
                },
                headers=WRITE,
            )
            assert shared.status_code == 201
            assert shared.json()["display"]["columns"] == ["name", "field:custom.qualification"]
            here.as_seller()
            visible = (await here.client.get(BASE + "/views")).json()
            assert view_id not in str(visible)
            assert "custom.qualification" not in str(visible)
            assert next(row for row in visible["views"] if row["name"] == "Shared layout")[
                "display"
            ]["columns"] == ["name"]
            here.as_admin()
            changed = await here.client.post(
                BASE + "/leads/bulk-jobs",
                json={
                    "command_id": str(uuid4()),
                    "filter": matching,
                    "action": "archive",
                    "expected_total": 1,
                },
                headers=WRITE,
            )
            assert changed.status_code == 200, changed.text
            assert changed.json()["changed"] == 1
            assert (await here.stored(first)).archived_at is not None
            assert (await here.stored(second)).archived_at is None

    run(exercise())


def test_every_tile_and_subtype_has_explicit_choices_words_fields_and_existing_stages(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        from ac_platform.lead_desk.packs.registry import registry

        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            stages = (await here.client.get(BASE + "/journey")).json()
            metadata = await here.client.get(BASE + "/industry-packs")
            assert metadata.status_code == 200
            assert {pack["id"] for pack in metadata.json()["packs"]} == set(registry())
            for pack in registry().values():
                for subtype in pack.subtypes:
                    selected = await choose(here, pack.id, subtype.id)
                    assert selected.status_code == 200, selected.text
                    assert selected.json()["choice"]["pack_version"] == 1
                    assert selected.json()["words"] == pack.words.model_dump()
                    assert selected.json()["features"]["projects"] is (pack.id == "real_estate")
                    fields = (await here.client.get(BASE + "/field-catalog")).json()["fields"]
                    assert {field["definition"]["key"] for field in fields} == {
                        field.key for field in pack.fields_for(subtype.id)
                    }
            assert (await here.client.get(BASE + "/journey")).json() == stages

    run(exercise())


def test_equal_sized_role_projections_have_distinct_stable_catalog_tokens(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        from ac_platform.lead_desk.packs.service import Fields
        from ac_platform.lead_desk.store import LeadDesk, Viewer

        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            await choose(here, "education", "coaching")
            for role in ("member", "manager"):
                made = await here.client.put(
                    BASE + "/field-definitions",
                    json={
                        "tenant_id": str(here.tenant_id),
                        "command_id": str(uuid4()),
                        "expected_revision": 0,
                        "definition": {
                            "key": f"custom.private_{role}",
                            "label": f"Private {role}",
                            "type": "text",
                            "visible_to": [role],
                        },
                    },
                    headers=WRITE,
                )
                assert made.status_code == 200, made.text
            async with here.setup.sessions() as db:
                fields = Fields(
                    LeadDesk(
                        db,
                        Viewer(
                            here.setup.state.person_id, here.tenant_id, "admin", "Fictional admin"
                        ),
                    )
                )
                seller = await fields.catalog(role="member")
                manager = await fields.catalog(role="manager")
                assert len(seller.fields) == len(manager.fields)
                assert seller.token != manager.token
                assert seller.token == (await fields.catalog(role="member")).token
                assert manager.token == (await fields.catalog(role="manager")).token
                assert "custom.private_manager" not in {f.definition.key for f in seller.fields}
                assert "custom.private_member" not in {f.definition.key for f in manager.fields}

    run(exercise())


def test_actual_website_mapping_keeps_typed_credit_answer_out_of_generic_form_payload(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        from ac_platform.http.routes import RouteContext
        from ac_platform.lead_desk.websites_http import install_websites_http
        from tests.database.test_lead_desk_websites_postgresql import PAGE, SITE, _from, _lead

        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            await choose(here, "loans", "dsa")
            install_websites_http(
                here.setup.app,
                RouteContext(
                    here.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()}),
                    here.setup.require_actor,
                    here.setup.sessions,
                ),
            )
            started = await here.client.post(BASE + "/websites/start", headers=WRITE)
            assert started.status_code == 200
            key = started.json()["key"]
            hello = await here.client.post(
                BASE + "/site/hello",
                json={"k": key, "u": PAGE, "t": "Fictional form", "f": 1},
                headers=_from(SITE),
            )
            assert hello.status_code == 200, hello.text
            sources = (await here.client.get(BASE + "/field-mapping-sources")).json()["sources"]
            assert len(sources) == 1
            source_id = sources[0]["source_id"]
            path = BASE + f"/sources/{source_id}/fields"
            current = (await here.client.get(path)).json()
            mapped = await here.client.put(
                path,
                json={
                    "tenant_id": str(here.tenant_id),
                    "command_id": str(uuid4()),
                    "expected_token": current["token"],
                    "mapping": {"pack.loans.cibil_band": "Credit answer"},
                },
                headers=WRITE,
            )
            assert mapped.status_code == 200, mapped.text
            form = _lead(key)
            form["fields"].append({"k": "Credit answer", "v": "750+"})
            received = await here.client.post(BASE + "/site/lead", json=form, headers=_from(SITE))
            assert received.status_code == 202, received.text
            assert received.json()["received"] is True
            lead = (
                await here.client.get(
                    BASE + "/leads", params={"scope": "team", "search": "Asha Fictional"}
                )
            ).json()["leads"][0]["lead_id"]
            typed = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            assert typed["values"]["pack.loans.cibil_band"] == "750+"
            payload = (await here.stored(lead)).payload
            assert "750+" not in str(payload) and "never-kept" not in str(payload)

    run(exercise())


def test_mapped_list_and_signed_number_roundtrip_and_no_change_save_preserve_intake_provenance(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        import csv
        import io
        from uuid import UUID

        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            await choose(here, "other", "general")
            options = ["Physics, Chemistry", 'Maths; "advanced"']
            made = await here.client.put(
                BASE + "/field-definitions",
                json={
                    "tenant_id": str(here.tenant_id),
                    "command_id": str(uuid4()),
                    "expected_revision": 0,
                    "definition": {
                        "key": "custom.modules",
                        "label": "Modules",
                        "type": "multi_select",
                        "options": options,
                    },
                },
                headers=WRITE,
            )
            assert made.status_code == 200, made.text
            number = await here.client.put(
                BASE + "/field-definitions",
                json={
                    "tenant_id": str(here.tenant_id),
                    "command_id": str(uuid4()),
                    "expected_revision": 0,
                    "definition": {
                        "key": "custom.adjustment",
                        "label": "Adjustment",
                        "type": "number",
                    },
                },
                headers=WRITE,
            )
            assert number.status_code == 200, number.text
            source = (
                await here.client.post(
                    BASE + "/sources",
                    json={"kind": "webhook", "label": "Fictional modules form"},
                    headers=WRITE,
                )
            ).json()
            path = BASE + f"/sources/{source['source_id']}/fields"
            mapping = (await here.client.get(path)).json()
            configured = await here.client.put(
                path,
                json={
                    "tenant_id": str(here.tenant_id),
                    "command_id": str(uuid4()),
                    "expected_token": mapping["token"],
                    "mapping": {
                        "custom.modules": "Modules answer",
                        "custom.adjustment": "Adjustment answer",
                    },
                },
                headers=WRITE,
            )
            assert configured.status_code == 200
            captured = await here.client.post(
                BASE + f"/capture/{source['source_id']}",
                json={
                    "id": "fictional-modules-1",
                    "name": "Fictional modules",
                    "phone": "+919800008119",
                    "field_data": [
                        {"name": "Modules answer", "values": options},
                        {"name": "Adjustment answer", "values": ["-12.5"]},
                    ],
                },
                headers={"x-lead-desk-key": source["token"]},
            )
            assert captured.status_code == 202, captured.text
            lead = captured.json()["lead_id"]
            view = (await here.client.get(BASE + f"/leads/{lead}/fields")).json()
            assert view["values"] == {"custom.modules": options, "custom.adjustment": "-12.5"}
            before = await here.stored(lead)
            count = len(await here.events(lead))
            unchanged = await put_fields(here, lead, view["values"])
            assert unchanged.status_code == 200
            after = await here.stored(lead)
            assert (after.revision, after.updated_at) == (before.revision, before.updated_at)
            assert len(await here.events(lead)) == count
            async with here.setup.sessions() as db:
                row = await db.scalar(
                    select(FieldValueVersion)
                    .where(FieldValueVersion.lead_id == UUID(lead))
                    .order_by(FieldValueVersion.revision.desc())
                    .limit(1)
                )
                assert row and row.definitions["custom.modules"]["source"] == "intake"
            exported = await here.client.post(
                BASE + "/lead-fields/export", json={"lead_ids": [lead]}, headers=WRITE
            )
            assert exported.status_code == 200
            rows = list(csv.reader(io.StringIO(exported.content.decode("utf-8-sig"))))
            cell = rows[1][rows[0].index("custom.modules")]
            numeric_cell = rows[1][rows[0].index("custom.adjustment")]
            assert numeric_cell == "-12.5"
            imported = await here.client.post(
                BASE + "/imports",
                json={
                    "command_id": str(uuid4()),
                    "file_name": "fictional-modules.csv",
                    "field_tenant_id": str(here.tenant_id),
                    "assign": "me",
                    "mapping": {
                        "name": "Name",
                        "phone": "Phone",
                        "custom.modules": "Modules",
                        "custom.adjustment": "Adjustment",
                    },
                    "rows": [
                        {
                            "Name": "Fictional roundtrip",
                            "Phone": "+919800008120",
                            "Modules": cell,
                            "Adjustment": numeric_cell,
                        }
                    ],
                },
                headers=WRITE,
            )
            assert imported.status_code == 200, imported.text
            other = (
                await here.client.get(
                    BASE + "/leads", params={"scope": "team", "search": "Fictional roundtrip"}
                )
            ).json()["leads"][0]["lead_id"]
            assert (await here.client.get(BASE + f"/leads/{other}/fields")).json()["values"] == {
                "custom.modules": options,
                "custom.adjustment": "-12.5",
            }

    run(exercise())


def test_source_keys_require_declared_mappings_and_cannot_write_hidden_embedded_fields(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            source = (
                await here.client.post(
                    BASE + "/sources",
                    json={"kind": "webhook", "label": "Fictional declared source"},
                    headers=WRITE,
                )
            ).json()
            capture = BASE + f"/capture/{source['source_id']}"
            # No type/configuration: keep a pre-existing source's raw legacy object.
            legacy = await here.client.post(
                capture,
                json={
                    "id": "fictional-legacy",
                    "name": "Fictional legacy object",
                    "phone": "+919800008121",
                    "custom_fields": {"legacy_note": "Untyped legacy answer"},
                },
                headers={"x-lead-desk-key": source["token"]},
            )
            assert legacy.status_code == 202
            assert (await here.stored(legacy.json()["lead_id"])).payload["custom_fields"] == {
                "legacy_note": "Untyped legacy answer"
            }
            await choose(here, "other", "general")
            field = await here.client.put(
                BASE + "/field-definitions",
                json={
                    "tenant_id": str(here.tenant_id),
                    "command_id": str(uuid4()),
                    "expected_revision": 0,
                    "definition": {
                        "key": "custom.private_answer",
                        "label": "Private answer",
                        "type": "text",
                        "visible_to": ["admin"],
                    },
                },
                headers=WRITE,
            )
            assert field.status_code == 200
            before = await here.leads()
            blocked = await here.client.post(
                capture,
                json={
                    "id": "fictional-unmapped",
                    "name": "Fictional undeclared",
                    "phone": "+919800008122",
                    "custom_fields": {"custom.private_answer": "Must not be written"},
                },
                headers={"x-lead-desk-key": source["token"]},
            )
            assert blocked.status_code == 422 and await here.leads() == before
            path = BASE + f"/sources/{source['source_id']}/fields"
            old = (await here.client.get(path)).json()
            mapped = await here.client.put(
                path,
                json={
                    "tenant_id": str(here.tenant_id),
                    "command_id": str(uuid4()),
                    "expected_token": old["token"],
                    "mapping": {"custom.private_answer": "Declared answer"},
                },
                headers=WRITE,
            )
            assert mapped.status_code == 200
            allowed = await here.client.post(
                capture,
                json={
                    "id": "fictional-declared",
                    "name": "Fictional declared",
                    "phone": "+919800008123",
                    "Declared answer": "Admitted by the admin mapping",
                },
                headers={"x-lead-desk-key": source["token"]},
            )
            assert allowed.status_code == 202
            assert (
                await here.client.get(BASE + f"/leads/{allowed.json()['lead_id']}/fields")
            ).json()["values"]["custom.private_answer"] == "Admitted by the admin mapping"

    run(exercise())
