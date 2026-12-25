"""Where the monthly limit could be passed by, on PostgreSQL (Meta faked, people fictional)."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

from sqlalchemy import select

from ac_platform.lead_desk.models import Lead, LeadWhatsAppNumber
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import budget, cloud, inbox
from tests.database.test_conversation_postgresql import run
from tests.database.test_lead_desk_whatsapp_postgresql import CALLER, FakeCloud, _inbound
from tests.database.test_whatsapp_budget_postgresql import (
    OFFER,
    SlowCloud,
    one_rupee,  # noqa: F401 - every message costs one rupee here
    postgres_harness,  # noqa: F401
    workspace,
)


async def _chat(at: Any) -> UUID:
    await at.webhook(_inbound("wamid.hello", "Hello", datetime.now(UTC)))
    async with at.setup.sessions() as db:
        lead = await db.scalar(select(Lead).where(Lead.phone == f"+{CALLER}"))
        assert lead is not None
        return cast(UUID, lead.id)


def _desk(at: Any, db: Any, now: datetime | None = None, role: str = "admin") -> LeadDesk:
    viewer = Viewer(at.setup.state.person_id, at.setup.state.tenant_id, role, "Fictional")
    return LeadDesk(db, viewer, now=now) if now else LeadDesk(db, viewer)


async def _send(desk: LeadDesk, lead: UUID, **more: Any) -> Any:
    cfg = cloud.config()
    assert cfg is not None
    about: dict[str, Any] = {
        "command_id": uuid4(),
        "number_id": None,
        "body": "Hello again",
        "template": None,
        "language": None,
        "values": [],
    }
    api = cast(cloud.Cloud, SlowCloud(cfg))
    return await inbox.send(desk, cfg, api, lead, **{**about, **more})


def test_a_limit_set_in_the_middle_of_a_long_send_counts_what_that_send_did(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with workspace(postgres_harness, tmp_path) as at:
            lead = await _chat(at)
            async with at.setup.sessions() as db, db.begin():
                desk = _desk(at, db)
                assert (await _send(desk, lead)).status == "sent"
                await at.limit(1)  # another manager, while this one's send is still open
                held = await _send(desk, lead)
                assert (held.status, held.error_title) == ("failed", budget.REACHED)
            assert len(FakeCloud.sent) == 1
            assert (await at.month())["used"] == 1

    run(exercise())


def test_a_send_that_began_last_month_counts_in_the_month_it_leaves(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with workspace(postgres_harness, tmp_path) as at:
            lead = await _chat(at)
            await at.limit(1)
            began = budget.month_start(datetime.now(UTC)) - timedelta(seconds=1)
            async with at.setup.sessions() as db, db.begin():
                desk = _desk(at, db, began)
                assert (await _send(desk, lead)).status == "sent"
                assert (await _send(desk, lead)).error_title == budget.REACHED
            assert (await at.month())["used"] == 1

    run(exercise())


def test_an_offer_whatsapp_calls_a_utility_later_keeps_its_price(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
    monkeypatch: Any,
) -> None:
    monkeypatch.setattr(budget, "PRICES", {**budget.PRICES, "marketing": 5 * budget.RUPEE})

    async def exercise() -> None:
        async with workspace(postgres_harness, tmp_path) as at:
            lead = await _chat(at)
            offer = {"body": None, "template": "visit_offer", "language": "en", "values": ["A"]}
            sync = f"/whatsapp/numbers/{at.number['id']}/templates/sync"
            await at.limit(20)
            async with at.setup.sessions() as db, db.begin():
                assert (await _send(_desk(at, db), lead, **offer)).status == "sent"
            assert (await at.month())["used"] == 5
            FakeCloud.templates_at_meta = [{**OFFER, "category": "UTILITY"}]
            await at.call("POST", sync)
            now = await at.month()
            assert (now["used"], now["rupees"]) == (5, 20)
            async with at.setup.sessions() as db, db.begin():
                assert (await _send(_desk(at, db), lead, **offer)).status == "sent"
            assert (await at.month())["used"] == 6
            await at.call("POST", sync)
            assert (await at.month())["used"] == 6
            # The same number again after it was taken off.
            await at.call("POST", f"/whatsapp/numbers/{at.number['id']}/disconnect")
            at.number["id"] = await at.connect()
            assert (await at.month())["used"] == 6

    run(exercise())


def test_an_automatic_reply_that_holds_its_lead_never_waits_for_itself(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with workspace(postgres_harness, tmp_path) as at:
            lead = await _chat(at)
            await at.limit(1)
            for wanted in ("sent", "failed"):
                async with at.setup.sessions() as db, db.begin():
                    # As the AI replies loop: the lead stays locked while Meta is asked.
                    await db.get(Lead, lead, with_for_update=True)
                    done = await asyncio.wait_for(
                        _send(_desk(at, db, role="system"), lead, auto="ai_reply"), timeout=20
                    )
                    assert done.status == wanted
            assert len(FakeCloud.sent) == 1

    run(exercise())


def test_a_send_to_many_asked_again_sends_and_costs_nothing_more(
    postgres_harness: Any,  # noqa: F811
    tmp_path: Path,
) -> None:
    async def exercise() -> None:
        async with workspace(postgres_harness, tmp_path) as at:
            people = [await at.person(n) for n in (61, 62)]
            for person in people:
                await at.call(
                    "POST",
                    f"/leads/{person}/whatsapp/opt-in",
                    commandId=str(uuid4()),
                    agreed=True,
                    how="Said yes",
                )
            await at.limit(2)
            bulk = {
                "leadIds": people,
                "template": "visit_offer",
                "language": "en",
                "values": ["{name}"],
                "commandId": str(uuid4()),
                "confirm": 2,
            }
            for _ in range(2):
                done = await at.call("POST", "/leads/bulk-whatsapp", **bulk)
                assert (done["sent"], done["failed"]) == (2, 0)
            assert len(FakeCloud.sent) == 2
            assert (await at.month())["used"] == 2
            async with at.setup.sessions() as db:
                row = await db.get(LeadWhatsAppNumber, UUID(at.number["id"]))
                assert row is not None and budget.setting(row.config)["limit"] == 2

    run(exercise())
