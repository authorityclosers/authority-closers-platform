"""The transcript asked for early: the same readers, the same shape and the same guards."""

from __future__ import annotations

import hashlib
import hmac
import secrets
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest

from ac_platform.conversation_intelligence import sensitive_terms
from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from ac_platform.conversation_intelligence.processing_plan import ProcessingPlanScheduler
from ac_platform.conversation_intelligence.sensitive_segments import WITHHELD_MARKER
from ac_platform.identity.models import Session as IdentitySession
from ac_platform.tenancy.models import Organisation
from tests.database.test_conversation_failure_observation_postgresql import seed_measured_fixture
from tests.database.test_conversation_postgresql import run, seed
from tests.database.test_conversation_reporting_pipeline_postgresql import ReportingBroker
from tests.database.test_conversation_submission_http_postgresql import (
    ORIGIN,
    _setup,
    _sign_in,
    _upload_for_read_test,
)
from tests.database.test_conversation_worker_postgresql import (
    _postgres_harness,
    _reconcile,
    _wav_one_second_48k,
)
from tests.unit.conversation_intelligence.test_acquisition_source import ValidationFixtureRuntime
from tests.unit.conversation_intelligence.test_alignment import _signal

EARLY = "/transcript?early=true"
SHAPE = {"source_sha256", "revision", "timebase_id", "duration_ms", "segments"}


@pytest.fixture
def postgres_harness() -> Any:
    yield from _postgres_harness.__wrapped__()


@pytest.mark.parametrize("word_rule", [False, True])
def test_early_transcript_has_the_readers_shape_and_withheld_parts_of_the_later_one(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, word_rule: bool
) -> None:
    if word_rule:
        # A word the made-up call says, as one of the rules that withhold a part.
        monkeypatch.setattr(
            sensitive_terms, "RULES", (("cash_only", "SENSITIVE_FINANCIAL", (("hello",),)),)
        )

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, gemini=True)
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        try:
            # Two others of the same organisation, signed in: a colleague, who can't open
            # this call, and the organisation's owner, who reads it with its report.
            tokens = {}
            for role in ("learner", "owner"):
                person = await seed(setup.engine, tenant_id=setup.state.tenant_id, role=role)
                tokens[role] = secrets.token_urlsafe(32)
                async with setup.sessions() as db, db.begin():
                    session = await db.get(IdentitySession, person.session_id)
                    session.token_hash = hmac.new(
                        setup.settings.session_token_pepper.get_secret_value().encode(),
                        tokens[role].encode(),
                        hashlib.sha256,
                    ).digest()
            async with setup.sessions() as db, db.begin():
                db.add(
                    Organisation(
                        tenant_id=setup.state.tenant_id,
                        created_by_person_id=None,
                        created_at=setup.state.now,
                        creation_command_id=uuid4(),
                        domain_verification_token="fictional-" + "x" * 44,
                        details={},
                    )
                )

            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:

                async def others_are_refused() -> None:
                    """Whoever may not read the transcript may not read it early either."""
                    for name, token in (
                        ("ac_xray_guest", setup.stranger.token),
                        (setup.settings.session_cookie_name, tokens["learner"]),
                        (None, None),
                    ):
                        client.cookies.clear()
                        if name is not None:
                            client.cookies.set(name, token)
                        early = await client.get(path + EARLY)
                        plain = await client.get(path + "/transcript")
                        assert early.status_code == plain.status_code, (name, early.text)
                        assert early.status_code in {401, 404}, (name, early.text)
                        assert "segments" not in early.text
                    _sign_in(setup, client)

                async def for_the_organisation(suffix: str) -> httpx.Response:
                    client.cookies.clear()
                    client.cookies.set(setup.settings.session_cookie_name, tokens["owner"])
                    answer = await client.get(path + suffix)
                    _sign_in(setup, client)
                    return answer

                _sign_in(setup, client)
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
                    path + "/plan/quote",
                    headers={"Origin": ORIGIN, "Idempotency-Key": "early:quote"},
                )
                assert quoted.status_code == 201, quoted.text
                quote = quoted.json()
                # Nothing is analysed before the person said yes.
                assert (await client.get(path + EARLY)).status_code == 404
                accepted = await client.post(
                    path + "/plan",
                    json={
                        "plan_id": quote["id"],
                        "plan_fingerprint": quote["plan_fingerprint"],
                        "privacy_revision": quote["privacy_revision"],
                        "accepted": True,
                    },
                    headers={"Origin": ORIGIN, "Idempotency-Key": "early:accept"},
                )
                assert accepted.status_code == 202, accepted.text
                broker = ReportingBroker(_wav_one_second_48k())
                worker = ConversationInferenceWorker(
                    setup.sessions, setup.runtime.storage, broker, authority=setup.authority
                )
                scheduler = ProcessingPlanScheduler(setup.sessions, setup.authority)

                # The listening step is not over: not ready, as without the parameter.
                waiting = await client.get(path + EARLY)
                assert waiting.status_code == 404
                assert waiting.json() == (await client.get(path + "/transcript")).json()

                assert await worker.run_once()
                early = await client.get(path + EARLY)
                assert early.status_code == 200, early.text
                assert set(early.json()) == SHAPE
                assert early.json()["segments"]
                assert early.headers["cache-control"] == "private, no-store"
                assert "Cookie" in early.headers["vary"]
                shown = [segment["text"] for segment in early.json()["segments"]]
                assert (WITHHELD_MARKER in shown) is word_rule
                # Without the parameter nothing changes, and no other read takes it.
                for plain in ("/transcript", "/transcript?early=false"):
                    assert (await client.get(path + plain)).status_code == 404
                for refused in (
                    "/transcript?early=true&early=true",
                    "/transcript?early=true&other=1",
                    "/transcript?early=perhaps",
                    "/report?early=true",
                    "/waveform?early=true",
                    "?early=true",
                ):
                    answer = await client.get(path + refused)
                    assert answer.status_code == 422, (refused, answer.text)
                await others_are_refused()
                # The organisation's owner may open the call; its words come with the report.
                assert (await for_the_organisation("")).status_code == 200
                for suffix in (EARLY, "/transcript"):
                    not_yet = await for_the_organisation(suffix)
                    assert not_yet.status_code == 404
                    assert not_yet.json() == waiting.json()

                # Still the same answer while the later steps run, up to the report.
                for _ in range(8):
                    await scheduler.step()
                    if not await worker.run_once():
                        break
                    assert (await client.get(path + EARLY)).json() == early.json()
                await scheduler.step()
                assert (await client.get(path)).json()["has_report"] is True
                later = await client.get(path + "/transcript")
                assert later.status_code == 200, later.text
                assert later.json() == early.json()
                assert (await client.get(path + EARLY)).json() == later.json()
                for suffix in (EARLY, "/transcript"):
                    assert (await for_the_organisation(suffix)).json() == later.json()
                await others_are_refused()
        finally:
            await setup.engine.dispose()

    run(exercise())
