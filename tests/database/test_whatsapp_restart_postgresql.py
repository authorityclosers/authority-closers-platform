"""A restart in the middle of WhatsApp sends (22 Dec 2026), on PostgreSQL with Meta faked and
fictional people.

A broadcast goes on with the people still waiting and nobody gets a message twice: each
message is on record before it leaves. The one that was on its way when the app stopped says
"not confirmed". A first reply works the same way.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk.models import (
    LeadWhatsAppCampaign,
    LeadWhatsAppCampaignLead,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.whatsapp import cloud
from ac_platform.lead_desk.whatsapp.http import install_whatsapp_http
from ac_platform.lead_desk.whatsapp.runner import _locked, settle_pass, whatsapp_pass
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _admin_sells, _organisation
from tests.database.test_lead_desk_whatsapp_postgresql import (
    NUMBER_ID,
    WABA_ID,
    WELCOME,
    FakeCloud,
)
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import ENV

WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}
BASE = "/v1/lead-desk"
NUDGE = {
    **WELCOME,
    "id": "77700112",
    "name": "visit_nudge",
    "components": [{"type": "BODY", "text": "Hi {{1}}, shall we talk this week?"}],
}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class StoppedCloud(FakeCloud):
    """Meta takes the message; the app stops before it hears the answer, once."""

    stop_at: set[int] = set()

    async def send_template(self, *args: Any, **kwargs: Any) -> str:
        wamid = await super().send_template(*args, **kwargs)
        if len(FakeCloud.sent) in self.stop_at:
            raise asyncio.CancelledError
        return wamid


def test_a_restart_goes_on_with_a_broadcast_and_nobody_gets_a_message_twice(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(cloud, "Cloud", StoppedCloud)
    FakeCloud.sent = []
    FakeCloud.templates_at_meta = [WELCOME, NUDGE]
    cfg = cloud.config()
    assert cfg is not None
    api = StoppedCloud(cfg)

    async def exercise() -> None:
        setup = await _setup(postgres_harness, tmp_path)
        try:
            await _organisation(setup)
            await _admin_sells(setup)
            settings = setup.settings.model_copy(update={"public_learner_tenant_id": uuid4()})
            install_whatsapp_http(
                setup.app, RouteContext(settings, setup.require_actor, setup.sessions)
            )
            start = datetime.now(UTC)

            async def stops(at: datetime) -> None:
                with pytest.raises(asyncio.CancelledError):
                    await whatsapp_pass(setup.sessions, cfg, api, now=at)

            async def sent_to() -> list[str]:
                return sorted(str(message["to"])[-2:] for message in FakeCloud.sent)

            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=setup.app), base_url=ORIGIN
            ) as client:
                client.cookies.set(setup.settings.session_cookie_name, setup.token)

                async def post(path: str, status: int, **body: Any) -> Any:
                    answer = await client.post(f"{BASE}{path}", json=body, headers=WRITE)
                    assert answer.status_code == status, answer.text
                    return answer.json()

                connected = await post(
                    "/whatsapp/connect",
                    200,
                    code="signup-code",
                    wabaId=WABA_ID,
                    phoneNumberId=NUMBER_ID,
                )
                number_id = connected["numbers"][0]["id"]
                people = []
                for n in range(61, 65):
                    lead = await post(
                        "/leads",
                        201,
                        command_id=str(uuid4()),
                        name=f"Fictional {n}",
                        phone=f"+9198111000{n}",
                        assign="me",
                    )
                    people.append(lead["lead"]["lead_id"])
                    await post(
                        f"/leads/{people[-1]}/whatsapp/opt-in",
                        200,
                        commandId=str(uuid4()),
                        agreed=True,
                        how="Said yes",
                    )
                await post(
                    "/whatsapp/campaigns",
                    201,
                    commandId=str(uuid4()),
                    kind="broadcast",
                    name="Site visit weekend",
                    filters={"leadIds": people},
                    steps=[{"template": "visit_nudge", "language": "en", "values": ["{name}"]}],
                    perMinute=30,
                    confirm=4,
                )

                # The app stops while the second of four messages is on its way.
                StoppedCloud.stop_at = {2}
                await stops(start + timedelta(seconds=5))
                assert len(FakeCloud.sent) == 2
                # It is back: the two who waited get theirs, the first two nothing more.
                again = await whatsapp_pass(
                    setup.sessions, cfg, api, now=start + timedelta(seconds=35)
                )
                assert again["campaign"] == 2
                assert await sent_to() == ["61", "62", "63", "64"]
                # Minutes later the one that was on its way is settled, not sent; it is over.
                later = await whatsapp_pass(
                    setup.sessions, cfg, api, now=start + timedelta(minutes=6)
                )
                assert later["campaign"] == 0 and len(FakeCloud.sent) == 4
                async with setup.sessions() as db:
                    rows = (await db.scalars(select(LeadWhatsAppCampaignLead))).all()
                    assert sorted((row.status, row.reason) for row in rows) == [
                        ("done", None),
                        ("done", None),
                        ("done", None),
                        ("failed", "interrupted"),
                    ]
                    messages = (await db.scalars(select(LeadWhatsAppMessage))).all()
                    assert sorted(message.status for message in messages) == [
                        "failed",
                        "sent",
                        "sent",
                        "sent",
                    ]
                    [cut] = [message for message in messages if message.status == "failed"]
                    assert (cut.error_title or "").startswith("Not confirmed")
                    campaign = await db.scalar(select(LeadWhatsAppCampaign))
                    assert campaign is not None and campaign.status == "ended"

                # A first reply on its way when the app stops is not sent a second time.
                rules = await client.put(
                    f"{BASE}/whatsapp/numbers/{number_id}/auto-replies",
                    json={
                        "firstReply": {
                            "on": True,
                            "template": "visit_nudge",
                            "language": "en",
                            "who": "every_lead",
                            "agreed": True,
                        },
                        "outOfHours": {"on": False},
                    },
                    headers=WRITE,
                )
                assert rules.status_code == 200, rules.text
                for n in (71, 72):
                    await post(
                        "/leads",
                        201,
                        command_id=str(uuid4()),
                        name=f"Fictional {n}",
                        phone=f"+9198111000{n}",
                        assign="me",
                    )
                StoppedCloud.stop_at = {5}
                now = datetime.now(UTC)
                await stops(now)
                second = await whatsapp_pass(setup.sessions, cfg, api, now=now)
                assert second["first"] == 1
                assert (await sent_to())[-2:] == ["71", "72"] and len(FakeCloud.sent) == 6
                assert await settle_pass(setup.sessions, now=now + timedelta(minutes=1)) == 0
                # A pass still sending keeps its messages; once none is, it is settled.
                async with setup.sessions() as sending, sending.begin():
                    assert await _locked(sending)
                    late = now + timedelta(minutes=6)
                    assert await settle_pass(setup.sessions, now=late) == 0
                assert await settle_pass(setup.sessions, now=now + timedelta(minutes=6)) == 1
        finally:
            StoppedCloud.stop_at = set()
            await setup.engine.dispose()

    run(exercise())
