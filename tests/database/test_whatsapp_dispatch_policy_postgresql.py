"""Persisted policy commands and final send proof, with a synthetic Cloud provider."""

import asyncio
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import httpx
import pytest
from psycopg.errors import LockNotAvailable
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from ac_platform.audit.models import AuditEvent
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import connected_apps
from ac_platform.lead_desk.models import Lead, LeadWhatsAppMessage, LeadWhatsAppNumber
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud, dispatch, inbox
from ac_platform.lead_desk.whatsapp import media as files
from ac_platform.lead_desk.whatsapp.http import install_whatsapp_http
from ac_platform.lead_desk.whatsapp.runner import whatsapp_pass
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _admin_sells, _organisation
from tests.database.test_lead_desk_whatsapp_postgresql import (
    BASE,
    CALLER,
    NUMBER_ID,
    WABA_ID,
    WELCOME,
    WRITE,
    FakeCloud,
    _inbound,
    _signed,
    postgres_harness,
)
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import ENV

# pytest imports the explicit disposable-loopback fixture above.
__all__ = ["postgres_harness"]


def test_new_number_without_policy_blocks_manual_and_scheduled_sends(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "1")
    monkeypatch.setenv("AC_WHATSAPP_STOP_FILE", str(tmp_path / "stop"))
    monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "0")
    monkeypatch.setattr(cloud, "Cloud", FakeCloud)
    FakeCloud.sent = []
    FakeCloud.templates_at_meta = [WELCOME]
    cfg = cloud.config()
    assert cfg is not None
    approved_template = {"template": "welcome_lead", "language": "en"}
    template = {**approved_template, "values": ["Asha"]}

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            await _admin_sells(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_whatsapp_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                connected = await client.post(
                    f"{BASE}/whatsapp/connect",
                    json={"code": "signup-code", "wabaId": WABA_ID, "phoneNumberId": NUMBER_ID},
                    headers=WRITE,
                )
                assert connected.status_code == 200, connected.text
                number = connected.json()["numbers"][0]
                assert number["dispatchPolicy"]["mode"] is None
                assert number["dispatchPolicy"]["paused"] is True

                body, headers = _signed(_inbound("wamid.PAUSED", "Hello", datetime.now(UTC)))
                accepted = await client.post(
                    f"{BASE}/whatsapp/webhook", content=body, headers=headers
                )
                assert accepted.status_code == 200, accepted.text
                async with setup.sessions() as db:
                    lead = await db.scalar(select(Lead).where(Lead.phone == f"+{CALLER}"))
                    assert lead is not None
                    lead_id = str(lead.id)

                for kind, message in (("text", {"text": "A reply"}), ("template", template)):
                    reply = await client.post(
                        f"{BASE}/leads/{lead_id}/whatsapp",
                        json={"commandId": str(uuid4()), **message},
                        headers=WRITE,
                    )
                    assert reply.status_code == 200, reply.text
                    assert reply.headers["X-WhatsApp-Error"] == "1"
                    assert any(
                        m["kind"] == kind and m["status"] == "failed" and "paused" in m["error"]
                        for m in reply.json()["messages"]
                        if m["direction"] == "out"
                    )
                bulk = await client.post(
                    f"{BASE}/leads/bulk-whatsapp",
                    json={
                        **template,
                        "leadIds": [lead_id],
                        "commandId": str(uuid4()),
                        "confirm": 1,
                    },
                    headers=WRITE,
                )
                assert bulk.status_code == 200, bulk.text
                assert (bulk.json()["sent"], bulk.json()["failed"]) == (0, 1)

                rule = await client.put(
                    f"{BASE}/whatsapp/numbers/{number['id']}/auto-replies",
                    json={
                        "firstReply": {
                            **approved_template,
                            "on": True,
                            "who": "every_lead",
                            "agreed": True,
                        }
                    },
                    headers=WRITE,
                )
                assert rule.status_code == 200, rule.text
                created = await client.post(
                    f"{BASE}/leads",
                    json={
                        "command_id": str(uuid4()),
                        "name": "New lead",
                        "phone": "+919811100022",
                        "assign": "me",
                    },
                    headers=WRITE,
                )
                assert created.status_code == 201, created.text
                campaign = await client.post(
                    f"{BASE}/whatsapp/campaigns",
                    json={
                        "commandId": str(uuid4()),
                        "kind": "broadcast",
                        "name": "Test broadcast",
                        "filters": {"leadIds": [lead_id]},
                        "steps": [template],
                        "confirm": 1,
                    },
                    headers=WRITE,
                )
                assert campaign.status_code == 201, campaign.text
                result = await whatsapp_pass(
                    setup.sessions, cfg, cloud.Cloud(cfg), now=datetime.now(UTC)
                )
                assert (result["first"], result["campaign"]) == (0, 0)
                assert FakeCloud.sent == []
                async with setup.sessions() as db:
                    attempts = (
                        await db.scalars(
                            select(LeadWhatsAppMessage).where(
                                LeadWhatsAppMessage.auto.in_(("first_reply", "broadcast"))
                            )
                        )
                    ).all()
                    assert sorted((m.auto or "", m.status) for m in attempts) == [
                        ("broadcast", "failed"),
                        ("first_reply", "failed"),
                    ]
                    assert all("paused" in (m.error_title or "") for m in attempts)
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_policy_commands_and_all_send_origins(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "1")
    monkeypatch.setenv("AC_WHATSAPP_STOP_FILE", str(tmp_path / "stop"))
    monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "0")
    monkeypatch.setattr(cloud, "Cloud", FakeCloud)
    FakeCloud.sent = []
    FakeCloud.templates_at_meta = [WELCOME]

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            await _admin_sells(setup)
            install_whatsapp_http(
                setup.app,
                RouteContext(
                    setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()}),
                    setup.require_actor,
                    setup.sessions,
                ),
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                connected = await client.post(
                    f"{BASE}/whatsapp/connect",
                    json={
                        "code": "signup-code",
                        "wabaId": WABA_ID,
                        "phoneNumberId": NUMBER_ID,
                    },
                    headers=WRITE,
                )
                assert connected.status_code == 200
                number = connected.json()["numbers"][0]
                assert number["dispatchPolicy"]["mode"] is None
                number_id = number["id"]
                url = f"{BASE}/whatsapp/numbers/{number_id}/dispatch-policy"
                command = {
                    "commandId": str(uuid4()),
                    "mode": "DRY_RUN",
                    "paused": False,
                    "revision": 0,
                    "reason": "test",
                    "allowlist": [],
                }
                saved = await client.put(url, json=command, headers=WRITE)
                assert saved.status_code == 200, saved.text
                assert saved.json()["numbers"][0]["dispatchPolicy"]["revision"] == 1
                replay = await client.put(url, json=command, headers=WRITE)
                assert replay.status_code == 200
                conflict = await client.put(url, json={**command, "paused": True}, headers=WRITE)
                assert conflict.status_code == 409
                stale = await client.put(
                    url, json={**command, "commandId": str(uuid4())}, headers=WRITE
                )
                assert stale.status_code == 409
                foreign = await client.put(
                    f"{BASE}/whatsapp/numbers/{uuid4()}/dispatch-policy",
                    json=command,
                    headers=WRITE,
                )
                assert foreign.status_code == 404
                bad = await client.put(
                    url,
                    json={**command, "mode": "ALLOWLIST_ONLY", "allowlist": ["5550123"]},
                    headers=WRITE,
                )
                assert bad.status_code == 422

                body, headers = _signed(_inbound("wamid.POLICY", "Hello", datetime.now(UTC)))
                assert (
                    await client.post(f"{BASE}/whatsapp/webhook", content=body, headers=headers)
                ).status_code == 200
                # Unsigned events are rejected in every mode. No test bypass is introduced.
                assert (
                    await client.post(
                        f"{BASE}/whatsapp/webhook",
                        content=body,
                        headers={"Content-Type": "application/json"},
                    )
                ).status_code == 401
                async with setup.sessions() as db:
                    lead = await db.scalar(select(Lead).where(Lead.phone == f"+{CALLER}"))
                    assert lead is not None
                    lead_id = lead.id
                reply_url = f"{BASE}/leads/{lead_id}/whatsapp"
                result = await client.post(
                    reply_url, json={"commandId": str(uuid4()), "text": "Test reply"}, headers=WRITE
                )
                assert result.status_code == 200, result.text
                assert any(
                    m["status"] == "failed" and "no WhatsApp message" in m["error"]
                    for m in result.json()["messages"]
                    if m["direction"] == "out"
                )
                assert FakeCloud.sent == []
                async with setup.sessions() as db, db.begin():
                    desk = LeadDesk(
                        db,
                        Viewer(
                            person_id=setup.state.person_id,
                            tenant_id=setup.state.tenant_id,
                            role="admin",
                            name="Admin",
                        ),
                    )
                    test_result = await connected_apps.test_whatsapp(
                        desk, f"+{CALLER}", UUID(number_id)
                    )
                    assert test_result.status == "failed"
                assert FakeCloud.sent == []

                manual = {
                    **command,
                    "commandId": str(uuid4()),
                    "mode": "MANUAL_ONLY",
                    "revision": 1,
                }
                assert (await client.put(url, json=manual, headers=WRITE)).status_code == 200
                result = await client.post(
                    reply_url,
                    json={"commandId": str(uuid4()), "text": "Human reply"},
                    headers=WRITE,
                )
                assert result.status_code == 200, result.text
                assert len(FakeCloud.sent) == 1

                cfg = cloud.config()
                assert cfg is not None
                async with setup.sessions() as db, db.begin():
                    desk = LeadDesk(
                        db,
                        Viewer(
                            person_id=setup.state.person_id,
                            tenant_id=setup.state.tenant_id,
                            role="system",
                            name="System",
                        ),
                    )
                    # Campaign, first-reply, after-hours and concierge all enter inbox.send
                    # with an automation origin. Each must be refused by MANUAL_ONLY.
                    for origin in (
                        "broadcast",
                        "drip",  # sequence campaign
                        "first_reply",
                        "out_of_hours",
                        "ai_reply",  # concierge
                    ):
                        message = await inbox.send(
                            desk,
                            cfg,
                            cloud.Cloud(cfg),
                            lead_id,
                            command_id=uuid4(),
                            number_id=None,
                            body="Automated reply",
                            template=None,
                            language=None,
                            values=[],
                            auto=origin,
                        )
                        assert message.status == "failed"
                assert len(FakeCloud.sent) == 1
                (tmp_path / "stop").touch()
                result = await client.post(
                    reply_url,
                    json={"commandId": str(uuid4()), "text": "Blocked reply"},
                    headers=WRITE,
                )
                assert result.status_code == 200
                assert len(FakeCloud.sent) == 1
                # A queued job's identity map must not hide a later committed pause.
                async with setup.sessions() as queued:
                    cached = await queued.get(LeadWhatsAppNumber, UUID(number_id))
                    assert cached is not None
                    assert dispatch.policy(cached.config)["paused"] is False
                    paused = await client.put(
                        url,
                        json={
                            **manual,
                            "commandId": str(uuid4()),
                            "revision": 2,
                            "paused": True,
                            "reason": "incident",
                        },
                        headers=WRITE,
                    )
                    assert paused.status_code == 200
                    (tmp_path / "stop").unlink()
                    with pytest.raises(cloud.WhatsAppError, match="paused"):
                        await dispatch.guard(
                            queued,
                            tenant_id=setup.state.tenant_id,
                            number_id=cached.id,
                            to=CALLER,
                            automatic=False,
                        )
                    assert dispatch.policy(cached.config)["paused"] is False
                async with setup.sessions() as db:
                    events = list(
                        (
                            await db.scalars(
                                select(AuditEvent).where(
                                    AuditEvent.action == "whatsapp.dispatch_policy.changed"
                                )
                            )
                        ).all()
                    )
                    assert len(events) == 3  # retries/conflicts never append another audit event
                    assert all(CALLER not in str(event.payload) for event in events)
                    row = await db.scalar(select(LeadWhatsAppNumber))
                    assert row is not None
                    with pytest.raises(cloud.WhatsAppError):
                        await dispatch.guard(
                            db, tenant_id=uuid4(), number_id=row.id, to=CALLER, automatic=False
                        )
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_live_mode_preserves_existing_consent_window_and_template_guards(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.database.test_lead_desk_whatsapp_postgresql import (
        test_whatsapp_conversations_from_connect_to_sla as existing_acceptance,
    )

    original = inbox.connect_number

    async def connected(*args: Any, **kwargs: Any) -> LeadWhatsAppNumber:
        row = await original(*args, **kwargs)
        # Synthetic number only: exercise the complete pre-existing acceptance
        # with an explicit LIVE policy. No production configuration is changed.
        row.config = {
            **row.config,
            dispatch.KEY: {
                "mode": "LIVE",
                "paused": False,
                "allowlist": [],
                "revision": 1,
            },
        }
        await args[0].db.flush()
        return row

    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "1")
    monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "0")
    monkeypatch.setenv("AC_WHATSAPP_STOP_FILE", str(tmp_path / "stop"))
    monkeypatch.setattr(inbox, "connect_number", connected)
    existing_acceptance(postgres_harness, tmp_path, monkeypatch)


