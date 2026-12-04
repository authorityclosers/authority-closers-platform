"""Buyer profile API, immutable decisions and real intake on disposable PostgreSQL."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select

from ac_platform.audit.models import AuditEvent
from ac_platform.lead_desk import buyer_profiles
from ac_platform.lead_desk.models import LeadEvent
from ac_platform.lead_desk.store import LeadDesk, Viewer
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_lead_os_acceptance_postgresql import BASE, ROOT, WRITE, digest, world


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


def test_manual_partial_clear_undo_retry_and_immutable_audit(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Fictional Buyer", "9876087101")
            url = f"{BASE}/leads/{lead_id}/buyer-profile"
            before = (await here.client.get(url)).json()
            assert before["profile"]["budget_max"] is None and before["event_id"] is None
            request = {
                "command_id": str(uuid4()),
                "expected_revision": before["revision"],
                "patch": {
                    "budget_min": 8000000,
                    "budget_max": 10000000,
                    "bhk_preferences": ["2_bhk"],
                    "finance_readiness": "loan_required",
                },
            }
            saved = await here.client.patch(url, json=request, headers=WRITE)
            assert saved.status_code == 200, saved.text
            first = saved.json()
            assert first["revision"] == before["revision"] + 1 and first["can_undo"]
            assert first["profile"]["budget_min"] == 8000000
            old = digest(await here.events(lead_id))
            replay = await here.client.patch(url, json=request, headers=WRITE)
            assert replay.status_code == 200 and replay.json() == first
            assert digest(await here.events(lead_id)) == old
            conflict = await here.client.patch(
                url, json={**request, "patch": {"budget_min": 1}}, headers=WRITE
            )
            assert conflict.status_code == 409
            cleared = await here.client.patch(
                url,
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": first["revision"],
                    "patch": {"budget_max": None, "bhk_preferences": []},
                },
                headers=WRITE,
            )
            assert cleared.status_code == 200, cleared.text
            second = cleared.json()
            assert second["profile"]["budget_min"] == 8000000
            assert second["profile"]["budget_max"] is None
            stale = {
                "command_id": str(uuid4()),
                "expected_revision": second["revision"],
                "event_id": first["event_id"],
            }
            assert (
                await here.client.post(url + "/undo", json=stale, headers=WRITE)
            ).status_code == 409
            undo_request = {**stale, "command_id": str(uuid4()), "event_id": second["event_id"]}
            undone = await here.client.post(url + "/undo", json=undo_request, headers=WRITE)
            assert undone.status_code == 200, undone.text
            assert undone.json()["profile"] == first["profile"] and not undone.json()["can_undo"]
            assert undone.json()["field_sources"] == first["field_sources"]
            assert (
                await here.client.post(url + "/undo", json=undo_request, headers=WRITE)
            ).json() == undone.json()
            final = digest(await here.events(lead_id))
            assert all(final[event] == value for event, value in old.items())
            async with here.setup.sessions() as db:
                audits = list(
                    await db.scalars(
                        select(AuditEvent).where(
                            AuditEvent.tenant_id == here.tenant_id,
                            AuditEvent.action == "lead_desk.buyer_profile.changed",
                        )
                    )
                )
                assert len(audits) == 3
                assert all("budget_min" not in (row.payload or {}) for row in audits)

    run(exercise())


def test_combined_validation_origin_query_and_request_collisions(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Fictional Budget", "9876087102")
            other = await here.add("Fictional Other", "9876087103")
            url = f"{BASE}/leads/{lead_id}/buyer-profile"
            initial = (await here.client.get(url)).json()
            request = {
                "command_id": str(uuid4()),
                "expected_revision": initial["revision"],
                "patch": {"budget_max": 5000000},
            }
            saved = await here.client.patch(url, json=request, headers=WRITE)
            assert saved.status_code == 200, saved.text
            now = saved.json()
            for patch in (
                {"budget_min": 6000000},
                {"budget_max": True},
                {"budget_max": 1.2},
                {"score": 100},
                {"preferred_location": "x" * 201},
                {},
            ):
                invalid = await here.client.patch(
                    url,
                    json={
                        **request,
                        "command_id": str(uuid4()),
                        "expected_revision": now["revision"],
                        "patch": patch,
                    },
                    headers=WRITE,
                )
                assert invalid.status_code == 422, invalid.text
            assert (
                await here.client.patch(
                    url, json=request, headers={**WRITE, "Origin": "https://foreign.invalid"}
                )
            ).status_code == 403
            assert (await here.client.get(url + "?tenant_id=" + str(uuid4()))).status_code == 422
            assert (
                await here.client.patch(
                    f"{BASE}/leads/{other}/buyer-profile", json=request, headers=WRITE
                )
            ).status_code == 409
            assert (await here.client.get(url)).json() == now
            # Retry ids cannot be borrowed from an unrelated lead command.
            made = await here.events(lead_id)
            captured = next(row for row in made if row.command_id and row.kind == "captured")
            assert (
                await here.client.patch(
                    url, json={**request, "command_id": str(captured.command_id)}, headers=WRITE
                )
            ).status_code == 409

    run(exercise())


@pytest.mark.parametrize(
    "role,read_status,can_edit",
    [
        ("member", 404, False),
        ("viewer", 200, False),
        ("manager", 200, True),
        ("finance", 403, False),
    ],
)
def test_profile_permissions_and_replay_reauthorization(
    postgres_harness: Engine, tmp_path: Path, role: str, read_status: int, can_edit: bool
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Fictional Permission", "9876087104")
            url = f"{BASE}/leads/{lead_id}/buyer-profile"
            initial = (await here.client.get(url)).json()
            request = {
                "command_id": str(uuid4()),
                "expected_revision": initial["revision"],
                "patch": {"occupation": "Fictional architect"},
            }
            assert (await here.client.patch(url, json=request, headers=WRITE)).status_code == 200
            person = await seed(here.setup.engine, tenant_id=here.tenant_id, role=role)
            token = await _session(here.setup, person)
            here.client.cookies.set(here.setup.settings.session_cookie_name, token)
            read = await here.client.get(url)
            assert read.status_code == read_status, read.text
            if read_status == 200:
                assert read.json()["can_edit"] == can_edit
            # Even a manager cannot replay the first actor's command.
            refused = await here.client.patch(url, json=request, headers=WRITE)
            assert refused.status_code in (403, 404, 409)
            if can_edit:
                own = {
                    **request,
                    "command_id": str(uuid4()),
                    "expected_revision": read.json()["revision"],
                }
                assert (await here.client.patch(url, json=own, headers=WRITE)).status_code == 200

    run(exercise())


def test_form_fills_never_set_fields_preserves_manual_clear_and_payload(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:

            async def ingest(record: dict[str, object], source_ref: str) -> UUID:
                async with here.setup.sessions() as db, db.begin():
                    desk = LeadDesk(
                        db,
                        Viewer(here.seller.person_id, here.tenant_id, "member", "Fictional Seller"),
                    )
                    lead, _ = await desk.ingest(
                        record,
                        source="webhook",
                        source_ref=source_ref,
                        actor=here.seller.person_id,
                        assign="me",
                    )
                    assert lead
                    return lead.id

            payload = {
                "name": "Fictional Form",
                "phone": "9876087105",
                "BHK": "2 BHK",
                "budget": "80 lakh to 1 crore",
                "project": "Fictional Towers",
            }
            lead_id = await ingest(payload, "form-1")
            url = f"{BASE}/leads/{lead_id}/buyer-profile"
            first = (await here.client.get(url)).json()
            assert first["profile"]["budget_min"] == 8000000
            assert first["profile"]["bhk_preferences"] == ["2_bhk"]
            assert first["field_sources"]["budget_min"] == "form" and not first["can_undo"]
            events = await here.events(str(lead_id))
            change = next(row for row in events if "buyer_profile" in row.data)
            assert change.data["buyer_profile"]["provenance"]["project_match"] == "deferred"
            assert change.data["buyer_profile"]["provenance"]["questions"]["budget_min"] == [
                "budget"
            ]
            cleared = await here.client.patch(
                url,
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": first["revision"],
                    "patch": {"budget_min": None, "budget_max": None},
                },
                headers=WRITE,
            )
            assert cleared.status_code == 200, cleared.text
            await ingest(
                {
                    **payload,
                    "budget": "2 crore",
                    "finance": "home loan",
                    "preferred_location": "Fictional Pune",
                },
                "form-2",
            )
            final = (await here.client.get(url)).json()
            assert final["profile"]["budget_min"] is None and final["profile"]["budget_max"] is None
            assert final["profile"]["finance_readiness"] == "loan_required"
            assert final["profile"]["preferred_location"] == "Fictional Pune"
            old = digest(await here.events(str(lead_id)))
            await ingest(payload, "form-1")  # exact original source delivery is already known
            assert digest(await here.events(str(lead_id))) == old
            repeat = next(row for row in await here.events(str(lead_id)) if row.kind == "repeat")
            assert repeat.data["payload"]["budget"] == "2 crore"

    run(exercise())


def test_concurrent_writes_and_retries_share_the_lead_lock(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = await here.add("Fictional Concurrent", "9876087106")
            url = f"{BASE}/leads/{lead_id}/buyer-profile"
            initial = (await here.client.get(url)).json()
            request = {
                "command_id": str(uuid4()),
                "expected_revision": initial["revision"],
                "patch": {"purchase_timeline": "60_90_days"},
            }
            results = await asyncio.gather(
                *[here.client.patch(url, json=request, headers=WRITE) for _ in range(2)]
            )
            assert [result.status_code for result in results] == [200, 200]
            now = (await here.client.get(url)).json()
            assert now["revision"] == initial["revision"] + 1
            competing = [
                {
                    **request,
                    "command_id": str(uuid4()),
                    "expected_revision": now["revision"],
                    "patch": {"budget_min": value},
                }
                for value in (100, 200)
            ]
            results = await asyncio.gather(
                *[here.client.patch(url, json=value, headers=WRITE) for value in competing]
            )
            assert sorted(result.status_code for result in results) == [200, 409]

    run(exercise())


def test_latest_uses_serialized_revision_instead_of_request_start_time(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead_id = UUID(await here.add("Fictional Time", "9876087107"))
            async with here.setup.sessions() as db, db.begin():
                desk = LeadDesk(
                    db, Viewer(here.seller.person_id, here.tenant_id, "member", "Fictional Seller")
                )
                first = await buyer_profiles.read(desk, lead_id)
                saved = await buyer_profiles.save(
                    desk,
                    lead_id,
                    buyer_profiles.ProfileEdit(
                        command_id=uuid4(),
                        expected_revision=first.revision,
                        patch={"occupation": "First"},
                    ),
                )
                desk.now -= timedelta(seconds=30)
                saved = await buyer_profiles.save(
                    desk,
                    lead_id,
                    buyer_profiles.ProfileEdit(
                        command_id=uuid4(),
                        expected_revision=saved.revision,
                        patch={"occupation": "Second"},
                    ),
                )
                assert saved.profile.occupation == "Second"
                assert (
                    len(
                        list(
                            await db.scalars(
                                select(LeadEvent).where(
                                    LeadEvent.lead_id == lead_id,
                                    LeadEvent.data["buyer_profile"]["version"]
                                    .as_string()
                                    .is_not(None),
                                )
                            )
                        )
                    )
                    == 2
                )

    run(exercise())


def test_system_form_capture_and_cross_tenant_isolation(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            async with here.setup.sessions() as db, db.begin():
                desk = LeadDesk(
                    db, Viewer(here.seller.person_id, here.tenant_id, "member", "Fictional Seller")
                )
                lead, _ = await desk.ingest(
                    {
                        "name": "Fictional System Form",
                        "phone": "9876087108",
                        "budget": "80 lakh",
                        "bhk": "2 BHK",
                    },
                    source="webhook",
                    actor=None,
                    assign="none",
                )
                assert lead
                lead_id = lead.id
                audit = await db.scalar(
                    select(AuditEvent).where(
                        AuditEvent.tenant_id == here.tenant_id,
                        AuditEvent.action == "lead_desk.buyer_profile.changed",
                    )
                )
                assert audit and audit.actor_type == "system" and audit.actor_person_id is None
            outsider = await seed(here.setup.engine)
            async with here.setup.sessions() as db, db.begin():
                desk = LeadDesk(
                    db,
                    Viewer(outsider.person_id, outsider.tenant_id, "admin", "Fictional Outsider"),
                )
                from ac_platform.lead_desk.errors import DeskError

                with pytest.raises(DeskError) as failure:
                    await buyer_profiles.read(desk, lead_id)
                assert failure.value.status == 404
                with pytest.raises(DeskError) as failure:
                    await buyer_profiles.save(
                        desk,
                        lead_id,
                        buyer_profiles.ProfileEdit(
                            command_id=uuid4(),
                            expected_revision=1,
                            patch={"occupation": "No access"},
                        ),
                    )
                assert failure.value.status == 404

    run(exercise())


def test_archived_binned_and_merged_profiles_cannot_be_changed(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        from ac_platform.lead_desk.errors import DeskError
        from ac_platform.lead_desk.models import Lead

        async with world(postgres_harness, tmp_path) as here:
            lead_id = UUID(await here.add("Fictional Shelved Buyer", "9876087109"))
            kept_id = UUID(await here.add("Fictional Kept Buyer", "9876087110"))
            async with here.setup.sessions() as db, db.begin():
                desk = LeadDesk(
                    db,
                    Viewer(here.setup.state.person_id, here.tenant_id, "admin", "Fictional Admin"),
                )
                lead = await db.get(Lead, lead_id)
                assert lead
                for name, value in (
                    ("archived_at", desk.now),
                    ("binned_at", desk.now),
                    ("merged_into_id", kept_id),
                ):
                    setattr(lead, name, value)
                    await db.flush()
                    assert not (await buyer_profiles.read(desk, lead_id)).can_edit
                    with pytest.raises(DeskError) as failure:
                        await buyer_profiles.save(
                            desk,
                            lead_id,
                            buyer_profiles.ProfileEdit(
                                command_id=uuid4(),
                                expected_revision=lead.revision,
                                patch={"occupation": "No edit"},
                            ),
                        )
                    assert failure.value.status in (403, 404)
                    setattr(lead, name, None)
                    await db.flush()

    run(exercise())


def test_simultaneous_different_leads_cannot_share_a_retry_id(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            leads = [
                await here.add("Fictional Retry One", "9876087111"),
                await here.add("Fictional Retry Two", "9876087112"),
            ]
            revision = [(await here.detail(lead))["lead"]["revision"] for lead in leads]
            request_id = str(uuid4())
            results = await asyncio.gather(
                *[
                    here.client.patch(
                        f"{BASE}/leads/{lead}/buyer-profile",
                        json={
                            "command_id": request_id,
                            "expected_revision": rev,
                            "patch": {"occupation": "Fictional concurrent architect"},
                        },
                        headers=WRITE,
                    )
                    for lead, rev in zip(leads, revision, strict=True)
                ]
            )
            assert sorted(result.status_code for result in results) == [200, 409]
            async with here.setup.sessions() as db:
                events = list(
                    await db.scalars(
                        select(LeadEvent).where(
                            LeadEvent.tenant_id == here.tenant_id,
                            LeadEvent.command_id == UUID(request_id),
                        )
                    )
                )
                assert len(events) == 1

    run(exercise())


def test_create_profile_atomic_retry_duplicate_and_list_summary(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            request = {
                "command_id": str(uuid4()),
                "name": "Fictional Creation",
                "phone": "9876087190",
                "assign": "me",
                "buyer_profile": {
                    "bhk_preferences": ["2_bhk"],
                    "budget_min": 8000000,
                    "budget_max": 10000000,
                    "purchase_timeline": "60_90_days",
                    "preferred_location": "Fictional Baner",
                    "occupation": "Fictional job",
                },
            }
            made = await here.client.post(f"{BASE}/leads", json=request, headers=WRITE)
            assert made.status_code == 201, made.text
            lead_id = made.json()["lead"]["lead_id"]
            url = f"{BASE}/leads/{lead_id}/buyer-profile"
            value = (await here.client.get(url)).json()
            assert value["profile"]["budget_min"] == 8000000
            assert value["field_sources"]["budget_min"] == "manual" and value["can_undo"]
            old = digest(await here.events(lead_id))
            replay = await here.client.post(f"{BASE}/leads", json=request, headers=WRITE)
            assert replay.status_code == 201 and replay.json() == made.json()
            assert digest(await here.events(lead_id)) == old
            for replacement in (
                {"name": "Changed"},
                {"buyer_profile": None},
                {"buyer_profile": {"budget_max": 100}},
            ):
                bad = await here.client.post(
                    f"{BASE}/leads", json={**request, **replacement}, headers=WRITE
                )
                assert bad.status_code == 409, bad.text
            # Another request cannot turn adding a duplicate number into a profile edit.
            duplicate = await here.client.post(
                f"{BASE}/leads", json={**request, "command_id": str(uuid4())}, headers=WRITE
            )
            assert duplicate.status_code == 409 and digest(await here.events(lead_id)) == old
            assert await here.leads() == 1
            here.as_seller()
            stolen = await here.client.post(f"{BASE}/leads", json=request, headers=WRITE)
            assert stolen.status_code == 409
            here.as_admin()
            other = await here.client.post(
                f"{BASE}/leads",
                json={"command_id": str(uuid4()), "name": "No profile", "assign": "me"},
                headers=WRITE,
            )
            assert other.status_code == 201
            page = await here.client.get(f"{BASE}/leads")
            assert page.status_code == 200, page.text
            rows = {row["lead_id"]: row for row in page.json()["leads"]}
            summary = rows[lead_id]["buyer_profile"]
            assert summary == {
                key: value["profile"][key]
                for key in (
                    "bhk_preferences",
                    "budget_min",
                    "budget_max",
                    "purchase_timeline",
                    "preferred_location",
                )
            }
            assert (
                "occupation" not in summary
                and rows[other.json()["lead"]["lead_id"]]["buyer_profile"] is None
            )
            assert made.json()["lead"]["buyer_intent_score"] is None
            # A later profile decision wins in the batch projection too.
            saved = await here.client.patch(
                url,
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": value["revision"],
                    "patch": {"budget_max": 12000000},
                },
                headers=WRITE,
            )
            assert saved.status_code == 200, saved.text
            latest = (await here.client.get(f"{BASE}/leads")).json()["leads"]
            assert (
                next(row for row in latest if row["lead_id"] == lead_id)["buyer_profile"][
                    "budget_max"
                ]
                == 12000000
            )
            final = digest(await here.events(lead_id))
            assert all(final[key] == value for key, value in old.items())

    run(exercise())


def test_invalid_create_profile_rolls_back_whole_lead(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            for profile in (
                {"budget_min": 100, "budget_max": 50},
                {"budget_max": 1.2},
                {"score": 100},
                {},
            ):
                made = await here.client.post(
                    f"{BASE}/leads",
                    json={
                        "command_id": str(uuid4()),
                        "name": "Invalid profile",
                        "buyer_profile": profile,
                    },
                    headers=WRITE,
                )
                assert made.status_code == 422, made.text
                assert await here.leads() == 0

    run(exercise())


def test_concurrent_buyer_create_command_reuse_rolls_back_loser(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            here.as_admin()
            command = str(uuid4())
            responses = await asyncio.gather(
                *(
                    here.client.post(
                        f"{BASE}/leads",
                        json={
                            "command_id": command,
                            "name": "Fictional racing buyer",
                            "phone": phone,
                            "assign": "me",
                            "buyer_profile": {"budget_max": 8000000},
                        },
                        headers=WRITE,
                    )
                    for phone in ("9876087191", "9876087192")
                )
            )
            assert sorted(response.status_code for response in responses) == [201, 409]
            assert await here.leads() == 1
            winner = next(response for response in responses if response.status_code == 201).json()
            assert winner["lead"]["buyer_profile"]["budget_max"] == 8000000

    run(exercise())
