"""Speech hub rows are required before C2 quotes and rechecked before start."""

from __future__ import annotations

import base64
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, insert, select, update

from ac_platform.conversation_intelligence.application import ConversationDenied
from ac_platform.conversation_intelligence.models import ConversationQuote
from ac_platform.conversation_intelligence.provider_admin import ConversationProviderAdmin
from ac_platform.integrations import sealed
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub import envelope
from ac_platform.provider_hub.adapters import BASES
from ac_platform.provider_hub.classic import PREFIX
from ac_platform.provider_hub.speech import MODELS
from tests.database.test_conversation_authority_postgresql import (
    _application,
    _counts,
    _issue,
    _setup,
    _start,
    completed_checkpoint,
    run,
)
from tests.database.test_conversation_authority_postgresql import (
    postgres_harness as postgres_harness,
)


@pytest.mark.parametrize("provider", MODELS)
@pytest.mark.parametrize("retire_before_start", [False, True])
def test_exact_speech_connection_is_checked_before_quote_budget_and_worker(
    postgres_harness: Any, tmp_path: Path, provider: str, retire_before_start: bool
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path, asr_provider=provider)
        try:
            identifier = uuid4()
            reference = PREFIX + str(identifier)
            model = next(iter(MODELS[provider]))
            configuration = replace(
                setup.config,
                revision="hub-speech-approved-v2",
                providers=tuple(
                    replace(p, credential_ref=reference) if p.provider_id == provider else p
                    for p in setup.config.providers
                ),
            )
            async with setup.sessions() as database, database.begin():
                saved = await ConversationProviderAdmin(_application(setup, database)).save(
                    setup.actor,
                    configuration.as_dict(),
                    expected_revision=1,
                    key="speech-hub-config",
                )

            def stages(items: Any) -> Any:
                return tuple(
                    stage.model_copy(
                        update={
                            "configuration_sha256": saved["configuration_sha256"],
                            **(
                                {"credential_ref": reference}
                                if stage.provider_id == provider
                                else {}
                            ),
                        }
                    )
                    for stage in items
                )

            bundle = setup.bundle_box["bundle"]
            changes: dict[str, Any] = {"stages": stages(bundle.stages)}
            if bundle.acquisition_policy is not None:
                changes["acquisition_policy"] = bundle.acquisition_policy.model_copy(
                    update={"stages": stages(bundle.acquisition_policy.stages)}
                )
            bundle = bundle.model_copy(update=changes)
            setup.bundle_box["bundle"] = bundle
            if provider == "deepgram":
                async with setup.sessions() as database, database.begin():
                    await ConversationProviderAdmin(_application(setup, database)).activate(
                        setup.actor,
                        target_revision=2,
                        expected_revision=2,
                        key="speech-hub-activate-approved",
                        bundle=bundle,
                    )

            before = await _counts(setup)
            async with setup.sessions() as database:
                quotes_before = await database.scalar(
                    select(func.count()).select_from(ConversationQuote)
                )
            with pytest.raises(ConversationDenied, match="approved AI provider connection"):
                await _issue(setup, key="speech-hub-missing")
            assert await _counts(setup) == before
            async with setup.sessions() as database:
                assert (
                    await database.scalar(select(func.count()).select_from(ConversationQuote))
                    == quotes_before
                )
            master = sealed.key_from(base64.urlsafe_b64encode(b"k" * 32).decode())
            assert master is not None
            async with setup.sessions() as database, database.begin():
                await database.execute(
                    insert(IntegrationSecret).values(
                        id=identifier,
                        tenant_id=setup.authority.operations_tenant_id,
                        purpose="provider_key",
                        seal_key_id=master.key_id,
                        hint="-key",
                        sealed=envelope.seal(
                            master,
                            secret_id=identifier,
                            tenant_id=setup.authority.operations_tenant_id,
                            environment="test",
                            value="synthetic-speech-key",
                        ),
                        created_at=datetime.now(UTC),
                        meta={
                            "provider": provider,
                            "kind": provider,
                            "base_url": BASES[provider],
                            "tested": True,
                            "models": [model],
                        },
                    )
                )
            quote = await _issue(setup, key="speech-hub-admitted")
            assert (quote["provider"], quote["model"]) == (provider, model)
            assert quote["max_cost_paise"] == 0 and quote["accepted"] is False
            if retire_before_start:
                async with setup.sessions() as database, database.begin():
                    await database.execute(
                        update(IntegrationSecret)
                        .where(IntegrationSecret.id == identifier)
                        .values(retired_at=datetime.now(UTC), retired_by="synthetic-test")
                    )
                with pytest.raises(ConversationDenied, match="approved AI provider connection"):
                    await _start(setup, quote, key="speech-hub-retired-start")
                assert await _counts(setup) == before and setup.broker.calls == 0
            else:
                started = await _start(setup, quote, key="speech-hub-start")
                assert await setup.worker.run_once()
                assert await completed_checkpoint(setup.sessions, started)
                assert setup.broker.routes == [provider]
                async with setup.sessions() as database:
                    stored = await database.get(ConversationQuote, UUID(quote["id"]))
                    assert stored is not None
                    assert stored.quote["provider_id"] == provider
                    assert stored.quote["provider_model"] == model
                    assert (
                        stored.quote["provider_configuration_sha256"]
                        == saved["configuration_sha256"]
                    )
        finally:
            await setup.engine.dispose()

    run(exercise())
