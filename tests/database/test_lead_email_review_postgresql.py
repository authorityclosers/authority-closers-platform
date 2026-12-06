"""Review regressions on isolated clones of the real migrated PostgreSQL schema.

All identities/configuration are fictional and providers use MockTransport.
The original module retains the dedicated migration/metadata proof.
"""

from __future__ import annotations

import asyncio
import base64
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import func, select

from ac_platform.audit.models import AuditEvent
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.email import http as email_http
from ac_platform.lead_desk.email import inbox, providers, runner, service
from ac_platform.lead_desk.email.models import EmailMessage
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN
from tests.database.test_conversation_worker_postgresql import _reconcile
from tests.database.test_lead_email_postgresql import BASE, WRITE, desk, queued, setup_world
from tests.database.test_lead_email_postgresql import configured as configured
from tests.database.test_lead_email_postgresql import postgres_harness as postgres_harness


@pytest.mark.parametrize("with_credentials", [True, False])
def test_real_read_auth_concurrent_email_reads_dispatch_and_disconnect(
    postgres_harness: Any,
    tmp_path: Path,
    configured: providers.App,
    monkeypatch: pytest.MonkeyPatch,
    with_credentials: bool,
) -> None:
    """Three authenticated readers retain shared identity locks at the same time.

    The old advisory -> membership upgrade deterministically deadlocks here.
    Dispatch and disconnect also overlap those retained real authentication fences.
    """
    from contextlib import asynccontextmanager

    from fastapi import FastAPI

    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        try:
            message_id = await queued(setup, lead_id, mailbox_id)
            if not with_credentials:
                monkeypatch.delenv("AC_EMAIL_MICROSOFT_CLIENT_SECRET")
            barrier = asyncio.Barrier(3)
            readers_authenticated = asyncio.Event()
            original_read = setup.require_actor.read_only

            async def read_actor(request: Any) -> Any:
                async with asynccontextmanager(original_read)(request) as auth:
                    await barrier.wait()
                    readers_authenticated.set()
                    yield auth

            async def write_actor(request: Any) -> Any:
                async for auth in setup.require_actor(request):
                    yield auth

            write_actor.read_only = read_actor  # type: ignore[attr-defined]
            app = FastAPI()
            settings = setup.settings.model_copy(
                update={"public_learner_tenant_id": uuid4(), "operations_tenant_id": uuid4()}
            )
            email_http.install(app, RouteContext(settings, write_actor, setup.sessions))
            calls = []

            async def provider(request: httpx.Request) -> httpx.Response:
                calls.append(request.url.path)
                return httpx.Response(202)

            async with (
                httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=app),
                    base_url=ORIGIN,
                    cookies={setup.settings.session_cookie_name: setup.token},
                ) as client,
                httpx.AsyncClient(transport=httpx.MockTransport(provider)) as sender,
            ):

                async def dispatch() -> None:
                    await readers_authenticated.wait()
                    lease = await runner.claim(
                        setup.sessions,
                        message_id,
                        now=datetime.now(UTC),
                        environment="staging",
                        external_side_effects_hold=False,
                    )
                    if lease is not None:
                        await runner.deliver(
                            setup.sessions,
                            message_id,
                            lease,
                            sender,
                            now=datetime.now(UTC),
                            environment="staging",
                            external_side_effects_hold=False,
                            origin=ORIGIN,
                        )

                async def disconnect() -> httpx.Response:
                    await readers_authenticated.wait()
                    return await client.post(
                        f"{BASE}/mailboxes/{mailbox_id}/disconnect", headers=WRITE
                    )

                results = await asyncio.wait_for(
                    asyncio.gather(
                        client.get(BASE + "/settings"),
                        client.get(BASE + f"/leads/{lead_id}"),
                        client.get(BASE + "/templates"),
                        dispatch(),
                        disconnect(),
                    ),
                    timeout=10,
                )
                assert [result.status_code for result in results[:3]] == [200, 200, 200]
                assert results[4].status_code == 200
                assert len(calls) <= 1
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("fence", ["local", "durable", "missing", "stale", "unbound"])
def test_dispatch_fails_closed_for_every_recovery_fence(
    postgres_harness: Any, tmp_path: Path, configured: providers.App, fence: str
) -> None:
    from ac_platform.outbox.models import OperationsRecoveryState

    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        calls = []
        try:
            message_id = await queued(setup, lead_id, mailbox_id)
            lease = await runner.claim(
                setup.sessions,
                message_id,
                now=datetime.now(UTC),
                environment="staging",
                external_side_effects_hold=False,
            )
            assert lease is not None
            async with setup.sessions() as db, db.begin():
                state = await db.get(OperationsRecoveryState, 1)
                assert state is not None
                row = await db.get(EmailMessage, message_id)
                assert row is not None
                if fence == "durable":
                    state.status = "held"
                    state.reconciled_at = None
                    state.reconciled_by = None
                    state.reconciliation_reason = None
                elif fence == "missing":
                    await db.delete(state)
                elif fence == "stale":
                    state.generation += 1
                elif fence == "unbound":
                    row.recovery_generation = None

            def provider(request: httpx.Request) -> httpx.Response:
                calls.append(request.url.path)
                return httpx.Response(202)

            async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
                assert (
                    await runner.deliver(
                        setup.sessions,
                        message_id,
                        lease,
                        client,
                        now=datetime.now(UTC),
                        environment="staging",
                        origin=ORIGIN,
                        external_side_effects_hold=fence == "local",
                    )
                    is None
                )
                assert (
                    await runner.run_pass(
                        setup.sessions,
                        client,
                        environment="staging",
                        origin=ORIGIN,
                        external_side_effects_hold=fence == "local",
                    )
                    == 0
                )
            assert not calls
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_restore_snapshot_cannot_replay_after_hold_release_and_requires_audited_close(
    postgres_harness: Any, tmp_path: Path, configured: providers.App
) -> None:
    from ac_platform.lead_desk.email import recovery
    from ac_platform.outbox.models import OperationsRecoveryState
    from ac_platform.outbox.policy import ReconciliationRequiredError
    from ac_platform.outbox.repository import mark_database_restore
    from ac_platform.recovery.restore_drill_probe import _prove_email_hold

    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        calls = []
        try:
            queued_id = await queued(setup, lead_id, mailbox_id)
            ambiguous_id = await queued(setup, lead_id, mailbox_id)
            now = datetime.now(UTC)
            lease = await runner.claim(
                setup.sessions,
                ambiguous_id,
                now=now,
                environment="staging",
                external_side_effects_hold=False,
            )
            assert lease is not None
            # These rows model a restored snapshot: one was queued in the backup,
            # one recorded an attempt. Either may have sent after backup capture.
            async with setup.sessions() as db, db.begin():
                state, _, _ = await mark_database_restore(db, now=now)
                generation = state.generation
            proof = await _prove_email_hold(setup.sessions)
            assert proof == {"active": 0, "held": 2, "processed": 0, "provider_calls": 0}
            with pytest.raises(ReconciliationRequiredError):
                await _reconcile(setup.sessions, setup.state)
            # Even a wrongly forced global release cannot rebind or replay email.
            async with setup.sessions() as db, db.begin():
                state = await db.get(OperationsRecoveryState, 1)
                assert state is not None
                state.status = "ready"
                state.reconciled_at = now
                state.reconciled_by = setup.state.person_id
                state.reconciliation_reason = (
                    "Fictional forced release without email reconciliation"
                )

            def provider(request: httpx.Request) -> httpx.Response:
                calls.append(request.url.path)
                return httpx.Response(202)

            async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
                assert (
                    await runner.run_pass(
                        setup.sessions,
                        client,
                        environment="staging",
                        origin=ORIGIN,
                        external_side_effects_hold=False,
                    )
                    == 0
                )
                assert (
                    await runner.deliver(
                        setup.sessions,
                        ambiguous_id,
                        lease,
                        client,
                        now=now,
                        environment="staging",
                        origin=ORIGIN,
                        external_side_effects_hold=False,
                    )
                    is None
                )
            assert not calls
            async with setup.sessions() as db, db.begin():
                for message_id in [queued_id, ambiguous_id]:
                    row = await db.get(EmailMessage, message_id)
                    assert row is not None and row.status == "held"
                    assert row.recovery_generation != generation and row.lease_id is None
                    await recovery.close_held(
                        desk(setup, db),
                        message_id,
                        reason="Fictional recovery investigation; close without replay",
                    )
            async with setup.sessions() as db:
                assert (
                    await db.scalar(
                        select(func.count())
                        .select_from(AuditEvent)
                        .where(AuditEvent.action == "lead_desk.email.recovery_closed")
                    )
                    == 2
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_restore_marker_waits_for_provider_call_then_fences_acknowledgement(
    postgres_harness: Any, tmp_path: Path, configured: providers.App
) -> None:
    from ac_platform.outbox.repository import mark_database_restore

    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        entered, release, marking, marked = (asyncio.Event() for _ in range(4))
        try:
            message_id = await queued(setup, lead_id, mailbox_id)
            now = datetime.now(UTC)
            lease = await runner.claim(
                setup.sessions,
                message_id,
                now=now,
                environment="staging",
                external_side_effects_hold=False,
            )
            assert lease is not None

            async def provider(_request: httpx.Request) -> httpx.Response:
                entered.set()
                await release.wait()
                return httpx.Response(202)

            async def restore() -> None:
                await entered.wait()
                marking.set()
                async with setup.sessions() as db, db.begin():
                    await mark_database_restore(db)
                marked.set()

            async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
                sending = asyncio.create_task(
                    runner.deliver(
                        setup.sessions,
                        message_id,
                        lease,
                        client,
                        now=now,
                        environment="staging",
                        origin=ORIGIN,
                        external_side_effects_hold=False,
                    )
                )
                marker = asyncio.create_task(restore())
                try:
                    await asyncio.wait_for(marking.wait(), timeout=5)
                    # Marker must be waiting on the shared recovery fence held
                    # across the provider request and acknowledgement transaction.
                    with pytest.raises(TimeoutError):
                        await asyncio.wait_for(asyncio.shield(marker), timeout=0.1)
                    assert not marked.is_set()
                    release.set()
                    assert await asyncio.wait_for(sending, timeout=5) == "accepted"
                    await asyncio.wait_for(marker, timeout=5)
                finally:
                    release.set()
                    for task in (sending, marker):
                        if not task.done():
                            task.cancel()
                    await asyncio.wait_for(
                        asyncio.gather(sending, marker, return_exceptions=True), timeout=5
                    )
                assert (
                    await runner.deliver(
                        setup.sessions,
                        message_id,
                        lease,
                        client,
                        now=now,
                        environment="staging",
                        origin=ORIGIN,
                        external_side_effects_hold=False,
                    )
                    is None
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("event_kind", ["email.bounced", "email.complained"])
def test_signed_suppression_event_blocks_the_next_queued_recipient(
    postgres_harness: Any, tmp_path: Path, configured: providers.App, event_kind: str
) -> None:
    import hashlib
    import hmac
    import json

    from ac_platform.lead_desk.email import webhook

    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        calls = []
        try:
            async with setup.sessions() as db, db.begin():
                template_id = uuid4()
                await service.save_template(
                    desk(setup, db),
                    template_id,
                    service.TemplateCommand(
                        command_id=uuid4(),
                        expected_version=0,
                        name="Welcome",
                        subject="Hello",
                        body="<p>Hello</p>",
                    ),
                )
                job = await service.create_campaign(
                    desk(setup, db),
                    service.CampaignCommand(
                        command_id=uuid4(),
                        name="Fictional list",
                        template_id=template_id,
                        template_version=1,
                        lead_ids=[lead_id],
                        reply_to="sender@example.test",
                    ),
                )
                first_id = await db.scalar(
                    select(EmailMessage.id).where(EmailMessage.campaign_id == job.id)
                )
            assert first_id is not None
            next_id = await queued(setup, lead_id, mailbox_id)
            now = datetime.now(UTC)
            async with setup.sessions() as db, db.begin():
                row = await db.get(EmailMessage, first_id)
                assert row is not None
                row.status, row.provider_id = "accepted", "fictional-resend-id"
                row.attempted_at = now
            raw = json.dumps(
                {
                    "type": event_kind,
                    "data": {
                        "email_id": "fictional-resend-id",
                        "from": "hello@mail.salesxray.in",
                        "to": ["buyer@example.test"],
                        "tags": {
                            "sx_email_id": str(first_id),
                            "sx_tenant_id": str(setup.state.tenant_id),
                        },
                    },
                }
            ).encode()
            sid, timestamp = "fictional-suppression", str(int(now.timestamp()))
            signature = base64.b64encode(
                hmac.new(
                    b"s" * 32, sid.encode() + b"." + timestamp.encode() + b"." + raw, hashlib.sha256
                ).digest()
            ).decode()
            event_id, body = webhook.verify(
                raw,
                {"svix-id": sid, "svix-timestamp": timestamp, "svix-signature": "v1," + signature},
                now=now,
            )
            assert await webhook.apply(setup.sessions, event_id, body, now=now)
            assert (
                await runner.claim(
                    setup.sessions,
                    next_id,
                    now=now,
                    environment="staging",
                    external_side_effects_hold=False,
                )
                is None
            )
            async with setup.sessions() as db:
                row = await db.get(EmailMessage, next_id)
                assert row is not None and row.status == "cancelled"
            assert not calls
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("broken", ["key", "events", "evidence"])
def test_bulk_setup_breakage_stops_creation_and_existing_dispatch(
    postgres_harness: Any,
    tmp_path: Path,
    configured: providers.App,
    monkeypatch: pytest.MonkeyPatch,
    broken: str,
) -> None:

    async def exercise() -> None:
        setup, lead_id, _ = await setup_world(postgres_harness, tmp_path, configured)
        try:
            template_id = uuid4()
            async with setup.sessions() as db, db.begin():
                await service.save_template(
                    desk(setup, db),
                    template_id,
                    service.TemplateCommand(
                        command_id=uuid4(),
                        expected_version=0,
                        name="Welcome",
                        subject="Hello",
                        body="<p>Hello</p>",
                    ),
                )
                command = service.CampaignCommand(
                    command_id=uuid4(),
                    name="Fictional list",
                    template_id=template_id,
                    template_version=1,
                    lead_ids=[lead_id],
                    reply_to="sender@example.test",
                )
                job = await service.create_campaign(desk(setup, db), command)
                message_id = await db.scalar(
                    select(EmailMessage.id).where(EmailMessage.campaign_id == job.id)
                )
            assert message_id is not None
            lease = await runner.claim(
                setup.sessions,
                message_id,
                now=datetime.now(UTC),
                environment="staging",
                external_side_effects_hold=False,
            )
            assert lease is not None
            variable = {
                "key": "AC_EMAIL_RESEND_WEBHOOK_SECRET",
                "events": "AC_EMAIL_RESEND_WEBHOOK_EVENTS",
                "evidence": "AC_EMAIL_RESEND_WEBHOOK_SETUP_EVIDENCE",
            }[broken]
            monkeypatch.setenv(variable, "invalid" if broken == "key" else "")
            async with setup.sessions() as db, db.begin():
                with pytest.raises(providers.ProviderError):
                    await service.create_campaign(
                        desk(setup, db), command.model_copy(update={"command_id": uuid4()})
                    )

            def provider(_request: httpx.Request) -> httpx.Response:
                pytest.fail("incomplete webhook setup must stop existing bulk dispatch")

            async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
                assert (
                    await runner.deliver(
                        setup.sessions,
                        message_id,
                        lease,
                        client,
                        now=datetime.now(UTC),
                        environment="staging",
                        origin=ORIGIN,
                        external_side_effects_hold=False,
                    )
                    == "failed"
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_bulk_activation_defaults_off_and_stops_already_queued_work(
    postgres_harness: Any,
    tmp_path: Path,
    configured: providers.App,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def exercise() -> None:
        setup, lead_id, _ = await setup_world(postgres_harness, tmp_path, configured)
        try:
            async with setup.sessions() as db, db.begin():
                template_id = uuid4()
                await service.save_template(
                    desk(setup, db),
                    template_id,
                    service.TemplateCommand(
                        command_id=uuid4(),
                        expected_version=0,
                        name="Welcome",
                        subject="Hello",
                        body="<p>Hello</p>",
                    ),
                )
                command = service.CampaignCommand(
                    command_id=uuid4(),
                    name="Fictional list",
                    template_id=template_id,
                    template_version=1,
                    lead_ids=[lead_id],
                    reply_to="sender@example.test",
                )
                job = await service.create_campaign(desk(setup, db), command)
                message_id = await db.scalar(
                    select(EmailMessage.id).where(EmailMessage.campaign_id == job.id)
                )
            assert message_id is not None
            monkeypatch.delenv("AC_EMAIL_BULK_ENABLED")
            assert providers.bulk_app() is None
            async with setup.sessions() as db, db.begin():
                with pytest.raises(providers.ProviderError):
                    await service.create_campaign(
                        desk(setup, db), command.model_copy(update={"command_id": uuid4()})
                    )

            def provider(_request: httpx.Request) -> httpx.Response:
                pytest.fail("default-off bulk must never dispatch")

            async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
                await asyncio.gather(
                    *[
                        runner.run_pass(
                            setup.sessions,
                            client,
                            environment="staging",
                            origin=ORIGIN,
                            external_side_effects_hold=False,
                        )
                        for _ in range(3)
                    ]
                )
            async with setup.sessions() as db:
                row = await db.get(EmailMessage, message_id)
                assert row is not None and row.attempted_at is None and row.status == "cancelled"
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_inbox_honors_local_and_database_holds_without_provider_reads(
    postgres_harness: Any, tmp_path: Path, configured: providers.App
) -> None:
    from ac_platform.outbox.models import OperationsRecoveryState

    async def exercise() -> None:
        setup, _, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        try:

            def provider(_request: httpx.Request) -> httpx.Response:
                pytest.fail("held email runtime must not call a mailbox provider")

            async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
                assert (
                    await inbox.sync_one(setup.sessions, mailbox_id, client, now=datetime.now(UTC))
                    == 0
                )
                async with setup.sessions() as db, db.begin():
                    state = await db.get(OperationsRecoveryState, 1)
                    assert state is not None
                    state.status = "held"
                    state.reconciled_at = None
                    state.reconciled_by = None
                    state.reconciliation_reason = None
                assert (
                    await inbox.sync_one(
                        setup.sessions,
                        mailbox_id,
                        client,
                        now=datetime.now(UTC),
                        external_side_effects_hold=False,
                    )
                    == 0
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("kind", ["mailbox", "bulk", "welcome"])
def test_manager_delivery_retains_authorized_role_for_peer_owned_lead(
    postgres_harness: Any, tmp_path: Path, configured: providers.App, kind: str
) -> None:
    from datetime import timedelta

    from ac_platform.lead_desk.email import automation
    from ac_platform.lead_desk.models import Lead
    from tests.database.test_conversation_postgresql import seed

    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        calls = []
        try:
            peer = await seed(setup.engine, tenant_id=setup.state.tenant_id, role="member")
            async with setup.sessions() as db, db.begin():
                lead = await db.get(Lead, lead_id)
                assert lead is not None
                lead.owner_person_id = peer.person_id
            dispatch_at = None
            if kind == "mailbox":
                message_id = await queued(setup, lead_id, mailbox_id)
            else:
                async with setup.sessions() as db, db.begin():
                    template_id = uuid4()
                    await service.save_template(
                        desk(setup, db),
                        template_id,
                        service.TemplateCommand(
                            command_id=uuid4(),
                            expected_version=0,
                            name="Fictional welcome",
                            subject="Hello",
                            body="<p>Welcome</p>",
                        ),
                    )
                    job = await service.create_campaign(
                        desk(setup, db),
                        service.CampaignCommand(
                            command_id=uuid4(),
                            name="Peer-owned audience",
                            kind=kind,
                            template_id=template_id,
                            template_version=1,
                            lead_ids=[] if kind == "welcome" else [lead_id],
                            reply_to="sender@example.test",
                        ),
                    )
                    job_id, rule_created_at = job.id, job.created_at
                if kind == "welcome":
                    # Welcome rules accept only future leads. Exercise actual
                    # enrollment with a new peer-owned lead and retained consent.
                    lead_id = uuid4()
                    created_at = rule_created_at + timedelta(seconds=1)
                    async with setup.sessions() as db, db.begin():
                        lead = Lead(
                            id=lead_id,
                            tenant_id=setup.state.tenant_id,
                            revision=1,
                            source="webhook",
                            payload={"email_opt_in": True},
                            name="Fictional future peer-owned buyer",
                            email="future-buyer@example.test",
                            stage="new",
                            owner_person_id=peer.person_id,
                            assigned_at=created_at,
                            owner_reason="Fictional peer assignment",
                            attempts=0,
                            calls=0,
                            repeats=0,
                            test_data=False,
                            created_by_person_id=setup.state.person_id,
                            created_at=created_at,
                            updated_at=created_at,
                        )
                        db.add(lead)
                        await db.flush()
                        desk(setup, db, now=created_at)._event(
                            lead,
                            "edited",
                            {"email_opt_in": True, "evidence": "Fictional future consent"},
                            actor=setup.state.person_id,
                        )
                    enrolled_at = created_at + timedelta(seconds=1)
                    assert await automation.enroll(setup.sessions, now=enrolled_at) == 1
                    assert await automation.enroll(setup.sessions, now=enrolled_at) == 0
                    dispatch_at = enrolled_at + timedelta(seconds=1)
                async with setup.sessions() as db:
                    message_id = await db.scalar(
                        select(EmailMessage.id).where(EmailMessage.campaign_id == job_id)
                    )
            assert message_id is not None
            now = dispatch_at or datetime.now(UTC)
            lease = await runner.claim(
                setup.sessions,
                message_id,
                now=now,
                environment="staging",
                external_side_effects_hold=False,
            )
            assert lease is not None

            def provider(request: httpx.Request) -> httpx.Response:
                calls.append(request.url.path)
                return (
                    httpx.Response(202)
                    if kind == "mailbox"
                    else httpx.Response(200, json={"id": "fictional-peer-owned-accepted"})
                )

            async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
                assert (
                    await runner.deliver(
                        setup.sessions,
                        message_id,
                        lease,
                        client,
                        now=now,
                        environment="staging",
                        origin="https://app.salesxray.in",
                        external_side_effects_hold=False,
                    )
                    == "accepted"
                )
                # Reusing the acknowledged lease cannot repeat the provider effect.
                assert (
                    await runner.deliver(
                        setup.sessions,
                        message_id,
                        lease,
                        client,
                        now=now,
                        environment="staging",
                        origin="https://app.salesxray.in",
                        external_side_effects_hold=False,
                    )
                    is None
                )
            assert len(calls) == 1
            async with setup.sessions() as db:
                row = await db.get(EmailMessage, message_id)
                assert row is not None and row.status == "accepted" and row.attempted_at
                assert row.lead_id == lead_id and row.actor_id == setup.state.person_id
                lead = await db.get(Lead, lead_id)
                assert lead is not None and lead.owner_person_id == peer.person_id
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("revocation", ["inactive", "downgraded"])
def test_delivery_rechecks_manager_authority_after_claim(
    postgres_harness: Any, tmp_path: Path, configured: providers.App, revocation: str
) -> None:
    from ac_platform.lead_desk.errors import DeskError
    from ac_platform.lead_desk.models import Lead
    from ac_platform.lead_desk.store import LeadDesk, Viewer
    from ac_platform.tenancy.models import Membership
    from tests.database.test_conversation_postgresql import seed

    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        try:
            peer = await seed(setup.engine, tenant_id=setup.state.tenant_id, role="member")
            foreign = await seed(setup.engine, role="owner")
            async with setup.sessions() as db, db.begin():
                foreign_desk = LeadDesk(
                    db,
                    Viewer(
                        foreign.person_id,
                        foreign.tenant_id,
                        "owner",
                        "Foreign owner",
                        foreign.session_id,
                    ),
                )
                with pytest.raises(DeskError) as denied:
                    await service.queue(
                        foreign_desk,
                        lead_id,
                        service.Send(
                            command_id=uuid4(),
                            mailbox_id=mailbox_id,
                            subject="Hello",
                            body="<p>Hello</p>",
                        ),
                    )
                assert denied.value.status == 404
            async with setup.sessions() as db, db.begin():
                lead = await db.get(Lead, lead_id)
                assert lead is not None
                lead.owner_person_id = peer.person_id
            message_id = await queued(setup, lead_id, mailbox_id)
            now = datetime.now(UTC)
            lease = await runner.claim(
                setup.sessions,
                message_id,
                now=now,
                environment="staging",
                external_side_effects_hold=False,
            )
            assert lease is not None
            async with setup.sessions() as db, db.begin():
                member = await db.get(Membership, (setup.state.tenant_id, setup.state.person_id))
                assert member is not None
                if revocation == "inactive":
                    member.status, member.ended_at = "inactive", now
                else:
                    member.role = "member"

            def forbidden_provider(_request: httpx.Request) -> httpx.Response:
                raise AssertionError("revoked peer-lead authority must prevent provider calls")

            async with httpx.AsyncClient(
                transport=httpx.MockTransport(forbidden_provider)
            ) as client:
                assert (
                    await runner.deliver(
                        setup.sessions,
                        message_id,
                        lease,
                        client,
                        now=now,
                        environment="staging",
                        origin=ORIGIN,
                        external_side_effects_hold=False,
                    )
                    == "cancelled"
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("workspace", ["suspended", "deleted", "no_managers"])
def test_operations_closes_inactive_workspace_email_holds_without_replay(
    postgres_harness: Any, tmp_path: Path, configured: providers.App, workspace: str
) -> None:
    from fastapi import FastAPI

    from ac_platform.http.auth import install_identity_http
    from ac_platform.http.operations import install_operations_http
    from ac_platform.http.problem import register_problem_handlers
    from ac_platform.lead_desk.email import recovery
    from ac_platform.lead_desk.email.models import EmailTransition
    from ac_platform.lead_desk.errors import DeskError
    from ac_platform.outbox.models import OperationsRecoveryState
    from ac_platform.outbox.repository import mark_database_restore
    from ac_platform.tenancy.models import Membership, Tenant
    from tests.database.test_conversation_account_library_postgresql import _session
    from tests.database.test_conversation_postgresql import seed

    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        calls = []
        try:
            control = await seed(setup.engine, role="owner")
            outsider = await seed(setup.engine, role="owner")
            control_token = await _session(setup, control)
            outsider_token = await _session(setup, outsider)
            first = await queued(setup, lead_id, mailbox_id)
            second = await queued(setup, lead_id, mailbox_id)
            now = datetime.now(UTC)
            lease = await runner.claim(
                setup.sessions,
                first,
                now=now,
                environment="staging",
                external_side_effects_hold=False,
            )
            assert lease is not None
            async with setup.sessions() as db, db.begin():
                attempted = await db.get(EmailMessage, first)
                assert attempted is not None and attempted.attempted_at is not None
                attempted.status = "uncertain"
                attempted.lease_id = None
                attempted.provider_id = "fictional-unconfirmed-provider-id"
                history = (
                    attempted.attempted_at,
                    attempted.recovery_generation,
                    attempted.touch_id,
                )
                state, _, _ = await mark_database_restore(db, now=now)
                generation = state.generation
                tenant = await db.get(Tenant, setup.state.tenant_id)
                member = await db.get(Membership, (setup.state.tenant_id, setup.state.person_id))
                assert tenant is not None and member is not None
                if workspace == "no_managers":
                    member.status = "inactive"
                    member.ended_at = now
                else:
                    tenant.status = workspace
            async with setup.sessions() as db, db.begin():
                with pytest.raises(DeskError) as denied:
                    await recovery.close_held(desk(setup, db), first, reason="investigated")
                assert denied.value.status == 403

            settings = setup.settings.model_copy(update={"operations_tenant_id": control.tenant_id})
            app = FastAPI()
            register_problem_handlers(app)
            require_actor = install_identity_http(app, settings=settings, sessions=setup.sessions)
            install_operations_http(
                app,
                settings=settings,
                sessions=setup.sessions,
                require_actor=require_actor,
            )
            admin_origin = "https://admin.example.test"
            reason = "Investigated fictional provider history; close without replay"
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url=admin_origin,
            ) as client:

                async def close(ids: list[Any], key: str, why: str = reason) -> httpx.Response:
                    return await client.post(
                        "/v1/admin/recovery/reconcile",
                        json={"email_message_ids": [str(value) for value in ids], "reason": why},
                        headers={"Origin": admin_origin, "Idempotency-Key": key},
                    )

                # A real persisted owner in an ordinary workspace has no global scope.
                client.cookies.set(settings.session_cookie_name, outsider_token)
                assert (await close([first], "outsider")).status_code == 403
                client.cookies.set(settings.session_cookie_name, control_token)
                # The same persisted control session loses global authority as admin.
                async with setup.sessions() as db, db.begin():
                    control_member = await db.get(
                        Membership, (control.tenant_id, control.person_id)
                    )
                    assert control_member is not None
                    control_member.role = "admin"
                assert (await close([first], "not-owner")).status_code == 403
                async with setup.sessions() as db, db.begin():
                    control_member = await db.get(
                        Membership, (control.tenant_id, control.person_id)
                    )
                    assert control_member is not None
                    control_member.role = "owner"
                assert (await close([first], "blank", " ")).status_code == 422
                assert (await close([first, first], "duplicates")).status_code == 422
                assert (await close([uuid4() for _ in range(101)], "unbounded")).status_code == 422
                # A mixed invalid selection must not close even the valid selected row.
                assert (await close([first, uuid4()], "missing")).status_code == 409
                async with setup.sessions() as db:
                    row = await db.get(EmailMessage, first)
                    assert row is not None and row.status == "held"
                    assert not list(
                        await db.scalars(
                            select(AuditEvent).where(
                                AuditEvent.action == "lead_desk.email.operations_recovery_closed"
                            )
                        )
                    )
                response = await close([first], "first")
                assert response.status_code == 200, response.text
                assert response.json()["email_message_ids"] == [str(first)]
                assert response.json()["recovery_status"] == "held"
                replay = await close([first], "first")
                assert replay.status_code == 200 and replay.json()["replayed"] is True
                assert (await close([second], "first")).status_code == 409
                # Global finalization still cannot bypass unselected email holds.
                pending = await close([], "pending")
                assert pending.status_code == 200 and pending.json()["recovery_status"] == "held"
                final = await close([second], "second")
                assert final.status_code == 200, final.text
                assert final.json()["recovery_status"] == "ready"

            def forbidden_provider(request: httpx.Request) -> httpx.Response:
                calls.append(request.url.path)
                raise AssertionError("reconciliation must never send or replay email")

            async with httpx.AsyncClient(
                transport=httpx.MockTransport(forbidden_provider)
            ) as client:
                assert (
                    await runner.run_pass(
                        setup.sessions,
                        client,
                        environment="staging",
                        origin=ORIGIN,
                        external_side_effects_hold=False,
                    )
                    == 0
                )
            assert calls == []
            async with setup.sessions() as db:
                state = await db.get(OperationsRecoveryState, 1)
                assert (
                    state is not None and state.status == "ready" and state.generation == generation
                )
                row = await db.get(EmailMessage, first)
                other = await db.get(EmailMessage, second)
                assert row is not None and other is not None
                assert row.status == other.status == "cancelled"
                assert (row.attempted_at, row.recovery_generation, row.touch_id) == history
                assert row.provider_id == "fictional-unconfirmed-provider-id"
                assert row.lease_id is None and row.error_code == "recovery_closed"
                tenant = await db.get(Tenant, setup.state.tenant_id)
                member = await db.get(Membership, (setup.state.tenant_id, setup.state.person_id))
                assert tenant is not None and member is not None
                assert tenant.status == ("active" if workspace == "no_managers" else workspace)
                assert member.status == ("inactive" if workspace == "no_managers" else "active")
                audits = list(
                    await db.scalars(
                        select(AuditEvent).where(
                            AuditEvent.action == "lead_desk.email.operations_recovery_closed"
                        )
                    )
                )
                assert len(audits) == 2
                assert all(
                    event.actor_person_id == control.person_id
                    and event.session_id == control.session_id
                    and event.tenant_id == control.tenant_id
                    and event.reason == reason
                    and event.payload["target_tenant_id"] == str(setup.state.tenant_id)
                    for event in audits
                )
                transitions = list(
                    await db.scalars(
                        select(EmailTransition).where(EmailTransition.message_id == first)
                    )
                )
                assert any(item.status == "dispatching" for item in transitions)
                assert sum(item.reason == "recovery_closed" for item in transitions) == 1
        finally:
            await setup.engine.dispose()

    run(exercise())
