"""Run on GitHub's disposable PostgreSQL with the existing fake Meta and AI clients."""

from datetime import UTC, datetime, time, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import select

from ac_platform.lead_desk.hours import IST
from ac_platform.lead_desk.models import LeadSocialAccount
from ac_platform.lead_desk.social import graph, inbox, orders, shop
from ac_platform.lead_desk.store import DeskError
from tests.database.test_ai_replies_trust_postgresql import IG, IGSID, World, live
from tests.database.test_ai_replies_trust_postgresql import (
    postgres_harness as postgres_harness,  # noqa: PLC0414
)
from tests.database.test_lead_desk_social_postgresql import FakeGraph
from tests.unit.lead_desk_social.test_instagram_shop import ABOUT, BOOK


async def start(world: World, monkeypatch: pytest.MonkeyPatch) -> shop.Item:
    async def private(*args: Any, **kwargs: Any) -> tuple[str, str]:
        FakeGraph.sent.append({"private": kwargs["text"]})
        return "private.1", IGSID

    monkeypatch.setattr(FakeGraph, "private_reply", private)
    world.now = datetime.combine(
        datetime.now(IST).date() + timedelta(days=1), time(10), tzinfo=IST
    ).astimezone(UTC)
    await world.configure(ABOUT)
    await world.page(
        comments=[{"on": True, "keywords": ["book"], "reply": "Would you like details?"}]
    )
    cfg = graph.config()
    assert cfg
    async with world.setup.sessions() as db, db.begin():
        desk = world.desk(db, world.ids.me, "admin")
        account = await db.scalar(select(LeadSocialAccount.id))
        item = BOOK.model_copy(update={"account": account})
        version, _ = await desk.settings()
        command = shop.Setup(revision=version, enabled=True, items=[item])
        await orders.save(desk, command, "https://sales.example.invalid")
        with pytest.raises(DeskError, match="Reload"):
            await orders.save(desk, command, "https://sales.example.invalid")
    world.later(seconds=2)
    comment = graph.Comment(
        "instagram", IG, "1234567890", item.reel, IGSID, None, "book", world.now
    )
    async with world.setup.sessions() as db, db.begin():
        for _ in range(2):
            await inbox.receive(db, graph.Delivery(comments=[comment]), now=world.now)
        world.later(seconds=2)
        await inbox.comment_replies(db, cfg, FakeGraph(cfg), now=world.now)
    async with world.setup.sessions() as db, db.begin():
        seen = graph.Seen("instagram", IG, IGSID, "read", None, ("private.1",))
        await inbox.receive(db, graph.Delivery(seen=[seen]), now=world.now)
    await world.tick()
    assert FakeGraph.sent == [{"private": "Would you like details?"}]
    return item


def test_comment_to_exact_order_and_verified_thanks(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def story(world: World) -> None:
        item = await start(world, monkeypatch)
        await world.writes("instagram", "Iska price kya hai?")
        await world.tick()
        assert "₹329" in FakeGraph.sent[-1]["text"]
        await world.writes("instagram", "Haan")
        await world.tick()
        order = (await world.rows())[-1]
        assert order.reason == orders.ORDER
        assert FakeGraph.sent[-1]["text"].endswith(f"/instagram/orders/{order.id}")
        assert FakeGraph.sent[-1]["to"] == IGSID
        assert not FakeGraph.sent[-1]["human_agent"]
        receipt = orders.Receipt(verified=True, amount_rupees=329)
        async with world.setup.sessions() as db, db.begin():
            desk = world.desk(db, world.ids.me, "admin")
            assert await orders.checkout(db, order.id, world.now, tap=False) == item
            with pytest.raises(DeskError, match="No matching"):
                await orders.confirm(desk, order.id, receipt)
            for _ in range(2):
                assert await orders.checkout(db, order.id, world.now, tap=True) == item
            with pytest.raises(DeskError, match="differs"):
                await orders.confirm(
                    desk, order.id, orders.Receipt(verified=True, amount_rupees=330)
                )
            with pytest.raises(DeskError, match="No matching"):
                await orders.confirm(desk, uuid4(), receipt)
            for _ in range(2):
                await orders.confirm(desk, order.id, receipt)
        await world.tick()
        world.later(hours=3)
        await world.tick()
        assert len(FakeGraph.sent) == 4
        assert FakeGraph.sent[-1]["text"] == shop.follow_up("hi", paid=True)
        async with world.setup.sessions() as db:
            assert await orders.checkout(db, order.id, world.now, tap=True) is None
            assert await orders.report(world.desk(db, world.ids.me, "admin"), 30) == [
                orders.Funnel(
                    account=item.account,
                    reel=item.reel,
                    asked=1,
                    opened=1,
                    answered=1,
                    tapped=1,
                    paid=1,
                )
            ]

    live(postgres_harness, tmp_path, monkeypatch, story)


@pytest.mark.parametrize("interruption", ["quiet", "stop", "expired", "disabled"])
def test_at_most_one_reminder(
    postgres_harness: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, interruption: str
) -> None:
    async def story(world: World) -> None:
        await start(world, monkeypatch)
        await world.writes("instagram", "लिंक पाठवा")
        await world.tick()
        assert len(FakeGraph.sent) == 2 and "₹329" in FakeGraph.sent[-1]["text"]
        if interruption == "stop":
            await world.writes("instagram", "STOP")
        elif interruption == "expired":
            world.later(hours=24)
        elif interruption == "disabled":
            await world.configure(ABOUT)
        world.later(hours=2, minutes=1)
        await world.tick()
        world.later(hours=3)
        await world.tick()
        if interruption == "quiet":
            assert len(FakeGraph.sent) == 3
            assert FakeGraph.sent[-1]["text"] == shop.follow_up("mr", paid=False)
        else:
            assert len(FakeGraph.sent) == 2

    live(postgres_harness, tmp_path, monkeypatch, story)
