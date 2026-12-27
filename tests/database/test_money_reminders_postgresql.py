"""Payment reminders on PostgreSQL with Meta faked: by hand once a day, never after a STOP,
never at night; by itself only when switched on, on its days, once. Made-up people."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.ai_replies import gate
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.models import Lead, LeadWhatsAppMessage
from ac_platform.lead_desk.money import remind
from ac_platform.lead_desk.money.http import install_money_http
from ac_platform.lead_desk.whatsapp import cloud
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_whatsapp_postgresql import WELCOME, FakeCloud, _inbound
from tests.database.test_whatsapp_budget_postgresql import (
    one_rupee,  # noqa: F401 - every message costs one rupee here
    postgres_harness,  # noqa: F401
    workspace,
)
from tests.database.test_whatsapp_budget_review_postgresql import _chat

REMINDER = {
    **WELCOME,
    "id": "77700201",
    "name": "payment_reminder",
    "components": [
        {
            "type": "BODY",
            "text": "Hi {{1}}, your payment of {{2}} to {{3}} is due on {{4}}. If you have"
            " already paid, please ignore this message.",
            "example": {"body_text": [["Asha", "₹5,000", "Fictional Homes", "10 January"]]},
        }
    ],
}
PNG = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"
    "+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


class Shop(FakeCloud):
    async def send_text(self, *args: Any, **more: Any) -> str:
        await asyncio.sleep(0.2)
        return await super().send_text(*args, **more)

    async def send_media(self, *_: Any, **more: Any) -> str:
        FakeCloud.sent.append({"media": more["kind"], "caption": more["caption"]})
        return f"wamid.OUT{len(FakeCloud.sent)}"

    async def upload_media(self, *_: Any, **more: Any) -> str:
        assert more["content_type"] == "image/png"
        return "770001"


@pytest.fixture(autouse=True)
def shop(one_rupee: None, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    monkeypatch.setattr(cloud, "Cloud", Shop)
    monkeypatch.setattr(remind, "BY_HAND", (time(0), time.max))
    FakeCloud.templates_at_meta = [WELCOME, REMINDER]


@asynccontextmanager
async def company(harness: Any, tmp_path: Path) -> AsyncIterator[Any]:
    async with workspace(harness, tmp_path) as at:
        settings = at.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
        install_money_http(
            at.setup.app, RouteContext(settings, at.setup.require_actor, at.setup.sessions)
        )
        yield at


def day(count: int) -> date:
    return datetime.now(IST).date() + timedelta(days=count)


async def owe(at: Any, lead: Any, amount: int, due: date | None) -> Any:
    return await at.call(
        "POST",
        "/money",
        201,
        command_id=str(uuid4()),
        lead_id=str(lead),
        amount=amount,
        due=due.isoformat() if due else None,
    )


async def set_up(at: Any, **more: Any) -> Any:
    view = await at.call("GET", "/money/settings")
    return await at.call("PUT", "/money/settings", expected_revision=view["revision"], **more)


def test_inside_a_chat_the_words_go_with_the_qr_and_once_a_day(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as at:
            lead = await _chat(at)
            await owe(at, lead, 120000, day(-12))
            await set_up(at, upi="fictional@okbank", payee="Fictional Homes")
            view = await at.call("GET", f"/money/{lead}/remind?language=hi")
            assert (view["how"], view["can_send"], view["with_qr"]) == ("words", True, True)
            assert "₹1,20,000" in view["text"] and "fictional@okbank" in view["text"]
            assert (view["upi"], view["payee"]) == ("fictional@okbank", "Fictional Homes")
            FakeCloud.sent.clear()

            # Part of it came in, or the UPI address changed, while the words were open: what
            # was read no longer holds, and a QR alone never goes.
            read = await at.call("GET", f"/money/{lead}/remind?language=en")
            path, old = f"/money/{lead}/remind", {"language": "en", "qr": PNG}
            await at.call("POST", f"/money/{lead}/paid", command_id=str(uuid4()), amount=20000)
            for mark in (read["mark"], None):
                await at.call("POST", path, 409, command_id=str(uuid4()), **old, mark=mark)
            read = await at.call("GET", f"{path}?language=en")
            assert "₹1,00,000" in read["text"]
            await set_up(at, upi="other@okbank", payee="Fictional Homes")
            await at.call("POST", path, 409, command_id=str(uuid4()), **old, mark=read["mark"])
            await set_up(at, upi="other@okbank", payee="Fictional Homes Two")
            read = await at.call("GET", f"{path}?language=en")
            assert (read["upi"], read["payee"]) == ("other@okbank", "Fictional Homes Two")
            assert FakeCloud.sent == []

            # Two people tap at the same moment: one message.
            body = {"language": "en", "qr": PNG, "mark": read["mark"]}
            both = await asyncio.gather(
                *(
                    at.client.post(
                        f"/v1/lead-desk/money/{lead}/remind",
                        json={"command_id": str(uuid4()), **body},
                        headers={"Origin": str(at.client.base_url)},
                    )
                    for _ in range(2)
                )
            )
            assert sorted(one.status_code for one in both) == [200, 409], [o.text for o in both]
            [sent] = FakeCloud.sent
            assert sent["media"] == "image" and "₹1,00,000 was due by" in sent["caption"]
            [row] = (await at.call("GET", "/money"))["rows"]
            assert row["reminded_at"] is not None
            view = await at.call("GET", f"/money/{lead}/remind")
            assert (view["can_send"], view["why"]) == (False, "today")

            # Outside a chat, and the template needs a due day: the words, for their own phone.
            other = await at.person(43)
            await owe(at, other, 900, None)
            view = await at.call("GET", f"/money/{other}/remind")
            assert (view["can_send"], view["why"]) == (False, "day")
            assert "₹900" in view["text"]
            monkeypatch.setattr(remind, "BY_HAND", (time(0), time(0)))
            assert (await at.call("GET", f"/money/{other}/remind"))["why"] == "night"
            monkeypatch.setattr(remind, "BY_HAND", (time(0), time.max))
            # Sent from their own WhatsApp, they say: on record as their word, once a day.
            command = str(uuid4())
            for _ in range(2):
                told = await at.call("POST", f"/money/{other}/reminded", command_id=command)
            assert told["person"]["reminded_at"] is not None
            assert (await at.call("GET", f"/money/{other}/remind"))["why"] == "today"

    run(exercise())


def test_outside_a_chat_only_the_approved_template_after_a_yes_and_never_after_stop(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as at:
            lead = await at.person(41)
            await owe(at, lead, 5000, day(3))
            view = await at.call("GET", f"/money/{lead}/remind")
            assert (view["how"], view["needs_yes"], view["with_qr"]) == ("template", True, False)
            assert view["languages"] == ["en"] and "₹5,000" in view["text"]
            FakeCloud.sent.clear()
            no = await at.call(
                "POST", f"/money/{lead}/remind", 409, command_id=str(uuid4()), language="en"
            )
            assert "agreed" in no["detail"] and FakeCloud.sent == []

            monkeypatch.setattr(remind, "BY_HAND", (time(0), time(0)))
            night = await at.call(
                "POST", f"/money/{lead}/remind", 409, command_id=str(uuid4()), agreed=True
            )
            assert "8 in the morning" in night["detail"]
            monkeypatch.setattr(remind, "BY_HAND", (time(0), time.max))
            done = await at.call(
                "POST", f"/money/{lead}/remind", command_id=str(uuid4()), agreed=True
            )
            assert done["sent"] is True
            [sent] = FakeCloud.sent
            assert sent["template"] == "payment_reminder"
            due = remind.day_words(day(3))
            assert sent["values"][1] == "₹5,000" and sent["values"][3] == due

            # They write STOP: nothing goes any more, whoever taps.
            stopped = await at.person(42)
            await owe(at, stopped, 700, day(-1))
            at_ = datetime.now(UTC)
            await at.webhook(_inbound("wamid.stop", "STOP", at_, sender="919811100042"))
            FakeCloud.sent.clear()
            view = await at.call("GET", f"/money/{stopped}/remind")
            assert (view["can_send"], view["why"], view["text"]) == (False, "stop", None)
            await at.call(
                "POST", f"/money/{stopped}/remind", 409, command_id=str(uuid4()), agreed=True
            )
            assert FakeCloud.sent == []

    run(exercise())


def test_the_ladder_rests_while_they_may_want_no_more_messages(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as at:
            noon = datetime.combine(day(0), time(12), tzinfo=IST)
            cfg = cloud.config()
            assert cfg is not None
            api = cast(cloud.Cloud, Shop(cfg))
            one, other, firm = [await at.person(n) for n in (61, 62, 63)]
            for lead in (one, other, firm):
                await owe(at, lead, 900, day(0))
                await at.call(
                    "POST",
                    f"/leads/{lead}/whatsapp/opt-in",
                    commandId=str(uuid4()),
                    agreed=True,
                    how="Said yes on a call",
                )
            await set_up(at, ladder=True)
            wrote = datetime.now(UTC) + timedelta(minutes=1)
            async with at.setup.sessions() as db, db.begin():
                for lead in (one, other):
                    said = await db.get(Lead, UUID(str(lead)))
                    assert said is not None
                    await gate.rest(db, said, "whatsapp", uuid4(), now=wrote)
            for number, text in enumerate(("Not now, please stop messaging me", "ok thanks")):
                await at.webhook(
                    _inbound(f"wamid.firm{number}", text, datetime.now(UTC), sender="919811100063")
                )
            # Said inside a longer message, it holds the ladder; a person may still remind them.
            view = await at.call("GET", f"/money/{firm}/remind")
            assert view["why"] != "stop" and view["text"]
            FakeCloud.sent.clear()
            assert await remind.ladder_pass(at.setup.sessions, cfg, api, now=noon) == 0
            async with at.setup.sessions() as db, db.begin():
                said = await db.get(Lead, UUID(str(other)))
                assert said is not None
                await gate.heard(db, said, "whatsapp", "Ok, tomorrow", now=wrote)
            later = noon + timedelta(minutes=5)
            assert await remind.ladder_pass(at.setup.sessions, cfg, api, now=later) == 1
            assert [sent["to"] for sent in FakeCloud.sent] == ["919811100062"]

    run(exercise())


def test_the_ladder_is_off_then_speaks_once_on_its_day_and_waits_for_a_promise(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as at:
            noon = datetime.combine(day(0), time(12), tzinfo=IST)
            cfg = cloud.config()
            assert cfg is not None
            api = cast(cloud.Cloud, Shop(cfg))

            async def tick(now: datetime = noon) -> int:
                return await remind.ladder_pass(at.setup.sessions, cfg, api, now=now)

            today, promised, no_yes, old = [await at.person(n) for n in (51, 52, 53, 54)]
            for lead, due in ((today, 0), (promised, 0), (no_yes, 0), (old, -40)):
                await owe(at, lead, 900, day(due))
            for lead in (today, promised, old):
                await at.call(
                    "POST",
                    f"/leads/{lead}/whatsapp/opt-in",
                    commandId=str(uuid4()),
                    agreed=True,
                    how="Said yes on a call",
                )
            await at.call(
                "POST",
                f"/money/{promised}/promise",
                command_id=str(uuid4()),
                day=day(10).isoformat(),
            )
            FakeCloud.sent.clear()
            assert await tick() == 0 and FakeCloud.sent == []  # off at the start

            view = await set_up(at, ladder=True)
            assert view["ladder"] is True and view["whatsapp"] == "ready"
            assert await tick(noon.replace(hour=21)) == 0  # never at night
            # Two processes at once: one message, to the one whose day it is.
            assert sum(await asyncio.gather(tick(), tick())) == 1
            assert [one["to"] for one in FakeCloud.sent] == ["919811100051"]
            assert await tick(noon + timedelta(hours=1)) == 0
            assert await tick(noon + timedelta(days=1)) == 0
            async with at.setup.sessions() as db:
                message = await db.scalar(
                    select(LeadWhatsAppMessage).where(LeadWhatsAppMessage.lead_id == UUID(today))
                )
                assert message is not None and message.auto == "drip"
                assert message.sent_by_person_id is None

            # Three days on: the next step; paid: nobody is asked.
            assert await tick(noon + timedelta(days=3)) == 1
            await at.call("POST", f"/money/{today}/paid", command_id=str(uuid4()))
            assert await tick(noon + timedelta(days=7)) == 0
            await set_up(at, ladder=False)
            await owe(at, today, 100, day(0))
            assert await tick() == 0

    run(exercise())
