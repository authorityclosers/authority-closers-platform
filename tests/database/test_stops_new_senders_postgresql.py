"""What the money pages and the offers send, on PostgreSQL with Meta and Razorpay faked, against a
stop of each strength: a plain one ("stop"), one inside a longer message ("firm"), and words that
only may be one ("rests"). By itself nothing goes after any of them; a person may still answer the
last two. Made-up people."""

from __future__ import annotations

import base64
from datetime import UTC, datetime, time
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.ai_replies import gate
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.money import remind
from ac_platform.lead_desk.razorpay.http import install_company_razorpay_http
from ac_platform.lead_desk.whatsapp import cloud
from tests.database.test_company_razorpay_postgresql import KEY_ID, KEY_SECRET, Razorpay
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_whatsapp_postgresql import WELCOME, FakeCloud, _inbound
from tests.database.test_money_reminders_postgresql import REMINDER, company, day, owe, set_up
from tests.database.test_whatsapp_budget_postgresql import BASE, WRITE
from tests.database.test_whatsapp_budget_postgresql import (
    one_rupee as one_rupee,  # noqa: PLC0414 - every message costs one rupee here
)
from tests.database.test_whatsapp_budget_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414 - the fixture
)
from tests.database.test_whatsapp_budget_review_postgresql import _chat

PDF = b"%PDF-1.7 fictional offer"
SAID = {
    None: "What does it cost?",
    "stop": "STOP",
    "firm": "Not now, please stop messaging me",
    "rests": "lose this number",
}


class Files(FakeCloud):
    async def upload_media(self, *_: Any, **__: Any) -> str:
        return "770001"

    async def send_media(self, *_: Any, **more: Any) -> str:
        FakeCloud.sent.append({"media": more["kind"], "to": more["to"]})
        return f"wamid.OUT{len(FakeCloud.sent)}"


@pytest.fixture(autouse=True)
def shop(one_rupee: None, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    monkeypatch.setattr(cloud, "Cloud", Files)
    monkeypatch.setattr(remind, "BY_HAND", (time(0), time.max))
    monkeypatch.setenv("AC_INTEGRATIONS_SEAL_KEY", base64.urlsafe_b64encode(b"f" * 32).decode())
    FakeCloud.templates_at_meta = [WELCOME, REMINDER]


async def _customer(at: Any, strength: str | None) -> UUID:
    """Somebody who chats with the company and then wrote this."""
    lead = await _chat(at)
    await at.webhook(_inbound("wamid.said", SAID[strength], datetime.now(UTC)))
    assert await _stands(at, lead) == strength
    FakeCloud.sent.clear()
    return lead


async def _stands(at: Any, lead: UUID) -> str | None:
    async with at.setup.sessions() as db:
        row = await db.get(Lead, lead)
        assert row is not None
        return cast(str | None, await gate.standing(db, row, "whatsapp"))


@pytest.mark.parametrize("strength", list(SAID))
def test_a_payment_link(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    strength: str | None,
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as at:
            settings = at.setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            context = RouteContext(settings, at.setup.require_actor, at.setup.sessions)
            install_company_razorpay_http(at.setup.app, context, http=Razorpay().http)
            await at.call("POST", "/razorpay/connect", key_id=KEY_ID, key_secret=KEY_SECRET)
            lead = await _customer(at, strength)
            made = await at.call(
                "POST", f"/razorpay/leads/{lead}/links", 201, command_id=str(uuid4()), amount=500
            )
            # Making it writes to nobody: Razorpay is asked for no SMS and no e-mail.
            assert FakeCloud.sent == []
            words = made["message"]
            path, status = f"/leads/{lead}/whatsapp", 409 if strength == "stop" else 200
            await at.call("POST", path, status, commandId=str(uuid4()), text=words)
            assert [one.get("text") for one in FakeCloud.sent] == [words] * (strength != "stop")
            # Whoever wrote it had not said that they read their words: what rests, rests.
            assert await _stands(at, lead) == strength

    run(exercise())


@pytest.mark.parametrize("strength", list(SAID))
def test_an_offer(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    strength: str | None,
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as at:
            lead = await _customer(at, strength)
            offer = {
                **{"id": "2" * 12, "product_id": "a" * 12, "product": "Quiet Book"},
                **{"buyer": "Asha", "pieces": 10, "each": 200, "total": 2000},
                "until": "2099-01-01",
            }
            async with at.setup.sessions() as db, db.begin():
                row = await db.get(Lead, lead)
                assert row is not None
                row.payload = {**(row.payload or {}), "_offers": [offer]}
            asked = {"commandId": str(uuid4()), "filename": "Offer.pdf", "offerId": "2" * 12}
            answer = await at.client.post(
                f"{BASE}/leads/{lead}/whatsapp/file",
                params=asked,
                content=PDF,
                headers={**WRITE, "Content-Type": "application/octet-stream"},
            )
            assert answer.status_code == (409 if strength == "stop" else 200), answer.text
            assert len(FakeCloud.sent) == (strength != "stop")
            async with at.setup.sessions() as db:
                row = await db.get(Lead, lead)
                assert row is not None
                [kept] = row.payload["_offers"]
                assert bool(kept.get("sent_at")) is (strength != "stop")
            assert await _stands(at, lead) == strength

    run(exercise())


@pytest.mark.parametrize("strength", list(SAID))
def test_a_payment_reminder(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    strength: str | None,
) -> None:
    async def exercise() -> None:
        async with company(postgres_harness, tmp_path) as at:
            lead = await _customer(at, strength)
            await owe(at, lead, 900, day(0))
            await set_up(at, ladder=True)
            cfg = cloud.config()
            assert cfg is not None
            api, noon = cast(cloud.Cloud, Files(cfg)), datetime.combine(day(0), time(12), IST)
            # By itself: only where nothing speaks against it.
            went = await remind.ladder_pass(at.setup.sessions, cfg, api, now=noon)
            assert went == len(FakeCloud.sent) == (strength is None)
            if strength is None:
                return
            # By a person: not after a plain stop.
            view = await at.call("GET", f"/money/{lead}/remind")
            assert (view["why"] == "stop") is (strength == "stop")
            path, status = f"/money/{lead}/remind", 409 if strength == "stop" else 200
            await at.call("POST", path, status, command_id=str(uuid4()), language="en")
            assert len(FakeCloud.sent) == (strength != "stop")
            assert await _stands(at, lead) == strength

    run(exercise())
