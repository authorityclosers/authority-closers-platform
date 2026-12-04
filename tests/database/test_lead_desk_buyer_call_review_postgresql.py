"""Review fictional saved requirement objects into profiles, without a provider."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, select, update

from ac_platform.audit.service import append_audit_event
from ac_platform.call_data.buyer_requirements import PACK_VERSION
from ac_platform.call_data.models import CallDataRun, CallObject, CallObjectDecision
from ac_platform.conversation_intelligence.models import (
    ConversationCheckpoint,
    ConversationPermission,
    ConversationRecording,
)
from ac_platform.conversation_intelligence.sensitive_segment_models import (
    ConversationSensitiveSegmentMark,
)
from ac_platform.lead_desk.models import LeadEvent
from tests.database.conversation_harness import conversation_harness
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_postgresql import application, run, seed
from tests.database.test_lead_os_acceptance_postgresql import (
    BASE,
    ROOT,
    WRITE,
    World,
    digest,
    world,
)

WORDS = "I want 2 BHK, 80 lakh, within 3 months, with a home loan."


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


async def saved_requirements(
    here: World, lead_id: str, *, words: str = WORDS, revision: str | None = None
) -> tuple[UUID, UUID, list[UUID]]:
    state = here.setup.state
    now = state.now
    async with here.setup.sessions() as db, db.begin():
        record = await application(db, state).register(
            state.actor, state.recording_intent, key=f"buyer-call-{uuid4()}"
        )
        recording = UUID(record["id"])
        revision = revision or f"buyer-fictional-revision-{recording}"
        await db.execute(
            update(ConversationRecording)
            .where(ConversationRecording.id == recording)
            .values(state="ready")
        )
        checkpoint_id, run_id, submission = uuid4(), uuid4(), uuid4()
        db.add(
            ConversationCheckpoint(
                id=checkpoint_id,
                tenant_id=state.tenant_id,
                person_id=state.person_id,
                recording_id=recording,
                cache_key=uuid4().hex * 2,
                manifest_sha256="a" * 64,
                payload_sha256="b" * 64,
                stage="C2",
                manifest={"stage": "C2"},
                payload={
                    "revision": revision,
                    "source_sha256": state.source_sha256,
                    "duration_ms": 6000,
                    "segments": [
                        {
                            "id": "buyer1",
                            "text": words,
                            "start_ms": 0,
                            "end_ms": 6000,
                            "speaker_id": "buyer",
                        }
                    ],
                },
                created_at=now,
            )
        )
        db.add(
            CallDataRun(
                id=run_id,
                tenant_id=state.tenant_id,
                recording_id=recording,
                submission_id=submission,
                person_id=state.person_id,
                pipeline="deep",
                pipeline_version=PACK_VERSION,
                taxonomy_version=PACK_VERSION,
                state="succeeded",
                trigger="operator",
                transcript_revision=revision,
                source_sha256=state.source_sha256,
                created_by="fictional-fixture",
                created_at=now,
            )
        )
        await db.flush()
        objects = []
        for index, (field, value) in enumerate(
            (
                ("bhk", {"text": "2 BHK"}),
                ("budget", {"text": "80 lakh"}),
                ("timeline", {"enum": "60_90_days"}),
                ("finance", {"enum": "loan_required"}),
            )
        ):
            object_id = uuid4()
            objects.append(object_id)
            db.add(
                CallObject(
                    id=object_id,
                    tenant_id=state.tenant_id,
                    recording_id=recording,
                    submission_id=submission,
                    person_id=state.person_id,
                    lead_id=UUID(lead_id),
                    run_id=run_id,
                    type_key=f"pack.real_estate.{field}",
                    category="need",
                    taxonomy_version=PACK_VERSION,
                    value=value,
                    display="Fictional candidate",
                    evidence=[
                        {
                            "segment_id": "buyer1",
                            "quote": words[:600],
                            "start_ms": 0,
                            "end_ms": 6000,
                            "speaker": "buyer",
                        }
                    ],
                    confidence=Decimal("0.95"),
                    basis="observed",
                    mentions=1,
                    pipeline="deep",
                    pipeline_version=PACK_VERSION,
                    transcript_revision=revision,
                    created_at=now + timedelta(milliseconds=index),
                )
            )
        db.add(
            LeadEvent(
                id=uuid4(),
                tenant_id=state.tenant_id,
                lead_id=UUID(lead_id),
                kind="call",
                data={"submission_id": str(submission), "recording": True},
                created_at=now,
            )
        )
    return recording, checkpoint_id, objects


def test_review_selected_saved_requirements_provenance_retry_and_undo(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional call buyer", "9876087201")
            await saved_requirements(here, lead)
            url = f"{BASE}/leads/{lead}/buyer-profile"
            original = (await here.client.get(url)).json()
            manual = await here.client.patch(
                url,
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": original["revision"],
                    "patch": {"bhk_preferences": ["2_bhk"], "budget_min": 8000000},
                },
                headers=WRITE,
            )
            assert manual.status_code == 200, manual.text
            before = (await here.client.get(url)).json()
            preview = await here.client.get(url + "/requirements")
            assert preview.status_code == 200, preview.text
            items = preview.json()["items"]
            assert len(items) == 4 and preview.json()["can_review"]
            assert all(item["evidence"][0]["quote"] == WORDS for item in items)
            assert (await here.client.get(url)).json() == before  # review read never writes
            old = digest(await here.events(lead))
            request = {
                "command_id": str(uuid4()),
                "expected_revision": before["revision"],
                "candidates": {item["object_id"]: item["token"] for item in items},
            }
            applied = await here.client.post(
                url + "/requirements/review", json=request, headers=WRITE
            )
            assert applied.status_code == 200, applied.text
            value = applied.json()
            assert value["profile"]["bhk_preferences"] == ["2_bhk"]
            assert value["profile"]["budget_min"] == value["profile"]["budget_max"] == 8000000
            assert value["profile"]["purchase_timeline"] == "60_90_days"
            assert value["profile"]["finance_readiness"] == "loan_required" and value["can_undo"]
            events = await here.events(lead)
            current = next(row for row in events if str(row.id) == value["event_id"])
            lineage = current.data["buyer_profile"]["provenance"]
            assert lineage["pack"] == PACK_VERSION and len(lineage["requirements"]) == 4
            assert WORDS not in str(lineage)
            replay = await here.client.post(
                url + "/requirements/review", json=request, headers=WRITE
            )
            assert replay.status_code == 200 and replay.json() == value
            assert digest(await here.events(lead)) == digest(events)
            changed = {**request, "candidates": {items[0]["object_id"]: items[0]["token"]}}
            assert (
                await here.client.post(url + "/requirements/review", json=changed, headers=WRITE)
            ).status_code == 409
            undo = await here.client.post(
                url + "/undo",
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": value["revision"],
                    "event_id": value["event_id"],
                },
                headers=WRITE,
            )
            assert undo.status_code == 200 and undo.json()["profile"] == before["profile"]
            assert undo.json()["field_sources"] == before["field_sources"]
            final = digest(await here.events(lead))
            assert all(final[key] == value for key, value in old.items())

    run(exercise())


def test_review_rechecks_stale_transcript_sensitive_marks_and_permission(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional stale buyer", "9876087202")
            recording, checkpoint_id, objects = await saved_requirements(here, lead)
            url = f"{BASE}/leads/{lead}/buyer-profile"
            initial = (await here.client.get(url + "/requirements")).json()
            request = {
                "command_id": str(uuid4()),
                "expected_revision": initial["revision"],
                "candidates": {item["object_id"]: item["token"] for item in initial["items"]},
            }
            assert len(request["candidates"]) == 4
            old = digest(await here.events(lead))
            # A new sensitive mark after preview must refuse Apply at the same lead revision.
            async with here.setup.sessions() as db, db.begin():
                audit = await append_audit_event(
                    db,
                    tenant_id=here.tenant_id,
                    actor_person_id=here.setup.state.person_id,
                    session_id=None,
                    action="test.sensitive",
                    resource_type="recording",
                    resource_id=recording,
                    payload={},
                    now=here.setup.state.now,
                )
                db.add(
                    ConversationSensitiveSegmentMark(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        recording_id=recording,
                        transcript_revision=initial["items"][0]["transcript_revision"],
                        segment_id="buyer1",
                        category="SENSITIVE_FINANCIAL",
                        action="mark",
                        source="operator",
                        actor_person_id=here.setup.state.person_id,
                        reason_ref="fictional-review",
                        audit_event_id=audit.id,
                        created_at=here.setup.state.now,
                    )
                )
            assert not (await here.client.get(url + "/requirements")).json()["items"]
            assert (
                await here.client.post(url + "/requirements/review", json=request, headers=WRITE)
            ).status_code == 409
            assert digest(await here.events(lead)) == old
            # Another call is admitted until its saved transcript changes.
            recording2, checkpoint2, _ = await saved_requirements(here, lead)
            items = (await here.client.get(url + "/requirements")).json()["items"]
            assert len(items) == 4
            async with here.setup.sessions() as db, db.begin():
                cp = await db.get(ConversationCheckpoint, checkpoint2)
                db.add(
                    ConversationCheckpoint(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        person_id=cp.person_id,
                        recording_id=recording2,
                        cache_key=uuid4().hex * 2,
                        manifest_sha256="c" * 64,
                        payload_sha256="d" * 64,
                        stage="C2",
                        payload={**cp.payload, "revision": "new-fictional-revision"},
                        created_at=cp.created_at + timedelta(seconds=1),
                    )
                )
            assert not (await here.client.get(url + "/requirements")).json()["items"]
            stale = {**request, "candidates": {item["object_id"]: item["token"] for item in items}}
            assert (
                await here.client.post(url + "/requirements/review", json=stale, headers=WRITE)
            ).status_code == 409
            # Permission expiry or erasure also hides all candidates, with no write.
            recording3, _, _ = await saved_requirements(here, lead)
            assert len((await here.client.get(url + "/requirements")).json()["items"]) == 4
            async with here.setup.sessions() as db, db.begin():
                permission_id = await db.scalar(
                    select(ConversationRecording.permission_id).where(
                        ConversationRecording.id == recording3
                    )
                )
                await db.execute(
                    update(ConversationPermission)
                    .where(ConversationPermission.id == permission_id)
                    .values(revoked_at=here.setup.state.now)
                )
            assert not (await here.client.get(url + "/requirements")).json()["items"]
            assert digest(await here.events(lead)) != old  # fixture-only appended call links
            assert (await here.client.get(url)).json()["profile"]["budget_max"] is None

    run(exercise())


def test_review_scope_revision_selection_and_manual_values(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional scoped buyer", "9876087203")
            other = await here.add("Fictional unrelated buyer", "9876087204")
            await saved_requirements(here, lead)
            url = f"{BASE}/leads/{lead}/buyer-profile"
            before = (await here.client.get(url)).json()
            manual = await here.client.patch(
                url,
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": before["revision"],
                    "patch": {
                        "budget_min": 9000000,
                        "budget_max": 10000000,
                        "preferred_location": "Fictional Pune",
                    },
                },
                headers=WRITE,
            )
            assert manual.status_code == 200
            view = (await here.client.get(url + "/requirements")).json()
            finance = next(item for item in view["items"] if item["label"] == "Finance readiness")
            command = {
                "command_id": str(uuid4()),
                "expected_revision": view["revision"],
                "candidates": {finance["object_id"]: finance["token"]},
            }
            old = digest(await here.events(lead))
            invalid = await here.client.post(
                url + "/requirements/review",
                json={**command, "expected_revision": before["revision"]},
                headers=WRITE,
            )
            assert invalid.status_code == 409
            assert (
                await here.client.post(
                    f"{BASE}/leads/{other}/buyer-profile/requirements/review",
                    json=command,
                    headers=WRITE,
                )
            ).status_code in {403, 409}
            assert (
                await here.client.get(url + "/requirements?tenant_id=" + str(uuid4()))
            ).status_code == 422
            assert (
                await here.client.post(
                    url + "/requirements/review",
                    json=command,
                    headers={**WRITE, "Origin": "https://foreign.invalid"},
                )
            ).status_code == 403
            for bad in ({"candidates": {}}, {"values": {"budget_max": 1}}):
                assert (
                    await here.client.post(
                        url + "/requirements/review", json={**command, **bad}, headers=WRITE
                    )
                ).status_code == 422
            forged = {**command, "candidates": {finance["object_id"]: "0" * 64}}
            assert (
                await here.client.post(url + "/requirements/review", json=forged, headers=WRITE)
            ).status_code == 409
            assert digest(await here.events(lead)) == old
            applied = await here.client.post(
                url + "/requirements/review", json=command, headers=WRITE
            )
            assert applied.status_code == 200, applied.text
            value = applied.json()
            assert value["profile"]["finance_readiness"] == "loan_required"
            assert (
                value["profile"]["budget_min"] == 9000000
                and value["profile"]["preferred_location"] == "Fictional Pune"
            )
            assert value["field_sources"]["budget_min"] == "manual"
            # A later person's edit makes the call review's undo stale.
            later = await here.client.patch(
                url,
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": value["revision"],
                    "patch": {"finance_readiness": "self_funded"},
                },
                headers=WRITE,
            )
            assert later.status_code == 200
            assert (
                await here.client.post(
                    url + "/undo",
                    json={
                        "command_id": str(uuid4()),
                        "expected_revision": later.json()["revision"],
                        "event_id": value["event_id"],
                    },
                    headers=WRITE,
                )
            ).status_code == 409

    run(exercise())


def test_current_objects_long_saved_quotes_and_readonly_roles(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional private buyer", "9876087205")
            recording, _, object_ids = await saved_requirements(
                here, lead, words=WORDS + " Fictional context." * 40
            )
            url = f"{BASE}/leads/{lead}/buyer-profile/requirements"
            first = (await here.client.get(url)).json()
            assert len(first["items"]) == 4
            assert all(len(item["evidence"][0]["quote"]) == 600 for item in first["items"])
            rejected_id = uuid4()
            async with here.setup.sessions() as db, db.begin():
                old = await db.get(CallObject, object_ids[0])
                data = {
                    column.key: getattr(old, column.key) for column in CallObject.__table__.columns
                }
                replacement = uuid4()
                db.add(
                    CallObject(
                        **{
                            **data,
                            "id": replacement,
                            "supersedes_id": old.id,
                            "created_at": old.created_at + timedelta(seconds=1),
                        }
                    )
                )
                db.add(
                    CallObjectDecision(
                        id=rejected_id,
                        tenant_id=here.tenant_id,
                        object_id=object_ids[1],
                        recording_id=recording,
                        lead_id=UUID(lead),
                        decision="rejected",
                        actor="person",
                        person_id=here.seller.person_id,
                        command_id=uuid4(),
                        created_at=here.setup.state.now,
                    )
                )
                # Privacy erasure is the only supported mutation to an object.
                await db.execute(
                    update(CallObject)
                    .where(CallObject.id == object_ids[2])
                    .values(
                        erased_at=here.setup.state.now,
                        value=None,
                        display=None,
                        evidence=None,
                    )
                )
            current = (await here.client.get(url)).json()
            assert {item["object_id"] for item in current["items"]} == {
                str(replacement),
                str(object_ids[3]),
            }
            # A delayed acceptance supersedes rejection despite an earlier request timestamp.
            async with here.setup.sessions() as db, db.begin():
                db.add(
                    CallObjectDecision(
                        id=uuid4(),
                        tenant_id=here.tenant_id,
                        object_id=object_ids[1],
                        recording_id=recording,
                        lead_id=UUID(lead),
                        decision="accepted",
                        actor="person",
                        person_id=here.seller.person_id,
                        command_id=uuid4(),
                        supersedes_id=rejected_id,
                        created_at=here.setup.state.now - timedelta(seconds=1),
                    )
                )
            accepted = (await here.client.get(url)).json()["items"]
            assert {item["object_id"] for item in accepted} == {
                str(replacement),
                str(object_ids[1]),
                str(object_ids[3]),
            }
            command = {
                "command_id": str(uuid4()),
                "expected_revision": first["revision"],
                "candidates": {first["items"][0]["object_id"]: first["items"][0]["token"]},
            }
            viewer = await seed(here.setup.engine, tenant_id=here.tenant_id, role="viewer")
            here.client.cookies.set(
                here.setup.settings.session_cookie_name, await _session(here.setup, viewer)
            )
            read_only = await here.client.get(url)
            assert read_only.status_code == 200, read_only.text
            assert not read_only.json()["items"] and not read_only.json()["can_review"]
            assert (
                await here.client.post(url + "/review", json=command, headers=WRITE)
            ).status_code == 403
            # An unrelated workspace cannot discover quotes or object identities.
            stranger = await seed(here.setup.engine, role="admin")
            here.client.cookies.set(
                here.setup.settings.session_cookie_name, await _session(here.setup, stranger)
            )
            assert (await here.client.get(url)).status_code in {403, 404}

    run(exercise())


def test_reused_transcript_marks_and_explicit_releases(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional reused buyer", "9876087206")
            first, _, _ = await saved_requirements(here, lead, revision="shared-fictional-buyer")
            await saved_requirements(here, lead, revision="shared-fictional-buyer")
            url = f"{BASE}/leads/{lead}/buyer-profile/requirements"
            assert len((await here.client.get(url)).json()["items"]) == 8
            mark_ids = []
            async with here.setup.sessions() as db, db.begin():
                for category in ("SENSITIVE_FINANCIAL", "SENSITIVE_LEGAL"):
                    audit = await append_audit_event(
                        db,
                        tenant_id=here.tenant_id,
                        actor_person_id=here.setup.state.person_id,
                        session_id=None,
                        action="test.sensitive",
                        resource_type="recording",
                        resource_id=first,
                        payload={},
                        now=here.setup.state.now,
                    )
                    mark_id = uuid4()
                    mark_ids.append(mark_id)
                    db.add(
                        ConversationSensitiveSegmentMark(
                            id=mark_id,
                            tenant_id=here.tenant_id,
                            recording_id=first,
                            transcript_revision="shared-fictional-buyer",
                            segment_id="buyer1",
                            category=category,
                            action="mark",
                            source="operator",
                            actor_person_id=here.setup.state.person_id,
                            reason_ref="fictional-reuse",
                            audit_event_id=audit.id,
                            created_at=here.setup.state.now,
                        )
                    )
            assert not (await here.client.get(url)).json()["items"]
            for index, category in enumerate(("SENSITIVE_FINANCIAL", "SENSITIVE_LEGAL")):
                async with here.setup.sessions() as db, db.begin():
                    audit = await append_audit_event(
                        db,
                        tenant_id=here.tenant_id,
                        actor_person_id=here.setup.state.person_id,
                        session_id=None,
                        action="test.release",
                        resource_type="recording",
                        resource_id=first,
                        payload={},
                        now=here.setup.state.now,
                    )
                    db.add(
                        ConversationSensitiveSegmentMark(
                            id=uuid4(),
                            tenant_id=here.tenant_id,
                            recording_id=first,
                            transcript_revision="shared-fictional-buyer",
                            segment_id="buyer1",
                            category=category,
                            action="release",
                            supersedes_mark_id=mark_ids[index],
                            source="operator",
                            actor_person_id=here.setup.state.person_id,
                            reason_ref="fictional-release",
                            audit_event_id=audit.id,
                            created_at=here.setup.state.now + timedelta(seconds=index + 1),
                        )
                    )
                items = (await here.client.get(url)).json()["items"]
                assert len(items) == (0 if index == 0 else 8)

    run(exercise())


def test_conflicting_saved_requirements_refuse_the_entire_review(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional conflicting buyer", "9876087207")
            _, _, objects = await saved_requirements(here, lead)
            # Contradictory model output stays a draft for a person to resolve.
            async with here.setup.sessions() as db, db.begin():
                original = await db.get(CallObject, objects[1])
                data = {
                    column.key: getattr(original, column.key)
                    for column in CallObject.__table__.columns
                }
                db.add(
                    CallObject(
                        **{
                            **data,
                            "id": uuid4(),
                            "value": {"text": "90 lakh"},
                            "display": "Fictional contradictory budget",
                            "created_at": original.created_at + timedelta(seconds=1),
                        }
                    )
                )
            url = f"{BASE}/leads/{lead}/buyer-profile"
            before = (await here.client.get(url)).json()
            view = (await here.client.get(url + "/requirements")).json()
            budgets = [item for item in view["items"] if item["label"] == "Buyer budget"]
            assert len(budgets) == 2
            old = digest(await here.events(lead))
            result = await here.client.post(
                url + "/requirements/review",
                json={
                    "command_id": str(uuid4()),
                    "expected_revision": view["revision"],
                    "candidates": {item["object_id"]: item["token"] for item in budgets},
                },
                headers=WRITE,
            )
            assert result.status_code == 422, result.text
            assert (await here.client.get(url)).json() == before
            assert digest(await here.events(lead)) == old

    run(exercise())
