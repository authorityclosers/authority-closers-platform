"""Email durability, authorization and recovery on disposable loopback PostgreSQL.

All people and credentials are fictional; httpx.MockTransport intercepts every
provider request. These are not evidence of real delivery or provider approval.
"""

from __future__ import annotations

import asyncio
import base64
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import func, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.email import http as email_http
from ac_platform.lead_desk.email import inbox, providers, runner, service
from ac_platform.lead_desk.email.models import (
    EmailMailbox,
    EmailMessage,
    EmailOAuth,
    EmailSubscription,
    EmailTemplate,
)
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadTouch
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_conversation_worker_postgresql import _reconcile
from tests.database.test_lead_desk_postgresql import _organisation

BASE = "/v1/lead-desk/email"
WRITE = {"Origin": ORIGIN}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


@pytest.fixture
def configured(monkeypatch: pytest.MonkeyPatch) -> providers.App:
    monkeypatch.setenv("AC_EMAIL_MICROSOFT_CLIENT_ID", "fictional-client")
    monkeypatch.setenv("AC_EMAIL_MICROSOFT_CLIENT_SECRET", "fictional-secret")
    monkeypatch.setenv("AC_LEAD_DESK_TOKEN_KEY", base64.urlsafe_b64encode(b"x" * 32).decode())
    monkeypatch.setenv("AC_RESEND_API_KEY", "fictional-resend-secret")
    monkeypatch.setenv("AC_EMAIL_BULK_FROM", "hello@mail.salesxray.in")
    monkeypatch.setenv("AC_EMAIL_BULK_DOMAIN_VERIFIED", "1")
    monkeypatch.setenv("AC_EMAIL_BULK_ENABLED", "1")
    monkeypatch.setenv(
        "AC_EMAIL_RESEND_WEBHOOK_SECRET", "whsec_" + base64.b64encode(b"s" * 32).decode()
    )
    monkeypatch.setenv("AC_EMAIL_RESEND_WEBHOOK_EVENTS", "email.bounced,email.complained")
    monkeypatch.setenv("AC_EMAIL_RESEND_WEBHOOK_SETUP_EVIDENCE", "fictional-setup-review")
    cfg = providers.app("microsoft")
    assert cfg is not None
    return cfg


def desk(
    setup: Any, db: Any, *, now: datetime | None = None, session: UUID | None = None
) -> LeadDesk:
    return LeadDesk(
        db,
        Viewer(
            setup.state.person_id,
            setup.state.tenant_id,
            "admin",
            "Fictional Sender",
            session or setup.state.session_id,
        ),
        now=now or datetime.now(UTC),
    )


async def setup_world(postgres: Any, tmp_path: Path, cfg: providers.App) -> tuple[Any, UUID, UUID]:
    setup = await _setup(postgres, tmp_path)
    await _organisation(setup)
    await _reconcile(setup.sessions, setup.state)
    settings = setup.settings.model_copy(
        update={"public_learner_tenant_id": uuid4(), "operations_tenant_id": uuid4()}
    )
    email_http.install(setup.app, RouteContext(settings, setup.require_actor, setup.sessions))
    lead_id, mailbox_id = uuid4(), uuid4()
    now = datetime.now(UTC)
    async with setup.sessions() as db, db.begin():
        db.add(
            Lead(
                id=lead_id,
                tenant_id=setup.state.tenant_id,
                revision=1,
                source="manual",
                payload={"email_opt_in": True},
                name="Fictional Buyer",
                email="buyer@example.test",
                stage="new",
                owner_person_id=setup.state.person_id,
                assigned_at=now,
                owner_reason="Fictional fixture assignment",
                attempts=0,
                calls=0,
                repeats=0,
                test_data=False,
                created_by_person_id=setup.state.person_id,
                created_at=now,
                updated_at=now,
            )
        )
        db.add(
            LeadDeskSettings(
                tenant_id=setup.state.tenant_id,
                revision=1,
                config={
                    "outreach": {
                        "quiet": {"days": list(range(7)), "start": "00:00", "end": "23:59"}
                    }
                },
                updated_at=now,
            )
        )
        db.add(
            EmailMailbox(
                id=mailbox_id,
                tenant_id=setup.state.tenant_id,
                person_id=setup.state.person_id,
                provider="microsoft",
                generation=1,
                status="connected",
                address="sender@example.test",
                access_box=providers.seal(
                    cfg,
                    "fictional-access",
                    tenant_id=setup.state.tenant_id,
                    person_id=setup.state.person_id,
                    kind="access",
                ),
                refresh_box=providers.seal(
                    cfg,
                    "fictional-refresh",
                    tenant_id=setup.state.tenant_id,
                    person_id=setup.state.person_id,
                    kind="refresh",
                ),
                expires_at=now + timedelta(hours=1),
                created_at=now,
                updated_at=now,
            )
        )
    async with setup.sessions() as db, db.begin():
        lead = await db.get(Lead, lead_id)
        assert lead is not None
        desk(setup, db)._event(
            lead,
            "edited",
            {"email_opt_in": True, "evidence": "Fictional consent fixture"},
            actor=setup.state.person_id,
        )
    return setup, lead_id, mailbox_id