@pytest.mark.parametrize("phase", ["between_text_sends", "during_media_upload"])
def test_pause_commits_while_send_transaction_holds_number_foreign_key(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, phase: str
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "1")
    monkeypatch.setenv("AC_WHATSAPP_STOP_FILE", str(tmp_path / "stop"))
    monkeypatch.setenv("AC_WHATSAPP_SEND_STOP", "0")
    monkeypatch.setattr(cloud, "Cloud", FakeCloud)
    FakeCloud.sent = []
    FakeCloud.templates_at_meta = [WELCOME]

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)

        def desk(db: Any) -> LeadDesk:
            return LeadDesk(
                db,
                Viewer(
                    person_id=setup.state.person_id,
                    tenant_id=setup.state.tenant_id,
                    role="admin",
                    name="Admin",
                ),
            )

        try:
            await _organisation(setup)
            await _admin_sells(setup)
            install_whatsapp_http(
                setup.app,
                RouteContext(
                    setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()}),
                    setup.require_actor,
                    setup.sessions,
                ),
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                connected = await client.post(
                    f"{BASE}/whatsapp/connect",
                    json={"code": "signup-code", "wabaId": WABA_ID, "phoneNumberId": NUMBER_ID},
                    headers=WRITE,
                )
                assert connected.status_code == 200
                number_id = UUID(connected.json()["numbers"][0]["id"])
                async with setup.sessions() as db, db.begin():
                    await dispatch.change(
                        desk(db),
                        number_id,
                        mode="MANUAL_ONLY",
                        allowlist=[],
                        paused=False,
                        revision=0,
                        command_id=uuid4(),
                        reason="test",
                    )
                body, headers = _signed(_inbound("wamid.LOCK", "Hello", datetime.now(UTC)))
                assert (
                    await client.post(f"{BASE}/whatsapp/webhook", content=body, headers=headers)
                ).status_code == 200
            async with setup.sessions() as db:
                lead = await db.scalar(select(Lead).where(Lead.phone == f"+{CALLER}"))
                assert lead is not None
                lead_id = lead.id

            async def pause() -> None:
                # The sender's transaction is still open. A pause must commit without
                # waiting for its FK KEY SHARE lock; a DB timeout makes failure bounded.
                async with setup.sessions() as writer, writer.begin():
                    await writer.execute(text("SET LOCAL lock_timeout = '1s'"))
                    await dispatch.change(
                        desk(writer),
                        number_id,
                        mode="MANUAL_ONLY",
                        allowlist=[],
                        paused=True,
                        revision=1,
                        command_id=uuid4(),
                        reason="incident",
                    )
                    # Relaxing the FK conflict must retain exclusion between writers.
                    async with setup.sessions() as competitor, competitor.begin():
                        await competitor.execute(text("SET LOCAL lock_timeout = '100ms'"))
                        with pytest.raises(DBAPIError) as blocked:
                            await dispatch.change(
                                desk(competitor),
                                number_id,
                                mode="DRY_RUN",
                                allowlist=[],
                                paused=False,
                                revision=1,
                                command_id=uuid4(),
                                reason="test",
                            )
                        assert isinstance(blocked.value.orig, LockNotAvailable)

            cfg = cloud.config()
            assert cfg is not None
            api = cloud.Cloud(cfg)
            media_send = AsyncMock()
            monkeypatch.setattr(api, "send_media", media_send, raising=False)
            attachment_id = uuid4()

            async def upload(*args: Any, **kwargs: Any) -> str:
                await pause()
                return "synthetic-upload"

            if phase == "during_media_upload":
                monkeypatch.setattr(
                    files,
                    "one",
                    AsyncMock(
                        return_value=SimpleNamespace(
                            id=attachment_id,
                            kind="image",
                            filename="synthetic.png",
                            content_type="image/png",
                            label="Synthetic image",
                        )
                    ),
                )
                monkeypatch.setattr(files, "meta_id", AsyncMock(side_effect=upload))
            async with setup.sessions() as sending, sending.begin():
                # inbox.send flushes a real message FK before provider work. Keep the
                # same transaction open for the next recipient, as bulk dispatch does.
                first = await inbox.send(
                    desk(sending),
                    cfg,
                    api,
                    lead_id,
                    command_id=uuid4(),
                    number_id=number_id,
                    body="Synthetic reply",
                    template=None,
                    language=None,
                    values=[],
                    media_id=attachment_id if phase == "during_media_upload" else None,
                    store=SimpleNamespace(available=True),
                )
                if phase == "between_text_sends":
                    assert first.status == "sent"
                    # Other config writers must use the compatible lock too;
                    # otherwise a queued settings save can hold up a later pause.
                    async with httpx.AsyncClient(
                        transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
                    ) as client:
                        client.cookies.set(setup.settings.session_cookie_name, setup.token)
                        saved = await asyncio.wait_for(
                            client.put(
                                f"{BASE}/whatsapp/numbers/{number_id}/auto-replies",
                                json={"firstReply": {"on": False}, "outOfHours": {"on": False}},
                                headers=WRITE,
                            ),
                            timeout=3,
                        )
                        assert saved.status_code == 200, saved.text
                        current = saved.json()["numbers"][0]["dispatchPolicy"]
                        assert current["revision"] == 1 and current["paused"] is False
                    await pause()
                else:
                    assert first.status == "failed"
                    assert "paused" in (first.error_title or "")
                following = await inbox.send(
                    desk(sending),
                    cfg,
                    api,
                    lead_id,
                    command_id=uuid4(),
                    number_id=number_id,
                    body="Must be held",
                    template=None,
                    language=None,
                    values=[],
                )
                assert following.status == "failed"
                assert "paused" in (following.error_title or "")
                assert len(FakeCloud.sent) == (1 if phase == "between_text_sends" else 0)
                media_send.assert_not_awaited()
            async with setup.sessions() as db:
                number = await db.get(LeadWhatsAppNumber, number_id)
                assert number is not None
                assert dispatch.policy(number.config)["paused"] is True
                assert dispatch.policy(number.config)["revision"] == 2
        finally:
            await setup.engine.dispose()

    run(exercise())
