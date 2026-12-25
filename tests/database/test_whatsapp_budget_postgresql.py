"""The monthly limit on PostgreSQL, with Meta faked, fictional people and one-rupee messages."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select

from ac_platform.audit.models import AuditEvent
from ac_platform.http.routes import RouteContext
from ac_platform.lead_desk import connected_apps
from ac_platform.lead_desk.models import (
    Lead,
    LeadWhatsAppCampaignLead,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import budget, cloud, inbox
from ac_platform.lead_desk.whatsapp.http import install_whatsapp_http
from ac_platform.lead_desk.whatsapp.runner import whatsapp_pass
from tests.database.test_conversation_postgresql import postgres_harness as _postgres_harness
from tests.database.test_conversation_postgresql import run
from tests.database.test_conversation_submission_http_postgresql import ORIGIN, _setup
from tests.database.test_lead_desk_postgresql import _admin_sells, _organisation
from tests.database.test_lead_desk_whatsapp_postgresql import (
    CALLER,
    NUMBER_ID,
    WABA_ID,
    WELCOME,
    FakeCloud,
    _inbound,
    _signed,
)
from tests.unit.lead_desk_whatsapp.test_whatsapp_cloud import ENV

WRITE = {"Origin": ORIGIN, "Content-Type": "application/json"}
BASE = "/v1/lead-desk"
OTHER = "919811100077"
OFFER = {**WELCOME, "id": "77700113", "name": "visit_offer", "category": "MARKETING"}


@pytest.fixture
def postgres_harness() -> Any:
    yield from cast(Any, _postgres_harness).__wrapped__()


class SlowCloud(FakeCloud):
    async def send_text(self, *args: Any, **kwargs: Any) -> str:
        await asyncio.sleep(0.3)
        return await super().send_text(*args, **kwargs)


@pytest.fixture(autouse=True)
def one_rupee(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("AC_WHATSAPP_STOP_FILE", str(tmp_path / "stop"))
    monkeypatch.setattr(cloud, "Cloud", SlowCloud)
    monkeypatch.setattr(budget, "PRICES", dict.fromkeys(budget.PRICES, budget.RUPEE))
    monkeypatch.setattr(budget, "GST_PERCENT", 0)
    FakeCloud.sent = []
    FakeCloud.templates_at_meta = [WELCOME, OFFER]


@asynccontextmanager
async def workspace(harness: Any, tmp_path: Path) -> AsyncIterator[Any]:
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

            async def call(method: str, path: str, expect: int = 200, /, **body: Any) -> Any:
                answer = await client.request(
                    method, f"{BASE}{path}", json=body or None, headers=WRITE
                )
                assert answer.status_code == expect, answer.text
                return answer.json()

            async def connect() -> str:
                done = await call(
                    "POST",
                    "/whatsapp/connect",
                    code="signup-code",
                    wabaId=WABA_ID,
                    phoneNumberId=NUMBER_ID,
                )
                return str(done["numbers"][0]["id"])

            number = {"id": await connect(), "revision": 0}

            async def month() -> dict[str, Any]:
                [row] = (await call("GET", "/whatsapp/status"))["numbers"]
                return cast(dict[str, Any], row["monthlyLimit"])

            async def limit(rupees: Any, status: int = 200) -> Any:
                done = await call(
                    "PUT",
                    f"/whatsapp/numbers/{number['id']}/monthly-limit",
                    status,
                    rupees=rupees,
                    revision=(await month())["revision"],
                    commandId=str(uuid4()),
                )
                return done["numbers"][0]["monthlyLimit"] if status == 200 else done

            async def webhook(payload: dict[str, Any]) -> None:
                body, headers = _signed(payload)
                answer = await client.post(
                    f"{BASE}/whatsapp/webhook", content=body, headers=headers
                )
                assert answer.status_code == 200, answer.text

            async def person(n: int) -> str:
                made = await call(
                    "POST",
                    "/leads",
                    201,
                    command_id=str(uuid4()),
                    name=f"Fictional {n}",
                    phone=f"+9198111000{n}",
                    assign="me",
                )
                return str(made["lead"]["lead_id"])

            yield SimpleNamespace(
                setup=setup,
                client=client,
                call=call,
                connect=connect,
                number=number,
                month=month,
                limit=limit,
                webhook=webhook,
                person=person,
            )
    finally:
        await setup.engine.dispose()


def _failed(wamid: str) -> dict[str, Any]:
    payload = _inbound("wamid.unused", "x", datetime.now(UTC))
    value = payload["entry"][0]["changes"][0]["value"]
    value.pop("messages")
    value["statuses"] = [
        {
            "id": wamid,
            "status": "failed",
            "timestamp": str(int(datetime.now(UTC).timestamp())),
            "recipient_id": CALLER,
            "errors": [{"code": 131026, "title": "Undeliverable"}],
        }
    ]
    return payload


def test_people_stop_at_the_limit_and_two_at_once_never_share_the_last_place(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with workspace(postgres_harness, tmp_path) as at:
            chats: dict[str, UUID] = {}
            for caller in (CALLER, OTHER):
                await at.webhook(_inbound(f"wamid.{caller}", "Hello", datetime.now(UTC), caller))
                async with at.setup.sessions() as db:
                    lead = await db.scalar(select(Lead).where(Lead.phone == f"+{caller}"))
                    assert lead is not None
                    chats[caller] = lead.id

            async def say(words: str) -> str:
                chat = f"/leads/{chats[CALLER]}/whatsapp"
                done = await at.call("POST", chat, commandId=str(uuid4()), text=words)
                [mine] = [m for m in done["messages"] if m["text"] == words]
                return str(mine["error"] or mine["status"])

            # Without a limit nothing is held back, and what it cost still shows.
            assert await at.month() == {
                "rupees": None,
                "used": 0,
                "near": False,
                "full": False,
                "revision": 0,
            }
            assert await say("one") == "sent"
            for bad in (0, -5, "500", 2.5, 10**9):
                await at.limit(bad, 422)
            assert (await at.limit(2))["used"] == 1
            assert await say("two") == "sent"  # exactly at the limit
            assert (await say("three")).startswith(budget.REACHED)
            assert len(FakeCloud.sent) == 2
            now = await at.month()
            assert (now["used"], now["near"], now["full"]) == (2, True, True)

            # A test of the number is a message like any other.
            async with at.setup.sessions() as db, db.begin():
                viewer = Viewer(at.setup.state.person_id, at.setup.state.tenant_id, "admin", "A")
                tested = await connected_apps.test_whatsapp(
                    LeadDesk(db, viewer), f"+{CALLER}", UUID(at.number["id"])
                )
                assert tested.status == "failed" and "limit" in tested.words
            assert len(FakeCloud.sent) == 2

            # Two numbers run together are no phone: refused before a message exists.
            async with at.setup.sessions() as db, db.begin():
                viewer = Viewer(at.setup.state.person_id, at.setup.state.tenant_id, "admin", "A")
                with pytest.raises(DeskError, match="10-digit number"):
                    await connected_apps.test_whatsapp(
                        LeadDesk(db, viewer), "98765432109876500000", UUID(at.number["id"])
                    )
            assert len(FakeCloud.sent) == 2

            # One that never arrived gives its money back.
            await at.webhook(_failed("wamid.OUT1"))
            assert (await at.month())["used"] == 1
            assert await say("four") == "sent"

            # Lowered below what is used: nothing more goes, nothing breaks.
            lowered = await at.limit(1)
            assert (lowered["used"], lowered["full"]) == (2, True)
            assert (await say("five")).startswith(budget.REACHED)

            # One place left, two sellers' sends at the same moment, Meta slow to answer. Each
            # has a transaction of its own that stays open while Meta is asked.
            cfg = cloud.config()
            assert cfg is not None

            async def at_once(caller: str) -> str:
                async with at.setup.sessions() as db, db.begin():
                    message = await inbox.send(
                        LeadDesk(db, viewer),
                        cfg,
                        cast(cloud.Cloud, SlowCloud(cfg)),
                        chats[caller],
                        command_id=uuid4(),
                        number_id=None,
                        body="At once",
                        template=None,
                        language=None,
                        values=[],
                    )
                    return message.status

            await at.limit(3)
            before = len(FakeCloud.sent)
            answers = await asyncio.gather(at_once(CALLER), at_once(OTHER))
            assert sorted(answers) == ["failed", "sent"]
            assert len(FakeCloud.sent) == before + 1
            assert (await at.month())["used"] == 3

            # Taken off here and connected again: the same number, the same month.
            await at.call("POST", f"/whatsapp/numbers/{at.number['id']}/disconnect")
            at.number["id"] = await at.connect()
            again = await at.month()
            assert (again["rupees"], again["used"]) == (3, 3)

            await at.limit(None)
            assert await say("six") == "sent"
            async with at.setup.sessions() as db:
                saved = (
                    await db.scalars(
                        select(AuditEvent).where(
                            AuditEvent.action == "whatsapp.monthly_limit.changed"
                        )
                    )
                ).all()
                assert [event.payload["rupees"] for event in saved] == [2, 1, 3, None]

    run(exercise())


def test_only_this_month_counts_and_what_may_have_left_does(
    postgres_harness: Any, tmp_path: Path
) -> None:
    turn = datetime(2026, 11, 30, 18, 30, tzinfo=UTC)  # 1 December, 00:00 in India

    async def exercise() -> None:
        async with workspace(postgres_harness, tmp_path) as at:
            tenant = at.setup.state.tenant_id
            async with at.setup.sessions() as db, db.begin():
                row = await db.get(LeadWhatsAppNumber, UUID(at.number["id"]))
                assert row is not None

                async def keep(when: datetime, status: str = "sent", **more: Any) -> None:
                    values = {"kind": "text", "sent_by_person_id": uuid4(), "wa_id": CALLER}
                    db.add(
                        LeadWhatsAppMessage(
                            id=uuid4(),
                            tenant_id=tenant,
                            number_id=row.id,
                            direction="out",
                            status=status,
                            created_at=when,
                            **{**values, **more},
                        )
                    )
                    await db.flush()

                async def used(when: datetime) -> float:
                    return budget.rupees(await budget.used(db, row, when))

                last = turn - timedelta(seconds=1)
                await keep(last)
                assert (await used(last), await used(turn)) == (1, 0)
                await keep(turn, "queued")
                assert await used(turn) == 1
                await keep(turn, "failed", error_code="131026", error_title="No")
                await keep(turn, "failed", error_code="refused", error_title=budget.REACHED)
                assert await used(turn) == 1
                # It may have reached them: still counted.
                await keep(turn, "failed", error_code=inbox.INTERRUPTED)
                await keep(turn, "failed", error_code="refused", error_title=cloud.NO_ANSWER)
                assert await used(turn) == 3
                # Typed on the phone: free.
                await keep(turn, sent_by_person_id=None, meta_time=turn)
                assert await used(turn) == 3
                await keep(turn, wa_id="12025550123")
                assert await used(turn) == 28
                await keep(turn, kind="template", template_name="gone", template_language="en")
                assert await used(turn) == 29

    run(exercise())


def test_a_campaign_pauses_at_the_limit_and_goes_on_from_the_same_person(
    postgres_harness: Any, tmp_path: Path
) -> None:
    async def exercise() -> None:
        async with workspace(postgres_harness, tmp_path) as at:
            cfg = cloud.config()
            assert cfg is not None
            api = cast(cloud.Cloud, SlowCloud(cfg))
            people = []
            for n in range(61, 65):
                people.append(await at.person(n))
                await at.call(
                    "POST",
                    f"/leads/{people[-1]}/whatsapp/opt-in",
                    commandId=str(uuid4()),
                    agreed=True,
                    how="Said yes",
                )
            await at.limit(2)
            broadcast = {
                "kind": "broadcast",
                "name": "Site visit weekend",
                "filters": {"leadIds": people},
                "steps": [{"template": "visit_offer", "language": "en", "values": ["{name}"]}],
                "confirm": 4,
            }
            preview = await at.call(
                "POST", "/whatsapp/campaigns/preview", commandId=str(uuid4()), **broadcast
            )
            assert preview["cost"] == {"rupees": 4, "left": 2, "fits": False}
            bulk = {
                "leadIds": people,
                "template": "visit_offer",
                "language": "en",
                "values": ["{name}"],
                "commandId": str(uuid4()),
                "confirm": 4,
            }
            refused = await at.call("POST", "/leads/bulk-whatsapp", 409, **bulk)
            assert "Choose fewer people" in refused["detail"] and not FakeCloud.sent

            made = await at.call(
                "POST", "/whatsapp/campaigns", 201, commandId=str(uuid4()), **broadcast
            )
            now = datetime.now(UTC) + timedelta(seconds=5)
            first = await whatsapp_pass(at.setup.sessions, cfg, api, now=now)
            assert first["campaign"] == 2 and len(FakeCloud.sent) == 2
            [held] = await at.call("GET", "/whatsapp/campaigns")
            assert (held["status"], held["pausedWhy"]) == ("paused", budget.REACHED)
            assert held["numbers"]["people"] == {"done": 2, "waiting": 2}
            assert held["numbers"]["failed"] == 0

            status = f"/whatsapp/campaigns/{made['id']}/status"
            await at.call("POST", status, 409, status="live")
            await at.limit(4)
            live = await at.call("POST", status, status="live")
            assert (live["status"], live["pausedWhy"]) == ("live", None)
            await whatsapp_pass(at.setup.sessions, cfg, api, now=now + timedelta(minutes=1))
            assert sorted(str(m["to"])[-2:] for m in FakeCloud.sent) == ["61", "62", "63", "64"]
            async with at.setup.sessions() as db:
                rows = (await db.scalars(select(LeadWhatsAppCampaignLead))).all()
                assert {row.status for row in rows} == {"done"}
            assert (await at.month())["used"] == 4

            # A first message the limit holds is listed as missed and never sent by itself.
            await at.call(
                "PUT",
                f"/whatsapp/numbers/{at.number['id']}/auto-replies",
                firstReply={
                    "on": True,
                    "template": "welcome_lead",
                    "language": "en",
                    "who": "every_lead",
                    "agreed": True,
                },
            )
            [row] = (await at.call("GET", "/whatsapp/status"))["numbers"]
            assert [block["key"] for block in row["blocks"]] == ["budget"]
            await at.person(71)
            now = datetime.now(UTC)
            assert (await whatsapp_pass(at.setup.sessions, cfg, api, now=now))["first"] == 0
            missed = await at.call("GET", f"/whatsapp/numbers/{at.number['id']}/missed")
            assert [reason["key"] for reason in missed["reasons"]] == ["budget"]
            await at.limit(100)
            assert (await whatsapp_pass(at.setup.sessions, cfg, api, now=now))["first"] == 0
            assert len(FakeCloud.sent) == 4

    run(exercise())
