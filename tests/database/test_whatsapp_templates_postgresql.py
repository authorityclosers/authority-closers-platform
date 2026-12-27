"""Message templates from the first word to the send: written, checked, decided by Meta,
corrected, sent to many, deleted. PostgreSQL with Meta faked and fictional people."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import func, select, update

from ac_platform.identity.models import Person
from ac_platform.lead_desk import connected_apps
from ac_platform.lead_desk.models import (
    LeadWhatsAppCampaign,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.store import DeskError, LeadDesk
from ac_platform.lead_desk.whatsapp import cloud, inbox, template_news
from ac_platform.product_updates.models import Notification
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
from tests.database.test_whatsapp_reach_postgresql import EVERY, OWN, Desk, _env, _with_desk

__all__ = ["postgres_harness"]

HINDI = {**WELCOME, "id": "77700011", "language": "hi"}


class Meta(FakeCloud):
    """The same fake Meta, which also takes corrections, buttons, files and one language."""

    edits: list[dict[str, Any]] = []
    made: list[dict[str, Any]] = []
    refuse: list[cloud.WhatsAppError] = []
    lost: set[str] = set()
    slow: float = 0
    # What happens here while Meta's list is on its way to us.
    meanwhile: Callable[[], Awaitable[None]] | None = None

    async def templates(self, waba_id: str, token: str) -> list[dict[str, Any]]:
        listed = list(FakeCloud.templates_at_meta)
        if Meta.meanwhile is not None:
            await Meta.meanwhile()
        return listed

    async def send_template(self, *args: Any, **kwargs: Any) -> str:  # type: ignore[override]
        if kwargs["to"] in Meta.lost:
            raise RuntimeError("the line broke")
        await asyncio.sleep(Meta.slow)
        FakeCloud.sent.append(kwargs)
        return f"wamid.OUT{len(FakeCloud.sent)}"

    async def create_template(self, waba_id: str, token: str, **kwargs: Any) -> dict[str, Any]:
        if Meta.refuse:
            raise Meta.refuse.pop(0)
        Meta.made.append(kwargs)
        return {"id": f"8880000{len(Meta.made)}", "status": "PENDING", "category": "MARKETING"}

    async def edit_template(self, meta_id: str, token: str, **kwargs: Any) -> dict[str, Any]:
        Meta.edits.append({"id": meta_id, **kwargs})
        return {"success": True}

    async def delete_template(  # type: ignore[override]
        self, waba_id: str, token: str, *, name: str, meta_id: str | None = None
    ) -> None:
        FakeCloud.templates_at_meta = [
            t
            for t in FakeCloud.templates_at_meta
            if t["name"] != name or (meta_id is not None and t["id"] != meta_id)
        ]


def _meta(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> cloud.WhatsAppConfig:
    cfg = _env(monkeypatch, tmp_path)
    monkeypatch.setattr(cloud, "Cloud", Meta)
    Meta.edits, Meta.made, Meta.refuse, Meta.lost = [], [], [], set()
    Meta.slow, Meta.meanwhile = 0, None
    return cfg


async def _notice(desk: Desk, field: str, value: dict[str, Any]) -> None:
    raw, headers = _signed(
        {
            "object": "whatsapp_business_account",
            "entry": [{"id": WABA_ID, "changes": [{"field": field, "value": value}]}],
        }
    )
    answer = await desk.client.post(
        f"{BASE}/whatsapp/webhook", content=raw, headers={**WRITE, **headers}
    )
    assert answer.status_code == 200, answer.text


async def _shown(desk: Desk, name: str = "welcome_lead", language: str = "en") -> dict[str, Any]:
    answer = await desk.client.get(f"{BASE}/whatsapp/status")
    return next(
        (t for t in answer.json()["templates"] if (t["name"], t["language"]) == (name, language)),
        {},
    )


async def _bell(desk: Desk) -> list[str]:
    async with desk.setup.sessions() as db:
        return list(
            (
                await db.scalars(
                    select(Notification.title)
                    .where(Notification.dedupe_key.startswith(template_news.DEDUPE))
                    .order_by(Notification.created_at)
                )
            ).all()
        )


async def _person(desk: Desk, name: str, phone: str) -> str:
    made = await desk.client.post(
        f"{BASE}/leads",
        json={"command_id": str(uuid4()), "name": name, "assign": "me", "phone": phone},
        headers=WRITE,
    )
    assert made.status_code == 201, made.text
    lead = str(made.json()["lead"]["lead_id"])
    said = await desk.client.post(
        f"{BASE}/leads/{lead}/whatsapp/opt-in",
        json={"commandId": str(uuid4()), "agreed": True, "how": "On the call"},
        headers=WRITE,
    )
    assert said.status_code == 200, said.text
    return lead


ABOUT = {
    "message_template_id": 77700001,
    "message_template_name": "welcome_lead",
    "message_template_language": "en",
}


def test_what_meta_decides_is_shown_and_told_once(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _meta(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        for event in ("FLAGGED", "REINSTATED", "UNARCHIVED"):
            await _notice(desk, "message_template_status_update", {**ABOUT, "event": event})
            assert (await _shown(desk))["status"] == "APPROVED"
        assert await _bell(desk) == []
        # An old row still carries Meta's own word: it can be sent all the same.
        async with desk.setup.sessions() as db, db.begin():
            await db.execute(update(LeadWhatsAppTemplate).values(status="REINSTATED"))
        lead = await _person(desk, "Asha Fictional", "98765 11111")
        chat = (await desk.client.get(f"{BASE}/leads/{lead}/whatsapp")).json()
        assert [t["name"] for t in chat["templates"]] == ["welcome_lead"]
        assert chat["templates"][0]["blanks"][0]["means"] == "name"
        assert chat["business"]

        await _notice(desk, "template_category_update", {**ABOUT, "new_category": "MARKETING"})
        turned = await _shown(desk)
        assert (turned["category"], turned["turned"]) == ("MARKETING", True)
        refusal = {
            **ABOUT,
            "event": "REJECTED",
            "reason": "INVALID_FORMAT",
            "rejection_info": {"reason": "It ends with a part."},
        }
        await _notice(desk, "message_template_status_update", refusal)
        await _notice(desk, "message_template_status_update", refusal)
        assert (await _shown(desk))["why"] == "WhatsApp says: It ends with a part."
        assert await _bell(desk) == [
            "“Welcome lead” now counts as an offer",
            "WhatsApp refused “Welcome lead”",
        ]
        # Our own look at Meta keeps the fuller reason, and tells what it finds first.
        FakeCloud.templates_at_meta = [
            {
                **WELCOME,
                "category": "MARKETING",
                "status": "REJECTED",
                "rejected_reason": "INVALID_FORMAT",
            }
        ]
        sync = f"{BASE}/whatsapp/numbers/{desk.number_id}/templates/sync"
        assert (await desk.client.post(sync, headers=WRITE)).status_code == 200
        shown = await _shown(desk)
        assert shown["why"] == "WhatsApp says: It ends with a part." and shown["turned"]
        FakeCloud.templates_at_meta = [{**WELCOME, "category": "MARKETING"}]
        await desk.client.post(sync, headers=WRITE)
        await desk.client.post(sync, headers=WRITE)
        assert (await _bell(desk))[2:] == ["WhatsApp approved “Welcome lead”"]

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_a_message_is_written_corrected_and_deleted(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _meta(monkeypatch, tmp_path)
    FakeCloud.templates_at_meta = [WELCOME, HINDI]

    async def work(desk: Desk) -> None:
        at = f"{BASE}/whatsapp/numbers/{desk.number_id}/templates"
        words = "Hi {{1}}, your visit to {{2}} is booked. See you there."
        new = {
            "language": "en",
            "category": "UTILITY",
            "body": words,
            "example": ["Asha", "Fictional Homes"],
            "parts": [
                {"means": "name", "label": "Their name"},
                {"means": "other", "label": "Place"},
            ],
        }
        for body in (
            "{{1}} hello there my friend",
            "Hi {{1}} {{3}}, thank you all",
            "Hi {{x}} a b",
        ):
            refused = await desk.client.post(at, json={**new, "body": body}, headers=WRITE)
            assert refused.status_code == 422, body
        same = await desk.client.post(
            at,
            json={
                **new,
                "body": "Hi {{1}}, thanks for your enquiry. When can we call?",
                "example": ["Asha"],
            },
            headers=WRITE,
        )
        assert same.status_code == 409 and "Welcome lead" in same.text
        assert Meta.made == []

        # Meta has the name already: the next one is tried by itself.
        Meta.refuse = [cloud.refusal({"code": 100, "error_subcode": 2388023})]
        made = await desk.client.post(at, json=new, headers=WRITE)
        assert made.status_code == 201, made.text
        name = made.json()["made"]["name"]
        assert name == "your_visit_to_is_2"
        assert "buttons" not in Meta.made[0]
        # Meta took it as an offer although it was asked for as an enquiry.
        shown = await _shown(desk, name)
        assert (shown["status"], shown["turned"], shown["editable"]) == ("PENDING", True, False)
        assert [part["label"] for part in shown["blanks"]] == ["Their name", "Place"]
        early = await desk.client.put(f"{at}/{name}/en", json=new_words(new), headers=WRITE)
        assert early.status_code == 409 and Meta.edits == []

        Meta.refuse = [cloud.refusal({"code": 100, "error_subcode": 2388293})]
        plain = await desk.client.post(
            at, json={**new, "body": words + " Thank you."}, headers=WRITE
        )
        assert plain.status_code == 422 and "Write a little more" in plain.text

        await _notice(
            desk,
            "message_template_status_update",
            {**ABOUT, "message_template_id": 88800001, "event": "REJECTED", "reason": "SCAM"},
        )
        fixed = await desk.client.put(
            f"{at}/{name}/en", json={**new_words(new), "category": "MARKETING"}, headers=WRITE
        )
        assert fixed.status_code == 200, fixed.text
        shown = await _shown(desk, name)
        assert (shown["status"], shown["why"]) == ("PENDING", None)
        assert shown["text"].endswith("See you soon.")
        assert shown["buttons"] == ["Stop offers"]
        assert Meta.edits[0]["id"] == "88800001"
        assert "parts" not in Meta.edits[0]["components"][0]

        # One language goes, the other stays; what goes out by itself stays too.
        assert (await desk.replies(firstReply=EVERY)).status_code == 200
        held = await desk.client.delete(f"{at}/welcome_lead?language=en", headers=WRITE)
        assert held.status_code == 409 and "first message" in held.text
        gone = await desk.client.delete(f"{at}/welcome_lead?language=hi", headers=WRITE)
        assert gone.status_code == 200, gone.text
        assert await _shown(desk, language="hi") == {}
        assert (await _shown(desk))["status"] == "APPROVED"

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_an_old_look_at_meta_undoes_nothing_done_here_meanwhile(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _meta(monkeypatch, tmp_path)
    refused = {**WELCOME, "status": "REJECTED", "rejected_reason": "SCAM"}
    FakeCloud.templates_at_meta = [refused, HINDI]

    async def work(desk: Desk) -> None:
        at = f"{BASE}/whatsapp/numbers/{desk.number_id}/templates"
        words = {"category": "UTILITY", "example": ["Asha"]}

        async def sync() -> None:
            async with desk.setup.sessions() as db, db.begin():
                row = await db.scalar(select(LeadWhatsAppNumber))
                assert row is not None
                await inbox.sync_templates(db, cfg, _fake(cfg), row, now=datetime.now(UTC))

        async def meanwhile() -> None:
            Meta.meanwhile = None
            for answer in (
                await desk.client.post(
                    at,
                    json={
                        **words,
                        "language": "en",
                        "body": "Hi {{1}}, your papers are ready for you.",
                    },
                    headers=WRITE,
                ),
                await desk.client.put(
                    f"{at}/welcome_lead/en",
                    json={**words, "body": "Hi {{1}}, this is about your enquiry."},
                    headers=WRITE,
                ),
                await desk.client.delete(f"{at}/welcome_lead?language=hi", headers=WRITE),
            ):
                assert answer.status_code in (200, 201), answer.text

        async def stands() -> None:
            made = await _shown(desk, "your_papers_are_ready")
            assert made and made["status"] == "PENDING"
            changed = await _shown(desk)
            assert (changed["status"], changed["why"]) == ("PENDING", None)
            assert changed["text"].endswith("about your enquiry.")
            assert await _bell(desk) == []

        Meta.meanwhile = meanwhile
        await sync()
        await stands()
        assert await _shown(desk, language="hi") == {}
        # Meta's own list can be a moment behind what it just took.
        await sync()
        await stands()
        # Later its word counts.
        async with desk.setup.sessions() as db, db.begin():
            earlier = datetime.now(UTC) - timedelta(hours=1)
            await db.execute(
                update(LeadWhatsAppTemplate).values(created_at=earlier, updated_at=earlier)
            )
        await sync()
        assert await _shown(desk, "your_papers_are_ready") == {}
        assert (await _shown(desk))["status"] == "REJECTED"

    _with_desk(postgres_harness, tmp_path, cfg, work)


def _fake(cfg: cloud.WhatsAppConfig) -> Any:
    return Meta(cfg)


def test_a_paused_campaigns_message_is_not_taken_away(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _meta(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        async with desk.setup.sessions() as db, db.begin():
            row = await db.scalar(select(LeadWhatsAppNumber))
            assert row is not None
            campaign = LeadWhatsAppCampaign(
                id=uuid4(),
                tenant_id=row.tenant_id,
                number_id=row.id,
                name="Fictional follow-ups",
                kind="sequence",
                status="paused",
                audience={},
                steps=[{"template": "welcome_lead", "language": "en", "values": ["{name}"]}],
                per_minute=10,
                command_id=uuid4(),
                created_at=datetime.now(UTC),
                updated_at=datetime.now(UTC),
            )
            db.add(campaign)
        at = f"{BASE}/whatsapp/numbers/{desk.number_id}/templates/welcome_lead?language=en"
        held = await desk.client.delete(at, headers=WRITE)
        assert held.status_code == 409 and "campaign" in held.text
        async with desk.setup.sessions() as db, db.begin():
            await db.execute(
                update(LeadWhatsAppCampaign).values(status="ended", ended_at=datetime.now(UTC))
            )
        assert (await desk.client.delete(at, headers=WRITE)).status_code == 200

    _with_desk(postgres_harness, tmp_path, cfg, work)


def new_words(new: dict[str, Any]) -> dict[str, Any]:
    return {
        **{key: value for key, value in new.items() if key != "language"},
        "body": "Hi {{1}}, your visit to {{2}} is booked. See you soon.",
    }


def test_a_send_to_many_never_loses_or_repeats_anyone(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _meta(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        one = await _person(desk, "Asha Fictional", "98765 11111")
        two = await _person(desk, "+91 98765 22222", "98765 22222")
        three = await _person(desk, "Meera Example", "98765 33333")
        ask = {
            "leadIds": [one, two, three],
            "template": "welcome_lead",
            "language": "en",
            "values": ["{name}"],
        }
        url = f"{BASE}/leads/bulk-whatsapp"
        plan = (await desk.client.post(f"{url}/preview", json=ask, headers=WRITE)).json()
        assert plan["ready"] == 3
        command = {**ask, "commandId": str(uuid4()), "confirm": 3}
        # The line breaks at the third person: the first two are on record.
        Meta.lost = {"919876533333"}
        with pytest.raises(RuntimeError):
            await desk.client.post(url, json=command, headers=WRITE)
        assert len(FakeCloud.sent) == 2
        async with desk.setup.sessions() as db:
            kept = await db.scalar(
                select(func.count())
                .select_from(LeadWhatsAppMessage)
                .where(LeadWhatsAppMessage.direction == "out")
            )
        assert kept == 3
        # The same send again repeats nobody.
        Meta.lost = set()
        again = await desk.client.post(url, json=command, headers=WRITE)
        assert again.status_code == 200, again.text
        assert len(FakeCloud.sent) == 2
        # Nobody knows whether the third left: it is never called sent.
        told = again.json()
        assert (told["sent"], told["failed"], told["held"], told["unsure"]) == (2, 0, 0, 1)
        async with desk.setup.sessions() as db, db.begin():
            await inbox.settle_interrupted(db, datetime.now(UTC) + timedelta(hours=1))
        told = (await desk.client.post(url, json=command, headers=WRITE)).json()
        assert (told["sent"], told["failed"], told["unsure"]) == (2, 0, 1)
        # A phone number that stands for a name is never what they are called.
        assert FakeCloud.sent[0]["values"] == ["Asha"]
        assert "98765" not in FakeCloud.sent[1]["values"][0]

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_the_check_counts_whom_the_workspaces_own_limits_hold(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _meta(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        one = await _person(desk, "Asha Fictional", "98765 11111")
        two = await _person(desk, "Ravi Sample", "98765 22222")
        current = (await desk.client.get(f"{BASE}/outreach/rules")).json()
        saved = await desk.client.put(
            f"{BASE}/outreach/rules",
            json={
                "expected_revision": current["revision"],
                "enabled": True,
                "modes": {"whatsapp": {"people": "block", "automations": "block"}},
            },
            headers=WRITE,
        )
        assert saved.status_code == 200, saved.text
        first = await desk.client.post(
            f"{BASE}/leads/{two}/whatsapp",
            json={
                "commandId": str(uuid4()),
                "template": "welcome_lead",
                "language": "en",
                "values": ["Ravi"],
            },
            headers=WRITE,
        )
        assert first.status_code == 200, first.text
        ask = {
            "leadIds": [one, two],
            "template": "welcome_lead",
            "language": "en",
            "values": ["{name}"],
        }
        url = f"{BASE}/leads/bulk-whatsapp"
        plan = (await desk.client.post(f"{url}/preview", json=ask, headers=WRITE)).json()
        assert plan["ready"] == 1
        assert [item["reason"] for item in plan["skipped"]] == ["outreach_limit"]
        sent = await desk.client.post(
            url, json={**ask, "commandId": str(uuid4()), "confirm": 1}, headers=WRITE
        )
        assert (sent.status_code, sent.json()["sent"], sent.json()["held"]) == (200, 1, 0)

        # The line breaks, and the person checks again before sending again: whoever has it
        # is held by the limits by now, and the rest still goes, under the same id.
        three = await _person(desk, "Meera Example", "98765 33333")
        four = await _person(desk, "Kiran Example", "98765 44444")
        five = await _person(desk, "Sunil Example", "98765 55555")
        ask["leadIds"] = [three, four, five]
        command = {**ask, "commandId": str(uuid4()), "confirm": 3}
        Meta.lost = {"919876544444"}
        with pytest.raises(RuntimeError):
            await desk.client.post(url, json=command, headers=WRITE)
        Meta.lost = set()
        plan = (await desk.client.post(f"{url}/preview", json=ask, headers=WRITE)).json()
        before = len(FakeCloud.sent)
        again = await desk.client.post(
            url, json={**command, "confirm": plan["ready"]}, headers=WRITE
        )
        assert again.status_code == 200, again.text
        assert [item["to"] for item in FakeCloud.sent[before:]] == ["919876555555"]
        assert (again.json()["sent"], again.json()["unsure"]) == (2, 1)

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_two_taps_on_one_send_reach_each_person_once(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _meta(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        one = await _person(desk, "Asha Fictional", "98765 11111")
        two = await _person(desk, "Ravi Sample", "98765 22222")
        command = {
            "leadIds": [one, two],
            "template": "welcome_lead",
            "language": "en",
            "values": ["{name}"],
            "commandId": str(uuid4()),
            "confirm": 2,
        }
        Meta.slow = 0.3
        answers = await asyncio.gather(
            *(
                desk.client.post(f"{BASE}/leads/bulk-whatsapp", json=command, headers=WRITE)
                for _ in range(2)
            )
        )
        assert [answer.status_code for answer in answers] == [200, 200]
        assert sorted(item["to"] for item in FakeCloud.sent) == ["919876511111", "919876522222"]
        # Nobody was held back by a rule: the other tap has them.
        assert [answer.json()["held"] for answer in answers] == [0, 0]

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_a_stop_inside_whatsapp_is_a_no_on_the_lead(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _meta(monkeypatch, tmp_path)

    async def said(desk: Desk, lead: str) -> tuple[bool, str | None]:
        chat = (await desk.client.get(f"{BASE}/leads/{lead}/whatsapp")).json()
        return chat["optedIn"], chat["optInHow"]

    async def work(desk: Desk) -> None:
        await desk.controls("LIVE")
        one = await _person(desk, "Asha Fictional", "98765 11111")
        two = await _person(desk, "Ravi Sample", "98765 22222")
        wish = {
            "wa_id": "919876511111",
            "category": "marketing_messages",
            "value": "stop",
            "timestamp": int(datetime.now(UTC).timestamp()),
        }
        about = {"metadata": {"phone_number_id": NUMBER_ID}}
        await _notice(desk, "user_preferences", {**about, "user_preferences": [wish]})
        assert await said(desk, one) == (False, inbox.STOPPED_OFFERS)
        # Allowing offers again there is no yes to us.
        await _notice(
            desk, "user_preferences", {**about, "user_preferences": [{**wish, "value": "resume"}]}
        )
        assert (await said(desk, one))[0] is False

        sent = await desk.client.post(
            f"{BASE}/leads/{two}/whatsapp",
            json={
                "commandId": str(uuid4()),
                "template": "welcome_lead",
                "language": "en",
                "values": ["Ravi"],
            },
            headers=WRITE,
        )
        assert sent.status_code == 200, sent.text
        async with desk.setup.sessions() as db:
            wamid = await db.scalar(
                select(LeadWhatsAppMessage.wamid).where(LeadWhatsAppMessage.direction == "out")
            )
        failed = _status(str(wamid), "failed", datetime.now(UTC))
        failed["entry"][0]["changes"][0]["value"]["statuses"][0]["errors"] = [
            {"code": 131050, "title": "User has stopped marketing messages"}
        ]
        raw, headers = _signed(failed)
        await desk.client.post(
            f"{BASE}/whatsapp/webhook", content=raw, headers={**WRITE, **headers}
        )
        assert await said(desk, two) == (False, inbox.STOPPED_OFFERS)
        # They say yes since, and Meta tells the same thing once more: the yes stands.
        async with desk.setup.sessions() as db, db.begin():
            await inbox.record_opt_in(
                LeadDesk(db, desk.viewer("owner")),
                two,
                command_id=uuid4(),
                agreed=True,
                how="Rang us and said yes",
            )
        await desk.client.post(
            f"{BASE}/whatsapp/webhook", content=raw, headers={**WRITE, **headers}
        )
        assert (await said(desk, two))[0] is True

    _with_desk(postgres_harness, tmp_path, cfg, work)


def test_any_approved_message_can_be_tried_on_ones_own_phone(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _meta(monkeypatch, tmp_path)

    async def work(desk: Desk) -> None:
        async def test(name: str) -> connected_apps.TestResult:
            async with desk.setup.sessions() as db, db.begin():
                return await connected_apps.test_template(
                    LeadDesk(db, desk.viewer("owner")), None, name, "en", api=_fake_api(cfg)
                )

        await desk.controls("LIVE")
        with pytest.raises(DeskError, match="profile"):
            await test("welcome_lead")
        async with desk.setup.sessions() as db, db.begin():
            await db.execute(
                update(Person)
                .where(Person.id == desk.setup.state.person_id)
                .values(whatsapp_number=OWN)
            )
        with pytest.raises(DeskError, match="approved"):
            await test("site_visit")
        assert (await test("welcome_lead")).status == "waiting"
        assert (FakeCloud.sent[-1]["to"], FakeCloud.sent[-1]["values"]) == (OWN[1:], ["Asha"])

    _with_desk(postgres_harness, tmp_path, cfg, work)
