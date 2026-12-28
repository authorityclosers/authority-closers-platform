"""WhatsApp in the Sales XRay CRM and the first-response SLA, on PostgreSQL with Meta faked.

An organisation connects its own number; a message from someone new becomes a lead for
the seller the rules pick; the seller replies inside the 24-hour window and only with
a template after it, and only to someone who agreed; statuses move forward only; an
ad lead who said yes on the form gets an instant first reply; a message after hours
gets the after-hours reply once; a lead nobody answers in time alerts the seller and
shows in the SLA report; a lead that leaves takes its words with it.
"""

import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from urllib.parse import parse_qs, urlparse
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import delete, func, select, update

from ac_platform.audit.models import AuditEvent
from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.lead_desk import sla
from ac_platform.lead_desk.models import (
    Lead,
    LeadDeskSettings,
    LeadDevice,
    LeadEvent,
    LeadSlaBreach,
    LeadTouch,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud, inbox
from ac_platform.lead_desk.whatsapp.http import install_whatsapp_http
from ac_platform.tenancy.models import Membership
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _admin_sells, _organisation
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import ENV

WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}
BASE = "/v1/lead-desk"
NUMBER_ID = "10001"
WABA_ID = "55500001"
CALLER = "919876543210"  # a fictional person who writes in


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class FakeCloud:
    """Meta's Cloud API for one fictional business account."""

    sent: list[dict[str, Any]] = []
    templates_at_meta: list[dict[str, Any]] = []

    def __init__(
        self, cfg: cloud.WhatsAppConfig, client: Any = None, *, timeout: float = 15
    ) -> None:
        self.cfg = cfg

    async def exchange(self, code: str, *, redirect_uri: str | None = None) -> str:
        assert code == "signup-code"
        assert redirect_uri is None or redirect_uri.endswith("/v1/lead-desk/whatsapp/callback")
        return "fake-business-token"

    async def shared_accounts(self, token: str) -> list[str]:
        return [WABA_ID]

    async def phone_numbers(self, waba_id: str, token: str) -> list[str]:
        assert waba_id == WABA_ID
        return [NUMBER_ID]

    async def number(self, phone_number_id: str, token: str) -> dict[str, str]:
        return {
            "display_number": "+91 80000 00000",
            "verified_name": "Fictional Homes",
            "quality": "GREEN",
        }

    async def subscribe(self, waba_id: str, token: str) -> None:
        assert waba_id == WABA_ID

    async def register(self, phone_number_id: str, token: str, pin: str) -> None:
        assert len(pin) == 6

    async def send_text(self, phone_number_id: str, token: str, *, to: str, body: str) -> str:
        assert token == "fake-business-token"  # noqa: S105 - the fake's own token
        FakeCloud.sent.append({"to": to, "text": body})
        return f"wamid.OUT{len(FakeCloud.sent)}"

    async def send_template(
        self,
        phone_number_id: str,
        token: str,
        *,
        to: str,
        name: str,
        language: str,
        values: list[str],
    ) -> str:
        FakeCloud.sent.append({"to": to, "template": name, "language": language, "values": values})
        return f"wamid.OUT{len(FakeCloud.sent)}"

    async def templates(self, waba_id: str, token: str) -> list[dict[str, Any]]:
        return FakeCloud.templates_at_meta

    async def create_template(self, waba_id: str, token: str, **kwargs: Any) -> dict[str, Any]:
        FakeCloud.templates_at_meta.append(
            {
                "id": "77700009",
                "name": kwargs["name"],
                "language": kwargs["language"],
                "category": kwargs["category"],
                "status": "PENDING",
                "components": [{"type": "BODY", "text": kwargs["body"]}],
            }
        )
        return {"id": "77700009", "status": "PENDING", "category": kwargs["category"]}

    async def delete_template(self, waba_id: str, token: str, *, name: str) -> None:
        FakeCloud.templates_at_meta = [t for t in FakeCloud.templates_at_meta if t["name"] != name]


def _fake_api(cfg: cloud.WhatsAppConfig) -> cloud.Cloud:
    return cast(cloud.Cloud, FakeCloud(cfg))


WELCOME = {
    "id": "77700001",
    "name": "welcome_lead",
    "language": "en",
    "category": "UTILITY",
    "status": "APPROVED",
    "components": [
        {"type": "BODY", "text": "Hi {{1}}, thanks for your enquiry. When can we call?"}
    ],
}
PENDING = {**WELCOME, "id": "77700002", "name": "site_visit", "status": "PENDING"}


def _signed(payload: dict[str, Any]) -> tuple[bytes, dict[str, str]]:
    body = json.dumps(payload).encode()
    signature = (
        "sha256="
        + hmac.new(ENV["AC_WHATSAPP_APP_SECRET"].encode(), body, hashlib.sha256).hexdigest()
    )
    return body, {"content-type": "application/json", "x-hub-signature-256": signature}


def _inbound(wamid: str, text: str, at: datetime, sender: str = CALLER) -> dict[str, Any]:
    return {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "id": WABA_ID,
                "changes": [
                    {
                        "field": "messages",
                        "value": {
                            "metadata": {"phone_number_id": NUMBER_ID},
                            "contacts": [{"profile": {"name": "Asha Patil"}, "wa_id": sender}],
                            "messages": [
                                {
                                    "from": sender,
                                    "id": wamid,
                                    "timestamp": str(int(at.timestamp())),
                                    "type": "text",
                                    "text": {"body": text},
                                }
                            ],
                        },
                    }
                ],
            }
        ],
    }


def _status(wamid: str, status: str, at: datetime) -> dict[str, Any]:
    payload = _inbound("unused", "", at)
    value = payload["entry"][0]["changes"][0]["value"]
    value["messages"] = []
    value["statuses"] = [{"id": wamid, "status": status, "timestamp": str(int(at.timestamp()))}]
    return payload


