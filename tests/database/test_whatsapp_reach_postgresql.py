"""The automatic first message that doesn't go: who says so, who missed it, and who is never
greeted. PostgreSQL with Meta faked and fictional people."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, update

from ac_platform.http.routes import RouteContext
from ac_platform.identity.models import Person
from ac_platform.lead_desk import connected_apps
from ac_platform.lead_desk.models import (
    Lead,
    LeadSocialAccount,
    LeadSocialMessage,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud, inbox, not_leads
from ac_platform.lead_desk.whatsapp.http import install_whatsapp_http
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _admin_sells, _organisation
from tests.database.test_lead_desk_whatsapp_postgresql import (
    BASE,
    NUMBER_ID,
    WABA_ID,
    WELCOME,
    WRITE,
    FakeCloud,
    _fake_api,
    _signed,
    _status,
    postgres_harness,
)
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import ENV

__all__ = ["postgres_harness"]

OWN = "+919811100099"
EVERY = {
    "on": True,
    "template": "welcome_lead",
    "language": "en",
    "who": "every_lead",
    "agreed": True,
}


def _env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> cloud.WhatsAppConfig:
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
    return cfg


class Desk:
    """One workspace with a connected number, over the API and the store."""

    def __init__(self, setup: Any, client: httpx.AsyncClient, cfg: cloud.WhatsAppConfig) -> None:
        self.setup, self.client, self.cfg = setup, client, cfg
        self.number_id = ""
        self.revision = 0

    async def connect(self) -> None:
        answer = await self.client.post(
            f"{BASE}/whatsapp/connect",
            json={"code": "signup-code", "wabaId": WABA_ID, "phoneNumberId": NUMBER_ID},
            headers=WRITE,
        )
        assert answer.status_code == 200, answer.text
        self.number_id = answer.json()["numbers"][0]["id"]

    async def controls(self, mode: str, allowlist: list[str] | None = None) -> dict[str, Any]:
        answer = await self.client.put(
            f"{BASE}/whatsapp/numbers/{self.number_id}/dispatch-policy",
            json={
                "mode": mode,
                "allowlist": allowlist or [],
                "paused": False,
                "revision": self.revision,
                "commandId": str(uuid4()),
                "reason": "review",
                "confirmLive": mode == "LIVE",
            },
            headers=WRITE,
        )
        assert answer.status_code == 200, answer.text
        self.revision += 1
        return answer.json()["numbers"][0]

    async def replies(self, **rules: Any) -> httpx.Response:
        return await self.client.put(
            f"{BASE}/whatsapp/numbers/{self.number_id}/auto-replies", json=rules, headers=WRITE
        )

    async def number(self) -> dict[str, Any]:
        answer = await self.client.get(f"{BASE}/whatsapp/status")
        assert answer.status_code == 200, answer.text
        return answer.json()["numbers"][0]

    def viewer(self, role: str = "system") -> Viewer:
        state = self.setup.state
        return Viewer(
            person_id=state.person_id, tenant_id=state.tenant_id, role=role, name="Asha Rao"
        )

    async def lead(self, name: str, phone: str | None, **more: Any) -> UUID:
        record = {"name": name, "phone": phone, **more.pop("record", {})}
        async with self.setup.sessions() as db, db.begin():
            lead, _ = await LeadDesk(db, self.viewer()).ingest(
                record,
                **{"source": "webhook", "source_ref": f"r-{uuid4()}", "actor": None, **more},
            )
            return lead.id

    async def greet(self, now: datetime | None = None) -> int:
        async with self.setup.sessions() as db, db.begin():
            return await inbox.first_replies(
                db, self.cfg, _fake_api(self.cfg), now=now or datetime.now(UTC)
            )


def _with_desk(harness: Any, tmp_path: Path, cfg: cloud.WhatsAppConfig, work: Any) -> None:
    async def exercise() -> None:
        setup = await _setup(harness, tmp_path)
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
                desk = Desk(setup, client, cfg)
                await desk.connect()
                await work(desk)
        finally:
            await setup.engine.dispose()

    run(exercise())


def test_settings_say_why_leads_get_nothing_and_who_missed_it(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _env(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        # Nothing automatic is on: nothing to say.
        assert (await desk.controls("ALLOWLIST_ONLY", [OWN]))["blocks"] == []
        saved = await desk.replies(firstReply=EVERY)
        assert saved.status_code == 200, saved.text
        (block,) = saved.json()["numbers"][0]["blocks"]
        assert block["key"] == "test_phones"
        assert block["page"] == "/settings/apps/whatsapp/sending"
        # After-hours replies need work hours too.
        late = await desk.replies(firstReply=EVERY, outOfHours={"on": True, "text": "Tomorrow!"})
        assert [b["key"] for b in late.json()["numbers"][0]["blocks"]] == ["test_phones", "hours"]
        await desk.replies(firstReply=EVERY)

        asha = await desk.lead("Asha Example", "+919811100011")
        await desk.lead("Test Example", "+919811100012", test_data=True)
        await desk.lead("File Example", "+919811100013", source="csv")
        silent = await desk.lead("No Phone", None, record={"email": "someone@example.test"})
        assert await desk.greet() == 0
        assert FakeCloud.sent == []

        number = await desk.number()
        assert number["missed"]["count"] == 1
        assert number["missed"]["reasons"] == [
            {"key": "test_phones", "words": "Only test phones got messages", "count": 1}
        ]
        # A lead nobody tried counts once its half hour is over.
        async with desk.setup.sessions() as db, db.begin():
            row = await db.get(LeadWhatsAppNumber, UUID(desk.number_id))
            assert row is not None
            config = dict(row.config)
            early = (datetime.now(UTC) - timedelta(days=2)).isoformat()
            config["first_reply"] = {
                **config["first_reply"],
                "on_since": early,
                "agreed_at": early,
            }
            row.config = config
            hour = datetime.now(UTC) - timedelta(hours=1)
            await db.execute(
                update(Lead).where(Lead.id == silent).values(created_at=hour, received_at=hour)
            )
        listed = (await desk.client.get(f"{BASE}/whatsapp/numbers/{desk.number_id}/missed")).json()
        assert listed["count"] == 2
        assert {(item["name"], item["reason"]) for item in listed["leads"]} == {
            ("Asha Example", "Only test phones got messages"),
            ("No Phone", "No phone number"),
        }

        # The lead's chat and its history line say why, not only "failed".
        chat = (await desk.client.get(f"{BASE}/leads/{asha}/whatsapp")).json()
        (message,) = chat["messages"]
        assert message["status"] == "failed" and "test phones" in message["error"]
        assert chat["numbers"][0]["missed"] is None  # only the settings read it
        async with desk.setup.sessions() as db:
            page = await LeadDesk(db, desk.viewer("owner")).detail(asha)
            lines = [event.touch for event in page.events if event.touch]
            assert any(line.error and "test phones" in line.error for line in lines)
            health = await connected_apps._whatsapp(db, desk.setup.state.tenant_id)
            assert health.state == "ready"  # WhatsApp itself is fine
            assert health.blockers[0].page == "/settings/apps/whatsapp/sending"

        # Cured: the line goes, and nothing goes out by itself to who missed it.
        assert (await desk.controls("LIVE"))["blocks"] == []
        assert await desk.greet() == 0
        assert FakeCloud.sent == []
        # A person's own send keeps its checks: a recorded yes first.
        body = {
            "commandId": str(uuid4()),
            "template": "welcome_lead",
            "language": "en",
            "values": ["Asha"],
        }
        path = f"{BASE}/leads/{asha}/whatsapp"
        assert (await desk.client.post(path, json=body, headers=WRITE)).status_code == 409
        yes = await desk.client.post(
            f"{path}/opt-in",
            json={"commandId": str(uuid4()), "agreed": True, "how": "On the phone"},
            headers=WRITE,
        )
        assert yes.status_code == 200, yes.text
        # The list says who can be sent it now, and with which words in its blanks.
        rows = (await desk.client.get(f"{BASE}/whatsapp/numbers/{desk.number_id}/missed")).json()
        mine = next(item for item in rows["leads"] if item["leadId"] == str(asha))
        assert mine["ready"] is True and mine["values"][0] == "Asha"
        body["commandId"] = str(uuid4())
        assert (await desk.client.post(path, json=body, headers=WRITE)).status_code == 200
        assert len(FakeCloud.sent) == 1
        assert (await desk.number())["missed"]["count"] == 1  # the one without a phone

        # WhatsApp refuses it later: no payment method. A delivered message cures that.
        for state, keys in (("failed", ["payment"]), ("delivered", [])):
            update_ = _status("wamid.OUT1", state, datetime.now(UTC))
            if state == "failed":
                value = update_["entry"][0]["changes"][0]["value"]
                value["statuses"][0]["errors"] = [{"code": 131042, "title": "Business eligibility"}]
            else:
                async with desk.setup.sessions() as db, db.begin():
                    await db.execute(
                        update(LeadWhatsAppMessage)
                        .where(LeadWhatsAppMessage.wamid == "wamid.OUT1")
                        .values(status="sent", error_code=None, error_title=None)
                    )
            content, headers = _signed(update_)
            await desk.client.post(f"{BASE}/whatsapp/webhook", content=content, headers=headers)
            found = await desk.number()
            assert [b["key"] for b in found["blocks"]] == keys, state

        # Meta takes the template back.
        FakeCloud.templates_at_meta = [{**WELCOME, "status": "PAUSED"}]
        await desk.client.post(
            f"{BASE}/whatsapp/numbers/{desk.number_id}/templates/sync", headers=WRITE
        )
        assert [b["key"] for b in (await desk.number())["blocks"]] == ["template"]

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_first_messages_leave_out_who_they_must_and_reach_those_behind(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _env(monkeypatch, tmp_path)
    monkeypatch.setattr(inbox, "FIRST_REPLIES_AT_ONCE", 2)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        question = "May we message you on WhatsApp?"
        saved = await desk.replies(
            firstReply={**EVERY, "who": "form_yes", "agreed": False, "consentQuestion": question}
        )
        assert saved.status_code == 200, saved.text
        # Two people who said no came first: the one behind them who said yes is greeted.
        for n, answer in ((21, "No"), (22, "No"), (23, "Yes")):
            await desk.lead(
                f"Form {n}", f"+9198111000{n}", record={question: answer}, source="webhook"
            )
        assert await desk.greet() == 1
        assert [item["to"] for item in FakeCloud.sent] == ["919811100023"]

        await desk.replies(firstReply=EVERY)
        tenant = desk.setup.state.tenant_id
        async with desk.setup.sessions() as db, db.begin():
            await not_leads.save(
                LeadDesk(db, desk.viewer("owner")),
                [{"number": "+919811100031", "label": "Partner"}],
                expected_revision=0,
                command_id=uuid4(),
            )
            # Someone the team wrote to from the WhatsApp Business app, before any lead.
            db.add(
                LeadWhatsAppMessage(
                    id=uuid4(),
                    tenant_id=tenant,
                    number_id=UUID(desk.number_id),
                    wa_id="919811100032",
                    direction="out",
                    kind="text",
                    body="See you at 4",
                    status="sent",
                    created_at=datetime.now(UTC),
                )
            )
        for n in (31, 32, 33):
            await desk.lead(f"Site {n}", f"+9198111000{n}")
        while await desk.greet():
            pass
        sent = {item["to"] for item in FakeCloud.sent}
        assert "919811100033" in sent
        assert not sent & {"919811100031", "919811100032"}

        # A message with more blanks than we can fill never went to anyone: not saved.
        FakeCloud.templates_at_meta = [
            WELCOME,
            {
                **WELCOME,
                "id": "77700113",
                "name": "three_blanks",
                "components": [{"type": "BODY", "text": "Hi {{1}}, {{2}} here about {{3}}."}],
            },
        ]
        await desk.client.post(
            f"{BASE}/whatsapp/numbers/{desk.number_id}/templates/sync", headers=WRITE
        )
        refused = await desk.replies(firstReply={**EVERY, "template": "three_blanks"})
        assert refused.status_code == 422 and "blanks" in refused.text

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_a_test_of_the_first_message_goes_the_same_way_to_the_persons_own_phone(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _env(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        async def test() -> connected_apps.TestResult:
            async with desk.setup.sessions() as db, db.begin():
                return await connected_apps.test_first_message(
                    LeadDesk(db, desk.viewer("owner")), None, api=_fake_api(cfg)
                )

        await desk.controls("LIVE")
        with pytest.raises(DeskError, match="Turn on"):
            await test()
        await desk.replies(firstReply=EVERY)
        with pytest.raises(DeskError, match="profile"):
            await test()
        async with desk.setup.sessions() as db, db.begin():
            await db.execute(
                update(Person)
                .where(Person.id == desk.setup.state.person_id)
                .values(whatsapp_number=OWN)
            )
        assert (await desk.number())["testPhone"] == OWN
        assert (await test()).status == "waiting"
        assert FakeCloud.sent[-1]["to"] == OWN[1:]
        assert FakeCloud.sent[-1]["template"] == "welcome_lead"
        # Automatic messages held back: the test says so, where the plain test would go.
        await desk.controls("MANUAL_ONLY")
        held = await test()
        assert held.status == "failed" and "only what people write" in held.words
        # Only a saved test phone: the first of them, not the person's unsaved one.
        assert (await desk.controls("ALLOWLIST_ONLY", ["+919811100098"]))[
            "testPhone"
        ] == "+919811100098"
        async with desk.setup.sessions() as db:
            kept = (await db.scalars(select(LeadWhatsAppMessage))).all()
            assert {(m.lead_id, m.auto) for m in kept} == {(None, None)}

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_a_test_never_costs_the_same_phone_its_first_message_as_a_new_lead(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _env(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        await desk.replies(firstReply=EVERY)
        async with desk.setup.sessions() as db, db.begin():
            await db.execute(
                update(Person)
                .where(Person.id == desk.setup.state.person_id)
                .values(whatsapp_number=OWN)
            )
        async with desk.setup.sessions() as db, db.begin():
            await connected_apps.test_first_message(
                LeadDesk(db, desk.viewer("owner")), None, api=_fake_api(cfg)
            )
        assert len(FakeCloud.sent) == 1
        await desk.lead("Own Form", OWN)
        assert await desk.greet() == 1
        assert await desk.greet() == 0

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_the_missed_list_counts_and_sends_right(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _env(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        tenant = desk.setup.state.tenant_id
        await desk.controls("ALLOWLIST_ONLY", [OWN])
        await desk.replies(firstReply=EVERY)
        asha = await desk.lead("Asha Example", "+919811100041")
        await desk.greet()
        silent = await desk.lead("No Phone", None, record={"email": "someone@example.test"})
        social = await desk.lead("Page Example", None, source_ref="ig:2400000000000099")
        early = datetime.now(UTC) - timedelta(days=2)
        hour = datetime.now(UTC) - timedelta(hours=1)
        async with desk.setup.sessions() as db, db.begin():
            row = await db.get(LeadWhatsAppNumber, UUID(desk.number_id))
            assert row is not None
            first = {**row.config["first_reply"], "on_since": early.isoformat()}
            row.config = {**row.config, "first_reply": {**first, "agreed_at": early.isoformat()}}
            await db.execute(
                update(Lead)
                .where(Lead.id.in_([silent, social]))
                .values(created_at=hour, received_at=hour)
            )
            page = LeadSocialAccount(
                id=uuid4(),
                tenant_id=tenant,
                page_id="1400000000000099",
                page_name="Fictional Homes",
                token={},
                config={},
                status="active",
                connected_by_person_id=desk.setup.state.person_id,
                created_at=early,
                updated_at=early,
            )
            db.add(page)
            await db.flush()
            db.add(
                LeadSocialMessage(
                    id=uuid4(),
                    tenant_id=tenant,
                    account_id=page.id,
                    lead_id=social,
                    channel="instagram",
                    user_id="2400000000000099",
                    direction="in",
                    kind="text",
                    body="Price?",
                    status="received",
                    created_at=hour,
                )
            )
        await desk.controls("LIVE")

        async def listed() -> dict[str, Any]:
            path = f"{BASE}/whatsapp/numbers/{desk.number_id}/missed"
            return {item["name"]: item for item in (await desk.client.get(path)).json()["leads"]}

        # Someone who wrote on Instagram got their answer there: not missed.
        rows = await listed()
        assert set(rows) == {"Asha Example", "No Phone"}
        # A yes helps only who has a number.
        assert rows["Asha Example"]["needsYes"] is True
        assert rows["No Phone"]["needsYes"] is False

        await desk.client.post(
            f"{BASE}/leads/{asha}/whatsapp/opt-in",
            json={"commandId": str(uuid4()), "agreed": True, "how": "On the phone"},
            headers=WRITE,
        )
        # Two managers with the list open, at the same moment: one message.
        mine, theirs = (await listed())["Asha Example"], (await listed())["Asha Example"]
        assert mine["ready"] is True
        plain_send = FakeCloud.send_template

        async def slow(self: FakeCloud, *args: Any, **kwargs: Any) -> str:
            await asyncio.sleep(0.5)
            return await plain_send(self, *args, **kwargs)

        monkeypatch.setattr(FakeCloud, "send_template", slow)
        answers = await asyncio.gather(
            *(
                desk.client.post(
                    f"{BASE}/leads/{asha}/whatsapp",
                    json={
                        "commandId": item["commandId"],
                        "numberId": desk.number_id,
                        "template": "welcome_lead",
                        "language": "en",
                        "values": item["values"],
                    },
                    headers=WRITE,
                )
                for item in (mine, theirs)
            )
        )
        assert [answer.status_code for answer in answers] == [200, 200]
        assert len(FakeCloud.sent) == 1

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_two_managers_at_the_same_moment_send_one_message(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _env(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        asha = await desk.lead("Asha Example", "+919811100051")
        await desk.client.post(
            f"{BASE}/leads/{asha}/whatsapp/opt-in",
            json={"commandId": str(uuid4()), "agreed": True, "how": "On the phone"},
            headers=WRITE,
        )
        plain_send = FakeCloud.send_template

        async def slow(self: FakeCloud, *args: Any, **kwargs: Any) -> str:
            await asyncio.sleep(0.5)
            return await plain_send(self, *args, **kwargs)

        monkeypatch.setattr(FakeCloud, "send_template", slow)
        command = uuid4()

        async def tap() -> UUID:
            # Each manager's request is a session of its own.
            async with desk.setup.sessions() as db, db.begin():
                message = await inbox.send(
                    LeadDesk(db, desk.viewer("owner")),
                    cfg,
                    _fake_api(cfg),
                    asha,
                    command_id=command,
                    number_id=None,
                    body=None,
                    template="welcome_lead",
                    language="en",
                    values=["Asha"],
                )
                return message.id

        first, second = await asyncio.gather(tap(), tap(), return_exceptions=True)
        assert len(FakeCloud.sent) == 1
        assert first == second

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_a_number_connected_again_no_longer_says_it_ended(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _env(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        await desk.replies(firstReply=EVERY)

        async def refused(code: str) -> None:
            async with desk.setup.sessions() as db, db.begin():
                db.add(
                    LeadWhatsAppMessage(
                        id=uuid4(),
                        tenant_id=desk.setup.state.tenant_id,
                        number_id=UUID(desk.number_id),
                        wa_id="919811100061",
                        direction="out",
                        kind="template",
                        status="failed",
                        error_code=code,
                        error_title="Refused",
                        created_at=datetime.now(UTC),
                    )
                )

        await refused("190")
        assert [b["key"] for b in (await desk.number())["blocks"]] == ["connection"]
        await desk.connect()
        assert (await desk.number())["blocks"] == []
        # What connecting doesn't cure is still said.
        await refused("131042")
        await desk.connect()
        assert [b["key"] for b in (await desk.number())["blocks"]] == ["payment"]
        await refused("190")
        assert [b["key"] for b in (await desk.number())["blocks"]] == ["connection"]

    _with_desk(postgres_harness, tmp_path, cfg, work)
