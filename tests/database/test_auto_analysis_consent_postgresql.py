"""Analyse my calls automatically: a seller's standing consent, through the HTTP API on
PostgreSQL (owner, 26 Oct 2026: "approve standing consent for auto-analysis", v0.96).

A seller turns it on for themselves in the owner's words, for the upload terms in front
of them; each choice is an append-only audit event and the newest wins. A call they
upload marked "standing" then starts by itself, and its start names the consent it
relied on. It doesn't start when the consent is off, the words or the upload terms
changed since, or the seller's AI level is Off: the one tap stays. Fictional people
and the synthetic local providers only.
"""

from __future__ import annotations

import hashlib
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.call_ai import auto_consent
from ac_platform.call_ai.http import install_call_ai_http
from ac_platform.conversation_intelligence import auto_start, processing_plan
from ac_platform.conversation_intelligence.acquisition_sessions import MeasuredSource
from ac_platform.conversation_intelligence.models import (
    ConversationProcessingPlan,
    ConversationRun,
)
from ac_platform.conversation_intelligence.recovery_models import ConversationRetainedC5Version
from ac_platform.conversation_intelligence.retained_c5_recovery import RetainedC5RecoveryService
from ac_platform.http.routes import RouteContext
from tests.database.test_conversation_account_library_postgresql import _session
from tests.database.test_conversation_failure_observation_postgresql import seed_measured_fixture
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_submission_http_postgresql import (
    ORIGIN,
    PREFIX,
    _headers,
    _setup,
    _upload_for_read_test,
)
from tests.database.test_conversation_worker_postgresql import _reconcile, _wav_one_second_48k
from tests.database.test_lead_desk_postgresql import _organisation
from tests.unit.conversation_intelligence.test_acquisition_source import ValidationFixtureRuntime
from tests.unit.conversation_intelligence.test_alignment import _signal

WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}
LEVELS = "/v1/sales-xray/call-ai"
AUTO = LEVELS + "/auto-analysis"


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


def _install(setup: Any) -> None:
    # As the AI-on-calls tests do: this harness's own workspace is not the learner one.
    settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
    install_call_ai_http(setup.app, RouteContext(settings, setup.require_actor, setup.sessions))


async def _events(setup: Any, person: UUID, action: str) -> list[AuditEvent]:
    async with setup.sessions() as db:
        rows = await db.scalars(
            select(AuditEvent)
            .where(
                AuditEvent.tenant_id == setup.state.tenant_id,
                AuditEvent.action == action,
                *(
                    (AuditEvent.resource_id == str(person),)
                    if action == auto_consent.ACTION
                    else (AuditEvent.actor_person_id == person,)
                ),
            )
            .order_by(AuditEvent.sequence_no)
        )
        return list(rows.all())


async def _turn_on(client: httpx.AsyncClient, terms: str) -> httpx.Response:
    shown = (await client.get(AUTO)).json()["notice"]
    return await client.post(
        AUTO,
        json={
            "decision": "granted",
            "policy_sha256": shown["policy_sha256"],
            "upload_policy_sha256": terms,
            "language": "en",
        },
        headers=WRITE,
    )


