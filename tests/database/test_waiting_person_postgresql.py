"""Whether somebody waits for a call, read from the records the product itself writes.

On a half-price listening route the worker tells the provider's broker when somebody waits:
the call was added by hand, started with a tap or tried again. A call the phone sent and
nobody tapped goes to the queue, and when the queue gives no answer it is heard once more at
normal speed, so it still gets its transcript. PostgreSQL, fictional people, one second of
synthetic audio, a broker that sends nothing and a provider that is a function here.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from ac_platform.ai_spend import ledger
from ac_platform.conversation_intelligence import auto_start, gemini_audio, waiting_person
from ac_platform.conversation_intelligence.admin_recordings import _provider_stage_view
from ac_platform.conversation_intelligence.cost_metrics import parse_export
from ac_platform.conversation_intelligence.entitlements import BudgetAccount
from ac_platform.conversation_intelligence.inference_broker import InferenceBrokerError
from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from ac_platform.conversation_intelligence.models import (
    ConversationBudgetAccount,
    ConversationCheckpoint,
    ConversationInferenceTask,
)
from ac_platform.conversation_intelligence.processing_plan import ProcessingPlanScheduler
from ac_platform.conversation_intelligence.providers import BoundedProviders
from ac_platform.outbox.models import Job
from tests.database import test_conversation_authority_postgresql as authority_helpers
from tests.database.test_auto_analysis_consent_postgresql import (
    _another_recording,
    _install,
    _plans,
    _seller_with_consent,
    _standing_call,
    _starter,
)
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _make_due, _setup
from tests.database.test_lead_desk_postgresql import _organisation
from tests.database.test_usage_metrics_export_postgresql import _export_now
from tests.unit.conversation_intelligence.test_acquisition_source import ValidationFixtureRuntime

PHONE = {"X-Capture-Source": "android_call_recorder"}
WAITS = {"person_waits": True}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class NotingBroker:
    """Notes how each request is asked for, then fails before anything is sent."""

    def __init__(self) -> None:
        self.asked: list[tuple[str, dict[str, Any]]] = []

    async def execute(self, reservation: Any, _payload: bytes, **options: Any) -> Any:
        self.asked.append((reservation.quote.provider_model, options))
        raise InferenceBrokerError("gemini_audio_transcode_failed")


class ListeningBroker:
    """The real listening code, asking a provider that is a function here."""

    def __init__(self, provider: Callable[[httpx.Request], httpx.Response]) -> None:
        self.provider = httpx.MockTransport(provider)

    async def execute(self, reservation: Any, payload: bytes, **options: Any) -> Any:
        listening = BoundedProviders(
            credentials={"gemini": "fake-never-real"},
            authorize=lambda _: None,
            transport=self.provider,
            clock=lambda: reservation.quote.created_at_epoch,
        )
        deadline = time.monotonic() + 790
        return await asyncio.to_thread(
            listening.transcribe, reservation, payload, broker_deadline=deadline, **options
        )


async def _accept(client: httpx.AsyncClient, path: str, plan: Any, **headers: str) -> None:
    accepted = await client.post(
        path + "/plan",
        json={
            "plan_id": plan["id"],
            "plan_fingerprint": plan["plan_fingerprint"],
            "privacy_revision": plan["privacy_revision"],
            "accepted": True,
        },
        headers={"Origin": ORIGIN, "Idempotency-Key": f"accept:{plan['id']}", **headers},
    )
    assert accepted.status_code == 202, accepted.text


async def _start(client: httpx.AsyncClient, path: str, step: str, **headers: str) -> None:
    """The person's own start or retry from the app: the plan is made, then accepted."""
    made = await client.post(
        path + step, headers={"Origin": ORIGIN, "Idempotency-Key": f"start:{uuid4()}"}
    )
    assert made.status_code == 201, made.text
    await _accept(client, path, made.json(), **headers)


