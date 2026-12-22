"""Whether somebody waits for a call, read from the records the product itself writes.

On a half-price listening route the worker tells the provider's broker when somebody waits:
the call was added by hand, started with a tap or tried again. A call the phone sent and
nobody tapped goes to the queue. PostgreSQL, fictional people, one second of synthetic
audio, a broker that sends nothing.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest

from ac_platform.conversation_intelligence import auto_start, gemini_audio, waiting_person
from ac_platform.conversation_intelligence.inference_broker import InferenceBrokerError
from ac_platform.conversation_intelligence.inference_worker import ConversationInferenceWorker
from ac_platform.conversation_intelligence.processing_plan import ProcessingPlanScheduler
from tests.database import test_conversation_authority_postgresql as authority_helpers
from tests.database.test_auto_analysis_consent_postgresql import (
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

                async def by_itself(**extra: str) -> tuple[str, Any]:
                    path, recording_id = await _standing_call(setup, client, extra=extra)
                    assert await starter.tick(now=setup.clock[0]) == ["started"]
                    (plan,) = await _plans(setup, recording_id)
                    return path, plan

                # The phone sent it and the server started it: nobody waits.
                phone, plan = await by_itself(**PHONE)
                assert await heard() == {}
                # The app started it under the seller's standing consent: nobody tapped.
                path, _ = await _standing_call(setup, client, extra=PHONE)
                await _start(client, path, "/plan/quote", **{"X-Upload-Consent": "standing"})
                assert await heard() == {}
                # The phone sent it, somebody tapped to start it.
                path, _ = await _standing_call(setup, client, "accepted", extra=PHONE)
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


def test_the_rule_reads_the_starters_own_event() -> None:
    assert waiting_person.AUTO_STARTED == auto_start.STARTED
