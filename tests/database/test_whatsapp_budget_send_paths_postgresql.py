"""Every way a message leaves a chat or a list has its place in the month (PostgreSQL, Meta
faked, people fictional, one rupee a message)."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from ac_platform.lead_desk.models import LeadWhatsAppMessage
from ac_platform.lead_desk.whatsapp import budget, cloud, inbox
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_whatsapp_postgresql import CALLER, WABA_ID, FakeCloud, _inbound
from tests.database.test_whatsapp_budget_postgresql import (
    BASE,
    OFFER,
    WRITE,
    one_rupee,  # noqa: F401 - every message costs one rupee here
    postgres_harness,  # noqa: F401
    workspace,
)
from tests.database.test_whatsapp_budget_review_postgresql import _chat

PDF = b"%PDF-1.4 fictional"


class Phone(FakeCloud):
    """The same fake Meta, which also takes reactions and files from a phone."""

    then: Callable[[], Awaitable[None]] | None = None
    broken = False

    async def send_text(self, *args: Any, **kwargs: Any) -> str:
        if Phone.broken:
            raise cloud.WhatsAppError(cloud.NO_ANSWER, unsure=True)
        return await super().send_text(*args, **{k: kwargs[k] for k in ("to", "body")})

    async def send_reaction(self, number: str, token: str, **what: Any) -> str:
        FakeCloud.sent.append(what)
        return f"wamid.OUT{len(FakeCloud.sent)}"

    send_media = send_reaction

    async def upload_media(self, *args: Any, **kwargs: Any) -> str:
        return "770001"

    async def send_template(self, *args: Any, **kwargs: Any) -> str:
        sent = await super().send_template(*args, **kwargs)
        if Phone.then is not None:
            await Phone.then()
        return sent

    async def edit_template(self, meta_id: str, token: str, **kwargs: Any) -> dict[str, Any]:
        return {"success": True}


@pytest.fixture(autouse=True)
def phone(one_rupee: None, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    monkeypatch.setattr(cloud, "Cloud", Phone)
    Phone.then, Phone.broken = None, False


def test_reactions_files_and_second_tries_stop_at_the_limit(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with workspace(postgres_harness, tmp_path) as at:
            lead = await _chat(at)
            await at.limit(3)
            chat = f"/leads/{lead}/whatsapp"
            seen = await at.call("GET", chat)
            assert seen["held"] is None and "reactions" in seen["can"]
            question = seen["messages"][-1]["id"]
            react = f"{chat}/messages/{question}/reaction"

            async def file() -> httpx.Response:
                return await at.client.post(
                    f"{BASE}{chat}/file",
                    params={"commandId": str(uuid4()), "filename": "Prices.pdf"},
                    content=PDF,
                    headers={**WRITE, "Content-Type": "application/octet-stream"},
                )

            command = str(uuid4())
            for _ in range(2):  # the same tap again is the same reaction, and costs nothing
                await at.call("POST", react, commandId=command, emoji="👍")
            assert (await at.month())["used"] == 1
            assert (await file()).status_code == 200
            assert (await at.month())["used"] == 2

            # An answer Meta never confirmed stays counted, and may go again on purpose.
            Phone.broken = True
            said = await at.call("POST", chat, commandId=str(uuid4()), text="Hello")
            Phone.broken = False
            lost = said["messages"][-1]
            assert (lost["status"], lost["error"]) == ("failed", inbox.NO_ANSWER)
            assert (await at.month())["used"] == 3

            # Full: the chat says so before anyone writes, and nothing goes any more.
            full = await at.call("GET", chat)
            assert full["held"]["key"] == "budget" and full["can"] == []
            count = len(FakeCloud.sent)
            await at.client.post(
                f"{BASE}{chat}",
                json={"commandId": str(uuid4()), "again": lost["id"]},
                headers=WRITE,
            )
            await at.client.post(
                f"{BASE}{react}", json={"commandId": str(uuid4()), "emoji": "❤️"}, headers=WRITE
            )
            await file()
            assert len(FakeCloud.sent) == count
            assert (await at.month())["used"] == 3
            async with at.setup.sessions() as db:
                held = await db.scalars(
                    select(LeadWhatsAppMessage.kind).where(
                        LeadWhatsAppMessage.error_title == budget.REACHED
                    )
                )
                assert sorted(held.all()) == ["document", "reaction", "text"]

            await at.limit(10)
            assert (await at.call("GET", chat))["held"] is None

    run(exercise())


def test_a_send_to_many_that_meets_the_limit_goes_on_after_it_is_raised(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with workspace(postgres_harness, tmp_path) as at:
            people = [await at.person(n) for n in (61, 62, 63, 64)]
            for lead in people:
                yes = {"commandId": str(uuid4()), "agreed": True, "how": "Asked us on a call"}
                await at.call("POST", f"/leads/{lead}/whatsapp/opt-in", **yes)
            await at.limit(4)
            ask = {
                "leadIds": people,
                "template": "welcome_lead",
                "language": "en",
                "values": ["{name}"],
            }
            command = {**ask, "commandId": str(uuid4()), "confirm": 4}
            check = "/leads/bulk-whatsapp/preview"
            assert (await at.call("POST", check, **ask))["cost"]["fits"] is True

            async def lowered() -> None:
                if len(FakeCloud.sent) == 2:
                    Phone.then = None
                    await at.limit(2)

            Phone.then = lowered
            first = await at.call("POST", "/leads/bulk-whatsapp", **command)
            assert (first["sent"], first["failed"], first["held"]) == (2, 0, 2)
            assert (await at.month())["used"] == 2

            # Asked again under the same id: only those it didn't reach cost anything.
            await at.limit(4)
            rest = await at.call("POST", check, **ask, commandId=command["commandId"])
            assert rest["cost"] == {"rupees": 2, "left": 2, "fits": True}
            again = await at.call("POST", "/leads/bulk-whatsapp", **command)
            assert (again["sent"], again["held"]) == (4, 0)
            assert sorted(str(m["to"])[-2:] for m in FakeCloud.sent) == ["61", "62", "63", "64"]
            assert (await at.month())["used"] == 4

    run(exercise())


def test_an_offer_called_cheaper_by_a_notice_keeps_its_price(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(budget, "PRICES", {**budget.PRICES, "marketing": 5 * budget.RUPEE})

    async def exercise() -> None:
        async with workspace(postgres_harness, tmp_path) as at:
            lead = await _chat(at)
            await at.limit(50)
            offer = {"template": "visit_offer", "language": "en", "values": ["A"]}
            await at.call("POST", f"/leads/{lead}/whatsapp", commandId=str(uuid4()), **offer)
            assert (await at.month())["used"] == 5
            await at.webhook(
                {
                    "object": "whatsapp_business_account",
                    "entry": [
                        {
                            "id": WABA_ID,
                            "changes": [
                                {
                                    "field": "template_category_update",
                                    "value": {
                                        "message_template_id": int(OFFER["id"]),
                                        "message_template_name": OFFER["name"],
                                        "message_template_language": "en",
                                        "new_category": "UTILITY",
                                    },
                                }
                            ],
                        }
                    ],
                }
            )
            assert (await at.month())["used"] == 5
            await at.webhook(_inbound("wamid.more", "More?", datetime.now(UTC)))
            await at.call("POST", f"/leads/{lead}/whatsapp", commandId=str(uuid4()), **offer)
            assert (await at.month())["used"] == 6
            assert FakeCloud.sent[-1]["to"] == CALLER

    run(exercise())