async def queued(setup: Any, lead_id: UUID, mailbox_id: UUID) -> UUID:
    async with setup.sessions() as db, db.begin():
        row = await service.queue(
            desk(setup, db),
            lead_id,
            service.Send(
                command_id=uuid4(),
                mailbox_id=mailbox_id,
                subject="Hello {{firstName}}",
                body="<p>Welcome {{fullName}}</p>",
            ),
        )
        return row.id


def test_oauth_state_replay_session_binding_disconnect_and_stale_callback(
    postgres_harness: Any, tmp_path: Path, configured: providers.App
) -> None:
    async def exercise() -> None:
        setup, _, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        try:
            async with setup.sessions() as db, db.begin():
                url = await service.start_connect(desk(setup, db), configured, ORIGIN)
                state = parse_qs(urlsplit(url).query)["state"][0]
            async with setup.sessions() as db, db.begin():
                with pytest.raises(providers.ProviderError):
                    await service.consume_connect(
                        desk(setup, db, session=uuid4()), configured, state
                    )
            async with setup.sessions() as db, db.begin():
                challenge = await service.consume_connect(desk(setup, db), configured, state)
            async with setup.sessions() as db, db.begin():
                stored = await db.get(EmailOAuth, service.digest(state))
                assert stored is not None and stored.consumed_at and stored.verifier_box == ""
                with pytest.raises(providers.ProviderError):
                    await service.consume_connect(desk(setup, db), configured, state)
            # Disconnect between exchange and persistence fences the callback.
            async with setup.sessions() as db, db.begin():
                await service.disconnect(desk(setup, db), mailbox_id)
            async with setup.sessions() as db, db.begin():
                with pytest.raises(providers.ProviderError):
                    await service.finish_connect(
                        desk(setup, db),
                        configured,
                        challenge,
                        providers.Tokens(
                            "fictional-access", "fictional-refresh", 3600, frozenset()
                        ),
                        "sender@example.test",
                    )
                mb = await db.get(EmailMailbox, mailbox_id)
                assert (
                    mb is not None
                    and mb.status == "disconnected"
                    and mb.access_box is None
                    and mb.refresh_box is None
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize("outcome", ["accepted", "uncertain", "rejected", "crash"])
def test_send_attempt_is_durable_and_never_replayed(
    postgres_harness: Any, tmp_path: Path, configured: providers.App, outcome: str
) -> None:
    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        calls = []
        try:
            message_id = await queued(setup, lead_id, mailbox_id)
            now = datetime.now(UTC)
            leases = await asyncio.gather(
                *[
                    runner.claim(
                        setup.sessions,
                        message_id,
                        now=now,
                        environment="staging",
                        external_side_effects_hold=False,
                    )
                    for _ in range(2)
                ]
            )
            lease = next((v for v in leases if v), None)
            assert lease is not None and sum(v is not None for v in leases) == 1

            async def provider(request: httpx.Request) -> httpx.Response:
                calls.append(request.url.path)
                # Inspect from a separate transaction at the external-effect boundary.
                async with setup.sessions() as db:
                    durable = await db.get(EmailMessage, message_id)
                    assert (
                        durable is not None
                        and durable.status == "dispatching"
                        and durable.lease_id == lease
                    )
                if outcome == "uncertain":
                    raise httpx.ReadTimeout("fictional transport interruption")
                if outcome == "rejected":
                    return httpx.Response(400, json={"error": "private provider words"})
                if outcome == "crash":
                    raise RuntimeError("synthetic process failure after effect")
                return httpx.Response(202)

            async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
                if outcome == "crash":
                    with pytest.raises(RuntimeError):
                        await runner.deliver(
                            setup.sessions,
                            message_id,
                            lease,
                            client,
                            now=now,
                            environment="staging",
                            external_side_effects_hold=False,
                            origin=ORIGIN,
                        )
                    async with setup.sessions() as db, db.begin():
                        assert await runner.recover(db, now + timedelta(minutes=3)) == 1
                    expected = "uncertain"
                else:
                    expected = {
                        "accepted": "accepted",
                        "uncertain": "uncertain",
                        "rejected": "failed",
                    }[outcome]
                    assert (
                        await runner.deliver(
                            setup.sessions,
                            message_id,
                            lease,
                            client,
                            now=now,
                            environment="staging",
                            external_side_effects_hold=False,
                            origin=ORIGIN,
                        )
                        == expected
                    )
                assert (
                    await runner.deliver(
                        setup.sessions,
                        message_id,
                        lease,
                        client,
                        now=now,
                        environment="staging",
                        external_side_effects_hold=False,
                        origin=ORIGIN,
                    )
                    is None
                )
                assert (
                    await runner.claim(
                        setup.sessions,
                        message_id,
                        now=now,
                        environment="staging",
                        external_side_effects_hold=False,
                    )
                    is None
                )
            assert calls == ["/v1.0/me/sendMail"]
            async with setup.sessions() as db:
                row = await db.get(EmailMessage, message_id)
                assert row is not None and row.status == expected and row.lease_id is None
                touch = await db.get(LeadTouch, row.touch_id)
                assert touch is not None and touch.status == (
                    "failed" if outcome == "rejected" else "sent"
                )
                audits = list(
                    await db.scalars(
                        select(AuditEvent).where(AuditEvent.tenant_id == setup.state.tenant_id)
                    )
                )
                assert all(
                    "fictional-access" not in str(a.payload) and "Welcome" not in str(a.payload)
                    for a in audits
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


@pytest.mark.parametrize(
    "change", ["membership", "recipient", "disconnect", "suppress", "real_staging_recipient"]
)
def test_execution_rechecks_authority_and_recipient(
    postgres_harness: Any, tmp_path: Path, configured: providers.App, change: str
) -> None:
    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        try:
            message_id = await queued(setup, lead_id, mailbox_id)
            async with setup.sessions() as db, db.begin():
                if change == "membership":
                    await db.execute(
                        update(Membership)
                        .where(
                            Membership.tenant_id == setup.state.tenant_id,
                            Membership.person_id == setup.state.person_id,
                        )
                        .values(role="viewer")
                    )
                elif change == "recipient":
                    await db.execute(
                        update(Lead)
                        .where(Lead.id == lead_id)
                        .values(email="different@example.test")
                    )
                elif change == "disconnect":
                    await service.disconnect(desk(setup, db), mailbox_id)
                elif change == "suppress":
                    sub = await service.subscription(desk(setup, db), "buyer@example.test")
                    sub.suppressed_at = datetime.now(UTC)
                else:
                    await db.execute(
                        update(Lead)
                        .where(Lead.id == lead_id)
                        .values(email="fictional@not-an-allowed-domain.in")
                    )
                    await db.execute(
                        update(EmailMessage)
                        .where(EmailMessage.id == message_id)
                        .values(recipient="fictional@not-an-allowed-domain.in")
                    )
            assert (
                await runner.claim(
                    setup.sessions,
                    message_id,
                    now=datetime.now(UTC),
                    environment="staging",
                    external_side_effects_hold=False,
                )
                is None
            )
            async with setup.sessions() as db:
                row = await db.get(EmailMessage, message_id)
                assert row is not None and row.status == "cancelled" and row.attempted_at is None
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_http_settings_idempotency_csrf_lead_isolation_and_template_versions(
    postgres_harness: Any,
    tmp_path: Path,
    configured: providers.App,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                got = await client.get(BASE + "/settings")
                assert got.status_code == 200, got.text
                assert "access_box" not in got.text and "fictional-refresh" not in got.text
                body = {
                    "command_id": str(uuid4()),
                    "mailbox_id": str(mailbox_id),
                    "subject": "Hello",
                    "body": "<p>Welcome</p>",
                }
                denied = await client.post(
                    f"{BASE}/leads/{lead_id}/send",
                    json=body,
                    headers={"Origin": "https://elsewhere.example"},
                )
                assert denied.status_code == 403
                response = await client.post(
                    f"{BASE}/leads/{lead_id}/send", json=body, headers=WRITE
                )
                assert response.status_code == 202, response.text
                repeated = await client.post(
                    f"{BASE}/leads/{lead_id}/send", json=body, headers=WRITE
                )
                assert repeated.json()["id"] == response.json()["id"]
                conflict = await client.post(
                    f"{BASE}/leads/{lead_id}/send",
                    json={**body, "subject": "Different"},
                    headers=WRITE,
                )
                assert conflict.status_code == 409
                assert (await client.get(f"{BASE}/leads/{uuid4()}")).status_code == 404
                template_id = uuid4()
                template = {
                    "command_id": str(uuid4()),
                    "expected_version": 0,
                    "name": "Welcome",
                    "subject": "Hello {{firstName}}",
                    "body": "<p>Hello {{fullName}}</p>",
                }
                first = await client.put(
                    f"{BASE}/templates/{template_id}", json=template, headers=WRITE
                )
                assert first.status_code == 200, first.text
                second = await client.put(
                    f"{BASE}/templates/{template_id}",
                    json={
                        **template,
                        "command_id": str(uuid4()),
                        "expected_version": 1,
                        "subject": "Updated",
                    },
                    headers=WRITE,
                )
                assert second.status_code == 200, second.text
                stale = await client.put(
                    f"{BASE}/templates/{template_id}",
                    json={**template, "command_id": str(uuid4())},
                    headers=WRITE,
                )
                assert stale.status_code == 409
                versions = await client.get(f"{BASE}/templates?template_id={template_id}")
                assert {v["version"] for v in versions.json()} == {1, 2}
                started = await client.post(BASE + "/oauth/microsoft/start", headers=WRITE)
                assert started.status_code == 200, started.text
                redirect = parse_qs(urlsplit(started.json()["url"]).query)["redirect_uri"][0]
                assert redirect == ORIGIN + BASE + "/oauth/microsoft/callback"
                monkeypatch.delenv("AC_EMAIL_MICROSOFT_CLIENT_SECRET")
                unavailable = await client.post(BASE + "/oauth/microsoft/start", headers=WRITE)
                assert unavailable.status_code == 409 and "being set up" in unavailable.text
            async with setup.sessions() as db:
                assert await db.scalar(select(func.count()).select_from(EmailTemplate)) == 2
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_reply_sync_authenticates_lineage_and_deduplicates(
    postgres_harness: Any, tmp_path: Path, configured: providers.App
) -> None:
    async def exercise() -> None:
        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        try:
            message_id = await queued(setup, lead_id, mailbox_id)
            now = datetime.now(UTC)
            async with setup.sessions() as db, db.begin():
                row = await db.get(EmailMessage, message_id)
                assert row is not None
                row.status = "accepted"
                internet_id = row.internet_id

            def provider(request: httpx.Request) -> httpx.Response:
                assert request.url.host == "graph.microsoft.com"
                return httpx.Response(
                    200,
                    json={
                        "value": [
                            {
                                "id": "reply-1",
                                "from": {"emailAddress": {"address": "buyer@example.test"}},
                                "subject": "Re: hello",
                                "bodyPreview": "<script>text only</script> {{literalBuyerText}}",
                                "internetMessageId": "<reply1@example.test>",
                                "receivedDateTime": now.isoformat(),
                                "internetMessageHeaders": [
                                    {"name": "In-Reply-To", "value": internet_id}
                                ],
                            },
                            {
                                "id": "unrelated",
                                "from": {"emailAddress": {"address": "other@example.test"}},
                                "subject": "Re: hello",
                                "bodyPreview": "unrelated",
                                "internetMessageId": "<other@example.test>",
                                "receivedDateTime": now.isoformat(),
                                "internetMessageHeaders": [
                                    {"name": "In-Reply-To", "value": internet_id}
                                ],
                            },
                        ]
                    },
                )

            async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
                assert (
                    await inbox.sync_one(
                        setup.sessions,
                        mailbox_id,
                        client,
                        now=now,
                        external_side_effects_hold=False,
                    )
                    == 1
                )
                assert (
                    await inbox.sync_one(
                        setup.sessions,
                        mailbox_id,
                        client,
                        now=now + timedelta(seconds=1),
                        external_side_effects_hold=False,
                    )
                    == 0
                )
            async with setup.sessions() as db:
                rows = list(
                    await db.scalars(
                        select(EmailMessage).where(EmailMessage.direction == "inbound")
                    )
                )
                assert (
                    len(rows) == 1 and rows[0].lead_id == lead_id and "<script>" not in rows[0].body
                )
                assert "{{literalBuyerText}}" in rows[0].text_body
                sent = await db.get(EmailMessage, message_id)
                assert sent is not None and sent.status == "replied"
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_resend_campaign_freezes_consent_pause_unsubscribe_and_delivery_events(
    postgres_harness: Any,
    tmp_path: Path,
    configured: providers.App,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def exercise() -> None:
        import hashlib
        import hmac
        import json

        from ac_platform.lead_desk.email import webhook
        from ac_platform.lead_desk.email.models import EmailCampaign, EmailWebhook

        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
        try:
            now = datetime.now(UTC)
            template_id = uuid4()
            async with setup.sessions() as db, db.begin():
                await service.save_template(
                    desk(setup, db),
                    template_id,
                    service.TemplateCommand(
                        command_id=uuid4(),
                        expected_version=0,
                        name="Welcome",
                        subject="Hello {{firstName}}",
                        body="<p>Welcome</p>",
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
            async with setup.sessions() as db, db.begin():
                job = await service.create_campaign(desk(setup, db), command)
                job_id = job.id
                job.status = "paused"
                message_id = await db.scalar(
                    select(EmailMessage.id).where(EmailMessage.campaign_id == job.id)
                )
            assert message_id is not None
            assert (
                await runner.claim(
                    setup.sessions,
                    message_id,
                    now=now,
                    environment="staging",
                    external_side_effects_hold=False,
                )
                is None
            )
            async with setup.sessions() as db, db.begin():
                job = await db.get(EmailCampaign, job_id)
                assert job is not None
                job.status = "running"
            calls = []

            def provider(request: httpx.Request) -> httpx.Response:
                calls.append(request)
                assert request.url.host == "api.resend.com"
                payload = json.loads(request.content)
                assert payload["to"] == ["buyer@example.test"]
                assert payload["reply_to"] == "sender@example.test"
                assert payload["tags"] == [
                    {"name": "sx_email_id", "value": str(message_id)},
                    {"name": "sx_tenant_id", "value": str(setup.state.tenant_id)},
                ]
                return httpx.Response(200, json={"id": "fictional-resend-id"})

            lease = await runner.claim(
                setup.sessions,
                message_id,
                now=now,
                environment="staging",
                external_side_effects_hold=False,
            )
            assert lease is not None
            async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
                assert (
                    await runner.deliver(
                        setup.sessions,
                        message_id,
                        lease,
                        client,
                        now=now,
                        environment="staging",
                        external_side_effects_hold=False,
                        origin="https://app.salesxray.in",
                    )
                    == "accepted"
                )
            assert len(calls) == 1
            monkeypatch.setenv(
                "AC_EMAIL_RESEND_WEBHOOK_SECRET", "whsec_" + base64.b64encode(b"w" * 32).decode()
            )
            body = {
                "type": "email.delivered",
                "data": {
                    "email_id": "fictional-resend-id",
                    "message_id": "<real-provider-id@example.test>",
                    "from": "hello@mail.salesxray.in",
                    "to": ["buyer@example.test"],
                    "tags": {
                        "sx_email_id": str(message_id),
                        "sx_tenant_id": str(setup.state.tenant_id),
                    },
                },
            }
            raw = json.dumps(body).encode()
            timestamp = str(int(now.timestamp()))
            sid = "msg_fictional_receipt"
            signature = base64.b64encode(
                hmac.new(
                    b"w" * 32, sid.encode() + b"." + timestamp.encode() + b"." + raw, hashlib.sha256
                ).digest()
            ).decode()
            event_id, parsed = webhook.verify(
                raw,
                {"svix-id": sid, "svix-timestamp": timestamp, "svix-signature": "v1," + signature},
                now=now,
            )
            assert await webhook.apply(setup.sessions, event_id, parsed, now=now)
            assert not await webhook.apply(setup.sessions, event_id, parsed, now=now)
            with pytest.raises(webhook.InvalidWebhook):
                webhook.verify(
                    raw + b" ",
                    {
                        "svix-id": sid,
                        "svix-timestamp": timestamp,
                        "svix-signature": "v1," + signature,
                    },
                    now=now,
                )
            body["type"] = "email.bounced"
            assert await webhook.apply(
                setup.sessions, service.digest("fictional-bounce"), body, now=now
            )
            body["type"] = "email.delivered"
            assert await webhook.apply(
                setup.sessions, service.digest("fictional-late-delivery"), body, now=now
            )
            async with setup.sessions() as db:
                row = await db.get(EmailMessage, message_id)
                assert (
                    row is not None and row.status == "bounced" and row.consent_event_id is not None
                )
                sub = await db.get(
                    EmailSubscription, (setup.state.tenant_id, service.digest("buyer@example.test"))
                )
                assert sub is not None and sub.suppressed_at is not None
                assert await db.scalar(select(func.count()).select_from(EmailWebhook)) == 3
                assert await db.scalar(select(func.count()).select_from(EmailMessage)) == 1
            # A repeated campaign command cannot create another audience.
            async with setup.sessions() as db, db.begin():
                assert (await service.create_campaign(desk(setup, db), command)).id == job_id
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_welcome_enrollment_is_once_and_excludes_imports_and_prior_leads(
    postgres_harness: Any, tmp_path: Path, configured: providers.App
) -> None:
    async def exercise() -> None:
        from ac_platform.lead_desk.email import automation

        setup, original_id, _ = await setup_world(postgres_harness, tmp_path, configured)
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
                        body="<p>Welcome</p>",
                    ),
                )
                job = await service.create_campaign(
                    desk(setup, db),
                    service.CampaignCommand(
                        command_id=uuid4(),
                        name="New lead welcome",
                        kind="welcome",
                        template_id=template_id,
                        template_version=1,
                        reply_to="sender@example.test",
                    ),
                )
                job_id = job.id
            now = datetime.now(UTC)
            ids = [uuid4(), uuid4(), uuid4()]
            async with setup.sessions() as db, db.begin():
                for lead_id, source, opted in zip(
                    ids, ["webhook", "csv", "webhook"], [True, True, False], strict=True
                ):
                    lead = Lead(
                        id=lead_id,
                        tenant_id=setup.state.tenant_id,
                        revision=1,
                        source=source,
                        payload={"email_opt_in": opted},
                        name="Fictional new buyer",
                        email=f"{lead_id}@example.test",
                        stage="new",
                        owner_person_id=setup.state.person_id,
                        assigned_at=now,
                        owner_reason="Fictional fixture",
                        attempts=0,
                        calls=0,
                        repeats=0,
                        test_data=False,
                        created_at=now,
                        updated_at=now,
                    )
                    db.add(lead)
                    await db.flush()
                    desk(setup, db)._event(
                        lead,
                        "edited",
                        {"email_opt_in": opted, "evidence": "Fictional consent fixture"},
                        actor=setup.state.person_id,
                    )
            assert await automation.enroll(setup.sessions, now=now + timedelta(seconds=1)) == 1
            assert await automation.enroll(setup.sessions, now=now + timedelta(seconds=2)) == 0
            async with setup.sessions() as db:
                rows = list(
                    await db.scalars(select(EmailMessage).where(EmailMessage.campaign_id == job_id))
                )
                assert (
                    len(rows) == 1 and rows[0].lead_id == ids[0] and rows[0].lead_id != original_id
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_uncertain_mailbox_send_reconciles_only_exact_sent_folder_evidence(
    postgres_harness: Any, tmp_path: Path, configured: providers.App
) -> None:
    async def exercise() -> None:
        from ac_platform.lead_desk.email import reconcile

        setup, lead_id, mailbox_id = await setup_world(postgres_harness, tmp_path, configured)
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
            async with setup.sessions() as db, db.begin():
                await runner.recover(db, now + timedelta(minutes=3))
                row = await db.get(EmailMessage, message_id)
                assert row is not None
                internet_id = row.internet_id
            for recipient, expected in [
                ("other@example.test", "uncertain"),
                ("buyer@example.test", "accepted"),
            ]:

                def provider(request: httpx.Request, recipient: str = recipient) -> httpx.Response:
                    assert (
                        request.method == "GET"
                        and request.url.path == "/v1.0/me/mailFolders/sentitems/messages"
                    )
                    return httpx.Response(
                        200,
                        json={
                            "value": [
                                {
                                    "id": "fictional-sent-id",
                                    "internetMessageId": internet_id,
                                    "from": {"emailAddress": {"address": "sender@example.test"}},
                                    "toRecipients": [{"emailAddress": {"address": recipient}}],
                                }
                            ]
                        },
                    )

                async with (
                    httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client,
                    setup.sessions() as db,
                    db.begin(),
                ):
                    assert (
                        await reconcile.reconcile(desk(setup, db), message_id, client)
                    ).status == expected
            async with setup.sessions() as db:
                row = await db.get(EmailMessage, message_id)
                assert (
                    row is not None
                    and row.lease_id is None
                    and row.provider_id == "fictional-sent-id"
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_email_model_metadata_matches_frozen_migration(postgres_harness: Any) -> None:
    from alembic.autogenerate import compare_metadata
    from alembic.migration import MigrationContext

    from ac_platform.db.models import model_metadata

    with postgres_harness.connect() as connection:
        context = MigrationContext.configure(
            connection,
            opts={
                "compare_type": True,
                "include_object": lambda obj, name, kind, reflected, compared: (
                    kind != "table" or name.startswith("lead_email_")
                ),
            },
        )
        assert compare_metadata(context, model_metadata()) == []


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
