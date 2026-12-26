"""Who wrote first gets no template, and an offer WhatsApp held back has a way on. PostgreSQL
with Meta faked and fictional people."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, update

from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadWhatsAppCampaignLead,
    LeadWhatsAppCampaignMessage,
    LeadWhatsAppMessage,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.whatsapp import inbox
from ac_platform.lead_desk.whatsapp.runner import whatsapp_pass
from tests.database.test_lead_desk_whatsapp_postgresql import (
    BASE,
    WELCOME,
    WRITE,
    FakeCloud,
    _fake_api,
    _inbound,
    _signed,
    _status,
    postgres_harness,
)
from tests.database.test_whatsapp_reach_postgresql import EVERY, Desk, _env, _with_desk

__all__ = ["postgres_harness"]

QUESTION = "May we message you on WhatsApp?"
FORM = {**EVERY, "who": "form_yes", "agreed": False, "consentQuestion": QUESTION}


async def _wrote(desk: Desk, digits: str, text: str = "Hello") -> None:
    content, headers = _signed(_inbound(f"wamid.IN{uuid4()}", text, datetime.now(UTC), digits))
    answer = await desk.client.post(f"{BASE}/whatsapp/webhook", content=content, headers=headers)
    assert answer.status_code == 200, answer.text


async def _lead_of(desk: Desk, digits: str) -> UUID:
    async with desk.setup.sessions() as db:
        found = await db.scalar(select(Lead.id).where(Lead.phone == f"+{digits}"))
        assert found is not None
        return found


async def _pass(desk: Desk, at: datetime | None = None) -> None:
    await whatsapp_pass(
        desk.setup.sessions, desk.cfg, _fake_api(desk.cfg), now=at or datetime.now(UTC)
    )


async def _agreed(desk: Desk, lead: UUID) -> None:
    answer = await desk.client.post(
        f"{BASE}/leads/{lead}/whatsapp/opt-in",
        json={"commandId": str(uuid4()), "agreed": True, "how": "On the phone"},
        headers=WRITE,
    )
    assert answer.status_code == 200, answer.text


async def _sequence(desk: Desk, trigger: dict[str, Any]) -> None:
    made = await desk.client.post(
        f"{BASE}/whatsapp/campaigns",
        json={
            "commandId": str(uuid4()),
            "kind": "sequence",
            "name": "Hello",
            "trigger": trigger,
            "agreed": True,
            "steps": [
                {"template": "welcome_lead", "language": "en", "values": ["{name}"]},
            ],
        },
        headers=WRITE,
    )
    assert made.status_code == 201, made.text


def _body(**more: Any) -> dict[str, Any]:
    return {
        "commandId": str(uuid4()),
        "template": "welcome_lead",
        "language": "en",
        "values": ["Asha"],
        **more,
    }


def test_who_wrote_first_gets_no_template_from_a_sequence(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _env(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        await _sequence(desk, {"on": "new_lead"})
        # Their first message makes the lead, and the lead joins the sequence behind it.
        await _wrote(desk, "919811100041")
        await _pass(desk)
        assert FakeCloud.sent == []
        async with desk.setup.sessions() as db:
            (row,) = (await db.scalars(select(LeadWhatsAppCampaignLead))).all()
            assert (row.status, row.reason) == ("stopped", "replied")
        # Somebody who only filled in a form is still greeted.
        await desk.lead("Form Example", "+919811100042")
        await _pass(desk)
        assert [item["to"] for item in FakeCloud.sent] == ["919811100042"]

    _with_desk(postgres_harness, tmp_path, cfg, work)


@pytest.mark.parametrize("by", ["first_reply", "sequence"])
def test_who_writes_in_the_very_moment_gets_no_template_either(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, by: str
) -> None:
    cfg = _env(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        if by == "first_reply":
            assert (await desk.replies(firstReply=EVERY)).status_code == 200
        else:
            await _sequence(desk, {"on": "new_lead"})
        lead = await desk.lead("Asha Example", "+919811100043")
        real = inbox.send

        async def crossed(*args: Any, **kwargs: Any) -> Any:
            before = kwargs["before"]

            async def saved(message: LeadWhatsAppMessage) -> None:
                await before(message)
                # The hello is on record; now theirs arrives, before Meta is asked.
                async with desk.setup.sessions() as db, db.begin():
                    db.add(
                        LeadWhatsAppMessage(
                            id=uuid4(),
                            tenant_id=desk.setup.state.tenant_id,
                            number_id=UUID(desk.number_id),
                            lead_id=lead,
                            wa_id="919811100043",
                            direction="in",
                            kind="text",
                            body="Hello",
                            status="received",
                            wamid=f"wamid.IN{uuid4()}",
                            created_at=datetime.now(UTC),
                            meta_time=datetime.now(UTC),
                        )
                    )

            return await real(*args, **{**kwargs, "before": saved})

        monkeypatch.setattr(inbox, "send", crossed)
        await _pass(desk)
        monkeypatch.setattr(inbox, "send", real)
        await _pass(desk)
        assert FakeCloud.sent == []
        async with desk.setup.sessions() as db:
            kept = (await db.scalars(select(LeadWhatsAppMessage))).all()
            assert [message.direction for message in kept] == ["in"]
            assert await db.scalar(select(func.count(LeadWhatsAppCampaignMessage.message_id))) == 0
            said = select(func.count(LeadEvent.id)).where(LeadEvent.kind == "message")
            assert await db.scalar(said.where(LeadEvent.lead_id == lead)) == 0

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_the_first_message_goes_as_plain_words_to_who_wrote_before_it(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _env(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        assert (await desk.replies(firstReply=FORM)).status_code == 200
        await desk.lead("Asha Example", "+919811100044", record={QUESTION: "Yes"})
        await _wrote(desk, "919811100044")
        assert await desk.greet() == 1
        (sent,) = FakeCloud.sent
        assert sent["to"] == "919811100044" and "template" not in sent and "Asha" in sent["text"]
        assert await desk.greet() == 0

        # What the template's buttons open goes with the words.
        async with desk.setup.sessions() as db, db.begin():
            for kept in await db.scalars(select(LeadWhatsAppTemplate)):
                if kept.name == "welcome_lead":
                    kept.components = [
                        *kept.components,
                        {
                            "type": "BUTTONS",
                            "buttons": [
                                {
                                    "type": "URL",
                                    "text": "View brochure",
                                    "url": "https://example.test/brochure",
                                }
                            ],
                        },
                    ]
        await desk.lead("Meera Example", "+919811100046", record={QUESTION: "Yes"})
        await _wrote(desk, "919811100046")
        assert await desk.greet() == 1
        assert FakeCloud.sent[-1]["text"].endswith("View brochure: https://example.test/brochure")

        # Where the AI answers by itself, its answer is the hello.
        async def on(*_: Any) -> bool:
            return True

        monkeypatch.setattr(inbox, "_ai_answers", on)
        await desk.lead("Ravi Example", "+919811100045", record={QUESTION: "Yes"})
        await _wrote(desk, "919811100045")
        assert await desk.greet() == 0 and len(FakeCloud.sent) == 2

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_a_stages_step_goes_as_plain_words_in_an_open_chat(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _env(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        await _wrote(desk, "919811100046")
        lead = await _lead_of(desk, "919811100046")
        await _sequence(desk, {"on": "stage", "stage": "follow_up"})
        async with desk.setup.sessions() as db, db.begin():
            row = await db.get(Lead, lead)
            assert row is not None
            row.stage = "follow_up"
            db.add(
                LeadEvent(
                    id=uuid4(),
                    tenant_id=row.tenant_id,
                    lead_id=lead,
                    kind="stage",
                    data={"stage": "follow_up"},
                    created_at=datetime.now(UTC),
                )
            )
        await _pass(desk)
        (sent,) = FakeCloud.sent
        assert "template" not in sent and sent["text"].startswith("Hi")

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_an_offer_held_back_says_what_to_do_and_waits_longer_each_time(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _env(monkeypatch, tmp_path)
    FakeCloud.templates_at_meta = [{**WELCOME, "category": "MARKETING"}]

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        lead = await desk.lead("Asha Example", "+919811100047")
        await _agreed(desk, lead)
        path = f"{BASE}/leads/{lead}/whatsapp"

        async def held(code: int = 131049) -> dict[str, Any]:
            update_ = _status(f"wamid.OUT{len(FakeCloud.sent)}", "failed", datetime.now(UTC))
            value = update_["entry"][0]["changes"][0]["value"]
            value["statuses"][0]["errors"] = [{"code": code, "title": "Held"}]
            content, headers = _signed(update_)
            await desk.client.post(f"{BASE}/whatsapp/webhook", content=content, headers=headers)
            return (await desk.client.get(path)).json()

        async def older(by: timedelta) -> None:
            async with desk.setup.sessions() as db, db.begin():
                await db.execute(
                    update(LeadWhatsAppMessage).values(
                        created_at=LeadWhatsAppMessage.created_at - by,
                        status_at=LeadWhatsAppMessage.status_at - by,
                    )
                )

        sent = await desk.client.post(path, json=_body(closed=True), headers=WRITE)
        assert sent.status_code == 200 and sent.json()["way"] is None
        chat = await held()
        way = chat["way"]
        assert way["key"] == "write_first" and way["messageId"] == chat["messages"][-1]["id"]
        assert way["link"].startswith("https://wa.me/") and "text=Hi" in way["link"]
        assert "know more" in way["text"]
        wait = datetime.fromisoformat(way["againAt"]) - datetime.now(UTC)
        assert timedelta(hours=23) < wait <= timedelta(days=1)
        # Nothing on the screen or behind it sends the offer again before that.
        assert chat["messages"][-1]["again"] is False
        assert "welcome_lead" not in [each["name"] for each in chat["templates"]]
        for body in (_body(), {"commandId": str(uuid4()), "again": way["messageId"]}):
            again = await desk.client.post(path, json=body, headers=WRITE)
            assert again.status_code == 409, again.text
        assert len(FakeCloud.sent) == 1
        await _pass(desk)
        assert len(FakeCloud.sent) == 1  # and nothing goes by itself

        # A day later one more try is open; held back once more, the wait is three days.
        await older(timedelta(days=1, minutes=1))
        chat = (await desk.client.get(path)).json()
        assert chat["messages"][-1]["again"] is True and chat["way"]["key"] == "write_first"
        assert "welcome_lead" in [each["name"] for each in chat["templates"]]
        assert (await desk.client.post(path, json=_body(), headers=WRITE)).status_code == 200
        chat = await held()
        wait = datetime.fromisoformat(chat["way"]["againAt"]) - datetime.now(UTC)
        assert timedelta(days=2, hours=23) < wait <= timedelta(days=3)

        # They write: the way is their chat, and a template picked before that stays here.
        await _wrote(desk, "919811100047")
        chat = (await desk.client.get(path)).json()
        assert chat["way"] is None and chat["windowOpen"] is True
        stale = await desk.client.post(path, json=_body(closed=True), headers=WRITE)
        assert stale.status_code == 409 and "own words" in stale.json()["detail"]
        failed = next(each for each in chat["messages"] if each["status"] == "failed")
        assert not any(each["again"] for each in chat["messages"])
        again = await desk.client.post(
            path, json={"commandId": str(uuid4()), "again": failed["id"]}, headers=WRITE
        )
        assert again.status_code == 409
        assert len(FakeCloud.sent) == 2

    _with_desk(postgres_harness, tmp_path, cfg, work)


@pytest.mark.parametrize(
    ("code", "way"),
    [("131026", "call"), ("131042", "payment"), ("131030", "test_mode"), ("131000", None)],
)
def test_every_other_no_has_one_way_on(
    postgres_harness: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    code: str,
    way: str | None,
) -> None:
    cfg = _env(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        lead = await desk.lead("Asha Example", "+919811100048")
        await _agreed(desk, lead)
        path = f"{BASE}/leads/{lead}/whatsapp"
        assert (await desk.client.post(path, json=_body(), headers=WRITE)).status_code == 200
        update_ = _status("wamid.OUT1", "failed", datetime.now(UTC))
        update_["entry"][0]["changes"][0]["value"]["statuses"][0]["errors"] = [
            {"code": int(code), "title": "No"}
        ]
        content, headers = _signed(update_)
        await desk.client.post(f"{BASE}/whatsapp/webhook", content=content, headers=headers)
        chat = (await desk.client.get(path)).json()
        assert (chat["way"] or {}).get("key") == way
        assert (chat["way"] or {}).get("link") is None
        if way is None:
            assert chat["messages"][-1]["again"] is True

    _with_desk(postgres_harness, tmp_path, cfg, work)