@pytest.mark.parametrize("flex", [True, False])
def test_only_a_call_nobody_waits_for_goes_to_the_half_price_queue(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, flex: bool
) -> None:
    model = gemini_audio.MODEL + (":flex" if flex else "")
    monkeypatch.setattr(
        authority_helpers,
        "_asr_route",
        lambda _provider: (model, gemini_audio.URL.format(model=gemini_audio.MODEL)),
    )
    # On a standard route nothing waits in a queue, so the broker is asked as it always was.
    waits = WAITS if flex else {}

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
        broker = NotingBroker()
        worker = ConversationInferenceWorker(
            setup.sessions, setup.runtime.storage, cast(Any, broker), authority=setup.authority
        )
        sounds = iter(range(1, 9))

        async def heard() -> dict[str, Any]:
            count = len(broker.asked)
            assert await worker.run_once()
            assert len(broker.asked) == count + 1
            asked, options = broker.asked[-1]
            assert asked == model
            return options

        try:
            await _organisation(setup)
            _install(setup)
            starter = _starter(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                await _seller_with_consent(setup, client)

                async def sent(consent: str = "standing", **extra: str) -> tuple[str, Any]:
                    # Its own recording each time: one recording starts by itself once.
                    audio = _another_recording(next(sounds))
                    return await _standing_call(setup, client, consent, extra=extra, audio=audio)

                async def by_itself(**extra: str) -> tuple[str, Any]:
                    path, recording_id = await sent(**extra)
                    assert await starter.tick(now=setup.clock[0]) == ["started"]
                    (plan,) = await _plans(setup, recording_id)
                    return path, plan

                # The phone sent it and the server started it: nobody waits.
                phone, plan = await by_itself(**PHONE)
                assert await heard() == {}
                # The app started it under the seller's standing consent: nobody tapped.
                path, _ = await sent(**PHONE)
                await _start(client, path, "/plan/quote", **{"X-Upload-Consent": "standing"})
                assert await heard() == {}
                # The phone sent it, somebody tapped to start it.
                path, _ = await sent("accepted", **PHONE)
                await _start(client, path, "/plan/quote")
                assert await heard() == waits
                # Chosen by hand, on the web or shared into the app, even if it starts itself.
                await by_itself()
                assert await heard() == waits
                await by_itself(**{"X-Capture-Source": "android_share"})
                assert await heard() == waits

                # "Try again" on the phone's own call: somebody waits now.
                scheduler = ProcessingPlanScheduler(setup.sessions, setup.authority)
                await _make_due(setup, plan.id)
                while await scheduler.step():
                    pass
                setup.clock[0] = datetime.now(UTC)
                await _start(client, phone, "/retry")
                assert await heard() == waits

            async with setup.sessions() as db:
                # A recording with no upload record: nothing says how it came.
                nobody = SimpleNamespace(tenant_id=setup.state.tenant_id, id=uuid4())
                assert not await waiting_person.person_waits(
                    db, cast(Any, nobody), quote_id=uuid4(), checkpoint={}
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_a_phone_call_the_half_price_queue_never_answers_still_gets_its_transcript(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    flex = gemini_audio.MODEL + ":flex"
    minutes = 5 * 60_000
    monkeypatch.setattr(
        authority_helpers,
        "_asr_route",
        lambda _provider: (flex, gemini_audio.URL.format(model=gemini_audio.MODEL)),
    )
    # Long enough for the queue by its own measure; only the first second has words.
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _audio, **_: b"ID3-synthetic-speech")
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _speech: minutes)
    monkeypatch.setattr(gemini_audio, "sound_ms", lambda *_: 0)
    monkeypatch.setattr(gemini_audio, "PART_RETRY_BACKOFF_SECONDS", 0)
    words = {"segments": [{"speaker": "A", "start": "00:00", "end": "00:01", "text": "Hello"}]}
    asked: list[str | None] = []

    def provider(request: httpx.Request) -> httpx.Response:
        tier = json.loads(request.read()).get("service_tier")
        asked.append(tier)
        if tier == "flex":
            raise httpx.ReadTimeout("synthetic: no answer in the window")
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {"content": {"parts": [{"text": json.dumps(words)}]}, "finishReason": "STOP"}
                ],
                "usageMetadata": {"promptTokenCount": 8_000, "candidatesTokenCount": 5_100},
            },
        )

    async def exercise() -> None:
        setup = await _setup(
            postgres_harness,
            tmp_path,
            gemini=True,
            asr_provider="gemini",
            funded=True,
            asr_cost_paise=300,
        )
        setup.native.validate_source = ValidationFixtureRuntime().validate_source
        worker = ConversationInferenceWorker(
            setup.sessions,
            setup.runtime.storage,
            cast(Any, ListeningBroker(provider)),
            authority=setup.authority,
        )
        try:
            await _organisation(setup)
            _install(setup)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                await _seller_with_consent(setup, client)
                _, recording_id = await _standing_call(setup, client, extra=PHONE)
                assert await _starter(setup).tick(now=setup.clock[0]) == ["started"]
            assert await worker.run_once()
            assert asked == ["flex", None]
            async with setup.sessions() as db:
                task = await db.scalar(
                    select(ConversationInferenceTask).where(
                        ConversationInferenceTask.recording_id == recording_id,
                        ConversationInferenceTask.stage == "C2",
                    )
                )
                assert task is not None and task.state == "completed"
                transcript = await db.get(ConversationCheckpoint, task.checkpoint_id)
                assert transcript is not None and isinstance(transcript.payload, dict)
                assert [item["text"] for item in transcript.payload["segments"]] == ["Hello"]
                job = await db.get(Job, task.job_id)
                assert job is not None and job.status == "succeeded"
                assert job.provider_receipt is not None
                usage = job.provider_receipt["usage"]
                assert usage[gemini_audio.STANDARD_AUDIO_MS] == minutes
                assert usage[gemini_audio.UNANSWERED_AUDIO_MS] == minutes
                # The hold closes at the standard price of these tokens and half of it again.
                accounts = await db.scalars(select(ConversationBudgetAccount))
                (hold,) = (
                    item
                    for account in accounts
                    for item in BudgetAccount.from_dict(account.snapshot).reservations
                    if item.quote.provider_model == flex
                )
                assert (hold.state, hold.committed_paise) == ("settled", 175)
                # Admin shows that price wherever it shows one: on the call's own page, in its
                # AI spend and in the real costs, which come from the metrics export.
                shown = _provider_stage_view(task, job, duration_ms=1_000)
                assert shown["usage_estimate_paise"] == 175
                spent = await ledger.read_async(db, setup.clock[0] - timedelta(days=1))
                (heard,) = (row for row in spent if row.feature == "call_transcription")
                assert (heard.requests, heard.inr, heard.priced) == (1, Decimal("1.7475"), True)
            export = parse_export("staging", await _export_now(setup.engine))
            assert [step.paise for step in export.steps if step.stage == "C2"] == [175]
            # The same answer on the standard route, beside as much audio that got no answer
            # there (a second hearing): both count at the standard price.
            async with setup.sessions() as db, db.begin():
                kept = await db.get(Job, job.id)
                assert kept is not None and kept.provider_receipt is not None
                kept.provider_receipt = {
                    **kept.provider_receipt,
                    "model": gemini_audio.MODEL,
                    "usage": {**usage, gemini_audio.UNANSWERED_AUDIO_MS: 2 * minutes},
                }
            async with setup.sessions() as db:
                spent = await ledger.read_async(db, setup.clock[0] - timedelta(days=1))
                (heard,) = (row for row in spent if row.feature == "call_transcription")
                assert (heard.inr, heard.priced) == (Decimal("2.33"), True)
            export = parse_export("staging", await _export_now(setup.engine))
            assert [step.paise for step in export.steps if step.stage == "C2"] == [233]
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_the_rule_reads_the_starters_own_event() -> None:
    assert waiting_person.AUTO_STARTED == auto_start.STARTED
