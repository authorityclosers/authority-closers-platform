"""Real PostgreSQL: hub row checks happen before quotes and reservations."""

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
from ac_platform.conversation_intelligence.reporting_pipeline import StageRequest
from ac_platform.integrations import sealed
from ac_platform.integrations.models import IntegrationSecret
from ac_platform.provider_hub import envelope
from ac_platform.provider_hub.classic import PREFIX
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


@pytest.mark.parametrize("retire_before_start", [False, True])
def test_hub_connection_is_required_before_quote_and_revalidated_before_reservation(
    postgres_harness: Any, tmp_path: Path, retire_before_start: bool
) -> None:
    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            c2_quote = await _issue(setup, key="hub-c2-quote")
            c2_run = await _start(setup, c2_quote, key="hub-c2-start")
            assert await setup.worker.run_once()
            c2 = await completed_checkpoint(setup.sessions, c2_run)
            request = StageRequest(stage="C4", transcript_checkpoint_id=c2)
            identifier = uuid4()
            reference = PREFIX + str(identifier)
            configuration = replace(
                setup.config,
                revision="hub-approved-configuration-v2",
                providers=tuple(
                    replace(provider, credential_ref=reference)
                    if provider.provider_id == "groq"
                    else provider
                    for provider in setup.config.providers
                ),
            )
            async with setup.sessions() as database, database.begin():
                saved = await ConversationProviderAdmin(_application(setup, database)).save(
                    setup.actor,
                    configuration.as_dict(),
                    expected_revision=1,
                    key="hub-save-approved-configuration",
                )
            setup.bundle_box["bundle"] = setup.bundle.model_copy(
                update={
                    "stages": tuple(
                        stage.model_copy(
                            update={
                                "configuration_sha256": saved["configuration_sha256"],
                                **(
                                    {"credential_ref": reference}
                                    if stage.provider_id == "groq"
                                    else {}
                                ),
                            }
                        )
                        for stage in setup.bundle.stages
                    ),
                }
            )
            before = await _counts(setup)
            async with setup.sessions() as database:
                quotes_before = await database.scalar(
                    select(func.count()).select_from(ConversationQuote)
                )
            with pytest.raises(ConversationDenied, match="approved AI provider connection"):
                await _issue(setup, key="hub-missing-connection", request=request)
            async with setup.sessions() as database:
                assert (
                    await database.scalar(select(func.count()).select_from(ConversationQuote))
                    == quotes_before
                )
            assert await _counts(setup) == before
            # Synthetic key/metadata only; no provider or production state involved.
            master = sealed.key_from(base64.urlsafe_b64encode(b"k" * 32).decode())
            assert master is not None
            async with setup.sessions() as database, database.begin():
                await database.execute(
                    insert(IntegrationSecret).values(
                        id=identifier,
                        tenant_id=setup.authority.operations_tenant_id,
                        purpose="provider_key",
                        sealed=envelope.seal(
                            master,
                            secret_id=identifier,
                            tenant_id=setup.authority.operations_tenant_id,
                            environment="test",
                            value="synthetic-groq-provider-key",
                        ),
                        seal_key_id=master.key_id,
                        hint="-key",
                        created_at=datetime.now(UTC),
                        meta={
                            "provider": "groq",
                            "kind": "openai_compatible",
                            "base_url": "https://api.groq.com/openai/v1",
                            "tested": True,
                            "models": ["openai/gpt-oss-120b"],
                        },
                    )
                )
            quote = await _issue(setup, key="hub-admitted-quote", request=request)
            assert quote["provider"] == "groq" and quote["model"] == "openai/gpt-oss-120b"
            assert quote["max_cost_paise"] == 0 and quote["accepted"] is False
            if retire_before_start:
                async with setup.sessions() as database, database.begin():
                    await database.execute(
                        update(IntegrationSecret)
                        .where(IntegrationSecret.id == identifier)
                        .values(retired_at=datetime.now(UTC), retired_by="synthetic-test")
                    )
                with pytest.raises(ConversationDenied, match="approved AI provider connection"):
                    await _start(setup, quote, key="hub-retired-before-start", request=request)
                assert await _counts(setup) == before
                assert setup.broker.calls == 1
            else:
                started = await _start(setup, quote, key="hub-approved-start", request=request)
                assert await setup.worker.run_once()
                assert await completed_checkpoint(setup.sessions, started)
                assert setup.broker.calls == 2
                async with setup.sessions() as database:
                    stored = await database.get(ConversationQuote, UUID(quote["id"]))
                    assert stored is not None
                    assert (
                        stored.quote["provider_configuration_sha256"]
                        == saved["configuration_sha256"]
                    )
        finally:
            await setup.engine.dispose()

    run(exercise())