def test_a_seller_turns_it_on_and_off_for_themselves(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)  # the signed-in person is an admin here
            _install(setup)
            seller = await seed(setup.engine, tenant_id=setup.state.tenant_id, role="member")
            seller_token = await _session(setup, seller)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:

                def as_(token: str) -> None:
                    client.cookies.clear()
                    client.cookies.set(setup.settings.session_cookie_name, token)

                as_(seller_token)
                first = (await client.get(AUTO)).json()
                assert (first["state"], first["can_start"]) == ("ask", False)
                assert first["notice"]["title"] == "Analyse my calls automatically"
                assert first["notice"]["text"].startswith(
                    "When I record a sales call with Sales X-Ray in "
                )
                assert "{organisation}" not in first["notice"]["text"]
                assert first["pending_languages"] == ["hi", "mr"]
                terms = (await client.get(PREFIX + "/upload-policy")).json()["policy_sha256"]

                # Words other than those shown, or a language still under review: refused.
                stale = await client.post(
                    AUTO,
                    json={
                        "decision": "granted",
                        "policy_sha256": "0" * 64,
                        "upload_policy_sha256": terms,
                    },
                    headers=WRITE,
                )
                assert stale.status_code == 409
                hindi = await client.post(
                    AUTO,
                    json={
                        "decision": "granted",
                        "policy_sha256": first["notice"]["policy_sha256"],
                        "upload_policy_sha256": terms,
                        "language": "hi",
                    },
                    headers=WRITE,
                )
                assert hindi.status_code == 422
                elsewhere = await client.post(
                    AUTO,
                    json={"decision": "withdrawn"},
                    headers={"Content-Type": "application/json"},
                )
                assert elsewhere.status_code == 403

                # A seller (not a manager) turns it on for themselves.
                on = await _turn_on(client, terms)
                assert on.status_code == 200, on.text
                assert (on.json()["state"], on.json()["can_start"]) == ("on", True)
                assert on.json()["terms_sha256"] == terms

                # The seller's AI level at Off: on, but nothing starts by itself.
                as_(setup.token)
                revision = (await client.get(LEVELS)).json()["revision"]
                off = await client.put(
                    f"{LEVELS}/people/{seller.person_id}",
                    json={"expected_revision": revision, "level": "off"},
                    headers=WRITE,
                )
                assert off.status_code == 200, off.text
                as_(seller_token)
                held = (await client.get(AUTO)).json()
                assert (held["state"], held["ai_level"], held["can_start"]) == ("on", "off", False)
                async with setup.sessions() as db:
                    assert (
                        await auto_consent.may_start(
                            db, setup.state.tenant_id, seller.person_id, terms
                        )
                        is None
                    )

                # Turned off (a double tap, one key): newest wins, both choices kept.
                once = {**WRITE, "Idempotency-Key": str(uuid4())}
                for _ in range(2):
                    withdrawn = await client.post(
                        AUTO, json={"decision": "withdrawn"}, headers=once
                    )
                    assert withdrawn.json()["state"] == "off"
                events = await _events(setup, seller.person_id, auto_consent.ACTION)
                assert [event.payload["decision"] for event in events] == ["granted", "withdrawn"]
                granted = events[0].payload
                assert granted["upload_policy_sha256"] == terms
                assert granted["notice_version"] == auto_consent.NOTICE_VERSION
                assert granted["policy_sha256"] == first["notice"]["policy_sha256"]
                # The hash covers the sealed words; the text as shown, with the name, is kept.
                assert granted["text_shown"] == first["notice"]["text"]
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_new_words_ask_again(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            _install(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                terms = (await client.get(PREFIX + "/upload-policy")).json()["policy_sha256"]
                assert (await _turn_on(client, terms)).json()["state"] == "on"
                monkeypatch.setitem(
                    auto_consent.WORDS, "en", "New words for {organisation}, not yet agreed."
                )
                again = (await client.get(AUTO)).json()
                assert (again["state"], again["can_start"]) == ("ask", False)
                async with setup.sessions() as db:
                    assert (
                        await auto_consent.may_start(
                            db, setup.state.tenant_id, setup.state.person_id, terms
                        )
                        is None
                    )
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_an_upload_relies_on_a_current_consent_only(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            _install(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)

                async def upload() -> httpx.Response:
                    data = _wav_one_second_48k()
                    headers = {**await _headers(client, data), "X-Upload-Consent": "standing"}
                    return await client.put(
                        f"{PREFIX}/submissions/{uuid4()}/source", content=data, headers=headers
                    )

                # No consent yet: the call waits for its tap.
                refused = await upload()
                assert refused.status_code == 409
                assert "Tap Analyse this call" in refused.text

                # Agreed for other upload terms: the server asks again, and it's still the tap.
                elsewhere = await _turn_on(client, "a" * 64)
                assert elsewhere.status_code == 200, elsewhere.text
                assert (elsewhere.json()["state"], elsewhere.json()["can_start"]) == ("ask", False)
                assert (await upload()).status_code == 409

                # Agreed for these terms: it's taken, and names the consent it relied on.
                terms = (await client.get(PREFIX + "/upload-policy")).json()["policy_sha256"]
                assert (await _turn_on(client, terms)).status_code == 200
                started = await upload()
                assert started.status_code == 202, started.text
                person = setup.state.person_id
                consents = await _events(setup, person, auto_consent.ACTION)
                starts = await _events(setup, person, "conversation.auto_upload_accepted")
                assert [event.payload["standing_consent_event_id"] for event in starts] == [
                    str(consents[-1].id)
                ]

                # Turned off: the next call waits for its tap again.
                await client.post(AUTO, json={"decision": "withdrawn"}, headers=WRITE)
                assert (await upload()).status_code == 409
                assert len(await _events(setup, person, "conversation.auto_upload_accepted")) == 1
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_a_personal_workspace_is_told_plainly(postgres_harness: Any, tmp_path: Path) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            _install(setup)  # no organisation: the person's own workspace
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                view = await client.get(AUTO)
                assert view.status_code == 200, view.text
                assert view.json() == {
                    "schema": "sales-xray-auto-analysis/1",
                    "state": "unavailable",
                    "can_start": False,
                }
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_the_analysis_starts_by_itself_only_on_ones_own_call_with_a_current_consent(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """The provider analysis starts when its plan is accepted: with a standing consent,
    the seller's own call's plan is accepted without a tap, and the start names the
    consent; the plan's receipt stays the plan's own."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        try:
            await _organisation(setup)
            _install(setup)
            seller = await seed(setup.engine, tenant_id=setup.state.tenant_id, role="member")
            seller_token = await _session(setup, seller)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:

                def as_(token: str) -> None:
                    client.cookies.clear()
                    client.cookies.set(setup.settings.session_cookie_name, token)

                as_(seller_token)
                path, _ = await _upload_for_read_test(setup, client)
                await _reconcile(setup.sessions, setup.state)
                recording_id = UUID((await client.get(path)).json()["recording_id"])
                await seed_measured_fixture(
                    setup.sessions,
                    SimpleNamespace(recording_id=recording_id),
                    signal_payload=_signal(
                        source_sha256=hashlib.sha256(_wav_one_second_48k()).hexdigest()
                    ),
                )
                quoted = await client.post(
                    path + "/plan/quote", headers={"Origin": ORIGIN, "Idempotency-Key": "auto"}
                )
                assert quoted.status_code == 201, quoted.text
                plan = quoted.json()

                async def accept(key: str) -> httpx.Response:
                    return await client.post(
                        path + "/plan",
                        json={
                            "plan_id": plan["id"],
                            "plan_fingerprint": plan["plan_fingerprint"],
                            "privacy_revision": plan["privacy_revision"],
                            "accepted": True,
                        },
                        headers={
                            "Origin": ORIGIN,
                            "Idempotency-Key": key,
                            "X-Upload-Consent": "standing",
                        },
                    )

                # No consent yet: it waits for the tap.
                refused = await accept("auto:1")
                assert refused.status_code == 409
                assert "Tap Analyse this call" in refused.text

                # An admin's standing consent never starts someone else's call.
                terms = (await client.get(PREFIX + "/upload-policy")).json()["policy_sha256"]
                as_(setup.token)
                assert (await _turn_on(client, terms)).status_code == 200
                theirs = await accept("auto:2")
                assert theirs.status_code == 409
                assert "your own calls" in theirs.text

                # The seller's own consent: the plan is accepted without a tap.
                as_(seller_token)
                assert (await _turn_on(client, terms)).status_code == 200
                started = await accept("auto:3")
                assert started.status_code == 202, started.text
                consent = (await _events(setup, seller.person_id, auto_consent.ACTION))[-1]
                starts = await _events(
                    setup, seller.person_id, "conversation.auto_analysis_started"
                )
                assert [event.payload for event in starts] == [
                    {"standing_consent_event_id": str(consent.id), "plan_id": plan["id"]}
                ]
        finally:
            await setup.engine.dispose()

    run(exercise())


async def _standing_call(
    setup: Any,
    client: httpx.AsyncClient,
    consent: str = "standing",
    done_at: Any = None,
    extra: dict[str, str] | None = None,
    audio: bytes | None = None,
    submission: UUID | None = None,
) -> tuple[str, UUID]:
    """The signed-in seller uploads one call marked "standing"; its audio check (C1) is then
    done, as the worker leaves it: C0/C1 checkpoints saved and the local run completed. The
    same recording every time, unless ``audio`` is given."""
    data = audio or _wav_one_second_48k()
    path = f"{PREFIX}/submissions/{submission or uuid4()}"
    headers = {**await _headers(client, data), "X-Upload-Consent": consent, **(extra or {})}
    uploaded = await client.put(path + "/source", content=data, headers=headers)
    assert uploaded.status_code == 202, uploaded.text
    await _reconcile(setup.sessions, setup.state)
    recording_id = UUID((await client.get(path)).json()["recording_id"])
    await seed_measured_fixture(
        setup.sessions,
        SimpleNamespace(recording_id=recording_id),
        signal_payload=_signal(source_sha256=hashlib.sha256(data).hexdigest()),
    )
    async with setup.sessions() as db, db.begin():
        await db.execute(
            update(ConversationRun)
            .where(ConversationRun.recording_id == recording_id)
            .values(state="completed", completed_at=done_at or setup.clock[0])
        )
    return path, recording_id


def _another_recording(last: int = 1) -> bytes:
    """The same second of sound but for its last sample: other audio."""
    return _wav_one_second_48k()[:-2] + last.to_bytes(2, "little")


async def _plans(setup: Any, recording_id: UUID) -> list[ConversationProcessingPlan]:
    async with setup.sessions() as db:
        rows = await db.scalars(
            select(ConversationProcessingPlan).where(
                ConversationProcessingPlan.recording_id == recording_id
            )
        )
        return list(rows.all())


async def _seller_with_consent(setup: Any, client: httpx.AsyncClient) -> Any:
    seller = await seed(setup.engine, tenant_id=setup.state.tenant_id, role="member")
    client.cookies.clear()
    client.cookies.set(setup.settings.session_cookie_name, await _session(setup, seller))
    terms = (await client.get(PREFIX + "/upload-policy")).json()["policy_sha256"]
    assert (await _turn_on(client, terms)).status_code == 200
    return seller


def _starter(setup: Any) -> auto_start.AutoStart:
    return auto_start.AutoStart(
        sessions=setup.sessions, runtime=setup.runtime, factory=setup.factory
    )


def test_the_server_starts_a_standing_call_once_its_audio_check_is_done(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Orchestrator, 14 Nov 2026: reports waited for the phone's background worker to come
    back and accept the plan (70-270 s and more). The server now quotes and accepts the plan
    of a call its seller's standing consent covers as soon as C1 is done, names the consent,
    and the phone's own start afterwards changes nothing."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        try:
            await _organisation(setup)
            _install(setup)
            starter = _starter(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                seller = await _seller_with_consent(setup, client)
                path, recording_id = await _standing_call(setup, client)

                assert await starter.tick(now=setup.clock[0]) == ["started"]
                (plan,) = await _plans(setup, recording_id)
                assert plan.acceptance_command_id is not None
                consent = (await _events(setup, seller.person_id, auto_consent.ACTION))[-1]
                starts = await _events(setup, seller.person_id, auto_start.STARTED)
                assert [event.payload for event in starts] == [
                    {
                        "standing_consent_event_id": str(consent.id),
                        "plan_id": str(plan.id),
                        "started_by": "server",
                    }
                ]
                # The session that uploaded the call is the one that started it.
                (uploaded,) = await _events(setup, seller.person_id, auto_start.UPLOADED)
                assert uploaded.session_id is not None
                assert starts[0].session_id == uploaded.session_id
                # Nothing left to start: a second sweep is a no-op.
                assert await starter.tick(now=setup.clock[0]) == []

                # The phone comes back late while the plan runs: its quote shows the same
                # accepted plan, and accepting it again starts nothing and records no start.
                if plan.state == "active":
                    quoted = await client.post(
                        path + "/plan/quote",
                        headers={"Origin": ORIGIN, "Idempotency-Key": "late"},
                    )
                    assert quoted.status_code in {200, 201}, quoted.text
                    shown = quoted.json()
                    assert (shown["id"], shown["accepted"]) == (str(plan.id), True)
                    again = await client.post(
                        path + "/plan",
                        json={
                            "plan_id": shown["id"],
                            "plan_fingerprint": shown["plan_fingerprint"],
                            "privacy_revision": shown["privacy_revision"],
                            "accepted": True,
                        },
                        headers={
                            "Origin": ORIGIN,
                            "Idempotency-Key": "late:accept",
                            "X-Upload-Consent": "standing",
                        },
                    )
                    assert again.status_code == 202, again.text
                    assert again.json()["id"] == str(plan.id)
                    assert len(await _plans(setup, recording_id)) == 1
                assert len(await _events(setup, seller.person_id, auto_start.STARTED)) == 1
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_without_a_current_consent_the_call_keeps_its_tap(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Consent turned off after the upload: the server starts nothing, marks the call
    waiting once, and the seller's own tap still quotes the plan."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        try:
            await _organisation(setup)
            _install(setup)
            starter = _starter(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                seller = await _seller_with_consent(setup, client)
                path, recording_id = await _standing_call(setup, client)
                withdrawn = await client.post(AUTO, json={"decision": "withdrawn"}, headers=WRITE)
                assert withdrawn.status_code == 200, withdrawn.text

                assert await starter.tick(now=setup.clock[0]) == ["waiting:consent"]
                assert await _plans(setup, recording_id) == []
                assert await starter.tick(now=setup.clock[0]) == []  # marked once
                waits = await _events(setup, seller.person_id, auto_start.WAITING)
                assert [event.payload["reason"] for event in waits] == ["consent"]
                assert await _events(setup, seller.person_id, auto_start.STARTED) == []
                # Consent is a person's to give: nothing is tried again by itself.
                later = setup.clock[0] + timedelta(minutes=40)
                assert await starter.tick(now=later) == []

                # The tap stays: the seller's own quote still works.
                quoted = await client.post(
                    path + "/plan/quote", headers={"Origin": ORIGIN, "Idempotency-Key": "tap"}
                )
                assert quoted.status_code == 201, quoted.text
                assert quoted.json()["accepted"] is False
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_a_start_refused_for_the_moment_is_tried_again_by_itself(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No room in the provider budget as a call arrives: once there is room the call starts
    by itself, with one plan. While there is none it is tried after 1, 5, 15 and 30 minutes
    more; then it keeps its tap."""

    async def exercise() -> None:
        setup = await _setup(
            postgres_harness,
            tmp_path,
            gemini=True,
            asr_provider="gemini",
            funded=True,
            asr_cost_paise=10,
        )
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        room = [False]
        read = processing_plan.budget_limits

        async def limits(*args: Any, **kwargs: Any) -> Any:
            found = await read(*args, **kwargs)
            return found if room[0] else _NoRoom(found)

        monkeypatch.setattr(processing_plan, "budget_limits", limits)
        try:
            await _organisation(setup)
            _install(setup)
            starter = _starter(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                seller = await _seller_with_consent(setup, client)
                _, recording_id = await _standing_call(setup, client)
                start, minute = setup.clock[0], timedelta(minutes=1)

                refused = ["waiting:ConversationConflict"]
                assert await starter.tick(now=start) == refused
                assert await _plans(setup, recording_id) == []
                room[0] = True
                assert await starter.tick(now=start + timedelta(seconds=30)) == []  # not yet
                assert await starter.tick(now=start + minute) == ["started"]
                (plan,) = await _plans(setup, recording_id)
                assert plan.acceptance_command_id is not None
                assert await starter.tick(now=start + 7 * minute) == []
                assert len(await _plans(setup, recording_id)) == 1
                assert len(await _events(setup, seller.person_id, auto_start.STARTED)) == 1

                # Another call, with no room at any try.
                room[0] = False
                _, tapped = await _standing_call(setup, client, audio=_another_recording())
                tried = [
                    after
                    for after in range(120)
                    if await starter.tick(now=start + after * minute) == refused
                ]
                assert tried == [0, 1, 6, 21, 51]
                assert await _plans(setup, tapped) == []
                waits = await _events(setup, seller.person_id, auto_start.WAITING)
                marks = [e.payload for e in waits if e.resource_id == str(tapped)]
                assert ["again_at" in mark for mark in marks] == [True] * 4 + [False]
                assert auto_start.starts_again(marks[0], start)
                assert not auto_start.starts_again(marks[-1], start)
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_a_start_that_breaks_is_marked_and_tried_again(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """An error nobody expected: not every three seconds and then forgotten, but tried after 1,
    5, 15 and 30 minutes more, then left as a mark the owner's count sees. The log names the
    call and the kind of error, never its text."""

    async def exercise() -> None:
        setup = await _setup(
            postgres_harness,
            tmp_path,
            gemini=True,
            asr_provider="gemini",
            funded=True,
            asr_cost_paise=10,
        )
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        broken = [True]
        accept = auto_start.AutoStart._accept

        async def breaks(*args: Any) -> Any:
            if broken[0]:
                raise RuntimeError("words from inside")
            return await accept(*args)

        monkeypatch.setattr(auto_start.AutoStart, "_accept", breaks)
        try:
            await _organisation(setup)
            _install(setup)
            starter = _starter(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                seller = await _seller_with_consent(setup, client)
                _, recording_id = await _standing_call(setup, client)
                start, minute = setup.clock[0], timedelta(minutes=1)
                assert await starter.tick(now=start) == ["error"]
                assert await starter.tick(now=start + timedelta(seconds=3)) == []
                assert f"recording={recording_id} error=RuntimeError" in caplog.text
                assert "words from inside" not in caplog.text
                broken[0] = False
                assert await starter.tick(now=start + minute) == ["started"]

                broken[0] = True
                _, lost = await _standing_call(setup, client, audio=_another_recording())
                tried = [
                    after
                    for after in range(120)
                    if await starter.tick(now=start + after * minute) == ["error"]
                ]
                assert tried == [0, 1, 6, 21, 51]
                waits = await _events(setup, seller.person_id, auto_start.WAITING)
                marks = [e.payload for e in waits if e.resource_id == str(lost)]
                assert {mark["reason"] for mark in marks} == {auto_start.UNEXPECTED}
                assert ["again_at" in mark for mark in marks] == [True] * 4 + [False]
        finally:
            await setup.engine.dispose()

    run(exercise())


class _NoRoom:
    """The budget's own limits, with nothing left to spend."""

    def __init__(self, limits: Any) -> None:
        self.cap_paise, self.ceiling_paise = limits.cap_paise, limits.ceiling_paise

    def available_paise(self, _budget: Any) -> int:
        return 0


def test_one_recording_is_analysed_once_by_itself(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The same recording sent again by its seller, while the first is being analysed or once
    it has its report: nothing starts without a tap, here or from the phone, and the tap still
    analyses it. A first one that failed does not count, nor does another seller's."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        ready: set[UUID] = set()

        async def report(_service: Any, recording: Any) -> ConversationRetainedC5Version | None:
            if recording.id not in ready:
                return None
            return ConversationRetainedC5Version(created_at=setup.clock[0])

        monkeypatch.setattr(RetainedC5RecoveryService, "latest_for_recording", report)

        async def ended(recording_id: UUID, state: str) -> None:
            async with setup.sessions() as db, db.begin():
                await db.execute(
                    update(ConversationProcessingPlan)
                    .where(ConversationProcessingPlan.recording_id == recording_id)
                    .values(state=state)
                )

        try:
            await _organisation(setup)
            _install(setup)
            starter = _starter(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                seller = await _seller_with_consent(setup, client)

                async def sent_again() -> tuple[str, UUID, list[str]]:
                    setup.clock[0] += timedelta(seconds=1)
                    path, recording_id = await _standing_call(setup, client)
                    return path, recording_id, await starter.tick(now=setup.clock[0])

                _, first, outcome = await sent_again()
                assert outcome == ["started"]
                # The first is being analysed.
                _, second, outcome = await sent_again()
                assert outcome == ["waiting:same_recording"]
                assert await _plans(setup, second) == []
                # The first failed: the recording has no report yet.
                await ended(first, "held")
                _, third, outcome = await sent_again()
                assert outcome == ["started"]
                # The third has its report.
                await ended(third, "completed")
                ready.add(third)
                path, fourth, outcome = await sent_again()
                assert outcome == ["waiting:same_recording"]
                waits = await _events(setup, seller.person_id, auto_start.WAITING)
                assert [event.payload["reason"] for event in waits] == ["same_recording"] * 2
                later = setup.clock[0] + timedelta(minutes=40)
                assert await starter.tick(now=later) == []  # marked once

                # The phone's own start, without a tap, answers the same; a tap analyses it.
                quoted = await client.post(
                    path + "/plan/quote", headers={"Origin": ORIGIN, "Idempotency-Key": "phone"}
                )
                assert quoted.status_code == 201, quoted.text
                shown = quoted.json()
                approval = {
                    "plan_id": shown["id"],
                    "plan_fingerprint": shown["plan_fingerprint"],
                    "privacy_revision": shown["privacy_revision"],
                    "accepted": True,
                }
                by_itself = await client.post(
                    path + "/plan",
                    json=approval,
                    headers={
                        "Origin": ORIGIN,
                        "Idempotency-Key": "phone:accept",
                        "X-Upload-Consent": "standing",
                    },
                )
                assert by_itself.status_code == 409, by_itself.text
                assert by_itself.json()["detail"] == (
                    "This recording is already on another of your calls. Tap Analyse the call "
                    "to analyse it again."
                )
                (plan,) = await _plans(setup, fourth)
                assert plan.acceptance_command_id is None
                tapped = await client.post(
                    path + "/plan",
                    json=approval,
                    headers={"Origin": ORIGIN, "Idempotency-Key": "tap"},
                )
                assert tapped.status_code == 202, tapped.text

                # Another seller's phone has the same recording: a call of their own.
                await _seller_with_consent(setup, client)
                _, _, outcome = await sent_again()
                assert outcome == ["started"]
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_an_older_copy_tried_again_waits_too(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An upload with no room for its start, and a newer copy of the same recording that got
    its report meanwhile: the older one's next try waits for a tap as well."""

    async def exercise() -> None:
        setup = await _setup(
            postgres_harness,
            tmp_path,
            gemini=True,
            asr_provider="gemini",
            funded=True,
            asr_cost_paise=10,
        )
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        ready: set[UUID] = set()
        room = [False]
        read = processing_plan.budget_limits

        async def limits(*args: Any, **kwargs: Any) -> Any:
            found = await read(*args, **kwargs)
            return found if room[0] else _NoRoom(found)

        async def report(_service: Any, recording: Any) -> ConversationRetainedC5Version | None:
            if recording.id not in ready:
                return None
            return ConversationRetainedC5Version(created_at=setup.clock[0])

        monkeypatch.setattr(processing_plan, "budget_limits", limits)
        monkeypatch.setattr(RetainedC5RecoveryService, "latest_for_recording", report)
        try:
            await _organisation(setup)
            _install(setup)
            starter = _starter(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                await _seller_with_consent(setup, client)
                start = setup.clock[0]
                await _standing_call(setup, client)
                assert await starter.tick(now=start) == ["waiting:ConversationConflict"]
                room[0] = True
                setup.clock[0] += timedelta(seconds=20)
                _, newer = await _standing_call(setup, client)
                assert await starter.tick(now=setup.clock[0]) == ["started"]
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(ConversationProcessingPlan)
                        .where(ConversationProcessingPlan.recording_id == newer)
                        .values(state="completed")
                    )
                ready.add(newer)
                later = start + timedelta(minutes=2)
                assert await starter.tick(now=later) == ["waiting:same_recording"]
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_out_of_minutes_nothing_is_uploaded_or_started(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """The minutes are taken when the call is uploaded, before its audio check: with none
    left the upload is refused, so there is no call for the server to start."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        try:
            await _organisation(setup)
            _install(setup)
            starter = _starter(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                seller = await _seller_with_consent(setup, client)
                # Use up the seller's minutes, one call under the 60-minute limit at a time.
                for _ in range(64):
                    async with setup.sessions() as db, db.begin():
                        sessions = setup.factory(db, setup.state.tenant_id)
                        left = await sessions.allowance(actor=seller.actor)
                        assert not left.get("unlimited"), left
                        seconds = min(int(left["available_seconds"] or 0), 3599)
                        if seconds <= 0:
                            break
                        await sessions.reserve(
                            MeasuredSource(uuid4(), "a" * 64, seconds * 1000, "b" * 64),
                            actor=seller.actor,
                        )
                data = _wav_one_second_48k()
                headers = {**await _headers(client, data), "X-Upload-Consent": "standing"}
                refused = await client.put(
                    f"{PREFIX}/submissions/{uuid4()}/source", content=data, headers=headers
                )
                assert refused.status_code in {402, 409}, refused.text
                assert await _events(setup, seller.person_id, auto_start.UPLOADED) == []
                assert await starter.tick(now=setup.clock[0]) == []
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_calls_waiting_for_a_tap_never_hide_one_that_starts_here(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The sweep fetches only calls it can start (an upload under standing consent or by an
    organisation's key): an older call waiting for its seller's tap doesn't take the batch.
    Before, it fetched the oldest no-plan calls first and looked for the upload afterwards,
    so more than a batch of tap calls in two hours hid every standing call behind them."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        try:
            await _organisation(setup)
            _install(setup)
            monkeypatch.setattr(auto_start, "BATCH", 1)
            starter = _starter(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                await _seller_with_consent(setup, client)
                earlier = setup.clock[0] - timedelta(minutes=5)
                _, tapped = await _standing_call(setup, client, "accepted", earlier)
                _, standing = await _standing_call(setup, client)

                assert await starter.tick(now=setup.clock[0]) == ["started"]
                assert len(await _plans(setup, standing)) == 1
                assert await _plans(setup, tapped) == []  # still waits for its tap
                assert await starter.tick(now=setup.clock[0]) == []
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_a_ticked_lead_call_starts_here_under_the_sellers_standing_consent(
    postgres_harness: Any, tmp_path: Path
) -> None:
    """Wise Life, 19 Nov 2026: a seller with "Analyse my calls automatically" on ticked and
    sent a 13-minute lead call; it uploaded, but only the page that sent it would accept its
    plan, and he had left it, so the call was never analysed. A lead's ticked call
    ("X-Upload-Start: on-arrival") is now covered by the seller's own standing consent when
    it is on, and starts here. A ticked call sent without it (the studio, which may still ask
    about an earlier report) and a ticked call whose seller has no consent keep their tap."""

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        try:
            await _organisation(setup)
            _install(setup)
            starter = _starter(setup)
            on_arrival = {"X-Upload-Start": "on-arrival"}
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                seller = await _seller_with_consent(setup, client)
                _, lead_call = await _standing_call(setup, client, "accepted", extra=on_arrival)
                _, studio_call = await _standing_call(setup, client, "accepted")

                assert await starter.tick(now=setup.clock[0]) == ["started"]
                (plan,) = await _plans(setup, lead_call)
                assert plan.acceptance_command_id is not None
                assert await _plans(setup, studio_call) == []
                consent = (await _events(setup, seller.person_id, auto_consent.ACTION))[-1]
                (uploaded,) = await _events(setup, seller.person_id, auto_start.UPLOADED)
                assert uploaded.payload["standing_consent_event_id"] == str(consent.id)

                # Consent off: the ticked lead call still uploads, and waits for its tap.
                withdrawn = await client.post(AUTO, json={"decision": "withdrawn"}, headers=WRITE)
                assert withdrawn.status_code == 200, withdrawn.text
                _, tapped = await _standing_call(setup, client, "accepted", extra=on_arrival)
                assert len(await _events(setup, seller.person_id, auto_start.UPLOADED)) == 1
                assert await starter.tick(now=setup.clock[0]) == []
                assert await _plans(setup, tapped) == []
        finally:
            await setup.engine.dispose()

    run(exercise())