def test_whatsapp_conversations_from_connect_to_sla(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(cloud, "Cloud", FakeCloud)
    FakeCloud.sent = []
    FakeCloud.templates_at_meta = [WELCOME, PENDING]
    cfg = cloud.config()
    assert cfg is not None

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            await _admin_sells(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_whatsapp_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            tenant = setup.state.tenant_id
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)

                # ----- connect the organisation's own number -----
                before = (await client.get(f"{BASE}/whatsapp/status")).json()
                assert before["configured"] is True and before["numbers"] == []
                assert before["configId"] == ENV["AC_WHATSAPP_CONFIG_ID"]
                # Connect WhatsApp: off to Meta's Embedded Signup and back.
                start = await client.get(f"{BASE}/whatsapp/start")
                assert start.status_code == 303
                dialog = start.headers["location"]
                assert dialog.startswith("https://www.facebook.com/v23.0/dialog/oauth?")
                assert f"config_id={ENV['AC_WHATSAPP_CONFIG_ID']}" in dialog
                state = parse_qs(urlparse(dialog).query)["state"][0]
                forged = await client.get(
                    f"{BASE}/whatsapp/callback", params={"code": "signup-code", "state": "x.y"}
                )
                assert forged.headers["location"].endswith(
                    "/settings/apps/whatsapp/connect?connect_error=failed"
                )
                back = await client.get(
                    f"{BASE}/whatsapp/callback", params={"code": "signup-code", "state": state}
                )
                assert back.status_code == 303, back.text
                assert back.headers["location"].endswith(
                    "/settings/apps/whatsapp/connect?connected=whatsapp"
                )
                # The page-side path (Embedded Signup's own code) lands on the same number.
                connected = await client.post(
                    f"{BASE}/whatsapp/connect",
                    json={"code": "signup-code", "wabaId": WABA_ID, "phoneNumberId": NUMBER_ID},
                    headers=WRITE,
                )
                assert connected.status_code == 200, connected.text
                status = connected.json()
                assert len(status["numbers"]) == 1
                assert status["numbers"][0]["displayNumber"] == "+91 80000 00000"
                assert {(t["name"], t["status"]) for t in status["templates"]} == {
                    ("welcome_lead", "APPROVED"),
                    ("site_visit", "PENDING"),
                }
                number_id = status["numbers"][0]["id"]
                async with setup.sessions() as db:
                    row = await db.scalar(select(LeadWhatsAppNumber))
                    assert row is not None and "fake-business-token" not in json.dumps(row.token)

                # ----- someone new writes in: a lead, shared out by the rules -----
                now = datetime.now(UTC)
                body, headers = _signed(_inbound("wamid.IN1", "Is the 3 BHK available?", now))
                bad = await client.post(
                    f"{BASE}/whatsapp/webhook",
                    content=body,
                    headers={**headers, "x-hub-signature-256": "sha256=00"},
                )
                assert bad.status_code == 401
                got = await client.post(f"{BASE}/whatsapp/webhook", content=body, headers=headers)
                assert got.status_code == 200 and got.json()["leads"] == 1, got.text
                again = await client.post(f"{BASE}/whatsapp/webhook", content=body, headers=headers)
                assert again.json()["messages"] == 0  # Meta's retry is the same message
                async with setup.sessions() as db:
                    lead = await db.scalar(select(Lead).where(Lead.phone == f"+{CALLER}"))
                    assert lead is not None and lead.name == "Asha Patil"
                    assert lead.owner_person_id == setup.state.person_id
                    assert lead.source_label == "WhatsApp · +91 80000 00000"
                lead_id = str(lead.id)

                chat = (await client.get(f"{BASE}/leads/{lead_id}/whatsapp")).json()
                assert [m["text"] for m in chat["messages"]] == ["Is the 3 BHK available?"]
                assert chat["windowOpen"] is True and chat["optedIn"] is True
                assert chat["optInHow"] == "They messaged you on WhatsApp"
                assert [t["name"] for t in chat["templates"]] == ["welcome_lead"]

                # ----- a reply inside the window, then statuses that only move on -----
                reply = await client.post(
                    f"{BASE}/leads/{lead_id}/whatsapp",
                    json={"commandId": str(uuid4()), "text": "Yes! When can I call you?"},
                    headers=WRITE,
                )
                assert reply.status_code == 200, reply.text
                assert FakeCloud.sent[-1] == {"to": CALLER, "text": "Yes! When can I call you?"}
                for state in ("read", "delivered"):
                    body, headers = _signed(_status("wamid.OUT1", state, now))
                    await client.post(f"{BASE}/whatsapp/webhook", content=body, headers=headers)
                chat = (await client.get(f"{BASE}/leads/{lead_id}/whatsapp")).json()
                out = [m for m in chat["messages"] if m["direction"] == "out"]
                assert out[0]["status"] == "read" and out[0]["by"]

                # ----- after 24 hours: a template only -----
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(LeadWhatsAppMessage)
                        .where(LeadWhatsAppMessage.direction == "in")
                        .values(meta_time=now - timedelta(hours=25))
                    )
                late = await client.post(
                    f"{BASE}/leads/{lead_id}/whatsapp",
                    json={"commandId": str(uuid4()), "text": "Hello again"},
                    headers=WRITE,
                )
                assert late.status_code == 409 and "template" in late.json()["detail"]
                short = await client.post(
                    f"{BASE}/leads/{lead_id}/whatsapp",
                    json={"commandId": str(uuid4()), "template": "welcome_lead", "language": "en"},
                    headers=WRITE,
                )
                assert short.status_code == 422  # its {{1}} is missing
                templated = await client.post(
                    f"{BASE}/leads/{lead_id}/whatsapp",
                    json={
                        "commandId": str(uuid4()),
                        "template": "welcome_lead",
                        "language": "en",
                        "values": ["Asha"],
                    },
                    headers=WRITE,
                )
                assert templated.status_code == 200, templated.text
                assert FakeCloud.sent[-1]["values"] == ["Asha"]
                shown = templated.json()["messages"][-1]
                assert shown["text"] == "Hi Asha, thanks for your enquiry. When can we call?"

                # ----- someone who never agreed gets nothing until the seller records a yes -----
                async with setup.sessions() as db, db.begin():
                    desk = LeadDesk(
                        db,
                        Viewer(
                            person_id=setup.state.person_id,
                            tenant_id=tenant,
                            role="admin",
                            name="A",
                        ),
                    )
                    quiet, _ = await desk.ingest(
                        {"name": "Ravi Kumar", "phone": "+919811100011"},
                        source="manual",
                        actor=setup.state.person_id,
                    )
                    assert quiet is not None
                    quiet_id = str(quiet.id)
                refused = await client.post(
                    f"{BASE}/leads/{quiet_id}/whatsapp",
                    json={
                        "commandId": str(uuid4()),
                        "template": "welcome_lead",
                        "language": "en",
                        "values": ["Ravi"],
                    },
                    headers=WRITE,
                )
                assert refused.status_code == 409 and "agreed" in refused.json()["detail"]
                agreed = await client.post(
                    f"{BASE}/leads/{quiet_id}/whatsapp/opt-in",
                    json={"commandId": str(uuid4()), "agreed": True, "how": "Said yes on the call"},
                    headers=WRITE,
                )
                assert agreed.json()["optedIn"] is True
                assert agreed.json()["optInHow"] == "Said yes on the call"
                assert agreed.json()["noAt"] is None
                # A yes answers the no that was on the screen, and no other one.
                where = f"{BASE}/leads/{quiet_id}/whatsapp"
                yes = {"agreed": True, "how": "Said yes on the call again"}
                no = await client.post(
                    f"{where}/opt-in",
                    json={"commandId": str(uuid4()), "agreed": False, "how": "Said no on a call"},
                    headers=WRITE,
                )
                assert no.status_code == 200 and no.json()["noAt"]
                for named, status in ((None, 409), (no.json()["noAt"], 200)):
                    again = await client.post(
                        f"{where}/opt-in",
                        json={"commandId": str(uuid4()), **yes, "noAt": named},
                        headers=WRITE,
                    )
                    assert again.status_code == status, again.text
                assert again.json()["optedIn"] is True and again.json()["noAt"] is None
                allowed = await client.post(
                    f"{BASE}/leads/{quiet_id}/whatsapp",
                    json={
                        "commandId": str(uuid4()),
                        "template": "welcome_lead",
                        "language": "en",
                        "values": ["Ravi"],
                    },
                    headers=WRITE,
                )
                assert allowed.status_code == 200, allowed.text

                inbox_rows = (await client.get(f"{BASE}/whatsapp/inbox")).json()
                assert {row["leadName"] for row in inbox_rows} == {"Asha Patil", "Ravi Kumar"}
                # The Chats screen's fields: number, kind, direction, status, clock, owner.
                ravi = next(row for row in inbox_rows if row["leadName"] == "Ravi Kumar")
                assert (ravi["lastDirection"], ravi["lastKind"], ravi["lastStatus"]) == (
                    "out",
                    "template",
                    "sent",
                )
                assert ravi["waitingSince"] is None and ravi["accountId"] == number_id
                assert ravi["place"].startswith("WhatsApp · +")
                assert ravi["ownerId"] is None or ravi["ownerName"]
                chats = (await client.get(f"{BASE}/chats")).json()
                assert set(chats["sla"]) == {"on", "minutes"} and chats["generatedAt"]
                assert {t["leadName"] for t in chats["threads"]} == {"Asha Patil", "Ravi Kumar"}
                assert {t["channel"] for t in chats["threads"]} == {"whatsapp"}
                # Read marks (0113): nobody here has opened these chats yet.
                assert all(t["unread"] >= 0 for t in chats["threads"])
                assert all(t["key"].startswith(f"whatsapp:{number_id}:") for t in chats["threads"])
                assert "919811100011" not in str([t["key"] for t in chats["threads"]])

                # ----- templates: create one for review, delete it -----
                made = await client.post(
                    f"{BASE}/whatsapp/numbers/{number_id}/templates",
                    json={
                        "name": "visit_reminder",
                        "language": "en",
                        "category": "UTILITY",
                        "body": "Hi {{1}}, see you at {{2}} tomorrow.",
                        "example": ["Asha", "11 am"],
                    },
                    headers=WRITE,
                )
                assert made.status_code == 201, made.text
                assert ("visit_reminder", "PENDING") in {
                    (t["name"], t["status"]) for t in made.json()["templates"]
                }
                gone = await client.delete(
                    f"{BASE}/whatsapp/numbers/{number_id}/templates/visit_reminder",
                    headers=WRITE,
                )
                assert "visit_reminder" not in {t["name"] for t in gone.json()["templates"]}

                # ----- auto replies: first reply needs a consent question -----
                no_question = await client.put(
                    f"{BASE}/whatsapp/numbers/{number_id}/auto-replies",
                    json={"firstReply": {"on": True, "template": "welcome_lead", "language": "en"}},
                    headers=WRITE,
                )
                assert no_question.status_code == 422
                rules = await client.put(
                    f"{BASE}/whatsapp/numbers/{number_id}/auto-replies",
                    json={
                        "firstReply": {
                            "on": True,
                            "template": "welcome_lead",
                            "language": "en",
                            "consentQuestion": "ok_to_whatsapp?",
                        },
                        "outOfHours": {"on": True, "text": "Thanks! We'll reply when we open."},
                    },
                    headers=WRITE,
                )
                assert rules.status_code == 200, rules.text

            # A new ad lead who said yes, and one who didn't: only the first is greeted.
            async with setup.sessions() as db, db.begin():
                desk = LeadDesk(
                    db,
                    Viewer(
                        person_id=setup.state.person_id, tenant_id=tenant, role="system", name="S"
                    ),
                )
                for name, phone, answer in (
                    ("Meera Shah", "+919811100022", "Yes"),
                    ("Kiran Rao", "+919811100033", "No"),
                ):
                    await desk.ingest(
                        {
                            "field_data": [
                                {"name": "full_name", "values": [name]},
                                {"name": "phone_number", "values": [phone]},
                                {"name": "ok_to_whatsapp?", "values": [answer]},
                            ]
                        },
                        source="meta",
                        source_ref=f"{100000000000100 + len(phone)}{answer}",
                        actor=None,
                    )
            sent_before = len(FakeCloud.sent)
            async with setup.sessions() as db, db.begin():
                assert (
                    await inbox.first_replies(db, cfg, _fake_api(cfg), now=datetime.now(UTC)) == 1
                )
            assert FakeCloud.sent[sent_before:] == [
                {
                    "to": "919811100022",
                    "template": "welcome_lead",
                    "language": "en",
                    "values": ["Meera"],
                }
            ]
            async with setup.sessions() as db, db.begin():
                assert (
                    await inbox.first_replies(db, cfg, _fake_api(cfg), now=datetime.now(UTC)) == 0
                )

            # A message at night gets the after-hours reply, once.
            night = datetime(2027, 1, 18, 17, 0, tzinfo=UTC)  # 22:30 in India, a Monday
            async with setup.sessions() as db, db.begin():
                row = await db.get(LeadDeskSettings, tenant, with_for_update=True)
                if row is None:
                    row = LeadDeskSettings(
                        tenant_id=tenant, revision=1, config={}, updated_at=night
                    )
                    db.add(row)
                row.config = {
                    **(row.config or {}),
                    "work_hours": {
                        "days": [0, 1, 2, 3, 4],
                        "start": "09:00",
                        "end": "18:00",
                        "pause_leads": False,
                    },
                }
                number = await db.scalar(select(LeadWhatsAppNumber))
                assert number is not None
                db.add(
                    LeadWhatsAppMessage(
                        id=uuid4(),
                        tenant_id=tenant,
                        number_id=number.id,
                        lead_id=lead.id,
                        wa_id=CALLER,
                        direction="in",
                        wamid="wamid.NIGHT",
                        kind="text",
                        body="Are you open now?",
                        status="received",
                        meta_time=night - timedelta(minutes=2),
                        created_at=night - timedelta(minutes=2),
                    )
                )
            for expected in (1, 0):
                async with setup.sessions() as db, db.begin():
                    assert (
                        await inbox.out_of_hours_replies(db, cfg, _fake_api(cfg), now=night)
                        == expected
                    )
            assert FakeCloud.sent[-1] == {"to": CALLER, "text": "Thanks! We'll reply when we open."}

            # ----- first-response SLA -----
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                odd = await client.put(
                    f"{BASE}/sla", json={"on": True, "minutes": 7}, headers=WRITE
                )
                assert odd.status_code == 422
                saved = await client.put(
                    f"{BASE}/sla",
                    json={"on": True, "minutes": 5, "alertManagers": True},
                    headers=WRITE,
                )
                assert saved.status_code == 200 and saved.json()["minutes"] == 5
            async with setup.sessions() as db, db.begin():
                # Hours off for this part: the clock starts at arrival.
                row = await db.get(LeadDeskSettings, tenant, with_for_update=True)
                assert row is not None
                row.config = {k: v for k, v in (row.config or {}).items() if k != "work_hours"}
                db.add(
                    LeadDevice(
                        id=uuid4(),
                        tenant_id=tenant,
                        person_id=setup.state.person_id,
                        platform="android",
                        token="fcm-token-1",  # noqa: S106 - a fake phone address
                        token_sha256=hashlib.sha256(b"fcm-token-1").hexdigest(),
                        created_at=datetime.now(UTC),
                        last_seen_at=datetime.now(UTC),
                    )
                )
            later = datetime.now(UTC) + timedelta(minutes=6)
            async with setup.sessions() as db, db.begin():
                breaches = await sla.find_breaches(db, now=later)
            # Asha and Ravi heard from a person; Meera's only reply was automatic and
            # Kiran heard nothing: those two went past 5 minutes.
            async with setup.sessions() as db:
                waiting = {
                    lead.name
                    for lead in (
                        await db.scalars(
                            select(Lead).where(Lead.id.in_([b.lead_id for b in breaches]))
                        )
                    ).all()
                }
            assert waiting == {"Kiran Rao", "Meera Shah"}
            assert all(b.tokens == ["fcm-token-1"] for b in breaches)
            # Managers on a screen see the same two, the longest late first.
            async with setup.sessions() as db:
                late_leads = await sla.late_now(db, tenant, now=later)
            assert {item.lead_name for item in late_leads} == {"Kiran Rao", "Meera Shah"}
            assert all(item.minutes_late >= 1 for item in late_leads)
            assert all(item.owner_person_id == setup.state.person_id for item in late_leads)
            async with setup.sessions() as db, db.begin():
                assert await sla.find_breaches(db, now=later + timedelta(minutes=1)) == []
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                report = (await client.get(f"{BASE}/reports/sla")).json()
                assert report["settings"]["minutes"] == 5
                assert report["late"] == []  # seen right now, nobody is past 5 minutes yet
                (seller,) = report["sellers"]
                # Seen right now, Meera and Kiran are still inside their 5 minutes.
                assert (
                    seller["leads"],
                    seller["inTime"],
                    seller["breached"],
                    seller["waiting"],
                ) == (4, 2, 0, 2)
                assert seller["medianMinutes"] == 0

            # ----- a lead that leaves takes its WhatsApp words with it -----
            async with setup.sessions() as db, db.begin():
                await db.execute(delete(LeadSlaBreach).where(LeadSlaBreach.lead_id == lead.id))
                # Its outreach touches first (v1.95; deletion.py does the same).
                await db.execute(delete(LeadTouch).where(LeadTouch.lead_id == lead.id))
                await db.execute(delete(LeadEvent).where(LeadEvent.lead_id == lead.id))
                await db.execute(delete(Lead).where(Lead.id == lead.id))
            async with setup.sessions() as db, db.begin():
                assert await inbox.erasure_sweep(db, datetime.now(UTC)) >= 3
            async with setup.sessions() as db:
                left = await db.scalar(
                    select(func.count())
                    .select_from(LeadWhatsAppMessage)
                    .where(
                        LeadWhatsAppMessage.lead_id == lead.id,
                        LeadWhatsAppMessage.body.is_not(None),
                    )
                )
                assert left == 0
        finally:
            await setup.engine.dispose()

    run(exercise())


