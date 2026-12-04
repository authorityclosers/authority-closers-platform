"""Fictional retained call -> local fake provider -> saved objects -> review -> undo.

No objects are seeded: both real runners must create them. All rows live in a
disposable loopback database; the provider fake never accesses the network.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, func, insert, select, update
from sqlalchemy.orm import sessionmaker

from ac_platform.audit.service import append_audit_event
from ac_platform.call_data import engine, facts, packs
from ac_platform.call_data.buyer_requirements import PACK_VERSION
from ac_platform.call_data.deep_runner import process_deep_call
from ac_platform.call_data.models import CallDataRun, CallObject, CallObjectDecision
from ac_platform.call_data.provider import Answer
from ac_platform.call_data.runner import process_call, run_pass
from ac_platform.call_data.settings import DEFAULTS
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
from tests.database.test_conversation_postgresql import application, run
from tests.database.test_lead_os_acceptance_postgresql import (
    BASE,
    ROOT,
    WRITE,
    World,
    digest,
    world,
)

WORDS = "I want 2 BHK, 80 lakh, within 3 months, with a home loan."
ANSWER = {
    "speakers": [{"speaker_id": "buyer", "role": "prospect"}],
    "facts": [
        {
            "type": f"pack.real_estate.{field}",
            "value": value,
            "confidence": 0.95,
            "basis": "observed",
            "segments": ["buyer1"],
        }
        for field, value in (
            ("bhk", {"text": "2 BHK"}),
            ("budget", {"text": "80 lakh"}),
            ("timeline", {"enum": "60_90_days"}),
            ("finance", {"enum": "loan_required"}),
        )
    ]
    + [
        {
            "type": "need.primary_pain",
            "value": {"text": "Needs a larger home"},
            "confidence": 0.8,
            "basis": "observed",
            "segments": ["buyer1"],
        }
    ],
}


@pytest.fixture(scope="module")
def postgres_harness() -> Iterator[Engine]:
    yield from conversation_harness(ROOT)


class Model:
    def __init__(self, hook: Callable[[], None] | None = None) -> None:
        self.requests: list[dict[str, Any]] = []
        self.hook = hook

    def generate_json(self, **request: Any) -> Answer:
        self.requests.append(request)
        if "labels" in request["schema"]["properties"]:
            return Answer({"labels": []}, {})
        if self.hook:
            self.hook()
        return Answer(ANSWER, {"promptTokenCount": 1000, "candidatesTokenCount": 500})


async def seed_call(here: World, lead: str, *, revision: str | None = None) -> engine.Call:
    state = here.setup.state
    async with here.setup.sessions() as db, db.begin():
        record = await application(db, state).register(
            state.actor, state.recording_intent, key=f"runtime-buyer-{uuid4()}"
        )
        recording = UUID(record["id"])
        now = datetime.now(UTC)
        checkpoint, submission = uuid4(), uuid4()
        revision = revision or f"fictional-runtime-{recording}"
        await db.execute(
            update(ConversationRecording)
            .where(ConversationRecording.id == recording)
            .values(state="ready")
        )
        db.add(
            ConversationCheckpoint(
                id=checkpoint,
                tenant_id=here.tenant_id,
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
                            "text": WORDS,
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
            LeadEvent(
                id=uuid4(),
                tenant_id=here.tenant_id,
                lead_id=UUID(lead),
                kind="call",
                data={"submission_id": str(submission), "recording": True},
                created_at=now,
            )
        )
    return engine.Call(
        here.tenant_id,
        recording,
        state.person_id,
        checkpoint,
        revision,
        state.source_sha256,
        6000,
        now,
        submission_id=submission,
    )


def configure(db: Engine, tenants: list[UUID]) -> dict[str, Any]:
    with db.begin() as connection:
        engine.save_settings(
            connection,
            {**DEFAULTS, "buyer_requirements": {"tenant_ids": [str(tenant) for tenant in tenants]}},
            person_id=None,
            now=datetime.now(UTC),
        )
        return engine.read_settings(connection)[0]


def process(db: Engine, call: engine.Call, model: Model, pipeline: str = "fast") -> dict[str, Any]:
    with db.connect() as connection:
        config, _ = engine.read_settings(connection)
    kwargs = dict(
        settings=config,
        apply=True,
        trigger="operator",
        created_by="test:buyer-runtime",
        model_client=model,
        test_sources=set(),
    )
    sessions = sessionmaker(db, expire_on_commit=False)
    if pipeline == "deep":
        return process_deep_call(sessions, call, storage_root=None, **kwargs)
    return process_call(sessions, call, **kwargs)


async def mark_data(
    here: World,
    call: engine.Call,
    *,
    category: str = "SENSITIVE_FINANCIAL",
    release: UUID | None = None,
) -> dict[str, Any]:
    async with here.setup.sessions() as db, db.begin():
        audit = await append_audit_event(
            db,
            tenant_id=here.tenant_id,
            actor_person_id=here.setup.state.person_id,
            session_id=None,
            action="test.sensitive",
            resource_type="recording",
            resource_id=call.recording_id,
            payload={},
            now=datetime.now(UTC),
        )
    return dict(
        id=uuid4(),
        tenant_id=here.tenant_id,
        recording_id=call.recording_id,
        transcript_revision=call.transcript_revision,
        segment_id="buyer1",
        category=category,
        action="release" if release else "mark",
        supersedes_mark_id=release,
        source="operator",
        actor_person_id=here.setup.state.person_id,
        reason_ref="fictional-runtime",
        audit_event_id=audit.id,
        created_at=datetime.now(UTC),
    )


def append_mark(db: Engine, values: dict[str, Any]) -> None:
    with db.begin() as connection:
        connection.execute(insert(ConversationSensitiveSegmentMark).values(**values))


@pytest.mark.parametrize("pipeline", ["fast", "deep"])
def test_real_runner_objects_review_retry_and_undo(
    postgres_harness: Engine, tmp_path: Path, pipeline: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional runtime buyer", "9876087301")
            call = await seed_call(here, lead)
            configure(postgres_harness, [here.tenant_id])
            url = f"{BASE}/leads/{lead}/buyer-profile"
            before = (await here.client.get(url)).json()
            history = digest(await here.events(lead))
            model = Model()
            result = process(postgres_harness, call, model, pipeline)
            assert result["outcome"] == "succeeded", result
            assert result["lead_written"] == 0
            assert (await here.client.get(url)).json() == before
            assert digest(await here.events(lead)) == history  # no automatic profile/lead write
            schema = model.requests[0]["schema"]
            keys = schema["properties"]["facts"]["items"]["properties"]["type"]["enum"]
            assert set(keys) >= packs.BUYER_KEYS
            assert "Never a seller's quote" in model.requests[0]["system"]
            with postgres_harness.connect() as connection:
                rows = connection.execute(
                    select(CallObject.__table__).where(
                        CallObject.recording_id == call.recording_id,
                        CallObject.type_key.in_(packs.BUYER_KEYS),
                    )
                ).all()
                assert len(rows) == 4
                assert all(row.taxonomy_version == PACK_VERSION and row.run_id for row in rows)
                assert all(row.evidence[0]["quote"] == WORDS for row in rows)
                assert (
                    connection.scalar(
                        select(func.count())
                        .select_from(CallObjectDecision)
                        .where(CallObjectDecision.object_id.in_([row.id for row in rows]))
                    )
                    == 0
                )
                runs = connection.execute(
                    select(CallDataRun.__table__).where(
                        CallDataRun.recording_id == call.recording_id
                    )
                ).all()
                assert {row.state for row in runs} == {"running", "succeeded"}
                assert all(row.taxonomy_version == packs.COMBINED_VERSION for row in runs)
                assert all(row.counts["registry"]["packs"] == [PACK_VERSION] for row in runs)
                assert runs[0].prompt_sha256 and len(runs[0].prompt_sha256) == 64
                generic = facts.lead_facts(
                    connection, here.tenant_id, UUID(lead), {"name": "buyer"}
                )
                assert all(not item["type"].startswith("pack.") for item in generic["facts"])
                assert any(item["type"] == "need.primary_pain" for item in generic["questions"])
                with pytest.raises(facts.FactsError):
                    facts.plan_decision(
                        connection,
                        tenant_id=here.tenant_id,
                        object_id=rows[0].id,
                        person_id=here.seller.person_id,
                        decision="accepted",
                        value=None,
                        command_id=uuid4(),
                        now=datetime.now(UTC),
                    )
            view = (await here.client.get(url + "/requirements")).json()
            assert len(view["items"]) == 4
            command = {
                "command_id": str(uuid4()),
                "expected_revision": view["revision"],
                "candidates": {item["object_id"]: item["token"] for item in view["items"]},
            }
            applied = await here.client.post(
                url + "/requirements/review", json=command, headers=WRITE
            )
            assert applied.status_code == 200, applied.text
            value = applied.json()
            assert value["profile"]["bhk_preferences"] == ["2_bhk"]
            assert value["profile"]["budget_min"] == value["profile"]["budget_max"] == 8000000
            assert value["profile"]["purchase_timeline"] == "60_90_days"
            assert value["profile"]["finance_readiness"] == "loan_required"
            events = await here.events(lead)
            stored = next(event for event in events if str(event.id) == value["event_id"])
            assert len(stored.data["buyer_profile"]["provenance"]["requirements"]) == 4
            assert WORDS not in str(stored.data)
            retry = await here.client.post(
                url + "/requirements/review", json=command, headers=WRITE
            )
            assert retry.status_code == 200 and retry.json() == value
            assert digest(await here.events(lead)) == digest(events)
            undo_command = {
                "command_id": str(uuid4()),
                "expected_revision": value["revision"],
                "event_id": value["event_id"],
            }
            undo = await here.client.post(url + "/undo", json=undo_command, headers=WRITE)
            assert undo.status_code == 200, undo.text
            assert undo.json()["profile"] == before["profile"]
            assert digest((await here.events(lead))[: len(events)]) == digest(events)

    run(exercise())


@pytest.mark.parametrize("pipeline", ["fast", "deep"])
@pytest.mark.parametrize("boundary", ["default", "wrong_tenant", "unlinked"])
def test_pack_is_absent_without_tenant_and_lead_opt_in(
    postgres_harness: Engine, tmp_path: Path, pipeline: str, boundary: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional generic call", "9876087302")
            call = await seed_call(here, lead)
            configure(
                postgres_harness,
                []
                if boundary == "default"
                else [uuid4() if boundary == "wrong_tenant" else here.tenant_id],
            )
            if boundary == "unlinked":
                call.submission_id = None
            model = Model()
            result = process(postgres_harness, call, model, pipeline)
            assert result["outcome"] == "succeeded", result
            assert "pack.real_estate" not in model.requests[0]["system"]
            with postgres_harness.connect() as connection:
                assert (
                    connection.scalar(
                        select(func.count())
                        .select_from(CallObject)
                        .where(
                            CallObject.recording_id == call.recording_id,
                            CallObject.type_key.in_(packs.BUYER_KEYS),
                        )
                    )
                    == 0
                )

    run(exercise())


@pytest.mark.parametrize("pipeline", ["fast", "deep"])
@pytest.mark.parametrize("boundary", ["permission", "stale", "sensitive", "pack_removed"])
def test_provider_time_changes_refuse_atomic_save(
    postgres_harness: Engine, tmp_path: Path, pipeline: str, boundary: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional fenced call", "9876087303")
            call = await seed_call(here, lead)
            configure(postgres_harness, [here.tenant_id])
            mark = await mark_data(here, call)

            def change() -> None:
                if boundary == "pack_removed":
                    configure(postgres_harness, [])
                elif boundary == "sensitive":
                    append_mark(postgres_harness, mark)
                else:
                    with postgres_harness.begin() as connection:
                        if boundary == "permission":
                            connection.execute(
                                update(ConversationPermission)
                                .where(ConversationPermission.id == here.setup.state.permission_id)
                                .values(revoked_at=datetime.now(UTC))
                            )
                        else:
                            old = connection.execute(
                                select(ConversationCheckpoint.__table__).where(
                                    ConversationCheckpoint.id == call.checkpoint_id
                                )
                            ).one()
                            data = dict(old._mapping)
                            connection.execute(
                                insert(ConversationCheckpoint).values(
                                    **{
                                        **data,
                                        "id": uuid4(),
                                        "cache_key": uuid4().hex * 2,
                                        "payload": {**old.payload, "revision": "fictional-newer"},
                                        "created_at": datetime.now(UTC) + timedelta(seconds=1),
                                    }
                                )
                            )

            result = process(postgres_harness, call, Model(change), pipeline)
            assert result["outcome"].startswith("skipped:refused_"), result
            with postgres_harness.connect() as connection:
                assert (
                    connection.scalar(
                        select(func.count())
                        .select_from(CallObject)
                        .where(CallObject.recording_id == call.recording_id)
                    )
                    == 0
                )
                runs = (
                    connection.execute(
                        select(CallDataRun.state).where(
                            CallDataRun.recording_id == call.recording_id
                        )
                    )
                    .scalars()
                    .all()
                )
                assert sorted(runs) == ["running", "skipped"]

    run(exercise())


@pytest.mark.parametrize("pipeline", ["fast", "deep"])
def test_shared_sensitive_marks_explicit_release_and_stale_review(
    postgres_harness: Engine, tmp_path: Path, pipeline: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional shared call", "9876087304")
            revision = f"shared-runtime-buyer-{uuid4()}"
            first = await seed_call(here, lead, revision=revision)
            second = await seed_call(here, lead, revision=revision)
            configure(postgres_harness, [here.tenant_id])
            financial = await mark_data(here, first)
            legal = await mark_data(here, first, category="SENSITIVE_LEGAL")
            append_mark(postgres_harness, financial)
            append_mark(postgres_harness, legal)
            # A release in a different category cannot unhide an unreleased mark.
            append_mark(postgres_harness, await mark_data(here, first, release=financial["id"]))
            model = Model()
            assert (
                process(postgres_harness, second, model, pipeline)["skipped"] == "no_conversation"
            )
            assert not model.requests
            append_mark(
                postgres_harness,
                await mark_data(here, first, category="SENSITIVE_LEGAL", release=legal["id"]),
            )
            released = process(postgres_harness, first, Model(), pipeline)
            assert released.get("outcome") == "succeeded", released
            url = f"{BASE}/leads/{lead}/buyer-profile"
            view = (await here.client.get(url + "/requirements")).json()
            assert len(view["items"]) == 4
            # A new shared-upload mark hides already saved candidates and refuses an old token.
            append_mark(postgres_harness, await mark_data(here, second))
            assert not (await here.client.get(url + "/requirements")).json()["items"]
            command = {
                "command_id": str(uuid4()),
                "expected_revision": view["revision"],
                "candidates": {item["object_id"]: item["token"] for item in view["items"]},
            }
            assert (
                await here.client.post(url + "/requirements/review", json=command, headers=WRITE)
            ).status_code == 409
            other = await here.add("Fictional wrong lead", "9876087305")
            assert (
                await here.client.post(
                    f"{BASE}/leads/{other}/buyer-profile/requirements/review",
                    json=command,
                    headers=WRITE,
                )
            ).status_code in {403, 409}

    run(exercise())


def test_deep_supersession_invalidates_preview_without_overwriting_profile(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional improved call", "9876087306")
            call = await seed_call(here, lead)
            configure(postgres_harness, [here.tenant_id])
            assert process(postgres_harness, call, Model())["outcome"] == "succeeded"
            url = f"{BASE}/leads/{lead}/buyer-profile"
            before = (await here.client.get(url)).json()
            fast = (await here.client.get(url + "/requirements")).json()
            assert len(fast["items"]) == 4
            deep_result = process(postgres_harness, call, Model(), "deep")
            assert deep_result["outcome"] == "succeeded", deep_result
            after = (await here.client.get(url + "/requirements")).json()
            assert len(after["items"]) == 4
            assert {item["object_id"] for item in fast["items"]}.isdisjoint(
                item["object_id"] for item in after["items"]
            )
            with postgres_harness.connect() as connection:
                assert (
                    connection.scalar(
                        select(func.count())
                        .select_from(CallObject)
                        .where(
                            CallObject.recording_id == call.recording_id,
                            CallObject.type_key.in_(packs.BUYER_KEYS),
                            CallObject.supersedes_id.is_not(None),
                        )
                    )
                    == 4
                )
            command = {
                "command_id": str(uuid4()),
                "expected_revision": fast["revision"],
                "candidates": {item["object_id"]: item["token"] for item in fast["items"]},
            }
            result = await here.client.post(
                url + "/requirements/review", json=command, headers=WRITE
            )
            assert result.status_code == 409
            assert (await here.client.get(url)).json() == before

    run(exercise())


def test_future_pack_versions_are_not_reinterpreted_by_current_profile_review(
    postgres_harness: Engine, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional future pack", "9876087308")
            call = await seed_call(here, lead)
            configure(postgres_harness, [here.tenant_id])
            assert process(postgres_harness, call, Model())["outcome"] == "succeeded"
            url = f"{BASE}/leads/{lead}/buyer-profile"
            view = (await here.client.get(url + "/requirements")).json()
            with postgres_harness.begin() as connection:
                obj = connection.execute(
                    select(CallObject.__table__).where(
                        CallObject.id == UUID(view["items"][0]["object_id"])
                    )
                ).one()
                connection.execute(
                    insert(CallObject).values(
                        **{
                            **dict(obj._mapping),
                            "id": uuid4(),
                            "supersedes_id": obj.id,
                            "taxonomy_version": "buyer-requirements/999",
                            "created_at": datetime.now(UTC),
                        }
                    )
                )
            assert len((await here.client.get(url + "/requirements")).json()["items"]) == 3
            command = {
                "command_id": str(uuid4()),
                "expected_revision": view["revision"],
                "candidates": {item["object_id"]: item["token"] for item in view["items"]},
            }
            assert (
                await here.client.post(url + "/requirements/review", json=command, headers=WRITE)
            ).status_code == 409

    run(exercise())


@pytest.mark.parametrize("boundary", ["off", "budget"])
def test_opt_in_does_not_bypass_pipeline_or_budget_gates(
    postgres_harness: Engine, tmp_path: Path, boundary: str
) -> None:
    async def exercise() -> None:
        async with world(postgres_harness, tmp_path) as here:
            lead = await here.add("Fictional capped call", "9876087307")
            call = await seed_call(here, lead)
            with postgres_harness.begin() as connection:
                engine.save_settings(
                    connection,
                    {
                        "buyer_requirements": {"tenant_ids": [str(here.tenant_id)]},
                        **{
                            p: {"enabled": boundary != "off", "daily_cap_inr": 0}
                            for p in ("fast", "deep")
                        },
                    },
                    person_id=None,
                    now=datetime.now(UTC),
                )
            model = Model()
            args = SimpleNamespace(pipeline="both", backfill=False, recording=call.recording_id)
            lines = run_pass(
                sessionmaker(postgres_harness), args, model, created_by="test:pack-gates"
            )
            suffix = "pipeline_off" if boundary == "off" else "daily_cap"
            assert [line["stopped"] for line in lines] == [f"fast_{suffix}", f"deep_{suffix}"]
            assert not model.requests
            with postgres_harness.connect() as connection:
                assert (
                    connection.scalar(
                        select(func.count())
                        .select_from(CallDataRun)
                        .where(CallDataRun.recording_id == call.recording_id)
                    )
                    == 0
                )

    run(exercise())