class AppNumberCloud(FakeCloud):
    """The number is also on the WhatsApp Business app ("coexistence")."""

    async def number(self, phone_number_id: str, token: str) -> dict[str, str]:
        return {**await super().number(phone_number_id, token), "on_app": "yes"}

    async def register(self, phone_number_id: str, token: str, pin: str) -> None:
        raise AssertionError("a WhatsApp Business app number is never registered again")

    synced: list[str] = []

    async def sync_app_data(self, phone_number_id: str, token: str, kind: str) -> None:
        AppNumberCloud.synced.append(kind)


def _echo(wamid: str, text: str, at: datetime, to: str = CALLER) -> dict[str, Any]:
    return {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "id": WABA_ID,
                "changes": [
                    {
                        "field": "smb_message_echoes",
                        "value": {
                            "metadata": {"phone_number_id": NUMBER_ID},
                            "message_echoes": [
                                {
                                    "from": "918000000000",
                                    "to": to,
                                    "id": wamid,
                                    "timestamp": str(int(at.timestamp())),
                                    "type": "text",
                                    "text": {"body": text},
                                }
                            ],
                        },
                    }
                ],
            }
        ],
    }


def test_a_whatsapp_business_app_number_joins_without_registering_and_its_echoes_show(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(cloud, "Cloud", AppNumberCloud)
    FakeCloud.sent = []
    FakeCloud.templates_at_meta = [WELCOME]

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
                start = await client.get(f"{BASE}/whatsapp/start", params={"business_app": "1"})
                assert start.status_code == 303
                query = parse_qs(urlparse(start.headers["location"]).query)
                assert json.loads(query["extras"][0])["featureType"] == (
                    "whatsapp_business_app_onboarding"
                )
                back = await client.get(
                    f"{BASE}/whatsapp/callback",
                    params={"code": "signup-code", "state": query["state"][0]},
                )
                assert back.headers["location"].endswith("connected=whatsapp"), back.text
                async with setup.sessions() as db:
                    row = await db.scalar(select(LeadWhatsAppNumber))
                    assert row is not None
                # The page goes on by itself: joined to the phone's app, never registered.
                step = await client.post(
                    f"{BASE}/whatsapp/numbers/{row.id}/setup", json={}, headers=WRITE
                )
                assert step.status_code == 200 and step.json()["onApp"] is True, step.text
                async with setup.sessions() as db:
                    row = await db.scalar(select(LeadWhatsAppNumber))
                    assert row is not None and row.pin is None
                assert AppNumberCloud.synced == ["smb_app_state_sync", "history"]

                now = datetime.now(UTC)
                for payload in (
                    _inbound("wamid.APPIN", "Hi, is this Authority Closers?", now),
                    _echo("wamid.APPECHO", "Yes! Typed on the phone.", now + timedelta(seconds=5)),
                    _echo("wamid.APPECHO", "Yes! Typed on the phone.", now + timedelta(seconds=5)),
                ):
                    body, headers = _signed(payload)
                    got = await client.post(
                        f"{BASE}/whatsapp/webhook", content=body, headers=headers
                    )
                    assert got.status_code == 200, got.text
                async with setup.sessions() as db:
                    rows = (
                        await db.scalars(
                            select(LeadWhatsAppMessage).order_by(LeadWhatsAppMessage.meta_time)
                        )
                    ).all()
                    assert [(m.direction, m.status, m.body) for m in rows] == [
                        ("in", "received", "Hi, is this Authority Closers?"),
                        ("out", "sent", "Yes! Typed on the phone."),
                    ]
                    assert rows[0].lead_id is not None and rows[1].lead_id == rows[0].lead_id
                    leads = await db.scalar(
                        select(func.count())
                        .select_from(Lead)
                        .where(Lead.phone == cloud.e164(CALLER))
                    )
                    assert leads == 1
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_every_new_lead_gets_the_first_reply_once_a_manager_confirms_people_agreed(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(cloud, "Cloud", FakeCloud)
    FakeCloud.sent = []
    FakeCloud.templates_at_meta = [WELCOME]
    cfg = cloud.config()
    assert cfg is not None

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            await _admin_sells(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_whatsapp_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            tenant = setup.state.tenant_id
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                connected = await client.post(
                    f"{BASE}/whatsapp/connect",
                    json={"code": "signup-code", "wabaId": WABA_ID, "phoneNumberId": NUMBER_ID},
                    headers=WRITE,
                )
                number_id = connected.json()["numbers"][0]["id"]
                url = f"{BASE}/whatsapp/numbers/{number_id}/auto-replies"
                every = {"on": True, "template": "welcome_lead", "language": "en"}
                unconfirmed = await client.put(
                    url, json={"firstReply": {**every, "who": "every_lead"}}, headers=WRITE
                )
                assert unconfirmed.status_code == 422
                assert "agreed" in unconfirmed.text
                saved = await client.put(
                    url,
                    json={"firstReply": {**every, "who": "every_lead", "agreed": True}},
                    headers=WRITE,
                )
                assert saved.status_code == 200, saved.text
                rule = saved.json()["numbers"][0]["autoReplies"]["firstReply"]
                assert rule["who"] == "every_lead" and rule["agreed"] is True
                assert rule["agreedAt"]

            # A lead added by hand and a website lead are greeted; a file import, test
            # data and an old lead brought in late are not.
            async with setup.sessions() as db, db.begin():
                desk = LeadDesk(
                    db,
                    Viewer(
                        person_id=setup.state.person_id, tenant_id=tenant, role="system", name="S"
                    ),
                )
                for name, phone, source in (
                    ("Meera Shah", "+919811100022", "manual"),
                    ("Kiran Rao", "+919811100033", "webhook"),
                    ("Old Contact", "+919811100044", "csv"),
                ):
                    await desk.ingest(
                        {"name": name, "phone": phone},
                        source=source,
                        source_ref=f"every-{phone}",
                        actor=None,
                    )
                # Never greeted either: a test lead (Meta's testing tool) and an old ad
                # lead brought in now by a backfill (it sent its form three weeks ago).
                await desk.ingest(
                    {"name": "Test Lead", "phone": "+919811100055"},
                    source="meta",
                    source_ref="every-test",
                    actor=None,
                    test_data=True,
                )
                await desk.ingest(
                    {"name": "Late Lead", "phone": "+919811100066"},
                    source="meta",
                    source_ref="every-backfill",
                    actor=None,
                    received_at=datetime.now(UTC) - timedelta(days=21),
                )
            async with setup.sessions() as db, db.begin():
                assert (
                    await inbox.first_replies(db, cfg, _fake_api(cfg), now=datetime.now(UTC)) == 2
                )
            assert sorted(item["to"] for item in FakeCloud.sent) == [
                "919811100022",
                "919811100033",
            ]
            async with setup.sessions() as db, db.begin():
                assert (
                    await inbox.first_replies(db, cfg, _fake_api(cfg), now=datetime.now(UTC)) == 0
                )
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_team_members_and_the_not_leads_list_never_become_leads(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """sx-wa-inbound-ignore: a teammate's own number and the numbers an admin put on Not
    leads are kept in the inbox with no lead (no allocation, no first reply); everyone else
    is filed as before; a lead that already had a listed number is left as it was."""
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(cloud, "Cloud", FakeCloud)
    FakeCloud.sent = []
    FakeCloud.templates_at_meta = [WELCOME]
    cfg = cloud.config()
    assert cfg is not None
    # Fictional numbers: a seller, a partner, an old lead, a former member, a stranger.
    member, partner, old, former, stranger = (
        "919811100011",
        "919811100022",
        "919811100088",
        "919811100077",
        "919811100033",
    )

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            await _admin_sells(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_whatsapp_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            tenant = setup.state.tenant_id
            now = datetime.now(UTC)
            async with setup.sessions() as db, db.begin():
                for phone, active in (("098111 00011", True), ("+91 98111 00077", False)):
                    person = Person(
                        id=uuid4(),
                        email=f"team-{uuid4().hex}@example.test",
                        display_name="Asha Seller" if active else "Former Seller",
                        whatsapp_number=phone,
                        email_verified_at=now,
                    )
                    db.add(person)
                    await db.flush()
                    db.add(
                        Membership(
                            tenant_id=tenant,
                            person_id=person.id,
                            role="member",
                            status="active" if active else "inactive",
                            ended_at=None if active else now,
                        )
                    )
                desk = LeadDesk(
                    db,
                    Viewer(
                        person_id=setup.state.person_id, tenant_id=tenant, role="system", name="S"
                    ),
                )
                existing, _ = await desk.ingest(
                    {"name": "Old Lead", "phone": f"+{old}"},
                    source="csv",
                    source_ref="old-lead",
                    actor=None,
                )
                assert existing is not None
                existing_id, existing_owner = existing.id, existing.owner_person_id
                existing.binned_at = now
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)
                connected = await client.post(
                    f"{BASE}/whatsapp/connect",
                    json={"code": "signup-code", "wabaId": WABA_ID, "phoneNumberId": NUMBER_ID},
                    headers=WRITE,
                )
                number_id = connected.json()["numbers"][0]["id"]
                async with setup.sessions() as db, db.begin():
                    history_at = now - timedelta(days=2)
                    db.add(
                        LeadWhatsAppMessage(
                            id=uuid4(),
                            tenant_id=tenant,
                            number_id=UUID(number_id),
                            wa_id=old,
                            lead_id=existing_id,
                            direction="in",
                            kind="text",
                            body="Earlier lead message",
                            status="received",
                            meta_time=history_at,
                            created_at=history_at,
                            wamid="wamid.OldLeadHistory",
                        )
                    )
                greet = await client.put(
                    f"{BASE}/whatsapp/numbers/{number_id}/auto-replies",
                    json={
                        "firstReply": {
                            "on": True,
                            "template": "welcome_lead",
                            "language": "en",
                            "who": "every_lead",
                            "agreed": True,
                        }
                    },
                    headers=WRITE,
                )
                assert greet.status_code == 200, greet.text

                # ----- the list: owners and admins, revision and command id -----
                url = f"{BASE}/whatsapp/not-leads"
                empty = (await client.get(url)).json()
                assert empty["revision"] == 0 and empty["entries"] == []
                assert empty["team"] >= 1 and empty["canEdit"] is True
                first = {
                    "entries": [
                        {"number": "98111 00022", "label": "  Partner "},
                        {"number": f"+{old}", "label": "Was a lead"},
                        {"number": "+91 98111-00022", "label": "repeat"},
                    ],
                    "expectedRevision": 0,
                    "commandId": str(uuid4()),
                }
                saved = await client.put(url, json=first, headers=WRITE)
                assert saved.status_code == 200, saved.text
                assert saved.json()["revision"] == 1
                assert saved.json()["entries"] == [
                    {"number": f"+{partner}", "label": "Partner"},
                    {"number": f"+{old}", "label": "Was a lead"},
                ]
                retry = await client.put(url, json=first, headers=WRITE)
                assert retry.status_code == 200 and retry.json()["revision"] == 1
                reused = await client.put(
                    url, json={**first, "entries": [], "expectedRevision": 1}, headers=WRITE
                )
                assert reused.status_code == 409
                stale = await client.put(
                    url, json={**first, "commandId": str(uuid4())}, headers=WRITE
                )
                assert stale.status_code == 409 and "Reload" in stale.json()["detail"]
                bad = await client.put(
                    url,
                    json={
                        "entries": [{"number": "call me"}],
                        "expectedRevision": 1,
                        "commandId": str(uuid4()),
                    },
                    headers=WRITE,
                )
                assert bad.status_code == 422
                too_many = await client.put(
                    url,
                    json={
                        "entries": [{"number": f"+9198{i:08d}"} for i in range(201)],
                        "expectedRevision": 1,
                        "commandId": str(uuid4()),
                    },
                    headers=WRITE,
                )
                assert too_many.status_code == 422
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Membership)
                        .where(Membership.person_id == setup.state.person_id)
                        .values(role="manager")
                    )
                assert (await client.get(url)).status_code == 403
                assert (await client.put(url, json=first, headers=WRITE)).status_code == 403
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Membership)
                        .where(Membership.person_id == setup.state.person_id)
                        .values(role="admin")
                    )
                async with setup.sessions() as db:
                    audits = (
                        await db.scalars(
                            select(AuditEvent).where(
                                AuditEvent.action == "lead_desk.whatsapp.not_leads_changed"
                            )
                        )
                    ).all()
                    assert len(audits) == 1
                    assert audits[0].payload["count"] == 2
                    assert partner not in json.dumps(audits[0].payload)
                    settings_row = await db.get(LeadDeskSettings, tenant)
                    # Its own revision; the team settings form's revision is not bumped.
                    assert settings_row is not None
                    assert settings_row.config["whatsapp_not_leads"]["revision"] == 1

                # ----- people write in -----
                for index, sender in enumerate((member, partner, old, former, stranger)):
                    body, headers = _signed(
                        _inbound(
                            f"wamid.NL{index}", "Hello", now - timedelta(seconds=10 - index), sender
                        )
                    )
                    got = await client.post(
                        f"{BASE}/whatsapp/webhook", content=body, headers=headers
                    )
                    assert got.status_code == 200, got.text
                    assert got.json()["leads"] == (1 if sender in (former, stranger) else 0)
                    assert got.json()["not_leads"] == (1 if sender in (member, partner, old) else 0)

                threads = {
                    thread["leadName"]: thread
                    for thread in (await client.get(f"{BASE}/whatsapp/inbox")).json()
                }
                assert threads["Asha Seller"]["notLead"] == "team"
                assert threads["Asha Seller"]["leadId"] is None
                assert threads["Partner"]["notLead"] == "list"
                assert threads["Old Lead"]["notLead"] is None
                assert threads["Old Lead"]["leadId"] == str(existing_id)
                assert threads["Old Lead"]["binned"] is True
                assert threads["Was a lead"]["leadId"] is None
                assert threads["Was a lead"]["waId"] == old
                old_lead_chat = f"{BASE}/leads/{existing_id}/whatsapp"
                historical = (await client.get(old_lead_chat)).json()
                assert [message["text"] for message in historical["messages"]] == [
                    "Earlier lead message"
                ]
                old_reply = {"commandId": str(uuid4()), "text": "Hello again"}
                refused = await client.post(old_lead_chat, json=old_reply, headers=WRITE)
                assert refused.status_code == 409
                assert refused.json()["detail"] == "This lead is in the Bin. Restore it to reply."
                assert not FakeCloud.sent
                chats = (await client.get(f"{BASE}/chats")).json()["threads"]
                assert sorted(t["notLead"] for t in chats if t["notLead"]) == [
                    "list",
                    "list",
                    "team",
                ]

                # Teammates and partners have separate threads per connected number.
                partner_chat = f"{BASE}/whatsapp/chats/{number_id}/{partner}"
                member_chat = f"{BASE}/whatsapp/chats/{number_id}/{member}"
                assert (await client.get(partner_chat)).json()["messages"][0]["text"] == "Hello"
                listed_chat = f"{BASE}/whatsapp/chats/{number_id}/{old}"
                assert [m["text"] for m in (await client.get(listed_chat)).json()["messages"]] == [
                    "Hello"
                ]
                another_number = uuid4()
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Membership)
                        .where(Membership.person_id == setup.state.person_id)
                        .values(role="member")
                    )
                    row = await db.get(LeadWhatsAppNumber, UUID(number_id))
                    assert row is not None
                    row.config = {
                        **row.config,
                        "dispatch_policy": {"mode": "MANUAL_ONLY", "paused": True},
                    }
                    db.add(
                        LeadWhatsAppNumber(
                            id=another_number,
                            tenant_id=tenant,
                            waba_id=WABA_ID,
                            phone_number_id="10002",
                            display_number="+91 80000 00001",
                            status="active",
                            config={},
                            token=cloud.seal(
                                cfg, "fake-business-token", phone_number_id="10002", what="token"
                            ),
                            connected_by_person_id=setup.state.person_id,
                            created_at=now,
                            updated_at=now,
                        )
                    )
                    await db.flush()
                    db.add(
                        LeadWhatsAppMessage(
                            id=uuid4(),
                            tenant_id=tenant,
                            number_id=another_number,
                            wa_id=member,
                            direction="in",
                            kind="text",
                            body="Hi from the other number",
                            status="received",
                            meta_time=now,
                            created_at=now,
                        )
                    )
                    old_time = now - timedelta(hours=25)
                    await db.execute(
                        update(LeadWhatsAppMessage)
                        .where(
                            LeadWhatsAppMessage.wa_id == member,
                            LeadWhatsAppMessage.number_id == UUID(number_id),
                        )
                        .values(meta_time=old_time, created_at=old_time)
                    )

                chats = (await client.get(f"{BASE}/chats")).json()["threads"]
                team_rows = [item for item in chats if item.get("waId")]
                assert {
                    (item["accountId"], item["waId"], item["windowOpen"]) for item in team_rows
                } == {
                    (number_id, member, False),
                    (number_id, partner, True),
                    (number_id, old, True),
                    (str(another_number), member, True),
                }
                assert len({item["key"] for item in team_rows}) == 4
                older = await client.get(member_chat)
                assert older.json()["windowOpen"] is False
                assert [msg["text"] for msg in older.json()["messages"]] == ["Hello"]

                reply = {"commandId": str(uuid4()), "text": "Hi, how can I help?"}
                closed = await client.post(member_chat, json=reply, headers=WRITE)
                assert (
                    closed.status_code == 409
                    and "needs an approved template" in closed.json()["detail"]
                )
                assert (await client.post(partner_chat, json=reply)).status_code == 403
                assert (
                    await client.post(
                        f"{BASE}/whatsapp/chats/{another_number}/{partner}",
                        json=reply,
                        headers=WRITE,
                    )
                ).status_code == 404

                with monkeypatch.context() as policy:
                    policy.setenv("AC_WHATSAPP_DISPATCH_POLICY_ON", "1")
                    policy.setenv("AC_WHATSAPP_STOP_FILE", str(tmp_path / "not-stopped"))
                    paused = await client.post(partner_chat, json=reply, headers=WRITE)
                    assert (
                        paused.status_code == 409 and "Sends are paused" in paused.json()["detail"]
                    )
                    assert not FakeCloud.sent
                    assert len((await client.get(partner_chat)).json()["messages"]) == 1

                    async with setup.sessions() as db, db.begin():
                        row = await db.get(LeadWhatsAppNumber, UUID(number_id))
                        assert row is not None
                        row.config = {
                            **row.config,
                            "dispatch_policy": {"mode": "MANUAL_ONLY", "paused": False},
                        }

                    sent = await client.post(partner_chat, json=reply, headers=WRITE)
                    assert sent.status_code == 200, sent.text
                    thread = sent.json()
                    assert thread["windowOpen"] and not thread["templates"]
                    assert [(m["direction"], m["text"]) for m in thread["messages"]] == [
                        ("in", "Hello"),
                        ("out", reply["text"]),
                    ]
                    message = thread["messages"][-1]
                    assert message["status"] == "sent" and message["by"]
                    assert (
                        await client.post(partner_chat, json=reply, headers=WRITE)
                    ).status_code == 200
                    assert FakeCloud.sent == [{"to": partner, "text": reply["text"]}]

                async with setup.sessions() as db:
                    saved_reply = await db.get(LeadWhatsAppMessage, UUID(message["id"]))
                    assert saved_reply is not None
                    assert saved_reply.lead_id is None
                    assert saved_reply.sent_by_person_id == setup.state.person_id

                for status in ("delivered", "read"):
                    content, headers = _signed(_status("wamid.OUT1", status, datetime.now(UTC)))
                    acknowledged = await client.post(
                        f"{BASE}/whatsapp/webhook", content=content, headers=headers
                    )
                    assert acknowledged.status_code == 200
                    assert (await client.get(partner_chat)).json()["messages"][-1][
                        "status"
                    ] == status

                # As in a lead's chat: a reaction stands on its message, an answer says to what.
                async def partner_says(wamid: str, **more: Any) -> list[dict[str, Any]]:
                    # Meta's times are whole seconds: past the second our reply went in.
                    at = datetime.now(UTC) + timedelta(seconds=2)
                    payload = _inbound(wamid, "Yes, that one", at, partner)
                    said = payload["entry"][0]["changes"][0]["value"]["messages"][0]
                    if "reaction" in more:
                        del said["text"]
                    said.update(more)
                    content, headers = _signed(payload)
                    got = await client.post(
                        f"{BASE}/whatsapp/webhook", content=content, headers=headers
                    )
                    assert got.status_code == 200, got.text
                    shown: list[dict[str, Any]] = (await client.get(partner_chat)).json()[
                        "messages"
                    ]
                    assert "reaction" not in [m["kind"] for m in shown]
                    return shown

                def on_ours(emoji: str) -> dict[str, Any]:
                    return {
                        "type": "reaction",
                        "reaction": {"message_id": "wamid.OUT1", "emoji": emoji},
                    }

                for index, emoji in enumerate(("👍", "❤️")):
                    shown = await partner_says(f"wamid.PR{index}", **on_ours(emoji))
                    assert [one["emoji"] for one in shown[-1]["reactions"]] == [emoji]
                shown = await partner_says("wamid.PQ", context={"id": "wamid.OUT1"})
                assert [m["text"] for m in shown] == ["Hello", reply["text"], "Yes, that one"]
                assert shown[-1]["replyTo"]["text"] == reply["text"]
                assert shown[-1]["replyTo"]["id"] == shown[-2]["id"]
                shown = await partner_says("wamid.PR9", **on_ours(""))
                assert [m["reactions"] for m in shown] == [[], [], []]
                rerouted = await client.post(listed_chat, json=old_reply, headers=WRITE)
                assert rerouted.status_code == 200
                assert rerouted.json()["messages"][-1]["text"] == old_reply["text"]
                assert FakeCloud.sent[-1] == {"to": old, "text": old_reply["text"]}
                async with setup.sessions() as db, db.begin():
                    await db.execute(
                        update(Membership)
                        .where(Membership.person_id == setup.state.person_id)
                        .values(role="admin")
                    )

            async with setup.sessions() as db:
                kept = {
                    row.wa_id: row.lead_id
                    for row in (
                        await db.scalars(
                            select(LeadWhatsAppMessage).where(
                                LeadWhatsAppMessage.tenant_id == tenant
                            )
                        )
                    ).all()
                }
                assert kept[member] is None and kept[partner] is None
                new_inbound = await db.scalar(
                    select(LeadWhatsAppMessage).where(LeadWhatsAppMessage.wamid == "wamid.NL2")
                )
                assert new_inbound is not None and new_inbound.lead_id is None
                assert kept[former] is not None and kept[stranger] is not None
                phones = set(
                    (await db.scalars(select(Lead.phone).where(Lead.tenant_id == tenant))).all()
                )
                assert f"+{member}" not in phones and f"+{partner}" not in phones
                assert {f"+{old}", f"+{former}", f"+{stranger}"} <= phones
                again = await db.get(Lead, existing_id)
                assert again is not None and again.binned_at is not None
                assert again.owner_person_id == existing_owner

            # A lead added by hand just now is greeted; nobody who wrote in is (the inbound
            # message already exists), and the skipped senders have no lead to greet.
            async with setup.sessions() as db, db.begin():
                desk = LeadDesk(
                    db,
                    Viewer(
                        person_id=setup.state.person_id, tenant_id=tenant, role="system", name="S"
                    ),
                )
                await desk.ingest(
                    {"name": "Meera Shah", "phone": "+919811100099"},
                    source="manual",
                    source_ref="by-hand",
                    actor=None,
                )
            async with setup.sessions() as db, db.begin():
                assert (
                    await inbox.first_replies(db, cfg, _fake_api(cfg), now=datetime.now(UTC)) == 1
                )
            assert [item["to"] for item in FakeCloud.sent] == [partner, old, "919811100099"]
        finally:
            await setup.engine.dispose()

    run(exercise())
